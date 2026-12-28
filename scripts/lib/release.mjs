import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { changelogSection } from './docs.mjs';

// The steps that make a prepared candidate public. Each one first reads what is already public and does only
// what is missing, so a release that stopped halfway is finished by running it again. Nothing is ever replaced:
// a version, a tag or a file that exists with other contents stops the release.

/** @typedef {{ name: string; version: string; path: string; sha256: string; integrity: string }} Candidate */
/** @typedef {{ dist: { integrity: string; tarball: string; attestations?: { url?: string; provenance?: unknown } } }} PublishedVersion */
/** @typedef {(args: string[], options?: { cwd?: string }) => Promise<string>} Run */
/** @typedef {{ registry: string; npm: Run; attempts?: number; pauseMs?: number }} Registry */

/** Every release is published here first. `latest` follows once the published bytes have been checked. */
export const FIRST_TAG = 'next';
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$/;

/** @param {string} version */
export const isPrerelease = version => VERSION.exec(version)?.[4] !== undefined;

/**
 * Semantic version order for the versions Recstead uses. The letters of alpha, beta and rc sort correctly.
 * @param {string} left
 * @param {string} right
 */
export function compareVersions(left, right) {
  const [a, b] = [left, right].map(version => {
    const parts = VERSION.exec(version);
    assert(parts, `Unexpected version: ${version}`);
    // A release sorts after its own prereleases.
    return [Number(parts[1]), Number(parts[2]), Number(parts[3]), parts[4] ?? 'z', Number(parts[5] ?? 0)];
  });
  for (const [index, part] of (a ?? []).entries()) {
    const other = b?.[index] ?? 0;
    if (part !== other) return part < other ? -1 : 1;
  }
  return 0;
}

/**
 * Whether this npm can move tags through trusted publishing. An older one could publish and then not finish.
 * @param {string} npmVersion
 */
export function canMoveTags(npmVersion) {
  const [major = 0, minor = 0] = npmVersion.split('.').map(Number);
  return major === 11 ? minor >= 21 : major === 12 ? minor >= 2 : major > 12;
}

/** @param {string} algorithm @param {Uint8Array} bytes @param {'hex' | 'base64'} encoding */
const digest = (algorithm, bytes, encoding) => createHash(algorithm).update(bytes).digest(encoding);

/**
 * The tarball that prepare-release.mjs bound to passing evidence, checked again against its bytes.
 * @param {string} [directory]
 * @returns {Promise<Candidate>}
 */
export async function readCandidate(directory = '.artifacts') {
  /** @type {{ name: string; version: string; artifact: string; sha256: string }} */
  const report = JSON.parse(await readFile(join(directory, 'release-candidate.json'), 'utf8'));
  const path = join(directory, basename(report.artifact));
  const bytes = await readFile(path);
  assert.equal(digest('sha256', bytes, 'hex'), report.sha256, 'The tarball is not the one the release evidence describes.');
  return { name: report.name, version: report.version, path, sha256: report.sha256, integrity: `sha512-${digest('sha512', bytes, 'base64')}` };
}

/**
 * @template T
 * @param {string} url
 * @param {{ accept?: string; fresh?: boolean }} [options] `fresh` gives the request its own cache entry: the registry's cache also remembers a 404.
 * @returns {Promise<T | null>} null when the registry has no such document
 */
async function readJson(url, { accept = 'application/json', fresh = true } = {}) {
  const response = await fetch(fresh ? `${url}?fresh=${Date.now()}` : url, { headers: { accept } });
  if (response.status === 404) return null;
  assert(response.ok, `${url} answered ${response.status}.`);
  return /** @type {T} */ (await response.json());
}

/** @param {Registry} registry @param {Candidate} candidate @returns {Promise<PublishedVersion | null>} */
const publishedVersion = ({ registry }, { name, version }) => readJson(`${registry}${name}/${version}`);
/** @param {Registry} registry @param {Candidate} candidate @param {boolean} [fresh] @returns {Promise<{ versions: Record<string, unknown>; 'dist-tags': Record<string, string> } | null>} */
const packageDocument = ({ registry }, { name }, fresh = true) => readJson(`${registry}${name}`, { accept: 'application/vnd.npm.install-v1+json', fresh });
/** @param {Registry} registry @param {Candidate} candidate @returns {Promise<Record<string, string> | null>} */
const tagDocument = ({ registry }, { name }) => readJson(`${registry}-/package/${name}/dist-tags`);

/**
 * Wait for the registry to show something. A new version takes minutes to reach every cache.
 * @template T
 * @param {Registry} registry
 * @param {string} what
 * @param {() => Promise<T | null | false>} read
 * @returns {Promise<T>}
 */
async function eventually({ attempts = 90, pauseMs = 10_000 }, what, read) {
  for (let attempt = 1; ; attempt++) {
    const value = await read();
    if (value) return value;
    assert(attempt < attempts, `Gave up waiting for ${what}.`);
    await new Promise(done => setTimeout(done, pauseMs));
  }
}

/**
 * The tags and the versions of the package. The registry has the tags in two documents, each with a cache of its own. This waits
 * until both are there, or both are missing because nothing was ever published. They can still name different versions for a
 * moment, so `named` has what each of them says: no tag may move to a version that is older than one of those.
 * @param {Registry} registry
 * @param {Candidate} candidate
 */
export const readPackage = (registry, candidate) => eventually(registry, `the registry to answer in full about ${candidate.name}`, async () => {
  const [tags, document] = await Promise.all([tagDocument(registry, candidate), packageDocument(registry, candidate)]);
  if ((tags === null) !== (document === null)) return null;
  const named = [...Object.entries(tags ?? {}), ...Object.entries(document?.['dist-tags'] ?? {})];
  return { tags: tags ?? {}, named, versions: [...Object.keys(document?.versions ?? {}), ...named.map(([, version]) => version)] };
});

/** @param {Candidate} candidate @param {PublishedVersion} published */
function assertSameBytes({ name, version, integrity }, published) {
  assert.equal(published.dist.integrity, integrity, `${name}@${version} is already published with other contents. Nothing was changed; release a new version.`);
}

/**
 * Publish the candidate under the `next` tag, unless exactly these bytes are already published.
 * @param {Registry} registry
 * @param {Candidate} candidate
 * @returns {Promise<'published' | 'already published'>}
 */
export async function publish(registry, candidate) {
  const existing = await publishedVersion(registry, candidate);
  if (existing) { assertSameBytes(candidate, existing); return 'already published'; }
  const { named } = await readPackage(registry, candidate);
  for (const [tag, version] of named) {
    assert(compareVersions(candidate.version, version) >= 0, `${candidate.version} is older than ${version}, which ${tag} names.`);
  }
  /** @type {unknown} */
  let refusal;
  if (!named.some(([, version]) => version === candidate.version)) {
    try {
      await registry.npm(['publish', candidate.path, '--access', 'public', '--tag', FIRST_TAG, '--ignore-scripts', `--registry=${registry.registry}`]);
      return 'published';
    } catch (error) { refusal = error; }
  }
  // A tag names it, or npm has refused it. A run that was cut off can have published it, and the registry shows that minutes later.
  const attempts = Math.ceil((registry.attempts ?? 90) / 3);
  const published = await eventually({ ...registry, attempts }, `${candidate.name}@${candidate.version}`, () => publishedVersion(registry, candidate))
    .catch((/** @type {unknown} */ error) => { throw refusal ?? error; });
  assertSameBytes(candidate, published);
  return 'already published';
}

/**
 * The commit that a published version was built from, as its provenance states it. `npm audit signatures` checks that
 * statement, so call it first.
 * @param {PublishedVersion} published
 */
async function sourceCommit({ dist }) {
  /** @type {{ attestations: { predicateType: string; bundle: { dsseEnvelope: { payload: string } } }[] } | null} */
  const document = dist.attestations?.url ? await readJson(dist.attestations.url) : null;
  const provenance = document?.attestations.find(({ predicateType }) => predicateType.startsWith('https://slsa.dev/provenance/'));
  if (!provenance) return undefined;
  /** @type {{ predicate?: { buildDefinition?: { resolvedDependencies?: { digest?: { gitCommit?: string } }[] } } }} */
  const statement = JSON.parse(Buffer.from(provenance.bundle.dsseEnvelope.payload, 'base64').toString('utf8'));
  return statement.predicate?.buildDefinition?.resolvedDependencies?.[0]?.digest?.gitCommit;
}

/**
 * Two commits can give the same bytes, for example if the second one changed only a test. The tag has to name the one that npm names.
 * @param {Candidate} candidate
 * @param {PublishedVersion} published
 * @param {string} commit
 */
export async function assertBuiltFrom({ name, version }, published, commit) {
  const source = await sourceCommit(published);
  assert.equal(source, commit, `${name}@${version} was built from ${source ?? 'an unknown commit'}, and this run is at ${commit}. Run the failed jobs of that release again instead of starting a new one.`);
}

/**
 * Wait until the version can be installed, then check that the registry serves the candidate's bytes and,
 * with a `commit`, that npm verifies its signature and the attestation that it was built from that commit.
 * @param {Registry} registry
 * @param {Candidate} candidate
 * @param {string | null} commit
 */
export async function verify(registry, candidate, commit) {
  const { name, version, sha256 } = candidate;
  const published = await eventually(registry, `${name}@${version}`, () => publishedVersion(registry, candidate));
  assertSameBytes(candidate, published);
  const bytes = await eventually(registry, published.dist.tarball, async () => {
    const response = await fetch(published.dist.tarball);
    return response.ok && new Uint8Array(await response.arrayBuffer());
  });
  assert.equal(digest('sha256', bytes, 'hex'), sha256, 'The registry serves a different tarball.');
  // The document npm itself reads to resolve a version, through the same cache.
  await eventually(registry, `${version} in the package document`, async () => {
    const document = await packageDocument(registry, candidate, false);
    return document !== null && version in document.versions;
  });
  if (commit === null) return;
  assert(published.dist.attestations?.provenance, `${name}@${version} was published without provenance.`);
  const project = await mkdtemp(join(tmpdir(), 'recstead-published-'));
  try {
    await writeFile(join(project, 'package.json'), JSON.stringify({ private: true }));
    await registry.npm(['install', `${name}@${version}`, '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund', '--prefer-online', `--registry=${registry.registry}`], { cwd: project });
    await registry.npm(['audit', 'signatures', `--registry=${registry.registry}`], { cwd: project });
  } finally {
    await rm(project, { recursive: true, force: true });
  }
  await assertBuiltFrom(candidate, published, commit);
}

/**
 * The tags that should name a version. A prerelease takes `latest` only while no stable version is published,
 * whatever `latest` names at the moment.
 * @param {string} version
 * @param {string[]} published
 */
export function tagsFor(version, published) {
  return isPrerelease(version) && !published.every(isPrerelease) ? [FIRST_TAG] : [FIRST_TAG, 'latest'];
}

/**
 * Move the tags to a published version and read them back.
 * @param {Registry} registry
 * @param {Candidate} candidate
 * @returns {Promise<string[]>} the tags that moved
 */
export async function promote(registry, candidate) {
  const { name, version } = candidate;
  const existing = await publishedVersion(registry, candidate);
  assert(existing, `${name}@${version} is not published.`);
  assertSameBytes(candidate, existing);
  const { tags: before, named, versions } = await readPackage(registry, candidate);
  const wanted = tagsFor(version, versions);
  const moving = wanted.filter(tag => before[tag] !== version);
  for (const [tag, current] of named) {
    assert(!moving.includes(tag) || compareVersions(version, current) >= 0, `${tag} already names ${current}, which is newer than ${version}.`);
  }
  for (const tag of moving) await registry.npm(['dist-tag', 'add', `${name}@${version}`, tag, `--registry=${registry.registry}`]);
  await eventually(registry, `${wanted.join(' and ')} to name ${version}`, async () => {
    const tags = await tagDocument(registry, candidate);
    return wanted.every(tag => tags?.[tag] === version);
  });
  return moving;
}

/**
 * Create the Git tag and the GitHub release that carry the candidate, or finish a release that was interrupted.
 * The release stays a draft until its file has been read back, so an incomplete one is never public.
 * @param {Run} gh
 * @param {Candidate} candidate
 * @param {{ repository: string; commit: string; changelog: string; latest: boolean }} source `latest`: whether npm's
 *   latest names this version. An older release that is finished late must not take GitHub's label from a newer one.
 * @returns {Promise<'created' | 'completed' | 'already released'>}
 */
export async function releaseOnGitHub(gh, candidate, { repository, commit, changelog, latest }) {
  const { version, path, sha256 } = candidate;
  const tag = `v${version}`;
  const file = basename(path);
  const notes = changelogSection(changelog, version);
  const assertTag = async () => {
    /** @type {{ ref: string; object: { type: string; sha: string } }[]} */
    const refs = JSON.parse(await gh(['api', `repos/${repository}/git/matching-refs/tags/${tag}`]));
    const object = refs.find(({ ref }) => ref === `refs/tags/${tag}`)?.object;
    assert(!object || (object.type === 'commit' && object.sha === commit), `The tag ${tag} points at ${object?.sha}, not at the released commit ${commit}.`);
    return object !== undefined;
  };
  await assertTag();
  /** @type {{ tag_name: string; target_commitish: string; draft: boolean; prerelease: boolean; assets: { name: string; state: string }[] }[]} */
  const releases = JSON.parse(await gh(['api', `repos/${repository}/releases?per_page=100`]));
  const release = releases.find(({ tag_name }) => tag_name === tag);
  // A draft has no tag yet, only the commit it will tag.
  assert(!release?.draft || release.target_commitish === commit, `A draft release for ${tag} targets ${release?.target_commitish}, not the released commit ${commit}.`);
  const complete = release?.assets.some(({ name, state }) => name === file && state === 'uploaded') === true;
  const presented = release !== undefined && !release.draft && release.prerelease === isPrerelease(version);
  const scratch = await mkdtemp(join(tmpdir(), 'recstead-github-'));
  try {
    if (!release) {
      const notesFile = join(scratch, 'notes.md');
      await writeFile(notesFile, `${notes}\n`);
      await gh(['release', 'create', tag, '--draft', '--repo', repository, '--target', commit, '--title', version, '--notes-file', notesFile]);
    }
    // An upload that was cut off leaves an unusable entry under the same name, which --clobber removes.
    if (!complete) await gh(['release', 'upload', tag, path, '--clobber', '--repo', repository]);
    await gh(['release', 'download', tag, '--repo', repository, '--pattern', file, '--dir', scratch]);
    assert.equal(digest('sha256', await readFile(join(scratch, file)), 'hex'), sha256, `The GitHub release ${tag} carries a different file.`);
    if (!presented) {
      await gh(['release', 'edit', tag, '--draft=false', '--repo', repository, `--prerelease=${isPrerelease(version)}`, `--latest=${latest && !isPrerelease(version)}`]);
    }
    assert(await assertTag(), `GitHub did not create the tag ${tag}.`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return !release ? 'created' : presented && complete ? 'already released' : 'completed';
}
