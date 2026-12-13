import { useTrackMenu } from '../components/music/useTrackMenu';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Image,
  InteractionManager,
  Platform,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useFocusEffect, useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';

import { usePlayer } from '../hooks/usePlayer';
import { usePlaylist } from '../hooks/usePlaylist';
import { useAppTheme } from '../theme/ThemeContext';
import { Spacing, BorderRadius } from '../theme/spacing';
import { Typography } from '../theme/typography';
import { getMusicDetail } from '../api/music';
import { discoverBanners, type BannerItem, getPersonalizedPlaylist, getRecommendMusic, getHotSinger, getPersonalizedMV, getDayRecommend, getPersonalFM, getNewAlbum } from '../api/home';
import { getToplist } from '../api/list';
import { usePlayerStore } from '../store/playerStore';
import { useUserStore } from '../store/userStore';
import { usePlayHistoryStore } from '../store/playHistoryStore';
import { useSettingsStore } from '../store/settingsStore';
import { arrangeSections } from '../utils/sectionOrder';
import SectionEditor from '../components/common/SectionEditor';
import NetworkImage from '../components/common/NetworkImage';
import type { SongResult, RootStackParamList, RootStackScreenProps } from '../types';

const { width: SCREEN_WIDTH } = Dimensions.get('window');
const CARD_GAP = 10;
const CARD_COLUMNS = 2;
const CARD_SIZE = (SCREEN_WIDTH - Spacing.lg * 2 - CARD_GAP) / CARD_COLUMNS;

// 发现页一行三个入口
const NAV_CARD_WIDTH = (SCREEN_WIDTH - Spacing.lg * 2 - 10 * 2) / 3;

interface PlaylistItem {
  id: number;
  name: string;
  picUrl: string;
  playCount: number;
}

interface ArtistItem {
  id: number;
  name: string;
  picUrl: string;
}

interface AlbumItem {
  id: number;
  name: string;
  picUrl: string;
  artistName: string;
}

function formatPlayCount(count: number): string {
  if (count >= 100000000) return `${(count / 100000000).toFixed(1)}亿`;
  if (count >= 10000) return `${(count / 10000).toFixed(1)}万`;
  return String(count);
}

const homeItems = [
  { key: 'daily', label: '每日推荐' },
  { key: 'shortcuts', label: '私人 FM 与探索新歌' },
  { key: 'recent', label: '继续收听' },
  { key: 'playlists', label: '推荐歌单' },
  { key: 'artists', label: '常听歌手' },
] as const;

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 6) return '夜深了';
  if (hour < 12) return '早上好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

export default function HomeScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const navigation = useNavigation<RootStackScreenProps<'Home' | 'Discover'>['navigation']>();
  const insets = useSafeAreaInsets();
  const { playSong } = usePlayer();
  const { playAll } = usePlaylist();
  const user = useUserStore((s) => s.user);
  const route = useRoute<RouteProp<RootStackParamList, 'Home' | 'Discover'>>();
  const discover = route.name === 'Discover';
  const newSongsAt = route.params?.newSongsAt;
  const scroll = useRef<ScrollView>(null);
  const [songsTop, setSongsTop] = useState<number>();
  const recent = usePlayHistoryStore((s) => s.musicHistory);
  const homeOrder = useSettingsStore(s => s.sections.home);
  const frequent = useMemo(() => {
    const artists = new Map<number, ArtistItem & { count: number }>();
    for (const song of recent) {
      for (const artist of song.ar ?? song.artists ?? song.song?.artists ?? []) {
        if (!artist.id || artist.id <= 0) continue;
        const old = artists.get(artist.id);
        if (old) old.count++;
        else artists.set(artist.id, {
          id: artist.id, name: artist.name, count: 1,
          picUrl: artist.picUrl || artist.img1v1Url || song.picUrl || song.al?.picUrl,
        });
      }
    }
    return [...artists.values()].sort((a, b) => b.count - a.count).slice(0, 10);
  }, [recent]);
  const requestId = useRef(0);
  const accountId = discover ? undefined : user?.userId;

  const [banners, setBanners] = useState<BannerItem[]>([]);
  const [playlists, setPlaylists] = useState<PlaylistItem[]>([]);
  const [recommendSongs, setRecommendSongs] = useState<SongResult[]>([]);
  const [hotSingers, setHotSingers] = useState<ArtistItem[]>([]);
  const [newAlbums, setNewAlbums] = useState<AlbumItem[]>([]);
  const [dailySongs, setDailySongs] = useState<SongResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);
  const [activeBannerIndex, setActiveBannerIndex] = useState(0);

  // 发现页快捷入口封面
  const [toplistCover, setToplistCover] = useState('');
  const [mvCover, setMvCover] = useState('');
  const fetchData = useCallback(async () => {
    const id = ++requestId.current;
    setError(false);
    // 分区展示，只有刷新指示器需要等待本页请求全部完成。
    async function section<T>(promise: Promise<T>, apply: (data: T) => void) {
      const data = await promise;
      if (id === requestId.current) apply(data);
    }
    const jobs: Promise<void>[] = [];
    if (discover) {
      jobs.push(
        section(discoverBanners(Platform.OS), setBanners),
        section(getRecommendMusic({ limit: 20 }), ({ data }) => {
          if (!Array.isArray(data?.result) || !data.result.length) throw new Error('暂时没有新歌');
          setRecommendSongs(data.result.map(item => ({
            ...item, ar: item.ar ?? item.song?.artists ?? item.artists ?? [],
            al: item.al ?? item.song?.album ?? item.album,
            dt: item.dt ?? item.song?.duration ?? item.duration,
          })));
        }),
        section(getHotSinger({ offset: 0, limit: 10 }), ({ data }) => setHotSingers((data?.artists ?? []).map((a: any) => ({
          id: a.id, name: a.name, picUrl: a.picUrl || a.img1v1Url,
        })))),
        section(getNewAlbum(), ({ data }) => setNewAlbums((data?.albums ?? []).slice(0, 10).map((a: any) => ({
          id: a.id, name: a.name, picUrl: a.picUrl || a.blurPicUrl, artistName: a.artist?.name || '未知歌手',
        })))),
        section(getToplist(), ({ data }) => setToplistCover(data?.list?.[0]?.coverImgUrl ?? '')),
        section(getPersonalizedMV(), ({ data }) => setMvCover(data?.result?.[0]?.picUrl ?? '')),
      );
    } else {
      jobs.push(section(getPersonalizedPlaylist(6), ({ data }) => setPlaylists(data?.result ?? [])));
      if (accountId) {
        jobs.push(section(getDayRecommend(), ({ data }) => setDailySongs(data?.data?.dailySongs ?? [])));
      } else setDailySongs([]);
    }
    const results = await Promise.allSettled(jobs);
    if (id !== requestId.current) return;
    setError(results.some((result) => result.status === 'rejected'));
    setLoading(false);
    setRefreshing(false);
  }, [discover, accountId]);

  useEffect(() => {
    const invalidate = () => { requestId.current++; };
    setDailySongs([]);
    const handle = InteractionManager.runAfterInteractions(() => { fetchData(); });
    return () => {
      invalidate();
      handle.cancel();
    };
  }, [fetchData]);

  // 首页快捷入口只定位一次，等待轮播、歌手和新碟加载完，避免上方内容改变位置。
  useFocusEffect(useCallback(() => {
    if (!discover || !newSongsAt || loading) return;
    if (recommendSongs.length && songsTop == null) return;
    const frame = requestAnimationFrame(() => {
      scroll.current?.scrollTo({ y: recommendSongs.length ? songsTop : 0, animated: true });
      navigation.setParams({ newSongsAt: undefined });
    });
    return () => cancelAnimationFrame(frame);
  }, [discover, newSongsAt, loading, recommendSongs.length, songsTop, navigation]));

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    fetchData();
  }, [fetchData]);

  const handlePlaySong = useCallback(
    (song: SongResult, index: number) => {
      playAll(recommendSongs, index);
      playSong(song);
    },
    [recommendSongs, playAll, playSong]
  );

  const menu = useTrackMenu({ onPlay: handlePlaySong });
  const handleBannerScroll = useCallback((e: any) => {
    const offsetX = e.nativeEvent.contentOffset.x;
    const index = Math.round(offsetX / SCREEN_WIDTH);
    setActiveBannerIndex(index);
  }, []);

  const bannerRequest = useRef(0);
  const handleBannerPress = async ({ targetId: id, targetType, url }: BannerItem) => {
    const token = ++bannerRequest.current;
    const current = usePlayerStore.getState().playMusic;
    try {
      if (id > 0) {
        switch (targetType) {
          case 1: {
            const { data } = await getMusicDetail([id]);
            if (token !== bannerRequest.current || !navigation.isFocused() || usePlayerStore.getState().playMusic !== current) return;
            const track = data?.songs?.[0];
            if (!track) throw new Error();
            const song = { ...track, picUrl: track.al?.picUrl || '' };
            playAll([song], 0);
            await playSong(song);
            return;
          }
          case 1000: return navigation.navigate('PlaylistDetail', { id });
          case 100:
          case 1002: return navigation.navigate('ArtistDetail', { id });
          case 10:
          case 1003: return navigation.navigate('AlbumDetail', { id });
          case 1004: return navigation.navigate('MvPlayer', { id });
        }
      }
      if (url) await Linking.openURL(url);
      else Alert.alert('该活动暂不支持在应用内打开');
    } catch { Alert.alert('暂时无法打开，请稍后重试'); }
  };

  const playFM = async () => {
    if (!user) return navigation.navigate('Login');
    try {
      const results = await Promise.allSettled([getPersonalFM(), getPersonalFM(), getPersonalFM()]);
      const unique = new Map<number, SongResult>();
      for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        for (const s of result.value.data?.data ?? []) {
          unique.set(s.id, {
            id: s.id, name: s.name, picUrl: s.album?.picUrl || s.picUrl || '',
            ar: s.artists ?? [], al: s.album, count: 0, dt: s.duration,
          });
        }
      }
      const songs = Array.from(unique.values());
      if (!songs.length) throw new Error();
      playAll(songs, 0);
      playSong(songs[0]);
    } catch {
      Alert.alert('私人 FM 暂时不可用', '请稍后重试');
    }
  };

  const featured = dailySongs[0];
  const featuredCover = featured?.al?.picUrl || featured?.picUrl;
  const quickNavItems = [
    {
      icon: 'trophy' as const,
      label: '排行榜',
      coverUrl: toplistCover,
      onPress: () => navigation.navigate('Toplist'),
    },
    {
      icon: 'television-classic' as const,
      label: 'MV',
      coverUrl: mvCover,
      onPress: () => navigation.navigate('MvList'),
    },
    {
      icon: 'playlist-music' as const,
      label: '歌单广场',
      coverUrl: hotSingers[0]?.picUrl || '',
      onPress: () => navigation.navigate('PlaylistSquare'),
    },
  ];

  const artists = discover ? hotSingers : frequent;
  const sections = {
    daily: () => (
      <View style={styles.featuredCard}>
        {featuredCover ? <NetworkImage uri={featuredCover} style={StyleSheet.absoluteFillObject} />
          : <Image source={require('../../assets/dog-theme/A_dreamy__warm_abstract_backgr_2026-05-18T07-11-30.png')}
              style={[StyleSheet.absoluteFill, { width: '100%', height: '100%' }]} />}
        <LinearGradient style={StyleSheet.absoluteFill} colors={['#10101418', '#101014d9']} />
        <TouchableOpacity style={{ flex: 1 }} onPress={() => navigation.navigate(user ? 'DailyRecommend' : 'Login')}>
          <Text style={styles.today}>{new Date().getMonth() + 1} 月 {new Date().getDate()} 日</Text>
          <View style={{ flex: 1 }} />
          <Text style={styles.featureTitle}>每日推荐</Text>
          <Text style={styles.featureSubtitle} numberOfLines={1}>
            {dailySongs.length ? dailySongs[0].name + ' 等 ' + dailySongs.length + ' 首' : user ? '查看今天的歌单' : '登录后收听专属歌单'}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.featurePlay} accessibilityLabel="播放每日推荐" onPress={() => {
          if (!dailySongs.length) return navigation.navigate(user ? 'DailyRecommend' : 'Login');
          playAll(dailySongs, 0);
          playSong(dailySongs[0]);
        }}>
          <MaterialCommunityIcons name="play" size={30} color="#242022" />
        </TouchableOpacity>
      </View>
    ),
    shortcuts: () => (
      <View style={styles.shortcuts}>
        <TouchableOpacity style={styles.shortcut} onPress={playFM}>
          <MaterialCommunityIcons name="radio" size={21} color={colors.primary} />
          <Text style={styles.shortcutLabel}>私人 FM</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.shortcut} onPress={() => navigation.navigate('Discover', { newSongsAt: Date.now() })}>
          <MaterialCommunityIcons name="compass-outline" size={21} color={colors.primary} />
          <Text style={styles.shortcutLabel}>探索新歌</Text>
        </TouchableOpacity>
      </View>
    ),
    recent: () => !!recent.length && (
      <View style={styles.section}>
        <TouchableOpacity style={styles.sectionHeader} onPress={() => navigation.navigate('History')}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>继续收听</Text>
          <MaterialCommunityIcons name="chevron-right" size={20} color={colors.textSecondary} />
        </TouchableOpacity>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.recentRow}>
          {recent.slice(0, 10).map((song, index) => (
            <TouchableOpacity key={song.id} style={{ width: 106 }} onPress={() => {
              playAll(recent.slice(0, 10), index);
              playSong(song);
            }}>
              <NetworkImage uri={song.picUrl || song.al?.picUrl} style={styles.recentArt} />
              <Text style={styles.recentName} numberOfLines={1}>{song.name}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>
    ),
    playlists: () => !!playlists.length && (
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <View style={styles.sectionTitleRow}>
            <View style={[styles.sectionDot, { backgroundColor: colors.primary }]} />
            <Text style={[styles.sectionTitle, { color: colors.text }]}>推荐歌单</Text>
          </View>
          <TouchableOpacity style={styles.moreBtn} onPress={() => navigation.navigate('PlaylistSquare')}>
            <Text style={[styles.moreText, { color: colors.textSecondary }]}>更多</Text>
            <MaterialCommunityIcons name="chevron-right" size={18} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>
        <View style={styles.playlistGrid}>
          {playlists.map((item) => (
            <TouchableOpacity
              key={item.id}
              style={styles.playlistCard}
              activeOpacity={0.7}
              onPress={() => navigation.navigate('PlaylistDetail', { id: item.id })}
            >
              <View style={styles.playlistCoverWrapper}>
                <NetworkImage uri={item.picUrl} style={styles.playlistCover} />
                <LinearGradient
                  colors={['transparent', 'rgba(0,0,0,0.5)']}
                  style={styles.playlistCoverGradient}
                />
                <View style={styles.playCountBadge}>
                  <MaterialCommunityIcons name="play" size={10} color="#ffffff" />
                  <Text style={styles.playCountText}>{formatPlayCount(item.playCount)}</Text>
                </View>
                <View style={styles.playCircleOverlay}>
                  <MaterialCommunityIcons name="play" size={20} color="#fff" />
                </View>
              </View>
              <Text style={[styles.playlistName, { color: colors.text }]} numberOfLines={2}>{item.name}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
    ),
    artists: () => !!artists.length && (
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <View style={styles.sectionTitleRow}>
            <View style={[styles.sectionDot, { backgroundColor: '#22c55e' }]} />
            <Text style={[styles.sectionTitle, { color: colors.text }]}>{discover ? '热门歌手' : '常听歌手'}</Text>
          </View>
          <TouchableOpacity style={styles.moreBtn} onPress={() => navigation.navigate('ArtistList')}>
            <Text style={[styles.moreText, { color: colors.textSecondary }]}>更多</Text>
            <MaterialCommunityIcons name="chevron-right" size={18} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.artistScroll}>
          {artists.map((artist) => (
            <TouchableOpacity
              key={artist.id}
              style={styles.artistCard}
              activeOpacity={0.7}
              onPress={() => navigation.navigate('ArtistDetail', { id: artist.id })}
            >
              <View style={styles.artistAvatarWrap}>
                <NetworkImage uri={artist.picUrl} style={styles.artistAvatar} />
                <LinearGradient
                  colors={['transparent', 'rgba(0,0,0,0.15)']}
                  style={styles.artistAvatarGradient}
                />
              </View>
              <Text style={[styles.artistName, { color: colors.text }]} numberOfLines={1}>{artist.name}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>
    ),
    songs: () => !!recommendSongs.length && (
      <View style={styles.section} onLayout={e => setSongsTop(e.nativeEvent.layout.y)}>
        <View style={styles.sectionHeader}>
          <View style={styles.sectionTitleRow}>
            <View style={[styles.sectionDot, { backgroundColor: '#f59e0b' }]} />
            <Text style={[styles.sectionTitle, { color: colors.text }]}>推荐新歌</Text>
          </View>
          <TouchableOpacity
            style={styles.playAllBtn}
            onPress={() => {
              if (recommendSongs.length > 0) {
                playAll(recommendSongs, 0);
                playSong(recommendSongs[0]);
              }
            }}
          >
            <MaterialCommunityIcons name="play-circle" size={18} color={colors.primary} />
            <Text style={[styles.playAllText, { color: colors.primary }]}>播放全部</Text>
          </TouchableOpacity>
        </View>
        {recommendSongs.slice(0, 20).map((song, index) => (
          <TouchableOpacity
            key={String(song.id)}
            style={[styles.songItem, { borderBottomColor: colors.divider }]}
            activeOpacity={0.6}
            onPress={() => handlePlaySong(song, index)}
          >
            <Text style={[styles.songIndex, { color: index < 3 ? colors.primary : colors.textTertiary }]}>
              {String(index + 1).padStart(2, '0')}
            </Text>
            <NetworkImage uri={song.picUrl || song.al?.picUrl} style={styles.songCover} />
            <View style={styles.songInfo}>
              <Text style={[styles.songName, { color: colors.text }]} numberOfLines={1}>{song.name}</Text>
              <Text style={[styles.songArtist, { color: colors.textSecondary }]} numberOfLines={1}>
                {song.ar?.map((a: any) => a.name).join(' / ') || song.song?.artists?.map((a: any) => a.name).join(' / ') || song.artists?.map((a: any) => a.name).join(' / ') || '未知歌手'}
              </Text>
            </View>
            <TouchableOpacity accessibilityLabel="更多操作" hitSlop={10} onPress={() => menu.open(song, index)}>
              <MaterialCommunityIcons name="dots-horizontal" size={23} color={colors.textTertiary} />
            </TouchableOpacity>
          </TouchableOpacity>
        ))}
      </View>
    ),
  };

  return (
    <View style={styles.container}>
      {menu.overlays}
      {/* ═══ Fixed Header ═══ */}
      <View style={[styles.fixedHeader, { paddingTop: insets.top }]}>
        <View style={styles.headerRow}>
          <View style={styles.headerLeft}>
            <TouchableOpacity onPress={() => useSettingsStore.getState().setShowDonation(true)}>
              <Image
                source={require('../../top-logo.png')}
                style={styles.headerLogo}
                resizeMode="contain"
              />
            </TouchableOpacity>
            <View style={styles.headerTextWrap}>
              <Text style={styles.headerGreeting}>{discover ? '发现' : getGreeting()}</Text>
              <Text style={styles.headerName} numberOfLines={1}>
                {discover ? '榜单、新碟与推荐新歌' : user?.nickname || '发现好音乐'}
              </Text>
            </View>
          </View>
          {!discover && <SectionEditor area="home" items={homeItems} />}
          <Pressable accessibilityLabel="搜索" style={styles.headerSearchBtn} onPress={() => navigation.navigate('Search')}>
            <MaterialCommunityIcons name="magnify" size={22} color={colors.text} />
          </Pressable>
        </View>
      </View>

      {/* ═══ Scrollable Content ═══ */}
      <ScrollView ref={scroll}
        contentContainerStyle={{ paddingBottom: 130 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[colors.primary]} />}
        showsVerticalScrollIndicator={false}
      >
        {!discover && arrangeSections(homeItems, homeOrder).visible.map(({ key, label }) => (
          <React.Fragment key={key}>
            {sections[key]() || (!loading && (
              <View style={styles.sectionHeader}>
                <Text style={{ color: colors.textSecondary }}>{label} · {key === 'artists' || key === 'recent' ? '听歌后在这里显示' : '暂无内容'}</Text>
              </View>
            ))}
          </React.Fragment>
        ))}

        {loading && <ActivityIndicator style={{ marginVertical: 16 }} color={colors.primary} />}
        {error && <TouchableOpacity style={styles.sectionHeader} onPress={fetchData}>
          <Text style={{ color: colors.textSecondary }}>部分内容暂时无法加载，轻触重试</Text>
        </TouchableOpacity>}

        {discover && <View style={styles.navGrid}>
          {quickNavItems.map((item) => (
            <TouchableOpacity
              key={item.label}
              style={styles.navCard}
              activeOpacity={0.7}
              onPress={item.onPress}
            >
              <View style={styles.navCardInner}>
                {/* Cover image background */}
                {item.coverUrl ? (
                  <NetworkImage uri={item.coverUrl} style={StyleSheet.absoluteFillObject} />
                ) : (
                  <View style={[StyleSheet.absoluteFillObject, { backgroundColor: colors.surfaceVariant }]} />
                )}
                {/* Dark gradient overlay for readability */}
                <LinearGradient
                  colors={['rgba(0,0,0,0.05)', 'rgba(0,0,0,0.55)']}
                  style={StyleSheet.absoluteFillObject}
                />
                {/* Icon + Label */}
                <View style={styles.navIconBg}>
                  <MaterialCommunityIcons name={item.icon} size={24} color="#fff" />
                </View>
                <Text style={styles.navLabel}>{item.label}</Text>
              </View>
            </TouchableOpacity>
          ))}
        </View>}

        {/* ═══ Banner Carousel ═══ */}
        {banners.length > 0 && (
          <View style={styles.bannerSection}>
            <ScrollView
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              onScroll={handleBannerScroll}
              scrollEventThrottle={16}
            >
              {banners.map((banner, index) => (
                <TouchableOpacity
                  key={index}
                  activeOpacity={0.9}
                  onPress={() => handleBannerPress(banner)}
                >
                  <NetworkImage uri={banner.imageUrl} style={styles.bannerImage} />
                </TouchableOpacity>
              ))}
            </ScrollView>
            <View style={styles.paginationDots}>
              {banners.map((_, index) => (
                <View
                  key={index}
                  style={[
                    styles.dot,
                    { backgroundColor: activeBannerIndex === index ? colors.primary : colors.divider },
                    activeBannerIndex === index && styles.activeDot,
                  ]}
                />
              ))}
            </View>
          </View>
        )}

        {discover && sections.artists()}

        {/* ═══ New Albums (horizontal scroll) ═══ */}
        {newAlbums.length > 0 && (
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <View style={styles.sectionTitleRow}>
                <View style={[styles.sectionDot, { backgroundColor: '#06b6d4' }]} />
                <Text style={[styles.sectionTitle, { color: colors.text }]}>新碟上架</Text>
              </View>
              <TouchableOpacity style={styles.moreBtn} onPress={() => navigation.navigate('Search')}>
                <Text style={[styles.moreText, { color: colors.textSecondary }]}>更多</Text>
                <MaterialCommunityIcons name="chevron-right" size={18} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.albumScroll}>
              {newAlbums.map((album) => (
                <TouchableOpacity
                  key={album.id}
                  style={styles.albumCard}
                  activeOpacity={0.7}
                  onPress={() => navigation.navigate('AlbumDetail', { id: album.id })}
                >
                  <View style={styles.albumCoverWrapper}>
                    <NetworkImage uri={album.picUrl} style={styles.albumCover} />
                    <View style={[styles.albumCoverDisc, { backgroundColor: colors.surfaceVariant }]}>
                      <View style={[styles.albumDiscHole, { backgroundColor: colors.background }]} />
                    </View>
                  </View>
                  <Text style={[styles.albumName, { color: colors.text }]} numberOfLines={1}>{album.name}</Text>
                  <Text style={[styles.albumArtist, { color: colors.textSecondary }]} numberOfLines={1}>{album.artistName}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        )}

        {discover && sections.songs()}
      </ScrollView>
    </View>
  );
}

function createStyles(colors: ReturnType<typeof useAppTheme>['colors']) {
  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    centerContent: {
      justifyContent: 'center',
      alignItems: 'center',
    },

    // ═══ Fixed Header ═══
    fixedHeader: {
      backgroundColor: colors.background,
      paddingHorizontal: Spacing.lg,
      paddingBottom: Spacing.sm,
      // Subtle bottom separator
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.divider,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    headerLeft: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
    },
    headerLogo: {
      width: 72,
      height: 72,
      borderRadius: 18,
      marginRight: -Spacing.xs,
      marginLeft: -Spacing.sm,
      transform: [{ rotate: '45deg' }],
    },
    headerTextWrap: {
      flex: 1,
    },
    headerGreeting: {
      fontSize: 22,
      fontWeight: '700',
      color: colors.text,
    },
    headerName: {
      fontSize: 13,
      color: colors.textSecondary,
      marginTop: 2,
    },
    headerSearchBtn: {
      width: 40,
      height: 40,
      justifyContent: 'center',
      alignItems: 'center',
      borderRadius: 20,
      backgroundColor: colors.surfaceVariant,
    },

    featuredCard: {
      marginHorizontal: Spacing.lg, marginTop: 16, height: 194, padding: 20,
      overflow: 'hidden', borderRadius: 24, backgroundColor: colors.primary,
    },
    today: { color: '#fff', fontSize: 13, fontWeight: '700', alignSelf: 'flex-start',
      paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, backgroundColor: '#15151545' },
    featureTitle: { fontWeight: '800', fontSize: 29, color: '#fff' },
    featureSubtitle: { color: '#ffffffd9', fontSize: 13, marginTop: 5, marginRight: 60 },
    featurePlay: { position: 'absolute', right: 20, bottom: 20, width: 50, height: 50, borderRadius: 25,
      backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
    shortcuts: { flexDirection: 'row', gap: 12, marginHorizontal: Spacing.lg, marginTop: 12, marginBottom: 24 },
    shortcut: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
      minHeight: 50, gap: 8, borderRadius: 16, backgroundColor: colors.surfaceVariant },
    shortcutLabel: { fontWeight: '600', fontSize: 14, color: colors.text },
    recentRow: { paddingHorizontal: Spacing.lg, gap: 14 },
    recentArt: { width: 106, height: 106, backgroundColor: colors.surfaceVariant, borderRadius: 16 },
    recentName: { marginTop: 7, color: colors.text, fontSize: 13, fontWeight: '600' },

    // 发现页快捷入口
    navGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.md,
      paddingBottom: Spacing.xs,
      gap: 10,
    },
    navCard: {
      width: NAV_CARD_WIDTH,
      borderRadius: BorderRadius.xl,
      overflow: 'hidden',
      // Shadow
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.12,
      shadowRadius: 6,
      elevation: 3,
    },
    navCardInner: {
      width: '100%',
      aspectRatio: 1,
      justifyContent: 'flex-end',
      alignItems: 'center',
      paddingBottom: Spacing.md,
      paddingTop: Spacing.lg,
    },
    navIconBg: {
      width: 42,
      height: 42,
      borderRadius: 21,
      backgroundColor: 'rgba(255,255,255,0.2)',
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: Spacing.sm,
    },
    navLabel: {
      fontSize: 12,
      fontWeight: '700',
      color: '#ffffff',
      textShadowColor: 'rgba(0,0,0,0.4)',
      textShadowOffset: { width: 0, height: 1 },
      textShadowRadius: 2,
    },

    // ═══ Banner ═══
    bannerSection: {
      marginTop: Spacing.md,
      marginBottom: Spacing.md,
    },
    bannerImage: {
      width: SCREEN_WIDTH,
      height: 150,
    },
    paginationDots: {
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      marginTop: Spacing.sm,
    },
    dot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      marginHorizontal: 3,
    },
    activeDot: {
      width: 16,
      borderRadius: 4,
    },

    // ═══ Section Common ═══
    section: {
      marginBottom: Spacing.xl,
    },
    sectionHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: Spacing.lg,
      marginBottom: Spacing.md,
    },
    sectionTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    sectionDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      marginRight: 8,
    },
    sectionTitle: {
      ...Typography.h4,
      fontWeight: '700',
      fontSize: 17,
    },
    moreBtn: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    moreText: {
      fontSize: 13,
      fontWeight: '500',
    },

    // ═══ Playlists (2-column grid) ═══
    playlistGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      paddingHorizontal: Spacing.lg,
      gap: CARD_GAP,
    },
    playlistCard: {
      width: CARD_SIZE,
      marginBottom: Spacing.md,
    },
    playlistCoverWrapper: {
      position: 'relative',
      borderRadius: BorderRadius.lg,
      overflow: 'hidden',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.1,
      shadowRadius: 4,
      elevation: 3,
    },
    playlistCover: {
      width: CARD_SIZE,
      height: CARD_SIZE,
      backgroundColor: colors.surfaceVariant,
    },
    playlistCoverGradient: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      height: '40%',
    },
    playCountBadge: {
      position: 'absolute',
      top: 6,
      right: 6,
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: 'rgba(0,0,0,0.45)',
      borderRadius: BorderRadius.xxl,
      paddingHorizontal: 6,
      paddingVertical: 2,
    },
    playCountText: {
      color: '#ffffff',
      fontSize: 10,
      marginLeft: 2,
    },
    playCircleOverlay: {
      position: 'absolute',
      bottom: 8,
      right: 8,
      width: 32,
      height: 32,
      borderRadius: 16,
      backgroundColor: 'rgba(255,255,255,0.9)',
      justifyContent: 'center',
      alignItems: 'center',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: 0.2,
      shadowRadius: 2,
      elevation: 2,
    },
    playlistName: {
      fontSize: 12,
      marginTop: 8,
      lineHeight: 17,
      fontWeight: '500',
    },

    // ═══ Artists ═══
    artistScroll: {
      paddingHorizontal: Spacing.lg,
    },
    artistCard: {
      width: 88,
      marginRight: 12,
      alignItems: 'center',
    },
    artistAvatarWrap: {
      position: 'relative',
      borderRadius: 44,
      overflow: 'hidden',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.12,
      shadowRadius: 4,
      elevation: 3,
    },
    artistAvatar: {
      width: 80,
      height: 80,
      borderRadius: 40,
      backgroundColor: colors.surfaceVariant,
    },
    artistAvatarGradient: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      top: 0,
      borderRadius: 40,
    },
    artistName: {
      ...Typography.caption,
      marginTop: Spacing.sm,
      textAlign: 'center',
      fontWeight: '500',
    },

    // ═══ Albums ═══
    albumScroll: {
      paddingHorizontal: Spacing.lg,
    },
    albumCard: {
      width: 130,
      marginRight: 12,
    },
    albumCoverWrapper: {
      position: 'relative',
      flexDirection: 'row',
    },
    albumCover: {
      width: 130,
      height: 130,
      borderRadius: BorderRadius.lg,
      backgroundColor: colors.surfaceVariant,
    },
    albumCoverDisc: {
      position: 'absolute',
      right: -12,
      top: '15%',
      width: 28,
      height: 130 * 0.7,
      borderRadius: 14,
      backgroundColor: colors.surfaceVariant,
      justifyContent: 'center',
      alignItems: 'center',
    },
    albumDiscHole: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: colors.background,
    },
    albumName: {
      fontSize: 12,
      marginTop: Spacing.sm,
      lineHeight: 17,
      fontWeight: '500',
    },
    albumArtist: {
      fontSize: 11,
      marginTop: 2,
    },

    // ═══ New Songs ═══
    playAllBtn: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    playAllText: {
      fontSize: 13,
      fontWeight: '600',
      marginLeft: 3,
    },
    songItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: Spacing.lg,
      paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
    },
    songIndex: {
      width: 28,
      fontSize: 14,
      fontWeight: '700',
      textAlign: 'center',
    },
    songCover: {
      width: 44,
      height: 44,
      borderRadius: BorderRadius.sm,
      backgroundColor: colors.surfaceVariant,
    },
    songInfo: {
      flex: 1,
      marginLeft: Spacing.md,
      justifyContent: 'center',
    },
    songName: {
      ...Typography.body2,
      fontWeight: '500',
    },
    songArtist: {
      ...Typography.caption,
      marginTop: 2,
      fontSize: 11,
    },

    // ═══ Error ═══
    errorText: {
      ...Typography.body1,
      marginTop: Spacing.md,
      marginBottom: Spacing.lg,
    },
    retryButton: {
      paddingHorizontal: Spacing.xxl,
      paddingVertical: Spacing.md,
      backgroundColor: colors.primary,
      borderRadius: BorderRadius.xxl,
    },
    retryText: {
      ...Typography.body2,
      color: '#ffffff',
      fontWeight: '600',
    },
  });
}
