/**
 * 錯誤類型
 */
export enum ErrorType {
  NETWORK_ERROR = 'NETWORK_ERROR',
  API_ERROR = 'API_ERROR',
  AUDIO_DECODE_ERROR = 'AUDIO_DECODE_ERROR',
  QUOTA_EXCEEDED = 'QUOTA_EXCEEDED',
  INVALID_API_KEY = 'INVALID_API_KEY',
  /** 帳號或地區的限制：每一段都會失敗，換段落、重試都沒用 */
  ACCESS_DENIED = 'ACCESS_DENIED',
  MODEL_UNAVAILABLE = 'MODEL_UNAVAILABLE',
  UNKNOWN_ERROR = 'UNKNOWN_ERROR'
}

/**
 * 應用程式錯誤：帶著給使用者看的說明與是否值得重試
 */
export class AppError extends Error {
  type: ErrorType;
  retryable: boolean;
  userMessage: string;

  constructor(
    type: ErrorType,
    message: string,
    userMessage: string,
    retryable: boolean = false
  ) {
    super(message);
    this.type = type;
    this.userMessage = userMessage;
    this.retryable = retryable;
    this.name = 'AppError';
  }
}

/** 我們自己產生的錯誤：Gemini 有回覆，但沒有內容或不是 JSON */
const UNUSABLE_REPLY = /^(No response from Gemini|Gemini returned invalid JSON)/;

/** 錯誤訊息是否符合；「有回覆但不能用」的訊息附有字數，剛好是 429、503 時不能當成錯誤代碼 */
const messageMatches = (error: unknown, pattern: RegExp): boolean => {
  const message = String((error as Error)?.message || error);
  return !UNUSABLE_REPLY.test(message) && pattern.test(message);
};

export const isRateLimitError = (error: unknown): boolean =>
  messageMatches(error, /\b429\b|RESOURCE_EXHAUSTED|quota|rate limit/i);

/** 模型太多人用、暫時忙不過來（503、或一直沒回應）：過一會兒會恢復，別的模型可能沒事 */
export const isOverloadedError = (error: unknown): boolean =>
  messageMatches(error, /\b50[34]\b|UNAVAILABLE|DEADLINE_EXCEEDED|overloaded|high demand|timed out/i);

/** 429 的回應常附上建議等幾秒；沒有就是 null */
export const suggestedRetryMs = (error: unknown): number | null => {
  const seconds = String((error as Error)?.message || error).match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/)?.[1];
  return seconds ? Number(seconds) * 1000 : null;
};

/** 429 是「今天的額度」用完（每日額度）；等一下再試沒有用，要等隔天重置 */
export const isDailyQuotaError = (error: unknown): boolean =>
  /PerDay|requests per day|\bRPD\b/i.test(String((error as Error)?.message || error));

/** 每日額度何時重置：Google 通常會附上還要幾秒 */
const dailyReset = (error: unknown): string => {
  const ms = suggestedRetryMs(error);
  if (!ms || ms > 24 * 3600 * 1000) return '每日額度在太平洋時間午夜（約台灣時間下午 3 到 4 點）重置';
  const minutes = Math.ceil(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  return `大約 ${hours > 0 ? `${hours} 小時 ` : ''}${minutes % 60} 分鐘後重置`;
};

/**
 * 額度用完之後該怎麼做。額度是整個 Google 專案共用（換同一專案的另一組 API Key 沒用），
 * 不同模型的額度分開計算；每日額度在太平洋時間午夜重置。
 */
export const quotaAdvice = (error: unknown, resumeLabel: '繼續轉錄' | '開始轉錄' = '繼續轉錄', allModels = false): string =>
  allModels
    ? `每個轉錄模型今天的額度都已用完，${dailyReset(error)}。可以等重置後按「${resumeLabel}」，或改用付費方案的 API Key。`
    : isDailyQuotaError(error)
    ? `今天的額度已用完，${dailyReset(error)}。可以等重置後按「${resumeLabel}」，或改選其他轉錄模型、改用付費方案的 API Key。`
    : `請等一兩分鐘後按「${resumeLabel}」。如果一直這樣，可能是今天的額度用完了：可以改選其他轉錄模型、改用付費方案的 API Key，或等每日額度重置（太平洋時間午夜，約台灣時間下午 3 到 4 點）。`;

/** 模型不存在或已停用（例如預覽版模型下架） */
export const isModelNotFoundError = (error: unknown): boolean => {
  const message = String((error as Error)?.message || error);
  return /NOT_FOUND|\b404\b|is not supported for generateContent/i.test(message) && /model/i.test(message);
};

/**
 * 把 Gemini API 的錯誤轉成白話說明
 */
export const parseGeminiError = (error: any): AppError => {
  const errorMessage = error?.message || error?.toString() || '';

  // 有回覆但不能用：要最先判斷，訊息裡附的字數等數字才不會被當成下面的錯誤代碼
  if (UNUSABLE_REPLY.test(errorMessage)) {
    // 附上模型與結束原因，使用者回報問題時才知道發生了什麼
    const found = errorMessage.match(/model=([^,)\s]+), finishReason=([^,)\s]+)/);
    const detail = found ? `（${found[1]}，結束原因 ${found[2]}）` : '';
    // 被安全規則或版權偵測擋下時，同一段音訊重送也是一樣的結果，不重試
    if (/finishReason=(SAFETY|PROHIBITED_CONTENT|BLOCKLIST|SPII)|blockReason=(SAFETY|PROHIBITED_CONTENT|BLOCKLIST|OTHER)/i.test(errorMessage)) {
      return new AppError(ErrorType.API_ERROR, errorMessage, 'Gemini 因內容安全規則沒有回傳逐字稿。可以改選其他轉錄模型後再重試' + detail, false);
    }
    if (/finishReason=RECITATION/i.test(errorMessage)) {
      return new AppError(ErrorType.API_ERROR, errorMessage, 'Gemini 認為這段聲音可能是受版權保護的內容（例如音樂）而沒有回傳逐字稿。可以改選其他轉錄模型後再重試' + detail, false);
    }
    if (/finishReason=MAX_TOKENS/i.test(errorMessage)) {
      return new AppError(ErrorType.API_ERROR, errorMessage, 'Gemini 的回覆太長被截斷（常見於長時間重複的聲音或雜音）。可以改選其他轉錄模型後再重試' + detail, true);
    }
    return new AppError(ErrorType.API_ERROR, errorMessage, 'Gemini 沒有回傳可用的逐字稿內容。可以改選其他轉錄模型後再重試' + detail, true);
  }

  // API Key 錯誤
  if (/API key|API_KEY_INVALID|authentication|UNAUTHENTICATED/i.test(errorMessage)) {
    return new AppError(
      ErrorType.INVALID_API_KEY,
      errorMessage,
      'API Key 無效或已過期',
      false
    );
  }

  // Key 本身存在，但被擋下：設了網站或服務限制、專案被停用等
  if (/PERMISSION_DENIED|"code"\s*:\s*403/i.test(errorMessage)) {
    return new AppError(
      ErrorType.INVALID_API_KEY,
      errorMessage,
      '這組 API Key 沒有使用權限，可能是設了使用限制，或所屬的 Google 專案被停用',
      false
    );
  }

  if (/location is not supported/i.test(errorMessage)) {
    return new AppError(ErrorType.ACCESS_DENIED, errorMessage, 'Google 沒有在您目前的地區提供 Gemini API', false);
  }

  if (/"code"\s*:\s*402/.test(errorMessage)) {
    return new AppError(ErrorType.ACCESS_DENIED, errorMessage, '這個 Google 專案的付費額度已用完，請到 Google AI Studio 儲值', false);
  }

  // 配額超限
  if (isRateLimitError(error)) {
    return new AppError(
      ErrorType.QUOTA_EXCEEDED,
      errorMessage,
      '已達到 Gemini API 的使用額度上限',
      !isDailyQuotaError(error)
    );
  }

  // 網絡錯誤
  // Chrome 是 Failed to fetch、Firefox 是 NetworkError、Safari 是 Load failed
  if (/network|fetch|load failed|connection/i.test(errorMessage)) {
    return new AppError(
      ErrorType.NETWORK_ERROR,
      errorMessage,
      '網路連線發生問題，請檢查您的網路連線',
      true
    );
  }

  // 模型已停用且找不到替代模型：重試也沒用
  if (isModelNotFoundError(error)) {
    return new AppError(ErrorType.MODEL_UNAVAILABLE, errorMessage, '目前使用的 Gemini 模型已停用，也找不到可以替代的模型', false);
  }

  // 以下都顯示白話說明，不把原始錯誤內容（常是一整段 JSON）秀給使用者；原文留在 message 供除錯
  if (/\b50[03]\b|INTERNAL|UNAVAILABLE|overloaded/i.test(errorMessage)) {
    return new AppError(ErrorType.API_ERROR, errorMessage, 'Gemini 伺服器暫時忙碌或發生問題', true);
  }

  if (/\b504\b|DEADLINE_EXCEEDED|timed? ?out/i.test(errorMessage)) {
    return new AppError(ErrorType.API_ERROR, errorMessage, 'Gemini 回應逾時', true);
  }

  // 默認為 API 錯誤，只附上錯誤代碼
  const code = errorMessage.match(/"code"\s*:\s*(\d{3})/)?.[1] ?? errorMessage.match(/\b([45]\d\d)\b/)?.[1];
  return new AppError(
    ErrorType.API_ERROR,
    errorMessage,
    `Gemini 回傳了錯誤${code ? `（錯誤代碼 ${code}）` : ''}`,
    // 4xx 是請求本身的問題，重送一樣的內容結果也一樣（408 逾時除外）
    !code?.startsWith('4') || code === '408'
  );
};

/**
 * 解析音訊解碼錯誤
 */
export const parseAudioError = (error: any): AppError => {
  // 選檔後檔案被移動、改名、修改（例如雲端硬碟還在同步），瀏覽器會拒絕讀取；格式沒有問題
  if (error?.name === 'NotReadableError' || error?.name === 'NotFoundError') {
    return new AppError(
      ErrorType.AUDIO_DECODE_ERROR,
      error.message,
      '讀不到這個檔案，選擇之後它可能被移動、修改，或還在同步。請重新選擇一次檔案',
      false
    );
  }
  return new AppError(
    ErrorType.AUDIO_DECODE_ERROR,
    error?.message || error?.toString() || '',
    '無法讀取這個音檔，可能是格式不支援或檔案已損壞。建議改用 MP3、M4A 或 WAV 再試一次',
    false
  );
};
