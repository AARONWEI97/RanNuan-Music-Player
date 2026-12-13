import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import TrackPlayer, { RepeatMode, State, type Track } from 'react-native-track-player';

import { setApiBaseUrl } from '../api/request';
import { PLAY_MODE_LOOP, PLAY_MODE_SEQUENTIAL, PLAY_MODE_SHUFFLE } from '../constants/config';
import { musicParser, type AudioSource } from './musicParserService';
import { bumpPlayGen, readPlayGen } from './playGen';
import type { SongResult } from '../types';

// 已挂载界面从 store 读取歌单。独立后台运行时通过持久化快照补队。
let uiAttached = false;
export function attachQueueUI() {
  uiAttached = true;
  return () => { uiAttached = false; };
}

const AHEAD = 6;
const EXTRA_CANDIDATES = 5;
const MAX_FAILS = 5;
const LOCK_KEY = 'rn-queue-keeper-lock';
const PLAN_KEY = 'playback-upcoming-v1';
const SNAPSHOT_KEY = 'playback-snapshot-v1';
const DEFAULT_API = 'http://139.9.223.233:3000';

type Snapshot = {
  playList: SongResult[];
  playListIndex: number;
  playMode: number;
  musicQuality: string;
  enableMusicParsing: boolean;
  apiBaseUrl: string;
  localUris: Record<string, string>;
};

type UpcomingPlan = {
  mode: number;
  anchorId: string;
  ids: string[];
  candidates?: string[];
};

const g = global as any;

let inflight: Promise<void> | null = null;
let rerun = false;
// 如果已经有下一首，曲末事件可取消对更远曲目的等待，把队列锁交还给续播。
let interruptLookahead: ((reason: string) => void) | null = null;
let lastPublishedSig = '';
const changedSources = new Set<string>();

export function refreshQueuedSource(id: string | number) {
  changedSources.add(String(id));
  return ensureNativeQueue('source-change');
}

function isHeadless(): boolean {
  return !uiAttached;
}

function toTrack(original: SongResult, audio: AudioSource) {
  const song = audio.localSong ?? original;
  return {
    id: String(song.id),
    url: audio.url,
    rnSource: audio.source,
    title: song.name || '未知歌曲',
    artist: song.ar?.map((a) => a.name).join(' / ') || '未知歌手',
    album: song.al?.name || '未知专辑',
    artwork: song.picUrl || song.al?.picUrl || undefined,
    duration: ((song.duration || song.dt || 0) as number) / 1000,
  };
}

async function readJson(key: string): Promise<any | null> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function asSnapshot(raw: any): Snapshot | null {
  if (!raw || !Array.isArray(raw.playList)) return null;
  return {
    playList: raw.playList,
    playListIndex: Number(raw.playListIndex) || 0,
    playMode: Number(raw.playMode) || 0,
    musicQuality: raw.musicQuality || 'higher',
    enableMusicParsing: raw.enableMusicParsing !== false,
    apiBaseUrl: raw.apiBaseUrl || DEFAULT_API,
    localUris: raw.localUris && typeof raw.localUris === 'object' ? raw.localUris : {},
  };
}

async function publishSnapshot(snap: Snapshot): Promise<void> {
  const sig = [
    snap.playMode,
    snap.playListIndex,
    snap.musicQuality,
    snap.enableMusicParsing,
    snap.apiBaseUrl,
    JSON.stringify(snap.localUris),
    snap.playList.map((s) => s.localUri || s.id).join(','),
  ].join('|');
  if (sig === lastPublishedSig) return;
  try {
    await AsyncStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snap));
    lastPublishedSig = sig;
  } catch (e) {
    console.warn('[Queue] 写入播放快照失败:', e);
  }
}

async function readSnapshot(): Promise<Snapshot | null> {
  if (!isHeadless()) {
    try {
      const { usePlaylistStore } = await import('../store/playlistStore');
      const { useSettingsStore } = await import('../store/settingsStore');
      const { useDownloadStore } = await import('../store/downloadStore');
      const pl = usePlaylistStore.getState();
      const settings = useSettingsStore.getState();
      const localUris: Record<string, string> = {};
      for (const item of useDownloadStore.getState().completedList || []) {
        if (item?.localUri && item.song?.id != null) {
          localUris[String(item.song.id)] = item.localUri;
        }
      }
      const snap: Snapshot = {
        playList: pl.playList || [],
        playListIndex: pl.playListIndex || 0,
        playMode: pl.playMode || 0,
        musicQuality: settings.musicQuality || 'higher',
        enableMusicParsing: settings.enableMusicParsing !== false,
        apiBaseUrl: settings.apiBaseUrl || DEFAULT_API,
        localUris,
      };
      if (usePlaylistStore.persist.hasHydrated() || snap.playList.length > 0) await publishSnapshot(snap);
      else return asSnapshot(await readJson(SNAPSHOT_KEY));
      return snap;
    } catch (e) {
      console.warn('[Queue] 读取内存歌单失败，改读快照:', e);
    }
  }

  const published = asSnapshot(await readJson(SNAPSHOT_KEY));
  if (published) return published;

  const playlistState = (await readJson('playlist-store'))?.state;
  const settingsState = (await readJson('settings-store'))?.state;
  const downloadState = (await readJson('download-store'))?.state;
  if (!playlistState) return null;
  const localUris: Record<string, string> = {};
  for (const item of downloadState?.completedList || []) {
    if (item?.localUri && item.song?.id != null) {
      localUris[String(item.song.id)] = item.localUri;
    }
  }
  return asSnapshot({
    playList: playlistState.playList || [],
    playListIndex: playlistState.playListIndex || 0,
    playMode: playlistState.playMode || 0,
    musicQuality: settingsState?.musicQuality,
    enableMusicParsing: settingsState?.enableMusicParsing,
    apiBaseUrl: settingsState?.apiBaseUrl,
    localUris,
  });
}

async function readPlan(): Promise<UpcomingPlan | null> {
  const plan = await readJson(PLAN_KEY);
  if (!plan || !Array.isArray(plan.ids)) return null;
  return plan as UpcomingPlan;
}

async function writePlan(plan: UpcomingPlan | null): Promise<void> {
  try {
    if (!plan) {
      await AsyncStorage.removeItem(PLAN_KEY);
      return;
    }
    await AsyncStorage.setItem(PLAN_KEY, JSON.stringify(plan));
  } catch {}
}

function findIndexById(list: SongResult[], id: string | number | null | undefined): number {
  if (id == null) return -1;
  return list.findIndex((s) => String(s.id) === String(id));
}

function sequentialCandidateIds(list: SongResult[], activeIndex: number): string[] {
  const ids: string[] = [];
  const limit = AHEAD + EXTRA_CANDIDATES;
  for (let i = activeIndex + 1; i < list.length && ids.length < limit; i++) {
    ids.push(String(list[i].id));
  }
  return ids;
}

function extendShuffle(list: SongResult[], activeId: string, plan: UpcomingPlan | null): string[] {
  let rest: string[] = [];
  if (plan && plan.mode === PLAY_MODE_SHUFFLE) {
    const pos = plan.ids.findIndex((id) => id === activeId);
    if (pos >= 0) rest = plan.ids.slice(pos + 1);
    else if (plan.anchorId === activeId) rest = plan.ids.filter((id) => id !== activeId);
  }
  const used = new Set<string>([activeId, ...rest]);
  let guard = 0;
  while (rest.length < AHEAD + EXTRA_CANDIDATES && guard < list.length + 2) {
    guard++;
    const pool = list.filter((s) => !used.has(String(s.id)));
    if (pool.length === 0) break;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    const id = String(pick.id);
    rest.push(id);
    used.add(id);
  }
  return rest;
}

async function resolveAudio(song: SongResult, snap: Snapshot): Promise<AudioSource | null> {
  if (snap.apiBaseUrl && isHeadless()) setApiBaseUrl(snap.apiBaseUrl);
  return musicParser.resolvePlayback(song, snap.musicQuality, snap.enableMusicParsing, snap.localUris[String(song.id)]);
}

async function tryAcquireLock(): Promise<string | null> {
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    const existing = await AsyncStorage.getItem(LOCK_KEY);
    if (existing) {
      const ts = Number(existing.split('-')[0]);
      if (Number.isFinite(ts) && Date.now() - ts < 20000) return null;
    }
    await AsyncStorage.setItem(LOCK_KEY, token);
    const readBack = await AsyncStorage.getItem(LOCK_KEY);
    return readBack === token ? token : null;
  } catch {
    return null;
  }
}

async function releaseLock(token: string): Promise<void> {
  try {
    const cur = await AsyncStorage.getItem(LOCK_KEY);
    if (cur === token) await AsyncStorage.removeItem(LOCK_KEY);
  } catch {}
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withLock(task: () => Promise<void>): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const token = await tryAcquireLock();
    if (!token) {
      await sleep(250);
      continue;
    }
    try {
      await task();
      return;
    } finally {
      await releaseLock(token);
    }
  }
  console.log('[Queue] 未拿到队列锁，跳过本轮');
}

function tailIds(queue: Track[], activeIdx: number): string[] {
  return queue.slice(activeIdx + 1).map((t) => String(t.id ?? ''));
}

async function removeTail(activeIdx: number, queueLength: number): Promise<void> {
  for (let i = queueLength - 1; i > activeIdx; i--) {
    await TrackPlayer.remove(i);
  }
}

// 随机播放可能多次遇到同一曲目。用原生索引定位，不能取队列中第一次出现的位置。
async function activeIndex(queue: Track[], activeId: string): Promise<number> {
  const idx = await TrackPlayer.getActiveTrackIndex();
  return idx != null && String(queue[idx]?.id) === activeId ? idx : -1;
}

async function resumeIfEnded(activeId: string, gen: string | null): Promise<boolean> {
  if ((await TrackPlayer.getPlaybackState()).state !== State.Ended) return false;
  const queue = await TrackPlayer.getQueue();
  const idx = await activeIndex(queue, activeId);
  if (idx < 0 || !queue[idx + 1] || (await readPlayGen()) !== gen) return false;
  // 加入曲目后原生引擎可能已自行续播。禁止从暂停、停止、缓冲状态强制跳转。
  if ((await TrackPlayer.getPlaybackState()).state !== State.Ended) return false;
  await TrackPlayer.skip(idx + 1);
  if ((await readPlayGen()) !== gen) return false;
  await TrackPlayer.play();
  console.log('[Queue] 曲末续播', activeId, idx, '→', queue[idx + 1].id);
  return true;
}

async function runOnce(reason: string): Promise<void> {
  if (Platform.OS === 'web') return;

  const snap = await readSnapshot();
  if (!snap || snap.playList.length === 0) return;

  let active: Track | undefined;
  try {
    active = await TrackPlayer.getActiveTrack();
  } catch {
    return;
  }
  if (!active?.id) return;

  const activeId = String(active.id);
  if (findIndexById(snap.playList, activeId) < 0) {
    console.log(`[Queue] 当前曲目 ${activeId} 不在歌单里，跳过 (${reason})`);
    return;
  }

  const genAtStart = await readPlayGen();

  await withLock(async () => {
    if ((await readPlayGen()) !== genAtStart) return;

    // 进锁后再读一次。否则模式切换后，排队中的 headless 仍会按旧的单曲循环把原生重复模式改回去。
    const live = await readSnapshot();
    if (!live || live.playList.length === 0) return;
    const liveIndex = findIndexById(live.playList, activeId);
    if (liveIndex < 0) return;

    const queue = await TrackPlayer.getQueue();
    const activeIdx = await activeIndex(queue, activeId);
    if (activeIdx < 0) return;

    const mode = live.playMode;
    // 只有一首时，随机也只能重复这一首。顺序播放到末尾则停，不在这里重播。
    const repeatCurrent = mode === PLAY_MODE_LOOP || (mode === PLAY_MODE_SHUFFLE && live.playList.length <= 1);
    if (repeatCurrent) {
      await TrackPlayer.setRepeatMode(RepeatMode.Track);
      if (!isHeadless() && queue.length > activeIdx + 1) {
        await removeTail(activeIdx, queue.length);
        console.log('[Queue] 单曲循环：清空队列尾巴，交给原生重复当前曲');
      }
      if ((await TrackPlayer.getPlaybackState()).state === State.Ended && (await readPlayGen()) === genAtStart) {
        await TrackPlayer.seekTo(0);
        await TrackPlayer.play();
        console.log('[Queue] 单曲循环：歌曲已结束，从头重播');
      }
      return;
    }

    await TrackPlayer.setRepeatMode(RepeatMode.Off);

    const existingPlan = await readPlan();
    const candidateIds =
      mode === PLAY_MODE_SHUFFLE
        ? extendShuffle(live.playList, activeId, existingPlan)
        : sequentialCandidateIds(live.playList, liveIndex);

    if (mode === PLAY_MODE_SEQUENTIAL && candidateIds.length === 0) {
      if (!isHeadless() && queue.length > activeIdx + 1) {
        await removeTail(activeIdx, queue.length);
      }
      return;
    }

    const planForSave: UpcomingPlan = {
      mode,
      anchorId: activeId,
      ids: candidateIds.slice(0, AHEAD + EXTRA_CANDIDATES),
      candidates: candidateIds,
    };

    const currentTail = tailIds(queue, activeIdx);
    if (changedSources.size) {
      // 只刷新已改变偏好的待播歌曲及其后续，保留前面已经就绪的歌曲。
      const from = currentTail.findIndex(id => changedSources.has(id));
      changedSources.clear();
      if (from >= 0) {
        if (await readPlayGen() !== genAtStart || await TrackPlayer.getActiveTrackIndex() !== activeIdx) return;
        await removeTail(activeIdx + from, queue.length);
        currentTail.splice(from);
      }
    }
    const headless = isHeadless();
    let plannedIds = planForSave.ids;
    // 上一轮主动跳过了无音源曲目，不能每次轮询都删除已可播放的队尾。
    if (mode === PLAY_MODE_SEQUENTIAL && existingPlan?.mode === mode &&
        existingPlan.anchorId === activeId && currentTail.length &&
        existingPlan.candidates?.join(',') === candidateIds.join(',') &&
        currentTail.every((id, i) => existingPlan.ids[i] === id)) {
      let cursor = 0;
      for (const id of currentTail) {
        const pos = plannedIds.indexOf(id, cursor);
        if (pos < 0) { cursor = 0; break; }
        cursor = pos + 1;
      }
      if (cursor > 0) plannedIds = [...currentTail, ...plannedIds.slice(cursor)];
    }
    const tailIsPrefix =
      currentTail.length > 0 && currentTail.every((id, i) => plannedIds[i] === id);

    if (reason.includes('end') || reason === 'play-start') {
      console.log('[Queue]', reason, activeId, 'index', activeIdx, 'ahead', currentTail.length);
    }
    // 曲末事件优先处理已就绪的下一首，不能被余下两首的网络请求阻塞。
    if (currentTail.length && (tailIsPrefix || headless) && await resumeIfEnded(activeId, genAtStart)) return;

    // 尾巴已经是计划的前缀：只补后面缺的，不要先删再加（临近切歌时删尾巴会断档）
    if (tailIsPrefix && currentTail.length >= AHEAD) {
      if (existingPlan?.anchorId !== activeId || existingPlan.mode !== mode ||
        existingPlan.ids.join(',') !== currentTail.join(',')) {
        await writePlan({ ...planForSave, ids: currentTail });
      }
      return;
    }

    // headless 发现尾巴和计划对不上时不改写，避免用过期快照覆盖主界面刚排好的队列
    if (headless && currentTail.length > 0 && !tailIsPrefix) {
      return;
    }

    const missingIds = tailIsPrefix ? plannedIds.slice(currentTail.length) : plannedIds;
    if (missingIds.length === 0) {
      return;
    }

    if (!tailIsPrefix && !headless) {
      const queueNow = await TrackPlayer.getQueue();
      const activeNow = await activeIndex(queueNow, activeId);
      if (activeNow < 0) return;
      if (queueNow.length > activeNow + 1) await removeTail(activeNow, queueNow.length);
    }

    // 解析一首就入队一首。用户经常在第一首 URL 返回前就锁屏，不能等后面几首全部解析完。
    const queuedIds = tailIsPrefix ? [...currentTail] : [];
    let fails = 0;
    for (const id of missingIds) {
      if (queuedIds.length >= AHEAD) break;
      if (queuedIds.includes(id)) continue;
      if ((await readPlayGen()) !== genAtStart) return;
      const song = live.playList.find((item) => String(item.id) === id);
      if (!song) continue;
      const pending = resolveAudio(song, live);
      let audio: AudioSource | null | undefined;
      try {
        audio = await Promise.race([
          pending,
          new Promise<undefined>((resolve) => {
            interruptLookahead = (event) => {
              // 曲末时仍需等待第一首。手动换歌或切换模式后，旧请求不能拖住新队列。
              if (queuedIds.length || event === 'mode-change' || event === 'source-change') resolve(undefined);
              else if (event === 'play-start' || event === 'pb-active') {
                readPlayGen().then((gen) => { if (gen !== genAtStart) resolve(undefined); });
              }
            };
          }),
        ]);
      } finally {
        interruptLookahead = null;
      }
      if (audio === undefined) return;
      if (!audio) {
        fails++;
        console.log(`[Queue] 跳过无音源歌曲 "${song.name}"`);
        if (fails >= MAX_FAILS) break;
        continue;
      }
      fails = 0;
      if ((await readPlayGen()) !== genAtStart) return;

      const queueNow = await TrackPlayer.getQueue();
      const activeNow = await activeIndex(queueNow, activeId);
      if (activeNow < 0) return;
      const tailNow = tailIds(queueNow, activeNow);
      if (tailNow.length !== queuedIds.length || !tailNow.every((tailId, index) => queuedIds[index] === tailId)) {
        break;
      }
      await TrackPlayer.add(toTrack(song, audio));
      queuedIds.push(id);
      if (queuedIds.length === 1 && await resumeIfEnded(activeId, genAtStart)) return;
      if (!headless && mode === PLAY_MODE_SHUFFLE && queuedIds.length === 1) {
        g.__nextShuffleIndex = findIndexById(live.playList, id);
      }
      console.log(`[Queue] ${headless ? '后台补队' : '入队'} "${song.name}" (${reason})`);
    }

    if (queuedIds.length > 0) {
      await writePlan({ ...planForSave, ids: queuedIds });
    }

    await resumeIfEnded(activeId, genAtStart);
  });
}

export function ensureNativeQueue(reason: string): Promise<void> {
  if (Platform.OS === 'web') return Promise.resolve();
  if (inflight) {
    rerun = true;
    if (reason.includes('end') || reason === 'mode-change' || reason === 'source-change' || reason === 'pb-active' || reason === 'play-start') {
      interruptLookahead?.(reason);
    }
    return inflight;
  }
  const run = (async () => {
    do {
      rerun = false;
      try {
        await runOnce(reason);
      } catch (e) {
        console.warn(`[Queue] ensure 失败 (${reason}):`, e);
      }
    } while (rerun);
  })().finally(() => {
    inflight = null;
  });
  inflight = run;
  return run;
}

/** 按键切歌可以在列表末尾绕回。自然播完仍遵循顺序播放的停止规则。 */
export async function playRemoteStep(direction: number, valid = () => true, anchor?: string): Promise<void> {
  if (Platform.OS === 'web' || !Number.isSafeInteger(direction) || !direction || !valid()) return;
  const before = await readPlayGen();
  const activeIdx = await TrackPlayer.getActiveTrackIndex();
  if (activeIdx == null || activeIdx < 0) return;
  const queue = await TrackPlayer.getQueue();
  const activeId = queue[activeIdx]?.id;
  if (activeId == null || (anchor != null && String(activeId) !== anchor)) return;

  if (queue[activeIdx + direction]) {
    if (await readPlayGen() !== before || await TrackPlayer.getActiveTrackIndex() !== activeIdx) return;
    if (valid()) await TrackPlayer.skip(activeIdx + direction);
    return;
  }

  const snap = await readSnapshot();
  if (!snap || !snap.playList.length) return;
  const index = findIndexById(snap.playList, activeId);
  if (index < 0) return;
  const length = snap.playList.length;
  const offset = snap.playMode === PLAY_MODE_SHUFFLE && length > 1
    ? 1 + Math.floor(Math.random() * (length - 1))
    : direction;
  const target = (index + (offset % length) + length) % length;
  const song = snap.playList[target];
  const audio = await resolveAudio(song, snap);
  if (!audio) return;
  const playing = await TrackPlayer.getPlayWhenReady();
  if (await readPlayGen() !== before || await TrackPlayer.getActiveTrackIndex() !== activeIdx ||
      (await TrackPlayer.getActiveTrack())?.id !== activeId || !valid()) return;

  const gen = await bumpPlayGen();
  g.__nextShuffleIndex = null;
  lastPublishedSig = '';
  await writePlan(null);
  const repeat = snap.playMode === PLAY_MODE_LOOP || (snap.playMode === PLAY_MODE_SHUFFLE && length === 1);
  await TrackPlayer.setRepeatMode(repeat ? RepeatMode.Track : RepeatMode.Off);
  if (await readPlayGen() !== gen || !valid()) return;
  await TrackPlayer.reset();
  if (await readPlayGen() !== gen) return;
  await TrackPlayer.add(toTrack(song, audio));
  if (await readPlayGen() !== gen) return;
  if (playing) await TrackPlayer.play();
  // 界面和自然切歌一样通过 PlaybackActiveTrackChanged 同步。
  void ensureNativeQueue('play-start');
}

/** 播放模式切换后丢掉已规划的下一首，按新模式重排原生队列。 */
export async function onPlayModeChanged(): Promise<void> {
  g.__nextShuffleIndex = null;
  lastPublishedSig = '';
  await writePlan(null);
  await ensureNativeQueue('mode-change');
}
