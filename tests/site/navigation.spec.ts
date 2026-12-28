import { expect, test } from '@playwright/test';

test('the install command copies and the two examples switch from the keyboard', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (value: string) => { document.documentElement.dataset.copied = value; },
    } });
  });
  await page.goto('');
  const copy = page.getByRole('button', { name: 'Copy install command' });
  await copy.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-copied', 'npm install recstead');
  await expect(page.getByRole('status').filter({ hasText: 'Copied' })).toBeVisible();
  await page.getByRole('radio', { name: 'React' }).press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'TypeScript' })).toBeChecked();
  await expect(page.locator('pre').filter({ hasText: 'createRecorder' })).toBeVisible();
  await expect(page.locator('pre').filter({ hasText: 'useRecorder' })).toBeHidden();
});

test('the sections open at lists of choices, including on a small screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('');
  for (const [section, path] of [['Components', 'components/voice-input'], ['Recipes', 'recipes/voice-notes'], ['Problems', 'problems/no-duration']] as const) {
    await page.locator('.VPNavBarHamburger').click();
    await page.getByRole('navigation', { name: 'Main Navigation' }).getByRole('link', { name: section, exact: true }).click();
    const choice = page.locator(`main a[href$="/${path.split('/')[1]}"]`).first();
    await expect(choice).toBeVisible();
    await choice.click();
    await expect(page).toHaveURL(new RegExp(`/${path}$`));
    await expect(page.locator('main h1')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  }
});

test('the recorder is there before its script, and install, code and documentation links work without scripts', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, javaScriptEnabled: false });
  try {
    await page.goto('');
    await expect(page.locator('.recorder-host')).toContainText('Microphone off00:00.0Record');
    await expect(page.locator('.recorder-host noscript p')).toBeVisible();
    await expect(page.getByText('npm install recstead', { exact: true })).toBeVisible();
    await expect(page.locator('pre').filter({ hasText: 'useRecorder' })).toBeVisible();
    await page.getByText('TypeScript', { exact: true }).click();
    await expect(page.locator('pre').filter({ hasText: 'createRecorder' })).toBeVisible();
    await page.getByRole('link', { name: 'Get started' }).click();
    await expect(page.locator('main h1')).toContainText('Getting started');
  } finally { await page.close(); }
});

test('search finds a browser error using only files from this site', async ({ page, baseURL }) => {
  const elsewhere: string[] = [];
  page.on('request', request => {
    if (/^https?:/.test(request.url()) && !request.url().startsWith(baseURL ?? '')) elsewhere.push(request.url());
  });
  await page.goto('');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('searchbox').fill('NotAllowedError');
  await page.locator('.result[href*="/problems/permission-errors"]').first().click();
  await expect(page.locator('main h1')).toContainText('NotAllowedError');
  expect(elsewhere).toEqual([]);
});
