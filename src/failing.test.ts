import {describe, expect, test} from 'bun:test'
import {always, atom, batch, check, done, explore, implies, next, process, processEntityModel, when} from './index'

function getShared<T>(state: unknown): T {
  return (state as {__shared: T}).__shared
}

// NOTE: These tests are intentionally expected to FAIL today.
// They capture suspected bugs/spec mismatches in the current implementation.

describe('failing specs (known bugs) - do not fix implementation yet', () => {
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
            when(false)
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
})
