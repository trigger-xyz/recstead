import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import ts from 'typescript-eslint';
import globals from 'globals';

const PROMISES = { '@typescript-eslint/no-floating-promises': 'error', '@typescript-eslint/no-misused-promises': 'error' };

export default defineConfig(
  globalIgnores(['node_modules/**', 'dist/**', '.artifacts/**', '.private/**', 'site/.vitepress/cache/**', 'site/.vitepress/dist/**']),
  { files: ['src/**/*.ts', 'examples/**/*.{ts,tsx}', 'registry/*.{ts,tsx}', 'templates/**/*.{ts,tsx}', 'tests/{browser,site}/**/*.ts', 'site/{demo,preview}/**/*.{ts,tsx}', 'site/.vitepress/theme/*.ts', 'playwright*.config.ts'],
    extends: [js.configs.recommended, ts.configs.recommended],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }] } },
  { files: ['scripts/**/*.mjs', 'examples/**/*.mjs', 'tests/**/*.mjs', 'site/{,preview/}*.mjs', 'eslint.config.mjs'],
    extends: [js.configs.recommended],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }] } },
  { files: ['examples/**/*.{ts,tsx}', 'tests/{browser,site}/**/*.ts', 'site/demo/**/*.tsx', 'playwright*.config.ts'],
    languageOptions: { parserOptions: { project: './tsconfig.examples.json', tsconfigRootDir: import.meta.dirname } },
    rules: PROMISES },
  { files: ['registry/*.{ts,tsx}', 'site/preview/**/*.{ts,tsx}'],
    languageOptions: { parserOptions: { project: './site/tsconfig.json', tsconfigRootDir: import.meta.dirname } },
    rules: PROMISES },
);
