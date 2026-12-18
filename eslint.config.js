import neostandard from 'neostandard'
import prettier from 'eslint-config-prettier'
import sonarjs from 'eslint-plugin-sonarjs'
import vitestPlugin from '@vitest/eslint-plugin'
import grantsUiPlugin from './.eslint/index.js'

export default [
  {
    ignores: ['.server', '.public', 'coverage', 'node_modules', '.stryker-tmp', '.idea', '.vscode']
  },
  ...neostandard({
    env: ['node'],
    // @ts-ignore
    jsx: false,
    style: false
  }),
  prettier,
  {
    plugins: {
      'grants-ui': grantsUiPlugin
    },
    rules: {
      'no-console': 'error',
      'grants-ui/extended-forms-engine-boundaries': 'error',
      curly: ['error', 'all'],
      '@stylistic/space-before-function-paren': 'off',
      '@stylistic/quotes': 'off',
      '@stylistic/eol-last': 'off',
      '@stylistic/no-trailing-spaces': 'off',
      '@stylistic/indent': 'off',
      'grants-ui/try-catch-allowed-functions': ['error', { exclude: ['log', 'logger', 'logUpstreamError'] }]
    }
  },
  {
    files: ['src/**/*.js'],
    ignores: ['**/*.test.js', '**/__mocks__/**'],
    plugins: { sonarjs },
    rules: {
      'sonarjs/cyclomatic-complexity': ['error', { threshold: 10 }],
      'sonarjs/cognitive-complexity': ['error', 15],
      'sonarjs/nested-control-flow': ['error', { maximumNestingLevel: 3 }],
      'sonarjs/max-lines': ['error', { maximum: 500 }],
      'sonarjs/no-nested-template-literals': 'error',
      'sonarjs/no-undefined-assignment': 'warn',
      'sonarjs/too-many-break-or-continue-in-loop': 'error',
      'no-shadow': ['error', { hoist: 'all' }],
      'prefer-object-spread': 'error'
    }
  },
  {
    files: ['src/client/**/*.js'],
    rules: {
      'no-void': ['error', { allowAsStatement: true }]
    },
    languageOptions: {
      globals: {
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        HTMLElement: 'readonly',
        HTMLInputElement: 'readonly',
        CustomEvent: 'readonly',
        customElements: 'readonly'
      }
    }
  },
  {
    files: ['acceptance/**/*.js'],
    languageOptions: {
      globals: {
        browser: 'readonly',
        $: 'readonly',
        $$: 'readonly',
        expect: 'readonly'
      }
    }
  },
  {
    files: ['**/*.test.{js,cjs}'],
    plugins: {
      vitest: vitestPlugin
    },
    languageOptions: {
      globals: {
        ...vitestPlugin.environments.env.globals,
        Semver: 'readonly'
      }
    },
    rules: {
      ...vitestPlugin.configs.recommended.rules,
      'vitest/expect-expect': ['error', { assertFunctionNames: ['expect'] }],
      // TODO: Fix and re-enable these rules (disabled after @vitest/eslint-plugin upgrade 1.3.9 → 1.6.9)
      // - vitest/no-mocks-import: Refactor __mocks__ imports to use vi.mock()
      // - vitest/no-conditional-expect: Move expect() calls outside conditionals
      // - vitest/no-unneeded-async-expect-function: Remove unnecessary async wrappers
      'vitest/no-mocks-import': 'off',
      'vitest/no-conditional-expect': 'off',
      'vitest/no-unneeded-async-expect-function': 'off'
    }
  },
  {
    files: ['src/extended-forms-engine/**/*.{js,mjs,cjs}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: 'ImportExpression[source.type!="Literal"]', message: 'Use literal module imports.' },
        { selector: 'Identifier[name="require"]', message: 'Use ES module imports.' },
        { selector: 'MemberExpression[computed=true][property.value="require"]', message: 'Use ES module imports.' },
        {
          selector:
            ':matches(ImportDeclaration,ExportNamedDeclaration,ExportAllDeclaration,ImportExpression)[source.value=/^(file|data|https?):/]',
          message: 'Use relative module imports or npm packages.'
        }
      ]
    }
  }
]
