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

  /** Invariants (safety properties) that must hold for every reachable state */
  invariants: Array<{
    name: string
    check: (state: S) => boolean
  }>

  /**
   * Liveness properties - conditions that must eventually become true on every path.
   * Unlike invariants, liveness is checked per-path and can be filtered by fairness.
   */
  liveness?: Array<{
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
 * Result of a liveness property check
 */
export type LivenessResult<S> = {status: 'satisfied'} | {status: 'inconclusive'; trace: TraceStep<S>[]; reason: string}

/**
 * Result of model checking
 */
export type CheckResult<S> =
  | {
      ok: true
      statesExplored: number
      maxDepthReached: number
      liveness?: Record<string, LivenessResult<S>>
    }
  | {
      ok: false
      violation: string
      trace: TraceStep<S>[]
      statesExplored: number
      liveness?: Record<string, LivenessResult<S>>
    }

/**
 * Fairness mode for liveness checking
 * - 'none': No fairness constraints (default)
 * - 'weak': All continuously enabled processes must eventually run
 * - 'strong': All repeatedly enabled processes must eventually run
 */
export type FairnessMode = 'none' | 'weak' | 'strong'

/**
 * Options for the checker
 */
export interface CheckOptions {
  /** Maximum depth to explore (default: 100) */
  maxDepth?: number
  /** Maximum states to explore (default: 10000) */
  maxStates?: number
  /**
   * Fairness mode for liveness checking.
   * Only affects liveness properties, not invariants.
   * Default: 'none'
   */
  fairness?: FairnessMode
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

/** Batch operation state - allows multiple ops to happen atomically */
let batchDepth = 0
let batchWouldYield = false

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
 * Execute multiple operations as a single atomic step.
 *
 * Normally, every shared state read/write is a yield point where other processes
 * can interleave. `batch()` groups multiple operations so they happen atomically
 * from other processes' perspective.
 *
 * - Operations inside batch still log to opLog for consistent replay
 * - Operations still increment the operation counter
 * - But yield only happens ONCE at the end of the batch (if any op would have yielded)
 * - Nested batches are no-ops (only outermost batch controls yielding)
 *
 * @example
 * // Without batch: yields twice (read + write)
 * const old = s.value
 * s.value = old + 1
 *
 * // With batch: yields once (atomic read-modify-write)
 * batch(() => {
 *   const old = s.value
 *   s.value = old + 1
 * })
 */
export function batch(fn: () => void): void {
  batchDepth++
  if (batchDepth === 1) {
    batchWouldYield = false
  }

  try {
    fn()
  } finally {
    batchDepth--
    if (batchDepth === 0 && batchWouldYield) {
      // biome-ignore lint/correctness/noUnsafeFinally: we're throwing an error that will be caught by the caller
      throw new YieldPoint()
    }
  }
}

/**
 * Sentinel error to signal a process is done (should terminate).
 */
class ProcessDone extends Error {
  constructor() {
    super('Process done')
    this.name = 'ProcessDone'
  }
}

/**
 * Explicitly terminate a process. Call this when a process has completed its work.
 * Without calling done(), a process will keep executing actions indefinitely.
 *
 * @example
 * const worker = process<State>()({
 *   actions: {
 *     work: (s) => {
 *       when(s.tasksRemaining > 0)
 *       s.tasksRemaining -= 1
 *       if (s.tasksRemaining === 0) {
 *         done()  // Process terminates
 *       }
 *     },
 *   },
 * })
 */
export function done(): never {
  throw new ProcessDone()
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
// Model checker
// =============================================================================

/**
 * Entry in the BFS queue, tracking liveness satisfaction per path
 */
interface QueueEntry<S> {
  state: S
  trace: TraceStep<S>[]
  /** For each liveness property, whether it was ever satisfied on this path */
  livenessSatisfied: boolean[]
  /** For process-based models: which processes have run on this path */
  processesRun: Set<string>
}

/**
 * Check if a path is fair according to the fairness mode.
 * For process-based models, checks if all active processes have run.
 */
function isPathFair<S>(state: S, processesRun: Set<string>, fairness: FairnessMode): boolean {
  if (fairness === 'none') return true

  // Check if this is a process-based model (has __processes)
  if (typeof state !== 'object' || state === null) return true
  const stateObj = state as Record<string, unknown>
  if (!('__processes' in stateObj)) return true

  const processes = stateObj.__processes as Record<string, {done: boolean}>

  // For weak and strong fairness: all non-done processes must have run at least once
  // (In this bounded setting, weak and strong fairness are equivalent)
  for (const [processId, proc] of Object.entries(processes)) {
    if (!proc.done && !processesRun.has(processId)) {
      return false // Process was active but never ran
    }
  }

  return true
}

/**
 * Extract process ID from an action label (e.g., "worker:increment[1]" → "worker")
 */
function extractProcessId(action: string | null): string | null {
  if (!action) return null
  const colonIndex = action.indexOf(':')
  if (colonIndex === -1) return null
  return action.substring(0, colonIndex)
}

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
  const fairness = options.fairness ?? 'none'

  const symmetry = model.symmetry ?? ((s: S) => s)
  const prune = model.prune ?? (() => true)
  const livenessProps = model.liveness ?? []

  // Track visited states (using canonical form) and their traces
  const visited = new Set<string>()

  // BFS queue with liveness tracking
  const queue: QueueEntry<S>[] = []

  // Track liveness results: for each property, track the first inconclusive path found
  const livenessResults: Record<string, LivenessResult<S>> = {}
  for (const prop of livenessProps) {
    livenessResults[prop.name] = {status: 'satisfied'}
  }

  let maxDepthReached = 0

  // Initialize with starting states
  for (const state of model.init()) {
    if (!prune(state)) continue

    const canonical = symmetry(state)
    const key = stateKey(canonical)

    if (!visited.has(key)) {
      visited.add(key)

      // Check initial liveness satisfaction
      const livenessSatisfied = livenessProps.map((prop) => prop.check(state))

      queue.push({
        state,
        trace: [{action: null, state}],
        livenessSatisfied,
        processesRun: new Set(),
      })
    }
  }

  let statesExplored = 0

  while (queue.length > 0 && statesExplored < maxStates) {
    const entry = queue.shift()
    if (!entry) break

    const {state, trace, livenessSatisfied, processesRun} = entry
    statesExplored++
    maxDepthReached = Math.max(maxDepthReached, trace.length)

    // Check all invariants (on ALL paths, regardless of fairness)
    for (const inv of model.invariants) {
      if (!inv.check(state)) {
        return {
          ok: false,
          violation: inv.name,
          trace,
          statesExplored,
          liveness: livenessProps.length > 0 ? livenessResults : undefined,
        }
      }
    }

    // Generate all transitions
    const allTransitions = runAllNonDet(() => model.next(state))

    // Check if this is a terminal state (no transitions)
    let hasTransitions = false
    const seenTransitions = new Set<string>()

    for (const result of allTransitions) {
      const transitions = Array.isArray(result) ? result : [result]

      for (const {action, state: nextState} of transitions) {
        const transitionKey = stateKey(nextState)
        if (seenTransitions.has(transitionKey)) continue
        seenTransitions.add(transitionKey)

        if (!prune(nextState)) continue

        hasTransitions = true

        // Don't expand beyond max depth
        if (trace.length >= maxDepth) continue

        const canonical = symmetry(nextState)
        const key = stateKey(canonical)

        if (!visited.has(key)) {
          visited.add(key)

          // Update liveness satisfaction for this path
          const nextLivenessSatisfied = livenessSatisfied.map(
            (wasSatisfied, i) => wasSatisfied || livenessProps[i].check(nextState),
          )

          // Track which processes have run
          const nextProcessesRun = new Set(processesRun)
          const processId = extractProcessId(action)
          if (processId) {
            nextProcessesRun.add(processId)
          }

          queue.push({
            state: nextState,
            trace: [...trace, {action, state: nextState}],
            livenessSatisfied: nextLivenessSatisfied,
            processesRun: nextProcessesRun,
          })
        }
      }
    }

    // At terminal states (no transitions or depth limit reached), check liveness
    const isTerminal = !hasTransitions || trace.length >= maxDepth

    if (isTerminal && livenessProps.length > 0) {
      // Check if this path is fair (only matters for liveness)
      const pathIsFair = isPathFair(state, processesRun, fairness)

      // Only check liveness on fair paths (or all paths if fairness='none')
      if (pathIsFair) {
        for (let i = 0; i < livenessProps.length; i++) {
          const prop = livenessProps[i]
          const wasSatisfied = livenessSatisfied[i]

          // If liveness was never satisfied on this path, record it
          if (!wasSatisfied && livenessResults[prop.name].status === 'satisfied') {
            livenessResults[prop.name] = {
              status: 'inconclusive',
              trace,
              reason: hasTransitions
                ? 'depth limit reached without property becoming true'
                : 'path terminated without property becoming true',
            }
          }
        }
      }
    }
  }

  // Return results
  const hasLiveness = livenessProps.length > 0
  return {
    ok: true,
    statesExplored,
    maxDepthReached,
    liveness: hasLiveness ? livenessResults : undefined,
  }
}

/**
 * A node in the explored state graph
 */
export interface ExploredNode<S> {
  /** The state */
  state: S
  /** Depth from initial state */
  depth: number
  /** Actions that led to this state */
  path: string[]
  /** Outgoing transitions from this state */
  transitions: Array<{action: string; targetKey: string}>
}

/**
 * Result of state space exploration
 */
export interface ExploreResult<S> {
  /** All explored states, keyed by their string representation */
  states: Map<string, ExploredNode<S>>
  /** Total number of states explored */
  statesExplored: number
  /** Maximum depth reached */
  maxDepthReached: number
}

/**
 * Explore the state space and return all reachable states.
 * Useful for debugging and visualization.
 */
export function explore<S>(
  model: Model<S>,
  options: CheckOptions = {},
  stateKey: (state: S) => string = JSON.stringify,
): ExploreResult<S> {
  const maxDepth = options.maxDepth ?? 100
  const maxStates = options.maxStates ?? 10000

  const symmetry = model.symmetry ?? ((s: S) => s)
  const prune = model.prune ?? (() => true)

  // Track all states with their metadata
  const states = new Map<string, ExploredNode<S>>()

  // BFS queue
  const queue: Array<{state: S; depth: number; path: string[]; key: string}> = []

  let maxDepthReached = 0

  // Initialize with starting states
  for (const state of model.init()) {
    if (!prune(state)) continue

    const canonical = symmetry(state)
    const key = stateKey(canonical)

    if (!states.has(key)) {
      const node: ExploredNode<S> = {
        state,
        depth: 0,
        path: [],
        transitions: [],
      }
      states.set(key, node)
      queue.push({state, depth: 0, path: [], key})
    }
  }

  while (queue.length > 0 && states.size < maxStates) {
    // biome-ignore lint/style/noNonNullAssertion: we check that queue.length > 0
    const current = queue.shift()!
    // biome-ignore lint/style/noNonNullAssertion: we get the current node from the states map
    const currentNode = states.get(current.key)!
    maxDepthReached = Math.max(maxDepthReached, current.depth)

    if (current.depth >= maxDepth) continue

    // Generate all transitions
    const allTransitions = runAllNonDet(() => model.next(current.state))

    const seenTransitions = new Set<string>()
    for (const result of allTransitions) {
      const transitions = Array.isArray(result) ? result : [result]

      for (const {action, state: nextState} of transitions) {
        const transitionKey = stateKey(nextState)
        if (seenTransitions.has(transitionKey)) continue
        seenTransitions.add(transitionKey)

        if (!prune(nextState)) continue

        const canonical = symmetry(nextState)
        const key = stateKey(canonical)

        // Record the transition
        currentNode.transitions.push({action, targetKey: key})

        if (!states.has(key)) {
          const node: ExploredNode<S> = {
            state: nextState,
            depth: current.depth + 1,
            path: [...current.path, action],
            transitions: [],
          }
          states.set(key, node)
          queue.push({state: nextState, depth: current.depth + 1, path: [...current.path, action], key})
        }
      }
    }
  }

  return {states, statesExplored: states.size, maxDepthReached}
}

/**
 * Format a process-based state in a clean, readable way.
 * Separates shared state from process statuses.
 */
function formatProcessState<S>(state: S): string {
  if (typeof state !== 'object' || state === null) {
    return JSON.stringify(state, null, 2)
  }

  const stateObj = state as Record<string, unknown>

  // Check for new internal state format (__shared + __processes)
  if ('__shared' in stateObj && '__processes' in stateObj) {
    const sharedState = stateObj.__shared
    return JSON.stringify(sharedState, null, 2)
  }

  // Fallback for non-process models
  return JSON.stringify(state, null, 2)
}

/**
 * Pretty print a trace for debugging
 */
export function formatTrace<S>(trace: TraceStep<S>[], formatState: (state: S) => string = formatProcessState): string {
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
  const pad = ' '.repeat(depth)
  return message
    .split('\n')
    .map((line) => pad + line)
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

    // Print liveness results if any
    if (result.liveness) {
      const livenessEntries = Object.entries(result.liveness)
      const satisfied = livenessEntries.filter(([, r]) => r.status === 'satisfied')
      const inconclusive = livenessEntries.filter(([, r]) => r.status === 'inconclusive')

      if (satisfied.length > 0) {
        console.log(`  Liveness satisfied: ${satisfied.map(([name]) => name).join(', ')}`)
      }
      if (inconclusive.length > 0) {
        console.log(`  Liveness inconclusive:`)
        for (const [propName, r] of inconclusive) {
          if (r.status === 'inconclusive') {
            console.log(`    - ${propName}: ${r.reason}`)
          }
        }
      }
    }
  } else {
    console.log(`✗ Violation: ${result.violation}`)
    console.log()
    console.log('Trace:')
    console.log(formatTrace(result.trace, formatState))
  }

  console.log()
  return result
}

// =============================================================================
// Process-based model (automatic yield points on assignments)
// =============================================================================

/**
 * Sentinel error to signal a yield point
 */
class YieldPoint extends Error {
  constructor() {
    super('Yield point reached')
    this.name = 'YieldPoint'
  }
}

/**
 * Definition of an entity-style process
 */
export interface ProcessEntityDef<S, L> {
  local: L
  actions: Record<string, (state: S, local: L) => void>
}

/**
 * Define a process with entity-like syntax.
 *
 * **Process Lifecycle:**
 * - Processes stay alive and can execute actions repeatedly
 * - Each action is a branch in the state tree (explored via BFS)
 * - Guards (when()) prune which actions can run
 * - Call done() to explicitly terminate a process
 *
 * **Yield Points (on SHARED state access):**
 * - Every READ from shared state → yield (other processes can modify it)
 * - Every WRITE to shared state → yield (other processes can observe it)
 *
 * **Local state is "free" (no yields):**
 * - Local reads/writes don't yield (invisible to other processes)
 *
 * @example
 * const worker = process<State>()({
 *   local: { count: 0 },
 *   actions: {
 *     increment: (s, local) => {
 *       when(s.value < 10)      // Guard - prunes if false
 *       s.value += 1            // Yield on read+write
 *       local.count += 1        // No yield (local)
 *     },
 *     finish: (s, local) => {
 *       when(local.count >= 3)  // Guard
 *       done()                  // Explicitly terminate process
 *     },
 *   },
 * })
 */
export function process<S extends object>() {
  // biome-ignore lint/complexity/useArrowFunction: Curried function needed for generic type inference
  return function <L extends Record<string, unknown> = Record<string, never>>(config: {
    local?: L
    actions: Record<string, (state: S, local: L) => void>
  }): ProcessEntityDef<S, L> {
    return {
      local: (config.local ?? {}) as L,
      actions: config.actions,
    }
  }
}

/**
 * An operation in the replay log (read or write with its value)
 */
interface OpLogEntry {
  value: unknown
}

/**
 * Internal state for process instances (not exposed to users)
 */
interface ProcessInstanceState<L> {
  action: string | null // Current action being executed, or null if idle
  pc: number // Operation count within current action (shared reads + shared writes)
  local: L // Current local state (updated at each yield)
  initialLocal: L // Local state at action start (for consistent replay)
  done: boolean
  opLog: OpLogEntry[] // Log of shared state operation values for replay
}

/**
 * Process status information exposed to invariants/prune/symmetry
 */
export interface ProcessStatus<L> {
  /** Current action being executed, or null if idle */
  action: string | null
  /** Operation count within current action */
  pc: number
  /** Process-local state */
  local: L
  /** Whether process has terminated */
  done: boolean
}

/**
 * Context passed to invariants, prune, and symmetry functions.
 * Provides access to both shared state and process metadata.
 */
// biome-ignore lint/suspicious/noExplicitAny: ProcessEntityDef uses varying local types
export interface ModelContext<S, P extends Record<string, ProcessEntityDef<S, any>>> {
  /** Shared state (what processes see) */
  state: S
  /** Process metadata (status, local state) */
  processes: {
    // biome-ignore lint/suspicious/noExplicitAny: Local type varies per process
    [K in keyof P]: ProcessStatus<P[K] extends ProcessEntityDef<S, infer L> ? L : any>
  }
}

/**
 * Internal full state (shared + process instances)
 */
// biome-ignore lint/suspicious/noExplicitAny: ProcessEntityDef uses varying local types
type InternalState<S, P extends Record<string, ProcessEntityDef<S, any>>> = {
  __shared: S
  __processes: {
    // biome-ignore lint/suspicious/noExplicitAny: Local type varies per process
    [K in keyof P]: ProcessInstanceState<P[K] extends ProcessEntityDef<S, infer L> ? L : any>
  }
}

/**
 * Run a process action with yield point tracking and operation logging.
 *
 * Yield points occur on SHARED state access only:
 * - Every READ from shared state (other processes can modify it)
 * - Every WRITE to shared state (other processes can observe it)
 *
 * Local state access is "free" (no yields) - it's invisible to other processes.
 *
 * Operation log ensures consistent replay:
 * - Operations 1..targetPc-1: replay using logged values
 * - Operation targetPc: live operation, uses current state
 * - Operation targetPc+1: yield before executing
 *
 * @param currentState - Current shared state (may have changed since last yield)
 * @param opLog - Log of previous operation values for replay
 * @param local - Preserved local state from last yield
 * @param action - The action function to run
 * @param targetPc - Number of operations to replay before yielding
 */
function runWithYieldPoints<S extends object, L extends Record<string, unknown>>(
  currentState: S,
  opLog: OpLogEntry[],
  initialLocal: L,
  action: (state: S, local: L) => void,
  targetPc: number,
): {nextState: S; nextLocal: L; yielded: boolean; terminated: boolean; newOpLog: OpLogEntry[]} {
  let operationCount = 0
  const stateWork = structuredClone(currentState)
  // Start from INITIAL local state, not the state at yield point
  // This ensures guards and other early code see consistent values during replay
  const localWork = structuredClone(initialLocal)
  const newOpLog: OpLogEntry[] = []

  // Shared state proxy: yields on READS and WRITES
  const stateProxy = new Proxy(stateWork, {
    get(target, prop, receiver) {
      // Skip symbol properties (internal JS stuff)
      if (typeof prop === 'symbol') {
        return Reflect.get(target, prop, receiver)
      }

      operationCount++

      // Should we yield BEFORE this read?
      if (operationCount > targetPc) {
        if (batchDepth > 0) {
          // In a batch - defer yield until batch ends
          batchWouldYield = true
        } else {
          throw new YieldPoint()
        }
      }

      // Operations 1..targetPc-1: replay using logged values
      if (operationCount <= opLog.length) {
        const loggedValue = opLog[operationCount - 1].value
        newOpLog.push({value: loggedValue})
        return loggedValue
      }

      // New operation: use live value
      const liveValue = Reflect.get(target, prop, receiver)
      newOpLog.push({value: liveValue})
      return liveValue
    },
    set(target, prop, value) {
      operationCount++

      // Always write to working copy
      Reflect.set(target, prop, value)

      // Log the written value
      newOpLog.push({value})

      // Should we yield AFTER this write?
      if (operationCount > targetPc) {
        if (batchDepth > 0) {
          // In a batch - defer yield until batch ends
          batchWouldYield = true
        } else {
          throw new YieldPoint()
        }
      }

      return true
    },
  })

  // Local state proxy: NO yields (local state is per-process, invisible to others)
  // Local reads and writes happen normally - they're re-executed on each replay
  // from the initial state, ensuring consistent behavior
  const localProxy = new Proxy(localWork, {
    get(target, prop, receiver) {
      return Reflect.get(target, prop, receiver)
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value)
    },
  })

  try {
    action(stateProxy, localProxy)
    // Action completed without yielding or terminating
    return {nextState: stateWork, nextLocal: localWork, yielded: false, terminated: false, newOpLog}
  } catch (e) {
    if (e instanceof YieldPoint) {
      // Yielded - return the operation log for future replay
      return {nextState: stateWork, nextLocal: localWork, yielded: true, terminated: false, newOpLog}
    }
    if (e instanceof ProcessDone) {
      // Process explicitly terminated with done()
      return {nextState: stateWork, nextLocal: localWork, yielded: false, terminated: true, newOpLog}
    }
    throw e // Re-throw guards and other errors
  }
}

/**
 * Invariant definition for process models
 */
// biome-ignore lint/suspicious/noExplicitAny: ProcessEntityDef uses varying local types
export interface ProcessInvariant<S, P extends Record<string, ProcessEntityDef<S, any>>> {
  name: string
  check: (ctx: ModelContext<S, P>) => boolean
}

/**
 * Liveness property definition for process models
 */
// biome-ignore lint/suspicious/noExplicitAny: ProcessEntityDef uses varying local types
export interface ProcessLiveness<S, P extends Record<string, ProcessEntityDef<S, any>>> {
  name: string
  check: (ctx: ModelContext<S, P>) => boolean
}

/**
 * Create a model from entity-style process instances.
 * Each assignment in an action is a yield point where other processes can interleave.
 *
 * **State Separation:**
 * - Processes only see the shared state (S)
 * - Process metadata (__processes) is internal and hidden from processes
 * - Invariants receive a context with both shared state and process info
 *
 * @example
 * const model = processEntityModel({
 *   init: { value: 0 },
 *   processes: {
 *     worker: worker,
 *     incrementer: incrementer,
 *   },
 *   invariants: [
 *     {
 *       name: 'value is positive',
 *       check: (ctx) => ctx.state.value >= 0,
 *     },
 *     {
 *       name: 'worker is done implies value > 0',
 *       check: (ctx) => ctx.processes.worker.done ? ctx.state.value > 0 : true,
 *     },
 *   ],
 * })
 */
// biome-ignore lint/suspicious/noExplicitAny: ProcessEntityDef uses varying local types
export function processEntityModel<S extends object, P extends Record<string, ProcessEntityDef<S, any>>>(config: {
  init: S
  processes: P
  invariants: ProcessInvariant<S, P>[]
  liveness?: ProcessLiveness<S, P>[]
  prune?: (ctx: ModelContext<S, P>) => boolean
  symmetry?: (ctx: ModelContext<S, P>) => ModelContext<S, P>
}): Model<InternalState<S, P>> {
  type FullState = InternalState<S, P>
  type Ctx = ModelContext<S, P>

  // Convert internal state to context for invariants/prune/symmetry
  function toContext(state: FullState): Ctx {
    const processes = {} as Ctx['processes']
    for (const [id, proc] of Object.entries(state.__processes)) {
      const p = proc as ProcessInstanceState<unknown>
      ;(processes as Record<string, ProcessStatus<unknown>>)[id] = {
        action: p.action,
        pc: p.pc,
        local: p.local,
        done: p.done,
      }
    }
    return {
      state: state.__shared,
      processes,
    }
  }

  /**
   * Execute steps for a process until we hit a yield point or termination.
   * Uses a loop instead of recursion to avoid stack depth issues with large state spaces.
   * When an action completes, we immediately pick the next action (via oneOf) and continue.
   *
   * @param state - Current full state
   * @param processId - ID of the process to execute
   * @param initialActionName - Name of the action to start with
   * @param procState - Current process state
   * @param proc - Process definition
   * @param isNewAction - Whether this is starting a new action (vs continuing)
   */
  function executeStep(
    state: FullState,
    processId: string,
    initialActionName: string,
    procState: ProcessInstanceState<unknown>,
    proc: ProcessEntityDef<S, Record<string, unknown>>,
    isNewAction: boolean,
  ): Transition<FullState> {
    // Track current execution state (mutated as we chain through actions)
    let currentState = state
    let currentProcState = procState
    let currentActionName = initialActionName
    let currentIsNew = isNewAction
    let actionLabel = `${processId}:${initialActionName}`

    // Loop until we yield or terminate
    while (true) {
      const initialLocal = currentIsNew
        ? (currentProcState.local as Record<string, unknown>)
        : (currentProcState.initialLocal as Record<string, unknown>)

      const actionFn = proc.actions[currentActionName]

      // Run action with yield point tracking
      const {nextState, nextLocal, yielded, terminated, newOpLog} = runWithYieldPoints(
        currentState.__shared,
        currentProcState.opLog as OpLogEntry[],
        initialLocal,
        actionFn,
        currentProcState.pc,
      )

      // Build next full state
      const nextFullState: FullState = {
        __shared: nextState,
        __processes: structuredClone(currentState.__processes),
      }

      const nextProcState = (nextFullState.__processes as Record<string, ProcessInstanceState<unknown>>)[processId]
      nextProcState.local = nextLocal

      if (terminated) {
        // Process explicitly called done() - mark as terminated
        nextProcState.action = null
        nextProcState.pc = 0
        nextProcState.opLog = []
        nextProcState.initialLocal = nextLocal
        nextProcState.done = true
        return {action: `${actionLabel}[done]`, state: nextFullState}
      } else if (yielded) {
        // Yielded - save state for continuation
        nextProcState.action = currentActionName
        nextProcState.pc++
        nextProcState.opLog = newOpLog
        nextProcState.initialLocal = structuredClone(initialLocal)
        return {action: `${actionLabel}[${nextProcState.pc}]`, state: nextFullState}
      } else {
        // Action completed without yielding - chain to next action
        // Reset process state for next action
        nextProcState.action = null
        nextProcState.pc = 0
        nextProcState.opLog = []
        nextProcState.initialLocal = nextLocal

        // Pick next action using oneOf (outer runAllNonDet explores all branches)
        const nextActionNames = Object.keys(proc.actions)
        const nextActionName = oneOf(nextActionNames)

        // Update loop variables and continue
        currentState = nextFullState
        currentProcState = nextProcState
        currentActionName = nextActionName
        currentIsNew = true
        actionLabel = `${actionLabel} → ${processId}:${nextActionName}`
      }
    }
  }

  return {
    init: () => {
      const __processes = {} as FullState['__processes']
      for (const [id, proc] of Object.entries(config.processes)) {
        const initialLocal = structuredClone(proc.local)
        ;(__processes as Record<string, ProcessInstanceState<unknown>>)[id] = {
          action: null,
          pc: 0,
          local: initialLocal,
          initialLocal: structuredClone(initialLocal),
          done: false,
          opLog: [],
        }
      }
      return [{__shared: config.init, __processes} as FullState]
    },

    next: (state) => {
      // Check if all processes are done (successful termination, not deadlock)
      const activeProcessIds = Object.keys(state.__processes).filter(
        (id) => !(state.__processes as Record<string, ProcessInstanceState<unknown>>)[id].done,
      )

      if (activeProcessIds.length === 0) {
        // All processes are done - this is valid termination
        // Return no transitions (the state is terminal)
        throw new GuardFailed()
      }

      // Pick a process to execute using oneOf (the outer runAllNonDet explores all)
      const processId = oneOf(activeProcessIds)
      const procState = (state.__processes as Record<string, ProcessInstanceState<unknown>>)[processId]
      const proc = config.processes[processId] as ProcessEntityDef<S, Record<string, unknown>>

      if (procState.action !== null) {
        // Process is mid-action - continue it
        return executeStep(state, processId, procState.action, procState, proc, false)
      } else {
        // Pick an action using oneOf
        const actionName = oneOf(Object.keys(proc.actions))
        return executeStep(state, processId, actionName, procState, proc, true)
      }
    },

    // Wrap invariants to use context
    invariants: config.invariants.map((inv) => ({
      name: inv.name,
      check: (state: FullState) => inv.check(toContext(state)),
    })),

    // Wrap liveness to use context
    liveness: config.liveness?.map((prop) => ({
      name: prop.name,
      check: (state: FullState) => prop.check(toContext(state)),
    })),

    // Wrap prune to use context
    // biome-ignore lint/style/noNonNullAssertion: we're checking if prune is defined
    prune: config.prune ? (state: FullState) => config.prune!(toContext(state)) : undefined,

    // Wrap symmetry to use context and convert back to internal state
    symmetry: config.symmetry
      ? (state: FullState) => {
          // biome-ignore lint/style/noNonNullAssertion: we're checking if symmetry is defined
          const ctx = config.symmetry!(toContext(state))
          // Convert context back to internal state (only shared state can change)
          return {
            __shared: ctx.state,
            __processes: state.__processes,
          }
        }
      : undefined,
  }
}

// =============================================================================
// Eventual consistency helpers
// =============================================================================

/**
 * Shape of an eventually-consistent value in state
 */
export interface EventualValueState<T> {
  /** The committed/visible value (what reads see) */
  current: T
  /** The pending value (what writes update) */
  pending: T
}

/**
 * An eventually-consistent value accessor.
 * Reads come from `current`, writes go to `pending`.
 * Use `eventualReplicator` to create a process that syncs pending → current.
 */
export interface EventualValue<K extends string, T> {
  /** The key in state where this value lives */
  readonly key: K
  /** Initial state for this value */
  readonly initial: EventualValueState<T>
  /** Read the current (committed) value */
  read<S extends Record<K, EventualValueState<T>>>(state: S): T
  /** Write to the pending value */
  write<S extends Record<K, EventualValueState<T>>>(state: S, value: T): void
  /** Sync pending to current (used by replicator) */
  sync<S extends Record<K, EventualValueState<T>>>(state: S): void
}

/**
 * Create an eventually-consistent value.
 *
 * This models a value where writes don't immediately become visible to readers.
 * Reads return the `current` value, writes update the `pending` value.
 * A replicator process (created with `eventualReplicator`) copies pending → current.
 *
 * @param key - The key in state where this value will live
 * @param initial - The initial value
 *
 * @example
 * const userCount = eventualValue('userCount', 0)
 *
 * interface State {
 *   userCount: EventualValueState<number>
 * }
 *
 * const worker = process<State>()({
 *   actions: {
 *     increment: (s) => {
 *       const count = userCount.read(s)     // reads current
 *       userCount.write(s, count + 1)       // writes to pending
 *       done()
 *     }
 *   }
 * })
 *
 * const replicator = eventualReplicator([userCount])
 *
 * processEntityModel({
 *   init: { userCount: userCount.initial },
 *   processes: { worker, replicator },
 *   invariants: [...]
 * })
 */
export function eventualValue<K extends string, T>(key: K, initial: T): EventualValue<K, T> {
  return {
    key,
    initial: {current: initial, pending: initial},
    read<S extends Record<K, EventualValueState<T>>>(state: S): T {
      // Access state[key] to trigger proxy yield, then get .current
      return state[key].current
    },
    write<S extends Record<K, EventualValueState<T>>>(state: S, value: T): void {
      // Use batch to make read-modify-write atomic (single yield)
      batch(() => {
        const ev = state[key]
        state[key] = {...ev, pending: value}
      })
    },
    sync<S extends Record<K, EventualValueState<T>>>(state: S): void {
      // Use batch to make read-modify-write atomic (single yield)
      batch(() => {
        const ev = state[key]
        state[key] = {...ev, current: ev.pending}
      })
    },
  }
}

/**
 * Create a replicator process that syncs eventual values.
 *
 * The replicator has one action per eventual value that copies pending → current.
 * The model checker will explore all possible interleavings of writes and syncs.
 *
 * @param values - Array of eventual values to replicate
 *
 * @example
 * const userCount = eventualValue('userCount', 0)
 * const orderTotal = eventualValue('orderTotal', 0)
 *
 * const replicator = eventualReplicator([userCount, orderTotal])
 * // Creates a process with actions: sync_userCount, sync_orderTotal
 */
export function eventualReplicator<S extends object>(
  // biome-ignore lint/suspicious/noExplicitAny: EventualValue types vary
  values: EventualValue<any, any>[],
): ProcessEntityDef<S, Record<string, never>> {
  const actions: Record<string, (state: S) => void> = {}

  for (const ev of values) {
    actions[`sync_${ev.key}`] = (state: S) => {
      // biome-ignore lint/suspicious/noExplicitAny: state contains EventualValueState for the key
      ev.sync(state as any)
    }
  }

  return {
    local: {},
    actions,
  }
}

// =============================================================================
// Re-export temporal logic module
// =============================================================================

export * from './temporal'

// =============================================================================
// Temporal property checking integration
// =============================================================================

import {checkTemporal, type TemporalCheckResult, type TemporalProp} from './temporal'

/**
 * Check temporal properties on a model using Büchi automaton and nested DFS
 */
export function checkTemporalProperties<S>(
  model: Model<S>,
  properties: TemporalProp<S>[],
  options: {maxStates?: number; stateKey?: (state: S) => string} = {},
): TemporalCheckResult<S>[] {
  const maxStates = options.maxStates ?? 10000
  const stateKey = options.stateKey ?? JSON.stringify

  // Get successors from model
  const getSuccessors = (state: S): S[] => {
    try {
      const transitions = runAllNonDet(() => model.next(state))
      const successors: S[] = []
      const seen = new Set<string>()

      for (const result of transitions) {
        const transArray = Array.isArray(result) ? result : [result]
        for (const {state: nextState} of transArray) {
          const key = stateKey(nextState)
          if (!seen.has(key)) {
            seen.add(key)
            successors.push(nextState)
          }
        }
      }
      return successors
    } catch {
      return [] // No successors (terminal state or guard failed)
    }
  }

  // Check each temporal property
  const results: TemporalCheckResult<S>[] = []

  for (const prop of properties) {
    const result = checkTemporal(prop, model.init, getSuccessors, stateKey, maxStates)
    results.push(result)
  }

  return results
}

/**
 * Run temporal property checking and print results
 */
export function runTemporal<S>(
  name: string,
  model: Model<S>,
  properties: TemporalProp<S>[],
  options: {maxStates?: number; stateKey?: (state: S) => string; formatState?: (state: S) => string} = {},
): TemporalCheckResult<S>[] {
  console.log(name)
  console.log('-'.repeat(60))

  const results = checkTemporalProperties(model, properties, options)

  for (const result of results) {
    switch (result.status) {
      case 'satisfied':
        console.log(`  ✓ ${result.name}: satisfied`)
        break
      case 'violated':
        console.log(`  ✗ ${result.name}: VIOLATED`)
        console.log(`    Counterexample cycle found (${result.cycle.length} states)`)
        break
      case 'inconclusive':
        console.log(`  ⚠ ${result.name}: inconclusive`)
        console.log(`    ${result.reason}`)
        break
    }
  }

  console.log()
  return results
}
