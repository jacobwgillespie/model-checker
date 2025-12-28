import { run, oneOf, type Model } from "./checker";

// =============================================================================
// Demo: Using oneOf() for non-deterministic choices
// =============================================================================

interface CounterState {
  count: number;
}

// Example 1: Simple counter with non-deterministic steps
const counterModel: Model<CounterState> = {
  init: () => [{ count: 0 }],

  next: (state) => {
    // Non-deterministically choose step size
    const step = oneOf([1, 2, 3]);

    return {
      action: `increment by ${step}`,
      state: { count: state.count + step },
    };
  },

  invariants: [
    {
      name: "count <= 10",
      check: (s) => s.count <= 10,
    },
  ],
};

run("Example 1: Counter with oneOf([1, 2, 3]) steps", counterModel, {
  maxDepth: 5,
  formatState: (s) => `  count: ${s.count}`,
});

// =============================================================================
// Example 2: Conditional oneOf (dependent choices)
// =============================================================================

interface ResourceState {
  locked: boolean;
  value: number;
}

const resourceModel: Model<ResourceState> = {
  init: () => [{ locked: false, value: 0 }],

  next: (state) => {
    if (state.locked) {
      // When locked, can only unlock or modify value
      const action = oneOf(["unlock", "modify"] as const);

      if (action === "unlock") {
        return {
          action: "unlock",
          state: { ...state, locked: false },
        };
      } else {
        const delta = oneOf([-1, 1]); // nested oneOf!
        return {
          action: `modify by ${delta}`,
          state: { ...state, value: state.value + delta },
        };
      }
    } else {
      // When unlocked, can only lock
      return {
        action: "lock",
        state: { ...state, locked: true },
      };
    }
  },

  invariants: [
    {
      name: "value in range [-3, 3]",
      check: (s) => s.value >= -3 && s.value <= 3,
    },
  ],
};

run("Example 2: Conditional oneOf (nested/dependent)", resourceModel, {
  maxDepth: 10,
  formatState: (s) => `  locked: ${s.locked}, value: ${s.value}`,
});

// =============================================================================
// Example 3: Multiple actors with oneOf
// =============================================================================

interface MultiActorState {
  sharedCounter: number;
  actor1Done: boolean;
  actor2Done: boolean;
}

const multiActorModel: Model<MultiActorState> = {
  init: () => [{ sharedCounter: 0, actor1Done: false, actor2Done: false }],

  next: (state) => {
    // Choose which actor takes a step
    const actor = oneOf(["actor1", "actor2"] as const);

    if (actor === "actor1" && !state.actor1Done) {
      const increment = oneOf([1, 2]);
      return {
        action: `Actor1: add ${increment}`,
        state: {
          ...state,
          sharedCounter: state.sharedCounter + increment,
          actor1Done: true,
        },
      };
    }

    if (actor === "actor2" && !state.actor2Done) {
      const increment = oneOf([10, 20]);
      return {
        action: `Actor2: add ${increment}`,
        state: {
          ...state,
          sharedCounter: state.sharedCounter + increment,
          actor2Done: true,
        },
      };
    }

    // No-op if actor already done
    return {
      action: `${actor}: skip (already done)`,
      state,
    };
  },

  invariants: [
    {
      name: "counter is sum of actor contributions",
      check: (s) => {
        // Valid final states: 0, 1, 2, 10, 11, 12, 20, 21, 22
        const valid = [0, 1, 2, 10, 11, 12, 20, 21, 22];
        return valid.includes(s.sharedCounter);
      },
    },
  ],

  // Use symmetry: if both done, order doesn't matter for the final value
  symmetry: (state) => state,
};

run("Example 3: Multiple actors using oneOf for scheduling", multiActorModel, {
  maxDepth: 6,
  formatState: (s) =>
    `  counter: ${s.sharedCounter}, actor1Done: ${s.actor1Done}, actor2Done: ${s.actor2Done}`,
});

// =============================================================================
// Example 4: Combining oneOf with returning arrays (both work!)
// =============================================================================

interface MixedState {
  x: number;
}

const mixedModel: Model<MixedState> = {
  init: () => [{ x: 0 }],

  next: (state) => {
    // You can still return arrays for explicit transitions
    if (state.x < 3) {
      return [
        { action: "add 1", state: { x: state.x + 1 } },
        { action: "add 2", state: { x: state.x + 2 } },
      ];
    }

    // Or use oneOf for simpler syntax
    const multiplier = oneOf([2, 3]);
    return {
      action: `multiply by ${multiplier}`,
      state: { x: state.x * multiplier },
    };
  },

  invariants: [
    {
      name: "x < 50",
      check: (s) => s.x < 50,
    },
  ],
};

run("Example 4: Mixing array returns and oneOf", mixedModel, {
  maxDepth: 5,
  formatState: (s) => `  x: ${s.x}`,
});
