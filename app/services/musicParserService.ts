import { localPlaybackSong } from './localMetadata';
import axios from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';

import type { SongResult } from '../types';
import request, { TOKEN_KEY } from '../api/request';
import { AVAILABLE_SOURCES, SourceConfigManager } from './SongSourceConfigManager';

const URL_CACHE_PREFIX = 'music_url_cache_';
const URL_CACHE_EXPIRY = 30 * 60 * 1000;
export interface AudioSource {
  localSong?: SongResult;
  url: string;
  source: string;
}

/**
 * ★ 内存级失败缓存（与桌面端 CacheManager.failedCacheMap 对齐）
 * 记录策略+歌曲的失败组合，短时间内跳过重试
 * key: `${strategyName}:${songId}`, value: 失败时间戳
 */
const FAILED_CACHE_TIME = 1 * 60 * 1000; // 1分钟
const failedCacheMap = new Map<string, number>();

function isStrategyFailed(strategyName: string, songId: string | number): boolean {
  const key = `${strategyName}:${songId}`;
  const failTime = failedCacheMap.get(key);
  if (!failTime) return false;
  if (Date.now() - failTime > FAILED_CACHE_TIME) {
    failedCacheMap.delete(key);
    return false;
  }
  return true;
}

function markStrategyFailed(strategyName: string, songId: string | number): void {
  const key = `${strategyName}:${songId}`;
  failedCacheMap.set(key, Date.now());
}

// Fallback remote music API — same mechanism as desktop's VITE_API_MUSIC
const FALLBACK_MUSIC_API = 'https://music-api.gdstudio.xyz';

interface MusicSourceStrategy {
  name: string;
  priority: number;
  enabled: boolean;
  parse(id: string | number, songData: SongResult, quality: string): Promise<string | null>;
}

class OfficialApiStrategy implements MusicSourceStrategy {
  name = 'official';
  priority = 0;
  // 播放器单独请求主源，备用策略链跳过它。
  enabled = false;

  async parse(id: string | number, songData: SongResult, quality: string): Promise<string | null> {
    const result = await this.lookup(id, quality);
    return result?.source === 'netease' ? result.url : null;
  }

  async lookup(id: string | number, quality: string): Promise<AudioSource | null> {
    try {
      const token = await AsyncStorage.getItem(TOKEN_KEY);
      const cookieWithOs = token && !token.startsWith('uid:') ? `${token} os=pc;` : undefined;
      const res = await request.get('/song/url/v1', {
        params: {
          id,
          level: quality,
          encodeType: quality === 'lossless' ? 'aac' : 'flac',
          randomCNIP: true,
          ...(cookieWithOs ? { cookie: cookieWithOs } : {}),
        },
      });
      const url = res?.data?.data?.[0]?.url;
      const isTrial = !!res?.data?.data?.[0]?.freeTrialInfo;
      if (url) return { url, source: isTrial ? 'trial' : 'netease' };
    } catch (e) {
      console.warn('[MusicParser] 主音源请求失败', e instanceof Error ? e.message : '');
    }
    return null;
  }
}

class CustomApiStrategy implements MusicSourceStrategy {
  name = 'custom';
  priority = 1;
  // 未配置自定义 API，暂时禁用
  enabled = false;

  async parse(id: string | number, songData: SongResult, quality: string): Promise<string | null> {
    try {
      const customApiUrl = await AsyncStorage.getItem('custom_api_url');
      if (!customApiUrl) {
        console.log(`[MusicParser] Custom API not configured, skipping`);
        return null;
      }

      const res = await axios.get(customApiUrl, {
        params: { id, type: 'song' },
        timeout: 10000,
      });

      const data = res.data;
      const url = data?.url || data?.data?.url || (Array.isArray(data?.data) && data.data[0]?.url);
      if (url) {
        console.log(`[MusicParser] Custom API found URL for "${songData.name}"`);
        return url;
      }
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      console.warn(`[MusicParser] Custom API error:`, errMsg);
    }
    return null;
  }
}

/**
 * UnblockApiMatch strategy — calls /song/url/match (API server built-in unblock)
 * Uses @unblockneteasemusic/server on the backend to match from migu/kugou/kuwo CDN
 * This is the mobile equivalent of the desktop's local UnblockMusicStrategy
 *
 * ★ API 文档支持 source 参数：/song/url/match?id=xxx&source=migu
 * 不指定 source 时由服务端自动选择，但可能选不到最优源
 * 依次尝试 migu → kugou → kuwo → 不指定（与桌面端 ALL_PLATFORMS 对齐）
 */
class UnblockApiMatchStrategy implements MusicSourceStrategy {
  name = 'unblockMatch';
  priority = 2;
  enabled = true;

  async parse(id: string | number, songData: SongResult, quality: string): Promise<string | null> {
    return (await this.match(id, songData))?.url ?? null;
  }

  async match(id: string | number, songData: SongResult): Promise<AudioSource | null> {
    // 服务器实际支持的 source: bodian, qq, migu, kugou, kuwo, pyncmd
    // bodian 实测有效，放第一位；不指定 source 的情况放最后作为兜底
    const sources = ['bodian', 'qq', 'migu', 'kugou', 'kuwo', 'pyncmd', undefined];

    for (const source of sources) {
      try {
        const params: Record<string, any> = { id };
        if (source) {
          params.source = source;
        }
        const res = await request.get('/song/url/match', { params });
        // ★★★ 修复：/song/url/match 返回的是对象 data.url，不是数组 data[0].url ★★★
        const url = res?.data?.data?.url;
        if (url) {
          console.log(`[MusicParser] UnblockApiMatch (${source || 'auto'}) found URL for "${songData.name}"`);
          return { url, source: res.data.data.source || source || 'unknown' };
        }
        if (source) {
          console.log(`[MusicParser] UnblockApiMatch (${source}): no URL for "${songData.name}"`);
        }
      } catch (e) {
        console.warn(`[MusicParser] UnblockApiMatch (${source || 'auto'}) error:`, e instanceof Error ? e.message : String(e));
      }
    }

    console.log(`[MusicParser] UnblockApiMatch: all sources failed for "${songData.name}"`);
    return null;
  }

  /** 用指定单个 source 强制解析 */
  async parseWithSource(
    id: string | number,
    songData: SongResult,
    quality: string,
    forcedSource: string,
  ): Promise<string | null> {
    try {
      const params: Record<string, any> = { id, source: forcedSource };
      const res = await request.get('/song/url/match', { params });
      const url = res?.data?.data?.url;
      if (url) {
        console.log(`[MusicParser] UnblockApiMatch (${forcedSource}) found URL for "${songData.name}"`);
        return url;
      }
    } catch (e) {
      console.warn(`[MusicParser] UnblockApiMatch (${forcedSource}) error:`, e instanceof Error ? e.message : String(e));
    }
    return null;
  }
}

/**
 * GDMusic strategy — exactly aligned with desktop version
 * Desktop uses: https://music-api.gdstudio.xyz/api.php
 * Two-step: search → get URL (same as desktop's searchAndGetUrl)
 * Key differences from previous mobile impl:
 *   - br parameter: '999' (numeric) NOT '320k' (desktop sends numeric)
 *   - source for URL step: use searchResult.source (not original source)
 *   - trackId: only use matched.id (never matched.url which is NOT a track ID)
 *   - search query: "songName artistName" (desktop order)
 *   - count: 1 (desktop default)
 */
class GDMusicStrategy implements MusicSourceStrategy {
  name = 'gdmusic';
  priority = 3;
  enabled = true;

  async parse(id: string | number, songData: SongResult, quality: string): Promise<string | null> {
    try {
      const songName = songData.name || '';
      let artistNames = '';
      if (songData.ar && Array.isArray(songData.ar)) {
        artistNames = songData.ar.map((a: any) => a.name).join(' ');
      } else if ((songData as any).artists && Array.isArray((songData as any).artists)) {
        artistNames = (songData as any).artists.map((a: any) => a.name).join(' ');
      }

      const searchQuery = `${songName} ${artistNames}`.trim();
      if (!searchQuery) return null;

      // Desktop uses br=999 (numeric) for all qualities
      const br = '999';

      // ★ 调整源优先级与桌面端对齐：netease → joox → tidal
      // joox 返回的 URL 不稳定（常出现 Source error），netease 更可靠
      // 桌面端顺序: joox → tidal → netease，但 netease 在国内更稳定
      const sources = ['netease', 'joox', 'tidal'];

      for (const source of sources) {
        try {
          // Step 1: Search — increase count to 3 for better matching
          const searchUrl = `${FALLBACK_MUSIC_API}/api.php?types=search&source=${source}&name=${encodeURIComponent(searchQuery)}&count=3&pages=1`;
          console.log(`[MusicParser] GDMusic (${source}) searching: ${searchQuery}`);

          const searchRes = await axios.get(searchUrl, { timeout: 10000 });

          const searchData = searchRes.data;
          if (!Array.isArray(searchData) || searchData.length === 0) {
            console.log(`[MusicParser] GDMusic (${source}): no search results`);
            continue;
          }

          const firstResult = searchData[0];
          if (!firstResult || !firstResult.id) {
            console.log(`[MusicParser] GDMusic (${source}): search result invalid (no id)`);
            continue;
          }

          const trackId = firstResult.id;
          const trackSource = firstResult.source || source;

          // Step 2: Get URL — using trackSource from search result (desktop behavior)
          // Encode trackId for safe URL (joox IDs contain base64 '==' chars)
          const songUrl = `${FALLBACK_MUSIC_API}/api.php?types=url&source=${trackSource}&id=${encodeURIComponent(String(trackId))}&br=${br}`;
          console.log(`[MusicParser] GDMusic getting URL from ${trackSource}, id=${trackId}`);

          const urlRes = await axios.get(songUrl, { timeout: 10000 });

          if (urlRes.data && urlRes.data.url) {
            console.log(`[MusicParser] GDMusic (${trackSource}) found URL for "${songData.name}"`);
            return urlRes.data.url;
          } else {
            console.log(`[MusicParser] GDMusic (${trackSource}): no URL in response`);
          }
        } catch (e) {
          console.warn(`[MusicParser] GDMusic (${source}) failed:`, e instanceof Error ? e.message : String(e));
        }
      }

      console.log(`[MusicParser] GDMusic: no URL found for "${songData.name}" from any source`);
    } catch (e) {
      console.warn(`[MusicParser] GDMusic error:`, e instanceof Error ? e.message : String(e));
    }
    return null;
  }
}

class LxMusicStrategy implements MusicSourceStrategy {
  name = 'lxMusic';
  priority = 4;
  enabled = true;

  async parse(id: string | number, songData: SongResult, quality: string): Promise<string | null> {
    try {
      const songName = songData.name;
      const artistName = songData.ar?.map((a) => a.name).join(' ') || '';
      if (!songName || !artistName) return null;

      const lxApiUrl = await AsyncStorage.getItem('lxmusic_api_url');
      const baseUrl = lxApiUrl || 'https://lxmusicapi.pages.dev';

      // Quick connectivity check — LxMusic public API is often down
      try {
        await axios.get(baseUrl, { timeout: 3000 });
      } catch {
        if (!lxApiUrl) {
          console.log(`[MusicParser] LxMusic: public API unreachable, skipping (configure custom URL in settings)`);
          return null;
        }
      }

      const searchRes = await axios.get(`${baseUrl}/search`, {
        params: { keywords: `${songName} ${artistName}`, limit: 5, page: 1 },
        timeout: 8000,
      });

      const songs = searchRes.data?.data?.songs || searchRes.data?.result?.songs;
      if (!Array.isArray(songs) || songs.length === 0) {
        console.log(`[MusicParser] LxMusic: no search results for "${songData.name}"`);
        return null;
      }

      const matched = songs.find(
        (item: any) =>
          String(item.songid || item.id) === String(id) ||
          item.name?.includes(songName)
      ) || songs[0];

      const matchId = matched.songid || matched.id;
      if (!matchId) return null;

      const qualityMap: Record<string, string> = {
        standard: '128',
        higher: '320',
        exhigh: '320',
        lossless: 'flac',
      };
      const lxQuality = qualityMap[quality] || '320';

      const urlRes = await axios.get(`${baseUrl}/url`, {
        params: { id: matchId, quality: lxQuality },
        timeout: 8000,
      });

      const url = urlRes.data?.data?.url || urlRes.data?.url;
      if (url) {
        console.log(`[MusicParser] LxMusic found URL for "${songData.name}"`);
        return url;
      }
    } catch (e) {
      console.warn(`[MusicParser] LxMusic error:`, e instanceof Error ? e.message : String(e));
    }
    return null;
  }
}

class UnblockMusicServiceStrategy implements MusicSourceStrategy {
  name = 'unblock';
  priority = 5;
  enabled = true;

  async parse(id: string | number, songData: SongResult, quality: string): Promise<string | null> {
    try {
      const unblockUrl = await AsyncStorage.getItem('unblock_service_url');
      if (!unblockUrl) return null;

      const res = await axios.post(`${unblockUrl}/unblock`, {
        id: Number(id),
        quality,
      }, { timeout: 15000 });

      const url = res.data?.data?.url || res.data?.url;
      if (url) {
        console.log(`[MusicParser] Unblock service found URL for "${songData.name}"`);
        return url;
      }
    } catch (e) {
      console.warn(`[MusicParser] Unblock service error:`, e instanceof Error ? e.message : String(e));
    }
    return null;
  }
}

/**
 * Fallback remote API — searches by song name on gdstudio as last resort
 * Note: Cannot use netease song ID directly — gdstudio's URL endpoint
 * expects IDs from its OWN search results, not netease song IDs.
 * So we do a full search → get URL flow just like GDMusicStrategy,
 * but only as a final fallback with source=netease.
 */
class FallbackApiStrategy implements MusicSourceStrategy {
  name = 'fallback';
  priority = 6;
  enabled = true;

  async parse(id: string | number, songData: SongResult, quality: string): Promise<string | null> {
    try {
      const songName = songData.name || '';
      let artistNames = '';
      if (songData.ar && Array.isArray(songData.ar)) {
        artistNames = songData.ar.map((a: any) => a.name).join(' ');
      }

      const searchQuery = `${songName} ${artistNames}`.trim();
      if (!searchQuery) return null;

      // Step 1: Search on netease source as fallback
      const searchUrl = `${FALLBACK_MUSIC_API}/api.php?types=search&source=netease&name=${encodeURIComponent(searchQuery)}&count=1&pages=1`;
      console.log(`[MusicParser] Fallback API searching: ${searchQuery}`);

      const searchRes = await axios.get(searchUrl, { timeout: 10000 });
      const searchData = searchRes.data;

      if (!Array.isArray(searchData) || searchData.length === 0 || !searchData[0]?.id) {
        console.log(`[MusicParser] Fallback API: no search results`);
        return null;
      }

      const trackId = searchData[0].id;
      const trackSource = searchData[0].source || 'netease';

      // Step 2: Get URL
      const urlEndpoint = `${FALLBACK_MUSIC_API}/api.php?types=url&source=${trackSource}&id=${encodeURIComponent(String(trackId))}&br=999`;
      const urlRes = await axios.get(urlEndpoint, { timeout: 10000 });

      if (urlRes.data && urlRes.data.url) {
        console.log(`[MusicParser] Fallback API found URL for "${songData.name}"`);
        return urlRes.data.url;
      }
    } catch (e) {
      console.warn(`[MusicParser] Fallback API error:`, e instanceof Error ? e.message : String(e));
    }
    return null;
  }
}

export class MusicParser {
  private readonly official = new OfficialApiStrategy();
  strategies: MusicSourceStrategy[] = [];

  constructor() {
    this.strategies = [
      this.official,
      new CustomApiStrategy(),
      new UnblockApiMatchStrategy(),
      new GDMusicStrategy(),
      new LxMusicStrategy(),
      new UnblockMusicServiceStrategy(),
      new FallbackApiStrategy(),
    ].sort((a, b) => a.priority - b.priority);
  }

  async parseMusic(
    id: string | number,
    songData: SongResult,
    quality: string = 'exhigh',
    skipOfficial: boolean = false
  ): Promise<string | null> {
    const cached = await this.cached(id, quality);
    if (cached && !(skipOfficial && cached.source === 'netease')) return cached.url;
    const result = await this.alternative(id, songData, quality, skipOfficial);
    if (result) await this.cache(id, result, quality);
    return result?.url ?? null;
  }

  private async alternative(id: string | number, songData: SongResult, quality: string, skipOfficial: boolean): Promise<AudioSource | null> {
    for (const strategy of this.strategies) {
      if (!strategy.enabled) continue;
      if (skipOfficial && strategy.name === 'official') continue;
      // ★ 跳过近期已失败的策略+歌曲组合（1分钟内不重试）
      if (isStrategyFailed(strategy.name, id)) {
        console.log(`[MusicParser] Strategy "${strategy.name}" recently failed for "${songData.name}", skipping`);
        continue;
      }

      try {
        if (strategy instanceof UnblockApiMatchStrategy) {
          const result = await strategy.match(id, songData);
          if (result) return result;
        } else {
          const url = await strategy.parse(id, songData, quality);
          if (url) return { url, source: strategy.name };
        }
      } catch (e) {
        console.warn(`[MusicParser] Strategy "${strategy.name}" threw:`, e);
      }
      // ★ 策略返回 null 或抛异常，标记为失败
      markStrategyFailed(strategy.name, id);
    }

    console.warn(`[MusicParser] All strategies failed for "${songData.name}" (id: ${id})`);
    return null;
  }

  private async cached(id: string | number, quality: string): Promise<AudioSource | null> {
    try {
      const raw = await AsyncStorage.getItem(URL_CACHE_PREFIX + id);
      if (!raw) return null;
      const item = JSON.parse(raw);
      if (!item.url || !item.source || item.quality !== quality || !(item.expiresAt > Date.now())) return null;
      return { url: item.url, source: item.source };
    } catch {
      return null;
    }
  }

  async cache(id: string | number, result: AudioSource, quality: string): Promise<void> {
    if (result.source === 'local' || result.source === 'trial') return;
    try {
      await AsyncStorage.setItem(URL_CACHE_PREFIX + id, JSON.stringify({
        ...result, quality, expiresAt: Date.now() + URL_CACHE_EXPIRY,
      }));
    } catch {}
  }

  // 手动试听候选源不修改缓存与偏好，调用方确认切换后再保存。
  async select(song: SongResult, quality: string, source: string): Promise<AudioSource | null> {
    if (!AVAILABLE_SOURCES.some((item) => item.key === source)) return null;
    const name = source === 'netease' ? 'official' : source === 'gdmusic' ? 'gdmusic' : 'unblockMatch';
    const strategy = this.strategies.find((s) => s.name === name);
    if (!strategy) return null;
    const url = strategy instanceof UnblockApiMatchStrategy
      ? await strategy.parseWithSource(song.id, song, quality, source)
      : await strategy.parse(song.id, song, quality);
    return url ? { url, source } : null;
  }

  // 点击播放、原生队列预载和锁屏上一首使用同一优先级。
  async resolvePlayback(song: SongResult, quality: string, alternatives: boolean,
    localUri?: string | null, automatic = false): Promise<AudioSource | null> {
    if (song.localUri) return { url: song.localUri, source: 'local', localSong: await localPlaybackSong(song) };
    const config = automatic ? null : await SourceConfigManager.getConfig(song.id);
    const preferred = config?.type === 'manual' ? config.sources[0] : undefined;
    const cached = automatic ? null : await this.cached(song.id, quality);
    if (preferred) {
      if (cached?.source === preferred) return cached;
      const result = await this.select(song, quality, preferred);
      if (result) {
        await this.cache(song.id, result, quality);
        return result;
      }
    }
    if (localUri) return { url: localUri, source: 'local' };
    if (cached?.source === 'netease') return cached;
    const official = preferred === 'netease' ? null : await this.official.lookup(song.id, quality);
    let result = official;
    if (alternatives && (!official || official.source === 'trial')) {
      result = cached ?? await this.alternative(song.id, song, quality, true) ?? official;
    }
    if (result && result !== cached && !automatic) await this.cache(song.id, result, quality);
    return result;
  }

  async clearCache(): Promise<void> {
    try {
      const keys = await AsyncStorage.getAllKeys();
      const cacheKeys = keys.filter((k) => k.startsWith(URL_CACHE_PREFIX));
      if (cacheKeys.length > 0) {
        await AsyncStorage.multiRemove(cacheKeys);
      }
    } catch {}
  }

  /** 获取音源解析缓存大小（字节） */
  async getCacheSize(): Promise<number> {
    try {
      const keys = await AsyncStorage.getAllKeys();
      const cacheKeys = keys.filter((k) => k.startsWith(URL_CACHE_PREFIX));
      let totalSize = 0;
      for (const key of cacheKeys) {
        const value = await AsyncStorage.getItem(key);
        if (value) {
          // key + value 的近似字节数（UTF-16 每字符 2 字节）
          totalSize += (key.length + value.length) * 2;
        }
      }
      return totalSize;
    } catch {
      return 0;
    }
  }

  /** 清除指定歌曲的 URL 缓存（播放失败时使用，避免复用坏 URL） */
  async invalidateCache(id: string | number): Promise<void> {
    try {
      await AsyncStorage.removeItem(`${URL_CACHE_PREFIX}${id}`);
      console.log(`[MusicParser] 已清除歌曲 id=${id} 的缓存 URL`);
    } catch {}
  }

  setStrategyEnabled(name: string, enabled: boolean): void {
    const strategy = this.strategies.find((s) => s.name === name);
    if (strategy) {
      strategy.enabled = enabled;
    }
  }

  getStrategies(): { name: string; priority: number; enabled: boolean }[] {
    return this.strategies.map((s) => ({
      name: s.name,
      priority: s.priority,
      enabled: s.enabled,
    }));
  }
}

export const musicParser = new MusicParser();

export async function parseMusicUrl(
  id: string | number,
  songData: SongResult,
  quality: string = 'exhigh',
  skipOfficial: boolean = false
): Promise<string | null> {
  return musicParser.parseMusic(id, songData, quality, skipOfficial);
}
