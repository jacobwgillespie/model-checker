import { run, type Model, type Transition } from "./checker";

// =============================================================================
// Example: Two processes competing for a mutex
// =============================================================================

type ProcessState = "idle" | "waiting" | "critical";

interface MutexState {
  // State of each process (by index)
  processes: [ProcessState, ProcessState];
  // Which process holds the lock (-1 = no one)
  lockHolder: -1 | 0 | 1;
}

const formatMutex = (s: MutexState) =>
  `  processes: [${s.processes.join(", ")}], lock: ${s.lockHolder}`;

const mutexModel: Model<MutexState> = {
  init: () => [
    {
      processes: ["idle", "idle"],
      lockHolder: -1,
    },
  ],

  next: (state) => {
    const transitions: Transition<MutexState>[] = [];

    for (const pid of [0, 1] as const) {
      const proc = state.processes[pid];

      if (proc === "idle") {
        // Process can start trying to acquire the lock
        const newProcesses = [...state.processes] as [
          ProcessState,
          ProcessState
        ];
        newProcesses[pid] = "waiting";
        transitions.push({
          action: `P${pid}: request lock`,
          state: { ...state, processes: newProcesses },
        });
      }

      if (proc === "waiting" && state.lockHolder === -1) {
        // Process can acquire the lock if it's free
        const newProcesses = [...state.processes] as [
          ProcessState,
          ProcessState
        ];
        newProcesses[pid] = "critical";
        transitions.push({
          action: `P${pid}: acquire lock`,
          state: { processes: newProcesses, lockHolder: pid },
        });
      }

      if (proc === "critical" && state.lockHolder === pid) {
        // Process can release the lock
        const newProcesses = [...state.processes] as [
          ProcessState,
          ProcessState
        ];
        newProcesses[pid] = "idle";
        transitions.push({
          action: `P${pid}: release lock`,
          state: { processes: newProcesses, lockHolder: -1 },
        });
      }
    }

    return transitions;
  },

  invariants: [
    {
      name: "mutual exclusion",
      check: (state) => {
        // At most one process in critical section
        const inCritical = state.processes.filter(
          (p) => p === "critical"
        ).length;
        return inCritical <= 1;
      },
    },
    {
      name: "lock holder consistency",
      check: (state) => {
        // If someone holds the lock, they must be in critical section
        if (state.lockHolder === -1) return true;
        return state.processes[state.lockHolder] === "critical";
      },
    },
  ],

  // Symmetry: processes 0 and 1 are interchangeable
  // Map to canonical form where process states are sorted
  symmetry: (state) => {
    // If process states are the same, or if there's a lock holder, don't swap
    if (state.lockHolder !== -1) return state;
    if (state.processes[0] === state.processes[1]) return state;

    // Canonical form: sort process states alphabetically
    const [p0, p1] = state.processes;
    if (p0 > p1) {
      return {
        processes: [p1, p0] as [ProcessState, ProcessState],
        lockHolder: -1,
      };
    }
    return state;
  },
};

run("Mutex model (correct)", mutexModel, {
  maxDepth: 20,
  formatState: formatMutex,
});

// =============================================================================
// Example 2: Buggy mutex that violates mutual exclusion
// =============================================================================

const buggyMutexModel: Model<MutexState> = {
  ...mutexModel,

  next: (state) => {
    const transitions: Transition<MutexState>[] = [];

    for (const pid of [0, 1] as const) {
      const proc = state.processes[pid];

      if (proc === "idle") {
        const newProcesses = [...state.processes] as [
          ProcessState,
          ProcessState
        ];
        newProcesses[pid] = "waiting";
        transitions.push({
          action: `P${pid}: request lock`,
          state: { ...state, processes: newProcesses },
        });
      }

      if (proc === "waiting") {
        // BUG: Don't check if lock is free!
        const newProcesses = [...state.processes] as [
          ProcessState,
          ProcessState
        ];
        newProcesses[pid] = "critical";
        transitions.push({
          action: `P${pid}: acquire lock (buggy!)`,
          state: { processes: newProcesses, lockHolder: pid },
        });
      }

      if (proc === "critical") {
        const newProcesses = [...state.processes] as [
          ProcessState,
          ProcessState
        ];
        newProcesses[pid] = "idle";
        transitions.push({
          action: `P${pid}: release lock`,
          state: { processes: newProcesses, lockHolder: -1 },
        });
      }
    }

    return transitions;
  },
};

run("BUGGY mutex model (allows both to enter critical)", buggyMutexModel, {
  maxDepth: 20,
  formatState: formatMutex,
});

// =============================================================================
// Example 3: Bank transfer with pruning
// =============================================================================

interface BankState {
  accounts: [number, number];
}

const bankModel: Model<BankState> = {
  init: () => [{ accounts: [10, 10] }],

  next: (state) => {
    const transitions: Transition<BankState>[] = [];

    // Transfer from account 0 to account 1
    for (let amount = 1; amount <= state.accounts[0]; amount++) {
      transitions.push({
        action: `transfer $${amount} from A0 to A1`,
        state: {
          accounts: [state.accounts[0] - amount, state.accounts[1] + amount],
        },
      });
    }

    // Transfer from account 1 to account 0
    for (let amount = 1; amount <= state.accounts[1]; amount++) {
      transitions.push({
        action: `transfer $${amount} from A1 to A0`,
        state: {
          accounts: [state.accounts[0] + amount, state.accounts[1] - amount],
        },
      });
    }

    return transitions;
  },

  invariants: [
    {
      name: "total money conserved",
      check: (state) => state.accounts[0] + state.accounts[1] === 20,
    },
    {
      name: "no negative balances",
      check: (state) => state.accounts[0] >= 0 && state.accounts[1] >= 0,
    },
  ],

  // Prune: don't explore states where one account has more than $15
  // (arbitrary constraint to reduce state space)
  prune: (state) => state.accounts[0] <= 15 && state.accounts[1] <= 15,

  // Symmetry: accounts are interchangeable, canonical form has smaller first
  symmetry: (state) => {
    const [a, b] = state.accounts;
    if (a > b) {
      return { accounts: [b, a] };
    }
    return state;
  },
};

run("Bank transfer model (with pruning)", bankModel, {
  maxDepth: 30,
  formatState: (s) => `  accounts: [${s.accounts.join(", ")}]`,
});
