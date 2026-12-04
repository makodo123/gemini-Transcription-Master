import { test, expect, meetingWav, startButton, continueButton, quotaExceeded } from './helpers';

const dailyQuota = { error: { code: 429, message: 'You exceeded your current quota', status: 'RESOURCE_EXHAUSTED',
  details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } };

test('連點兩下「開始轉錄」不會馬上停止', async ({ page, openApp, gemini }) => {
  gemini.handler = async chunk => { await new Promise(r => setTimeout(r, 1000)); return [{ speaker: 'A', timestamp: '00:05', text: `第${chunk}段` }]; };
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).dblclick();
  await expect(page.getByRole('button', { name: '重新轉錄' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('textarea')).toHaveCount(3);
});

test('連點兩下「停止轉錄」不會又開始', async ({ page, openApp, gemini }) => {
  gemini.handler = () => 'hang';
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.getByText(/轉錄中：/)).toBeVisible();
  await page.getByRole('button', { name: '停止轉錄' }).dblclick();
  await expect(page.getByText('已停止', { exact: true })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByText('已停止', { exact: true })).toBeVisible();
});

test('還沒完成任何段落就停止：不說「已保存」，按鈕與說明一致', async ({ page, openApp, gemini }) => {
  gemini.handler = () => 'hang';
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.getByText(/轉錄中：/)).toBeVisible();
  await page.getByRole('button', { name: '停止轉錄' }).click();
  await expect(page.getByText('還沒有完成任何段落，按「開始轉錄」可以重新開始。')).toBeVisible();
  await expect(startButton(page)).toBeVisible();
});

test('一段都沒完成就遇到每日額度：說「開始轉錄」，不說「已保存」', async ({ page, openApp, gemini }) => {
  gemini.handler = () => dailyQuota;
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  const alert = page.getByText(/今天的額度已用完/);
  await expect(alert).toBeVisible({ timeout: 30_000 });
  await expect(alert).toContainText('按「開始轉錄」');
  await expect(alert).not.toContainText('已保存');
  await expect(startButton(page)).toBeVisible();
});

test('完成一段後遇到每日額度：說「繼續轉錄」與已保存，按鈕也是「繼續轉錄」', async ({ page, openApp, gemini }) => {
  gemini.handler = chunk => (chunk === 0 ? [{ speaker: 'A', timestamp: '00:01', text: 'c0' }] : dailyQuota);
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  const alert = page.getByText(/今天的額度已用完/);
  await expect(alert).toBeVisible({ timeout: 30_000 });
  await expect(alert).toContainText('按「繼續轉錄」');
  await expect(alert).toContainText('已完成的段落都已保存');
  await expect(continueButton(page)).toBeVisible();
  void quotaExceeded;
});

test('讀不了的檔案：標題寫「無法讀取音檔」，空檔案選的時候就說明', async ({ page, openApp }) => {
  await openApp();
  await page.setInputFiles('input[type=file]', { name: 'empty.mp3', mimeType: 'audio/mpeg', buffer: Buffer.alloc(0) });
  await expect(page.getByRole('alert')).toContainText('是空的檔案');
  await page.setInputFiles('input[type=file]', { name: 'broken.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('this is not audio at all'.repeat(100)) });
  await startButton(page).click();
  await expect(page.getByText('無法讀取音檔', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/正在讀取音檔/)).toHaveCount(0);
});
