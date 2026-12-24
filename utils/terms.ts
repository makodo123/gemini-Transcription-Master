// 轉錄前填的專有名詞（人名、公司名、產品名）；記在這台裝置上，下次轉錄沿用
const STORAGE_KEY = 'transcription_terms';
/** 每一段都會附上整份清單，太長會影響轉錄 */
export const MAX_TERMS_LENGTH = 1000;

/** 用頓號、逗號、分號或換行分開；去掉空白與重複。空格不算分隔，英文名稱可能有好幾個字 */
export const parseTerms = (text: string): string[] =>
  [...new Set(text.slice(0, MAX_TERMS_LENGTH).split(/[、，,；;\n]+/).map(term => term.trim()).filter(Boolean))];

export const loadTerms = (): string => {
  try {
    return (localStorage.getItem(STORAGE_KEY) ?? '').slice(0, MAX_TERMS_LENGTH);
  } catch {
    return '';
  }
};

export const saveTerms = (text: string): void => {
  try {
    if (text.trim()) localStorage.setItem(STORAGE_KEY, text);
    else localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    console.error('Failed to save terms:', error);
  }
};
