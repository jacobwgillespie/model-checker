import {
  always,
  and,
  atom,
  checkTemporalProperties,
  done,
  eventually,
  getName,
  implies,
  not,
  process,
  processEntityModel,
} from '../src'

// =============================================================================
// Temporal Logic (LTL) Demo
// =============================================================================
//
// This demo shows how to use the temporal logic DSL to express properties
// that go beyond simple invariants and liveness.
//
// Key concepts:
// - □P (always P)       - P holds in all states
// - ◇P (eventually P)   - P holds at some point
// - □◇P (always eventually P) - P holds infinitely often
// - P → ◇Q (leads-to)   - whenever P, eventually Q

console.log('='.repeat(70))
console.log('Temporal Logic (LTL) Demo')
console.log('='.repeat(70))
console.log()

// =============================================================================
// Demo 1: Simple invariant as temporal property
// =============================================================================

console.log('Demo 1: Invariant expressed as □P (always P)')
console.log('-'.repeat(50))
console.log()

interface Counter {
  value: number
}

const incrementer = process<Counter>()({
  actions: {
    increment: (s) => {
      s.value += 1
      if (s.value >= 5) done()
    },
  },
})

const model1 = processEntityModel({
  init: {value: 0},
  processes: {inc: incrementer},
  invariants: [], // No invariants, we'll check via temporal
})

// □(value >= 0) - "value is always non-negative"
const alwaysNonNegative = always(
  atom('value >= 0', (s) => {
    const state = s as {__shared: Counter}
    return state.__shared.value >= 0
  }),
)

console.log(`Property: ${getName(alwaysNonNegative)}`)
console.log()

const results1 = checkTemporalProperties(model1, [alwaysNonNegative], {maxStates: 100})
for (const r of results1) {
  console.log(`  Result: ${r.status}`)
}
console.log()

// =============================================================================
// Demo 2: Liveness as temporal property
// =============================================================================

console.log('Demo 2: Liveness expressed as ◇P (eventually P)')
console.log('-'.repeat(50))
console.log()

// ◇(value >= 5) - "value eventually reaches 5"
const eventuallyFive = eventually(
  atom('value >= 5', (s) => {
    const state = s as {__shared: Counter}
    return state.__shared.value >= 5
  }),
)

console.log(`Property: ${getName(eventuallyFive)}`)
console.log()

const results2 = checkTemporalProperties(model1, [eventuallyFive], {maxStates: 100})
for (const r of results2) {
  console.log(`  Result: ${r.status}`)
}
console.log()

// =============================================================================
// Demo 3: Mutual exclusion
// =============================================================================

console.log('Demo 3: Mutual exclusion - □¬(P ∧ Q)')
console.log('-'.repeat(50))
console.log()

interface MutexState {
  p1Critical: boolean
  p2Critical: boolean
}

const process1 = process<MutexState>()({
  actions: {
    enter: (s) => {
      s.p1Critical = true
    },
    exit: (s) => {
      s.p1Critical = false
    },
  },
})

const process2 = process<MutexState>()({
  actions: {
    enter: (s) => {
      s.p2Critical = true
    },
    exit: (s) => {
      s.p2Critical = false
    },
  },
})

const mutexModel = processEntityModel({
  init: {p1Critical: false, p2Critical: false},
  processes: {p1: process1, p2: process2},
  invariants: [],
})

// □¬(p1Critical ∧ p2Critical) - "never both in critical section"
const mutualExclusion = always(
  not(
    and(
      atom('p1 critical', (s) => (s as {__shared: MutexState}).__shared.p1Critical),
      atom('p2 critical', (s) => (s as {__shared: MutexState}).__shared.p2Critical),
    ),
  ),
)

console.log(`Property: ${getName(mutualExclusion)}`)
console.log()

const results3 = checkTemporalProperties(mutexModel, [mutualExclusion], {maxStates: 100})
for (const r of results3) {
  console.log(`  Result: ${r.status}`)
  if (r.status === 'violated') {
    console.log('  (Both processes can be in critical section - no real mutex!)')
  }
}
console.log()

// =============================================================================
// Demo 4: Request-Response pattern
// =============================================================================

console.log('Demo 4: Request-Response - □(request → ◇response)')
console.log('-'.repeat(50))
console.log()

interface RequestState {
  requested: boolean
  responded: boolean
}

const client = process<RequestState>()({
  actions: {
    request: (s) => {
      s.requested = true
    },
  },
})

const server = process<RequestState>()({
  actions: {
    respond: (s) => {
      if (s.requested && !s.responded) {
        s.responded = true
      }
    },
  },
})

const requestModel = processEntityModel({
  init: {requested: false, responded: false},
  processes: {client, server},
  invariants: [],
})

// □(requested → ◇responded) - "every request eventually gets a response"
const requestResponse = always(
  implies(
    atom('requested', (s) => (s as {__shared: RequestState}).__shared.requested),
    eventually(atom('responded', (s) => (s as {__shared: RequestState}).__shared.responded)),
  ),
)

console.log(`Property: ${getName(requestResponse)}`)
console.log()

const results4 = checkTemporalProperties(requestModel, [requestResponse], {maxStates: 200})
for (const r of results4) {
  console.log(`  Result: ${r.status}`)
}
console.log()

// =============================================================================
// Summary
// =============================================================================

console.log('='.repeat(70))
console.log('Summary: LTL Operators')
console.log('='.repeat(70))
console.log()
console.log('Temporal operators:')
console.log('  always(P)        □P    P holds in all future states')
console.log('  eventually(P)    ◇P    P holds at some future state')
console.log('  next(P)          ○P    P holds in the next state')
console.log('  until(P, Q)      P U Q P holds until Q becomes true')
console.log('  release(P, Q)    P R Q Q holds until P releases it')
console.log()
console.log('Boolean operators:')
console.log('  and(P, Q, ...)   P ∧ Q Conjunction')
console.log('  or(P, Q, ...)    P ∨ Q Disjunction')
console.log('  not(P)           ¬P    Negation')
console.log('  implies(P, Q)    P → Q Implication')
console.log()
console.log('Common patterns:')
console.log('  always(P)                  Invariant / Safety')
console.log('  eventually(P)              Simple liveness')
console.log('  always(eventually(P))      Repeated liveness (infinitely often)')
console.log('  always(implies(P, eventually(Q)))  Request-response')
console.log('  eventually(always(P))      Stability')
console.log('='.repeat(70))
