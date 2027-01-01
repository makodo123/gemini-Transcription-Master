// Chunk duration in seconds.
// 實測 Gemini 端的處理量有上限，片段切更短不會更快，反而多了斷句與講者編號不一致；維持 5 分鐘。
export const CHUNK_DURATION = 300;

// 免費方案每個模型一天大約可以送幾次請求（2026 年 12 月實測），每段用 1 次；只用來提醒，不會擋
export const FREE_DAILY_REQUESTS = 20;

// 同時送出的片段上限。實測同時 8 段時每段反而變慢（Gemini 端排隊處理），總時間沒有縮短，因此設 3。
// 遇到請求次數過多（429）時會自動減半，免費方案也不會一直失敗。
export const MAX_CONCURRENCY = 3;

// 結尾剩不到這麼多秒時併入前一段：單獨送出要多花一次額度，聲音太短也容易認錯講者
export const MIN_TAIL_SECONDS = 30;

// 每段前後多帶的秒數：剛好在切點講到一半的句子，前一段也能完整聽到，不會只剩半句或漏掉
export const CHUNK_OVERLAP = 10;
