import { describe, expect, it } from 'vitest';
import { assignSpeakerColors, SPEAKER_COLORS } from '../../utils/speakerColors';

const assign = (previous: Record<string, number>, names: string[]) => Object.fromEntries(assignSpeakerColors(new Map(Object.entries(previous)), names));

describe('講者的顏色', () => {
  it('每個人不同；前面插入新的人時，原本的不變', () => {
    expect(assign({}, ['甲', '乙'])).toEqual({ 甲: 0, 乙: 1 });
    expect(assign({ 甲: 0, 乙: 1 }, ['丙', '甲', '乙'])).toEqual({ 甲: 0, 乙: 1, 丙: 2 });
  });

  it('改名沿用讓出來的顏色；逐字修改一句的講者時，其他人不受影響', () => {
    expect(assign({ 甲: 0, 乙: 1 }, ['王小姐', '乙'])).toEqual({ 王小姐: 0, 乙: 1 });
    const typing = assign({ 甲: 0, 乙: 1 }, ['甲甲', '甲', '乙']);
    expect(typing).toEqual({ 甲: 0, 乙: 1, 甲甲: 2 });
    expect(assign(typing, ['甲甲甲', '甲', '乙'])).toEqual({ 甲: 0, 乙: 1, 甲甲甲: 2 });
  });

  it('人數比顏色多時重複使用，不會超出範圍', () => {
    const names = Array.from({ length: SPEAKER_COLORS.length * 2 + 1 }, (_, i) => `講者 ${i + 1}`);
    const used = Object.values(assign({}, names));
    expect(Math.max(...used)).toBe(SPEAKER_COLORS.length - 1);
    expect(used.filter(c => c === 1)).toHaveLength(2);
  });
});
