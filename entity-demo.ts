import {
  run,
  entity,
  actorModel,
  compose,
  serial,
  when,
  oneOf,
  type Model,
} from "./checker";

// =============================================================================
// Demo 1: Entity-based counter with guards
// =============================================================================

interface CounterState {
  count: number;
}

const counterActions = entity<CounterState>({
  increment: (s) => {
    when(s.count < 5); // Guard: can only increment if < 5
    return { ...s, count: s.count + 1 };
  },

  decrement: (s) => {
    when(s.count > 0); // Guard: can only decrement if > 0
    return { ...s, count: s.count - 1 };
  },

  double: (s) => {
    when(s.count > 0 && s.count <= 2); // Guard: only small values
    return { ...s, count: s.count * 2 };
  },
});

const counterModel = actorModel<CounterState>({
  init: () => [{ count: 0 }],
  actions: counterActions,
  invariants: [
    { name: "count >= 0", check: (s) => s.count >= 0 },
    { name: "count <= 5", check: (s) => s.count <= 5 },
  ],
});

run("Demo 1: Entity-based counter with guards (when)", counterModel, {
  maxDepth: 10,
  formatState: (s) => `  count: ${s.count}`,
});

// =============================================================================
// Demo 2: Bank transfer with serial (non-atomic) updates
// =============================================================================

interface BankState {
  accounts: [number, number];
  inTransfer: boolean;
}

const bankActions = entity<BankState>({
  // Atomic transfer (happens in one step)
  atomicTransfer: (s) => {
    when(!s.inTransfer);
    when(s.accounts[0] >= 10);
    return {
      ...s,
      accounts: [s.accounts[0] - 10, s.accounts[1] + 10] as [number, number],
    };
  },

  // Serial transfer (two steps, can be interleaved)
  serialTransfer: (s) => {
    when(!s.inTransfer);
    when(s.accounts[0] >= 10);
    return serial(s)
      .step("debit account 0", (st) => ({
        ...st,
        accounts: [st.accounts[0] - 10, st.accounts[1]] as [number, number],
        inTransfer: true,
      }))
      .step("credit account 1", (st) => ({
        ...st,
        accounts: [st.accounts[0], st.accounts[1] + 10] as [number, number],
        inTransfer: false,
      }))
      .done();
  },
});

const bankModel = actorModel<BankState>({
  init: () => [{ accounts: [100, 100], inTransfer: false }],
  actions: bankActions,
  invariants: [
    {
      name: "no negative balance",
      check: (s) => s.accounts[0] >= 0 && s.accounts[1] >= 0,
    },
    {
      name: "total conserved (when not in transfer)",
      check: (s) => s.inTransfer || s.accounts[0] + s.accounts[1] === 200,
    },
  ],
  // Limit exploration by pruning deep states
  prune: (s) => s.accounts[0] >= 50 && s.accounts[1] <= 150,
});

run("Demo 2: Bank transfer with serial updates", bankModel, {
  maxDepth: 8,
  formatState: (s) =>
    `  accounts: [${s.accounts.join(", ")}], inTransfer: ${s.inTransfer}`,
});

// =============================================================================
// Demo 3: Multiple actors with compose()
// =============================================================================

interface SharedState {
  value: number;
  actor1Active: boolean;
  actor2Active: boolean;
}

const actor1 = entity<SharedState>({
  "actor1:read": (s) => {
    when(s.actor1Active);
    return s; // No change, just "reads"
  },
  "actor1:increment": (s) => {
    when(s.actor1Active);
    return { ...s, value: s.value + 1 };
  },
  "actor1:deactivate": (s) => {
    when(s.actor1Active);
    return { ...s, actor1Active: false };
  },
});

const actor2 = entity<SharedState>({
  "actor2:decrement": (s) => {
    when(s.actor2Active);
    when(s.value > 0); // Guard: only if value > 0
    return { ...s, value: s.value - 1 };
  },
  "actor2:deactivate": (s) => {
    when(s.actor2Active);
    return { ...s, actor2Active: false };
  },
});

const multiActorModel = actorModel<SharedState>({
  init: () => [{ value: 5, actor1Active: true, actor2Active: true }],
  actions: compose(actor1, actor2),
  invariants: [
    { name: "value >= 0", check: (s) => s.value >= 0 },
    { name: "value <= 20", check: (s) => s.value <= 20 },
  ],
});

run("Demo 3: Multiple actors composed together", multiActorModel, {
  maxDepth: 6,
  formatState: (s) =>
    `  value: ${s.value}, actor1: ${s.actor1Active}, actor2: ${s.actor2Active}`,
});

// =============================================================================
// Demo 4: Guards with oneOf (mixing both)
// =============================================================================

interface ResourceState {
  available: number;
  allocated: number[];
}

const resourceModel: Model<ResourceState> = {
  init: () => [{ available: 3, allocated: [] }],

  next: (state) => {
    const action = oneOf(["allocate", "free"] as const);

    if (action === "allocate") {
      when(state.available > 0); // Guard: must have resources
      const amount = oneOf([1, 2].filter((n) => n <= state.available));
      return {
        action: `allocate ${amount}`,
        state: {
          available: state.available - amount,
          allocated: [...state.allocated, amount],
        },
      };
    } else {
      when(state.allocated.length > 0); // Guard: must have allocated
      const idx = oneOf(state.allocated.map((_, i) => i));
      const amount = state.allocated[idx];
      return {
        action: `free ${amount}`,
        state: {
          available: state.available + amount,
          allocated: state.allocated.filter((_, i) => i !== idx),
        },
      };
    }
  },

  invariants: [
    {
      name: "total resources conserved",
      check: (s) => s.available + s.allocated.reduce((a, b) => a + b, 0) === 3,
    },
    { name: "no negative available", check: (s) => s.available >= 0 },
  ],
};

run("Demo 4: Mixing when() guards with oneOf() choices", resourceModel, {
  maxDepth: 8,
  formatState: (s) =>
    `  available: ${s.available}, allocated: [${s.allocated.join(", ")}]`,
});

// =============================================================================
// Demo 5: Using when() to filter oneOf values
// =============================================================================

interface FilterState {
  items: number[];
}

const filterModel: Model<FilterState> = {
  init: () => [{ items: [1, 2, 3] }],

  next: (state) => {
    // Only pick even items - when list has no evens, path is abandoned
    const evenItems = state.items.filter((x) => x % 2 === 0);
    const item = oneOf(evenItems); // Will throw GuardFailed if empty!

    return {
      action: `remove ${item}`,
      state: { items: state.items.filter((x) => x !== item) },
    };
  },

  invariants: [{ name: "always true", check: () => true }],
};

run("Demo 5: Empty oneOf (all choices filtered out)", filterModel, {
  maxDepth: 5,
  formatState: (s) => `  items: [${s.items.join(", ")}]`,
});
console.log("  (Note: paths with no even items are automatically pruned)");
