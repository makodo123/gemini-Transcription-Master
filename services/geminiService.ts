import { GenerateContentParameters, GenerateContentResponse, GoogleGenAI, ThinkingConfig, ThinkingLevel, Type } from "@google/genai";
import { TranscriptSegment, SpeakerHint } from "../types";
import { blobToBase64, parseTimeStringToSeconds } from "../utils/audioUtils";
import { toTraditional } from '../utils/traditional';
import { isRateLimitError, isDailyQuotaError, isOverloadedError, suggestedRetryMs, isModelNotFoundError, parseGeminiError, ErrorType } from "../utils/errorHandling";

/**
 * SDK 3 起預設改用正式版 API（v1），但部分 preview 模型（例如選單裡的 gemini-3-flash-preview）
 * 只在 v1beta 提供，所以明確指定 v1beta，行為和升級前一樣。
 */
export const GEMINI_API_VERSION = 'v1beta';
export const createClient = (apiKey: string) => new GoogleGenAI({ apiKey, apiVersion: GEMINI_API_VERSION });

// 預設用 3.6 Flash：實測 3.8 會擋下部分音訊，預覽版的 3 Flash 則沒有下架日期但 Google 已建議改用 3.6
export const MODEL_NAME = 'gemini-3.6-flash';

/** 會用到的轉錄模型；第一個是預設 */
const MODELS = [
  { id: MODEL_NAME, label: 'Gemini 3.6 Flash（穩定版，預設）' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash（最新穩定版）' },
  { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash（預覽版）' },
] as const;

// 實測 3.8 多半忙碌，部分音訊還會被擋下：不放在選單，只在其他模型不能用時自動改用
const BACKUP_ONLY = 'gemini-3.8-flash';
/** 使用者可以選的轉錄模型 */
export const MODEL_CHOICES = MODELS.filter(m => m.id !== BACKUP_ONLY);

// 使用者選的模型，以及目前實際使用的模型：選的模型停用（例如預覽版下架）時，改成自動找到的替代模型
let preferredModel: string = MODEL_NAME;
let activeModel: string = MODEL_NAME;
let fallbackLookup: { from: string; result: Promise<string | null> } | null = null;

export const getActiveModel = () => activeModel;
export const getPreferredModel = () => preferredModel;

/** 改用另一個模型（只接受選單裡的；其他的當作預設） */
export const setPreferredModel = (model: string) => {
  preferredModel = MODEL_CHOICES.some(c => c.id === model) ? model : MODEL_NAME;
  activeModel = preferredModel;
  fallbackLookup = null;
};

// 某個模型因為安全規則等原因擋下一段音訊時，改用哪個模型再試一次（同一段音訊在同一個模型上重送結果一樣）；
// 忙碌時也優先用它
const BLOCKED_FALLBACK: Record<string, string> = {
  'gemini-3.8-flash': 'gemini-3.6-flash',
  'gemini-3.6-flash': 'gemini-3-flash-preview',
  'gemini-3-flash-preview': 'gemini-3.6-flash',
};

/** 給使用者看的名稱：選單上括號前面的部分 */
export const modelLabel = (model: string): string =>
  MODELS.find(c => c.id === model)?.label.split('（')[0] ?? model;

// 今天額度已用完的模型與當時的錯誤（裡面有何時重置）。每一輪開始時清空，重新從選的模型試起
const exhausted = new Map<string, unknown>();
export const resetExhaustedModels = () => exhausted.clear();
export const allModelsExhausted = () => MODELS.every(c => exhausted.has(c.id));

/** 可以臨時改用的其他模型，額度用完或已停用的不算；平常比較空的排前面（實測 3.8 常常忙到完全沒回應，會白等一分半） */
export const alternativesTo = (model: string): string[] => {
  const retired = activeModel === preferredModel ? null : preferredModel;
  return MODELS.map(c => c.id as string)
    .filter(id => id !== model && id !== retired && !exhausted.has(id))
    .sort((a, b) => Number(b === BLOCKED_FALLBACK[model]) - Number(a === BLOCKED_FALLBACK[model]));
};

/** 選的模型額度用完、正在改用哪一個；沒有就是 null */
export const quotaSubstitute = (): { from: string; to: string } | null => {
  const to = exhausted.has(activeModel) ? alternativesTo(activeModel)[0] : undefined;
  return to ? { from: activeModel, to } : null;
};

/** 回覆是空的，而且是被擋下（不是伺服器錯誤或網路問題） */
export const isBlockedReply = (response: { text?: string; promptFeedback?: { blockReason?: unknown }; candidates?: { finishReason?: unknown }[] }) =>
  !response.text && (
    !!response.promptFeedback?.blockReason ||
    ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(String(response.candidates?.[0]?.finishReason))
  );

/** 回到選的模型（換 API Key 時：可用的模型可能不同，重新從選的模型開始） */
export const resetModelSelection = () => {
  exhausted.clear();
  activeModel = preferredModel;
  fallbackLookup = null;
};

const modelVersion = (model: string) => Number(model.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] ?? 0);

/**
 * 各世代的「最少思考」設定：2.5 用 thinkingBudget，3 以後用 thinkingLevel。
 * 3.8 起不再支援 minimal（送了會回錯誤），最低只到 low。
 */
export const thinkingConfigFor = (model: string): ThinkingConfig => {
  const version = modelVersion(model);
  if (version >= 3.8) return { thinkingLevel: ThinkingLevel.LOW };
  return version >= 3 ? { thinkingLevel: ThinkingLevel.MINIMAL } : { thinkingBudget: 0 };
};

export interface ModelInfo { name?: string; supportedActions?: string[] }

/**
 * 從可用模型中挑替代模型：能用 generateContent 的 Flash（不含 Lite、圖片、語音等特殊版本），
 * 2.5 以後；正式版優先，再挑最新的版本。
 */
export const pickFallbackModel = (models: ModelInfo[], exclude: string): string | null => {
  const candidates = models
    .map(m => ({ name: (m.name ?? '').replace(/^models\//, ''), actions: m.supportedActions ?? [] }))
    .filter(m => m.actions.includes('generateContent') && m.name !== exclude)
    .filter(m => /^gemini-\d+(\.\d+)?-flash(-preview(-[\w-]+)?)?$/.test(m.name) && !/lite|image|tts|live|audio/.test(m.name))
    .filter(m => modelVersion(m.name) >= 2.5);
  candidates.sort((a, b) => {
    const aPreview = a.name.includes('preview') ? 1 : 0, bPreview = b.name.includes('preview') ? 1 : 0;
    return aPreview - bPreview || modelVersion(b.name) - modelVersion(a.name);
  });
  return candidates[0]?.name ?? null;
};

/** 列出這組 API Key 可用的模型（不耗額度） */
const listModels = async (apiKey: string): Promise<ModelInfo[]> => {
  const ai = createClient(apiKey);
  const pager = await ai.models.list({ config: { pageSize: 1000 } });
  const models: ModelInfo[] = [];
  for await (const model of pager) models.push(model);
  return models;
};

/**
 * 模型不存在時找替代模型並切換；同時有好幾段失敗也只查一次。找不到時回傳 null。
 */
const switchToFallbackModel = async (apiKey: string, failedModel: string): Promise<string | null> => {
  if (activeModel !== failedModel) return activeModel; // 其他段已經換好了
  if (!fallbackLookup || fallbackLookup.from !== failedModel) {
    fallbackLookup = {
      from: failedModel,
      result: listModels(apiKey).then(models => pickFallbackModel(models, failedModel)).catch(() => null),
    };
  }
  const next = await fallbackLookup.result;
  if (next && activeModel === failedModel) {
    console.warn(`Model ${failedModel} is unavailable, switching to ${next}`);
    activeModel = next;
  }
  return next;
};

// 正常一段約 5–40 秒。Gemini 忙碌時實測會卡 4 分鐘才回錯誤，不值得等：逾時就當成忙碌，改用別的模型
export const REQUEST_TIMEOUT_MS = 2 * 60 * 1000;
const VALIDATE_TIMEOUT_MS = 15 * 1000;
// 臨時改用的模型如果也很慢，不值得等：換下一個，或回頭重試原本的
const ALTERNATIVE_TIMEOUT_MS = 90 * 1000;

const withTimeout = <T,>(work: Promise<T>, ms: number, onTimeout?: () => void): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Gemini request timed out'));
      onTimeout?.();
    }, ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });

/** 送出一次請求：使用者停止、或逾時，都真的中斷連線；今天的額度用完時記下是哪個模型 */
export const sendRequest = (
  ai: GoogleGenAI, { config, ...request }: GenerateContentParameters, timeoutMs: number, signal?: AbortSignal,
): Promise<GenerateContentResponse> => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  return withTimeout(ai.models.generateContent({ ...request, config: { ...config, abortSignal: controller.signal } }), timeoutMs, abort)
    .catch(error => {
      if (isRateLimitError(error) && isDailyQuotaError(error)) exhausted.set(request.model, error);
      throw error;
    })
    .finally(() => signal?.removeEventListener('abort', abort));
};

/** 今天額度已用完的模型 */
export const isExhausted = (model: string) => exhausted.has(model);

export type ApiKeyCheck = 'valid' | 'invalid' | 'unknown';

/** 儲存前確認 API Key 有效：列模型不耗額度。網路問題等無法判斷時回傳 unknown */
export const validateApiKey = async (apiKey: string): Promise<ApiKeyCheck> => {
  try {
    // 只要第一頁：把模型全部列完要送幾十次請求
    await withTimeout(createClient(apiKey).models.list({ config: { pageSize: 1 } }), VALIDATE_TIMEOUT_MS);
    return 'valid';
  } catch (error) {
    return parseGeminiError(error).type === ErrorType.INVALID_API_KEY ? 'invalid' : 'unknown';
  }
};

/** 模型回傳的一句；雖然指定了格式，欄位仍可能缺漏，用之前要檢查 */
interface GeminiResponseItem {
  speaker?: unknown;
  timestamp?: unknown;
  text?: unknown;
}

/** 沒有名單時 Gemini 自己編號，偶爾寫法不一（實測「講者 2」中間夾了一句「speaker 2」），會多出一位講者：統一寫法 */
const normalizeSpeaker = (speaker: string): string => {
  const name = toTraditional(speaker).trim();
  const number = name.match(/^(?:speaker|講者|說話者|發言者|發言人)[\s_-]*0*(\d+)$/i)?.[1];
  return number ? `講者 ${number}` : name;
};

/**
 * 把模型回傳的句子整理成逐字稿段落。沒有文字的略過；時間看不懂的不能丟掉（內容會無聲消失），
 * 放在前一句的時間，前面都沒有就用後一句的，全部都看不懂就放在這段開頭。
 */
const toSegments = (items: (GeminiResponseItem | null)[], audioStart: number, ownStart: number, hasSpeakerList: boolean): TranscriptSegment[] => {
  const rows = items.flatMap(item =>
    typeof item?.text === 'string' && item.text.trim()
      ? [{
          text: toTraditional(item.text),
          // 有名單時名字是使用者自己填的，照原樣
          speaker: typeof item.speaker !== 'string' ? '' : hasSpeakerList ? item.speaker : normalizeSpeaker(item.speaker),
          timestamp: typeof item.timestamp === 'string' ? item.timestamp : '',
        }]
      : []);
  // 模型偶爾會回 HH:MM:SS，不能只當 MM:SS 拆
  const times = rows.map(row => {
    const seconds = parseTimeStringToSeconds(row.timestamp);
    return seconds === null ? null : audioStart + seconds;
  });
  let last = times.find(time => time !== null) ?? ownStart;
  return rows.map((row, i) => {
    last = times[i] ?? last;
    return { ...row, startTimeSeconds: last };
  });
};

interface TranscribeOptions {
  /** 這一段指定用哪個模型；沒給就用目前選的 */
  model?: string;
  maxRetries?: number;
  retryDelay?: number;
  /** 遇到請求次數過多（429）時呼叫，讓呼叫端降低同時數 */
  onRateLimited?: () => void;
  /** 開始等待重試時告訴呼叫端原因，等完傳 null */
  onWait?: (reason: 'busy' | 'quota' | 'other' | null) => void;
  /** 使用者按下停止時中斷請求與重試等待 */
  signal?: AbortSignal;
  /** 轉錄前填的講者（已用 cleanSpeakerHints 整理過） */
  speakers?: SpeakerHint[];
  /** 轉錄前填的專有名詞 */
  terms?: string[];
  /** 今天的額度用完時，自動改用還有額度的其他模型 */
  switchOnQuota?: boolean;
  /** 這段負責的範圍從第幾秒開始（送出的音訊前面多帶了重疊的部分） */
  ownStart?: number;
}

/** 聽不出是誰、或名單以外的人 */
export const OTHER_SPEAKER = '其他講者';

/** 去掉前後空白、沒填名字的列與重複的名字 */
export const cleanSpeakerHints = (hints: SpeakerHint[]): SpeakerHint[] => {
  const seen = new Set<string>();
  return hints
    .map(h => ({ name: h.name.trim(), role: h.role.trim() }))
    .filter(h => h.name && !seen.has(h.name) && seen.add(h.name));
};

/**
 * 給 Gemini 的指示。每 5 分鐘一段是分開辨識的；沒有講者名單時只能照誰先開口編號，
 * 不同段落的「講者 1」可能是不同人。有名單時要它依角色判斷，各段才會一致。
 */
export const buildTranscriptionPrompt = (speakers: SpeakerHint[] = [], terms: string[] = []): string => {
  const speakerRule = speakers.length === 0
    ? ['2. 辨識說話者 (例如: 講者 1, 講者 2)。']
    : [
        '2. 辨識說話者。這段錄音的講者如下，speaker 欄位請直接填這裡的名字：',
        ...speakers.map(h => `   - ${h.name}${h.role ? `：${h.role}` : ''}`),
        '   這段音訊是一段長錄音的其中一部分，開頭可能是任何一位在說話。請依每個人的角色、說話內容與聲音判斷是誰（例如誰在提問、誰在回答），不要照誰先開口來分配名字。',
        `   聽不出是誰、或出現名單以外的人時，填「${OTHER_SPEAKER}」。`,
      ];
  return [
    '你是一位專業的繁體中文逐字稿聽寫員。',
    '請將這段音訊轉錄為逐字稿。',
    '',
    '要求：',
    '1. 使用繁體中文 (Traditional Chinese)。中文字之間不要加空白，停頓用標點符號表示。',
    ...speakerRule,
    '3. 提供每一句話相對於音訊開頭的時間點 (格式: MM:SS)。',
    '4. 如果音訊包含多種語言，請主要轉錄為中文，保留專有名詞原文。',
    // 實測聽不懂的音訊，模型會自己編出一整段通順但不存在的對話
    '5. 只寫實際聽到的內容，不要猜測、補充或編造。聽不清楚的地方寫「［聽不清楚］」；完全沒有可辨識的說話內容時，回傳空陣列。',
    ...(terms.length > 0
      ? [`6. 錄音裡可能出現下列專有名詞，聽到發音相同或相近的詞時，用這裡的寫法；沒有聽到的不要寫進去：${terms.join('、')}`]
      : []),
  ].join('\n');
};

/** 等待指定時間；signal 中斷時立即結束 */
export const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise(resolve => {
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
  });

// 429 要等額度恢復、503 要等模型不忙，太快重試只會白白用掉每分鐘的次數，等待時間比一般錯誤長
const SLOW_RETRY_DELAY = 5000;
// Google 建議等的時間超過這個就不照做（使用者會以為當掉），用完重試次數後暫停並說明
const MAX_SUGGESTED_WAIT = 65_000;

/** 每一次 API 請求的紀錄（含重試），用來找出長音檔轉錄慢在哪裡 */
export interface RequestLogEntry {
  chunk: number;
  attempt: number;
  startedAt: number;
  ms: number;
  ok: boolean;
  uploadMB: number;
  outputChars?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  model?: string;
  /** 原本選的模型沒辦法轉這一段，改用 model 轉錄成功 */
  switchedFrom?: { model: string; reason: 'blocked' | 'busy' | 'quota' };
  error?: string;
}

export const requestLog: RequestLogEntry[] = [];

/**
 * 失敗時自動重試（可重試的錯誤才重試）
 */
const transcribeWithRetry = async (
  fn: () => Promise<TranscriptSegment[]>,
  chunkIndex: number,
  options: TranscribeOptions = {}
): Promise<TranscriptSegment[]> => {
  const { maxRetries = 3, retryDelay = 1000, onRateLimited, onWait, signal } = options;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error as Error;
      // 已停止、或 API Key 無效這類重試也不會成功的錯誤，直接拋出
      if (signal?.aborted || !parseGeminiError(error).retryable) throw error;
      const rateLimited = isRateLimitError(error);
      const overloaded = !rateLimited && isOverloadedError(error);
      if (rateLimited || overloaded) onRateLimited?.();

      if (attempt < maxRetries) {
        console.log(`Retry ${attempt + 1}/${maxRetries} for chunk ${chunkIndex + 1}`);
        // 每次重試的等待時間加倍
        const backoff = (rateLimited || overloaded ? SLOW_RETRY_DELAY : retryDelay) * Math.pow(2, attempt);
        const suggested = suggestedRetryMs(error);
        const delay = suggested !== null && suggested <= MAX_SUGGESTED_WAIT ? Math.max(backoff, suggested + 500) : backoff;
        onWait?.(rateLimited ? 'quota' : overloaded ? 'busy' : 'other');
        await sleep(delay, signal);
        onWait?.(null);
        if (signal?.aborted) throw error;
      }
    }
  }

  throw lastError || new Error('Transcription failed after retries');
};

export const transcribeChunk = async (
  audioBlob: Blob, 
  apiKey: string,
  chunkIndex: number,
  startTimeOffset: number,
  options?: TranscribeOptions
): Promise<TranscriptSegment[]> => {
  let attempt = 0;
  return transcribeWithRetry(async () => {
  const log: RequestLogEntry = { chunk: chunkIndex + 1, attempt: ++attempt, startedAt: performance.now(), ms: 0, ok: false, uploadMB: 0 };
  requestLog.push(log);
  try {
    const ai = createClient(apiKey);
    const base64Audio = await blobToBase64(audioBlob);
    options?.signal?.throwIfAborted();
    log.uploadMB = +(base64Audio.length / 1e6).toFixed(1);

    const prompt = buildTranscriptionPrompt(options?.speakers, options?.terms);

    const generate = (model: string, timeoutMs = REQUEST_TIMEOUT_MS) => sendRequest(ai, {
      model,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: 'audio/wav',
              data: base64Audio
            }
          },
          { text: prompt }
        ]
      },
      config: {
        // 逐字稿是聽寫任務，幾乎不需要推理；思考內容也要逐字產生，設為最低以縮短等待時間
        thinkingConfig: thinkingConfigFor(model),
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              // 有名單時只能從裡面選：不限制的話，偶爾會寫成別的寫法（實測「面試官」出現過簡體「面试官」），
              // 同一個人就變成兩位講者
              speaker: options?.speakers?.length
                ? { type: Type.STRING, enum: [...new Set([...options.speakers.map(h => h.name), OTHER_SPEAKER])] }
                : { type: Type.STRING },
              timestamp: { type: Type.STRING },
              text: { type: Type.STRING }
            },
            required: ["speaker", "timestamp", "text"]
          }
        }
      }
    }, timeoutMs, options?.signal);

    const chosen = options?.model ?? activeModel;
    let model = chosen;
    let response;
    try {
      // 今天的額度用完就換下一個還有額度的模型，不算重試次數；都用完了才往外丟
      for (;;) {
        const next = options?.switchOnQuota && exhausted.has(model) ? alternativesTo(model)[0] : model;
        if (!next) throw exhausted.get(model);
        model = next;
        log.model = model;
        try {
          response = await generate(model);
          break;
        } catch (error) {
          // 臨時改用的模型剛好已停用：當成不能用，再換下一個
          if (model !== chosen && isModelNotFoundError(error)) exhausted.set(model, exhausted.get(chosen));
          if (!options?.switchOnQuota || !exhausted.has(model) || options.signal?.aborted) throw error;
        }
      }
      if (model !== chosen) log.switchedFrom = { model: chosen, reason: 'quota' };
    } catch (error) {
      // 模型停用：換成替代模型馬上重送（不算重試次數）；找不到替代模型就照原錯誤往外丟
      if (isModelNotFoundError(error)) {
        const fallback = await switchToFallbackModel(apiKey, model);
        if (!fallback) throw error;
        model = fallback;
        log.model = model;
        response = await generate(model);
      } else if (attempt % 2 === 0 && isOverloadedError(error) && !options?.signal?.aborted) {
        // 等過一次還是忙：這一段先請別的模型轉，不要讓使用者一直等。都不行就照原本的錯誤繼續重試。
        // 失敗的請求也算進每日額度（免費方案每個模型一天只有 20 次），所以隔一次才找別的模型
        const busyModel = model;
        for (const id of alternativesTo(busyModel)) {
          if (response) break;
          const reply = await generate(id, ALTERNATIVE_TIMEOUT_MS).catch(() => null);
          if (!reply || isBlockedReply(reply)) continue;
          response = reply;
          model = id;
          log.model = id;
          log.switchedFrom = { model: busyModel, reason: 'busy' };
        }
        if (!response) throw error;
      } else {
        throw error;
      }
    }

    // 選的模型擋下這一段：改用另一個模型再試一次，而不是讓這一段失敗。另一個也不行就照原本的原因回報
    let blockedNote = '';
    const alternative = alternativesTo(model)[0];
    if (isBlockedReply(response) && alternative) {
      const blockedModel = model;
      const blocked = response;
      try {
        response = await generate(alternative);
        if (!isBlockedReply(response)) {
          log.switchedFrom = { model: blockedModel, reason: 'blocked' };
          model = alternative;
          log.model = model;
        } else {
          blockedNote = ` [fallback ${alternative}: finishReason=${response.candidates?.[0]?.finishReason ?? 'none'}, blockReason=${response.promptFeedback?.blockReason ?? 'none'}]`;
          response = blocked;
        }
      } catch {
        response = blocked;
      }
    }

    const responseText = response.text;
    log.ms = Math.round(performance.now() - log.startedAt);
    log.outputChars = responseText?.length ?? 0;
    log.outputTokens = response.usageMetadata?.candidatesTokenCount;
    log.thinkingTokens = response.usageMetadata?.thoughtsTokenCount ?? 0;
    // 回覆空白或不是 JSON 時，把模型給的原因（被擋下、太長被截斷等）記在錯誤訊息裡，方便判斷與顯示
    const finishReason = response.candidates?.[0]?.finishReason;
    const blockReason = response.promptFeedback?.blockReason;
    const diagnostics = `(model=${model}, finishReason=${finishReason ?? 'none'}, blockReason=${blockReason ?? 'none'}, chars=${responseText?.length ?? 0})${blockedNote}`;
    if (!responseText) {
      throw new Error(`No response from Gemini ${diagnostics}`);
    }

    let parsed: (GeminiResponseItem | null)[] = [];
    try {
      parsed = JSON.parse(responseText);
    } catch (e) {
      console.error("Failed to parse Gemini JSON", diagnostics, e, responseText.slice(-200));
      throw new Error(`Gemini returned invalid JSON ${diagnostics}`);
    }
    if (!Array.isArray(parsed)) {
      throw new Error(`Gemini returned invalid JSON ${diagnostics}`);
    }

    log.ok = true;

    return toSegments(parsed, startTimeOffset, options?.ownStart ?? startTimeOffset, Boolean(options?.speakers?.length));

  } catch (error) {
    console.error(`Error transcribing chunk ${chunkIndex}:`, error);
    log.ms = log.ms || Math.round(performance.now() - log.startedAt);
    log.error = String((error as Error)?.message || error).slice(0, 120);
    throw error;
  }
  }, chunkIndex, options).catch(error => {
    // 選的模型額度用完、臨時改用的又一直忙：當成額度用完，整份暫停並保留進度，不要一段一段標成失敗
    const quotaError = options?.switchOnQuota && isOverloadedError(error) ? exhausted.get(options.model ?? activeModel) : undefined;
    throw quotaError ?? error;
  });
};