import { describe, it, expect } from 'vitest';
import { planReplacement, replaceSegments } from '../../utils/replaceChunk';
import { chunkWindow } from '../../utils/audioUtils';
import { TranscriptSegment } from '../../types';

let n = 0;
const seg = (startTimeSeconds: number, text: string, speaker = '王小明'): TranscriptSegment => ({ id: `s${n++}`, speaker, timestamp: '', startTimeSeconds, text });
const TOTAL = 3; // 15 分鐘
const range = (chunk: number) => chunkWindow(900, chunk, 300, 10);
const redo = (old: TranscriptSegment[], fresh: TranscriptSegment[], chunk = 1, trusted: string[] = []) => {
  const { removed, added } = planReplacement(old, fresh, chunk, range(chunk), TOTAL, trusted);
  return { removed, added, result: replaceSegments(old, removed, added) };
};
const texts = (segments: TranscriptSegment[]) => segments.map(s => s.text);

describe('單獨重轉一段', () => {
  it('只換掉這一段，其他段落是原本的物件；放回去就是復原', () => {
    const old = [seg(5, '開頭的內容'), seg(310, '聽錯的內容'), seg(610, '後面的內容')];
    const { removed, added, result } = redo(old, [seg(311, '正確的第一句話'), seg(400, '漏掉的第二句話')]);
    expect(texts(result)).toEqual(['開頭的內容', '正確的第一句話', '漏掉的第二句話', '後面的內容']);
    expect(result[0]).toBe(old[0]);
    expect(result[3]).toBe(old[2]);
    expect(replaceSegments(result, added, removed)).toEqual(old);
  });

  it('重疊的部分：相鄰段落已經有的句子不重複放', () => {
    const old = [seg(296, '我們今天先討論菜單的部分'), seg(320, '舊的內容在這裡'), seg(601, '最後請大家確認時間')];
    const fresh = [
      seg(291, '這句在更前面的地方'),            // 離切點太遠，屬於前一段
      seg(301, '今天先討論菜單的部分'),          // 前一段已經有，只是時間標得比較晚
      seg(320, '新的內容在這裡'),
      seg(598, '最後請大家確認時間'),            // 後一段已經有
    ];
    expect(texts(redo(old, fresh).result)).toEqual(['我們今天先討論菜單的部分', '新的內容在這裡', '最後請大家確認時間']);
  });

  it('時間標到這段外面一點點、相鄰段落又沒有的句子要留下，歸在這一段', () => {
    const old = [seg(280, '前一段的最後一句話'), seg(301, '切點上的這一句話'), seg(650, '後一段的內容')];
    const { added } = redo(old, [seg(298, '切點上的這一句話'), seg(400, '中間的內容'), seg(602, '結尾上的另外一句')]);
    expect(texts(added)).toEqual(['切點上的這一句話', '中間的內容', '結尾上的另外一句']);
    for (const s of added) expect(s.startTimeSeconds >= 300 && s.startTimeSeconds < 600).toBe(true);
  });

  it('很短的句子只看時間：這段裡的留下，外面的不要', () => {
    const old = [seg(295, '好'), seg(305, '舊的內容')];
    expect(texts(redo(old, [seg(296, '對'), seg(302, '好'), seg(310, '新的內容')]).added)).toEqual(['好', '新的內容']);
  });

  it('模型標的時間超出音訊長度：放在這段結尾，不會不見', () => {
    const { added } = redo([seg(5, '開頭')], [seg(2000, '時間標錯的一句話')]);
    expect(added[0].startTimeSeconds).toBeGreaterThanOrEqual(300);
    expect(added[0].startTimeSeconds).toBeLessThan(600);
  });

  it('最後一段沒有結尾的切點', () => {
    const { added } = redo([seg(610, '舊的內容')], [seg(612, '新的內容'), seg(899, '真正的最後一句話')], 2);
    expect(added.map(s => s.startTimeSeconds)).toEqual([612, 899]);
  });
});

describe('Gemini 重複輸出大量內容時不會卡住', () => {
  const timed = (old: TranscriptSegment[], fresh: TranscriptSegment[]) => {
    const started = performance.now();
    const { added } = redo(old, fresh);
    return { added, ms: performance.now() - started };
  };
  it('上千句一樣的話', () => {
    const { added, ms } = timed(Array.from({ length: 500 }, () => seg(299, '這是一句重複很多次的話')), Array.from({ length: 2000 }, () => seg(301, '今天下午要去市場買菜')));
    expect(added).toHaveLength(2000);
    expect(ms).toBeLessThan(3000); // 修正前約 10 秒
  });
  it('一句話有好幾萬字：保留，不拿去比對', () => {
    const long = (text: string) => text.repeat(4000);
    const { added, ms } = timed([seg(299, long('甲乙丙丁戊'))], [seg(301, long('乙丙丁甲戊')), seg(302, long('戊丙丁甲乙')), seg(400, '正常的一句話')]);
    expect(added).toHaveLength(3);
    expect(ms).toBeLessThan(3000); // 修正前約 48 秒
  });
});

describe('重轉後的講者', () => {
  const old = [
    seg(310, '請先自我介紹一下您的背景', '面試官'), seg(320, '我之前在餐廳負責菜單的設計', '王小明'),
    seg(340, '為什麼想要換到我們這裡', '面試官'),
  ];
  it('新的編號對回原本的名字，即使編號順序不同', () => {
    const fresh = [
      seg(310, '請先自我介紹一下您的背景。', '講者 2'), seg(320, '我之前在餐廳負責菜單設計', '講者 1'),
      seg(330, '總共做了五年', '講者 1'), seg(340, '為什麼想換到我們這裡', '講者 2'),
    ];
    expect(redo(old, fresh).added.map(s => s.speaker)).toEqual(['面試官', '王小明', '王小明', '面試官']);
  });
  it('轉錄前填的名字還在用就照新的結果，才能修正整段標反的情況', () => {
    const fresh = [seg(310, '請先自我介紹一下您的背景', '王小明'), seg(320, '我之前在餐廳負責菜單的設計', '面試官')];
    expect(redo(old, fresh, 1, ['面試官', '王小明']).added.map(s => s.speaker)).toEqual(['王小明', '面試官']);
  });
  it('原本這段是空的、分不出是誰：保留新的編號', () => {
    expect(redo([seg(5, '開頭', '面試官')], [seg(400, '漏掉的內容', '講者 1')]).added[0].speaker).toBe('講者 1');
  });
});
