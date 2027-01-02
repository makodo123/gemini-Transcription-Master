import { test, expect, meetingWav, transcribe, startButton, restartButton, transcriptTexts, timeValues, serverError, invalidKey, quotaExceeded, sleep, continueButton, dailyQuota, unfinishedInStorage } from './helpers';

test('三段都成功：依時間排序、HH:MM:SS 換算正確、顯示白話摘要', async ({ page, openApp, gemini }) => {
  gemini.handler = chunk => [{ speaker: '講者 1', timestamp: chunk === 0 ? '00:01:30' : '00:10', text: `第${chunk}段` }];
  await openApp();
  await transcribe(page);
  expect(await transcriptTexts(page)).toEqual(['第0段', '第1段', '第2段']);
  expect(await timeValues(page)).toEqual(['01:30', '05:10', '10:10']);
  await expect(page.getByText(/轉錄了 3 段，花了 \d+ 秒/)).toBeVisible();
  await expect.poll(() => unfinishedInStorage(page)).toBeNull();
});

test('一段失敗：重試 4 次後顯示白話訊息，進度保留，「重試」只重送那一段並保留修改', async ({ page, openApp, gemini }) => {
  let failChunk1 = true;
  gemini.handler = chunk => (chunk === 1 && failChunk1 ? serverError : [{ speaker: 'A', timestamp: '00:05', text: `第${chunk}段` }]);
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  const retry = page.getByRole('button', { name: /重試失敗的 1 段/ });
  await expect(retry).toBeVisible({ timeout: 60_000 });

  expect(gemini.requests.filter(c => c === 1)).toHaveLength(4);
  const texts = await transcriptTexts(page);
  expect(texts[1]).toBe('[第 2 段（05:00–10:00）轉錄失敗：Gemini 伺服器暫時忙碌或發生問題。轉錄結束後按上方的「重試失敗的段落」，或下次選回音檔後按「繼續轉錄」，就只會重送失敗的段落。]');
  await expect.poll(async () => (await unfinishedInStorage(page))?.doneChunks?.sort()).toEqual([0, 2]);

  await page.locator('textarea').first().fill('改過的第0段');
  failChunk1 = false;
  gemini.requests.length = 0;
  await retry.click();
  // 按下的瞬間「重新轉錄」還在畫面上，要先等重送的請求出去，才不會把舊的完成狀態當成這一輪的
  await expect.poll(() => gemini.requests.length).toBeGreaterThan(0);
  await expect(restartButton(page)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: /重試失敗的/ })).toHaveCount(0);
  expect(gemini.requests).toEqual([1]);
  expect(await transcriptTexts(page)).toEqual(['改過的第0段', '第1段', '第2段']);
  await expect.poll(() => unfinishedInStorage(page)).toBeNull();
});

test('API Key 無效：不重試、整輪暫停並說明下一步', async ({ page, openApp, gemini }) => {
  gemini.handler = () => invalidKey;
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.getByText(/API Key 無效或已過期。請按右上角的「API Key」重新輸入，再按「開始轉錄」。/)).toBeVisible({ timeout: 30_000 });
  await sleep(1000);
  expect(gemini.requests.length).toBeLessThanOrEqual(3); // 最多就是同時送出的那幾段
  await expect(startButton(page)).toBeEnabled();
});

test('額度用完：重試後暫停，已完成的段落保留', async ({ page, openApp, gemini }) => {
  test.setTimeout(120_000); // 請求次數限制的重試要等 5 + 10 + 20 秒
  gemini.handler = chunk => (chunk === 0 ? [{ speaker: 'A', timestamp: '00:01', text: 'c0' }] : quotaExceeded);
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.getByText(/已達到 Gemini API 的使用額度上限/)).toBeVisible({ timeout: 100_000 });
  await expect.poll(async () => (await unfinishedInStorage(page))?.doneChunks).toEqual([0]);
});

test('停止後馬上重新開始：舊的一輪不再送請求，結果不重複', async ({ page, openApp, gemini }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { fetchTimes: number[]; stopAt?: number };
    w.fetchTimes = [];
    // 記錄「停止」實際被處理的時間（主執行緒忙碌時點擊會延後處理）
    document.addEventListener('click', e => {
      if ((e.target as Element).closest('button')?.textContent?.includes('停止')) w.stopAt = Date.now();
    }, true);
    const original = window.fetch;
    window.fetch = (...args) => {
      if (String(args[0]).includes('generativelanguage')) w.fetchTimes.push(Date.now());
      return original(...args);
    };
  });
  let firstRound = true;
  gemini.handler = async chunk => {
    if (firstRound) return 'hang';
    await sleep(300);
    return [{ speaker: 'A', timestamp: '00:01', text: `第${chunk}段` }];
  };
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.getByText(/轉錄中：/)).toBeVisible();
  await page.getByRole('button', { name: '停止轉錄' }).click();
  firstRound = false;
  await startButton(page).click();
  await expect(restartButton(page)).toBeVisible({ timeout: 60_000 });
  await sleep(1000);

  expect(await transcriptTexts(page)).toEqual(['第0段', '第1段', '第2段']);
  const { fetchTimes, stopAt } = await page.evaluate(() => {
    const w = window as unknown as { fetchTimes: number[]; stopAt: number };
    return { fetchTimes: w.fetchTimes, stopAt: w.stopAt };
  });
  expect(fetchTimes.filter(t => t > stopAt)).toHaveLength(3);
});

test('停止時說明進度已保存；「從頭開始」要先確認，取消不會刪掉進度；「繼續轉錄」直接接著做', async ({ page, openApp, gemini, dialogs }) => {
  let hang = true;
  gemini.handler = async chunk => (chunk === 0 || !hang ? [{ speaker: 'A', timestamp: '00:05', text: `c${chunk}` }] : 'hang');
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.locator('textarea')).toHaveCount(1);
  await page.getByRole('button', { name: '停止轉錄' }).click();
  await expect(page.getByText('已停止', { exact: true })).toBeVisible();
  await expect(page.getByText('已完成的段落都已保存，按「繼續轉錄」可以從中斷處接著做。')).toBeVisible();

  const startOver = page.getByRole('button', { name: '從頭開始' });
  dialogs.answer = false;
  await startOver.click();
  await expect.poll(() => dialogs.last()).toContain('已完成的 1 / 3 段會刪除');
  await expect.poll(async () => (await unfinishedInStorage(page))?.doneChunks).toEqual([0]);
  expect(await transcriptTexts(page)).toEqual(['c0']);

  // 續傳不再跳出詢問（以前按「取消」或 Esc 會刪掉進度）
  hang = false;
  const asked = dialogs.messages.length;
  await continueButton(page).click();
  await expect(page.getByText('完成！', { exact: true })).toBeVisible({ timeout: 60_000 });
  expect(dialogs.messages.length).toBe(asked);
  expect(gemini.requests.filter(c => c === 0)).toHaveLength(1);
  await expect(startOver).toHaveCount(0);
});

test('「從頭開始」確認後，全部段落重新轉錄', async ({ page, openApp, gemini }) => {
  let round = 1;
  gemini.handler = async chunk => (chunk === 0 || round === 2 ? [{ speaker: 'A', timestamp: '00:05', text: `第${round}輪${chunk}` }] : 'hang');
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.locator('textarea')).toHaveCount(1);
  await page.getByRole('button', { name: '停止轉錄' }).click();
  round = 2;
  await page.getByRole('button', { name: '從頭開始' }).click();
  await expect(page.getByText('完成！', { exact: true })).toBeVisible({ timeout: 60_000 });
  expect(await transcriptTexts(page)).toEqual(['第2輪0', '第2輪1', '第2輪2']);
});

test('選到之前沒轉完的檔案：直接打開，可以接著轉；長度對不起來時不接著轉，也不花額度', async ({ page, openApp, gemini }) => {
  const size = (await import('node:fs')).statSync(meetingWav()).size;
  const saved = { fileName: 'meeting-660s.wav', fileSize: size, totalChunks: 3, doneChunks: [0], transcripts: [{ speaker: 'A', timestamp: '00:01', startTimeSeconds: 1, text: '已完成的第一段' }] };
  await openApp({ saved });
  await expect(page.getByText('未完成（1 / 3 段）')).toBeVisible();
  await page.setInputFiles('input[type=file]', meetingWav());
  await expect(page.getByText('這份不完整：還有 2 段還沒轉錄。按「繼續轉錄」可以補完。')).toBeVisible();
  expect(await transcriptTexts(page)).toEqual(['已完成的第一段']);

  await openApp({ saved: { ...saved, totalChunks: 7 } });
  await page.setInputFiles('input[type=file]', meetingWav());
  await continueButton(page).click();
  await expect(page.getByRole('alert')).toContainText('這個音檔的長度和這份逐字稿對不起來，沒有接著轉');
  expect(await transcriptTexts(page)).toEqual(['已完成的第一段']);
  expect(gemini.requests).toEqual([]);
});

test('前面的段落比較晚完成時，正在編輯的段落不會被換掉', async ({ page, openApp, gemini }) => {
  gemini.handler = async chunk => {
    if (chunk === 1) await sleep(3000);
    return [{ speaker: 'A', timestamp: '00:05', text: `chunk${chunk}` }];
  };
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  const editing = page.locator('textarea', { hasText: 'chunk2' });
  await editing.click();
  await editing.press('End');
  await page.keyboard.type('X');
  await expect(page.locator('textarea')).toHaveCount(3, { timeout: 30_000 }); // 第 1 段插到前面
  await page.keyboard.type('Y');
  expect(await page.evaluate(() => (document.activeElement as HTMLTextAreaElement).value)).toBe('chunk2XY');
  expect(await transcriptTexts(page)).toEqual(['chunk0', 'chunk1', 'chunk2XY']);
});

test('段落交界：每段前後多送 10 秒，跨切點的句子只出現一次且完整', async ({ page, openApp, gemini }) => {
  gemini.shiftTimestamps = false; // 這裡直接寫「從送出的音訊開頭算」的時間
  gemini.handler = chunk => {
    if (chunk === 0) return [ // 送出 0–310 秒
      { speaker: 'A', timestamp: '00:10', text: '開場' },
      { speaker: 'A', timestamp: '04:58', text: '我們下一步要討論預算的部分' }, // 298 秒，跨過 300 秒切點
      { speaker: 'B', timestamp: '05:05', text: '好的沒問題那就開始吧' }, // 305 秒，屬於第 2 段
    ];
    if (chunk === 1) return [ // 送出 290–610 秒
      { speaker: 'A', timestamp: '00:12', text: '要討論預算的部分' }, // 302 秒：只聽到後半句，時間也標晚了
      { speaker: 'B', timestamp: '00:15', text: '好的沒問題那就開始吧' }, // 305 秒
      { speaker: 'B', timestamp: '01:30', text: '第二段的內容' },
    ];
    return [{ speaker: 'A', timestamp: '00:30', text: '第三段的內容' }]; // 送出 590–660 秒
  };
  await openApp();
  await transcribe(page);
  expect(gemini.audioSeconds).toEqual({ 0: 310, 1: 320, 2: 70 });
  expect(await transcriptTexts(page)).toEqual(['開場', '我們下一步要討論預算的部分', '好的沒問題那就開始吧', '第二段的內容', '第三段的內容']);
  expect(await timeValues(page)).toEqual(['00:10', '04:58', '05:05', '06:20', '10:20']);
});

test('每日額度用完：不重試，直接暫停並說明隔天重置，不留著過時的預估時間', async ({ page, openApp, gemini }) => {
  gemini.handler = chunk => (chunk === 0 ? [{ speaker: 'A', timestamp: '00:01', text: 'c0' }] : dailyQuota);
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.getByText(/每個轉錄模型今天的額度都已用完/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/大約 2 小時 0 分鐘後重置/)).toBeVisible();
  await expect(page.getByText('已暫停', { exact: true })).toBeVisible();
  await expect(page.getByText(/預估還要/)).toHaveCount(0);
  expect(gemini.requests.filter(c => c !== 0).length).toBeLessThanOrEqual(6); // 沒有重試：同時進行的 2 段，3 個模型各試一次
});

test('段落交界：第 1 段的時間標晚十幾秒時，不漏句也不重複；中途重新整理後續傳也一樣', async ({ page, openApp, gemini, dialogs }) => {
  gemini.shiftTimestamps = false;
  const seg = (timestamp: string, text: string) => ({ speaker: 'A', timestamp, text });
  const HIKING = '我喜歡爬山，去年爬完了玉山，另外也養了一隻貓。';
  const TEAM = '我希望可以帶一個小型的設計團隊，同時自己動手做設計，不想完全變成管理職。';
  let secondReady = false;
  gemini.handler = chunk => {
    if (chunk === 0) return [
      seg('00:05', '開場'), seg('04:56', '你可以接受加班嗎？'), seg('05:08', '你下班之後喜歡做什麼？'),
      seg('05:11', HIKING), seg('05:17', '五年之後你希望自己在哪裡？'), seg('05:20', '我希望可以帶一個小型的設計團隊，同時自己動手'),
    ];
    if (chunk === 1) return secondReady ? [
      seg('00:04', '你下班之後喜歡做什麼？'), seg('00:06', HIKING), seg('00:14', '五年之後你希望自己在哪裡？'), seg('00:16', TEAM),
    ] : 'hang';
    return [seg('00:30', '結尾')];
  };
  await openApp();
  await page.setInputFiles('input[type=file]', meetingWav());
  await startButton(page).click();
  await expect(page.getByText(/已完成 2 \/ 3 段/)).toBeVisible();

  // 第 2 段還沒轉好就重新整理：續傳後仍能和之前轉好的第 1 段接合
  dialogs.allowLeave = true;
  await page.reload();
  secondReady = true;
  await page.setInputFiles('input[type=file]', meetingWav());
  await page.getByRole('button', { name: /^(開始|繼續)轉錄$/ }).click();
  await expect(page.getByText('完成！', { exact: true })).toBeVisible();
  expect(await transcriptTexts(page)).toEqual([
    '開場', '你可以接受加班嗎？', '你下班之後喜歡做什麼？', HIKING, '五年之後你希望自己在哪裡？', TEAM, '結尾',
  ]);
});
