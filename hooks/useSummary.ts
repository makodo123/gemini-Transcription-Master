import { useEffect, useMemo, useRef, useState } from 'react';
import { allModelsExhausted } from '../services/geminiService';
import { basisOf, summarizeTranscript } from '../services/summaryService';
import { Summary, TranscriptSegment } from '../types';
import { AppError, ErrorType, parseGeminiError, quotaAdvice } from '../utils/errorHandling';

const messageFor = (error: unknown): string => {
  if (error instanceof AppError) return `${error.userMessage}。`;
  const parsed = parseGeminiError(error);
  switch (parsed.type) {
    case ErrorType.QUOTA_EXCEEDED:
      return `${parsed.userMessage}。${quotaAdvice(parsed.message, '產生摘要', allModelsExhausted())}`;
    case ErrorType.INVALID_API_KEY:
      return `${parsed.userMessage}。請按右上角的「API Key」重新輸入。`;
    case ErrorType.API_ERROR:
      return `${parsed.userMessage}，請稍後再試一次。`;
    default:
      return `${parsed.userMessage}。`;
  }
};

/** 逐字稿的摘要：產生、取消，以及判斷逐字稿之後有沒有改過 */
export const useSummary = (transcripts: TranscriptSegment[], apiKey: string, switchOnQuota: boolean) => {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [isLoading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const cancel = () => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setLoading(false);
  };
  useEffect(() => () => controllerRef.current?.abort(), []);

  /** 換了一份逐字稿：清掉摘要，或換成一起保存的那一份 */
  const replace = (next: Summary | null = null) => {
    cancel();
    setError(null);
    setSummary(next);
  };

  const generate = async () => {
    cancel();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const result = await summarizeTranscript(transcripts, apiKey, { signal: controller.signal, switchOnQuota });
      if (controllerRef.current === controller) setSummary(result);
    } catch (err) {
      if (controllerRef.current !== controller) return; // 已取消，或又按了一次
      console.error('Failed to summarize:', err);
      setError(messageFor(err));
    } finally {
      if (controllerRef.current === controller) cancel();
    }
  };

  const isStale = useMemo(() => !!summary && summary.basis !== basisOf(transcripts), [summary, transcripts]);

  return { summary, isLoading, error, isStale, generate, cancel, replace };
};
