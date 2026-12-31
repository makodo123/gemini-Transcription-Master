import React, { useEffect, useState } from 'react';
import { RotateCcw, RotateCw } from 'lucide-react';
import { loadPlaybackRate, PLAYBACK_RATES, savePlaybackRate } from '../utils/playbackRate';

const SKIP_SECONDS = 5;

interface AudioPlayerProps {
  src: string;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  onTimeUpdate: (seconds: number) => void;
  onError: () => void;
}

/** 原始音檔的播放器：倒退、前進、調速度；校對打字時也能用快捷鍵控制，手不用離開鍵盤 */
const AudioPlayer: React.FC<AudioPlayerProps> = ({ src, audioRef, onTimeUpdate, onError }) => {
  const [rate, setRate] = useState(loadPlaybackRate);

  const skip = (seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const end = Number.isFinite(audio.duration) ? audio.duration : Infinity;
    audio.currentTime = Math.min(end, Math.max(0, audio.currentTime + seconds));
  };

  // 換了音檔，瀏覽器會把速度改回 defaultPlaybackRate
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.defaultPlaybackRate = audio.playbackRate = rate;
  }, [rate, src]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // 看按鍵位置而不是打出的字：Mac 的 Option 會打出符號，用注音輸入法時也是別的字
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const audio = audioRef.current;
      if (!audio) return;
      if (e.code === 'KeyJ') skip(-SKIP_SECONDS);
      else if (e.code === 'KeyL') skip(SKIP_SECONDS);
      else if (e.code === 'KeyK') {
        // 按著不放不能一直切換
        if (!e.repeat) {
          if (audio.paused) audio.play().catch(() => {});
          else audio.pause();
        }
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const buttonClass = 'h-8 px-2 flex items-center gap-1 rounded hover:bg-slate-200 hover:text-slate-900 whitespace-nowrap';
  return (
    <div className="flex flex-wrap sm:flex-nowrap items-center gap-x-2 gap-y-1">
      <audio
        ref={audioRef}
        src={src}
        controls
        preload="metadata"
        aria-label="原始音檔"
        onTimeUpdate={e => onTimeUpdate(e.currentTarget.currentTime)}
        onError={onError}
        className="basis-full sm:basis-0 sm:flex-grow min-w-0 h-9"
      />
      <div className="flex items-center gap-1 text-xs text-slate-600 w-full sm:w-auto justify-center">
        <button type="button" onClick={() => skip(-SKIP_SECONDS)} aria-label="倒退 5 秒" title="倒退 5 秒（Alt+J，Mac 是 Option+J）" className={buttonClass}>
          <RotateCcw className="w-4 h-4" />5 秒
        </button>
        <button type="button" onClick={() => skip(SKIP_SECONDS)} aria-label="前進 5 秒" title="前進 5 秒（Alt+L，Mac 是 Option+L）" className={buttonClass}>
          <RotateCw className="w-4 h-4" />5 秒
        </button>
        <select
          value={rate}
          onChange={e => {
            const next = Number(e.target.value);
            setRate(next);
            savePlaybackRate(next);
          }}
          aria-label="播放速度"
          className="h-8 px-1 rounded border border-slate-200 bg-surface text-slate-700 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
        >
          {PLAYBACK_RATES.map(r => <option key={r} value={r}>{r} 倍</option>)}
        </select>
        <span className="hidden lg:inline ml-1 text-slate-600 whitespace-nowrap" title="打字時也能用。Mac 把 Alt 換成 Option">
          Alt+J 倒退・K 播放／暫停・L 前進
        </span>
      </div>
    </div>
  );
};

export default AudioPlayer;
