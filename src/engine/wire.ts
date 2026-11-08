// A result as it is in JSON: the per-day series of a `BacktestResult` are `Float64Array`s in the browser (the wasm
// layer hands them over as typed arrays), plain number arrays in the Rust engine's JSON. `OnTheWire<T>` is `T` with
// that one difference, and every optional field required (the sample carries them all, so a field Rust drops fails too), so the sample the Rust test writes (resultShape.generated.ts) can be checked against `types.ts`.

export type OnTheWire<T> = T extends Float64Array
  ? number[]
  : T extends readonly (infer U)[]
    ? OnTheWire<U>[]
    : T extends object
      ? { [K in keyof T]-?: OnTheWire<T[K]> }
      : T
