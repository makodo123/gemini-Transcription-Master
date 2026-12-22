import fs from 'node:fs';
import { test, expect, meetingWav, startButton, transcribe, progressInStorage } from './helpers';

const dailyQuota = { error: { code: 429, message: 'You exceeded your current quota', status: 'RESOURCE_EXHAUSTED',
  details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } };

test('額度用完暫停時：下載前說明還有幾段沒轉錄，複製也標示', async ({ page, context, openApp, gemini, dialogs }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  gemini.handler = chunk => (chunk === 0 ? [{ speaker: 'A', timestamp: '00:01', text: 'c0' }] : dailyQuota);
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.getByText('已暫停', { exact: true })).toBeVisible({ timeout: 30_000 });

  dialogs.answer = false;
  await page.getByRole('button', { name: '下載 TXT' }).click();
  await expect.poll(() => dialogs.last()).toContain('還有 2 段還沒轉錄，下載的檔案會缺少這些段落');

  dialogs.answer = true;
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '下載 TXT' }).click();
  expect(fs.readFileSync((await (await download).path())!, 'utf8')).toBe('[00:01] A: c0');

  await page.getByRole('button', { name: '複製全文' }).click();
  await expect(page.getByText('已複製（缺少：2 段還沒轉錄）')).toBeVisible();
});

test('轉錄中途下載也會提醒', async ({ page, openApp, gemini, dialogs }) => {
  gemini.handler = async chunk => (chunk === 0 ? [{ speaker: 'A', timestamp: '00:01', text: 'c0' }] : 'hang');
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.locator('textarea')).toHaveCount(1);
  dialogs.answer = false;
  await page.getByRole('button', { name: '下載 SRT 字幕' }).click();
  await expect.poll(() => dialogs.last()).toContain('還有 2 段還沒轉錄');
});

test('逐字稿刪光後不能下載空檔案，復原後又可以', async ({ page, openApp }) => {
  await openApp();
  await transcribe(page);
  const names = ['複製全文', '下載 TXT', '下載 SRT 字幕'];
  for (let i = 0; i < 3; i++) await page.getByLabel('刪除這一句').first().click();
  for (const name of names) await expect(page.getByRole('button', { name })).toBeDisabled();
  await page.getByRole('button', { name: '復原' }).click();
  for (const name of names) await expect(page.getByRole('button', { name })).toBeEnabled();
});

test('剛轉錄完馬上關掉或重新整理頁面，逐字稿仍找得回來', async ({ page, openApp, dialogs }) => {
  dialogs.allowLeave = true;
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await page.getByText('完成！', { exact: true }).waitFor();
  await page.reload();
  expect(await progressInStorage(page)).toBeNull();
  await expect(page.getByText(/找到上次的逐字稿/)).toBeVisible();
  await expect(page.getByText(/共 3 句/)).toBeVisible();
});
