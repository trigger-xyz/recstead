import { defineConfig } from '@playwright/test';
import browsers from './playwright.config.js';

// The documentation site, in the same engines. scripts/check-site.mjs builds and serves it.
export default defineConfig({ ...browsers, testDir: './tests/site', outputDir: '.artifacts/site-results', reporter: 'list' });
