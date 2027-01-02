import fs from 'node:fs';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { Page } from '@playwright/test';
import { test, expect, meetingWav, startButton, transcribe, download, blockAutosave, autosaveWarning, openSettings } from './helpers';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

test.describe('安裝與離線', () => {
  test.use({ serviceWorkers: 'allow' });

  const ready = async (page: Page) => {
    await page.goto('./');
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    });
  };

  test('符合瀏覽器的安裝條件，圖示都讀得到', async ({ page, request }) => {
    await ready(page);
    const cdp = await page.context().newCDPSession(page);
    const manifest = await cdp.send('Page.getAppManifest');
    expect(manifest.errors).toEqual([]);
    const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
    // 測試用的瀏覽器是無痕模式，這一項和網站無關
    expect(installabilityErrors.map(e => e.errorId).filter(id => id !== 'in-incognito')).toEqual([]);
    const { icons } = JSON.parse(manifest.data!);
    for (const { src, sizes } of icons) {
      const png = await (await request.get(new URL(src, manifest.url).href)).body();
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(sizes);
    }
  });

  test('打開過一次之後，沒有網路也打得開', async ({ page, context }) => {
    await ready(page);
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole('heading', { name: '上傳錄音' })).toBeVisible();
    await page.setInputFiles('input[type=file]', meetingWav());
    await expect(page.getByText(/會分成 3 段/)).toBeVisible();
  });

  /** 模擬在安裝好的 App 裡（系統的分享一定是這樣打開） */
  const installed = (page: Page) => page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));

  /** 和手機系統的分享一樣：從網站外面用表單把檔案送進來 */
  const share = async (page: Page, file: { name: string; type: string; bytes: number[] } | null) => {
    await page.route('http://localhost:4173/other-app', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<form method="post" enctype="multipart/form-data" action="/gemini-Transcription-Master/share-target"><input type="file" name="file"></form>' }));
    await page.goto('http://localhost:4173/other-app');
    await page.evaluate(f => {
      const form = document.querySelector('form')!, input = form.querySelector('input')!;
      if (f) {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
        input.files = data.files;
      } else input.remove();
      form.submit();
    }, file);
    await expect(page.getByRole('heading', { name: '上傳錄音' })).toBeVisible();
  };
  const leftovers = (page: Page) => page.evaluate(async () => (await (await caches.open('gtm-shared')).keys()).length);

  test('從其他 App 分享錄音：自動選好、可以轉錄，瀏覽器裡不留檔案', async ({ page, gemini }) => {
    await installed(page);
    await ready(page);
    await page.evaluate(() => localStorage.setItem('gemini_api_key', 'test-key-1234'));
    const wav = fs.readFileSync(meetingWav());
    await share(page, { name: '語音 會議(1).wav', type: 'audio/wav', bytes: [...wav.subarray(0, 44 + 16000 * 5)] });
    await expect(page.getByText('語音 會議(1).wav')).toBeVisible();
    await expect(page.getByText(/從其他地方分享過來的，請確認/)).toBeVisible();
    expect(new URL(page.url()).search).toBe('');
    await expect.poll(() => leftovers(page)).toBe(0);
    await startButton(page).click();
    await expect(page.getByText('完成！', { exact: true })).toBeVisible({ timeout: 30_000 });
    expect(gemini.requests).toHaveLength(1);
  });

  for (const { name, port, policy, inApp } of [
    { name: '別的網站', port: 0, policy: 'origin', inApp: true },
    { name: '網址開頭和這裡一樣的網站', port: 41730, policy: 'origin', inApp: true },
    { name: '隱藏來源的網站（在一般分頁）', port: 0, policy: 'no-referrer', inApp: false },
  ]) test(`偽造的分享不收：${name}`, async ({ page }) => {
    if (inApp) await installed(page);
    await ready(page);
    const server = http.createServer((_, response) => {
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.setHeader('referrer-policy', policy);
      response.end('<form method="post" enctype="multipart/form-data" action="http://localhost:4173/gemini-Transcription-Master/share-target"><input type="file" name="file"></form>');
    });
    await new Promise<void>(resolve => server.listen(port, resolve));
    try {
      await page.goto(`http://localhost:${(server.address() as AddressInfo).port}/`);
      await page.evaluate(() => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(1000)], '假的會議.m4a', { type: 'audio/mp4' }));
        document.querySelector('input')!.files = data.files;
        document.querySelector('form')!.submit();
      });
      await expect(page.getByRole('alert')).toContainText('沒有收到分享的檔案');
      await expect(page.getByText('假的會議.m4a')).toHaveCount(0);
      expect(await leftovers(page)).toBe(0);
    } finally {
      server.close();
    }
  });

  test('分享時沒有檔案，或不是錄音：說明原因；重新整理後不再出現', async ({ page }) => {
    await installed(page);
    await ready(page);
    await share(page, null);
    await expect(page.getByRole('alert')).toContainText('沒有收到分享的檔案');
    await page.reload();
    await expect(page.getByRole('heading', { name: '上傳錄音' })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await share(page, { name: '筆記.txt', type: 'text/plain', bytes: [65] });
    await expect(page.getByRole('alert')).toContainText('不是音訊或影片檔');
    expect(await leftovers(page)).toBe(0);
  });
});

test('可以安裝時才顯示「安裝成 App」，按了開啟瀏覽器的安裝視窗', async ({ page, openApp }) => {
  await openApp();
  const button = page.getByRole('button', { name: '安裝成 App' });
  await expect(button).toHaveCount(0);
  await page.evaluate(() => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt: async () => { document.title = '已開啟安裝視窗'; } });
    window.dispatchEvent(event);
  });
  await button.click();
  await expect(page).toHaveTitle('已開啟安裝視窗');
  await expect(button).toHaveCount(0);
});

test('轉錄時不讓螢幕關閉，停止後放開；切走再回來會重新取得', async ({ page, openApp, gemini }) => {
  await page.addInitScript(() => {
    const state = { requested: 0, released: 0 };
    Object.assign(window, { wake: state });
    Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => { state.requested++; return { release: async () => { state.released++; } }; } } });
  });
  const wake = () => page.evaluate(() => (window as unknown as { wake: { requested: number; released: number } }).wake);
  gemini.handler = () => 'hang';
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  expect(await wake()).toEqual({ requested: 0, released: 0 });
  await startButton(page).click();
  await expect.poll(wake).toEqual({ requested: 1, released: 0 });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(async () => (await wake()).requested).toBe(2);
  await page.getByRole('button', { name: '停止轉錄' }).click();
  await expect.poll(async () => (await wake()).released).toBeGreaterThan(0);
});

test.describe('iPhone', () => {
  test.use({ userAgent: IPHONE, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test('說明怎麼加入主畫面；轉錄時提醒讓畫面留在最前面', async ({ page, openApp, gemini }) => {
    gemini.handler = () => 'hang';
    await openApp();
    await page.getByRole('button', { name: '安裝成 App' }).click();
    await expect(page.getByText(/加入主畫面/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.setInputFiles('input[type=file]', meetingWav());
    await startButton(page).click();
    await expect(page.getByText(/請讓這個畫面留在最前面/)).toBeVisible();
  });

  test('安裝後按下載會打開分享選單；取消不算已下載', async ({ page, openApp, dialogs }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { value: true });
      Object.assign(window, { shared: [], cancelShare: true });
      Object.assign(navigator, {
        canShare: () => true,
        share: async ({ files }: { files: File[] }) => {
          if ((window as unknown as { cancelShare: boolean }).cancelShare) throw new DOMException('cancelled', 'AbortError');
          (window as unknown as { shared: string[] }).shared.push(files[0].name, await files[0].text());
        },
      });
    });
    await blockAutosave(page);
    await openApp();
    await expect(page.getByRole('button', { name: '安裝成 App' })).toHaveCount(0);
    await transcribe(page);
    await expect(autosaveWarning(page)).toBeVisible();
    await download(page, '下載 SRT 字幕');
    dialogs.answer = false;
    await expect(page.getByRole('button', { name: '重新轉錄' })).toBeHidden(); // 手機上轉完後收在「檔案與設定」裡
    await openSettings(page);
    await page.getByRole('button', { name: '重新轉錄' }).click();
    await expect.poll(() => dialogs.last()).toContain('逐字稿還沒下載');

    await page.evaluate(() => { (window as unknown as { cancelShare: boolean }).cancelShare = false; });
    await download(page, '下載 SRT 字幕');
    await expect.poll(() => page.evaluate(() => (window as unknown as { shared: string[] }).shared[0])).toBe('meeting-660s.srt');
    await page.getByRole('button', { name: '重新轉錄' }).click();
    await expect.poll(() => dialogs.last()).toContain('會再用 3 次額度');
    expect(dialogs.last()).not.toContain('還沒下載');
  });
});
