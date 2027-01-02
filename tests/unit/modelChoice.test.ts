// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { loadModelChoice, loadQuotaSwitch, saveModelChoice, saveQuotaSwitch } from '../../utils/modelChoice';
import { MODEL_NAME } from '../../services/geminiService';

beforeEach(() => localStorage.clear());

describe('modelChoice', () => {
  it('額度用完自動換模型：預設開啟，關閉後記得', () => {
    expect(loadQuotaSwitch()).toBe(true);
    saveQuotaSwitch(false);
    expect(loadQuotaSwitch()).toBe(false);
    saveQuotaSwitch(true);
    expect(loadQuotaSwitch()).toBe(true);
    expect(localStorage.length).toBe(0);
  });

  it('沒選過是預設；選了之後讀得回來', () => {
    expect(loadModelChoice()).toBe(MODEL_NAME);
    saveModelChoice('gemini-3-flash-preview');
    expect(loadModelChoice()).toBe('gemini-3-flash-preview');
  });

  it('選回預設就不再保存；不在選項裡的值當作預設', () => {
    saveModelChoice('gemini-3-flash-preview');
    saveModelChoice(MODEL_NAME);
    expect(localStorage.getItem('transcription_model')).toBeNull();
    // 已下架的，以及從選單拿掉的 3.8
    for (const old of ['gemini-old-retired', 'gemini-3.8-flash']) {
      localStorage.setItem('transcription_model', old);
      expect(loadModelChoice()).toBe(MODEL_NAME);
    }
  });
});
