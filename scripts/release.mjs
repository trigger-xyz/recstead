import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { runNpm } from './lib/npm.mjs';
import { canMoveTags, promote, publish, readCandidate, readPackage, releaseOnGitHub, verify } from './lib/release.mjs';

// Usage: npm run release -- publish|verify|promote|github
// The steps of .github/workflows/release.yml, in that order. They need the candidate written by
// prepare-release.mjs. publish and promote authenticate through npm trusted publishing, github through GH_TOKEN.
const [step, ...extra] = process.argv.slice(2);
assert.equal(extra.length, 0, `Unexpected arguments: ${extra.join(' ')}`);
const candidate = await readCandidate();
const label = `${candidate.name}@${candidate.version}`;
/** @type {import('./lib/release.mjs').Registry} */
const registry = { registry: 'https://registry.npmjs.org/', npm: async (args, options) => runNpm(args, { ...options, stdio: 'inherit' }) };

if (step === 'publish' || step === 'promote') {
  const npmVersion = runNpm(['--version']).trim();
  assert(canMoveTags(npmVersion), `npm ${npmVersion} cannot move tags through trusted publishing. Use 11.21 or newer in 11.x, or 12.2 or newer.`);
}
if (step === 'publish') {
  console.log(`${label}: ${await publish(registry, candidate)}.`);
} else if (step === 'verify') {
  const { GITHUB_SHA: commit } = process.env;
  assert(commit, 'This step needs GITHUB_SHA.');
  await verify(registry, candidate, commit);
  console.log(`${label}: the registry serves the checked tarball, with verified provenance from ${commit}.`);
} else if (step === 'promote') {
  const moved = await promote(registry, candidate);
  console.log(`${label}: ${moved.length ? `${moved.join(' and ')} moved` : 'the tags were already in place'}.`);
} else if (step === 'github') {
  const { GITHUB_REPOSITORY: repository, GITHUB_SHA: commit } = process.env;
  assert(repository && commit, 'This step needs GITHUB_REPOSITORY and GITHUB_SHA.');
  const changelog = (await readFile('CHANGELOG.md', 'utf8')).replaceAll('\r\n', '\n');
  const gh = async (/** @type {string[]} */ args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const { tags: { latest } } = await readPackage(registry, candidate);
  console.log(`${label}: GitHub release ${await releaseOnGitHub(gh, candidate, { repository, commit, changelog, latest: latest === candidate.version })}.`);
} else {
  throw new Error(`Unknown step "${step ?? ''}". Use publish, verify, promote or github.`);
}
