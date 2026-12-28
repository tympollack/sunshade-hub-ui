import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'
import { react } from '@digitalcanopy/eslint-config/react'
import { staged } from '@digitalcanopy/eslint-config/staged'
import noHtmlLinkForPages from './eslint-rules/no-html-link-for-pages.mjs'

const configDirectory = path.dirname(fileURLToPath(import.meta.url))
const nextAppRoot = path.join(configDirectory, 'apps', 'next')
const hubPlugin = {
  rules: {
    'no-html-link-for-pages': noHtmlLinkForPages,
  },
}

// Ecosystem lint rollout consolidation (2026-12): the hand-rolled staged
// pattern this repo pioneered is replaced by the shared staged export —
// same severities, centrally evolved. What stays repo-local: the monorepo
// next rootDir wiring, the hub no-html-link-for-pages plugin (scoped
// because the stock rule can't see the monorepo pages dir), the
// max-lines-per-function budget, and the per-file overrides.
// Explicit react version: eslint-plugin-react 7.x crashes on eslint 10
// during version detection — pinning bypasses it.
const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  ...react,
  staged,
  {
    settings: {
      next: {
        rootDir: nextAppRoot,
      },
      react: { version: '19.2.0' },
    },
    rules: {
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
