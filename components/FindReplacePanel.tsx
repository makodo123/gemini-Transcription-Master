import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Search } from 'lucide-react';
import { TranscriptSegment } from '../types';
import { findMatches } from '../utils/findReplace';
import { isImeKey } from '../utils/ime';

interface FindReplacePanelProps {
  transcripts: TranscriptSegment[];
  isBusy: boolean;
  /** 跳到某一句 */
  onShow: (id: string) => void;
  onReplaceAll: (query: string, replacement: string) => void;
}

/** 在逐字稿裡搜尋、逐處查看，一次全部取代（例如 Gemini 一直寫錯的人名） */
const FindReplacePanel: React.FC<FindReplacePanelProps> = ({ transcripts, isBusy, onShow, onReplaceAll }) => {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  // 目前看到第幾處；-1 表示還沒開始看
  const [position, setPosition] = useState(-1);
  const matches = useMemo(() => findMatches(transcripts, query), [transcripts, query]);
  const current = Math.min(position, matches.length - 1);

  const go = (step: 1 | -1) => {
    if (matches.length === 0) return;
    const next = current < 0 ? (step > 0 ? 0 : matches.length - 1) : (current + step + matches.length) % matches.length;
    setPosition(next);
    onShow(matches[next]);
  };

  const inputClass = 'min-w-0 flex-grow basis-24 px-2 py-1.5 border border-slate-200 rounded bg-surface focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 focus:outline-none';
  const stepClass = 'p-1.5 rounded text-slate-600 hover:bg-slate-200 disabled:opacity-40 disabled:pointer-events-none';

  return (
    <div className="px-6 py-4 border-b border-slate-100 bg-indigo-50/40 text-sm">
      <h4 className="font-medium text-slate-700 flex items-center gap-2 mb-2">
        <Search className="w-4 h-4 text-indigo-600" />
        搜尋取代
      </h4>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={query}
          onChange={e => { setQuery(e.target.value); setPosition(-1); }}
          onKeyDown={e => { if (e.key === 'Enter' && !isImeKey(e)) go(e.shiftKey ? -1 : 1); }}
          placeholder="搜尋"
          aria-label="搜尋逐字稿"
          autoFocus
          className={inputClass}
        />
        <div className="shrink-0 flex items-center">
        <span role="status" className="mr-1 sm:min-w-[5.5rem] text-xs text-slate-600">
          {!query ? '' : matches.length === 0 ? '找不到' : current < 0 ? `找到 ${matches.length} 處` : `第 ${current + 1} / ${matches.length} 處`}
        </span>
        <button type="button" onClick={() => go(-1)} disabled={matches.length === 0} aria-label="上一處" className={stepClass}><ChevronUp className="w-4 h-4" /></button>
        <button type="button" onClick={() => go(1)} disabled={matches.length === 0} aria-label="下一處" className={stepClass}><ChevronDown className="w-4 h-4" /></button>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={replacement}
          onChange={e => setReplacement(e.target.value)}
          placeholder="取代為"
          aria-label="取代為"
          className={inputClass}
        />
        <button
          type="button"
          onClick={() => { onReplaceAll(query, replacement); setPosition(-1); }}
          disabled={isBusy || matches.length === 0 || query === replacement}
          className="shrink-0 px-3 py-1.5 rounded-lg font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 disabled:cursor-not-allowed"
        >
          全部取代
        </button>
      </div>
      <p className="mt-2 text-xs text-slate-600">
        {isBusy
          ? '轉錄完成或停止後才能取代，後面的段落才不會漏掉。'
          : '只改逐字稿內容，不改講者名稱；不分大小寫。取代後可以按「復原」。'}
      </p>
    </div>
  );
};

export default FindReplacePanel;
