import { run, type Model, type Transition } from "./checker";

// =============================================================================
// OCI Registry Garbage Collection Race Condition
// =============================================================================
//
// Components:
// - Blob record in database (can be: exists, marked_for_deletion, deleted)
// - Blob data in S3 (can be: exists, deleted)
// - Manifest record in database (can be: none, exists)
// - BlobLink record in database (references blob + manifest)
//
// Actors:
// - GC Worker: marks unreferenced blobs, deletes from S3, then deletes from DB
// - Pusher: creates manifest, then creates blob link
//
// Race condition: blob is marked for deletion, but concurrently a push arrives
// that wants to reference that blob.

type BlobDBState = "exists" | "marked" | "deleted";
type BlobS3State = "exists" | "deleted";
type ManifestState = "none" | "exists";
type BlobLinkState = "none" | "exists";

// GC worker phases
type GCPhase =
  | "idle"
  | "marked_blob" // marked blob for deletion
  | "deleted_s3" // deleted from S3
  | "deleted_db" // deleted from DB (done)
  | "aborted"; // aborted because link appeared

// Pusher phases
type PusherPhase =
  | "idle"
  | "created_manifest" // created manifest record
  | "created_link" // created blob link (done)
  | "failed"; // failed because blob was deleted

interface RegistryState {
  blobDB: BlobDBState;
  blobS3: BlobS3State;
  manifest: ManifestState;
  blobLink: BlobLinkState;

  gc: GCPhase;
  pusher: PusherPhase;
}

const formatRegistry = (s: RegistryState) =>
  [
    `  blobDB: ${s.blobDB.padEnd(8)} blobS3: ${s.blobS3.padEnd(8)}`,
    `  manifest: ${s.manifest.padEnd(6)} blobLink: ${s.blobLink}`,
    `  gc: ${s.gc.padEnd(12)} pusher: ${s.pusher}`,
  ].join("\n");

const registryInvariants: Model<RegistryState>["invariants"] = [
  {
    // CRITICAL: If a blob link exists, the S3 data must exist!
    // Otherwise we have data loss - manifest references non-existent data
    name: "no dangling blob links (S3 data exists)",
    check: (state) => {
      if (state.blobLink === "exists") {
        return state.blobS3 === "exists";
      }
      return true;
    },
  },
  {
    // If a blob link exists, the blob DB record should exist
    name: "no dangling blob links (DB record exists)",
    check: (state) => {
      if (state.blobLink === "exists") {
        return state.blobDB !== "deleted";
      }
      return true;
    },
  },
  {
    // Manifest should only exist if pusher created it
    name: "manifest consistency",
    check: (state) => {
      if (state.manifest === "exists") {
        return state.pusher !== "idle";
      }
      return true;
    },
  },
];

// =============================================================================
// Model 1: Naive GC (has race condition)
// =============================================================================
// GC doesn't re-check for links after marking, leading to potential data loss

console.log("=".repeat(70));
console.log("OCI Registry GC Race Condition - Model Checking");
console.log("=".repeat(70));
console.log();

const naiveGCModel: Model<RegistryState> = {
  init: () => [
    {
      // Initial state: blob exists, no manifest yet, GC is about to run
      blobDB: "exists",
      blobS3: "exists",
      manifest: "none",
      blobLink: "none",
      gc: "idle",
      pusher: "idle",
    },
  ],

  next: (state) => {
    const transitions: Transition<RegistryState>[] = [];

    // =========================================================================
    // GC Worker transitions
    // =========================================================================

    if (state.gc === "idle" && state.blobDB === "exists") {
      // GC marks blob for deletion (assumes no links exist)
      transitions.push({
        action: "GC: mark blob for deletion",
        state: { ...state, blobDB: "marked", gc: "marked_blob" },
      });
    }

    if (state.gc === "marked_blob" && state.blobS3 === "exists") {
      // GC deletes blob from S3 (NAIVE: doesn't re-check for links!)
      transitions.push({
        action: "GC: delete blob from S3",
        state: { ...state, blobS3: "deleted", gc: "deleted_s3" },
      });
    }

    if (state.gc === "deleted_s3" && state.blobDB === "marked") {
      // GC deletes blob record from DB
      transitions.push({
        action: "GC: delete blob from DB",
        state: { ...state, blobDB: "deleted", gc: "deleted_db" },
      });
    }

    // =========================================================================
    // Pusher transitions
    // =========================================================================

    if (state.pusher === "idle" && state.manifest === "none") {
      // Pusher creates manifest record
      transitions.push({
        action: "Pusher: create manifest",
        state: { ...state, manifest: "exists", pusher: "created_manifest" },
      });
    }

    if (
      state.pusher === "created_manifest" &&
      state.blobLink === "none" &&
      state.blobDB !== "deleted"
    ) {
      // Pusher creates blob link (only if blob record still exists)
      // This could be "exists" or "marked" - pusher doesn't know it's marked!
      transitions.push({
        action: "Pusher: create blob link",
        state: { ...state, blobLink: "exists", pusher: "created_link" },
      });
    }

    if (state.pusher === "created_manifest" && state.blobDB === "deleted") {
      // Pusher fails because blob was deleted
      transitions.push({
        action: "Pusher: fail (blob deleted)",
        state: { ...state, pusher: "failed" },
      });
    }

    return transitions;
  },

  invariants: registryInvariants,
};

run("Model 1: NAIVE GC (no re-check for links after marking)", naiveGCModel, {
  maxDepth: 15,
  formatState: formatRegistry,
});

// =============================================================================
// Model 2: Safe GC (pusher rejects marked blobs)
// =============================================================================

const safeGCModel: Model<RegistryState> = {
  ...naiveGCModel,

  next: (state) => {
    const transitions: Transition<RegistryState>[] = [];

    // =========================================================================
    // GC Worker transitions (SAFE version)
    // =========================================================================

    if (state.gc === "idle" && state.blobDB === "exists") {
      // GC marks blob for deletion
      transitions.push({
        action: "GC: mark blob for deletion",
        state: { ...state, blobDB: "marked", gc: "marked_blob" },
      });
    }

    if (state.gc === "marked_blob" && state.blobS3 === "exists") {
      // SAFE: Check if a link appeared before deleting!
      if (state.blobLink === "none") {
        // No link, safe to delete
        transitions.push({
          action: "GC: delete blob from S3 (verified no links)",
          state: { ...state, blobS3: "deleted", gc: "deleted_s3" },
        });
      } else {
        // Link appeared! Abort GC, unmark the blob
        transitions.push({
          action: "GC: abort (link appeared)",
          state: { ...state, blobDB: "exists", gc: "aborted" },
        });
      }
    }

    if (state.gc === "deleted_s3" && state.blobDB === "marked") {
      // GC deletes blob record from DB
      transitions.push({
        action: "GC: delete blob from DB",
        state: { ...state, blobDB: "deleted", gc: "deleted_db" },
      });
    }

    // =========================================================================
    // Pusher transitions (SAFE: reject linking to marked blobs)
    // =========================================================================

    if (state.pusher === "idle" && state.manifest === "none") {
      transitions.push({
        action: "Pusher: create manifest",
        state: { ...state, manifest: "exists", pusher: "created_manifest" },
      });
    }

    if (state.pusher === "created_manifest" && state.blobLink === "none") {
      if (state.blobDB === "exists") {
        // Only link to blobs that are NOT marked for deletion
        transitions.push({
          action: "Pusher: create blob link",
          state: { ...state, blobLink: "exists", pusher: "created_link" },
        });
      } else {
        // Blob is marked or deleted - fail
        transitions.push({
          action: "Pusher: fail (blob marked/deleted)",
          state: { ...state, pusher: "failed" },
        });
      }
    }

    return transitions;
  },
};

run("Model 2: SAFE GC (pusher rejects marked blobs)", safeGCModel, {
  maxDepth: 15,
  formatState: formatRegistry,
});

// =============================================================================
// Model 3: Still buggy - TOCTOU between check and delete
// =============================================================================

// This models what happens if the "check for links" and "delete from S3"
// are separate operations that can be interleaved

type GCPhaseTOCTOU =
  | "idle"
  | "marked_blob"
  | "checked_no_links" // checked, no links found
  | "deleted_s3"
  | "deleted_db"
  | "aborted";

interface RegistryStateTOCTOU {
  blobDB: BlobDBState;
  blobS3: BlobS3State;
  manifest: ManifestState;
  blobLink: BlobLinkState;
  gc: GCPhaseTOCTOU;
  pusher: PusherPhase;
}

const formatRegistryTOCTOU = (s: RegistryStateTOCTOU) =>
  [
    `  blobDB: ${s.blobDB.padEnd(8)} blobS3: ${s.blobS3.padEnd(8)}`,
    `  manifest: ${s.manifest.padEnd(6)} blobLink: ${s.blobLink}`,
    `  gc: ${s.gc.padEnd(16)} pusher: ${s.pusher}`,
  ].join("\n");

const toctouGCModel: Model<RegistryStateTOCTOU> = {
  init: () => [
    {
      blobDB: "exists",
      blobS3: "exists",
      manifest: "none",
      blobLink: "none",
      gc: "idle",
      pusher: "idle",
    },
  ],

  next: (state) => {
    const transitions: Transition<RegistryStateTOCTOU>[] = [];

    // =========================================================================
    // GC Worker with TOCTOU vulnerability
    // =========================================================================

    if (state.gc === "idle" && state.blobDB === "exists") {
      transitions.push({
        action: "GC: mark blob for deletion",
        state: { ...state, blobDB: "marked", gc: "marked_blob" },
      });
    }

    if (state.gc === "marked_blob") {
      // Check for links (separate step!)
      if (state.blobLink === "none") {
        transitions.push({
          action: "GC: check for links (none found)",
          state: { ...state, gc: "checked_no_links" },
        });
      } else {
        transitions.push({
          action: "GC: check for links (found, abort)",
          state: { ...state, blobDB: "exists", gc: "aborted" },
        });
      }
    }

    if (state.gc === "checked_no_links" && state.blobS3 === "exists") {
      // Delete from S3 (but link might have appeared since check!)
      transitions.push({
        action: "GC: delete blob from S3",
        state: { ...state, blobS3: "deleted", gc: "deleted_s3" },
      });
    }

    if (state.gc === "deleted_s3" && state.blobDB === "marked") {
      transitions.push({
        action: "GC: delete blob from DB",
        state: { ...state, blobDB: "deleted", gc: "deleted_db" },
      });
    }

    // =========================================================================
    // Pusher transitions
    // =========================================================================

    if (state.pusher === "idle" && state.manifest === "none") {
      transitions.push({
        action: "Pusher: create manifest",
        state: { ...state, manifest: "exists", pusher: "created_manifest" },
      });
    }

    if (
      state.pusher === "created_manifest" &&
      state.blobLink === "none" &&
      state.blobDB !== "deleted"
    ) {
      transitions.push({
        action: "Pusher: create blob link",
        state: { ...state, blobLink: "exists", pusher: "created_link" },
      });
    }

    if (state.pusher === "created_manifest" && state.blobDB === "deleted") {
      transitions.push({
        action: "Pusher: fail (blob deleted)",
        state: { ...state, pusher: "failed" },
      });
    }

    return transitions;
  },

  invariants: [
    {
      name: "no dangling blob links (S3 data exists)",
      check: (state) => {
        if (state.blobLink === "exists") {
          return state.blobS3 === "exists";
        }
        return true;
      },
    },
    {
      name: "no dangling blob links (DB record exists)",
      check: (state) => {
        if (state.blobLink === "exists") {
          return state.blobDB !== "deleted";
        }
        return true;
      },
    },
  ],
};

run("Model 3: TOCTOU BUG (check and delete not atomic)", toctouGCModel, {
  maxDepth: 15,
  formatState: formatRegistryTOCTOU,
});

// =============================================================================
// Model 4: Fixed with database transaction / lock
// =============================================================================

// The fix: pusher must acquire a lock on the blob before creating a link,
// and GC must hold the lock while checking + deleting

type GCPhaseLocked =
  | "idle"
  | "marked_blob"
  | "acquired_lock" // holding lock
  | "deleted_s3"
  | "deleted_db"
  | "waiting_lock" // waiting for lock
  | "aborted";

type PusherPhaseLocked =
  | "idle"
  | "created_manifest"
  | "acquired_lock" // holding lock on blob
  | "created_link"
  | "failed"
  | "waiting_lock";

interface RegistryStateLocked {
  blobDB: BlobDBState;
  blobS3: BlobS3State;
  manifest: ManifestState;
  blobLink: BlobLinkState;
  gc: GCPhaseLocked;
  pusher: PusherPhaseLocked;
  lockHolder: "none" | "gc" | "pusher";
}

const formatRegistryLocked = (s: RegistryStateLocked) =>
  [
    `  blobDB: ${s.blobDB.padEnd(8)} blobS3: ${s.blobS3.padEnd(8)} lock: ${
      s.lockHolder
    }`,
    `  manifest: ${s.manifest.padEnd(6)} blobLink: ${s.blobLink}`,
    `  gc: ${s.gc.padEnd(14)} pusher: ${s.pusher}`,
  ].join("\n");

const lockedGCModel: Model<RegistryStateLocked> = {
  init: () => [
    {
      blobDB: "exists",
      blobS3: "exists",
      manifest: "none",
      blobLink: "none",
      gc: "idle",
      pusher: "idle",
      lockHolder: "none",
    },
  ],

  next: (state) => {
    const transitions: Transition<RegistryStateLocked>[] = [];

    // =========================================================================
    // GC Worker with locking
    // =========================================================================

    if (state.gc === "idle" && state.blobDB === "exists") {
      transitions.push({
        action: "GC: mark blob for deletion",
        state: { ...state, blobDB: "marked", gc: "marked_blob" },
      });
    }

    if (state.gc === "marked_blob") {
      if (state.lockHolder === "none") {
        // Acquire lock and check for links atomically
        if (state.blobLink === "none") {
          transitions.push({
            action: "GC: acquire lock (no links, proceeding)",
            state: { ...state, gc: "acquired_lock", lockHolder: "gc" },
          });
        } else {
          transitions.push({
            action: "GC: found link, abort",
            state: { ...state, blobDB: "exists", gc: "aborted" },
          });
        }
      }
      // If lock is held by pusher, GC waits (modeled by not having a transition)
    }

    if (
      state.gc === "acquired_lock" &&
      state.blobS3 === "exists" &&
      state.lockHolder === "gc"
    ) {
      transitions.push({
        action: "GC: delete blob from S3 (holding lock)",
        state: { ...state, blobS3: "deleted", gc: "deleted_s3" },
      });
    }

    if (
      state.gc === "deleted_s3" &&
      state.blobDB === "marked" &&
      state.lockHolder === "gc"
    ) {
      // Delete from DB and release lock
      transitions.push({
        action: "GC: delete blob from DB, release lock",
        state: {
          ...state,
          blobDB: "deleted",
          gc: "deleted_db",
          lockHolder: "none",
        },
      });
    }

    // =========================================================================
    // Pusher with locking
    // =========================================================================

    if (state.pusher === "idle" && state.manifest === "none") {
      transitions.push({
        action: "Pusher: create manifest",
        state: { ...state, manifest: "exists", pusher: "created_manifest" },
      });
    }

    if (state.pusher === "created_manifest" && state.blobLink === "none") {
      if (state.blobDB === "deleted") {
        transitions.push({
          action: "Pusher: fail (blob deleted)",
          state: { ...state, pusher: "failed" },
        });
      } else if (state.lockHolder === "none") {
        // Acquire lock on blob before creating link
        transitions.push({
          action: "Pusher: acquire lock on blob",
          state: { ...state, pusher: "acquired_lock", lockHolder: "pusher" },
        });
      }
      // If GC holds lock, pusher waits
    }

    if (
      state.pusher === "acquired_lock" &&
      state.lockHolder === "pusher" &&
      state.blobLink === "none"
    ) {
      if (state.blobDB === "deleted" || state.blobS3 === "deleted") {
        // Blob was deleted, fail and release lock
        transitions.push({
          action: "Pusher: fail (blob deleted), release lock",
          state: { ...state, pusher: "failed", lockHolder: "none" },
        });
      } else {
        // Create link and release lock
        transitions.push({
          action: "Pusher: create blob link, release lock",
          state: {
            ...state,
            blobLink: "exists",
            pusher: "created_link",
            lockHolder: "none",
          },
        });
      }
    }

    return transitions;
  },

  invariants: [
    {
      name: "no dangling blob links (S3 data exists)",
      check: (state) => {
        if (state.blobLink === "exists") {
          return state.blobS3 === "exists";
        }
        return true;
      },
    },
    {
      name: "no dangling blob links (DB record exists)",
      check: (state) => {
        if (state.blobLink === "exists") {
          return state.blobDB !== "deleted";
        }
        return true;
      },
    },
    {
      name: "lock holder consistency",
      check: (state) => {
        if (state.lockHolder === "gc") {
          return state.gc === "acquired_lock" || state.gc === "deleted_s3";
        }
        if (state.lockHolder === "pusher") {
          return state.pusher === "acquired_lock";
        }
        return true;
      },
    },
  ],
};

run(
  "Model 4: FIXED with lock (pusher acquires lock before linking)",
  lockedGCModel,
  {
    maxDepth: 15,
    formatState: formatRegistryLocked,
  }
);

console.log("=".repeat(70));
console.log("Summary:");
console.log(
  "  Model 1 (Naive):   Race condition - GC deletes blob after link created"
);
console.log("  Model 2 (Safe):    Fixed by pusher rejecting marked blobs");
console.log("  Model 3 (TOCTOU):  Still buggy - check and delete not atomic");
console.log("  Model 4 (Locked):  Fixed with proper locking");
console.log("=".repeat(70));
