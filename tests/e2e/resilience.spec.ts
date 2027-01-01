import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Page } from '@playwright/test';
import { test, expect, meetingWav, transcribe, startButton, continueButton, restartButton, transcriptTexts, progressInStorage, download, blockAutosave, autosaveWarning } from './helpers';

const seg = (chunk: number) => [{ speaker: 'A', timestamp: '00:05', text: `第${chunk}段` }];
const keyInput = (page: Page) => page.getByLabel('API Key', { exact: true });
const storedKey = (page: Page) => page.evaluate(() => localStorage.getItem('gemini_api_key'));

test.describe('停止後的修改', () => {
  test('改完馬上按「繼續轉錄」，修改不會被蓋掉', async ({ page, openApp, gemini }) => {
    let hang = true;
    gemini.handler = chunk => (chunk < 2 || !hang ? seg(chunk) : 'hang');
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    await startButton(page).click();
    await expect(page.locator('textarea')).toHaveCount(2);
    await page.getByRole('button', { name: '停止轉錄' }).click();
    await page.locator('textarea').first().fill('使用者修改過');
    await page.getByRole('button', { name: '刪除這一句' }).nth(1).click();
    hang = false;
    await continueButton(page).click();
    await expect(restartButton(page)).toBeVisible({ timeout: 60_000 });
    expect(await transcriptTexts(page)).toEqual(['使用者修改過', '第2段']);
  });

  test('改完重新整理頁面再續傳，修改也還在', async ({ page, openApp, gemini, dialogs }) => {
    dialogs.allowLeave = true;
    let hang = true;
    gemini.handler = chunk => (chunk === 0 || !hang ? seg(chunk) : 'hang');
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    await startButton(page).click();
    await expect(page.locator('textarea')).toHaveCount(1);
    await page.getByRole('button', { name: '停止轉錄' }).click();
    await page.locator('textarea').first().fill('使用者修改過');
    await expect.poll(async () => (await progressInStorage(page)).transcripts[0].text).toBe('使用者修改過');
    await page.reload();
    hang = false;
    await page.setInputFiles('input[type=file]', meetingWav());
    await continueButton(page).click();
    await expect(restartButton(page)).toBeVisible({ timeout: 60_000 });
    expect(await transcriptTexts(page)).toEqual(['使用者修改過', '第1段', '第2段']);
  });

  test('完成的段落剛好沒有說話聲，停止後仍從中斷處接著做', async ({ page, openApp, gemini }) => {
    let hang = true;
    gemini.handler = chunk => (chunk === 0 ? [] : hang ? 'hang' : seg(chunk));
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    await startButton(page).click();
    await expect(page.getByText(/已完成 1 \/ 3 段/)).toBeVisible();
    await page.getByRole('button', { name: '停止轉錄' }).click();
    await expect(page.getByText(/已完成的段落都已保存/)).toBeVisible();
    hang = false;
    gemini.requests.length = 0;
    await continueButton(page).click();
    await expect(restartButton(page)).toBeVisible({ timeout: 60_000 });
    expect(gemini.requests.sort()).toEqual([1, 2]); // 第 0 段不重送
  });
});

test('轉錄別的檔案，不影響另一個檔案未完成的進度', async ({ page, openApp, dialogs }) => {
  dialogs.allowLeave = true;
  await openApp({ progress: { fileName: '重要會議.mp3', fileSize: 5, processedChunks: 7, completedChunks: [0, 1, 2, 3, 4, 5, 6], totalChunks: 12, timestamp: Date.now(), transcripts: [{ speaker: 'A', timestamp: '0', startTimeSeconds: 1, text: 'x' }] } });
  await transcribe(page);
  expect((await progressInStorage(page, '重要會議.mp3')).processedChunks).toBe(7);
  await page.reload();
  await expect(page.getByText(/重要會議\.mp3/)).toBeVisible();
  await expect(page.getByText(/已完成 7 \/ 12 段/)).toBeVisible();
});

test.describe('模型回傳的內容不完整', () => {
  test('時間看不懂或超出音訊長度的句子都保留', async ({ page, openApp, gemini }) => {
    gemini.shiftTimestamps = false;
    gemini.handler = chunk => (chunk === 1
      ? [{ speaker: 'A', timestamp: '???', text: '時間看不懂' }, { speaker: 'A', timestamp: '01:00', text: '正常' }, { speaker: 'A', timestamp: '07:30', text: '超出長度' }]
      : [{ speaker: 'A', timestamp: '00:15', text: `c${chunk}` }]);
    await openApp();
    await transcribe(page);
    expect(await transcriptTexts(page)).toEqual(['c0', '時間看不懂', '正常', '超出長度', 'c2']);
  });

  test('沒有講者欄位時仍能下載', async ({ page, openApp, gemini }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    gemini.handler = chunk => [{ timestamp: '00:05', text: `第${chunk}段` }] as never;
    await openApp();
    await transcribe(page);
    const pending = page.waitForEvent('download');
    await download(page, '下載 SRT 字幕');
    expect(fs.readFileSync((await (await pending).path())!, 'utf8')).toContain('\n第0段\n');
    await page.getByRole('button', { name: '重新命名講者' }).click();
    await expect(page.getByLabel('未填講者 的新名稱')).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test('點進時間欄又離開不算修改，不會多問「還沒下載」', async ({ page, openApp, gemini, dialogs }) => {
  gemini.handler = () => [{ speaker: 'A', timestamp: '00:15.5', text: 'x' }];
  gemini.shiftTimestamps = false;
  await blockAutosave(page);
  await openApp();
  await transcribe(page);
  await expect(autosaveWarning(page)).toBeVisible();
  const pending = page.waitForEvent('download');
  await download(page, '下載 TXT');
  await pending;
  await page.getByLabel('開始時間').first().click();
  await page.getByLabel('開始時間').first().blur();
  await restartButton(page).click();
  await expect(page.getByText(/正在讀取音檔|轉錄中|準備開始/)).toBeVisible();
  expect(dialogs.last()).toContain('會再用');
  expect(dialogs.last()).not.toContain('還沒下載');
  // 打錯成離譜的時間會還原
  await expect(restartButton(page)).toBeVisible({ timeout: 60_000 });
  const time = page.getByLabel('開始時間').first();
  await time.fill('99999:00:00');
  await time.press('Enter');
  await expect(time).toHaveValue('00:15');
});

test('用輸入法選字時按 Enter 不會提早送出；選完再按才套用', async ({ page, openApp }) => {
  await openApp();
  await transcribe(page);
  await page.getByRole('button', { name: '重新命名講者' }).click();
  const input = page.getByLabel('講者 1 的新名稱');
  await input.fill('ㄨㄤ');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
  await input.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true }); // Safari
  await expect(input).toBeFocused();
  await expect(page.getByRole('status')).toHaveCount(0);
  await input.fill('王經理');
  await input.press('Enter');
  await expect(page.getByRole('status')).toContainText('改名為「王經理」');
});

test.describe('連線與權限', () => {
  test('斷網時整輪暫停，不會把每一段都標成失敗；恢復後可以繼續', async ({ page, context, openApp, gemini }) => {
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav(1800)); // 6 段
    const offline = (route: import('@playwright/test').Route) => route.abort('internetdisconnected');
    await page.route('**/*generateContent*', offline);
    await context.setOffline(true);
    await startButton(page).click();
    await expect(page.getByText('網路連線中斷。恢復連線後按「開始轉錄」。')).toBeVisible({ timeout: 40_000 });
    await expect(page.locator('textarea')).toHaveCount(0);
    await context.setOffline(false);
    await page.unroute('**/*generateContent*', offline);
    await startButton(page).click();
    await expect(restartButton(page)).toBeVisible({ timeout: 60_000 });
    expect(new Set(gemini.requests).size).toBe(6);
  });

  for (const [name, error, text] of [
    ['Key 設了使用限制', { code: 403, message: 'Requests from referer https://example.com/ are blocked.', status: 'PERMISSION_DENIED' }, /沒有使用權限.*右上角的「API Key」/],
    ['地區不支援', { code: 400, message: 'User location is not supported for the API use.', status: 'FAILED_PRECONDITION' }, /沒有在您目前的地區提供 Gemini API/],
  ] as const) {
    test(`${name}：說明原因並暫停，不重試`, async ({ page, openApp, gemini }) => {
      gemini.handler = () => ({ error });
      await openApp();
      await page.setInputFiles('input[type=file]', meetingWav(1800));
      await startButton(page).click();
      await expect(page.getByText(text)).toBeVisible();
      expect(gemini.requests.length).toBeLessThanOrEqual(3);
    });
  }
});

test.describe('瀏覽器儲存空間', () => {
  test('網站資料被封鎖時頁面仍能打開，輸入 API Key 後可以轉錄', async ({ page, gemini, dialogs }) => {
    void gemini; void dialogs;
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } }));
    await page.goto('./');
    await page.getByRole('button', { name: '設定 API Key' }).click();
    await keyInput(page).fill('test-key-1234');
    await page.getByRole('button', { name: '儲存' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await transcribe(page);
    expect(await transcriptTexts(page)).toEqual(['第0段', '第1段', '第2段']);
    expect(errors).toEqual([]);
  });

  test('空間滿了存不進去：停止後仍能從中斷處繼續', async ({ page, openApp, gemini }) => {
    let hang = true;
    gemini.handler = chunk => (chunk === 0 || !hang ? seg(chunk) : 'hang');
    await openApp();
    await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; });
    await page.setInputFiles('input[type=file]', meetingWav());
    await startButton(page).click();
    await expect(page.locator('textarea')).toHaveCount(1);
    await page.getByRole('button', { name: '停止轉錄' }).click();
    hang = false;
    gemini.requests.length = 0;
    await continueButton(page).click();
    await expect(restartButton(page)).toBeVisible({ timeout: 60_000 });
    expect(gemini.requests.sort()).toEqual([1, 2]);
    expect(await transcriptTexts(page)).toHaveLength(3);
  });
});

test.describe('API Key 視窗', () => {
  test('確認期間按取消，不會儲存', async ({ page, openApp }) => {
    await openApp();
    let release = () => {};
    await page.route('**/models?**', async route => {
      await new Promise<void>(resolve => { release = resolve; });
      await route.fulfill({ contentType: 'application/json', body: '{"models":[]}' }).catch(() => {});
    });
    await page.locator('header button').click();
    await keyInput(page).fill('cancelled-key-0000');
    const sent = page.waitForRequest('**/models?**');
    await page.getByRole('button', { name: '儲存' }).click();
    await sent;
    await page.keyboard.press('Escape');
    const answered = page.waitForResponse('**/models?**');
    release();
    await answered;
    await page.waitForTimeout(300);
    expect(await storedKey(page)).toBe('test-key-1234');
    // 重新打開：Key 是遮住的，按鈕也沒有卡在「確認中」
    await page.locator('header button').click();
    await expect(keyInput(page)).toHaveValue('test-key-1234');
    await expect(page.getByRole('button', { name: '儲存' })).toBeEnabled();
  });

  test('全形字或中文：直接說明，不儲存', async ({ page, openApp }) => {
    await openApp();
    await page.locator('header button').click();
    await keyInput(page).fill('ＡＩｚａ全形');
    await page.getByRole('button', { name: '儲存' }).click();
    await expect(page.getByRole('alert')).toContainText('只會有半形英文、數字和符號');
    expect(await storedKey(page)).toBe('test-key-1234');
  });

  test('選取文字拖到視窗外放開不會關閉；Tab 留在視窗裡；關閉後焦點回到按鈕、Key 重新遮住', async ({ page, openApp }) => {
    await openApp();
    await page.locator('header button').click();
    const box = (await keyInput(page).boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(5, 300);
    await page.mouse.up();
    await expect(page.getByRole('dialog')).toBeVisible();
    for (const key of ['Tab', 'Shift+Tab']) {
      for (let i = 0; i < 9; i++) {
        await page.keyboard.press(key);
        expect(await page.evaluate(() => !!document.activeElement?.closest('[role=dialog]'))).toBe(true);
      }
    }
    await page.getByRole('button', { name: '顯示 API Key' }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('header button')).toBeFocused();
    await page.locator('header button').click();
    await expect(keyInput(page)).toHaveAttribute('type', 'password');
  });
});

test('沒有 API Key 時選了檔案：說明為什麼不能開始', async ({ page, openApp }) => {
  await openApp({ apiKey: null });
  await page.setInputFiles('input[type=file]', meetingWav());
  await expect(startButton(page)).toBeDisabled();
  await expect(page.getByText('請先按右上角的「設定 API Key」，才能開始轉錄。')).toBeVisible();
});

test('沒有空格的長檔名、長文字，在各種寬度都不會撐破版面', async ({ page, openApp, gemini }) => {
  gemini.handler = chunk => [{ speaker: 'A', timestamp: '00:05', text: 'x'.repeat(200) }, { speaker: 'B', timestamp: '00:09', text: `第${chunk}段` }];
  const file = path.join(os.tmpdir(), 'gtm-e2e', `${'verylongfilename_'.repeat(8)}.wav`);
  if (!fs.existsSync(file)) fs.copyFileSync(meetingWav(), file);
  await openApp();
  await transcribe(page, file);
  await page.getByRole('button', { name: '重新命名講者' }).click();
  for (const width of [320, 360, 390, 768, 1024, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `寬度 ${width}`).toBeLessThanOrEqual(width);
  }
});

test('只有檔頭、沒有聲音的 WAV：說明無法讀取，不送空的音訊', async ({ page, openApp, gemini }) => {
  await openApp();
  await page.setInputFiles('input[type=file]', { name: 'header-only.wav', mimeType: 'audio/wav', buffer: fs.readFileSync(meetingWav()).subarray(0, 44) });
  await startButton(page).click();
  await expect(page.getByText('無法讀取音檔', { exact: true })).toBeVisible();
  expect(gemini.requests).toEqual([]);
});

test('選檔後檔案被換掉（例如雲端硬碟同步）：請使用者重新選擇，重選後可以轉錄', async ({ page, openApp }) => {
  const file = path.join(os.tmpdir(), 'gtm-e2e', `replaced-${process.pid}.wav`);
  fs.copyFileSync(meetingWav(), file);
  await openApp();
  await page.setInputFiles('input[type=file]', file);
  await expect(page.getByText(/長度 11:00/)).toBeVisible();
  fs.copyFileSync(meetingWav(), `${file}.new`);
  fs.renameSync(`${file}.new`, file);
  await startButton(page).click();
  await expect(page.getByText(/讀不到這個檔案.*請重新選擇一次檔案/)).toBeVisible();
  await transcribe(page, file);
  fs.unlinkSync(file);
});
