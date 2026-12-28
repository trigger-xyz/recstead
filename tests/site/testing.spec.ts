import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { codeBlocks } from '../../scripts/lib/docs.mjs';
import { firefoxHome } from '../../scripts/lib/firefox.mjs';
import { lacksNativeRecorder } from '../browser/capture.js';

// The page about testing offers a set of files for Playwright. They run here as they stand on the page, against a recorder that
// has nothing to do with Recstead: once as it should be, and once with each mistake that such a test is there to find.

/** @param release What the page does with the microphone after the recording. @param chunks The argument of MediaRecorder.start(). */
const recorder = (release: string, chunks = '') => `<!doctype html><html lang="en"><title>Recorder</title>
<button>Record</button><p role="alert" hidden></p><audio controls hidden></audio>
<script>
  const [button, problem, player] = ['button', 'p', 'audio'].map(name => document.querySelector(name));
  let recorder;
  button.onclick = async () => {
    if (recorder) { recorder.stop(); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (error) { problem.textContent = error.message; problem.hidden = false; return; }
    const forTheMeter = stream.clone();
    const chunks = [];
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = event => chunks.push(event.data);
    recorder.onstop = () => {
      ${release}
      recorder = undefined;
      button.textContent = 'Record';
      player.src = URL.createObjectURL(new Blob(chunks, { type: chunks[0].type }));
      player.hidden = false;
    };
    recorder.start(${chunks});
    button.textContent = 'Stop';
  };
</script></html>`;
const stop = (stream: string) => `for (const track of ${stream}.getTracks()) track.stop();`;
const BOTH = stop('stream') + stop('forTheMeter');

test('the files for Playwright on the testing page work in this engine, and find the mistakes that they are for', async ({ browserName }) => {
  test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.');
  const files = codeBlocks((await readFile('site/recipes/testing.md', 'utf8')).replaceAll('\r\n', '\n')).flatMap(({ code }) => {
    const path = /^\/\/ (playwright\.config\.ts|e2e\/\S+\.ts)$/m.exec(code.split('\n')[0] ?? '')?.[1];
    return path ? [{ path, code }] : [];
  });
  expect(files.map(({ path }) => path)).toEqual(['playwright.config.ts', 'e2e/microphone.ts', 'e2e/recorder.spec.ts']);

  /** Runs the files against this page, as a project of their own. */
  const run = async (page: string) => {
    const folder = await mkdtemp(join(tmpdir(), 'recstead-testing-'));
    const server = createServer((_request, response) => { response.setHeader('Content-Type', 'text/html; charset=utf-8').end(page); });
    try {
      await new Promise<void>(done => { server.listen(0, '127.0.0.1', done); });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No port');
      await symlink(resolve('node_modules'), join(folder, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
      for (const { path, code } of files) {
        await mkdir(dirname(join(folder, path)), { recursive: true });
        await writeFile(join(folder, path), code.replace('http://localhost:3000', `http://127.0.0.1:${address.port}`));
      }
      const env: NodeJS.ProcessEnv = { ...process.env, ...firefoxHome().env, NO_COLOR: '1' };
      // They would tell the inner run that it is a part of this one.
      for (const name of ['TEST_WORKER_INDEX', 'TEST_PARALLEL_INDEX', 'FORCE_COLOR']) delete env[name];
      const child = spawn(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--reporter=line', `--project=${browserName}`], { cwd: folder, env });
      let output = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', part => { output += String(part); });
      await new Promise(done => { child.on('close', done); });
      return output;
    } finally {
      server.close();
      await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  };
  const [good, forgotten, copy, endless] = await Promise.all([
    run(recorder(BOTH)),
    run(recorder(stop('forTheMeter'))),
    run(recorder(stop('stream'))),
    // Of the formats that the engines choose for sound, only Chromium's WebM loses its length in chunks.
    run(recorder(BOTH, '500')),
  ]);
  expect(good).toContain('2 passed');
  // The line that failed, and how the two tests ended.
  for (const output of [forgotten, copy]) expect(output).toMatch(/> \d+ \|\s+expect\(await microphone\.isOn\(\)\)\.toBe\(false\)[\s\S]*1 failed[\s\S]*1 passed/);
  if (browserName === 'chromium') expect(endless).toMatch(/Received: +Infinity[\s\S]*1 failed[\s\S]*1 passed/);
  else expect(endless).toContain('2 passed');
});
