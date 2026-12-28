import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { assertBuiltFrom, canMoveTags, compareVersions, isPrerelease, promote, publish, readCandidate, releaseOnGitHub, tagsFor, verify } from '../scripts/lib/release.mjs';

// The release steps run against a registry on this machine, through the real npm client, so what is tested
// is what npm sends and accepts. Only trusted publishing and provenance need the hosted workflow.
const cli = process.env.npm_execpath;
const withNpm = { skip: cli ? false : 'Run npm test: these tests need the npm client that started them.' };

/** @typedef {{ versions: Record<string, { dist: { integrity: string; tarball: string } }>; tags: Record<string, string>; files: Map<string, Buffer>; hidden: number; withheld: number; old: Record<string, string> | null; requests: string[]; attestations: unknown }} State */

/**
 * The parts of the npm registry that a release uses. `hidden` is how many reads still miss a new version, and `withheld` how many
 * miss the document that has only the tags. `old` is what that document says as long as its cache is behind.
 * @param {import('node:test').TestContext} t
 */
async function localRegistry(t) {
  /** @type {State} */
  const state = { versions: {}, tags: {}, files: new Map(), hidden: 0, withheld: 0, old: null, requests: [], attestations: [] };
  const server = createServer((request, response) => {
    void (async () => {
      const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
      /** @type {Buffer[]} */
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString('utf8');
      const reply = (/** @type {number} */ status, /** @type {unknown} */ value) => {
        response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value));
      };
      if (request.method === 'PUT') state.requests.push(path);
      const published = Object.keys(state.versions).length > 0;
      const tag = /^\/-\/package\/recstead\/dist-tags(?:\/(\w+))?$/.exec(path);
      if (tag) {
        if (request.method === 'PUT' && tag[1]) state.tags[tag[1]] = JSON.parse(body);
        else if (state.withheld > 0) { state.withheld--; return reply(404, {}); }
        return published ? reply(200, state.old ?? state.tags) : reply(404, {});
      }
      if (path.endsWith('.tgz')) {
        const file = state.files.get(basename(path));
        if (!file) return reply(404, {});
        response.writeHead(200); response.end(file);
        return;
      }
      if (path === '/recstead' && request.method === 'PUT') {
        /** @type {{ versions: State['versions']; 'dist-tags': Record<string, string>; _attachments: Record<string, { data: string }> }} */
        const sent = JSON.parse(body);
        const known = Object.keys(sent.versions).find(version => state.versions[version]);
        if (known) return reply(403, { error: `You cannot publish over the previously published versions: ${known}.` });
        Object.assign(state.versions, sent.versions);
        Object.assign(state.tags, sent['dist-tags']);
        for (const [name, { data }] of Object.entries(sent._attachments)) state.files.set(basename(name), Buffer.from(data, 'base64'));
        for (const version of Object.values(sent.versions)) version.dist.tarball = `${origin}recstead/-/${basename(version.dist.tarball)}`;
        return reply(201, {});
      }
      if (path.startsWith('/-/npm/v1/attestations/')) return reply(200, { attestations: state.attestations });
      if (path === '/recstead' && published) return reply(200, { name: 'recstead', versions: state.versions, 'dist-tags': state.tags });
      const version = state.versions[path.slice('/recstead/'.length)];
      if (version && state.hidden > 0) { state.hidden--; return reply(404, {}); }
      return version ? reply(200, version) : reply(404, {});
    })();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(done => { server.close(done); server.closeAllConnections(); }));
  const address = server.address();
  assert(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}/`;
  const home = await scratch(t);
  const npm = async (/** @type {string[]} */ args, /** @type {{ cwd?: string }} */ options = {}) => {
    const { stdout } = await promisify(execFile)(process.execPath, [cli ?? '', ...args, `--//127.0.0.1:${address.port}/:_authToken=local`, `--userconfig=${join(home, 'npmrc')}`, `--cache=${join(home, 'cache')}`],
      { cwd: home, ...options });
    return stdout;
  };
  return { state, registry: { registry: origin, npm, attempts: 5, pauseMs: 1 } };
}

/** @param {import('node:test').TestContext} t */
async function scratch(t) {
  const path = await mkdtemp(join(tmpdir(), 'recstead-release-'));
  t.after(() => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return path;
}

/**
 * A packed candidate with the report that prepare-release.mjs writes for it.
 * @param {import('node:test').TestContext} t
 * @param {string} version
 * @param {string} [content]
 */
async function pack(t, version, content = 'export {};\n') {
  const directory = await scratch(t);
  const source = join(directory, 'source');
  await mkdir(source);
  await writeFile(join(source, 'index.js'), content);
  // The manifest names the public registry and a tag, as the real one does: the release step must override both.
  await writeFile(join(source, 'package.json'), JSON.stringify({ name: 'recstead', version, main: 'index.js',
    publishConfig: { access: 'public', tag: 'wrong', registry: 'https://registry.npmjs.org/' }, scripts: { prepublishOnly: 'exit 1' } }));
  await promisify(execFile)(process.execPath, [cli ?? '', 'pack', '--ignore-scripts', '--pack-destination', directory], { cwd: source });
  const filename = `recstead-${version}.tgz`;
  const sha256 = createHash('sha256').update(await readFile(join(directory, filename))).digest('hex');
  await writeFile(join(directory, 'release-candidate.json'), JSON.stringify({ name: 'recstead', version, artifact: `./.artifacts/${filename}`, sha256 }));
  return { directory, candidate: await readCandidate(directory) };
}

test('versions are ordered as releases and tags follow the newest one a user should get', () => {
  const ascending = ['0.1.0-alpha.1', '1.0.0-alpha.0', '1.0.0-beta.0', '1.0.0-beta.2', '1.0.0-beta.10', '1.0.0-rc.0', '1.0.0', '1.0.1', '1.2.0', '1.10.0-beta.0', '1.10.0', '2.0.0'];
  for (const [index, version] of ascending.entries()) {
    assert.equal(compareVersions(version, version), 0);
    for (const newer of ascending.slice(index + 1)) {
      assert.equal(compareVersions(version, newer), -1, `${version} < ${newer}`);
      assert.equal(compareVersions(newer, version), 1, `${newer} > ${version}`);
    }
  }
  for (const version of ['1.0', 'v1.0.0', '1.0.0-canary.1', '']) assert.throws(() => compareVersions(version, '1.0.0'), /Unexpected version/);
  assert(isPrerelease('1.0.0-beta.1') && !isPrerelease('1.0.0'));
  // A beta takes latest until a stable version exists, and never after that, whatever latest names.
  assert.deepEqual(tagsFor('1.0.0-beta.1', ['1.0.0-beta.0', '1.0.0-beta.1']), ['next', 'latest']);
  assert.deepEqual(tagsFor('1.0.0', ['1.0.0-beta.1', '1.0.0']), ['next', 'latest']);
  assert.deepEqual(tagsFor('1.1.0-beta.0', ['1.0.0-beta.1', '1.0.0', '1.1.0-beta.0']), ['next']);
  assert.deepEqual(tagsFor('1.1.0', ['1.0.0', '1.1.0-beta.0', '1.1.0']), ['next', 'latest']);
  assert.deepEqual(['10.9.9', '11.20.9', '11.21.0', '11.21.3', '12.1.0', '12.2.0', '13.0.0'].filter(canMoveTags), ['11.21.0', '11.21.3', '12.2.0', '13.0.0']);
});

test('a candidate whose file changed after its evidence was bound is refused', withNpm, async t => {
  const { directory, candidate } = await pack(t, '1.0.0-beta.1');
  await writeFile(candidate.path, 'Other bytes');
  await assert.rejects(readCandidate(directory), /not the one the release evidence describes/);
});

test('a release publishes as next, is verified, moves latest, and can be run again at every step', withNpm, async t => {
  const { state, registry } = await localRegistry(t);
  await publish(registry, (await pack(t, '1.0.0-beta.0')).candidate);
  state.tags = { next: '1.0.0-beta.0', latest: '1.0.0-beta.0' };
  const { candidate } = await pack(t, '1.0.0-beta.1');
  assert.equal(await publish(registry, candidate), 'published');
  // Until the published bytes are verified, only next has moved: a plain install still gets the previous version.
  assert.deepEqual(state.tags, { next: '1.0.0-beta.1', latest: '1.0.0-beta.0' });
  assert.deepEqual(state.files.get('recstead-1.0.0-beta.1.tgz'), await readFile(candidate.path));
  const sent = state.requests.length;
  assert.equal(await publish(registry, candidate), 'already published');
  assert.equal(state.requests.length, sent, 'A version that is already published must not be sent again');
  // The registry needs a while before it shows a new version.
  state.hidden = 3;
  await verify(registry, candidate, null);
  assert.equal(state.hidden, 0);
  await assert.rejects(verify(registry, candidate, 'a'.repeat(40)), /published without provenance/);
  assert.deepEqual(await promote(registry, candidate), ['latest']);
  assert.deepEqual(state.tags, { next: '1.0.0-beta.1', latest: '1.0.0-beta.1' });
  assert.deepEqual(await promote(registry, candidate), []);

  const stable = (await pack(t, '1.0.0')).candidate;
  await publish(registry, stable);
  assert.equal(state.tags.latest, '1.0.0-beta.1');
  assert.deepEqual(await promote(registry, stable), ['latest']);
  const preview = (await pack(t, '1.1.0-beta.0')).candidate;
  await publish(registry, preview);
  assert.deepEqual(await promote(registry, preview), []);
  assert.deepEqual(state.tags, { next: '1.1.0-beta.0', latest: '1.0.0' });
  // Not even when latest has gone missing: 1.0.0 is still what a plain install should get.
  state.tags = { next: '1.1.0-beta.0' };
  assert.deepEqual(await promote(registry, preview), []);
  assert.deepEqual(state.tags, { next: '1.1.0-beta.0' });
});

test('a run that starts again before the registry shows its version waits for that, and publishes nothing twice', withNpm, async t => {
  const { state, registry } = await localRegistry(t);
  const { candidate } = await pack(t, '1.0.0-beta.1');
  const other = (await pack(t, '1.0.0-beta.1', 'export const other = true;\n')).candidate;
  await publish(registry, candidate);
  const files = [...state.files.keys()];
  // Its tag can be visible before it is. Otherwise npm says that it exists.
  for (const tags of [{ next: '1.0.0-beta.1' }, { next: '1.0.0-beta.0' }]) {
    state.tags = tags;
    state.hidden = 2;
    assert.equal(await publish(registry, candidate), 'already published');
    assert.equal(state.hidden, 0);
    state.hidden = 2;
    await assert.rejects(publish(registry, other), /already published with other contents/);
  }
  // Another refusal comes out as it is.
  await assert.rejects(publish({ ...registry, npm: () => Promise.reject(new Error('no permission')) }, (await pack(t, '1.0.0-beta.2')).candidate), /no permission/);
  assert.deepEqual([...state.files.keys()], files);
});

test('a release is finished only from the commit that npm names for the version', withNpm, async t => {
  const { state, registry } = await localRegistry(t);
  const { candidate } = await pack(t, '1.0.0-beta.1');
  await publish(registry, candidate);
  const [first, second] = ['a'.repeat(40), 'b'.repeat(40)];
  const statement = (/** @type {unknown} */ value) => ({ bundle: { dsseEnvelope: { payload: Buffer.from(JSON.stringify(value)).toString('base64') } } });
  // As npm answers for 1.0.0-beta.1, without what is not read.
  state.attestations = [{ predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1', ...statement({ predicate: { name: 'recstead' } }) },
    { predicateType: 'https://slsa.dev/provenance/v1', ...statement({ predicate: { buildDefinition: { resolvedDependencies: [{ uri: 'git+https://github.com/owner/recstead@refs/heads/main', digest: { gitCommit: first } }] } } }) }];
  const { dist } = state.versions[candidate.version] ?? assert.fail();
  const published = { dist: { ...dist, attestations: { url: `${registry.registry}-/npm/v1/attestations/recstead@1.0.0-beta.1`, provenance: {} } } };
  await assertBuiltFrom(candidate, published, first);
  // The same bytes, from a commit that changed only a test.
  await assert.rejects(assertBuiltFrom(candidate, published, second), /was built from a+, and this run is at b+\. Run the failed jobs of that release again/);
  await assert.rejects(assertBuiltFrom(candidate, { dist }, first), /built from an unknown commit/);
  state.attestations = [];
  await assert.rejects(assertBuiltFrom(candidate, published, first), /built from an unknown commit/);
});

test('the release workflow starts only for the version and the commit that it was asked for, on main', { skip: process.platform === 'win32' }, async () => {
  const workflow = await readFile('.github/workflows/release.yml', 'utf8');
  const script = /^ {8}run: \|\n((?: {10}.*\n)+)/m.exec(workflow)?.[1] ?? '';
  assert(script.includes('GITHUB_SHA'), 'The first script of the workflow has to compare the commit.');
  /** @type {{ version: string }} */
  const { version } = JSON.parse(await readFile('package.json', 'utf8'));
  const [commit, other] = ['a'.repeat(40), 'b'.repeat(40)];
  const start = (/** @type {Record<string, string>} */ change) => spawnSync('bash', ['-e', '-c', script], { encoding: 'utf8',
    env: { ...process.env, GITHUB_REF: 'refs/heads/main', GITHUB_SHA: commit, VERSION: version, COMMIT: commit, ...change } });
  assert.equal(start({}).status, 0);
  for (const [change, message] of /** @type {const} */ ([[{ GITHUB_REF: 'refs/heads/other' }, 'Start this from main'], [{ GITHUB_SHA: other }, `main is at ${other}`],
    [{ COMMIT: commit.slice(0, 7) }, 'not at aaaaaaa.'], [{ COMMIT: '' }, 'main is at'], [{ VERSION: '0.0.1' }, 'not 0.0.1']])) {
    const { status, stdout } = start(change);
    assert.deepEqual([status, stdout.includes(message)], [1, true], stdout);
  }
  // Both inputs are used by that script, and a run without them does not start.
  for (const [name, input] of [['VERSION', 'version'], ['COMMIT', 'commit']]) assert(workflow.includes(`${name}: \${{ inputs.${input} }}`));
  assert.equal(workflow.match(/^ {8}required: true$/gm)?.length, 2);
});

test('a release stops when the registry has other contents, a newer version or nothing', withNpm, async t => {
  const { state, registry } = await localRegistry(t);
  const { candidate } = await pack(t, '1.0.0-beta.1');
  await assert.rejects(promote(registry, candidate), /is not published/);
  await assert.rejects(verify({ ...registry, attempts: 2 }, candidate, null), /Gave up waiting for recstead@1\.0\.0-beta\.1/);
  await publish(registry, candidate);
  const other = (await pack(t, '1.0.0-beta.1', 'export const other = true;\n')).candidate;
  for (const step of [publish, promote]) await assert.rejects(step(registry, other), /already published with other contents/);
  await assert.rejects(verify(registry, other, null), /already published with other contents/);
  await assert.rejects(publish(registry, (await pack(t, '1.0.0-beta.0')).candidate), /1\.0\.0-beta\.0 is older than 1\.0\.0-beta\.1, which next names/);
  // The right metadata with the wrong file behind it.
  state.files.set('recstead-1.0.0-beta.1.tgz', Buffer.from('Other bytes'));
  await assert.rejects(verify(registry, candidate, null), /serves a different tarball/);
  state.tags = { next: '1.0.0-beta.1', latest: '1.0.0-beta.2' };
  await assert.rejects(promote(registry, candidate), /latest already names 1\.0\.0-beta\.2, which is newer/);
  assert.equal(state.tags.latest, '1.0.0-beta.2');
});

test('no tag moves back while a document of the registry is missing or old', withNpm, async t => {
  const { state, registry } = await localRegistry(t);
  const { candidate } = await pack(t, '1.0.0');
  for (const { candidate: one } of [{ candidate }, await pack(t, '1.1.0')]) await publish(registry, one);
  state.tags = { next: '1.1.0', latest: '1.1.0' };
  const newer = /next already names 1\.1\.0, which is newer than 1\.0\.0/;
  state.withheld = 2;
  await assert.rejects(promote(registry, candidate), newer);
  assert.equal(state.withheld, 0);
  state.old = { next: '1.0.0-beta.1', latest: '1.0.0-beta.1' };
  await assert.rejects(promote(registry, candidate), newer);
  await assert.rejects(publish(registry, (await pack(t, '1.0.1')).candidate), /1\.0\.1 is older than 1\.1\.0, which next names/);
  // It never answers in full.
  state.withheld = Infinity;
  await assert.rejects(promote(registry, candidate), /Gave up waiting for the registry to answer in full about recstead/);
  assert.deepEqual([state.tags, Object.keys(state.versions)], [{ next: '1.1.0', latest: '1.1.0' }, ['1.0.0', '1.1.0']]);
});

test('the GitHub release tags the released commit, carries the tarball and is finished when it was interrupted', withNpm, async t => {
  const { candidate } = await pack(t, '1.0.0-beta.1');
  const files = await scratch(t);
  const tag = 'v1.0.0-beta.1';
  const commit = 'a'.repeat(40);
  const source = { repository: 'owner/recstead', commit, latest: true, changelog: '# Changelog\n\n## 1.0.0-beta.1\n\n- Notes.\n\n## 1.0.0-beta.0\n\n- Old.\n' };
  /** @type {{ tags: Record<string, string>; latest: string | null; releases: { tag_name: string; target_commitish: string; draft: boolean; prerelease: boolean; notes: string; assets: { name: string; state: string }[] }[] }} */
  const hub = { tags: { 'v1.0.0-beta.10': 'b'.repeat(40) }, latest: null, releases: [] };
  /** The command the runner dies at, before or after it took effect. @type {{ command: string; after: boolean } | null} */
  let crash = null;
  /** As much of GitHub as the gh commands of a release reach. @param {string[]} args */
  const gh = async args => {
    const [group, action = '', name = ''] = args;
    const option = (/** @type {string} */ flag) => args[args.indexOf(flag) + 1] ?? '';
    const stop = crash && crash.command === action ? crash : null;
    if (stop && !stop.after) throw new Error('The runner stopped');
    const [, matching] = action.split('/matching-refs/tags/');
    if (matching) return JSON.stringify(Object.keys(hub.tags).filter(ref => ref.startsWith(matching)).map(ref => ({ ref: `refs/tags/${ref}`, object: { type: 'commit', sha: hub.tags[ref] } })));
    if (group === 'api') { assert(action.includes('/releases?')); return JSON.stringify(hub.releases); }
    assert.equal(option('--repo'), source.repository);
    if (action === 'create') {
      assert(args.includes('--draft'), 'A release must not be public before its file is checked');
      hub.releases.push({ tag_name: name, target_commitish: option('--target'), draft: true, prerelease: false, notes: await readFile(option('--notes-file'), 'utf8'), assets: [] });
    }
    const release = hub.releases.find(({ tag_name }) => tag_name === name);
    assert(release, `gh ${args.join(' ')} found no release`);
    if (action === 'upload') {
      const path = args[3] ?? '';
      await copyFile(path, join(files, basename(path)));
      release.assets = [{ name: basename(path), state: 'uploaded' }];
    }
    if (action === 'download') await copyFile(join(files, option('--pattern')), join(option('--dir'), option('--pattern')));
    if (action === 'edit') {
      release.draft = false;
      release.prerelease = args.includes('--prerelease=true');
      hub.tags[name] ??= release.target_commitish;
      if (args.includes('--latest=true')) hub.latest = name;
    }
    if (stop) throw new Error('The runner stopped');
    return '';
  };
  const published = () => hub.releases.find(({ tag_name }) => tag_name === tag);
  assert.equal(await releaseOnGitHub(gh, candidate, source), 'created');
  assert.deepEqual(published(), { tag_name: tag, target_commitish: commit, draft: false, prerelease: true, notes: '- Notes.\n', assets: [{ name: basename(candidate.path), state: 'uploaded' }] });
  assert.equal(hub.tags[tag], commit);
  assert.equal(hub.latest, null, 'A prerelease never takes the Latest label');
  assert.equal(await releaseOnGitHub(gh, candidate, source), 'already released');

  // Stop the runner around every command that changes something. The next run must finish the same release.
  for (const command of ['create', 'upload', 'edit']) {
    for (const after of [false, true]) {
      hub.releases = []; delete hub.tags[tag]; crash = { command, after };
      await assert.rejects(releaseOnGitHub(gh, candidate, source), /The runner stopped/);
      assert.equal(published()?.draft ?? true, !(command === 'edit' && after), `${command} ${after}: an unfinished release is not public`);
      crash = null;
      await releaseOnGitHub(gh, candidate, source);
      assert.equal(hub.releases.length, 1, `${command} ${after}`);
      assert.deepEqual([published()?.draft, published()?.assets.length, hub.tags[tag]], [false, 1, commit], `${command} ${after}`);
    }
  }
  // An upload that was cut off is replaced.
  hub.releases = [{ tag_name: tag, target_commitish: commit, draft: true, prerelease: false, notes: '', assets: [{ name: basename(candidate.path), state: 'starter' }] }];
  assert.equal(await releaseOnGitHub(gh, candidate, source), 'completed');

  // Anything that is not this release stops it, and stays as it was.
  await writeFile(join(files, basename(candidate.path)), 'Other bytes');
  await assert.rejects(releaseOnGitHub(gh, candidate, source), /carries a different file/);
  await assert.rejects(releaseOnGitHub(gh, candidate, { ...source, commit: 'c'.repeat(40) }), /The tag v1\.0\.0-beta\.1 points at a+, not at the released commit/);
  delete hub.tags[tag];
  hub.releases = [{ tag_name: tag, target_commitish: 'c'.repeat(40), draft: true, prerelease: false, notes: '', assets: [] }];
  await assert.rejects(releaseOnGitHub(gh, candidate, source), /draft release for v1\.0\.0-beta\.1 targets c+/);
  assert.equal(published()?.draft, true);

  // A stable version takes the Latest label, unless npm already moved on to a newer one.
  const changelog = '## 1.0.0\n\n- Stable.\n';
  const stable = (await pack(t, '1.0.0')).candidate;
  hub.latest = 'v1.0.1';
  await releaseOnGitHub(gh, stable, { ...source, changelog, latest: false });
  assert.equal(hub.latest, 'v1.0.1');
  hub.releases = []; delete hub.tags['v1.0.0'];
  await releaseOnGitHub(gh, stable, { ...source, changelog });
  assert.equal(hub.latest, 'v1.0.0');
  // Somebody has made it public as a prerelease, which it is not.
  for (const release of hub.releases) release.prerelease = true;
  assert.equal(await releaseOnGitHub(gh, stable, { ...source, changelog }), 'completed');
  assert.deepEqual([hub.releases.map(({ prerelease }) => prerelease), await releaseOnGitHub(gh, stable, { ...source, changelog })], [[false], 'already released']);
});
