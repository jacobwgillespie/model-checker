import {describe, expect, test} from 'bun:test'
import {always, atom, check, eventually, implies, type Model, type StepState, tt} from './index'

/**
 * Known limitations: explicit-state LTL checking on unbounded state spaces.
 *
 * Our checker explores a bounded prefix of the product graph (limited by `maxStates`).
 * For some properties, satisfaction/violation may require ω-reasoning (cycles) or
 * symbolic proof techniques. When the explored product exceeds `maxStates` and we
 * cannot construct a finite lasso witness, we return `inconclusive`.
 *
 * These tests document the current behavior and why we accept it for now.
 */

// =============================================================================
// BUG 2 (accepted limitation): proving □P on unbounded models
// =============================================================================
describe('LIMITATION: always() satisfaction on unbounded models', () => {
  test('always(atom that is always true) is inconclusive once maxStates is hit', () => {
    type S = {step: number}

    const model: Model<S> = {
      init: () => [{step: 0}],
      next: (s) => ({action: 'inc', state: {step: s.step + 1}}),
      invariants: [],
    }

    // Semantically: □true is satisfied, but this is a black-box predicate.
    // On an unbounded model, we cannot prove satisfaction via bounded exploration.
    const prop = always(atom('always true', () => true))

    const [result] = check(model, {properties: [prop], maxStates: 100})
    expect(result?.status).toBe('inconclusive')
  })

  test('step property with implication is inconclusive on an unbounded model', () => {
    type S = {x: number}

    const model: Model<S> = {
      init: () => [{x: 0}],
      next: (s) => ({action: 'inc', state: {x: s.x + 1}}),
      invariants: [],
    }

    // Property: □(action == null → x == 0)
    // Semantically satisfied (only the initial step has action=null, x=0).
    // But satisfaction still requires proving the property for all reachable steps.
    const prop = always(
      implies(
        atom<StepState<S>>('action is null', (step) => step.action === null),
        atom<StepState<S>>('x == 0', (step) => step.state.x === 0),
      ),
    )

    const [result] = check(model, {stepProperties: [prop], maxStates: 100})
    expect(result?.status).toBe('inconclusive')
  })

  test('workaround: always(tt()) is simplified and satisfied', () => {
    type S = {step: number}

    const model: Model<S> = {
      init: () => [{step: 0}],
      next: (s) => ({action: 'inc', state: {step: s.step + 1}}),
      invariants: [],
    }

    // `tt()` is a syntactic truth constant, so □⊤ can be simplified to ⊤ and
    // decided without exploring the model.
    const prop = always(tt<S>())

    const [result] = check(model, {properties: [prop], maxStates: 100})
    expect(result?.status).toBe('satisfied')
  })
})

// =============================================================================
// BUG 3 (accepted limitation): refuting ◇P on an infinite acyclic model
// =============================================================================
describe('LIMITATION: eventually() violation on unbounded acyclic models', () => {
  test('eventually(P) where P is never true is inconclusive when no cycle witness exists', () => {
    type S = {step: number}

    const model: Model<S> = {
      init: () => [{step: 0}],
      next: (s) => ({action: 'inc', state: {step: s.step + 1}}),
      invariants: [],
    }

    // Semantically violated: step never becomes negative.
    // But the state graph is an infinite chain with no repeated state, so there is no finite lasso witness.
    const prop = eventually(atom('step < 0', (s: S) => s.step < 0))

    const [result] = check(model, {properties: [prop], maxStates: 100})
    expect(result?.status).toBe('inconclusive')
  })
})

// =============================================================================
// BUG 5 (accepted limitation): refuting □◇P (GF P) on an infinite acyclic model
// =============================================================================
describe('LIMITATION: always-eventually (□◇P) violation on unbounded acyclic models', () => {
  test('always-eventually is inconclusive when recurrence violation has no cycle witness', () => {
    type S = {step: number}

    const model: Model<S> = {
      init: () => [{step: 0}],
      next: (s) => ({action: 'inc', state: {step: s.step + 1}}),
      invariants: [],
    }

    // Semantically violated: step==0 occurs only once, not infinitely often.
    // But the system is an infinite acyclic chain, so the checker cannot produce a finite recurrence counterexample.
    const prop = always(eventually(atom('step == 0', (s: S) => s.step === 0)))

    const [result] = check(model, {properties: [prop], maxStates: 100})
    expect(result?.status).toBe('inconclusive')
  })
})
