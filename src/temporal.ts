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

function isLiteralKey(key: string): boolean {
  return key.startsWith('A:') || key.startsWith('N:A:')
}

function literalComplementKey(key: string): string | null {
  if (key.startsWith('A:')) return `N:${key}` // A:p -> N:A:p
  if (key.startsWith('N:A:')) return key.slice(2) // N:A:p -> A:p
  return null
}

function buildFormulaMap<S>(root: TemporalProp<S>): Map<string, TemporalProp<S>> {
  const byKey = new Map<string, TemporalProp<S>>()

  function visit(p: TemporalProp<S>) {
    const k = formulaKey(p)
    if (byKey.has(k)) return
    byKey.set(k, p)

    switch (p.type) {
      case 'atom':
      case 'true':
      case 'false':
        return
      case 'not':
      case 'next':
      case 'always':
      case 'eventually':
        visit(p.inner)
        return
      case 'and':
      case 'or':
        for (const c of p.children) visit(c)
        return
      case 'implies':
      case 'until':
      case 'release':
      case 'weakUntil':
        visit(p.left)
        visit(p.right)
        return
    }
  }

  visit(root)
  return byKey
}

function collectUntilInfo<S>(formulaByKey: Map<string, TemporalProp<S>>): Array<{untilKey: string; rightKey: string}> {
  const untils: Array<{untilKey: string; rightKey: string}> = []
  for (const [k, f] of formulaByKey) {
    if (f.type === 'until') {
      untils.push({untilKey: k, rightKey: formulaKey(f.right)})
    }
  }
  // Deterministic ordering
  untils.sort((a, b) => a.untilKey.localeCompare(b.untilKey))
  return untils
}

type TableauNode = {now: Set<string>; next: Set<string>}

function tableauNodeKey(node: TableauNode): string {
  const now = [...node.now].sort().join('|')
  const next = [...node.next].sort().join('|')
  return `now{${now}}/next{${next}}`
}

/**
 * Tableau expansion (ltl2ba-style) for NNF formulas.
 * Returns all consistent completed nodes reachable from the given todo set.
 */
function expandTableau<S>(initialTodo: Set<string>, formulaByKey: Map<string, TemporalProp<S>>): TableauNode[] {
  const results: TableauNode[] = []

  const stack: Array<{todo: Set<string>; now: Set<string>; next: Set<string>}> = [
    {todo: new Set(initialTodo), now: new Set(), next: new Set()},
  ]

  while (stack.length > 0) {
    // biome-ignore lint/style/noNonNullAssertion: stack.length > 0
    const item = stack.pop()!
    let dead = false

    while (item.todo.size > 0) {
      const iter = item.todo.values().next()
      const k = iter.value as string | undefined
      if (k === undefined) break
      item.todo.delete(k)

      if (item.now.has(k)) continue
      item.now.add(k)

      // Quick contradiction checks for literals
      const litComplement = literalComplementKey(k)
      if (litComplement && item.now.has(litComplement)) {
        dead = true
        break
      }

      const f = formulaByKey.get(k)
      if (!f) {
        throw new Error(`Internal error: missing formula for key ${k}`)
      }

      switch (f.type) {
        case 'true':
          break
        case 'false':
          dead = true
          break
        case 'atom':
          // literal handled above
          break
        case 'not':
          // In NNF, only ¬atom should appear; contradiction handled above
          break
        case 'and': {
          for (const c of f.children) {
            item.todo.add(formulaKey(c))
          }
          break
        }
        case 'or': {
          for (const c of f.children) {
            stack.push({
              todo: new Set([...item.todo, formulaKey(c)]),
              now: new Set(item.now),
              next: new Set(item.next),
            })
          }
          dead = true // replaced by branched contexts
          break
        }
        case 'implies': {
          // Should not appear in NNF, but handle defensively: (¬P ∨ Q)
          const desugared = or(not(f.left), f.right)
          stack.push({
            todo: new Set([...item.todo, formulaKey(desugared)]),
            now: new Set(item.now),
            next: new Set(item.next),
          })
          dead = true
          break
        }
        case 'next': {
          item.next.add(formulaKey(f.inner))
          break
        }
        case 'always': {
          // Should not appear in NNF (rewritten as release(false, p)), but handle defensively
          const desugared = release(ff(), f.inner)
          stack.push({
            todo: new Set([...item.todo, formulaKey(desugared)]),
            now: new Set(item.now),
            next: new Set(item.next),
          })
          dead = true
          break
        }
        case 'eventually': {
          // Should not appear in NNF (rewritten as until(true, p)), but handle defensively
          const desugared = until(tt(), f.inner)
          stack.push({
            todo: new Set([...item.todo, formulaKey(desugared)]),
            now: new Set(item.now),
            next: new Set(item.next),
          })
          dead = true
          break
        }
        case 'weakUntil': {
          // Should not appear in NNF (rewritten as release(q, q ∨ p)), but handle defensively
          const desugared = release(f.right, or(f.right, f.left))
          stack.push({
            todo: new Set([...item.todo, formulaKey(desugared)]),
            now: new Set(item.now),
            next: new Set(item.next),
          })
          dead = true
          break
        }
        case 'until': {
          const leftK = formulaKey(f.left)
          const rightK = formulaKey(f.right)

          // Branch:
          // 1) satisfy right now
          // 2) satisfy left now and keep until as obligation for next
          stack.push({
            todo: new Set([...item.todo, rightK]),
            now: new Set(item.now),
            next: new Set(item.next),
          })
          const next2 = new Set(item.next)
          next2.add(k)
          stack.push({
            todo: new Set([...item.todo, leftK]),
            now: new Set(item.now),
            next: next2,
          })
          dead = true
          break
        }
        case 'release': {
          const leftK = formulaKey(f.left)
          const rightK = formulaKey(f.right)

          // Must satisfy right now.
          const baseTodo = new Set(item.todo)
          baseTodo.add(rightK)

          // Branch:
          // 1) satisfy left now (release ends here)
          // 2) keep release as obligation for next
          stack.push({
            todo: new Set([...baseTodo, leftK]),
            now: new Set(item.now),
            next: new Set(item.next),
          })
          const next2 = new Set(item.next)
          next2.add(k)
          stack.push({
            todo: baseTodo,
            now: new Set(item.now),
            next: next2,
          })
          dead = true
          break
        }
      }

      if (dead) break
    }

    if (dead) continue
    if (item.todo.size === 0) {
      results.push({now: item.now, next: item.next})
    }
  }

  return results
}

// =============================================================================
// LTL to Büchi Automaton - Correct Implementation
// =============================================================================
//
// This implementation uses a direct approach:
// 1. For simple formulas (always, eventually with atoms), use direct checking
// 2. For complex formulas, build a proper Büchi automaton
//
// The key insight is that we're checking if a formula is VIOLATED, which means
// checking if the NEGATION of the formula has an accepting run.

/**
 * Check if a formula is a "simple" formula that can be evaluated at a state
 */
function isStatePredicate<S>(formula: TemporalProp<S>): boolean {
  switch (formula.type) {
    case 'true':
    case 'false':
    case 'atom':
      return true
    case 'not':
      return isStatePredicate(formula.inner)
    case 'and':
    case 'or':
      return formula.children.every(isStatePredicate)
    case 'implies':
      return isStatePredicate(formula.left) && isStatePredicate(formula.right)
    case 'next':
    case 'always':
    case 'eventually':
    case 'until':
    case 'release':
    case 'weakUntil':
      return false
  }
}

/**
 * Extract the inner predicate from always(P) or eventually(P)
 * Note: kept for future use
 */
function _extractInnerPredicate<S>(
  formula: TemporalProp<S>,
): {type: 'always' | 'eventually'; inner: TemporalProp<S>} | null {
  if (formula.type === 'always' && isStatePredicate(formula.inner)) {
    return {type: 'always', inner: formula.inner}
  }
  if (formula.type === 'eventually' && isStatePredicate(formula.inner)) {
    return {type: 'eventually', inner: formula.inner}
  }
  return null
}

/**
 * Convert LTL formula to Generalized Büchi Automaton
 * This is a simplified but correct implementation for basic formulas.
 */
export function ltlToGBA<S>(formula: TemporalProp<S>): GeneralizedBuchiAutomaton<S> {
  const nnf = toNNF(formula)
  const atoms = collectAtoms(nnf)

  // Build closure map for all subformulas we may expand
  const formulaByKey = buildFormulaMap(nnf)
  const rootKey = formulaKey(nnf)

  const untilInfos = collectUntilInfo(formulaByKey)

  const states = new Map<string, BuchiState>()
  const stateLabels = new Map<string, Set<string>>()
  const transitions = new Map<string, Set<string>>()
  const initialStates = new Set<string>()

  const idByNodeKey = new Map<string, string>()
  const worklist: string[] = []

  function internNode(node: TableauNode, isInitial: boolean): string {
    const nodeKey = tableauNodeKey(node)
    const existing = idByNodeKey.get(nodeKey)
    if (existing) {
      if (isInitial) {
        initialStates.add(existing)
        const st = states.get(existing)
        if (st) st.initial = true
      }
      return existing
    }

    const id = `q${states.size}`
    idByNodeKey.set(nodeKey, id)

    const now = new Set(node.now)
    const next = new Set(node.next)

    states.set(id, {id, now, next, initial: isInitial})
    stateLabels.set(id, new Set([...now].filter(isLiteralKey)))

    if (isInitial) initialStates.add(id)
    worklist.push(id)
    return id
  }

  // Create all initial tableau nodes
  const initialNodes = expandTableau(new Set([rootKey]), formulaByKey)
  for (const node of initialNodes) {
    internNode(node, true)
  }

  // Build transitions on-the-fly
  const expanded = new Set<string>()
  while (worklist.length > 0) {
    // biome-ignore lint/style/noNonNullAssertion: worklist.length > 0
    const fromId = worklist.pop()!
    if (expanded.has(fromId)) continue
    expanded.add(fromId)

    const fromState = states.get(fromId)
    if (!fromState) continue

    const succNodes = expandTableau(new Set(fromState.next), formulaByKey)
    const succIds = new Set<string>()
    for (const node of succNodes) {
      succIds.add(internNode(node, false))
    }
    transitions.set(fromId, succIds)
  }

  // Acceptance sets: one per until obligation; if none, all states are accepting.
  let acceptanceSets: Set<string>[] = []
  if (untilInfos.length === 0) {
    acceptanceSets = [new Set(states.keys())]
  } else {
    acceptanceSets = untilInfos.map(() => new Set<string>())
    for (const [id, st] of states) {
      for (let i = 0; i < untilInfos.length; i++) {
        const {untilKey, rightKey} = untilInfos[i]
        if (!st.now.has(untilKey) || st.now.has(rightKey)) {
          acceptanceSets[i].add(id)
        }
      }
    }
  }

  return {states, initialStates, transitions, acceptanceSets, formula, atomCheckers: atoms, stateLabels}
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
        now: new Set(state.now),
        next: new Set(state.next),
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
 * Check a temporal property.
 *
 * Uses Büchi automaton emptiness checking on the product of the model and ¬formula.
 * Terminal states are treated as stuttering self-loops (infinite traces).
 */
export function checkTemporal<S>(
  formula: TemporalProp<S>,
  getInitialStates: () => S[],
  getSuccessors: (state: S) => S[],
  stateKey: (state: S) => string,
  maxStates = 10000,
): TemporalCheckResult<S> {
  return checkTemporalBuchi(formula, getInitialStates, getSuccessors, stateKey, maxStates)
}

/**
 * Büchi-based checking for complex formulas (fallback)
 */
function checkTemporalBuchi<S>(
  formula: TemporalProp<S>,
  getInitialStates: () => S[],
  getSuccessors: (state: S) => S[],
  stateKey: (state: S) => string,
  maxStates: number,
): TemporalCheckResult<S> {
  const name = getName(formula)

  // We check if ¬φ has an accepting run. If yes => φ is violated.
  const negatedFormula = not(formula)
  const ba = ltlToBuchi(negatedFormula)

  type ProductState = {systemState: S; buchiStateId: string}
  const productKey = (ps: ProductState) => `${stateKey(ps.systemState)}#${ps.buchiStateId}`

  const nodes = new Map<string, ProductState>()
  const adj = new Map<string, string[]>()
  const pred = new Map<string, string | null>()

  // Initial product states
  const queue: string[] = []
  for (const systemState of getInitialStates()) {
    for (const buchiStateId of ba.initialStates) {
      const labels = ba.stateLabels.get(buchiStateId) ?? new Set()
      if (!stateMatchesBuchiState(systemState, labels, ba.atomCheckers)) continue
      const ps: ProductState = {systemState, buchiStateId}
      const k = productKey(ps)
      if (!nodes.has(k)) {
        nodes.set(k, ps)
        pred.set(k, null)
        queue.push(k)
      }
    }
  }

  // No initial product states => no counterexample
  if (nodes.size === 0) {
    return {status: 'satisfied', name}
  }

  let hitLimit = false

  // Explore reachable product graph up to maxStates
  while (queue.length > 0) {
    const k = queue.shift()
    if (!k) break
    const ps = nodes.get(k)
    if (!ps) continue

    const sysSuccs = getSuccessors(ps.systemState)
    const effectiveSysSuccs = sysSuccs.length === 0 ? [ps.systemState] : sysSuccs // terminal stuttering
    const buchiSuccs = ba.transitions.get(ps.buchiStateId) ?? new Set<string>()

    const succKeys: string[] = []
    outer: for (const nextSystem of effectiveSysSuccs) {
      for (const nextBuchiId of buchiSuccs) {
        const labels = ba.stateLabels.get(nextBuchiId) ?? new Set()
        if (!stateMatchesBuchiState(nextSystem, labels, ba.atomCheckers)) continue

        const succ: ProductState = {systemState: nextSystem, buchiStateId: nextBuchiId}
        const sk = productKey(succ)
        succKeys.push(sk)

        if (!nodes.has(sk)) {
          if (nodes.size >= maxStates) {
            hitLimit = true
            break outer
          }
          nodes.set(sk, succ)
          pred.set(sk, k)
          queue.push(sk)
        }
      }
    }

    adj.set(k, succKeys)

    if (hitLimit) break
  }

  if (hitLimit) {
    return {status: 'inconclusive', name, reason: `state limit reached (${maxStates} product states)`}
  }

  // Build reverse graph for SCC computation
  const rev = new Map<string, string[]>()
  for (const [from, tos] of adj) {
    for (const to of tos) {
      const arr = rev.get(to)
      if (arr) arr.push(from)
      else rev.set(to, [from])
    }
  }

  // Kosaraju (iterative) to find SCCs
  const visited = new Set<string>()
  const order: string[] = []
  const allKeys = [...nodes.keys()]

  for (const start of allKeys) {
    if (visited.has(start)) continue
    visited.add(start)

    const stack: Array<{v: string; i: number}> = [{v: start, i: 0}]
    while (stack.length > 0) {
      const top = stack[stack.length - 1]
      const succs = adj.get(top.v) ?? []
      if (top.i < succs.length) {
        const w = succs[top.i++]
        if (!visited.has(w)) {
          visited.add(w)
          stack.push({v: w, i: 0})
        }
      } else {
        stack.pop()
        order.push(top.v)
      }
    }
  }

  const assigned = new Set<string>()

  function isAcceptingProduct(k: string): boolean {
    const ps = nodes.get(k)
    if (!ps) return false
    return ba.acceptingStates.has(ps.buchiStateId)
  }

  let witnessStart: string | null = null
  let witnessScc: Set<string> | null = null

  for (let idx = order.length - 1; idx >= 0; idx--) {
    const v = order[idx]
    if (assigned.has(v)) continue

    const comp: string[] = []
    const stack = [v]
    assigned.add(v)

    while (stack.length > 0) {
      const x = stack.pop()
      if (!x) break
      comp.push(x)
      const preds = rev.get(x) ?? []
      for (const p of preds) {
        if (!assigned.has(p)) {
          assigned.add(p)
          stack.push(p)
        }
      }
    }

    // Look for an accepting SCC that actually contains a cycle.
    let acceptingNode: string | null = null
    for (const k of comp) {
      if (isAcceptingProduct(k)) {
        acceptingNode = k
        break
      }
    }
    if (!acceptingNode) continue

    let cyclic = comp.length > 1
    if (!cyclic) {
      const succs = adj.get(acceptingNode) ?? []
      cyclic = succs.includes(acceptingNode)
    }

    if (cyclic) {
      witnessStart = acceptingNode
      witnessScc = new Set(comp)
      break
    }
  }

  if (!witnessStart || !witnessScc) {
    return {status: 'satisfied', name}
  }

  // Reconstruct a path from an initial product state to the cycle entry using BFS predecessors.
  const pathKeys: string[] = []
  let cur: string | null = witnessStart
  while (cur !== null) {
    pathKeys.push(cur)
    cur = pred.get(cur) ?? null
  }
  pathKeys.reverse()
  const pathToCycle = pathKeys.map((k) => nodes.get(k)?.systemState).filter((s): s is S => s !== undefined)

  // Find a concrete cycle within the SCC, starting and ending at witnessStart.
  const startKey = witnessStart
  const startSuccs = (adj.get(startKey) ?? []).filter((k) => witnessScc.has(k))

  let cycleKeys: string[] = []
  if (witnessScc.size === 1) {
    // Must be a self-loop to be cyclic.
    cycleKeys = [startKey, startKey]
  } else if (startSuccs.length === 0) {
    cycleKeys = [startKey]
  } else {
    const first = startSuccs[0]
    const q: string[] = [first]
    const prev = new Map<string, string | null>()
    prev.set(first, null)

    while (q.length > 0 && !prev.has(startKey)) {
      const x = q.shift()
      if (!x) break
      const succs = adj.get(x) ?? []
      for (const y of succs) {
        if (!witnessScc.has(y)) continue
        if (prev.has(y)) continue
        prev.set(y, x)
        q.push(y)
      }
    }

    if (!prev.has(startKey)) {
      cycleKeys = [startKey]
    } else {
      const backPath: string[] = []
      let t: string | null = startKey
      while (t !== null) {
        backPath.push(t)
        t = prev.get(t) ?? null
      }
      backPath.reverse() // first .. startKey
      cycleKeys = [startKey, ...backPath]
    }
  }

  const cycle = cycleKeys.map((k) => nodes.get(k)?.systemState).filter((s): s is S => s !== undefined)

  return {status: 'violated', name, pathToCycle, cycle}
}

// Keep the old Büchi-based implementation for reference (unused)
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function _checkTemporalBuchiOld<S>(
  formula: TemporalProp<S>,
  getInitialStates: () => S[],
  getSuccessors: (state: S) => S[],
  stateKey: (state: S) => string,
  maxStates: number,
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
    const res: ProductState[] = []
    for (const systemState of getInitialStates()) {
      for (const buchiStateId of buchi.initialStates) {
        const labels = buchi.stateLabels.get(buchiStateId) ?? new Set()
        if (stateMatchesBuchiState(systemState, labels, buchi.atomCheckers)) {
          res.push({systemState, buchiStateId})
        }
      }
    }
    return res
  }

  // Get successor product states
  function getProductSuccessors(ps: ProductState): ProductState[] {
    const res: ProductState[] = []
    const systemSuccessors = getSuccessors(ps.systemState)
    const buchiSuccessors = buchi.transitions.get(ps.buchiStateId) ?? new Set()

    for (const nextSystem of systemSuccessors) {
      for (const nextBuchiId of buchiSuccessors) {
        const labels = buchi.stateLabels.get(nextBuchiId) ?? new Set()
        if (stateMatchesBuchiState(nextSystem, labels, buchi.atomCheckers)) {
          res.push({systemState: nextSystem, buchiStateId: nextBuchiId})
        }
      }
    }
    return res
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
