// Finds the ArrayBuffers behind typed arrays in a result so postMessage can move them instead of copying them.
// A buffer is moved only when exactly one array covers it completely. A view into a bigger buffer would take its
// neighbours along, and two arrays on one buffer would leave the second pointing at nothing once the first moved.

export function collectTransferables(root: unknown): ArrayBuffer[] {
  const users = new Map<ArrayBuffer, { count: number; whole: boolean }>()
  const seen = new Set<object>()
  const visit = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return
    if (ArrayBuffer.isView(value)) {
      const { buffer } = value
      if (!(buffer instanceof ArrayBuffer)) return
      const entry = users.get(buffer) ?? { count: 0, whole: true }
      entry.count += 1
      entry.whole &&= value.byteOffset === 0 && value.byteLength === buffer.byteLength
      users.set(buffer, entry)
      return
    }
    if (seen.has(value)) return
    seen.add(value)
    for (const item of Array.isArray(value) ? value : Object.values(value)) visit(item)
  }
  visit(root)
  return [...users].filter(([, entry]) => entry.count === 1 && entry.whole).map(([buffer]) => buffer)
}
