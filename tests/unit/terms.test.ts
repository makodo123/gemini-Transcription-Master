// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { loadTerms, MAX_TERMS_LENGTH, parseTerms, saveTerms } from '../../utils/terms';

beforeEach(() => localStorage.clear());

describe('專有名詞', () => {
  it('用頓號、逗號、分號或換行分開，去掉空白與重複；英文名稱中間的空格保留', () => {
    expect(parseTerms(' 王曉薇、晴川科技，Google Cloud;\n\n晴川科技 ,, ')).toEqual(['王曉薇', '晴川科技', 'Google Cloud']);
    expect(parseTerms('  ')).toEqual([]);
  });

  it('保存與讀回；清空就不保存；太長的截掉', () => {
    saveTerms('王曉薇、晴川科技');
    expect(loadTerms()).toBe('王曉薇、晴川科技');
    saveTerms(' ');
    expect(localStorage.getItem('transcription_terms')).toBeNull();
    localStorage.setItem('transcription_terms', '字'.repeat(5000));
    expect(loadTerms()).toHaveLength(MAX_TERMS_LENGTH);
  });
});
