import { readFile } from 'node:fs/promises';

const CAPTURE_ONLY = 'an engine without MediaRecorder reports an unsupported environment and never requests capture';
const FORCED_CLOSE = 'saving a retained draft reconnects after browser storage forcibly closes IndexedDB';
const GENERATED_TONE = 'the generated-tone encoder check passes final-only and multiple-chunk output';
/** The only workflows an engine that records may skip, each for a reason in docs/testing.md. @type {Record<string, string[]>} */
const ALLOWED_SKIPS = { chromium: [CAPTURE_ONLY], chrome: [CAPTURE_ONLY], firefox: [CAPTURE_ONLY, FORCED_CLOSE, GENERATED_TONE], webkit: [CAPTURE_ONLY, FORCED_CLOSE] };
/** What an engine build without MediaRecorder still has to pass. Only the WebKit that Playwright builds for Linux and Windows is one. */
const WITHOUT_RECORDER = ['engine identity', CAPTURE_ONLY, 'responsive layouts fit a narrow viewport'];

/** @typedef {{ nativeRecorder: boolean | null; passed: string[]; failed: string[]; skipped: string[] }} Outcome */

/**
 * The title of every browser workflow, one in each line. The list is kept by hand, because results cannot tell which
 * workflow is missing from all of them.
 */
export async function workflowTitles(path = 'tests/browser/workflows.txt') {
  return (await readFile(path, 'utf8')).split(/\r?\n/).filter(Boolean);
}

/**
 * What is wrong with the outcome of a complete run in one engine, or null.
 * @param {string} engine
 * @param {string} platform As process.platform names it.
 * @param {Outcome} outcome
 * @param {string[]} titles
 */
export function incomplete(engine, platform, { nativeRecorder, passed, failed, skipped }, titles) {
  const ran = [...passed, ...failed, ...skipped];
  const missing = titles.filter(title => !ran.includes(title));
  if (missing.length) return `${engine} did not run every workflow: ${missing.join('; ')}`;
  const unlisted = ran.filter(title => !titles.includes(title));
  if (unlisted.length) return `${engine} ran workflows that tests/browser/workflows.txt does not list: ${unlisted.join('; ')}`;
  if (!nativeRecorder && (engine !== 'webkit' || platform === 'darwin')) return `${engine} reported no MediaRecorder on ${platform}, where it has one`;
  const refused = skipped.filter(title => nativeRecorder ? !ALLOWED_SKIPS[engine]?.includes(title) : WITHOUT_RECORDER.includes(title));
  return refused.length ? `${engine} skipped workflows it must run: ${refused.join('; ')}` : null;
}
