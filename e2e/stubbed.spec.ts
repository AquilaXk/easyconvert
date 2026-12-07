import { expect, test } from '@playwright/test';
import {
  assertIcoBytes,
  captureAnchorDownload,
  makeValidIcoBuffer,
  makeValidPngBuffer,
  trackRuntimeErrors,
  uploadFileAndStartConvert,
} from './helpers';

const SMOKE_ROUTES = ['/', '/png-to-webp', '/pricing', '/api-docs', '/auth', '/ko', '/es', '/de', '/fr'] as const;

test.describe('Stubbed browser UI and conversion flows', () => {
  test('switches locales (/ <-> /ko) and toggles light/dark theme cleanly', async ({ page }) => {
    const tracker = trackRuntimeErrors(page);
    await page.goto('/');
    await expect(page.locator('#main-content')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    const footerLangButton = page.locator('footer nav button[aria-expanded]').first();
    await footerLangButton.click();
    const toKorean = page.locator('footer nav a[href="/ko"][lang="ko"]').first();
    await toKorean.click();
    await expect(page).toHaveURL(/\/ko$/);
    await expect(page.locator('html')).toHaveAttribute('lang', 'ko');

    await footerLangButton.click();
    const toEnglish = page.locator('footer nav a[href="/"][lang="en"]').first();
    await toEnglish.click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    const darkToggle = page.getByRole('banner').getByRole('button', { name: 'Switch to dark mode' });
    await darkToggle.click();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);

    const lightToggle = page.getByRole('banner').getByRole('button', { name: 'Switch to light mode' });
    await lightToggle.click();
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
    tracker.assertClean();
  });

  test('completes stubbed /api/convert conversion and renders downloadable bytes', async ({ page }) => {
    const tracker = trackRuntimeErrors(page);
    const stubIco = makeValidIcoBuffer();
    let apiConvertCalls = 0;

    await page.route('**/api/convert', async (route) => {
      apiConvertCalls += 1;
      await route.fulfill({
        status: 200,
        headers: {
          'content-type': 'image/x-icon',
          'content-disposition': 'attachment; filename="probe.ico"',
        },
        body: stubIco,
      });
    });

    await page.goto('/png-to-ico');
    await uploadFileAndStartConvert(page, {
      name: 'probe.png',
      mimeType: 'image/png',
      buffer: makeValidPngBuffer(),
    });

    const downloadLink = page.locator('a[download]').first();
    // iOS WebKit shows a link to a typed blob it can display instead of saving it; the link must hold an octet-stream blob.
    await expect(downloadLink).toBeVisible();
    await expect
      .poll(() => downloadLink.evaluate(async (a) => (await (await fetch((a as HTMLAnchorElement).href)).blob()).type))
      .toBe('application/octet-stream');
    const { suggestedFilename, bytes } = await captureAnchorDownload(page, downloadLink);
    expect(apiConvertCalls).toBe(1);
    expect(suggestedFilename).toBe('probe.ico');
    assertIcoBytes(bytes);
    expect(bytes).toEqual(stubIco);
    tracker.assertClean();
  });

  test('renders clean RFC 7807 error alert when /api/convert returns 400', async ({ page }) => {
    const tracker = trackRuntimeErrors(page, [/status of 400/]);
    await page.route('**/api/convert', async (route) => {
      await route.fulfill({
        status: 400,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          success: false,
          status: 400,
          code: 'invalid_options',
          detail: 'Invalid conversion options.',
        }),
      });
    });

    await page.goto('/png-to-ico');
    await uploadFileAndStartConvert(page, {
      name: 'bad-opts.png',
      mimeType: 'image/png',
      buffer: makeValidPngBuffer(),
    });

    const alert = page.locator('[role="alert"]').first();
    await expect(alert).toBeVisible();
    const alertText = (await alert.innerText()).trim();
    expect(alertText.length).toBeGreaterThan(0);
    expect(alertText).not.toMatch(/\bTypeError\b|\bat Object\b|node_modules/);
    await expect(page.locator('a[download]')).toHaveCount(0);
    tracker.assertClean();
  });

  test('renders key pages without pageerror or console errors', async ({ page }) => {
    const tracker = trackRuntimeErrors(page);
    for (const route of SMOKE_ROUTES) {
      await page.goto(route);
      await expect(page.locator('#main-content')).toBeVisible();
      await expect(page.locator('h1').first()).toBeVisible();
    }
    tracker.assertClean();
  });
});
