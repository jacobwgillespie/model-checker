/**
 * Deterministic, cycle-safe structural keying for model-checker states.
 *
 * Why this exists:
 * - JSON.stringify collapses Maps/Sets/typed arrays, drops undefined object properties,
 *   and throws on cyclic graphs.
 * - The checker relies on `stateKey` for caching/merging; collisions can cause incorrect results.
 *
 * This implementation is designed for **soundness** (no accidental collisions) for the
 * synchronously inspectable subset of Bun's structuredClone-able values commonly used as state:
 * - primitives (incl. bigint)
 * - plain objects + arrays (incl. holes)
 * - Map / Set (preserving iteration order)
 * - Date / RegExp (incl. lastIndex)
 * - ArrayBuffer / SharedArrayBuffer
 * - DataView / TypedArrays (incl. Buffer)
 * - Error (Bun-specific non-enumerable fields like `line`, `column`, `sourceURL` are included)
 *
 * Note: Some structuredClone-able platform types (e.g. Blob/File) require async I/O to fully
 * inspect contents. We intentionally throw for those in this synchronous keyer.
 */

type Encoded = ['u'] | ['n'] | ['b', boolean] | ['num', string] | ['big', string] | ['str', string] | ['ref', number]

type Def = unknown[]

function normalizeNumber(n: number): string {
  if (Number.isNaN(n)) return 'NaN'
  if (n === Number.POSITIVE_INFINITY) return 'Infinity'
  if (n === Number.NEGATIVE_INFINITY) return '-Infinity'
  if (Object.is(n, -0)) return '-0'
  return String(n)
}

function isSharedArrayBuffer(value: unknown): value is SharedArrayBuffer {
  return typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer
}

function base64FromBuffer(buf: ArrayBuffer | SharedArrayBuffer): string {
  // Buffer is available in Bun; this avoids slow per-byte string building.
  return Buffer.from(new Uint8Array(buf)).toString('base64')
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function unsupportedTypeError(value: unknown, hint?: string): Error {
  const tag = Object.prototype.toString.call(value)
  const extra = hint ? ` (${hint})` : ''
  return new Error(`Unsupported value for default state key: ${tag}${extra}`)
}

/**
 * Produce a deterministic ID string for a state/value.
 *
 * This is intended as the library's default `stateKey`.
 */
export function objectId(value: unknown): string {
  const seen = new WeakMap<object, number>()
  const defs: Array<Def | null> = []
  let nextId = 1

  const encode = (v: unknown): Encoded => {
    switch (typeof v) {
      case 'undefined':
        return ['u']
      case 'boolean':
        return ['b', v]
      case 'number':
        return ['num', normalizeNumber(v)]
      case 'bigint':
        return ['big', v.toString()]
      case 'string':
        return ['str', v]
      case 'symbol':
      case 'function':
        throw unsupportedTypeError(v, 'symbols/functions are not structuredClone-able')
      case 'object': {
        if (v === null) return ['n']
        const obj = v as object
        const existing = seen.get(obj)
        if (existing) return ['ref', existing]

        const id = nextId++
        seen.set(obj, id)
        defs[id - 1] = null // placeholder for cycles

        defs[id - 1] = buildDef(id, obj)
        return ['ref', id]
      }
    }
  }

  const buildDef = (id: number, obj: object): Def => {
    // Arrays (include holes + extra enumerable props)
    if (Array.isArray(obj)) {
      const arr = obj as unknown[]
      const len = arr.length
      const items: Array<Encoded | ['hole']> = []
      for (let i = 0; i < len; i++) {
        if (i in arr) items.push(encode(arr[i]))
        else items.push(['hole'])
      }

      const extras: Array<[string, Encoded]> = []
      for (const k of Object.keys(arr)) {
        // Filter out array indices; those are represented via `items`.
        const n = Number(k)
        const isIndex = Number.isInteger(n) && String(n) === k && n >= 0 && n < 2 ** 32 - 1
        if (isIndex) continue
        // biome-ignore lint/suspicious/noExplicitAny: runtime array index checks
        extras.push([k, encode((arr as any)[k])])
      }

      return [id, 'Array', len, items, extras]
    }

    // Map / Set
    if (obj instanceof Map) {
      const entries: Array<[Encoded, Encoded]> = []
      for (const [k, v] of obj.entries()) {
        entries.push([encode(k), encode(v)])
      }
      return [id, 'Map', entries]
    }

    if (obj instanceof Set) {
      const values: Encoded[] = []
      for (const v of obj.values()) values.push(encode(v))
      return [id, 'Set', values]
    }

    // Date / RegExp
    if (obj instanceof Date) {
      return [id, 'Date', normalizeNumber(obj.getTime())]
    }

    if (obj instanceof RegExp) {
      return [id, 'RegExp', obj.source, obj.flags, normalizeNumber(obj.lastIndex)]
    }

    // ArrayBuffer / SharedArrayBuffer
    if (obj instanceof ArrayBuffer) {
      return [id, 'ArrayBuffer', obj.byteLength, base64FromBuffer(obj)]
    }
    if (isSharedArrayBuffer(obj)) {
      return [id, 'SharedArrayBuffer', obj.byteLength, base64FromBuffer(obj)]
    }

    // Views (DataView + TypedArrays + Buffer)
    if (obj instanceof DataView) {
      return [id, 'DataView', encode(obj.buffer), obj.byteOffset, obj.byteLength]
    }
    if (ArrayBuffer.isView(obj)) {
      // TypedArray (incl. Buffer)
      const ta = obj as ArrayBufferView & {
        buffer: ArrayBuffer | SharedArrayBuffer
        byteOffset: number
        byteLength: number
      }
      const ctorName = (obj as {constructor?: {name?: string}}).constructor?.name ?? 'TypedArray'
      // Most typed arrays expose .length; DataView does not (handled above).
      // biome-ignore lint/suspicious/noExplicitAny: runtime typed-array shape varies
      const length = typeof (obj as any).length === 'number' ? (obj as any).length : null
      return [id, 'TypedArray', ctorName, encode(ta.buffer), ta.byteOffset, ta.byteLength, length]
    }

    // Error (Bun exposes extra fields via non-enumerable own props after structuredClone)
    if (obj instanceof Error) {
      const e = obj as Error & {line?: unknown; column?: unknown; sourceURL?: unknown; cause?: unknown}
      const ctorName = (obj as {constructor?: {name?: string}}).constructor?.name ?? 'Error'
      const name = e.name
      const message = e.message
      const stack = typeof e.stack === 'string' ? e.stack : null

      const extras: Array<[string, Encoded]> = []
      for (const k of Object.keys(e)) {
        // biome-ignore lint/suspicious/noExplicitAny: dynamic access
        extras.push([k, encode((e as any)[k])])
      }

      return [
        id,
        'Error',
        ctorName,
        name,
        message,
        stack,
        encode(e.cause),
        encode(e.line),
        encode(e.column),
        encode(e.sourceURL),
        extras,
      ]
    }

    // Blob/File are structuredClone-able, but not synchronously inspectable (contents require async).
    if (typeof Blob !== 'undefined' && obj instanceof Blob) {
      throw unsupportedTypeError(obj, 'Blob/File contents require async inspection; provide a custom stateKey')
    }

    // Plain objects + class instances: encode enumerable string-keyed properties (like structuredClone does in Bun).
    const ctorName = (obj as {constructor?: {name?: string}}).constructor?.name ?? 'Object'
    const tag = isPlainObject(obj) ? 'Object' : 'Instance'

    const props: Array<[string, Encoded]> = []
    for (const k of Object.keys(obj)) {
      // biome-ignore lint/suspicious/noExplicitAny: dynamic access
      props.push([k, encode((obj as any)[k])])
    }
    return [id, tag, ctorName, props]
  }

  const root = encode(value)
  // JSON.stringify is safe here: the representation is acyclic and consists of primitives/arrays only.
  return JSON.stringify(['mc-state-key', root, defs])
}
