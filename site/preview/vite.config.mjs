import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { policy } from '../policy.mjs';

const path = (/** @type {string} */ relative) => fileURLToPath(new URL(relative, import.meta.url));
// Where the speech worker gets its library. Chromium asks the policy of the page about what a worker imports.
const [library = ''] = /https:\/\/\S+\/dist\//.exec(readFileSync(path('./transformers.js'), 'utf8')) ?? [];

// The components in registry/, as they are after shadcn has copied them into a project. The site shows this page in a frame.
export default defineConfig({
  root: path('.'),
  base: '/recstead/preview/',
  plugins: [tailwindcss(), {
    name: 'policy',
    apply: 'build',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy([library]) }, injectTo: 'head-prepend' }],
  }],
  resolve: { alias: [
    { find: /^@\/components\/ui\//, replacement: path('./shadcn/') },
    { find: '@/lib/utils', replacement: path('./shadcn/utils.ts') },
    { find: /^@\/(components|hooks|lib)\//, replacement: path('../../registry/') },
    { find: '@huggingface/transformers', replacement: path('./transformers.js') },
    { find: /^recstead\/(\w+)$/, replacement: path('../../dist/$1.js') },
    { find: 'recstead', replacement: path('../../dist/index.js') },
  ] },
  worker: { format: 'es' },
  server: { fs: { allow: [path('../..')] } },
  // The bundler drops the 'use client' directives, which have no meaning here.
  build: { outDir: '../.vitepress/dist/preview', emptyOutDir: true, rolldownOptions: { checks: { moduleLevelDirective: false } } },
});
