// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { saveProgress, loadProgress, listProgress, clearProgress, updateProgressTranscripts, claimProgress } from '../../utils/progressStorage';
import { saveSpeedHistory, loadSpeedHistory, estimateRemainingMs } from '../../utils/speedHistory';
import { TranscriptSegment } from '../../types';

const segments: TranscriptSegment[] = [{ id: 'a', speaker: 'A', timestamp: '00:01', startTimeSeconds: 1, text: '第一段' }];

beforeEach(() => localStorage.clear());
afterEach(() => vi.useRealTimers());

describe('progressStorage', () => {
  it('同一個檔案可以讀回進度', () => {
    saveProgress('meeting.mp3', 1000, segments, [0, 2], 3);
    expect(loadProgress('meeting.mp3', 1000)).toMatchObject({
      fileName: 'meeting.mp3', transcripts: segments, completedChunks: [0, 2], processedChunks: 2, totalChunks: 3,
    });
  });

  it('檔名或大小不同時不算同一個檔案', () => {
    saveProgress('meeting.mp3', 1000, segments, [0], 3);
    expect(loadProgress('meeting.mp3', 999)).toBeNull();
    expect(loadProgress('other.mp3', 1000)).toBeNull();
  });

  it('超過 24 小時的進度會失效並被清除', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    saveProgress('meeting.mp3', 1000, segments, [0], 3);
    vi.setSystemTime(new Date('2026-01-02T00:00:01Z'));
    expect(loadProgress('meeting.mp3', 1000)).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('舊版只記錄「前 N 段已完成」的進度會轉成段落編號', () => {
    localStorage.setItem('transcription_progress', JSON.stringify({
      fileName: 'old.mp3', fileSize: 5, transcripts: segments, processedChunks: 2, totalChunks: 4, timestamp: Date.now(),
    }));
    expect(loadProgress('old.mp3', 5)?.completedChunks).toEqual([0, 1]);
  });

  it('listProgress 不必指定檔案就能看到未完成的進度', () => {
    expect(listProgress()).toEqual([]);
    saveProgress('meeting.mp3', 1000, segments, [0], 3);
    expect(listProgress()[0]).toMatchObject({ fileName: 'meeting.mp3', fileSize: 1000, processedChunks: 1, totalChunks: 3 });
    clearProgress('meeting.mp3', 1000);
    expect(listProgress()).toEqual([]);
  });

  it('欄位壞掉時只採用合理的部分：段落編號、講者名單', () => {
    const put = (fields: object) => {
      localStorage.clear();
      localStorage.setItem('transcription_progress:5:a.mp3', JSON.stringify({
        fileName: 'a.mp3', fileSize: 5, transcripts: segments, processedChunks: 1, totalChunks: 3, timestamp: Date.now(), ...fields,
      }));
      return loadProgress('a.mp3', 5);
    };
    expect(put({ completedChunks: ['x', null, 1, 99] })).toMatchObject({ completedChunks: [1], processedChunks: 1 });
    expect(put({ processedChunks: -5 })).toMatchObject({ completedChunks: [], processedChunks: 0 });
    expect(put({ processedChunks: undefined })).toMatchObject({ completedChunks: [], processedChunks: 0 });
    expect(put({ speakers: [null, 5, { name: '王小明', role: '' }] })?.speakers).toEqual([{ name: '王小明', role: '' }]);
    expect(put({ totalChunks: -1 })).toBeNull();
  });

  it('壞掉的資料不會讓頁面出錯', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem('transcription_progress', '{not json');
    expect(listProgress()).toEqual([]);
    expect(loadProgress('x', 1)).toBeNull();
  });
});

describe('estimateRemainingMs', () => {
  it('同時處理 3 段：第一段完成時，另外兩段算快完成了，不會高估好幾倍', () => {
    expect(estimateRemainingMs(145_000, [145_000], [145_000, 145_000], 6)).toBeCloseTo(145_000 / 2.8 * 3.2);
  });
  it('一次只處理一段：剛開始的那段還沒有進度', () => {
    expect(estimateRemainingMs(10_000, [10_000], [0], 6)).toBe(50_000);
    expect(estimateRemainingMs(50_000, [10_000, 10_000, 10_000, 10_000, 10_000], [], 5)).toBe(0);
  });
});

describe('speedHistory', () => {
  it('各模型的轉錄速度分開記，沒用過的模型沒有紀錄', () => {
    expect(loadSpeedHistory('gemini-3.6-flash')).toBeNull();
    saveSpeedHistory('gemini-3.6-flash', { secondsPerChunk: 18, decodeSecondsPerAudioSecond: 0.01 });
    saveSpeedHistory('gemini-3.8-flash', { secondsPerChunk: 31, decodeSecondsPerAudioSecond: 0.01 });
    expect(loadSpeedHistory('gemini-3.6-flash')).toEqual({ secondsPerChunk: 18, decodeSecondsPerAudioSecond: 0.01 });
    expect(loadSpeedHistory('gemini-3.8-flash')).toEqual({ secondsPerChunk: 31, decodeSecondsPerAudioSecond: 0.01 });
    expect(loadSpeedHistory('gemini-3-flash-preview')).toBeNull(); // 別的模型的速度不能拿來估
  });

  it('不合理的紀錄不採用，其他模型的紀錄不受影響', () => {
    localStorage.setItem('transcription_speed', JSON.stringify({
      'gemini-3.6-flash': { secondsPerChunk: 0, decodeSecondsPerAudioSecond: 0.01 },
      'gemini-3.8-flash': { secondsPerChunk: 31, decodeSecondsPerAudioSecond: 0.01 },
    }));
    expect(loadSpeedHistory('gemini-3.6-flash')).toBeNull();
    expect(loadSpeedHistory('gemini-3.8-flash')).not.toBeNull();
    localStorage.setItem('transcription_speed', '{oops');
    expect(loadSpeedHistory('gemini-3.8-flash')).toBeNull();
  });

  it('舊版只有一份速度：當作當時預設模型（預覽版）的紀錄', () => {
    localStorage.setItem('transcription_speed', JSON.stringify({ secondsPerChunk: 4.2, decodeSecondsPerAudioSecond: 0.01 }));
    expect(loadSpeedHistory('gemini-3-flash-preview')).toEqual({ secondsPerChunk: 4.2, decodeSecondsPerAudioSecond: 0.01 });
    expect(loadSpeedHistory('gemini-3.6-flash')).toBeNull();
    saveSpeedHistory('gemini-3.6-flash', { secondsPerChunk: 18, decodeSecondsPerAudioSecond: 0.02 });
    expect(loadSpeedHistory('gemini-3-flash-preview')).not.toBeNull(); // 存新紀錄不會蓋掉舊的
  });
});

describe('progressStorage 講者名單與壞掉的資料', () => {
  it('保存這份逐字稿用的講者名單；舊版進度沒有名單時當作空的', () => {
    saveProgress('a.mp3', 1, segments, [0], 3, [{ name: '面試官', role: '提問的人' }]);
    expect(loadProgress('a.mp3', 1)!.speakers).toEqual([{ name: '面試官', role: '提問的人' }]);
    const old = JSON.parse(localStorage.getItem('transcription_progress:1:a.mp3')!);
    localStorage.clear();
    delete old.speakers;
    localStorage.setItem('transcription_progress', JSON.stringify(old));
    expect(loadProgress('a.mp3', 1)!.speakers).toEqual([]);
  });

  it.each([
    ['逐字稿不是陣列', { fileName: 'a.mp3', fileSize: 1, timestamp: Date.now(), transcripts: 'oops', totalChunks: 3 }],
    ['段數不是整數', { fileName: 'a.mp3', fileSize: 1, timestamp: Date.now(), transcripts: [], totalChunks: 'x' }],
    ['整份是 null', null],
  ])('%s：當作沒有進度', (_, value) => {
    localStorage.setItem('transcription_progress', JSON.stringify(value));
    expect(loadProgress('a.mp3', 1)).toBeNull();
    expect(listProgress()).toEqual([]);
  });
});

describe('progressStorage 修改同步與寫入失敗', () => {
  afterEach(() => { vi.restoreAllMocks(); clearProgress('a.mp3', 1); });

  it('只更新逐字稿，已完成的段落與講者名單不變；別的檔案或沒有進度時不做事', () => {
    saveProgress('a.mp3', 1, segments, [0, 2], 5, [{ name: '王', role: '' }]);
    updateProgressTranscripts('a.mp3', 1, [{ ...segments[0], text: '改過' }]);
    expect(loadProgress('a.mp3', 1)).toMatchObject({ completedChunks: [0, 2], totalChunks: 5, speakers: [{ name: '王', role: '' }], transcripts: [{ text: '改過' }] });
    updateProgressTranscripts('b.mp3', 1, []);
    expect(loadProgress('a.mp3', 1)!.transcripts).toHaveLength(1);
    clearProgress('a.mp3', 1);
    updateProgressTranscripts('a.mp3', 1, segments);
    expect(listProgress()).toEqual([]);
  });

  it('localStorage 寫不進去時留在記憶體，這次打開期間仍可續傳', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    saveProgress('a.mp3', 1, segments, [0], 3);
    expect(loadProgress('a.mp3', 1)!.completedChunks).toEqual([0]);
    clearProgress('a.mp3', 1);
    expect(loadProgress('a.mp3', 1)).toBeNull();
  });
});

describe('progressStorage 每個檔案各存一份', () => {
  it('兩個檔案的進度互不影響，清除也只清自己的', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    saveProgress('a.mp3', 1, segments, [0], 3);
    vi.setSystemTime(new Date('2026-01-01T00:01:00Z'));
    saveProgress('b.mp3', 2, segments, [0, 1], 5);
    expect(listProgress().map(p => [p.fileName, p.processedChunks])).toEqual([['b.mp3', 2], ['a.mp3', 1]]); // 最近的在前
    clearProgress('b.mp3', 2);
    expect(loadProgress('a.mp3', 1)!.completedChunks).toEqual([0]);
    expect(listProgress()).toHaveLength(1);
  });

  it('壞掉的一份清掉，其他份不受影響', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    saveProgress('a.mp3', 1, segments, [0], 3);
    localStorage.setItem('transcription_progress:9:bad.mp3', '{oops');
    expect(listProgress().map(p => p.fileName)).toEqual(['a.mp3']);
    expect(localStorage.getItem('transcription_progress:9:bad.mp3')).toBeNull();
  });

  it('舊版的進度搬到新的位置後仍能續傳', () => {
    localStorage.setItem('transcription_progress', JSON.stringify({ fileName: 'old.mp3', fileSize: 5, transcripts: segments, completedChunks: [1], processedChunks: 1, totalChunks: 4, timestamp: Date.now() }));
    expect(listProgress()).toMatchObject([{ fileName: 'old.mp3' }]);
    expect(localStorage.getItem('transcription_progress')).toBeNull();
    expect(loadProgress('old.mp3', 5)!.completedChunks).toEqual([1]);
  });

  it('別的分頁接手後，這個分頁的舊內容不會蓋掉它的進度；續傳時重新取得', () => {
    saveProgress('a.mp3', 1, segments, [0], 3);
    const key = 'transcription_progress:1:a.mp3';
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), owner: 'other-tab', completedChunks: [0, 1], transcripts: [{ ...segments[0], text: '另一個分頁的' }] }));
    updateProgressTranscripts('a.mp3', 1, [{ ...segments[0], text: '這個分頁的舊內容' }]);
    expect(loadProgress('a.mp3', 1)!.transcripts[0].text).toBe('另一個分頁的');
    claimProgress('a.mp3', 1);
    updateProgressTranscripts('a.mp3', 1, [{ ...segments[0], text: '接手後的修改' }]);
    expect(loadProgress('a.mp3', 1)).toMatchObject({ completedChunks: [0, 1], transcripts: [{ text: '接手後的修改' }] });
  });
});
