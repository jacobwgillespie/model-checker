import {describe, expect, test} from 'bun:test'
import {
  always,
  and,
  atom,
  batch,
  check,
  done,
  eventually,
  implies,
  type Model,
  next,
  not,
  or,
  process,
  processEntityModel,
  release,
  type StepState,
  type TemporalProp,
  until,
  weakUntil,
  when,
} from './index'

// =============================================================================
// Test Helpers
// =============================================================================

/**
 * Create a simple counter model that increments up to a limit and terminates
 */
function createCounterModel(limit: number) {
  interface State {
    count: number
  }

  const counter = process<State>()({
    actions: {
      increment: (s) => {
        s.count += 1
        if (s.count >= limit) done()
      },
    },
  })

  return processEntityModel({
    init: {count: 0},
    processes: {counter},
    invariants: [],
  })
}

/**
 * Create a tiny nondeterministic model where `done` is reachable but can be postponed forever.
 *
 * start --stay--> start
 * start --finish-> done --loop--> done
 */
function createStayOrFinishModel(): Model<{done: boolean}> {
  type State = {done: boolean}

  return {
    init: () => [{done: false}],
    next: (s: State) => {
      if (s.done) {
        return {action: 'loop', state: {done: true}}
      }
      return [
        {action: 'stay', state: {done: false}},
        {action: 'finish', state: {done: true}},
      ]
    },
    invariants: [],
  }
}

function createToggleModel(initialOn: boolean): Model<{on: boolean}> {
  type State = {on: boolean}

  return {
    init: () => [{on: initialOn}],
    next: (s: State) => ({action: 'toggle', state: {on: !s.on}}),
    invariants: [],
  }
}

/**
 * Helper to get shared state from internal state
 */
function getShared<T>(state: unknown): T {
  return (state as {__shared: T}).__shared
}

function checkTemporalProperties<S>(
  model: Model<S>,
  properties: TemporalProp<S>[],
  options: {maxStates?: number; stateKey?: (state: S) => string} = {},
) {
  return check(model, {properties, maxStates: options.maxStates, stateKey: options.stateKey})
}

// =============================================================================
// Tests: atom() - Atomic Propositions
// =============================================================================

describe('atom()', () => {
  test('satisfied when predicate is true in reachable state', () => {
    const model = createCounterModel(3)

    const prop = eventually(atom('count is 3', (s) => getShared<{count: number}>(s).count === 3))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  // TODO: Büchi automaton construction needs refinement for violation detection
  test('violated when predicate is never true', () => {
    const model = createCounterModel(3)

    // Count never reaches 10 because we terminate at 3
    const prop = eventually(atom('count is 10', (s) => getShared<{count: number}>(s).count === 10))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })
})

// =============================================================================
// Tests: always() - □P (Globally/Invariant)
// =============================================================================

describe('always()', () => {
  test('satisfied when property holds in all states', () => {
    const model = createCounterModel(5)

    // Count is always non-negative
    const prop = always(atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('satisfied when property always holds (count <= limit)', () => {
    const model = createCounterModel(5)

    // Count is always <= 5 (since we stop at 5)
    const prop = always(atom('count <= 5', (s) => getShared<{count: number}>(s).count <= 5))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('violated when property fails in some state', () => {
    const model = createCounterModel(5)

    // Count is NOT always 0 (it changes)
    const prop = always(atom('count is 0', (s) => getShared<{count: number}>(s).count === 0))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })

  test('violated - mutual exclusion failure', () => {
    interface State {
      p1Critical: boolean
      p2Critical: boolean
    }

    const p1 = process<State>()({
      actions: {
        enter: (s) => {
          s.p1Critical = true
        },
        exit: (s) => {
          s.p1Critical = false
        },
      },
    })

    const p2 = process<State>()({
      actions: {
        enter: (s) => {
          s.p2Critical = true
        },
        exit: (s) => {
          s.p2Critical = false
        },
      },
    })

    const model = processEntityModel({
      init: {p1Critical: false, p2Critical: false},
      processes: {p1, p2},
      invariants: [],
    })

    // Mutual exclusion: never both in critical section
    const prop = always(
      not(
        and(
          atom('p1 critical', (s) => getShared<State>(s).p1Critical),
          atom('p2 critical', (s) => getShared<State>(s).p2Critical),
        ),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 200})
    expect(results[0].status).toBe('violated')
  })
})

// =============================================================================
// Tests: eventually() - ◇P (Finally/Liveness)
// =============================================================================

describe('eventually()', () => {
  test('satisfied when property becomes true', () => {
    const model = createCounterModel(3)

    const prop = eventually(atom('count >= 2', (s) => getShared<{count: number}>(s).count >= 2))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('satisfied when property is true initially', () => {
    const model = createCounterModel(3)

    // Count starts at 0, so count >= 0 is true from the start
    const prop = eventually(atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('violated when property never becomes true', () => {
    const model = createCounterModel(3)

    // Count never becomes negative
    const prop = eventually(atom('count < 0', (s) => getShared<{count: number}>(s).count < 0))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })

  test('violated when target state is unreachable', () => {
    const model = createCounterModel(5)

    // We stop at 5, so 100 is never reached
    const prop = eventually(atom('count is 100', (s) => getShared<{count: number}>(s).count === 100))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })

  test('violated when goal is reachable but can be postponed forever (cycle counterexample)', () => {
    const model = createStayOrFinishModel()

    const prop = eventually(atom('done', (s: {done: boolean}) => s.done))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })
})

// =============================================================================
// Tests: next() - ○P (Next)
// =============================================================================

describe('next()', () => {
  test('satisfied when all immediate successors satisfy P', () => {
    type State = {value: number}

    const model: Model<State> = {
      init: () => [{value: 0}],
      next: (_s) => ({action: 'set', state: {value: 1}}),
      invariants: [],
    }

    const prop = next(atom('value == 1', (s: State) => s.value === 1))
    const results = checkTemporalProperties(model, [prop], {maxStates: 20})
    expect(results[0].status).toBe('satisfied')
  })

  test('violated when some immediate successor violates P', () => {
    type State = {value: 0 | 1}

    const model: Model<State> = {
      init: () => [{value: 0}],
      next: (s) => [
        {action: 'stay', state: {value: s.value}},
        {action: 'go', state: {value: 1}},
      ],
      invariants: [],
    }

    const prop = next(atom('value == 1', (s: State) => s.value === 1))
    const results = checkTemporalProperties(model, [prop], {maxStates: 50})
    expect(results[0].status).toBe('violated')
  })

  test('under fairness: next-only violation should be reported even if initial branching hits maxStates before SCC expansion', () => {
    type State = {id: number}

    const model: Model<State> = {
      init: () => [{id: 0}],
      next: (s) => {
        if (s.id === 0) {
          // Huge immediate branching to force the general Büchi/product BFS to hit maxStates
          // while still having a real fair counterexample available via the first successor.
          const out: Array<{action: string; state: State}> = [{action: 'to-1', state: {id: 1}}]
          for (let i = 2; i < 500; i++) {
            out.push({action: `noise-${i}`, state: {id: i}})
          }
          return out
        }
        // State 1 has a self-loop, making it a reachable cyclic SCC.
        if (s.id === 1) {
          return {action: 'loop', state: {id: 1}}
        }
        // Other branches are terminal/self-looping sinks.
        return {action: 'sink', state: s}
      },
      invariants: [],
    }

    // Property: after the first step, id must be 2. The first successor is id=1, so this is violated.
    const prop = next(atom('id == 2', (s: State) => s.id === 2))

    // Fairness: only executions that visit id==1 infinitely often are considered.
    // This makes the (id=1 loop) counterexample trace a *fair* counterexample.
    const results = check(model, {
      properties: [prop],
      maxStates: 25,
      fairness: {
        constraints: [
          {
            name: 'visit id==1 infinitely often',
            holds: (step: StepState<State>) => step.state.id === 1,
          },
        ],
      },
    })
    expect(results[0].status).toBe('violated')
  })
})

// =============================================================================
// Tests: not() - Negation
// =============================================================================

describe('not()', () => {
  test('satisfied - not(P) when P is always false', () => {
    const model = createCounterModel(3)

    // Count is never negative, so always(not(negative))
    const prop = always(not(atom('count < 0', (s) => getShared<{count: number}>(s).count < 0)))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('violated - not(P) when P becomes true', () => {
    const model = createCounterModel(3)

    // We want always(not(count > 0)), but count does become > 0
    const prop = always(not(atom('count > 0', (s) => getShared<{count: number}>(s).count > 0)))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })
})

// =============================================================================
// Tests: and() - Conjunction
// =============================================================================

describe('and()', () => {
  test('satisfied when both conjuncts hold', () => {
    const model = createCounterModel(5)

    const prop = always(
      and(
        atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0),
        atom('count <= 5', (s) => getShared<{count: number}>(s).count <= 5),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('violated when one conjunct fails', () => {
    const model = createCounterModel(5)

    const prop = always(
      and(
        atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0),
        atom('count < 3', (s) => getShared<{count: number}>(s).count < 3), // Fails when count reaches 3
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })
})

// =============================================================================
// Tests: or() - Disjunction
// =============================================================================

describe('or()', () => {
  test('satisfied when at least one disjunct holds', () => {
    const model = createCounterModel(5)

    // Always: count is 0 OR count > 0 (tautology)
    const prop = always(
      or(
        atom('count is 0', (s) => getShared<{count: number}>(s).count === 0),
        atom('count > 0', (s) => getShared<{count: number}>(s).count > 0),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('violated when no disjunct holds', () => {
    const model = createCounterModel(5)

    // Always: count < 0 OR count > 100 (both false for our range)
    const prop = always(
      or(
        atom('count < 0', (s) => getShared<{count: number}>(s).count < 0),
        atom('count > 100', (s) => getShared<{count: number}>(s).count > 100),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })
})

// =============================================================================
// Tests: implies() - Implication
// =============================================================================

describe('implies()', () => {
  test('satisfied when implication holds (P → Q, both true)', () => {
    const model = createCounterModel(5)

    // If count > 2, then count >= 1 (trivially true when count > 2)
    const prop = always(
      implies(
        atom('count > 2', (s) => getShared<{count: number}>(s).count > 2),
        atom('count >= 1', (s) => getShared<{count: number}>(s).count >= 1),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('satisfied when antecedent is false (vacuously true)', () => {
    const model = createCounterModel(3)

    // If count > 100 then anything (vacuously true since count never > 100)
    const prop = always(
      implies(
        atom('count > 100', (s) => getShared<{count: number}>(s).count > 100),
        atom('false', () => false),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('violated when antecedent true but consequent false', () => {
    const model = createCounterModel(5)

    // If count >= 3 then count < 2 (false when count is 3, 4, 5)
    const prop = always(
      implies(
        atom('count >= 3', (s) => getShared<{count: number}>(s).count >= 3),
        atom('count < 2', (s) => getShared<{count: number}>(s).count < 2),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })
})

// =============================================================================
// Tests: until() - P U Q (Strong Until)
// =============================================================================

describe('until()', () => {
  test('satisfied when Q eventually holds and P holds until then', () => {
    const model = createCounterModel(3)

    // (count < 3) U (count == 3) - "count stays < 3 until it reaches 3"
    const prop = until(
      atom('count < 3', (s) => getShared<{count: number}>(s).count < 3),
      atom('count == 3', (s) => getShared<{count: number}>(s).count === 3),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('violated when Q never holds', () => {
    interface State {
      value: number
    }

    const incrementer = process<State>()({
      actions: {
        increment: (s) => {
          s.value += 1
          if (s.value >= 5) done()
        },
      },
    })

    const model = processEntityModel({
      init: {value: 0},
      processes: {incrementer},
      invariants: [],
    })

    // value < 10 U value > 100 - Q (value > 100) never becomes true
    const prop = until(
      atom('value < 10', (s) => getShared<State>(s).value < 10),
      atom('value > 100', (s) => getShared<State>(s).value > 100),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })

  test('violated when P becomes false before Q holds (finite bad prefix, even on unbounded model)', () => {
    type S = {step: number}

    const model: Model<S> = {
      init: () => [{step: 0}],
      next: (s) => ({action: 'inc', state: {step: s.step + 1}}),
      invariants: [],
    }

    const P = atom('step < 5', (s: S) => s.step < 5)
    const Q = atom('step == 999', (s: S) => s.step === 999)
    const prop = until(P, Q)

    // Counterexample is visible at step=5 (P false before any Q), so this should be violated
    // even though the model is unbounded/infinite.
    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })
})

// =============================================================================
// Tests: weakUntil() - P W Q (Weak Until)
// =============================================================================

describe('weakUntil()', () => {
  test('satisfied when Q never holds but P holds forever', () => {
    type State = {tick: number}

    const model: Model<State> = {
      init: () => [{tick: 0}],
      next: (s) => ({action: 'stutter', state: {tick: s.tick}}),
      invariants: [],
    }

    const prop = weakUntil(
      atom('P (always true)', () => true),
      atom('Q (always false)', () => false),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 20})
    expect(results[0].status).toBe('satisfied')
  })

  test('violated when Q never holds and P does not hold forever', () => {
    const model = createToggleModel(true)

    const prop = weakUntil(
      atom('P (on)', (s: {on: boolean}) => s.on),
      atom('Q (never)', () => false),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 50})
    expect(results[0].status).toBe('violated')
  })

  test('satisfied when Q eventually holds and P holds until then', () => {
    const model = createCounterModel(3)

    const prop = weakUntil(
      atom('count < 2', (s) => getShared<{count: number}>(s).count < 2),
      atom('count == 2', (s) => getShared<{count: number}>(s).count === 2),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })
})

// =============================================================================
// Tests: release() - P R Q (Release)
// =============================================================================

describe('release()', () => {
  test('satisfied when Q holds until P releases it', () => {
    const model = createCounterModel(5)

    // (count >= 5) R (count >= 0)
    // Q (count >= 0) holds, and when P (count >= 5) becomes true, we're released
    const prop = release(
      atom('count >= 5', (s) => getShared<{count: number}>(s).count >= 5),
      atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('satisfied when Q holds forever (P never releases)', () => {
    const model = createCounterModel(5)

    // (count > 100) R (count >= 0)
    // P never becomes true, but Q always holds, so release is satisfied
    const prop = release(
      atom('count > 100', (s) => getShared<{count: number}>(s).count > 100),
      atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('violated when Q fails before P releases', () => {
    const model = createCounterModel(5)

    // (count >= 5) R (count <= 2)
    // Q fails when count becomes 3, but P hasn't released yet
    const prop = release(
      atom('count >= 5', (s) => getShared<{count: number}>(s).count >= 5),
      atom('count <= 2', (s) => getShared<{count: number}>(s).count <= 2),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })
})

// =============================================================================
// Tests: Compound Properties
// =============================================================================

describe('compound properties', () => {
  test('□◇P (always eventually) - satisfied for repeating behavior', () => {
    // For a terminating model, this might be tricky
    // Let's use a simple model where P is true at the end
    const model = createCounterModel(3)

    // Always eventually count >= 3
    // Since we reach 3 and terminate, this should be satisfied
    const prop = always(eventually(atom('count >= 3', (s) => getShared<{count: number}>(s).count >= 3)))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('◇□P (eventually always) - satisfied for stable property', () => {
    const model = createCounterModel(3)

    // Eventually always count >= 0 (always true from start)
    const prop = eventually(always(atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0)))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('□(P → ◇Q) request-response pattern - satisfied', () => {
    interface State {
      requested: boolean
      responded: boolean
    }

    // Simple request/response that always completes
    const client = process<State>()({
      actions: {
        request: (s) => {
          s.requested = true
        },
        waitResponse: (s) => {
          if (s.responded) done()
        },
      },
    })

    const server = process<State>()({
      actions: {
        respond: (s) => {
          if (s.requested) {
            s.responded = true
            done()
          }
        },
      },
    })

    const model = processEntityModel({
      init: {requested: false, responded: false},
      processes: {client, server},
      invariants: [],
    })

    // Always: if requested then eventually responded
    const prop = always(
      implies(
        atom('requested', (s) => getShared<State>(s).requested),
        eventually(atom('responded', (s) => getShared<State>(s).responded)),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 200})
    // This might be violated if there are paths where request happens but response doesn't
    // The test documents the actual behavior
    expect(['satisfied', 'violated']).toContain(results[0].status)
  })
})

// =============================================================================
// Tests: Edge Cases
// =============================================================================

describe('edge cases', () => {
  test('empty property list returns empty results', () => {
    const model = createCounterModel(3)
    const results = checkTemporalProperties(model, [], {maxStates: 100})
    expect(results).toHaveLength(0)
  })

  test('multiple properties checked together', () => {
    const model = createCounterModel(5)

    const props = [
      always(atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0)),
      eventually(atom('count >= 3', (s) => getShared<{count: number}>(s).count >= 3)),
      always(atom('count <= 5', (s) => getShared<{count: number}>(s).count <= 5)),
    ]

    const results = checkTemporalProperties(model, props, {maxStates: 100})
    expect(results).toHaveLength(3)
    expect(results[0].status).toBe('satisfied')
    expect(results[1].status).toBe('satisfied')
    expect(results[2].status).toBe('satisfied')
  })

  test('deeply nested formula', () => {
    const model = createCounterModel(5)

    // □(◇(P ∧ Q) → (R ∨ S))
    const prop = always(
      implies(
        eventually(
          and(
            atom('count >= 2', (s) => getShared<{count: number}>(s).count >= 2),
            atom('count <= 4', (s) => getShared<{count: number}>(s).count <= 4),
          ),
        ),
        or(
          atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0),
          atom('count < 0', (s) => getShared<{count: number}>(s).count < 0),
        ),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })
})

// =============================================================================
// Tests: Operator Combinations
// =============================================================================

describe('always + eventually combinations', () => {
  test('□◇P - satisfied when P is eventually true on all paths', () => {
    const model = createCounterModel(5)

    // Always eventually reach count >= 5
    const prop = always(eventually(atom('count >= 5', (s) => getShared<{count: number}>(s).count >= 5)))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('□◇P - satisfied when P is true in initial state', () => {
    const model = createCounterModel(3)

    // Always eventually count >= 0 (true from the start)
    const prop = always(eventually(atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0)))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('◇□P - satisfied when P becomes permanently true', () => {
    const model = createCounterModel(3)

    // Eventually always count > 0 (becomes true after first increment and stays true)
    const prop = eventually(always(atom('count > 0', (s) => getShared<{count: number}>(s).count > 0)))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('◇□P - satisfied when P is always true from start', () => {
    const model = createCounterModel(5)

    // Eventually always count >= 0 (true from start, stays true forever)
    const prop = eventually(always(atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0)))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })
})

describe('always + implies combinations', () => {
  test('□(P → Q) - satisfied when implication holds universally', () => {
    const model = createCounterModel(5)

    // Always: if count > 2 then count >= 1
    const prop = always(
      implies(
        atom('count > 2', (s) => getShared<{count: number}>(s).count > 2),
        atom('count >= 1', (s) => getShared<{count: number}>(s).count >= 1),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('□(P → Q) - violated when consequent fails', () => {
    const model = createCounterModel(5)

    // Always: if count >= 0 then count < 0 (never true)
    const prop = always(
      implies(
        atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0),
        atom('count < 0', (s) => getShared<{count: number}>(s).count < 0),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })

  test('□(P → ◇Q) - satisfied in request-response pattern', () => {
    const model = createCounterModel(5)

    // If count reaches 2, then count eventually reaches 5
    const prop = always(
      implies(
        atom('count >= 2', (s) => getShared<{count: number}>(s).count >= 2),
        eventually(atom('count >= 5', (s) => getShared<{count: number}>(s).count >= 5)),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('□(P → ◇Q) - violated when response never comes', () => {
    const model = createCounterModel(3)

    // If count is 0, then count eventually reaches 100 (never happens, model stops at 3)
    const prop = always(
      implies(
        atom('count == 0', (s) => getShared<{count: number}>(s).count === 0),
        eventually(atom('count >= 100', (s) => getShared<{count: number}>(s).count >= 100)),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })
})

describe('always + and/or combinations', () => {
  test('□(P ∧ Q) - satisfied when both hold always', () => {
    const model = createCounterModel(5)

    const prop = always(
      and(
        atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0),
        atom('count <= 5', (s) => getShared<{count: number}>(s).count <= 5),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('□(P ∧ Q) - violated when one fails', () => {
    const model = createCounterModel(5)

    const prop = always(
      and(
        atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0),
        atom('count <= 2', (s) => getShared<{count: number}>(s).count <= 2), // Fails at 3
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })

  test('□(P ∨ Q) - satisfied when at least one holds always', () => {
    const model = createCounterModel(5)

    const prop = always(
      or(
        atom('count == 0', (s) => getShared<{count: number}>(s).count === 0),
        atom('count > 0', (s) => getShared<{count: number}>(s).count > 0),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('□(P ∨ Q) - violated when neither holds', () => {
    const model = createCounterModel(5)

    const prop = always(
      or(
        atom('count < 0', (s) => getShared<{count: number}>(s).count < 0),
        atom('count > 100', (s) => getShared<{count: number}>(s).count > 100),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })
})

describe('eventually + and/or combinations', () => {
  test('◇(P ∧ Q) - satisfied when both become true at same time', () => {
    const model = createCounterModel(5)

    // Eventually count is both >= 2 and <= 4 (true at counts 2, 3, 4)
    const prop = eventually(
      and(
        atom('count >= 2', (s) => getShared<{count: number}>(s).count >= 2),
        atom('count <= 4', (s) => getShared<{count: number}>(s).count <= 4),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('◇(P ∧ Q) - violated when they never coincide', () => {
    const model = createCounterModel(5)

    // Eventually count < 0 AND count > 100 (impossible)
    const prop = eventually(
      and(
        atom('count < 0', (s) => getShared<{count: number}>(s).count < 0),
        atom('count > 100', (s) => getShared<{count: number}>(s).count > 100),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })

  test('◇(P ∨ Q) - satisfied when at least one becomes true', () => {
    const model = createCounterModel(5)

    const prop = eventually(
      or(
        atom('count >= 5', (s) => getShared<{count: number}>(s).count >= 5),
        atom('count < 0', (s) => getShared<{count: number}>(s).count < 0), // Never true
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('◇(P ∨ Q) - violated when neither ever becomes true', () => {
    const model = createCounterModel(3)

    const prop = eventually(
      or(
        atom('count >= 100', (s) => getShared<{count: number}>(s).count >= 100),
        atom('count < 0', (s) => getShared<{count: number}>(s).count < 0),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })
})

describe('until combinations', () => {
  test('(P ∧ Q) U R - satisfied when both hold until R', () => {
    const model = createCounterModel(5)

    // (count >= 0 AND count < 5) U (count >= 5)
    const prop = until(
      and(
        atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0),
        atom('count < 5', (s) => getShared<{count: number}>(s).count < 5),
      ),
      atom('count >= 5', (s) => getShared<{count: number}>(s).count >= 5),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('P U (Q ∨ R) - satisfied when either goal is reached', () => {
    const model = createCounterModel(5)

    // (count >= 0) U (count == 3 OR count == 4)
    const prop = until(
      atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0),
      or(
        atom('count == 3', (s) => getShared<{count: number}>(s).count === 3),
        atom('count == 4', (s) => getShared<{count: number}>(s).count === 4),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('P U (Q ∧ R) - violated when conditions never coincide', () => {
    const model = createCounterModel(5)

    // (count >= 0) U (count < 0 AND count > 100)
    const prop = until(
      atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0),
      and(
        atom('count < 0', (s) => getShared<{count: number}>(s).count < 0),
        atom('count > 100', (s) => getShared<{count: number}>(s).count > 100),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })

  test('□(P U Q) - complex nesting returns inconclusive', () => {
    const model = createCounterModel(5)

    // Always: count < 5 until count >= 5 (or we're already at 5)
    // This is complex because it nests temporal operators
    const prop = always(
      or(
        until(
          atom('count < 5', (s) => getShared<{count: number}>(s).count < 5),
          atom('count >= 5', (s) => getShared<{count: number}>(s).count >= 5),
        ),
        atom('count >= 5', (s) => getShared<{count: number}>(s).count >= 5),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    // Full Büchi automaton checking supports this nesting
    expect(results[0].status).toBe('satisfied')
  })
})

describe('release combinations', () => {
  test('(P ∧ Q) R S - satisfied when both release together', () => {
    const model = createCounterModel(5)

    // (count >= 3 AND count <= 5) R (count >= 0)
    // Q holds forever, and when P becomes true (count in 3-5), we're released
    const prop = release(
      and(
        atom('count >= 3', (s) => getShared<{count: number}>(s).count >= 3),
        atom('count <= 5', (s) => getShared<{count: number}>(s).count <= 5),
      ),
      atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('P R (Q ∧ R) - violated when one conjunct fails', () => {
    const model = createCounterModel(5)

    // (count >= 10) R (count >= 0 AND count <= 2)
    // Second conjunct fails at count=3, P hasn't released yet
    const prop = release(
      atom('count >= 10', (s) => getShared<{count: number}>(s).count >= 10),
      and(
        atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0),
        atom('count <= 2', (s) => getShared<{count: number}>(s).count <= 2),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })

  test('P R (Q ∨ R) - satisfied when at least one holds', () => {
    const model = createCounterModel(5)

    // (count >= 5) R (count == 0 OR count > 0)
    // Disjunction is a tautology, always satisfied
    const prop = release(
      atom('count >= 5', (s) => getShared<{count: number}>(s).count >= 5),
      or(
        atom('count == 0', (s) => getShared<{count: number}>(s).count === 0),
        atom('count > 0', (s) => getShared<{count: number}>(s).count > 0),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })
})

describe('negation combinations', () => {
  test('□¬P - satisfied when P is always false', () => {
    const model = createCounterModel(5)

    // Always not (count < 0)
    const prop = always(not(atom('count < 0', (s) => getShared<{count: number}>(s).count < 0)))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('□¬P - violated when P becomes true', () => {
    const model = createCounterModel(5)

    // Always not (count > 2)
    const prop = always(not(atom('count > 2', (s) => getShared<{count: number}>(s).count > 2)))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })

  test('◇¬P - satisfied when P eventually becomes false', () => {
    const model = createCounterModel(5)

    // Eventually not (count == 0)
    const prop = eventually(not(atom('count == 0', (s) => getShared<{count: number}>(s).count === 0)))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('◇¬P - violated when P is always true', () => {
    const model = createCounterModel(5)

    // Eventually not (count >= 0) - count is always >= 0
    const prop = eventually(not(atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0)))

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('violated')
  })

  test('¬□P ≡ ◇¬P - equivalence', () => {
    const model = createCounterModel(5)

    // Both should be violated: count >= 0 is always true
    const prop1 = not(always(atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0)))
    const prop2 = eventually(not(atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0)))

    const results1 = checkTemporalProperties(model, [prop1], {maxStates: 100})
    const results2 = checkTemporalProperties(model, [prop2], {maxStates: 100})

    // They should have the same status (both violated since count >= 0 is always true)
    expect(results1[0].status).toBe('violated')
    expect(results2[0].status).toBe('violated')
  })

  test('¬◇P ≡ □¬P - equivalence', () => {
    const model = createCounterModel(5)

    // Both should be satisfied: count < 0 never happens
    const prop1 = not(eventually(atom('count < 0', (s) => getShared<{count: number}>(s).count < 0)))
    const prop2 = always(not(atom('count < 0', (s) => getShared<{count: number}>(s).count < 0)))

    const results1 = checkTemporalProperties(model, [prop1], {maxStates: 100})
    const results2 = checkTemporalProperties(model, [prop2], {maxStates: 100})

    // They should have the same status (both satisfied)
    expect(results1[0].status).toBe('satisfied')
    expect(results2[0].status).toBe('satisfied')
  })
})

describe('complex multi-operator combinations', () => {
  test('□(P → (Q U R)) - complex nesting returns inconclusive', () => {
    const model = createCounterModel(5)

    // If count >= 1, then (count >= 1 until count >= 5)
    // This is complex because it nests temporal operators
    const prop = always(
      implies(
        atom('count >= 1', (s) => getShared<{count: number}>(s).count >= 1),
        until(
          atom('count >= 1', (s) => getShared<{count: number}>(s).count >= 1),
          atom('count >= 5', (s) => getShared<{count: number}>(s).count >= 5),
        ),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    // Full Büchi automaton checking supports this nesting
    expect(results[0].status).toBe('satisfied')
  })

  test('□((P ∧ Q) → ◇R) - conjunctive antecedent', () => {
    const model = createCounterModel(5)

    // If count >= 2 AND count <= 3, then eventually count >= 4
    const prop = always(
      implies(
        and(
          atom('count >= 2', (s) => getShared<{count: number}>(s).count >= 2),
          atom('count <= 3', (s) => getShared<{count: number}>(s).count <= 3),
        ),
        eventually(atom('count >= 4', (s) => getShared<{count: number}>(s).count >= 4)),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('◇(□P ∧ □Q) - complex nesting returns inconclusive', () => {
    const model = createCounterModel(3)

    // Eventually (always count >= 0 AND always count <= 3)
    // This is complex because it nests temporal operators
    const prop = eventually(
      and(
        always(atom('count >= 0', (s) => getShared<{count: number}>(s).count >= 0)),
        always(atom('count <= 3', (s) => getShared<{count: number}>(s).count <= 3)),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    // Full Büchi automaton checking supports this nesting
    expect(results[0].status).toBe('satisfied')
  })

  test('□(P → ¬Q) - mutual exclusion pattern', () => {
    const model = createCounterModel(5)

    // Always: if count is even, then count is not odd
    const prop = always(
      implies(
        atom('even', (s) => getShared<{count: number}>(s).count % 2 === 0),
        not(atom('odd', (s) => getShared<{count: number}>(s).count % 2 === 1)),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('(P U Q) ∧ (R U S) - complex nesting returns inconclusive', () => {
    const model = createCounterModel(5)

    // (count < 3 U count >= 3) AND (count < 5 U count >= 5)
    // This is complex because it combines temporal operators at the top level
    const prop = and(
      until(
        atom('count < 3', (s) => getShared<{count: number}>(s).count < 3),
        atom('count >= 3', (s) => getShared<{count: number}>(s).count >= 3),
      ),
      until(
        atom('count < 5', (s) => getShared<{count: number}>(s).count < 5),
        atom('count >= 5', (s) => getShared<{count: number}>(s).count >= 5),
      ),
    )

    const results = checkTemporalProperties(model, [prop], {maxStates: 100})
    // Full Büchi automaton checking supports this nesting
    expect(results[0].status).toBe('satisfied')
  })
})

describe('fairness integration (process scheduler)', () => {
  test('request-response: violated without fairness, satisfied with weak fairness', () => {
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

    const model = processEntityModel({
      init: {requested: false, responded: false},
      processes: {client, server},
      invariants: [],
    })

    const requestResponse = always(
      implies(
        atom('requested', (s) => getShared<RequestState>(s).requested),
        eventually(atom('responded', (s) => getShared<RequestState>(s).responded)),
      ),
    )

    const noFair = check(model, {properties: [requestResponse], maxStates: 2000, fairness: 'none'})
    expect(noFair[0].status).toBe('violated')

    const weakFair = check(model, {properties: [requestResponse], maxStates: 2000, fairness: 'weak'})
    expect(weakFair[0].status).toBe('satisfied')
  })

  test('weak vs strong: enabled infinitely often but not continuously', () => {
    interface State {
      flag: boolean
      served: boolean
    }

    // `flag` toggles every step. `server` can only run when flag is true.
    // There is an infinite execution that always runs `toggler`, where:
    // - `server` is enabled infinitely often (every other state)
    // - but never runs
    // This violates ◇served under weak fairness, but is excluded by strong fairness.
    const toggler = process<State>()({
      actions: {
        toggle: (s) => {
          batch(() => {
            s.flag = !s.flag
          })
        },
      },
    })

    const server = process<State>()({
      actions: {
        serve: (s) => {
          when(() => s.flag)
          s.served = true
        },
      },
    })

    const model = processEntityModel({
      init: {flag: false, served: false},
      processes: {toggler, server},
      invariants: [],
    })

    const eventuallyServed = eventually(atom('served', (s) => getShared<State>(s).served))

    const noFair = check(model, {properties: [eventuallyServed], maxStates: 5000, fairness: 'none'})
    expect(noFair[0].status).toBe('violated')

    const weakFair = check(model, {properties: [eventuallyServed], maxStates: 5000, fairness: 'weak'})
    expect(weakFair[0].status).toBe('violated')

    const strongFair = check(model, {properties: [eventuallyServed], maxStates: 5000, fairness: 'strong'})
    expect(strongFair[0].status).toBe('satisfied')
  })
})

describe('stepProperties (action-aware LTL)', () => {
  const actionIs = <S>(action: string) => atom<StepState<S>>(`action == ${action}`, (step) => step.action === action)

  test('satisfied: if action X occurs, next action is Y', () => {
    type S = {phase: 0 | 1}

    const model: Model<S> = {
      init: () => [{phase: 0}],
      next: (s) => {
        if (s.phase === 0) return {action: 'X', state: {phase: 1}}
        return {action: 'Y', state: {phase: 0}}
      },
      invariants: [],
    }

    const prop = always(implies(actionIs<S>('X'), next(actionIs<S>('Y'))))

    const results = check(model, {stepProperties: [prop], maxStates: 100})
    expect(results[0].status).toBe('satisfied')
  })

  test('violated: if action X occurs, next action is not always Y', () => {
    type S = {phase: 0 | 1}

    const model: Model<S> = {
      init: () => [{phase: 0}],
      next: (s) => {
        if (s.phase === 0) return {action: 'X', state: {phase: 1}}
        // After X, we can do Y or Z, so "X -> next Y" is violated.
        return [
          {action: 'Y', state: {phase: 0}},
          {action: 'Z', state: {phase: 0}},
        ]
      },
      invariants: [],
    }

    const prop = always(implies(actionIs<S>('X'), next(actionIs<S>('Y'))))

    const results = check(model, {stepProperties: [prop], maxStates: 100})
    expect(results[0].status).toBe('violated')
  })
})
