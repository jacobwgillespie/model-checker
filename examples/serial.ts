import {done, process, processEntityModel, run, when} from '../src'

// =============================================================================
// Serial Read-Modify-Write Race Condition Demo
// =============================================================================
//
// This demo shows how process-based modeling with automatic yield points
// can detect race conditions in concurrent read-modify-write operations.
//
// Key insight: Every shared state access (read or write) is a yield point,
// allowing other processes to interleave.

console.log('='.repeat(70))
console.log('Serial Read-Modify-Write Race Condition Demo')
console.log('='.repeat(70))
console.log()

// =============================================================================
// Model 1: Lost update race condition
// =============================================================================
//
// Scenario:
// - Worker: Reads a value, then writes value + 1 (non-atomic)
// - Incrementer: Atomically increments the value by 1
// - Both start when value == 0 and terminate after one operation
//
// Expected race condition:
// 1. Worker reads value = 0 (stores locally)
// 2. Incrementer reads and increments value to 1
// 3. Worker writes its cached value + 1 = 1 (lost update!)
//
// If both complete, value should be 2, but due to the race, it ends up as 1.

interface SharedState {
  value: number
}

const worker = process<SharedState>()({
  local: {readValue: null as number | null},
  actions: {
    readThenWrite: (s, local) => {
      when(() => s.value === 0) // Guard checked at start
      local.readValue = s.value // Yield point: read shared state
      s.value = (local.readValue ?? 0) + 1 // Yield point: write shared state
      done() // Terminate after completing the operation
    },
  },
})

const incrementer = process<SharedState>()({
  actions: {
    increment: (s) => {
      when(() => s.value === 0)
      s.value += 1 // Compound: read + write, both yield
      done() // Terminate after incrementing
    },
  },
})

run(
  'Model 1: Lost update race condition',
  processEntityModel({
    init: {value: 0},
    processes: {
      worker: worker,
      incrementer: incrementer,
    },
    invariants: [
      {
        name: 'both done implies value is 2',
        check: (ctx) => (ctx.processes.worker.done && ctx.processes.incrementer.done ? ctx.state.value === 2 : true),
      },
    ],
  }),
  {maxStates: 5000},
)

// =============================================================================
// Model 2: Non-repeatable read
// =============================================================================
//
// Shows that reading the same field twice can return different values
// if another process modifies it between reads.
//
// This is a classic database isolation problem - without proper locking,
// consecutive reads can see different values.

interface DoubleReadState {
  value: number
}

const doubleReader = process<DoubleReadState>()({
  local: {firstRead: 0, secondRead: 0},
  actions: {
    readTwice: (s, local) => {
      local.firstRead = s.value // Yield point: read shared state
      local.secondRead = s.value // Yield point: might see different value!
      done() // Terminate after reading
    },
  },
})

const modifier = process<DoubleReadState>()({
  actions: {
    modify: (s) => {
      s.value = 42 // Yield point: write shared state
      done() // Terminate after modifying
    },
  },
})

run(
  'Model 2: Non-repeatable read',
  processEntityModel({
    init: {value: 0},
    processes: {
      reader: doubleReader,
      modifier: modifier,
    },
    invariants: [
      {
        name: 'reads should be consistent (firstRead === secondRead)',
        check: (ctx) =>
          ctx.processes.reader.done
            ? ctx.processes.reader.local.firstRead === ctx.processes.reader.local.secondRead
            : true,
      },
    ],
  }),
  {maxStates: 5000},
)

console.log('='.repeat(70))
console.log('Summary:')
console.log('  Model 1: Lost update - worker reads stale value after incrementer runs')
console.log('  Model 2: Non-repeatable read - same field returns different values')
console.log('')
console.log('Key: Every shared state access (read or write) is a yield point!')
console.log('     Local state access does NOT yield (invisible to other processes).')
console.log('='.repeat(70))
