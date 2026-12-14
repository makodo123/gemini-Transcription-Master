import { test, expect, transcribe, meetingWav, startButton, restartButton } from './helpers';

test('整份都沒有轉出文字：說明可能的原因，而不是只顯示「完成！」', async ({ page, openApp, gemini }) => {
  gemini.handler = () => [];
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.getByText('完成，但沒有轉出任何文字')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/可能沒有說話聲、音量太小，或只有音樂與雜音/)).toBeVisible();
  await expect(page.getByText('完成！', { exact: true })).toHaveCount(0);
  await expect(restartButton(page)).toBeEnabled();
  await expect(page.getByText('逐字稿結果')).toHaveCount(0);
});

test('只有一段有文字時，照常完成', async ({ page, openApp, gemini }) => {
  gemini.handler = chunk => (chunk === 1 ? [{ speaker: 'A', timestamp: '00:05', text: '只有這句' }] : []);
  await openApp();
  await transcribe(page);
  await expect(page.getByText('完成！', { exact: true })).toBeVisible();
  await expect(page.locator('textarea')).toHaveCount(1);
});

test('免費方案的隱私提醒：上傳區與 API Key 視窗都有', async ({ page, openApp }) => {
  await openApp();
  await expect(page.getByText(/使用免費方案的 API Key 時，Google 可能會用送出的內容改進產品/)).toBeVisible();
  await page.locator('header button').click();
  await expect(page.getByRole('dialog').getByText(/免費方案的 API Key，Google 可能會用送出的音訊改進產品/)).toBeVisible();
});

test('被別的網頁用 iframe 嵌入時不執行（防止點擊劫持）', async ({ page, openApp }) => {
  await openApp();
  const url = page.url();
  await page.setContent(`<iframe src="${url}" style="width:800px;height:400px"></iframe>`);
  const frame = page.frameLocator('iframe');
  await expect(frame.getByText('為了安全，這個網站不能在其他網頁裡開啟')).toBeVisible();
  await expect(frame.getByRole('heading', { name: '上傳錄音' })).toHaveCount(0);
});
