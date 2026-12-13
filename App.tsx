import React, { useCallback, useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { usePlayerLifecycle } from './app/hooks/usePlayer';
import { useSettingsStore } from './app/store/settingsStore';
import { useFavoriteStore } from './app/store/favoriteStore';
import { useUserStore } from './app/store/userStore';
import { setApiBaseUrl } from './app/api/request';
import { APP_VERSION, DEFAULT_API_URL } from './app/constants/config';
import { ThemeProvider, useAppTheme } from './app/theme/ThemeContext';
import './app/i18n';
import ErrorBoundary from './app/components/common/ErrorBoundary';
import AppNavigator from './app/navigation/MainTabNavigator';
import { getLikedList } from './app/api/music';
import DonationModal from './app/components/common/DonationModal';

const DONATION_SHOWN_KEY = 'donation_shown_version';

function AppContent() {
  const { isDark, colors } = useAppTheme();
  const apiBaseUrl = useSettingsStore((s) => s.apiBaseUrl);
  const userId = useUserStore(s => s.user?.userId);
  const checkLoginStatus = useUserStore((s) => s.checkLoginStatus);

  // ★ 打赏弹窗状态由 settingsStore 全局管理，HomeScreen 点击 logo 也能触发
  const showDonation = useSettingsStore((s) => s.showDonation);
  const setShowDonation = useSettingsStore((s) => s.setShowDonation);

  usePlayerLifecycle();

  useEffect(() => {
    const url = apiBaseUrl || DEFAULT_API_URL;
    setApiBaseUrl(url);
  }, [apiBaseUrl]);

  useEffect(() => {
    let cancelled = false;
    const sync = async () => {
      if (!useFavoriteStore.persist.hasHydrated()) await useFavoriteStore.persist.rehydrate();
      if (cancelled) return;
      const store = useFavoriteStore.getState();
      if (store.ownerId !== userId) useFavoriteStore.setState({ ownerId: userId, favoriteList: [] });
      if (!userId) return;
      const initial = useFavoriteStore.getState().favoriteList;
      const { data } = await getLikedList(userId);
      if (cancelled || data?.code !== 200 || !Array.isArray(data.ids)) return;
      // 保留同步期间刚刚发生的收藏变更。
      const current = new Set(useFavoriteStore.getState().favoriteList);
      const ids = new Set<number>(data.ids);
      const before = new Set(initial);
      for (const id of initial) if (!current.has(id)) ids.delete(id);
      for (const id of current) if (!before.has(id)) ids.add(id);
      useFavoriteStore.setState({ favoriteList: [...ids] });
    };
    void sync().catch(() => {});
    return () => { cancelled = true; };
  }, [userId, apiBaseUrl]);

  useEffect(() => {
    checkLoginStatus();
  }, [checkLoginStatus]);

  // ★ 首次启动时检查是否需要展示打赏弹窗
  useEffect(() => {
    AsyncStorage.getItem(DONATION_SHOWN_KEY).then((shownVersion) => {
      if (shownVersion !== APP_VERSION) {
        // 延迟 1.5s 显示，等首页加载完
        setTimeout(() => setShowDonation(true), 1500);
      }
    });
  }, [setShowDonation]);

  const handleCloseDonation = useCallback(() => {
    setShowDonation(false);
    AsyncStorage.setItem(DONATION_SHOWN_KEY, APP_VERSION);
  }, [setShowDonation]);

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <AppNavigator />
      <DonationModal visible={showDonation} onClose={handleCloseDonation} />
    </View>
  );
}

export default function App() {
  return (
    <GestureHandlerRootView style={styles.container}>
      <SafeAreaProvider>
        <ErrorBoundary>
          <ThemeProvider>
            <AppContent />
          </ThemeProvider>
        </ErrorBoundary>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
