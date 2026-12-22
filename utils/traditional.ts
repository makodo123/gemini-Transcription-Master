import { SIMPLIFIED_CHARS, AMBIGUOUS_CHARS, PHRASES } from './traditionalData';

const pairs = (text: string) => new Map((text.match(/../gu) ?? []).map(p => [...p] as [string, string]));

const CHARS = pairs(SIMPLIFIED_CHARS);
const AMBIGUOUS = pairs(AMBIGUOUS_CHARS);
const WORDS = new Map(PHRASES.trim().split(' ').map(p => [p.slice(0, p.length / 2), p.slice(p.length / 2)]));
const LONGEST_WORD = Math.max(...[...WORDS.keys()].map(w => w.length));
/** 只有繁體才會出現的字 */
const TRADITIONAL_ONLY = new Set([...CHARS.values()].filter(c => !CHARS.has(c)));

// 這些詞的每個字繁體都有，但合在一起一定是簡體（實測 3.6 Flash 會在繁體句子裡寫出「什么」）。
// 「太后來了」「老么」是正確的繁體，所以不能只看單一個字
const SIMPLIFIED_WORDS = /[什怎那多要甚]么|[以之然最今]后|(?<![太皇王母天])后来|[那哪]里/u;
const KANA = /[\u3041-\u3096\u30a1-\u30fa]/;

/**
 * 把 Gemini 夾在逐字稿裡的簡體字改成繁體。確定有簡體字的句子才處理，正常的繁體句子原樣傳回。
 */
export const toTraditional = (text: string): string => {
  // 日文漢字有些和簡體字相同（国、会），有假名就不動
  if (KANA.test(text)) return text;
  const chars = [...text];
  if (!chars.some(c => CHARS.has(c)) && !SIMPLIFIED_WORDS.test(text)) return text;

  // 句子裡已有繁體字時，「后、于、云」可能是正確用字或姓名，只靠詞來判斷
  const allSimplified = !chars.some(c => TRADITIONAL_ONLY.has(c));
  let result = '';
  for (let i = 0; i < chars.length;) {
    let length = Math.min(LONGEST_WORD, chars.length - i);
    while (length > 1 && !WORDS.has(chars.slice(i, i + length).join(''))) length--;
    const piece = chars.slice(i, i + length).join('');
    result += length > 1
      ? WORDS.get(piece)
      : CHARS.get(piece) ?? (allSimplified ? AMBIGUOUS.get(piece) : undefined) ?? piece;
    i += length;
  }
  return result;
};
