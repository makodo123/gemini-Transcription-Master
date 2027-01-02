import { Page } from '@playwright/test';
import { test, expect, transcribe, meetingWav, restartButton, startButton, transcriptTexts, serverError, sleep, download } from './helpers';

const list = (page: Page) => page.getByRole('region', { name: '保存的逐字稿' });
const toggle = (page: Page) => page.getByRole('button', { name: /^保存的逐字稿（/ });
/** 打開並等它出現；逐字稿是非同步讀出來的，太早選音檔會被當成換檔 */
const open = async (page: Page, name: string) => {
  await page.getByRole('button', { name: `打開「${name}」` }).click();
  await expect(page.locator('textarea').first()).toBeVisible();
};

test.describe('保留多份逐字稿', () => {
  test('轉錄別的檔案、重新轉錄都不會蓋掉之前的', async ({ page, openApp, gemini, dialogs }) => {
    await openApp();
    await transcribe(page);
    // 停一秒的自動保存還沒寫入就換檔，修改也不能不見
    await page.locator('textarea').first().fill('第一份的修改');
    await page.setInputFiles('input[type=file]', meetingWav(900));
    await expect(toggle(page)).toHaveText('保存的逐字稿（1）');
    gemini.handler = chunk => [{ speaker: 'A', timestamp: '00:05', text: `另一份${chunk}` }];
    await startButton(page).click();
    await expect(restartButton(page)).toBeVisible({ timeout: 60_000 });
    await expect(toggle(page)).toHaveText('保存的逐字稿（2）');

    gemini.handler = chunk => [{ speaker: 'A', timestamp: '00:05', text: `重新轉錄${chunk}` }];
    await restartButton(page).click();
    await expect.poll(() => transcriptTexts(page)).toEqual(['重新轉錄0', '重新轉錄1', '重新轉錄2']);
    await expect(toggle(page)).toHaveText('保存的逐字稿（3）');

    dialogs.allowLeave = true;
    await page.reload();
    await expect(toggle(page)).toHaveText('保存的逐字稿（3）');
    await open(page, 'meeting-660s.wav');
    await expect.poll(() => transcriptTexts(page)).toEqual(['第一份的修改', '第1段', '第2段']);
    await toggle(page).click();
    await expect(list(page).getByText('目前這份')).toHaveCount(1);
    await page.getByRole('button', { name: '打開「meeting-900s.wav」' }).last().click();
    await expect.poll(() => transcriptTexts(page)).toEqual(['另一份0', '另一份1', '另一份2']);
  });

  test('改名後用新名稱顯示和下載；刪除目前這份會清掉畫面', async ({ page, openApp, dialogs }) => {
    await openApp();
    await transcribe(page);
    await expect(toggle(page)).toHaveText('保存的逐字稿（1）');
    await toggle(page).click();
    await page.getByRole('button', { name: '重新命名「meeting-660s.wav」' }).click();
    await page.keyboard.type('一月/週會');
    await page.keyboard.press('Enter');
    await expect(list(page).getByText('一月/週會', { exact: true })).toBeVisible();
    const pending = page.waitForEvent('download');
    await download(page, '下載 TXT');
    expect((await pending).suggestedFilename()).toBe('一月_週會.txt');

    // 按 Esc 不改
    await page.getByRole('button', { name: '重新命名「一月/週會」' }).click();
    await page.keyboard.type('不要這個');
    await page.keyboard.press('Escape');
    await expect(list(page).getByText('一月/週會', { exact: true })).toBeVisible();

    dialogs.answer = false;
    await page.getByRole('button', { name: '刪除「一月/週會」' }).click();
    await expect.poll(() => dialogs.last()).toContain('畫面上的逐字稿也會清掉');
    expect(await transcriptTexts(page)).toHaveLength(3);
    dialogs.answer = true;
    await page.getByRole('button', { name: '刪除「一月/週會」' }).click();
    await expect(page.locator('textarea')).toHaveCount(0);
    await sleep(1500); // 刪掉的不能又被自動保存存回去
    dialogs.allowLeave = true;
    await page.reload();
    await sleep(500);
    await expect(toggle(page)).toHaveCount(0);
  });

  test('改短保留期限前先說明會刪掉幾份；只是打開看不會延長期限', async ({ page, openApp, dialogs }) => {
    await openApp();
    const day = 24 * 3600 * 1000;
    await sleep(500); // 等頁面讀完清單，否則會用原本的 7 天把下面放進去的刪掉
    await page.evaluate(day => {
      localStorage.setItem('transcript_keep_days', '30');
      const put = (id: string, days: number) => localStorage.setItem(`transcription_last:${id}`, JSON.stringify({
        id, fileName: `${id}.mp3`, fileSize: 1, savedAt: Date.now() - days * day, transcripts: [{ id: 's', speaker: 'A', timestamp: '', startTimeSeconds: 1, text: id }],
      }));
      put('舊的', 10);
      put('新的', 1);
    }, day);
    await page.reload();
    await expect(toggle(page)).toHaveText('保存的逐字稿（2）');
    await open(page, '舊的.mp3');
    await expect(page.locator('textarea')).toHaveValue('舊的');
    await sleep(1500);

    await toggle(page).click();
    dialogs.answer = false;
    await page.getByLabel('保留多久').selectOption('7');
    await expect.poll(() => dialogs.last()).toContain('有 1 份逐字稿超過 7 天沒有修改');
    await expect(page.getByLabel('保留多久')).toHaveValue('30');
    dialogs.answer = true;
    await page.getByLabel('保留多久').selectOption('7');
    await expect(toggle(page)).toHaveText('保存的逐字稿（1）');
    await expect(page.getByLabel('保留多久')).toHaveValue('7');
  });

  test('接著轉時更新同一份；沒轉完的也列在清單，可以刪除', async ({ page, openApp, gemini, dialogs }) => {
    dialogs.allowLeave = true;
    let hang = true;
    gemini.handler = chunk => (chunk === 0 || !hang ? [{ speaker: 'A', timestamp: '00:05', text: `c${chunk}` }] : 'hang');
    await openApp();
    await page.setInputFiles('input[type=file]', meetingWav());
    await startButton(page).click();
    await expect(page.locator('textarea')).toHaveCount(1);
    await page.reload(); // 轉好一段就馬上保存，不用等
    await expect(toggle(page)).toHaveText('保存的逐字稿（1）');
    await expect(list(page).getByText('未完成（1 / 3 段）')).toBeVisible();

    hang = false;
    await page.setInputFiles('input[type=file]', meetingWav());
    await page.getByRole('button', { name: '繼續轉錄' }).click();
    await expect(restartButton(page)).toBeVisible({ timeout: 60_000 });
    await expect(toggle(page)).toHaveText('保存的逐字稿（1）');

    hang = true;
    await restartButton(page).click();
    await expect.poll(() => transcriptTexts(page)).toEqual(['c0']);
    await page.reload();
    await expect(toggle(page)).toHaveText('保存的逐字稿（2）');
    await page.getByRole('button', { name: /^刪除「/ }).first().click();
    await expect(toggle(page)).toHaveText('保存的逐字稿（1）');
    await open(page, 'meeting-660s.wav');
    await expect.poll(() => transcriptTexts(page)).toEqual(['c0', 'c1', 'c2']);
  });

  test('別的分頁保存、改名、刪除時，這裡的清單跟著變', async ({ page, openApp }) => {
    await openApp();
    const other = await page.context().newPage();
    await other.goto('./');
    await transcribe(page);
    await expect(toggle(other)).toHaveText('保存的逐字稿（1）');
    await toggle(page).click();
    await page.getByRole('button', { name: /^重新命名「/ }).click();
    await page.keyboard.type('週會');
    await page.keyboard.press('Enter');
    await expect(list(other).getByText('週會', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '刪除「週會」' }).click();
    await expect(toggle(other)).toHaveCount(0);
  });
});

test('別的分頁傳來格式不對的訊息時不理會，頁面不會變成空白', async ({ page, openApp }) => {
  await openApp();
  await transcribe(page);
  await expect(toggle(page)).toHaveText('保存的逐字稿（1）');
  const other = await page.context().newPage();
  await other.goto('./');
  await other.evaluate(async () => {
    const channel = new BroadcastChannel('gemini-transcripts');
    for (const message of [null, 5, {}, { saved: null }, { saved: { id: 'x' } }, { removed: 5 }, { renamed: 'x', title: {} }]) channel.postMessage(message);
    await new Promise(resolve => setTimeout(resolve, 300));
  });
  await expect(page.locator('textarea')).toHaveCount(3);
  await expect(toggle(page)).toHaveText('保存的逐字稿（1）');
});

test.describe('播放控制', () => {
  const audio = (page: Page) => page.getByLabel('原始音檔');
  const at = (page: Page) => audio(page).evaluate(a => (a as HTMLAudioElement).currentTime);
  const paused = (page: Page) => audio(page).evaluate(a => (a as HTMLAudioElement).paused);
  const rate = (page: Page) => audio(page).evaluate(a => (a as HTMLAudioElement).playbackRate);

  test('倒退、前進、倍速；打字時也能用快捷鍵，不會打出字來', async ({ page, openApp, dialogs }) => {
    await openApp();
    await transcribe(page);
    await expect.poll(() => audio(page).evaluate(a => (a as HTMLAudioElement).readyState)).toBeGreaterThan(0);
    await page.getByRole('button', { name: '前進 5 秒' }).click();
    await page.getByRole('button', { name: '前進 5 秒' }).click();
    expect(await at(page)).toBe(10);
    await page.getByRole('button', { name: '倒退 5 秒' }).click();
    expect(await at(page)).toBe(5);

    const text = page.locator('textarea').first();
    await text.click();
    const before = await text.inputValue();
    await page.keyboard.press('Alt+l');
    expect(await at(page)).toBe(10);
    for (let i = 0; i < 4; i++) await page.keyboard.press('Alt+j');
    expect(await at(page)).toBe(0);
    await page.keyboard.press('Alt+k');
    await expect.poll(() => paused(page)).toBe(false);
    await page.keyboard.press('Alt+k');
    await expect.poll(() => paused(page)).toBe(true);
    await expect(text).toBeFocused();
    expect(await text.inputValue()).toBe(before);

    await page.getByLabel('播放速度').selectOption('1.5');
    expect(await rate(page)).toBe(1.5);
    // 記在這台裝置上，換檔、重新整理後還是這個速度
    dialogs.allowLeave = true;
    await sleep(1300);
    await page.reload();
    await open(page, 'meeting-660s.wav');
    await page.setInputFiles('input[type=file]', meetingWav());
    await expect(page.getByLabel('播放速度')).toHaveValue('1.5');
    await expect.poll(() => audio(page).evaluate(a => (a as HTMLAudioElement).readyState)).toBeGreaterThan(0);
    expect(await rate(page)).toBe(1.5);
  });
});

test.describe('單獨重轉一段', () => {
  const redo = (page: Page, start: string) => page.getByRole('button', { name: `重轉這段（${start} 起）` });
  const go = (page: Page) => page.getByRole('button', { name: '開始重轉' }).click();

  test('只重送那一段、可以換模型；其他段落的修改保留，可以復原', async ({ page, openApp, gemini }) => {
    await openApp();
    await transcribe(page);
    await page.locator('textarea').nth(0).fill('校對過的第一段');
    await page.locator('textarea').nth(2).fill('校對過的第三段');
    gemini.handler = chunk => [{ speaker: '講者 1', timestamp: '00:05', text: `重轉${chunk}甲` }, { speaker: '講者 1', timestamp: '01:00', text: `重轉${chunk}乙` }];
    const before = gemini.requests.length;
    await redo(page, '05:00').click();
    await page.getByLabel('重轉用的模型').selectOption('gemini-3-flash-preview');
    await go(page);
    await expect.poll(() => transcriptTexts(page)).toEqual(['校對過的第一段', '重轉1甲', '重轉1乙', '校對過的第三段']);
    expect(gemini.requests.slice(before)).toEqual([1]);
    expect(gemini.models.at(-1)).toBe('gemini-3-flash-preview');
    expect(gemini.audioSeconds[1]).toBe(320);
    await expect(page.getByText('已用 Gemini 3 Flash 重轉 05:00 起這段（1 句換成 2 句）')).toBeVisible();
    // 只有這一段換模型，上面選的不變
    await page.getByRole('button', { name: '復原' }).click();
    expect(await transcriptTexts(page)).toEqual(['校對過的第一段', '第1段', '校對過的第三段']);
  });

  test('失敗、取消、沒有文字時都保留原本的內容', async ({ page, openApp, gemini }) => {
    await openApp();
    await transcribe(page);
    const original = ['第0段', '第1段', '第2段'];
    gemini.exhausted = ['gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-3-flash-preview'];
    await redo(page, '05:00').click();
    await go(page);
    await expect(page.getByRole('alert').filter({ hasText: '重轉失敗，保留原本的內容' })).toContainText('重轉這段');
    expect(await transcriptTexts(page)).toEqual(original);

    gemini.exhausted = [];
    gemini.handler = () => [];
    await redo(page, '05:00').click();
    await go(page);
    await expect(page.getByRole('alert').filter({ hasText: '這次沒有轉出任何文字' })).toBeVisible();
    expect(await transcriptTexts(page)).toEqual(original);

    gemini.handler = () => 'hang';
    await redo(page, '05:00').click();
    await go(page);
    await expect(page.getByText('正在用 Gemini 3.6 Flash 重轉這段…')).toBeVisible();
    await expect(redo(page, '10:00')).toBeDisabled(); // 一次只轉一段
    await page.getByRole('button', { name: '取消重轉' }).click();
    await expect(redo(page, '10:00')).toBeEnabled();
    expect(await transcriptTexts(page)).toEqual(original);
  });

  test('整段沒有文字、或轉錄失敗的那一段也能單獨重轉', async ({ page, openApp, gemini }) => {
    gemini.handler = chunk => (chunk === 1 ? [] : [{ speaker: 'A', timestamp: '00:05', text: `c${chunk}` }]);
    await openApp();
    await transcribe(page);
    await expect(page.getByText('這段沒有文字')).toBeVisible();
    gemini.handler = () => [{ speaker: 'A', timestamp: '00:05', text: '補回來的內容' }];
    await redo(page, '05:00').click();
    await go(page);
    await expect.poll(() => transcriptTexts(page)).toEqual(['c0', '補回來的內容', 'c2']);
    await expect(page.getByText('這段沒有文字')).toHaveCount(0);

    gemini.handler = chunk => (chunk === 1 ? serverError : [{ speaker: 'A', timestamp: '00:05', text: `c${chunk}` }]);
    await restartButton(page).click();
    await expect(page.getByRole('button', { name: /重試失敗的 1 段/ })).toBeVisible({ timeout: 60_000 });
    // 失敗的那段也可以換個模型單獨重轉
    gemini.handler = () => [{ speaker: 'A', timestamp: '00:05', text: '換模型補好' }];
    await redo(page, '05:00').click();
    await go(page);
    await expect.poll(() => transcriptTexts(page)).toEqual(['c0', '換模型補好', 'c2']);
    await expect(page.getByRole('button', { name: /重試失敗/ })).toHaveCount(0);
  });

  test('打開保存的逐字稿、選回音檔後也能重轉，沿用改過的講者名字', async ({ page, openApp, gemini, dialogs }) => {
    gemini.handler = chunk => [{ speaker: '講者 1', timestamp: '00:05', text: `第${chunk}段的內容是討論菜單` }];
    await openApp();
    await transcribe(page);
    await page.getByRole('button', { name: '重新命名講者' }).click();
    await page.getByLabel('講者 1 的新名稱').fill('王小明');
    await page.keyboard.press('Enter');
    await sleep(1300);
    dialogs.allowLeave = true;
    await page.reload();
    await open(page, 'meeting-660s.wav');
    await expect(redo(page, '05:00')).toHaveCount(0); // 還沒有音檔
    await page.setInputFiles('input[type=file]', meetingWav());
    gemini.handler = chunk => [{ speaker: '講者 2', timestamp: '00:05', text: `第${chunk}段的內容是討論菜單。` }];
    await redo(page, '05:00').click();
    await go(page);
    await expect.poll(async () => (await transcriptTexts(page))[1]).toBe('第1段的內容是討論菜單。');
    await expect(page.getByLabel('講者', { exact: true }).nth(1)).toHaveValue('王小明');
    await expect(toggle(page)).toHaveText('保存的逐字稿（1）');
  });
});

test('額度用完只剩別的模型時，重轉會說明實際用了哪個', async ({ page, openApp, gemini }) => {
  await openApp();
  await transcribe(page);
  gemini.exhausted = ['gemini-3.6-flash'];
  await page.getByRole('button', { name: '重轉這段（05:00 起）' }).click();
  await page.getByRole('button', { name: '開始重轉' }).click();
  await expect(page.getByText(/已用 Gemini 3 Flash 重轉 05:00/)).toBeVisible({ timeout: 30_000 });
});
