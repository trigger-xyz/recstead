import { expect, test, type Locator } from '@playwright/test';
import { tabKey } from './application.js';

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
    await expect(page.locator('.instrument')).toHaveAttribute('inert');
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

test('the search has a name, and closing it leads back to where it was opened', async ({ page }) => {
  await page.goto('');
  const opener = page.getByRole('button', { name: 'Search', exact: true });
  await opener.press('Enter');
  const search = page.getByRole('dialog', { name: 'Search the documentation' });
  await expect(search.getByRole('searchbox', { name: 'Search the documentation' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(search).toBeHidden();
  await expect(opener).toBeFocused();
});

test('on a small screen the closed menu of a section takes no focus', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('guide/start');
  const inside = page.locator('.VPSidebar').getByRole('link', { name: 'Integration guide' });
  await expect(inside).toBeHidden();
  const outside: string[] = [];
  for (let presses = 0; presses < 20; presses++) {
    await page.keyboard.press(tabKey(browserName));
    const missed = await page.evaluate(() => {
      const { activeElement: element } = document;
      const place = element?.getBoundingClientRect();
      // The link that skips the navigation shows up when it is reached.
      return element && place && element !== document.body && (place.right <= 0 || place.left >= innerWidth) ? element.textContent : null;
    });
    if (missed !== null) outside.push(missed);
  }
  expect(outside).toEqual([]);
  await page.getByRole('button', { name: 'All pages' }).click();
  await expect(inside).toBeVisible();
  await inside.click();
  await expect(page.locator('main h1')).toContainText('Integration guide');
});

test('the controls of the home page stay on a small screen, also with wide text spacing', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('');
  const controls = {
    record: page.getByRole('region', { name: 'Recorder' }).getByRole('button', { name: 'Record', exact: true }),
    copy: page.getByRole('button', { name: 'Copy install command' }),
    start: page.getByRole('link', { name: 'Get started' }),
    search: page.getByRole('button', { name: 'Search', exact: true }),
    menu: page.locator('.VPNavBarHamburger'),
  };
  const check = async () => {
    for (const control of Object.values(controls)) {
      await control.scrollIntoViewIfNeeded();
      await expect(control).toBeInViewport({ ratio: 0.99 });
    }
  };
  await check();
  // What people may set for themselves: https://www.w3.org/TR/WCAG22/#text-spacing
  await page.addStyleTag({ content: '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }' });
  await check();
});

test('the symbols in the header stay visible in the colours of a high-contrast theme', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium can imitate such a theme here.');
  await page.emulateMedia({ forcedColors: 'active' });
  /** How many different colours the browser draws there. */
  const colours = async (control: Locator) => {
    const picture = (await control.screenshot()).toString('base64');
    return page.evaluate(async picture => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(picture), char => char.charCodeAt(0))]));
      const brush = new OffscreenCanvas(image.width, image.height).getContext('2d');
      if (!brush) throw new Error('No canvas');
      brush.drawImage(image, 0, 0);
      return new Set(new Uint32Array(brush.getImageData(0, 0, image.width, image.height).data.buffer)).size;
    }, picture);
  };
  await page.goto('');
  for (const symbol of ['.VPNavBarSocialLinks a', '.VPSwitchAppearance .check', '.recorder .primary > span']) expect(await colours(page.locator(symbol).first()), symbol).toBeGreaterThan(1);
  await page.setViewportSize({ width: 320, height: 720 });
  for (const symbol of ['.VPNavBarSearchButton', '.VPNavBarHamburger']) expect(await colours(page.locator(symbol).first()), symbol).toBeGreaterThan(1);
});

test('a missing page says so, also if its scripts do not load', async ({ page }) => {
  await page.goto('missing/child');
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toHaveCount(1);
  await expect(page.locator('.fallback')).toBeHidden();
  await page.route('**/*.js', route => route.abort());
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to Recstead' }).click();
  await expect(page.getByText('npm install recstead', { exact: true })).toBeVisible();
});
