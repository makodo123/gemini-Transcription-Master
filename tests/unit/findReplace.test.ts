import { describe, expect, it } from 'vitest';
import { applyTextChanges, findMatches, replaceAllChanges, revertTextChanges } from '../../utils/findReplace';
import { TranscriptSegment } from '../../types';

const seg = (id: string, text: string, failedChunk?: number): TranscriptSegment => ({ id, speaker: '講者 1', timestamp: '', startTimeSeconds: 0, text, failedChunk });
const list = [seg('a', '晴穿科技的 notion，晴穿科技'), seg('b', '沒有'), seg('c', 'Notion 很好用'), seg('d', '[晴穿科技轉錄失敗]', 1)];

describe('搜尋取代', () => {
  it('找出每一處在哪一句，不分大小寫，不含轉錄失敗的段落', () => {
    expect(findMatches(list, '晴穿科技')).toEqual(['a', 'a']);
    expect(findMatches(list, 'NOTION')).toEqual(['a', 'c']);
    expect(findMatches(list, '')).toEqual([]);
  });

  it('全部取代、復原；復原時之後又改過的句子保留', () => {
    const changes = replaceAllChanges(list, '晴穿', '晴川');
    const replaced = applyTextChanges(list, changes);
    expect(replaced.map(s => s.text)).toEqual(['晴川科技的 notion，晴川科技', '沒有', 'Notion 很好用', '[晴穿科技轉錄失敗]']);
    expect(revertTextChanges(replaced, changes)).toEqual(list);
    const edited = replaced.map(s => (s.id === 'a' ? { ...s, text: '後來又改過' } : s));
    expect(revertTextChanges(edited, changes)[0].text).toBe('後來又改過');
  });

  it('特殊符號照字面處理，取代成空白就是刪掉', () => {
    const special = [seg('a', '價格是 $5 (約 a.b)，a+b')];
    expect(replaceAllChanges(special, '(約 a.b)', '$&$1')[0].to).toBe('價格是 $5 $&$1，a+b');
    expect(replaceAllChanges(special, 'a+b', '')[0].to).toBe('價格是 $5 (約 a.b)，');
    for (const query of ['[', '\\', '*', '/', '-', '^$', '{2}']) expect(findMatches(special, query)).toEqual([]);
  });
});
