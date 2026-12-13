import * as MediaLibrary from 'expo-media-library';
import { StorageAccessFramework } from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import type { SongResult } from '../types';

export type LocalScan =
  | { status: 'ready'; songs: SongResult[] }
  | { status: 'denied' | 'blocked' | 'unavailable' | 'failed' };

function filename(uri: string) {
  let name = uri;
  try { name = decodeURIComponent(uri); } catch { /* 文件名可以包含原始百分号 */ }
  return name.split('/').pop() || '';
}

function localSong(id: string, uri: string, name: string, seconds = 0): SongResult {
  const duration = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : 0;
  return {
    id: 'local-' + id,
    localUri: uri,
    name: name.replace(/\.[^.]+$/, '') || '未命名音频',
    ar: [{ name: '本地音乐', id: 0 }],
    al: { name: '本地音乐', id: 0, picUrl: '' },
    picUrl: '', duration, dt: duration, count: 0,
  } as SongResult;
}

export async function scanDeviceMusic(
  requestAccess: boolean,
  cancelled: () => boolean = () => false,
): Promise<LocalScan> {
  try {
    if (!(await MediaLibrary.isAvailableAsync())) return { status: 'unavailable' };
    let permission = await MediaLibrary.getPermissionsAsync(false, ['audio']);
    if (!permission.granted && permission.canAskAgain && requestAccess && !cancelled()) {
      permission = await MediaLibrary.requestPermissionsAsync(false, ['audio']);
    }
    if (!permission.granted) return { status: permission.canAskAgain ? 'denied' : 'blocked' };
  } catch (error) {
    console.warn('[LocalMusic] 无法检查音频权限', error instanceof Error ? error.message : '');
    return { status: 'unavailable' };
  }

  const songs = new Map<string, SongResult>();
  const cursors = new Set<string>();
  let after: string | undefined;
  try {
    while (!cancelled()) {
      const page: MediaLibrary.PagedInfo<MediaLibrary.Asset> = await MediaLibrary.getAssetsAsync({
        mediaType: 'audio', first: 250, after,
        sortBy: Platform.OS === 'android' ? [['default', false]] : undefined,
      });
      for (const asset of page.assets) {
        if (!asset.id || songs.has(asset.id)) continue;
        const path = asset.uri === 'file://null' || asset.uri === 'file://' ? '' : asset.uri;
        let uri = path;
        // Android 的媒体库可能只有 MediaStore ID，没有可读的文件路径。
        if (Platform.OS === 'android' && /^\d+$/.test(asset.id) &&
            (!uri || (uri.startsWith('file:') && /[#?%]/.test(uri)))) {
          uri = 'content://media/external/audio/media/' + asset.id;
        }
        if (!uri) continue;
        const song = localSong(asset.id, uri, asset.filename || filename(path || ''), asset.duration);
        song.localModified = asset.modificationTime;
        songs.set(asset.id, song);
      }
      if (!page.hasNextPage) break;
      if (!page.endCursor || cursors.has(page.endCursor)) throw new Error('媒体库分页游标未前进');
      after = page.endCursor;
      cursors.add(after);
    }
    return { status: 'ready', songs: [...songs.values()] };
  } catch (error) {
    console.warn('[LocalMusic] 读取媒体库失败', error instanceof Error ? error.message : '');
    return { status: 'failed' };
  }
}

// Android 系统选择器只读取用户点选的目录这一层，保留原始 content URI 供播放器读取。
export async function scanMusicFolder(directoryUri: string): Promise<SongResult[]> {
  const entries = await StorageAccessFramework.readDirectoryAsync(directoryUri);
  const songs: SongResult[] = [];
  for (const uri of new Set(entries)) {
    const name = filename(uri);
    if (!/\.(mp3|m4a|aac|flac|wav|ogg|opus|amr|oga|aiff?|alac|wma)$/i.test(name)) continue;
    // 避免把目录和文件名放入播放日志使用的歌曲 ID。
    let hash = 2166136261;
    for (let i = 0; i < uri.length; i++) hash = Math.imul(hash ^ uri.charCodeAt(i), 16777619);
    songs.push(localSong('folder-' + (hash >>> 0).toString(36), uri, name));
  }
  return songs;
}
