import React, { memo, useState } from 'react';
import { ArrowLeftRight, Loader2, RefreshCw } from 'lucide-react';
import { formatTime } from '../utils/audioUtils';
import { CHUNK_DURATION } from '../constants';
import { MODEL_CHOICES, modelLabel } from '../services/geminiService';
import { RedoState } from '../hooks/useTranscription';

interface ChunkDividerProps {
  chunk: number;
  /** 這一段的講者，依段落數由多到少 */
  speakers: string[];
  /** 可以一路對調到結尾：後面還有段落，而且不是第一段（整份對調等於沒有對調） */
  canSwapToEnd?: boolean;
  onSwap?: (chunk: number, a: string, b: string, toEnd?: boolean) => void;
  /** 這一段沒有任何文字 */
  isEmpty?: boolean;
  /** 沒有文字是因為還沒轉錄 */
  isMissing?: boolean;
  /** 只重轉這一段；不能重轉時不給 */
  onRedo?: (chunk: number, model: string) => void;
  onCancelRedo?: () => void;
  /** 這一段正在重轉、或剛才失敗的說明 */
  redo?: RedoState | null;
  /** 正在重轉某一段：一次只能轉一段 */
  redoBusy?: boolean;
  /** 重轉時預設用的模型 */
  model?: string;
}

/**
 * 每 5 分鐘一段的分隔線。各段是分開辨識講者的，偶爾會把兩人對調，這裡可以整段對調回來。
 * 兩位講者時直接對調；三位以上先選要對調哪兩位。
 * 標籤是一段接一段對齊的，某一段認錯時後面也會跟著反，所以也能一次對調到結尾。
 */
const ChunkDivider: React.FC<ChunkDividerProps> = ({
  chunk, speakers, canSwapToEnd = false, onSwap, isEmpty = false, isMissing = false, onRedo, onCancelRedo, redo = null, redoBusy = false, model = MODEL_CHOICES[0].id,
}) => {
  const [choosing, setChoosing] = useState(false);
  // 正在選重轉用的模型；null 是還沒按「重轉這段」
  const [redoModel, setRedoModel] = useState<string | null>(null);
  const running = !!redo && !redo.failed;
  const [a, setA] = useState(speakers[0] ?? '');
  const [b, setB] = useState(speakers[1] ?? '');
  const start = formatTime(chunk * CHUNK_DURATION);
  const canSwap = !!onSwap && speakers.length >= 2;
  // 講者名單變了（例如改名）時，選單沿用仍存在的名字
  const pickA = speakers.includes(a) ? a : speakers[0];
  const pickB = speakers.includes(b) && b !== pickA ? b : speakers.find(s => s !== pickA) ?? '';

  const swap = (toEnd: boolean) => {
    if (!onSwap) return;
    if (speakers.length === 2) onSwap(chunk, speakers[0], speakers[1], toEnd);
    else setChoosing(true);
  };
  const linkClass = 'disabled:opacity-50 disabled:pointer-events-none flex items-center gap-1 px-2 py-1 rounded text-slate-500 hover:text-indigo-700 hover:bg-indigo-50';
  const confirmClass = 'px-2 py-0.5 rounded bg-indigo-600 text-white hover:bg-indigo-700 disabled:bg-slate-300 whitespace-nowrap';

  const select = (value: string, onChange: (v: string) => void, label: string) => (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      aria-label={label}
      className="max-w-[8rem] px-1 py-0.5 border border-slate-200 rounded bg-surface text-slate-700"
    >
      {speakers.map(s => <option key={s} value={s}>{s}</option>)}
    </select>
  );

  return (
    <div className="flex items-center gap-3 px-2 py-0.5 min-h-8 text-xs text-slate-500 flex-wrap">
      <span className="font-mono">{start} 起</span>
      {isEmpty && <span className={isMissing ? 'text-amber-800' : ''}>{isMissing ? '這段還沒轉錄' : '這段沒有文字'}</span>}
      <span className="flex-grow h-px bg-slate-100" />
      <span className="ml-auto flex flex-wrap justify-end">
      {onRedo && !choosing && redoModel === null && !running && (
        <button
          type="button"
          disabled={redoBusy}
          onClick={() => setRedoModel(model)}
          title="只重新轉錄這一段，其他段落不變"
          aria-label={`重轉這段（${start} 起）`}
          className={linkClass}
        >
          <RefreshCw className="w-3.5 h-3.5" />
          重轉這段
        </button>
      )}
      {canSwap && !choosing && redoModel === null && !running && (
        <button
          type="button"
          onClick={() => swap(false)}
          title={speakers.length === 2 ? `把這段的「${speakers[0]}」和「${speakers[1]}」對調` : '選擇這段要對調的兩位講者'}
          aria-label={`對調這段的講者（${start} 起）`}
          className={linkClass}
        >
          <ArrowLeftRight className="w-3.5 h-3.5" />
          對調這段的講者
        </button>
      )}
      {canSwap && !choosing && redoModel === null && !running && canSwapToEnd && speakers.length === 2 && (
        <button
          type="button"
          onClick={() => swap(true)}
          title={`從這段到結尾，把「${speakers[0]}」和「${speakers[1]}」對調`}
          aria-label={`從這段到結尾都對調（${start} 起）`}
          className={linkClass}
        >
          到結尾都對調
        </button>
      )}
      </span>
      {onRedo && redoModel !== null && !running && (
        <span className="basis-full flex items-center justify-end gap-1.5 text-slate-600 flex-wrap">
          <span>會用 1 次額度；成功後取代這段的內容和修改，可以復原。</span>
          <select
            value={redoModel}
            onChange={e => setRedoModel(e.target.value)}
            aria-label="重轉用的模型"
            className="px-1 py-0.5 border border-slate-200 rounded bg-surface text-slate-700"
          >
            {MODEL_CHOICES.map(c => <option key={c.id} value={c.id}>{modelLabel(c.id)}</option>)}
          </select>
          <button type="button" disabled={redoBusy} onClick={() => { onRedo(chunk, redoModel); setRedoModel(null); }} className={confirmClass}>開始重轉</button>
          <button type="button" onClick={() => setRedoModel(null)} className="px-1 text-slate-500 hover:text-slate-800 whitespace-nowrap">取消</button>
        </span>
      )}
      {running && (
        <span role="status" className="flex items-center gap-1.5 text-indigo-700">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          {redo.message}
          <button type="button" onClick={onCancelRedo} aria-label="取消重轉" className="px-1 text-slate-500 hover:text-slate-800 whitespace-nowrap">取消</button>
        </span>
      )}
      {redo?.failed && redoModel === null && <p role="alert" className="basis-full text-sm text-red-700">{redo.message}</p>}
      {canSwap && choosing && (
        <span className="flex items-center gap-1.5 text-slate-600 flex-wrap">
          把 {select(pickA, setA, '要對調的第一位講者')} 和 {select(pickB, setB, '要對調的第二位講者')}
          <button
            type="button"
            disabled={!pickB || pickA === pickB}
            onClick={() => { onSwap!(chunk, pickA, pickB); setChoosing(false); }}
            className={confirmClass}
          >
            對調
          </button>
          {canSwapToEnd && (
            <button
              type="button"
              disabled={!pickB || pickA === pickB}
              onClick={() => { onSwap!(chunk, pickA, pickB, true); setChoosing(false); }}
              className={confirmClass}
            >
              到結尾都對調
            </button>
          )}
          <button type="button" onClick={() => setChoosing(false)} className="px-1 text-slate-500 hover:text-slate-800 whitespace-nowrap">取消</button>
        </span>
      )}
    </div>
  );
};

export default memo(ChunkDivider);
