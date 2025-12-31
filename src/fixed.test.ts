import {describe, expect, test} from 'bun:test'
import type {Model} from './index'
import {always, atom, batch, check, done, eventually, explore, implies, next, process, processEntityModel, when} from './index'

function getShared<T>(state: unknown): T {
  return (state as {__shared: T}).__shared
}

describe('bugs fixed', () => {
  test('BUG: batch() should make read-modify-write atomic without losing updates between processes', () => {
    interface State {
      count: number
    }

    const inc = process<State>()({
      actions: {
        inc: (s) => {
          batch(() => {
            const old = s.count
            s.count = old + 1
          })
          done()
        },
      },
    })

    const model = processEntityModel({
      init: {count: 0},
      processes: {p1: inc, p2: inc},
      invariants: [
        {
          name: 'final count is exactly 2 when both processes are done',
          check: (ctx) => (ctx.processes.p1.done && ctx.processes.p2.done ? ctx.state.count === 2 : true),
        },
      ],
    })

    // Expected: with an atomic batch increment, no interleaving should be able to lose an update.
    const [result] = check(model, {maxStates: 5000})
    expect(result?.status).toBe('satisfied')
  })

  test('BUG: shared-state writes should not be replayed later in a way that can revert other processes (monotonic increments should not decrease)', () => {
    interface State {
      count: number
    }

    const incNonAtomic = process<State>()({
      actions: {
        inc: (s) => {
          // This is intentionally NOT wrapped in batch().
          // With per-access yields (as documented), two processes can interleave and lose an update.
          const old = s.count
          s.count = old + 1
          done()
        },
      },
    })

    const model = processEntityModel({
      init: {count: 0},
      processes: {p1: incNonAtomic, p2: incNonAtomic},
      invariants: [],
    })

    // Expected: because this model only ever increments `count`, we should never see a transition from count==2 back to count!=2.
    const prop = always(
      implies(
        atom('count==2', (s) => getShared<State>(s).count === 2),
        next(atom('count stays 2', (s) => getShared<State>(s).count === 2)),
      ),
    )

    const [result] = check(model, {maxStates: 5000, properties: [prop]})
    expect(result?.status).toBe('satisfied')
  })

  test('BUG: batch() should not mask when(false) (guard failures inside batch should prune the path, not create a yield transition)', () => {
    interface State {
      x: number
    }

    const blocked = process<State>()({
      actions: {
        blocked: (s) => {
          batch(() => {
            // Ensure the batch would normally create a deferred yield…
            // …but then fail a guard, which should prune this action/path entirely.
            // Today, the deferred yield thrown from batch() can override the GuardFailed.
            void s.x
            when(() => false)
          })
        },
      },
    })

    const model = processEntityModel({
      init: {x: 0},
      processes: {p: blocked},
      invariants: [],
    })

    // Expected: no enabled actions => no transitions => only the initial state is reachable.
    const explored = explore(model, {maxDepth: 5, maxStates: 50})
    expect(explored.statesExplored).toBe(1)
  })

  test('BUG: replay log must not return stale object references (mutating a previously-read object should still affect current shared state)', () => {
    interface State {
      box: {x: number}
      dummy: number
    }

    const mutateNested = process<State>()({
      actions: {
        bump: (s) => {
          // Read an object (op1), then force a yield boundary before op2 so op1 is replayed later.
          // On replay, the logged object reference is currently returned verbatim, meaning it can be detached
          // from the current cloned state graph node. Mutations then silently don't affect shared state.
          const box = s.box
          // Force a second shared access so the first read is captured in the opLog before we mutate.
          void s.dummy

          // Nested mutation (no proxy trap) should still affect the shared state.
          box.x += 1
          done()
        },
      },
    })

    const model = processEntityModel({
      init: {box: {x: 0}, dummy: 0},
      processes: {p: mutateNested},
      invariants: [
        {
          name: 'once done, box.x should be 1',
          check: (ctx) => (ctx.processes.p.done ? ctx.state.box.x === 1 : true),
        },
      ],
    })

    const [result] = check(model, {maxStates: 500})
    expect(result?.status).toBe('satisfied')
  })

  test('BUG: default stateKey (JSON.stringify) collapses Map states, breaking reachability/liveness', () => {
    type S = Map<string, number>

    const model: Model<S> = {
      init: () => [new Map([['x', 0]])],
      next: (m) => {
        const n = new Map(m)
        n.set('x', (n.get('x') ?? 0) + 1)
        return {action: 'inc', state: n}
      },
      invariants: [],
    }

    // In the real model, x reaches 2 after two steps, so this should be satisfied.
    const prop = eventually(atom('x==2', (m: S) => (m.get('x') ?? 0) === 2))
    const [result] = check(model, {properties: [prop], maxStates: 100})
    expect(result?.status).toBe('satisfied')
  })

  test('BUG: default stateKey (JSON.stringify) throws on cyclic states', () => {
    type CyclicState = {x: number; self: CyclicState}
    const s: CyclicState = {x: 0, self: null as unknown as CyclicState}
    s.self = s

    const model: Model<CyclicState> = {
      init: () => [s],
      next: () => [],
      invariants: [],
    }

    // A cyclic (structuredClone-able) state should be checkable under the default options.
    let results: unknown
    expect(() => {
      results = check(model, {
        properties: [always(atom('true', () => true))],
        maxStates: 10,
      })
    }).not.toThrow()

    // If it didn't throw, the trivial property should be satisfied.
    const first = (results as Array<{status: string}>)[0]
    expect(first?.status).toBe('satisfied')
  })

  test('BUG: replay of RegExp.exec() returns the wrong value (RegExp instead of match array)', () => {
    interface SharedState {
      re: RegExp
    }

    const p = process<SharedState>()<{match: string | null}>({
      local: {match: null},
      actions: {
        find: (s, local) => {
          // This yields/replays (shared read + RegExp.exec is treated as a write).
          const m = s.re.exec('a')
          local.match = m?.[0] ?? null
          done()
        },
      },
    })

    const model = processEntityModel({
      init: {re: /a/g},
      processes: {p},
      invariants: [
        {
          name: 'once done, match should be "a"',
          check: (ctx) => (ctx.processes.p.done ? ctx.processes.p.local.match === 'a' : true),
        },
      ],
    })

    const [result] = check(model, {maxStates: 2000})
    expect(result?.status).toBe('satisfied')
  })

  test('BUG: Map.keys() crashes exploration because iterator return values are not structuredClone-able', () => {
    interface SharedState {
      map: Map<string, number>
    }

    const p = process<SharedState>()({
      actions: {
        iter: (s) => {
          const it = s.map.keys()
          void it.next()
          done()
        },
      },
    })

    const model = processEntityModel({
      init: {map: new Map([['k', 1]])},
      processes: {p},
      invariants: [],
    })

    expect(() => {
      explore(model, {maxDepth: 3, maxStates: 50})
    }).not.toThrow()
  })

  test('BUG: default stateKey conflates {} and {x: undefined}, corrupting transition caching and LTL results', () => {
    type S = {x?: number}

    const model: Model<S> = {
      init: () => [{}],
      next: (s) => {
        // This is a real semantic distinction in JS: hasOwnProperty vs absent.
        if (Object.hasOwn(s, 'x')) return {action: 'del', state: {}}
        return {action: 'add', state: {x: undefined}}
      },
      invariants: [],
    }

    // In the real model, states with "noOwnX" recur forever (toggle add/del),
    // so □◇noOwnX should be satisfied.
    const noOwnX = atom('noOwnX', (s: S) => !Object.hasOwn(s, 'x'))
    const prop = always(eventually(noOwnX))

    const [result] = check(model, {properties: [prop], maxStates: 200})
    expect(result?.status).toBe('satisfied')
  })

  test('BUG: hitting maxStates should still report violated if a counterexample SCC is already visible', () => {
    type S = {step: number}

    // A model with an obvious violating cycle at step=0 ("stay"),
    // plus an unbounded branch to ensure we hit the product-state limit.
    const model: Model<S> = {
      init: () => [{step: 0}],
      next: (s) => {
        if (s.step === 0) {
          return [
            {action: 'stay', state: {step: 0}}, // violating cycle
            {action: 'go', state: {step: 1}}, // unbounded branch
          ]
        }
        return {action: 'inc', state: {step: s.step + 1}}
      },
      invariants: [],
    }

    const prop = eventually(atom('step>=10', (s: S) => s.step >= 10))

    // With a very small maxStates, exploration will hit the limit on the unbounded branch.
    // We should still report VIOLATED because the "stay at 0" cycle is already visible.
    const [result] = check(model, {properties: [prop], maxStates: 5})
    expect(result?.status).toBe('violated')
  })
})
