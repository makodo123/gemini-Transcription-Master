import React, { useState } from 'react';
import { BookText } from 'lucide-react';
import { MAX_TERMS_LENGTH, parseTerms } from '../utils/terms';

interface TermsEditorProps {
  value: string;
  disabled: boolean;
  /** 已有逐字稿：改了只影響下一次轉錄 */
  applyNextTime?: boolean;
  onChange: (value: string) => void;
}

/** 轉錄前填專有名詞（選填）：人名、公司名同音字多，各段是分開轉錄的，同一個名字可能寫法不同 */
const TermsEditor: React.FC<TermsEditorProps> = ({ value, disabled, applyNextTime = false, onChange }) => {
  const [open, setOpen] = useState(() => !!value.trim());
  const count = parseTerms(value).length;

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={disabled}
        className="mt-3 text-sm text-left text-indigo-600 hover:text-indigo-800 disabled:text-slate-400 flex items-center gap-1.5"
      >
        <BookText className="w-4 h-4 shrink-0" />
        填寫專有名詞（選填，人名、公司名比較不會寫錯）
      </button>
    );
  }

  return (
    <fieldset disabled={disabled} className="mt-4 p-4 min-w-0 rounded-lg border border-slate-200 bg-slate-50 disabled:opacity-60">
      <legend className="px-1 text-sm font-medium text-slate-700 flex items-center gap-1.5">
        <BookText className="w-4 h-4 text-indigo-600" />
        專有名詞（選填）
      </legend>
      <p id="terms-help" className="text-xs text-slate-600 mb-2">
        填上錄音裡會出現的人名、公司名、產品名，Gemini 聽到時會照這裡的寫法。用頓號、逗號或換行分開。
      </p>
      {applyNextTime && (
        <p className="mb-2 text-xs text-slate-600">改了會在下次轉錄時套用；要改目前的逐字稿，請用下方逐字稿的「搜尋取代」。</p>
      )}
      <textarea
        value={value}
        onChange={e => onChange(e.target.value)}
        rows={2}
        maxLength={MAX_TERMS_LENGTH}
        placeholder="例如：王曉薇、晴川科技、Notion"
        aria-label="專有名詞"
        aria-describedby="terms-help"
        className="w-full px-2 py-1.5 text-sm border border-slate-200 rounded bg-surface focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
      />
      {count > 0 && (
        <div className="mt-1 flex items-center justify-between text-xs text-slate-600">
          <span>共 {count} 個{value.length >= MAX_TERMS_LENGTH && `，已達 ${MAX_TERMS_LENGTH} 字上限`}</span>
          <button type="button" onClick={() => onChange('')} className="px-2 py-1 rounded text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50">清空</button>
        </div>
      )}
    </fieldset>
  );
};

export default TermsEditor;
