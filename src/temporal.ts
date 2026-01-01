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
 * Internal identity for an atomic proposition.
 *
 * This is intentionally distinct from the user-provided `name`, which is
 * display-only. Two atoms may share the same name without being conflated.
 */
export type AtomId = string

let nextAtomIdCounter = 0
function nextAtomId(): AtomId {
  // Use a simple, deterministic ID that avoids delimiters used by formulaKey()
  // (e.g. commas). This ID only needs to be unique within a single runtime.
  return `a${(nextAtomIdCounter++).toString(36)}`
}

/**
 * Temporal property AST node
 */
export type TemporalProp<S> =
  | {type: 'atom'; id: AtomId; name: string; check: Predicate<S>}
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

/**
 * Lift a temporal property over `S` to operate over `T` by projecting `T -> S`.
 *
 * This is useful for "wrapper" system states like:
 *   type StepState<S> = { state: S; action: string | null }
 *
 * where you want existing state-only formulas (`TemporalProp<S>`) to keep working
 * by evaluating atoms against `step.state`.
 */
export function liftTemporalProp<S, T>(prop: TemporalProp<S>, project: (t: T) => S): TemporalProp<T> {
  switch (prop.type) {
    case 'atom':
      // Preserve atom identity across lifting so formulas that reuse the same atom
      // (by reference) continue to share an internal ID.
      return {type: 'atom', id: prop.id, name: prop.name, check: (t) => prop.check(project(t))}
    case 'true':
      return tt()
    case 'false':
      return ff()
    case 'not':
      return not(liftTemporalProp(prop.inner, project))
    case 'and':
      return and(...prop.children.map((c) => liftTemporalProp(c, project)))
    case 'or':
      return or(...prop.children.map((c) => liftTemporalProp(c, project)))
    case 'implies':
      return implies(liftTemporalProp(prop.left, project), liftTemporalProp(prop.right, project))
    case 'next':
      return next(liftTemporalProp(prop.inner, project))
    case 'always':
      return always(liftTemporalProp(prop.inner, project))
    case 'eventually':
      return eventually(liftTemporalProp(prop.inner, project))
    case 'until':
      return until(liftTemporalProp(prop.left, project), liftTemporalProp(prop.right, project))
    case 'release':
      return release(liftTemporalProp(prop.left, project), liftTemporalProp(prop.right, project))
    case 'weakUntil':
      return weakUntil(liftTemporalProp(prop.left, project), liftTemporalProp(prop.right, project))
  }
}

// =============================================================================
// DSL Functions
// =============================================================================

/**
 * Create an atomic proposition (leaf predicate)
 */
export function atom<S>(name: string, check: Predicate<S>): TemporalProp<S> {
  return {type: 'atom', id: nextAtomId(), name, check}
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
// Simplification
// =============================================================================

function isLiteralKey(key: string): boolean {
  return key.startsWith('A:') || key.startsWith('N:A:')
}

function literalComplementKey(key: string): string | null {
  if (key.startsWith('A:')) return `N:${key}` // A:x -> N:A:x
  if (key.startsWith('N:A:')) return key.slice(2) // N:A:x -> A:x
  return null
}

/**
 * Best-effort formula simplification (constant folding + basic boolean rewrites).
 *
 * This is intentionally conservative: it only applies local equivalences that are
 * valid in standard LTL on infinite traces (terminal states are treated as stuttering).
 *
 * Primary motivation: avoid returning "inconclusive" for trivially-true properties
 * like `always(tt())` when exploration hits `maxStates`.
 */
export function simplifyTemporalProp<S>(prop: TemporalProp<S>): TemporalProp<S> {
  switch (prop.type) {
    case 'atom':
    case 'true':
    case 'false':
      return prop

    case 'not': {
      const inner = simplifyTemporalProp(prop.inner)
      if (inner.type === 'true') return ff()
      if (inner.type === 'false') return tt()
      if (inner.type === 'not') return simplifyTemporalProp(inner.inner)
      return {type: 'not', inner}
    }

    case 'and': {
      const out: TemporalProp<S>[] = []
      for (const c of prop.children) {
        const sc = simplifyTemporalProp(c)
        if (sc.type === 'false') return ff()
        if (sc.type === 'true') continue
        if (sc.type === 'and') {
          out.push(...sc.children)
        } else {
          out.push(sc)
        }
      }

      if (out.length === 0) return tt()
      if (out.length === 1) return out[0]

      // Deduplicate + detect contradictions at the literal level.
      const seen = new Map<string, TemporalProp<S>>()
      for (const c of out) {
        const k = formulaKey(c)
        if (seen.has(k)) continue
        if (isLiteralKey(k)) {
          const comp = literalComplementKey(k)
          if (comp && seen.has(comp)) return ff()
        }
        seen.set(k, c)
      }

      const deduped = [...seen.values()]
      if (deduped.length === 0) return tt()
      if (deduped.length === 1) return deduped[0]
      return {type: 'and', children: deduped}
    }

    case 'or': {
      const out: TemporalProp<S>[] = []
      for (const c of prop.children) {
        const sc = simplifyTemporalProp(c)
        if (sc.type === 'true') return tt()
        if (sc.type === 'false') continue
        if (sc.type === 'or') {
          out.push(...sc.children)
        } else {
          out.push(sc)
        }
      }

      if (out.length === 0) return ff()
      if (out.length === 1) return out[0]

      // Deduplicate + detect tautologies at the literal level.
      const seen = new Map<string, TemporalProp<S>>()
      for (const c of out) {
        const k = formulaKey(c)
        if (seen.has(k)) continue
        if (isLiteralKey(k)) {
          const comp = literalComplementKey(k)
          if (comp && seen.has(comp)) return tt()
        }
        seen.set(k, c)
      }

      const deduped = [...seen.values()]
      if (deduped.length === 0) return ff()
      if (deduped.length === 1) return deduped[0]
      return {type: 'or', children: deduped}
    }

    case 'implies': {
      const left = simplifyTemporalProp(prop.left)
      const right = simplifyTemporalProp(prop.right)
      if (left.type === 'false') return tt()
      if (left.type === 'true') return right
      if (right.type === 'true') return tt()
      if (right.type === 'false') return simplifyTemporalProp(not(left))
      return {type: 'implies', left, right}
    }

    case 'next': {
      const inner = simplifyTemporalProp(prop.inner)
      if (inner.type === 'true') return tt()
      if (inner.type === 'false') return ff()
      return {type: 'next', inner}
    }

    case 'always': {
      const inner = simplifyTemporalProp(prop.inner)
      if (inner.type === 'true') return tt()
      if (inner.type === 'false') return ff()
      if (inner.type === 'always') return inner
      return {type: 'always', inner}
    }

    case 'eventually': {
      const inner = simplifyTemporalProp(prop.inner)
      if (inner.type === 'true') return tt()
      if (inner.type === 'false') return ff()
      if (inner.type === 'eventually') return inner
      return {type: 'eventually', inner}
    }

    case 'until': {
      const left = simplifyTemporalProp(prop.left)
      const right = simplifyTemporalProp(prop.right)
      if (right.type === 'true') return tt()
      if (right.type === 'false') return ff()
      if (left.type === 'false') return right
      if (formulaKey(left) === formulaKey(right)) return right
      return {type: 'until', left, right}
    }

    case 'release': {
      const left = simplifyTemporalProp(prop.left)
      const right = simplifyTemporalProp(prop.right)
      if (right.type === 'true') return tt()
      if (right.type === 'false') return ff()
      if (left.type === 'true') return right
      if (left.type === 'false') return always(right)
      if (formulaKey(left) === formulaKey(right)) return right
      return {type: 'release', left, right}
    }

    case 'weakUntil': {
      const left = simplifyTemporalProp(prop.left)
      const right = simplifyTemporalProp(prop.right)
      if (right.type === 'true') return tt()
      if (right.type === 'false') return always(left)
      if (left.type === 'true') return tt()
      if (left.type === 'false') return right
      if (formulaKey(left) === formulaKey(right)) return right
      return {type: 'weakUntil', left, right}
    }
  }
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
        atoms.set(p.id, p.check)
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
      return `A:${prop.id}`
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
 * A fairness constraint ("justice set") that must be visited infinitely often.
 *
 * Under SCC-based emptiness checking, this is implemented by requiring that the
 * accepting SCC intersects each fairness set.
 */
export interface FairnessConstraint<S> {
  name: string
  holds: Predicate<S>
}

export interface TemporalCheckOptions<S> {
  /**
   * Fairness constraints (justice sets) that must be satisfied by the counterexample
   * cycle to count as a real violation.
   */
  fairness?: FairnessConstraint<S>[]

  /**
   * How to "stutter" a terminal state to produce an infinite trace.
   * Default is identity (`s => s`).
   *
   * For action-aware wrapper states, this should typically clear the action.
   */
  stutter?: (state: S) => S
}

/**
 * Result of temporal property checking
 */
export type TemporalCheckResult<S> =
  | {status: 'satisfied'; name: string}
  | {status: 'violated'; name: string; cycle: S[]; pathToCycle: S[]}
  | {status: 'inconclusive'; name: string; reason: string}

// =============================================================================
// Finite-horizon shortcut (boolean + next only)
// =============================================================================

/**
 * If a formula is built only from boolean connectives + `next`, it has a finite
 * horizon (max nested next depth) and can be decided by exploring just that
 * many steps of the system (no Büchi / cycle needed).
 *
 * Returns the horizon `k` (max nested next), or null if the formula includes
 * unbounded temporal operators (always/eventually/until/release/weakUntil).
 */
function finiteHorizonDepth<S>(prop: TemporalProp<S>): number | null {
  switch (prop.type) {
    case 'atom':
    case 'true':
    case 'false':
      return 0
    case 'not':
      return finiteHorizonDepth(prop.inner)
    case 'and':
    case 'or': {
      let max = 0
      for (const c of prop.children) {
        const d = finiteHorizonDepth(c)
        if (d === null) return null
        max = Math.max(max, d)
      }
      return max
    }
    case 'implies': {
      const l = finiteHorizonDepth(prop.left)
      const r = finiteHorizonDepth(prop.right)
      if (l === null || r === null) return null
      return Math.max(l, r)
    }
    case 'next': {
      const d = finiteHorizonDepth(prop.inner)
      if (d === null) return null
      return d + 1
    }
    default:
      return null
  }
}

function evalFiniteHorizonOnTrace<S>(prop: TemporalProp<S>, trace: S[], i: number): boolean {
  switch (prop.type) {
    case 'atom':
      // biome-ignore lint/style/noNonNullAssertion: trace length is guaranteed by finiteHorizonDepth()
      return prop.check(trace[i]!)
    case 'true':
      return true
    case 'false':
      return false
    case 'not':
      return !evalFiniteHorizonOnTrace(prop.inner, trace, i)
    case 'and': {
      for (const c of prop.children) {
        if (!evalFiniteHorizonOnTrace(c, trace, i)) return false
      }
      return true
    }
    case 'or': {
      for (const c of prop.children) {
        if (evalFiniteHorizonOnTrace(c, trace, i)) return true
      }
      return false
    }
    case 'implies':
      return !evalFiniteHorizonOnTrace(prop.left, trace, i) || evalFiniteHorizonOnTrace(prop.right, trace, i)
    case 'next':
      return evalFiniteHorizonOnTrace(prop.inner, trace, i + 1)
    default:
      throw new Error(`Internal error: evalFiniteHorizonOnTrace called with unsupported operator: ${prop.type}`)
  }
}

type FairCycleReachability = 'yes' | 'no' | 'inconclusive'

/**
 * Best-effort check: does `start` have SOME infinite fair extension under our SCC-based
 * justice semantics? (i.e. can it reach a cyclic SCC that intersects every fairness set).
 *
 * If exploration hits `maxStates`, returns "inconclusive" unless a fair SCC was already found.
 */
function reachableFairCycleFrom<S>(
  start: S,
  getSuccessors: (state: S) => S[],
  stateKey: (state: S) => string,
  maxStates: number,
  fairness: FairnessConstraint<S>[],
  stutter: (state: S) => S,
): FairCycleReachability {
  const nodes = new Map<string, S>()
  const adj = new Map<string, string[]>()

  const queue: string[] = []
  const startKey = stateKey(start)
  nodes.set(startKey, start)
  queue.push(startKey)

  let hitLimit = false

  while (queue.length > 0) {
    const k = queue.shift()
    if (!k) break
    const s = nodes.get(k)
    if (!s) continue

    const succs = getSuccessors(s)
    const effectiveSuccs = succs.length === 0 ? [stutter(s)] : succs

    const succKeys: string[] = []
    for (const next of effectiveSuccs) {
      const nk = stateKey(next)
      succKeys.push(nk)

      if (!nodes.has(nk)) {
        if (nodes.size >= maxStates) {
          hitLimit = true
          break
        }
        nodes.set(nk, next)
        queue.push(nk)
      }
    }

    adj.set(k, succKeys)
    if (hitLimit) break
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
      if (!top) break
      const succs = adj.get(top.v) ?? []
      if (top.i < succs.length) {
        const w = succs[top.i++]
        if (!w) continue
        if (!nodes.has(w)) continue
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

  for (let idx = order.length - 1; idx >= 0; idx--) {
    const v = order[idx]
    if (!v) continue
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
        if (!nodes.has(p)) continue
        if (!assigned.has(p)) {
          assigned.add(p)
          stack.push(p)
        }
      }
    }

    // Must contain a cycle (size>1, or a self-loop).
    let cyclic = comp.length > 1
    if (!cyclic) {
      const only = comp[0]
      if (only) {
        const succs = adj.get(only) ?? []
        cyclic = succs.includes(only)
      }
    }
    if (!cyclic) continue

    // Fairness: SCC must intersect each fairness set.
    let fair = true
    for (const fc of fairness) {
      let ok = false
      for (const k of comp) {
        const s = nodes.get(k)
        if (!s) continue
        if (fc.holds(s)) {
          ok = true
          break
        }
      }
      if (!ok) {
        fair = false
        break
      }
    }
    if (!fair) continue

    return 'yes'
  }

  return hitLimit ? 'inconclusive' : 'no'
}

function checkFiniteHorizon<S>(
  formula: TemporalProp<S>,
  horizon: number,
  getInitialStates: () => S[],
  getSuccessors: (state: S) => S[],
  stutter: (state: S) => S,
  maxStates: number,
  name: string,
): TemporalCheckResult<S> {
  const initials = getInitialStates()

  // No traces => vacuously satisfied
  if (initials.length === 0) {
    return {status: 'satisfied', name}
  }

  let hitLimit = false
  let explored = 0

  const step = (s: S): S[] => {
    const succs = getSuccessors(s)
    return succs.length === 0 ? [stutter(s)] : succs
  }

  function dfs(trace: S[]): S[] | null {
    if (hitLimit) return null
    const depth = trace.length - 1

    if (depth === horizon) {
      const ok = evalFiniteHorizonOnTrace(formula, trace, 0)
      return ok ? null : trace
    }

    // biome-ignore lint/style/noNonNullAssertion: trace is never empty
    const cur = trace[depth]!
    for (const nxt of step(cur)) {
      explored++
      if (explored > maxStates) {
        hitLimit = true
        return null
      }
      const found = dfs([...trace, nxt])
      if (found) return found
    }

    return null
  }

  for (const init of initials) {
    explored++
    if (explored > maxStates) {
      hitLimit = true
      break
    }
    const found = dfs([init])
    if (found) {
      // For finite-horizon violations we may not have a real cycle witness (infinite-state / acyclic models).
      // Returning an empty cycle keeps the witness as a finite prefix trace.
      return {status: 'violated', name, pathToCycle: found, cycle: []}
    }
    if (hitLimit) break
  }

  if (hitLimit) {
    return {status: 'inconclusive', name, reason: `state limit reached (${maxStates} product states)`}
  }
  return {status: 'satisfied', name}
}

function checkFiniteHorizonWithFairness<S>(
  formula: TemporalProp<S>,
  horizon: number,
  getInitialStates: () => S[],
  getSuccessors: (state: S) => S[],
  stateKey: (state: S) => string,
  stutter: (state: S) => S,
  maxStates: number,
  fairness: FairnessConstraint<S>[],
  name: string,
): TemporalCheckResult<S> {
  const initials = getInitialStates()

  // No traces => vacuously satisfied
  if (initials.length === 0) {
    return {status: 'satisfied', name}
  }

  let hitLimit = false
  let explored = 0
  let sawInconclusiveFairness = false

  const fairCache = new Map<string, FairCycleReachability>()

  const step = (s: S): S[] => {
    const succs = getSuccessors(s)
    return succs.length === 0 ? [stutter(s)] : succs
  }

  const fairExtension = (s: S): FairCycleReachability => {
    const k = stateKey(s)
    const cached = fairCache.get(k)
    if (cached) return cached
    const r = reachableFairCycleFrom(s, getSuccessors, stateKey, maxStates, fairness, stutter)
    fairCache.set(k, r)
    return r
  }

  function dfs(trace: S[]): S[] | null {
    if (hitLimit) return null
    const depth = trace.length - 1

    if (depth === horizon) {
      const ok = evalFiniteHorizonOnTrace(formula, trace, 0)
      if (ok) return null

      // The prefix violates the property. Only count it as a real counterexample
      // if the last state can be extended to a fair infinite execution.
      // biome-ignore lint/style/noNonNullAssertion: trace is never empty
      const leaf = trace[depth]!
      const fair = fairExtension(leaf)
      if (fair === 'yes') return trace
      if (fair === 'inconclusive') sawInconclusiveFairness = true
      return null
    }

    // biome-ignore lint/style/noNonNullAssertion: trace is never empty
    const cur = trace[depth]!
    for (const nxt of step(cur)) {
      explored++
      if (explored > maxStates) {
        hitLimit = true
        return null
      }
      const found = dfs([...trace, nxt])
      if (found) return found
    }

    return null
  }

  for (const init of initials) {
    explored++
    if (explored > maxStates) {
      hitLimit = true
      break
    }
    const found = dfs([init])
    if (found) {
      return {status: 'violated', name, pathToCycle: found, cycle: []}
    }
    if (hitLimit) break
  }

  if (hitLimit || sawInconclusiveFairness) {
    return {status: 'inconclusive', name, reason: `state limit reached (${maxStates} product states)`}
  }
  return {status: 'satisfied', name}
}

/**
 * Opportunistic early violation detection for top-level `P U Q` when `P` and `Q` are
 * *state-only* formulas (no temporal operators).
 *
 * If we find a path where `Q` has not occurred yet and `P` becomes false, the formula is
 * violated on that path regardless of any future extension.
 *
 * This does NOT detect the pure-liveness counterexample to `P U Q` where `P` holds forever
 * and `Q` never occurs (that still requires ω-reasoning / cycles / abstraction).
 */
function checkUntilEarlyViolation<S>(
  left: TemporalProp<S>,
  right: TemporalProp<S>,
  getInitialStates: () => S[],
  getSuccessors: (state: S) => S[],
  stateKey: (state: S) => string,
  maxStates: number,
  fairness: FairnessConstraint<S>[],
  stutter: (state: S) => S,
  name: string,
): TemporalCheckResult<S> | null {
  const dl = finiteHorizonDepth(left)
  const dr = finiteHorizonDepth(right)
  if (dl !== 0 || dr !== 0) return null

  const evalOn = (p: TemporalProp<S>, s: S) => evalFiniteHorizonOnTrace(p, [s], 0)

  const fairCache = new Map<string, FairCycleReachability>()
  const fairExtension = (s: S): FairCycleReachability => {
    if (fairness.length === 0) return 'yes'
    const k = stateKey(s)
    const cached = fairCache.get(k)
    if (cached) return cached
    const r = reachableFairCycleFrom(s, getSuccessors, stateKey, maxStates, fairness, stutter)
    fairCache.set(k, r)
    return r
  }

  const nodes = new Map<string, S>()
  const pred = new Map<string, string | null>()
  const queue: string[] = []

  const initStates = getInitialStates()
  for (const init of initStates) {
    const q0 = evalOn(right, init)
    if (q0) continue // already satisfied on this path

    const p0 = evalOn(left, init)
    if (!p0) {
      const fair = fairExtension(init)
      if (fair === 'yes') {
        return {status: 'violated', name, pathToCycle: [init], cycle: []}
      }
      // If fairness says "no/inconclusive", don't conclude here; fall back to Büchi.
      continue
    }

    const k0 = stateKey(init)
    if (!nodes.has(k0)) {
      if (nodes.size >= maxStates) return null
      nodes.set(k0, init)
      pred.set(k0, null)
      queue.push(k0)
    }
  }

  while (queue.length > 0) {
    const k = queue.shift()
    if (!k) break
    const s = nodes.get(k)
    if (!s) continue

    const succs = getSuccessors(s)
    const effSuccs = succs.length === 0 ? [stutter(s)] : succs

    for (const next of effSuccs) {
      const q = evalOn(right, next)
      if (q) continue // satisfied along this branch; stop tracking it

      const p = evalOn(left, next)
      if (!p) {
        const fair = fairExtension(next)
        if (fair !== 'yes') continue

        // Reconstruct prefix path to `k`, then append `next`.
        const pathKeys: string[] = []
        let cur: string | null = k
        while (cur !== null) {
          pathKeys.push(cur)
          cur = pred.get(cur) ?? null
        }
        pathKeys.reverse()
        const pathToCycle = pathKeys.map((kk) => nodes.get(kk)).filter((x): x is S => x !== undefined)
        pathToCycle.push(next)
        return {status: 'violated', name, pathToCycle, cycle: []}
      }

      const nk = stateKey(next)
      if (nodes.has(nk)) continue
      if (nodes.size >= maxStates) return null
      nodes.set(nk, next)
      pred.set(nk, k)
      queue.push(nk)
    }
  }

  return null
}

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
      const atomId = label.substring(2)
      const checker = atomCheckers.get(atomId)
      // If checker exists and returns false, the state doesn't match
      if (checker?.(systemState) === false) {
        return false
      }
    } else if (label.startsWith('N:A:')) {
      // Negated atom
      const atomId = label.substring(4)
      const checker = atomCheckers.get(atomId)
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
  options: TemporalCheckOptions<S> = {},
): TemporalCheckResult<S> {
  const name = getName(formula)
  const fairness = options.fairness ?? []
  const stutter = options.stutter ?? ((s: S) => s)

  // Short-circuit trivially true properties so bounded exploration doesn't
  // incorrectly return "inconclusive" for tautologies like always(tt()).
  const simplified = simplifyTemporalProp(formula)
  if (simplified.type === 'true') {
    return {status: 'satisfied', name}
  }

  // Finite-horizon (boolean + next) formulas can be decided without Büchi cycle detection.
  // Under fairness, we only treat a violating prefix as a real counterexample if it can be
  // extended to a fair infinite execution (reachable fair cyclic SCC).
  const horizon = finiteHorizonDepth(simplified)
  if (horizon !== null) {
    if (fairness.length === 0) {
      return checkFiniteHorizon(simplified, horizon, getInitialStates, getSuccessors, stutter, maxStates, name)
    }
    return checkFiniteHorizonWithFairness(
      simplified,
      horizon,
      getInitialStates,
      getSuccessors,
      stateKey,
      stutter,
      maxStates,
      fairness,
      name,
    )
  }

  // Opportunistic early violation detection for some monitorable formulas.
  if (simplified.type === 'until') {
    const early = checkUntilEarlyViolation(
      simplified.left,
      simplified.right,
      getInitialStates,
      getSuccessors,
      stateKey,
      maxStates,
      fairness,
      stutter,
      name,
    )
    if (early) return early
  }

  // We check if ¬φ has an accepting run. If yes => φ is violated.
  const negatedFormula = simplifyTemporalProp(not(simplified))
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
    const effectiveSysSuccs = sysSuccs.length === 0 ? [stutter(ps.systemState)] : sysSuccs // terminal stuttering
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
  let witnessFairness: string[] = []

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

    if (!cyclic) continue

    // Fairness: the SCC must intersect each fairness set.
    const fairnessWitnesses: string[] = []
    let fair = true
    for (const fc of fairness) {
      let w: string | null = null
      for (const k of comp) {
        const ps = nodes.get(k)
        if (!ps) continue
        if (fc.holds(ps.systemState)) {
          w = k
          break
        }
      }
      if (!w) {
        fair = false
        break
      }
      fairnessWitnesses.push(w)
    }

    if (!fair) continue

    witnessStart = acceptingNode
    witnessScc = new Set(comp)
    witnessFairness = fairnessWitnesses
    break
  }

  if (!witnessStart || !witnessScc) {
    // If we exhausted exploration, no accepting SCC exists => satisfied.
    // If we hit the exploration limit, we can't conclude satisfaction, but we *can*
    // still report violated if an accepting SCC was already found above.
    if (hitLimit) {
      return {status: 'inconclusive', name, reason: `state limit reached (${maxStates} product states)`}
    }
    return {status: 'satisfied', name}
  }

  const entryKey = witnessStart
  const scc = witnessScc

  // Reconstruct a path from an initial product state to the cycle entry using BFS predecessors.
  const pathKeys: string[] = []
  let cur: string | null = entryKey
  while (cur !== null) {
    pathKeys.push(cur)
    cur = pred.get(cur) ?? null
  }
  pathKeys.reverse()
  const pathToCycle = pathKeys.map((k) => nodes.get(k)?.systemState).filter((s): s is S => s !== undefined)

  // Find a concrete FAIR cycle within the SCC, starting and ending at witnessStart.
  const startKey = entryKey

  function pathWithinScc(from: string, to: string): string[] | null {
    if (from === to) return [from]
    const q: string[] = [from]
    const prev = new Map<string, string | null>()
    prev.set(from, null)

    while (q.length > 0) {
      const x = q.shift()
      if (!x) break
      const succs = adj.get(x) ?? []
      for (const y of succs) {
        if (!scc.has(y)) continue
        if (prev.has(y)) continue
        prev.set(y, x)
        if (y === to) {
          q.length = 0
          break
        }
        q.push(y)
      }
    }

    if (!prev.has(to)) return null
    const out: string[] = []
    let cur: string | null = to
    while (cur !== null) {
      out.push(cur)
      cur = prev.get(cur) ?? null
    }
    out.reverse()
    return out
  }

  // Targets we want to visit on the loop to satisfy fairness (if any).
  const targets: string[] = []
  for (const k of witnessFairness) {
    if (k !== startKey) targets.push(k)
  }

  let cycleKeys: string[] = []
  if (scc.size === 1) {
    // Must be a self-loop to be cyclic; fairness witnesses (if any) are the same node.
    cycleKeys = [startKey, startKey]
  } else {
    cycleKeys = [startKey]
    let curKey = startKey

    for (const t of targets) {
      const p = pathWithinScc(curKey, t)
      if (!p) continue
      cycleKeys.push(...p.slice(1))
      curKey = t
    }

    const back = pathWithinScc(curKey, startKey)
    if (back) {
      cycleKeys.push(...back.slice(1))
    }
  }

  const cycle = cycleKeys.map((k) => nodes.get(k)?.systemState).filter((s): s is S => s !== undefined)

  return {status: 'violated', name, pathToCycle, cycle}
}
