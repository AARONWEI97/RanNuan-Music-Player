import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Dimensions,
  Easing,
  Image,
  Modal,
  PanResponder,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { useSettingsStore, type PlayerLayout } from '../store/settingsStore';
import { usePlayerStore } from '../store/playerStore';
import { sourceLabel } from '../services/SongSourceConfigManager';
import { usePlayer } from '../hooks/usePlayer';
import { usePlaylist } from '../hooks/usePlaylist';
import { useFavorite } from '../hooks/useFavorite';
import { pullToCover } from '../utils/lyricSelection';
import { useLyric } from '../hooks/useLyric';
import { useDownload } from '../hooks/useDownload';
import { useSongActionSheet } from '../hooks/useSongActionSheet';
import { useReparse } from '../hooks/useReparse';
import SourcePickerModal from '../components/player/SourcePickerModal';
import { useAppTheme } from '../theme/ThemeContext';
import { useAlbumColors } from '../hooks/useAlbumColors';
import { useDownloadStore } from '../store/downloadStore';
import LyricView from '../components/lyric/LyricView';
import { useReducedMotion } from 'react-native-reanimated';
import CommentList from '../components/comment/CommentList';
import SongActionSheet from '../components/music/SongActionSheet';
import { showToast } from '../components/ui/Toast';
import request from '../api/request';
import { PLAY_MODE_SEQUENTIAL, PLAY_MODE_LOOP, PLAY_MODE_SHUFFLE } from '../constants/config';

const { width: SCREEN_WIDTH } = Dimensions.get('window');
const DISC_SIZE = SCREEN_WIDTH * 0.78;
const CENTER_HUB = 28;
const layouts = [
  { id: 'immersive', name: '沉浸封面', icon: 'image-outline' },
  { id: 'classic', name: '经典黑胶', icon: 'album' },
  { id: 'pure', name: '极简', icon: 'circle-outline' },
  { id: 'lyrics', name: '歌词优先', icon: 'text-box-outline' },
] as const;

const PLAY_MODE_ICONS: Record<number, React.ComponentProps<typeof MaterialCommunityIcons>['name']> = {
  [PLAY_MODE_SEQUENTIAL]: 'repeat',
  [PLAY_MODE_LOOP]: 'repeat-once',
  [PLAY_MODE_SHUFFLE]: 'shuffle',
};

function formatTime(seconds: number): string {
  if (!seconds || seconds <= 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

// ═══════════════════ Custom Progress Bar ═══════════════════
function ProgressBar({
  value,
  max,
  accentColor,
  onSeek,
}: {
  value: number;
  max: number;
  accentColor: string;
  onSeek: (v: number) => void;
}) {
  const barWidth = useRef(0);
  const barX = useRef(0);
  const isDragging = useRef(false);
  // ★ 松手后短暂屏蔽 prop 同步，等 seek 完成再恢复
  const cooldownUntil = useRef(0);

  // Animated fill width (0–1) — drives both fill bar and thumb position
  const fillAnim = useRef(new Animated.Value(0)).current;

  // Sync to actual progress — no animation, instant setValue
  const percentage = max > 0 ? Math.min(value / max, 1) : 0;

  useEffect(() => {
    if (isDragging.current) return;
    if (Date.now() < cooldownUntil.current) return;
    fillAnim.setValue(percentage);
  }, [percentage, fillAnim]);

  // Pre-calc layout width once
  const onLayout = useCallback((e: any) => {
    barWidth.current = e.nativeEvent.layout.width;
  }, []);

  const panResponder = useMemo(() => PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gs) => Math.abs(gs.dx) > 0,
      onPanResponderGrant: (evt) => {
        isDragging.current = true;
        // 子元素不参与命中，locationX 始终相对整个进度条。
        barX.current = evt.nativeEvent.pageX - evt.nativeEvent.locationX;
        // ★ 立即响应点击位置
        const pct = Math.max(0, Math.min((evt.nativeEvent.pageX - barX.current) / (barWidth.current || 1), 1));
        fillAnim.setValue(pct);
      },
      onPanResponderMove: (evt) => {
        if (barWidth.current <= 0) return;
        const pct = Math.max(0, Math.min((evt.nativeEvent.pageX - barX.current) / barWidth.current, 1));
        fillAnim.setValue(pct);
      },
      onPanResponderRelease: (evt) => {
        isDragging.current = false;
        if (barWidth.current <= 0) return;
        const pct = Math.max(0, Math.min((evt.nativeEvent.pageX - barX.current) / barWidth.current, 1));
        fillAnim.setValue(pct);
        cooldownUntil.current = Date.now() + 400; // block prop sync while seeking
        onSeek(pct * max);
      },
      onPanResponderTerminate: () => {
        isDragging.current = false;
      },
  }), [fillAnim, max, onSeek]);

  // Interpolate fill width (0%–100%) and thumb left
  const fillPct = fillAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0%', '100%'],
    extrapolate: 'clamp',
  });

  const thumbLeft = fillAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0%', '100%'],
    extrapolate: 'clamp',
  });

  return (
    <View
      style={styles.progressContainer}
      onLayout={onLayout}
      {...panResponder.panHandlers}
    >
      {/* Track */}
      <View pointerEvents="none" style={styles.progressTrack}>
        {/* Fill — driven by Animated.Value */}
        <Animated.View style={[styles.progressFill, { width: fillPct, backgroundColor: accentColor }]} />
        {/* Thumb — driven by Animated.Value */}
        <Animated.View
          style={[
            styles.progressThumb,
            {
              left: thumbLeft,
              backgroundColor: accentColor,
              shadowColor: accentColor,
            },
          ]}
        />
      </View>
    </View>
  );
}

// ═══════════════════ Main Component ═══════════════════
export default function PlayerScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { colors } = useAppTheme();
  const { playSong, togglePlayback, next, prev, seekTo, playFromLyric, isPlay, playMusic, currentProgress, duration } = usePlayer();
  const { playMode, togglePlayMode, playList, setShowPlaylistDrawer } = usePlaylist();
  const playListCount = playList.length;
  const { isFavorite, toggleFavorite } = useFavorite();
  const { lyric, currentLineIndex, isLoading, fontSize, showTranslation, currentTimeMs, offsetMs } = useLyric();
  const { download, checkDownloaded } = useDownload();
  const { reparseSong, reparseVisible, handleOpenReparse, handleCloseReparse, handleSelectSource } = useReparse();
  const { actionSong, showSheet, actionItems, handlePress: handleSongMore, handleClose: handleSheetClose } = useSongActionSheet({ onPlay: playSong, onReparse: handleOpenReparse });

  const romanization = useSettingsStore(s => s.showRomanization);
  const layout = useSettingsStore((s) => s.playerLayout);
  const setLayout = useSettingsStore((s) => s.setPlayerLayout);
  const activeSource = usePlayerStore((s) => s.activeSource);
  const [showLayouts, setShowLayouts] = useState(false);
  const [showLyric, setShowLyric] = useState(layout === 'lyrics');
  const reduceMotion = useReducedMotion();
  const { width, height } = useWindowDimensions();
  const compact = height - insets.top - insets.bottom < 630;
  const [previewArt, setPreviewArt] = useState(false);
  const coverSize = Math.max(100, Math.min(width - 60, height - insets.top - insets.bottom - 380, 460));
  const chooseLayout = (value: PlayerLayout) => {
    setLayout(value);
    setShowLyric(value === 'lyrics');
    setShowLayouts(false);
  };
  const [showComments, setShowComments] = useState(false);
  const [prevSongId, setPrevSongId] = useState<string | number | null>(null);
  const [downloadState, setDownloadState] = useState<'idle' | 'downloading' | 'done'>('idle');
  const [commentCount, setCommentCount] = useState(0);

  // ★ Track download progress for current song
  const downloadTask = useDownloadStore((s) =>
    playMusic ? s.tasks.find((t) => String(t.song.id) === String(playMusic.id)) : null
  );

  // ── Dynamic album colors ──
  const albumArtUrl = playMusic?.picUrl || playMusic?.al?.picUrl || '';
  const albumColors = useAlbumColors(albumArtUrl);

  const exitLyrics = useCallback(() => setShowLyric(false), []);
  const lyricHeaderGesture = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, { dx, dy }) => dy > 12 && dy > Math.abs(dx) * 1.5,
    onPanResponderRelease: (_, { dx, dy }) => { if (pullToCover(true, dx, dy)) exitLyrics(); },
  }), [exitLyrics]);
  useFocusEffect(useCallback(() => {
    if (!showLyric || !playMusic) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      exitLyrics();
      return true;
    });
    return () => subscription.remove();
  }, [showLyric, playMusic, exitLyrics]));
  useEffect(() => {
    navigation.setOptions({ gestureEnabled: !showLyric });
  }, [navigation, showLyric]);

  // ═══ Album Art Rotation ═══
  const spinValue = useRef(new Animated.Value(0)).current;
  const spinAnim = useRef<Animated.CompositeAnimation | null>(null);

  const startSpinAnimation = useCallback(() => {
    spinAnim.current?.stop();
    spinAnim.current = Animated.loop(
      Animated.timing(spinValue, {
        toValue: 1,
        duration: 25000,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    );
    spinAnim.current.start();
  }, [spinValue]);

  useEffect(() => {
    if (!reduceMotion && isPlay && !showLyric && layout === 'classic') {
      startSpinAnimation();
    } else {
      spinAnim.current?.stop();
    }
    return () => { spinAnim.current?.stop(); };
  }, [isPlay, showLyric, startSpinAnimation, layout, reduceMotion]);

  const spin = spinValue.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  // ═══ Cover Transition Animation ═══
  const coverScale = useRef(new Animated.Value(1)).current;
  const coverOpacity = useRef(new Animated.Value(1)).current;
  const transitionRef = useRef(false);

  useEffect(() => {
    const currentId = playMusic?.id;
    if (!reduceMotion && currentId && prevSongId !== null && prevSongId !== currentId && !transitionRef.current) {
      transitionRef.current = true;
      coverOpacity.setValue(1);
      coverScale.setValue(1);

      Animated.parallel([
        Animated.timing(coverScale, { toValue: 0.85, duration: 180, easing: Easing.out(Easing.ease), useNativeDriver: true }),
        Animated.timing(coverOpacity, { toValue: 0.3, duration: 180, easing: Easing.out(Easing.ease), useNativeDriver: true }),
      ]).start(() => {
        setPrevSongId(currentId);
        Animated.parallel([
          Animated.spring(coverScale, { toValue: 1, friction: 6, tension: 80, useNativeDriver: true }),
          Animated.timing(coverOpacity, { toValue: 1, duration: 350, easing: Easing.out(Easing.ease), useNativeDriver: true }),
        ]).start(() => {
          transitionRef.current = false;
        });
      });
      return;
    }
    if (currentId && prevSongId === null) {
      setPrevSongId(currentId);
    }
  }, [playMusic?.id, prevSongId, coverOpacity, coverScale, reduceMotion]);

  // ═══ Play Button Breath Glow ═══
  const glowAnim = useRef(new Animated.Value(0.35)).current;
  const glowAnim2 = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (isPlay && !reduceMotion) {
      const loop1 = Animated.loop(
        Animated.sequence([
          Animated.timing(glowAnim, { toValue: 1, duration: 1500, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
          Animated.timing(glowAnim, { toValue: 0.35, duration: 1500, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        ])
      );
      const loop2 = Animated.loop(
        Animated.sequence([
          Animated.timing(glowAnim2, { toValue: 1, duration: 2200, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
          Animated.timing(glowAnim2, { toValue: 0, duration: 2200, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        ])
      );
      loop1.start();
      loop2.start();
      return () => { loop1.stop(); loop2.stop(); };
    } else {
      glowAnim.setValue(0.35);
      glowAnim2.setValue(0);
    }
  }, [isPlay, glowAnim, glowAnim2, reduceMotion]);

  // ═══ Rainbow shimmer (subtle, rotates opposite direction) ═══
  const shimmerAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduceMotion || !isPlay || layout !== 'classic' || showLyric) return;
    const loop = Animated.loop(
      Animated.timing(shimmerAnim, { toValue: 1, duration: 8000, easing: Easing.linear, useNativeDriver: true })
    );
    loop.start();
    return () => loop.stop();
  }, [isPlay, layout, showLyric, shimmerAnim, reduceMotion]);
  const shimmerRotate = shimmerAnim.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  // ── Lyric page fade ──
  const lyricFadeAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(lyricFadeAnim, {
      toValue: showLyric ? 1 : 0, duration: reduceMotion ? 0 : 280, easing: Easing.inOut(Easing.ease), useNativeDriver: true,
    }).start();
  }, [showLyric, lyricFadeAnim, reduceMotion]);

  const localFile = !!playMusic?.localUri;
  const isFav = playMusic && !localFile ? isFavorite(Number(playMusic.id)) : false;
  const isDownloaded = playMusic ? checkDownloaded(playMusic.id) : false;

  const artistName = useMemo(() => {
    if (!playMusic?.ar) return '未知歌手';
    return playMusic.ar.map((a) => a.name).join(' / ');
  }, [playMusic]);

  const accentColor = albumColors.accent;
  const quality = useSettingsStore(s => s.musicQuality);
  const qualityLabel = ({ standard: '标准', higher: '较高', exhigh: '极高', lossless: '无损' } as Record<string, string>)[quality];

  const handleToggleFavorite = useCallback(() => {
    if (playMusic && !playMusic.localUri) toggleFavorite(Number(playMusic.id));
  }, [playMusic, toggleFavorite]);

  const singleTap = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (singleTap.current) clearTimeout(singleTap.current);
    singleTap.current = null;
  }, [playMusic?.id, layout]);
  const tapArt = () => {
    if (localFile) { setShowLyric(true); return; }
    if (singleTap.current) {
      clearTimeout(singleTap.current);
      singleTap.current = null;
      if (!isFav) handleToggleFavorite();
    } else {
      singleTap.current = setTimeout(() => { singleTap.current = null; setShowLyric(true); }, 250);
    }
  };
  const zoomArt = albumArtUrl ? () => setPreviewArt(true) : undefined;
  const handleSeekTo = useCallback((timeSec: number) => seekTo(timeSec), [seekTo]);

  const toggleShowLyric = useCallback(() => setShowLyric((p) => !p), []);

  // ★ Sync download state with store
  useEffect(() => {
    if (!playMusic) { setDownloadState('idle'); return; }
    if (isDownloaded) { setDownloadState('done'); return; }
    if (downloadTask?.status === 'downloading' || downloadTask?.status === 'pending') {
      setDownloadState('downloading');
    } else if (downloadTask?.status === 'completed') {
      setDownloadState('done');
      showToast({ title: '下载完成', message: `「${playMusic.name}」已下载到本地`, type: 'success' });
    } else {
      setDownloadState('idle');
    }
  }, [playMusic, isDownloaded, downloadTask?.status]);

  // 本地文件没有线上歌曲 ID，也不能沿用上一首的评论数。
  useEffect(() => {
    setPreviewArt(false);
    setCommentCount(0);
    setShowComments(false);
    if (!playMusic?.id || localFile) return;
    let cancelled = false;
    request.get('/comment/music', { params: { id: playMusic.id, limit: 0 } })
      .then((res: any) => { if (!cancelled) setCommentCount(res?.data?.total || 0); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [playMusic?.id, localFile]);

  const handleDownload = useCallback(() => {
    if (playMusic && !playMusic.localUri && !isDownloaded && downloadState !== 'downloading') {
      download(playMusic);
      setDownloadState('downloading');
      showToast({ title: '已加入下载队列', message: `正在下载「${playMusic.name}」`, type: 'info' });
    }
  }, [playMusic, isDownloaded, downloadState, download]);

  // 交给原生导航完成一次收起动画，避免页面和导航各自向下滑动。
  const handleGoBack = useCallback(() => {
    if (navigation.canGoBack()) navigation.goBack();
  }, [navigation]);

  const queueGesture = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, { dx, dy }) => dy < -16 && -dy > Math.abs(dx) * 1.5,
    onPanResponderRelease: (_, { dy }) => { if (dy < -40) setShowPlaylistDrawer(true); },
  }), [setShowPlaylistDrawer]);

  const artworkGesture = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, { dx, dy }) => Math.abs(dx) > 14 || dy > 14,
    onPanResponderRelease: (_, { dx, dy }) => {
      if (dy > 64 && dy > Math.abs(dx)) handleGoBack();
      else if (Math.abs(dx) > 54 && Math.abs(dx) > Math.abs(dy)) {
        if (dx < 0) next();
        else prev();
      }
    },
  }), [next, prev, handleGoBack]);

  // ── Empty player ──
  if (!playMusic) {
    return (
      <Animated.View style={styles.container}>
        <View style={StyleSheet.absoluteFill}>
          <Image source={require('../../assets/dog-theme/A_dreamy__warm_abstract_backgr_2026-05-18T07-11-30.png')} style={StyleSheet.absoluteFill} resizeMode="cover" />
          <LinearGradient colors={['rgba(0,0,0,0.5)', 'rgba(0,0,0,0.75)', 'rgba(0,0,0,0.9)']} style={StyleSheet.absoluteFill} />
        </View>
        <View style={[styles.header, { paddingTop: insets.top }]}>
          <TouchableOpacity onPress={handleGoBack} style={styles.headerBtn}>
            <MaterialCommunityIcons name="chevron-down" size={28} color="#ffffff" />
          </TouchableOpacity>
        </View>
        <View style={styles.emptyContainer}>
          <MaterialCommunityIcons name="paw" size={64} color="rgba(255,255,255,0.25)" />
          <Text style={styles.emptyText}>暂无播放</Text>
        </View>
      </Animated.View>
    );
  }

  return (
    <Animated.View style={styles.container}>
      {/* ═══ Dynamic Color Background ═══ */}
      <View style={StyleSheet.absoluteFill}>
        {albumArtUrl ? (
          <Image source={{ uri: albumArtUrl }} style={StyleSheet.absoluteFill} resizeMode="cover" blurRadius={80} />
        ) : (
          <Image source={require('../../assets/dog-theme/A_dreamy__warm_abstract_backgr_2026-05-18T07-11-30.png')} style={StyleSheet.absoluteFill} resizeMode="cover" />
        )}
        {/* Dynamic gradient overlay using extracted colors */}
        <LinearGradient
          colors={[
            albumColors.dark + 'CC',
            albumColors.dark + '99',
            albumColors.muted + '88',
            'rgba(0,0,0,0.85)',
          ]}
          locations={[0, 0.35, 0.65, 1]}
          style={StyleSheet.absoluteFill}
        />
        {/* Vignette for depth */}
        <LinearGradient
          colors={['rgba(0,0,0,0.3)', 'transparent', 'rgba(0,0,0,0.5)']}
          locations={[0, 0.25, 1]}
          style={StyleSheet.absoluteFill}
        />
      </View>

      {layout === 'pure' && <View style={[StyleSheet.absoluteFill, { backgroundColor: '#171719' }]} />}

      {/* ═══ Header ═══ */}
      <View {...(showLyric ? lyricHeaderGesture.panHandlers : {})} style={[styles.header, { paddingTop: insets.top }]}>
        <TouchableOpacity onPress={showLyric ? exitLyrics : handleGoBack} style={styles.headerBtn}
          accessibilityLabel={showLyric ? '返回封面' : '收起播放器'}>
          <MaterialCommunityIcons name="chevron-down" size={24} color="rgba(255,255,255,0.9)" />
        </TouchableOpacity>
        <TouchableOpacity style={styles.headerCenter} onPress={() => setShowLayouts(true)}
          accessibilityRole="button" accessibilityLabel="切换播放器样式">
          <View style={styles.layoutLabel}>
            <MaterialCommunityIcons name="paw" size={14} color="#ffffffae" />
            <Text style={styles.headerTitle}>{layouts.find((item) => item.id === layout)?.name}</Text>
            <MaterialCommunityIcons name="chevron-down" size={16} color="#ffffffae" />
          </View>
        </TouchableOpacity>
        <TouchableOpacity style={styles.headerBtn} accessibilityLabel="更多操作"
          onPress={() => handleSongMore(playMusic, 0)}>
          <MaterialCommunityIcons name="dots-horizontal" size={22} color="#fff" />
        </TouchableOpacity>
      </View>

      {/* ═══ Content Area ═══ */}
      {showLyric ? (
        <Animated.View style={[styles.lyricPageWrap, { opacity: lyricFadeAnim }]}>
          <View {...lyricHeaderGesture.panHandlers}>
            <View style={styles.lyricHeading}>
              <TouchableOpacity onPress={exitLyrics} style={styles.lyricSummary} accessibilityLabel="返回封面">
                {!!albumArtUrl && <Image source={{ uri: albumArtUrl }} style={styles.lyricArt} />}
                <View style={{ flex: 1 }}>
                  <Text numberOfLines={1} style={styles.headerTitle}>{playMusic.name}</Text>
                  <Text numberOfLines={1} style={styles.headerSubtitle}>{artistName}</Text>
                </View>
              </TouchableOpacity>
              {lyric?.lrcArray.some(line => line.trText) && (
                <TouchableOpacity accessibilityLabel="显示翻译" accessibilityState={{ selected: showTranslation }}
                  style={styles.lyricSwitch} onPress={() => useSettingsStore.getState().setShowLyricTranslation(!showTranslation)}>
                  <Text style={{ color: showTranslation ? '#fff' : '#ffffff80' }}>译</Text>
                </TouchableOpacity>
              )}
              {lyric?.lrcArray.some(line => line.romanized) && (
                <TouchableOpacity accessibilityLabel="显示音译" accessibilityState={{ selected: romanization }}
                  style={styles.lyricSwitch} onPress={() => useSettingsStore.setState({ showRomanization: !romanization })}>
                  <Text style={{ color: romanization ? '#fff' : '#ffffff80' }}>音</Text>
                </TouchableOpacity>
              )}
            </View>
            <TouchableOpacity onPress={exitLyrics} style={styles.lyricHint} accessibilityRole="button">
              <MaterialCommunityIcons name="chevron-down" size={16} color="#ffffffd9" />
              <Text style={styles.lyricHintText} numberOfLines={1} adjustsFontSizeToFit>轻点歌词区或在此下滑返回封面</Text>
            </TouchableOpacity>
          </View>
          <LyricView key={String(playMusic.id)} offsetMs={offsetMs}
            lyric={lyric} currentLineIndex={currentLineIndex} currentTimeMs={currentTimeMs}
            fontSize={fontSize} showTranslation={showTranslation} isLoading={isLoading}
            onPlayFrom={seconds => playFromLyric(playMusic.id, seconds)} onExit={exitLyrics}
          />
        </Animated.View>
      ) : (
        <Animated.View {...artworkGesture.panHandlers} style={[styles.contentArea, { opacity: lyricFadeAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) }]}>
          {layout === 'classic' ? (
            <TouchableOpacity style={[styles.discContainer, { transform: [{ scale: Math.min(1, coverSize / (DISC_SIZE + 32)) }] }]} activeOpacity={1} onPress={tapArt} onLongPress={zoomArt}>
              {/* ═══ Picture Disc Vinyl — full-cover album art ═══ */}
              <View style={styles.discOuter}>
                {/* Outer glow ring — pulsing with accent color */}
                <Animated.View style={[styles.discGlow, { opacity: isPlay ? glowAnim : 0.08, shadowColor: accentColor }]} />

                {/* Rotating disc */}
                <Animated.View style={[styles.discBody, { transform: [{ rotate: spin }] }]}>
                  {/* Album art fills the ENTIRE disc */}
                  {albumArtUrl ? <Image source={{ uri: albumArtUrl }} style={styles.discCover} resizeMode="cover" />
                    : <MaterialCommunityIcons name="paw" size={78} color="#ffffff60" />}

                  {/* Subtle vinyl groove rings overlay */}
                  <View style={styles.grooveOuter} />
                  <View style={styles.grooveMid1} />
                  <View style={styles.grooveMid2} />
                  <View style={styles.grooveInner} />

                  {/* Rainbow shimmer arc — subtle iridescent effect */}
                  <Animated.View style={[styles.shimmerArc, { transform: [{ rotate: shimmerRotate }] }]}>
                    <LinearGradient
                      colors={['transparent', 'rgba(255,150,200,0.06)', 'rgba(100,180,255,0.07)', 'rgba(150,255,150,0.04)', 'transparent']}
                      start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
                      style={StyleSheet.absoluteFill}
                    />
                  </Animated.View>

                  {/* Center hub / spindle */}
                  <View style={styles.centerHub}>
                    <View style={styles.centerHubRing} />
                    <View style={styles.centerHubDot} />
                  </View>
                </Animated.View>
              </View>

              <View style={styles.tapHintRow}>
                <MaterialCommunityIcons name="text-box-outline" size={13} color="rgba(255,255,255,0.35)" />
                <Text style={styles.tapHintText}>轻触查看歌词</Text>
              </View>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity onPress={tapArt} onLongPress={zoomArt} activeOpacity={0.9} accessibilityLabel="查看歌词">
              <Animated.View style={[styles.squareArt, {
                width: layout === 'pure' ? coverSize * 0.68 : coverSize,
                aspectRatio: 1, opacity: coverOpacity, transform: [{ scale: coverScale }],
                borderRadius: layout === 'pure' ? 8 : 24,
              }]}>
                {albumArtUrl ? <Image source={{ uri: albumArtUrl }} resizeMode="cover"
                  style={[StyleSheet.absoluteFill, { borderRadius: layout === 'pure' ? 8 : 24 }]} />
                  : <MaterialCommunityIcons name="paw" size={56} color="#ffffff80" />}
              </Animated.View>
            </TouchableOpacity>
          )}
        </Animated.View>
      )}

      {/* ═══ Song Info ═══ */}
      {!showLyric && (
        <View style={styles.songInfoSection}>
          <Text style={styles.songName} numberOfLines={1}>{playMusic.name}</Text>
          <Text style={styles.artistNameText} numberOfLines={1}>{artistName}</Text>
        </View>
      )}

      {/* ═══ Bottom Control Panel — Frosted Glass ═══ */}
      <View style={[styles.controlPanel, { paddingBottom: insets.bottom + 8, backgroundColor: showLyric ? '#090a1059' : layout === 'classic' ? albumColors.dark + 'AA' : 'transparent' }]}>
        <View style={[styles.panelTopLine, { backgroundColor: accentColor + '30' }]} />

        {/* ── Custom Progress Bar ── */}
        <View style={styles.progressSection}>
          <ProgressBar value={currentProgress} max={duration > 0 ? duration : 1} accentColor={showLyric ? '#fff' : accentColor} onSeek={handleSeekTo} />
          <View style={styles.timeRow}>
            <Text style={styles.timeText}>{formatTime(currentProgress)}</Text>
            {!localFile && activeSource !== 'local' && qualityLabel && <Text style={styles.timeText}>音质偏好 · {qualityLabel}</Text>}
            <Text style={styles.timeText}>{formatTime(duration)}</Text>
          </View>
        </View>

        {/* ── Main Controls ── */}
        <View {...queueGesture.panHandlers} style={[styles.controlsRow, { paddingHorizontal: Math.min(32, Math.max(4, (width - 264) / 2)), marginTop: compact ? 2 : 14 }]}>
          {/* Play Mode */}
          <TouchableOpacity style={styles.sideBtn} onPress={togglePlayMode} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <MaterialCommunityIcons name={PLAY_MODE_ICONS[playMode] || 'repeat'} size={20} color="rgba(255,255,255,0.55)" />
          </TouchableOpacity>

          {/* Previous */}
          <TouchableOpacity style={styles.skipBtn} onPress={prev} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <MaterialCommunityIcons name="skip-previous" size={30} color="rgba(255,255,255,0.85)" />
          </TouchableOpacity>

          {/* Play / Pause — Double-layer glow */}
          <TouchableOpacity style={styles.playBtnContainer} onPress={togglePlayback} activeOpacity={0.85}>
            {/* Outer diffuse glow */}
            <Animated.View style={[styles.playBtnGlowOuter, { opacity: glowAnim2, backgroundColor: accentColor }]} />
            {/* Inner pulse glow */}
            <Animated.View style={[styles.playBtnGlowInner, { opacity: isPlay ? glowAnim : 0.1, backgroundColor: accentColor }]} />
            {/* Button body */}
            <View style={[styles.playBtnInner, { backgroundColor: accentColor }]}>
              <MaterialCommunityIcons name={isPlay ? 'pause' : 'play'} size={36} color="#fff" style={{ marginLeft: isPlay ? 0 : 3 }} />
            </View>
          </TouchableOpacity>

          {/* Next */}
          <TouchableOpacity style={styles.skipBtn} onPress={next} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <MaterialCommunityIcons name="skip-next" size={30} color="rgba(255,255,255,0.85)" />
          </TouchableOpacity>

          {/* Favorite */}
          {localFile ? <View style={styles.sideBtn} /> : <TouchableOpacity style={styles.sideBtn} onPress={handleToggleFavorite} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <MaterialCommunityIcons name={isFav ? 'heart' : 'heart-outline'} size={21} color={isFav ? '#ff7087' : '#ffffffbc'} />
          </TouchableOpacity>}
        </View>

        {/* ── Bottom Actions ── */}
        <View {...queueGesture.panHandlers} style={[styles.actionBar, { paddingHorizontal: width < 375 ? 6 : 16, marginTop: compact ? 2 : 14, borderTopColor: accentColor + '20' }]}>
          {!localFile && (
            <TouchableOpacity
              style={styles.actionItem}
              onPress={handleDownload}
              disabled={downloadState === 'downloading' || downloadState === 'done'}
            >
              {downloadState === 'downloading' ? (
                <ActivityIndicator size={16} color="#fff" />
              ) : (
                <MaterialCommunityIcons
                  name={downloadState === 'done' ? 'check-circle' : 'download-outline'}
                  size={18}
                  color={downloadState === 'done' ? '#91efbc' : '#ffffffcc'}
                />
              )}
              <Text style={[styles.actionLabel, downloadState === 'done' && { color: '#91efbc' }]}>
                {downloadState === 'downloading' ? '下载中' : downloadState === 'done' ? '已下载' : '下载'}
              </Text>
            </TouchableOpacity>
          )}

          {/* Lyrics / Cover toggle */}
          <TouchableOpacity style={[styles.actionItem, showLyric && styles.coverAction]} onPress={toggleShowLyric}
            accessibilityRole="button" accessibilityLabel={showLyric ? '返回封面' : '查看歌词'}>
            <MaterialCommunityIcons name={showLyric ? 'image-outline' : 'text-box-outline'} size={19} color="#fff" />
            <Text style={[styles.actionLabel, { color: '#fff', fontWeight: '600' }]}>{showLyric ? '封面' : '歌词'}</Text>
          </TouchableOpacity>

          {!localFile && (
            <TouchableOpacity style={styles.actionItem} onPress={() => setShowComments(true)}>
              <View>
                <MaterialCommunityIcons name="comment-text-outline" size={18} color="#ffffffcc" />
                {commentCount > 0 && (
                  <View style={[styles.badge, { backgroundColor: accentColor }]}>
                    <Text style={styles.badgeText}>{commentCount > 99 ? '99+' : commentCount}</Text>
                  </View>
                )}
              </View>
              <Text style={styles.actionLabel}>评论</Text>
            </TouchableOpacity>
          )}

          {/* Playlist — with count badge */}
          <TouchableOpacity style={styles.actionItem} onPress={() => setShowPlaylistDrawer(true)}>
            <View>
              <MaterialCommunityIcons name="playlist-music" size={18} color="#ffffffcc" />
              {playListCount > 0 && (
                <View style={[styles.badge, { backgroundColor: accentColor }]}>
                  <Text style={styles.badgeText}>{playListCount > 99 ? '99+' : playListCount}</Text>
                </View>
              )}
            </View>
            <Text style={styles.actionLabel}>队列</Text>
          </TouchableOpacity>

          <TouchableOpacity style={[styles.actionItem, { flex: 1.5 }]} onPress={() => handleOpenReparse(playMusic)}
            accessibilityLabel={'播放音源，' + sourceLabel(activeSource)} accessibilityRole="button">
            <MaterialCommunityIcons name="access-point" size={19} color="#ffffffd0" />
            <Text style={styles.actionLabel} numberOfLines={1} adjustsFontSizeToFit>
              {activeSource ? '音源 · ' + sourceLabel(activeSource) : '音源'}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      <Modal visible={previewArt && !!albumArtUrl} transparent animationType="fade" onRequestClose={() => setPreviewArt(false)}>
        <TouchableOpacity style={styles.container} activeOpacity={1} onPress={() => setPreviewArt(false)} accessibilityLabel="关闭封面大图">
          <Image source={{ uri: albumArtUrl }} style={{ flex: 1 }} resizeMode="contain" />
        </TouchableOpacity>
      </Modal>

      <Modal visible={showLayouts} transparent animationType="fade" onRequestClose={() => setShowLayouts(false)}>
        <View style={styles.layoutOverlay}>
          <TouchableOpacity style={StyleSheet.absoluteFill} onPress={() => setShowLayouts(false)} />
          <View style={[styles.layoutSheet, { paddingBottom: insets.bottom + 16 }]}>
            <Text style={styles.songName}>播放器样式</Text>
            {layouts.map((item) => (
              <TouchableOpacity key={item.id} style={styles.layoutOption} onPress={() => chooseLayout(item.id)}
                accessibilityRole="radio" accessibilityState={{ checked: layout === item.id }}>
                <MaterialCommunityIcons name={item.icon} size={22} color="#fff" />
                <Text style={[styles.headerTitle, { flex: 1 }]}>{item.name}</Text>
                {layout === item.id && <MaterialCommunityIcons name="check" size={22} color="#ffd18c" />}
              </TouchableOpacity>
            ))}
          </View>
        </View>
      </Modal>


      {/* ★ Three-dot menu action sheet */}
      <SongActionSheet visible={showSheet} song={actionSong} actions={actionItems} onClose={handleSheetClose} />
      <SourcePickerModal song={reparseSong} visible={reparseVisible} onClose={handleCloseReparse} onSelectSource={handleSelectSource} />
      
      {/* ── 歌曲评论弹窗 ── */}
      <Modal visible={showComments} animationType="slide" onRequestClose={() => setShowComments(false)}>
        <View style={[styles.commentModal, { backgroundColor: colors.background }]}>
          <View style={[styles.commentHeader, { paddingTop: insets.top }]}>
            <TouchableOpacity onPress={() => setShowComments(false)}>
              <MaterialCommunityIcons name="chevron-left" size={26} color={colors.text} />
            </TouchableOpacity>
            <Text style={[styles.commentTitle, { color: colors.text }]}>歌曲评论</Text>
            <View style={{ width: 40 }} />
          </View>
          <CommentList songId={Number(playMusic?.id ?? 0)} type="music" />
        </View>
      </Modal>
    </Animated.View>
  );
}

// ═══════════════════ Styles ═══════════════════
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },

  // ── Header ──
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 6, zIndex: 10 },
  headerBtn: { width: 44, height: 44, borderRadius: 12, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.06)', borderWidth: 0.5, borderColor: 'rgba(255,255,255,0.08)' },
  headerCenter: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 44 },
  layoutLabel: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  layoutOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#0007' },
  layoutSheet: { backgroundColor: '#242326', padding: 22, borderTopLeftRadius: 26, borderTopRightRadius: 26 },
  layoutOption: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 54 },
  lyricHeading: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 26, paddingVertical: 8, gap: 12 },
  lyricSummary: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  lyricHint: { minHeight: 30, paddingHorizontal: 16, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 3 },
  lyricHintText: { fontSize: 12, color: '#ffffffd9', flexShrink: 1 },
  lyricSwitch: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 19, backgroundColor: '#ffffff12' },
  lyricArt: { width: 44, height: 44, borderRadius: 9 },
  squareArt: { alignSelf: 'center', backgroundColor: '#232225', alignItems: 'center', justifyContent: 'center',
    elevation: 10, shadowColor: '#000', shadowOpacity: 0.34, shadowRadius: 22, shadowOffset: { width: 0, height: 10 } },
  headerTitle: { fontSize: 15, fontWeight: '700', color: 'rgba(255,255,255,0.95)', letterSpacing: 0.4 },
  headerSubtitle: { fontSize: 11, marginTop: 1, color: 'rgba(255,255,255,0.4)', letterSpacing: 0.3 },
  emptyContainer: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 },
  emptyText: { fontSize: 15, color: 'rgba(255,255,255,0.3)', letterSpacing: 1 },

  // ── Picture Disc Vinyl ──
  contentArea: { flex: 1, justifyContent: 'center', zIndex: 5 },
  discContainer: { alignItems: 'center', justifyContent: 'center' },
  discOuter: { width: DISC_SIZE + 44, height: DISC_SIZE + 44, alignItems: 'center', justifyContent: 'center' },
  discGlow: {
    position: 'absolute', width: DISC_SIZE + 60, height: DISC_SIZE + 60, borderRadius: (DISC_SIZE + 60) / 2,
    shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0.5, shadowRadius: 40, elevation: 20,
  },
  discBody: {
    width: DISC_SIZE, height: DISC_SIZE, borderRadius: DISC_SIZE / 2, backgroundColor: '#0d0d0d',
    alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
    shadowColor: '#000', shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.8, shadowRadius: 30, elevation: 18,
    borderWidth: 0.5, borderColor: 'rgba(255,255,255,0.06)',
  },
  discCover: { width: DISC_SIZE, height: DISC_SIZE, borderRadius: DISC_SIZE / 2 },
  // Groove rings — subtle overlays
  grooveOuter: {
    position: 'absolute', width: DISC_SIZE * 0.92, height: DISC_SIZE * 0.92, borderRadius: (DISC_SIZE * 0.92) / 2,
    borderWidth: 0.5, borderColor: 'rgba(255,255,255,0.04)',
  },
  grooveMid1: {
    position: 'absolute', width: DISC_SIZE * 0.78, height: DISC_SIZE * 0.78, borderRadius: (DISC_SIZE * 0.78) / 2,
    borderWidth: 0.4, borderColor: 'rgba(255,255,255,0.03)',
  },
  grooveMid2: {
    position: 'absolute', width: DISC_SIZE * 0.64, height: DISC_SIZE * 0.64, borderRadius: (DISC_SIZE * 0.64) / 2,
    borderWidth: 0.3, borderColor: 'rgba(255,255,255,0.025)',
  },
  grooveInner: {
    position: 'absolute', width: DISC_SIZE * 0.50, height: DISC_SIZE * 0.50, borderRadius: (DISC_SIZE * 0.50) / 2,
    borderWidth: 0.3, borderColor: 'rgba(255,255,255,0.02)',
  },
  shimmerArc: {
    position: 'absolute', width: DISC_SIZE, height: DISC_SIZE, borderRadius: DISC_SIZE / 2, overflow: 'hidden',
  },
  centerHub: {
    position: 'absolute', width: CENTER_HUB, height: CENTER_HUB, borderRadius: CENTER_HUB / 2,
    backgroundColor: '#111', justifyContent: 'center', alignItems: 'center',
    borderWidth: 0.5, borderColor: 'rgba(255,255,255,0.1)',
  },
  centerHubRing: {
    width: CENTER_HUB - 8, height: CENTER_HUB - 8, borderRadius: (CENTER_HUB - 8) / 2,
    borderWidth: 0.5, borderColor: 'rgba(255,255,255,0.15)',
  },
  centerHubDot: {
    position: 'absolute', width: 4, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.3)',
  },
  tapHintRow: { flexDirection: 'row', alignItems: 'center', marginTop: 14, gap: 4 },
  tapHintText: { fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: 0.5 },

  // ── Song Info ──
  songInfoSection: { alignItems: 'center', paddingHorizontal: 32, zIndex: 5 },
  songName: { fontSize: 20, fontWeight: '800', color: 'rgba(255,255,255,0.95)', textAlign: 'center', letterSpacing: 0.5, marginBottom: 4 },
  artistNameText: { fontSize: 14, color: 'rgba(255,255,255,0.72)', textAlign: 'center', letterSpacing: 0.3 },

  // ── Lyric Page ──
  lyricPageWrap: { flex: 1, zIndex: 5 },
  // ── Control Panel ──
  controlPanel: { zIndex: 5, borderTopLeftRadius: 24, borderTopRightRadius: 24, overflow: 'hidden' },
  panelTopLine: { height: StyleSheet.hairlineWidth, marginBottom: 4 },

  // ── Custom Progress Bar ──
  progressSection: { paddingHorizontal: 32, marginTop: 8 },
  progressContainer: { height: 32, justifyContent: 'center' },
  progressTrack: { height: 3, borderRadius: 1.5, backgroundColor: 'rgba(255,255,255,0.1)', justifyContent: 'center' },
  progressFill: { position: 'absolute', height: 3, borderRadius: 1.5 },
  progressThumb: {
    position: 'absolute', width: 14, height: 14, borderRadius: 7, marginLeft: -7,
    shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0.8, shadowRadius: 8, elevation: 6,
    borderWidth: 2, borderColor: '#fff',
  },
  timeRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 },
  timeText: { fontSize: 11, color: 'rgba(255,255,255,0.68)', letterSpacing: 0.5 },

  // ── Controls Row ──
  controlsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 32, marginTop: 14 },
  sideBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  skipBtn: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  // Play button — double glow
  playBtnContainer: { width: 80, height: 80, alignItems: 'center', justifyContent: 'center' },
  playBtnGlowOuter: {
    position: 'absolute', width: 80, height: 80, borderRadius: 40,
    shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0.7, shadowRadius: 24, elevation: 12,
  },
  playBtnGlowInner: {
    position: 'absolute', width: 68, height: 68, borderRadius: 34,
    shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0.5, shadowRadius: 16, elevation: 8,
  },
  playBtnInner: {
    width: 68, height: 68, borderRadius: 34, alignItems: 'center', justifyContent: 'center',
    shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.3, shadowRadius: 10, elevation: 6,
  },

  // ── Action Bar ──
  actionBar: { flexDirection: 'row', justifyContent: 'space-around', paddingHorizontal: 24, marginTop: 14, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth },
  actionItem: { flex: 1, minHeight: 44, alignItems: 'center', gap: 4 },
  coverAction: { backgroundColor: '#ffffff1c', borderRadius: 12, justifyContent: 'center' },
  actionLabel: { fontSize: 11, color: '#ffffffdc', letterSpacing: 0.3 },
  badge: { position: 'absolute', top: -6, right: -12, minWidth: 18, height: 16, borderRadius: 8, paddingHorizontal: 3, justifyContent: 'center', alignItems: 'center' },
  badgeText: { fontSize: 8, fontWeight: '800', color: '#ffffff' },

  // ── Comment Modal ──
  commentModal: { flex: 1 },
  commentHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 8 },
  commentTitle: { flex: 1, fontSize: 18, fontWeight: '700', textAlign: 'center' },
});
