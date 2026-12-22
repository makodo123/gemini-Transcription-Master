import React, { useEffect, useLayoutEffect, useRef } from 'react';

// 每個文字框上次調整高度時的寬度；寬度變了換行位置就會變，需要重算
const fittedWidth = new WeakMap<HTMLTextAreaElement, number>();
const pending = new Set<HTMLTextAreaElement>();

/**
 * 依內容調整高度。改高度後再讀尺寸會強迫瀏覽器把整頁重新排版，一個一個做時幾千句要等幾十秒；
 * 所以集中成一批：先全部放開、再全部量、最後全部寫入，整批只重新排版一次。
 */
const flush = () => {
  const elements = [...pending].filter(el => el.isConnected);
  pending.clear();
  elements.forEach(el => { el.style.height = 'auto'; });
  // scrollHeight 含內距、不含邊框，依 box-sizing 換算成 height
  const measured = elements.map(el => {
    const style = getComputedStyle(el);
    const height = style.boxSizing === 'border-box'
      ? el.scrollHeight + el.offsetHeight - el.clientHeight
      : el.scrollHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    return { el, height, width: el.clientWidth };
  });
  measured.forEach(({ el, height, width }) => {
    el.style.height = `${height}px`;
    fittedWidth.set(el, width);
  });
};

/** 排進這一批；microtask 在畫面更新前執行，使用者不會看到高度跳動 */
const fitHeight = (el: HTMLTextAreaElement) => {
  if (pending.size === 0) queueMicrotask(flush);
  pending.add(el);
};

/**
 * 高度隨內容自動調整的文字框，長句子不會被切掉、也不用在框內捲動。
 */
const AutoResizeTextarea: React.FC<React.TextareaHTMLAttributes<HTMLTextAreaElement>> = (props) => {
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    if (ref.current) fitHeight(ref.current);
  }, [props.value]);

  // 寬度和上次調整時不同就重算（視窗縮放、樣式晚一步套用）；只比寬度，避免自己改高度又觸發
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== fittedWidth.get(el)) fitHeight(el);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return <textarea ref={ref} rows={1} {...props} />;
};

export default AutoResizeTextarea;
