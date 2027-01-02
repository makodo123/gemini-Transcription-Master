// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// 用假的 SDK 取代真正的 Gemini 呼叫
const generateContent = vi.fn();
const listModels = vi.fn();
const clientOptions: unknown[] = [];
vi.mock('@google/genai', () => ({
  GoogleGenAI: class { models = { generateContent, list: listModels }; constructor(options: unknown) { clientOptions.push(options); } },
  ThinkingLevel: { MINIMAL: 'MINIMAL', LOW: 'LOW' },
  Type: { ARRAY: 'ARRAY', OBJECT: 'OBJECT', STRING: 'STRING' },
}));

const {
  transcribeChunk, requestLog, getActiveModel, resetModelSelection, pickFallbackModel, thinkingConfigFor, validateApiKey, MODEL_NAME,
  buildTranscriptionPrompt, cleanSpeakerHints, OTHER_SPEAKER, MODEL_CHOICES, alternativesTo, setPreferredModel, getPreferredModel, REQUEST_TIMEOUT_MS,
  allModelsExhausted, modelLabel, quotaSubstitute, resetExhaustedModels,
} = await import('../../services/geminiService');
const { parseGeminiError, ErrorType } = await import('../../utils/errorHandling');

const audio = new Blob([new Uint8Array(64)], { type: 'audio/wav' });
const reply = (items: object[]) => ({ text: JSON.stringify(items), usageMetadata: { candidatesTokenCount: 10, thoughtsTokenCount: 0 } });
const serverError = () => new Error('got status: 500. {"error":{"code":500,"message":"Internal error","status":"INTERNAL"}}');

beforeEach(() => {
  generateContent.mockReset();
  listModels.mockReset();
  setPreferredModel(MODEL_NAME);
  resetModelSelection();
  requestLog.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('transcribeChunk', () => {
  it('把片段內的相對時間換成整個檔案的絕對時間（支援 MM:SS 與 HH:MM:SS）', async () => {
    generateContent.mockResolvedValue(reply([
      { speaker: '講者 1', timestamp: '01:05', text: '甲' },
      { speaker: '講者 2', timestamp: '00:01:30', text: '乙' },
      { speaker: '講者 1', timestamp: '???', text: '丙' },
    ]));
    const segments = await transcribeChunk(audio, 'key', 1, 300);
    expect(segments.map(s => s.startTimeSeconds)).toEqual([365, 390, 390]);
    expect(segments.map(s => s.text)).toEqual(['甲', '乙', '丙']);
  });

  it('停止時中斷進行中的請求', async () => {
    let sent: AbortSignal | undefined;
    generateContent.mockImplementation(({ config }) => { sent = config.abortSignal; return new Promise((_, reject) => sent!.addEventListener('abort', () => reject(new Error('aborted')))); });
    const controller = new AbortController();
    const result = transcribeChunk(audio, 'key', 0, 0, { signal: controller.signal });
    const rejected = expect(result).rejects.toThrow('aborted');
    await vi.waitFor(() => expect(sent).toBeDefined());
    controller.abort();
    await rejected;
    expect(sent!.aborted).toBe(true);
    expect(generateContent).toHaveBeenCalledTimes(1);
  });

  it('請求一直沒有回應：逾時後中斷連線並重試', async () => {
    const signals: AbortSignal[] = [];
    generateContent.mockImplementationOnce(({ config }) => { signals.push(config.abortSignal); return new Promise(() => {}); });
    generateContent.mockResolvedValueOnce(reply([{ speaker: 'A', timestamp: '00:01', text: '第二次成功' }]));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const result = transcribeChunk(audio, 'key', 0, 0, { maxRetries: 1, retryDelay: 1 });
    while (generateContent.mock.calls.length === 0) await new Promise(resolve => setImmediate(resolve));
    // 逾時當成忙碌，等 5 秒後重試
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 6000);
    expect((await result)[0].text).toBe('第二次成功');
    expect(signals[0].aborted).toBe(true);
  });

  it('時間看不懂的句子不丟掉：沿用前一句的時間；開頭的用後一句的；全部看不懂放在這段開頭', async () => {
    const times = async (stamps: unknown[]) => {
      generateContent.mockResolvedValueOnce(reply(stamps.map(timestamp => ({ speaker: 'A', timestamp, text: 'x' }))));
      return (await transcribeChunk(audio, 'key', 1, 290, { ownStart: 300 })).map(s => s.startTimeSeconds);
    };
    expect(await times(['01:00', '???', '02:00'])).toEqual([350, 350, 410]);
    expect(await times(['???', '01:00'])).toEqual([350, 350]);
    expect(await times(['???', undefined])).toEqual([300, 300]);
  });

  it('欄位缺漏：沒有講者當成空白，沒有文字的略過，不會讓後面的功能壞掉', async () => {
    generateContent.mockResolvedValue(reply([{ timestamp: '00:01', text: '沒有講者' }, { speaker: 'A', timestamp: '00:02' }, { speaker: 'A', timestamp: '00:03', text: '  ' }, null as never]));
    const segments = await transcribeChunk(audio, 'key', 0, 0);
    expect(segments.map(s => [s.speaker, s.text])).toEqual([['', '沒有講者']]);
  });

  it('可重試的錯誤會重試，最後一次仍失敗才拋出', async () => {
    generateContent.mockRejectedValue(serverError());
    await expect(transcribeChunk(audio, 'key', 0, 0, { maxRetries: 2, retryDelay: 1 })).rejects.toThrow('Internal error');
    expect(generateContent).toHaveBeenCalledTimes(3);
    expect(requestLog.map(r => r.attempt)).toEqual([1, 2, 3]);
  });

  it('重試後成功就回傳結果', async () => {
    generateContent.mockRejectedValueOnce(serverError()).mockResolvedValue(reply([{ speaker: 'A', timestamp: '00:01', text: 'ok' }]));
    const segments = await transcribeChunk(audio, 'key', 0, 0, { maxRetries: 3, retryDelay: 1 });
    expect(segments).toHaveLength(1);
    expect(generateContent).toHaveBeenCalledTimes(2);
  });

  it('API Key 無效時不重試', async () => {
    generateContent.mockRejectedValue(new Error('API key not valid. Please pass a valid API key.'));
    await expect(transcribeChunk(audio, 'bad', 0, 0, { maxRetries: 3, retryDelay: 1 })).rejects.toThrow('API key');
    expect(generateContent).toHaveBeenCalledTimes(1);
  });

  it('空白或不是 JSON 的回應會重試', async () => {
    generateContent.mockResolvedValueOnce({ text: '' }).mockResolvedValueOnce({ text: 'not json' }).mockResolvedValue(reply([]));
    await expect(transcribeChunk(audio, 'key', 0, 0, { maxRetries: 3, retryDelay: 1 })).resolves.toEqual([]);
    expect(generateContent).toHaveBeenCalledTimes(3);
  });

  it('請求次數過多時通知呼叫端，並等比一般錯誤更久才重試', async () => {
    vi.useFakeTimers();
    generateContent.mockRejectedValueOnce(new Error('429 RESOURCE_EXHAUSTED')).mockResolvedValue(reply([]));
    const onRateLimited = vi.fn();
    const result = transcribeChunk(audio, 'key', 0, 0, { maxRetries: 1, retryDelay: 1, onRateLimited });
    await vi.advanceTimersByTimeAsync(4000);
    expect(generateContent).toHaveBeenCalledTimes(1); // 5 秒還沒到
    await vi.advanceTimersByTimeAsync(1500);
    await expect(result).resolves.toEqual([]);
    expect(generateContent).toHaveBeenCalledTimes(2);
    expect(onRateLimited).toHaveBeenCalledTimes(1);
  });

  it('等待重試時按停止，立刻結束且不再送出請求', async () => {
    vi.useFakeTimers();
    generateContent.mockRejectedValue(serverError());
    const controller = new AbortController();
    const result = transcribeChunk(audio, 'key', 0, 0, { maxRetries: 3, retryDelay: 10_000, signal: controller.signal });
    const settled = expect(result).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    await settled;
    expect(generateContent).toHaveBeenCalledTimes(1);
  });
});

// 模擬 SDK 的分頁列表（可以 for await 逐一取出）
const pagerOf = (names: string[]) => (async function* () {
  for (const name of names) yield { name: `models/${name}`, supportedActions: ['generateContent', 'countTokens'] };
})();
const notFound = (model: string) =>
  new Error(`got status: 404. {"error":{"code":404,"message":"models/${model} is not found for API version v1beta, or is not supported for generateContent.","status":"NOT_FOUND"}}`);

describe('模型停用時的備援', () => {
  it('思考設定依模型世代：3 以後用 thinkingLevel，2.5 用 thinkingBudget', () => {
    expect(thinkingConfigFor('gemini-3-flash-preview')).toEqual({ thinkingLevel: 'MINIMAL' });
    expect(thinkingConfigFor('gemini-3.6-flash')).toEqual({ thinkingLevel: 'MINIMAL' });
    // 3.8 起不支援 minimal，送了會失敗
    expect(thinkingConfigFor('gemini-3.8-flash')).toEqual({ thinkingLevel: 'LOW' });
    expect(thinkingConfigFor('gemini-4-flash')).toEqual({ thinkingLevel: 'LOW' });
    expect(thinkingConfigFor('gemini-2.5-flash')).toEqual({ thinkingBudget: 0 });
  });

  it('挑替代模型：正式版 Flash 優先、版本新的優先，排除 Lite、圖片、語音等特殊版本', () => {
    const models = (names: string[]) => names.map(n => ({ name: `models/${n}`, supportedActions: ['generateContent'] }));
    expect(pickFallbackModel(models([
      'gemini-2.5-flash', 'gemini-3-flash', 'gemini-4-flash-preview', 'gemini-3-flash-lite', 'gemini-3-flash-image', 'gemini-3-pro',
    ]), MODEL_NAME)).toBe('gemini-3-flash');
    expect(pickFallbackModel(models(['gemini-2.5-flash', 'gemini-4-flash-preview']), 'gemini-2.5-flash')).toBe('gemini-4-flash-preview');
    expect(pickFallbackModel(models(['gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-3.5-flash-lite']), MODEL_NAME)).toBe('gemini-3.8-flash');
    expect(pickFallbackModel(models(['gemini-2.0-flash', 'gemini-3-flash-lite']), MODEL_NAME)).toBeNull();
    expect(pickFallbackModel([{ name: 'models/gemini-3-flash', supportedActions: ['embedContent'] }], MODEL_NAME)).toBeNull();
  });

  it('預設模型 404：查一次可用模型、改用替代模型馬上重送，之後的請求都用新模型', async () => {
    generateContent.mockImplementation(({ model }) =>
      model === MODEL_NAME ? Promise.reject(notFound(model)) : Promise.resolve(reply([{ speaker: 'A', timestamp: '00:01', text: 'ok' }])));
    listModels.mockImplementation(() => Promise.resolve(pagerOf(['gemini-2.5-flash', 'gemini-3-flash'])));

    // 三段同時遇到 404，只查一次模型列表
    const results = await Promise.all([0, 1, 2].map(i => transcribeChunk(audio, 'key', i, i * 300, { retryDelay: 1 })));
    expect(results.every(r => r.length === 1)).toBe(true);
    expect(listModels).toHaveBeenCalledTimes(1);
    expect(getActiveModel()).toBe('gemini-3-flash');
    const fallbackCall = generateContent.mock.calls.find(([req]) => req.model === 'gemini-3-flash')![0];
    expect(fallbackCall.config.thinkingConfig).toEqual({ thinkingLevel: 'MINIMAL' });

    generateContent.mockClear();
    await transcribeChunk(audio, 'key', 3, 900);
    expect(generateContent.mock.calls.map(([req]) => req.model)).toEqual(['gemini-3-flash']);
  });

  it('改用 2.5 時換成 thinkingBudget 設定', async () => {
    generateContent.mockImplementation(({ model }) =>
      model === MODEL_NAME ? Promise.reject(notFound(model)) : Promise.resolve(reply([])));
    listModels.mockResolvedValue(pagerOf(['gemini-2.5-flash']));
    await transcribeChunk(audio, 'key', 0, 0);
    expect(generateContent.mock.calls.at(-1)![0].config.thinkingConfig).toEqual({ thinkingBudget: 0 });
  });

  it('找不到替代模型：不重試，錯誤歸類為「模型無法使用」', async () => {
    generateContent.mockRejectedValue(notFound(MODEL_NAME));
    listModels.mockResolvedValue(pagerOf(['gemini-3-pro', 'gemini-3-flash-lite']));
    const error = await transcribeChunk(audio, 'key', 0, 0, { maxRetries: 3, retryDelay: 1 }).catch(e => e);
    expect(parseGeminiError(error).type).toBe(ErrorType.MODEL_UNAVAILABLE);
    expect(parseGeminiError(error).retryable).toBe(false);
    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(getActiveModel()).toBe(MODEL_NAME);
  });
});

describe('validateApiKey', () => {
  it('列得出模型就是有效', async () => {
    listModels.mockResolvedValue(pagerOf(['gemini-3-flash']));
    await expect(validateApiKey('good')).resolves.toBe('valid');
  });

  it('API Key 錯誤時回報無效', async () => {
    listModels.mockRejectedValue(new Error('got status: 400. API key not valid. Please pass a valid API key.'));
    await expect(validateApiKey('bad')).resolves.toBe('invalid');
  });

  it('網路等其他問題無法判斷', async () => {
    listModels.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(validateApiKey('maybe')).resolves.toBe('unknown');
  });
});

describe('講者名單', () => {
  it('沒有名單時照舊用「講者 1」編號', () => {
    expect(buildTranscriptionPrompt()).toContain('講者 1, 講者 2');
  });

  it('有名單時列出名字與角色，並要求依角色判斷、不照誰先開口', () => {
    const prompt = buildTranscriptionPrompt([{ name: '面試官', role: '提問的人' }, { name: '我', role: '' }]);
    expect(prompt).toContain('- 面試官：提問的人');
    expect(prompt).toMatch(/- 我\n/);
    expect(prompt).toContain('不要照誰先開口來分配名字');
    expect(prompt).toContain(`填「${OTHER_SPEAKER}」`);
    expect(prompt).not.toContain('講者 1, 講者 2');
    expect(prompt).toContain('不要猜測、補充或編造');
  });

  it('整理名單：去掉空白、沒有名字的列與重複的名字', () => {
    expect(cleanSpeakerHints([
      { name: ' 面試官 ', role: ' 提問的人 ' },
      { name: '', role: '沒有名字' },
      { name: '面試官', role: '重複' },
      { name: '我', role: '' },
    ])).toEqual([{ name: '面試官', role: '提問的人' }, { name: '我', role: '' }]);
  });

  it('送出的請求帶著名單', async () => {
    generateContent.mockResolvedValue(reply([]));
    await transcribeChunk(audio, 'key', 0, 0, { speakers: [{ name: '面試官', role: '提問的人' }] });
    const parts = generateContent.mock.calls[0][0].contents.parts;
    expect(parts[1].text).toContain('- 面試官：提問的人');
    // 講者只能從名單裡選；沒有名單時不限制
    const speakerSchema = () => generateContent.mock.calls.at(-1)![0].config.responseSchema.items.properties.speaker;
    expect(speakerSchema().enum).toEqual(['面試官', OTHER_SPEAKER]);
    await transcribeChunk(audio, 'key', 0, 0);
    expect(speakerSchema().enum).toBeUndefined();
  });
});

describe('選擇轉錄模型', () => {
  it('選項第一個是預設；選了之後請求就用那個模型', async () => {
    expect(MODEL_CHOICES[0].id).toBe(MODEL_NAME);
    setPreferredModel('gemini-3-flash-preview');
    expect(getActiveModel()).toBe('gemini-3-flash-preview');
    generateContent.mockResolvedValue(reply([]));
    await transcribeChunk(audio, 'key', 0, 0);
    expect(generateContent.mock.calls[0][0].model).toBe('gemini-3-flash-preview');
  });

  it('3.8 不在選單裡，但其他模型都忙碌或額度用完時仍會改用；它不支援 minimal 思考，要送 low', async () => {
    expect(MODEL_CHOICES.map(c => c.id)).toEqual(['gemini-3.6-flash', 'gemini-3-flash-preview']);
    setPreferredModel('gemini-3.8-flash');
    expect(getPreferredModel()).toBe(MODEL_NAME);
    expect(alternativesTo('gemini-3.6-flash')).toEqual(['gemini-3-flash-preview', 'gemini-3.8-flash']);
    expect(modelLabel('gemini-3.8-flash')).toBe('Gemini 3.8 Flash');
    generateContent.mockResolvedValue(reply([]));
    await transcribeChunk(audio, 'key', 0, 0, { model: 'gemini-3.8-flash' });
    expect(generateContent.mock.calls[0][0].config.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
  });

  it('不在選項裡的模型當作預設', () => {
    setPreferredModel('gemini-9-nonsense');
    expect(getPreferredModel()).toBe(MODEL_NAME);
  });

  it('換 API Key 重設後回到「選的」模型，不是預設', () => {
    setPreferredModel('gemini-3-flash-preview');
    resetModelSelection();
    expect(getActiveModel()).toBe('gemini-3-flash-preview');
  });
});

describe('沒有回傳內容時記下原因', () => {
  it('回覆空白：錯誤訊息帶著模型與結束原因', async () => {
    generateContent.mockResolvedValue({ text: '', candidates: [{ finishReason: 'SAFETY' }], usageMetadata: {} });
    await expect(transcribeChunk(audio, 'key', 0, 0, { maxRetries: 3, retryDelay: 1 })).rejects.toThrow(/No response from Gemini \(model=gemini-3.6-flash, finishReason=SAFETY/);
    expect(generateContent).toHaveBeenCalledTimes(2); // 被擋下：改用另一個模型試一次（都不行就不再重試）
  });

  it('JSON 被截斷：訊息帶著 MAX_TOKENS，並且會重試', async () => {
    generateContent.mockResolvedValue({ text: '[{"speaker":"A","timest', candidates: [{ finishReason: 'MAX_TOKENS' }], usageMetadata: {} });
    await expect(transcribeChunk(audio, 'key', 0, 0, { maxRetries: 2, retryDelay: 1 })).rejects.toThrow(/invalid JSON .*finishReason=MAX_TOKENS/);
    expect(generateContent).toHaveBeenCalledTimes(3);
  });

  it('回傳的不是陣列也當作無效', async () => {
    generateContent.mockResolvedValue({ text: '{"error":"x"}', candidates: [{ finishReason: 'STOP' }], usageMetadata: {} });
    await expect(transcribeChunk(audio, 'key', 0, 0, { maxRetries: 0 })).rejects.toThrow(/invalid JSON/);
  });
});

describe('被擋下的段落改用另一個模型', () => {
  const blocked = { text: undefined, promptFeedback: { blockReason: 'OTHER' }, usageMetadata: {} };
  const ok = reply([{ speaker: 'A', timestamp: '00:01', text: '好' }]);

  it('選的模型擋下就改用 3.6，成功就當作這一段的結果，並記下是哪個模型擋的', async () => {
    setPreferredModel('gemini-3-flash-preview');
    generateContent.mockImplementation(({ model }: { model: string }) => Promise.resolve(model === 'gemini-3-flash-preview' ? blocked : ok));
    const segments = await transcribeChunk(audio, 'key', 0, 0, { maxRetries: 3, retryDelay: 1 });
    expect(segments.map(s => s.text)).toEqual(['好']);
    expect(generateContent.mock.calls.map(c => c[0].model)).toEqual(['gemini-3-flash-preview', 'gemini-3.6-flash']);
    // 換的模型用自己的思考設定（3.6 可以用 minimal）
    expect(generateContent.mock.calls[1][0].config.thinkingConfig).toEqual({ thinkingLevel: 'MINIMAL' });
    expect(requestLog.at(-1)).toMatchObject({ ok: true, model: 'gemini-3.6-flash', switchedFrom: { model: 'gemini-3-flash-preview', reason: 'blocked' } });
    // 只有這一段改用，選的模型不變
    expect(getActiveModel()).toBe('gemini-3-flash-preview');
  });

  it('兩個模型都擋下：照原本的原因回報，附上另一個模型的結果，不再重試', async () => {
    setPreferredModel('gemini-3-flash-preview');
    generateContent.mockResolvedValue(blocked);
    await expect(transcribeChunk(audio, 'key', 0, 0, { maxRetries: 3, retryDelay: 1 }))
      .rejects.toThrow(/model=gemini-3-flash-preview, finishReason=none, blockReason=OTHER.*fallback gemini-3\.6-flash/);
    expect(generateContent).toHaveBeenCalledTimes(2);
  });

  it('另一個模型出錯（例如額度用完）：照原本被擋下的原因回報', async () => {
    setPreferredModel('gemini-3-flash-preview');
    generateContent.mockImplementation(({ model }: { model: string }) =>
      model === 'gemini-3-flash-preview' ? Promise.resolve(blocked) : Promise.reject(new Error('503 UNAVAILABLE')));
    await expect(transcribeChunk(audio, 'key', 0, 0, { maxRetries: 0 })).rejects.toThrow(/No response from Gemini \(model=gemini-3-flash-preview/);
  });

  it('不是被擋下（伺服器錯誤、空陣列）就不換模型', async () => {
    setPreferredModel('gemini-3-flash-preview');
    generateContent.mockResolvedValue(reply([]));
    await transcribeChunk(audio, 'key', 0, 0, { maxRetries: 0 });
    expect(generateContent).toHaveBeenCalledTimes(1);
  });
});

describe('SDK 設定', () => {
  it('固定使用 v1beta（SDK 3 預設改成 v1，部分 preview 模型只在 v1beta）', async () => {
    clientOptions.length = 0;
    generateContent.mockResolvedValue(reply([]));
    await transcribeChunk(audio, 'key', 0, 0);
    expect(clientOptions.at(-1)).toEqual({ apiKey: 'key', apiVersion: 'v1beta' });
  });
});

it('Gemini 夾了簡體字：內文與自己取的講者名稱改成繁體，使用者填的名字不動', async () => {
  generateContent.mockResolvedValue(reply([{ speaker: '面试官', timestamp: '00:01', text: '你有什么問題？' }]));
  expect(await transcribeChunk(audio, 'key', 0, 0)).toMatchObject([{ speaker: '面試官', text: '你有什麼問題？' }]);
  expect(await transcribeChunk(audio, 'key', 0, 0, { speakers: [{ name: '面试官', role: '' }] })).toMatchObject([{ speaker: '面试官', text: '你有什麼問題？' }]);
});

it('沒有名單時講者編號統一寫成「講者 2」，不會因為寫法不同多出一位；真正的名字不動', async () => {
  const names = ['講者 2', 'speaker 2', 'Speaker 02', 'SPEAKER_2', '講者2', '说话者 2', ' 講者 2 '];
  const others = ['講者 12', '王小明', 'Speaker', 'Amy 2', '主持人'];
  generateContent.mockResolvedValue(reply([...names, ...others].map(speaker => ({ speaker, timestamp: '00:01', text: '好' }))));
  const speakers = (await transcribeChunk(audio, 'key', 0, 0)).map(s => s.speaker);
  expect(speakers).toEqual([...names.map(() => '講者 2'), ...others]);
  // 使用者自己填的名字照原樣
  expect((await transcribeChunk(audio, 'key', 0, 0, { speakers: [{ name: 'speaker 2', role: '' }] }))[1].speaker).toBe('speaker 2');
});

describe('模型忙碌（503）', () => {
  const busy = () => new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}');
  const ok = reply([{ speaker: 'A', timestamp: '00:01', text: '好' }]);
  const usedModels = () => generateContent.mock.calls.map(c => c[0].model);
  const drain = async (work: Promise<unknown>, ms: number) => {
    work.catch(() => {});
    for (let i = 0; i < ms / 1000; i++) { await vi.advanceTimersByTimeAsync(1000); await new Promise(resolve => setImmediate(resolve)); }
  };

  it('第一次先等 5 秒；第二次還是忙就請別的模型轉，選的模型不變', async () => {
    generateContent.mockImplementation(({ model }) => model === 'gemini-3-flash-preview' ? Promise.resolve(ok) : Promise.reject(busy()));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const waits: unknown[] = [];
    const work = transcribeChunk(audio, 'key', 0, 0, { maxRetries: 3, onWait: r => waits.push(r) });
    await drain(work, 3000);
    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(waits).toEqual(['busy']);
    await drain(work, 4000);
    expect((await work).map(s => s.text)).toEqual(['好']);
    expect(usedModels()).toEqual(['gemini-3.6-flash', 'gemini-3.6-flash', 'gemini-3-flash-preview']);
    expect(requestLog.at(-1)).toMatchObject({ ok: true, model: 'gemini-3-flash-preview', switchedFrom: { model: 'gemini-3.6-flash', reason: 'busy' } });
    expect(getActiveModel()).toBe('gemini-3.6-flash');
    expect(waits).toEqual(['busy', null]);
  });

  it('429 依 Google 建議的秒數等待', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    generateContent.mockRejectedValueOnce(new Error('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"retryDelay":"20s"}]}}')).mockResolvedValueOnce(ok);
    const work = transcribeChunk(audio, 'key', 0, 0, { maxRetries: 1 });
    await drain(work, 18000);
    expect(generateContent).toHaveBeenCalledTimes(1);
    await drain(work, 8000);
    expect(generateContent).toHaveBeenCalledTimes(2);
    await work;
  });
});

describe('今天的額度用完時自動換模型', () => {
  const daily = () => new Error('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]},{"retryDelay":"3600s"}]}}');
  const busy = () => new Error('{"error":{"code":503,"status":"UNAVAILABLE"}}');
  const ok = reply([{ speaker: 'A', timestamp: '00:01', text: '好' }]);
  const usedModels = () => generateContent.mock.calls.map(c => c[0].model);
  const only = (states: Record<string, () => unknown>) =>
    generateContent.mockImplementation(async ({ model }) => { const result = states[model](); if (result instanceof Error) throw result; return result; });

  it('馬上改用另一個模型，不等待；同一輪之後直接用它，不再試額度用完的', async () => {
    only({ 'gemini-3.6-flash': daily, 'gemini-3-flash-preview': () => ok });
    expect((await transcribeChunk(audio, 'key', 0, 0, { switchOnQuota: true })).map(s => s.text)).toEqual(['好']);
    expect(requestLog.at(-1)).toMatchObject({ ok: true, model: 'gemini-3-flash-preview', switchedFrom: { model: 'gemini-3.6-flash', reason: 'quota' } });
    expect(quotaSubstitute()).toEqual({ from: 'gemini-3.6-flash', to: 'gemini-3-flash-preview' });
    await transcribeChunk(audio, 'key', 1, 300, { switchOnQuota: true });
    expect(usedModels()).toEqual(['gemini-3.6-flash', 'gemini-3-flash-preview', 'gemini-3-flash-preview']);
    // 選的模型不變；下一輪重新從它試起
    expect(getActiveModel()).toBe('gemini-3.6-flash');
    resetExhaustedModels();
    expect(quotaSubstitute()).toBeNull();
  });

  it('關閉時不換模型，照舊回報額度用完', async () => {
    only({ 'gemini-3.6-flash': daily, 'gemini-3-flash-preview': () => ok });
    await expect(transcribeChunk(audio, 'key', 0, 0, { switchOnQuota: false })).rejects.toThrow(/PerDay/);
    expect(usedModels()).toEqual(['gemini-3.6-flash']);
  });

  it('每個模型都用完才回報，每個只試一次', async () => {
    generateContent.mockImplementation(async () => { throw daily(); });
    await expect(transcribeChunk(audio, 'key', 0, 0, { switchOnQuota: true })).rejects.toThrow(/PerDay/);
    expect(usedModels()).toEqual(['gemini-3.6-flash', 'gemini-3-flash-preview', 'gemini-3.8-flash']);
    expect(allModelsExhausted()).toBe(true);
    await expect(transcribeChunk(audio, 'key', 1, 300, { switchOnQuota: true })).rejects.toThrow(/PerDay/);
    expect(generateContent).toHaveBeenCalledTimes(3); // 已知都用完，不再送
  });

  it('改用的模型一直忙：當成額度用完（整份暫停、保留進度），不是標成失敗', async () => {
    only({ 'gemini-3.6-flash': daily, 'gemini-3-flash-preview': busy, 'gemini-3.8-flash': busy });
    const error = await transcribeChunk(audio, 'key', 0, 0, { switchOnQuota: true, maxRetries: 0 }).catch(e => e);
    expect(parseGeminiError(error).type).toBe(ErrorType.QUOTA_EXCEEDED);
  });

  it('改用的模型剛好已停用：再換下一個', async () => {
    only({ 'gemini-3.6-flash': daily, 'gemini-3-flash-preview': () => new Error('{"error":{"code":404,"message":"models/x is not found","status":"NOT_FOUND"}}'), 'gemini-3.8-flash': () => ok });
    await transcribeChunk(audio, 'key', 0, 0, { switchOnQuota: true });
    expect(requestLog.at(-1)).toMatchObject({ ok: true, model: 'gemini-3.8-flash' });
    expect(getActiveModel()).toBe('gemini-3.6-flash');
  });

  it('給使用者看的模型名稱不含括號裡的說明', () => {
    expect(modelLabel('gemini-3.6-flash')).toBe('Gemini 3.6 Flash');
    expect(modelLabel('gemini-x')).toBe('gemini-x');
  });
});

it('有填專有名詞才加進指示', () => {
  expect(buildTranscriptionPrompt()).not.toContain('專有名詞可');
  expect(buildTranscriptionPrompt()).not.toContain('6.');
  expect(buildTranscriptionPrompt([], ['王曉薇', '晴川科技'])).toMatch(/6\. .*沒有聽到的不要寫進去：王曉薇、晴川科技$/);
});

it('驗證 API Key 只送一次請求，不會把所有模型一頁一頁列完', async () => {
  let pages = 0;
  listModels.mockImplementation(async () => { pages++; return { async *[Symbol.asyncIterator]() { for (let i = 0; i < 77; i++) { pages++; yield { name: `m${i}` }; } } }; });
  expect(await validateApiKey('key')).toBe('valid');
  expect(pages).toBe(1);
});
