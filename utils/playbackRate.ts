const STORAGE_KEY = 'playback_rate';

export const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];

/** 上次選的播放速度；不在選項裡就用原速 */
export const loadPlaybackRate = (): number => {
  try {
    const saved = Number(localStorage.getItem(STORAGE_KEY));
    return PLAYBACK_RATES.includes(saved) ? saved : 1;
  } catch {
    return 1;
  }
};

export const savePlaybackRate = (rate: number): void => {
  try {
    localStorage.setItem(STORAGE_KEY, String(rate));
  } catch (error) {
    console.error('Failed to save playback rate:', error);
  }
};
