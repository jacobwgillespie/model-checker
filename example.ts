import {actorModel, compose, entity, run, when} from './checker'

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

type BlobDBState = 'exists' | 'marked' | 'deleted'
type BlobS3State = 'exists' | 'deleted'
type ManifestState = 'none' | 'exists'
type BlobLinkState = 'none' | 'exists'

// GC worker phases
type GCPhase =
  | 'idle'
  | 'marked_blob' // marked blob for deletion
  | 'deleted_s3' // deleted from S3
  | 'deleted_db' // deleted from DB (done)
  | 'aborted' // aborted because link appeared

// Pusher phases
type PusherPhase =
  | 'idle'
  | 'created_manifest' // created manifest record
  | 'created_link' // created blob link (done)
  | 'failed' // failed because blob was deleted

interface RegistryState {
  blobDB: BlobDBState
  blobS3: BlobS3State
  manifest: ManifestState
  blobLink: BlobLinkState
  gc: GCPhase
  pusher: PusherPhase
}

const formatRegistry = (s: RegistryState) =>
  [
    `  blobDB: ${s.blobDB.padEnd(8)} blobS3: ${s.blobS3.padEnd(8)}`,
    `  manifest: ${s.manifest.padEnd(6)} blobLink: ${s.blobLink}`,
    `  gc: ${s.gc.padEnd(12)} pusher: ${s.pusher}`,
  ].join('\n')

const registryInvariants = [
  {
    // CRITICAL: If a blob link exists, the S3 data must exist!
    name: 'no dangling blob links (S3 data exists)',
    check: (s: RegistryState) => (s.blobLink === 'exists' ? s.blobS3 === 'exists' : true),
  },
  {
    name: 'no dangling blob links (DB record exists)',
    check: (s: RegistryState) => (s.blobLink === 'exists' ? s.blobDB !== 'deleted' : true),
  },
  {
    name: 'manifest consistency',
    check: (s: RegistryState) => (s.manifest === 'exists' ? s.pusher !== 'idle' : true),
  },
]

const initialState: RegistryState = {
  blobDB: 'exists',
  blobS3: 'exists',
  manifest: 'none',
  blobLink: 'none',
  gc: 'idle',
  pusher: 'idle',
}

console.log('='.repeat(70))
console.log('OCI Registry GC Race Condition - Model Checking')
console.log('='.repeat(70))
console.log()

// =============================================================================
// Model 1: Naive GC (has race condition)
// =============================================================================
// GC doesn't re-check for links after marking, leading to potential data loss

const naiveGC = entity<RegistryState>({
  'GC: mark blob for deletion': (s) => {
    when(s.gc === 'idle' && s.blobDB === 'exists')
    s.blobDB = 'marked'
    s.gc = 'marked_blob'
  },
  'GC: delete blob from S3': (s) => {
    when(s.gc === 'marked_blob' && s.blobS3 === 'exists')
    // NAIVE: doesn't re-check for links!
    s.blobS3 = 'deleted'
    s.gc = 'deleted_s3'
  },
  'GC: delete blob from DB': (s) => {
    when(s.gc === 'deleted_s3' && s.blobDB === 'marked')
    s.blobDB = 'deleted'
    s.gc = 'deleted_db'
  },
})

const naivePusher = entity<RegistryState>({
  'Pusher: create manifest': (s) => {
    when(s.pusher === 'idle' && s.manifest === 'none')
    s.manifest = 'exists'
    s.pusher = 'created_manifest'
  },
  'Pusher: create blob link': (s) => {
    when(s.pusher === 'created_manifest' && s.blobLink === 'none' && s.blobDB !== 'deleted')
    // This could be "exists" or "marked" - pusher doesn't know it's marked!
    s.blobLink = 'exists'
    s.pusher = 'created_link'
  },
  'Pusher: fail (blob deleted)': (s) => {
    when(s.pusher === 'created_manifest' && s.blobDB === 'deleted')
    s.pusher = 'failed'
  },
})

run(
  'Model 1: NAIVE GC (no re-check for links after marking)',
  actorModel({
    init: () => [initialState],
    actions: compose(naiveGC, naivePusher),
    invariants: registryInvariants,
  }),
  {maxDepth: 15, formatState: formatRegistry},
)

// =============================================================================
// Model 2: Safe GC (pusher rejects marked blobs)
// =============================================================================

const safeGC = entity<RegistryState>({
  'GC: mark blob for deletion': (s) => {
    when(s.gc === 'idle' && s.blobDB === 'exists')
    s.blobDB = 'marked'
    s.gc = 'marked_blob'
  },
  'GC: delete blob from S3 (verified no links)': (s) => {
    when(s.gc === 'marked_blob' && s.blobS3 === 'exists' && s.blobLink === 'none')
    s.blobS3 = 'deleted'
    s.gc = 'deleted_s3'
  },
  'GC: abort (link appeared)': (s) => {
    when(s.gc === 'marked_blob' && s.blobLink === 'exists')
    s.blobDB = 'exists'
    s.gc = 'aborted'
  },
  'GC: delete blob from DB': (s) => {
    when(s.gc === 'deleted_s3' && s.blobDB === 'marked')
    s.blobDB = 'deleted'
    s.gc = 'deleted_db'
  },
})

const safePusher = entity<RegistryState>({
  'Pusher: create manifest': (s) => {
    when(s.pusher === 'idle' && s.manifest === 'none')
    s.manifest = 'exists'
    s.pusher = 'created_manifest'
  },
  'Pusher: create blob link': (s) => {
    // SAFE: Only link to blobs that are NOT marked for deletion
    when(s.pusher === 'created_manifest' && s.blobLink === 'none' && s.blobDB === 'exists')
    s.blobLink = 'exists'
    s.pusher = 'created_link'
  },
  'Pusher: fail (blob marked/deleted)': (s) => {
    when(s.pusher === 'created_manifest' && s.blobLink === 'none' && s.blobDB !== 'exists')
    s.pusher = 'failed'
  },
})

run(
  'Model 2: SAFE GC (pusher rejects marked blobs)',
  actorModel({
    init: () => [initialState],
    actions: compose(safeGC, safePusher),
    invariants: registryInvariants,
  }),
  {maxDepth: 15, formatState: formatRegistry},
)

// =============================================================================
// Model 3: Still buggy - TOCTOU between check and delete
// =============================================================================

type GCPhaseTOCTOU =
  | 'idle'
  | 'marked_blob'
  | 'checked_no_links' // checked, no links found
  | 'deleted_s3'
  | 'deleted_db'
  | 'aborted'

interface RegistryStateTOCTOU {
  blobDB: BlobDBState
  blobS3: BlobS3State
  manifest: ManifestState
  blobLink: BlobLinkState
  gc: GCPhaseTOCTOU
  pusher: PusherPhase
}

const formatRegistryTOCTOU = (s: RegistryStateTOCTOU) =>
  [
    `  blobDB: ${s.blobDB.padEnd(8)} blobS3: ${s.blobS3.padEnd(8)}`,
    `  manifest: ${s.manifest.padEnd(6)} blobLink: ${s.blobLink}`,
    `  gc: ${s.gc.padEnd(16)} pusher: ${s.pusher}`,
  ].join('\n')

const toctouGC = entity<RegistryStateTOCTOU>({
  'GC: mark blob for deletion': (s) => {
    when(s.gc === 'idle' && s.blobDB === 'exists')
    s.blobDB = 'marked'
    s.gc = 'marked_blob'
  },
  'GC: check for links (none found)': (s) => {
    when(s.gc === 'marked_blob' && s.blobLink === 'none')
    s.gc = 'checked_no_links'
  },
  'GC: check for links (found, abort)': (s) => {
    when(s.gc === 'marked_blob' && s.blobLink === 'exists')
    s.blobDB = 'exists'
    s.gc = 'aborted'
  },
  'GC: delete blob from S3': (s) => {
    // TOCTOU: link might have appeared since check!
    when(s.gc === 'checked_no_links' && s.blobS3 === 'exists')
    s.blobS3 = 'deleted'
    s.gc = 'deleted_s3'
  },
  'GC: delete blob from DB': (s) => {
    when(s.gc === 'deleted_s3' && s.blobDB === 'marked')
    s.blobDB = 'deleted'
    s.gc = 'deleted_db'
  },
})

const toctouPusher = entity<RegistryStateTOCTOU>({
  'Pusher: create manifest': (s) => {
    when(s.pusher === 'idle' && s.manifest === 'none')
    s.manifest = 'exists'
    s.pusher = 'created_manifest'
  },
  'Pusher: create blob link': (s) => {
    when(s.pusher === 'created_manifest' && s.blobLink === 'none' && s.blobDB !== 'deleted')
    s.blobLink = 'exists'
    s.pusher = 'created_link'
  },
  'Pusher: fail (blob deleted)': (s) => {
    when(s.pusher === 'created_manifest' && s.blobDB === 'deleted')
    s.pusher = 'failed'
  },
})

run(
  'Model 3: TOCTOU BUG (check and delete not atomic)',
  actorModel({
    init: () => [{...initialState, gc: 'idle' as GCPhaseTOCTOU}],
    actions: compose(toctouGC, toctouPusher),
    invariants: [
      {
        name: 'no dangling blob links (S3 data exists)',
        check: (s: RegistryStateTOCTOU) => (s.blobLink === 'exists' ? s.blobS3 === 'exists' : true),
      },
      {
        name: 'no dangling blob links (DB record exists)',
        check: (s: RegistryStateTOCTOU) => (s.blobLink === 'exists' ? s.blobDB !== 'deleted' : true),
      },
    ],
  }),
  {maxDepth: 15, formatState: formatRegistryTOCTOU},
)

// =============================================================================
// Model 4: Fixed with database transaction / lock
// =============================================================================

type GCPhaseLocked = 'idle' | 'marked_blob' | 'acquired_lock' | 'deleted_s3' | 'deleted_db' | 'aborted'

type PusherPhaseLocked = 'idle' | 'created_manifest' | 'acquired_lock' | 'created_link' | 'failed'

interface RegistryStateLocked {
  blobDB: BlobDBState
  blobS3: BlobS3State
  manifest: ManifestState
  blobLink: BlobLinkState
  gc: GCPhaseLocked
  pusher: PusherPhaseLocked
  lockHolder: 'none' | 'gc' | 'pusher'
}

const formatRegistryLocked = (s: RegistryStateLocked) =>
  [
    `  blobDB: ${s.blobDB.padEnd(8)} blobS3: ${s.blobS3.padEnd(8)} lock: ${s.lockHolder}`,
    `  manifest: ${s.manifest.padEnd(6)} blobLink: ${s.blobLink}`,
    `  gc: ${s.gc.padEnd(14)} pusher: ${s.pusher}`,
  ].join('\n')

const lockedGC = entity<RegistryStateLocked>({
  'GC: mark blob for deletion': (s) => {
    when(s.gc === 'idle' && s.blobDB === 'exists')
    s.blobDB = 'marked'
    s.gc = 'marked_blob'
  },
  'GC: acquire lock (no links, proceeding)': (s) => {
    when(s.gc === 'marked_blob' && s.lockHolder === 'none' && s.blobLink === 'none')
    s.gc = 'acquired_lock'
    s.lockHolder = 'gc'
  },
  'GC: found link, abort': (s) => {
    when(s.gc === 'marked_blob' && s.blobLink === 'exists')
    s.blobDB = 'exists'
    s.gc = 'aborted'
  },
  'GC: delete blob from S3 (holding lock)': (s) => {
    when(s.gc === 'acquired_lock' && s.blobS3 === 'exists' && s.lockHolder === 'gc')
    s.blobS3 = 'deleted'
    s.gc = 'deleted_s3'
  },
  'GC: delete blob from DB, release lock': (s) => {
    when(s.gc === 'deleted_s3' && s.blobDB === 'marked' && s.lockHolder === 'gc')
    s.blobDB = 'deleted'
    s.gc = 'deleted_db'
    s.lockHolder = 'none'
  },
})

const lockedPusher = entity<RegistryStateLocked>({
  'Pusher: create manifest': (s) => {
    when(s.pusher === 'idle' && s.manifest === 'none')
    s.manifest = 'exists'
    s.pusher = 'created_manifest'
  },
  'Pusher: fail (blob deleted)': (s) => {
    when(s.pusher === 'created_manifest' && s.blobLink === 'none' && s.blobDB === 'deleted')
    s.pusher = 'failed'
  },
  'Pusher: acquire lock on blob': (s) => {
    when(s.pusher === 'created_manifest' && s.blobLink === 'none' && s.blobDB !== 'deleted' && s.lockHolder === 'none')
    s.pusher = 'acquired_lock'
    s.lockHolder = 'pusher'
  },
  'Pusher: fail (blob deleted), release lock': (s) => {
    when(
      s.pusher === 'acquired_lock' && s.lockHolder === 'pusher' && (s.blobDB === 'deleted' || s.blobS3 === 'deleted'),
    )
    s.pusher = 'failed'
    s.lockHolder = 'none'
  },
  'Pusher: create blob link, release lock': (s) => {
    when(
      s.pusher === 'acquired_lock' &&
        s.lockHolder === 'pusher' &&
        s.blobLink === 'none' &&
        s.blobDB !== 'deleted' &&
        s.blobS3 === 'exists',
    )
    s.blobLink = 'exists'
    s.pusher = 'created_link'
    s.lockHolder = 'none'
  },
})

run(
  'Model 4: FIXED with lock (pusher acquires lock before linking)',
  actorModel({
    init: () => [
      {
        blobDB: 'exists' as BlobDBState,
        blobS3: 'exists' as BlobS3State,
        manifest: 'none' as ManifestState,
        blobLink: 'none' as BlobLinkState,
        gc: 'idle' as GCPhaseLocked,
        pusher: 'idle' as PusherPhaseLocked,
        lockHolder: 'none' as const,
      },
    ],
    actions: compose(lockedGC, lockedPusher),
    invariants: [
      {
        name: 'no dangling blob links (S3 data exists)',
        check: (s: RegistryStateLocked) => (s.blobLink === 'exists' ? s.blobS3 === 'exists' : true),
      },
      {
        name: 'no dangling blob links (DB record exists)',
        check: (s: RegistryStateLocked) => (s.blobLink === 'exists' ? s.blobDB !== 'deleted' : true),
      },
      {
        name: 'lock holder consistency',
        check: (s: RegistryStateLocked) => {
          if (s.lockHolder === 'gc') {
            return s.gc === 'acquired_lock' || s.gc === 'deleted_s3'
          }
          if (s.lockHolder === 'pusher') {
            return s.pusher === 'acquired_lock'
          }
          return true
        },
      },
    ],
  }),
  {maxDepth: 15, formatState: formatRegistryLocked},
)

console.log('='.repeat(70))
console.log('Summary:')
console.log('  Model 1 (Naive):   Race condition - GC deletes blob after link created')
console.log('  Model 2 (Safe):    Fixed by pusher rejecting marked blobs')
console.log('  Model 3 (TOCTOU):  Still buggy - check and delete not atomic')
console.log('  Model 4 (Locked):  Fixed with proper locking')
console.log('='.repeat(70))
