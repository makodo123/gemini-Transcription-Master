import { describe, it, expect } from 'vitest';
import { quotaAdvice, isDailyQuotaError, parseGeminiError, parseAudioError, isRateLimitError, isOverloadedError, ErrorType } from '../../utils/errorHandling';

/** SDK 拋出的錯誤訊息通常包含 HTTP 狀態與整段 JSON */
const apiError = (code: number, message: string, status: string) =>
  new Error(`got status: ${code}. ${JSON.stringify({ error: { code, message, status } })}`);

it('每個模型的額度都用完時，不再建議改選其他模型', () => {
  const daily = '{"quotaId":"GenerateRequestsPerDay","retryDelay":"7200s"}';
  expect(quotaAdvice(daily, '繼續轉錄')).toContain('改選其他轉錄模型');
  expect(quotaAdvice(daily, '繼續轉錄', true)).toBe('每個轉錄模型今天的額度都已用完，大約 2 小時 0 分鐘後重置。可以等重置後按「繼續轉錄」，或改用付費方案的 API Key。');
});

describe('parseGeminiError', () => {
  it.each([429, 14290, 503, 404])('回覆不能用時附的字數（%i）不會被當成錯誤代碼', chars => {
    const error = new Error(`Gemini returned invalid JSON (model=gemini-3.6-flash, finishReason=MAX_TOKENS, blockReason=none, chars=${chars})`);
    expect(isRateLimitError(error)).toBe(false);
    expect(isOverloadedError(error)).toBe(false);
    expect(parseGeminiError(error).userMessage).toContain('回覆太長被截斷');
  });

  it('API Key 無效：不可重試', () => {
    const e = parseGeminiError(apiError(400, 'API key not valid. Please pass a valid API key.', 'INVALID_ARGUMENT'));
    expect(e.type).toBe(ErrorType.INVALID_API_KEY);
    expect(e.retryable).toBe(false);
    expect(e.userMessage).toBe('API Key 無效或已過期');
  });

  it.each([
    apiError(429, 'You exceeded your current quota', 'RESOURCE_EXHAUSTED'),
    new Error('rate limit reached'),
  ])('配額或請求次數限制：%s', error => {
    const e = parseGeminiError(error);
    expect(e.type).toBe(ErrorType.QUOTA_EXCEEDED);
    expect(e.retryable).toBe(true);
    expect(e.userMessage).toBe('已達到 Gemini API 的使用額度上限');
  });

  it('網路錯誤', () => {
    const e = parseGeminiError(new TypeError('Failed to fetch'));
    expect(e.type).toBe(ErrorType.NETWORK_ERROR);
    expect(e.retryable).toBe(true);
  });

  it.each([
    [apiError(500, 'Internal error encountered.', 'INTERNAL'), 'Gemini 伺服器暫時忙碌或發生問題'],
    [apiError(503, 'The model is overloaded.', 'UNAVAILABLE'), 'Gemini 伺服器暫時忙碌或發生問題'],
    [apiError(504, 'Deadline exceeded', 'DEADLINE_EXCEEDED'), 'Gemini 回應逾時'],
    [new Error('No response from Gemini'), 'Gemini 沒有回傳可用的逐字稿內容。可以改選其他轉錄模型後再重試'],
    [new Error('Gemini returned invalid JSON (model=x, finishReason=STOP, blockReason=none, chars=10)'), 'Gemini 沒有回傳可用的逐字稿內容。可以改選其他轉錄模型後再重試（x，結束原因 STOP）'],
    [new Error('Gemini returned invalid JSON (model=x, finishReason=MAX_TOKENS, blockReason=none, chars=65000)'), 'Gemini 的回覆太長被截斷（常見於長時間重複的聲音或雜音）。可以改選其他轉錄模型後再重試（x，結束原因 MAX_TOKENS）'],
  ])('伺服器端錯誤顯示白話說明：%s', (error, message) => {
    const e = parseGeminiError(error);
    expect(e.userMessage).toBe(message);
    expect(e.retryable).toBe(true);
  });

  it('其他錯誤只附錯誤代碼，不把原始 JSON 給使用者看', () => {
    const e = parseGeminiError(apiError(400, 'Request contains an invalid argument.', 'INVALID_ARGUMENT'));
    expect(e.userMessage).toBe('Gemini 回傳了錯誤（錯誤代碼 400）');
    expect(e.userMessage).not.toContain('{');
    expect(e.message).toContain('invalid argument'); // 原文留著除錯
  });
});

describe('模型停用', () => {
  it('模型不存在：不可重試，說明模型已停用', () => {
    const e = parseGeminiError(apiError(404, 'models/gemini-3-flash-preview is not found for API version v1beta, or is not supported for generateContent.', 'NOT_FOUND'));
    expect(e.type).toBe(ErrorType.MODEL_UNAVAILABLE);
    expect(e.retryable).toBe(false);
    expect(e.userMessage).toContain('模型已停用');
  });
});

describe('isRateLimitError', () => {
  it.each(['429 Too Many Requests', 'RESOURCE_EXHAUSTED', 'exceeded your current quota'])('%s', message => {
    expect(isRateLimitError(new Error(message))).toBe(true);
  });

  it('一般錯誤不算', () => {
    expect(isRateLimitError(new Error('Internal error'))).toBe(false);
  });
});

describe('parseAudioError', () => {
  it('讀不了音檔時建議改用常見格式', () => {
    const e = parseAudioError(new Error('Unable to decode audio data'));
    expect(e.type).toBe(ErrorType.AUDIO_DECODE_ERROR);
    expect(e.userMessage).toContain('建議改用 MP3、M4A 或 WAV');
  });
});

describe('Gemini 沒有回傳內容的原因', () => {
  it.each([
    ['finishReason=SAFETY', '內容安全規則'],
    ['blockReason=PROHIBITED_CONTENT', '內容安全規則'],
    ['finishReason=RECITATION', '版權保護'],
  ])('%s：說明原因，而且不重試（重送結果一樣）', (reason, text) => {
    const e = parseGeminiError(new Error(`No response from Gemini (model=x, ${reason}, chars=0)`));
    expect(e.userMessage).toContain(text);
    expect(e.userMessage).toContain('改選其他轉錄模型');
    expect(e.retryable).toBe(false);
  });
});

describe('額度用完的說明', () => {
  const daily = new Error('got status: 429. {"error":{"code":429,"message":"You exceeded your current quota","status":"RESOURCE_EXHAUSTED","details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}]}}');
  const perMinute = new Error('got status: 429. {"error":{"code":429,"message":"You exceeded your current quota","status":"RESOURCE_EXHAUSTED","details":[{"violations":[{"quotaId":"GenerateRequestsPerMinutePerProjectPerModel-FreeTier"}]}]}}');

  it('每日額度：說明隔天重置，而且不重試（等一下再試沒有用）', () => {
    expect(isDailyQuotaError(daily)).toBe(true);
    expect(parseGeminiError(daily).retryable).toBe(false);
    expect(quotaAdvice(daily)).toContain('今天的額度已用完');
    expect(quotaAdvice(daily)).toContain('太平洋時間午夜');
  });

  it('每日額度：Google 有附時間時，直接說還要多久', () => {
    const at = (s: number) => quotaAdvice(new Error(daily.message.replace('"details":[', `"details":[{"retryDelay":"${s}s"},`)));
    expect(at(2492)).toContain('大約 42 分鐘後重置');
    expect(at(18_060)).toContain('大約 5 小時 1 分鐘後重置');
  });

  it('每分鐘額度：照舊重試；說明先等一下、一直這樣再看其他辦法', () => {
    expect(isDailyQuotaError(perMinute)).toBe(false);
    expect(parseGeminiError(perMinute).retryable).toBe(true);
    expect(quotaAdvice(perMinute)).toContain('等一兩分鐘');
    expect(quotaAdvice(perMinute)).toContain('改選其他轉錄模型');
  });

  it('依按鈕上的字說明：還沒有進度時是「開始轉錄」', () => {
    expect(quotaAdvice(daily)).toContain('按「繼續轉錄」');
    expect(quotaAdvice(perMinute, '開始轉錄')).toContain('按「開始轉錄」');
    expect(quotaAdvice(perMinute, '開始轉錄')).not.toContain('繼續轉錄');
  });

  it('不再建議「換一組 API Key」（額度是整個專案共用，同專案換 Key 沒用）', () => {
    expect(quotaAdvice(daily) + quotaAdvice(perMinute)).not.toContain('換一組');
  });
});

describe('各瀏覽器的斷線訊息', () => {
  it.each(['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed'])('%s：是網路問題，可以重試', message => {
    const e = parseGeminiError(new TypeError(message));
    expect(e.type).toBe(ErrorType.NETWORK_ERROR);
    expect(e.retryable).toBe(true);
  });
});

describe('權限、地區與付費限制', () => {
  it.each([
    [apiError(401, 'Request had invalid authentication credentials.', 'UNAUTHENTICATED'), ErrorType.INVALID_API_KEY, '無效或已過期'],
    [apiError(403, 'Requests from referer https://example.com/ are blocked.', 'PERMISSION_DENIED'), ErrorType.INVALID_API_KEY, '沒有使用權限'],
    [apiError(400, 'User location is not supported for the API use.', 'FAILED_PRECONDITION'), ErrorType.ACCESS_DENIED, '地區'],
    [apiError(402, 'Prepay credits are depleted.', 'PAYMENT_REQUIRED'), ErrorType.ACCESS_DENIED, '付費額度'],
  ])('%s', (error, type, text) => {
    const e = parseGeminiError(error);
    expect(e.type).toBe(type);
    expect(e.userMessage).toContain(text);
    expect(e.retryable).toBe(false);
  });

  it('其他 4xx 不重試，5xx 與不明錯誤才重試', () => {
    expect(parseGeminiError(apiError(400, 'Bad', 'INVALID_ARGUMENT')).retryable).toBe(false);
    expect(parseGeminiError(apiError(408, 'Slow', 'X')).retryable).toBe(true);
    expect(parseGeminiError(new Error('something odd')).retryable).toBe(true);
  });
});

it.each(['NotReadableError', 'NotFoundError'])('選檔後檔案變了（%s）：請使用者重新選擇，不說格式不支援', name => {
  const e = parseAudioError(new DOMException('The requested file could not be read', name));
  expect(e.type).toBe(ErrorType.AUDIO_DECODE_ERROR);
  expect(e.userMessage).toContain('請重新選擇一次檔案');
  expect(e.userMessage).not.toContain('格式');
});
