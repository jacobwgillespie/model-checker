import {done, type Model, oneOf, process, processEntityModel, run, when} from '../src'

// =============================================================================
// Demo 1: Process-based counter with guards
// =============================================================================

interface CounterState {
  count: number
}

const counterProcess = process<CounterState>()({
  actions: {
    increment: (s) => {
      when(() => s.count < 5) // Guard: can only increment if < 5
      s.count += 1
    },
    decrement: (s) => {
      when(() => s.count > 0) // Guard: can only decrement if > 0
      s.count -= 1
    },
    double: (s) => {
      when(() => s.count > 0 && s.count <= 2) // Guard: only small values
      s.count *= 2
    },
  },
})

run(
  'Demo 1: Process-based counter with guards (when)',
  processEntityModel({
    init: {count: 0},
    processes: {counter: counterProcess},
    invariants: [
      {name: 'count >= 0', check: (ctx) => ctx.state.count >= 0},
      {name: 'count <= 5', check: (ctx) => ctx.state.count <= 5},
    ],
  }),
  {maxStates: 5000},
)

// =============================================================================
// Demo 2: Bank transfer with interleaving (race condition detection)
// =============================================================================
// Process-based modeling automatically allows interleaving between operations

interface BankState {
  account1: number
  account2: number
}

const transferProcess = process<BankState>()({
  local: {readValue: 0},
  actions: {
    transfer: (s, local) => {
      when(() => s.account1 >= 10)
      local.readValue = s.account1 // Read balance
      s.account1 = local.readValue - 10 // Write new balance (could be stale!)
      s.account2 = s.account2 + 10
      done() // Transfer complete
    },
  },
})

run(
  'Demo 2: Bank transfer with automatic yield points',
  processEntityModel({
    init: {account1: 100, account2: 100},
    processes: {transfer: transferProcess},
    invariants: [
      {name: 'no negative balance', check: (ctx) => ctx.state.account1 >= 0 && ctx.state.account2 >= 0},
      {
        name: 'total conserved when done',
        check: (ctx) => (ctx.processes.transfer.done ? ctx.state.account1 + ctx.state.account2 === 200 : true),
      },
    ],
  }),
  {maxStates: 5000},
)

// =============================================================================
// Demo 3: Two concurrent processes racing
// =============================================================================

interface RaceState {
  value: number
}

const incrementer = process<RaceState>()({
  actions: {
    increment: (s) => {
      when(() => s.value < 5)
      s.value += 1
    },
  },
})

const decrementer = process<RaceState>()({
  actions: {
    decrement: (s) => {
      when(() => s.value > 0)
      s.value -= 1
    },
  },
})

run(
  'Demo 3: Two concurrent processes (increment vs decrement)',
  processEntityModel({
    init: {value: 3},
    processes: {
      inc: incrementer,
      dec: decrementer,
    },
    invariants: [
      {name: 'value >= 0', check: (ctx) => ctx.state.value >= 0},
      {name: 'value <= 5', check: (ctx) => ctx.state.value <= 5},
    ],
  }),
  {maxStates: 5000},
)

// =============================================================================
// Demo 4: Raw Model with oneOf() and when() (advanced usage)
// =============================================================================
// You can still use the raw Model interface for custom state machines

interface ResourceState {
  available: number
  allocated: number[]
}

const resourceModel: Model<ResourceState> = {
  init: () => [{available: 3, allocated: []}],

  next: (state) => {
    const action = oneOf(['allocate', 'free'] as const)

    if (action === 'allocate') {
      when(() => state.available > 0) // Guard: must have resources
      const amount = oneOf([1, 2].filter((n) => n <= state.available))
      return {
        action: `allocate ${amount}`,
        state: {
          available: state.available - amount,
          allocated: [...state.allocated, amount],
        },
      }
    } else {
      when(() => state.allocated.length > 0) // Guard: must have allocated
      const idx = oneOf(state.allocated.map((_, i) => i))
      const amount = state.allocated[idx]
      return {
        action: `free ${amount}`,
        state: {
          available: state.available + amount,
          allocated: state.allocated.filter((_, i) => i !== idx),
        },
      }
    }
  },

  invariants: [
    {
      name: 'total resources conserved',
      check: (s) => s.available + s.allocated.reduce((a, b) => a + b, 0) === 3,
    },
    {name: 'no negative available', check: (s) => s.available >= 0},
  ],
}

run('Demo 4: Raw Model with oneOf() and when() (advanced)', resourceModel, {
  maxStates: 5000,
  formatState: (s) => `  available: ${s.available}, allocated: [${s.allocated.join(', ')}]`,
})

// =============================================================================
// Demo 5: Empty oneOf filters out invalid paths
// =============================================================================

interface FilterState {
  items: number[]
}

const filterModel: Model<FilterState> = {
  init: () => [{items: [1, 2, 3]}],

  next: (state) => {
    // Only pick even items - when list has no evens, path is abandoned
    const evenItems = state.items.filter((x) => x % 2 === 0)
    const item = oneOf(evenItems) // Will throw GuardFailed if empty!

    return {
      action: `remove ${item}`,
      state: {items: state.items.filter((x) => x !== item)},
    }
  },

  invariants: [{name: 'always true', check: () => true}],
}

run('Demo 5: Empty oneOf (all choices filtered out)', filterModel, {
  maxStates: 2000,
  formatState: (s) => `  items: [${s.items.join(', ')}]`,
})
console.log('  (Note: paths with no even items are automatically pruned)')
