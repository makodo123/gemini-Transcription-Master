import { Page } from '@playwright/test';
import { test, expect, meetingWav, startButton, continueButton, restartButton, transcriptTexts, unfinishedInStorage } from './helpers';

const seg = (chunk: number) => [{ speaker: 'A', timestamp: '00:05', text: `第${chunk}段` }];
const stopButton = (page: Page) => page.getByRole('button', { name: '停止轉錄' });
const nameOf = (seconds: number) => `meeting-${seconds}s.wav`;

/** 在同一個瀏覽器再開一個分頁，並記下它跳出的對話框 */
const openSecondTab = async (page: Page) => {
  const tab = await page.context().newPage();
  const messages: string[] = [];
  tab.on('dialog', dialog => { messages.push(dialog.message()); return dialog.accept(); });
  await tab.goto('./');
  await expect(tab.getByRole('heading', { name: '上傳錄音' })).toBeVisible();
  return { tab, messages };
};
const begin = async (page: Page, file: string) => {
  await page.setInputFiles('input[type=file]', file);
  await startButton(page).click();
};

test('兩個分頁同時轉錄不同檔案：進度各自保存，停止後各自續傳', async ({ page, openApp, gemini }) => {
  let hang = true;
  gemini.handler = chunk => (chunk === 0 || !hang ? seg(chunk) : 'hang');
  await openApp();
  await begin(page, meetingWav(660));
  await expect(page.locator('textarea')).toHaveCount(1);

  const { tab } = await openSecondTab(page);
  // 正在別的分頁轉錄的：列出來，但不能在這裡打開或刪除
  await expect(tab.getByText('另一個分頁轉錄中')).toBeVisible();
  await expect(tab.getByRole('button', { name: /^(打開|刪除|重新命名)「/ })).toHaveCount(0);
  await begin(tab, meetingWav(900));
  await expect(tab.locator('textarea')).toHaveCount(1);
  for (const seconds of [660, 900]) await expect.poll(async () => (await unfinishedInStorage(page, nameOf(seconds)))?.doneChunks).toEqual([0]);

  await stopButton(page).click();
  await stopButton(tab).click();
  await tab.locator('textarea').first().fill('第二個分頁改的');
  hang = false;
  await continueButton(tab).click();
  await expect(restartButton(tab)).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => unfinishedInStorage(page, nameOf(900))).toBeNull();
  expect((await unfinishedInStorage(page, nameOf(660)))?.doneChunks).toEqual([0]);

  gemini.requests.length = 0;
  await continueButton(page).click();
  await expect(restartButton(page)).toBeVisible({ timeout: 60_000 });
  expect(gemini.requests.sort()).toEqual([1, 2]);
  expect(await transcriptTexts(page)).toEqual(['第0段', '第1段', '第2段']);
  expect(await transcriptTexts(tab)).toEqual(['第二個分頁改的', '第1段', '第2段']);
});

test('同一個檔案正在另一個分頁轉錄：說明並擋下，不重複花額度；那邊停止後這裡可以接手', async ({ page, openApp, gemini }) => {
  let hang = true;
  gemini.handler = chunk => (chunk === 0 || !hang ? seg(chunk) : 'hang');
  await openApp();
  await begin(page, meetingWav());
  await expect(page.locator('textarea')).toHaveCount(1);
  await expect.poll(() => gemini.requests.length).toBe(3);

  const { tab, messages } = await openSecondTab(page);
  await tab.setInputFiles('input[type=file]', meetingWav());
  await startButton(tab).click();
  await expect.poll(() => messages.at(-1)).toContain('正在另一個分頁轉錄');
  expect(gemini.requests.length).toBe(3);

  await stopButton(page).click();
  hang = false;
  // 這裡自動打開沒轉完的那一份
  await continueButton(tab).click();
  await expect(restartButton(tab)).toBeVisible({ timeout: 60_000 });
  expect(await transcriptTexts(tab)).toEqual(['第0段', '第1段', '第2段']);
  // 原本的分頁跟著更新成完整的內容，不會再從舊的地方接著轉、重複花額度
  await expect.poll(() => transcriptTexts(page)).toEqual(['第0段', '第1段', '第2段']);
  await expect(restartButton(page)).toBeVisible();
  expect(gemini.requests.filter(c => c === 0)).toHaveLength(1);
});

test('分頁直接關掉（或當掉），另一個分頁可以接手', async ({ page, openApp, gemini }) => {
  let hang = true;
  gemini.handler = chunk => (chunk === 0 || !hang ? seg(chunk) : 'hang');
  await openApp();
  const { tab } = await openSecondTab(page);
  await begin(tab, meetingWav());
  await expect(tab.locator('textarea')).toHaveCount(1);
  await tab.close();
  hang = false;
  await page.setInputFiles('input[type=file]', meetingWav());
  await continueButton(page).click();
  await expect(restartButton(page)).toBeVisible({ timeout: 60_000 });
  expect(await transcriptTexts(page)).toEqual(['第0段', '第1段', '第2段']);
});

test('瀏覽器不支援鎖的時候照常轉錄', async ({ page, openApp }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }));
  await openApp();
  await begin(page, meetingWav());
  await expect(restartButton(page)).toBeVisible({ timeout: 60_000 });
});
