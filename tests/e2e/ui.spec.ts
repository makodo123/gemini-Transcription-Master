import { Page } from '@playwright/test';
import { test, expect, meetingWav, startButton, transcribe, openSettings, download, sleep, moreSettings } from './helpers';

const top = (page: Page, selector: string) => page.locator(selector).first().evaluate(e => e.getBoundingClientRect().top);

test.describe('上傳區收成一行', () => {
  test('開始轉錄後收起，展開後設定都還在；換成新檔案又展開', async ({ page, openApp, gemini }) => {
    let hang = true;
    gemini.handler = async chunk => (chunk === 0 || !hang ? [{ speaker: 'A', timestamp: '00:05', text: `c${chunk}` }] : 'hang');
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    const model = page.getByLabel('轉錄模型');
    await expect(model).toBeHidden();
    await moreSettings(page);
    await expect(model).toBeVisible();
    await startButton(page).click();
    await expect(page.locator('[data-segment]')).toHaveCount(1);
    await expect(model).toBeHidden();
    await expect(page.getByRole('heading', { name: 'meeting-660s.wav' })).toBeVisible();
    await expect(page.getByRole('button', { name: '停止轉錄' })).toBeVisible();
    await openSettings(page);
    await expect(model).toBeVisible();
    await expect(model).toBeDisabled();
    await page.getByRole('button', { name: '收起' }).click();
    await expect(model).toBeHidden();
    await page.getByRole('button', { name: '停止轉錄' }).click();
    hang = false;
    await page.getByRole('button', { name: '繼續轉錄' }).click();
    await expect(page.getByText('完成！', { exact: true })).toBeVisible();
    // 不用捲動就看得到逐字稿
    expect(await top(page, '[data-segment]')).toBeLessThan(720);
    await page.setInputFiles('input[type=file]', meetingWav(900));
    await expect(model).toBeVisible();
  });

  test('出錯時自動展開，因為常常要改選模型', async ({ page, openApp, gemini }) => {
    gemini.handler = async chunk => (chunk === 0 ? [{ speaker: 'A', timestamp: '00:05', text: 'c0' }] : { error: { code: 400, message: 'API key not valid', status: 'INVALID_ARGUMENT' } });
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    await startButton(page).click();
    await expect(page.getByText('已暫停', { exact: true })).toBeVisible();
    await expect(page.getByLabel('轉錄模型')).toBeVisible();
  });

  test('收起來時選到不能用的檔案，仍看得到原因', async ({ page, openApp }) => {
    await openApp();
    await transcribe(page);
    await page.setInputFiles('input[type=file]', { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('a') });
    await expect(page.getByRole('alert')).toContainText('不是音訊或影片檔');
  });
});

test('下載選單：點外面或按 Esc 關閉，選了之後也關閉', async ({ page, openApp }) => {
  await openApp();
  await transcribe(page);
  const button = page.getByRole('button', { name: '下載', exact: true }), item = page.getByRole('button', { name: '下載 TXT' });
  await button.click();
  await expect(item).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(item).toHaveCount(0);
  await expect(button).toBeFocused();
  await button.click();
  await page.getByRole('heading', { name: '逐字稿結果' }).click();
  await expect(item).toHaveCount(0);
  const saved = page.waitForEvent('download');
  await download(page, '下載 TXT');
  expect((await saved).suggestedFilename()).toBe('meeting-660s.txt');
  await expect(item).toHaveCount(0);
});

test('電腦：工具列只有一行，一個字的句子不佔太多高度', async ({ page, openApp, gemini }) => {
  gemini.handler = () => [{ speaker: '講者 1', timestamp: '00:05', text: '對。' }, { speaker: '講者 2', timestamp: '00:08', text: '好。' }];
  await openApp();
  await transcribe(page);
  expect(await page.locator('.sm\\:sticky').evaluate(e => (e as HTMLElement).offsetHeight)).toBeLessThan(60);
  expect(await page.locator('[data-segment]').first().evaluate(e => (e as HTMLElement).offsetHeight)).toBeLessThan(45);
  const colors = await page.getByLabel('講者', { exact: true }).evaluateAll(is => is.map(i => getComputedStyle(i).color));
  expect(colors[0]).not.toBe(colors[1]);
  expect(colors[2]).toBe(colors[0]);
});

test.describe('手機', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test('按鈕夠大、內文用滿寬度、開始後看得到進度', async ({ page, openApp, gemini }) => {
    let hang = true;
    gemini.handler = async chunk => (chunk === 0 || !hang ? [{ speaker: '講者 1', timestamp: '00:05', text: '這是一段測試的內容' }, { speaker: '講者 2', timestamp: '00:09', text: '好。' }] : 'hang');
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    await page.getByRole('button', { name: /填寫講者/ }).click();
    await moreSettings(page);
    await page.getByRole('button', { name: /填寫專有名詞/ }).click();
    await startButton(page).tap();
    await expect(page.getByText(/轉錄中：已完成 1 \/ 3 段/)).toBeInViewport();
    await page.getByRole('button', { name: '停止轉錄' }).tap();
    hang = false;
    await sleep(800); // 按鈕在同一個位置，太快會被當成連點而不處理
    await page.getByRole('button', { name: '繼續轉錄' }).tap();
    await expect(page.getByText('完成！', { exact: true })).toBeVisible();
    await sleep(300);
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const small = await page.locator('button').evaluateAll(bs => bs.map(b => [b.getAttribute('aria-label') ?? b.textContent, (b as HTMLElement).offsetWidth, (b as HTMLElement).offsetHeight] as const).filter(([, w, h]) => w > 0 && (w < 40 || h < 40)));
      expect(small).toEqual([]);
      expect(await page.locator('textarea[aria-label="逐字稿內容"]').first().evaluate(t => t.clientWidth)).toBeGreaterThan(width * 0.75);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    // 小於 16px 時 iPhone 一點輸入框就會放大整頁
    expect(await page.locator('input:not([type=checkbox]):not([type=file]), textarea, select').evaluateAll(es => es.filter(e => parseFloat(getComputedStyle(e).fontSize) < 16).length)).toBe(0);
  });
});

test.describe('深色模式', () => {
  test.use({ colorScheme: 'dark' });
  test('跟著系統切換，文字看得清楚', async ({ page, openApp }) => {
    await openApp();
    await transcribe(page);
    /** 文字和實際底色的對比（WCAG） */
    const contrast = (selector: string) => page.locator(selector).first().evaluate(el => {
      const rgb = (c: string) => c.match(/[\d.]+/g)!.map(Number);
      const luminance = (c: number[]) => c.slice(0, 3).map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      let node: Element | null = el;
      while (node && rgb(getComputedStyle(node).backgroundColor)[3] === 0) node = node.parentElement;
      const [a, b] = [luminance(rgb(getComputedStyle(el).color)), luminance(rgb(getComputedStyle(node!).backgroundColor))].sort((x, y) => y - x);
      return { ratio: (a + 0.05) / (b + 0.05), dark: b < 0.1 };
    });
    for (const selector of ['h1', '[data-segment] textarea', '[data-segment] input', 'footer a', 'section p']) {
      const { ratio, dark } = await contrast(selector);
      expect(dark, selector).toBe(true);
      expect(ratio, selector).toBeGreaterThanOrEqual(4.5);
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(248, 250, 252)');
  });
});
