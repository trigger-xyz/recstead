import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { build } from 'vite';
import { createHash } from 'node:crypto';
import { checkDocs } from './lib/docs.mjs';
import { packedPackage, runNpm } from './lib/npm.mjs';
// Usage: check-package.mjs [--tarball=path]. Without a path it packs this checkout first.
const [tarballArg, ...extra] = process.argv.slice(2);
assert(!extra.length && (!tarballArg || tarballArg.startsWith('--tarball=')), 'The only argument is --tarball=path.');
const existing = tarballArg ? resolve(tarballArg.slice('--tarball='.length)) : null;
const root = process.cwd();
await mkdir('.artifacts', { recursive: true });
// A failed run must not leave an earlier passing record behind.
await rm('.artifacts/package-check.json', { force: true });
const packed = /** @type {{ name: string; version: string; filename: string; integrity: string; files: { path: string }[] }} */ (
  packedPackage(runNpm(existing ? ['pack', existing, '--json', '--dry-run'] : ['pack', '--json', '--ignore-scripts', '--pack-destination', '.artifacts'])));
assert.equal(packed.name, 'recstead');
assert.equal(typeof packed.version, 'string');
assert.equal(packed.filename, `${packed.name}-${packed.version}.tgz`);
assert(Array.isArray(packed.files) && packed.files.every(file => typeof file.path === 'string'));
assert.equal(typeof packed.integrity, 'string');
const code = packed.files.map(file => file.path).filter(path => /^dist\/.*\.(?:js|json)$/.test(path)).sort();
assert.deepEqual(code, ['dist/cjs/index.js', 'dist/cjs/package.json', 'dist/cjs/react.js', 'dist/cjs/wav.js', 'dist/cjs/webm.js',
  'dist/index.js', 'dist/react.js', 'dist/wav.js', 'dist/webm.js'], 'dist holds other files than the build writes');
for (const file of packed.files) {
  assert(/^(?:dist\/|(?:core|react|wav|webm)\/package\.json$|docs\/[a-z-]+\.md$|README\.md$|CHANGELOG\.md$|CONTRIBUTING\.md$|LICENSE$|package\.json$)/.test(file.path), `Unexpected published file: ${file.path}`);
}
// The canonical path: Windows reports its temporary directory under an 8.3 short name, and Vite
// resolves its root to the long one, which would put the example pages outside that root.
const temp = await realpath(await mkdtemp(join(tmpdir(), 'recstead-package-')));
/** @type {Record<string, unknown> | undefined} */
let record;
try {
  // Check a private copy, so the hash recorded below is the hash of the bytes that were installed
  // even if another command packs again in the meantime.
  const tarball = join(temp, packed.filename);
  await cp(existing ?? resolve('.artifacts', packed.filename), tarball);
  const tarballSha256 = createHash('sha256').update(await readFile(tarball)).digest('hex');
  await writeFile(join(temp, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  runNpm(['install', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund', tarball], { cwd: temp, stdio: 'pipe' });
  await cp('tests/fixtures/core/check.mjs', join(temp, 'core-check.mjs'));
  execFileSync(process.execPath, ['core-check.mjs'], { cwd: temp, stdio: 'inherit' });
  const nodeModules = join(temp, 'node_modules');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  for (const name of ['react', 'react-dom', 'scheduler', 'csstype']) await symlink(join(root, 'node_modules', name), join(nodeModules, name), linkType);
  await mkdir(join(nodeModules, '@types'), { recursive: true });
  for (const name of ['react','react-dom']) await symlink(join(root,'node_modules','@types',name),join(nodeModules,'@types',name),linkType);
  await cp(join(root, 'examples'), join(temp, 'examples'), { recursive: true, filter: path => !path.endsWith('vite.config.mjs') });
  await writeFile(join(temp, 'consumer.ts'), `import { createRecorder, getCapabilities, type RecorderOptions } from 'recstead';
import { createRecorder as explicit } from 'recstead/core';
import { useRecorder, useRecorderSession, useRecordingUrl } from 'recstead/react';
import { fixWebmDuration } from 'recstead/webm';
import { toSamples, toWav } from 'recstead/wav';
const options: RecorderOptions = { source: { kind: 'microphone' }, maxBytes: 1024 };
const recorder = createRecorder(options);
void [getCapabilities, explicit, useRecorder, useRecorderSession, useRecordingUrl, recorder, fixWebmDuration, toSamples, toWav];\n`);
  await writeFile(join(temp, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', jsx: 'react-jsx', lib: ['ES2022', 'DOM', 'DOM.Iterable'], strict: true, noEmit: true, allowJs: true, skipLibCheck: false }, include: ['consumer.ts','examples/**/*.ts','examples/**/*.tsx'] }));
  execFileSync(process.execPath, [join(root, 'node_modules/typescript-7/bin/tsc'), '-p', join(temp, 'tsconfig.json')], { stdio: 'inherit' });
  await build({ configFile: false, root: join(temp, 'examples'), logLevel: 'warn', build: { outDir: join(temp, 'built-examples'), emptyOutDir: true, rolldownOptions: { input: { vanilla: join(temp,'examples/vanilla/index.html'), react: join(temp,'examples/react/index.html'), synthetic: join(temp,'examples/synthetic/index.html') } } } });
  // Every relative Markdown link in the delivered documentation must resolve.
  const packageRoot = join(nodeModules, 'recstead');
  for (const file of packed.files.filter(file => file.path.endsWith('.md'))) {
    const text = await readFile(join(packageRoot, file.path), 'utf8');
    for (const match of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      const target = match[1];
      if (!target || /^(?:[a-z]+:|#)/i.test(target)) continue;
      const path = resolve(packageRoot, file.path, '..', target.split('#')[0]);
      await readFile(path);
    }
  }
  const docs = await checkDocs({ root, project: temp, version: packed.version });
  const entry = (/** @type {string} */ name) => readFile(join(packageRoot, 'dist', name), 'utf8');
  for (const { react, core } of [{ react: 'react.js', core: 'from "./index.js"' }, { react: 'cjs/react.js', core: 'require("./index.js")' }]) {
    const text = await entry(react);
    assert(/^(?:"use strict";\s*)?"use client";/.test(text), `${react} must retain the use client directive`);
    assert(text.includes(core) && !text.includes('getUserMedia'), `${react} must load the core instead of bundling a copy`);
  }
  // The folders for tools that do not read "exports" lead to the same files.
  /** @type {{ exports: Record<string, { require: { default: string }; types: string; default: string }> }} */
  const installed = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
  const paths = Object.keys(installed.exports).filter(path => /^\.\/\w+$/.test(path));
  assert.deepEqual(paths, ['./core', './react', './webm', './wav']);
  for (const path of paths) {
    const target = installed.exports[path];
    /** @type {{ main: string; module: string; types: string }} */
    const folder = JSON.parse(await readFile(join(packageRoot, path, 'package.json'), 'utf8'));
    const found = [folder.main, folder.module, folder.types].map(file => join(packageRoot, path, file));
    assert.deepEqual(found, [target?.require.default, target?.default, target?.types].map(file => join(packageRoot, file ?? '')), `${path} leads elsewhere without "exports"`);
    for (const file of found) await readFile(file);
  }
  // An application that imports only these must not load the recorder with them.
  for (const name of ['webm.js', 'wav.js', 'cjs/webm.js', 'cjs/wav.js']) assert(!(await entry(name)).includes('getUserMedia'), `${name} must not contain the recorder`);
  for (const name of ['index.js.map', 'react.js.map', 'webm.js.map', 'wav.js.map']) {
    /** @type {{ sources: string[] }} */
    const map = JSON.parse(await readFile(join(nodeModules,'recstead/dist',name),'utf8'));
    assert(map.sources.every(source => !source.startsWith('/') && !source.includes('.private')), 'Source maps must use public relative source paths');
  }
  record = { version: packed.version, filename: packed.filename, integrity: packed.integrity, tarballSha256, files: packed.files.map(file=>file.path), coreWithoutReact: true, browserGlobalsForbiddenOnImportAndConstruction: true, typesAndExampleSources: true, installedTarballExampleBuilds: ['vanilla','react','synthetic'], reactClientDirective: true, reactSharesCore: true, commonJsRequire: true, docsMatchPackage: true, docs };
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
// Written last, so a run that fails anywhere, including in its cleanup, leaves no record.
assert(record);
await writeFile('.artifacts/package-check.json', JSON.stringify(record, null, 2)+'\n');
console.log(`${existing ? 'Read' : 'Packed'} ${packed.filename}: ${packed.files.length} allowed files; isolated core, types, documentation and sample apps passed.`);
