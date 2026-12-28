import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, mkdir, readFile, realpath, symlink, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { EXISTING, TYPESCRIPT } from '../scripts/lib/consumers.mjs';
import { changelogSection, codeBlocks, publicUnions, undefinedUnions, wrongVersions } from '../scripts/lib/docs.mjs';
import { packedPackage } from '../scripts/lib/npm.mjs';

const privacyScript = resolve('scripts/check-privacy.mjs');
const releaseScript = resolve('scripts/prepare-release.mjs');

/**
 * A scratch repository that ignores the machine's Git configuration and any Git command this
 * test may be running under, such as a hook with its own index.
 * @param {import('node:test').TestContext} t
 */
async function repository(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'recstead-privacy-'));
  const home = await mkdtemp(join(tmpdir(), 'recstead-git-'));
  t.after(() => Promise.all([cwd, home].map(path => rm(path, { recursive: true, force: true }))));
  await writeFile(join(home, 'config'), '');
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
    GIT_CONFIG_GLOBAL: join(home, 'config'), GIT_CONFIG_NOSYSTEM: '1' };
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, env });
  git('init', '--quiet');
  await writeFile(join(cwd, '.gitignore'), '.private/\n');
  git('add', '.gitignore');
  return { cwd, git, check: () => spawnSync(process.execPath, [privacyScript], { cwd, env, encoding: 'utf8' }) };
}

test('privacy check accepts ignored local records but rejects private files in the index', async t => {
  const { cwd, git, check } = await repository(t);
  await mkdir(join(cwd, '.private'));
  await writeFile(join(cwd, '.private/README.md'), 'Private fixture record\n');
  await writeFile(join(cwd, 'README.md'), 'Public fixture\n');
  git('add', 'README.md');
  const good = check();
  assert.equal(good.status, 0, good.stderr);
  // A starter shows which settings it needs. The settings themselves stay out.
  await mkdir(join(cwd, 'starter'));
  const example = join(cwd, 'starter/.env.example');
  await writeFile(example, `# A key: https://example.com/?a=b\r\nKEY=\r\n\r\n  # Another.\nexport OTHER=\nQUOTED=""\nEMPTY = '' # one\nNOTED= # two\n`);
  assert.equal(check().status, 0, check().stderr);
  for (const line of ['PASSWORD = secret', 'export PASSWORD=secret', 'PASSWORD="secret"', 'PASSWORD= "a', 'PASSWORD: secret', 'secret', '""secret']) {
    await writeFile(example, `KEY=\n${line}\n`);
    assert.match(check().stderr, /A setting has a value in worktree: starter\/\.env\.example/, line);
  }
  // A clean file does not hide what is already on its way into a commit.
  git('add', 'starter/.env.example');
  await writeFile(example, 'KEY=\n');
  assert.match(check().stderr, /A setting has a value in Git index: starter\/\.env\.example/);
  git('rm', '--cached', '--force', '--quiet', 'starter/.env.example');
  await writeFile(join(cwd, 'starter/.env.local'), 'KEY=1\n');
  assert.match(check().stderr, /Private or generated material .*\.env\.local/);
  await rm(join(cwd, 'starter/.env.local'));
  git('add', '-f', '.private/README.md');
  const bad = check();
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Private or generated material/);
});

test('redacting the worktree does not conceal a credential already staged for Git', async t => {
  const { cwd, git, check } = await repository(t);
  const sentinel = 'npm_' + 'x'.repeat(36);
  await writeFile(join(cwd, 'README.md'), sentinel);
  git('add', 'README.md');
  await writeFile(join(cwd, 'README.md'), 'The worktree is clean now.');
  const result = check();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /credential in Git index/);
  assert(!result.stderr.includes(sentinel), 'Credential contents must not appear in diagnostics');
});

test('home directories and private keys are refused in the worktree and in the index', async t => {
  const { cwd, git, check } = await repository(t);
  // Assembled here so that this file does not contain what the check looks for.
  const cases = {
    'macOS home': ['/', 'Users/alice/project/notes.txt'], 'Linux home': ['/', 'home/alice/project/notes.txt'],
    'Windows home': ['C:', '\\Users\\alice\\project'], 'Windows home in JSON': ['"C:', '\\\\Users\\\\alice\\\\project"'],
    'private key': ['-----BEGIN ', 'PRIVATE KEY-----'], 'encrypted private key': ['-----BEGIN ', 'ENCRYPTED PRIVATE KEY-----'],
    'OpenSSH private key': ['-----BEGIN ', 'OPENSSH PRIVATE KEY-----'],
  };
  for (const [name, parts] of Object.entries(cases)) {
    const sentinel = parts.join('');
    await writeFile(join(cwd, 'notes.txt'), `Before\n${sentinel}\nAfter\n`);
    const untracked = check();
    assert.notEqual(untracked.status, 0, name);
    assert.match(untracked.stderr, /in worktree: notes\.txt/, name);
    git('add', 'notes.txt');
    await writeFile(join(cwd, 'notes.txt'), 'Clean now\n');
    const staged = check();
    assert.notEqual(staged.status, 0, name);
    assert.match(staged.stderr, /in Git index: notes\.txt/, name);
    assert(!untracked.stderr.includes(sentinel) && !staged.stderr.includes(sentinel), `${name} must not appear in diagnostics`);
    git('rm', '--cached', '--quiet', '-f', 'notes.txt');
    await rm(join(cwd, 'notes.txt'));
    assert.equal(check().status, 0, name);
  }
});

test('a tracked file larger than one mebibyte does not break the privacy check', async t => {
  const { cwd, git, check } = await repository(t);
  await writeFile(join(cwd, 'large.txt'), 'a'.repeat(2 * 1024 * 1024));
  git('add', 'large.txt');
  const result = check();
  assert.equal(result.status, 0, result.stderr);
});

test('release preparation binds engine and consumer evidence to one tarball and rejects anything stale', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'recstead-release-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.artifacts/container'), { recursive: true });
  const version = '1.0.0-beta.0';
  const filename = `recstead-${version}.tgz`;
  const bytes = Buffer.from('Test artifact bytes; no registry operation');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const report = join(cwd, '.artifacts/release-candidate.json');
  const write = (/** @type {string} */ name, /** @type {unknown} */ value) => writeFile(join(cwd, name), JSON.stringify(value));
  const run = () => spawnSync(process.execPath, [releaseScript], { cwd, encoding: 'utf8' });
  const prepared = () => { const result = run(); assert.equal(result.status, 0, result.stderr); assert(existsSync(report)); };
  /** A refusal is a normal non-zero exit with its own diagnostic, and it leaves no report naming a publish command. */
  const refused = (/** @type {RegExp} */ diagnostic) => {
    const result = run();
    assert.equal(result.signal, null);
    assert.notEqual(result.status, 0, `Prepared despite ${diagnostic}`);
    assert.match(result.stderr, diagnostic);
    assert.equal(existsSync(report), false, `A report survived ${diagnostic}`);
  };
  // The records have the shape their producers write.
  const manifest = { name: 'recstead', version, publishConfig: { access: 'public', tag: 'next', registry: 'https://registry.npmjs.org/' } };
  const packageCheck = { version, filename, tarballSha256: hash, integrity: 'fixture', files: ['package.json'], coreWithoutReact: true,
    browserGlobalsForbiddenOnImportAndConstruction: true, typesAndExampleSources: true, installedTarballExampleBuilds: ['vanilla', 'react', 'synthetic'],
    reactClientDirective: true, reactSharesCore: true, commonJsRequire: true, docsMatchPackage: true };
  const consumers = { version, tarballSha256: hash,
    typeChecks: [...TYPESCRIPT], existing: EXISTING.map(project => ({ ...project, recorded: true })),
    next: { productionBuild: true, serverRendered: true, hydrationErrors: 0, recordedThroughHooks: true, routeChangeReleasedCapture: true, readmeExampleRecorded: true } };
  const workflows = ['engine identity', 'messages record native audio', 'a finished recording shows its real length'];
  const engine = (/** @type {boolean} */ nativeRecorder) => ({ version: '1', nativeRecorder, mimeType: nativeRecorder ? 'audio/webm' : null,
    resources: nativeRecorder ? { sessionsPerApp: 12 } : null, passed: nativeRecorder ? workflows : ['engine identity'], failed: [], skipped: [] });
  const evidence = (/** @type {string} */ platform, /** @type {Record<string, unknown>} */ engines) => ({ version, tarballSha256: hash, exitCode: 0, publicImportsWithoutAliases: true, playwrightArguments: [], host: { platform }, engines });
  const host = evidence('darwin', { chromium: engine(true), chrome: engine(true), webkit: engine(true) });
  const container = evidence('linux', { chromium: engine(true), firefox: engine(true), webkit: engine(false) });
  const records = { 'package.json': manifest, '.artifacts/package-check.json': packageCheck, '.artifacts/consumer-check.json': consumers,
    '.artifacts/workflow-candidate.json': host, '.artifacts/container/workflow-candidate.json': container };
  /** Replace one record, expect the refusal, and put the good record back. */
  const refusedWith = async (/** @type {keyof typeof records} */ name, /** @type {unknown} */ value, /** @type {RegExp} */ diagnostic) => {
    await write(name, value); refused(diagnostic); await write(name, records[name]);
  };
  await writeFile(join(cwd, '.artifacts', filename), bytes);
  for (const [name, value] of Object.entries(records)) if (!name.includes('container')) await write(name, value);
  // The host alone has no Firefox result, so the release is not prepared.
  refused(/firefox has no passing native-recording result/);
  await write('.artifacts/container/workflow-candidate.json', container);
  prepared();
  const prepare = JSON.parse(await readFile(report, 'utf8'));
  assert.equal(prepare.sha256, hash);
  assert.equal(prepare.published, false);
  assert.match(prepare.publishCommand, /--tag next --registry=https:\/\/registry.npmjs.org\//);
  // WebKit on Linux has no MediaRecorder, so only the macOS run counts for it.
  assert.deepEqual(prepare.engines.webkit.map((/** @type {{ platform: string }} */ entry) => entry.platform), ['darwin']);
  assert.deepEqual(prepare.engines.chromium.map((/** @type {{ platform: string }} */ entry) => entry.platform), ['darwin', 'linux']);

  const linux = '.artifacts/container/workflow-candidate.json';
  const firefox = (/** @type {Record<string, unknown>} */ change) => ({ ...container, engines: { ...container.engines, firefox: { ...engine(true), ...change } } });
  await refusedWith(linux, { ...container, tarballSha256: 'stale' }, /Browser workflows checked a different tarball/);
  await refusedWith(linux, { ...container, exitCode: 1 }, /Browser workflow checks did not pass/);
  await refusedWith(linux, firefox({ failed: ['notes survive reload'] }), /firefox has failing workflows in .*: notes survive reload/);
  // An engine that only reported its identity, as a focused run would, has not recorded anything.
  await refusedWith(linux, firefox({ passed: ['engine identity'], mimeType: null, resources: null }), /firefox passed without recording/);
  await refusedWith(linux, firefox({ resources: null }), /firefox passed without recording/);
  await refusedWith(linux, firefox({ passed: 3 }), /firefox has a malformed result/);
  // Skips are limited to the documented ones, so a workflow cannot quietly stop running.
  await refusedWith(linux, firefox({ skipped: ['a finished recording shows its real length'] }), /firefox skipped workflows it must run/);
  // One that never started is in no list of its own engine. It is missed because the other engines ran it.
  await refusedWith(linux, firefox({ passed: workflows.slice(0, 2) }), /firefox did not run every workflow in .*: a finished recording shows its real length/);
  // Even when the only engine that ran it cannot record.
  await refusedWith(linux, { ...container, engines: { ...container.engines, webkit: { ...engine(false), passed: ['engine identity', 'responsive layouts'] } } },
    /chromium did not run every workflow in .*: responsive layouts/);
  await refusedWith(linux, firefox({ version: null }), /firefox has a malformed result/);
  await refusedWith(linux, { ...container, host: {} }, /did not record their platform/);
  // A run that selected tests is not evidence for the whole suite; choosing engines is fine, if the results agree with the choice.
  const hostRecord = '.artifacts/workflow-candidate.json';
  await refusedWith(hostRecord, evidence('darwin', { chromium: engine(true), webkit: engine(true) }), /chrome has no passing native-recording result/);
  await refusedWith(hostRecord, { ...host, playwrightArguments: ['--project=chromium', '-g', 'engine identity'] }, /ran with extra Playwright arguments \(-g engine identity\)/);
  await refusedWith(linux, { ...container, playwrightArguments: ['--project=chromium'] }, /firefox has a result but was not among the engines chosen/);
  await write(hostRecord, { ...host, playwrightArguments: ['--project=chromium', '--project=chrome', '--project=webkit'] });
  prepared();
  await write(hostRecord, host);
  // The package and consumer records must say what was checked, not only which tarball.
  const consumerRecord = '.artifacts/consumer-check.json';
  await refusedWith(consumerRecord, { ...consumers, existing: consumers.existing.slice(1) }, /Consumer fixtures did not record in every existing project/);
  await refusedWith(consumerRecord, { ...consumers, existing: consumers.existing.map(project => ({ ...project, recorded: false })) }, /Consumer fixtures did not record in every existing project/);
  await refusedWith(consumerRecord, { ...consumers, typeChecks: consumers.typeChecks.map(() => null) }, /did not record every TypeScript check/);
  await refusedWith(consumerRecord, { ...consumers, tarballSha256: 'stale' }, /Consumer fixtures checked a different tarball/);
  await refusedWith(consumerRecord, { version, tarballSha256: hash }, /did not record every TypeScript check/);
  await refusedWith(consumerRecord, { ...consumers, next: { ...consumers.next, productionBuild: false } }, /Next\.js consumer did not record productionBuild/);
  await refusedWith(consumerRecord, { ...consumers, next: { ...consumers.next, hydrationErrors: 1 } }, /recorded hydration errors/);
  await refusedWith('.artifacts/package-check.json', { ...packageCheck, reactSharesCore: undefined }, /package check did not record reactSharesCore/);
  // Every version is published as next first; the release moves latest once the published bytes are checked.
  await refusedWith('package.json', { ...manifest, publishConfig: { ...manifest.publishConfig, tag: 'latest' } }, /publishConfig.tag must be next/);
  prepared();
  await writeFile(join(cwd, '.artifacts', filename), 'Changed after validation');
  refused(/tarball changed after its consumer checks/);
});

test('the packed package is read from both npm output formats', () => {
  const entry = { name: 'recstead', filename: 'recstead.tgz' };
  assert.deepEqual(packedPackage(JSON.stringify([entry])), entry);
  assert.deepEqual(packedPackage(JSON.stringify({ recstead: entry })), entry);
  for (const output of ['[]', '{}', 'null', '[null]', JSON.stringify([entry, entry]), JSON.stringify({ recstead: entry, other: entry })]) {
    assert.throws(() => packedPackage(output), /npm pack did not describe/);
  }
});

test('the docs check reads every public union and wants each value defined, and nothing else', () => {
  const declarations = [
    "export type Status = 'idle' | 'busy';", "/** Not a value: 'comment'. */", 'export interface Failure {', "    readonly name: 'Failure';",
    "    readonly phase: 'start' | 'end';", '}', 'export type Happening = {', "    readonly type: 'state';", '} | {', "    readonly type: 'result';", '};', ''].join('\n');
  const unions = publicUnions(declarations);
  assert.deepEqual(unions, [
    { name: 'Status', property: null, members: ['idle', 'busy'] },
    { name: 'Failure', property: 'phase', members: ['start', 'end'] },
    { name: 'Happening', property: 'type', members: ['state', 'result'] },
  ]);
  const table = (/** @type {string[]} */ ...rows) => ['| Value | Meaning |', '| --- | --- |', ...rows.map(row => `| ${row} | Text |`), ''].join('\n');
  const phase = 'The `phase` is `start` or `end`.\n';
  const type = table('`state`, `result`');
  assert.deepEqual(undefinedUnions(`${table('`idle`', '`busy`')}\n${phase}\n${type}`, unions), []);
  assert.deepEqual(undefinedUnions(`${table('`idle`')}\n${phase}\n${type}`, unions), ['Status has no definition for: busy']);
  assert.deepEqual(undefinedUnions(`${table('`idle`', '`busy`', '`gone`')}\n${phase}\n${type}`, unions), ['Status does not have: gone']);
  // Naming a value in prose, or repeating the type, does not define it.
  assert.deepEqual(undefinedUnions(`It is \`idle\` or \`busy\`.\n${phase}\n${type}`, unions), ['Status has no definition for: idle, busy']);
  assert.deepEqual(undefinedUnions(`${table('`idle`', '`busy`')}\nThe \`phase: 'start' | 'end'\` field.\n\n${type}`, unions), ['Failure.phase has no definition for: start, end']);
  // A literal in a shape the check does not understand must not pass unnoticed.
  assert.throws(() => publicUnions(`${declarations}export type Pair = ['left', 'right'];\n`), /was not recognized/);
});

test('the docs check tells a stale version from a dependency and a future release', () => {
  const candidate = '1.0.0-beta.1';
  const stable = '1.0.0';
  const fine = ['Install `recstead@next`.', 'From 1.0.0 the package follows semantic versioning.', 'React 18.3.1 and `^18.3.1 || ^19.0.0`, Node.js 22.22.2, Chromium 159.0.',
    'These APIs describe `1.0.0-beta.1`.', 'npm install ../recstead-1.0.0-beta.1.tgz'];
  assert.deepEqual(wrongVersions(fine.join('\n'), candidate), []);
  for (const stale of ['`1.0.0-beta.0`', '1.0.0-beta.0', 'npm install recstead@1.0.0-beta.0', 'recstead-1.0.0-beta.0.tgz', 'voice-recorder#v1.0.0-beta.0', '`v1.0.0-beta.0`']) {
    assert.deepEqual(wrongVersions(`First line\n${stale}`, candidate), ['line 2 names 1.0.0-beta.0, expected 1.0.0-beta.1'], stale);
    assert.equal(wrongVersions(stale, stable).length, 1, stale);
  }
  for (const current of ['`1.0.0`', 'recstead@1.0.0', 'recstead-1.0.0.tgz', 'voice-recorder#v1.0.0']) {
    assert.deepEqual(wrongVersions(current, stable), [], current);
    assert.deepEqual(wrongVersions(current, '1.0.1'), ['line 1 names 1.0.0, expected 1.0.1'], current);
  }
  assert.deepEqual(wrongVersions('npm install recstead@next', stable), ['line 1 names recstead@next, expected recstead']);
});

test('release notes are the first changelog section, which must be the current version', () => {
  const changelog = '# Changelog\n\n## 1.1.0\n\nCore:\n\n- New.\n\n## 1.0.0\n\n- Old.\n';
  assert.equal(changelogSection(changelog, '1.1.0'), 'Core:\n\n- New.');
  assert.equal(changelogSection('# Changelog\n\n## 1.0.0\n\n- Only.\n', '1.0.0'), '- Only.');
  assert.throws(() => changelogSection(changelog, '1.0.0'), /first changelog section is 1\.1\.0, but package\.json has 1\.0\.0/);
  assert.throws(() => changelogSection('## 1.1.0\n\n## 1.0.0\n\n- Old.\n', '1.1.0'), /is empty/);
});

test('code blocks keep their language and line, and an unknown language or an open block is refused', () => {
  assert.deepEqual(codeBlocks('Text\n\n```ts\nfirst();\n\nsecond();\n```\n\n- Item\n\n  ```sh\n  npm ci\n  ```\n'), [
    { language: 'ts', line: 4, code: 'first();\n\nsecond();' }, { language: 'sh', line: 12, code: 'npm ci' }]);
  assert.throws(() => codeBlocks('```\nunlabelled\n```\n'), /Line 1: code block language ""/);
  assert.throws(() => codeBlocks('```typescript\nnever compiled\n```\n'), /language "typescript"/);
  assert.throws(() => codeBlocks('```ts\nopen\n'), /at line 2 is not closed/);
});

test('the level meter in the integration guide is the one the browser workflows run', async () => {
  const blocks = codeBlocks((await readFile('docs/integration.md', 'utf8')).replaceAll('\r\n', '\n'));
  const example = (await readFile('examples/react/level.tsx', 'utf8')).replaceAll('\r\n', '\n');
  assert(blocks.some(({ code }) => `${code}\n` === example), 'Copy examples/react/level.tsx into docs/integration.md.');
});

test('a documentation block that does not compile fails at its own line of the document', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'recstead-docs-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  for (const path of ['docs', 'examples', 'site/recipes', 'site/node_modules', 'skills/recstead', 'tests/fixtures', 'project/node_modules/recstead', 'project/node_modules/@types']) await mkdir(join(root, path), { recursive: true });
  await symlink(resolve('node_modules'), join(root, 'node_modules'), linkType);
  for (const name of ['@types/react', 'csstype']) await symlink(resolve('node_modules', name), join(project, 'node_modules', name), linkType);
  for (const name of ['dist', 'package.json']) await cp(name, join(project, 'node_modules/recstead', name), { recursive: true });
  await writeFile(join(project, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  for (const name of ['package-lock.json', 'CHANGELOG.md', 'docs/api.md', 'registry.json', 'registry', 'tests/fixtures/docs']) await cp(name, join(root, name), { recursive: true });
  for (const name of ['CONTRIBUTING.md', 'SECURITY.md', 'examples/README.md', 'site/recipes/recipe.md', 'site/node_modules/README.md', 'skills/recstead/SKILL.md']) await writeFile(join(root, name), 'Text\n');
  /** @type {{ version: string }} */
  const { version } = JSON.parse(await readFile('package.json', 'utf8'));
  // The compiler writes to the output of its process, so the check runs in one whose output can be read.
  const library = new URL('../scripts/lib/docs.mjs', import.meta.url).href;
  const check = async (/** @type {string} */ call) => {
    await writeFile(join(root, 'README.md'), `# Title\n\n\`\`\`ts\nimport { createRecorder } from 'recstead';\n\n${call}\n\`\`\`\n`);
    return spawnSync(process.execPath, ['--input-type=module', '-e', `import { checkDocs } from ${JSON.stringify(library)};
      console.log(JSON.stringify(await checkDocs(${JSON.stringify({ root, project, version })})));`], { encoding: 'utf8' });
  };
  const good = await check('void createRecorder({ maxBytes: 1 });');
  assert.equal(good.status, 0, good.stdout + good.stderr);
  // The site's pages are checked, and its dependencies are not.
  assert.equal(JSON.parse(good.stdout).files, 7);
  const bad = await check('void createRecorder({ maxBytes: "1" });');
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout, /^README\.md\.4\.ts\(6,23\): error TS2322/);
  // A block that imports Recstead is what a reader copies: it cannot use the names given to fragments.
  assert.match((await check('void createRecorder(options);')).stdout, /Cannot find name 'options'/);
  // What a page shows of a component from registry/ is compiled against the component itself.
  await writeFile(join(root, 'site/recipes/recipe.md'), "```tsx\nimport { VoiceInput } from '@/components/voice-input';\n\nexport const input = <VoiceInput />;\n```\n");
  assert.match((await check('void createRecorder();')).stdout, /^site\/recipes\/recipe\.md\.2\.tsx\(4,\d+\): error TS2741: Property 'onTranscript' is missing/);
});
