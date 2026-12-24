// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TranscriptSegment } from '../../types';

const generateContent = vi.fn();
vi.mock('@google/genai', () => ({
  GoogleGenAI: class { models = { generateContent }; },
  ThinkingLevel: { MINIMAL: 'MINIMAL', LOW: 'LOW' },
  Type: { ARRAY: 'ARRAY', OBJECT: 'OBJECT', STRING: 'STRING' },
}));
const { basisOf, summarizeTranscript } = await import('../../services/summaryService');
const { MODEL_NAME, resetModelSelection, setPreferredModel } = await import('../../services/geminiService');
const { toSummaryText } = await import('../../utils/summaryText');

const seg = (startTimeSeconds: number, speaker: string, text: string, failedChunk?: number): TranscriptSegment => ({ id: `${startTimeSeconds}`, speaker, timestamp: '', startTimeSeconds, text, failedChunk });
const transcript = [seg(5, '小林', '湯要煮四十分鐘'), seg(3700, '小陳', '好，我星期五試煮'), seg(3710, '系統', '[轉錄失敗]', 12)];
const empty = { overview: '討論怎麼煮湯。', points: [], decisions: [], todos: [], questions: [] };
const reply = (value: unknown) => ({ text: typeof value === 'string' ? value : JSON.stringify(value) });
const daily = () => new Error('{"error":{"code":429,"details":[{"quotaId":"GenerateRequestsPerDay"},{"retryDelay":"3600s"}]}}');
const busy = () => new Error('{"error":{"code":503,"status":"UNAVAILABLE"}}');
const usedModels = () => generateContent.mock.calls.map(c => c[0].model);

beforeEach(() => { generateContent.mockReset(); setPreferredModel(MODEL_NAME); resetModelSelection(); });
afterEach(() => vi.useRealTimers());

describe('產生摘要', () => {
  it('送出含時間與講者的逐字稿（不含轉錄失敗的段落），整理模型的回覆', async () => {
    generateContent.mockResolvedValue(reply({
      overview: ' 讨论怎么煮汤。 ',
      points: [{ text: '湯要煮四十分鐘', time: '00:05' }, { text: ' ', time: '00:05' }, { text: '時間看不懂', time: '?' }, { text: '時間是一段範圍', time: '[00:05]-[1:01:40]' }, { text: '沒有時間欄' }, null],
      decisions: [{ text: '時間超出錄音', time: '9:00:00' }],
      todos: [{ text: '試煮', time: '[1:01:40]', owner: '小陳', due: '星期五' }, { text: '買鹽', time: '1:01:40', owner: '', due: '' }],
    }));
    const summary = await summarizeTranscript(transcript, 'key');
    const prompt = generateContent.mock.calls[0][0].contents.parts[0].text;
    expect(prompt).toContain('[00:05] 小林: 湯要煮四十分鐘\n[1:01:40] 小陳: 好，我星期五試煮');
    expect(prompt).not.toContain('轉錄失敗');
    expect(summary).toEqual({
      overview: '討論怎麼煮湯。',
      points: [{ text: '湯要煮四十分鐘', time: 5 }, { text: '時間是一段範圍', time: 5 }, { text: '時間看不懂' }, { text: '沒有時間欄' }],
      decisions: [{ text: '時間超出錄音' }],
      todos: [{ text: '試煮', time: 3700, owner: '小陳', due: '星期五' }, { text: '買鹽', time: 3700 }],
      questions: [],
      basis: basisOf(transcript),
    });
  });

  it('每一類都照時間排，沒有時間的放最後；錄音越長，重點的上限越多', async () => {
    generateContent.mockResolvedValue(reply({ ...empty, points: [{ text: '丙', time: '' }, { text: '乙', time: '1:00:00' }, { text: '甲', time: '00:05' }] }));
    expect((await summarizeTranscript(transcript, 'key')).points.map(p => p.text)).toEqual(['甲', '乙', '丙']);
    await summarizeTranscript(transcript.slice(0, 1), 'key');
    const prompts = generateContent.mock.calls.map(c => c[0].contents.parts[0].text);
    expect(prompts[0]).toContain('最多 16 點');
    expect(prompts[1]).toContain('最多 10 點');
  });

  it('逐字稿或講者名稱改過，指紋就不同；時間欄以外的內部資料不影響', () => {
    expect(basisOf(transcript.map(s => ({ ...s, id: 'x' + s.id })))).toBe(basisOf(transcript));
    expect(basisOf(transcript.map(s => ({ ...s, speaker: s.speaker === '小林' ? '林主廚' : s.speaker })))).not.toBe(basisOf(transcript));
  });

  it('選的模型忙碌、被擋下或已停用時，馬上改用其他模型', async () => {
    for (const problem of [async () => { throw busy(); }, async () => ({ text: '', promptFeedback: { blockReason: 'OTHER' } }), async () => { throw new Error('{"code":404,"message":"models/x is not found"}'); }]) {
      generateContent.mockReset();
      generateContent.mockImplementationOnce(problem).mockResolvedValue(reply(empty));
      expect((await summarizeTranscript(transcript, 'key')).overview).toBe('討論怎麼煮湯。');
      expect(usedModels()).toEqual(['gemini-3.6-flash', 'gemini-3-flash-preview']);
    }
  });

  it('今天的額度用完：允許時換模型，之後直接用它；不允許就回報', async () => {
    generateContent.mockImplementation(async ({ model }) => { if (model === MODEL_NAME) throw daily(); return reply(empty); });
    await expect(summarizeTranscript(transcript, 'key', { switchOnQuota: false })).rejects.toThrow(/PerDay/);
    expect(usedModels()).toEqual(['gemini-3.6-flash']);
    await summarizeTranscript(transcript, 'key');
    expect(usedModels()).toEqual(['gemini-3.6-flash', 'gemini-3-flash-preview']);
  });

  it('每個模型都用完就回報，不重試；API Key 無效也不試其他模型', async () => {
    generateContent.mockImplementation(async () => { throw daily(); });
    await expect(summarizeTranscript(transcript, 'key')).rejects.toThrow(/PerDay/);
    expect(generateContent).toHaveBeenCalledTimes(3);
    generateContent.mockReset();
    resetModelSelection();
    generateContent.mockRejectedValue(new Error('API key not valid'));
    await expect(summarizeTranscript(transcript, 'key')).rejects.toThrow(/API key/);
    expect(generateContent).toHaveBeenCalledTimes(1);
  });

  it('全部都忙：等一下再試一輪；停止時不再送', async () => {
    vi.useFakeTimers();
    generateContent.mockRejectedValue(busy());
    const failed = expect(summarizeTranscript(transcript, 'key')).rejects.toThrow(/503/);
    await vi.advanceTimersByTimeAsync(6000);
    await failed;
    expect(generateContent).toHaveBeenCalledTimes(6);

    generateContent.mockClear();
    const controller = new AbortController();
    const stopped = expect(summarizeTranscript(transcript, 'key', { signal: controller.signal })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort();
    await vi.advanceTimersByTimeAsync(20_000);
    await stopped;
    expect(generateContent).toHaveBeenCalledTimes(3);
  });

  it('回覆不是 JSON 或什麼都沒有：說明是摘要沒有產生', async () => {
    vi.useFakeTimers();
    for (const bad of ['{"overview": "斷掉', { overview: '', points: [] }, 'null', '[]']) {
      generateContent.mockReset();
      generateContent.mockResolvedValue(reply(bad));
      const failed = expect(summarizeTranscript(transcript, 'key')).rejects.toMatchObject({ userMessage: 'Gemini 沒有回傳可用的摘要，請再試一次' });
      await vi.advanceTimersByTimeAsync(6000);
      await failed;
    }
  });
});

it('匯出成文字：沒有內容的部分不列出', () => {
  expect(toSummaryText({
    overview: '討論怎麼煮湯。', basis: '', decisions: [], questions: [],
    points: [{ text: '煮四十分鐘', time: 5 }], todos: [{ text: '試煮', owner: '小陳', due: '星期五', time: 3700 }, { text: '買鹽' }],
  })).toBe('摘要\n討論怎麼煮湯。\n\n重點\n- 煮四十分鐘 [00:05]\n\n待辦事項\n- 小陳：試煮（期限：星期五） [1:01:40]\n- 買鹽\n');
});
