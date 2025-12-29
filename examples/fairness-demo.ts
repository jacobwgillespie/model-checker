import {check, done, type LivenessResult, process, processEntityModel, type TraceStep} from '../src'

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

/**
 * Print liveness result with optional trace
 */
function printLivenessResult<S>(name: string, lr: LivenessResult<S>, showTrace = false): void {
  if (lr.status === 'satisfied') {
    console.log(`  Liveness "${name}": ✓ satisfied`)
  } else {
    console.log(`  Liveness "${name}": ⚠ ${lr.status}`)
    console.log(`    Reason: ${lr.reason}`)
    if (showTrace && lr.trace.length > 0) {
      console.log(`    Path (${lr.trace.length - 1} steps): ${formatActionPath(lr.trace)}`)
    }
  }
}
//
// This demo shows how liveness and fairness work together.
//
// Key concepts:
// - Liveness: "Something good eventually happens" (e.g., counter reaches target)
// - Fairness: "All active processes eventually run" (excludes starvation paths)
//
// With bounded checking (no cycle detection):
// - "satisfied": All (fair) paths satisfied the property at some point
// - "inconclusive": Some (fair) path hit depth limit without satisfying property

// =============================================================================
// Demo 1: Terminating process - liveness CAN be satisfied
// =============================================================================

console.log('='.repeat(70))
console.log('Demo 1: Terminating Process (liveness CAN be satisfied)')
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

const result1 = check(model1, {maxDepth: 20})
console.log('Result:')
if (result1.ok) {
  console.log(`  ✓ Invariants hold (explored ${result1.statesExplored} states)`)
  if (result1.liveness) {
    for (const [name, lr] of Object.entries(result1.liveness)) {
      printLivenessResult(name, lr, true)
    }
  }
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
const result2a = check(model2, {maxDepth: 30, fairness: 'none'})
console.log('Result (no fairness, depth 30):')
if (result2a.ok) {
  console.log(`  States explored: ${result2a.statesExplored}`)
  if (result2a.liveness) {
    for (const [name, lr] of Object.entries(result2a.liveness)) {
      printLivenessResult(name, lr, true)
    }
  }
}
console.log()

// With weak fairness
const result2b = check(model2, {maxDepth: 30, fairness: 'weak'})
console.log('Result (weak fairness, depth 30):')
if (result2b.ok) {
  console.log(`  States explored: ${result2b.statesExplored}`)
  if (result2b.liveness) {
    for (const [name, lr] of Object.entries(result2b.liveness)) {
      printLivenessResult(name, lr, true)
    }
  }
}
console.log()

// =============================================================================
// Demo 3: Understanding "inconclusive" with fair paths
// =============================================================================

console.log('='.repeat(70))
console.log('Demo 3: Why "inconclusive" with fairness?')
console.log('='.repeat(70))
console.log()
console.log('Even with fairness, bounded checking may find fair paths that')
console.log('hit the depth limit before satisfying liveness.')
console.log()
console.log('Example: inc1:increment → inc1:increment[completed] → inc2:increment[read]...')
console.log('         ↑ fair (both ran)    ↑ but counter2 still 0 (mid-increment)')
console.log()
console.log('Without cycle detection, we cannot prove the increment will complete.')
console.log('This is why we report "inconclusive" rather than "violated".')
console.log()

// =============================================================================
// Summary
// =============================================================================

console.log('='.repeat(70))
console.log('Summary')
console.log('='.repeat(70))
console.log()
console.log('Invariants vs Liveness:')
console.log('  Invariants: Safety ("bad thing never happens") - all states')
console.log('  Liveness:   Progress ("good thing eventually") - per path')
console.log()
console.log('Fairness Modes:')
console.log('  none:   Check liveness on all paths')
console.log('  weak:   Only paths where all active processes ran ≥1 time')
console.log('  strong: Same as weak in bounded checking (no action guards)')
console.log()
console.log('Liveness Results:')
console.log('  satisfied:    All (fair) paths satisfied property at some point')
console.log('  inconclusive: Some (fair) path never satisfied (needs more depth')
console.log('                or cycle detection to distinguish from violation)')
console.log()
console.log('Key Insight: "inconclusive" is NOT a failure!')
console.log("  It means: 'Cannot prove this yet - need more depth or cycle detection'")
console.log('='.repeat(70))
