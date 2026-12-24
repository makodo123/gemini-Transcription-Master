import React, { memo } from 'react';
import { Play, Trash2 } from 'lucide-react';
import { TranscriptSegment } from '../types';
import { formatTime, parseTimeStringToSeconds } from '../utils/audioUtils';
import AutoResizeTextarea from './AutoResizeTextarea';
import { isImeKey } from '../utils/ime';

// 超過 100 小時一定是打錯
const MAX_TIME_SECONDS = 100 * 3600 - 1;

interface TranscriptRowProps {
  segment: TranscriptSegment;
  index: number;
  onUpdate: (index: number, field: keyof TranscriptSegment, value: string | number) => void;
  /** 從這段開始播放；沒有可播放的音檔時不給 */
  onPlay?: (seconds: number) => void;
  /** 播放到這一段 */
  isActive?: boolean;
  /** 搜尋時正在看的這一句 */
  isFound?: boolean;
  /** 這位講者的文字顏色 */
  speakerClass?: string;
  onDelete?: (index: number) => void;
}

/**
 * 逐字稿的一段。用 memo 包起來：打字時只有正在編輯的這一段重新繪製，長會議也不會卡。
 * onUpdate 必須是穩定的函式，否則每次都會重繪。
 */
const TranscriptRow: React.FC<TranscriptRowProps> = ({ segment, index, onUpdate, onPlay, isActive = false, isFound = false, speakerClass = 'text-slate-700', onDelete }) => (
  // 手機：時間、講者、刪除一行，內文在下面用滿寬度；寬一點的畫面全部放同一行
  <div
    data-active={isActive || undefined}
    data-segment={segment.id}
    data-found={isFound || undefined}
    className={`flex flex-wrap sm:flex-nowrap items-center sm:items-start gap-x-1 sm:gap-x-2 px-2 py-1 transition-colors ${isFound ? 'bg-amber-100' : isActive ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}
  >
    {/* 失敗的段落不能播放：留一樣寬的空位，時間才會對齊 */}
    {onPlay && segment.failedChunk !== undefined && <span className="shrink-0 w-7 touch:w-10" />}
    {onPlay && segment.failedChunk === undefined && (
      <button
        type="button"
        onClick={() => onPlay(segment.startTimeSeconds)}
        aria-label={`從 ${formatTime(segment.startTimeSeconds)} 開始播放`}
        className="shrink-0 w-7 h-7 flex items-center justify-center rounded text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
      >
        <Play className="w-3 h-3 fill-current" />
      </button>
    )}
    <input
      key={segment.startTimeSeconds}
      type="text"
      defaultValue={formatTime(segment.startTimeSeconds)}
      aria-label="開始時間"
      onBlur={(e) => {
        const seconds = parseTimeStringToSeconds(e.target.value);
        const current = formatTime(segment.startTimeSeconds);
        // 只是點進去又離開不算修改（原本的時間可能帶小數，存回去會被當成有改過）
        if (seconds !== null && seconds <= MAX_TIME_SECONDS && formatTime(seconds) !== current) {
          onUpdate(index, 'startTimeSeconds', seconds);
          e.target.value = formatTime(seconds);
        } else {
          e.target.value = current; // 沒改、或看不懂的時間：還原
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !isImeKey(e)) {
          e.currentTarget.blur();
        }
      }}
      className="shrink-0 w-16 touch:w-20 h-7 touch:h-9 bg-transparent text-xs font-mono text-slate-600 text-center rounded border border-transparent hover:border-slate-200 focus:bg-surface focus:border-indigo-300 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
    />
    {segment.failedChunk !== undefined ? (
      // 失敗的佔位段落沒有講者，不顯示可編輯的講者欄，避免被當成一位講者
      <span className="shrink-0 sm:w-28 sm:pt-1 text-sm font-bold text-amber-700">轉錄失敗</span>
    ) : (
      <input
        type="text"
        value={segment.speaker}
        onChange={(e) => onUpdate(index, 'speaker', e.target.value)}
        aria-label="講者"
        title={segment.speaker}
        className={`min-w-0 flex-1 sm:flex-none sm:w-28 h-7 touch:h-9 px-1 text-sm font-bold ${speakerClass} text-ellipsis bg-transparent rounded border border-transparent hover:border-slate-200 focus:bg-surface focus:border-indigo-300 focus:ring-2 focus:ring-indigo-100 focus:outline-none transition-colors`}
        placeholder="講者"
      />
    )}
    {/* order：手機上刪除鈕排在內文前面（同一行的最右邊），Tab 的順序仍是先內文再刪除 */}
    <div className="order-1 sm:order-none basis-full sm:basis-0 sm:flex-grow min-w-0">
      <AutoResizeTextarea
        value={segment.text}
        onChange={(e) => onUpdate(index, 'text', e.target.value)}
        aria-label="逐字稿內容"
        className={`block w-full leading-relaxed bg-transparent border border-transparent hover:border-slate-200 focus:bg-surface focus:border-indigo-300 focus:ring-2 focus:ring-indigo-100 rounded px-2 touch:py-1 focus:outline-none transition-colors resize-none overflow-hidden ${
          segment.failedChunk !== undefined ? 'text-amber-700' : 'text-slate-800'
        }`}
      />
    </div>
    {onDelete && segment.failedChunk === undefined && (
      <button
        type="button"
        onClick={() => onDelete(index)}
        aria-label="刪除這一句"
        className="shrink-0 w-7 h-7 flex items-center justify-center rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    )}
  </div>
);

export default memo(TranscriptRow);
