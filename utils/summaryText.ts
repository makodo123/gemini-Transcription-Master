import { Summary, SummaryItem } from '../types';
import { formatTime } from './audioUtils';

/** 摘要的各個部分，畫面和匯出用同樣的順序與名稱 */
export const SUMMARY_SECTIONS = [
  { key: 'points', title: '重點' },
  { key: 'decisions', title: '結論' },
  { key: 'todos', title: '待辦事項' },
  { key: 'questions', title: '還沒有結論的問題' },
] as const;

/** 待辦事項的「負責人：內容（期限）」；其他項目只有內容 */
export const itemText = ({ text, owner, due }: SummaryItem): string =>
  `${owner ? `${owner}：` : ''}${text}${due ? `（期限：${due}）` : ''}`;

/** 轉成純文字，用來複製與下載 */
export const toSummaryText = (summary: Summary): string => [
  summary.overview && `摘要\n${summary.overview}`,
  ...SUMMARY_SECTIONS.map(({ key, title }) => summary[key].length > 0 &&
    `${title}\n${summary[key].map(item => `- ${itemText(item)}${item.time !== undefined ? ` [${formatTime(item.time)}]` : ''}`).join('\n')}`),
].filter(Boolean).join('\n\n') + '\n';

const isItem = (value: unknown): value is SummaryItem => {
  const item = value as SummaryItem | null;
  return !!item && typeof item.text === 'string'
    && [item.owner, item.due].every(v => v === undefined || typeof v === 'string')
    && (item.time === undefined || Number.isFinite(item.time));
};

/** 從瀏覽器儲存讀回的摘要要先檢查格式；壞掉就當作沒有 */
export const validSummary = (value: unknown): Summary | undefined => {
  const summary = value as Summary | null | undefined;
  return summary && typeof summary.overview === 'string' && typeof summary.basis === 'string'
    && SUMMARY_SECTIONS.every(({ key }) => Array.isArray(summary[key]) && summary[key].every(isItem)) ? summary : undefined;
};
