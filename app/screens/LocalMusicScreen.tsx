import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, ActivityIndicator,
  Alert, AppState, Linking, Platform,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { StorageAccessFramework } from 'expo-file-system/legacy';
import { scanDeviceMusic, scanMusicFolder, type LocalScan } from '../services/localMusic';

import { localMetadata } from '../services/localMetadata';
import type { SongResult } from '../types';
import { useSongActionSheet } from '../hooks/useSongActionSheet';
import SongActionSheet from '../components/music/SongActionSheet';
import NetworkImage from '../components/common/NetworkImage';
import { usePlayer } from '../hooks/usePlayer';
import { usePlaylist } from '../hooks/usePlaylist';
import { useAppTheme } from '../theme/ThemeContext';
import { Spacing, BorderRadius } from '../theme/spacing';

const messages = {
  denied: ['需要音乐与音频权限', '允许访问后，即可在这里播放设备上的音乐。'],
  blocked: ['音乐访问权限未开启', '请在系统设置的应用权限中允许访问音乐与音频，返回后会自动扫描。'],
  unavailable: ['无法访问系统媒体库', '请检查是否已安装包含音频读取权限的新版应用。'],
  failed: ['读取音乐失败', '请检查存储设备是否可用，或重新选择文件夹。'],
} as const;

function LocalRow({ song, onPress, onMore }: { song: SongResult; onPress: () => void; onMore: (item: SongResult) => void }) {
  const { colors } = useAppTheme();
  const [item, setItem] = useState(song);
  useEffect(() => {
    let cancelled = false;
    localMetadata(song).then(value => { if (!cancelled) setItem(value); });
    return () => { cancelled = true; };
  }, [song]);
  return (
    <TouchableOpacity style={styles.item} onPress={onPress} activeOpacity={0.7}>
      <NetworkImage uri={item.picUrl} style={styles.itemIcon} placeholder={
        <View style={[styles.itemIcon, { backgroundColor: colors.primary + '20' }]}>
          <MaterialCommunityIcons name="paw" size={22} color={colors.primary} />
        </View>
      } />
      <View style={styles.itemInfo}>
        <Text style={[styles.itemName, { color: colors.text }]} numberOfLines={1}>{item.name}</Text>
        <Text style={[styles.itemArtist, { color: colors.textSecondary }]} numberOfLines={1}>
          {item.ar[0]?.name}{item.al.name !== '本地音乐' ? ' · ' + item.al.name : ''}
        </Text>
      </View>
      <TouchableOpacity style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
        accessibilityLabel={'更多操作，' + item.name} onPress={() => onMore(item)}>
        <MaterialCommunityIcons name="dots-horizontal" size={22} color={colors.textSecondary} />
      </TouchableOpacity>
    </TouchableOpacity>
  );
}

export default function LocalMusicScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { colors } = useAppTheme();
  const { playSong } = usePlayer();
  const menu = useSongActionSheet({ onPlay: (_song, index) => handlePlay(index) });
  const { playAll } = usePlaylist();

  const [result, setResult] = useState<LocalScan | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const sequence = useRef(0);
  const fromSettings = useRef(false);

  const scan = useCallback(async (directory: string | null, ask: boolean) => {
    const id = ++sequence.current;
    const cancelled = () => sequence.current !== id;
    setFolder(directory);
    setResult(null);
    try {
      const next: LocalScan = directory
        ? { status: 'ready', songs: await scanMusicFolder(directory) }
        : await scanDeviceMusic(ask, cancelled);
      if (!cancelled()) setResult(next);
    } catch {
      if (!cancelled()) setResult({ status: 'failed' });
    }
  }, []);

  useEffect(() => {
    const cancelScan = () => { sequence.current++; };
    scan(null, true);
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active' && fromSettings.current) {
        fromSettings.current = false;
        scan(null, false);
      }
    });
    return () => {
      cancelScan();
      listener.remove();
    };
  }, [scan]);

  const openSettings = async () => {
    fromSettings.current = true;
    try {
      await Linking.openSettings();
    } catch {
      fromSettings.current = false;
      Alert.alert('无法打开设置', '请在系统设置中找到本应用并开启音乐与音频权限。');
    }
  };

  const selectFolder = async () => {
    const id = sequence.current;
    setPicking(true);
    try {
      const choice = await StorageAccessFramework.requestDirectoryPermissionsAsync();
      if (choice.granted && sequence.current === id) await scan(choice.directoryUri, false);
    } catch {
      Alert.alert('无法选择文件夹', '请使用系统文件管理器选择存放音乐的目录。');
    } finally {
      setPicking(false);
    }
  };

  const songs = result?.status === 'ready' ? result.songs : [];
  const [title, hint] = result && result.status !== 'ready'
    ? messages[result.status]
    : folder
      ? ['该目录没有音乐', '只读取当前目录，请直接选择包含音频文件的子文件夹。']
      : ['系统媒体库没有音频', '请将音乐放入设备的音乐目录后刷新。应用内下载的歌曲可在下载管理中查看。'];

  const handlePlay = (index: number) => {
    playAll(songs, index);
    playSong(songs[index]);
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <SongActionSheet visible={menu.showSheet} song={menu.actionSong} actions={menu.actionItems} onClose={menu.handleClose} />
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backBtn}>
          <MaterialCommunityIcons name="chevron-left" size={26} color={colors.text} />
        </TouchableOpacity>
        <Text style={[styles.title, { color: colors.text }]}>本地音乐</Text>
        <TouchableOpacity accessibilityLabel="重新扫描" style={styles.refreshBtn} disabled={!result || picking}
          onPress={() => scan(folder, true)}>
          <MaterialCommunityIcons name="refresh" size={22} color={colors.primary} />
        </TouchableOpacity>
      </View>
      <View style={styles.tools}>
        <Text style={{ flex: 1, color: colors.textSecondary }}>
          {folder ? '所选文件夹' : '设备音乐'}{result?.status === 'ready' ? ' · ' + songs.length + ' 首' : ''}
        </Text>
        {folder && <TouchableOpacity style={styles.tool} onPress={() => scan(null, false)}>
          <Text style={{ color: colors.primary }}>返回媒体库</Text>
        </TouchableOpacity>}
        {Platform.OS === 'android' && (
          <TouchableOpacity style={styles.tool} disabled={picking || result === null} onPress={selectFolder}>
            <MaterialCommunityIcons name="folder-open-outline" size={18} color={colors.primary} />
            <Text style={{ color: colors.primary }}>选择文件夹</Text>
          </TouchableOpacity>
        )}
      </View>
      {!result ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={[styles.scanText, { color: colors.textSecondary }]}>正在扫描本地音乐…</Text>
        </View>
      ) : songs.length === 0 ? (
        <View style={styles.empty}>
          <MaterialCommunityIcons name="folder-music-outline" size={56} color={colors.textSecondary} />
          <Text style={[styles.emptyText, { color: colors.text }]}>{title}</Text>
          <Text style={[styles.emptyHint, { color: colors.textSecondary }]}>{hint}</Text>
          <TouchableOpacity style={[styles.retry, { backgroundColor: colors.primary }]}
            onPress={result.status === 'blocked' ? openSettings : () => scan(folder, true)}>
            <Text style={styles.retryText}>{result.status === 'blocked' ? '去设置' : result.status === 'denied' ? '允许访问' : '重新扫描'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.tool} onPress={() => navigation.navigate('Download')}>
            <Text style={{ color: colors.primary }}>查看已下载音乐</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={songs}
          keyExtractor={(item) => String(item.id)}
          windowSize={5}
          renderItem={({ item, index }) => <LocalRow song={item} onPress={() => handlePlay(index)}
            onMore={song => menu.handlePress(song, index)} />}
          contentContainerStyle={{ paddingBottom: insets.bottom + 80 }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  tools: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.lg, gap: 12 },
  tool: { minHeight: 44, flexDirection: 'row', gap: 5, justifyContent: 'center', alignItems: 'center' },
  retry: { marginTop: 16, minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 24 },
  retryText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  scanText: { fontSize: 14 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.md, paddingBottom: Spacing.sm },
  backBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontSize: 18, fontWeight: '700', textAlign: 'center' },
  refreshBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 32 },
  emptyText: { fontSize: 15 },
  emptyHint: { fontSize: 12, textAlign: 'center', lineHeight: 18 },
  item: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.lg, paddingVertical: Spacing.md },
  itemIcon: { width: 44, height: 44, borderRadius: BorderRadius.md, alignItems: 'center', justifyContent: 'center' },
  itemInfo: { marginLeft: Spacing.md, flex: 1 },
  itemName: { fontSize: 15, fontWeight: '600' },
  itemArtist: { fontSize: 12, marginTop: 2 },
});
