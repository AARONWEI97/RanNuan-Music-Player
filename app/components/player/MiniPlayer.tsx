import React, { useMemo, useRef } from 'react';
import { useReducedMotion } from 'react-native-reanimated';
import { Animated, PanResponder, View, Text, TouchableOpacity, StyleSheet, ActivityIndicator } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useAppTheme } from '../../theme/ThemeContext';
import { Spacing, BorderRadius } from '../../theme/spacing';
import { Typography } from '../../theme/typography';
import { usePlayerStore } from '../../store/playerStore';
import { usePlaylistStore } from '../../store/playlistStore';
import { usePlayer } from '../../hooks/usePlayer';
import { LinearGradient } from 'expo-linear-gradient';
import { useAlbumColors } from '../../hooks/useAlbumColors';
import NetworkImage from '../common/NetworkImage';

interface MiniPlayerProps {
  onPress?: () => void;
}

export default function MiniPlayer({ onPress }: MiniPlayerProps) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const playMusic = usePlayerStore((s) => s.playMusic);
  const isPlay = usePlayerStore((s) => s.isPlay);
  const isLoading = usePlayerStore((s) => s.isLoading);
  const currentProgress = usePlayerStore((s) => s.currentProgress);
  const duration = usePlayerStore((s) => s.duration);
  const setShowPlaylistDrawer = usePlaylistStore((s) => s.setShowPlaylistDrawer);
  const { togglePlayback, next, prev } = usePlayer();
  const coverUrl = playMusic?.picUrl || playMusic?.al?.picUrl;
  const { vibrant } = useAlbumColors(coverUrl);
  const reduceMotion = useReducedMotion();
  const drag = useRef(new Animated.ValueXY()).current;
  const reset = useMemo(() => () => {
    Animated.spring(drag, { toValue: { x: 0, y: 0 }, damping: 20, stiffness: 280, useNativeDriver: true }).start();
  }, [drag]);
  const gestures = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, { dx, dy }) => Math.abs(dx) > 14 || dy < -14,
    onPanResponderMove: (_, { dx, dy }) => {
      if (!reduceMotion) drag.setValue({ x: Math.max(-28, Math.min(28, dx / 4)), y: Math.min(0, Math.max(-32, dy / 3)) });
    },
    onPanResponderTerminate: reset,
    onPanResponderRelease: (_, { dx, dy }) => {
      reset();
      if (-dy > 36 && -dy > Math.abs(dx)) onPress?.();
      else if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) {
        if (dx < 0) next();
        else prev();
      }
    },
  }), [next, prev, onPress, drag, reset, reduceMotion]);

  if (!playMusic) return null;

  const artistName = playMusic.ar?.map((a) => a.name).join(' / ') || '未知歌手';
  const progressPercent = duration > 0 ? currentProgress / duration : 0;

  return (
    <Animated.View {...gestures.panHandlers} style={[styles.container, { transform: drag.getTranslateTransform() }]}>
      <LinearGradient pointerEvents="none" style={StyleSheet.absoluteFill}
        colors={[vibrant + '32', vibrant + '09']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} />
      {/* Progress bar — ultra-thin, spans full width */}
      <View style={styles.progressTrack}>
        <View style={[styles.progressFill, { width: `${Math.min(progressPercent * 100, 100)}%` }]} />
      </View>

      <View style={styles.content}>
        <TouchableOpacity style={styles.details} onPress={onPress} onLongPress={() => setShowPlaylistDrawer(true)}
          accessibilityRole="button" accessibilityLabel={'打开播放器，' + playMusic.name} activeOpacity={0.75}>
          <NetworkImage uri={coverUrl} style={styles.cover} placeholder={
            <View style={[styles.cover, { justifyContent: 'center', alignItems: 'center' }]}>
              <MaterialCommunityIcons name="paw" size={23} color={colors.primary} />
            </View>
          } />

          {/* Song info */}
          <View style={styles.info}>
            <Text style={styles.name} numberOfLines={1} ellipsizeMode="tail">
              {playMusic.name}
            </Text>
            <Text style={styles.artist} numberOfLines={1} ellipsizeMode="tail">
              {artistName}
            </Text>
          </View>
        </TouchableOpacity>

        {/* Play / Pause */}
        <TouchableOpacity accessibilityLabel={isPlay ? "暂停" : "播放"} onPress={togglePlayback} style={styles.controlBtn}>
          <View style={[styles.playBtnCircle, isPlay && styles.playBtnActive]}>
            {isLoading ? (
              <ActivityIndicator size="small" color={isPlay ? '#fff' : colors.primary} />
            ) : (
              <MaterialCommunityIcons
                name={isPlay ? 'pause' : 'play'}
                size={20}
                color={isPlay ? '#fff' : colors.primary}
                style={!isPlay ? { marginLeft: 2 } : undefined}
              />
            )}
          </View>
        </TouchableOpacity>

        {/* Next */}
        <TouchableOpacity accessibilityLabel="下一首" onPress={next} style={styles.controlBtn}>
          <MaterialCommunityIcons name="skip-next" size={22} color={colors.textSecondary} />
        </TouchableOpacity>

        {/* Playlist */}
        <TouchableOpacity accessibilityLabel="播放队列" onPress={() => setShowPlaylistDrawer(true)} style={styles.controlBtn}>
          <MaterialCommunityIcons name="playlist-music" size={20} color={colors.textSecondary} />
        </TouchableOpacity>
      </View>
    </Animated.View>
  );
}

function createStyles(colors: ReturnType<typeof useAppTheme>['colors']) {
  return StyleSheet.create({
    container: {
      backgroundColor: colors.miniPlayerBg,
      borderRadius: BorderRadius.lg,
      overflow: 'hidden',
      // Shadow
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.15,
      shadowRadius: 12,
      elevation: 6,
    },
    progressTrack: {
      height: 2,
      backgroundColor: 'rgba(255,255,255,0.06)',
    },
    progressFill: {
      height: 2,
      backgroundColor: colors.primary,
      borderRadius: 1,
    },
    details: { flexDirection: 'row', alignItems: 'center', flex: 1 },
    content: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: Spacing.md,
      paddingRight: Spacing.sm,
      paddingVertical: Spacing.sm,
    },
    cover: {
      width: 46,
      height: 46,
      borderRadius: BorderRadius.md,
      backgroundColor: colors.surfaceVariant,
    },
    info: {
      flex: 1,
      marginLeft: Spacing.md,
      marginRight: Spacing.sm,
    },
    name: {
      ...Typography.body2,
      color: colors.text,
      fontWeight: '600',
      marginBottom: 1,
    },
    artist: {
      ...Typography.caption,
      color: colors.textSecondary,
      fontSize: 11,
    },
    playBtnCircle: {
      width: 36,
      height: 36,
      borderRadius: 18,
      borderWidth: 1.5,
      borderColor: colors.primary,
      backgroundColor: 'transparent',
      justifyContent: 'center',
      alignItems: 'center',
    },
    playBtnActive: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    controlBtn: {
      width: 44, height: 44,
      justifyContent: 'center',
      alignItems: 'center',
    },
  });
}
