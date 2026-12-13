import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View, Pressable, StyleSheet } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useReducedMotion } from 'react-native-reanimated';
import { useSettingsStore } from '../../store/settingsStore';
import { formatTime } from '../../utils/format';
import { centeredLyric, lyricSeekSeconds, pullToCover } from '../../utils/lyricSelection';
import LyricLine from './LyricLine';
import type { MusicILyric } from '../../types';

interface LyricViewProps {
  lyric: MusicILyric | null;
  currentLineIndex: number;
  currentTimeMs: number;
  offsetMs: number;
  fontSize: number;
  showTranslation: boolean;
  isLoading: boolean;
  onPlayFrom: (seconds: number) => void;
  onExit: () => void;
}

export default function LyricView({
  lyric, currentLineIndex, currentTimeMs, offsetMs, fontSize, showTranslation,
  isLoading, onPlayFrom, onExit,
}: LyricViewProps) {
  const list = useRef<ScrollView>(null);
  const centers = useRef<number[]>([]);
  const [height, setHeight] = useState(0);
  const [target, setTarget] = useState<number | null>(null);
  const manual = useRef(false);
  const scrollY = useRef(0);
  const touch = useRef({ x: 0, y: 0, atTop: false, moved: false });
  const resumeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reduceMotion = useReducedMotion();
  const simplified = useSettingsStore(s => s.simpleLyrics);
  const romanization = useSettingsStore(s => s.showRomanization);
  const simple = reduceMotion || simplified;
  const focus = Math.max(0, currentLineIndex);
  const follow = useCallback(() => {
    const center = centers.current[focus];
    if (!manual.current && height && center != null) {
      list.current?.scrollTo({ y: Math.max(0, center - height / 2), animated: !simple });
    }
  }, [focus, height, simple]);

  const cancelTimer = useCallback(() => {
    if (resumeTimer.current) clearTimeout(resumeTimer.current);
    resumeTimer.current = null;
  }, []);
  const resume = useCallback(() => {
    cancelTimer();
    manual.current = false;
    setTarget(null);
  }, [cancelTimer]);
  useEffect(() => { follow(); }, [follow, target]);
  useEffect(() => cancelTimer, [cancelTimer]);

  const selectAt = (y: number) => {
    scrollY.current = y;
    if (manual.current) setTarget(centeredLyric(centers.current, y, height));
  };
  const endDrag = (y: number) => {
    if (!manual.current) return;
    selectAt(y);
    cancelTimer();
    resumeTimer.current = setTimeout(resume, 4000);
  };
  const exitOnTap = () => {
    if (!touch.current.moved) onExit();
  };

  if (isLoading || !lyric?.lrcArray.length) {
    return <Pressable style={styles.center} onPress={onExit} accessibilityRole="button" accessibilityHint="返回封面">
      <Text style={styles.hint}>{isLoading ? '歌词加载中…' : '暂无歌词'}</Text>
    </Pressable>;
  }

  return (
    <View style={styles.container} onLayout={e => setHeight(e.nativeEvent.layout.height)}>
      <ScrollView ref={list} showsVerticalScrollIndicator={false} scrollEventThrottle={16}
        decelerationRate="fast" contentInsetAdjustmentBehavior="never"
        onContentSizeChange={() => {
          if (manual.current) selectAt(scrollY.current);
          else follow();
        }}
        onTouchStart={({ nativeEvent: e }) => {
          touch.current = { x: e.pageX, y: e.pageY, atTop: scrollY.current <= 2, moved: false };
        }}
        onTouchMove={({ nativeEvent: e }) => {
          const t = touch.current;
          if (Math.abs(e.pageY - t.y) > 8 || Math.abs(e.pageX - t.x) > 8) t.moved = true;
        }}
        onTouchEnd={({ nativeEvent: e }) => {
          const t = touch.current;
          if (pullToCover(t.atTop, e.pageX - t.x, e.pageY - t.y)) {
            t.moved = true;
            onExit();
          }
        }}
        onScrollBeginDrag={e => {
          touch.current.moved = true;
          manual.current = true;
          cancelTimer();
          selectAt(e.nativeEvent.contentOffset.y);
        }}
        onScroll={e => {
          if (resumeTimer.current) endDrag(e.nativeEvent.contentOffset.y);
          else selectAt(e.nativeEvent.contentOffset.y);
        }}
        onScrollEndDrag={e => endDrag(e.nativeEvent.contentOffset.y)}
        onMomentumScrollEnd={e => endDrag(e.nativeEvent.contentOffset.y)}>
        {/* 把上下留白也放在可点击区域，文字和留白的轻点行为一致。 */}
        <Pressable accessible={false} onPress={exitOnTap} style={{ paddingVertical: Math.max(0, height / 2 - 24) }}>
          {lyric.lrcArray.map((line, i) => {
            const selected = i === target;
            const seconds = lyricSeekSeconds(lyric.lrcTimeArray[i], offsetMs);
            const active = target == null && i === currentLineIndex;
            return (
              <View key={i} style={[styles.row, selected && styles.selected]} onLayout={event => {
                const { y, height: rowHeight } = event.nativeEvent.layout;
                centers.current[i] = y + rowHeight / 2;
                if (i === focus) follow();
              }}>
                <LyricLine data={line} fontSize={fontSize} isActive={active} selected={selected}
                  simple={simple} showTranslation={showTranslation} showRomanization={romanization}
                  currentTimeMs={active ? currentTimeMs : 0} />
                {selected && <>
                  <Text style={styles.time} numberOfLines={1} adjustsFontSizeToFit>{formatTime(seconds)}</Text>
                  <Pressable style={styles.jump} accessibilityRole="button"
                    accessibilityLabel={'从 ' + formatTime(seconds) + ' 播放，' + line.text}
                    onPress={event => {
                      event.stopPropagation();
                      if (touch.current.moved) return;
                      resume();
                      onPlayFrom(seconds);
                    }}>
                    <MaterialCommunityIcons name="play" size={28} color="#fff" />
                  </Pressable>
                </>}
              </View>
            );
          })}
        </Pressable>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, overflow: 'hidden' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  hint: { color: '#ffffffbb', fontSize: 15 },
  row: { justifyContent: 'center' },
  selected: { backgroundColor: '#ffffff18', borderRadius: 12 },
  jump: { position: 'absolute', right: 0, width: 48, height: 48, justifyContent: 'center', alignItems: 'center' },
  time: { position: 'absolute', left: 4, width: 46, textAlign: 'center', color: '#fff',
    fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
});
