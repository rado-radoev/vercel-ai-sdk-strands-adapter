// @ts-check
import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";
import promise from "eslint-plugin-promise";
import boundaries from "eslint-plugin-boundaries";
import importX from "eslint-plugin-import-x";
import tsdoc from "eslint-plugin-tsdoc";
import globals from "globals";

const elementAllow = (from, types) => ({
  from: { element: { type: from } },
  allow: { to: { element: { types } } },
});

const externalAllow = (from, sources) => ({
  from: { element: { type: from } },
  allow: { to: { module: { origin: "external", source: sources } } },
});

export default defineConfig(
  globalIgnores([
    "dist/**",
    "coverage/**",
    "etc/**",
    "temp/**",
    ".smoke-tmp/**",
    "**/*.d.ts",
    "examples/**",
    "e2e/.app/**",
    "e2e/artifacts/**",
    "e2e/test-results/**",
  ]),

  {
    files: ["src/**/*.ts"],
    extends: [
      js.configs.recommended,
      tseslint.configs.strictTypeChecked,
      tseslint.configs.stylisticTypeChecked,
    ],
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { promise, boundaries, "import-x": importX, tsdoc },
    settings: {
      // eslint-module-utils (used by boundaries) resolves through the
      // legacy import resolver settings; the TS resolver maps .js -> .ts.
      "import/resolver": {
        typescript: { project: ["./tsconfig.json"] },
      },
      "boundaries/elements": [
        { type: "core", pattern: "src/core" },
        { type: "strands", pattern: "src/strands" },
        { type: "agentcore", pattern: "src/agentcore" },
        { type: "ai-sdk", pattern: "src/ai-sdk" },
        { type: "strands-sdk", pattern: "src/strands-sdk" },
        { type: "next", pattern: "src/next" },
        { type: "testing", pattern: "src/testing" },
        // Root entry files (src/index.ts): the src folder element; deeper
        // layer elements win for files inside them.
        { type: "root", pattern: "src" },
      ],
    },
    rules: {
      // --- Ternaries & density ---
      "no-nested-ternary": "error",
      "no-unneeded-ternary": "error",
      complexity: ["error", 12],
      "max-depth": ["error", 4],
      "max-params": ["error", 4],
      "max-lines": ["error", { max: 300, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": ["error", { max: 80, skipBlankLines: true, skipComments: true }],
      "max-classes-per-file": ["error", 1],

      // --- Equality ---
      eqeqeq: ["error", "always", { null: "ignore" }],

      // --- async/await discipline ---
      "promise/prefer-await-to-then": "error",
      "promise/prefer-await-to-callbacks": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/return-await": ["error", "in-try-catch"],
      "@typescript-eslint/prefer-promise-reject-errors": "error",
      "@typescript-eslint/only-throw-error": "error",

      // --- Exhaustiveness & type honesty ---
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        {
          considerDefaultExhaustiveForUnions: false,
          allowDefaultCaseForExhaustiveSwitch: true,
          requireDefaultForNonUnion: true,
        },
      ],
      "@typescript-eslint/no-unnecessary-condition": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/consistent-type-assertions": [
        "error",
        { assertionStyle: "as", objectLiteralTypeAssertions: "never" },
      ],
      "@typescript-eslint/consistent-type-definitions": ["error", "type"],

      // --- Type imports/exports ---
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports", disallowTypeAnnotations: true },
      ],
      "@typescript-eslint/consistent-type-exports": "error",

      // --- Naming ---
      "@typescript-eslint/naming-convention": [
        "error",
        { selector: "typeLike", format: ["PascalCase"] },
        { selector: "variable", format: ["camelCase", "UPPER_CASE"], leadingUnderscore: "allow" },
        { selector: "parameter", format: ["camelCase"], leadingUnderscore: "allow" },
        { selector: "function", format: ["camelCase", "PascalCase"] },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],

      // --- Imports ---
      "import-x/no-cycle": "error",
      "import-x/no-duplicates": "error",
      "import-x/no-extraneous-dependencies": [
        "error",
        { devDependencies: ["src/**/*.test.ts", "src/**/*.test-d.ts", "src/test-utils/**"] },
      ],

      // --- Mechanical bans ---
      "no-restricted-syntax": [
        "error",
        {
          selector: "ConditionalExpression > ConditionalExpression",
          message:
            "Nested ternaries are banned. Extract an intermediate variable or use if/switch.",
        },
        {
          selector: "CallExpression[callee.property.name=/^(then|catch|finally)$/]",
          message:
            "Use async/await with try/catch instead of .then/.catch/.finally chains. Genuine interop belongs in src/core/promise-interop.ts with a comment.",
        },
      ],
      "no-console": "error",
      "tsdoc/syntax": "error",
    },
  },

  // Layer boundaries (SPEC §2 dependency rules; boundaries v7 policies).
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", "src/**/*.test-d.ts", "src/test-utils/**"],
    rules: {
      "boundaries/dependencies": [
        "error",
        {
          default: "disallow",
          checkAllOrigins: true,
          checkInternals: false,
          policies: [
            elementAllow("core", ["core"]),
            elementAllow("strands", ["core", "strands"]),
            elementAllow("agentcore", ["core", "agentcore"]),
            elementAllow("ai-sdk", ["core", "ai-sdk"]),
            elementAllow("strands-sdk", ["core", "strands", "strands-sdk"]),
            elementAllow("next", ["core", "strands", "agentcore", "ai-sdk", "next"]),
            elementAllow("testing", ["core", "ai-sdk", "testing"]),
            elementAllow("root", [
              "core",
              "strands",
              "agentcore",
              "ai-sdk",
              "strands-sdk",
              "next",
              "testing",
              "root",
            ]),
            externalAllow("ai-sdk", ["ai"]),
            // Root compositions type-reference the ai peer (SPEC §10.1).
            externalAllow("root", ["ai"]),
            externalAllow("next", ["ai"]),
            externalAllow("testing", ["ai"]),
            externalAllow("strands-sdk", ["@strands-agents/sdk"]),
            externalAllow("agentcore", ["@aws-sdk/client-bedrock-agentcore"]),
          ],
        },
      ],
    },
  },

  // The single allowlisted interop file for promise-chain interop (SPEC §1.3).
  {
    files: ["src/core/promise-interop.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "ConditionalExpression > ConditionalExpression",
          message:
            "Nested ternaries are banned. Extract an intermediate variable or use if/switch.",
        },
      ],
      "promise/prefer-await-to-then": "off",
    },
  },

  // Tests: same types, slightly relaxed lint where mocks need room.
  {
    files: ["src/**/*.test.ts", "src/**/*.test-d.ts"],
    rules: {
      "@typescript-eslint/no-unnecessary-condition": "warn",
      // Async generator fixtures legitimately yield without awaiting.
      "@typescript-eslint/require-await": "off",
      "max-lines": "off",
      "max-lines-per-function": "off",
      "no-console": "off",
      complexity: "off",
    },
  },

  // Internal test utilities: not shipped; keep type honesty, relax size.
  {
    files: ["src/test-utils/**/*.ts"],
    rules: {
      "@typescript-eslint/require-await": "off",
      "max-lines": "off",
      "max-lines-per-function": "off",
      "no-console": "off",
    },
  },

  // The error hierarchy is one cohesive module by design (SPEC §8): the
  // subclasses share the base contract and are always imported together.
  {
    files: ["src/core/errors.ts"],
    rules: {
      "max-classes-per-file": "off",
    },
  },

  // Config files themselves: plain JS/TS without type-aware rules.
  {
    files: ["eslint.config.mjs", "vitest.config.ts", "scripts/**/*.mjs"],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
    rules: { "no-console": "off" },
  },

  prettier,
);
