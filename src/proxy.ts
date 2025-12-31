export type ProxyOpKind = 'read' | 'write'
export type ProxyOpType = 'get' | 'set' | 'call'

export type ProxyReadOp = {
  kind: 'read'
  type: 'get' | 'call'
  target: object
  prop: PropertyKey
  receiver: unknown
  args?: readonly unknown[]
  perform: () => unknown
}

export type ProxyWriteOp = {
  kind: 'write'
  type: 'set' | 'call'
  target: object
  prop: PropertyKey
  receiver: unknown
  value?: unknown
  args?: readonly unknown[]
  perform: () => unknown
}

export type ProxyOp = ProxyReadOp | ProxyWriteOp

export interface ProxyHooks {
  read: (op: ProxyReadOp) => unknown
  write: (op: ProxyWriteOp) => unknown
}

export interface DeepProxyResult<T> {
  proxy: T
  wrap: <U>(value: U) => U
  unwrap: (value: unknown) => unknown
  patchBuiltinsForSharedViews: () => () => void
}

function isSharedBuffer(value: unknown): value is ArrayBuffer | SharedArrayBuffer {
  if (value instanceof ArrayBuffer) return true
  if (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer) return true
  return false
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isInternalSlotObject(value: object): boolean {
  return (
    value instanceof Map ||
    value instanceof Set ||
    value instanceof Date ||
    value instanceof RegExp ||
    ArrayBuffer.isView(value)
  )
}

function getFunctionValue(target: object, prop: PropertyKey): ((...args: unknown[]) => unknown) | null {
  // Avoid invoking getters while deciding if something is a method.
  // We walk the prototype chain and only treat data-descriptor functions as methods.
  let cur: object | null = target
  while (cur !== null) {
    const desc = Reflect.getOwnPropertyDescriptor(cur, prop)
    if (desc) {
      if ('value' in desc && typeof desc.value === 'function') return desc.value
      return null
    }
    cur = Object.getPrototypeOf(cur)
  }
  return null
}

function methodOpKind(target: object, prop: PropertyKey): 'read' | 'write' {
  if (typeof prop === 'symbol') return 'read'
  const name = String(prop)

  if (target instanceof Map) {
    if (name === 'set' || name === 'delete' || name === 'clear') return 'write'
    return 'read'
  }
  if (target instanceof Set) {
    if (name === 'add' || name === 'delete' || name === 'clear') return 'write'
    return 'read'
  }
  if (target instanceof Date) {
    return name.startsWith('set') ? 'write' : 'read'
  }
  if (target instanceof RegExp) {
    // exec/test can mutate lastIndex; treat as a write for replay safety.
    if (name === 'exec' || name === 'test' || name === 'compile') return 'write'
    return 'read'
  }
  if (target instanceof DataView) {
    return name.startsWith('set') ? 'write' : 'read'
  }
  if (ArrayBuffer.isView(target)) {
    // TypedArray (and Buffer) mutators.
    if (name === 'set' || name === 'copyWithin' || name === 'fill' || name === 'reverse' || name === 'sort')
      return 'write'
    return 'read'
  }
  return 'read'
}

export function createDeepProxy<T>(root: T, hooks: ProxyHooks): DeepProxyResult<T> {
  const proxyCache = new WeakMap<object, unknown>()
  const proxyTargets = new WeakMap<object, object>()
  const methodCache = new WeakMap<object, Map<PropertyKey, (...args: unknown[]) => unknown>>()
  const sharedBuffers = new WeakSet<ArrayBuffer | SharedArrayBuffer>()

  function unwrap(value: unknown): unknown {
    if (typeof value !== 'object' || value === null) return value
    const t = proxyTargets.get(value)
    return t ?? value
  }

  function isTrackableSharedObject(value: unknown): value is object {
    if (typeof value !== 'object' || value === null) return false
    if (isSharedBuffer(value)) return false // cannot Proxy ArrayBuffer/SharedArrayBuffer (breaks DataView/TypedArray constructors)
    return (
      Array.isArray(value) ||
      isPlainObject(value) ||
      value instanceof Map ||
      value instanceof Set ||
      value instanceof Date ||
      value instanceof RegExp ||
      ArrayBuffer.isView(value)
    )
  }

  function wrap<U>(value: U): U {
    const unwrapped = unwrap(value)
    if (typeof unwrapped !== 'object' || unwrapped === null) return value

    // Mark shared buffers (can't proxy them, but we can detect views created from them).
    if (isSharedBuffer(unwrapped)) {
      sharedBuffers.add(unwrapped)
      return unwrapped as unknown as U
    }
    if (ArrayBuffer.isView(unwrapped)) {
      sharedBuffers.add(unwrapped.buffer as unknown as ArrayBuffer | SharedArrayBuffer)
    }

    if (!isTrackableSharedObject(unwrapped)) return value

    const cached = proxyCache.get(unwrapped)
    if (cached) return cached as U

    const targetObj = unwrapped
    const internalSlots = isInternalSlotObject(targetObj)

    const proxy = new Proxy(targetObj as Record<PropertyKey, unknown>, {
      get(target, prop, receiver) {
        const receiverForReflect = internalSlots ? target : receiver

        // For internal-slot objects (Map/Set/Date/RegExp/TypedArray/DataView), methods must be bound to the target.
        if (internalSlots) {
          const fn = getFunctionValue(target, prop)
          if (fn) {
            let m = methodCache.get(target)
            if (!m) {
              m = new Map<PropertyKey, (...args: unknown[]) => unknown>()
              methodCache.set(target, m)
            }
            const cachedFn = m.get(prop)
            if (cachedFn) return cachedFn

            const kind = methodOpKind(target, prop)
            const wrappedMethod = (...args: unknown[]) => {
              const perform = () => Reflect.apply(fn, target, args.map(unwrap))
              if (kind === 'read') {
                return wrap(hooks.read({kind: 'read', type: 'call', target, prop, receiver, args, perform}))
              }
              return wrap(hooks.write({kind: 'write', type: 'call', target, prop, receiver, args, perform}))
            }

            m.set(prop, wrappedMethod)
            return wrappedMethod
          }
        } else {
          // Skip symbol properties (internal JS stuff)
          if (typeof prop === 'symbol') {
            return Reflect.get(target, prop, receiverForReflect)
          }

          // Avoid counting/yielding for prototype method lookups (e.g. Array.prototype.push)
          if (!Object.hasOwn(target, prop)) {
            return Reflect.get(target, prop, receiverForReflect)
          }
        }

        // Tracked read
        const perform = () => Reflect.get(target, prop, receiverForReflect)
        const out = hooks.read({kind: 'read', type: 'get', target, prop, receiver, perform})
        return wrap(out)
      },

      set(target, prop, value, receiver) {
        const receiverForReflect = internalSlots ? target : receiver

        // Skip symbol properties (internal JS stuff)
        if (typeof prop === 'symbol') {
          return Reflect.set(target, prop, unwrap(value), receiverForReflect)
        }

        const perform = () => Reflect.set(target, prop, unwrap(value), receiverForReflect)
        const out = hooks.write({kind: 'write', type: 'set', target, prop, receiver, value, perform})
        return out as boolean
      },
    })

    proxyCache.set(targetObj, proxy)
    proxyTargets.set(proxy, targetObj)
    return proxy as unknown as U
  }

  function patchBuiltinsForSharedViews(): () => void {
    const g = globalThis as unknown as Record<string, unknown>

    const originalIsView = ArrayBuffer.isView
    // Make ArrayBuffer.isView work on our proxies.
    ArrayBuffer.isView = (v: unknown): v is ArrayBufferView => originalIsView(unwrap(v) as ArrayBufferView)

    type Saved = {key: string; value: unknown}
    const saved: Saved[] = []

    const patchCtor = (key: string) => {
      const original = g[key]
      if (typeof original !== 'function') return

      const wrapped = function (...args: unknown[]) {
        if (!new.target) {
          throw new TypeError(`${key} constructor must be called with new`)
        }

        const instance = Reflect.construct(original as unknown as new (...args: unknown[]) => unknown, args.map(unwrap))
        try {
          const buf = (instance as {buffer?: unknown}).buffer
          if (buf && isSharedBuffer(buf) && sharedBuffers.has(buf)) {
            return wrap(instance)
          }
        } catch {
          // ignore
        }
        return instance
      }

      // Preserve prototype chain + static props
      ;(wrapped as unknown as {prototype: unknown}).prototype = (original as unknown as {prototype: unknown}).prototype
      Object.setPrototypeOf(wrapped, original)

      saved.push({key, value: original})
      g[key] = wrapped
    }

    patchCtor('DataView')
    // TypedArrays (and Node/Bun Buffer, which is a Uint8Array subclass) all create ArrayBuffer views.
    patchCtor('Int8Array')
    patchCtor('Uint8Array')
    patchCtor('Uint8ClampedArray')
    patchCtor('Int16Array')
    patchCtor('Uint16Array')
    patchCtor('Int32Array')
    patchCtor('Uint32Array')
    patchCtor('Float32Array')
    patchCtor('Float64Array')
    patchCtor('BigInt64Array')
    patchCtor('BigUint64Array')

    return () => {
      for (const {key, value} of saved) {
        g[key] = value
      }
      ArrayBuffer.isView = originalIsView
    }
  }

  return {proxy: wrap(root), wrap, unwrap, patchBuiltinsForSharedViews}
}
