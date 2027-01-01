import { TranscriptSegment } from '../types';

/**
 * 只留開始時間落在這段負責範圍內的句子；重疊部分的句子由相鄰那段負責。
 * 時間超過送出的音訊長度，代表模型標錯時間（相鄰那段也不會有這一句），移到這段結尾，不能丟掉。
 */
export const keepOwnedSegments = (segments: TranscriptSegment[], ownStart: number, ownEnd: number, audioEnd = Infinity): TranscriptSegment[] =>
  segments
    .map(s => (s.startTimeSeconds > audioEnd ? { ...s, startTimeSeconds: Math.max(ownStart, Math.min(ownEnd, audioEnd) - 1) } : s))
    .filter(s => s.startTimeSeconds >= ownStart && s.startTimeSeconds < ownEnd);

// 切點前後幾秒內的句子才檢查重複（模型標的時間可能差一兩秒，同一句會被兩段各留一次）
const BOUNDARY_WINDOW_SECONDS = 4;
// 太短的句子（「好」、「對」）重複出現很正常，不當成重複
const MIN_DUPLICATE_LENGTH = 4;

// 「［聽不清楚］」是 Gemini 加的標記，不是說的話：一句話在切點被截斷時常常以它結尾，要能和完整的那句對上
const UNCLEAR = /[［[【（(]聽不清楚[］\]】）)]/g;
const normalize = (text: string) => text.replace(UNCLEAR, '').replace(/[\s\p{P}\p{S}]/gu, '');

const nearBoundary = (seconds: number, chunkDuration: number, totalChunks: number) => {
  const boundary = Math.round(seconds / chunkDuration) * chunkDuration;
  return boundary > 0 && boundary < totalChunks * chunkDuration && Math.abs(seconds - boundary) <= BOUNDARY_WINDOW_SECONDS;
};

/**
 * 移除切點附近、前後兩段都轉到的同一句：內容相同或一句包含另一句時，保留較完整的那句。
 * segments 需已依時間排序。totalChunks 之後沒有切點（結尾太短的已併入最後一段）。
 */
export const removeBoundaryDuplicates = (segments: TranscriptSegment[], chunkDuration: number, totalChunks = Infinity): TranscriptSegment[] => {
  const result: TranscriptSegment[] = [];
  for (const segment of segments) {
    const previous = result[result.length - 1];
    if (
      previous &&
      previous.failedChunk === undefined && segment.failedChunk === undefined &&
      nearBoundary(previous.startTimeSeconds, chunkDuration, totalChunks) && nearBoundary(segment.startTimeSeconds, chunkDuration, totalChunks)
    ) {
      const a = normalize(previous.text), b = normalize(segment.text);
      if (Math.min(a.length, b.length) >= MIN_DUPLICATE_LENGTH && (a.includes(b) || b.includes(a))) {
        if (b.length > a.length) result[result.length - 1] = segment;
        continue;
      }
    }
    result.push(segment);
  }
  return result;
};

/** 一段開頭與結尾附近的原始結果（還沒依時間取捨），等相鄰那段轉好再接合 */
export interface ChunkEdges {
  head: TranscriptSegment[];
  tail: TranscriptSegment[];
  /** 其中已經照時間放進逐字稿的句子（id） */
  shown: string[];
  /** 這一段（不只頭尾）出現過的講者標籤 */
  speakers?: string[];
}

// 模型標的時間實測可能差十幾秒，範圍要比重疊的 10 秒大
const HEAD_SECONDS = 25;
const TAIL_SECONDS = 40;
// 切點附近正常只有一二十句。模型偶爾會重複輸出上千句一樣的話，全部拿來兩兩比對會讓畫面卡住
const MAX_EDGE_SEGMENTS = 80;
// 也可能是一句話重複成好幾萬字。正常的 40 秒只有兩三百字
const MAX_EDGE_CHARS = 6000;

/** 從頭取幾句來比對，句數和總字數都有上限；沒取到的句子只是不比對，不會不見 */
export const limitCompared = (segments: TranscriptSegment[], maxSegments = MAX_EDGE_SEGMENTS, maxChars = MAX_EDGE_CHARS): TranscriptSegment[] => {
  let chars = 0;
  const end = segments.findIndex((s, i) => i >= maxSegments || (chars += s.text.length) > maxChars);
  return end === -1 ? segments : segments.slice(0, end);
};
/** 同上，但從最後面往前取 */
export const limitComparedEnd = (segments: TranscriptSegment[]): TranscriptSegment[] => limitCompared([...segments].reverse()).reverse();

export const chunkEdges = (segments: TranscriptSegment[], owned: TranscriptSegment[], ownStart: number, ownEnd: number): ChunkEdges => {
  const headEnd = segments.findIndex(s => s.startTimeSeconds >= ownStart + HEAD_SECONDS);
  const allHead = headEnd === -1 ? segments : segments.slice(0, headEnd);
  const rest = segments.slice(allHead.length);
  const tailStart = rest.findIndex(s => s.startTimeSeconds >= ownEnd - TAIL_SECONDS);
  // 只留最靠近切點的
  const head = limitCompared(allHead);
  const tail = tailStart === -1 ? [] : limitComparedEnd(rest.slice(tailStart));
  const inEdges = new Set([...head, ...tail].map(s => s.id));
  return { head, tail, shown: owned.flatMap(s => s.id && inEdges.has(s.id) ? [s.id] : []), speakers: [...new Set(segments.map(s => s.speaker))] };
};

/** 兩段文字依序共同出現的字數（最長共同子序列） */
const commonLength = (a: string, b: string): number => {
  let row = new Array<number>(b.length + 1).fill(0);
  for (const char of a) {
    const next = [0];
    for (let j = 1; j <= b.length; j++) next[j] = char === b[j - 1] ? row[j - 1] + 1 : Math.max(row[j], next[j - 1]);
    row = next;
  }
  return row[b.length];
};

/**
 * 兩句的數字對不對得上：「第 1 項」和「第 2 項」其他字都一樣，但不是同一句。
 * 國字與阿拉伯數字分開比（同一句可能一邊寫「十八」、另一邊寫「18」）；「一」太常見，不看。
 */
const sameNumbers = (part: string, whole: string): boolean => sameWriting(part, whole) || sameValues(part, whole);

const DIGITS = '零一二三四五六七八九';
const UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
/** 「十八」→ 18、「兩千五百」→ 2500、「二零二六」→ 2026 */
const chineseNumber = (text: string): number => {
  const chars = [...text.replace(/兩/g, '二').replace(/〇/g, '零')];
  if (!chars.some(c => UNITS[c])) return Number(chars.map(c => DIGITS.indexOf(c)).join(''));
  let total = 0, digit = 0;
  for (const c of chars) {
    if (UNITS[c]) {
      total += (digit || 1) * UNITS[c];
      digit = 0;
    } else digit = DIGITS.indexOf(c);
  }
  return total + digit;
};
/** 換算成數值後，依順序都對得上：同一句可能一邊寫「10 點在二樓」、另一邊寫「十點在二樓」 */
const sameValues = (part: string, whole: string): boolean => {
  const values = (text: string) => (text.match(/\d+|[零〇一二兩三四五六七八九十百千]+/g) ?? [])
    .filter(n => n !== '一').map(n => (/\d/.test(n) ? Number(n) : chineseNumber(n)));
  const wanted = values(part);
  let k = 0;
  for (const n of values(whole)) if (n === wanted[k]) k++;
  return k === wanted.length;
};

const sameWriting = (part: string, whole: string): boolean =>
  [/\d+/g, /[二三四五六七八九十百千兩]+/g].every(pattern => {
    const wanted = part.match(pattern) ?? [], found = whole.match(pattern) ?? [];
    if (wanted.length === 0 || found.length === 0) return true;
    let k = 0;
    for (const n of found) if (n === wanted[k]) k++;
    return k === wanted.length;
  });

/** 兩段各自轉出的是不是同一句（用字可能略有不同，也可能有一邊只聽到半句）；是的話傳回相符的程度 */
const matchScore = (a: TranscriptSegment, b: TranscriptSegment): number => {
  const x = normalize(a.text), y = normalize(b.text);
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length < MIN_DUPLICATE_LENGTH || !sameNumbers(short, long)) return 0;
  const apart = Math.abs(a.startTimeSeconds - b.startTimeSeconds);
  // 時間差很多時，短句可能是真的又說了一次
  if (apart > 35 || (apart > 15 && short.length < 8)) return 0;
  const common = commonLength(short, long);
  const ratio = common / short.length;
  const same = short.length * 2 >= long.length ? ratio >= 0.7 : long.includes(short) || (short.length >= 8 && ratio >= 0.85);
  // 同一句說了好幾次時，選時間最接近的
  return same ? common * (1 - apart / 70) : 0;
};

/** 去掉標點空白後的文字，以及每個字在原文的位置 */
const indexed = (text: string) => {
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) if (normalize(text[i])) at.push(i);
  return { plain: at.map(i => text[i]).join(''), at };
};

// 前後幾個字一樣，才算找到同一個位置
const ANCHOR_LENGTH = 6;

/**
 * 後一段是從句子中間開始聽的，前一段又在句子講完前就結束：前一段的開頭接上後一段的其餘部分，才是完整的一句。
 * common 是重疊部分相符的字數。後一段開頭沒有少聽、或接不起來時回傳 null。
 */
const joinHalves = (left: string, right: string): { text: string; common: number } | null => {
  const x = indexed(left), y = indexed(right);
  // 後一段最前面的字最容易聽錯，往後找幾個字試試
  for (let j = 0; j <= Math.min(8, y.plain.length - ANCHOR_LENGTH); j++) {
    const i = x.plain.indexOf(y.plain.slice(j, j + ANCHOR_LENGTH));
    if (i < 0) continue;
    if (i <= j) return null;
    const overlap = x.plain.slice(i);
    const heard = y.plain.slice(j, j + overlap.length + 5);
    // 跳過的那幾個字也要看：只有編號不同的句子（唸清單）不是同一句
    if (!sameNumbers(x.plain.slice(i - j), y.plain.slice(0, j) + heard)) return null;
    const common = commonLength(overlap, heard);
    return common >= overlap.length * 0.7 ? { text: left.slice(0, x.at[i]) + right.slice(y.at[j]), common } : null;
  }
  return null;
};

/** 依順序找出兩邊相同的句子，回傳 [a 的位置, b 的位置]，不會交叉 */
const alignSegments = (a: TranscriptSegment[], b: TranscriptSegment[]): [number, number][] => {
  const best = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  // 後一段的第一句常常是從中間聽起，前一段的同一句又沒講完：各只有半句，整句比會不像，改看重疊的部分
  const halvesScore = (x: TranscriptSegment, y: TranscriptSegment) =>
    Math.abs(x.startTimeSeconds - y.startTimeSeconds) > 35 ? 0 : joinHalves(x.text, y.text)?.common ?? 0;
  const scores = a.map(x => b.map((y, j) => matchScore(x, y) || (j === 0 ? halvesScore(x, y) : 0)));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], scores[i][j] ? scores[i][j] + best[i + 1][j + 1] : 0);
    }
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (scores[i][j] && best[i][j] === scores[i][j] + best[i + 1][j + 1]) pairs.push([i++, j++]);
    else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  return pairs;
};

/** 前後兩段都轉到的句子，以及相同的長度（字） */
export const matchedText = (tail: TranscriptSegment[], head: TranscriptSegment[]) =>
  alignSegments(tail, head).map(([i, j]) => ({
    left: tail[i], right: head[j], length: commonLength(normalize(tail[i].text), normalize(head[j].text)),
  }));

/** 這一句的內容有多少已經在另外這幾句裡（0–1）；另一邊可能把它分成兩句，或和別句合成一句 */
export const coverage = (segment: TranscriptSegment, others: (TranscriptSegment | undefined)[]): number => {
  const text = normalize(segment.text);
  if (text.length < MIN_DUPLICATE_LENGTH) return others.length > 0 ? 1 : 0;
  const texts = others.map(s => normalize(s?.text ?? ''));
  return Math.max(0, ...texts.map((t, i) => {
    const other = t + (texts[i + 1] ?? '');
    return sameNumbers(text, other) ? commonLength(text, other) / text.length : 0;
  }));
};

const textLength = (segments: TranscriptSegment[]) => segments.reduce((sum, s) => sum + normalize(s.text).length, 0);

/** 後一段的第一句可能帶著再前一句的句尾（例如前一句結束在「…炒到金黃色。」，這句開頭又是「金黃色這樣就好」）：去掉重複的部分 */
const dropRepeatedStart = (before: TranscriptSegment[], left: string, right: string): string => {
  const said = normalize(before.map(s => s.text).join('')), own = normalize(left), y = indexed(right);
  for (let length = Math.min(30, y.plain.length - 1); length >= MIN_DUPLICATE_LENGTH; length--) {
    const start = y.plain.slice(0, length);
    if (said.endsWith(start) && !own.includes(start)) return right.slice(y.at[length]);
  }
  return right;
};

// 長度差超過兩成才算其中一邊比較完整，否則只是用字不同
const LONGER = 1.2;
const sameLength = (a: string, b: string) => {
  const [short, long] = [normalize(a).length, normalize(b).length].sort((m, n) => m - n);
  return long <= short * LONGER;
};

/** 兩段都轉到的同一句：選較完整的文字，時間與講者依它落在哪一段 */
const pickFuller = (x: TranscriptSegment, y: TranscriptSegment, afterY: TranscriptSegment | undefined, cut: number): TranscriptSegment => {
  const xLength = normalize(x.text).length, yLength = normalize(y.text).length;
  const xLonger = xLength > yLength * LONGER, yLonger = yLength > xLength * LONGER;
  // 前一段越後面時間越容易偏，以後一段的為準；後一段從句子中間開始聽時，它的時間會太晚
  const startTimeSeconds = xLonger ? Math.min(x.startTimeSeconds, y.startTimeSeconds) : y.startTimeSeconds;
  const own = startTimeSeconds < cut ? x : y;
  // 前一段把兩句合成一句（結尾還可能被切斷），後一段分成兩句：用後一段的，下一句才不會重複
  const splitInRight = xLonger && afterY !== undefined && coverage(x, [y]) < 0.8 && coverage(x, [y, afterY]) >= 0.8;
  const fuller = splitInRight || yLonger ? y : xLonger ? x : own;
  return { ...own, text: fuller.text, startTimeSeconds: splitInRight ? y.startTimeSeconds : startTimeSeconds };
};

/** 把另一邊補上的句子依時間插進來，兩邊各自的順序不變；同一秒時前一段的在前 */
const insertByTime = (main: TranscriptSegment[], extra: TranscriptSegment[], mainFirst: boolean): TranscriptSegment[] => {
  const result: TranscriptSegment[] = [];
  let k = 0;
  for (const s of main) {
    while (k < extra.length && (extra[k].startTimeSeconds < s.startTimeSeconds || (!mainFirst && extra[k].startTimeSeconds === s.startTimeSeconds))) result.push(extra[k++]);
    result.push(s);
  }
  return [...result, ...extra.slice(k)];
};

/**
 * 用文字接合前後兩段：兩段都轉到的句子只留一份（較完整的），只有一邊轉到的保留。
 * 找不到相同的句子（例如切點附近沒人說話）時回傳 null，由呼叫端照時間取捨。
 */
export const mergeOverlap = (tail: TranscriptSegment[], head: TranscriptSegment[], cut: number): TranscriptSegment[] | null => {
  // 有一邊在切點附近完全沒有句子：不可能重複，另一邊聽到的全部保留，否則照時間取捨會兩邊都不留
  if (tail.length === 0 || head.length === 0) return [...tail, ...head];
  const pairs = alignSegments(tail, head);
  if (pairs.length === 0) return null;
  const picked = pairs.map(([i, j]) => {
    const fuller = pickFuller(tail[i], head[j], head[j + 1], cut);
    if (j > 0) {
      // 前一段的最後一句可能被音訊結尾截斷，後一段聽到的是完整的
      const cutOff = i === tail.length - 1 && fuller.text === tail[i].text && sameLength(tail[i].text, head[j].text);
      return cutOff ? { ...fuller, text: head[j].text } : fuller;
    }
    // 後一段的音訊從切點前幾秒開始，第一句常常是從中間聽起
    const joined = joinHalves(tail[i].text, head[j].text);
    if (joined && normalize(joined.text).length > normalize(fuller.text).length) {
      return { ...fuller, text: joined.text, startTimeSeconds: Math.min(tail[i].startTimeSeconds, head[j].startTimeSeconds) };
    }
    return fuller.text === head[j].text ? { ...fuller, text: dropRepeatedStart(tail.slice(0, i), tail[i].text, fuller.text) } : fuller;
  });

  const merged: TranscriptSegment[] = [];
  let i = 0, j = 0;
  for (let p = 0; p <= pairs.length; p++) {
    // 兩個相同句子之間，以一邊為主，另一邊只補上它沒有的內容；最前面以前一段為主，最後面以後一段為主
    const [nextI, nextJ] = pairs[p] ?? [tail.length, head.length];
    const a = tail.slice(i, nextI), b = head.slice(j, nextJ);
    const tailIsMain = p === 0 || (p < pairs.length && textLength(a) >= textLength(b));
    // 採用的句子比這一邊原本的長，代表另一邊把旁邊的句子也合進去了：已經包含在裡面的不再放一次。
    // 其他情況一律保留，同一句可能真的連說兩次
    const absorbed = [p - 1, p].flatMap(q => {
      if (!pairs[q]) return [];
      const own = tailIsMain ? tail[pairs[q][0]] : head[pairs[q][1]];
      return textLength([picked[q]]) > textLength([own]) ? [picked[q]] : [];
    });
    const main = (tailIsMain ? a : b).filter(s =>
      normalize(s.text).length < MIN_DUPLICATE_LENGTH || absorbed.every(n => coverage(s, [n]) < 0.8));
    const extra = (tailIsMain ? b : a).filter(s => coverage(s, [picked[p - 1], ...main, picked[p]]) < 0.65);
    merged.push(...insertByTime(main, extra, tailIsMain));
    if (p === pairs.length) break;
    merged.push(picked[p]);
    i = nextI + 1;
    j = nextJ + 1;
  }
  // 順序以文字為準：前面的句子時間標得太晚時往前移，之後依時間排序才不會亂掉
  for (let k = merged.length - 2; k >= 0; k--) {
    if (merged[k].startTimeSeconds > merged[k + 1].startTimeSeconds) {
      merged[k] = { ...merged[k], startTimeSeconds: merged[k + 1].startTimeSeconds };
    }
  }
  return merged;
};

/**
 * 前後兩段都轉好後，把逐字稿裡切點附近先照時間放的句子換成接合好的。
 * 使用者已經改過（文字或時間）或刪掉其中的句子時不動，以免蓋掉修改。
 */
export const stitchBoundary = (transcripts: TranscriptSegment[], left: ChunkEdges, right: ChunkEdges, cut: number): TranscriptSegment[] => {
  const raw = [...left.tail, ...right.head];
  const shown = new Set([...left.shown, ...right.shown]);
  const current = new Map(transcripts.map(s => [s.id, s]));
  if (raw.some(s => s.id && shown.has(s.id) && (current.get(s.id)?.text !== s.text || current.get(s.id)?.timeEdited))) return transcripts;

  const merged = mergeOverlap(left.tail, right.head, cut);
  if (!merged) return transcripts;
  const replaced = new Set(raw.map(s => s.id));
  return [
    ...transcripts.filter(s => !replaced.has(s.id)),
    // 講者可能已經被使用者改名
    ...merged.map(s => ({ ...s, speaker: current.get(s.id)?.speaker ?? s.speaker })),
  ];
};
