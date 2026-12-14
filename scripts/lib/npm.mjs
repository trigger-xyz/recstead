import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

/** The published version that `test:browser:published` installs. It moves after each release. */
export const PUBLISHED_BASELINE = '1.0.0-beta.0';

/**
 * Invoke npm through its JavaScript entry point, including on Windows.
 * @param {string[]} args
 * @param {import('node:child_process').ExecFileSyncOptions} [options]
 * @returns {string}
 */
export function runNpm(args, options = {}) {
  const cli = process.env.npm_execpath;
  assert(cli, 'Run this command through its npm script so npm_execpath is available.');
  return String(execFileSync(process.execPath, [cli, ...args], { ...options, encoding: 'utf8' }) ?? '');
}

/**
 * The one package described by `npm pack --json`: an array up to npm 11, an object keyed by package name from npm 12.
 * @param {string} output
 * @returns {Record<string, unknown>}
 */
export function packedPackage(output) {
  /** @type {unknown} */
  const response = JSON.parse(output);
  assert(typeof response === 'object' && response !== null, 'npm pack did not describe a package.');
  const entries = /** @type {unknown[]} */ (Object.values(response));
  const entry = entries[0];
  assert(entries.length === 1 && typeof entry === 'object' && entry !== null, 'npm pack did not describe exactly one package.');
  return /** @type {Record<string, unknown>} */ (entry);
}
