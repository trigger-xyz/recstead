import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/** @typedef {{ text: string; link: string }} Page */

/** Change a page outside its code blocks. @param {string} page @param {(text: string) => string} change */
const inText = (page, change) => page.split(/(^```.*\n[\s\S]*?^```$)/m).map((part, index) => (index % 2 ? part : change(part))).join('');

/** The words, links and code of a page, without what only the site can show. @param {string} page */
const plain = page => `${inText(page, text => text
  .replace(/<h1>(.*?)<\/h1>/, (_, /** @type {string} */ heading) => `# ${heading.replace(/<[^>]+>/g, '')}`)
  .replace(/<a [^>]*href="([^"]+)"[^>]*>([^<]+?) *<.*<\/a>/g, '[$2]($1.md)')
  .replace('<InstallCommand />', 'Install it with `npm install recstead`.')
  .replace(/^<(?!!).*>$/gm, '')
  .replace(/^::: ?[\w-]* ?(.*)$/gm, (_, /** @type {string} */ title) => title && `**${title}**`)
  .replace(/\n{3,}/g, '\n\n')).trim()}\n`;

/**
 * The pages as Markdown for language models: llms.txt lists them, llms-full.txt and one .md file per page hold them.
 * @param {{ outDir: string; site: string; address: string; description: string; sections: { title: string; pages: Page[] }[] }} options
 */
export async function writeLlmsFiles({ outDir, site, address, description, sections }) {
  const index = [`# Recstead\n\n> ${description}\n`];
  /** @type {string[]} */
  const full = [];
  for (const { title, pages } of sections) {
    index.push(`## ${title}\n`);
    for (const { link } of pages) {
      const source = await readFile(join(site, `${link}.md`), 'utf8');
      const [, frontmatter = '', body = ''] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source) ?? [];
      const field = (/** @type {string} */ name) => new RegExp(`^${name}: (.+)$`, 'm').exec(frontmatter)?.[1];
      const page = plain(await expandIncludes(body, dirname(join(site, link))));
      index.push(`- [${field('title')}](${address}${link.slice(1)}.md): ${field('description') ?? description}`);
      await writeFile(join(outDir, `${link}.md`), page);
      // All pages in one file: there a link has to say on which page it was.
      const from = address + link.slice(1).replace(/(^|\/)index$/, '$1');
      full.push(inText(page, text => text.replace(/\]\((?!\w+:)([^)\s]+)\)/g, (_, /** @type {string} */ to) => `](${new URL(to, from)})`)));
    }
    index.push('');
  }
  await writeFile(join(outDir, 'llms.txt'), index.join('\n'));
  await writeFile(join(outDir, 'llms-full.txt'), full.join('\n\n'));
}

/** Resolve VitePress's include comments, with an optional region, as the site itself shows them. @param {string} text @param {string} from */
async function expandIncludes(text, from) {
  let result = '';
  let last = 0;
  for (const match of text.matchAll(/<!--@include: ([^#\s]+)(?:#(\w+))?\s*-->/g)) {
    const [comment, path = '', name] = match;
    let included = await readFile(resolve(from, path), 'utf8');
    if (name) {
      const region = new RegExp(`<!-- #region ${name} -->\\n([\\s\\S]*?)<!-- #endregion ${name} -->`).exec(included)?.[1];
      if (region === undefined) throw new Error(`${path} has no region ${name}.`);
      included = region;
    }
    result += text.slice(last, match.index) + included.trim();
    last = match.index + comment.length;
  }
  return result + text.slice(last);
}
