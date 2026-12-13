import { useCallback, useMemo, useRef, useState } from 'react';
import { useNavigation } from '@react-navigation/native';
import { getMusicDetail, updatePlaylistTracks } from '../api/music';
import { getUserPlaylist } from '../api/user';
import { useUserStore } from '../store/userStore';
import { usePlaylistStore } from '../store/playlistStore';
import { onPlayModeChanged } from '../services/queueKeeper';
import { useFavorite } from './useFavorite';
import { useDownload } from './useDownload';
import { showToast } from '../components/ui/Toast';
import { formatTime } from '../utils/format';
import type { SongActionItem } from '../components/music/SongActionSheet';
import type { SongResult } from '../types';

interface Options {
  onPlay: (song: SongResult, index: number) => void;
  onReparse?: (song: SongResult) => void;
  onUnlike?: (id: number) => void;
  onRemoveFromQueue?: (id: SongResult['id']) => void;
  playlistId?: number; // 仅自己创建的歌单传入
  onRemoveFromPlaylist?: (id: SongResult['id']) => void;
  extra?: SongActionItem[];
}

type Choice = { id: number; name: string };
export function useSongActionSheet(options: Options) {
  const navigation = useNavigation();
  const { download, checkDownloaded } = useDownload();
  const { isFavorite, toggleFavorite } = useFavorite();
  const [actionSong, setActionSong] = useState<SongResult | null>(null);
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [submitting, setSubmitting] = useState('');
  const request = useRef(0);
  const index = useRef(0);

  const handleClose = useCallback(() => {
    request.current++;
    setActionSong(null);
    setChoices(null);
    setSubmitting('');
  }, []);
  const handlePress = useCallback((song: SongResult, position: number) => {
    handleClose();
    index.current = position;
    setActionSong(song);
  }, [handleClose]);

  const actionItems = useMemo<SongActionItem[]>(() => {
    if (!actionSong) return [];
    const s = actionSong;
    const id = Number(s.id);
    const online = !s.localUri && Number.isSafeInteger(id) && id > 0;
    const artists = s.ar?.length ? s.ar : s.artists ?? s.song?.artists ?? [];
    const album = s.al || s.album || s.song?.album;
    const liked = online && isFavorite(id);
    const mv = Number(s.mv || s.mvid || s.song?.mv || s.song?.mvid);
    const closeThen = (fn: () => void) => () => { handleClose(); fn(); };
    const run = async (key: string, action: (active: () => boolean) => Promise<void>) => {
      const token = ++request.current;
      const active = () => token === request.current;
      setSubmitting(key);
      try { await action(active); }
      catch (e) {
        if (active()) showToast({ title: '操作失败', message: e instanceof Error ? e.message : '请稍后再试' });
      } finally { if (active()) setSubmitting(''); }
    };
    const changePlaylist = (pid: number, op: 'add' | 'del') =>
      run(op === 'add' ? 'list-' + pid : 'remove', async active => {
        const { data } = await updatePlaylistTracks({ op, pid, tracks: String(id) });
        const result = data?.body || data;
        if (result?.code !== 200) throw new Error(result?.message || result?.msg || '请检查歌单和登录状态');
        if (op === 'del') options.onRemoveFromPlaylist?.(s.id);
        if (active()) {
          handleClose();
          showToast({ title: op === 'add' ? '已添加到歌单' : '已从歌单移除' });
        }
      });
    const items: SongActionItem[] = [];
    if (choices) {
      items.push({ key: 'back', label: '返回歌曲菜单', icon: 'arrow-left', onPress: () => setChoices(null) });
      for (const list of choices) items.push({
        key: 'list-' + list.id, label: list.name, icon: 'playlist-plus',
        onPress: () => changePlaylist(list.id, 'add'),
      });
    } else {
      items.push(
        { key: 'play', label: '播放', icon: 'play', onPress: closeThen(() => options.onPlay(s, index.current)) },
        { key: 'next', label: '下一首播放', icon: 'skip-next', onPress: closeThen(() => {
          const queue = usePlaylistStore.getState();
          if (String(queue.getCurrentSong()?.id) === String(s.id)) return showToast({ title: '已经是当前歌曲' });
          queue.addToNextPlay(s);
          showToast({ title: '已设为下一首' });
        }) },
        { key: 'queue', label: '添加到播放队列末尾', icon: 'playlist-music', onPress: closeThen(() => {
          const queue = usePlaylistStore.getState();
          if (queue.playList.some(t => String(t.id) === String(s.id))) return showToast({ title: '歌曲已在队列中' });
          queue.setPlayList([...queue.playList, s], true);
          void onPlayModeChanged().catch(() => {});
          showToast({ title: '已添加到队列末尾' });
        }) },
      );
      if (online) {
        items.push({
          key: 'add', label: '添加到歌单', icon: 'folder-plus-outline',
          onPress: () => run('add', async active => {
            const uid = useUserStore.getState().user?.userId;
            if (!uid) { handleClose(); navigation.navigate('Login'); return; }
            const { data } = await getUserPlaylist(uid, 1000);
            if (!active() || uid !== useUserStore.getState().user?.userId) return;
            if (data?.code !== 200) throw new Error(data?.message || '无法获取歌单');
            const lists = (data.playlist || []).filter((p: any) =>
              Number(p.creator?.userId ?? p.userId) === uid && !p.subscribed && p.specialType !== 5);
            if (!lists.length) return showToast({ title: '请先创建一个歌单' });
            setChoices(lists);
          }),
        }, {
          key: 'like', label: liked ? '取消收藏' : '收藏', icon: liked ? 'heart' : 'heart-outline',
          onPress: () => run('like', async active => {
            const result = await toggleFavorite(id);
            if (result === false) options.onUnlike?.(id);
            if (active() && result !== undefined) {
              handleClose();
              showToast({ title: result ? '已收藏' : '已取消收藏' });
            }
          }),
        });
        if (options.onReparse) items.push({ key: 'source', label: '选择播放音源', icon: 'swap-horizontal-bold',
          onPress: closeThen(() => options.onReparse?.(s)) });
        for (const artist of artists) if (Number(artist.id) > 0 && !items.some(item => item.key === 'artist-' + artist.id)) items.push({
          key: 'artist-' + artist.id, label: '歌手 · ' + artist.name, icon: 'account-music-outline',
          onPress: closeThen(() => navigation.navigate('ArtistDetail', { id: Number(artist.id) })),
        });
        if (Number(album?.id) > 0) items.push({ key: 'album', label: '专辑 · ' + album.name, icon: 'album',
          onPress: closeThen(() => navigation.navigate('AlbumDetail', { id: Number(album.id) })) });
      }
      items.push({ key: 'details', label: online ? '歌曲详情' : '文件详情', icon: 'information-outline',
        onPress: () => run('details', async active => {
          const track = online ? await getMusicDetail([id]).then(r => r.data?.songs?.[0]).catch(() => null) : null;
          if (!active()) return;
          const names = (track?.ar || artists).map((a: { name: string }) => a.name).join(' / ');
          const duration = track?.dt || s.dt || s.duration;
          showToast({ title: track?.name || s.name, message: [
            names, track?.al?.name || album?.name, duration && formatTime(duration / 1000),
            track?.alia?.join(' / '), track?.publishTime && new Date(track.publishTime).toLocaleDateString(),
            online ? '歌曲 ID ' + id : s.localUri,
          ].filter(Boolean).join('\n') });
        }) });
      if (online) {
        items.push(
          { key: 'download', label: checkDownloaded(id) ? '查看下载' : '下载', icon: 'download-outline',
            onPress: closeThen(() => {
              if (checkDownloaded(id)) return navigation.navigate('Download');
              void download(s).catch(() => showToast({ title: '下载失败' }));
              showToast({ title: '已加入下载', buttons: [{ text: '知道了' }, { text: '查看下载', onPress: () => navigation.navigate('Download') }] });
            }) },
          { key: 'similar', label: '相似推荐', icon: 'shape-plus-outline',
            onPress: closeThen(() => navigation.navigate('Similar', { id, type: 'song' })) },
          { key: 'comment', label: '查看歌曲评论', icon: 'comment-text-outline',
            onPress: closeThen(() => navigation.navigate('Comment', { id, type: 'music' })) },
        );
        if (mv > 0) items.push({ key: 'mv', label: '查看 MV', icon: 'filmstrip',
          onPress: closeThen(() => navigation.navigate('MvPlayer', { id: mv })) });
        if (options.extra) items.push(...options.extra);
        if (options.playlistId) items.push({ key: 'remove', label: '从歌单中删除', icon: 'trash-can-outline',
          destructive: true, onPress: () => changePlaylist(options.playlistId!, 'del') });
      }
      if (options.onRemoveFromQueue) items.push({ key: 'unqueue', label: '移出队列', icon: 'playlist-remove',
        destructive: true, onPress: closeThen(() => options.onRemoveFromQueue?.(s.id)) });
    }
    return items.map(item => ({ ...item, loading: submitting === item.key, disabled: !!submitting || item.disabled }));
  }, [actionSong, choices, submitting, options, navigation, download, checkDownloaded, isFavorite, toggleFavorite, handleClose]);

  return { actionSong, showSheet: !!actionSong, actionItems, handlePress, handleClose };
}
