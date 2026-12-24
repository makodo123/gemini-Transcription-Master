import { describe, expect, it } from 'vitest';
import { chunkEdges, keepOwnedSegments } from '../../utils/chunkBoundary';
import { alignSpeakers, applyAlignment } from '../../utils/speakerAlign';
import { TranscriptSegment } from '../../types';

type Row = [seconds: number, speaker: string, text: string];
const chunk = (index: number, rows: Row[]) => {
  const raw: TranscriptSegment[] = rows.map(([startTimeSeconds, speaker, text], i) => ({ id: `${index}-${i}`, chunk: index, raw: speaker, speaker, timestamp: '', startTimeSeconds, text }));
  const start = index * 300, end = start + 300;
  const owned = keepOwnedSegments(raw, start, end, end + 10);
  return { owned, edge: chunkEdges(raw, owned, start, end) };
};
const mapping = (...chunks: Row[][]) => {
  const maps = alignSpeakers(Object.fromEntries(chunks.map((rows, i) => [i, chunk(i, rows).edge])));
  return chunks.map((_, i) => Object.fromEntries(maps.get(i)!));
};

const SOUP = '這鍋湯要先用小火煮四十分鐘，最後才加鹽。', TEA = '我比較想喝熱的烏龍茶，不要加糖。', RAIN = '明天下午應該會下雨，記得帶傘。';

describe('跨段對齊講者', () => {
  it('兩個人：重疊處只聽到其中一位，另一位也能推出來', () => {
    expect(mapping(
      [[10, '講者 1', '早安'], [20, '講者 2', '早安啊'], [294, '講者 2', SOUP]],
      [[294, '講者 1', SOUP], [320, '講者 2', '聽起來不錯'], [330, '講者 1', '對啊']],
    )[1]).toEqual({ '講者 1': '講者 2', '講者 2': '講者 1' });
  });

  it('編號沒變就維持原樣', () => {
    expect(mapping(
      [[10, '講者 1', '早安'], [294, '講者 2', SOUP]],
      [[294, '講者 2', SOUP], [320, '講者 1', '聽起來不錯'], [350, '講者 3', '我也想喝']],
    )[1]).toEqual({ '講者 2': '講者 2' });
  });

  it('一段接一段傳下去：第 3 段對到第 2 段，再對到第 1 段', () => {
    expect(mapping(
      [[10, '講者 1', '早安'], [294, '講者 2', SOUP]],
      [[294, '講者 1', SOUP], [320, '講者 2', '聽起來不錯'], [595, '講者 2', TEA]],
      [[595, '講者 1', TEA], [620, '講者 2', '好']],
    )).toEqual([{}, { '講者 1': '講者 2', '講者 2': '講者 1' }, { '講者 1': '講者 1' }]);
  });

  it('三人以上：重疊處沒說到話、又分不出是誰的，給新的編號，不會冒充成另一個人', () => {
    expect(mapping(
      [[10, '講者 1', '早安'], [20, '講者 3', '大家好'], [294, '講者 2', SOUP]],
      [[294, '講者 1', SOUP], [320, '講者 2', '聽起來不錯'], [330, '講者 3', '我也想喝']],
    )[1]).toEqual({ '講者 1': '講者 2', '講者 2': '講者 4', '講者 3': '講者 5' });
  });

  it('不是編號的名字照舊', () => {
    expect(mapping(
      [[10, '講者 1', '早安'], [20, '講者 3', '大家好'], [294, '講者 2', SOUP]],
      [[294, '講者 1', SOUP], [320, '主持人', '聽起來不錯'], [330, '講者 3', '我也想喝']],
    )[1]).toEqual({ '講者 1': '講者 2', '講者 3': '講者 4' });
  });

  it('沒有把握就不猜：重疊處沒人說話、太短，或同一個標籤對到兩個人', () => {
    expect(mapping([[10, '講者 1', '早安'], [250, '講者 2', SOUP]], [[340, '講者 1', TEA]])[1]).toEqual({});
    expect(mapping([[10, '講者 1', '早安'], [296, '講者 2', '好的沒事']], [[296, '講者 1', '好的沒事'], [320, '講者 2', TEA]])[1]).toEqual({});
    expect(mapping(
      [[285, '講者 1', SOUP], [292, '講者 2', TEA + '謝謝']],
      [[290, '講者 1', SOUP], [292, '講者 1', TEA + '謝謝'], [330, '講者 2', RAIN]],
    )[1]).toEqual({});
  });

  it('中間那一段失敗時，後面的先維持原樣，不會亂對', () => {
    const maps = alignSpeakers({ 0: chunk(0, [[294, '講者 2', SOUP]]).edge, 2: chunk(2, [[620, '講者 1', TEA]]).edge });
    expect(maps.get(2)!.size).toBe(0);
  });
});

describe('套用對齊的標籤', () => {
  const first = chunk(0, [[10, '講者 1', '早安'], [294, '講者 2', SOUP]]);
  const second = chunk(1, [[294, '講者 1', SOUP], [320, '講者 2', '聽起來不錯'], [330, '講者 1', '對啊'], [340, '講者 2', '下次換我煮']]);
  const add = (previous: TranscriptSegment[], added: TranscriptSegment[], before: object, after: object) =>
    applyAlignment(previous, [...previous, ...added], alignSpeakers(before as never), alignSpeakers(after as never)).map(s => s.speaker);

  it('後一段先轉好時先照原樣，前一段轉好後再一起改', () => {
    expect(add([], second.owned, {}, { 1: second.edge })).toEqual(['講者 2', '講者 1', '講者 2']);
    expect(add(second.owned, first.owned, { 1: second.edge }, { 0: first.edge, 1: second.edge })).toEqual(['講者 1', '講者 2', '講者 1', '講者 1', '講者 2']);
  });

  it('已經把「講者 2」全部改名：之後同一個人的句子也用新名字', () => {
    const renamed = first.owned.map(s => (s.speaker === '講者 2' ? { ...s, speaker: '王小姐' } : s));
    expect(add(renamed, second.owned, { 0: first.edge }, { 0: first.edge, 1: second.edge })).toEqual(['講者 1', '王小姐', '講者 1', '王小姐', '講者 1']);
  });

  it('只改了其中幾句：那幾句保留，其他照對齊的標籤', () => {
    const edited = second.owned.map((s, i) => (i === 0 ? { ...s, speaker: '陳先生' } : s));
    expect(add(edited, first.owned, { 1: second.edge }, { 0: first.edge, 1: second.edge })).toEqual(['陳先生', '講者 2', '講者 1', '講者 1', '講者 2']);
  });
});
