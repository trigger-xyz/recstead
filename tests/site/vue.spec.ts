import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import type { Recorder } from '../../src/index.js';
import { codeBlocks } from '../../scripts/lib/docs.mjs';
import { assertReleased, captureFor, lacksNativeRecorder, observeCapture, playback, usesGeneratedSource } from '../browser/capture.js';

declare global {
  interface Window { vueTest: { shown: { value: boolean }; url: () => string | undefined; recorder: () => Recorder; unmount: () => void; outside: () => { recorder: Recorder; stop: () => void } } }
}

test.beforeEach(async ({ page, browserName }) => {
  test.skip(lacksNativeRecorder(browserName), 'This build has no MediaRecorder.');
  await observeCapture(page, usesGeneratedSource(browserName));
  await page.goto('recipes/vue');
});

test('the page for Vue shows the code that it runs', async ({ page }) => {
  const shown = codeBlocks(await readFile('site/recipes/vue.md', 'utf8')).map(({ code }) => code.trim());
  const used = (await Promise.all(['useRecorder.ts', 'VoiceRecorder.vue'].map(name => readFile(`site/demo/vue/${name}`, 'utf8')))).map(code => code.trim());
  expect(shown).toContain(`// composables/useRecorder.ts\n${used[0]}`);
  expect(shown).toContain(`<!-- components/VoiceRecorder.vue -->\n${used[1]?.replace("'./useRecorder'", "'../composables/useRecorder'")}`);
  await expect(page.locator('main .voice-recorder').getByRole('button')).toHaveText('Record');
});

test('the recorder for Vue records, plays and lets go of the microphone', async ({ page }) => {
  const recorder = page.locator('main .voice-recorder');
  const button = (name: string) => recorder.getByRole('button', { name, exact: true });
  await button('Record').click();
  await expect(button('Stop')).toBeVisible();
  await captureFor(page, 1_500);
  await button('Stop').click();
  await expect(button('Record')).toBeVisible();
  await assertReleased(page);
  const player = recorder.locator('audio');
  await player.evaluate(element => { element.setAttribute('aria-label', 'What Vue plays'); });
  expect(await playback(page, 'What Vue plays')).toMatchObject({ ended: true, replayed: true });
  const first = await player.getAttribute('src');

  // The next recording takes the place of the first, whose address is given back.
  await button('Record').click();
  await expect(player).toHaveCount(0);
  await expect(button('Stop')).toBeVisible();
  expect(await page.evaluate(url => fetch(url ?? '').then(() => 'there', () => 'gone'), first)).toBe('gone');

  // Following a link in the application ends the recording.
  await page.evaluate(() => { document.querySelector<HTMLAnchorElement>('.VPSidebar a[href$="/recipes/wav"]')?.click(); });
  await expect(page).toHaveURL(/\/recipes\/wav$/);
  await assertReleased(page);
});

test('the recorder for Vue says what went wrong', async ({ page }) => {
  const recorder = page.locator('main .voice-recorder');
  await page.evaluate(() => { window.captureTest.mode = 'deny'; });
  await recorder.getByRole('button').click();
  await expect(recorder.getByRole('alert')).not.toBeEmpty();
  await page.evaluate(() => { window.captureTest.mode = 'normal'; });
  await recorder.getByRole('button').click();
  await expect(recorder.getByRole('alert')).toHaveCount(0);
  await expect(recorder.getByRole('button')).toHaveText('Stop');
});

test('the recorder for Vue waits for the answer of the browser', async ({ page }) => {
  const button = page.locator('main .voice-recorder').getByRole('button');
  await page.evaluate(() => { window.captureTest.mode = 'defer'; });
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveText('One moment…');
  // It says that it is disabled, and keeps the keyboard's focus.
  await expect(button).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(button).toHaveText('One moment…');
  await expect(button).toBeFocused();
  await page.evaluate(() => window.captureTest.grant());
  await expect(button).toHaveText('Stop');
  expect(await page.evaluate(() => window.captureTest.requests)).toBe(1);
});

test('the composable for Vue ends with its component, and <KeepAlive> keeps only a finished recording', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', error => { problems.push(error.message); });
  page.on('console', message => { if (['warning', 'error'].includes(message.type())) problems.push(message.text()); });
  const { outputFiles: [script] } = await build({
    bundle: true, write: false, format: 'iife', alias: { recstead: resolve('dist/index.js') },
    define: { 'process.env.NODE_ENV': '"development"', __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false', __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false' },
    stdin: { resolveDir: resolve('site'), loader: 'ts', contents: `
      import { createApp, effectScope, h, KeepAlive, ref } from 'vue';
      import { useRecorder } from './demo/vue/useRecorder';
      let made;
      const Component = { setup() { made = useRecorder(); return () => h('p', made.snapshot.value.status); } };
      const shown = ref(true);
      const app = createApp(() => h(KeepAlive, () => (shown.value ? h(Component) : null)));
      app.mount(document.body.appendChild(document.createElement('div')));
      window.vueTest = {
        shown, recorder: () => made.recorder, url: () => made.url.value, unmount: () => { app.unmount(); },
        outside: () => { const scope = effectScope(); return { ...scope.run(() => useRecorder()), stop: () => { scope.stop(); } }; },
      };` },
  });
  // The policy of the site lets only files of its own run.
  await page.route('**/composable.js', route => route.fulfill({ contentType: 'text/javascript', body: script?.text ?? '' }));
  await page.addScriptTag({ url: new URL('composable.js', page.url()).href });
  const status = () => page.evaluate(() => window.vueTest.recorder().getSnapshot().status);
  const start = () => page.evaluate(async () => { await window.vueTest.recorder().start(); });
  const show = (shown: boolean) => page.evaluate(shown => { window.vueTest.shown.value = shown; }, shown);

  // Out of sight, it does not listen.
  await start();
  await captureFor(page, 300);
  await show(false);
  await assertReleased(page);
  expect(await status()).toBe('idle');

  // A finished recording is there when the user comes back.
  await show(true);
  await start();
  await captureFor(page, 500);
  await page.evaluate(() => window.vueTest.recorder().stop());
  await show(false);
  await page.waitForTimeout(100);
  await show(true);
  expect(await status()).toBe('ready');
  expect(await page.evaluate(async () => (await (await fetch(window.vueTest.url() ?? '')).blob()).size)).toBeGreaterThan(0);

  await start();
  await page.evaluate(() => { window.vueTest.unmount(); });
  await assertReleased(page);
  expect(await status()).toBe('disposed');

  // It also works in a scope that belongs to no component.
  await page.evaluate(async () => { const { recorder, stop } = window.vueTest.outside(); await recorder.start(); stop(); });
  await assertReleased(page);
  expect(problems).toEqual([]);
});
