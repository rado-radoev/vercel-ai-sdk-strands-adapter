import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    globals: false,
    restoreMocks: true,
    typecheck: {
      checker: "tsc",
      include: ["src/**/*.test-d.ts"],
    },
    coverage: {
      // Istanbul provider: static instrumentation merges counters
      // deterministically across test files. The v8 provider's
      // per-file range conversion intermittently misaligned statement
      // maps for rarely-executed functions (phantom uncovered lines
      // with all tests passing), flaking the 100% translator gate.
      provider: "istanbul",
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/index.ts",
        "src/test-utils/**",
        "src/**/*.test.ts",
        "src/**/*.test-d.ts",
        "src/core/ports.ts",
        "src/core/promise-interop.ts",
        // Type-only modules: no executable statements to cover.
        "src/core/documents.ts",
        "src/core/messages.ts",
        "src/core/event-base.ts",
        "src/core/tool-events.ts",
        "src/strands/types.ts",
        "src/strands/types-events.ts",
      ],
      // Per-scope thresholds: TEST-PLAN §1.3 + ADR-046.6. File mapping:
      // the plan's `sse-parser.ts` is `src/agentcore/sse.ts`; its
      // `envelope.ts` scope is `src/agentcore/normalize-classify.ts`
      // (the frame classifier). Shortfalls are fixed by tests, never
      // by exclusions or lowered thresholds.
      thresholds: {
        lines: 90,
        statements: 90,
        functions: 90,
        branches: 85,
        "src/core/translator/**": {
          lines: 100,
          statements: 100,
          functions: 100,
          branches: 100,
        },
        "src/agentcore/sse.ts": {
          lines: 100,
          statements: 100,
          functions: 100,
          branches: 100,
        },
        "src/strands/guards.ts": {
          lines: 100,
          statements: 100,
          functions: 100,
          branches: 95,
        },
        "src/agentcore/normalize-classify.ts": {
          lines: 100,
          statements: 100,
          functions: 100,
          branches: 95,
        },
        "src/agentcore/legacy-wire.ts": {
          lines: 95,
          statements: 95,
          functions: 95,
          branches: 90,
        },
        "src/core/accumulate.ts": {
          lines: 100,
          statements: 100,
          functions: 100,
          branches: 95,
        },
        "src/core/**": {
          lines: 95,
          statements: 95,
          functions: 95,
          branches: 90,
        },
        "src/ai-sdk/**": {
          lines: 90,
          statements: 90,
          functions: 90,
          branches: 85,
        },
        "src/next/**": {
          lines: 90,
          statements: 90,
          functions: 90,
          branches: 85,
        },
        "src/compose.ts": {
          lines: 90,
          statements: 90,
          functions: 90,
          branches: 85,
        },
      },
    },
  },
});
