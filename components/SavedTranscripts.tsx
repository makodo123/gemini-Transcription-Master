import React, { useEffect, useState } from 'react';
import { ChevronDown, FolderOpen, Pencil, Trash2 } from 'lucide-react';
import { KEEP_DAYS_CHOICES, TranscriptInfo } from '../utils/transcriptStore';
import { isImeKey } from '../utils/ime';
import { modelLabel } from '../services/geminiService';

// 太多時先列最近的，其他的按了才顯示
const SHOWN = 3;

interface SavedTranscriptsProps {
  items: TranscriptInfo[];
  /** 正在畫面上的那一份 */
  currentId: string | null;
  /** 正在別的分頁轉錄的：不能在這裡打開、改名或刪除 */
  runningIds: string[];
  /** 畫面上已有逐字稿時先收起來，不佔位置 */
  collapsed: boolean;
  keepDays: number;
  onOpen: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (items: TranscriptInfo[]) => void;
  onKeepDaysChange: (days: number) => void;
}

export const dateOf = (time: number) =>
  new Date(time).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const Row: React.FC<{ item: TranscriptInfo; isCurrent: boolean; isRunning: boolean } & Pick<SavedTranscriptsProps, 'onOpen' | 'onRename' | 'onDelete'>> = ({ item, isCurrent, isRunning, onOpen, onRename, onDelete }) => {
  const name = item.title ?? item.fileName;
  const [draft, setDraft] = useState<string | null>(null);
  const save = () => {
    if (draft !== null && draft.trim() !== name) onRename(item.id, draft.trim() === item.fileName ? '' : draft);
    setDraft(null);
  };
  const iconClass = 'shrink-0 w-8 h-8 flex items-center justify-center rounded text-slate-500';

  return (
    <li className="flex items-center gap-1 py-1.5">
      <div className="flex-grow min-w-0">
        {draft === null ? (
          <p className="font-medium text-slate-800 break-all">{name}</p>
        ) : (
          <input
            autoFocus
            value={draft}
            maxLength={100}
            onChange={e => setDraft(e.target.value)}
            onFocus={e => e.currentTarget.select()}
            onBlur={save}
            onKeyDown={e => {
              if (isImeKey(e)) return;
              if (e.key === 'Enter') save();
              if (e.key === 'Escape') setDraft(null);
            }}
            aria-label={`「${name}」的新名稱`}
            className="w-full px-2 py-1 border border-slate-200 rounded bg-surface focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
          />
        )}
        <p className="text-xs text-slate-600 break-all">
          {item.unfinished && <span className="font-medium text-amber-800">未完成（{item.unfinished.done} / {item.unfinished.total} 段）・</span>}
          {dateOf(item.savedAt)}・{item.count} 句{item.model && `・${modelLabel(item.model)}`}{item.hasSummary && '・有摘要'}{item.title && `・${item.fileName}`}
        </p>
      </div>
      {isRunning ? <span className="shrink-0 px-2 text-xs text-slate-600">另一個分頁轉錄中</span> : <>
      {isCurrent
        ? <span className="shrink-0 px-2 text-xs text-slate-600">目前這份</span>
        : <button type="button" onClick={() => onOpen(item.id)} aria-label={`打開「${name}」`} className="shrink-0 px-3 py-1.5 rounded-lg text-indigo-700 bg-indigo-50 hover:bg-indigo-100 font-medium">打開</button>}
      <button type="button" onClick={() => setDraft(name)} aria-label={`重新命名「${name}」`} title="重新命名" className={`${iconClass} hover:text-indigo-700 hover:bg-indigo-50`}>
        <Pencil className="w-4 h-4" />
      </button>
      <button type="button" onClick={() => onDelete([item])} aria-label={`刪除「${name}」`} title="刪除" className={`${iconClass} hover:text-red-600 hover:bg-red-50`}>
        <Trash2 className="w-4 h-4" />
      </button>
      </>}
    </li>
  );
};

/** 自動保存的逐字稿：打開、改名、刪除，以及要保留多久 */
const SavedTranscripts: React.FC<SavedTranscriptsProps> = ({ items, currentId, runningIds, collapsed, keepDays, onOpen, onRename, onDelete, onKeepDaysChange }) => {
  const [isOpen, setOpen] = useState(!collapsed);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => setOpen(!collapsed), [collapsed]);
  if (items.length === 0) return null;
  const removable = items.filter(i => !runningIds.includes(i.id));
  const shown = showAll ? items : items.slice(0, SHOWN);

  return (
    <section aria-label="保存的逐字稿" className="rounded-xl bg-surface border border-slate-200 shadow-sm text-sm">
      <button
        type="button"
        onClick={() => setOpen(!isOpen)}
        aria-expanded={isOpen}
        className="w-full px-4 py-2.5 flex items-center gap-2 font-bold text-slate-700 rounded-xl hover:bg-slate-50"
      >
        <FolderOpen className="w-4 h-4 text-indigo-600" />
        保存的逐字稿（{items.length}）
        <ChevronDown className={`ml-auto w-4 h-4 text-slate-500 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>
      {isOpen && (
        <div className="px-4 pb-3">
          <ul className="divide-y divide-slate-100">
            {shown.map(item => (
              <Row key={item.id} item={item} isCurrent={item.id === currentId} isRunning={runningIds.includes(item.id)} onOpen={onOpen} onRename={onRename} onDelete={onDelete} />
            ))}
          </ul>
          {shown.length < items.length && (
            <button type="button" onClick={() => setShowAll(true)} className="py-1.5 text-indigo-700 hover:underline">顯示全部 {items.length} 份</button>
          )}
          <div className="mt-2 pt-2 border-t border-slate-100 text-xs text-slate-600 space-y-1.5">
            <p>打開後再選同一個音檔，就能邊聽邊校對，沒轉完的也能接著轉。逐字稿只存在這台裝置的瀏覽器，清除瀏覽器資料時會一起消失，重要的請下載保存。過期的會在打開這個網站時刪除。</p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <label className="flex items-center gap-1.5">
                保留多久
                <select
                  value={keepDays}
                  onChange={e => onKeepDaysChange(Number(e.target.value))}
                  className="px-1.5 py-1 rounded border border-slate-200 bg-surface text-slate-700 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
                >
                  {KEEP_DAYS_CHOICES.map(days => <option key={days} value={days}>{days === 0 ? '不自動刪除' : `最後修改後 ${days} 天`}</option>)}
                </select>
              </label>
              {removable.length > 1 && (
                <button type="button" onClick={() => onDelete(removable)} className="py-1 text-red-700 hover:underline">全部刪除</button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};

export default SavedTranscripts;
