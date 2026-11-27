// Baseline ESLint flat config shipped with lintagg (ruleset "baseline").
//
// lintagg runs ESLint with `--no-config-lookup -c <this file>`, so the target's own config is
// never loaded. The packages imported below come from the pinned toolchain in package.json.
//
// Policy:
// - Not type-aware (no parserOptions.project): comparable across repositories and needs no
//   build setup of the target.
// - eslint `recommended` + typescript-eslint `recommended` + a few maintainability rules.
//   Purely stylistic formatting rules are left out. In test files the function-length, callback
//   nesting and explicit-any rules are off (see the last block).
// - Inline comments in the target are honoured: `eslint-disable` directives (the authors chose to
//   suppress those findings) and `/* eslint rule: ... */` configuration comments. ESLint offers no
//   switch that ignores one kind but not the other. Unused disable directives and unused inline
//   configs are not reported. The target's bulk suppressions file is not applied (lintagg passes an
//   empty one), and messages about inline comments naming rules from plugins this config does not
//   load are dropped by the backend.
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default [
  {
    linterOptions: {
      reportUnusedDisableDirectives: "off",
      reportUnusedInlineConfigs: "off",
    },
  },
  {
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.browser, ...globals.node, ...globals.es2025 },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },
  { ...js.configs.recommended, files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"] },
  ...tseslint.configs.recommended.map((config) => ({
    ...config,
    files: config.files || ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
  })),
  {
    files: ["**/*.cjs"],
    languageOptions: { sourceType: "commonjs" },
  },
  {
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    rules: {
      complexity: ["warn", { max: 15 }],
      "max-depth": ["warn", { max: 4 }],
      "max-lines-per-function": ["warn", { max: 100, skipBlankLines: true, skipComments: true }],
      "max-params": ["warn", { max: 5 }],
      "max-nested-callbacks": ["warn", { max: 4 }],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-console": "warn",
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-param-reassign": "warn",
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  {
    // Test code: suites are long nested callbacks by design and mocks lean on `any`; flagging them
    // drowned the production signal on real repositories (on Artemis these three rules made up
    // ~4,300 of ~6,400 findings, almost all in spec files). Test framework globals are defined.
    files: [
      "**/*.{spec,test,e2e}.{js,jsx,mjs,cjs,ts,tsx,mts,cts}",
      "**/{test,tests,__tests__,__mocks__,e2e,cypress,playwright}/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}",
    ],
    languageOptions: {
      globals: { ...globals.jest, ...globals.mocha, ...globals.jasmine, ...globals.vitest },
    },
    rules: {
      "max-lines-per-function": "off",
      "max-nested-callbacks": "off",
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
];
