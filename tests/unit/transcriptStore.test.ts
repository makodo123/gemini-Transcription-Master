// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  deleteTranscripts, listTranscripts, loadKeepDays, openTranscript, removeOldProgress, renameTranscript, saveKeepDays, SavedTranscript, saveTranscript, writeBackup,
} from '../../utils/transcriptStore';

const segments = [{ id: 'a', speaker: 'A', timestamp: '00:01', startTimeSeconds: 1, text: '第一段' }];
const record = (id: string, extra: Partial<SavedTranscript> = {}): SavedTranscript =>
  ({ id, fileName: `${id}.mp3`, fileSize: 1000, transcripts: segments, savedAt: Date.now(), ...extra });
const DAY = 24 * 60 * 60 * 1000;
const backups = () => Object.keys(localStorage).filter(k => k.startsWith('transcription_last'));
const ids = async () => (await listTranscripts()).map(i => i.id);

beforeEach(async () => {
  localStorage.clear();
  await deleteTranscripts((await listTranscripts(0)).map(i => i.id));
});
afterEach(() => vi.restoreAllMocks());

describe('保存多份逐字稿', () => {
  it('每份各自保存，最近的在前；可以打開、更新、刪除', async () => {
    const now = Date.now();
    await saveTranscript(record('a', { savedAt: now - 1000 }));
    await saveTranscript(record('b', { savedAt: now, totalChunks: 5 }));
    expect(await listTranscripts()).toMatchObject([{ id: 'b', count: 1, hasSummary: false }, { id: 'a', fileName: 'a.mp3' }]);
    expect(await openTranscript('b')).toMatchObject({ fileName: 'b.mp3', transcripts: segments, totalChunks: 5 });

    await saveTranscript(record('a', { savedAt: now + 1000, transcripts: [...segments, ...segments] }));
    expect(await listTranscripts()).toMatchObject([{ id: 'a', count: 2 }, { id: 'b', count: 1 }]);

    await deleteTranscripts(['a']);
    expect(await ids()).toEqual(['b']);
    expect(await openTranscript('a')).toBeNull();
  });

  it('取的名稱在之後自動保存時不會不見；清空就回到檔名', async () => {
    await saveTranscript(record('a'));
    await renameTranscript('a', ' 週會 ');
    await saveTranscript(record('a'));
    expect((await listTranscripts())[0].title).toBe('週會');
    await renameTranscript('a', '  ');
    expect((await listTranscripts())[0].title).toBeUndefined();
  });

  it('記得轉好哪幾段、用哪個模型和講者名單；清單標出沒轉完的，失敗的段落不算一句', async () => {
    const failed = { id: 'f', speaker: '系統', timestamp: '', startTimeSeconds: 300, text: '失敗', failedChunk: 1 };
    const hints = [{ name: '小林', role: '主持' }];
    await saveTranscript(record('a', { totalChunks: 3, doneChunks: [0, 2], model: 'gemini-3.6-flash', hints, transcripts: [...segments, failed] }));
    expect((await listTranscripts())[0]).toMatchObject({ count: 1, model: 'gemini-3.6-flash', unfinished: { done: 2, total: 3 } });
    expect(await openTranscript('a')).toMatchObject({ doneChunks: [0, 2], hints });
    await saveTranscript(record('a', { totalChunks: 3, doneChunks: [0, 2, 1] }));
    expect((await listTranscripts())[0].unfinished).toBeUndefined();
    // 舊版沒有、或格式不對：當作不知道
    await saveTranscript(record('a', { totalChunks: 3 }));
    expect((await listTranscripts())[0].unfinished).toBeUndefined();
    await saveTranscript(record('a', { totalChunks: 3, doneChunks: [0, 0, 9, 'x'] as never, model: 5 as never, hints: [null, { name: 1 }] as never }));
    expect(await openTranscript('a')).toMatchObject({ doneChunks: [0], model: undefined, hints: [] });
  });

  it('摘要一起保存；格式壞掉時只丟掉摘要，逐字稿還在', async () => {
    const summary = { overview: '討論菜單', points: [{ text: '加一道湯', time: 5 }], decisions: [], todos: [{ text: '試煮', owner: '小林', due: '星期五' }], questions: [], basis: 'x' };
    await saveTranscript(record('a', { summary }));
    expect((await openTranscript('a'))!.summary).toEqual(summary);
    expect((await listTranscripts())[0].hasSummary).toBe(true);
    for (const broken of [5, { ...summary, points: null }, { ...summary, todos: [{ text: 1 }] }, { ...summary, basis: undefined }]) {
      await saveTranscript(record('a', { summary: broken as never }));
      const saved = await openTranscript('a');
      expect(saved!.summary).toBeUndefined();
      expect(saved!.transcripts).toEqual(segments);
    }
  });
});

describe('還沒轉完的逐字稿', () => {
  const edges = { 0: { head: segments, tail: [], shown: ['a'], speakers: ['講者 1'] } };
  it('各段頭尾的原始結果一起保存；格式不對的那幾段不用', async () => {
    await saveTranscript(record('a', { totalChunks: 3, doneChunks: [0], edges }));
    expect((await openTranscript('a'))!.edges).toEqual(edges);
    await saveTranscript(record('a', { totalChunks: 3, doneChunks: [0], edges: { ...edges, 1: { head: [null], tail: [], shown: [] }, 2: null } as never }));
    expect((await openTranscript('a'))!.edges).toEqual(edges);
  });

  it('段數大得不合理（資料壞掉）：當作不知道，不會照著畫出每一段而卡死', async () => {
    await saveTranscript(record('a', { totalChunks: 1e9, doneChunks: [0] }));
    expect(await openTranscript('a')).toMatchObject({ totalChunks: undefined, doneChunks: undefined });
  });

  it('轉好的段落剛好沒人說話：沒有句子也要留著，才知道從哪裡接著轉', async () => {
    await saveTranscript(record('a', { transcripts: [], totalChunks: 3, doneChunks: [0] }));
    expect((await listTranscripts())[0]).toMatchObject({ count: 0, unfinished: { done: 1, total: 3 } });
    await saveTranscript(record('b', { transcripts: [], totalChunks: 1, doneChunks: [0] }));
    expect(await ids()).toEqual(['a']);
  });

  it('別的分頁已經轉出更多段落：較舊的內容不能蓋掉它；同一個分頁自己改的不受限制', async () => {
    await saveTranscript(record('a', { totalChunks: 3, doneChunks: [0, 1, 2] }));
    expect(await saveTranscript(record('a', { totalChunks: 3, doneChunks: [0] }))).toBe('saved'); // 例如復原單獨重轉的那一段
    await saveTranscript(record('a', { totalChunks: 3, doneChunks: [0, 1, 2] }));
    vi.resetModules();
    const otherTab = await import('../../utils/transcriptStore');
    expect(await otherTab.saveTranscript(record('a', { totalChunks: 3, doneChunks: [0] }))).toBe('outdated');
    expect((await openTranscript('a'))!.doneChunks).toEqual([0, 1, 2]);
    expect(await otherTab.saveTranscript(record('a', { totalChunks: 3, doneChunks: [0, 1, 2] }))).toBe('saved');
  });

  it('以前另外存的續傳進度會清掉', () => {
    localStorage.setItem('transcription_progress:1:a.mp3', '{}');
    localStorage.setItem('transcription_progress', '{}');
    localStorage.setItem('transcription_terms', '王曉薇');
    removeOldProgress();
    expect(Object.keys(localStorage)).toEqual(['transcription_terms']);
  });
});

describe('保存期限', () => {
  it('預設 7 天沒有修改就刪除；可以改成 30 天或不自動刪除', async () => {
    const old = async () => {
      await saveTranscript(record('week', { savedAt: Date.now() - 8 * DAY }));
      await saveTranscript(record('month', { savedAt: Date.now() - 31 * DAY }));
    };
    await old();
    saveKeepDays(0);
    expect(await ids()).toEqual(['week', 'month']);
    saveKeepDays(30);
    expect(await ids()).toEqual(['week']);
    saveKeepDays(7);
    expect(await ids()).toEqual([]);
    saveKeepDays(0);
    expect(await ids()).toEqual([]); // 真的刪掉了，不只是沒列出來
  });

  it('設定壞掉時用預設的 7 天', () => {
    localStorage.setItem('transcript_keep_days', 'x');
    expect(loadKeepDays()).toBe(7);
  });
});

describe('localStorage 備份', () => {
  it('關掉頁面時的備份，下次打開會搬進清單', async () => {
    await saveTranscript(record('a', { savedAt: 1000 + Date.now() - DAY }));
    await renameTranscript('a', '週會');
    writeBackup(record('a', { transcripts: [...segments, ...segments] }));
    writeBackup(record('b'));
    expect(await listTranscripts()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'a', count: 2, title: '週會' }), expect.objectContaining({ id: 'b' }),
    ]));
    expect(backups()).toEqual([]);
  });

  it('讀清單、搬備份的同時刪除：不會又被寫回去', async () => {
    writeBackup(record('a'));
    writeBackup(record('b'));
    const reading = listTranscripts();
    await deleteTranscripts(['a', 'b']);
    await reading;
    expect(await ids()).toEqual([]);
    expect(backups()).toEqual([]);
  });

  it('備份比較舊時不能蓋掉新的', async () => {
    writeBackup(record('a', { savedAt: Date.now() - 1000 }));
    await saveTranscript(record('a', { transcripts: [...segments, ...segments] }));
    expect((await listTranscripts())[0].count).toBe(2);
  });

  it('舊版保存的那一份也搬過來，不會搬成兩份', async () => {
    const legacy = JSON.stringify({ fileName: 'old.mp3', fileSize: 1, transcripts: segments, savedAt: Date.now() });
    for (let i = 0; i < 2; i++) {
      localStorage.setItem('transcription_last', legacy);
      expect(await listTranscripts()).toMatchObject([{ fileName: 'old.mp3', count: 1 }]);
    }
  });

  it.each([
    ['不是 JSON', '{broken'],
    ['段落是 null', JSON.stringify({ fileName: 'a.mp3', fileSize: 1, savedAt: Date.now(), transcripts: [null] })],
    ['沒有檔名', JSON.stringify({ savedAt: Date.now(), transcripts: segments })],
    ['沒有內容', JSON.stringify({ fileName: 'a.mp3', fileSize: 1, savedAt: Date.now(), transcripts: [] })],
    ['整份是 null', 'null'],
  ])('%s：當作沒有，並清掉', async (_, value) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem('transcription_last', value);
    expect(await listTranscripts()).toEqual([]);
    expect(backups()).toEqual([]);
  });

  it('不能用 IndexedDB 時改存在備份，清單、打開、改名、刪除照常', async () => {
    vi.resetModules();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new Error('blocked'); });
    const store = await import('../../utils/transcriptStore');
    expect(await store.saveTranscript(record('a'))).toBe('saved');
    await store.renameTranscript('a', '週會');
    expect(await store.listTranscripts()).toMatchObject([{ id: 'a', title: '週會' }]);
    expect((await store.openTranscript('a'))!.transcripts).toEqual(segments);
    await store.deleteTranscripts(['a']);
    expect(await store.listTranscripts()).toEqual([]);
  });

  it('兩邊都存不進去時回報沒有存好', async () => {
    vi.resetModules();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    const store = await import('../../utils/transcriptStore');
    expect(await store.saveTranscript(record('a'))).toBe('failed');
  });
});
