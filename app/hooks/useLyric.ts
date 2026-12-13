import { useCallback, useEffect, useRef } from 'react';

import { useLyricStore } from '../store/lyricStore';
import { usePlayerStore } from '../store/playerStore';
import { useSettingsStore } from '../store/settingsStore';
import { getMusicLrc } from '../api/music';
import { parseLyric, findCurrentLineIndex } from '../utils/lyricParser';

export function useLyric() {
  const lyricStore = useLyricStore();
  const playerStore = usePlayerStore();
  const showTranslation = useSettingsStore((s) => s.showLyricTranslation);
  const offsetMs = useSettingsStore(s => s.lyricOffsetMs);
  const fontSize = useSettingsStore(s => s.lyricSize);
  const currentTimeMs = playerStore.currentProgress * 1000 + offsetMs;
  const prevSongIdRef = useRef<number | string | null>(null);

  const loadLyric = useCallback(async (songId: number | string) => {
    const numId = Number(songId);
    const store = useLyricStore.getState();
    store.setLyric(null, null);
    if (!Number.isFinite(numId) || numId <= 0) {
      store.setIsLoading(false);
      return;
    }
    store.setIsLoading(true);
    try {
      const res = await getMusicLrc(numId);
      if (prevSongIdRef.current === songId && res?.data) {
        store.setLyric(parseLyric(res.data), numId);
      }
    } catch (e) {
      console.warn('Failed to load lyric:', e);
    } finally {
      if (prevSongIdRef.current === songId) store.setIsLoading(false);
    }
  }, []);

  const songId = playerStore.playMusic?.id ?? null;
  useEffect(() => {
    prevSongIdRef.current = songId;
    if (songId != null) loadLyric(songId);
    else {
      useLyricStore.getState().setLyric(null, null);
      useLyricStore.getState().setIsLoading(false);
    }
    return () => { prevSongIdRef.current = null; };
  }, [songId, loadLyric]);

  useEffect(() => {
    const lyric = lyricStore.lyric;
    if (!lyric || lyric.lrcTimeArray.length === 0) return;

    const newIndex = findCurrentLineIndex(lyric.lrcTimeArray, currentTimeMs);

    if (newIndex !== lyricStore.currentLineIndex) {
      lyricStore.setCurrentLineIndex(newIndex);
    }
  }, [currentTimeMs, lyricStore.lyric, lyricStore.currentLineIndex, lyricStore]);

  return {
    lyric: lyricStore.lyric,
    currentLineIndex: lyricStore.currentLineIndex,
    isLoading: lyricStore.isLoading,
    fontSize, currentTimeMs, offsetMs,
    showTranslation,
    loadLyric,
  };
}
