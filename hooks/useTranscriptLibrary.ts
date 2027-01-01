import { useCallback, useEffect, useRef, useState } from 'react';
import {
  deleteTranscripts, infoOf, isExpired, listTranscripts, loadKeepDays, openTranscript, renameTranscript, SavedTranscript,
  saveKeepDays, saveTranscript, TranscriptInfo, writeBackup,
} from '../utils/transcriptStore';

type Current = Omit<SavedTranscript, 'savedAt' | 'title'>;
type Change = { saved: TranscriptInfo } | { renamed: string; title?: string } | { removed: string[] } | { reload: true };

/** 別的分頁傳來的：那邊可能是不同版本的網站，格式不對就不理會，否則整個頁面會變成空白 */
export const isChange = (value: unknown): value is Change => {
  const c = value as Record<string, unknown> | null;
  if (!c || typeof c !== 'object') return false;
  const optionalText = (v: unknown) => v === undefined || typeof v === 'string';
  if ('saved' in c) {
    const s = c.saved as Partial<TranscriptInfo> | null;
    return !!s && typeof s.id === 'string' && typeof s.fileName === 'string' && typeof s.fileSize === 'number'
      && optionalText(s.title) && typeof s.savedAt === 'number' && typeof s.count === 'number'
      && optionalText(s.model) && (s.unfinished === undefined || (typeof s.unfinished?.done === 'number' && typeof s.unfinished.total === 'number'));
  }
  if ('renamed' in c) return typeof c.renamed === 'string' && optionalText(c.title);
  if ('removed' in c) return Array.isArray(c.removed);
  return c.reload === true;
};

const apply = (items: TranscriptInfo[], change: Change): TranscriptInfo[] => {
  if ('saved' in change) {
    const { saved } = change;
    const title = items.find(i => i.id === saved.id)?.title ?? saved.title;
    return [{ ...saved, title }, ...items.filter(i => i.id !== saved.id)].sort((a, b) => b.savedAt - a.savedAt);
  }
  if ('renamed' in change) return items.map(i => (i.id === change.renamed ? { ...i, title: change.title } : i));
  if ('removed' in change) return items.filter(i => !change.removed.includes(i.id));
  return items;
};

/** 保存的逐字稿清單，以及目前這一份的自動保存 */
export const useTranscriptLibrary = (current: Current | null) => {
  const [items, setItems] = useState<TranscriptInfo[]>([]);
  const [keepDays, setKeepDays] = useState(loadKeepDays);
  // 上一次自動保存沒成功（空間不足、瀏覽器不允許）：離開這份逐字稿前要提醒下載
  const [saveFailed, setSaveFailed] = useState(false);

  // 讀清單期間發生的保存、改名、刪除：讀到的可能是之前的內容，讀完要再套用一次
  const missedRef = useRef<Change[]>([]);
  const readingRef = useRef(0);
  const refresh = useCallback(async () => {
    readingRef.current++;
    const list = await listTranscripts();
    setItems(missedRef.current.reduce(apply, list));
    if (--readingRef.current === 0) missedRef.current = [];
  }, []);
  const applyChange = useCallback((change: Change) => {
    if (readingRef.current > 0) missedRef.current.push(change);
    setItems(list => apply(list, change));
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  // 別的分頁保存、改名或刪除時，這裡的清單跟著變
  const channelRef = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = channelRef.current = new BroadcastChannel('gemini-transcripts');
    channel.onmessage = (e: MessageEvent<unknown>) => {
      if (!isChange(e.data)) return;
      if ('reload' in e.data) {
        setKeepDays(loadKeepDays());
        refresh();
      } else applyChange(e.data);
    };
    return () => {
      channelRef.current = null;
      channel.close();
    };
  }, [refresh, applyChange]);
  const changed = (change: Change) => {
    applyChange(change);
    channelRef.current?.postMessage(change);
  };

  // ---------- 自動保存 ----------

  const pendingRef = useRef<{ record: Current; timer: number } | null>(null);
  // 刪掉的不能因為還在寫入又出現在清單上
  const removedRef = useRef(new Set<string>());
  // 剛打開、還沒改過的：不用再存一次，否則只是打開看看，保存期限就重新計算
  const openedRef = useRef<string | null>(null);

  const flush = (leaving = false) => {
    const pending = pendingRef.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingRef.current = null;
    const saved: SavedTranscript = { ...pending.record, savedAt: Date.now() };
    // 頁面要關了，IndexedDB 可能來不及寫完
    if (leaving) writeBackup(saved);
    saveTranscript(saved).then(ok => {
      setSaveFailed(!ok);
      if (ok && !removedRef.current.has(saved.id)) changed({ saved: infoOf(saved) });
    });
  };

  // 逐字稿有變動就自動保存（停一秒再存，打字時不會一直寫入）
  useEffect(() => {
    // 換了一份：前一份還沒寫的馬上寫，不能丟掉
    if (pendingRef.current && pendingRef.current.record.id !== current?.id) flush();
    // 剛按了刪除、畫面還沒換掉的那一份，不能又存回去
    if (!current || current.transcripts.length === 0 || removedRef.current.has(current.id)) return;
    if (openedRef.current === current.id) {
      openedRef.current = null;
      return;
    }
    clearTimeout(pendingRef.current?.timer);
    pendingRef.current = { record: current, timer: window.setTimeout(() => flush(), 1000) };
  }, [current?.id, current?.fileName, current?.fileSize, current?.transcripts, current?.totalChunks, current?.doneChunks, current?.model, current?.summary]);

  // 這一秒內就關掉頁面：馬上存，否則剛轉錄完成（進度已清除）的逐字稿會整份消失
  useEffect(() => {
    const leave = () => flush(true);
    window.addEventListener('pagehide', leave);
    return () => window.removeEventListener('pagehide', leave);
  }, []);

  // ---------- 清單的操作 ----------

  /** 讀出一份，接著會成為目前的逐字稿；已經被刪掉時是 null */
  const open = async (id: string): Promise<SavedTranscript | null> => {
    const saved = await openTranscript(id);
    if (saved) openedRef.current = id;
    else changed({ removed: [id] });
    return saved;
  };

  const rename = async (id: string, title: string) => {
    changed({ renamed: id, title: title.trim() || undefined });
    await renameTranscript(id, title);
  };

  const remove = async (ids: string[]) => {
    if (ids.length === 0) return;
    for (const id of ids) removedRef.current.add(id);
    if (pendingRef.current && ids.includes(pendingRef.current.record.id)) {
      clearTimeout(pendingRef.current.timer);
      pendingRef.current = null;
    }
    changed({ removed: ids });
    await deleteTranscripts(ids);
  };

  /** 改成這個期限時會馬上過期的 */
  const expiredBy = (days: number) => items.filter(i => isExpired(i.savedAt, days));

  const changeKeepDays = async (days: number) => {
    saveKeepDays(days);
    setKeepDays(days);
    // 請瀏覽器在空間不足時不要自動清掉；不答應也沒關係
    if (days !== 7) navigator.storage?.persist?.().catch(() => {});
    await refresh();
    channelRef.current?.postMessage({ reload: true } satisfies Change);
  };

  return { items, keepDays, saveFailed, open, rename, remove, expiredBy, changeKeepDays };
};
