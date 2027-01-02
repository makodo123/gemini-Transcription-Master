import { test as base, expect, Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHUNK_OVERLAP } from '../../constants';

export { expect };

export const CHUNK_SECONDS = 300;
export const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'audio');

// ---------- 測試用音檔 ----------

/**
 * 產生 8kHz 單聲道 WAV：第 i 段（每段 5 分鐘）的音量是 (i + 1) × 0.1，
 * 假的 Gemini 依送來的音量就能認出是第幾段。
 */
export const meetingWav = (seconds = 660): string => {
  const file = path.join(os.tmpdir(), 'gtm-e2e', `meeting-${seconds}s.wav`);
  if (fs.existsSync(file)) return file;
  const rate = 8000, n = rate * seconds;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round((Math.floor(i / rate / CHUNK_SECONDS) + 1) * 0.1 * 32767), 44 + i * 2);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 多個 worker 會同時產生：先寫暫存檔再放到定位，避免讀到寫一半的檔案。
  // 用 link（已存在就失敗）而不是 rename：rename 會換掉別的 worker 已經選進瀏覽器的檔案，
  // 瀏覽器發現檔案變了就拒絕讀取（NotReadableError），測試便隨機失敗
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, buf);
  try {
    fs.linkSync(tmp, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  fs.unlinkSync(tmp);
  return file;
};

/** 從送給 Gemini 的 WAV（base64）讀出音量，換算成第幾段；讀中間的樣本，避開前後與相鄰段重疊的部分 */
const chunkOf = (base64: string) => {
  const wav = Buffer.from(base64, 'base64');
  const middle = 44 + 2 * Math.floor((wav.length - 44) / 4);
  return Math.round(wav.readInt16LE(middle) / 32767 / 0.1) - 1;
};

/**
 * 真正的 Gemini 從送出的音訊開頭算時間，而第 2 段起前面多了 CHUNK_OVERLAP 秒。
 * 測試裡的時間寫成「從這段負責範圍開頭算」比較直觀，送回前在這裡補上那幾秒。
 */
const shiftTimestamp = (timestamp: string, seconds: number) => {
  const parts = timestamp.split(':').map(Number);
  if (parts.some(Number.isNaN) || parts.length < 2) return timestamp;
  const total = parts.reduce((sum, part) => sum * 60 + part, 0) + seconds;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

// ---------- 假的 Gemini API ----------

export interface Segment { speaker: string; timestamp: string; text: string }
export type GeminiReply =
  | Segment[]
  | { error: { code: number; message: string; status: string } }
  | 'hang'; // 不回應（模擬進行中，停止時會被取消）

export const serverError = { error: { code: 500, message: 'Internal error encountered.', status: 'INTERNAL' } };
/** 真的 Gemini 忙碌時的回應 */
export const overloaded = { error: { code: 503, message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.', status: 'UNAVAILABLE' } };
export const invalidKey = { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } };
export const quotaExceeded = { error: { code: 429, message: 'You exceeded your current quota', status: 'RESOURCE_EXHAUSTED' } };
/** 今天的額度用完（免費方案） */
export const dailyQuota = { error: { code: 429, message: 'You exceeded your current quota', status: 'RESOURCE_EXHAUSTED',
  details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }, { retryDelay: '7200s' }] } };

export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class GeminiMock {
  /** 每次請求是第幾段 */
  readonly requests: number[] = [];
  /** 每次請求用的模型 */
  readonly models: string[] = [];
  /** 每次請求給模型的指示 */
  readonly prompts: string[] = [];
  /** 送到 Gemini 的每個網址，以及有沒有用標頭帶 API Key */
  readonly calls: { url: string; keyInHeader: boolean }[] = [];
  /** 這組 API Key 列得出的模型；listError 設定時列模型會失敗 */
  available = ['gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-2.5-flash'];
  listError: { error: { code: number; message: string; status: string } } | null = null;
  /** 這些模型會回 404（模擬已停用） */
  retired: string[] = [];
  /** 這些模型目前忙碌（503） */
  busy: string[] = [];
  /** 這些模型今天的額度已用完（429） */
  exhausted: string[] = [];
  /** 這些模型會把音訊擋下（沒有內容，blockReason=OTHER） */
  blocked: string[] = [];
  /** 每段送出的音訊長度（秒） */
  readonly audioSeconds: Record<number, number> = {};
  /** false：handler 回傳的時間已是「從送出的音訊開頭算」，不再補上重疊秒數 */
  shiftTimestamps = true;
  /** 產生摘要時送出的指示與回應 */
  readonly summaryPrompts: string[] = [];
  summary: object | 'hang' | { error: { code: number; message: string; status: string } } = { overview: '', points: [], decisions: [], todos: [], questions: [] };
  handler: (chunk: number) => GeminiReply | Promise<GeminiReply> =
    chunk => [{ speaker: '講者 1', timestamp: '00:05', text: `第${chunk}段` }];
}

// ---------- 對話框 ----------

export class Dialogs {
  readonly messages: { type: string; message: string }[] = [];
  /** confirm 要回答「確定」還是「取消」 */
  answer = true;
  /** 離開頁面的提醒要回答「離開」（重新整理頁面時需要），預設留在頁面 */
  allowLeave = false;
  last() { return this.messages.at(-1)?.message ?? ''; }
}

// ---------- fixture ----------

interface OpenOptions {
  apiKey?: string | null;
  /** 預先保存的逐字稿 */
  saved?: object;
}

export const test = base.extend<{ gemini: GeminiMock; dialogs: Dialogs; openApp: (options?: OpenOptions) => Promise<void> }>({
  gemini: async ({ page }, use) => {
    const mock = new GeminiMock();
    // 套用在整個瀏覽器環境，另外開的分頁也用同一個假的 Gemini
    await page.context().route('**/*', async route => {
      const url = route.request().url();
      if (url.startsWith('http://localhost')) return route.continue();
      if (url.includes('generativelanguage.googleapis.com')) {
        mock.calls.push({ url, keyInHeader: !!(await route.request().headerValue('x-goog-api-key')) });
      }
      if (url.includes('generativelanguage.googleapis.com') && route.request().method() === 'GET') {
        // 列出模型：驗證 API Key、模型停用時找替代模型
        if (mock.listError) return route.fulfill({ status: mock.listError.error.code, contentType: 'application/json', body: JSON.stringify(mock.listError) });
        // 和真的 API 一樣依 pageSize 分頁
        const query = new URL(url).searchParams;
        const size = Number(query.get('pageSize') ?? 50), start = Number(query.get('pageToken') ?? 0);
        return route.fulfill({
          contentType: 'application/json',
          // 真正的 REST API 回傳 supportedGenerationMethods，SDK 會轉成 supportedActions
          body: JSON.stringify({ ...(start + size < mock.available.length && { nextPageToken: String(start + size) }), models: mock.available.slice(start, start + size).map(name => ({ name: `models/${name}`, supportedGenerationMethods: ['generateContent'] })) }),
        });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        const model = url.match(/models\/([^:]+):generateContent/)?.[1] ?? '';
        mock.models.push(model);
        if (mock.retired.includes(model)) {
          const error = { error: { code: 404, message: `models/${model} is not found for API version v1beta, or is not supported for generateContent.`, status: 'NOT_FOUND' } };
          return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify(error) });
        }
        if (mock.busy.includes(model)) {
          return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify(overloaded) });
        }
        if (mock.exhausted.includes(model)) {
          return route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify(dailyQuota) });
        }
        if (mock.blocked.includes(model)) {
          return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ promptFeedback: { blockReason: 'OTHER' } }) });
        }
        const body = JSON.parse(route.request().postData() ?? '{}');
        if (!body.contents[0].parts[0].inlineData) {
          mock.summaryPrompts.push(body.contents[0].parts[0].text);
          if (mock.summary === 'hang') return;
          if ('error' in (mock.summary as object)) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify(mock.summary) });
          return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(mock.summary) }] } }] }) });
        }
        const audio = body.contents[0].parts[0].inlineData.data;
        const chunk = chunkOf(audio);
        mock.requests.push(chunk);
        mock.prompts.push(body.contents[0].parts[1]?.text ?? '');
        mock.audioSeconds[chunk] = (Buffer.from(audio, 'base64').length - 44) / 2 / 16000;
        const reply = await mock.handler(chunk);
        if (reply === 'hang') return; // 不回應
        if ('error' in reply) {
          return route.fulfill({ status: reply.error.code, contentType: 'application/json', body: JSON.stringify(reply) });
        }
        const shifted = chunk > 0 && mock.shiftTimestamps ? reply.map(s => ({ ...s, timestamp: shiftTimestamp(s.timestamp, CHUNK_OVERLAP) })) : reply;
        return route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(shifted) }] } }] }),
        });
      }
      return route.abort(); // 其他外部資源（字型等）不載入，測試結果才穩定
    });
    await use(mock);
  },

  dialogs: async ({ page }, use) => {
    const dialogs = new Dialogs();
    page.on('dialog', dialog => {
      dialogs.messages.push({ type: dialog.type(), message: dialog.message() });
      if (dialog.type() === 'beforeunload') {
        if (dialogs.allowLeave) dialog.accept();
        else dialog.dismiss();
      } else if (!dialogs.answer) dialog.dismiss();
      else dialog.accept();
    });
    await use(dialogs);
  },

  openApp: async ({ page, gemini, dialogs }, use) => {
    void gemini; void dialogs; // 確保路由與對話框處理先設定好
    await use(async ({ apiKey = 'test-key-1234', saved }: OpenOptions = {}) => {
      await page.goto('./');
      await page.evaluate(({ apiKey, saved }) => {
        localStorage.clear();
        if (apiKey) localStorage.setItem('gemini_api_key', apiKey);
        if (saved) localStorage.setItem('transcription_last:seed', JSON.stringify({ id: 'seed', savedAt: Date.now(), ...saved }));
      }, { apiKey, saved });
      await page.reload();
      await expect(page.getByRole('heading', { name: '上傳錄音' })).toBeVisible();
    });
  },
});

// ---------- 常用操作 ----------

export const startButton = (page: Page) => page.getByRole('button', { name: '開始轉錄' });
export const continueButton = (page: Page) => page.getByRole('button', { name: '繼續轉錄' });
export const restartButton = (page: Page) => page.getByRole('button', { name: '重新轉錄' });

/** 打開「下載」選單，按其中一項 */
export const download = async (page: Page, item: '下載 TXT' | '下載 SRT 字幕') => {
  await page.getByRole('button', { name: '下載', exact: true }).click();
  await page.getByRole('button', { name: item }).click();
};
/** 轉錄後上傳區會收成一行；展開才看得到檔案與設定 */
export const openSettings = (page: Page) => page.getByRole('button', { name: '檔案與設定' }).click();

/** 模型、專有名詞收在「更多設定」裡 */
export const moreSettings = (page: Page) => page.getByRole('button', { name: /^更多設定/ }).click();

/** 選檔並轉錄到完成 */
export const transcribe = async (page: Page, file = meetingWav()) => {
  await page.setInputFiles('input[type=file]', file);
  await startButton(page).click();
  await expect(page.getByText('完成！', { exact: true })).toBeVisible({ timeout: 60_000 });
};

export const transcriptTexts = (page: Page) => page.locator('textarea').evaluateAll(ts => ts.map(t => (t as HTMLTextAreaElement).value));
export const timeInputs = (page: Page) => page.getByLabel('開始時間');
export const timeValues = (page: Page) => timeInputs(page).evaluateAll(is => is.map(i => (i as HTMLInputElement).value));
/** 瀏覽器存不了逐字稿（空間滿了、不允許保存）；要在打開頁面前呼叫 */
export const blockAutosave = (page: Page) => page.addInitScript(() => {
  IDBFactory.prototype.open = () => { throw new Error('blocked'); };
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key: string, value: string) {
    if (key.startsWith('transcription_last')) throw new DOMException('full', 'QuotaExceededError');
    setItem.call(this, key, value);
  };
});
export const autosaveWarning = (page: Page) => page.getByText('這份逐字稿沒有自動保存，請記得下載');

/** 保存著、還沒轉完的逐字稿；沒指定檔名時取第一份 */
export const unfinishedInStorage = (page: Page, fileName = '') =>
  page.evaluate(async name => {
    const db = await new Promise<IDBDatabase>(resolve => {
      const request = indexedDB.open('gemini-transcripts');
      request.onsuccess = () => resolve(request.result);
    });
    const all = await new Promise<{ fileName: string; doneChunks?: number[]; totalChunks?: number; transcripts: { text: string }[] }[]>(resolve => {
      const request = db.transaction('transcripts').objectStore('transcripts').getAll();
      request.onsuccess = () => resolve(request.result);
    });
    db.close();
    return all.find(t => t.fileName.endsWith(name) && t.doneChunks && t.doneChunks.length < t.totalChunks!) ?? null;
  }, fileName);
