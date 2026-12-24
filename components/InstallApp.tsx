import React, { useEffect, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { isInstalled, isIos } from '../utils/device';

/** Chrome、Edge 等允許安裝時給的事件；標準型別裡還沒有 */
interface InstallPromptEvent extends Event { prompt: () => Promise<unknown> }

/** 安裝成 App：能直接安裝的瀏覽器給按鈕，iPhone 只能手動，所以說明步驟；已安裝或不支援時不顯示 */
const InstallApp: React.FC = () => {
  const [promptEvent, setPromptEvent] = useState<InstallPromptEvent | null>(null);
  const [showSteps, setShowSteps] = useState(false);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault(); // 由我們的按鈕開啟安裝視窗
      setPromptEvent(e as InstallPromptEvent);
    };
    const onInstalled = () => setPromptEvent(null);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const manual = !promptEvent && isIos();
  if (isInstalled() || (!promptEvent && !manual)) return null;

  const install = () => {
    if (manual) {
      setShowSteps(show => !show);
      return;
    }
    promptEvent!.prompt();
    setPromptEvent(null); // 每個事件只能用一次；之後還能安裝時瀏覽器會再給
  };

  return (
    <div className="basis-full mb-2">
      <button
        type="button"
        onClick={install}
        aria-expanded={manual ? showSteps : undefined}
        className="px-3 py-1.5 rounded-lg border border-slate-300 bg-surface text-slate-700 hover:bg-slate-50 font-medium flex items-center gap-1.5"
      >
        <Smartphone className="w-4 h-4 text-indigo-600" />
        安裝成 App
      </button>
      {manual && showSteps && (
        <p className="mt-2 text-slate-600">
          用 Safari 打開這個網頁，按「分享」，再選「加入主畫面」。安裝後的 App 和 Safari 分開保存資料，API Key 要重新輸入一次。
        </p>
      )}
    </div>
  );
};

export default InstallApp;
