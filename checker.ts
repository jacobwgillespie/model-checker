/**
 * A transition from one state to another, with an action label
 */
export interface Transition<S> {
  action: string
  state: S
}

/**
 * A model to check, parameterized by state type S
 */
export interface Model<S> {
  /** Initial state(s) to start exploration from */
  init: () => S[]

  /**
   * Generate transitions from a given state.
   * Can return a single transition, an array of transitions, or use oneOf() for non-determinism.
   * All combinations from oneOf() calls are automatically enumerated.
   */
  next: (state: S) => Transition<S> | Transition<S>[]

  /** Invariants that must hold for every reachable state */
  invariants: Array<{
    name: string
    check: (state: S) => boolean
  }>

  /**
   * Optional state pruning - return false to prune a state from exploration.
   * Unlike invariants, pruned states don't cause failures, they're just not explored.
   */
  prune?: (state: S) => boolean

  /**
   * Optional symmetry reduction - map a state to its canonical representative.
   * States that map to the same canonical form are considered equivalent.
   */
  symmetry?: (state: S) => S
}

/**
 * A step in a trace, showing what action led to what state
 */
export interface TraceStep<S> {
  action: string | null // null for initial state
  state: S
}

/**
 * Result of model checking
 */
export type CheckResult<S> =
  | {ok: true; statesExplored: number; maxDepthReached: number}
  | {
      ok: false
      violation: string
      trace: TraceStep<S>[]
      statesExplored: number
    }

/**
 * Options for the checker
 */
export interface CheckOptions {
  /** Maximum depth to explore (default: 100) */
  maxDepth?: number
  /** Maximum states to explore (default: 10000) */
  maxStates?: number
}

// =============================================================================
// Non-determinism and guards
// =============================================================================

/** Thrown when a guard condition fails - abandons current path */
class GuardFailed extends Error {
  constructor() {
    super('Guard failed')
    this.name = 'GuardFailed'
  }
}

/** Current non-determinism context (set during next() execution) */
let currentNonDet: NonDet | null = null

class NonDet {
  private path: number[] = []
  private points: number[] = []
  private index = 0

  /** Pick one value non-deterministically. All combinations are explored. */
  oneOf<T>(values: T[]): T {
    if (values.length === 0) {
      throw new GuardFailed() // Empty choices = no valid path
    }
    if (values.length === 1) {
      return values[0]
    }

    const i = this.index++
    if (i < this.path.length) {
      // Replaying - use recorded choice
      return values[this.path[i]]
    }
    // New choice point
    this.points.push(values.length)
    this.path.push(0)
    return values[0]
  }

  /** Reset for next run */
  reset(): void {
    this.index = 0
  }

  /** Advance to next path. Returns false if exhausted. */
  advance(): boolean {
    let i = this.path.length - 1
    while (i >= 0 && ++this.path[i] >= this.points[i]) {
      i--
    }
    if (i < 0) return false

    // Trim - future choice points may differ
    this.path.length = i + 1
    this.points.length = i + 1
    return true
  }
}

/**
 * Non-deterministically choose one of the given values.
 * Must be called within a model's next() function.
 * The checker will explore all possible combinations.
 *
 * @example
 * next: (state) => {
 *   const delta = oneOf([-1, 0, 1]);
 *   return { action: `add ${delta}`, state: { count: state.count + delta } };
 * }
 */
export function oneOf<T extends unknown[]>(values: T): T[number] {
  if (!currentNonDet) {
    throw new Error("oneOf() must be called within a model's next() function")
  }
  return currentNonDet.oneOf(values)
}

/**
 * Guard condition - if false, abandons this path (not an error, just not explored).
 * Use for preconditions/guards on actions.
 *
 * @example
 * next: (state) => {
 *   const action = oneOf(["increment", "decrement"]);
 *   if (action === "decrement") {
 *     when(state.count > 0); // Only valid if count > 0
 *   }
 *   // ...
 * }
 */
export function when(condition: boolean): asserts condition {
  if (!condition) {
    throw new GuardFailed()
  }
}

/**
 * Run a function that may use oneOf()/when(), returning all possible results.
 * Paths that fail guards are silently dropped.
 */
function runAllNonDet<T>(fn: () => T): T[] {
  const nd = new NonDet()
  const results: T[] = []

  do {
    nd.reset()
    currentNonDet = nd
    try {
      results.push(fn())
    } catch (e) {
      if (!(e instanceof GuardFailed)) throw e
      // Guard failed - skip this path
    } finally {
      currentNonDet = null
    }
  } while (nd.advance())

  return results
}

// =============================================================================
// Entity helpers
// =============================================================================

/**
 * An action that can be performed on state
 */
export interface Action<S> {
  name: string
  /**
   * Execute the action. Use when() for guards, oneOf() for non-determinism.
   * Return the new state, or an array of Transitions for serial (non-atomic) updates.
   */
  execute: (state: S) => S | Transition<S>[]
}

/**
 * Action function type - can mutate state directly or return new state.
 * Returns undefined/void when mutating in place, or new state/transitions.
 */
// biome-ignore lint/suspicious/noConfusingVoidType: void is intentional for mutation-style actions
type ActionFn<S> = (state: S) => S | Transition<S>[] | undefined | void

/**
 * Create actions for an entity. The entity can be used with actorModel().
 *
 * Actions receive a cloned copy of state and can either:
 * - Mutate the state directly (no return needed)
 * - Return a new state object
 * - Return an array of Transitions for serial updates
 *
 * @example
 * const counter = entity<CounterState>({
 *   increment: (s) => {
 *     when(s.count < 10);
 *     s.count += 1;  // mutate directly
 *   },
 *   decrement: (s) => {
 *     when(s.count > 0);
 *     s.count -= 1;
 *   },
 * });
 */
export function entity<S>(actions: Record<string, ActionFn<S>>): Action<S>[] {
  return Object.entries(actions).map(([name, fn]) => ({
    name,
    execute: (state: S): S | Transition<S>[] => {
      // Clone state so mutations don't affect the original
      const cloned = structuredClone(state)
      const result = fn(cloned)

      // If action returned a value, use it; otherwise use the mutated clone
      if (result === undefined || result === null) {
        return cloned
      }
      return result
    },
  }))
}

/**
 * Create a model from a set of actions.
 * Each step non-deterministically picks an action to execute.
 */
export function actorModel<S>(config: {
  init: () => S[]
  actions: Action<S>[]
  invariants: Model<S>['invariants']
  prune?: Model<S>['prune']
  symmetry?: Model<S>['symmetry']
}): Model<S> {
  return {
    init: config.init,
    invariants: config.invariants,
    prune: config.prune,
    symmetry: config.symmetry,

    next: (state) => {
      const action = oneOf(config.actions)
      const result = action.execute(state)

      // If execute returns an array, it's serial updates (non-atomic)
      if (Array.isArray(result)) {
        return result
      }

      // Otherwise it's an atomic update
      return {action: action.name, state: result}
    },
  }
}

/**
 * Combine multiple actors into a single model.
 * Each step, one actor is non-deterministically chosen to act.
 */
export function compose<S>(...actorActions: Action<S>[][]): Action<S>[] {
  return actorActions.flat()
}

// =============================================================================
// Serial update helpers
// =============================================================================

/**
 * Helper to create serial (non-atomic) updates.
 * Each step becomes a separate transition, allowing interleaving.
 *
 * @example
 * execute: (state) => serial(state)
 *   .step("debit", (s) => ({ ...s, balance1: s.balance1 - 100 }))
 *   .step("credit", (s) => ({ ...s, balance2: s.balance2 + 100 }))
 *   .done()
 */
export function serial<S>(state: S) {
  const transitions: Transition<S>[] = []
  let current = state

  const builder = {
    step(action: string, update: (s: S) => S) {
      current = update(current)
      transitions.push({action, state: current})
      return builder
    },
    done(): Transition<S>[] {
      return transitions
    },
  }

  return builder
}

// =============================================================================
// Model checker
// =============================================================================

/**
 * Check a model using BFS exploration
 */
export function check<S>(
  model: Model<S>,
  options: CheckOptions = {},
  stateKey: (state: S) => string = JSON.stringify,
): CheckResult<S> {
  const maxDepth = options.maxDepth ?? 100
  const maxStates = options.maxStates ?? 10000

  const symmetry = model.symmetry ?? ((s: S) => s)
  const prune = model.prune ?? (() => true)

  // Track visited states (using canonical form) and their traces
  const visited = new Set<string>()

  // BFS queue: [state, trace to reach it]
  const queue: Array<[S, TraceStep<S>[]]> = []

  let maxDepthReached = 0

  // Initialize with starting states
  for (const state of model.init()) {
    // Apply pruning
    if (!prune(state)) continue

    // Apply symmetry reduction for visited tracking
    const canonical = symmetry(state)
    const key = stateKey(canonical)

    if (!visited.has(key)) {
      visited.add(key)
      const trace: TraceStep<S>[] = [{action: null, state}]
      queue.push([state, trace])
    }
  }

  let statesExplored = 0

  while (queue.length > 0 && statesExplored < maxStates) {
    const entry = queue.shift()
    if (!entry) break
    const [state, trace] = entry
    statesExplored++
    maxDepthReached = Math.max(maxDepthReached, trace.length)

    // Check all invariants
    for (const inv of model.invariants) {
      if (!inv.check(state)) {
        return {ok: false, violation: inv.name, trace, statesExplored}
      }
    }

    // Don't expand beyond max depth
    if (trace.length >= maxDepth) continue

    // Generate all transitions (handling oneOf non-determinism and guards)
    const allTransitions = runAllNonDet(() => model.next(state))

    // Flatten and deduplicate transitions
    const seenTransitions = new Set<string>()
    for (const result of allTransitions) {
      const transitions = Array.isArray(result) ? result : [result]

      for (const {action, state: nextState} of transitions) {
        // Deduplicate identical transitions from oneOf exploration
        const transitionKey = stateKey(nextState)
        if (seenTransitions.has(transitionKey)) continue
        seenTransitions.add(transitionKey)

        // Apply pruning
        if (!prune(nextState)) continue

        // Apply symmetry reduction for visited tracking
        const canonical = symmetry(nextState)
        const key = stateKey(canonical)

        if (!visited.has(key)) {
          visited.add(key)
          const nextTrace: TraceStep<S>[] = [...trace, {action, state: nextState}]
          queue.push([nextState, nextTrace])
        }
      }
    }
  }

  return {ok: true, statesExplored, maxDepthReached}
}

/**
 * Pretty print a trace for debugging
 */
export function formatTrace<S>(
  trace: TraceStep<S>[],
  formatState: (state: S) => string = (s) => JSON.stringify(s, null, 2),
): string {
  const lines: string[] = []

  for (let i = 0; i < trace.length; i++) {
    const step = trace[i]
    if (i === 0) {
      lines.push(`[Initial State]`)
    } else {
      lines.push(`  ↓ ${step.action}`)
    }
    lines.push(indent(2, formatState(step.state)))
  }

  return lines.join('\n')
}

function indent(depth: number, message: string): string {
  const indent = ' '.repeat(depth)
  return message
    .split('\n')
    .map((line) => indent + line)
    .join('\n')
}

/**
 * Run check() and print the result to console.
 */
export function run<S>(
  name: string,
  model: Model<S>,
  options: CheckOptions & {
    formatState?: (state: S) => string
    stateKey?: (state: S) => string
  } = {},
): CheckResult<S> {
  const {formatState, stateKey, ...checkOptions} = options

  console.log(name)
  console.log('-'.repeat(60))

  const result = check(model, checkOptions, stateKey)

  if (result.ok) {
    console.log(`✓ All invariants hold!`)
    console.log(`  States explored: ${result.statesExplored}`)
    console.log(`  Max depth: ${result.maxDepthReached}`)
  } else {
    console.log(`✗ Violation: ${result.violation}`)
    console.log()
    console.log('Trace:')
    console.log(formatTrace(result.trace, formatState))
  }

  console.log()
  return result
}
