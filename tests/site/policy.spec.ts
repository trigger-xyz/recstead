import { expect, test } from '@playwright/test';

// What the pages may load is in each of them, because GitHub Pages sends no headers of ours. See site/policy.mjs.

test('no page of the site breaks its own policy', async ({ page, baseURL }) => {
  const broken: string[] = [];
  await page.exposeFunction('report', (violation: string) => { broken.push(violation); });
  await page.addInitScript(() => {
    addEventListener('securitypolicyviolation', event => {
      (window as unknown as { report: (violation: string) => void }).report(`${location.pathname}: ${event.effectiveDirective} ${event.blockedURI}`);
    });
  });
  const addresses = [...(await (await page.request.get('sitemap.xml')).text()).matchAll(/<loc>https:\/\/[^/]+\/recstead\/([^<]*)<\/loc>/g)].map(([, path = '']) => path);
  expect(addresses.length).toBeGreaterThan(30);
  for (const path of [...addresses, 'missing', ...['voice-input', 'voice-recorder', 'use-silence', 'transcribe-in-browser'].map(name => `preview/index.html?component=${name}`)]) {
    await page.goto(path);
    // Everything after the policy obeys it, so nothing may come before.
    expect(await page.evaluate(() => [...document.head.children].slice(0, 2).some(tag => tag.getAttribute('http-equiv') === 'Content-Security-Policy')), path).toBe(true);
    await expect(page.locator('body')).not.toBeEmpty();
  }
  expect(broken).toEqual([]);
  // A page that somebody could put a script into would still not run it, nor send anything away.
  await page.goto('');
  expect(await page.evaluate(async () => {
    const script = document.createElement('script');
    script.textContent = 'document.title = "changed"';
    document.head.append(script);
    return [document.title === 'changed', await fetch('https://example.com/').then(() => true, () => false)];
  })).toEqual([false, false]);
  await expect.poll(() => broken.map(violation => violation.split(' ').slice(1).join(' ').replace(baseURL ?? '', ''))).toEqual(['script-src-elem inline', 'connect-src https://example.com/']);
});

test('the preview of speech in the browser may load its library, and scripts from nowhere else', async ({ page }) => {
  const asked: string[] = [];
  await page.route('https://cdn.jsdelivr.net/**', route => {
    asked.push(route.request().url());
    // A library that never gets the model.
    return route.fulfill({ contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' },
      body: 'export const env = {}; export class LogitsProcessor {} export class LogitsProcessorList {} export const pipeline = () => new Promise(() => {});' });
  });
  await page.goto('preview/index.html?component=transcribe-in-browser');
  await page.getByRole('button', { name: 'Download and try it' }).click();
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  await expect(page.getByText('Downloading the speech model', { exact: true })).toBeVisible();
  const [library = ''] = asked;
  expect(library).toMatch(/^https:\/\/cdn\.jsdelivr\.net\/npm\/@huggingface\/transformers@\d+\.\d+\.\d+\/dist\//);
  expect(await page.evaluate(library => Promise.all([library, library.replace('@huggingface/transformers', 'another')].map(address => import(address).then(() => true, () => false))), library)).toEqual([true, false]);
});
