import {describe, expect, test} from 'bun:test'
import {check, done, process, processEntityModel} from './index'

describe('structuredClone-able built-in types: replay semantics', () => {
  test('Array: nested mutation should not be over-applied across replay boundaries', () => {
    interface State {
      arr: number[]
      something: number
    }

    const worker = process<State>()({
      actions: {
        bumpTwice: (s) => {
          const a = s.arr
          a[0] += 1
          void s.something
          a[0] += 1
          done()
        },
      },
    })

    const model = processEntityModel({
      init: {arr: [0], something: 0},
      processes: {p: worker},
      invariants: [
        {
          name: 'once done, arr[0] should be exactly 2',
          check: (ctx) => (ctx.processes.p.done ? ctx.state.arr[0] === 2 : true),
        },
      ],
    })

    const [result] = check(model, {maxStates: 4000})
    expect(result?.status).toBe('satisfied')
  })

  test('Map: nested mutation should not be over-applied across replay boundaries', () => {
    interface State {
      map: Map<string, number>
      something: number
    }

    const worker = process<State>()({
      actions: {
        bumpTwice: (s) => {
          const m = s.map
          m.set('counter', (m.get('counter') ?? 0) + 1)
          void s.something
          m.set('counter', (m.get('counter') ?? 0) + 1)
          done()
        },
      },
    })

    const model = processEntityModel({
      init: {map: new Map([['counter', 0]]), something: 0},
      processes: {p: worker},
      invariants: [
        {
          name: 'once done, map(counter) should be exactly 2',
          check: (ctx) => (ctx.processes.p.done ? (ctx.state.map.get('counter') ?? 0) === 2 : true),
        },
      ],
    })

    const [result] = check(model, {maxStates: 4000})
    expect(result?.status).toBe('satisfied')
  })

  test('Set: nested mutation should not be over-applied across replay boundaries', () => {
    interface State {
      set: Set<object>
      something: number
    }

    const worker = process<State>()({
      actions: {
        addTwice: (s) => {
          const set = s.set
          set.add({tag: 'a'})
          void s.something
          set.add({tag: 'b'})
          done()
        },
      },
    })

    const model = processEntityModel({
      init: {set: new Set<object>(), something: 0},
      processes: {p: worker},
      invariants: [
        {
          name: 'once done, set size should be exactly 2',
          check: (ctx) => (ctx.processes.p.done ? ctx.state.set.size === 2 : true),
        },
      ],
    })

    const [result] = check(model, {maxStates: 4000})
    expect(result?.status).toBe('satisfied')
  })

  test('Date: nested mutation should not be over-applied across replay boundaries', () => {
    interface State {
      date: Date
      something: number
    }

    const worker = process<State>()({
      actions: {
        bumpTwice: (s) => {
          const d = s.date
          d.setTime(d.getTime() + 1)
          void s.something
          d.setTime(d.getTime() + 1)
          done()
        },
      },
    })

    const model = processEntityModel({
      init: {date: new Date(0), something: 0},
      processes: {p: worker},
      invariants: [
        {
          name: 'once done, date should be +2ms',
          check: (ctx) => (ctx.processes.p.done ? ctx.state.date.getTime() === 2 : true),
        },
      ],
    })

    const [result] = check(model, {maxStates: 4000})
    expect(result?.status).toBe('satisfied')
  })

  test('RegExp: nested mutation should not be over-applied across replay boundaries', () => {
    interface State {
      re: RegExp
      something: number
    }

    const worker = process<State>()({
      actions: {
        bumpTwice: (s) => {
          const re = s.re
          re.lastIndex += 1
          void s.something
          re.lastIndex += 1
          done()
        },
      },
    })

    const model = processEntityModel({
      init: {re: /a/g, something: 0},
      processes: {p: worker},
      invariants: [
        {
          name: 'once done, re.lastIndex should be exactly 2',
          check: (ctx) => (ctx.processes.p.done ? ctx.state.re.lastIndex === 2 : true),
        },
      ],
    })

    const [result] = check(model, {maxStates: 4000})
    expect(result?.status).toBe('satisfied')
  })

  test('Uint8Array: nested mutation should not be over-applied across replay boundaries', () => {
    interface State {
      bytes: Uint8Array
      something: number
    }

    const worker = process<State>()({
      actions: {
        bumpTwice: (s) => {
          const b = s.bytes
          b[0] += 1
          void s.something
          b[0] += 1
          done()
        },
      },
    })

    const model = processEntityModel({
      init: {bytes: new Uint8Array([0]), something: 0},
      processes: {p: worker},
      invariants: [
        {
          name: 'once done, bytes[0] should be exactly 2',
          check: (ctx) => (ctx.processes.p.done ? ctx.state.bytes[0] === 2 : true),
        },
      ],
    })

    const [result] = check(model, {maxStates: 4000})
    expect(result?.status).toBe('satisfied')
  })

  test('ArrayBuffer/DataView: nested mutation should not be over-applied across replay boundaries', () => {
    interface State {
      buf: ArrayBuffer
      something: number
    }

    const worker = process<State>()({
      actions: {
        bumpTwice: (s) => {
          const view = new DataView(s.buf)
          view.setUint8(0, view.getUint8(0) + 1)
          void s.something
          view.setUint8(0, view.getUint8(0) + 1)
          done()
        },
      },
    })

    const model = processEntityModel({
      init: {buf: new Uint8Array([0]).buffer, something: 0},
      processes: {p: worker},
      invariants: [
        {
          name: 'once done, buf[0] should be exactly 2',
          check: (ctx) => {
            if (!ctx.processes.p.done) return true
            return new Uint8Array(ctx.state.buf)[0] === 2
          },
        },
      ],
    })

    const [result] = check(model, {maxStates: 4000})
    expect(result?.status).toBe('satisfied')
  })
})
