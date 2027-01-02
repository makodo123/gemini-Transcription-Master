import fs from 'node:fs';
import { test, expect, meetingWav, startButton, sleep, moreSettings } from './helpers';

test.describe('首次開啟', () => {
  test('沒有 API Key 時：醒目的「設定 API Key」、使用步驟與隱私說明', async ({ page, openApp }) => {
    await openApp({ apiKey: null });
    await expect(page.getByRole('button', { name: '設定 API Key' })).toBeVisible();
    await expect(page.getByText('使用步驟')).toBeVisible();
    await expect(page.getByText('直接傳送給 Google Gemini 轉錄')).toBeVisible();
    await expect(startButton(page)).toBeDisabled();
  });
});

test.describe('選擇音檔', () => {
  test('拖曳到上傳區可以選檔；拖到上傳區外放開不會離開頁面', async ({ page, openApp }) => {
    await openApp();
    const bytes = fs.readFileSync(meetingWav()).subarray(0, 44 + 16000).toString('base64');
    const dataTransfer = await page.evaluateHandle(b64 => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], 'dropped.wav', { type: 'audio/wav' }));
      return dt;
    }, bytes);
    const zone = page.getByRole('button', { name: /點擊選擇，或把音檔/ });
    await zone.dispatchEvent('dragover', { dataTransfer });
    await zone.dispatchEvent('drop', { dataTransfer });
    await expect(page.getByText('dropped.wav')).toBeVisible();

    const url = page.url();
    await page.locator('h1').dispatchEvent('drop', { dataTransfer });
    expect(page.url()).toBe(url);
  });

  test('可以只用鍵盤選檔', async ({ page, openApp }) => {
    await openApp();
    await page.getByRole('button', { name: /點擊選擇，或把音檔/ }).focus();
    const chooser = page.waitForEvent('filechooser');
    await sleep(300); // 等 Playwright 開始攔截檔案選擇視窗
    await page.keyboard.press('Enter');
    await (await chooser).setFiles(meetingWav());
    await expect(page.getByText(/meeting-660s\.wav/)).toBeVisible();
  });

  test('顯示長度與段數；轉錄過一次後顯示預估時間', async ({ page, openApp }) => {
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    await expect(page.getByText(/長度 11:00・會分成 3 段/)).toBeVisible();
    await expect(page.getByText('第一次用這個模型轉錄完成後，這裡會依您的轉錄速度顯示預估時間')).toBeVisible();

    await startButton(page).click();
    await expect(page.getByRole('button', { name: '重新轉錄' })).toBeVisible();
    const history = await page.evaluate(() => JSON.parse(localStorage.getItem('transcription_speed') ?? 'null'));
    expect(history['gemini-3.6-flash'].secondsPerChunk).toBeGreaterThan(0);

    await page.setInputFiles('input[type=file]', meetingWav(900));
    await expect(page.getByText(/會分成 3 段/)).toBeVisible();
    await expect(page.getByText(/預估需要(不到 1 分鐘|約 \d+ 分鐘)（依您上次用這個模型的轉錄速度估算）/)).toBeVisible();

    // 換成沒用過的模型：速度不同，不拿 3.6 的速度估，等這個模型轉過一次才有預估
    await moreSettings(page);
    await page.getByLabel('轉錄模型').selectOption('gemini-3-flash-preview');
    await expect(page.getByText('第一次用這個模型轉錄完成後，這裡會依您的轉錄速度顯示預估時間')).toBeVisible();
    await expect(page.getByText(/預估需要/)).toHaveCount(0);
    await page.getByLabel('轉錄模型').selectOption('gemini-3.6-flash');
    await expect(page.getByText(/預估需要/)).toBeVisible();
  });

  test('轉錄中不能換檔', async ({ page, openApp, gemini }) => {
    gemini.handler = () => 'hang';
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    await startButton(page).click();
    await expect(page.getByText(/轉錄中：/)).toBeVisible();
    await expect(page.locator('input[type=file]')).toBeDisabled();
    await page.getByRole('button', { name: '停止轉錄' }).click();
  });

  test('結尾不到 30 秒併入前一段：不多用額度，分段線和「對調這段的講者」也算在同一段，找回後也一樣', async ({ page, openApp, gemini, dialogs }) => {
    gemini.handler = chunk => chunk === 0
      ? [{ speaker: '甲', timestamp: '00:05', text: '第一段' }]
      : [{ speaker: '甲', timestamp: '00:05', text: '第二段開頭' }, { speaker: '乙', timestamp: '05:10', text: '最後幾秒的內容' }];
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav(620));
    await expect(page.getByText(/會分成 2 段/)).toBeVisible();
    await startButton(page).click();
    await expect(page.getByText('完成！', { exact: true })).toBeVisible({ timeout: 60_000 });
    expect(gemini.requests.sort()).toEqual([0, 1]);
    expect(gemini.audioSeconds[1]).toBe(330); // 290–620 秒

    const dividers = page.getByText(/^\d+:\d\d 起$/);
    await expect(dividers).toHaveText(['00:00 起', '05:00 起']);
    const speakers = () => page.getByLabel('講者', { exact: true }).evaluateAll(is => is.map(i => (i as HTMLInputElement).value));
    await page.getByRole('button', { name: '對調這段的講者（05:00 起）' }).click();
    expect(await speakers()).toEqual(['甲', '乙', '甲']);

    await page.waitForTimeout(1200); // 等自動保存
    dialogs.allowLeave = true;
    await page.reload();
    await page.getByRole('button', { name: '打開' }).click();
    await expect(dividers).toHaveText(['00:00 起', '05:00 起']);
    expect(await speakers()).toEqual(['甲', '乙', '甲']);
  });
});

test('選檔視窗列出副檔名；沒有檔案類型的 .aac 也能選', async ({ page, openApp }) => {
  await openApp();
  await expect(page.locator('input[type=file]')).toHaveAttribute('accept', /audio\/\*,video\/\*.*\.m4a.*\.aac/);
  // 部分系統不給檔案類型（空白）；依副檔名辨識
  await page.setInputFiles('input[type=file]', { name: '錄音.aac', mimeType: '', buffer: Buffer.from([0xff, 0xf1, 0x50, 0x40, 0x23, 0xff, 0xfc, 0xde]) });
  await expect(page.getByText('錄音.aac')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
