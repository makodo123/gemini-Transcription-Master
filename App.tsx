import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { getChunkCountForDuration, getAudioDuration, generateSrtContent, isMediaFile } from './utils/audioUtils';
import { AppStatus, TranscriptSegment, SpeakerHint, Summary } from './types';
import ApiKeyModal from './components/ApiKeyModal';
import AppHeader from './components/AppHeader';
import UploadCard from './components/UploadCard';
import StatusCard from './components/StatusCard';
import InstallApp from './components/InstallApp';
import SavedTranscripts from './components/SavedTranscripts';
import SummaryCard from './components/SummaryCard';
import TranscriptPanel from './components/TranscriptPanel';
import { useSummary } from './hooks/useSummary';
import { useTranscriptLibrary } from './hooks/useTranscriptLibrary';
import { useWakeLock } from './hooks/useWakeLock';
import { useTranscription } from './hooks/useTranscription';
import { resetModelSelection, setPreferredModel, validateApiKey } from './services/geminiService';
import { clearProgress, listProgress, ProgressSummary, PROGRESS_KEY_PREFIX } from './utils/progressStorage';
import { findRunning } from './utils/runLock';
import { loadSpeedHistory } from './utils/speedHistory';
import { toPlainText, baseFileName, downloadText, titleFileName } from './utils/transcriptExport';
import { TranscriptInfo } from './utils/transcriptStore';
import { openedByShare, takeSharedFile } from './utils/sharedFile';
import { toSummaryText } from './utils/summaryText';
import { loadSpeakerHints, saveSpeakerHints } from './utils/speakerHints';
import { loadModelChoice, loadQuotaSwitch, saveModelChoice, saveQuotaSwitch } from './utils/modelChoice';
import { loadTerms, parseTerms, saveTerms } from './utils/terms';
import { loadApiKey, saveApiKey, clearApiKey } from './utils/apiKeyStorage';
import { CHUNK_DURATION, MAX_CONCURRENCY } from './constants';

const REPO_URL = 'https://github.com/makodo123/gemini-Transcription-Master';

function App() {
  const [apiKey, setApiKey] = useState(loadApiKey);
  const [isKeyModalOpen, setKeyModalOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  // 選檔後讀到的音檔長度（秒）；讀不到時為 null
  const [fileDuration, setFileDuration] = useState<number | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  // 一次拖進好幾個檔案：說明只用了哪一個
  const [fileNotice, setFileNotice] = useState<string | null>(null);
  // 打開保存的逐字稿後選了名稱或大小不同的檔案：先問是不是同一個錄音
  const [mismatched, setMismatched] = useState<File | null>(null);
  const [includeTimestamps, setIncludeTimestamps] = useState(true);
  // 最後一次下載時的逐字稿；和目前的不同，代表有還沒下載的內容（新結果或修改）
  const [exportedTranscripts, setExportedTranscripts] = useState<TranscriptSegment[] | null>(null);
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  // 上次未完成的轉錄（重新打開頁面時提醒使用者）
  const [pending, setPending] = useState(listProgress);
  // 其中沒有在任何分頁轉錄的；還沒查好之前是空的，避免閃一下又消失
  const [idlePending, setIdlePending] = useState<ProgressSummary[]>([]);
  // 目前逐字稿屬於哪個檔案：選了檔就是那個檔；找回的逐字稿在選檔前沿用保存時的資訊
  const [restoredFrom, setRestoredFrom] = useState<{ fileName: string; fileSize: number } | null>(null);
  // 最新選的檔案；讀長度期間又換檔時，舊檔的結果就不採用
  const selectedFileRef = useRef<File | null>(null);

  // 轉錄前填的講者，記在這台裝置上
  const [speakerHints, setSpeakerHints] = useState<SpeakerHint[]>(() => loadSpeakerHints());
  useEffect(() => saveSpeakerHints(speakerHints), [speakerHints]);
  // 名單是上一場錄音留下來的（重新打開頁面、或換了新檔案）：提醒使用者確認是否還適用
  const hasHintNames = (hints: SpeakerHint[]) => hints.some(h => h.name.trim());
  const [hintsFromBefore, setHintsFromBefore] = useState(() => hasHintNames(speakerHints));
  const changeSpeakerHints = (hints: SpeakerHint[]) => {
    setSpeakerHints(hints);
    setHintsFromBefore(false);
  };

  // 轉錄用的模型，記在這台裝置上；放在 useState 初始值裡先設定，第一次轉錄前就生效
  const [model, setModel] = useState(() => {
    const saved = loadModelChoice();
    setPreferredModel(saved);
    return saved;
  });
  const changeModel = (next: string) => {
    setPreferredModel(next);
    saveModelChoice(next);
    setModel(next);
  };

  const [quotaSwitch, setQuotaSwitch] = useState(loadQuotaSwitch);
  const changeQuotaSwitch = (on: boolean) => {
    saveQuotaSwitch(on);
    setQuotaSwitch(on);
  };

  // 轉錄前填的專有名詞，記在這台裝置上
  const [terms, setTerms] = useState(loadTerms);
  const changeTerms = (text: string) => {
    saveTerms(text);
    setTerms(text);
  };

  const transcription = useTranscription(file, apiKey, speakerHints, { terms: parseTerms(terms), switchOnQuota: quotaSwitch });
  // 原始音檔的網址，讓逐字稿可以點時間播放；換檔時釋放舊的
  const audioUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => { if (audioUrl) URL.revokeObjectURL(audioUrl); }, [audioUrl]);
  const { status, isBusy, transcripts, failedCount } = transcription;
  const isRedoing = !!transcription.redo && !transcription.redo.failed;
  const hasUnexported = transcripts.length > 0 && transcripts !== exportedTranscripts;
  const { summary, ...summaryState } = useSummary(transcripts, apiKey, quotaSwitch);
  // 最後一次下載或複製的摘要；和目前的不同，代表還沒帶走
  const [exportedSummary, setExportedSummary] = useState<Summary | null>(null);
  const unsaved = [hasUnexported && '逐字稿', summary && summary !== exportedSummary && '摘要'].filter(Boolean).join('和');
  const hasUnsaved = unsaved !== '';
  // 從摘要點了哪個時間
  const [jumpTo, setJumpTo] = useState<{ seconds: number } | null>(null);
  /** 換了一份逐字稿：摘要也跟著清掉，或換成一起保存的那一份 */
  const replaceSummary = (next?: Summary) => {
    summaryState.replace(next);
    setExportedSummary(null);
    setJumpTo(null);
  };
  // 逐字稿全部刪掉時還要能按「復原」，面板不能跟著消失
  const showTranscriptPanel = transcripts.length > 0 || !!transcription.lastUndo;
  const sameFile = (a: { fileName: string; fileSize: number } | null, b: { fileName: string; fileSize: number } | null) =>
    !!a && !!b && a.fileName === b.fileName && a.fileSize === b.fileSize;
  const currentFile = file && { fileName: file.name, fileSize: file.size };
  // 目前這份逐字稿和摘要自動保存；每次轉錄各存一份
  const owner = currentFile ?? restoredFrom;
  const library = useTranscriptLibrary(owner && transcription.transcriptId ? {
    ...owner, id: transcription.transcriptId, transcripts, totalChunks: transcription.totalChunks, summary: summary ?? undefined,
    doneChunks: transcription.doneChunks, model: transcription.usedModel, hints: transcription.hints, edges: transcription.edges,
  } : null);
  // 還沒轉完的不列出來，交給續傳的提醒處理（舊版的進度沒有編號，用檔案認）
  const savedItems = library.items.filter(i => !pending.some(p => (p.transcriptId ? p.transcriptId === i.id : sameFile(p, i))));
  // 使用者取過名稱就用它當下載的檔名
  const savedTitle = library.items.find(i => i.id === transcription.transcriptId)?.title;
  const exportName = savedTitle ? titleFileName(savedTitle) : baseFileName(owner?.fileName);
  const pendingForFile = pending.find(p => sameFile(p, currentFile)) ?? null;
  const pendingOthers = idlePending.filter(p => !sameFile(p, currentFile));

  const handleSaveKey = (key: string) => {
    // 換了 API Key，可用的模型可能不同，重新從預設模型開始
    if (key !== apiKey) resetModelSelection();
    setApiKey(key);
    saveApiKey(key);
  };

  const handleClearKey = () => {
    setApiKey('');
    clearApiKey();
  };

  // 檔案沒拖進上傳區就放開時，瀏覽器預設會直接開啟該檔案、離開本頁，先擋掉
  useEffect(() => {
    const preventDefault = (e: DragEvent) => e.preventDefault();
    window.addEventListener('dragover', preventDefault);
    window.addEventListener('drop', preventDefault);
    return () => {
      window.removeEventListener('dragover', preventDefault);
      window.removeEventListener('drop', preventDefault);
    };
  }, []);

  const refreshPending = useCallback(async () => {
    const all = listProgress();
    setPending(all);
    const running = await findRunning(all);
    setIdlePending(all.filter(p => !running.includes(p)));
  }, []);

  // 狀態變化後（轉錄完成會清除進度、停止會留下進度）重新讀取；別的分頁有變動、或切回這個分頁時也是
  useEffect(() => {
    if (isBusy) return;
    refreshPending();
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key.startsWith(PROGRESS_KEY_PREFIX)) refreshPending();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', refreshPending);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', refreshPending);
    };
  }, [isBusy, status, refreshPending]);

  const discardPending = async (target: ProgressSummary) => {
    // 提醒顯示之後，別的分頁可能已經接著轉了
    if ((await findRunning([target])).length > 0) {
      window.alert('這個檔案正在另一個分頁轉錄，不能捨棄它的進度。');
    } else if (window.confirm(`確定要捨棄「${target.fileName}」未完成的轉錄嗎？已完成的段落也會一起刪除。`)) {
      clearProgress(target.fileName, target.fileSize);
      if (target.transcriptId && target.transcriptId !== transcription.transcriptId) library.remove([target.transcriptId]);
    }
    refreshPending();
  };

  // 關閉或重新整理頁面會中斷正在做的事、或弄丟沒存好的內容時才提醒；自動保存成功的隨時找得回來
  const wouldLose = isBusy || isRedoing || summaryState.isLoading || (library.saveFailed && hasUnsaved);
  useEffect(() => {
    if (!wouldLose) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [wouldLose]);

  /** 換掉目前的逐字稿之前，沒有自動保存成功的先確認；存好的隨時可以從「保存的逐字稿」打開 */
  const openSaved = async (id: string) => {
    if (library.saveFailed && !confirmDiscard('打開另一份逐字稿')) return;
    const saved = await library.open(id);
    if (!saved) {
      window.alert('這份逐字稿已經刪除，打不開了。');
      return;
    }
    transcription.restore(saved);
    replaceSummary(saved.summary);
    setRestoredFrom({ fileName: saved.fileName, fileSize: saved.fileSize });
    setExportedTranscripts(null);
    setMismatched(null);
    setFileError(null);
    // 同一個錄音的另一份逐字稿：音檔留著，不用重選
    if (sameFile(currentFile, saved)) return;
    setFile(null);
    selectedFileRef.current = null;
    setFileDuration(null);
  };

  const deleteSaved = (targets: TranscriptInfo[]) => {
    const what = targets.length > 1 ? `保存的 ${targets.length} 份逐字稿` : `「${targets[0].title ?? targets[0].fileName}」`;
    const onScreen = targets.some(t => t.id === transcription.transcriptId);
    if (!window.confirm(`確定要刪除${what}嗎？${onScreen ? '畫面上的逐字稿也會清掉。' : ''}刪除後無法找回。`)) return;
    library.remove(targets.map(t => t.id));
    if (!onScreen) return;
    transcription.reset();
    replaceSummary();
    setRestoredFrom(null);
  };

  const changeKeepDays = (days: number) => {
    const expired = library.expiredBy(days).length;
    if (expired > 0 && !window.confirm(`有 ${expired} 份逐字稿超過 ${days} 天沒有修改，改了之後會馬上刪除，無法找回。確定要改嗎？`)) return;
    library.changeKeepDays(days);
  };

  /** 會清掉目前逐字稿的動作先確認；已下載且沒再修改就不用問 */
  const confirmDiscard = (action: string, extra = '') =>
    !hasUnsaved ||
    window.confirm(`${action}會清除目前的逐字稿${summary ? '和摘要' : ''}${extra}。\n\n${unsaved}還沒下載，您做的修改也會一起消失。確定要繼續嗎？`);

  /** 把音檔接上目前打開的逐字稿 */
  const attachFile = (selected: File) => {
    setMismatched(null);
    setFile(selected);
    setFileDuration(null);
    selectedFileRef.current = selected;
    getAudioDuration(selected).then(duration => {
      if (selectedFileRef.current === selected) setFileDuration(duration);
    });
  };

  const selectFile = (selected: File, count = 1, asNew = false) => {
    setFileNotice(null);
    setMismatched(null);
    // 不是音訊或影片就不換檔，目前的檔案與逐字稿維持原樣
    if (!isMediaFile(selected)) {
      setFileError(`「${selected.name}」不是音訊或影片檔，請選擇 MP3、M4A、WAV 或 MP4 等格式。`);
      return;
    }
    if (selected.size === 0) {
      setFileError(`「${selected.name}」是空的檔案（0 位元組），請確認錄音是否完整儲存。`);
      return;
    }
    setFileError(null);
    if (count > 1) setFileNotice(`一次只能轉錄一個檔案，已選用「${selected.name}」。其他檔案請等這個完成後再選。`);
    // 找回的逐字稿選回同一個音檔：保留逐字稿，只是加上播放器
    // restoredFrom 留著：畫面仍要說明這是找回的逐字稿，下載也沿用原檔名
    if (restoredFrom && restoredFrom.fileName === selected.name && restoredFrom.fileSize === selected.size) {
      attachFile(selected);
      return;
    }
    // 音檔可能只是改過名字；直接當成新錄音的話，逐字稿會突然從畫面上消失
    if (restoredFrom && !file && transcripts.length > 0 && !asNew) {
      setMismatched(selected);
      return;
    }
    if (library.saveFailed && !confirmDiscard('換成新的檔案')) return;
    if (file && hasHintNames(speakerHints)) setHintsFromBefore(true);
    setRestoredFrom(null);
    setFile(selected);
    transcription.reset();
    replaceSummary();
    setFileDuration(null);
    selectedFileRef.current = selected;
    getAudioDuration(selected).then(duration => {
      if (selectedFileRef.current === selected) setFileDuration(duration);
    });
  };

  // 目前的檔案是從別的地方分享過來的：不是使用者在這裡選的，請使用者確認
  const [sharedFile, setSharedFile] = useState<File | null>(null);
  // 從其他 App 分享錄音過來：直接選好，使用者只要按「開始轉錄」
  useEffect(() => {
    if (!openedByShare()) return;
    takeSharedFile().then(shared => {
      if (shared) {
        selectFile(shared);
        setSharedFile(shared);
      }
      else setFileError('沒有收到分享的檔案。請確認是從安裝好的 App 分享，而且手機空間足夠；也可以直接在這裡選擇檔案。');
    });
  }, []);

  useWakeLock(isBusy || isRedoing || summaryState.isLoading);

  // 選檔後的長度、段數與預估時間；預估依這台裝置上次的轉錄速度
  const fileEstimate = useMemo(() => {
    if (fileDuration === null) return null;
    const chunks = getChunkCountForDuration(fileDuration, CHUNK_DURATION);
    const history = loadSpeedHistory(model);
    const seconds = history
      ? fileDuration * history.decodeSecondsPerAudioSecond + Math.ceil(chunks / MAX_CONCURRENCY) * history.secondsPerChunk
      : null;
    return { chunks, seconds };
    // status 變化時重算：轉錄完成後速度紀錄會更新；換模型時也要重算（各模型速度不同）
  }, [fileDuration, status, model]);

  // 開始按鈕：有這個檔案的未完成進度是「繼續轉錄」；已有逐字稿但沒有進度可接（轉錄完成、找回的、
  // 或別的分頁已經接手轉完）是「重新轉錄」，會先確認才清掉
  // 打開的逐字稿還沒轉完（當時的進度已過期）：選回音檔後可以接著轉
  const { doneChunks } = transcription;
  const resumable = status === AppStatus.IDLE && transcripts.length > 0 && !!file && !!doneChunks && !!transcription.totalChunks
    && doneChunks.length < transcription.totalChunks;
  const startLabel = resumable ? '繼續轉錄' : status === AppStatus.COMPLETED || (transcripts.length > 0 && (status === AppStatus.IDLE || !pendingForFile))
    ? '重新轉錄'
    : pendingForFile ? '繼續轉錄' : '開始轉錄';

  const allChunks = fileEstimate?.chunks ?? transcription.totalChunks;
  const quotaCost = (chunks?: number) => (chunks ? `會再用 ${chunks} 次額度（每 5 分鐘 1 次）` : '會再用額度（每 5 分鐘 1 次）');

  const handleStart = () => {
    setHintsFromBefore(false);
    if (startLabel !== '重新轉錄') {
      transcription.start('start');
    } else if (library.saveFailed && hasUnsaved ? confirmDiscard('重新轉錄', `，並${quotaCost(allChunks)}`) : window.confirm(
      `重新轉錄整份錄音${quotaCost(allChunks)}。${transcripts.length > 0 && !library.saveFailed ? '\n\n目前這份會留在「保存的逐字稿」，不會被蓋掉。' : ''}確定要繼續嗎？`
    )) {
      setRestoredFrom(null);
      replaceSummary();
      transcription.start('restart');
    }
  };

  /** 不要續傳，捨棄進度從頭轉錄 */
  const handleStartOver = () => {
    const unfinished = resumable
      ? { processedChunks: doneChunks!.length, totalChunks: transcription.totalChunks!, transcriptId: transcription.transcriptId }
      : pendingForFile;
    if (!unfinished || !window.confirm(
      `確定要從頭開始嗎？已完成的 ${unfinished.processedChunks} / ${unfinished.totalChunks} 段會刪除，整份重新轉錄${quotaCost(unfinished.totalChunks)}。`
    )) return;
    setHintsFromBefore(false);
    setRestoredFrom(null);
    if (unfinished.transcriptId) library.remove([unfinished.transcriptId]);
    replaceSummary();
    transcription.start('restart');
  };

  // 還沒轉錄的段數（轉錄中、停止或暫停時）；失敗的段落另外計算
  const { totalChunks, processedChunks } = transcription.stats;
  const unfinishedCount = status === AppStatus.PROCESSING ? totalChunks - processedChunks
    : doneChunks && transcription.totalChunks ? Math.max(0, transcription.totalChunks - doneChunks.length - failedCount)
    : 0;
  const missing = [
    unfinishedCount > 0 && `${unfinishedCount} 段還沒轉錄`,
    failedCount > 0 && `${failedCount} 段轉錄失敗`,
  ].filter(Boolean).join('、');

  // 下載與複製都略過轉錄失敗的佔位段落
  const exportable = () => transcripts.filter(t => t.failedChunk === undefined);

  // 內容不完整（還沒轉完、有失敗的段落）時先提醒
  const downloadFile = async (extension: string, content: () => string) => {
    if (missing && !window.confirm(`還有 ${missing}，下載的檔案會缺少這些段落。\n\n仍要下載嗎？`)) return;
    // 找回的逐字稿還沒選音檔時，沿用保存時的原檔名
    if (await downloadText(`${exportName}.${extension}`, content())) setExportedTranscripts(transcripts);
  };

  const noticeTimerRef = useRef<number | undefined>(undefined);
  const showCopyNotice = (notice: string) => {
    // 連續按時，前一次的計時器不能提早清掉新的提示
    window.clearTimeout(noticeTimerRef.current);
    setCopyNotice(notice);
    noticeTimerRef.current = window.setTimeout(() => setCopyNotice(null), 2500);
  };

  /** 複製到剪貼簿，回傳有沒有成功 */
  const copyText = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // 不支援 Clipboard API（例如非 HTTPS）時改用舊方法
      const area = document.createElement('textarea');
      area.value = text;
      document.body.appendChild(area);
      area.select();
      const copied = document.execCommand('copy');
      area.remove();
      return copied;
    }
    return true;
  };

  const copyAll = async () => {
    if (!(await copyText(toPlainText(exportable(), includeTimestamps)))) {
      showCopyNotice('無法複製，請改用「下載 TXT」');
      return;
    }
    setExportedTranscripts(transcripts);
    showCopyNotice(missing ? `已複製（缺少：${missing}）` : '已複製');
  };

  const generateSummary = () => {
    if (missing && !window.confirm(`還有 ${missing}，摘要不會包含這些段落。\n\n仍要產生嗎？`)) return;
    summaryState.generate();
  };
  const copySummary = async () => {
    const copied = await copyText(toSummaryText(summary!));
    if (copied) setExportedSummary(summary);
    return copied;
  };
  const downloadSummary = async () => {
    if (await downloadText(`${exportName}-摘要.txt`, toSummaryText(summary!))) setExportedSummary(summary);
  };
  const summaryBlocked = isBusy ? '轉錄完成或停止後才能產生摘要。'
    : !apiKey ? '請先按右上角的「設定 API Key」，才能產生摘要。'
    : exportable().length === 0 ? '逐字稿沒有內容，不能產生摘要。'
    : null;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center py-10 px-4 sm:px-6">
      <ApiKeyModal
        isOpen={isKeyModalOpen}
        onClose={() => setKeyModalOpen(false)}
        onSave={handleSaveKey}
        onClear={handleClearKey}
        currentKey={apiKey}
        validate={validateApiKey}
      />

      <AppHeader apiKey={apiKey} onOpenKeySettings={() => setKeyModalOpen(true)} />

      <main className="w-full max-w-4xl space-y-6">
        {library.saveFailed && transcripts.length > 0 && (
          <p role="alert" className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900">
            瀏覽器的儲存空間不足或不允許保存，這份逐字稿沒有自動保存，請記得下載。
          </p>
        )}
        {!isBusy && (
          <SavedTranscripts
            items={savedItems}
            currentId={transcripts.length > 0 ? transcription.transcriptId : null}
            collapsed={showTranscriptPanel}
            keepDays={library.keepDays}
            onOpen={openSaved}
            onRename={library.rename}
            onDelete={deleteSaved}
            onKeepDaysChange={changeKeepDays}
          />
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <UploadCard
            file={file}
            isShared={!!file && file === sharedFile}
            canCollapse={!!file && (isBusy || transcripts.length > 0)}
            fileDuration={fileDuration}
            fileEstimate={fileEstimate}
            status={status}
            isBusy={isBusy}
            canStart={!!file && !!apiKey}
            startLabel={startLabel}
            failedCount={failedCount}
            pendingForFile={pendingForFile}
            pendingOthers={pendingOthers}
            fileError={fileError}
            fileNotice={fileNotice}
            mismatched={mismatched && { name: mismatched.name, originalName: restoredFrom?.fileName ?? '', sameSize: mismatched.size === restoredFrom?.fileSize }}
            onAttachMismatched={() => attachFile(mismatched!)}
            onUseAsNew={() => selectFile(mismatched!, 1, true)}
            savedForFile={file && status === AppStatus.IDLE && transcripts.length === 0 && !pendingForFile ? savedItems.find(i => sameFile(i, currentFile)) ?? null : null}
            onOpenSaved={openSaved}
            speakerHints={speakerHints}
            onSpeakerHintsChange={changeSpeakerHints}
            speakerHintsFromBefore={hintsFromBefore}
            speakerHintsApplyNextTime={transcripts.length > 0}
            model={model}
            onModelChange={changeModel}
            quotaSwitch={quotaSwitch}
            onQuotaSwitchChange={changeQuotaSwitch}
            terms={terms}
            onTermsChange={changeTerms}
            onSelectFile={selectFile}
            onDiscardPending={discardPending}
            onStart={handleStart}
            onStartOver={handleStartOver}
            onRetryFailed={() => transcription.start('retryFailed')}
            onStop={transcription.stop}
          />
          <StatusCard
            status={status}
            isBusy={isBusy}
            stats={transcription.stats}
            failedCount={failedCount}
            errorMsg={transcription.errorMsg}
            perfReport={transcription.perfReport}
            hasApiKey={!!apiKey}
            hasFile={!!file}
            hasTranscript={transcripts.length > 0}
            restoredFileName={restoredFrom?.fileName ?? null}
            missing={missing}
          />
        </div>

        {/* 轉錄中先不顯示，除非已經有摘要（例如重試失敗的段落時） */}
        {showTranscriptPanel && (!isBusy || summary) && (
          <SummaryCard
            summary={summary}
            isLoading={summaryState.isLoading}
            error={summaryState.error}
            isStale={summaryState.isStale}
            blockedReason={summaryBlocked}
            onGenerate={generateSummary}
            onCancel={summaryState.cancel}
            onShowTime={seconds => setJumpTo({ seconds })}
            onCopy={copySummary}
            onDownload={downloadSummary}
          />
        )}

        {showTranscriptPanel && (
          <TranscriptPanel
            transcripts={transcripts}
            totalChunks={transcription.totalChunks}
            jumpTo={jumpTo}
            doneChunks={isBusy || pendingForFile ? undefined : doneChunks}
            audioUrl={audioUrl}
            isBusy={isBusy}
            speakers={transcription.speakers}
            includeTimestamps={includeTimestamps}
            copyNotice={copyNotice}
            onIncludeTimestampsChange={setIncludeTimestamps}
            onRenameSpeaker={transcription.renameSpeaker}
            onSwapSpeakers={transcription.swapSpeakers}
            // 還有沒轉完或失敗的段落時，用「繼續轉錄」「重試」處理，不在這裡單獨重轉
            onRedoChunk={file && apiKey && !isBusy && !pendingForFile && (transcription.totalChunks ?? 0) > 1 ? transcription.redoChunk : undefined}
            onCancelRedo={transcription.cancelRedo}
            redo={transcription.redo}
            model={model}
            onReplaceAll={transcription.replaceText}
            onUpdateSegment={transcription.updateSegment}
            onDeleteSegment={transcription.deleteSegment}
            undoLabel={transcription.lastUndo?.label ?? null}
            onUndo={transcription.undo}
            onCopy={copyAll}
            onDownloadTxt={() => downloadFile('txt', () => toPlainText(exportable(), includeTimestamps))}
            onDownloadSrt={() => downloadFile('srt', () => generateSrtContent(exportable()))}
          />
        )}
      </main>

      <footer className="w-full max-w-4xl mt-10 pt-4 border-t border-slate-200 text-sm text-slate-500 flex flex-wrap gap-x-4 gap-y-1">
        <InstallApp />
        <a href={`${REPO_URL}#readme`} target="_blank" rel="noreferrer" className="hover:text-indigo-600 hover:underline">使用說明</a>
        <a href={`${REPO_URL}/issues`} target="_blank" rel="noreferrer" className="hover:text-indigo-600 hover:underline">回報問題</a>
      </footer>
    </div>
  );
}

export default App;
