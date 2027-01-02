import { useCallback, useEffect, useRef, useState } from 'react';
import { findRunning } from '../utils/runLock';
import {
  deleteTranscripts, infoOf, isExpired, isUnfinished, listTranscripts, loadKeepDays, openTranscript, removeOldProgress, renameTranscript,
  SavedTranscript, saveKeepDays, saveTranscript, TranscriptInfo, writeBackup,
} from '../utils/transcriptStore';

type Current = Omit<SavedTranscript, 'savedAt' | 'title' | 'writer'>;
type Change = { saved: TranscriptInfo } | { renamed: string; title?: string } | { removed: string[] } | { reload: true } | { runningChanged: true };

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
  return c.reload === true || c.runningChanged === true;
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

/**
 * 保存的逐字稿清單，以及目前這一份的自動保存。
 * isBusy：正在轉錄；onUpdated：目前這一份在別的分頁有了新內容（這裡沒有還沒存的修改時才通知）
 */
export const useTranscriptLibrary = (current: Current | null, isBusy: boolean, onUpdated: (saved: SavedTranscript) => void) => {
  const [items, setItems] = useState<TranscriptInfo[]>([]);
  const [keepDays, setKeepDays] = useState(loadKeepDays);
  // 上一次自動保存沒成功（空間不足、瀏覽器不允許）：離開這份逐字稿前要提醒下載
  const [saveFailed, setSaveFailed] = useState(false);
  // 這裡的內容為什麼不再保存。outdated：別的分頁已經接著轉出更多段落；removed：別的分頁把它刪掉了
  const [conflict, setConflict] = useState<'outdated' | 'removed' | null>(null);
  const currentId = current?.id;
  useEffect(() => setConflict(null), [currentId]);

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
  useEffect(() => {
    removeOldProgress();
    refresh();
  }, [refresh]);

  // 沒轉完的裡面，哪些正在別的分頁轉錄：那些不能在這裡打開或刪除
  const [runningIds, setRunningIds] = useState<string[]>([]);
  const checkRunning = useCallback(async (list: TranscriptInfo[]) =>
    setRunningIds((await findRunning(list.filter(i => i.unfinished))).map(i => i.id)), []);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  useEffect(() => {
    checkRunning(items);
    const check = () => checkRunning(itemsRef.current);
    // 剛停止時，這個分頁自己的鎖可能還在釋放
    const timer = setTimeout(check, 300);
    window.addEventListener('focus', check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', check);
    };
  }, [items, isBusy, checkRunning]);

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
      } else if ('runningChanged' in e.data) {
        // 那邊的鎖可能還在釋放
        setTimeout(() => checkRunning(itemsRef.current), 200);
      } else if ('saved' in e.data && removedRef.current.has(e.data.saved.id)) {
        // 這裡剛刪掉，那邊還沒收到通知就又存了一次：再刪一次，刪掉的不能自己回來
        deleteTranscripts([e.data.saved.id]);
        channelRef.current?.postMessage({ removed: [e.data.saved.id] } satisfies Change);
      } else {
        applyChange(e.data);
        if ('saved' in e.data) syncRef.current(e.data.saved.id);
        if ('removed' in e.data) forgetRef.current(e.data.removed);
      }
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

  // 開始、停止轉錄時告訴別的分頁：轉錄中的不能在那邊刪除，停止後才可以接手
  const wasBusyRef = useRef(isBusy);
  useEffect(() => {
    if (wasBusyRef.current !== isBusy) channelRef.current?.postMessage({ runningChanged: true } satisfies Change);
    wasBusyRef.current = isBusy;
  }, [isBusy]);

  // ---------- 自動保存 ----------

  const pendingRef = useRef<{ record: Current; timer: number } | null>(null);
  // 刪掉的不能因為還在寫入又出現在清單上
  const removedRef = useRef(new Set<string>());
  // 在別的分頁刪掉了：這裡就算還開著、還在轉錄，也不再保存
  const forgetRef = useRef<(ids: string[]) => void>(() => {});
  forgetRef.current = ids => {
    for (const id of ids) removedRef.current.add(id);
    if (pendingRef.current && ids.includes(pendingRef.current.record.id)) {
      clearTimeout(pendingRef.current.timer);
      pendingRef.current = null;
    }
    if (currentId && ids.includes(currentId)) setConflict('removed');
  };
  // 剛打開、還沒改過的：不用再存一次，否則只是打開看看，保存期限就重新計算
  const openedRef = useRef<string | null>(null);

  const flush = (urgent = false) => {
    const pending = pendingRef.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingRef.current = null;
    const saved: SavedTranscript = { ...pending.record, savedAt: Date.now() };
    // 頁面要關了、或剛花額度轉好一段：IndexedDB 可能來不及寫完，先同步寫一份，當掉也不用重轉
    if (urgent) writeBackup(saved);
    saveTranscript(saved).then(result => {
      setSaveFailed(result === 'failed');
      if (result === 'outdated') setConflict('outdated');
      if (result === 'saved' && !removedRef.current.has(saved.id)) changed({ saved: infoOf(saved) });
    });
  };

  // 目前這一份在別的分頁更新了：這裡沒有在轉錄、也沒有還沒存的修改，就換成新的
  const syncRef = useRef<(id: string) => void>(() => {});
  syncRef.current = async id => {
    const canSync = () => id === currentIdRef.current && !isBusyRef.current && !pendingRef.current;
    if (!canSync()) return;
    const saved = await openTranscript(id);
    if (!saved || !canSync()) return;
    openedRef.current = id;
    onUpdated(saved);
  };
  const currentIdRef = useRef(currentId);
  currentIdRef.current = currentId;
  const isBusyRef = useRef(isBusy);
  isBusyRef.current = isBusy;

  // 逐字稿有變動就自動保存（停一秒再存，打字時不會一直寫入）；轉好一段就馬上存，當掉也不用重轉
  const savedDoneRef = useRef<number[] | undefined>(undefined);
  useEffect(() => {
    // 換了一份：前一份還沒寫的馬上寫，不能丟掉
    if (pendingRef.current && pendingRef.current.record.id !== current?.id) flush();
    // 剛按了刪除、畫面還沒換掉的那一份，不能又存回去
    if (!current || removedRef.current.has(current.id)) return;
    // 還沒有內容的不存；但轉好的段落剛好沒人說話時，要記得從哪裡接著轉
    if (current.transcripts.length === 0 && !(current.doneChunks?.length && isUnfinished(current))) return;
    const moreDone = !!current.doneChunks?.length && current.doneChunks !== savedDoneRef.current;
    savedDoneRef.current = current.doneChunks;
    if (openedRef.current === current.id) {
      openedRef.current = null;
      return;
    }
    clearTimeout(pendingRef.current?.timer);
    pendingRef.current = { record: current, timer: window.setTimeout(() => flush(), 1000) };
    if (moreDone) flush(true);
  }, [current?.id, current?.fileName, current?.fileSize, current?.transcripts, current?.totalChunks, current?.doneChunks, current?.model, current?.summary]);

  // 這一秒內就關掉頁面：馬上存，否則剛轉錄完成的逐字稿會整份消失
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

  /** 接著轉之前，讀出保存的最新內容：目前打開的那一份，或這個檔案還沒轉完的 */
  const loadLatest = async (file: { fileName: string; fileSize: number }): Promise<SavedTranscript | null> => {
    const id = currentId ?? (await listTranscripts()).find(i => i.unfinished && i.fileName === file.fileName && i.fileSize === file.fileSize)?.id;
    return id ? openTranscript(id) : null;
  };

  const rename = async (id: string, title: string) => {
    changed({ renamed: id, title: title.trim() || undefined });
    await renameTranscript(id, title);
  };

  /** 這些裡面，哪些此刻正在別的分頁轉錄；畫面上的狀態可能還沒更新，刪除、打開前要再問一次 */
  const findBusy = async (ids: string[]) => {
    const busy = await findRunning(items.filter(i => ids.includes(i.id) && i.unfinished && !(isBusy && i.id === currentId)));
    if (busy.length > 0) checkRunning(items);
    return busy.map(i => i.id);
  };

  const remove = async (ids: string[]) => {
    if (ids.length === 0) return;
    forgetRef.current(ids);
    setConflict(null);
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

  return { items, refresh, runningIds, keepDays, saveFailed, conflict, findBusy, loadLatest, open, rename, remove, expiredBy, changeKeepDays };
};
