import {check, done, type PropertyResult, process, processEntityModel, type TraceStep, when} from '../src'

// =============================================================================
// Fairness Demo: Liveness Properties
// =============================================================================

/**
 * Format a trace as a compact action path (with optional truncation)
 */
function formatActionPath<S>(trace: TraceStep<S>[], maxActions = 10): string {
  const actions = trace.map((step) => step.action).filter((a): a is string => a !== null)

  if (actions.length <= maxActions) {
    return actions.join(' → ')
  }

  // Show first few, ellipsis, last few
  const head = actions.slice(0, 3)
  const tail = actions.slice(-3)
  return `${head.join(' → ')} → ... (${actions.length - 6} more) → ${tail.join(' → ')}`
}

function printPropertyResult<S>(r: PropertyResult<S>, showTrace = false): void {
  switch (r.status) {
    case 'satisfied':
      console.log(`  ✓ ${r.name}: satisfied`)
      break
    case 'inconclusive':
      console.log(`  ⚠ ${r.name}: inconclusive`)
      console.log(`    ${r.reason}`)
      break
    case 'violated':
      console.log(`  ✗ ${r.name}: VIOLATED`)
      if (showTrace) {
        console.log(`    Prefix (${Math.max(0, r.path.length - 1)} steps): ${formatActionPath(r.path)}`)
        console.log(`    Cycle  (${Math.max(0, r.cycle.length - 1)} steps): ${formatActionPath(r.cycle)}`)
      }
      break
  }
}
//
// This demo shows how liveness and fairness work together under the LTL checker.
//
// Key concepts:
// - Liveness: "Something good eventually happens" (e.g., counter reaches target)
// - Fairness: exclude scheduler-starvation counterexamples (process models)

// =============================================================================
// Demo 1: Terminating process - liveness CAN be satisfied
// =============================================================================

console.log('='.repeat(70))
console.log('Demo 1: Terminating Process (liveness is satisfied)')
console.log('='.repeat(70))
console.log()
console.log('A single counter that increments to 3 and then terminates.')
console.log('Liveness: "counter eventually reaches 3"')
console.log()

interface SingleCounter {
  counter: number
}

const terminatingCounter = process<SingleCounter>()({
  actions: {
    increment: (s) => {
      s.counter += 1
      if (s.counter >= 3) done()
    },
  },
})

const model1 = processEntityModel({
  init: {counter: 0},
  processes: {counter: terminatingCounter},
  invariants: [],
  liveness: [{name: 'counter reaches 3', check: (ctx) => ctx.state.counter >= 3}],
})

const results1 = check(model1, {maxStates: 5000})
console.log('Result:')
for (const r of results1) {
  printPropertyResult(r, true)
}
console.log()

// =============================================================================
// Demo 2: Non-terminating processes - liveness inconclusive without fairness
// =============================================================================

console.log('='.repeat(70))
console.log('Demo 2: Two Counters (non-terminating)')
console.log('='.repeat(70))
console.log()
console.log('Two processes increment their own counter indefinitely.')
console.log('Liveness: "counter2 eventually reaches 5"')
console.log()
console.log('Without fairness: Some paths only run inc1 → never satisfies liveness')
console.log('With fairness: Paths must include both processes running')
console.log()

interface TwoCounters {
  counter1: number
  counter2: number
}

const inc1 = process<TwoCounters>()({
  actions: {
    increment: (s) => {
      s.counter1 += 1
    },
  },
})

const inc2 = process<TwoCounters>()({
  actions: {
    increment: (s) => {
      s.counter2 += 1
    },
  },
})

const model2 = processEntityModel({
  init: {counter1: 0, counter2: 0},
  processes: {inc1, inc2},
  invariants: [],
  liveness: [{name: 'counter2 reaches 5', check: (ctx) => ctx.state.counter2 >= 5}],
})

// Without fairness
const results2a = check(model2, {maxStates: 20000, fairness: 'none'})
console.log('Result (no fairness):')
for (const r of results2a) {
  printPropertyResult(r, true)
}
console.log()

// With weak fairness
const results2b = check(model2, {maxStates: 20000, fairness: 'weak'})
console.log('Result (weak fairness):')
for (const r of results2b) {
  printPropertyResult(r, true)
}
console.log()

// With strong fairness
const results2c = check(model2, {maxStates: 20000, fairness: 'strong'})
console.log('Result (strong fairness):')
for (const r of results2c) {
  printPropertyResult(r, true)
}
console.log()

// =============================================================================
// Demo 3: Weak vs Strong fairness (intermittent enabledness)
// =============================================================================

console.log('='.repeat(70))
console.log('Demo 3: Weak vs Strong Fairness (intermittent enabledness)')
console.log('='.repeat(70))
console.log()
console.log('A toggler flips a flag each step. A server can only run when the flag is true.')
console.log('Liveness: "served eventually becomes true"')
console.log()
console.log('No fairness: allows starvation schedules → violates liveness')
console.log('Weak fairness: still allows starvation if the server is not continuously enabled')
console.log('Strong fairness: excludes cycles where the server is enabled infinitely often but never runs')
console.log()

interface ToggleServe {
  flag: boolean
  served: boolean
}

const toggler = process<ToggleServe>()({
  actions: {
    toggle: (s) => {
      s.flag = !s.flag
    },
  },
})

const server = process<ToggleServe>()({
  actions: {
    serve: (s) => {
      when(() => s.flag)
      s.served = true
    },
  },
})

const model3 = processEntityModel({
  init: {flag: false, served: false},
  processes: {toggler, server},
  invariants: [],
  liveness: [{name: 'served eventually becomes true', check: (ctx) => ctx.state.served}],
})

const results3a = check(model3, {maxStates: 20000, fairness: 'none'})
console.log('Result (no fairness):')
for (const r of results3a) {
  printPropertyResult(r, true)
}
console.log()

const results3b = check(model3, {maxStates: 20000, fairness: 'weak'})
console.log('Result (weak fairness):')
for (const r of results3b) {
  printPropertyResult(r, true)
}
console.log()

const results3c = check(model3, {maxStates: 20000, fairness: 'strong'})
console.log('Result (strong fairness):')
for (const r of results3c) {
  printPropertyResult(r, true)
}
console.log()

// =============================================================================
// Summary
// =============================================================================

console.log('='.repeat(70))
console.log('Summary')
console.log('='.repeat(70))
console.log()
console.log('Fairness Modes:')
console.log('  none:  allow starvation schedules (may violate liveness)')
console.log('  weak:  true weak fairness (continuously enabled → runs infinitely often)')
console.log('  strong: true strong fairness (enabled infinitely often → runs infinitely often)')
console.log('='.repeat(70))
