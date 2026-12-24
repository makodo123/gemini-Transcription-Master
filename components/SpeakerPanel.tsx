import React, { useState } from 'react';
import { Users } from 'lucide-react';
import { isImeKey } from '../utils/ime';
import { SPEAKER_COLORS } from '../utils/speakerColors';

interface SpeakerPanelProps {
  speakers: { name: string; count: number }[];
  /** 每位講者的顏色編號 */
  colors?: Map<string, number>;
  onRename: (from: string, to: string) => void;
}

/** 一位講者的改名欄：按 Enter 或離開欄位時套用到所有同名段落 */
const SpeakerRow: React.FC<{ name: string; count: number; color?: number; onRename: SpeakerPanelProps['onRename'] }> = ({ name, count, color = 0, onRename }) => {
  const [draft, setDraft] = useState(name);

  const apply = () => {
    const next = draft.trim();
    if (next && next !== name) onRename(name, next);
    else setDraft(name);
  };

  return (
    <li className="flex items-center gap-2">
      <span aria-hidden="true" className={`w-2.5 h-2.5 rounded-full shrink-0 ${SPEAKER_COLORS[color].dot}`} />
      <span className="w-24 sm:w-28 shrink-0 truncate text-slate-600" title={name}>{name || '（未填）'}</span>
      <span className="text-slate-300">→</span>
      <input
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e)) e.currentTarget.blur(); }}
        aria-label={`${name || '未填講者'} 的新名稱`}
        className="flex-grow min-w-0 px-2 py-1 border border-slate-200 rounded focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
      />
      <span className="shrink-0 text-xs text-slate-600">{count} 句</span>
    </li>
  );
};

/**
 * 批次重新命名講者：把所有「講者 1」一次改成真名。
 */
const SpeakerPanel: React.FC<SpeakerPanelProps> = ({ speakers, colors, onRename }) => (
  <div className="px-6 py-4 border-b border-slate-100 bg-indigo-50/40 text-sm">
    <h4 className="font-medium text-slate-700 flex items-center gap-2 mb-1">
      <Users className="w-4 h-4 text-indigo-600" />
      重新命名講者
    </h4>
    <p className="text-xs text-slate-600 mb-3">
      輸入新名稱後按 Enter，所有同名的句子會一起改。改成已有的名稱會合併成同一位講者。每 5 分鐘一段的講者是分別判斷的，再依前後段重疊的句子對齊；分不出是誰時會給新的編號，改成同一個名字就會合併。偶爾會認錯，改完請抽查，某一段的兩人反了就按那段開頭的「對調這段的講者」。
    </p>
    <ul className="space-y-2">
      {speakers.map(s => <SpeakerRow key={s.name} name={s.name} count={s.count} color={colors?.get(s.name)} onRename={onRename} />)}
    </ul>
  </div>
);

export default SpeakerPanel;
