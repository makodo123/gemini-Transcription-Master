import { TranscriptSegment } from '../types';
import { ChunkEdges, matchedText } from './chunkBoundary';

/**
 * 沒填講者名單時，每一段是分開編號的，同一個人在下一段可能從「講者 2」變成「講者 1」。
 * 相鄰兩段有一小段重疊的聲音，兩邊都轉到的同一句話是誰說的，就能看出標籤怎麼對應。
 */

/** 第幾段 → 那一段原本的標籤 → 對齊後的標籤 */
export type SpeakerMaps = Map<number, Map<string, string>>;

/** 相同的句子至少要有這麼多字，才拿來判斷是誰 */
const MIN_EVIDENCE = 6;

const numberOf = (label: string) => Number(label.match(/^講者 (\d+)$/)?.[1] ?? 0);

/** 同一對前後段的比對結果不會變，段數多時不用每次重算 */
const matchCache = new WeakMap<ChunkEdges, { left: ChunkEdges; matches: ReturnType<typeof matchedText> }>();
const matchesBetween = (left: ChunkEdges, right: ChunkEdges) => {
  const cached = matchCache.get(right);
  if (cached?.left === left) return cached.matches;
  const matches = matchedText(left.tail, right.head);
  matchCache.set(right, { left, matches });
  return matches;
};

/** 依切點兩邊相同的句子，算出每一段的標籤要換成什麼；只看各段的原始結果，同樣的輸入結果一定相同 */
export const alignSpeakers = (edges: Record<number, ChunkEdges>): SpeakerMaps => {
  const maps: SpeakerMaps = new Map();
  const chunks = Object.keys(edges).map(Number).sort((a, b) => a - b);
  let lastNumber = Math.max(0, ...chunks.flatMap(c => (edges[c].speakers ?? []).map(numberOf)));
  // 前面的段落出現過的人
  const known = new Set<string>();

  for (const chunk of chunks) {
    const labels = edges[chunk].speakers ?? [];
    const previous = maps.get(chunk - 1);
    const map = new Map<string, string>();

    if (previous) {
      const votes = new Map<string, Map<string, number>>();
      for (const { left, right, length } of matchesBetween(edges[chunk - 1], edges[chunk])) {
        const to = previous.get(left.speaker) ?? left.speaker;
        const row = votes.get(right.speaker) ?? new Map<string, number>();
        votes.set(right.speaker, row.set(to, (row.get(to) ?? 0) + length));
      }
      const used = new Set<string>();
      const ranked = [...votes].flatMap(([from, row]) => [...row].map(([to, length]) => ({ from, to, length, total: [...row.values()].reduce((a, b) => a + b) })))
        .sort((a, b) => b.length - a.length);
      for (const { from, to, length, total } of ranked) {
        // 證據太少、或同一個標籤對到好幾個人而分不出來：不猜
        if (length < MIN_EVIDENCE || length < total * 0.67 || map.has(from) || used.has(to)) continue;
        map.set(from, to);
        used.add(to);
      }

      // 編號確實換過了：重疊處沒說到話的人，同樣的編號也不能當成同一個人
      if ([...map].some(([from, to]) => from !== to)) {
        const rest = labels.filter(label => !map.has(label));
        const free = [...known].filter(label => !used.has(label));
        // 兩邊都只剩一個人沒對到（兩人對話就是這樣），一定是同一個
        if (rest.length === 1 && free.length === 1) map.set(rest[0], free[0]);
        // 分不出是誰就給新的編號；名字不是編號（例如 Gemini 直接寫「主持人」）的照舊
        else for (const label of rest) if (numberOf(label) > 0 || used.has(label)) map.set(label, `講者 ${++lastNumber}`);
      }
    }
    maps.set(chunk, map);
    for (const label of labels) known.add(map.get(label) ?? label);
  }
  return maps;
};

const labelOf = (maps: SpeakerMaps, s: TranscriptSegment) => maps.get(s.chunk!)?.get(s.raw!) ?? s.raw!;

/**
 * 有新的一段轉好後，重新套用對齊的標籤。before 是加入這一段之前的對應，用來分辨哪些名字被使用者改過：
 * 改過的保留；某個標籤已經全部改成同一個名字時，新的句子也跟著用那個名字。
 */
export const applyAlignment = (previous: TranscriptSegment[], next: TranscriptSegment[], before: SpeakerMaps, after: SpeakerMaps): TranscriptSegment[] => {
  const aligned = (s: TranscriptSegment) => s.chunk !== undefined && s.raw !== undefined;
  const current = new Map(previous.map(s => [s.id, s]));
  const renamed = new Map<string, string | null>();
  for (const s of previous) {
    if (!aligned(s)) continue;
    const label = labelOf(after, s);
    const name = s.speaker === labelOf(before, s) ? label : s.speaker;
    renamed.set(label, !renamed.has(label) || renamed.get(label) === name ? name : null);
  }
  return next.map(s => {
    if (!aligned(s)) return s;
    const existing = current.get(s.id);
    if (existing && existing.speaker !== labelOf(before, s)) return s;
    const label = labelOf(after, s);
    const speaker = renamed.get(label) ?? label;
    return speaker === s.speaker ? s : { ...s, speaker };
  });
};
