import { useCallback, useEffect } from 'react';
import { Platform, Alert, AppState, type AppStateStatus } from 'react-native';
import TrackPlayer, { State } from 'react-native-track-player';

import { applyTags } from '../services/localMetadata';
import { usePlayerStore } from '../store/playerStore';
import { usePlayHistoryStore } from '../store/playHistoryStore';
import { usePlaylistStore } from '../store/playlistStore';
import { useSettingsStore } from '../store/settingsStore';
import { SourceConfigManager } from '../services/SongSourceConfigManager';
import { musicParser, type AudioSource } from '../services/musicParserService';
import { getSongLocalUri } from '../services/downloadService';
import {
  playSong as tpPlaySong,
  togglePlayback as tpTogglePlayback,
  seekTo as tpSeekTo,
  setVolume as tpSetVolume,
  setPlaybackRate as tpSetPlaybackRate,
  isPlayerAvailable,
  setupPlayer,
  setOnPlaybackEnd,
  setOnProgressUpdate,
  setOnReloadAndPlay,
  setOnActiveTrackChanged,
} from '../services/trackPlayerService';
import { PLAY_MODE_SEQUENTIAL, PLAY_MODE_SHUFFLE } from '../constants/config';
import { attachQueueUI, ensureNativeQueue, refreshQueuedSource } from '../services/queueKeeper';
import type { SongResult } from '../types';

const isWeb = Platform.OS === 'web';

// ==================== 全局持久化标志 ====================
const _g = global as any;
if (!_g.__PLAYER_INITIALIZED) _g.__PLAYER_INITIALIZED = false;

// ==================== 模块级单例状态 ====================
if (_g.__playGeneration === undefined) _g.__playGeneration = 0;
if (_g.__currentPlayingSongId === undefined) _g.__currentPlayingSongId = null;
// ★ 随机模式下的"确定性下一首"索引
if (_g.__nextShuffleIndex === undefined) _g.__nextShuffleIndex = null;
// ★ 连续播放失败计数器（防止无限循环重试）
if (_g.__consecutiveFailCount === undefined) _g.__consecutiveFailCount = 0;
// ★ doPlaySong 进行中：进度轮询不要把原生侧还没切走的旧曲当成自动切歌
if (_g.__isPlayTransitioning === undefined) _g.__isPlayTransitioning = false;
const MAX_CONSECUTIVE_FAILS = 5;

let sourceRequest = 0;

// 解析期间保留当前声音。完成时再取进度，切歌、清空或新的选择均取消旧请求。
export async function changeSongSource(song: SongResult, source: string): Promise<boolean> {
  const request = ++sourceRequest;
  const generation = _g.__playGeneration;
  const { musicQuality, enableMusicParsing } = useSettingsStore.getState();
  const currentId = usePlayerStore.getState().playMusic?.id;
  const stale = () => request !== sourceRequest || generation !== _g.__playGeneration ||
    currentId !== usePlayerStore.getState().playMusic?.id;
  const audio = source === 'auto'
    ? await musicParser.resolvePlayback(song, musicQuality, enableMusicParsing, getSongLocalUri(song.id), true)
    : await musicParser.select(song, musicQuality, source);
  if (stale()) return false;
  if (!audio) throw new Error('暂时无法使用这个音源，请选择其他音源。');
  // 歌单菜单也能设置偏好。为非当前歌曲选源时，保留正在播放的歌曲和队列。
  if (song.id !== currentId) {
    if (source === 'auto') await SourceConfigManager.clearConfig(song.id);
    else await SourceConfigManager.setConfig(song.id, [source]);
    await musicParser.invalidateCache(song.id);
    await musicParser.cache(song.id, audio, musicQuality);
    void refreshQueuedSource(song.id);
    return true;
  }
  const [active, progress, playing] = await Promise.all([
    TrackPlayer.getActiveTrack(), TrackPlayer.getProgress(), TrackPlayer.getPlayWhenReady(),
  ]);
  if (stale()) return false;
  const same = String(active?.id) === String(song.id);
  if (song.id === currentId && active && !same) return false;
  const ok = await doPlaySong(song, audio, same ? progress.position : 0, same ? playing : true);
  if (!ok) {
    if (generation + 1 !== _g.__playGeneration || usePlayerStore.getState().playMusic?.id !== song.id) return false;
    if (same && active?.url) {
      await doPlaySong(song, { url: active.url, source: active.rnSource }, progress.position, playing);
    }
    throw new Error('音源切换失败，请重试。');
  }
  if (request !== sourceRequest || generation + 1 !== _g.__playGeneration) return false;
  if (source === 'auto') await SourceConfigManager.clearConfig(song.id);
  else await SourceConfigManager.setConfig(song.id, [source]);
  await musicParser.invalidateCache(song.id);
  await musicParser.cache(song.id, audio, musicQuality);
  return true;
}

// 从持久化 store 初始化 currentPlayingSongId
try {
  if (!_g.__currentPlayingSongId) {
    const saved = usePlayerStore.getState().playMusic;
    _g.__currentPlayingSongId = saved?.id ?? null;
  }
} catch {}

/** 消费随机模式的 nextShuffleIndex（切歌后生成新的） */
function consumeShuffleIndex(usedIndex: number) {
  const store = usePlaylistStore.getState();
  do {
    _g.__nextShuffleIndex = Math.floor(Math.random() * store.playList.length);
  } while (_g.__nextShuffleIndex === usedIndex && store.playList.length > 1);
}

/**
 * 开播后立刻把后面几首放进原生队列。
 * 不能等到最后 60 秒：用户往往一开始就锁屏，主线程随即被冻住，来不及再入队。
 */
function preloadAndEnqueueNext() {
  ensureNativeQueue('play-start').catch(() => {});
}

/**
 * 核心：播放歌曲（模块级单例）
 * ★ 新架构：tpPlaySong 使用 reset()+add()+play()，将歌曲加入原生队列
 * 播放成功后，如果有预加载的下一首，也加入队列
 */
async function doPlaySong(song: SongResult, prepared?: AudioSource,
  position = 0, shouldPlay = true): Promise<boolean> {
  // 同时作为 handleActiveTrackChanged 的判断依据：
  // 若 ActiveTrackChanged 的 track.id === __currentPlayingSongId，说明是主动播放触发，不需要重复同步状态
  _g.__currentPlayingSongId = song.id;
  const transitionToken = (_g.__transitionToken || 0) + 1;
  _g.__transitionToken = transitionToken;
  _g.__isPlayTransitioning = true;

  const thisGeneration = ++_g.__playGeneration;
  console.log(`[Player] playSong: "${song.name}" (gen=${thisGeneration})`);

  const playerStore = usePlayerStore.getState();
  const { enableMusicParsing, musicQuality } = useSettingsStore.getState();

  try {
    if (!prepared) {
      await TrackPlayer.pause().catch(() => {});
      if (thisGeneration !== _g.__playGeneration) return false;
    }
    usePlayerStore.setState({ playMusic: song, isLoading: true, playMusicUrl: '', activeSource: null });
    const audio = prepared ?? await musicParser.resolvePlayback(
      song, musicQuality, enableMusicParsing, getSongLocalUri(song.id),
    );
    if (thisGeneration !== _g.__playGeneration || usePlayerStore.getState().playMusic?.id !== song.id) return false;
    if (!audio) {
      playerStore.setIsPlay(false);
      Alert.alert('无法播放', '「' + song.name + '」暂无可用音源');
      return false;
    }
    if (audio.localSong) playerStore.setPlayMusic(audio.localSong);
    const started = await tpPlaySong(audio.localSong ?? song, audio.url, audio.source, position, shouldPlay, !!prepared);
    if (!started || thisGeneration !== _g.__playGeneration) return false;
    usePlayerStore.setState({ playMusicUrl: audio.url, activeSource: audio.source, currentProgress: position });
    preloadAndEnqueueNext();
    return true;
  } catch (e) {
    console.error(`[Player] playSong 异常:`, e);
    if (thisGeneration === _g.__playGeneration) {
      playerStore.setIsPlay(false);
      playerStore.setIsLoading(false);
    }
    return false;
  } finally {
    if (thisGeneration === _g.__playGeneration) playerStore.setIsLoading(false);
    // 晚一点放开，避免 play() 返回后原生 active 轨还没切过来，轮询把索引拉回旧歌
    setTimeout(() => {
      if (_g.__transitionToken === transitionToken) _g.__isPlayTransitioning = false;
    }, 400);
  }
}

/**
 * ★★★ 新架构核心：原生队列自动切歌回调 ★★★
 * ActiveTrackChanged 触发时：
 * 1. 同步 zustand 状态（playMusic, playListIndex）
 * 2. 触发预加载下下首
 */
function handleActiveTrackChanged(track: any) {
  if (!track) return;

  const songId = track.id;
  const plStore = usePlaylistStore.getState();
  const idx = plStore.playList.findIndex((s: SongResult) => String(s.id) === String(songId));

  if (idx === -1) {
    console.log(`[Player] ActiveTrackChanged: songId=${songId} 不在播放列表中`);
    return;
  }

  if (_g.__isPlayTransitioning && String(songId) !== String(_g.__currentPlayingSongId)) {
    console.log('[Player] 切歌进行中，忽略尚未切走的旧曲');
    return;
  }

  const original = plStore.playList[idx];
  const song = original.localUri ? applyTags(original, {
    title: track.title, artist: track.artist, album: track.album, artwork: track.artwork,
    duration: track.duration ? track.duration * 1000 : undefined,
  }) : original;
  usePlayerStore.setState({ activeSource: track.rnSource || 'unknown', playMusicUrl: track.url || '' });

  // ★ 区分"主动播放"和"原生队列自动切歌"：
  // doPlaySong 第一行就设置了 __currentPlayingSongId = song.id
  // 所以如果 track.id 等于 __currentPlayingSongId，说明是 doPlaySong 主动播放触发的
  // zustand 状态已由 doPlaySong 自己设置，这里只需触发预加载，不重复同步
  if (String(songId) === String(_g.__currentPlayingSongId)) {
    console.log(`[Player] ActiveTrackChanged (主动播放确认): "${song.name}"，只触发预加载`);
    preloadAndEnqueueNext();
    return;
  }

  console.log(`[Player] ★ 原生队列自动切歌: "${song.name}" (index=${idx}) ★`);

  // ★ 原生切歌成功，重置失败计数器
  _g.__consecutiveFailCount = 0;

  _g.__currentPlayingSongId = song.id;
  usePlayerStore.getState().setPlayMusic(song);
  plStore.setPlayListIndex(idx);

  // 消费随机索引
  if (plStore.playMode === PLAY_MODE_SHUFFLE && _g.__nextShuffleIndex === idx) {
    consumeShuffleIndex(idx);
  }

  // 触发预加载下下首
  preloadAndEnqueueNext();
}

/**
 * ★ 播放结束 fallback：队列无下一首时的 JS 层处理
 * 正常情况下原生队列自动切歌，此回调只在预加载未完成时触发
 */
async function onPlaybackEnd() {
  console.log('[Player] 播放结束，尝试从原生队列续播');
  if (_g.__consecutiveFailCount >= MAX_CONSECUTIVE_FAILS) {
    console.log(`[Player] 连续 ${MAX_CONSECUTIVE_FAILS} 次播放失败，停止自动切歌`);
    usePlayerStore.getState().setIsPlay(false);
    _g.__consecutiveFailCount = 0;
    return;
  }

  try {
    // 不要在这里 doPlaySong：那会 reset 队列，把已经准备好的下一首清掉
    await ensureNativeQueue('playback-end');
    const playback = await TrackPlayer.getPlaybackState();
    const moving =
      playback.state === State.Playing ||
      playback.state === State.Buffering ||
      playback.state === State.Loading;
    const track = await TrackPlayer.getActiveTrack();
    if (track && String(track.id) !== String(_g.__currentPlayingSongId)) {
      handleActiveTrackChanged(track);
    }
    usePlayerStore.getState().setIsPlay(moving);
    if (moving) {
      _g.__consecutiveFailCount = 0;
    } else {
      _g.__consecutiveFailCount += 1;
      console.log('[Player] 没有可续播的下一首');
    }
  } catch (e) {
    console.warn('[Player] 播放结束处理失败:', e);
  }
}

// 重载并播放（TrackPlayer 无 track 或 Source error 时使用）
async function reloadAndPlay(onError = false) {
  // ★ 防止无限重试：超过上限后停止
  if (_g.__consecutiveFailCount >= MAX_CONSECUTIVE_FAILS) {
    console.log(`[Player] reloadAndPlay: 连续 ${MAX_CONSECUTIVE_FAILS} 次失败，停止重试`);
    usePlayerStore.getState().setIsPlay(false);
    _g.__consecutiveFailCount = 0;
    return;
  }

  const store = usePlaylistStore.getState();
  const pStore = usePlayerStore.getState();
  const currentSong = store.getCurrentSong() || pStore.playMusic;
  if (onError && currentSong?.localUri) {
    // 对已移动、失效或无权限的本地 URI 重复 reset 无法恢复，也不应发起在线请求。
    pStore.setIsPlay(false);
    if (AppState.currentState === 'active') {
      Alert.alert('无法读取本地音乐', '请检查文件是否已移动或权限已关闭，然后重新扫描。');
    }
    return;
  }
  if (currentSong) {
    console.log(`[Player] reloadAndPlay: 重新加载 "${currentSong.name}"`);
    // ★ 清除该歌曲的 URL 缓存，避免复用刚失败的同一个坏 URL
    await musicParser.invalidateCache(currentSong.id);
    const ok = await doPlaySong(currentSong);
    _g.__consecutiveFailCount = ok ? 0 : _g.__consecutiveFailCount + 1;
  } else {
    console.log('[Player] reloadAndPlay: 无歌曲可播放');
  }
}

/**
 * 同步 TrackPlayer 实际播放状态到 zustand store
 */
async function syncPlaybackState() {
  try {
    const state = await TrackPlayer.getPlaybackState();
    const isActuallyPlaying = state.state === State.Playing;
    usePlayerStore.getState().setIsPlay(isActuallyPlaying);
  } catch (e) {
    console.warn('[Player] 状态同步失败:', e);
  }
}

/**
 * 初始化播放器（模块级，只执行一次）
 */
async function initializePlayer() {
  if (isWeb || !isPlayerAvailable || _g.__PLAYER_INITIALIZED) return;
  _g.__PLAYER_INITIALIZED = true;

  console.log('[Player] 初始化播放器');

  // ★ 设置原生队列自动切歌回调
  setOnActiveTrackChanged(({ track }) => {
    handleActiveTrackChanged(track);
  });

  // ★ 设置播放结束 fallback 回调（队列无下一首时触发）
  setOnPlaybackEnd(() => {
    onPlaybackEnd();
  });

  // 只在确实出声后计入最近播放，换源及暂停恢复不重复计数。
  let lastPlayedId: string | number | undefined;
  // 设置进度更新回调
  setOnProgressUpdate((update) => {
    const store = usePlayerStore.getState();
    store.setCurrentProgress(update.position);
    if (update.duration > 0) store.setDuration(update.duration);
    store.setIsPlay(update.isPlaying);
    if (update.isPlaying && store.playMusic && store.playMusic.id !== lastPlayedId) {
      lastPlayedId = store.playMusic.id;
      usePlayHistoryStore.getState().addToMusicHistory(store.playMusic);
    }
  });

  // 设置重载播放回调
  setOnReloadAndPlay(reloadAndPlay);

  await setupPlayer();

  // ★ 同步 TrackPlayer 实际状态到 store
  try {
    const state = await TrackPlayer.getPlaybackState();
    const isActuallyPlaying = state.state === State.Playing;
    const pStore = usePlayerStore.getState();
    if (isActuallyPlaying) {
      pStore.setIsPlay(true);
    } else {
      pStore.setIsPlay(false);
    }
    const progress = await TrackPlayer.getProgress();
    if (progress.duration > 0) pStore.setDuration(progress.duration);
    if (progress.position > 0) pStore.setCurrentProgress(progress.position);

    const settingsVolume = useSettingsStore.getState().volume;
    await tpSetVolume(settingsVolume);
    pStore.setVolume(settingsVolume);
  } catch (e) {
    console.warn('[Player] 状态同步失败:', e);
  }
}

// ==================== React Hook ====================

// 在 App 挂载一次，页面和菜单只消费播放控制，不重复注册轮询与前后台监听。
export function usePlayerLifecycle() {
  // 初始化（只执行一次）
  useEffect(() => {
    const detachQueueUI = attachQueueUI();
    initializePlayer();

    // ★ 进度轮询：触发预加载检查
    const progressPollTimer = setInterval(async () => {
      try {
        if (_g.__isPlayTransitioning || AppState.currentState !== 'active') return;
        const track = await TrackPlayer.getActiveTrack();
        if (track && String(track.id) !== String(_g.__currentPlayingSongId)) {
          handleActiveTrackChanged(track);
          return;
        }
        await ensureNativeQueue('progress');
      } catch {}
    }, 2000);

    // ★ App 回到前台时，同步状态 + 检查 pending action
    const appStateSubscription = AppState.addEventListener('change', async (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        if (!_g.__isPlayTransitioning) {
          try {
            const track = await TrackPlayer.getActiveTrack();
            if (track) handleActiveTrackChanged(track);
          } catch {}
        }
        syncPlaybackState();
      } else if (nextState === 'background' || nextState === 'inactive') {
        // 锁屏在 iOS 上常常只到 inactive，不会进 background。两种都要提前把下一首放进原生队列。
        ensureNativeQueue(nextState).catch(() => {});
      }
    });

    return () => {
      detachQueueUI();
      clearInterval(progressPollTimer);
      appStateSubscription.remove();
    };
  }, []);

}

// 列表变化本身不应开播，只有主动删掉当前曲目时才加载它的后继。
export function removeQueuedSong(id: SongResult['id']) {
  const playing = usePlayerStore.getState().isPlay;
  const replacement = usePlaylistStore.getState().removeFromPlayList(id);
  if (replacement) void doPlaySong(replacement, undefined, 0, playing);
}

export function usePlayer() {
  const playerStore = usePlayerStore();

  const playSong = useCallback(async (song: SongResult): Promise<boolean> => {
    return doPlaySong(song);
  }, []);

  const togglePlayback = useCallback(async () => {
    if (isWeb || !isPlayerAvailable) return;
    try {
      console.log('[Player] togglePlayback');
      await tpTogglePlayback();
      await syncPlaybackState();
    } catch (e) {
      console.error('[Player] togglePlayback 错误:', e);
    }
  }, []);

  const next = useCallback(async () => {
    console.log('[Player] next (手动下一首)');
    const store = usePlaylistStore.getState();
    if (store.playList.length === 0) return;

    // ★ 优先尝试原生队列 skipToNext（零延迟）
    try {
      const queue = await TrackPlayer.getQueue();
      const activeIdx = (await TrackPlayer.getActiveTrackIndex()) ?? -1;
      if (activeIdx >= 0 && activeIdx < queue.length - 1) {
        // 队列有下一首，直接 skip
        await TrackPlayer.skipToNext();
        // ActiveTrackChanged 回调会同步 zustand 状态
        return;
      }
    } catch {}

    // ★ Fallback：队列无下一首，手动切歌
    if (store.playMode === PLAY_MODE_SEQUENTIAL && store.playListIndex >= store.playList.length - 1) {
      const nextSong = store.playList[0];
      _g.__currentPlayingSongId = nextSong?.id ?? null;
      store.setPlayListIndex(0);
    } else if (store.playMode === PLAY_MODE_SHUFFLE) {
      if (_g.__nextShuffleIndex !== null && _g.__nextShuffleIndex !== undefined
          && _g.__nextShuffleIndex < store.playList.length) {
        const idx = _g.__nextShuffleIndex;
        const nextSong = store.playList[idx];
        _g.__currentPlayingSongId = nextSong?.id ?? null;
        consumeShuffleIndex(idx);
        store.setPlayListIndex(idx);
      } else {
        let idx: number;
        do {
          idx = Math.floor(Math.random() * store.playList.length);
        } while (idx === store.playListIndex && store.playList.length > 1);
        const nextSong = store.playList[idx];
        _g.__currentPlayingSongId = nextSong?.id ?? null;
        store.setPlayListIndex(idx);
        consumeShuffleIndex(idx);
      }
    } else {
      const nextIdx = store.playListIndex + 1;
      const nextSong = store.playList[nextIdx];
      _g.__currentPlayingSongId = nextSong?.id ?? null;
      store.nextPlay();
    }
    const song = usePlaylistStore.getState().getCurrentSong();
    if (song) doPlaySong(song);
  }, []);

  const prev = useCallback(() => {
    console.log('[Player] prev (手动上一首)');
    // ★ 上一首无法放入原生队列，始终手动处理
    const store = usePlaylistStore.getState();
    if (store.playList.length === 0) return;

    store.prevPlay();
    const song = usePlaylistStore.getState().getCurrentSong();
    if (song) doPlaySong(song);
  }, []);

  const seekTo = useCallback(async (position: number) => {
    try {
      console.log(`[Player] seekTo: ${position}s`);
      await tpSeekTo(position);
      usePlayerStore.getState().setCurrentProgress(position);

      ensureNativeQueue('seek').catch(() => {});
    } catch (e) {
      console.error('[Player] seekTo 错误:', e);
    }
  }, []);

  const playFromLyric = useCallback(async (id: SongResult['id'], seconds: number) => {
    const sameSong = async () => {
      const track = await TrackPlayer.getActiveTrack();
      const current = usePlayerStore.getState();
      return !current.isLoading && String(current.playMusic?.id) === String(id) && String(track?.id) === String(id);
    };
    try {
      if (!Number.isFinite(seconds) || !(await sameSong())) return;
      await TrackPlayer.seekTo(seconds);
      if (!(await sameSong())) return;
      usePlayerStore.getState().setCurrentProgress(seconds);
      await TrackPlayer.play();
      void ensureNativeQueue('seek');
    } catch (e) {
      console.warn('[Player] 无法从所选歌词播放', e);
    }
  }, []);

  const setVolume = useCallback(async (volume: number) => {
    try {
      await tpSetVolume(volume);
      usePlayerStore.getState().setVolume(volume);
      useSettingsStore.getState().setVolume(volume);
    } catch {}
  }, []);

  const setPlaybackRate = useCallback(async (rate: number) => {
    try {
      await tpSetPlaybackRate(rate);
      usePlayerStore.getState().setPlaybackRate(rate);
    } catch {}
  }, []);

  return {
    playSong,
    togglePlayback,
    next,
    prev,
    seekTo,
    playFromLyric,
    setVolume,
    setPlaybackRate,
    isPlay: playerStore.isPlay,
    isLoading: playerStore.isLoading,
    playMusic: playerStore.playMusic,
    playMusicUrl: playerStore.playMusicUrl,
    currentProgress: playerStore.currentProgress,
    duration: playerStore.duration,
    volume: playerStore.volume,
    playbackRate: playerStore.playbackRate,
  };
}
