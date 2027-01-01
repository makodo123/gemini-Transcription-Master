import { describe, expect, it } from 'vitest';
import { chunkEdges, keepOwnedSegments, removeBoundaryDuplicates, stitchBoundary } from '../../utils/chunkBoundary';
import { TranscriptSegment } from '../../types';

type Row = [seconds: number, text: string, speaker?: string];
const rows = (prefix: string, list: Row[]): TranscriptSegment[] =>
  list.map(([startTimeSeconds, text, speaker = 'A'], i) => ({ id: `${prefix}${i}`, speaker, timestamp: '', startTimeSeconds, text }));

/** 和 useTranscription 相同的流程：第 1 段送出 0–310 秒，第 2 段送出 290–600 秒，切點在 300 */
const join = (left: Row[], right: Row[], edit: (shown: TranscriptSegment[]) => TranscriptSegment[] = s => s) => {
  const a = rows('a', left), b = rows('b', right);
  const ownA = keepOwnedSegments(a, 0, 300, 310), ownB = keepOwnedSegments(b, 300, Infinity, 600);
  const stitched = stitchBoundary([...edit(ownA), ...ownB], chunkEdges(a, ownA, 0, 300), chunkEdges(b, ownB, 300, Infinity), 300);
  return removeBoundaryDuplicates(stitched.sort((x, y) => x.startTimeSeconds - y.startTimeSeconds), 300);
};
const texts = (segments: TranscriptSegment[]) => segments.map(s => s.text);

const HIKING = '我喜歡爬山，去年爬完了玉山。另外我也養了一隻橘色的貓，名字叫做布丁。';
const TEAM = '我希望可以帶一個小型的設計團隊，同時還是能自己動手做設計，不想完全變成管理職。';
const OVERTIME = '偶爾趕上線的時候沒問題。不過如果每個星期都這樣，我會想先跟主管討論是不是時程安排得太緊。';

describe('用文字接合前後兩段', () => {
  it('前一段的時間標晚十幾秒（實際發生過）：不漏句、不重複、順序正確', () => {
    const result = join([
      [296, '你可以接受加班嗎？'],
      [299, OVERTIME],
      [308, '你下班之後喜歡做什麼？'],
      [311, HIKING],
      [317, '五年之後你希望自己在哪裡？'],
      [320, '我希望可以帶一個小型的設計團隊，同時還是能自己動手做產品設計。'],
    ], [
      [291, '討論是不是時程安排得太緊。'],
      [294, '你下班之後喜歡做什麼？'],
      [296, HIKING],
      [304, '五年之後你希望自己在哪裡？'],
      [306, TEAM],
      [313, '最後，你覺得自己最大的優點和缺點是什麼？'],
    ]);
    expect(texts(result)).toEqual([
      '你可以接受加班嗎？', OVERTIME, '你下班之後喜歡做什麼？', HIKING,
      '五年之後你希望自己在哪裡？', TEAM, '最後，你覺得自己最大的優點和缺點是什麼？',
    ]);
    // 時間以後一段的為準
    expect(result.slice(2).map(s => s.startTimeSeconds)).toEqual([294, 296, 304, 306, 313]);
  });

  it('前一段的時間標早了也一樣', () => {
    const result = join(
      [[270, '你下班之後喜歡做什麼？'], [272, HIKING], [280, '五年之後你希望自己在哪裡？'], [282, '我希望可以帶一個小型的']],
      [[294, '你下班之後喜歡做什麼？'], [296, HIKING], [304, '五年之後你希望自己在哪裡？'], [306, TEAM]],
    );
    expect(texts(result)).toEqual(['你下班之後喜歡做什麼？', HIKING, '五年之後你希望自己在哪裡？', TEAM]);
  });

  it('一段把兩句合成一句、另一段分成兩句：內容只出現一次', () => {
    const question = '五年之後你希望自己在哪裡？';
    expect(texts(join([[294, HIKING], [303, question + TEAM.slice(0, 24)]], [[294, HIKING], [303, question], [306, TEAM]]))).toEqual([HIKING, question, TEAM]);
    expect(texts(join([[294, HIKING], [303, question], [306, TEAM]], [[294, HIKING], [303, question + TEAM]])).join('')).toBe(HIKING + question + TEAM);
  });

  it('同一句前段只有開頭、後段只有結尾（實際發生過）：接成完整的一句', () => {
    const start = '昨天的健行路線很長，先從停車場出發，', middle = '沿著溪邊往上走的石頭步道，中途有一座吊橋，', end = '過了橋就是一大片竹林，最後會走到山頂的涼亭。';
    const result = join([[280, '這條路線好走嗎？', 'B'], [286, start + middle]], [[290, middle.replace('石頭步道', '石頭的步道') + end], [331, '聽起來很漂亮。', 'B']]);
    expect(texts(result)).toEqual(['這條路線好走嗎？', start + middle.replace('石頭步道', '石頭的步道') + end, '聽起來很漂亮。']);
    expect(result[1].startTimeSeconds).toBe(286);
  });

  it('後段第一句帶著前一句的句尾：不重複那幾個字', () => {
    const result = join(
      [[285, '這道菜要先把洋蔥切成細絲，再用小火慢慢炒到變成金黃色。'], [294, '懂了嗎？不管用哪種鍋子，都要記得攪拌。']],
      [[290, '變成金黃色這樣就差不多，懂了嗎？不管用哪種鍋子，都要記得攪拌。'], [299, '接下來換我試試看。']],
    );
    expect(texts(result)).toEqual(['這道菜要先把洋蔥切成細絲，再用小火慢慢炒到變成金黃色。', '這樣就差不多，懂了嗎？不管用哪種鍋子，都要記得攪拌。', '接下來換我試試看。']);
  });

  it('補上另一邊的句子時依時間排，不會排到後面那句的後面', () => {
    const result = join(
      [[273, '先把洋蔥切成細絲，再用小火炒到變成金黃色，不管用哪種鍋子都要記得一直攪拌。'], [303, 'OK。', 'B'], [305, '接下來換我動手試試看，謝謝老師。']],
      [[290, '變成金黃色這樣，看得出來嗎清楚嗎'], [297, 'OK。', 'B'], [298, '接下來換我動手試試看，謝謝老師。']],
    );
    expect(texts(result).slice(1)).toEqual(['變成金黃色這樣，看得出來嗎清楚嗎', 'OK。', '接下來換我動手試試看，謝謝老師。']);
  });

  it('模型重複輸出上千句時，不會卡住，也不會弄丟句子', () => {
    const loop = (from: number): Row[] => Array.from({ length: 3000 }, (_, i) => [from, `好的那我們就這樣決定了謝謝${i % 7}`]);
    const started = performance.now();
    const result = join([[10, '開頭的內容'], ...loop(296)], [...loop(300), [340, '後面的內容']]);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(result.length).toBeGreaterThan(2900);
    expect(texts(result)[0]).toBe('開頭的內容');
    expect(texts(result).at(-1)).toBe('後面的內容');
  });

  it('只有一邊轉到的句子保留', () => {
    const result = join(
      [[290, '你下班之後喜歡做什麼？'], [293, '這句只有前一段聽到了'], [299, HIKING]],
      [[290, '你下班之後喜歡做什麼？'], [299, HIKING], [304, '這一句只有後段轉出來'], [308, TEAM]],
    );
    expect(texts(result)).toEqual(['你下班之後喜歡做什麼？', '這句只有前一段聽到了', HIKING, '這一句只有後段轉出來', TEAM]);
  });

  it('同一句真的說了兩次時，兩次都保留', () => {
    const repeated = '這個部分我們再確認一次';
    const result = join([[280, repeated], [296, HIKING], [303, repeated]], [[296, HIKING], [303, repeated], [320, repeated]]);
    expect(texts(result)).toEqual([repeated, HIKING, repeated, repeated]);
  });

  it('只有數字不同的句子（唸清單、題號）不是同一句', () => {
    const item = (n: number): string => `第 ${n} 項是辦公用品，請大家記得登記。`;
    const left: Row[] = [1, 2, 3, 4, 5].map(n => [280 + n * 5, item(n)]), right: Row[] = [3, 4, 5, 6, 7].map(n => [280 + n * 5, item(n)]);
    expect(texts(join(left, right))).toEqual([1, 2, 3, 4, 5, 6, 7].map(item));
    expect(texts(join(left.slice(0, 3), right.slice(2)))).toEqual([1, 2, 3, 5, 6, 7].map(item));
    // 編號在句首、後面都一樣，而且兩段的編號長度不同
    const numbered = (n: number): string => `第 ${n} 句，這是一段模擬的會議發言內容。`;
    expect(texts(join([[298, numbered(478)], [299, numbered(479)]], [[300, numbered(0)], [301, numbered(1)]]))).toEqual([478, 479, 0, 1].map(numbered));
    expect(texts(join([[296, '第三題的答案是乙']], [[301, '第四題的答案是乙']]))).toEqual(['第三題的答案是乙', '第四題的答案是乙']);
  });

  it('很短的回答（「好。」）不會因為接合而消失', () => {
    const result = join([[292, HIKING], [299, '好。']], [[292, HIKING], [299, '好。'], [304, TEAM], [312, '對。']]);
    expect(texts(result)).toEqual([HIKING, '好。', TEAM, '對。']);
  });

  it('切點附近找不到相同的句子：照時間取捨，和原本一樣', () => {
    const result = join([[280, '前一段的最後一句話'], [305, '重疊的部分歸後一段']], [[292, '內容完全不同的句子'], [312, '後面接著討論其他事情']]);
    expect(texts(result)).toEqual(['前一段的最後一句話', '後面接著討論其他事情']);
  });

  it('有一段在切點附近完全沒有句子：另一段聽到的不能丟掉', () => {
    expect(texts(join([[100, '前面的內容'], [303, '最後一句，謝謝大家參加']], []))).toEqual(['前面的內容', '最後一句，謝謝大家參加']);
    expect(texts(join([[100, '前面的內容']], [[295, '這句在切點之前說的'], [320, '後面的內容']]))).toEqual(['前面的內容', '這句在切點之前說的', '後面的內容']);
    // 很短的句子也一樣
    expect(texts(join([[100, '前面的內容'], [299, '好。']], [[340, '後面的內容']]))).toEqual(['前面的內容', '好。', '後面的內容']);
    expect(texts(join([[100, '前面的內容']], [[298, '好。'], [305, '對']]))).toEqual(['前面的內容', '好。', '對']);
  });

  it('切點前後的講者各用各段的名稱；已改名的沿用', () => {
    const left: Row[] = [[290, '你下班之後喜歡做什麼？', '講者 1'], [304, HIKING, '講者 2']];
    const right: Row[] = [[290, '你下班之後喜歡做什麼？', '講者 2'], [304, HIKING, '講者 1']];
    expect(join(left, right).map(s => s.speaker)).toEqual(['講者 1', '講者 1']);
    expect(join(left, right, shown => shown.map(s => ({ ...s, speaker: '王小明' }))).map(s => s.speaker)).toEqual(['王小明', '講者 1']);
  });

  it('同一句的數字寫法不同（10 點、十點），句子裡還有別的國字數字：只留一句', () => {
    const arabic = '當天受邀的長輩會在10點到場，我們在二樓沙發區預留座位。', chinese = arabic.replace('10點', '十點');
    expect(texts(join([[290, HIKING], [301, arabic]], [[302, chinese], [320, TEAM]]))).toEqual([HIKING, chinese, TEAM]);
    expect(texts(join([[290, HIKING], [301, chinese]], [[302, arabic], [320, TEAM]]))).toEqual([HIKING, arabic, TEAM]);
    // 數字真的不同就是兩句
    const eleven = arabic.replace('10點', '11點');
    expect(texts(join([[290, HIKING], [298, arabic]], [[302, eleven], [320, TEAM]]))).toEqual([HIKING, arabic, eleven, TEAM]);
  });

  it('前一段的最後一句被截斷、標成［聽不清楚］：只留後一段完整的那句', () => {
    const whole = '結帳櫃檯準備了充足的紙捲與提袋，避免排隊時更換。';
    for (const cutOff of ['結帳櫃檯［聽不清楚］', '結帳櫃檯準備了[聽不清楚]']) {
      expect(texts(join([[290, HIKING], [308, cutOff]], [[290, HIKING], [309, whole]]))).toEqual([HIKING, whole]);
    }
    // 真的有一句聽不清楚，另一段也沒聽出來：保留標記
    expect(texts(join([[200, TEAM], [297, '［聽不清楚］']], [[320, HIKING]]))).toContain('［聽不清楚］');
  });

  it('切點附近有好幾萬字的句子：不會卡住，內容都還在', () => {
    const long = (text: string) => text.repeat(4000);
    const started = performance.now();
    const result = texts(join([[290, HIKING], [299, long('甲乙丙丁戊')]], [[301, long('乙丙丁甲戊')], [330, TEAM]]));
    expect(performance.now() - started).toBeLessThan(3000);
    for (const text of [HIKING, long('甲乙丙丁戊'), long('乙丙丁甲戊'), TEAM]) expect(result).toContain(text);
  });

  it('使用者已經改過或刪掉切點附近的句子：不動，保留修改', () => {
    const left: Row[] = [[285, '你下班之後喜歡做什麼？'], [290, HIKING]], right: Row[] = [[290, HIKING], [306, TEAM]];
    expect(texts(join(left, right, s => s.map(x => x.id === 'a1' ? { ...x, text: '改過的內容' } : x)))).toEqual(['你下班之後喜歡做什麼？', '改過的內容', TEAM]);
    expect(texts(join(left, right, s => s.filter(x => x.id !== 'a1')))).toEqual(['你下班之後喜歡做什麼？', TEAM]);
    const retimed = join(left, right, s => s.map(x => x.id === 'a1' ? { ...x, startTimeSeconds: 288, timeEdited: true } : x));
    expect(retimed.map(x => [x.startTimeSeconds, x.text])).toEqual([[285, '你下班之後喜歡做什麼？'], [288, HIKING], [306, TEAM]]);
  });
});
