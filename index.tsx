import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);

// 被別的網站用 iframe 嵌入時不執行：防止點擊劫持（把按鈕藏在別的網站底下，騙使用者點擊）。
// GitHub Pages 無法設定 frame-ancestors 標頭，只能在頁面裡擋
const framed = (() => {
  try {
    return window.self !== window.top;
  } catch {
    return true; // 跨網域讀不到 top，也代表被嵌入
  }
})();

// 安裝成 App、離線開啟、接收分享的錄音；開發時不啟用，才不會看到舊的檔案
if (import.meta.env.PROD && !framed && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(error => console.warn('Service worker unavailable:', error));
}

root.render(
  framed ? (
    <p style={{ padding: 24, fontFamily: 'system-ui, sans-serif' }}>
      為了安全，這個網站不能在其他網頁裡開啟。請直接前往{' '}
      <a href={window.location.href} target="_blank" rel="noreferrer">Gemini 逐字稿大師</a>。
    </p>
  ) : (
    <React.StrictMode>
      <App />
    </React.StrictMode>
  )
);