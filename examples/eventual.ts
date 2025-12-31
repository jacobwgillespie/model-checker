import {
  done,
  type EventualValueState,
  eventualReplicator,
  eventualValue,
  process,
  processEntityModel,
  run,
  when,
} from '../src'

// =============================================================================
// Eventually Consistent Database Demo
// =============================================================================
//
// This demo shows how to model eventually consistent values.
// Writes go to `pending`, reads come from `current`.
// A replicator process copies pending → current at arbitrary times.
//
// This models real-world scenarios like:
// - Database replication lag
// - Cache invalidation delays
// - Distributed system consistency

console.log('='.repeat(70))
console.log('Eventually Consistent Database Demo')
console.log('='.repeat(70))
console.log()

// =============================================================================
// Model 1: Simple counter with eventual consistency
// =============================================================================
//
// Two workers try to increment a counter. Due to eventual consistency,
// they may read stale values and overwrite each other's updates.

const counter = eventualValue('counter', 0)

interface CounterState {
  counter: EventualValueState<number>
}

const incrementer1 = process<CounterState>()({
  local: {read: 0},
  actions: {
    increment: (s, local) => {
      when(() => counter.read(s) === 0) // Only run once when counter is 0
      local.read = counter.read(s) // Read current value (may be stale!)
      counter.write(s, local.read + 1) // Write to pending
      done()
    },
  },
})

const incrementer2 = process<CounterState>()({
  local: {read: 0},
  actions: {
    increment: (s, local) => {
      when(() => counter.read(s) === 0) // Only run once when counter is 0
      local.read = counter.read(s) // Read current value (may be stale!)
      counter.write(s, local.read + 1) // Write to pending
      done()
    },
  },
})

const counterReplicator = eventualReplicator<CounterState>([counter])

run(
  'Model 1: Lost update with eventual consistency',
  processEntityModel({
    init: {counter: counter.initial},
    processes: {
      inc1: incrementer1,
      inc2: incrementer2,
      replicator: counterReplicator,
    },
    invariants: [
      {
        name: 'both done implies counter is 2',
        check: (ctx) => (ctx.processes.inc1.done && ctx.processes.inc2.done ? ctx.state.counter.pending === 2 : true),
      },
    ],
  }),
  {maxStates: 20000},
)

// =============================================================================
// Model 2: Read-your-writes consistency check
// =============================================================================
//
// A single process writes a value, then reads it back.
// With eventual consistency, it might not see its own write!

const value = eventualValue('value', 'initial')

interface RYWState {
  value: EventualValueState<string>
}

const writer = process<RYWState>()({
  local: {written: false, readBack: ''},
  actions: {
    writeAndRead: (s, local) => {
      when(() => !local.written)
      value.write(s, 'updated') // Write to pending
      local.written = true
      local.readBack = value.read(s) // Read from current (might still be 'initial'!)
      done()
    },
  },
})

const valueReplicator = eventualReplicator<RYWState>([value])

run(
  'Model 2: Read-your-writes violation',
  processEntityModel({
    init: {value: value.initial},
    processes: {
      writer: writer,
      replicator: valueReplicator,
    },
    invariants: [
      {
        name: 'after write, read returns updated value',
        check: (ctx) => (ctx.processes.writer.done ? ctx.processes.writer.local.readBack === 'updated' : true),
      },
    ],
  }),
  {maxStates: 10000},
)

// =============================================================================
// Model 3: Eventually consistent with proper handling
// =============================================================================
//
// If we check pending instead of current after our own write,
// we get read-your-writes semantics (at least for our own writes).

interface ProperState {
  data: EventualValueState<number>
}

const data = eventualValue('data', 0)

const properWriter = process<ProperState>()({
  local: {myWrite: 0},
  actions: {
    writeAndCheck: (s, local) => {
      when(() => data.read(s) === 0)
      local.myWrite = data.read(s) + 1
      data.write(s, local.myWrite)
      // Check pending (our write) rather than current
      when(() => s.data.pending === local.myWrite) // This is always true after our write
      done()
    },
  },
})

const dataReplicator = eventualReplicator<ProperState>([data])

run(
  'Model 3: Proper read-your-writes (check pending after write)',
  processEntityModel({
    init: {data: data.initial},
    processes: {
      writer: properWriter,
      replicator: dataReplicator,
    },
    invariants: [
      {
        name: 'writer completes successfully',
        check: () => true, // Just checking it doesn't get stuck
      },
    ],
  }),
  {maxStates: 10000},
)

console.log('='.repeat(70))
console.log('Summary:')
console.log('  Model 1: Lost update - both increment from 0, result is 1 not 2')
console.log('  Model 2: Read-your-writes violation - write then read sees stale value')
console.log('  Model 3: Proper handling - check pending after own writes')
console.log('')
console.log('Key: eventual consistency means reads may not reflect recent writes!')
console.log('     Use eventualValue() to model this, eventualReplicator() for sync.')
console.log('='.repeat(70))
