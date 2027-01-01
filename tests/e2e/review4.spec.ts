import { Page } from '@playwright/test';
import fs from 'node:fs';
import { test, expect, transcribe, meetingWav, restartButton, startButton, continueButton, transcriptTexts, serverError, sleep, download, openSettings, progressInStorage } from './helpers';

const wav = (name: string) => ({ name, mimeType: 'audio/wav', buffer: fs.readFileSync(meetingWav()) });
const list = (page: Page) => page.getByRole('region', { name: '保存的逐字稿' });
const openSaved = async (page: Page) => {
  await page.getByRole('button', { name: /^打開「/ }).first().click();
  await expect(page.locator('textarea').first()).toBeVisible();
};
/** 續傳用的進度只留 24 小時 */
const expireProgress = (page: Page) => page.evaluate(() => {
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith('transcription_progress:')) continue;
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), timestamp: Date.now() - 25 * 3600 * 1000 }));
  }
});

test.beforeEach(({ dialogs }) => { dialogs.allowLeave = true; });

test.describe('沒轉完、進度又過期的逐字稿', () => {
  test('清單標示未完成，下載前提醒；選回音檔後接著轉完，保留修改和講者名單', async ({ page, openApp, gemini, dialogs }) => {
    let hang = true;
    gemini.handler = chunk => (chunk === 0 || !hang ? [{ speaker: '王小明', timestamp: '00:05', text: `c${chunk}` }] : 'hang');
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    await page.getByRole('button', { name: /填寫講者/ }).click();
    await page.getByLabel('第 1 位講者的名字').fill('王小明');
    await startButton(page).click();
    await expect(page.locator('textarea')).toHaveCount(1);
    await page.getByRole('button', { name: '停止轉錄' }).click();
    await sleep(1300);
    await expireProgress(page);
    await page.reload();
    await expect(list(page).getByText('未完成（1 / 3 段）')).toBeVisible();
    await page.setInputFiles('input[type=file]', meetingWav());
    await expect(page.getByText(/之前轉到一半（.+，完成 1 \/ 3 段），打開後可以接著轉/)).toBeVisible();
    await page.reload();
    await openSaved(page);
    await expect(page.getByText('這份不完整：還有 2 段還沒轉錄。選回音檔後按「繼續轉錄」可以補完。')).toBeVisible();
    await expect(page.getByText('2 段還沒轉錄', { exact: true })).toBeVisible();
    dialogs.answer = false;
    await download(page, '下載 TXT');
    await expect.poll(() => dialogs.last()).toContain('還有 2 段還沒轉錄');

    await page.locator('textarea').first().fill('校對過的第一段');
    await page.setInputFiles('input[type=file]', meetingWav());
    hang = false;
    const before = gemini.requests.length;
    await continueButton(page).click();
    await expect.poll(() => transcriptTexts(page), { timeout: 30_000 }).toEqual(['校對過的第一段', 'c1', 'c2']);
    expect(gemini.requests.slice(before).sort()).toEqual([1, 2]);
    expect(gemini.prompts.at(-1)).toContain('王小明');
    await expect(restartButton(page)).toBeVisible();
    await expect(page.getByRole('button', { name: '保存的逐字稿（1）' })).toBeVisible();
    await sleep(1300);
    await page.reload();
    await expect(list(page)).toBeVisible();
    await expect(list(page).getByText(/未完成/)).toHaveCount(0);
  });

  test('有失敗的段落：接著轉只重送失敗的；也可以從頭開始', async ({ page, openApp, gemini, dialogs }) => {
    gemini.handler = chunk => (chunk === 1 ? serverError : [{ speaker: 'A', timestamp: '00:05', text: `c${chunk}` }]);
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    await startButton(page).click();
    await expect(page.getByRole('button', { name: /重試失敗的 1 段/ })).toBeVisible({ timeout: 60_000 });
    await sleep(1300);
    await expireProgress(page);
    await page.reload();
    await expect(list(page).getByText('未完成（2 / 3 段）')).toBeVisible();
    await expect(list(page).getByText(/・2 句/)).toBeVisible();
    await openSaved(page);
    await page.setInputFiles('input[type=file]', meetingWav());
    dialogs.answer = false;
    await page.getByRole('button', { name: '從頭開始' }).click();
    await expect.poll(() => dialogs.last()).toContain('已完成的 2 / 3 段會刪除，整份重新轉錄會再用 3 次額度');
    gemini.handler = chunk => [{ speaker: 'A', timestamp: '00:05', text: `補${chunk}` }];
    const before = gemini.requests.length;
    await continueButton(page).click();
    await expect.poll(() => transcriptTexts(page), { timeout: 30_000 }).toEqual(['c0', '補1', 'c2']);
    expect(gemini.requests.slice(before)).toEqual([1]);
    await expect.poll(() => progressInStorage(page)).toBeNull();
  });

  test('單獨重轉補上缺的那一段，也算完成；復原後又變回未完成', async ({ page, openApp, gemini }) => {
    await openApp();
    await page.evaluate(() => localStorage.setItem('transcription_last:x', JSON.stringify({
      id: 'x', fileName: '會議.wav', fileSize: 1, savedAt: Date.now(), totalChunks: 3, doneChunks: [0, 2],
      transcripts: [{ id: 'a', speaker: 'A', timestamp: '', startTimeSeconds: 5, text: '一' }, { id: 'b', speaker: 'A', timestamp: '', startTimeSeconds: 605, text: '三' }],
    })));
    await page.reload();
    await openSaved(page);
    await page.setInputFiles('input[type=file]', wav('會議.wav'));
    await page.getByRole('button', { name: '接上這份逐字稿' }).click();
    gemini.handler = () => [{ speaker: 'A', timestamp: '00:05', text: '二' }];
    await page.getByRole('button', { name: '重轉這段（05:00 起）' }).click();
    await page.getByRole('button', { name: '開始重轉' }).click();
    await expect.poll(() => transcriptTexts(page)).toEqual(['一', '二', '三']);
    await expect(restartButton(page)).toBeVisible();
    await page.getByRole('button', { name: '復原' }).click();
    await expect(continueButton(page)).toBeVisible();
    await expect(page.getByText('這段還沒轉錄')).toBeVisible();
  });
});

test('音檔改過名字：先問要接上還是當成新錄音', async ({ page, openApp }) => {
  await openApp();
  await transcribe(page);
  await page.locator('textarea').first().fill('校對過');
  await sleep(1300);
  await page.reload();
  await openSaved(page);
  await page.setInputFiles('input[type=file]', wav('改了名字.wav'));
  await expect(page.getByRole('alert')).toContainText('大小一樣，應該是改過名字的同一個檔案');
  await expect(page.locator('textarea')).toHaveCount(3);
  await page.getByRole('button', { name: '接上這份逐字稿' }).click();
  await expect(page.getByLabel('原始音檔')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect((await transcriptTexts(page))[0]).toBe('校對過');

  // 下次選同一個檔案就不用再問
  await sleep(1300);
  await page.reload();
  await openSaved(page);
  await page.setInputFiles('input[type=file]', wav('改了名字.wav'));
  await expect(page.getByLabel('原始音檔')).toBeVisible();

  await page.reload();
  await openSaved(page);
  await page.setInputFiles('input[type=file]', meetingWav(900));
  await expect(page.getByRole('alert')).toContainText('不一樣');
  await page.getByRole('button', { name: '當成新的錄音' }).click();
  await expect(page.locator('textarea')).toHaveCount(0);
  await expect(startButton(page)).toBeEnabled();
});

test('額度：選檔後顯示要用幾次；下載過再重新轉錄也會確認', async ({ page, openApp, gemini, dialogs }) => {
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await expect(page.getByText('整份轉錄會用 3 次額度（免費方案每個模型一天約 20 次）')).toBeVisible();
  await startButton(page).click();
  await expect(restartButton(page)).toBeVisible({ timeout: 60_000 });
  const saved = page.waitForEvent('download');
  await download(page, '下載 TXT');
  await saved;
  dialogs.answer = false;
  const before = gemini.requests.length;
  await restartButton(page).click();
  await expect.poll(() => dialogs.last()).toContain('會再用 3 次額度（每 5 分鐘 1 次）');
  await sleep(500);
  expect(gemini.requests.length).toBe(before);
});

test('已經自動保存，離開頁面不再警告；轉錄中仍會提醒', async ({ page, openApp, gemini, dialogs }) => {
  await openApp();
  await transcribe(page);
  await page.locator('textarea').first().fill('改過');
  await page.reload();
  expect(dialogs.messages).toEqual([]);
  await openSaved(page);
  await expect(page.locator('textarea').first()).toHaveValue('改過');
  await page.locator('textarea').first().click();
  await page.reload();
  expect(dialogs.messages).toEqual([]);

  gemini.handler = () => 'hang';
  await page.setInputFiles('input[type=file]', meetingWav(900));
  await startButton(page).click();
  await expect(page.getByRole('button', { name: '停止轉錄' })).toBeVisible();
  await page.reload();
  expect(dialogs.messages.map(d => d.type)).toEqual(['beforeunload']);
});

test('同一個音檔的兩份逐字稿：清單標出模型，切換時音檔留著', async ({ page, openApp, gemini }) => {
  await openApp();
  await transcribe(page);
  gemini.handler = chunk => [{ speaker: 'A', timestamp: '00:05', text: `新${chunk}` }];
  await openSettings(page);
  await page.getByLabel('轉錄模型').selectOption('gemini-3-flash-preview');
  await restartButton(page).click();
  await expect.poll(() => transcriptTexts(page)).toEqual(['新0', '新1', '新2']);
  await page.getByRole('button', { name: '保存的逐字稿（2）' }).click();
  await expect(list(page).getByText(/3 句・Gemini 3 Flash$/)).toBeVisible();
  await expect(list(page).getByText(/3 句・Gemini 3\.6 Flash$/)).toBeVisible();
  await page.getByRole('button', { name: /^打開「/ }).click();
  await expect.poll(() => transcriptTexts(page)).toEqual(['第0段', '第1段', '第2段']);
  await expect(page.getByLabel('原始音檔')).toBeVisible();
});

test('選到之前轉過的檔案會提醒，可以直接打開', async ({ page, openApp, gemini }) => {
  await openApp();
  await transcribe(page);
  await sleep(1300);
  await page.reload();
  await page.setInputFiles('input[type=file]', meetingWav());
  await expect(page.getByText(/這個檔案之前轉過（.+，3 句），可以直接打開/)).toBeVisible();
  await page.getByRole('button', { name: '打開之前的逐字稿' }).click();
  await expect(page.locator('textarea')).toHaveCount(3);
  await expect(page.getByLabel('原始音檔')).toBeVisible();
  await expect(page.getByText(/之前轉過/)).toHaveCount(0);
  expect(gemini.requests).toHaveLength(3);
});

test('續傳時說明講者名單沿用當時的', async ({ page, openApp, gemini }) => {
  gemini.handler = chunk => (chunk === 0 ? [{ speaker: 'A', timestamp: '00:05', text: 'c0' }] : 'hang');
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.locator('textarea')).toHaveCount(1);
  await page.reload();
  await page.getByRole('button', { name: /填寫講者/ }).click();
  await expect(page.getByText(/沿用當時的講者名單/)).toHaveCount(0);
  await page.setInputFiles('input[type=file]', meetingWav());
  await expect(page.getByText(/沿用當時的講者名單，這裡的修改不會用到/)).toBeVisible();
});

test('一次拖進好幾個檔案：說明用了哪一個；改名時留下的副檔名不會重複', async ({ page, openApp }) => {
  await openApp();
  const files = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    for (const name of ['甲.mp3', '乙.mp3']) data.items.add(new File([new Uint8Array(99)], name, { type: 'audio/mpeg' }));
    return data;
  });
  await page.dispatchEvent('[aria-describedby="upload-action"]', 'drop', { dataTransfer: files });
  await expect(page.getByText('一次只能轉錄一個檔案，已選用「甲.mp3」。')).toBeVisible();

  await transcribe(page);
  await expect(page.getByText(/一次只能轉錄一個檔案/)).toHaveCount(0);
  await page.getByRole('button', { name: /^保存的逐字稿（/ }).click();
  await page.getByRole('button', { name: /^重新命名「/ }).click();
  await page.keyboard.type('週會.wav');
  await page.keyboard.press('Enter');
  const saved = page.waitForEvent('download');
  await download(page, '下載 TXT');
  expect((await saved).suggestedFilename()).toBe('週會.txt');
});
