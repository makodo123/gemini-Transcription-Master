import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, FileDown, FileOutput } from 'lucide-react';

interface DownloadMenuProps {
  disabled: boolean;
  includeTimestamps: boolean;
  onIncludeTimestampsChange: (value: boolean) => void;
  onDownloadTxt: () => void;
  onDownloadSrt: () => void;
}

/** 「下載」選單：格式與時間戳記選項收在一起，工具列才放得進一行 */
const DownloadMenu: React.FC<DownloadMenuProps> = ({ disabled, includeTimestamps, onIncludeTimestampsChange, onDownloadTxt, onDownloadSrt }) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // 點選單外面，或按 Esc 關閉
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const choose = (download: () => void) => () => {
    setOpen(false);
    buttonRef.current?.focus();
    download();
  };
  const itemClass = 'w-full px-3 py-2 rounded-lg text-left flex items-center gap-2 text-slate-700 hover:bg-slate-100';

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(v => !v)}
        disabled={disabled}
        aria-expanded={open}
        className="text-xs sm:text-sm text-white hover:bg-indigo-700 font-medium px-3 py-1.5 bg-indigo-600 rounded-lg transition-colors flex items-center gap-1 shadow-sm disabled:opacity-50 disabled:pointer-events-none"
      >
        <FileDown className="w-4 h-4" />
        下載
        <ChevronDown className="w-3.5 h-3.5" />
      </button>
      {open && !disabled && (
        <div className="absolute right-0 top-full mt-1 z-30 w-60 p-1.5 rounded-xl bg-surface border border-slate-200 shadow-lg text-sm">
          <button type="button" onClick={choose(onDownloadTxt)} className={itemClass}>
            <FileDown className="w-4 h-4 text-indigo-600" />
            下載 TXT
          </button>
          <button type="button" onClick={choose(onDownloadSrt)} className={itemClass}>
            <FileOutput className="w-4 h-4 text-indigo-600" />
            下載 SRT 字幕
          </button>
          <label className="mt-1 pt-2 pb-1.5 px-3 border-t border-slate-200 flex items-center gap-2 text-slate-600 cursor-pointer select-none touch:min-h-10">
            <input
              type="checkbox"
              checked={includeTimestamps}
              onChange={e => onIncludeTimestampsChange(e.target.checked)}
              className="accent-indigo-600 w-4 h-4"
            />
            含時間戳記（TXT、複製）
          </label>
        </div>
      )}
    </div>
  );
};

export default DownloadMenu;
