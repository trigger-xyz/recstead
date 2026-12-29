import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type DefaultTheme } from 'vitepress';
import { registryFiles } from '../../scripts/lib/registry.mjs';
import { writeLlmsFiles } from '../llms.mjs';
import { policy } from '../policy.mjs';
import { correctSearch } from './search.mjs';

const site = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repository = 'https://github.com/trigger-xyz/recstead';
const base = '/recstead/';
const address = `https://trigger-xyz.github.io${base}`;
const description = 'Microphone recording for React, Next.js and TypeScript: complete audio in its real format, typed errors, and the microphone released when you are done.';

const directories = ['components', 'recipes', 'problems'];

const sidebar: (DefaultTheme.SidebarItem & { items: { text: string; link: string }[] })[] = [
  { text: 'Guide', items: [
    { text: 'Getting started', link: '/guide/start' },
    { text: 'Integration guide', link: '/guide/integration' },
    { text: 'API reference', link: '/guide/api' },
    { text: 'Testing and limits', link: '/guide/testing' },
    { text: 'Architecture', link: '/guide/architecture' },
  ] },
  { text: 'Components', items: [
    { text: 'Voice input', link: '/components/voice-input' },
    { text: 'Voice recorder', link: '/components/voice-recorder' },
  ] },
  { text: 'Recipes', items: [
    { text: 'Record and transcribe', link: '/recipes/transcribe' },
    { text: 'Speech to text in the browser', link: '/recipes/transcribe-in-browser' },
    { text: 'Voice notes app', link: '/recipes/voice-notes' },
    { text: 'Voice input for shadcn chats', link: '/recipes/shadcn-chat' },
    { text: 'Voice input for assistant-ui', link: '/recipes/assistant-ui' },
    { text: 'Stop on silence', link: '/recipes/stop-on-silence' },
    { text: 'Record WAV', link: '/recipes/wav' },
    { text: 'Vue and Nuxt', link: '/recipes/vue' },
    { text: 'Test with a microphone', link: '/recipes/testing' },
  ] },
  { text: 'Browser recording problems', items: [
    { text: 'Duration is Infinity', link: '/problems/no-duration' },
    { text: 'Firefox WebM in Chrome', link: '/problems/firefox-webm' },
    { text: 'Formats and uploads', link: '/problems/recording-formats' },
    { text: 'Microphone stays on', link: '/problems/microphone-stays-on' },
    { text: 'mediaDevices is undefined', link: '/problems/no-media-devices' },
    { text: 'NotAllowedError', link: '/problems/permission-errors' },
    { text: 'Test your browser', link: '/problems/browser-test' },
  ] },
  { text: 'Other libraries', items: [
    { text: 'React recorders compared', link: '/compare/react-audio-recorders' },
    { text: 'fix-webm-duration', link: '/compare/fix-webm-duration' },
    { text: 'react-media-recorder', link: '/compare/react-media-recorder' },
    { text: 'react-audio-voice-recorder', link: '/compare/react-audio-voice-recorder' },
    { text: 'react-audio-visualize', link: '/compare/react-audio-visualize' },
  ] },
];

export default defineConfig({
  lang: 'en',
  title: 'Recstead',
  description,
  base,
  cleanUrls: true,
  router: { prefetchLinks: false },
  markdown: {
    config(md) {
      // On a small screen a table scrolls on its own. Its heading and its columns tell people who cannot see it which one they have reached.
      md.renderer.rules.table_open = (tokens, index) => {
        const texts = (parts: typeof tokens) => parts.map(({ children }) => (children ?? []).filter(({ type }) => type === 'text' || type === 'code_inline').map(({ content }) => content).join('').trim()).filter(Boolean);
        const heading = texts(tokens.slice(0, index).filter((_, at) => tokens[at - 1]?.type === 'heading_open')).at(-1);
        const columns = texts(tokens.slice(index, tokens.findIndex(({ type }, at) => at > index && type === 'thead_close')));
        return `<div class="table-scroll" tabindex="0" role="region" aria-label="${md.utils.escapeHtml(`Table in "${heading}": ${columns.join(', ')}`)}"><table>\n`;
      };
      md.renderer.rules.table_close = () => '</table></div>\n';
    },
  },
  sitemap: { hostname: address },
  head: [
    ['link', { rel: 'preload', as: 'font', type: 'font/woff2', href: `${base}fonts/inter.woff2`, crossorigin: '' }],
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}icon.svg` }],
    // Shows Google Search Console that this site is ours.
    ['meta', { name: 'google-site-verification', content: 'm9cNwbQZr1ua4jbvB8WLIth3GSqBADclfRoM_LdwZDI' }]],
  themeConfig: {
    logo: { src: '/icon.svg', alt: '' },
    nav: [
      { text: 'Guide', link: '/guide/start', activeMatch: '^/guide/(?!api)' },
      { text: 'Components', link: '/components/', activeMatch: '^/components/' },
      { text: 'Recipes', link: '/recipes/', activeMatch: '^/recipes/' },
      { text: 'Problems', link: '/problems/', activeMatch: '^/problems/' },
      { text: 'API', link: '/guide/api' },
      { text: 'Demo', link: '/demo' },
    ],
    sidebar: sidebar.map(group => {
      const section = group.items[0].link.split('/')[1];
      return directories.includes(section) ? { ...group, link: `/${section}/` } : group;
    }),
    outline: [2, 3],
    // On a small screen. The header has a menu already.
    sidebarMenuLabel: 'All pages',
    search: { provider: 'local', options: { disableQueryPersistence: true } },
    socialLinks: [{ icon: 'github', link: repository }],
    // This function is sent to the browser as text, so it can only read the page. transformPageData sets the address.
    editLink: { pattern: ({ frontmatter }) => frontmatter.editAddress, text: 'Edit this page on GitHub' },
  },
  vite: {
    plugins: [correctSearch],
    // The bundler drops the package's 'use client' directive, which has no meaning on this site.
    build: { rolldownOptions: { checks: { moduleLevelDirective: false } } },
    resolve: { alias: [
      { find: /^recstead\/(\w+)$/, replacement: resolve(site, '../dist/$1.js') },
      { find: 'recstead', replacement: resolve(site, '../dist/index.js') },
    ] },
    server: { fs: { allow: [resolve(site, '..')] } },
  },
  transformHtml(html, id) {
    const scripts = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)]
      .map(([, code = '']) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`);
    // A policy counts only for what comes after it.
    const page = html.replace(/<meta charset="[^"]+">/, `$&<meta http-equiv="Content-Security-Policy" content="${policy([...new Set(scripts)])}">`);
    // The body of the fallback page is empty until the router runs. This shows if it does not.
    return basename(id) === '404.html' ? page.replace('</body>', `<main class="missing fallback"><h1>Page not found.</h1><p><a class="start-link" href="${base}">Back to Recstead</a></p></main></body>`) : page;
  },
  transformPageData(page) {
    const path = page.relativePath.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '');
    const title = page.frontmatter.layout === 'home' ? `Recstead: ${page.title}` : page.title;
    // Guides other than the first are the Markdown files that ship with the package.
    const source = /^guide\/(?!start)/.test(page.relativePath) ? page.relativePath.replace('guide/', 'docs/') : `site/${page.relativePath}`;
    page.frontmatter.editAddress = `${repository}/edit/main/${source}`;
    page.frontmatter.head ??= [];
    page.frontmatter.head.push(
      ['link', { rel: 'canonical', href: address + path }],
      ['meta', { property: 'og:type', content: 'website' }],
      ['meta', { property: 'og:site_name', content: 'Recstead' }],
      ['meta', { property: 'og:title', content: title }],
      ['meta', { property: 'og:description', content: page.description || description }],
      ['meta', { property: 'og:url', content: address + path }],
      ['meta', { property: 'og:image', content: `${address}social.png` }],
      ['meta', { property: 'og:image:width', content: '1200' }],
      ['meta', { property: 'og:image:height', content: '630' }],
      ['meta', { property: 'og:image:alt', content: 'Recstead microphone recorder with an orange waveform and a record button' }],
      ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    );
  },
  async buildEnd({ outDir }) { await Promise.all([writeLlmsFiles({ outDir, site, address, description, sections: sections() }), writeRegistry(join(outDir, 'r'))]); },
});

/** Every page, in the order of the sidebar, with those that are not in it. */
const sections = () => sidebar.map(({ text: title = '', items: pages }) => {
  const directory = pages[0].link.split('/')[1];
  if (directories.includes(directory)) return { title, pages: [{ text: title, link: `/${directory}/index` }, ...pages] };
  return { title, pages: title === 'Guide' ? [{ text: 'Home', link: '/index' }, ...pages, { text: 'Demo', link: '/demo' }] : pages };
});

/** The components for shadcn's command line, which can also install them from this site. */
async function writeRegistry(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true });
  for (const [name, content] of Object.entries(await registryFiles(resolve(site, '..')))) {
    await writeFile(join(folder, `${name}.json`), JSON.stringify(content, null, 2));
  }
}
