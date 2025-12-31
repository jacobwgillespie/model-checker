/**
 * Model-checker-specific cloning helpers.
 *
 * Motivation:
 * - Bun's `structuredClone()` resets `RegExp.lastIndex` to 0.
 * - For model checking, we want `RegExp` to behave like a normal mutable value in state,
 *   so we patch the cloned graph to preserve `lastIndex`.
 */

export function clone<T>(value: T): T {
  const cloned = structuredClone(value)
  patchRegExpLastIndex(value, cloned)
  return cloned
}

function patchRegExpLastIndex(original: unknown, cloned: unknown): void {
  const seen = new WeakMap<object, object>()
  const stack: Array<[unknown, unknown]> = [[original, cloned]]

  while (stack.length > 0) {
    // biome-ignore lint/style/noNonNullAssertion: stack.length checked
    const [o, c] = stack.pop()!
    if (typeof o !== 'object' || o === null) continue
    if (typeof c !== 'object' || c === null) continue

    const prev = seen.get(o)
    if (prev) continue
    seen.set(o, c)

    if (o instanceof RegExp && c instanceof RegExp) {
      c.lastIndex = o.lastIndex
    }

    // Container types need bespoke traversal (their contents aren't visible via ownKeys).
    if (o instanceof Map && c instanceof Map) {
      const oEntries = [...o.entries()]
      const cEntries = [...c.entries()]
      const n = Math.min(oEntries.length, cEntries.length)
      for (let i = 0; i < n; i++) {
        const [ok, ov] = oEntries[i]
        const [ck, cv] = cEntries[i]
        stack.push([ok, ck])
        stack.push([ov, cv])
      }
      continue
    }

    if (o instanceof Set && c instanceof Set) {
      const oVals = [...o.values()]
      const cVals = [...c.values()]
      const n = Math.min(oVals.length, cVals.length)
      for (let i = 0; i < n; i++) {
        stack.push([oVals[i], cVals[i]])
      }
      continue
    }

    if (Array.isArray(o) && Array.isArray(c)) {
      const n = Math.min(o.length, c.length)
      for (let i = 0; i < n; i++) {
        stack.push([o[i], c[i]])
      }
      continue
    }

    // For other objects, traverse own properties (including symbols).
    for (const k of Reflect.ownKeys(o)) {
      // biome-ignore lint/suspicious/noExplicitAny: dynamic key access in clone patching
      stack.push([(o as any)[k], (c as any)[k]])
    }
  }
}
