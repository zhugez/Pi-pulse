# Boundary checks

## Async and concurrency

- Match the runtime already used by the crate. Move blocking work to the runtime's blocking API or a dedicated thread if it would otherwise block an executor worker. Bound task, queue, or blocking-work growth if input controls it.
- Release lock and borrow guards before `.await` unless holding the guard across suspension is a documented part of the design. Check lock order, which task owns shutdown, and how errors and cancellation reach the caller. Use explicit synchronization in tests instead of timing-based sleeps.
- Use the weakest abstraction that makes the invariant clear. Prefer an existing channel, lock, or single owner to hand-written atomics. If changing atomics, document the ordering and what data it synchronizes.

## Unsafe and FFI

- Prefer a safe API. Keep any necessary unsafe block small. State and justify the safety invariant at the call site; for a public unsafe function, document its caller obligations under `# Safety`. A comment must explain why the conditions hold, not restate the operation.
- Before forming a reference or slice from a pointer, establish the required alignment, valid initialized storage and range, aliasing, and lifetime. Keep the capacity and allocation owner known if transferring ownership. Validate what can be checked at the boundary; keep the remaining requirements as explicit caller obligations.
- At FFI boundaries, verify ABI and layout against both sides, pair allocation with the correct deallocator, and define ownership and lifetime of pointers and callbacks. Use a deliberate unwind policy supported by the ABI. Do not assume Rust panics or foreign exceptions can cross an ordinary C ABI boundary.
- Run the applicable regression and integration tests. Use Miri for covered Rust paths when supported, and use an actual foreign-language caller or library for ABI checks. A clean Miri run does not prove safety or validate arbitrary foreign code.
