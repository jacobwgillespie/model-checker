import {describe, expect, test} from 'bun:test'
import {check, done, process, processEntityModel} from './index'

describe('deep shared-state tracking (nested reads/writes)', () => {
  test('nested shared mutation should not be over-applied across replay boundaries', () => {
    interface State {
      obj: {counter: number}
      something: number
    }

    const worker = process<State>()({
      actions: {
        bumpTwice: (s) => {
          const value = s.obj
          value.counter += 1

          // Force a yield boundary so the action must be replayed.
          void s.something

          value.counter += 1
          done()
        },
      },
    })

    const model = processEntityModel({
      init: {obj: {counter: 0}, something: 0},
      processes: {p: worker},
      invariants: [
        {
          name: 'once done, counter should be exactly 2',
          check: (ctx) => (ctx.processes.p.done ? ctx.state.obj.counter === 2 : true),
        },
      ],
    })

    const [result] = check(model, {maxStates: 2000})
    expect(result?.status).toBe('satisfied')
  })
})
