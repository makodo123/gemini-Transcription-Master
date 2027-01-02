// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { saveSpeedHistory, loadSpeedHistory, estimateRemainingMs } from '../../utils/speedHistory';

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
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
});
