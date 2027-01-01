import { Page } from '@playwright/test';
import { test, expect, meetingWav, startButton, continueButton, transcribe, transcriptTexts, openSettings, expireProgress } from './helpers';

const speakers = (page: Page) => page.getByLabel('講者', { exact: true }).evaluateAll(is => is.map(i => (i as HTMLInputElement).value));
const finished = (page: Page) => expect(page.getByText('完成！', { exact: true })).toBeVisible({ timeout: 60_000 });

test('專有名詞：每一段的指示都附上，重新打開頁面還在，可以清空', async ({ page, openApp, gemini, dialogs }) => {
  await openApp();
  await page.getByRole('button', { name: /填寫專有名詞/ }).click();
  await page.getByLabel('專有名詞', { exact: true }).fill('王曉薇、晴川科技，\nGoogle Cloud');
  await expect(page.getByText('共 3 個')).toBeVisible();
  await transcribe(page);
  expect(gemini.prompts).toHaveLength(3);
  for (const prompt of gemini.prompts) expect(prompt).toContain('王曉薇、晴川科技、Google Cloud');
  await openSettings(page);
  await expect(page.getByText(/改了會在下次轉錄時套用；要改目前的逐字稿/)).toBeVisible();

  dialogs.allowLeave = true;
  await page.reload();
  await expect(page.getByLabel('專有名詞', { exact: true })).toHaveValue('王曉薇、晴川科技，\nGoogle Cloud');
  await page.getByRole('button', { name: '清空' }).click();
  expect(await page.evaluate(() => localStorage.getItem('transcription_terms'))).toBeNull();
});

test.describe('搜尋取代', () => {
  test('逐處查看、全部取代、復原', async ({ page, openApp, gemini }) => {
    gemini.handler = chunk => [
      { speaker: '講者 1', timestamp: '00:05', text: `第${chunk}段提到晴穿科技，晴穿科技很有名` },
      { speaker: '講者 2', timestamp: '01:00', text: '這句沒有' },
    ];
    await openApp();
    await transcribe(page);
    const before = await transcriptTexts(page);
    await page.getByRole('button', { name: '搜尋取代' }).click();
    const search = page.getByLabel('搜尋逐字稿');
    await expect(search).toBeFocused();
    await search.fill('找不到的字');
    await expect(page.getByText('找不到', { exact: true })).toBeVisible();
    await search.fill('晴穿');
    await expect(page.getByText('找到 6 處')).toBeVisible();

    // 按 Enter 看下一處，焦點留在搜尋框，不會改到逐字稿
    for (let i = 0; i < 3; i++) await search.press('Enter');
    await expect(page.getByText('第 3 / 6 處')).toBeVisible();
    await expect(page.locator('[data-found] textarea')).toHaveValue(/第1段/);
    await expect(page.locator('[data-found]')).toBeInViewport();
    await expect(search).toBeFocused();
    await page.getByRole('button', { name: '上一處' }).click();
    await expect(page.getByText('第 2 / 6 處')).toBeVisible();
    expect(await transcriptTexts(page)).toEqual(before);

    await page.getByLabel('取代為').fill('晴川');
    await page.getByRole('button', { name: '全部取代' }).click();
    expect(await transcriptTexts(page)).toEqual(before.map(t => t.replaceAll('晴穿', '晴川')));
    await expect(page.getByText('已將「晴穿」取代為「晴川」（3 句）')).toBeVisible();
    await page.getByRole('button', { name: '復原' }).click();
    expect(await transcriptTexts(page)).toEqual(before);
  });

  test('轉錄中可以搜尋，但不能取代', async ({ page, openApp, gemini }) => {
    gemini.handler = async chunk => (chunk === 0 ? [{ speaker: 'A', timestamp: '00:01', text: '晴穿科技' }] : 'hang');
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    await startButton(page).click();
    await expect(page.locator('textarea[aria-label="逐字稿內容"]')).toHaveCount(1);
    await page.getByRole('button', { name: '搜尋取代' }).click();
    await page.getByLabel('搜尋逐字稿').fill('晴穿');
    await expect(page.getByText('找到 1 處')).toBeVisible();
    await expect(page.getByRole('button', { name: '全部取代' })).toBeDisabled();
    await page.getByRole('button', { name: '停止轉錄' }).click();
    await expect(page.getByRole('button', { name: '全部取代' })).toBeEnabled();
  });
});

test.describe('今天的額度用完', () => {
  test('自動改用還有額度的模型轉完，並說明換了哪個模型', async ({ page, openApp, gemini }) => {
    gemini.exhausted = ['gemini-3.6-flash'];
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    await startButton(page).click();
    await finished(page);
    await expect(page.getByText('Gemini 3.6 Flash 今天的額度用完了，其餘段落改用 Gemini 3 Flash 轉錄。')).toBeVisible();
    await page.getByText('詳細資訊').click();
    await expect(page.locator('pre')).toContainText('有 3 段因為 gemini-3.6-flash 今天的額度用完，自動改用 gemini-3-flash-preview 轉錄');
    expect(await transcriptTexts(page)).toEqual(['第0段', '第1段', '第2段']);
    // 選單維持原本選的模型
    await expect(page.getByLabel('轉錄模型')).toHaveValue('gemini-3.6-flash');
  });

  test('關閉選項：照舊暫停；設定會記住', async ({ page, openApp, gemini, dialogs }) => {
    gemini.exhausted = ['gemini-3.6-flash'];
    await openApp();
    const option = page.getByLabel(/今天的額度用完時，自動改用其他模型/);
    await expect(option).toBeChecked();
    await option.uncheck();
    dialogs.allowLeave = true;
    await page.reload();
    await expect(option).not.toBeChecked();
    await page.setInputFiles('input[type=file]', meetingWav());
    await startButton(page).click();
    await expect(page.getByText(/今天的額度已用完/)).toBeVisible({ timeout: 30_000 });
    expect(new Set(gemini.models)).toEqual(new Set(['gemini-3.6-flash']));
  });

  test('每個模型都用完：暫停並保留進度，不再建議改選模型', async ({ page, openApp, gemini }) => {
    gemini.handler = chunk => (chunk === 0 ? [{ speaker: 'A', timestamp: '00:01', text: 'c0' }] : 'hang');
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    await startButton(page).click();
    await expect(page.locator('textarea')).toHaveCount(1);
    gemini.exhausted = ['gemini-3.6-flash', 'gemini-3-flash-preview', 'gemini-3.8-flash'];
    await page.getByRole('button', { name: '停止轉錄' }).click();
    await continueButton(page).click();
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('每個轉錄模型今天的額度都已用完', { timeout: 30_000 });
    await expect(alert).toContainText('按「繼續轉錄」');
    await expect(alert).not.toContainText('改選其他轉錄模型');
    expect(await transcriptTexts(page)).toEqual(['c0']);
  });
});

test.describe('跨段對齊講者', () => {
  const SOUP = '這鍋湯要先用小火煮四十分鐘，最後才加鹽。', TEA = '我比較想喝熱的烏龍茶，不要加糖。';
  // 每一段都從頭編號：同一個人在第 1、3 段是「講者 2」，在第 2 段是「講者 1」
  const meeting = [
    [['00:10', '講者 1', '早安'], ['00:20', '講者 2', '早安啊'], ['04:56', '講者 2', SOUP]],
    [['00:06', '講者 1', SOUP], ['01:00', '講者 2', '聽起來不錯'], ['05:05', '講者 1', TEA]],
    [['00:05', '講者 2', TEA], ['00:40', '講者 1', '那就這樣']],
  ].map(rows => rows.map(([timestamp, speaker, text]) => ({ timestamp, speaker, text })));
  const EXPECTED = ['講者 1', '講者 2', '講者 2', '講者 1', '講者 2', '講者 1'];

  for (const expired of [false, true]) test(`同一個人在各段的標籤一致；中途重新整理後續傳也一樣${expired ? '（隔天從保存的逐字稿接著轉）' : ''}`, async ({ page, openApp, gemini, dialogs }) => {
    gemini.shiftTimestamps = false;
    let ready = false;
    gemini.handler = async chunk => (chunk === 1 && !ready ? 'hang' : meeting[chunk]);
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    await startButton(page).click();
    await expect(page.getByText(/已完成 2 \/ 3 段/)).toBeVisible();
    await page.getByRole('button', { name: '停止轉錄' }).click();

    dialogs.allowLeave = true;
    await page.waitForTimeout(1300); // 等進度和逐字稿寫好
    if (expired) await expireProgress(page);
    await page.reload();
    ready = true;
    if (expired) {
      await page.getByRole('button', { name: /^打開「/ }).click();
      await expect(page.locator('textarea').first()).toBeVisible();
    }
    await page.setInputFiles('input[type=file]', meetingWav());
    await continueButton(page).click();
    await finished(page);
    expect(await speakers(page)).toEqual(EXPECTED);
  });

  test('有填講者名單時不動名字', async ({ page, openApp, gemini }) => {
    gemini.shiftTimestamps = false;
    gemini.handler = chunk => meeting[chunk].map(s => ({ ...s, speaker: s.speaker === '講者 1' ? '甲' : '乙' }));
    await openApp();
    await page.getByRole('button', { name: /填寫講者/ }).click();
    await page.getByLabel('第 1 位講者的名字').fill('甲');
    await page.getByLabel('第 2 位講者的名字').fill('乙');
    await transcribe(page);
    expect((await speakers(page)).slice(3, 4)).toEqual(['乙']); // 第 2 段的「聽起來不錯」照 Gemini 說的
  });
});

test('「到結尾都對調」：從那一段開始，後面全部一起換，可以復原', async ({ page, openApp, gemini }) => {
  gemini.handler = chunk => [
    { speaker: '講者 1', timestamp: '00:40', text: `第${chunk}段提問` },
    { speaker: '講者 2', timestamp: '01:20', text: `第${chunk}段回答` },
  ];
  await openApp();
  await transcribe(page);
  await page.getByRole('button', { name: '從這段到結尾都對調（05:00 起）' }).click();
  expect(await speakers(page)).toEqual(['講者 1', '講者 2', '講者 2', '講者 1', '講者 2', '講者 1']);
  await expect(page.getByText('已對調 05:00 起到結尾的「講者 1」和「講者 2」（4 句）')).toBeVisible();
  // 第一段（整份對調沒有意義）和最後一段（後面沒有了）不用這個按鈕
  await expect(page.getByRole('button', { name: /從這段到結尾都對調/ })).toHaveCount(1);
  await page.getByRole('button', { name: '復原' }).click();
  expect(await speakers(page)).toEqual(['講者 1', '講者 2', '講者 1', '講者 2', '講者 1', '講者 2']);
});

for (const width of [320, 390, 768]) {
  test(`畫面寬 ${width}：專有名詞與搜尋取代打開時不會超出畫面`, async ({ page, openApp }) => {
    await page.setViewportSize({ width, height: 844 });
    await openApp();
    await page.getByRole('button', { name: /填寫專有名詞/ }).click();
    await page.getByLabel('專有名詞', { exact: true }).fill('很長的專有名詞'.repeat(20));
    await transcribe(page);
    await page.getByRole('button', { name: '搜尋取代' }).click();
    await page.getByLabel('搜尋逐字稿').fill('段');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
