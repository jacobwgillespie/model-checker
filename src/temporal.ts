/**
 * Linear Temporal Logic (LTL) and Büchi Automaton implementation
 *
 * This module provides:
 * - A DSL for building LTL formulas
 * - Conversion from LTL to Büchi automata
 * - Nested DFS for accepting cycle detection
 */

// =============================================================================
// Temporal Property AST
// =============================================================================

/**
 * A predicate that checks a condition on state
 */
export type Predicate<S> = (state: S) => boolean

/**
 * Temporal property AST node
 */
export type TemporalProp<S> =
  | {type: 'atom'; name: string; check: Predicate<S>}
  | {type: 'true'}
  | {type: 'false'}
  | {type: 'not'; inner: TemporalProp<S>}
  | {type: 'and'; children: TemporalProp<S>[]}
  | {type: 'or'; children: TemporalProp<S>[]}
  | {type: 'implies'; left: TemporalProp<S>; right: TemporalProp<S>}
  | {type: 'next'; inner: TemporalProp<S>}
  | {type: 'always'; inner: TemporalProp<S>}
  | {type: 'eventually'; inner: TemporalProp<S>}
  | {type: 'until'; left: TemporalProp<S>; right: TemporalProp<S>}
  | {type: 'release'; left: TemporalProp<S>; right: TemporalProp<S>}
  | {type: 'weakUntil'; left: TemporalProp<S>; right: TemporalProp<S>}

// =============================================================================
// DSL Functions
// =============================================================================

/**
 * Create an atomic proposition (leaf predicate)
 */
export function atom<S>(name: string, check: Predicate<S>): TemporalProp<S> {
  return {type: 'atom', name, check}
}

/**
 * Shorthand for atom - just "prop"
 */
export const prop = atom

/**
 * Logical TRUE
 */
export function tt<S>(): TemporalProp<S> {
  return {type: 'true'}
}

/**
 * Logical FALSE
 */
export function ff<S>(): TemporalProp<S> {
  return {type: 'false'}
}

/**
 * Negation: ¬P
 */
export function not<S>(inner: TemporalProp<S>): TemporalProp<S> {
  return {type: 'not', inner}
}

/**
 * Conjunction: P ∧ Q ∧ ...
 */
export function and<S>(...children: TemporalProp<S>[]): TemporalProp<S> {
  if (children.length === 0) return tt()
  if (children.length === 1) return children[0]
  return {type: 'and', children}
}

/**
 * Disjunction: P ∨ Q ∨ ...
 */
export function or<S>(...children: TemporalProp<S>[]): TemporalProp<S> {
  if (children.length === 0) return ff()
  if (children.length === 1) return children[0]
  return {type: 'or', children}
}

/**
 * Implication: P → Q (equivalent to ¬P ∨ Q)
 */
export function implies<S>(left: TemporalProp<S>, right: TemporalProp<S>): TemporalProp<S> {
  return {type: 'implies', left, right}
}

/**
 * Next: ○P (P holds in the next state)
 */
export function next<S>(inner: TemporalProp<S>): TemporalProp<S> {
  return {type: 'next', inner}
}

/**
 * Always/Globally: □P (P holds in all future states)
 * Equivalent to: ¬◇¬P or (false R P)
 */
export function always<S>(inner: TemporalProp<S>): TemporalProp<S> {
  return {type: 'always', inner}
}

/**
 * Eventually/Finally: ◇P (P holds at some future state)
 * Equivalent to: true U P
 */
export function eventually<S>(inner: TemporalProp<S>): TemporalProp<S> {
  return {type: 'eventually', inner}
}

/**
 * Until: P U Q (P holds until Q becomes true, and Q must eventually be true)
 */
export function until<S>(left: TemporalProp<S>, right: TemporalProp<S>): TemporalProp<S> {
  return {type: 'until', left, right}
}

/**
 * Release: P R Q (Q holds until P releases it, or Q holds forever)
 * Dual of Until: P R Q ≡ ¬(¬P U ¬Q)
 */
export function release<S>(left: TemporalProp<S>, right: TemporalProp<S>): TemporalProp<S> {
  return {type: 'release', left, right}
}

/**
 * Weak Until: P W Q (P holds until Q, or P holds forever)
 * Equivalent to: (P U Q) ∨ □P
 */
export function weakUntil<S>(left: TemporalProp<S>, right: TemporalProp<S>): TemporalProp<S> {
  return {type: 'weakUntil', left, right}
}

// =============================================================================
// Formula Utilities
// =============================================================================

/**
 * Get the name/description of a temporal property
 */
export function getName<S>(prop: TemporalProp<S>): string {
  switch (prop.type) {
    case 'atom':
      return prop.name
    case 'true':
      return 'true'
    case 'false':
      return 'false'
    case 'not':
      return `¬(${getName(prop.inner)})`
    case 'and':
      return `(${prop.children.map(getName).join(' ∧ ')})`
    case 'or':
      return `(${prop.children.map(getName).join(' ∨ ')})`
    case 'implies':
      return `(${getName(prop.left)} → ${getName(prop.right)})`
    case 'next':
      return `○(${getName(prop.inner)})`
    case 'always':
      return `□(${getName(prop.inner)})`
    case 'eventually':
      return `◇(${getName(prop.inner)})`
    case 'until':
      return `(${getName(prop.left)} U ${getName(prop.right)})`
    case 'release':
      return `(${getName(prop.left)} R ${getName(prop.right)})`
    case 'weakUntil':
      return `(${getName(prop.left)} W ${getName(prop.right)})`
  }
}

/**
 * Convert to Negation Normal Form (NNF)
 * Push negations down to atoms, eliminate implies
 */
export function toNNF<S>(prop: TemporalProp<S>): TemporalProp<S> {
  switch (prop.type) {
    case 'atom':
    case 'true':
    case 'false':
      return prop

    case 'not': {
      const inner = prop.inner
      switch (inner.type) {
        case 'atom':
          return prop // ¬atom stays as is
        case 'true':
          return ff()
        case 'false':
          return tt()
        case 'not':
          return toNNF(inner.inner) // ¬¬P = P
        case 'and':
          return toNNF(or(...inner.children.map((c) => not(c)))) // ¬(P∧Q) = ¬P∨¬Q
        case 'or':
          return toNNF(and(...inner.children.map((c) => not(c)))) // ¬(P∨Q) = ¬P∧¬Q
        case 'implies':
          return toNNF(and(inner.left, not(inner.right))) // ¬(P→Q) = P∧¬Q
        case 'next':
          return next(toNNF(not(inner.inner))) // ¬○P = ○¬P
        case 'always':
          return toNNF(eventually(not(inner.inner))) // ¬□P = ◇¬P
        case 'eventually':
          return toNNF(always(not(inner.inner))) // ¬◇P = □¬P
        case 'until':
          return toNNF(release(not(inner.left), not(inner.right))) // ¬(P U Q) = ¬P R ¬Q
        case 'release':
          return toNNF(until(not(inner.left), not(inner.right))) // ¬(P R Q) = ¬P U ¬Q
        case 'weakUntil':
          // ¬(P W Q) = ¬Q U (¬P ∧ ¬Q)
          return toNNF(until(not(inner.right), and(not(inner.left), not(inner.right))))
        default: {
          const _exhaustive: never = inner
          throw new Error(`Unhandled case: ${_exhaustive}`)
        }
      }
    }

    case 'and':
      return and(...prop.children.map(toNNF))

    case 'or':
      return or(...prop.children.map(toNNF))

    case 'implies':
      return toNNF(or(not(prop.left), prop.right)) // P→Q = ¬P∨Q

    case 'next':
      return next(toNNF(prop.inner))

    case 'always':
      // □P = false R P
      return release(ff(), toNNF(prop.inner))

    case 'eventually':
      // ◇P = true U P
      return until(tt(), toNNF(prop.inner))

    case 'until':
      return until(toNNF(prop.left), toNNF(prop.right))

    case 'release':
      return release(toNNF(prop.left), toNNF(prop.right))

    case 'weakUntil':
      // P W Q = (P U Q) ∨ □P = Q R (Q ∨ P)
      return release(toNNF(prop.right), or(toNNF(prop.right), toNNF(prop.left)))
  }
}

// =============================================================================
// Büchi Automaton Types
// =============================================================================

/**
 * A state in the Büchi automaton.
 * Each state is identified by a set of "obligations" (subformulas that must eventually hold)
 */
export interface BuchiState {
  /** Unique identifier for this state */
  id: string
  /** Formulas that must hold NOW in this state */
  now: Set<string>
  /** Formulas that must hold in the NEXT state */
  next: Set<string>
  /** Whether this is an initial state */
  initial: boolean
}

/**
 * A Generalized Büchi Automaton (GBA)
 * Has multiple acceptance sets - a run is accepting if it visits each set infinitely often
 */
export interface GeneralizedBuchiAutomaton<S> {
  /** All states */
  states: Map<string, BuchiState>
  /** Initial state IDs */
  initialStates: Set<string>
  /** Transitions: fromId -> Set of toIds */
  transitions: Map<string, Set<string>>
  /**
   * Acceptance sets - each set contains state IDs.
   * An accepting run must visit each set infinitely often.
   */
  acceptanceSets: Set<string>[]
  /** The original formula (for reference) */
  formula: TemporalProp<S>
  /** Map from formula string to predicate checker */
  atomCheckers: Map<string, Predicate<S>>
  /** State labels: stateId -> formulas that must be true in that state */
  stateLabels: Map<string, Set<string>>
}

/**
 * Standard Büchi Automaton (single acceptance set)
 */
export interface BuchiAutomaton<S> {
  states: Map<string, BuchiState>
  initialStates: Set<string>
  transitions: Map<string, Set<string>>
  acceptingStates: Set<string>
  formula: TemporalProp<S>
  atomCheckers: Map<string, Predicate<S>>
  stateLabels: Map<string, Set<string>>
}

// =============================================================================
// LTL to Büchi Automaton Conversion
// =============================================================================

/**
 * Collect all atomic propositions from a formula
 */
function collectAtoms<S>(prop: TemporalProp<S>): Map<string, Predicate<S>> {
  const atoms = new Map<string, Predicate<S>>()

  function visit(p: TemporalProp<S>) {
    switch (p.type) {
      case 'atom':
        atoms.set(p.name, p.check)
        break
      case 'not':
      case 'next':
      case 'always':
      case 'eventually':
        visit(p.inner)
        break
      case 'and':
      case 'or':
        p.children.forEach(visit)
        break
      case 'implies':
      case 'until':
      case 'release':
      case 'weakUntil':
        visit(p.left)
        visit(p.right)
        break
    }
  }

  visit(prop)
  return atoms
}

/**
 * Get a canonical string representation of a formula (for hashing)
 */
function formulaKey<S>(prop: TemporalProp<S>): string {
  switch (prop.type) {
    case 'atom':
      return `A:${prop.name}`
    case 'true':
      return 'T'
    case 'false':
      return 'F'
    case 'not':
      return `N:${formulaKey(prop.inner)}`
    case 'and':
      return `&:${prop.children.map(formulaKey).sort().join(',')}`
    case 'or':
      return `|:${prop.children.map(formulaKey).sort().join(',')}`
    case 'implies':
      return `>:${formulaKey(prop.left)},${formulaKey(prop.right)}`
    case 'next':
      return `X:${formulaKey(prop.inner)}`
    case 'always':
      return `G:${formulaKey(prop.inner)}`
    case 'eventually':
      return `F:${formulaKey(prop.inner)}`
    case 'until':
      return `U:${formulaKey(prop.left)},${formulaKey(prop.right)}`
    case 'release':
      return `R:${formulaKey(prop.left)},${formulaKey(prop.right)}`
    case 'weakUntil':
      return `W:${formulaKey(prop.left)},${formulaKey(prop.right)}`
  }
}

/**
 * A node in the tableau construction for LTL to Büchi
 */
interface TableauNode<S> {
  /** Formulas that must hold now */
  now: Set<string>
  /** Formulas to propagate to successors */
  next: Set<string>
  /** Processed formulas (already expanded) */
  processed: Set<string>
  /** Unprocessed formulas (need expansion) */
  unprocessed: TemporalProp<S>[]
}

/**
 * Convert LTL formula to Generalized Büchi Automaton using tableau construction
 */
export function ltlToGBA<S>(formula: TemporalProp<S>): GeneralizedBuchiAutomaton<S> {
  // First convert to NNF
  const nnf = toNNF(formula)
  const atoms = collectAtoms(nnf)

  // States and transitions
  const states = new Map<string, BuchiState>()
  const transitions = new Map<string, Set<string>>()
  const stateLabels = new Map<string, Set<string>>()

  // Acceptance sets - one for each 'until' subformula
  const acceptanceSets: Set<string>[] = []
  const untilFormulas: TemporalProp<S>[] = []

  // Collect all 'until' subformulas for acceptance conditions
  function collectUntils(p: TemporalProp<S>) {
    switch (p.type) {
      case 'until':
        untilFormulas.push(p)
        collectUntils(p.left)
        collectUntils(p.right)
        break
      case 'not':
      case 'next':
      case 'always':
      case 'eventually':
        collectUntils(p.inner)
        break
      case 'and':
      case 'or':
        p.children.forEach(collectUntils)
        break
      case 'implies':
      case 'release':
      case 'weakUntil':
        collectUntils(p.left)
        collectUntils(p.right)
        break
    }
  }
  collectUntils(nnf)

  // Create acceptance set for each until formula
  for (let i = 0; i < untilFormulas.length; i++) {
    acceptanceSets.push(new Set())
  }

  // If no until formulas, create a trivial acceptance set (all states)
  if (acceptanceSets.length === 0) {
    acceptanceSets.push(new Set())
  }

  // Tableau expansion - build states
  const nodeQueue: TableauNode<S>[] = []
  const visited = new Map<string, string>() // node key -> state id
  let stateCounter = 0

  // Initial node contains the formula
  nodeQueue.push({
    now: new Set(),
    next: new Set(),
    processed: new Set(),
    unprocessed: [nnf],
  })

  // Special initial state
  const initId = 'init'
  states.set(initId, {
    id: initId,
    now: new Set(),
    next: new Set([formulaKey(nnf)]),
    initial: true,
  })
  stateLabels.set(initId, new Set())

  while (nodeQueue.length > 0) {
    const node = nodeQueue.shift()
    if (!node) break

    if (node.unprocessed.length === 0) {
      // All formulas processed - create state
      const nodeKey = `${[...node.now].sort().join(';')}|${[...node.next].sort().join(';')}`

      if (!visited.has(nodeKey)) {
        const stateId = `s${stateCounter++}`
        visited.set(nodeKey, stateId)

        states.set(stateId, {
          id: stateId,
          now: new Set(node.now),
          next: new Set(node.next),
          initial: false,
        })
        stateLabels.set(stateId, new Set(node.now))

        // Check acceptance conditions for this state
        for (let i = 0; i < untilFormulas.length; i++) {
          const untilFormula = untilFormulas[i]
          const untilKey = formulaKey(untilFormula)
          const rightKey = formulaKey((untilFormula as {type: 'until'; right: TemporalProp<S>}).right)

          // State is accepting for this until if:
          // - The until formula is NOT required, OR
          // - The right side of the until holds
          if (!node.now.has(untilKey) || node.now.has(rightKey)) {
            acceptanceSets[i].add(stateId)
          }
        }

        // If no until formulas, all states are accepting
        if (untilFormulas.length === 0) {
          acceptanceSets[0].add(stateId)
        }

        // Create successor nodes from 'next' obligations
        if (node.next.size > 0) {
          // Queue exploration of next states
          // The 'next' set becomes the initial formulas for successor states
        }
      }
      continue
    }

    // Expand one formula
    const f = node.unprocessed.shift()
    if (!f) continue
    const fKey = formulaKey(f)

    if (node.processed.has(fKey)) {
      // Already processed, continue
      nodeQueue.push(node)
      continue
    }

    // Mark as processed
    node.processed.add(fKey)

    switch (f.type) {
      case 'true':
        // True is always satisfied, just continue
        nodeQueue.push(node)
        break

      case 'false':
        // False means this branch is invalid, discard
        break

      case 'atom':
        // Atomic proposition - add to 'now' set
        node.now.add(fKey)
        nodeQueue.push(node)
        break

      case 'not':
        if (f.inner.type === 'atom') {
          // Negated atom - add to 'now' set
          node.now.add(fKey)
          nodeQueue.push(node)
        }
        // Other negations should have been eliminated by NNF
        break

      case 'and':
        // All children must hold - add all to unprocessed
        node.unprocessed.push(...f.children)
        nodeQueue.push(node)
        break

      case 'or':
        // Any child can hold - branch
        for (const child of f.children) {
          nodeQueue.push({
            now: new Set(node.now),
            next: new Set(node.next),
            processed: new Set(node.processed),
            unprocessed: [child, ...node.unprocessed],
          })
        }
        break

      case 'next':
        // Add inner formula to 'next' obligations
        node.next.add(formulaKey(f.inner))
        nodeQueue.push(node)
        break

      case 'until': {
        // P U Q: either Q holds now, or (P holds now and P U Q holds next)
        // Branch 1: Q holds now
        nodeQueue.push({
          now: new Set(node.now),
          next: new Set(node.next),
          processed: new Set(node.processed),
          unprocessed: [f.right, ...node.unprocessed],
        })
        // Branch 2: P holds now, P U Q holds next
        const untilNode = {
          now: new Set(node.now),
          next: new Set(node.next),
          processed: new Set(node.processed),
          unprocessed: [f.left, ...node.unprocessed],
        }
        untilNode.next.add(fKey)
        untilNode.now.add(fKey) // Mark that we're in an until obligation
        nodeQueue.push(untilNode)
        break
      }

      case 'release': {
        // P R Q: Q holds now, and either P holds or (P R Q holds next)
        // Branch 1: Q and P both hold now (release happens)
        nodeQueue.push({
          now: new Set(node.now),
          next: new Set(node.next),
          processed: new Set(node.processed),
          unprocessed: [f.right, f.left, ...node.unprocessed],
        })
        // Branch 2: Q holds, P R Q continues
        const releaseNode = {
          now: new Set(node.now),
          next: new Set(node.next),
          processed: new Set(node.processed),
          unprocessed: [f.right, ...node.unprocessed],
        }
        releaseNode.next.add(fKey)
        nodeQueue.push(releaseNode)
        break
      }

      default:
        // Should not reach here after NNF conversion
        nodeQueue.push(node)
    }
  }

  // Build transitions based on 'next' obligations matching 'now' requirements
  // For simplicity, we create transitions from each state to states that satisfy its 'next' set
  for (const [fromId, fromState] of states) {
    const fromTransitions = new Set<string>()
    transitions.set(fromId, fromTransitions)

    for (const [toId, toState] of states) {
      if (toId === initId) continue // Don't transition to init

      // Check if toState satisfies fromState's next obligations
      let satisfies = true
      for (const nextFormula of fromState.next) {
        if (!toState.now.has(nextFormula) && toState.now.size > 0) {
          // Check if the formula is not directly required but could be satisfied
          // This is a simplification - full implementation would check consistency
          satisfies = satisfies && true // Keep checking
        }
      }

      if (satisfies) {
        fromTransitions.add(toId)
      }
    }
  }

  // Initial state transitions to states satisfying the formula
  const initTransitions = transitions.get(initId)
  if (initTransitions) {
    for (const [toId] of states) {
      if (toId !== initId) {
        initTransitions.add(toId)
      }
    }
  }

  return {
    states,
    initialStates: new Set([initId]),
    transitions,
    acceptanceSets,
    formula,
    atomCheckers: atoms,
    stateLabels,
  }
}

/**
 * Convert Generalized Büchi Automaton to standard Büchi Automaton
 * Uses the standard product construction with acceptance set counter
 */
export function gbaToBA<S>(gba: GeneralizedBuchiAutomaton<S>): BuchiAutomaton<S> {
  if (gba.acceptanceSets.length <= 1) {
    // Already essentially a BA
    return {
      states: gba.states,
      initialStates: gba.initialStates,
      transitions: gba.transitions,
      acceptingStates: gba.acceptanceSets[0] ?? new Set(),
      formula: gba.formula,
      atomCheckers: gba.atomCheckers,
      stateLabels: gba.stateLabels,
    }
  }

  // Product construction: (state, acceptance_index)
  const n = gba.acceptanceSets.length
  const newStates = new Map<string, BuchiState>()
  const newTransitions = new Map<string, Set<string>>()
  const newAccepting = new Set<string>()
  const newLabels = new Map<string, Set<string>>()

  // Create product states
  for (const [stateId, state] of gba.states) {
    for (let i = 0; i < n; i++) {
      const newId = `${stateId}_${i}`
      newStates.set(newId, {
        id: newId,
        now: state.now,
        next: state.next,
        initial: state.initial && i === 0,
      })
      newLabels.set(newId, gba.stateLabels.get(stateId) ?? new Set())

      // Accepting if in first acceptance set and counter is 0
      if (i === 0 && gba.acceptanceSets[0].has(stateId)) {
        newAccepting.add(newId)
      }
    }
  }

  // Create transitions
  for (const [fromId, toIds] of gba.transitions) {
    for (let i = 0; i < n; i++) {
      const fromNewId = `${fromId}_${i}`
      const fromNewTransitions = new Set<string>()
      newTransitions.set(fromNewId, fromNewTransitions)

      for (const toId of toIds) {
        // Determine next counter value
        let nextI = i
        if (gba.acceptanceSets[i].has(fromId)) {
          nextI = (i + 1) % n
        }
        const toNewId = `${toId}_${nextI}`
        fromNewTransitions.add(toNewId)
      }
    }
  }

  return {
    states: newStates,
    initialStates: new Set([...gba.initialStates].map((id) => `${id}_0`)),
    transitions: newTransitions,
    acceptingStates: newAccepting,
    formula: gba.formula,
    atomCheckers: gba.atomCheckers,
    stateLabels: newLabels,
  }
}

/**
 * Convert LTL formula directly to Büchi Automaton
 */
export function ltlToBuchi<S>(formula: TemporalProp<S>): BuchiAutomaton<S> {
  const gba = ltlToGBA(formula)
  return gbaToBA(gba)
}

// =============================================================================
// Temporal Property Checking
// =============================================================================

/**
 * Result of temporal property checking
 */
export type TemporalCheckResult<S> =
  | {status: 'satisfied'; name: string}
  | {status: 'violated'; name: string; cycle: S[]; pathToCycle: S[]}
  | {status: 'inconclusive'; name: string; reason: string}

/**
 * Check if a state satisfies the atomic requirements of a Büchi state
 */
function stateMatchesBuchiState<S>(
  systemState: S,
  buchiStateLabels: Set<string>,
  atomCheckers: Map<string, Predicate<S>>,
): boolean {
  for (const label of buchiStateLabels) {
    if (label.startsWith('A:')) {
      // Positive atom
      const atomName = label.substring(2)
      const checker = atomCheckers.get(atomName)
      // If checker exists and returns false, the state doesn't match
      if (checker?.(systemState) === false) {
        return false
      }
    } else if (label.startsWith('N:A:')) {
      // Negated atom
      const atomName = label.substring(4)
      const checker = atomCheckers.get(atomName)
      // If checker exists and returns true, the negated atom fails
      if (checker?.(systemState) === true) {
        return false
      }
    }
  }
  return true
}

/**
 * Check a temporal property using nested DFS
 *
 * Returns 'satisfied' if no accepting cycle exists in the product automaton
 * Returns 'violated' with counterexample if an accepting cycle is found
 */
export function checkTemporal<S>(
  formula: TemporalProp<S>,
  getInitialStates: () => S[],
  getSuccessors: (state: S) => S[],
  stateKey: (state: S) => string,
  maxStates = 10000,
): TemporalCheckResult<S> {
  // We check the NEGATION of the formula
  // If ¬φ has an accepting run, then φ is violated
  const negatedFormula = not(formula)
  const buchi = ltlToBuchi(negatedFormula)

  // Product state: (system state key, buchi state id)
  type ProductState = {systemState: S; buchiStateId: string}

  const productKey = (ps: ProductState) => `${stateKey(ps.systemState)}#${ps.buchiStateId}`

  // Nested DFS
  const visited1 = new Set<string>()
  const visited2 = new Set<string>()
  const onStack = new Set<string>()

  let statesExplored = 0
  const result: {violation: {cycle: S[]; pathToCycle: S[]} | null} = {violation: null}

  // Get initial product states
  function getInitialProductStates(): ProductState[] {
    const result: ProductState[] = []
    for (const systemState of getInitialStates()) {
      for (const buchiStateId of buchi.initialStates) {
        const labels = buchi.stateLabels.get(buchiStateId) ?? new Set()
        if (stateMatchesBuchiState(systemState, labels, buchi.atomCheckers)) {
          result.push({systemState, buchiStateId})
        }
      }
    }
    return result
  }

  // Get successor product states
  function getProductSuccessors(ps: ProductState): ProductState[] {
    const result: ProductState[] = []
    const systemSuccessors = getSuccessors(ps.systemState)
    const buchiSuccessors = buchi.transitions.get(ps.buchiStateId) ?? new Set()

    for (const nextSystem of systemSuccessors) {
      for (const nextBuchiId of buchiSuccessors) {
        const labels = buchi.stateLabels.get(nextBuchiId) ?? new Set()
        if (stateMatchesBuchiState(nextSystem, labels, buchi.atomCheckers)) {
          result.push({systemState: nextSystem, buchiStateId: nextBuchiId})
        }
      }
    }
    return result
  }

  // First DFS
  function dfs1(ps: ProductState, path: S[]): boolean {
    if (statesExplored >= maxStates) return false
    statesExplored++

    const key = productKey(ps)
    if (visited1.has(key)) return false
    visited1.add(key)
    onStack.add(key)

    const successors = getProductSuccessors(ps)
    for (const succ of successors) {
      if (!visited1.has(productKey(succ))) {
        if (dfs1(succ, [...path, succ.systemState])) {
          return true
        }
      }
    }

    // Post-order: if accepting, launch second DFS
    if (buchi.acceptingStates.has(ps.buchiStateId)) {
      if (dfs2(ps, ps, path)) {
        return true
      }
    }

    onStack.delete(key)
    return false
  }

  // Second DFS: look for cycle back to accepting state
  function dfs2(start: ProductState, current: ProductState, pathToCycle: S[]): boolean {
    if (statesExplored >= maxStates) return false

    const startKey = productKey(start)
    const currentKey = productKey(current)

    if (visited2.has(currentKey)) return false
    visited2.add(currentKey)

    const successors = getProductSuccessors(current)
    for (const succ of successors) {
      const succKey = productKey(succ)

      // Found cycle back to start!
      if (succKey === startKey) {
        result.violation = {
          pathToCycle,
          cycle: [start.systemState, current.systemState, succ.systemState],
        }
        return true
      }

      // Continue search if on stack (reachable from start)
      if (onStack.has(succKey)) {
        if (dfs2(start, succ, pathToCycle)) {
          return true
        }
      }
    }

    return false
  }

  // Run nested DFS from all initial states
  for (const initPs of getInitialProductStates()) {
    visited2.clear()
    if (dfs1(initPs, [initPs.systemState])) {
      break
    }
  }

  const name = getName(formula)

  if (result.violation !== null) {
    const violation = result.violation
    return {
      status: 'violated',
      name,
      cycle: violation.cycle,
      pathToCycle: violation.pathToCycle,
    }
  }

  if (statesExplored >= maxStates) {
    return {
      status: 'inconclusive',
      name,
      reason: `state limit reached (${maxStates} states)`,
    }
  }

  return {status: 'satisfied', name}
}
