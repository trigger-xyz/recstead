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
    { find: /^@\/(components|hooks)\//, replacement: path('../../registry/') },
    { find: /^@\/lib\//, replacement: path('./shadcn/') },
    { find: 'recstead/react', replacement: path('../../dist/react.js') },
    { find: 'recstead', replacement: path('../../dist/index.js') },
  ] },
  server: { fs: { allow: [path('../..')] } },
  // The bundler drops the 'use client' directives, which have no meaning here.
  build: { outDir: '../.vitepress/dist/preview', emptyOutDir: true, rolldownOptions: { checks: { moduleLevelDirective: false } } },
});
