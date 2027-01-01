import { useState, useRef, useMemo, useCallback, useEffect } from 'react';
import { decodeAudio, getChunkCount, pcmChunkToWav, chunkWindow, formatTime, TRANSCRIBE_SAMPLE_RATE } from '../utils/audioUtils';
import { ChunkEdges, chunkEdges, keepOwnedSegments, removeBoundaryDuplicates, stitchBoundary } from '../utils/chunkBoundary';
import { transcribeChunk, getPreferredModel, getActiveModel, requestLog, RequestLogEntry, cleanSpeakerHints, modelLabel, quotaSubstitute, resetExhaustedModels, allModelsExhausted } from '../services/geminiService';
import { AppStatus, TranscriptSegment, ProcessingStats, SpeakerHint } from '../types';
import { alignSpeakers, applyAlignment } from '../utils/speakerAlign';
import { TextChange, applyTextChanges, replaceAllChanges, revertTextChanges } from '../utils/findReplace';
import { planReplacement, replaceSegments } from '../utils/replaceChunk';
import { newTranscriptId, SavedTranscript } from '../utils/transcriptStore';
import { SpeakerChange, swapSpeakersInChunk, applySpeakerChanges, revertSpeakerChanges } from '../utils/speakerSwap';
import { saveProgress, loadProgress, clearProgress, updateProgressTranscripts, claimProgress } from '../utils/progressStorage';
import { parseGeminiError, parseAudioError, quotaAdvice, ErrorType, AppError } from '../utils/errorHandling';
import { acquireRunLock } from '../utils/runLock';
import { estimateRemainingMs, saveSpeedHistory } from '../utils/speedHistory';
import { CHUNK_DURATION, CHUNK_OVERLAP, MAX_CONCURRENCY } from '../constants';

export type TranscribeMode = 'start' | 'retryFailed' | 'restart';

/** 可以復原的編輯：只記下改了什麼，復原時只把那部分改回來，不影響之後的其他修改 */
export type UndoEntry =
  | { kind: 'delete'; segment: TranscriptSegment; label: string }
  | { kind: 'speakers'; changes: SpeakerChange[]; label: string }
  | { kind: 'text'; changes: TextChange[]; label: string }
  | { kind: 'redo'; removed: TranscriptSegment[]; added: TranscriptSegment[]; /** 原本還沒轉好的是第幾段 */ wasMissing?: number; label: string };

/** 單獨重轉某一段的進度；失敗時留著說明原因 */
export interface RedoState { chunk: number; message: string; failed?: boolean }

const MAX_UNDO = 20;
const preview = (text: string) => (text.length > 12 ? `${text.slice(0, 12)}…` : text);
export interface PerfReport { summary: string; details: string }

// 每一段逐字稿的穩定 id，讓列表在插入新段落、重新排序時不會把輸入框對錯段落。
// id 會跟著進度保存，加上每次載入頁面不同的前綴，續傳時新舊段落的 id 才不會重複
const segmentIdPrefix = Math.random().toString(36).slice(2, 8);
let nextSegmentId = 0;
const withId = (segment: TranscriptSegment): TranscriptSegment =>
  segment.id ? segment : { ...segment, id: `seg-${segmentIdPrefix}-${nextSegmentId++}` };

/** 哪幾段換了模型：依原本的模型、原因、改用的模型分組，各寫一行 */
const switchNotes = (entries: RequestLogEntry[]): string[] => {
  const groups = new Map<string, number[]>();
  for (const { switchedFrom, model, chunk } of entries) {
    if (!switchedFrom) continue;
    const why = {
      blocked: `段被 ${switchedFrom.model} 擋下`,
      busy: `段遇到 ${switchedFrom.model} 忙碌`,
      quota: `段因為 ${switchedFrom.model} 今天的額度用完`,
    }[switchedFrom.reason];
    const key = `${why}，自動改用 ${model} 轉錄`;
    groups.set(key, [...(groups.get(key) ?? []), chunk]);
  }
  return [...groups].map(([text, chunks]) => `有 ${chunks.length} ${text}（第 ${chunks.sort((a, b) => a - b).join('、')} 段）`);
};

// 轉錄結束後的摘要；詳細數據用來判斷時間花在解碼、等待 API，還是重試
const buildPerfReport = (totalMs: number, decodeMs: number, minConcurrency: number, chunkCount: number): PerfReport => {
  const ok = requestLog.filter(r => r.ok);
  const failed = requestLog.filter(r => !r.ok);
  const rateLimited = failed.filter(r => /429|quota|rate|RESOURCE_EXHAUSTED/i.test(r.error || ''));
  const secs = (ms: number) => (ms / 1000).toFixed(1);
  const times = ok.map(r => r.ms);
  const avg = times.length ? times.reduce((a, b) => a + b, 0) / times.length : 0;
  console.table(requestLog);
  const summary = `這次轉錄了 ${chunkCount} 段（每段 ${CHUNK_DURATION / 60} 分鐘），共花 ${secs(totalMs)} 秒`;
  const details = [
    getActiveModel() === getPreferredModel()
      ? `模型：${getActiveModel()}`
      : `模型：${getActiveModel()}（您選的 ${getPreferredModel()} 已無法使用，自動改用）`,
    `總耗時 ${secs(totalMs)} 秒（讀取音檔 ${secs(decodeMs)} 秒）`,
    `API 請求 ${requestLog.length} 次：成功 ${ok.length}、失敗 ${failed.length}（其中請求次數過多 ${rateLimited.length} 次）`,
    times.length ? `單段請求耗時：平均 ${secs(avg)} 秒，最短 ${secs(Math.min(...times))} 秒，最長 ${secs(Math.max(...times))} 秒` : '',
    ok.length ? `每段 ${CHUNK_DURATION / 60} 分鐘、上傳約 ${ok[0].uploadMB} MB` : '',
    ...switchNotes(ok),
    ok.some(r => r.outputTokens !== undefined)
      ? `每段平均輸出 ${Math.round(ok.reduce((a, r) => a + (r.outputTokens || 0), 0) / ok.length)} tokens、思考 ${Math.round(ok.reduce((a, r) => a + (r.thinkingTokens || 0), 0) / ok.length)} tokens`
      : '',
    minConcurrency < MAX_CONCURRENCY
      ? `同時數：從 ${MAX_CONCURRENCY} 自動降到 ${minConcurrency}（遇到請求次數限制或 Gemini 忙碌）`
      : `同時數：${MAX_CONCURRENCY}`,
    failed.length ? `第一個失敗原因：${failed[0].error}` : '',
  ].filter(Boolean).join('\n');
  return { summary, details };
};

// 發生一次，後面每一段也都會失敗的錯誤
const FATAL_ERRORS = [ErrorType.INVALID_API_KEY, ErrorType.ACCESS_DENIED, ErrorType.MODEL_UNAVAILABLE, ErrorType.QUOTA_EXCEEDED];

/** 整輪暫停時的說明：發生什麼事、下一步怎麼做 */
const fatalMessage = (error: AppError, resumeLabel: '繼續轉錄' | '開始轉錄'): string => {
  switch (error.type) {
    case ErrorType.INVALID_API_KEY:
      return `${error.userMessage}。請按右上角的「API Key」重新輸入，再按「${resumeLabel}」。`;
    case ErrorType.MODEL_UNAVAILABLE:
      return `${error.userMessage}，網站需要更新才能繼續使用。請按頁面最下方的「回報問題」通知我們。`;
    case ErrorType.QUOTA_EXCEEDED:
      return `${error.userMessage}。${quotaAdvice(error.message, resumeLabel, allModelsExhausted())}`;
    case ErrorType.NETWORK_ERROR:
      return `網路連線中斷。恢復連線後按「${resumeLabel}」。`;
    default:
      return `${error.userMessage}。`;
  }
};

const redoErrorMessage = (error: unknown): string => {
  const appError = error instanceof AppError ? error : parseGeminiError(error);
  const advice = appError.type === ErrorType.QUOTA_EXCEEDED ? quotaAdvice(appError.message, '重轉這段', allModelsExhausted()) : '';
  return `重轉失敗，保留原本的內容。${appError.userMessage}。${advice}`;
};

/**
 * 轉錄流程與它的狀態：讀取音檔、分段並行送出、重試、續傳、停止，以及逐字稿的編輯。
 */
export const useTranscription = (
  file: File | null, apiKey: string, speakerHints: SpeakerHint[] = [],
  { terms = [], switchOnQuota = true }: { terms?: string[]; switchOnQuota?: boolean } = {},
) => {
  const [status, setStatus] = useState<AppStatus>(AppStatus.IDLE);
  const [stats, setStats] = useState<ProcessingStats>({ totalChunks: 0, processedChunks: 0, currentAction: '' });
  const [transcripts, setTranscripts] = useState<TranscriptSegment[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // 這份逐字稿轉錄時分成幾段；不知道時（舊版保存的逐字稿）是 undefined
  const [totalChunks, setTotalChunks] = useState<number>();
  // 已經轉好的段落；不知道時（舊版保存的逐字稿）是 undefined
  const [doneChunks, setDoneChunks] = useState<number[]>();
  // 這份逐字稿是用哪個模型轉的
  const [usedModel, setUsedModel] = useState<string>();
  const [perfReport, setPerfReport] = useState<PerfReport | null>(null);
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  // 這份逐字稿的編號：每次重新轉錄都是新的一份，續傳、重試則是同一份
  const [transcriptId, setTranscriptId] = useState<string | null>(null);
  const [redo, setRedo] = useState<RedoState | null>(null);
  const redoControllerRef = useRef<AbortController | null>(null);
  // 讓穩定的 callback（useCallback）也能讀到最新的逐字稿
  const transcriptsRef = useRef(transcripts);
  transcriptsRef.current = transcripts;
  const doneRef = useRef(doneChunks);
  doneRef.current = doneChunks;

  // 每一輪轉錄各用一個 AbortController：停止後馬上重新開始，上一輪還沒結束的工作也不會混進新的一輪
  const abortControllerRef = useRef<AbortController | null>(null);
  // 正在確認有沒有別的分頁在轉錄同一個檔案
  const startingRef = useRef(false);
  const fileRef = useRef(file);
  fileRef.current = file;
  // 目前這份逐字稿開始轉錄時用的講者名單；重試失敗段落時沿用，名字才不會前後不一
  const transcriptHintsRef = useRef<SpeakerHint[]>([]);
  // 各段開頭與結尾的原始結果，等相鄰的段落轉好（可能是續傳、重試時）再接合
  const edgesRef = useRef<Record<number, ChunkEdges>>({});
  // 轉錄完成後設為 true，避免延後執行的 state 更新又把進度寫回 localStorage
  const progressClosedRef = useRef<boolean>(false);

  const isBusy = status === AppStatus.PROCESSING || status === AppStatus.PREPARING;
  const failedCount = transcripts.filter(t => t.failedChunk !== undefined).length;

  // 停止、暫停或有段落失敗後仍可編輯：修改也要存進這個檔案的進度，續傳才不會蓋掉。
  // IDLE（剛選檔、找回的逐字稿）與 PREPARING 時畫面上的內容不是這份進度的，不能寫
  const ownsProgress = status !== AppStatus.IDLE && status !== AppStatus.PREPARING;
  useEffect(() => {
    if (!file || !ownsProgress) return;
    const timer = setTimeout(() => updateProgressTranscripts(file.name, file.size, transcripts), 500);
    return () => clearTimeout(timer);
  }, [file, ownsProgress, transcripts]);

  const cancelRedo = () => {
    redoControllerRef.current?.abort();
    redoControllerRef.current = null;
    setRedo(null);
  };
  useEffect(() => () => redoControllerRef.current?.abort(), []);

  /** 換檔時回到初始狀態 */
  const reset = () => {
    cancelRedo();
    setTranscriptId(null);
    setStatus(AppStatus.IDLE);
    setTranscripts([]);
    setTotalChunks(undefined);
    setDoneChunks(undefined);
    setUsedModel(undefined);
    setUndoStack([]);
    setErrorMsg(null);
    setPerfReport(null);
  };

  const stop = () => {
    abortControllerRef.current?.abort();
    setStatus(AppStatus.STOPPED);
    // 說明要依實際狀況：還沒完成任何段落時沒有東西可以接著做，按鈕也還是「開始轉錄」
    const progress = file && loadProgress(file.name, file.size);
    const note = progress && progress.completedChunks.length > 0
      ? '已完成的段落都已保存，按「繼續轉錄」可以從中斷處接著做。'
      : progress
        ? '按「繼續轉錄」可以從中斷處接著做。'
        : '還沒有完成任何段落，按「開始轉錄」可以重新開始。';
    setStats(prev => ({ ...prev, currentAction: '已停止', note }));
  };

  // 依出現順序列出講者與段數（不含轉錄失敗的佔位段落）
  const speakers = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of transcripts) {
      if (t.failedChunk === undefined) counts.set(t.speaker, (counts.get(t.speaker) ?? 0) + 1);
    }
    return [...counts].map(([name, count]) => ({ name, count }));
  }, [transcripts]);

  const pushUndo = (entry: UndoEntry) => setUndoStack(stack => [...stack.slice(-(MAX_UNDO - 1)), entry]);

  const renameSpeaker = (from: string, to: string) => {
    const changes = transcripts.filter(t => t.speaker === from && t.failedChunk === undefined).map(t => ({ id: t.id!, from, to }));
    if (changes.length === 0) return;
    setTranscripts(prev => applySpeakerChanges(prev, changes));
    pushUndo({ kind: 'speakers', changes, label: `已將「${from}」改名為「${to}」（${changes.length} 句）` });
  };

  /** 把第 chunk 段（每 5 分鐘一段；toEnd：從這段到結尾）裡的兩位講者互換：分段辨識偶爾會把兩人對調 */
  const swapSpeakers = (chunk: number, a: string, b: string, toEnd = false) => {
    const changes = swapSpeakersInChunk(transcripts, chunk, a, b, totalChunks, toEnd);
    if (changes.length === 0) return;
    setTranscripts(prev => applySpeakerChanges(prev, changes));
    pushUndo({ kind: 'speakers', changes, label: `已對調 ${formatTime(chunk * CHUNK_DURATION)} ${toEnd ? '起到結尾' : '起這段'}的「${a}」和「${b}」（${changes.length} 句）` });
  };

  /** 逐字稿內容全部取代 */
  const replaceText = (query: string, replacement: string) => {
    const changes = replaceAllChanges(transcripts, query, replacement);
    if (changes.length === 0) return;
    setTranscripts(prev => applyTextChanges(prev, changes));
    pushUndo({
      kind: 'text', changes,
      label: replacement ? `已將「${preview(query)}」取代為「${preview(replacement)}」（${changes.length} 句）` : `已刪掉「${preview(query)}」（${changes.length} 句）`,
    });
  };

  // 穩定的函式，逐字稿每一段（memo）不會因此重繪
  const deleteSegment = useCallback((index: number) => {
    const segment = transcriptsRef.current[index];
    if (!segment) return;
    setTranscripts(prev => prev.filter(t => t !== segment));
    setUndoStack(stack => [...stack.slice(-(MAX_UNDO - 1)), { kind: 'delete', segment, label: `已刪除「${preview(segment.text)}」` }]);
  }, []);

  /** 打開自動保存的逐字稿 */
  const restore = (saved: SavedTranscript) => {
    cancelRedo();
    setTranscriptId(saved.id);
    setTotalChunks(saved.totalChunks);
    setDoneChunks(saved.doneChunks);
    setUsedModel(saved.model);
    transcriptHintsRef.current = saved.hints ?? [];
    edgesRef.current = saved.edges ?? {};
    setTranscripts(saved.transcripts.map(withId));
    setStatus(AppStatus.IDLE);
    setErrorMsg(null);
    setPerfReport(null);
    setUndoStack([]);
  };

  /** 復原最近一次刪除或改名；之後做的其他修改保留 */
  const undo = () => {
    const entry = undoStack[undoStack.length - 1];
    if (!entry) return;
    setUndoStack(stack => stack.slice(0, -1));
    if (entry.kind === 'delete') {
      setTranscripts(prev => [...prev, entry.segment].sort((a, b) => a.startTimeSeconds - b.startTimeSeconds));
    } else if (entry.kind === 'redo') {
      setTranscripts(prev => replaceSegments(prev, entry.added, entry.removed));
      if (entry.wasMissing !== undefined) setDoneChunks(done => done?.filter(i => i !== entry.wasMissing));
    } else if (entry.kind === 'text') {
      setTranscripts(prev => revertTextChanges(prev, entry.changes));
    } else {
      setTranscripts(prev => revertSpeakerChanges(prev, entry.changes));
    }
  };

  // 用 useCallback 保持同一個函式，逐字稿每一段（memo）才不會在打字時全部重繪
  const updateSegment = useCallback((index: number, field: keyof TranscriptSegment, value: string | number) => {
    setTranscripts(prev => {
      const newTranscripts = [...prev];
      newTranscripts[index] = { ...newTranscripts[index], [field]: value, ...(field === 'startTimeSeconds' && { timeEdited: true }) };
      // 改了時間就依時間重新排序，畫面順序和匯出一致
      return field === 'startTimeSeconds'
        ? newTranscripts.sort((a, b) => a.startTimeSeconds - b.startTimeSeconds)
        : newTranscripts;
    });
  }, []);

  // start：開始（有未完成進度就從中斷處繼續）；retryFailed：只重送失敗的段落，沿用畫面上（可能已編輯過）的逐字稿；
  // restart：捨棄目前結果與進度，整個重新轉錄
  const start = async (mode: TranscribeMode = 'start') => {
    if (!file || !apiKey || startingRef.current) return;
    startingRef.current = true;
    const release = await acquireRunLock(file.name, file.size);
    startingRef.current = false;
    if (!release) {
      window.alert('這個檔案正在另一個分頁轉錄。請到那個分頁查看進度，或先在那邊停止，再回到這裡繼續。');
      return;
    }
    // 等待期間換了檔案，就不轉舊的
    if (fileRef.current !== file) return release();
    try {
      await run(mode, file, release);
    } finally {
      release();
    }
  };

  const run = async (mode: TranscribeMode, file: File, release: () => void) => {
    cancelRedo();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const { signal } = controller;
    // 一按停止就讓出，不等進行中的請求收尾
    signal.addEventListener('abort', release, { once: true });
    // API Key 無效或配額用盡時整輪暫停，記下原因
    const fatal: { error: AppError | null } = { error: null };
    // 新的轉錄用現在填的講者；續傳、重試沿用這份逐字稿當初的名單（下面決定）
    let hints = mode === 'retryFailed' ? transcriptHintsRef.current : cleanSpeakerHints(speakerHints);
    progressClosedRef.current = false;
    requestLog.length = 0;
    resetExhaustedModels();
    setPerfReport(null);
    const runStartedAt = performance.now();
    let decodeMs = 0;
    let minConcurrency = MAX_CONCURRENCY;
    setStatus(AppStatus.PREPARING);
    setErrorMsg(null);
    setUndoStack([]);

    const retryChunks = mode === 'retryFailed'
      ? new Set(transcriptsRef.current.flatMap(t => t.failedChunk !== undefined ? [t.failedChunk] : []))
      : null;
    if (mode === 'restart') clearProgress(file.name, file.size);

    // 剛改的內容可能還沒寫進進度（延遲寫入），續傳前先寫好
    if (mode === 'start' && ownsProgress) updateProgressTranscripts(file.name, file.size, transcriptsRef.current);
    // 打開保存的逐字稿、還沒轉完（當時的進度已過期）：用畫面上的內容當進度，接著轉剩下的
    if (mode === 'start' && status === AppStatus.IDLE && transcriptsRef.current.length > 0 && doneChunks && totalChunks) {
      saveProgress(file.name, file.size, transcriptsRef.current, doneChunks, totalChunks, transcriptHintsRef.current, edgesRef.current, transcriptId ?? undefined);
    }
    // 檢查是否有保存的進度
    const savedProgress = mode === 'start' ? loadProgress(file.name, file.size) : null;
    let id = (retryChunks ? transcriptId : savedProgress?.transcriptId) ?? newTranscriptId();
    setTranscriptId(id);
    setUsedModel(previous => (retryChunks || savedProgress) && previous ? previous : getActiveModel());
    if (!retryChunks) setDoneChunks(savedProgress?.completedChunks ?? []);
    if (retryChunks) {
      setTranscripts(prev => prev.filter(t => t.failedChunk === undefined));
    } else if (savedProgress) {
      claimProgress(file.name, file.size);
      setTotalChunks(savedProgress.totalChunks);
      // 失敗片段的佔位段落拿掉，這些片段會重送
      setTranscripts(savedProgress.transcripts.filter(t => t.failedChunk === undefined).map(withId));
    } else {
      setTranscripts([]);
    }

    try {
      // 1. Decode
      setStats({ totalChunks: 0, processedChunks: 0, currentAction: '正在讀取音檔…' });
      const decodeStartedAt = performance.now();
      let decodePercent = -1;
      const pcm = await decodeAudio(file, {
        signal,
        onProgress: fraction => {
          const percent = Math.floor(fraction * 100);
          if (percent === decodePercent || signal.aborted) return;
          decodePercent = percent;
          setStats({ totalChunks: 0, processedChunks: 0, currentAction: `正在讀取音檔 ${percent}%…` });
        }
      });
      decodeMs = performance.now() - decodeStartedAt;

      if (signal.aborted) return;

      // 2. Plan chunks (each chunk is wrapped as WAV only when it is sent)
      const totalChunks = getChunkCount(pcm, CHUNK_DURATION);
      setTotalChunks(totalChunks);
      const resuming = !!savedProgress && savedProgress.totalChunks === totalChunks;
      // 段數對不上（同名同大小、內容卻不同的檔案）：舊進度不能用，從頭開始
      if (savedProgress && !resuming) {
        clearProgress(file.name, file.size);
        id = newTranscriptId();
        setTranscriptId(id);
      }
      if (resuming) hints = savedProgress!.speakers ?? [];
      transcriptHintsRef.current = hints;
      if (!retryChunks) edgesRef.current = resuming ? { ...savedProgress!.edges } : {};
      const allChunks = Array.from({ length: totalChunks }, (_, i) => i);
      const completed = new Set<number>(
        retryChunks ? allChunks.filter(i => !retryChunks.has(i))
          : resuming ? savedProgress!.completedChunks
          : []
      );
      setDoneChunks([...completed]);
      // 失敗的片段不算完成，續傳或「重試失敗片段」時會再送一次
      const failed = new Set<number>();
      if (!resuming && !retryChunks) setTranscripts([]);
      const queue = allChunks.filter(i => !completed.has(i));
      const chunksThisRun = queue.length;
      let inFlight = 0;
      // 這一輪已處理完的段數與開始時間，用來估算還要多久
      let doneThisRun = 0;
      // 這一輪之前就有的段落（續傳、重試時）加上這一輪新轉出的；全部都是 0 代表整份沒有轉出任何文字
      let producedSegments = retryChunks
        ? transcriptsRef.current.filter(t => t.failedChunk === undefined).length
        : resuming ? savedProgress!.transcripts.filter(t => t.failedChunk === undefined).length : 0;
      const processingStartedAt = performance.now();
      const startedAt = new Map<number, number>();
      const finishedMs: number[] = [];

      const remainingNote = () => {
        if (doneThisRun === 0 || doneThisRun >= chunksThisRun) return undefined;
        const now = performance.now();
        const seconds = estimateRemainingMs(now - processingStartedAt, finishedMs, [...startedAt.values()].map(at => now - at), chunksThisRun) / 1000;
        return `預估還要${seconds < 60 ? '不到 1 分鐘' : `約 ${Math.round(seconds / 60)} 分鐘`}`;
      };

      // 正在等候重試的段落與原因；等待可能長達一分鐘，不說明會以為當掉
      const waiting = new Map<number, 'busy' | 'quota' | 'other'>();
      const waitNote = () => {
        const reasons = [...waiting.values()];
        if (reasons.includes('quota')) return '已達到 Gemini 每分鐘的次數上限，等一下會自動繼續…';
        if (reasons.includes('busy')) return 'Gemini 目前很忙，等一下會自動重試…';
        return undefined;
      };

      const quotaNote = () => {
        const substitute = switchOnQuota ? quotaSubstitute() : null;
        return substitute && `${modelLabel(substitute.from)} 今天的額度用完了，其餘段落改用 ${modelLabel(substitute.to)} 轉錄。`;
      };

      const updateStats = () => {
        if (signal.aborted) return;
        setStats({
          totalChunks,
          processedChunks: completed.size + failed.size,
          currentAction: `轉錄中：已完成 ${completed.size} / ${totalChunks} 段（同時處理 ${inFlight} 段）`,
          note: waitNote() ?? ([quotaNote(), remainingNote()].filter(Boolean).join('') || undefined),
        });
      };

      setStats({ totalChunks, processedChunks: completed.size, currentAction: '準備開始轉錄…' });
      setStatus(AppStatus.PROCESSING);

      // 3. Process chunks with a small worker pool
      const addSegments = (segments: TranscriptSegment[], chunkIndex: number, chunkEdge?: ChunkEdges) => {
        const previousEdges = edgesRef.current;
        if (chunkEdge) edgesRef.current = { ...previousEdges, [chunkIndex]: chunkEdge };
        const edges = edgesRef.current;
        // 沒有名單時各段分開編號，用重疊的句子對齊；有名單時名字本來就一致
        const [before, after] = hints.length === 0 && chunkEdge ? [alignSpeakers(previousEdges), alignSpeakers(edges)] : [null, null];
        const added = segments.map(withId);
        const chunkFailed = segments.some(seg => seg.failedChunk !== undefined);
        (chunkFailed ? failed : completed).add(chunkIndex);
        doneThisRun++;
        finishedMs.push(performance.now() - (startedAt.get(chunkIndex) ?? processingStartedAt));
        startedAt.delete(chunkIndex);
        producedSegments += segments.filter(seg => seg.failedChunk === undefined).length;
        const completedList = [...completed];
        setDoneChunks(completedList);
        setTranscripts(prev => {
          // 片段完成順序不固定，依時間排序後再顯示（sort 為穩定排序，同段內順序不變）；
          // 以 prev 為基礎，保留使用者在轉錄途中做的編輯
          let next = [...prev, ...added];
          // 和已轉好的相鄰段落用文字接合；切點附近沒有相同句子的，維持照時間取捨、只留一次
          for (const right of [chunkIndex, chunkIndex + 1]) {
            if (edges[right - 1] && edges[right]) next = stitchBoundary(next, edges[right - 1], edges[right], right * CHUNK_DURATION);
          }
          if (before && after) next = applyAlignment(prev, next, before, after);
          const sorted = next.sort((a, b) => a.startTimeSeconds - b.startTimeSeconds);
          const updated = removeBoundaryDuplicates(sorted, CHUNK_DURATION, totalChunks);
          if (!progressClosedRef.current) {
            saveProgress(file.name, file.size, updated, completedList, totalChunks, hints, edges, id);
          }
          return updated;
        });
        updateStats();
      };

      // 目前允許的同時數：遇到 429 減半（同一波被拒只算一次），之後每連續成功 4 段加回 1
      let concurrencyLimit = MAX_CONCURRENCY;
      let lastCutAt = 0;
      let successesSinceCut = 0;
      const onRateLimited = () => {
        successesSinceCut = 0;
        if (Date.now() - lastCutAt < 5000) return;
        lastCutAt = Date.now();
        concurrencyLimit = Math.max(1, Math.floor(concurrencyLimit / 2));
        minConcurrency = Math.min(minConcurrency, concurrencyLimit);
      };
      const onChunkSucceeded = () => {
        if (concurrencyLimit >= MAX_CONCURRENCY) return;
        successesSinceCut++;
        if (successesSinceCut >= 4) {
          successesSinceCut = 0;
          concurrencyLimit++;
        }
      };

      const worker = async () => {
        while (!signal.aborted) {
          // 同時數被調低時，多出來的 worker 先等其他片段完成
          while (inFlight >= concurrencyLimit && !signal.aborted) {
            await new Promise(resolve => setTimeout(resolve, 300));
          }
          // 遇到 API Key 無效、額度用完這類整輪都會失敗的錯誤：不再送新的段落。
          // 已經送出的請求讓它們跑完，成功的結果照樣保留（中途取消反而白白用掉額度）
          if (signal.aborted || fatal.error) return;
          const i = queue.shift();
          if (i === undefined) return;

          inFlight++;
          startedAt.set(i, performance.now());
          updateStats();
          const startTimeOffset = i * CHUNK_DURATION;

          try {
            // 前後各多帶 CHUNK_OVERLAP 秒；模型標的時間從送出的音訊開頭算起
            const range = chunkWindow(pcm.length / TRANSCRIBE_SAMPLE_RATE, i, CHUNK_DURATION, CHUNK_OVERLAP);
            const chunkBlob = pcmChunkToWav(pcm, i, CHUNK_DURATION, CHUNK_OVERLAP);
            const newSegments = await transcribeChunk(chunkBlob, apiKey, i, range.audioStart, {
              maxRetries: 3, onRateLimited, signal, speakers: hints, terms, switchOnQuota, ownStart: range.ownStart,
              onWait: reason => {
                if (reason) waiting.set(i, reason);
                else waiting.delete(i);
                updateStats();
              },
            });
            // 已停止：結果不寫入，這段之後續傳會再送
            if (signal.aborted) return;
            onChunkSucceeded();
            // 重疊部分的句子先照時間歸前後段負責，兩段都轉好後再用文字接合
            const raw = newSegments.map(s => withId(hints.length > 0 ? s : { ...s, chunk: i, raw: s.speaker }));
            const owned = keepOwnedSegments(raw, range.ownStart, range.ownEnd, range.audioEnd);
            addSegments(owned, i, chunkEdges(raw, owned, range.ownStart, range.ownEnd));
          } catch (err) {
            if (signal.aborted) return;
            console.error(err);
            const appError = parseGeminiError(err);

            // API Key 無效、額度用完、斷網等：後面的片段也只會失敗，整輪暫停，不要一段一段標成失敗
            if (FATAL_ERRORS.includes(appError.type) || (appError.type === ErrorType.NETWORK_ERROR && !navigator.onLine)) {
              fatal.error = appError;
              return;
            }

            // 在逐字稿裡標示這一段失敗
            const chunkEnd = i === totalChunks - 1 ? pcm.length / TRANSCRIBE_SAMPLE_RATE : (i + 1) * CHUNK_DURATION;
            addSegments([{
              speaker: '系統',
              timestamp: 'Error',
              startTimeSeconds: startTimeOffset,
              text: `[第 ${i + 1} 段（${formatTime(startTimeOffset)}–${formatTime(chunkEnd)}）轉錄失敗：${appError.userMessage}。轉錄結束後按上方的「重試失敗的段落」，或下次選回音檔後按「繼續轉錄」，就只會重送失敗的段落。]`,
              failedChunk: i
            }], i);
          } finally {
            inFlight--;
            startedAt.delete(i);
            updateStats();
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENCY, queue.length) }, worker));

      // 已有新的一輪開始，這一輪的結果不再更新畫面
      if (abortControllerRef.current !== controller) return;

      if (fatal.error) {
        // 有保存進度（完成或失敗的段落）時按鈕會是「繼續轉錄」；什麼都還沒做就是「開始轉錄」
        const resumeLabel = completed.size + failed.size > 0 ? '繼續轉錄' : '開始轉錄';
        const saved = completed.size > 0 ? '已完成的段落都已保存，不會重做。' : '';
        setErrorMsg(fatalMessage(fatal.error, resumeLabel) + saved);
        // 暫停後不再顯示「預估還要多久」
        setStats(prev => ({ ...prev, currentAction: '已暫停', note: undefined }));
        setStatus(AppStatus.ERROR);
        return;
      }

      // 使用者按了停止，狀態已由 stop 設定
      if (signal.aborted) return;

      setStatus(AppStatus.COMPLETED);
      // 途中可能自動換過模型：記轉了最多段的那個；只補幾段時不改
      if (chunksThisRun * 2 > totalChunks) {
        const models = requestLog.flatMap(r => (r.ok && r.model ? [r.model] : []));
        const count = (model: string) => models.filter(m => m === model).length;
        if (models.length > 0) setUsedModel(models.reduce((best, m) => (count(m) > count(best) ? m : best)));
      }
      setPerfReport(buildPerfReport(performance.now() - runStartedAt, decodeMs, minConcurrency, chunksThisRun));
      // 速度依模型分開記；被擋下而換了模型的請求，時間包含兩次呼叫，不採計
      const decodeRate = decodeMs / 1000 / (pcm.length / TRANSCRIBE_SAMPLE_RATE);
      const okByModel = new Map<string, number[]>();
      for (const r of requestLog) {
        if (!r.ok || !r.model || r.switchedFrom) continue;
        okByModel.set(r.model, [...(okByModel.get(r.model) ?? []), r.ms]);
      }
      for (const [usedModel, times] of okByModel) {
        saveSpeedHistory(usedModel, {
          secondsPerChunk: times.reduce((sum, ms) => sum + ms, 0) / times.length / 1000,
          decodeSecondsPerAudioSecond: decodeRate,
        });
      }
      if (failed.size > 0) {
        // 保留進度，重新整理頁面後也能只重送失敗的片段
        setStats(prev => ({ ...prev, currentAction: `完成，但有 ${failed.size} 段轉錄失敗` }));
      } else if (producedSegments === 0) {
        // 轉錄成功但整份都沒有文字：說明可能的原因，不要讓使用者看到「完成！」卻什麼都沒有
        setStats(prev => ({
          ...prev,
          currentAction: '完成，但沒有轉出任何文字',
          note: '這份錄音可能沒有說話聲、音量太小，或只有音樂與雜音。可以改選其他轉錄模型後按「重新轉錄」再試一次。',
        }));
        progressClosedRef.current = true;
        clearProgress(file.name, file.size);
      } else {
        setStats(prev => ({ ...prev, currentAction: '完成！' }));
        // 全部完成，清除保存的進度
        progressClosedRef.current = true;
        clearProgress(file.name, file.size);
      }

    } catch (err) {
      if (signal.aborted) return;
      console.error("Processing error:", err);
      const appError = err instanceof AppError ? err : parseAudioError(err);
      setErrorMsg(appError.userMessage);
      // 標題不能停在「正在讀取音檔…」
      setStats(prev => ({ ...prev, currentAction: appError.type === ErrorType.AUDIO_DECODE_ERROR ? '無法讀取音檔' : '已暫停', note: undefined }));
      setStatus(AppStatus.ERROR);
    }
  };

  /**
   * 只重轉第 chunk 段，可以換模型。成功才換掉原本的內容，失敗或取消都不動；其他段落的修改保留。
   * 只在整份都轉完之後使用，所以不用管續傳的進度。
   */
  const redoChunk = async (chunk: number, model: string) => {
    if (!file || !apiKey || isBusy || startingRef.current || totalChunks === undefined || (redo && !redo.failed)) return;
    const controller = new AbortController();
    redoControllerRef.current = controller;
    const { signal } = controller;
    const show = (message: string, failed = false) => { if (!signal.aborted) setRedo({ chunk, message, failed }); };
    requestLog.length = 0;
    resetExhaustedModels();
    show('正在讀取音檔…');
    try {
      let percent = -1;
      const pcm = await decodeAudio(file, {
        signal,
        onProgress: fraction => {
          const next = Math.floor(fraction * 100);
          if (next !== percent) show(`正在讀取音檔 ${percent = next}%…`);
        },
      }).catch(error => { throw signal.aborted || error instanceof AppError ? error : parseAudioError(error); });
      if (signal.aborted) return;
      if (getChunkCount(pcm, CHUNK_DURATION) !== totalChunks) return show('重轉失敗，保留原本的內容。這個音檔的長度和逐字稿對不起來，請確認選的是同一個檔案。', true);

      const working = `正在用 ${modelLabel(model)} 重轉這段…`;
      show(working);
      const hints = transcriptHintsRef.current;
      const range = chunkWindow(pcm.length / TRANSCRIBE_SAMPLE_RATE, chunk, CHUNK_DURATION, CHUNK_OVERLAP);
      const fresh = await transcribeChunk(pcmChunkToWav(pcm, chunk, CHUNK_DURATION, CHUNK_OVERLAP), apiKey, chunk, range.audioStart, {
        maxRetries: 3, signal, model, speakers: hints, terms, switchOnQuota, ownStart: range.ownStart,
        onWait: reason => show(reason === 'quota' ? '已達到 Gemini 每分鐘的次數上限，等一下會自動繼續…'
          : reason === 'busy' ? 'Gemini 目前很忙，等一下會自動重試…' : working),
      });
      if (signal.aborted) return;

      const { removed, added } = planReplacement(transcriptsRef.current, fresh.map(withId), chunk, range, totalChunks, hints.map(h => h.name));
      if (added.length === 0) return show('這次沒有轉出任何文字，保留原本的內容。可以換一個模型再試。', true);
      setTranscripts(prev => replaceSegments(prev, removed, added));
      const used = requestLog.filter(r => r.ok).at(-1)?.model ?? model;
      const wasMissing = doneRef.current && !doneRef.current.includes(chunk) ? chunk : undefined;
      if (wasMissing !== undefined) setDoneChunks(done => done && [...done, chunk]);
      pushUndo({ kind: 'redo', removed, added, wasMissing, label: `已用 ${modelLabel(used)} 重轉 ${formatTime(chunk * CHUNK_DURATION)} 起這段（${removed.length} 句換成 ${added.length} 句）` });
      setRedo(null);
    } catch (error) {
      if (signal.aborted) return;
      console.error('Failed to redo chunk:', error);
      show(redoErrorMessage(error), true);
    }
  };

  return {
    transcriptId, doneChunks, usedModel, hints: transcriptHintsRef.current, redo,
    // 轉完就用不到了
    edges: doneChunks && totalChunks && doneChunks.length < totalChunks ? edgesRef.current : undefined, redoChunk, cancelRedo,
    status, isBusy, stats, transcripts, totalChunks, errorMsg, perfReport, failedCount, speakers,
    lastUndo: undoStack[undoStack.length - 1] ?? null,
    start, stop, reset, restore, updateSegment, renameSpeaker, swapSpeakers, replaceText, deleteSegment, undo,
  };
};
