import { defineConfig } from '@playwright/test';
import { firefoxHome } from './scripts/lib/firefox.mjs';

if (!process.env.RECSTEAD_TEST_URL) throw new Error('Run npm run test:browser to test an installed package.');
// One server for each parallel worker, which also loads this file.
const servers = process.env.RECSTEAD_TEST_URL.split(' ');
const target = process.env.RECSTEAD_TEST_PUBLISHED ? 'published' : 'candidate';
const testMicrophone = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'];
export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: servers.length > 1,
  workers: servers.length,
  // A focused run would still write an evidence record, so test.only always fails.
  forbidOnly: true,
  retries: 0,
  // This only ends a test that hangs. Some take 40 seconds on a fast computer, and GitHub's Intel Macs are up to three times slower.
  timeout: 180_000,
  // A busy machine can hold a browser up for more than the usual five seconds, for example when it starts to decode.
  expect: { timeout: 15_000 },
  outputDir: '.artifacts/browser-results',
  reporter: [['list'], ['json', { outputFile: `.artifacts/browser-${target}-results.json` }]],
  use: {
    baseURL: servers[Number(process.env.TEST_PARALLEL_INDEX ?? 0)],
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // Each engine records through its own native MediaRecorder. Chromium and Firefox
  // generate microphone input themselves; the WebKit build has no capture device,
  // so tests/browser/capture.ts supplies a generated tone at acquisition there.
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', launchOptions: { args: testMicrophone } } },
    // The browser people install, with its own codecs, when this machine has it.
    { name: 'chrome', use: { browserName: 'chromium', channel: 'chrome', launchOptions: { args: testMicrophone } } },
    { name: 'firefox', use: { browserName: 'firefox', launchOptions: { ...firefoxHome(), firefoxUserPrefs: {
      'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true,
      'media.autoplay.default': 0, 'media.autoplay.blocking_policy': 0, 'media.autoplay.block-webaudio': false } } } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});
