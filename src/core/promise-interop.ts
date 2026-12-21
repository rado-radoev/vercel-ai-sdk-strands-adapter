/**
 * Promise-chain interop allowlist (SPEC §1.3).
 *
 * Library code uses async/await everywhere; `.then`/`.catch`/`.finally`
 * chains are lint-banned outside this file. This file exists so the ban has
 * one visible escape hatch for genuine thenable interop at SDK boundaries
 * (for example, converting a thenable SDK API that cannot be awaited in
 * place). Every entry added here must carry a comment stating why `await`
 * does not fit. It intentionally exports nothing today.
 *
 * @packageDocumentation
 */

export {};
