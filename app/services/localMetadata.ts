import { NativeModules, Platform } from 'react-native';
import type { SongResult } from '../types';

interface Tags {
  title?: string;
  artist?: string;
  album?: string;
  duration?: number;
  artwork?: string;
}

const cache = new Map<string, Promise<Tags>>();
const waiting: (() => void)[] = [];
let busy = 0;

// 只处理可见行和待播歌曲，不要在扫描时就解码整个音乐库。
async function readTags(uri: string, version: string): Promise<Tags> {
  if (busy >= 2) await new Promise<void>(resolve => waiting.push(resolve));
  else busy++;
  try {
    return await NativeModules.TrackPlayerModule.readLocalAudio(uri, version);
  } catch {
    return {};
  } finally {
    const next = waiting.shift();
    if (next) next();
    else busy--;
  }
}

export function applyTags(song: SongResult, tags: Tags): SongResult {
  const duration = tags.duration || song.duration || song.dt || 0;
  const picUrl = tags.artwork || song.picUrl || song.al?.picUrl || '';
  return {
    ...song, name: tags.title || song.name, picUrl, duration, dt: duration,
    ar: tags.artist ? [{ ...song.ar[0], name: tags.artist }] : song.ar,
    al: { ...song.al, name: tags.album || song.al?.name || '本地音乐', picUrl },
  };
}

export async function localMetadata(song: SongResult): Promise<SongResult> {
  if (!song.localUri || Platform.OS !== 'android' || !NativeModules?.TrackPlayerModule?.readLocalAudio) return song;
  const uri = song.localUri;
  const version = String(song.localModified ?? 0);
  const key = uri + '|' + version;
  let tags = cache.get(key);
  if (!tags) {
    // MediaStore URI 允许读取系统缩略图，播放器仍保留原始文件地址。
    const id = /^local-(\d+)$/.exec(String(song.id))?.[1];
    tags = readTags(id ? 'content://media/external/audio/media/' + id : uri, version);
    cache.set(key, tags);
    if (cache.size > 256) cache.delete(cache.keys().next().value!);
  }
  return applyTags(song, await tags);
}

export async function localPlaybackSong(song: SongResult): Promise<SongResult> {
  if (!song.localUri) return song;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([localMetadata(song), new Promise<SongResult>(resolve => {
      timeout = setTimeout(() => resolve(song), 850);
    })]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
