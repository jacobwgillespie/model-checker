import {check, type ExploredNode, explore, process, processEntityModel} from '../src'

// =============================================================================
// Fairness Demo: Two Counters
// =============================================================================
//
// This demo shows why fairness matters for liveness properties.
// Two processes both try to increment a shared counter.
// Without fairness, the model checker explores paths where one process
// is starved indefinitely.

interface CounterState {
  counter1: number
  counter2: number
}

const inc1 = process<CounterState>()({
  actions: {
    increment: (s) => {
      s.counter1 += 1
    },
  },
})

const inc2 = process<CounterState>()({
  actions: {
    increment: (s) => {
      s.counter2 += 1
    },
  },
})

const model = processEntityModel({
  init: {counter1: 0, counter2: 0},
  processes: {inc1, inc2},
  invariants: [
    {name: 'counter1 is non-negative', check: (ctx) => ctx.state.counter1 >= 0},
    {name: 'counter2 is non-negative', check: (ctx) => ctx.state.counter2 >= 0},
  ],
})

// =============================================================================
// Format and print helper
// =============================================================================

function formatState(state: unknown): string {
  if (typeof state !== 'object' || state === null) {
    return JSON.stringify(state)
  }

  const obj = state as Record<string, unknown>
  if ('__shared' in obj && '__processes' in obj) {
    const shared = obj.__shared as Record<string, unknown>
    const processes = obj.__processes as Record<string, {action: string | null; done: boolean; pc: number}>

    const sharedStr = JSON.stringify(shared)
    const procParts: string[] = []
    for (const [name, proc] of Object.entries(processes)) {
      const status = proc.done ? 'done' : proc.action ? `${proc.action}[${proc.pc}]` : 'idle'
      procParts.push(`${name}:${status}`)
    }

    return `${sharedStr} [${procParts.join(', ')}]`
  }

  return JSON.stringify(state)
}

function printExploration<S>(result: {states: Map<string, ExploredNode<S>>}): void {
  const states = Array.from(result.states.values())
  console.log(`\nExplored ${states.length} unique states:\n`)

  // Group by depth
  const byDepth = new Map<number, ExploredNode<S>[]>()
  for (const s of states) {
    const list = byDepth.get(s.depth) ?? []
    list.push(s)
    byDepth.set(s.depth, list)
  }

  for (const [depth, statesAtDepth] of Array.from(byDepth.entries()).sort((a, b) => a[0] - b[0])) {
    console.log(`Depth ${depth}: (${statesAtDepth.length} states)`)
    for (const s of statesAtDepth) {
      const pathStr = s.path.length > 0 ? `via ${s.path[s.path.length - 1]}` : '(initial)'
      const transStr = s.transitions.length > 0 ? ` → ${s.transitions.length} next` : ''
      console.log(`  ${formatState(s.state)} ${pathStr}${transStr}`)
    }
    console.log()
  }
}

// =============================================================================
// Run the demo
// =============================================================================

console.log('='.repeat(70))
console.log('Fairness Demo: Two Counters')
console.log('='.repeat(70))
console.log()
console.log('Two processes (inc1, inc2) both increment a shared counter.')
console.log('Without fairness, the model explores ALL interleavings,')
console.log('including paths where one process runs forever and the other never runs.')
console.log()

// First, run the regular checker
console.log('Running model checker (max depth 100):')
console.log('-'.repeat(40))
const result = check(model, {maxDepth: 100, maxStates: 10000})
if (result.ok) {
  console.log(`✓ All invariants hold`)
  console.log(`  States explored: ${result.statesExplored}`)
  console.log(`  Max depth: ${result.maxDepthReached}`)
} else {
  console.log(`✗ Violation: ${result.violation}`)
}
console.log()

// Now explore and print all states
console.log('Exploring state space (max depth 20):')
console.log('-'.repeat(40))
const explored = explore(model, {maxDepth: 20, maxStates: 1000})
printExploration(explored)

// Show the fairness issue
console.log('='.repeat(70))
console.log('Observation:')
console.log('='.repeat(70))
console.log()
console.log('At each depth, we see all reachable states. The model explores:')
console.log('  - inc1 runs (counter becomes 1)')
console.log('  - inc2 runs (counter becomes 1)')
console.log('  - Both are explored! And from each, both can run again.')
console.log()
console.log('The state space grows because we track which process is mid-action.')
console.log('States with same counter but different process states are distinct.')
console.log()
console.log('WITHOUT fairness: All interleavings are valid, including:')
console.log('  inc1 → inc1 → inc1 → inc1 → ... (inc2 never runs)')
console.log('  This means we CANNOT prove "inc2 eventually runs"')
console.log()
console.log('WITH fairness: Paths where inc2 is always enabled but never runs')
console.log('  would be filtered out. Then we COULD prove liveness properties.')
console.log()
console.log('This is why fairness is needed for LIVENESS properties!')
console.log('='.repeat(70))
