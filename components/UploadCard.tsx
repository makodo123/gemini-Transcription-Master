import React, { useEffect, useRef, useState } from 'react';
import { Upload, FileAudio, Play, StopCircle, RefreshCw, Info, History, AlertCircle, ChevronDown, ChevronUp } from 'lucide-react';
import { AppStatus, SpeakerHint } from '../types';
import SpeakerHintsEditor from './SpeakerHintsEditor';
import TermsEditor from './TermsEditor';
import ModelSelect from './ModelSelect';
import { formatTime, FILE_PICKER_ACCEPT } from '../utils/audioUtils';
import { CHUNK_DURATION, FREE_DAILY_REQUESTS } from '../constants';
import { TranscriptInfo } from '../utils/transcriptStore';
import { dateOf } from './SavedTranscripts';
import { modelLabel } from '../services/geminiService';
import { ProgressSummary } from '../utils/progressStorage';

interface UploadCardProps {
  file: File | null;
  /** 從其他 App 分享過來的，不是在這裡選的 */
  isShared: boolean;
  /** 已經有逐字稿或正在轉錄：可以收成一行，把畫面讓給逐字稿 */
  canCollapse: boolean;
  fileDuration: number | null;
  /** 會分成幾段、預估秒數（沒有速度紀錄時為 null） */
  fileEstimate: { chunks: number; seconds: number | null } | null;
  status: AppStatus;
  isBusy: boolean;
  canStart: boolean;
  /** 開始按鈕：重新轉錄會清掉目前的逐字稿，用次要樣式 */
  startLabel: '開始轉錄' | '繼續轉錄' | '重新轉錄';
  failedCount: number;
  /** 目前選的檔案未完成的進度 */
  pendingForFile: ProgressSummary | null;
  /** 其他檔案未完成的進度（不含正在別的分頁轉錄的） */
  pendingOthers: ProgressSummary[];
  /** 選到無法使用的檔案時的說明 */
  fileError: string | null;
  /** 一次拖進好幾個檔案時的說明 */
  fileNotice: string | null;
  /** 打開保存的逐字稿後，選了和原本不同的檔案 */
  mismatched: { name: string; originalName: string; sameSize: boolean } | null;
  onAttachMismatched: () => void;
  onUseAsNew: () => void;
  /** 選的檔案之前轉過、保存著的逐字稿 */
  savedForFile: TranscriptInfo | null;
  onOpenSaved: (id: string) => void;
  /** 轉錄前填的講者 */
  speakerHints: SpeakerHint[];
  onSpeakerHintsChange: (hints: SpeakerHint[]) => void;
  /** 名單是上一場錄音留下的，提醒確認 */
  speakerHintsFromBefore: boolean;
  /** 已有逐字稿：改名單只影響下一次轉錄 */
  speakerHintsApplyNextTime: boolean;
  /** 轉錄用的模型 */
  model: string;
  onModelChange: (model: string) => void;
  /** 今天的額度用完時，自動改用其他模型 */
  quotaSwitch: boolean;
  onQuotaSwitchChange: (on: boolean) => void;
  /** 轉錄前填的專有名詞 */
  terms: string;
  onTermsChange: (terms: string) => void;
  /** count：一次拖進幾個檔案 */
  onSelectFile: (file: File, count?: number) => void;
  onDiscardPending: (target: ProgressSummary) => void;
  onStart: () => void;
  /** 有未完成的進度時，不續傳、從頭開始 */
  onStartOver: () => void;
  onRetryFailed: () => void;
  onStop: () => void;
}

/** 上傳區：未完成進度提醒、選檔（點擊、拖曳、鍵盤）、音檔資訊與開始／停止按鈕 */
const UploadCard: React.FC<UploadCardProps> = ({
  file, isShared, canCollapse, fileDuration, fileEstimate, status, isBusy, canStart, startLabel, failedCount,
  pendingForFile, pendingOthers, fileError, fileNotice, mismatched, onAttachMismatched, onUseAsNew, savedForFile, onOpenSaved, speakerHints, onSpeakerHintsChange, speakerHintsFromBefore, speakerHintsApplyNextTime, model, onModelChange, quotaSwitch, onQuotaSwitchChange, terms, onTermsChange, onSelectFile, onDiscardPending, onStart, onStartOver, onRetryFailed, onStop,
}) => {
  const [isDragging, setIsDragging] = useState(false);
  // 開始、停止、重試按鈕在同一個位置互相取代：連點兩下時，第二下會按到剛換上的按鈕（例如一開始就停止）。
  // 連點的第二下（detail 為 2 以上）不處理；鍵盤操作的 detail 是 0，不受影響
  const singleClick = (action: () => void) => (e: React.MouseEvent) => {
    if (e.detail > 1) return;
    action();
  };
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 開始轉錄後收成一行；出錯時展開，因為說明常常要使用者改選模型
  const [isExpanded, setExpanded] = useState(false);
  const isOpen = !canCollapse || isExpanded;
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isBusy) return;
    setExpanded(false);
    // 手機上按鈕在表單最下面：收起來後回到這張卡片，才看得到進度
    if (cardRef.current && cardRef.current.getBoundingClientRect().top < 0) cardRef.current.scrollIntoView();
  }, [isBusy]);
  useEffect(() => {
    if (status === AppStatus.ERROR) setExpanded(true);
  }, [status]);
  const toggle = (
    <button
      type="button"
      onClick={() => setExpanded(!isOpen)}
      aria-expanded={isOpen}
      className="px-2 py-1 rounded-lg text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50 flex items-center gap-1"
    >
      {isOpen ? <>收起 <ChevronUp className="w-4 h-4" /></> : <>檔案與設定 <ChevronDown className="w-4 h-4" /></>}
    </button>
  );

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      onSelectFile(e.target.files[0]);
    }
    // 清空選取，再選同一個檔案時也會觸發
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation(); // 上傳框和整張卡片都接受拖曳，只處理一次
    setIsDragging(false);
    // 轉錄中換檔會讓進行中的結果寫到新檔案上
    if (isBusy) return;
    const dropped = e.dataTransfer.files[0];
    if (dropped) onSelectFile(dropped, e.dataTransfer.files.length);
  };

  return (
    <div
      ref={cardRef}
      onDrop={handleDrop}
      onDragOver={e => e.preventDefault()}
      className={`md:col-span-2 self-start scroll-mt-4 bg-surface rounded-xl shadow-sm border border-slate-200 p-4 ${isOpen ? 'sm:p-6' : ''}`}
    >
       <input
         type="file"
         ref={fileInputRef}
         onChange={handleFileChange}
         accept={FILE_PICKER_ACCEPT}
         disabled={isBusy}
         className="hidden"
       />

       {isOpen ? (
         <h2 className="text-lg font-semibold text-slate-800 mb-4 flex items-center gap-2">
           <Upload className="w-5 h-5 text-indigo-600" />
           上傳錄音
           {canCollapse && <span className="ml-auto text-sm font-medium">{toggle}</span>}
         </h2>
       ) : (
         <div className="flex items-center gap-3">
           <FileAudio className="w-6 h-6 text-indigo-600 shrink-0" />
           <div className="min-w-0 flex-grow">
             <h2 className="font-medium text-slate-800 truncate" title={file?.name}>{file?.name}</h2>
             <p className="text-xs text-slate-600">{fileDuration !== null && `長度 ${formatTime(fileDuration)}・`}{modelLabel(model)}</p>
           </div>
           <span className="shrink-0 text-sm font-medium">{toggle}</span>
         </div>
       )}

       {/* 收起來時只是隱藏，展開的欄位和填到一半的內容都還在 */}
       <div hidden={!isOpen}>
       {status === AppStatus.IDLE && (pendingForFile || pendingOthers.length > 0) && (
         <div className="mb-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900 flex items-start gap-2">
           <History className="w-4 h-4 mt-0.5 shrink-0 text-amber-600" />
           <div className="flex-grow min-w-0 space-y-2">
             {pendingForFile && (
               <p>這個檔案有上次未完成的轉錄（已完成 {pendingForFile.processedChunks} / {pendingForFile.totalChunks} 段），按「繼續轉錄」可從中斷處接著做。</p>
             )}
             {pendingOthers.map(p => (
               <div key={`${p.fileSize}:${p.fileName}`}>
                 <p>
                   有未完成的轉錄：<span className="font-medium break-all">{p.fileName}</span>
                   （已完成 {p.processedChunks} / {p.totalChunks} 段）。重新選擇這個檔案即可從中斷處繼續。
                 </p>
                 <button type="button" onClick={() => onDiscardPending(p)} className="mt-1 text-xs text-amber-700 underline hover:text-amber-900">
                   捨棄這份進度
                 </button>
               </div>
             ))}
           </div>
         </div>
       )}

       <div
         role="button"
         tabIndex={isBusy ? -1 : 0}
         aria-disabled={isBusy}
         aria-describedby="upload-action"
         onClick={() => !isBusy && fileInputRef.current?.click()}
         onKeyDown={(e) => {
           if (isBusy || (e.key !== 'Enter' && e.key !== ' ')) return;
           e.preventDefault();
           fileInputRef.current?.click();
         }}
         onDragOver={(e) => {
           e.preventDefault();
           if (!isBusy) setIsDragging(true);
         }}
         onDragLeave={(e) => {
           // 移到子元素上也會觸發 dragleave，真的離開上傳區才取消
           if (!e.currentTarget.contains(e.relatedTarget as Node)) setIsDragging(false);
         }}
         onDrop={handleDrop}
         className={`border-2 border-dashed rounded-xl p-8 text-center transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 ${
           isBusy ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
         } ${
           isDragging ? 'border-indigo-500 bg-indigo-100'
             : file ? 'border-indigo-500 bg-indigo-50'
             : 'border-slate-300 hover:border-slate-400 hover:bg-slate-50'
         }`}
       >
         {file ? (
           <div className="text-indigo-700 font-medium flex flex-col items-center">
             <FileAudio className="w-10 h-10 mb-2" />
             <span className="max-w-full break-all">{file.name}</span>
             <span className="text-xs text-indigo-700 mt-1">
               {(file.size / 1024 / 1024).toFixed(1)} MB
               {fileDuration !== null && fileEstimate && <>・長度 {formatTime(fileDuration)}・會分成 {fileEstimate.chunks} 段</>}
             </span>
             {fileEstimate && (
               <span className={`text-xs font-normal mt-1 ${fileEstimate.chunks > FREE_DAILY_REQUESTS ? 'text-amber-800' : 'text-slate-600'}`}>
                 整份轉錄會用 {fileEstimate.chunks} 次額度
                 {fileEstimate.chunks > FREE_DAILY_REQUESTS
                   ? `，超過免費方案每個模型一天約 ${FREE_DAILY_REQUESTS} 次的上限；用完會換模型或暫停，之後可以接著轉`
                   : `（免費方案每個模型一天約 ${FREE_DAILY_REQUESTS} 次）`}
               </span>
             )}
             {fileEstimate && (
               <span className="text-xs text-slate-600 font-normal mt-1">
                 {fileEstimate.seconds === null
                   ? '第一次用這個模型轉錄完成後，這裡會依您的轉錄速度顯示預估時間'
                   : `預估需要${fileEstimate.seconds < 60 ? '不到 1 分鐘' : `約 ${Math.round(fileEstimate.seconds / 60)} 分鐘`}（依您上次用這個模型的轉錄速度估算）`}
               </span>
             )}
           </div>
         ) : (
           <div className="text-slate-500 flex flex-col items-center">
             <Upload className="w-10 h-10 mb-2 text-slate-300" />
             <span>點擊選擇，或把音檔、影片拖曳到這裡</span>
             <span className="text-xs text-slate-500 mt-1">支援 MP3、M4A、WAV，以及 MP4、MOV 影片的聲音</span>
           </div>
         )}
       </div>

       <span id="upload-action" className="sr-only">{file ? '已選擇音檔，按下可換成其他音檔' : '按下可選擇音檔'}</span>

       <SpeakerHintsEditor
         hints={speakerHints}
         disabled={isBusy}
         fromBefore={speakerHintsFromBefore}
         applyNextTime={speakerHintsApplyNextTime && !isBusy}
         resuming={startLabel === '繼續轉錄' && !isBusy}
         onChange={onSpeakerHintsChange}
       />

       <TermsEditor value={terms} disabled={isBusy} applyNextTime={speakerHintsApplyNextTime && !isBusy} onChange={onTermsChange} />

       <ModelSelect value={model} disabled={isBusy} onChange={onModelChange} quotaSwitch={quotaSwitch} onQuotaSwitchChange={onQuotaSwitchChange} />

       <p className="mt-3 text-xs text-slate-600 flex items-start gap-1.5">
         <Info className="w-3.5 h-3.5 mt-px shrink-0" />
         音訊會在您的瀏覽器中切成每 {CHUNK_DURATION / 60} 分鐘一段，直接傳送給 Google Gemini 轉錄。使用免費方案的 API Key 時，Google 可能會用送出的內容改進產品；內容涉及機密請改用付費方案的 API Key。
       </p>
       </div>

       {isShared && !canCollapse && (
         <p role="status" className="mt-3 text-sm text-slate-600 flex items-start gap-1.5">
           <Info className="w-4 h-4 mt-0.5 shrink-0" />
           這個檔案是從其他地方分享過來的，請確認是您要轉錄的錄音。
         </p>
       )}

       {fileNotice && (
         <p role="status" className="mt-3 text-sm text-slate-700 flex items-start gap-1.5">
           <Info className="w-4 h-4 mt-0.5 shrink-0" />
           <span className="min-w-0 break-words">{fileNotice}</span>
         </p>
       )}

       {mismatched && (
         <div role="alert" className="mt-3 p-3 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900">
           <p className="break-words">
             「{mismatched.name}」和這份逐字稿原本的音檔「{mismatched.originalName}」{mismatched.sameSize ? '名稱不同，但大小一樣，應該是改過名字的同一個檔案' : '不一樣'}。要怎麼處理？
           </p>
           <div className="mt-2 flex flex-wrap gap-2">
             <button type="button" onClick={onAttachMismatched} className="px-3 py-1.5 rounded-lg bg-surface border border-amber-300 hover:bg-amber-100 font-medium">接上這份逐字稿</button>
             <button type="button" onClick={onUseAsNew} className="px-3 py-1.5 rounded-lg bg-surface border border-amber-300 hover:bg-amber-100 font-medium">當成新的錄音</button>
           </div>
         </div>
       )}

       {savedForFile && (
         <div role="status" className="mt-3 p-3 rounded-lg bg-indigo-50 border border-indigo-200 text-sm text-indigo-900 flex flex-wrap items-center gap-x-3 gap-y-2">
           <p className="flex-grow basis-60">
             {savedForFile.unfinished
               ? `這個檔案之前轉到一半（${dateOf(savedForFile.savedAt)}，完成 ${savedForFile.unfinished.done} / ${savedForFile.unfinished.total} 段），打開後可以接著轉，不用從頭開始。`
               : `這個檔案之前轉過（${dateOf(savedForFile.savedAt)}，${savedForFile.count} 句），可以直接打開，不用再花額度。`}
           </p>
           <button type="button" onClick={() => onOpenSaved(savedForFile.id)} className="shrink-0 px-3 py-1.5 rounded-lg bg-surface border border-indigo-200 hover:bg-indigo-100 font-medium">打開之前的逐字稿</button>
         </div>
       )}

       {fileError && (
         <p role="alert" className="mt-3 text-sm text-red-600 flex items-start gap-1.5">
           <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
           {fileError}
         </p>
       )}

       {/* 按鈕不能按時說明原因；手機上「使用步驟」在下方，不一定看得到 */}
       {file && !canStart && !isBusy && (
         <p className="mt-3 text-sm text-right text-amber-800">請先按右上角的「設定 API Key」，才能開始轉錄。</p>
       )}

       <div className={`flex flex-wrap justify-end gap-3 ${isOpen ? 'mt-6' : 'mt-3'}`}>
          {isBusy ? (
            <button
              onClick={singleClick(onStop)}
              className="px-6 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-lg font-medium flex items-center gap-2 transition-colors shadow-sm"
            >
              <StopCircle className="w-5 h-5" />
              停止轉錄
            </button>
          ) : (
            <>
              {status === AppStatus.COMPLETED && failedCount > 0 && (
                <button
                  onClick={singleClick(onRetryFailed)}
                  disabled={!canStart}
                  className="px-6 py-2.5 bg-amber-700 hover:bg-amber-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white rounded-lg font-medium flex items-center gap-2 transition-colors shadow-sm"
                >
                  重試失敗的 {failedCount} 段
                  <RefreshCw className="w-4 h-4" />
                </button>
              )}
              {startLabel === '繼續轉錄' && (
                <button
                  onClick={singleClick(onStartOver)}
                  disabled={!canStart}
                  className="px-4 py-2.5 rounded-lg font-medium text-slate-600 hover:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed transition-colors"
                >
                  從頭開始
                </button>
              )}
              <button
                onClick={singleClick(onStart)}
                disabled={!canStart}
                className={`px-6 py-2.5 rounded-lg font-medium flex items-center gap-2 transition-colors disabled:cursor-not-allowed ${
                  // 已有逐字稿時主要該做的是校對、下載，重新轉錄會重花額度，改成次要樣式
                  startLabel === '重新轉錄'
                    ? 'bg-surface border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:text-slate-400'
                    : 'bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white shadow-sm'
                }`}
              >
                {startLabel}
                {startLabel === '重新轉錄' ? <RefreshCw className="w-4 h-4" /> : <Play className="w-4 h-4 fill-current" />}
              </button>
            </>
          )}
       </div>
    </div>
  );
};

export default UploadCard;
