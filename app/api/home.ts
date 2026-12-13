import type { IAlbumNew, IRecommendMusic, ISearchKeyword, IHotSearch } from '../types';
import request from './request';

interface IHotSingerParams {
  offset: number;
  limit: number;
}

interface IRecommendMusicParams {
  limit: number;
}

export const getHotSinger = (params: IHotSingerParams) => {
  return request.get<any>('/top/artists', { params });
};

export const getSearchKeyword = () => {
  return request.get<ISearchKeyword>('/search/default');
};

export const getHotSearch = () => {
  return request.get<IHotSearch>('/search/hot/detail');
};

export const getPlaylistCategory = () => {
  return request.get<any>('/playlist/catlist');
};

export const getRecommendMusic = (params: IRecommendMusicParams) => {
  return request.get<IRecommendMusic>('/personalized/newsong', { params });
};

export const getDayRecommend = () => {
  return request.get<any>('/recommend/songs');
};

export const getNewAlbum = () => {
  return request.get<IAlbumNew>('/album/newest');
};

export const getBanners = (type: number = 0) => {
  return request.get<any>('/banner', { params: { type, timestamp: Date.now() } });
};

export interface BannerItem {
  imageUrl: string;
  targetId: number;
  targetType: number;
  url?: string;
}

export async function discoverBanners(platform: string): Promise<BannerItem[]> {
  const type = platform === 'android' ? 1 : platform === 'ios' ? 2 : 0;
  for (const variant of type ? [type, 0] : [0]) {
    try {
      const { data } = await getBanners(variant);
      const rows = data?.banners ?? data?.data?.banners;
      if (!Array.isArray(rows)) continue;
      const banners: BannerItem[] = [];
      for (const b of rows) {
        const image = b?.pic || b?.imageUrl;
        if (typeof image !== 'string' || !/^https?:\/\//i.test(image)) continue;
        banners.push({
          imageUrl: image.replace(/^http:\/\/([\w.-]+\.music\.126\.net)\//i, 'https://$1/'),
          targetId: Number(b.targetId || b.song?.id || 0),
          targetType: Number(b.targetType),
          url: typeof b.url === 'string' && /^https?:\/\//i.test(b.url) ? b.url : undefined,
        });
      }
      if (banners.length) return banners;
    } catch (error) {
      if (variant === 0) throw error;
    }
  }
  return [];
}

export const getPersonalizedPlaylist = (limit: number = 30) => {
  return request.get<any>('/personalized', { params: { limit } });
};

export const getPersonalFM = () => {
  return request.get<any>('/personal_fm');
};

export const getPrivateContent = () => {
  return request.get<any>('/personalized/privatecontent');
};

export const getPersonalizedMV = () => {
  return request.get<any>('/personalized/mv');
};

export const getTopAlbum = (params?: { limit?: number; offset?: number; area?: string }) => {
  return request.get<any>('/top/album', { params });
};

export const getPersonalizedDJ = () => {
  return request.get<any>('/personalized/djprogram');
};
