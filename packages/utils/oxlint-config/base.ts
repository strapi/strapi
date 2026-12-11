import type { OxlintConfig } from 'oxlint';

// Lodash methods with a native equivalent; banned for named imports and `_.<name>` calls.
const nativeLodash = {
  names: [
    'isArray',
    'forEach',
    'each',
    'keys',
    'values',
    'entries',
    'concat',
    'filter',
    'find',
    'map',
  ],
  message:
    'Use native Array.isArray, Array.prototype.forEach / filter / find / map, `[a, b].flat()` instead of concat (it matches `_.concat`; an array spread throws on null/undefined and splits strings), or Object.keys / Object.values / Object.entries instead (also for map over objects). Native forEach / filter / find / map and Object.keys / Object.values / Object.entries throw on null/undefined, so guard nullish input (`?? []` for arrays, `?? {}` for objects). Native filter / find / map need a callback, so rewrite object or shorthand iteratees such as `{ id }` or `"id"`.',
};

// Lodash string and array helpers with a native equivalent; banned the same way.
const nativeLodashStringArray = {
  names: [
    'toLower',
    'toUpper',
    'trim',
    'trimStart',
    'trimEnd',
    'padEnd',
    'padStart',
    'includes',
    'every',
  ],
  message:
    'Use native String.prototype.toLowerCase / toUpperCase / trim / trimStart / trimEnd / padEnd / padStart and Array.prototype.includes / every. Lodash coerces input to a string (null/undefined become "") and returns false / true for nullish collections, so coerce or guard untrusted input (e.g. `String(x ?? "")`). For trim with custom chars use a regex replace; lodash includes also searches object values; lodash every accepts shorthand predicates and visits sparse-array holes, which native every skips (use `Array.from(arr).every(...)` for untrusted arrays such as auth scopes).',
};

// Lodash type predicates with a native equivalent; banned the same way.
const nativeLodashTypeChecks = {
  names: [
    'isString',
    'isNil',
    'isNull',
    'isUndefined',
    'isNumber',
    'isBoolean',
    'isFunction',
    'isInteger',
    'isDate',
  ],
  message:
    'Use `typeof x === "string" | "number" | "boolean" | "function"`, `x == null`, `x === null`, `x === undefined`, Number.isInteger or `x instanceof Date`. Lodash isString / isNumber / isBoolean also accept boxed primitives (`new String()`), which typeof does not. When the predicate is passed as a callback, write an arrow with a type-guard return type (e.g. `(v): v is string => typeof v === "string"`) to keep narrowing.',
};

/**
 * Shared baseline applied to every file in the monorepo.
 *
 * Native plugins mirror the current ESLint stack (typescript, react, import)
 * plus unicorn correctness rules. `unicorn` is kept monorepo-wide (including
 * admin/TSX) for over-coverage during migration — ESLint does not enable
 * eslint-plugin-unicorn today, but the correctness rules are low-noise and
 * catch real bugs (e.g. useless spread).
 *
 * `jsx-a11y` is deferred: ESLint front/typescript has 0 active jsx-a11y rules
 * (legacy javascript config had one warn rule). Revisit in Phase 2 if we want
 * a11y enforcement via OxLint.
 *
 * `vitest` is deferred for Phase 1: ESLint has no eslint-plugin-vitest today, so
 * enabling it only produced ~500 test-only diagnostics with no ESLint parity
 * signal. Revisit after an intentional Jest/Vitest ESLint policy exists.
 */
export const base = {
  plugins: ['typescript', 'react', 'import', 'unicorn'],
  jsPlugins: ['./lodash-rules.js'],
  categories: {
    // Blocking bar: correctness plus extra-policy `perf`.
    // Later categories (suspicious/pedantic/style) are not extra policy yet.
    // The category enable also accepts any new `perf` rule that a future oxlint
    // release adds. oxlint is pinned exactly, so such a rule breaks the blocking
    // gate on the version bump PR and not on a code merge.
    correctness: 'error',
    perf: 'error',
  },
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            group: ['lodash/fp', 'lodash/fp.js', 'lodash/fp/**'],
            message: 'Use regular lodash methods or a focused helper instead.',
          },
          {
            group: ['lodash/isArray', 'lodash/isArray.js'],
            message: 'Use native Array.isArray instead.',
          },
          {
            group: ['lodash/forEach', 'lodash/forEach.js', 'lodash/each', 'lodash/each.js'],
            message:
              'Use native Array.prototype.forEach or Object.entries / Object.values instead.',
          },
          {
            group: [
              'lodash/keys',
              'lodash/keys.js',
              'lodash/values',
              'lodash/values.js',
              'lodash/entries',
              'lodash/entries.js',
            ],
            message:
              'Use native Object.keys / Object.values / Object.entries instead. They throw on null/undefined, so guard nullish input (e.g. `?? {}`).',
          },
          {
            group: [
              'lodash/concat',
              'lodash/concat.js',
              'lodash/filter',
              'lodash/filter.js',
              'lodash/find',
              'lodash/find.js',
            ],
            message:
              'Use `[a, b].flat()` instead of concat (it matches `_.concat`; an array spread throws on null/undefined and splits strings), and native filter or find. Native filter and find throw when the array is null/undefined and need a callback, so guard nullish input and rewrite object or shorthand predicates such as `{ id }`.',
          },
          {
            group: ['lodash/map', 'lodash/map.js'],
            message:
              'Use native Array.prototype.map, or Object.values / Object.entries for objects. It throws on null/undefined and needs a callback, so guard nullish input (e.g. `?? []`) and rewrite shorthand iteratees such as `"id"`.',
          },
          {
            group: nativeLodashStringArray.names.flatMap((name) => [
              `lodash/${name}`,
              `lodash/${name}.js`,
            ]),
            message: nativeLodashStringArray.message,
          },
          {
            group: nativeLodashTypeChecks.names.flatMap((name) => [
              `lodash/${name}`,
              `lodash/${name}.js`,
            ]),
            message: nativeLodashTypeChecks.message,
          },
        ],
        paths: [
          { name: 'lodash', importNames: nativeLodash.names, message: nativeLodash.message },
          {
            name: 'lodash',
            importNames: nativeLodashStringArray.names,
            message: nativeLodashStringArray.message,
          },
          {
            name: 'lodash',
            importNames: nativeLodashTypeChecks.names,
            message: nativeLodashTypeChecks.message,
          },
        ],
      },
    ],
    // Oxlint 1.72's native rule does not check require() or import() calls.
    'strapi/no-lodash-fp-calls': 'error',
    // Also catches `_.map(...)` and `require('lodash')`, which the native rule cannot see.
    'strapi/no-restricted-lodash-calls': [
      'error',
      nativeLodash,
      nativeLodashStringArray,
      nativeLodashTypeChecks,
    ],
    // Yup `.when({ then, otherwise })` objects are not Promise thenables; the
    // rule cannot distinguish DSL keys from real thenable misuse.
    'unicorn/no-thenable': 'off',
    // Behavioral / intentional deps; revisit when enabling broader react-hooks.
    'react/exhaustive-deps': 'off',
    // Backend ESLint turns this off on purpose (sequential await is allowed).
    // ESLint only errors it on a 62-file frontend JS surface (2 projects).
    // A category enable would expand that ban onto the backend (~495 of the
    // Aug 20 +685 perf delta). Frontend JS stays covered by ESLint.
    'eslint/no-await-in-loop': 'off',
  },
  ignorePatterns: [
    '**/dist/**',
    '**/build/**',
    '**/coverage/**',
    '**/.nx/**',
    '**/test-apps/**',
    // examples are sandboxes (see AGENTS.md).
    // TODO @Nico Phase 2 — `yarn lint` lints kitchensink + todo-example; decide
    // whether to lint those example apps here too.
    'examples/**',
    // Outside Nx `lint` graph — `yarn lint` runs per-package eslint only (38 projects).
    'tests/**', // has tests/.eslintrc.cjs but no package lint script
    'scripts/**', // root repo scripts (package scripts/ dirs are per-package eslint)
    '.commitlintrc.ts', // root config, not in Nx lint graph
    'templates/**', // root templates/website demo app
    // Per-package eslint ignores we mirror here (oxlint has no per-package config).
    'packages/cli/create-strapi-app/templates/**',
    // .github/actions/check-pr-status has an Nx lint target; these paths do not.
    '.github/scripts/**',
    '.github/actions/community-pr-triage/**',
    // Parser TS(1016) on can/cannot cannot be suppressed locally; temporary, restore once the parser handles it.
    'packages/core/content-manager/server/src/services/permission-checker.ts',
  ],
} satisfies Partial<OxlintConfig>;
