import React, { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import { FileText, Loader2, Copy, Check, Users, Undo2, Search } from 'lucide-react';
import { TranscriptSegment } from '../types';
import TranscriptRow from './TranscriptRow';
import SpeakerPanel from './SpeakerPanel';
import FindReplacePanel from './FindReplacePanel';
import ChunkDivider from './ChunkDivider';
import DownloadMenu from './DownloadMenu';
import AudioPlayer from './AudioPlayer';
import { RedoState } from '../hooks/useTranscription';
import { assignSpeakerColors, SPEAKER_COLORS } from '../utils/speakerColors';
import { formatTime } from '../utils/audioUtils';
import { CHUNK_DURATION } from '../constants';
import { chunkIndexOf, speakersByChunk } from '../utils/speakerSwap';

interface TranscriptPanelProps {
  transcripts: TranscriptSegment[];
  /** 轉錄時分成幾段；不知道時只看時間 */
  totalChunks?: number;
  /** 已經轉好的段落；不知道、或還在轉錄時不給 */
  doneChunks?: number[];
  /** 從摘要點了時間：跳到那一句。每次點都是新的物件，連點同一個時間也會跳 */
  jumpTo?: { seconds: number } | null;
  /** 原始音檔的網址，用來播放；沒有檔案（例如找回的逐字稿）時為 null */
  audioUrl: string | null;
  isBusy: boolean;
  speakers: { name: string; count: number }[];
  includeTimestamps: boolean;
  copyNotice: string | null;
  onIncludeTimestampsChange: (value: boolean) => void;
  onRenameSpeaker: (from: string, to: string) => void;
  /** 把某一段（每 5 分鐘；toEnd：從這段到結尾）裡的兩位講者互換 */
  onSwapSpeakers: (chunk: number, a: string, b: string, toEnd?: boolean) => void;
  /** 單獨重轉某一段；現在不能重轉（沒有音檔、還沒轉完等）時不給 */
  onRedoChunk?: (chunk: number, model: string) => void;
  onCancelRedo: () => void;
  /** 正在重轉哪一段，或剛才為什麼失敗 */
  redo: RedoState | null;
  /** 目前選的轉錄模型 */
  model: string;
  /** 逐字稿內容全部取代 */
  onReplaceAll: (query: string, replacement: string) => void;
  onUpdateSegment: (index: number, field: keyof TranscriptSegment, value: string | number) => void;
  onDeleteSegment: (index: number) => void;
  /** 最近一次可以復原的動作說明 */
  undoLabel: string | null;
  onUndo: () => void;
  onCopy: () => void;
  onDownloadTxt: () => void;
  onDownloadSrt: () => void;
}

/** 逐字稿結果：工具列（改講者、複製、下載）與每一段的編輯欄 */
const TranscriptPanel: React.FC<TranscriptPanelProps> = ({
  transcripts, totalChunks, doneChunks, jumpTo, audioUrl, isBusy, speakers, includeTimestamps, copyNotice,
  onIncludeTimestampsChange, onRenameSpeaker, onSwapSpeakers, onRedoChunk, onCancelRedo, redo, model, onReplaceAll, onUpdateSegment, onDeleteSegment, undoLabel, onUndo, onCopy, onDownloadTxt, onDownloadSrt,
}) => {
  // 改講者與搜尋取代一次只開一個，畫面才不會太高
  const [openPanel, setOpenPanel] = useState<'speakers' | 'find' | null>(null);
  const togglePanel = (panel: 'speakers' | 'find') => {
    setOpenPanel(open => (open === panel ? null : panel));
    setFoundId(null);
  };
  // 搜尋時正在看的那一句
  const [foundId, setFoundId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const showSegment = (id: string) => {
    setFoundId(id);
    listRef.current?.querySelector(`[data-segment="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' });
  };
  const audioRef = useRef<HTMLAudioElement>(null);
  // 瀏覽器無法播放這個檔案時（少見的格式）隱藏播放器與播放鈕
  const [playable, setPlayable] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const canPlay = !!audioUrl && playable;
  // 全部刪掉、或全部轉錄失敗時，沒有內容可以帶走
  const canExport = transcripts.some(t => t.failedChunk === undefined);
  // 換了音檔：上一個檔案不能播，不代表這個也不能
  useEffect(() => {
    setPlayable(true);
    setCurrentTime(0);
  }, [audioUrl]);

  useEffect(() => {
    if (!jumpTo) return;
    const spoken = transcripts.filter(t => t.failedChunk === undefined);
    // 時間只到秒：開始時間不晚於它的最後一句
    const target = spoken.filter(t => Math.floor(t.startTimeSeconds) <= jumpTo.seconds).at(-1) ?? spoken[0];
    if (target?.id) showSegment(target.id);
    // 只在點了時間時跳，之後編輯逐字稿不能又跳回去
  }, [jumpTo]);

  // 手機只固定播放器與復原列（工具列太高）；桌機工具列也固定，播放器接在工具列下方
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [playerTop, setPlayerTop] = useState(0);
  useEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    const desktop = window.matchMedia('(min-width: 640px)');
    const update = () => setPlayerTop(desktop.matches ? toolbar.offsetHeight : 0);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(toolbar);
    desktop.addEventListener('change', update);
    return () => {
      observer.disconnect();
      desktop.removeEventListener('change', update);
    };
  }, []);

  // 往前多播半秒，避免開頭的字被切掉
  const playFrom = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = Math.max(0, seconds - 0.5);
    // 還沒播就又按暫停、或瀏覽器不讓播時會被拒絕，不是錯誤
    audio.play().catch(() => {});
  }, []);

  // 目前播放到的那一段：開始時間不晚於播放位置的最後一段
  const activeIndex = useMemo(() => {
    if (currentTime <= 0) return -1;
    let active = -1;
    for (let i = 0; i < transcripts.length && transcripts[i].startTimeSeconds <= currentTime; i++) {
      if (transcripts[i].failedChunk === undefined) active = i;
    }
    return active;
  }, [transcripts, currentTime]);

  // 每位講者一個顏色；沿用上次的分配，改名或插入新段落時其他人的顏色不會變
  const colorsRef = useRef(new Map<string, number>());
  const colors = useMemo(() => (colorsRef.current = assignSpeakerColors(colorsRef.current, speakers.map(s => s.name))), [speakers]);

  // 每 5 分鐘一段的講者；超過一段、或這段有兩位以上講者時，在段落開頭放分隔線與「對調講者」
  const chunkSpeakers = useMemo(() => speakersByChunk(transcripts, totalChunks), [transcripts, totalChunks]);
  const lastChunk = transcripts.length > 0 ? chunkIndexOf(transcripts[transcripts.length - 1].startTimeSeconds, totalChunks) : 0;
  const multiChunk = lastChunk > 0;

  const divider = (chunk: number, isEmpty = false) => (
    <ChunkDivider
      key={`chunk-${chunk}`}
      chunk={chunk}
      speakers={chunkSpeakers.get(chunk) ?? []}
      canSwapToEnd={chunk > 0 && chunk < lastChunk}
      onSwap={onSwapSpeakers}
      isEmpty={isEmpty}
      isMissing={isEmpty && isMissing(chunk)}
      onRedo={multiChunk || isEmpty ? onRedoChunk : undefined}
      onCancelRedo={onCancelRedo}
      redo={redo?.chunk === chunk ? redo : null}
      redoBusy={!!redo && !redo.failed}
      model={model}
    />
  );
  // 整段都沒有文字的（可能是漏轉）也要看得到，才能重轉那一段
  const isMissing = (chunk: number) => !!doneChunks && !doneChunks.includes(chunk);
  const emptyChunks = (from: number, to: number) => {
    const rows: React.ReactNode[] = [];
    for (let chunk = from; chunk < to; chunk++) {
      let end = chunk;
      while (end < to && isMissing(end)) end++;
      if (end - chunk > 1) {
        // 連續好幾段還沒轉錄：合成一行，用「繼續轉錄」一次補完
        rows.push(
          <div key={`missing-${chunk}`} className="flex items-center gap-3 px-2 py-0.5 min-h-8 text-xs text-slate-500">
            <span className="font-mono">{formatTime(chunk * CHUNK_DURATION)} 起</span>
            <span className="text-amber-800">{end - chunk} 段還沒轉錄</span>
            <span className="flex-grow h-px bg-slate-100" />
          </div>,
        );
        chunk = end - 1;
      } else if (onRedoChunk || isMissing(chunk)) rows.push(divider(chunk, true));
    }
    return rows;
  };

  return (
    <div className="bg-surface rounded-xl shadow-lg border border-slate-200">
      {/* 桌機工具列固定在畫面頂端，往下捲也能下載；整份逐字稿跟著頁面捲動，不再有第二層捲軸 */}
      <div ref={toolbarRef} className="px-4 sm:px-6 py-2 border-b border-slate-100 bg-slate-50 rounded-t-xl flex justify-between items-center sm:sticky sm:top-0 z-20 flex-wrap gap-x-3 gap-y-1">
        <h3 className="font-bold text-slate-700 flex items-center gap-2">
          <FileText className="w-5 h-5 text-indigo-600" />
          逐字稿結果
        </h3>
        {/* 手機：標題和「下載」一行，其他按鈕第二行；寬一點的畫面全部一行，「下載」在最右邊 */}
        <div className="sm:order-1">
          <DownloadMenu
            disabled={!canExport}
            includeTimestamps={includeTimestamps}
            onIncludeTimestampsChange={onIncludeTimestampsChange}
            onDownloadTxt={onDownloadTxt}
            onDownloadSrt={onDownloadSrt}
          />
        </div>
        <div className="flex items-center gap-1 basis-full sm:basis-auto sm:ml-auto justify-between">
          <button
            onClick={() => togglePanel('speakers')}
            aria-expanded={openPanel === 'speakers'}
            className={`text-xs sm:text-sm font-medium px-2.5 py-1.5 rounded-lg transition-colors flex items-center gap-1 ${
              openPanel === 'speakers' ? 'bg-indigo-100 text-indigo-800' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Users className="w-4 h-4" />
            重新命名講者
          </button>
          <button
            onClick={() => togglePanel('find')}
            aria-expanded={openPanel === 'find'}
            className={`text-xs sm:text-sm font-medium px-2.5 py-1.5 rounded-lg transition-colors flex items-center gap-1 ${
              openPanel === 'find' ? 'bg-indigo-100 text-indigo-800' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Search className="w-4 h-4" />
            搜尋取代
          </button>
          <button
            onClick={onCopy}
            disabled={!canExport}
            className="disabled:opacity-50 disabled:pointer-events-none text-xs sm:text-sm text-slate-600 hover:bg-slate-100 font-medium px-2.5 py-1.5 rounded-lg transition-colors flex items-center gap-1"
          >
            {copyNotice ? <Check className="w-4 h-4 text-green-600" /> : <Copy className="w-4 h-4" />}
            {copyNotice ?? '複製全文'}
          </button>
        </div>
      </div>

      {(canPlay || undoLabel) && (
        <div className="px-4 sm:px-6 py-1.5 border-b border-slate-100 bg-slate-50 sticky z-10 space-y-1.5" style={{ top: playerTop }}>
        {audioUrl && playable && (
          <AudioPlayer src={audioUrl} audioRef={audioRef} onTimeUpdate={setCurrentTime} onError={() => setPlayable(false)} />
        )}
        {undoLabel && (
          <div role="status" className="flex items-center gap-3 text-sm text-slate-600">
            <span className="truncate">{undoLabel}</span>
            <button onClick={onUndo} className="shrink-0 flex items-center gap-1 text-indigo-600 hover:text-indigo-800 font-medium">
              <Undo2 className="w-4 h-4" />
              復原
            </button>
          </div>
        )}
        </div>
      )}

      {openPanel === 'speakers' && <SpeakerPanel speakers={speakers} colors={colors} onRename={onRenameSpeaker} />}
      {openPanel === 'find' && <FindReplacePanel transcripts={transcripts} isBusy={isBusy} onShow={showSegment} onReplaceAll={onReplaceAll} />}

      <div ref={listRef} className="divide-y divide-slate-100 p-2 sm:p-4">
        {transcripts.map((segment, idx) => {
          const chunk = chunkIndexOf(segment.startTimeSeconds, totalChunks);
          const previousChunk = idx === 0 ? -1 : chunkIndexOf(transcripts[idx - 1].startTimeSeconds, totalChunks);
          const firstOfChunk = previousChunk !== chunk;
          const speakersHere = chunkSpeakers.get(chunk) ?? [];
          return (
            <React.Fragment key={segment.id ?? idx}>
              {firstOfChunk && emptyChunks(previousChunk + 1, chunk)}
              {firstOfChunk && (multiChunk || speakersHere.length >= 2) && divider(chunk)}
              <TranscriptRow
                segment={segment}
                index={idx}
                onUpdate={onUpdateSegment}
                onPlay={canPlay ? playFrom : undefined}
                isActive={idx === activeIndex}
                isFound={segment.id === foundId}
                speakerClass={SPEAKER_COLORS[colors.get(segment.speaker) ?? 0].text}
                onDelete={onDeleteSegment}
              />
            </React.Fragment>
          );
        })}

        {transcripts.length > 0 && emptyChunks(lastChunk + 1, totalChunks ?? 0)}

        {transcripts.length === 0 && !isBusy && (
          <p className="py-8 text-center text-sm text-slate-500">逐字稿是空的。按上方的「復原」可以找回刪掉的句子。</p>
        )}

        {isBusy && (
           <div className="flex justify-center py-8">
             <Loader2 className="w-8 h-8 text-indigo-400 animate-spin" />
           </div>
        )}
      </div>
    </div>
  );
};

export default TranscriptPanel;
