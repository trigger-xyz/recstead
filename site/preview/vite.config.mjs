import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const path = (/** @type {string} */ relative) => fileURLToPath(new URL(relative, import.meta.url));

// The components in registry/, as they are after shadcn has copied them into a project. The site shows this page in a frame.
export default defineConfig({
  root: path('.'),
  base: '/recstead/preview/',
  plugins: [tailwindcss()],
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
