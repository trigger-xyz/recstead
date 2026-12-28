import { defineConfig } from '@playwright/test';
import browsers from './playwright.config.js';

// The documentation site, in the same engines. scripts/check-site.mjs builds and serves it.
// Its pages name the versions of the three engines, so Google Chrome is not among them.
export default defineConfig({ ...browsers, testDir: './tests/site', outputDir: '.artifacts/site-results', reporter: 'list',
  projects: browsers.projects?.filter(({ name }) => name !== 'chrome') });
