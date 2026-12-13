import React, { memo, useEffect, useState } from 'react';
import { Text, StyleSheet, View } from 'react-native';
import { usePlayerStore } from '../../store/playerStore';
import { getWordProgress } from '../../utils/lyricParser';
import type { ILyricText, IWordData } from '../../types';

interface LyricLineProps {
  data: ILyricText;
  isActive: boolean;
  currentTimeMs: number;
  fontSize: number;
  showTranslation: boolean;
  showRomanization: boolean;
  simple: boolean;
  selected: boolean;
}

function TimedWords({ words, time }: { words: IWordData[]; time: number }) {
  const playing = usePlayerStore(s => s.isPlay);
  const rate = usePlayerStore(s => s.playbackRate);
  const [clock, setClock] = useState(time);
  useEffect(() => {
    setClock(time);
    if (!playing) return;
    // 仅当前行在两次原生进度事件之间补帧，暂停、切行和隐藏歌词时停止。
    const start = Date.now();
    const timer = setInterval(() => setClock(time + Math.min(1000, Date.now() - start) * rate), 80);
    return () => clearInterval(timer);
  }, [time, playing, rate]);
  const { wordIndex, progress } = getWordProgress(words, clock);
  return <>{words.map((word, i) => {
    const opacity = i < wordIndex ? 1 : i === wordIndex ? 0.62 + 0.38 * progress : 0.42;
    return <Text key={i} style={{ color: 'rgba(255,255,255,' + opacity + ')' }}>{word.text}</Text>;
  })}</>;
}

export default memo(function LyricLine({
  data, isActive, currentTimeMs, fontSize, showTranslation, showRomanization, simple, selected,
}: LyricLineProps) {
  const secondary = {
    fontSize: fontSize - 3, lineHeight: Math.ceil(fontSize * 1.4),
    color: isActive ? '#ffffffd0' : '#ffffff73',
  };
  return (
    <View style={styles.row}>
      <Text style={{ textAlign: 'center', fontSize, lineHeight: Math.ceil(fontSize * 1.55),
        fontWeight: isActive || selected ? '700' : '500', color: isActive || selected ? '#fff' : '#ffffffa6' }}>
        {isActive && !simple && data.words?.length
          ? <TimedWords words={data.words} time={currentTimeMs} /> : data.text}
      </Text>
      {showRomanization && !!data.romanized && <Text style={[styles.sub, secondary]}>{data.romanized}</Text>}
      {showTranslation && !!data.trText && <Text style={[styles.sub, secondary]}>{data.trText}</Text>}
    </View>
  );
});

const styles = StyleSheet.create({
  row: { paddingHorizontal: 52, paddingVertical: 10, minHeight: 48, justifyContent: 'center' },
  sub: { textAlign: 'center', marginTop: 2 },
});
