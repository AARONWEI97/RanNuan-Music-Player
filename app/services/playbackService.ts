import TrackPlayer, { Event, State } from 'react-native-track-player';

import { ensureNativeQueue, playRemoteStep } from './queueKeeper';

/**
 * TrackPlayer 后台播放服务
 *
 * 统一接收系统媒体按键。界面未运行时也能根据歌单快照切歌和补队。
 */

// ★ 使用 global 标志防止热更新后重复注册
const _g = global as any;
if (!_g.__PB_LISTENERS_REGISTERED) _g.__PB_LISTENERS_REGISTERED = false;

export const PlaybackService = async function (): Promise<void> {
  // Android 可能与界面共享 JS 运行时。服务启动不代表界面已卸载。
  console.log('[PB] PlaybackService 初始化');

  if (_g.__PB_LISTENERS_REGISTERED) {
    console.log('[PB] 监听已注册，跳过');
    return new Promise<void>(() => {});
  }
  _g.__PB_LISTENERS_REGISTERED = true;

  let batch = 0;
  let delta = 0;
  let anchor: string | undefined;
  let lastAt = 0;
  const cancel = () => { batch++; delta = 0; };

  // ========== RemotePlay ==========
  TrackPlayer.addEventListener(Event.RemotePlay, async () => {
    console.log('[PB] RemotePlay');
    try {
      await TrackPlayer.play();
    } catch (e) {
      console.error('[PB] RemotePlay 错误:', e);
    }
  });

  // ========== RemotePause ==========
  TrackPlayer.addEventListener(Event.RemotePause, async () => {
    cancel();
    console.log('[PB] RemotePause');
    try {
      await TrackPlayer.pause();
    } catch (e) {
      console.error('[PB] RemotePause 错误:', e);
    }
  });

  // Android 原生队列未命中才回传；其他平台和旧包也在此合并短时间内的连续按键。
  const step = async (direction: 1 | -1, event: unknown) => {
    const data = event as { steps?: number; sentAt?: number; anchor?: string } | undefined;
    const sentAt = data?.sentAt ?? Date.now();
    if (Date.now() - sentAt > 5000) return;
    if (anchor !== data?.anchor || sentAt - lastAt > 1500) delta = 0;
    lastAt = sentAt;
    anchor = data?.anchor;
    delta += data?.steps ?? direction;
    const token = ++batch;
    const valid = () => token === batch && Date.now() - sentAt < 10000;
    await new Promise(resolve => setTimeout(resolve, data?.steps ? 40 : 150));
    if (!valid()) return;
    try {
      if (delta) await playRemoteStep(delta, valid, anchor);
    } catch (error) {
      console.error('[PB] 系统切歌失败', error);
    } finally {
      if (token === batch) delta = 0;
    }
  };
  TrackPlayer.addEventListener(Event.RemoteNext, (e?: unknown) => step(1, e));
  TrackPlayer.addEventListener(Event.RemotePrevious, (e?: unknown) => step(-1, e));

  // ========== RemoteSeek ==========
  TrackPlayer.addEventListener(Event.RemoteSeek, ({ position }) => {
    cancel();
    TrackPlayer.seekTo(position);
  });

  // ========== RemoteStop ==========
  TrackPlayer.addEventListener(Event.RemoteStop, () => {
    cancel();
    TrackPlayer.reset();
  });

  // ========== RemoteDuck ==========
  TrackPlayer.addEventListener(Event.RemoteDuck, async ({ paused }) => {
    if (paused) {
      await TrackPlayer.pause();
    } else {
      await TrackPlayer.play();
    }
  });

  // ========== PlaybackState ==========
  // 锁屏时主界面 JS 会被冻住。队列里没有下一首时，在这里补队并续播。
  let lastPbState: State | null = null;
  TrackPlayer.addEventListener(Event.PlaybackState, ({ state }) => {
    if (state !== lastPbState) {
      const stateName = Object.entries(State).find(([, v]) => v === state)?.[0] || String(state);
      console.log(`[PB] PlaybackState: ${stateName}`);
      lastPbState = state;
    }
    if (state === State.Ended) {
      ensureNativeQueue('pb-ended').catch(() => {});
    }
  });

  TrackPlayer.addEventListener(Event.PlaybackActiveTrackChanged, () => {
    cancel();
    ensureNativeQueue('pb-active').catch(() => {});
  });

  TrackPlayer.addEventListener(Event.PlaybackQueueEnded, () => {
    ensureNativeQueue('pb-queue-ended').catch(() => {});
  });

  let lastEnsureAt = 0;
  TrackPlayer.addEventListener(Event.PlaybackProgressUpdated, () => {
    const now = Date.now();
    if (now - lastEnsureAt < 8000) return;
    lastEnsureAt = now;
    ensureNativeQueue('pb-progress').catch(() => {});
  });

  // ========== PlaybackError ==========
  TrackPlayer.addEventListener(Event.PlaybackError, ({ message }) => {
    console.error('[PB] PlaybackError:', message);
  });

  console.log('[PB] ★ PlaybackService 事件监听注册完成 ★');

  // ★ 关键：返回永不 resolve 的 Promise，保持服务存活
  return new Promise<void>(() => {});
};
