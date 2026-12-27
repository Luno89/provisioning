import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import { bugBacked, SWALLOWING } from '../../eslint.bug-backed.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'src')

const placeOf = (file) => {
  const rel = path.relative(SRC, file).split(path.sep)
  if (rel[0] === '..') return { kind: 'outside' }
  if (rel[0] === 'features' && rel[1]) return { kind: 'feature', name: rel[1], rest: rel.slice(2).join('/') }
  if (rel[0] === 'shared' || rel[0] === 'shell' || rel[0] === 'test') return { kind: rel[0] }
  if (rel.length === 1 && /^App\.tsx?$/.test(rel[0])) return { kind: 'shell' }
  return { kind: 'other' }
}

const boundaries = {
  rules: {
    areas: {
      meta: { type: 'problem', schema: [] },
      create(context) {
        const from = placeOf(context.filename)
        const check = (node, source) => {
          if (typeof source !== 'string' || !source.startsWith('.')) return
          const to = placeOf(path.resolve(path.dirname(context.filename), source.replace(/\.js$/, '')))
          if ((to.kind === 'test' || to.kind === 'outside') && from.kind !== 'test') {
            context.report({ node, message: to.kind === 'test' ? 'src/test/ holds what tests run with, the backend among it; only tests import it' : 'the app imports nothing outside src/ by path; only tests reach the backend\'s source' })
            return
          }
          if (to.kind === 'shell' && from.kind !== 'shell' && from.kind !== 'other') {
            context.report({ node, message: 'a feature or shared/ never imports the shell' })
            return
          }
          if (to.kind !== 'feature') return
          const sameFeature = from.kind === 'feature' && from.name === to.name
          if (sameFeature) return
          if (from.kind === 'shared' || (from.kind === 'feature' && from.name === 'platform')) {
            context.report({ node, message: `${from.kind === 'shared' ? 'shared/' : 'platform'} imports no feature (${to.name})` })
            return
          }
          if (to.rest !== '' && !/^index(\.tsx?)?$/.test(to.rest)) {
            context.report({ node, message: `import ${to.name} through its index, never ${to.rest}` })
          }
        }
        return {
          ImportDeclaration: (node) => check(node, node.source.value),
          ExportNamedDeclaration: (node) => node.source && check(node, node.source.value),
          ExportAllDeclaration: (node) => check(node, node.source.value),
          ImportExpression: (node) => node.source.type === 'Literal' && check(node, node.source.value),
          TSImportType: (node) => {
            const literal = node.argument?.literal ?? node.argument
            if (literal && literal.type === 'Literal') check(node, literal.value)
          },
        }
      },
    },
  },
}

const LEGACY = [
  'src/components/Grove.tsx',
  'src/components/Projects.tsx',
  'src/components/Lab/Harness.tsx',
  'src/components/Lab/MemoryBankPanel.tsx',
  'src/components/Lab/ToolRepoPanel.tsx',
  'src/App.tsx',
  'src/features/infrastructure/components/NginxView.tsx',
  'src/features/infrastructure/components/ClusterWizard.tsx',
  'src/components/Chat.tsx',
  'src/features/accounts/components/Login.tsx',
]

const LEGACY_TESTS = ['**/*.test.ts', '**/*.test.tsx']

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', {
        ignoreRestSiblings: true,
        varsIgnorePattern: '^_',
        argsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
      }],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: LEGACY_TESTS,
    plugins: { boundaries },
    rules: { 'boundaries/areas': 'error' },
  },
  {
    files: LEGACY,
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/exhaustive-deps': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/immutability': 'warn',
      'react-refresh/only-export-components': 'warn',
    },
  },
  {
    files: LEGACY_TESTS,
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error',
        { selector: "MemberExpression[property.name=/^(isAdmin|holdsAccounts)$/]", message: 'what the session may do comes from useCan (features/platform), which the server works out with authorize; there is no isAdmin or holdsAccounts' },
        ...SWALLOWING,
      ],
    },
  },
  bugBacked({ files: ['src/**/*.{ts,tsx}'], root: path.dirname(fileURLToPath(import.meta.url)), project: ['./tsconfig.app.json', './tsconfig.integration.json'] }),
])
