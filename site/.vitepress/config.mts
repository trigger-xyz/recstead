import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type DefaultTheme } from 'vitepress';
import { registryFiles } from '../../scripts/lib/registry.mjs';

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
      // On a small screen a table scrolls on its own. Its columns tell people who cannot see it which one they have reached.
      md.renderer.rules.table_open = (tokens, index) => {
        const columns = tokens.slice(index, tokens.findIndex(({ type }, at) => at > index && type === 'thead_close'))
          .map(({ children }) => (children ?? []).filter(({ type }) => type === 'text' || type === 'code_inline').map(({ content }) => content).join('')).filter(Boolean);
        return `<div class="table-scroll" tabindex="0" role="region" aria-label="${md.utils.escapeHtml(`Table: ${columns.join(', ')}`)}"><table>\n`;
      };
      md.renderer.rules.table_close = () => '</table></div>\n';
    },
  },
  sitemap: { hostname: address },
  head: [
    ['meta', { 'http-equiv': 'Content-Security-Policy', content: "default-src 'self'; connect-src 'self' blob:; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'" }],
    ['link', { rel: 'preload', as: 'font', type: 'font/woff2', href: `${base}fonts/inter.woff2`, crossorigin: '' }],
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}icon.svg` }]],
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
    search: { provider: 'local', options: { disableQueryPersistence: true } },
    socialLinks: [{ icon: 'github', link: repository }],
    // This function is sent to the browser as text, so it can only read the page. transformPageData sets the address.
    editLink: { pattern: ({ frontmatter }) => frontmatter.editAddress, text: 'Edit this page on GitHub' },
  },
  vite: {
    // The bundler drops the package's 'use client' directive, which has no meaning on this site.
    build: { rolldownOptions: { checks: { moduleLevelDirective: false } } },
    resolve: { alias: [
      { find: /^recstead\/(\w+)$/, replacement: resolve(site, '../dist/$1.js') },
      { find: 'recstead', replacement: resolve(site, '../dist/index.js') },
    ] },
    server: { fs: { allow: [resolve(site, '..')] } },
  },
  transformHtml(html, id) {
    // The fallback page normally has an empty body until the router runs.
    if (basename(id) === '404.html') return html.replace('</body>',
      `<noscript><main class="missing"><h1>Page not found.</h1><a href="${base}">Back to Recstead</a></main></noscript></body>`);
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
  async buildEnd({ outDir }) { await Promise.all([writeLlmsFiles(outDir), writeRegistry(join(outDir, 'r'))]); },
});

/** The pages as Markdown for language models: llms.txt lists them, llms-full.txt and one .md file per page hold them. */
async function writeLlmsFiles(outDir: string): Promise<void> {
  const index = [`# Recstead\n\n> ${description}\n`];
  const full: string[] = [];
  for (const { text: section, items } of sidebar) {
    index.push(`## ${section}\n`);
    const directory = items[0].link.split('/')[1];
    const pages = [...items];
    if (directories.includes(directory)) pages.unshift({ text: section ?? directory, link: `/${directory}/index` });
    if (section === 'Guide') pages.push({ text: 'Demo', link: '/demo' });
    for (const { link } of pages) {
      const source = await readFile(join(site, `${link}.md`), 'utf8');
      const [, frontmatter = '', body = ''] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source) ?? [];
      const field = (name: string) => new RegExp(`^${name}: (.+)$`, 'm').exec(frontmatter)?.[1];
      // The site's own components are nothing to read.
      const markdown = `${(await expandIncludes(body, dirname(join(site, link)))).replace(/^<(?:Component|Record|Browser|Vue)\w+(?: .*)?\/>\n\n/gm, '').trim()}\n`;
      index.push(`- [${field('title')}](${address}${link.slice(1)}.md): ${field('description')}`);
      full.push(markdown);
      await writeFile(join(outDir, `${link}.md`), markdown);
    }
    index.push('');
  }
  await writeFile(join(outDir, 'llms.txt'), index.join('\n'));
  await writeFile(join(outDir, 'llms-full.txt'), full.join('\n\n'));
}

/** The components for shadcn's command line, which can also install them from this site. */
async function writeRegistry(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true });
  for (const [name, content] of Object.entries(await registryFiles(resolve(site, '..')))) {
    await writeFile(join(folder, `${name}.json`), JSON.stringify(content, null, 2));
  }
}

/** Resolve VitePress's include comments, with an optional region, as the site itself shows them. */
async function expandIncludes(text: string, from: string): Promise<string> {
  let result = '';
  let last = 0;
  for (const match of text.matchAll(/<!--@include: ([^#\s]+)(?:#(\w+))?\s*-->/g)) {
    let included = await readFile(resolve(from, match[1]), 'utf8');
    if (match[2]) {
      const region = new RegExp(`<!-- #region ${match[2]} -->\\n([\\s\\S]*?)<!-- #endregion ${match[2]} -->`).exec(included);
      if (!region) throw new Error(`${match[1]} has no region ${match[2]}.`);
      included = region[1];
    }
    result += text.slice(last, match.index) + included.trim();
    last = match.index + match[0].length;
  }
  return result + text.slice(last);
}
