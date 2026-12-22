const STORAGE_KEY = 'gemini_api_key';

// 瀏覽器封鎖網站資料（例如「封鎖所有 Cookie」）時，存取 localStorage 本身就會丟例外；
// 那種情況 API Key 只在這次打開期間有效，網站仍要能用

export const loadApiKey = (): string => {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
};

export const saveApiKey = (key: string): void => {
  try {
    localStorage.setItem(STORAGE_KEY, key);
  } catch (error) {
    console.error('Failed to save API key:', error);
  }
};

export const clearApiKey = (): void => {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    console.error('Failed to clear API key:', error);
  }
};

/** API Key 會放進 HTTP 標頭，只能是看得見的半形字元；全形字、空白、中文代表複製錯了 */
export const isPlausibleApiKey = (key: string): boolean => /^[\x21-\x7e]+$/.test(key);
