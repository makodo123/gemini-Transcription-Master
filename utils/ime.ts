import type React from 'react';

/**
 * 正在用輸入法選字（注音、拼音等）：這時按 Enter 是確認選字，不是送出。
 * Safari 在選字結束後才送出 keydown，isComposing 已是 false，只能靠 keyCode 229 判斷。
 */
export const isImeKey = (e: React.KeyboardEvent | KeyboardEvent): boolean => {
  const native = 'nativeEvent' in e ? e.nativeEvent : e;
  return native.isComposing || native.keyCode === 229;
};
