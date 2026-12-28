import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

// The public documentation must match the package it describes: every value a consumer can meet is
// defined, every version names this package, and every TypeScript block compiles.

/** Languages whose blocks are compiled, and languages that are only displayed. Any other fence is a mistake. */
const COMPILED = ['ts', 'tsx'];
const DISPLAYED = ['sh', 'json', 'html', 'text', 'vue', 'yaml'];
const PRERELEASE = /-(?:alpha|beta|rc)\.\d+$/;
/** A version that names this package: in code, in a file or package name, in a tag, or any prerelease. */
const NAMED_VERSION = /(?:(?<=`v?|recstead[@-]|#v)\d+\.\d+\.\d+|(?<![\d.])\d+\.\d+\.\d+(?=-(?:alpha|beta|rc)\.))(?:-(?:alpha|beta|rc)\.\d+)?/g;

/** @typedef {{ name: string; property: string | null; members: string[] }} Union */
/** @typedef {{ language: string; line: number; code: string }} Block */

/** @param {string} path */
const readText = async path => (await readFile(path, 'utf8')).replaceAll('\r\n', '\n');
/** @param {string} text */
const literals = text => [...text.matchAll(/'([^']*)'/g)].map(match => match[1] ?? '');
/** @param {string} text */
const codeSpans = text => [...text.matchAll(/`([^`]+)`/g)].map(match => match[1] ?? '');
/** The bare words of a code span, so `'error'` and `fallback: 'error'` both name error. @param {string} span @returns {string[]} */
const words = span => span.match(/[\w-]+/g) ?? [];

/**
 * Every union of string literals in the shipped declarations. A property with one possible value is a tag, not a choice.
 * @param {string} declarations
 * @returns {Union[]}
 */
export function publicUnions(declarations) {
  // What Exclude<> takes away from a union is defined where that union is.
  const written = declarations.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/\bExclude<(\w+),[^>]*>/g, '$1');
  // A union can be made of the values that a property has in other types, as in Complete['reason'] | Partial['reason'].
  const source = written.replace(/\b(\w+)\['(\w+)'\]/g, (reference, /** @type {string} */ type, /** @type {string} */ property) =>
    new RegExp(`^export (?:type|interface) ${type}\\b(?:(?!^export )[\\s\\S])*?\\b${property}\\??:\\s*('[^']*'(?:\\s*\\|\\s*'[^']*')*);`, 'm').exec(written)?.[1] ?? reference);
  /** @type {Union[]} */
  const unions = [];
  let seen = 0;
  for (const [text, name = ''] of source.matchAll(/^export (?:type|interface) (\w+)[\s\S]*?(?=^export |(?![\s\S]))/gm)) {
    const alias = /^export type \w+ =((?:\s*\|?\s*'[^']*')+);/.exec(text);
    /** @type {Map<string | null, string[]>} */
    const found = new Map();
    if (alias) found.set(null, literals(alias[1] ?? ''));
    else for (const [, property = '', values = ''] of text.matchAll(/(\w+)\??:((?:\s*\|?\s*'[^']*')+)/g)) {
      found.set(property, [...found.get(property) ?? [], ...literals(values)]);
    }
    for (const [property, members] of found) {
      seen += members.length;
      if (members.length > 1) unions.push({ name, property, members });
    }
  }
  assert.equal(seen, (source.match(/(['"])[^'"]*\1/g) ?? []).length, 'A string literal in the declarations was not recognized as part of a public union.');
  assert(unions.length > 0, 'The declarations contain no public union.');
  return unions;
}

/**
 * The unions the reference does not define. A table defines a union when its first column lists exactly the
 * members. One line can define a property's values by naming the property and each value in its own code span.
 * @param {string} text
 * @param {Union[]} unions
 * @returns {string[]}
 */
export function undefinedUnions(text, unions) {
  const lines = text.split('\n');
  const tables = [...text.matchAll(/(?:^\|.*\n?)+/gm)].map(([table]) =>
    table.trim().split('\n').slice(2).flatMap(row => codeSpans(row.split(/(?<!\\)\|/)[1] ?? '').flatMap(words)));
  /** @type {string[]} */
  const problems = [];
  for (const { name, property, members } of unions) {
    const missing = (/** @type {string[]} */ column) => members.filter(member => !column.includes(member));
    const inLine = property !== null && lines.some(line => {
      const spans = codeSpans(line).map(words);
      // A span holding several members is the type itself, which defines nothing.
      const single = spans.filter(span => members.filter(member => span.includes(member)).length === 1).flat();
      return spans.flat().includes(property) && missing(single).length === 0;
    });
    if (inLine) continue;
    const closest = tables.reduce((best, column) => (missing(column).length < missing(best).length ? column : best), /** @type {string[]} */ ([]));
    const absent = missing(closest);
    const stale = absent.length === members.length ? [] : closest.filter(word => !members.includes(word));
    const label = property === null ? name : `${name}.${property}`;
    if (absent.length) problems.push(`${label} has no definition for: ${absent.join(', ')}`);
    if (stale.length) problems.push(`${label} does not have: ${stale.join(', ')}`);
  }
  return problems;
}

/**
 * Versions that do not name the current package.
 * @param {string} text
 * @param {string} version
 * @returns {string[]}
 */
export function wrongVersions(text, version) {
  return text.split('\n').flatMap((line, index) => {
    const wrong = [...line.matchAll(NAMED_VERSION)].map(([found]) => found).filter(found => found !== version);
    // The next tag is where prereleases are. A stable release is what a plain install gets.
    if (!PRERELEASE.test(version) && /\brecstead@next\b/.test(line)) wrong.push('recstead@next');
    return wrong.map(found => `line ${index + 1} names ${found}, expected ${found === 'recstead@next' ? 'recstead' : version}`);
  });
}

/**
 * The notes of one version. The manifest's version is always the first section, also before it is published.
 * @param {string} changelog
 * @param {string} version
 * @returns {string}
 */
export function changelogSection(changelog, version) {
  const [, heading, body = ''] = /^## (.+)\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(changelog) ?? [];
  assert.equal(heading, version, `The first changelog section is ${heading}, but package.json has ${version}.`);
  assert(body.trim(), `The changelog section for ${version} is empty.`);
  // GitHub shows the notes on the page of the release, where an address inside the repository leads nowhere.
  const relative = /\]\((?!https:\/\/)([^)]*)\)/.exec(body)?.[1];
  assert.equal(relative, undefined, `The changelog section for ${version} links to ${relative}. The release notes need the whole address.`);
  return body.trim();
}

/**
 * The fenced blocks of a Markdown file, with the line their code starts on.
 * @param {string} text
 * @returns {Block[]}
 */
export function codeBlocks(text) {
  /** @type {Block[]} */
  const blocks = [];
  /** @type {{ fence: string; indent: number; language: string; line: number; code: string[] } | null} */
  let open = null;
  for (const [index, line] of text.split('\n').entries()) {
    const [, indent = '', fence = '', info = ''] = /^(\s*)(`{3,}|~{3,})\s*(\S*)/.exec(line) ?? [];
    if (!open) {
      if (!fence) continue;
      assert(COMPILED.includes(info) || DISPLAYED.includes(info), `Line ${index + 1}: code block language "${info}" is not one of ${[...COMPILED, ...DISPLAYED].join(', ')}.`);
      open = { fence, indent: indent.length, language: info, line: index + 2, code: [] };
    } else if (fence.startsWith(open.fence) && !info) {
      blocks.push({ language: open.language, line: open.line, code: open.code.join('\n') });
      open = null;
    } else open.code.push(line.slice(Math.min(open.indent, line.length - line.trimStart().length)));
  }
  assert(!open, `The code block at line ${open?.line} is not closed.`);
  return blocks;
}

/**
 * Check the documentation in `root` against the package installed in `project`.
 * @param {{ root: string; project: string; version: string }} options
 */
export async function checkDocs({ root, project, version }) {
  /** @param {string} folder */
  const markdownIn = async folder => (await readdir(join(root, folder))).filter(name => name.endsWith('.md')).map(name => `${folder}/${name}`);
  const siteFolders = (await readdir(join(root, 'site'), { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && !/^(?:\.|node_modules$)/.test(entry.name)).map(({ name }) => `site/${name}`);
  const files = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'examples/README.md', 'skills/recstead/SKILL.md',
    ...(await Promise.all(['docs', 'site', ...siteFolders].map(markdownIn))).flat()];
  /** @type {string[]} */
  const problems = [];
  const unions = publicUnions(await readText(join(project, 'node_modules/recstead/dist/core/types.d.ts')));
  problems.push(...undefinedUnions(await readText(join(root, 'docs/api.md')), unions).map(problem => `docs/api.md: ${problem}`));
  changelogSection(await readText(join(root, 'CHANGELOG.md')), version);
  /** @type {{ version: string; packages: Record<string, { version?: string }> }} */
  const lock = JSON.parse(await readText(join(root, 'package-lock.json')));
  for (const locked of [lock.version, lock.packages['']?.version]) {
    if (locked !== version) problems.push(`package-lock.json: has version ${locked}, expected ${version}`);
  }

  // A block that imports Recstead stands alone, as a reader would copy it. Any other block is a fragment
  // of an application, and compiles against the names the surrounding text introduces.
  const sources = join(project, 'docs-blocks');
  const packages = ['application.d.ts', 'packages.d.ts'];
  /** @type {Record<'standalone' | 'fragments' | 'tests', string[]>} */
  const compiled = { standalone: [...packages], fragments: [...packages, 'context.d.ts'], tests: ['tests.d.ts'] };
  for (const file of files) {
    const text = await readText(join(root, file));
    problems.push(...wrongVersions(text, version).map(problem => `${file}: ${problem}`));
    for (const { language, line, code } of codeBlocks(text)) {
      if (!COMPILED.includes(language)) continue;
      const standalone = /\bfrom 'recstead(?:\/\w+)?'/.test(code);
      // The files of one page import each other, so they lie where their first line says. Those of the page about testing
      // find a test runner there.
      const place = /^\/\/ ((?:(?:playwright|vitest)\.config|(?:src|e2e|app)\/\S+)\.tsx?)$/.exec(code.split('\n')[0] ?? '')?.[1];
      const path = place ? `${file}.files/${place}` : `${file}.${line}.${language}`;
      await mkdir(dirname(join(sources, path)), { recursive: true });
      // Blank lines put the code on its own line number, so a compiler error points into the document.
      await writeFile(join(sources, path), '\n'.repeat(line - 1) + code + (standalone ? '\n' : '\nexport {};\n'));
      compiled[place && !place.startsWith('app/') ? 'tests' : standalone ? 'standalone' : 'fragments'].push(path);
    }
  }
  assert.equal(problems.length, 0, `The documentation does not match the package:\n${problems.join('\n')}`);
  const blocks = compiled.standalone.length + compiled.fragments.length + compiled.tests.length - 2 * packages.length - 2;
  assert(compiled.standalone.length > packages.length && compiled.fragments.length > packages.length + 1, 'No TypeScript block was found in the documentation.');

  await cp(join(root, 'tests/fixtures/docs'), sources, { recursive: true });
  // The components, where shadcn puts them. They must compile against this package too.
  await cp(join(root, 'registry'), join(sources, 'registry'), { recursive: true });
  /** @type {{ items: import('./registry.mjs').RegistryItem[] }} */
  const { items } = JSON.parse(await readText(join(root, 'registry.json')));
  const folders = { 'registry:component': 'components', 'registry:hook': 'hooks', 'registry:lib': 'lib' };
  const paths = Object.fromEntries(items.flatMap(item => item.files).filter(file => file.type in folders)
    .map(({ path, type }) => [`@/${folders[/** @type {keyof typeof folders} */ (type)]}/${path.replace(/^registry\/|\.tsx?$/g, '')}`, [`./${path}`]]));
  for (const [name, files] of Object.entries(compiled)) {
    const config = join(sources, `tsconfig.${name}.json`);
    // Playwright's own types are here, and need those of Node.js.
    const real = name === 'tests' && { types: ['node'], typeRoots: [join(root, 'node_modules/@types')], skipLibCheck: true, paths: { '@playwright/test': [join(root, 'node_modules/@playwright/test/index.d.ts')] } };
    await writeFile(config, JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', jsx: 'react-jsx',
      lib: ['ES2022', 'DOM', 'DOM.Iterable'], types: [], strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, noEmit: true, skipLibCheck: false, paths, ...real }, files }));
    execFileSync(process.execPath, [join(root, 'node_modules/typescript-7/bin/tsc'), '-p', config], { cwd: sources, stdio: 'inherit' });
  }
  return { files: files.length, unions: unions.length, blocks };
}
