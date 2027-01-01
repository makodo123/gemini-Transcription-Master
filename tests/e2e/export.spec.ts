import fs from 'node:fs';
import { Page } from '@playwright/test';
import { test, expect, meetingWav, transcribe, startButton, restartButton, transcriptTexts, serverError, download, blockAutosave, autosaveWarning } from './helpers';

const downloaded = async (page: Page, item: '下載 TXT' | '下載 SRT 字幕') => {
  const pending = page.waitForEvent('download');
  await download(page, item);
  return fs.readFileSync((await (await pending).path())!, 'utf8');
};

const toSeconds = (t: string) => {
  const [h, m, s] = t.replace(',', '.').split(':').map(Number);
  return h * 3600 + m * 60 + s;
};

test('SRT：依時間排序、每條字幕 1.5–7 秒且不超過下一句', async ({ page, openApp, gemini }) => {
  gemini.handler = chunk => [
    { speaker: 'A', timestamp: '00:05', text: `第${chunk}段的開場，這一句比較長一點，用來測試字幕顯示時間會不會依字數調整。` },
    { speaker: 'B', timestamp: '01:00', text: '好' },
  ];
  await openApp();
  await transcribe(page);
  const second = page.getByLabel('開始時間').nth(1);
  await second.fill('20:00');
  await second.press('Enter');
  await page.locator('textarea').first().fill('第一行\n\n\n第二行');

  const cues = (await downloaded(page, '下載 SRT 字幕')).trim().split('\n\n').map(c => c.split('\n'));
  const spans = cues.map(c => c[1].split(' --> ').map(toSeconds));
  expect(cues.map(c => Number(c[0]))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]); // 6 句，其中兩句較長，各分成兩條
  spans.forEach(([start, end], i) => {
    expect(end - start).toBeGreaterThanOrEqual(1.5);
    expect(end - start).toBeLessThanOrEqual(7);
    if (i > 0) expect(start).toBeGreaterThanOrEqual(spans[i - 1][0]);
    if (i < spans.length - 1) expect(end).toBeLessThanOrEqual(spans[i + 1][0]);
  });
  expect(cues[0].slice(2)).toEqual(['A: 第一行', '第二行']);
});

test('下載時略過轉錄失敗的段落，並先提醒', async ({ page, openApp, gemini, dialogs }) => {
  gemini.handler = chunk => (chunk === 1 ? serverError : [{ speaker: 'A', timestamp: '00:05', text: `第${chunk}段` }]);
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.getByRole('button', { name: /重試失敗的 1 段/ })).toBeVisible({ timeout: 60_000 });

  const txt = await downloaded(page, '下載 TXT');
  expect(dialogs.last()).toContain('還有 1 段轉錄失敗');
  expect(txt).toBe('[00:05] A: 第0段\n[10:05] A: 第2段');

  const srt = await downloaded(page, '下載 SRT 字幕');
  expect(srt).not.toContain('轉錄失敗');
  expect(srt.trim().split('\n\n')).toHaveLength(2);
});

test('TXT 可以不含時間戳記', async ({ page, openApp }) => {
  await openApp();
  await transcribe(page);
  await page.getByRole('button', { name: '下載', exact: true }).click();
  await page.getByLabel('含時間戳記（TXT、複製）').uncheck();
  await page.keyboard.press('Escape');
  expect(await downloaded(page, '下載 TXT')).toBe('講者 1: 第0段\n講者 1: 第1段\n講者 1: 第2段');
});

test.describe('還沒下載的逐字稿不會不見', () => {
  test('重新轉錄前先確認；換檔不用問，原本那份留在保存的清單', async ({ page, openApp, gemini, dialogs }) => {
    await openApp();
    await transcribe(page);
    dialogs.answer = false;
    const before = gemini.requests.length;

    await restartButton(page).click();
    await expect.poll(() => dialogs.last()).toContain('重新轉錄整份錄音會再用 3 次額度（每 5 分鐘 1 次）。\n\n目前這份會留在「保存的逐字稿」');
    expect(await transcriptTexts(page)).toHaveLength(3);
    expect(gemini.requests.length).toBe(before);

    await page.setInputFiles('input[type=file]', meetingWav(900));
    await expect(page.getByText('meeting-900s.wav')).toBeVisible();
    expect(await transcriptTexts(page)).toHaveLength(0);
    expect(dialogs.messages).toHaveLength(1);
    await page.getByRole('button', { name: '打開「meeting-660s.wav」' }).click();
    await expect.poll(() => transcriptTexts(page)).toHaveLength(3);
  });

  test('沒辦法自動保存時：說明、換檔前先確認、關閉頁面前提醒', async ({ page, openApp, dialogs }) => {
    await blockAutosave(page);
    await openApp();
    await transcribe(page);
    await expect(autosaveWarning(page)).toBeVisible();
    dialogs.answer = false;
    await page.setInputFiles('input[type=file]', meetingWav(900));
    await expect.poll(() => dialogs.last()).toContain('換成新的檔案會清除目前的逐字稿');
    expect(await transcriptTexts(page)).toHaveLength(3);
    await page.close({ runBeforeUnload: true });
    await expect.poll(() => dialogs.messages.some(d => d.type === 'beforeunload')).toBe(true);
  });

  test('沒辦法自動保存，但下載過：換檔不再問', async ({ page, openApp, dialogs }) => {
    await blockAutosave(page);
    await openApp();
    await transcribe(page);
    await expect(autosaveWarning(page)).toBeVisible();
    await downloaded(page, '下載 TXT');
    await page.setInputFiles('input[type=file]', meetingWav(900));
    await expect(page.getByText('meeting-900s.wav')).toBeVisible();
    expect(dialogs.messages).toEqual([]);
  });
});

test.describe('自動保存', () => {
  test.beforeEach(({ dialogs }) => { dialogs.allowLeave = true; });
  test('重新打開頁面可以找回上次的逐字稿，選回同一個音檔就能邊聽邊校對', async ({ page, openApp }) => {
    await openApp();
    await transcribe(page);
    await page.locator('textarea').first().fill('改過還沒下載的內容');
    await page.waitForTimeout(1500); // 自動保存停一秒才寫入

    await page.reload();
    await expect(page.getByRole('button', { name: '保存的逐字稿（1）' })).toBeVisible();
    await expect(page.getByText(/・3 句/)).toBeVisible();
    await page.getByRole('button', { name: '打開' }).click();
    await expect.poll(() => transcriptTexts(page)).toEqual(['改過還沒下載的內容', '第1段', '第2段']);
    await expect(page.getByLabel('原始音檔')).toHaveCount(0); // 還沒有音檔

    await page.setInputFiles('input[type=file]', meetingWav());
    await expect(page.getByLabel('原始音檔')).toBeVisible();
    expect(await transcriptTexts(page)).toEqual(['改過還沒下載的內容', '第1段', '第2段']);
  });

  test('可以刪除保存的逐字稿', async ({ page, openApp }) => {
    await openApp();
    await transcribe(page);
    await page.waitForTimeout(1500);
    await page.reload();
    await page.getByRole('button', { name: '刪除「meeting-660s.wav」' }).click();
    await expect(page.getByRole('button', { name: /保存的逐字稿/ })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { name: '上傳錄音' })).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByRole('button', { name: /保存的逐字稿/ })).toHaveCount(0);
    expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('transcription_last')))).toEqual([]);
  });
});
