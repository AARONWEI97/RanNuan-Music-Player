import { useCallback, useState } from 'react';
import { Alert } from 'react-native';
import { changeSongSource } from './usePlayer';
import type { SongResult } from '../types';

export function useReparse() {
  const [reparseSong, setReparseSong] = useState<SongResult | null>(null);
  const [reparseVisible, setReparseVisible] = useState(false);
  const [reparsing, setReparsing] = useState(false);

  const handleOpenReparse = useCallback((song: SongResult) => {
    setReparseSong(song);
    setReparseVisible(true);
  }, []);

  const handleCloseReparse = useCallback(() => {
    setReparseVisible(false);
  }, []);

  const handleSelectSource = useCallback(async (source: string) => {
    if (!reparseSong) return;
    setReparsing(true);
    try {
      await changeSongSource(reparseSong, source);
      setReparseVisible(false);
    } catch (e) {
      Alert.alert('切换失败', e instanceof Error ? e.message : '请稍后再试');
    } finally {
      setReparsing(false);
    }
  }, [reparseSong]);

  return {
    reparseSong,
    reparseVisible,
    reparsing,
    handleOpenReparse,
    handleCloseReparse,
    handleSelectSource,
  };
}
