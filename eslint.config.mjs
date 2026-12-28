import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'
import noHtmlLinkForPages from './eslint-rules/no-html-link-for-pages.mjs'

const configDirectory = path.dirname(fileURLToPath(import.meta.url))
const nextAppRoot = path.join(configDirectory, 'apps', 'next')
const hubPlugin = {
  rules: {
    'no-html-link-for-pages': noHtmlLinkForPages,
  },
}

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    settings: {
      next: {
        rootDir: nextAppRoot,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/preserve-manual-memoization': 'warn',
      'max-lines-per-function': [
        'warn',
        {
          max: 150,
          skipBlankLines: true,
          skipComments: true,
          IIFEs: true,
        },
      ],
    },
  },
  {
    files: ['apps/next/**/*.{js,jsx,ts,tsx}'],
    plugins: {
      hub: hubPlugin,
    },
    rules: {
      '@next/next/no-html-link-for-pages': 'off',
      'hub/no-html-link-for-pages': 'error',
    },
  },
  {
    files: ['apps/next/next.config.js', 'apps/next/tailwind.config.js', 'apps/next/postcss.config.js'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
  {
    files: ['packages/app/**/*.tsx'],
    rules: {
      'jsx-a11y/alt-text': 'off',
    },
  },
  {
    files: ['apps/next/vitest-env.d.ts'],
    rules: {
      '@typescript-eslint/no-empty-object-type': 'off',
    },
  },
  {
    files: [
      'apps/next/tests/**/*.{ts,tsx}',
      'apps/next/app/dashboard/views/ProfileView.tsx',
      'apps/next/app/dashboard/DashboardClient.tsx',
    ],
    rules: {
      'max-lines-per-function': 'off',
    },
  },
  globalIgnores([
    '**/.next/**',
    '**/out/**',
    '**/build/**',
    '**/coverage/**',
    '**/next-env.d.ts',
    '.github/**',
    'apps/expo/**',
    'docs/**',
    'scripts/**',
    'supabase/**',
    'find_str.js',
    'replace.js',
  ]),
])

export default eslintConfig
