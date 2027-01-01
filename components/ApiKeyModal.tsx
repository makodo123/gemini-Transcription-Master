import React, { useState, useEffect, useRef } from 'react';
import { Key, Save, X, Eye, EyeOff, Trash2, Loader2 } from 'lucide-react';
import { isPlausibleApiKey } from '../utils/apiKeyStorage';

interface ApiKeyModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (key: string) => void;
  onClear: () => void;
  currentKey: string;
  /** 儲存前確認金鑰有效；沒給就直接儲存 */
  validate?: (key: string) => Promise<'valid' | 'invalid' | 'unknown'>;
}

const ApiKeyModal: React.FC<ApiKeyModalProps> = ({ isOpen, onClose, onSave, onClear, currentKey, validate }) => {
  const [inputValue, setInputValue] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // 每次關閉就加一：確認 API Key 期間按了取消，結果回來時不能再儲存
  const sessionRef = useRef(0);
  // 在視窗裡按下滑鼠、拖到外面才放開（例如選取文字）不算點外面
  const pressedBackdropRef = useRef(false);

  useEffect(() => {
    if (isOpen) {
      setInputValue(currentKey || '');
      setError(null);
    }
  }, [isOpen, currentKey]);

  // 打開時聚焦輸入框，關閉後焦點回到原本的按鈕，鍵盤操作才不會從頁首重新開始
  useEffect(() => {
    if (!isOpen) return;
    const opener = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => {
      sessionRef.current++;
      setChecking(false);
      setShowKey(false); // 下次打開時 Key 重新遮住
      opener?.focus?.();
    };
  }, [isOpen]);

  // 按 Esc 關閉
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  // 用 form 送出，輸入框裡按 Enter 就會儲存
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = inputValue.trim();
    if (!key || checking) return;
    if (!isPlausibleApiKey(key)) {
      setError('API Key 只會有半形英文、數字和符號，請確認沒有複製到空白、中文或全形字。');
      return;
    }
    if (validate) {
      const session = sessionRef.current;
      setChecking(true);
      setError(null);
      const result = await validate(key);
      if (session !== sessionRef.current) return;
      setChecking(false);
      // 無法確認（例如網路問題）時仍先儲存，不讓使用者卡住
      if (result === 'invalid') {
        setError('這組 API Key 無法使用，請確認是否完整複製。剛建立的 Key 可能要等一分鐘才會生效；如果設了使用限制，也要允許這個網站。');
        return;
      }
    }
    onSave(key);
    onClose();
  };

  // Tab 只在視窗裡循環，不會跑到後面被遮住的頁面
  const keepFocusInside = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab') return;
    const focusable = [...dialogRef.current!.querySelectorAll<HTMLElement>('a[href], input, button:not([disabled])')];
    const edge = e.shiftKey ? focusable[0] : focusable[focusable.length - 1];
    if (document.activeElement !== edge) return;
    e.preventDefault();
    (e.shiftKey ? focusable[focusable.length - 1] : focusable[0]).focus();
  };

  const handleClear = () => {
    if (!window.confirm('確定要從這台裝置清除 API Key 嗎？之後要轉錄時需要重新輸入。')) return;
    onClear();
    onClose();
  };

  return (
    // 點視窗外的暗色區域關閉
    <div
      className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
      onMouseDown={e => { pressedBackdropRef.current = e.target === e.currentTarget; }}
      onClick={e => { if (e.target === e.currentTarget && pressedBackdropRef.current) onClose(); }}
    >
      <div ref={dialogRef} onKeyDown={keepFocusInside} role="dialog" aria-modal="true" aria-labelledby="api-key-title" className="bg-surface rounded-xl shadow-2xl w-full max-w-md max-h-full overflow-y-auto">
        <div className="bg-indigo-600 px-6 py-4 flex justify-between items-center">
          <h3 id="api-key-title" className="text-white font-bold text-lg flex items-center gap-2">
            <Key className="w-5 h-5" />
            API Key 設定
          </h3>
          <button type="button" onClick={onClose} aria-label="關閉" className="text-white/80 hover:text-white transition-colors">
            <X className="w-6 h-6" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6">
          <p className="text-slate-600 text-sm mb-4">
            請輸入您的 Google Gemini API Key。API Key 只會存在這台裝置的瀏覽器裡，只用來呼叫 Google Gemini 轉錄和產生摘要，不會傳到其他地方。
            <br />
            <span className="font-medium">提醒：</span>免費方案的 API Key，Google 可能會用送出的內容改進產品；內容涉及機密請改用付費方案的 API Key。
            <br />
            <a
              href="https://aistudio.google.com/app/apikey"
              target="_blank"
              rel="noreferrer"
              className="text-indigo-600 hover:underline mt-1 inline-block"
            >
              取得 API Key &rarr;
            </a>
          </p>

          <div className="relative mb-6">
            <input
              ref={inputRef}
              type={showKey ? "text" : "password"}
              value={inputValue}
              onChange={(e) => { setInputValue(e.target.value); setError(null); }}
              placeholder="貼上您的 API Key"
              aria-label="API Key"
              autoComplete="off"
              spellCheck={false}
              className="w-full pl-4 pr-12 py-3 border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
            />
            <button
              type="button"
              onClick={() => setShowKey(!showKey)}
              aria-label={showKey ? '隱藏 API Key' : '顯示 API Key'}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-700"
            >
              {showKey ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
            </button>
          </div>

          {error && <p role="alert" className="-mt-4 mb-4 text-sm text-red-600">{error}</p>}

          <div className="flex items-center gap-3 flex-wrap">
            {currentKey && (
              <button
                type="button"
                onClick={handleClear}
                className="px-3 py-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors text-sm flex items-center gap-1.5 whitespace-nowrap"
              >
                <Trash2 className="w-4 h-4" />
                清除 API Key
              </button>
            )}
            <div className="ml-auto flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg transition-colors font-medium whitespace-nowrap"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={!inputValue.trim() || checking}
              className="px-6 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white rounded-lg shadow-md transition-colors font-medium flex items-center gap-2 whitespace-nowrap"
            >
              {checking ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              {checking ? '確認中…' : '儲存'}
            </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

export default ApiKeyModal;
