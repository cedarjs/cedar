import js from '@eslint/js'
import importPlugin from 'eslint-plugin-import-x'
import jestDomPlugin from 'eslint-plugin-jest-dom'
import jsxA11yPlugin from 'eslint-plugin-jsx-a11y'
import reactPlugin from 'eslint-plugin-react'
import reactHooksPlugin from 'eslint-plugin-react-hooks'
import unusedImportsPlugin from 'eslint-plugin-unused-imports'
import globals from 'globals'
import tseslint from 'typescript-eslint'

import cedarjsPlugin from '@cedarjs/eslint-plugin'

const noCatchCastToErrorMessage =
  'Do not cast a caught value to Error. Narrow it instead, e.g. `e instanceof Error ? e.message : String(e)`.'

const noCatchCastToError = [
  {
    selector:
      "CatchClause TSAsExpression[typeAnnotation.type='TSTypeReference'][typeAnnotation.typeName.name='Error']",
    message: noCatchCastToErrorMessage,
  },
  {
    selector:
      "CatchClause TSAsExpression > TSIntersectionType > TSTypeReference[typeName.name='Error']",
    message: noCatchCastToErrorMessage,
  },
]

const noCatchAny = {
  selector: 'CatchClause > Identifier.param > TSTypeAnnotation > TSAnyKeyword',
  message:
    'Do not type a caught value as `any`. Leave it `unknown` and narrow it, e.g. `e instanceof Error ? e.message : String(e)`.',
}

// A filter's result is narrowed with a type predicate
// (`.filter((v): v is T => ...)`), not cast with `as T[]`
const noFilterCast = {
  selector:
    "TSAsExpression:matches([typeAnnotation.type='TSArrayType'], [typeAnnotation.typeName.name='Array'], [typeAnnotation.type='TSTypeOperator']) > CallExpression[callee.property.name='filter']",
  message:
    'Do not cast the result of `.filter()`. Narrow it with a type predicate instead, e.g. `.filter((v): v is T => Boolean(v))`.',
}

export default [
  // Global ignores
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/fixtures/**',
      '**/__fixtures__/**',
      '**/__testfixtures__/**',
      '**/*.template',
      'packages/babel-config/src/plugins/__tests__/__fixtures__/**/*',
      'packages/babel-config/src/__tests__/__fixtures__/**/*',
      'packages/codemods/**/__testfixtures__/**/*',
      'packages/cli/**/__testfixtures__/**/*',
      'packages/internal/src/__tests__/__fixtures__/**/*',
      'packages/prerender/**/__tests__/__fixtures__/**/*',
      'packages/jobs/src/__tests__/prisma-client/*',
      'packages/storage/src/__tests__/prisma-client/*',
      'packages/ownership/src/__tests__/prisma-client/*',
      'packages/ownership/src/__tests__/relations/generated/*',
      'packages/tenancy/src/__tests__/prisma-client/*',
      'packages/testing/src/__tests__/prisma-client/*',
      'packages/uploads/src/__tests__/prisma-client/*',
      'packages/testing/config',
      'packages/testing/**/__fixtures__/**/*',
      'packages/vite/src/plugins/__tests__/__fixtures__/**/*',
      'packages/create-cedar-rsc-app/**',
      'packages/create-cedar-app/templates/**',
      // Cedar apps with their own ESLint config, linted from inside the app
      'local-testing-project/**',
      'local-testing-project-live/**',
    ],
  },

  // Configuration for this eslint config file itself
  {
    files: ['eslint.config.mjs'],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },

  // Base configuration for all files
  js.configs.recommended,
  {
    plugins: {
      'import-x': importPlugin,
      'jsx-a11y': jsxA11yPlugin,
      react: reactPlugin,
      'react-hooks': reactHooksPlugin,
      'jest-dom': jestDomPlugin,
      'unused-imports': unusedImportsPlugin,
      '@cedarjs': cedarjsPlugin,
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
    settings: {
      react: {
        version: 'detect',
      },
      // For the import/order rule. Configures how it tells if an import is "internal" or not.
      // An "internal" import is basically just one that's aliased.
      //
      // See...
      // - https://github.com/import-js/eslint-plugin-import/blob/main/docs/rules/order.md#groups-array
      // - https://github.com/import-js/eslint-plugin-import/blob/main/README.md#importinternal-regex
      'import-x/internal-regex': '^src/',
    },
    rules: {
      // React recommended rules
      ...reactPlugin.configs.flat.recommended.rules,
      ...reactPlugin.configs.flat['jsx-runtime'].rules,
      // React hooks recommended rules
      ...reactHooksPlugin.configs.recommended.rules,
      // Jest DOM recommended rules
      ...jestDomPlugin.configs.recommended.rules,

      curly: 'error',
      'unused-imports/no-unused-imports': 'error',
      'no-console': 'off',
      'no-extra-semi': 'off',
      'prefer-object-spread': 'warn',
      'prefer-spread': 'warn',
      'no-unused-expressions': [
        'error',
        { allowShortCircuit: true, allowTernary: true },
      ],
      'no-useless-escape': 'off',
      camelcase: ['warn', { properties: 'never' }],
      'no-new': 'warn',
      'new-cap': ['error', { newIsCap: true, capIsNew: false }],
      'no-unused-vars': [
        'error',
        { varsIgnorePattern: '^_', argsIgnorePattern: '^_' },
      ],
      // React rules
      'react/prop-types': 'off',
      'react/display-name': 'off',
      'react-hooks/exhaustive-deps': 'warn',
      'import-x/order': [
        'error',
        {
          'newlines-between': 'always',
          // We set this to an empty array to override the default value, which is `['builtin', 'external', 'object']`.
          // Judging by the number of issues on the repo, this option seems to be notoriously tricky to understand.
          // From what I can tell, if the value of this is `['builtin']` that means it won't sort builtins.
          // But we have a rule for builtins below (react), so that's not what we want.
          //
          // See...
          // - https://github.com/import-js/eslint-plugin-import/pull/1570
          // - https://github.com/import-js/eslint-plugin-import/issues/1565
          pathGroupsExcludedImportTypes: [],
          // Only doing this to add internal. The order here maters.
          // See https://github.com/import-js/eslint-plugin-import/blob/main/docs/rules/order.md#groups-array
          groups: [
            'builtin',
            'external',
            'internal',
            'parent',
            'sibling',
            'index',
          ],
          pathGroups: [
            {
              pattern: 'react',
              group: 'builtin',
              position: 'after',
            },
            {
              pattern: '@cedarjs/**',
              group: 'external',
              position: 'after',
            },
            {
              // Matches...
              // - src/directives/**/*.{js,ts}
              // - src/services/**/*.{js,ts}
              // - src/graphql/**/*.sdl.{js,ts}
              //
              // Uses https://github.com/isaacs/minimatch under the hood
              // See https://github.com/isaacs/node-glob#glob-primer for syntax
              pattern: 'src/*/**/*.?(sdl.){js,ts}',
              patternOptions: {
                nobrace: true,
                noglobstar: true,
              },
              group: 'internal',
              position: 'before',
            },
          ],
          alphabetize: {
            order: 'asc',
            caseInsensitive: true,
          },
        },
      ],
    },
  },

  // JavaScript files specific configuration. The parser set up here applies
  // to .cjs files as well; the CommonJS block further down overrides their
  // sourceType and globals.
  {
    files: ['**/*.js', '**/*.jsx', '**/*.cjs', '**/*.mjs'],
    languageOptions: {
      // typescript-eslint's parser handles JavaScript files without type
      // information. It accepts JSX in `.js` and `.jsx` files on its own, so
      // no `ecmaFeatures.jsx` is needed.
      parser: tseslint.parser,
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.es2022,
      },
    },
  },

  // We disable react-hooks/rules-of-hooks for packages which do not deal with React code
  {
    files: [
      'packages/api-server/**/*.ts',
      'packages/graphql-server/**/*.ts',
      'packages/realtime/**/*.ts',
    ],
    rules: {
      'react-hooks/rules-of-hooks': 'off',
    },
  },

  // TypeScript specific linting
  ...tseslint.config({
    files: ['**/*.ts', '**/*.mts', '**/*.tsx'],
    extends: [
      ...tseslint.configs.recommendedTypeChecked,
      ...tseslint.configs.stylisticTypeChecked,
    ],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.eslint.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Disable unused-imports for TypeScript files, use TypeScript's own rule instead
      'unused-imports/no-unused-imports': 'off',

      // This is disabled for now because of our legacy usage of `require`. It should be enabled in the future.
      '@typescript-eslint/no-require-imports': 'off',
      // This is disabled for now because of our vast usage of `any`. It should be enabled in the future.
      '@typescript-eslint/no-explicit-any': 'off',

      // We allow exceptions to the no-unused-vars rule for variables that start with an underscore
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { varsIgnorePattern: '^_', argsIgnorePattern: '^_' },
      ],

      // We want consistent `import type {} from '...'`
      '@typescript-eslint/consistent-type-imports': 'error',
      // Type imports go on their own `import type` line, never inline as
      // `import { foo, type Bar } from '...'`
      'import-x/consistent-type-specifier-style': ['error', 'prefer-top-level'],

      // A caught value is `unknown` and may not be an Error, so it is narrowed
      // (`e instanceof Error ? e.message : String(e)`), never typed as `any`
      // or cast to Error. A filtered array is narrowed with a type predicate,
      // never cast
      'no-restricted-syntax': [
        'error',
        ...noCatchCastToError,
        noCatchAny,
        noFilterCast,
      ],

      // We want consistent curly brackets
      curly: 'error',

      // Stylistic rules we have disabled
      '@typescript-eslint/consistent-indexed-object-style': 'off',
      '@typescript-eslint/consistent-type-definitions': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      '@typescript-eslint/prefer-function-type': 'off',
      camelcase: 'off',

      // TODO(jgmw): Work through these and either keep disabled or fix and re-enable
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/prefer-nullish-coalescing': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/dot-notation': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/prefer-promise-reject-errors': 'off',
      '@typescript-eslint/no-redundant-type-constituents': 'off',
      '@typescript-eslint/restrict-plus-operands': 'off',
      '@typescript-eslint/no-misused-promises': 'off',
      '@typescript-eslint/no-floating-promises': 'off',
      '@typescript-eslint/prefer-regexp-exec': 'off',
      '@typescript-eslint/restrict-template-expressions': 'off',
      '@typescript-eslint/non-nullable-type-assertion-style': 'off',
      '@typescript-eslint/no-base-to-string': 'off',
      '@typescript-eslint/unbound-method': 'off',
    },
  }),

  // Test files
  {
    files: ['*.test.*', '**/__mocks__/**', '**/*.test.*'],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.commonjs,
        ...globals.jest,
      },
    },
  },

  // CommonJS files use the .cjs extension
  {
    files: ['**/*.cjs'],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.commonjs,
      },
      sourceType: 'commonjs',
    },
  },

  // Browser Context
  //
  // We prevent "window" from being used, and instead require "global".
  // This is because prerender runs in the NodeJS context it's undefined.
  {
    files: [
      'packages/auth/src/**',
      'packages/forms/src/**',
      'packages/prerender/src/browserUtils/**',
      'packages/router/src/**',
      'packages/web/src/**',
    ],
    languageOptions: {
      globals: {
        ...globals.browser,
        window: 'off', // Developers should use `global` instead of window. Since window is undefined in NodeJS.
      },
    },
  },

  // Prevent @cedarjs/internal imports in runtime (web+api) packages
  {
    files: [
      'packages/auth/src/**',
      'packages/forms/src/**',
      'packages/prerender/src/browserUtils/**',
      'packages/router/src/**',
      'packages/web/src/**',
      'packages/api/src/**',
      'packages/graphql-server/src/**',
      'packages/record/src/**',
      'packages/project-config/src/**',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@cedarjs/internal', '@cedarjs/internal/*'],
              message:
                'Do not import "@cedarjs/internal" or subpackages in runtime modules, because it leads to MASSIVE bundle sizes',
            },
            {
              group: ['@cedarjs/structure', '@cedarjs/structure/*'],
              message:
                'Do not import "@cedarjs/structure" or subpackages in runtime modules, because it leads to MASSIVE bundle sizes',
            },
          ],
        },
      ],
    },
  },

  // Entry.js rules
  {
    files: ['packages/web/src/entry/index.jsx'],
    languageOptions: {
      globals: {
        ...globals.browser,
        React: 'readonly',
      },
    },
  },

  // NodeJS Context
  {
    files: [
      '.github/**',
      'docs/ignore_build.mjs',
      'packages/api/src/**',
      'packages/api-server/src/**',
      'packages/cli/src/**',
      'packages/create-cedar-app/src/*.js',
      'packages/create-cedar-app/scripts/**',
      'packages/internal/src/**',
      'packages/prerender/src/**',
      'packages/structure/src/**',
      'packages/testing/src/**',
      'packages/testing/config/**',
      'packages/record/src/**',
      'packages/telemetry/src/**',
      'packages/vite/bins/**',
      'packages/cli-packages/**/*.mjs',
      'packages/codemods/tasks/**',
      'packages/ogimage-gen/cjsWrappers/**',
      'tasks/**',
    ],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },

  // Prevent bad imports in Node packages - cli and api packages
  {
    files: [
      'packages/api/src/**',
      'packages/api-server/src/**',
      'packages/cli/src/**',
      'packages/internal/src/**',
      'packages/prerender/src/**',
      'packages/structure/src/**',
      'packages/testing/src/**',
      'packages/testing/config/**',
      'packages/record/src/**',
      'packages/telemetry/src/**',
    ],
    rules: {
      'no-restricted-imports': [
        // for import x from ('@cedarjs/internal')
        'error',
        {
          name: '@cedarjs/internal',
          message:
            'To prevent bloat in CLI, do not import "@cedarjs/internal" directly. Instead import like @cedarjs/internal/dist/<file>, or await import',
        },
      ],
      'no-restricted-modules': [
        // for require('@cedarjs/internal')
        'error',
        {
          name: '@cedarjs/internal',
          message:
            'To prevent bloat in CLI, do not require "@cedarjs/internal" directly. Instead require like @cedarjs/internal/dist/<file>',
        },
      ],
    },
  },

  // Allow computed member access on process.env in NodeJS contexts and tests
  {
    files: [
      'packages/project-config/src/envVarDefinitions.ts',
      'packages/testing/**',
      'packages/vite/src/plugins/vite-plugin-cedar-html-env.ts',
      '.github/**',
    ],
    rules: {
      '@cedarjs/process-env-computed': 'off',
    },
  },

  // project-config package specific rules
  {
    files: ['packages/project-config/**'],
    ignores: [
      '**/__tests__/**',
      '**/*.test.ts?(x)',
      '**/*.spec.ts?(x)',
      'packages/project-config/build.ts',
      'packages/project-config/vitest.config.mts',
    ],
    plugins: {
      'import-x': importPlugin,
    },
    rules: {
      'import-x/no-extraneous-dependencies': [
        'error',
        {
          devDependencies: false,
          optionalDependencies: false,
          peerDependencies: true,
        },
      ],
    },
  },
]
