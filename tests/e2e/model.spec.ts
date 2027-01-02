import { test, expect, transcribe, moreSettings } from './helpers';

test('選轉錄模型：請求用選的模型，下次打開還記得', async ({ page, openApp, gemini, dialogs }) => {
  await openApp();
  await moreSettings(page);
  await expect(page.getByLabel('轉錄模型')).toHaveValue('gemini-3.6-flash');
  // 3.8 多半忙碌，不放在選單
  await expect(page.getByLabel('轉錄模型').locator('option')).toHaveText([/3\.6 Flash/, /3 Flash/]);
  await page.getByLabel('轉錄模型').selectOption('gemini-3-flash-preview');
  await transcribe(page);
  expect(gemini.models).toEqual(['gemini-3-flash-preview', 'gemini-3-flash-preview', 'gemini-3-flash-preview']);
  await expect(page.getByText('詳細資訊')).toHaveCount(0); // 一切順利時不顯示技術資料

  dialogs.allowLeave = true;
  await page.reload();
  await expect(page.getByRole('button', { name: '更多設定（Gemini 3 Flash）' })).toBeVisible();
});

test('選的模型停用時自動改用其他模型，並在詳細資訊說明', async ({ page, openApp, gemini }) => {
  gemini.available = ['gemini-3.6-flash', 'gemini-3.8-flash'];
  gemini.retired = ['gemini-3.6-flash'];
  await openApp();
  await transcribe(page);
  await page.getByText('詳細資訊').click();
  await expect(page.getByText(/您選的 gemini-3\.6-flash 已無法使用，自動改用/)).toBeVisible();
});

test('選的模型把某一段擋下時，自動改用另一個模型，整份照常完成', async ({ page, openApp, gemini }) => {
  gemini.blocked = ['gemini-3-flash-preview'];
  gemini.available = ['gemini-3.6-flash', 'gemini-3.8-flash'];
  await openApp();
  await moreSettings(page);
  await page.getByLabel('轉錄模型').selectOption('gemini-3-flash-preview');
  await transcribe(page);
  await expect(page.getByRole('button', { name: /重試失敗的/ })).toHaveCount(0);
  await expect(page.getByText('轉錄失敗', { exact: true })).toHaveCount(0);
  expect(gemini.models.filter(m => m === 'gemini-3.6-flash')).toHaveLength(3);
  // 換了模型的請求時間包含兩次呼叫，不拿來估速度
  expect(await page.evaluate(() => localStorage.getItem('transcription_speed'))).toBeNull();
  await page.getByText('詳細資訊').click();
  await expect(page.getByText(/有 3 段被 gemini-3-flash-preview 擋下，自動改用 gemini-3\.6-flash 轉錄/)).toBeVisible();
});

test('兩個模型都擋下時，那一段失敗並說明原因與模型', async ({ page, openApp, gemini, dialogs }) => {
  void dialogs;
  gemini.blocked = ['gemini-3-flash-preview', 'gemini-3.6-flash'];
  await openApp();
  await moreSettings(page);
  await page.getByLabel('轉錄模型').selectOption('gemini-3-flash-preview');
  await page.setInputFiles('input[type=file]', (await import('./helpers')).meetingWav());
  await page.getByRole('button', { name: '開始轉錄' }).click();
  await expect(page.getByRole('button', { name: /重試失敗的 3 段/ })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('textarea').first()).toHaveValue(/內容安全規則.*gemini-3-flash-preview，結束原因 none/);
});

test('呼叫 Gemini 用 v1beta，API Key 放在標頭、不出現在網址裡', async ({ page, openApp, gemini }) => {
  await openApp();
  await transcribe(page);
  expect(gemini.calls.length).toBeGreaterThan(0);
  for (const call of gemini.calls) {
    expect(call.url).toContain('/v1beta/');
    expect(call.url).not.toContain('test-key-1234');
    expect(call.keyInHeader).toBe(true);
  }
});

test('選的模型忙碌（503）：說明正在等候，再改用別的模型，整份照常完成', async ({ page, openApp, gemini }) => {
  gemini.busy = ['gemini-3.6-flash', 'gemini-3.8-flash'];
  await openApp();
  await page.setInputFiles('input[type=file]', (await import('./helpers')).meetingWav());
  await page.getByRole('button', { name: '開始轉錄' }).click();
  await expect(page.getByText('Gemini 目前很忙，等一下會自動重試…')).toBeVisible();
  await expect(page.getByText('完成！', { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(page.locator('textarea')).toHaveCount(3);
  await page.getByText('詳細資訊').click();
  await expect(page.getByText(/有 3 段遇到 gemini-3\.6-flash 忙碌，自動改用 gemini-3-flash-preview 轉錄（第 1、2、3 段）/)).toBeVisible();
});

test('儲存 API Key 只送一次請求確認，不把所有模型列完', async ({ page, openApp, gemini }) => {
  gemini.available = Array.from({ length: 77 }, (_, i) => `gemini-3-flash-${i}`);
  await openApp({ apiKey: null });
  await page.getByRole('button', { name: '設定 API Key' }).click();
  await page.getByLabel('API Key', { exact: true }).fill('test-key-5678');
  await page.getByRole('button', { name: '儲存' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(gemini.calls).toHaveLength(1);
});
