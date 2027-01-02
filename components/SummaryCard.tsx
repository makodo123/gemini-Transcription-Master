import React, { useState } from 'react';
import { Check, Copy, FileDown, ListChecks, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { Summary, SummaryItem } from '../types';
import { formatTime } from '../utils/audioUtils';
import { itemText, SUMMARY_SECTIONS } from '../utils/summaryText';

interface SummaryCardProps {
  summary: Summary | null;
  isLoading: boolean;
  error: string | null;
  /** 產生之後逐字稿又改過 */
  isStale: boolean;
  /** 現在不能產生的原因；可以產生時為 null */
  blockedReason: string | null;
  onGenerate: () => void;
  onCancel: () => void;
  /** 跳到逐字稿的那個時間 */
  onShowTime: (seconds: number) => void;
  /** 複製，回傳有沒有成功 */
  onCopy: () => Promise<boolean>;
  onDownload: () => void;
}

/** 摘要：重點、結論與待辦事項，每一項可以點時間回到逐字稿核對 */
const SummaryCard: React.FC<SummaryCardProps> = ({
  summary, isLoading, error, isStale, blockedReason, onGenerate, onCancel, onShowTime, onCopy, onDownload,
}) => {
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  const copy = async () => {
    setCopyNotice((await onCopy()) ? '已複製' : '無法複製，請改用下載');
    window.setTimeout(() => setCopyNotice(null), 2500);
  };

  const renderItem = (item: SummaryItem, index: number) => (
    <li key={index} className="flex items-start gap-2">
      <span aria-hidden="true" className="mt-2 w-1.5 h-1.5 rounded-full bg-indigo-400 shrink-0" />
      <span className="min-w-0 break-words">
        {itemText(item)}
        {item.time !== undefined && (
          <button
            type="button"
            onClick={() => onShowTime(item.time!)}
            aria-label={`跳到逐字稿 ${formatTime(item.time)}`}
            className="ml-1.5 px-1.5 py-0.5 min-h-0 min-w-0 touch:px-2.5 touch:py-1.5 rounded font-mono text-xs text-indigo-700 bg-indigo-50 hover:bg-indigo-100"
          >
            {formatTime(item.time)}
          </button>
        )}
      </span>
    </li>
  );

  const toolClass = 'text-xs sm:text-sm font-medium px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1 text-slate-600 hover:bg-slate-100 disabled:opacity-50 disabled:pointer-events-none';

  return (
    <section aria-labelledby="summary-title" className={`bg-surface rounded-xl shadow-sm border border-slate-200 ${summary ? 'p-4 sm:p-6' : 'px-4 py-3 sm:px-6'}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 id="summary-title" className="text-lg font-semibold text-slate-800 flex items-center gap-2">
          <ListChecks className="w-5 h-5 text-indigo-600" />
          摘要
        </h2>
        {!summary && !isLoading && (
          <p className="order-1 sm:order-none basis-full sm:basis-0 sm:flex-grow text-xs text-slate-600">
            會把逐字稿送給 Gemini，用 1 次額度；建議先校對好再產生
          </p>
        )}
        {isLoading ? (
          <div className="flex items-center gap-3 text-sm text-slate-600">
            <span role="status" className="flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
              正在整理摘要，通常不到 1 分鐘…
            </span>
            <button type="button" onClick={onCancel} className={toolClass}>取消</button>
          </div>
        ) : summary ? (
          <div className="flex flex-wrap items-center gap-1">
            <button type="button" onClick={copy} className={toolClass}>
              {copyNotice ? <Check className="w-4 h-4 text-green-600" /> : <Copy className="w-4 h-4" />}
              {copyNotice ?? '複製摘要'}
            </button>
            <button type="button" onClick={onDownload} className={toolClass}>
              <FileDown className="w-4 h-4" />
              下載摘要
            </button>
            <button type="button" onClick={onGenerate} disabled={!!blockedReason} className={toolClass}>
              <RefreshCw className="w-4 h-4" />
              重新產生
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onGenerate}
            disabled={!!blockedReason}
            className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 disabled:cursor-not-allowed flex items-center gap-1.5 transition-colors"
          >
            <Sparkles className="w-4 h-4" />
            產生摘要
          </button>
        )}
      </div>

      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}

      {blockedReason && !isLoading && <p className="mt-2 text-sm text-amber-800">{blockedReason}</p>}

      {summary && (
        <div className="mt-4 space-y-4 text-slate-800 leading-relaxed">
          {isStale && (
            <p className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900">
              逐字稿在產生摘要之後改過了，摘要還是舊的。需要更新時按「重新產生」，會再用 1 次額度。
            </p>
          )}
          {summary.overview && <p>{summary.overview}</p>}
          {SUMMARY_SECTIONS.map(({ key, title }) => summary[key].length > 0 && (
            <div key={key}>
              <h3 className="font-medium text-slate-700 mb-1.5">{title}</h3>
              <ul className="space-y-1.5">{summary[key].map(renderItem)}</ul>
            </div>
          ))}
          <p className="text-xs text-slate-600">摘要由 Gemini 整理，可能有遺漏或錯誤；重要的內容請點時間，回到逐字稿核對。</p>
        </div>
      )}
    </section>
  );
};

export default SummaryCard;
