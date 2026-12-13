import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Dimensions,
  FlatList,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { useSearch } from '../hooks/useSearch';
import { usePlayer } from '../hooks/usePlayer';
import { usePlaylist } from '../hooks/usePlaylist';
import { useSearchStore } from '../store/searchStore';
import { getSearch } from '../api/search';
import { useAppTheme } from '../theme/ThemeContext';
import { Spacing, BorderRadius } from '../theme/spacing';
import { Typography } from '../theme/typography';
import { SEARCH_TYPE_SONG, SEARCH_TYPE_ALBUM, SEARCH_TYPE_ARTIST, SEARCH_TYPE_PLAYLIST } from '../constants/config';
import { STORAGE_KEYS } from '../constants/storage';
import type { SongResult, RootStackScreenProps } from '../types';
import SongList from '../components/music/SongList';
import NetworkImage from '../components/common/NetworkImage';
import { useTrackMenu } from '../components/music/useTrackMenu';

const { width: SCREEN_WIDTH } = Dimensions.get('window');
const CARD_WIDTH = (SCREEN_WIDTH - 48) / 3;
const MAX_HISTORY = 20;
const DEBOUNCE_MS = 300;
const SEARCH_PAGE_SIZE = 100;

interface ArtistResult {
  id: number;
  name: string;
  picUrl: string;
  img1v1Url: string;
  albumSize: number;
}

interface AlbumResult {
  id: number;
  name: string;
  picUrl: string;
  artist: { name: string; id: number };
}

interface PlaylistResult {
  id: number;
  name: string;
  coverImgUrl: string;
  trackCount: number;
  playCount: number;
  creator: { nickname: string };
}

const SEARCH_TABS = [
  { key: SEARCH_TYPE_SONG, label: '单曲', icon: 'music-note' as const },
  { key: SEARCH_TYPE_ARTIST, label: '歌手', icon: 'account-music' as const },
  { key: SEARCH_TYPE_ALBUM, label: '专辑', icon: 'disc' as const },
  { key: SEARCH_TYPE_PLAYLIST, label: '歌单', icon: 'playlist-music' as const },
];

export default function SearchScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<RootStackScreenProps<'Search'>['navigation']>();
  const { search, resetSearch, suggestions, getSearchSuggestions, getHotSearch, searchResults, hotSearch, loading: songLoading, loadMoreSongs, loadingMore: songLoadingMore, hasMoreSong } = useSearch();
  const { playSong } = usePlayer();
  const { playAll } = usePlaylist();
  const storedKeyword = useSearchStore(s => s.searchValue);

  const [keyword, setKeyword] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [activeTab, setActiveTab] = useState(SEARCH_TYPE_SONG);
  const [artists, setArtists] = useState<ArtistResult[]>([]);
  const [albums, setAlbums] = useState<AlbumResult[]>([]);
  const [playlists, setPlaylists] = useState<PlaylistResult[]>([]);
  const pending = useRef(new Map<number, symbol>());
  const [busy, setBusy] = useState<Record<number, 'initial' | 'more'>>({});
  const [typing, setTyping] = useState(false);
  const tabLoading = busy[activeTab] === 'initial';
  const gridLoadingMore = busy[activeTab] === 'more';
  const [searchHistory, setSearchHistory] = useState<string[]>([]);

  // Pagination offsets for grid tabs (artist/album/playlist)
  const [artistOffset, setArtistOffset] = useState(0);
  const [albumOffset, setAlbumOffset] = useState(0);
  const [playlistOffset, setPlaylistOffset] = useState(0);
  const [hasMoreArtist, setHasMoreArtist] = useState(true);
  const [hasMoreAlbum, setHasMoreAlbum] = useState(true);
  const [hasMorePlaylist, setHasMorePlaylist] = useState(true);

  const inputRef = useRef<TextInput>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadSearchHistory = useCallback(async () => {
    try {
      const stored = await AsyncStorage.getItem(STORAGE_KEYS.SEARCH_HISTORY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          setSearchHistory(parsed);
        }
      }
    } catch {}
  }, []);

  const saveSearchHistory = useCallback(async (history: string[]) => {
    try {
      await AsyncStorage.setItem(STORAGE_KEYS.SEARCH_HISTORY, JSON.stringify(history));
    } catch {}
  }, []);

  const addToHistory = useCallback((kw: string) => {
    if (!kw.trim()) return;
    setSearchHistory((prev) => {
      const filtered = prev.filter((item) => item !== kw);
      const updated = [kw, ...filtered].slice(0, MAX_HISTORY);
      saveSearchHistory(updated);
      return updated;
    });
  }, [saveSearchHistory]);

  const clearHistory = useCallback(() => {
    setSearchHistory([]);
    saveSearchHistory([]);
  }, [saveSearchHistory]);

  const performSearch = useCallback(async (kw: string, type: number, append = false) => {
    if (!kw.trim() || pending.current.has(type)) return;
    const token = Symbol();
    pending.current.set(type, token);
    setBusy(prev => ({ ...prev, [type]: append ? 'more' : 'initial' }));

    const currentOffset = (() => {
      if (type === SEARCH_TYPE_ARTIST) return artistOffset;
      if (type === SEARCH_TYPE_ALBUM) return albumOffset;
      if (type === SEARCH_TYPE_PLAYLIST) return playlistOffset;
      return 0;
    })();

    try {
      const res = await getSearch({
        keywords: kw,
        type,
        limit: SEARCH_PAGE_SIZE,
        offset: append ? currentOffset + SEARCH_PAGE_SIZE : 0,
      });
      if (pending.current.get(type) !== token) return;
      const result = res?.data?.result;

      if (type === SEARCH_TYPE_ARTIST) {
        const artistResult = result?.artist || result;
        const data = artistResult?.artists;
        if (Array.isArray(data)) {
          const mapped = data.map((a: any) => ({
            id: a.id,
            name: a.name,
            picUrl: a.picUrl || a.img1v1Url || '',
            img1v1Url: a.img1v1Url || '',
            albumSize: a.albumSize || 0,
          }));
          if (append) {
            setArtists((prev) => [...prev, ...mapped]);
            setArtistOffset((prev) => prev + SEARCH_PAGE_SIZE);
          } else {
            setArtists(mapped);
            setArtistOffset(0);
          }
          setHasMoreArtist(artistResult?.more ?? false);
        } else if (!append) {
          setArtists([]);
          setHasMoreArtist(false);
        }
      } else if (type === SEARCH_TYPE_ALBUM) {
        const albumResult = result?.album || result;
        const data = albumResult?.albums;
        if (Array.isArray(data)) {
          const mapped = data.map((a: any) => ({
            id: a.id,
            name: a.name,
            picUrl: a.picUrl || a.blurPicUrl || '',
            artist: { name: a.artist?.name || '', id: a.artist?.id || 0 },
          }));
          if (append) {
            setAlbums((prev) => [...prev, ...mapped]);
            setAlbumOffset((prev) => prev + SEARCH_PAGE_SIZE);
          } else {
            setAlbums(mapped);
            setAlbumOffset(0);
          }
          setHasMoreAlbum(albumResult?.more ?? false);
        } else if (!append) {
          setAlbums([]);
          setHasMoreAlbum(false);
        }
      } else if (type === SEARCH_TYPE_PLAYLIST) {
        const playlistResult = result?.playList || result;
        const data = playlistResult?.playLists || playlistResult?.playlists;
        if (Array.isArray(data)) {
          const mapped = data.map((p: any) => ({
            id: p.id,
            name: p.name,
            coverImgUrl: p.coverImgUrl || '',
            trackCount: p.trackCount || 0,
            playCount: p.playCount || 0,
            creator: { nickname: p.creator?.nickname || '' },
          }));
          if (append) {
            setPlaylists((prev) => [...prev, ...mapped]);
            setPlaylistOffset((prev) => prev + SEARCH_PAGE_SIZE);
          } else {
            setPlaylists(mapped);
            setPlaylistOffset(0);
          }
          setHasMorePlaylist(playlistResult?.more ?? false);
        } else if (!append) {
          setPlaylists([]);
          setHasMorePlaylist(false);
        }
      }
    } catch {
      if (pending.current.get(type) !== token) return;
      if (!append) {
        if (type === SEARCH_TYPE_ARTIST) { setArtists([]); setHasMoreArtist(false); }
        if (type === SEARCH_TYPE_ALBUM) { setAlbums([]); setHasMoreAlbum(false); }
        if (type === SEARCH_TYPE_PLAYLIST) { setPlaylists([]); setHasMorePlaylist(false); }
      }
    } finally {
      if (pending.current.get(type) === token) {
        pending.current.delete(type);
        setBusy(prev => {
          const next = { ...prev };
          delete next[type];
          return next;
        });
      }
    }
  }, [artistOffset, albumOffset, playlistOffset]);

  const loadMoreForTab = useCallback(async (type: number) => {
    if (gridLoadingMore || tabLoading) return;
    const hasMore = (() => {
      if (type === SEARCH_TYPE_ARTIST) return hasMoreArtist;
      if (type === SEARCH_TYPE_ALBUM) return hasMoreAlbum;
      if (type === SEARCH_TYPE_PLAYLIST) return hasMorePlaylist;
      return false;
    })();
    if (!hasMore) return;
    await performSearch(keyword, type, true);
  }, [keyword, gridLoadingMore, tabLoading, hasMoreArtist, hasMoreAlbum, hasMorePlaylist, performSearch]);

  const startQuery = useCallback((text: string, delayed = false) => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const kw = text.trim();
    pending.current.clear();
    setBusy({});
    resetSearch();
    setArtists([]);
    setAlbums([]);
    setPlaylists([]);
    setArtistOffset(0);
    setAlbumOffset(0);
    setPlaylistOffset(0);
    setHasMoreArtist(false);
    setHasMoreAlbum(false);
    setHasMorePlaylist(false);
    setKeyword(text);
    setIsSearching(!!kw);
    setTyping(delayed && !!kw);
    if (!kw) return;
    const run = () => {
      setTyping(false);
      search(kw, SEARCH_TYPE_SONG);
      performSearch(kw, SEARCH_TYPE_ARTIST);
      performSearch(kw, SEARCH_TYPE_ALBUM);
      performSearch(kw, SEARCH_TYPE_PLAYLIST);
      if (delayed) getSearchSuggestions(kw);
      addToHistory(kw);
    };
    if (delayed) debounceRef.current = setTimeout(run, DEBOUNCE_MS);
    else run();
  }, [resetSearch, search, performSearch, getSearchSuggestions, addToHistory]);

  const handleKeywordPress = useCallback((kw: string) => startQuery(kw), [startQuery]);
  useEffect(() => {
    getHotSearch();
    loadSearchHistory();
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [getHotSearch, loadSearchHistory]);

  useEffect(() => {
    if (storedKeyword?.trim()) {
      useSearchStore.getState().setSearchValue('');
      handleKeywordPress(storedKeyword);
    }
  }, [storedKeyword, handleKeywordPress]);

  const handleClearInput = () => {
    startQuery('');
    inputRef.current?.focus();
  };

  const handleSongPress = useCallback((song: SongResult, index: number) => {
    playAll(searchResults, index);
    playSong(song);
  }, [searchResults, playAll, playSong]);

  const { open: handleSongMore, overlays } = useTrackMenu({ onPlay: handleSongPress });

  const handleTabPress = useCallback((type: number) => {
    setActiveTab(type);
    if (!typing && keyword.trim() && type !== SEARCH_TYPE_SONG) {
      const hasData = (() => {
        if (type === SEARCH_TYPE_ARTIST) return artists.length > 0;
        if (type === SEARCH_TYPE_ALBUM) return albums.length > 0;
        if (type === SEARCH_TYPE_PLAYLIST) return playlists.length > 0;
        return false;
      })();
      if (!hasData) {
        performSearch(keyword, type);
      }
    }
  }, [typing, keyword, performSearch, artists.length, albums.length, playlists.length]);

  const renderSearchBar = () => (
    <View style={[styles.searchBar, { marginTop: insets.top }]}>
      <View style={[styles.searchInputContainer, { backgroundColor: colors.surface }]}>
        <MaterialCommunityIcons name="magnify" size={20} color={colors.textSecondary} />
        <TextInput
          ref={inputRef}
          style={[styles.searchInput, { color: colors.text }]}
          placeholder="搜索音乐、歌手、歌词"
          placeholderTextColor={colors.textSecondary}
          value={keyword}
          onChangeText={text => startQuery(text, true)}
          onSubmitEditing={() => handleKeywordPress(keyword)}
          autoFocus={false}
          returnKeyType="search"
        />
        {keyword.length > 0 && (
          <TouchableOpacity onPress={handleClearInput} style={styles.clearButton}>
            <MaterialCommunityIcons name="close-circle" size={18} color={colors.textTertiary} />
          </TouchableOpacity>
        )}
      </View>
      {isSearching && (
        <TouchableOpacity onPress={() => startQuery('')} style={styles.cancelButton}>
          <Text style={[styles.cancelText, { color: colors.primary }]}>取消</Text>
        </TouchableOpacity>
      )}
    </View>
  );

  const renderHotSearch = () => (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <MaterialCommunityIcons name="fire" size={18} color={colors.primary} />
        <Text style={[styles.sectionTitle, { color: colors.text }]}>热搜</Text>
      </View>
      <View style={styles.tagContainer}>
        {hotSearch.map((item, index) => (
          <TouchableOpacity
            key={index}
            style={[styles.tag, { backgroundColor: colors.surface }]}
            onPress={() => handleKeywordPress(item.searchWord)}
          >
            <Text style={[styles.tagIndex, { color: index < 3 ? colors.primary : colors.textTertiary }]}>{index + 1}</Text>
            <Text style={[styles.tagText, { color: colors.text }]}>{item.searchWord}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );

  const renderHistory = () => {
    if (searchHistory.length === 0) return null;
    return (
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <View style={styles.sectionHeaderLeft}>
            <MaterialCommunityIcons name="history" size={18} color={colors.textSecondary} />
            <Text style={[styles.sectionTitle, { color: colors.text }]}>搜索历史</Text>
          </View>
          <TouchableOpacity onPress={clearHistory}>
            <MaterialCommunityIcons name="delete-outline" size={18} color={colors.textSecondary} />
          </TouchableOpacity>
        </View>
        <View style={styles.tagContainer}>
          {searchHistory.map((item, index) => (
            <TouchableOpacity
              key={index}
              style={[styles.historyTag, { backgroundColor: colors.surface }]}
              onPress={() => handleKeywordPress(item)}
            >
              <Text style={[styles.historyTagText, { color: colors.textSecondary }]}>{item}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
    );
  };

  const renderTabBar = () => (
    <View style={[styles.tabBar, { backgroundColor: colors.surface }]}>
      {SEARCH_TABS.map((tab) => (
        <TouchableOpacity
          key={tab.key}
          style={[
            styles.tab,
            activeTab === tab.key && { backgroundColor: colors.primary },
          ]}
          onPress={() => handleTabPress(tab.key)}
        >
          <MaterialCommunityIcons
            name={tab.icon}
            size={14}
            color={activeTab === tab.key ? '#ffffff' : colors.textSecondary}
            style={{ marginRight: 4 }}
          />
          <Text style={[styles.tabText, activeTab === tab.key && styles.activeTabText]}>
            {tab.label}
          </Text>
        </TouchableOpacity>
      ))}
    </View>
  );

  const renderArtistCard = ({ item }: { item: ArtistResult }) => (
    <TouchableOpacity
      style={styles.artistCard}
      onPress={() => navigation.navigate('ArtistDetail', { id: item.id })}
    >
      <NetworkImage uri={item.picUrl || item.img1v1Url} style={styles.artistAvatar} />
      <Text style={[styles.artistName, { color: colors.text }]} numberOfLines={1}>{item.name}</Text>
      <Text style={[styles.artistAlbumCount, { color: colors.textTertiary }]}>{item.albumSize}张专辑</Text>
    </TouchableOpacity>
  );

  const renderAlbumCard = ({ item }: { item: AlbumResult }) => (
    <TouchableOpacity
      style={styles.albumCard}
      onPress={() => navigation.navigate('AlbumDetail', { id: item.id })}
    >
      <NetworkImage uri={item.picUrl} style={styles.albumCover} />
      <Text style={[styles.albumName, { color: colors.text }]} numberOfLines={2}>{item.name}</Text>
      <Text style={[styles.albumArtist, { color: colors.textSecondary }]} numberOfLines={1}>{item.artist.name}</Text>
    </TouchableOpacity>
  );

  const renderPlaylistCard = ({ item }: { item: PlaylistResult }) => (
    <TouchableOpacity
      style={styles.playlistCard}
      onPress={() => navigation.navigate('PlaylistDetail', { id: item.id })}
    >
      <NetworkImage uri={item.coverImgUrl} style={styles.playlistCover} />
      <Text style={[styles.playlistName, { color: colors.text }]} numberOfLines={2}>{item.name}</Text>
      <Text style={[styles.playlistMeta, { color: colors.textSecondary }]}>{item.trackCount}首 · by {item.creator.nickname}</Text>
    </TouchableOpacity>
  );

  const loadMoreFooterEl = useMemo(() => (
    <View style={styles.loadMoreContainer}>
      <ActivityIndicator size="small" color={colors.primary} />
      <Text style={[styles.loadMoreText, { color: colors.textSecondary }]}>加载更多...</Text>
    </View>
  ), [colors, styles]);

  const noMoreFooterEl = useMemo(() => (
    <View style={styles.loadMoreContainer}>
      <Text style={[styles.loadMoreText, { color: colors.textTertiary }]}>— 已加载全部 —</Text>
    </View>
  ), [colors, styles]);

  const renderSearchResults = () => {
    const isLoading = activeTab === SEARCH_TYPE_SONG ? songLoading : tabLoading;

    if (typing || isLoading) {
      return (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      );
    }

    switch (activeTab) {
      case SEARCH_TYPE_SONG:
        return (
          <SongList
            songs={searchResults}
            onSongPress={handleSongPress}
            onSongMorePress={handleSongMore}
            currentSongId={undefined}
            ListEmptyComponent={
              <View style={styles.emptyContainer}>
                <MaterialCommunityIcons name="music-note-off" size={40} color={colors.textTertiary} />
                <Text style={[styles.emptyText, { color: colors.textSecondary }]}>暂无搜索结果</Text>
              </View>
            }
            ListFooterComponent={songLoadingMore ? loadMoreFooterEl : (!hasMoreSong && searchResults.length > 0 ? noMoreFooterEl : undefined)}
            contentContainerStyle={{ paddingBottom: 106 }}
            onEndReached={() => loadMoreSongs(keyword)}
            onEndReachedThreshold={0.3}
          />
        );
      case SEARCH_TYPE_ARTIST:
        return (
          <FlatList
            key="artist-grid"
            data={artists}
            renderItem={renderArtistCard}
            keyExtractor={(item) => String(item.id)}
            numColumns={3}
            columnWrapperStyle={styles.row}
            contentContainerStyle={[styles.gridContent, { paddingBottom: 106 }]}
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={5}
            removeClippedSubviews={Platform.OS !== 'web'}
            onEndReached={() => loadMoreForTab(SEARCH_TYPE_ARTIST)}
            onEndReachedThreshold={0.3}
            ListEmptyComponent={
              <View style={styles.emptyContainer}>
                <Text style={[styles.emptyText, { color: colors.textSecondary }]}>暂无搜索结果</Text>
              </View>
            }
            ListFooterComponent={gridLoadingMore ? loadMoreFooterEl : (!hasMoreArtist && artists.length > 0 ? noMoreFooterEl : undefined)}
            showsVerticalScrollIndicator={false}
          />
        );
      case SEARCH_TYPE_ALBUM:
        return (
          <FlatList
            key="album-grid"
            data={albums}
            renderItem={renderAlbumCard}
            keyExtractor={(item) => String(item.id)}
            numColumns={3}
            columnWrapperStyle={styles.row}
            contentContainerStyle={[styles.gridContent, { paddingBottom: 106 }]}
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={5}
            removeClippedSubviews={Platform.OS !== 'web'}
            onEndReached={() => loadMoreForTab(SEARCH_TYPE_ALBUM)}
            onEndReachedThreshold={0.3}
            ListEmptyComponent={
              <View style={styles.emptyContainer}>
                <Text style={[styles.emptyText, { color: colors.textSecondary }]}>暂无搜索结果</Text>
              </View>
            }
            ListFooterComponent={gridLoadingMore ? loadMoreFooterEl : (!hasMoreAlbum && albums.length > 0 ? noMoreFooterEl : undefined)}
            showsVerticalScrollIndicator={false}
          />
        );
      case SEARCH_TYPE_PLAYLIST:
        return (
          <FlatList
            key="playlist-grid"
            data={playlists}
            renderItem={renderPlaylistCard}
            keyExtractor={(item) => String(item.id)}
            numColumns={3}
            columnWrapperStyle={styles.row}
            contentContainerStyle={[styles.gridContent, { paddingBottom: 106 }]}
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={5}
            removeClippedSubviews={Platform.OS !== 'web'}
            onEndReached={() => loadMoreForTab(SEARCH_TYPE_PLAYLIST)}
            onEndReachedThreshold={0.3}
            ListEmptyComponent={
              <View style={styles.emptyContainer}>
                <Text style={[styles.emptyText, { color: colors.textSecondary }]}>暂无搜索结果</Text>
              </View>
            }
            ListFooterComponent={gridLoadingMore ? loadMoreFooterEl : (!hasMorePlaylist && playlists.length > 0 ? noMoreFooterEl : undefined)}
            showsVerticalScrollIndicator={false}
          />
        );
      default:
        return null;
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      {renderSearchBar()}

      {isSearching ? (
        <View style={styles.resultsContainer}>
          {!!suggestions.length && <ScrollView horizontal showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: Spacing.md }}>
            {suggestions.map((item, index) => <TouchableOpacity key={index}
              style={{ justifyContent: 'center', minHeight: 44, paddingHorizontal: 10 }} onPress={() => handleKeywordPress(item)}>
              <Text numberOfLines={1} style={{ color: colors.primary }}>{item}</Text>
            </TouchableOpacity>)}
          </ScrollView>}
          {renderTabBar()}
          <View style={styles.resultsContent}>
            {renderSearchResults()}
          </View>
        </View>
      ) : (
        <ScrollView
          style={styles.defaultContent}
          contentContainerStyle={{ paddingTop: Spacing.md, paddingBottom: 106 }}
          showsVerticalScrollIndicator={false}
        >
          {renderHotSearch()}
          {renderHistory()}
        </ScrollView>
      )}
      {overlays}
    </View>
  );
}

function createStyles(colors: ReturnType<typeof useAppTheme>['colors']) {
  return StyleSheet.create({
  container: {
    flex: 1,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.lg,
    paddingBottom: Spacing.md,
    backgroundColor: colors.background,
  },
  searchInputContainer: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    height: 44,
    borderRadius: BorderRadius.xxl,
    paddingHorizontal: Spacing.md,
  },
  searchInput: {
    flex: 1,
    ...Typography.body2,
    paddingVertical: 0,
    marginLeft: Spacing.sm,
  },
  clearButton: {
    padding: Spacing.xs,
  },
  cancelButton: {
    marginLeft: Spacing.md,
  },
  cancelText: {
    ...Typography.body2,
  },
  section: {
    paddingHorizontal: Spacing.lg,
    marginBottom: Spacing.xl,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.md,
  },
  sectionHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  sectionTitle: {
    ...Typography.h4,
    fontWeight: '600',
    marginLeft: 6,
  },
  tagContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  tag: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: BorderRadius.xxl,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    marginRight: Spacing.sm,
    marginBottom: Spacing.sm,
  },
  tagIndex: {
    ...Typography.caption,
    fontWeight: '700',
    marginRight: Spacing.xs,
    minWidth: 16,
  },
  tagText: {
    ...Typography.caption,
  },
  historyTag: {
    borderRadius: BorderRadius.xxl,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    marginRight: Spacing.sm,
    marginBottom: Spacing.sm,
  },
  historyTagText: {
    ...Typography.caption,
  },
  defaultContent: {
    flex: 1,
  },
  resultsContainer: {
    flex: 1,
  },
  tabBar: {
    flexDirection: 'row',
    marginHorizontal: Spacing.lg,
    marginBottom: Spacing.sm,
    borderRadius: BorderRadius.xxl,
    padding: 3,
  },
  tab: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: Spacing.sm,
    borderRadius: BorderRadius.xxl,
  },
  tabText: {
    ...Typography.caption,
    color: colors.textSecondary,
    fontWeight: '500',
  },
  activeTabText: {
    color: '#ffffff',
  },
  resultsContent: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingTop: 60,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingTop: 60,
  },
  emptyText: {
    ...Typography.body2,
    marginTop: Spacing.sm,
  },
  loadMoreContainer: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: Spacing.md,
    paddingBottom: 20,
  },
  loadMoreText: {
    ...Typography.caption,
    marginLeft: Spacing.sm,
  },
  gridContent: {
    paddingHorizontal: Spacing.md,
  },
  row: {
    marginBottom: Spacing.md,
  },
  artistCard: {
    width: CARD_WIDTH,
    marginHorizontal: Spacing.xs,
    alignItems: 'center',
  },
  artistAvatar: {
    width: CARD_WIDTH - 8,
    height: CARD_WIDTH - 8,
    borderRadius: (CARD_WIDTH - 8) / 2,
    backgroundColor: colors.surfaceVariant,
  },
  artistName: {
    ...Typography.caption,
    marginTop: Spacing.xs,
    textAlign: 'center',
  },
  artistAlbumCount: {
    ...Typography.overline,
    marginTop: 2,
  },
  albumCard: {
    width: CARD_WIDTH,
    marginHorizontal: Spacing.xs,
  },
  albumCover: {
    width: CARD_WIDTH - 8,
    height: CARD_WIDTH - 8,
    borderRadius: BorderRadius.md,
    backgroundColor: colors.surfaceVariant,
  },
  albumName: {
    ...Typography.caption,
    marginTop: Spacing.xs,
    lineHeight: 16,
  },
  albumArtist: {
    ...Typography.overline,
    marginTop: 2,
  },
  playlistCard: {
    width: CARD_WIDTH,
    marginHorizontal: Spacing.xs,
  },
  playlistCover: {
    width: CARD_WIDTH - 8,
    height: CARD_WIDTH - 8,
    borderRadius: BorderRadius.md,
    backgroundColor: colors.surfaceVariant,
  },
  playlistName: {
    ...Typography.caption,
    marginTop: Spacing.xs,
    lineHeight: 16,
  },
  playlistMeta: {
    ...Typography.overline,
    marginTop: 2,
  },
  });
}
