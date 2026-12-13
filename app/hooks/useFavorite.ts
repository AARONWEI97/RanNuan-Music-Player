import { useCallback } from 'react';

import { useFavoriteStore } from '../store/favoriteStore';
import { useUserStore } from '../store/userStore';
import { showToast } from '../components/ui/Toast';
import { likeSong } from '../api/music';

const pending = new Set<number>();

export function useFavorite() {
  const favoriteStore = useFavoriteStore();

  const isFavorite = useCallback((id: number): boolean => {
    return favoriteStore.isFavorite(id);
  }, [favoriteStore]);

  const toggleFavorite = useCallback(async (id: number) => {
    const uid = useUserStore.getState().user?.userId;
    if (!uid) {
      showToast({ title: '请先登录再收藏' });
      return;
    }
    if (pending.has(id)) return;
    pending.add(id);
    const liked = !favoriteStore.isFavorite(id);
    try {
      const { data } = await likeSong(id, liked);
      if (useUserStore.getState().user?.userId !== uid) return;
      if (data?.code !== 200) throw new Error(data?.message || '请检查登录状态');
      if (liked) favoriteStore.addToFavorite(id);
      else favoriteStore.removeFromFavorite(id);
      return liked;
    } catch (error) {
      showToast({ title: '操作失败', message: error instanceof Error ? error.message : '请稍后再试' });
    } finally { pending.delete(id); }
  }, [favoriteStore]);

  return {
    isFavorite,
    toggleFavorite,
    favoriteList: favoriteStore.favoriteList,
  };
}
