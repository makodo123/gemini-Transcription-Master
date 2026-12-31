import fs from 'node:fs';
import { test, expect, meetingWav, startButton, transcribe, restartButton, sleep, download } from './helpers';

const SUMMARY = {
  overview: '大家討論新菜單，決定加一道湯。',
  points: [{ text: '湯要煮四十分鐘', time: '05:05' }],
  decisions: [{ text: '下個月開始賣湯', time: '10:05' }],
  todos: [{ text: '試煮一次', owner: '小陳', due: '星期五', time: '10:05' }],
  questions: [],
};
const generate = (page: import('@playwright/test').Page) => page.getByRole('button', { name: '產生摘要' });

test('產生摘要：分類顯示、點時間跳到那一句、複製與下載', async ({ page, context, openApp, gemini }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  gemini.summary = SUMMARY;
  await openApp();
  await transcribe(page);
  expect(gemini.summaryPrompts).toHaveLength(0); // 不會自己用掉額度
  await generate(page).click();
  const card = page.getByRole('region', { name: '摘要' });
  await expect(card.getByText(SUMMARY.overview)).toBeVisible();
  expect(gemini.summaryPrompts).toHaveLength(1);
  expect(gemini.summaryPrompts[0]).toContain('[05:05] 講者 1: 第1段');
  await expect(card.getByRole('heading', { level: 3 })).toHaveText(['重點', '結論', '待辦事項']);
  await expect(card.getByText('小陳：試煮一次（期限：星期五）')).toBeVisible();

  await card.getByRole('button', { name: '跳到逐字稿 05:05' }).click();
  await expect(page.locator('[data-found] textarea')).toHaveValue('第1段');
  await expect(page.locator('[data-found]')).toBeInViewport();

  await card.getByRole('button', { name: '複製摘要' }).click();
  await expect(card.getByText('已複製')).toBeVisible();
  const text = '摘要\n大家討論新菜單，決定加一道湯。\n\n重點\n- 湯要煮四十分鐘 [05:05]\n\n結論\n- 下個月開始賣湯 [10:05]\n\n待辦事項\n- 小陳：試煮一次（期限：星期五） [10:05]\n';
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  const saved = page.waitForEvent('download');
  await card.getByRole('button', { name: '下載摘要' }).click();
  expect((await saved).suggestedFilename()).toBe('meeting-660s-摘要.txt');
  expect(fs.readFileSync((await (await saved).path())!, 'utf8')).toBe(text);
});

test('重新整理後找回逐字稿，摘要也在；改了逐字稿會提醒摘要是舊的', async ({ page, openApp, gemini, dialogs }) => {
  gemini.summary = SUMMARY;
  await openApp();
  await transcribe(page);
  await generate(page).click();
  await expect(page.getByText(SUMMARY.overview)).toBeVisible();
  const stale = page.getByText(/逐字稿在產生摘要之後改過了/);
  await expect(stale).toHaveCount(0);
  await sleep(1300);
  dialogs.allowLeave = true;
  await page.reload();
  await page.getByRole('button', { name: '打開' }).click();
  await expect(page.getByText(SUMMARY.overview)).toBeVisible();
  await expect(stale).toHaveCount(0);

  const first = page.getByLabel('逐字稿內容').first();
  const original = await first.inputValue();
  await first.fill('改過的內容');
  await expect(stale).toBeVisible();
  await first.fill(original); // 改回來就不算舊的
  await expect(stale).toHaveCount(0);
});

test('可以取消；失敗時說明原因，可以再試', async ({ page, openApp, gemini }) => {
  gemini.summary = 'hang';
  await openApp();
  await transcribe(page);
  await generate(page).click();
  await expect(page.getByText(/正在整理摘要/)).toBeVisible();
  await page.getByRole('button', { name: '取消' }).click();
  await expect(generate(page)).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);

  gemini.exhausted = ['gemini-3.6-flash', 'gemini-3-flash-preview', 'gemini-3.8-flash'];
  await generate(page).click();
  await expect(page.getByRole('alert')).toContainText('每個轉錄模型今天的額度都已用完');
  await expect(page.getByRole('alert')).toContainText('按「產生摘要」');

  gemini.exhausted = [];
  gemini.summary = SUMMARY;
  await generate(page).click();
  await expect(page.getByText(SUMMARY.overview)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('轉錄中不顯示；沒轉完就產生會先提醒缺少哪些段落', async ({ page, openApp, gemini, dialogs }) => {
  gemini.summary = SUMMARY;
  gemini.handler = async chunk => (chunk === 0 ? [{ speaker: 'A', timestamp: '00:01', text: 'c0' }] : 'hang');
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.locator('textarea')).toHaveCount(1);
  await expect(page.getByRole('region', { name: '摘要' })).toHaveCount(0);
  await page.getByRole('button', { name: '停止轉錄' }).click();
  dialogs.answer = false;
  await generate(page).click();
  await expect.poll(() => dialogs.last()).toContain('還有 2 段還沒轉錄，摘要不會包含這些段落');
  expect(gemini.summaryPrompts).toHaveLength(0);
});

test('重新轉錄前先確認；換檔後摘要跟著逐字稿一起保存', async ({ page, openApp, gemini, dialogs }) => {
  gemini.summary = SUMMARY;
  await openApp();
  await transcribe(page);
  await generate(page).click();
  await expect(page.getByText(SUMMARY.overview)).toBeVisible();
  const saved = page.waitForEvent('download');
  await download(page, '下載 TXT');
  await saved;

  dialogs.answer = false;
  await restartButton(page).click();
  await expect.poll(() => dialogs.last()).toContain('會留在「保存的逐字稿」');
  await expect(page.getByText(SUMMARY.overview)).toBeVisible();

  dialogs.answer = true;
  await page.setInputFiles('input[type=file]', meetingWav(900));
  await expect(page.getByRole('region', { name: '摘要' })).toHaveCount(0);
  await page.getByRole('button', { name: '打開「meeting-660s.wav」' }).click();
  await expect(page.getByText(SUMMARY.overview)).toBeVisible();
});

for (const width of [320, 1280]) {
  test(`畫面寬 ${width}：很長的摘要不會超出畫面`, async ({ page, openApp, gemini }) => {
    await page.setViewportSize({ width, height: 844 });
    gemini.summary = { ...SUMMARY, points: [{ text: 'https://example.com/' + 'very-long-path/'.repeat(20), time: '05:05' }, { text: '很長的一句話'.repeat(30), time: '05:05' }] };
    await openApp();
    await transcribe(page);
    await generate(page).click();
    await expect(page.getByText(SUMMARY.overview)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
