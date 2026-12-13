import type { ILyricText, IWordData, ApiLyric, MusicILyric } from '../types';

const LRC_TIME_REGEX = /\[(\d{1,2}):(\d{1,2})([.:]\d{1,3})?\]/g;
const YRC_WORD_REGEX = /<(\d+),(\d+)>|\((\d+),(\d+),\d+\)/g;

function parseTimeToMs(min: string, sec: string, ms: string): number {
  const minutes = parseInt(min, 10);
  const seconds = parseInt(sec, 10);
  let milliseconds = 0;
  if (ms) {
    const raw = ms.slice(1);
    const padded = raw.length <= 2 ? raw.padEnd(3, '0') : raw;
    milliseconds = parseInt(padded, 10);
  }
  return minutes * 60 * 1000 + seconds * 1000 + milliseconds;
}

function parseStandardLrc(lrcString: string): { time: number; text: string }[] {
  const lines = lrcString.split('\n');
  const result: { time: number; text: string }[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const times: number[] = [];
    let match: RegExpExecArray | null;
    LRC_TIME_REGEX.lastIndex = 0;

    while ((match = LRC_TIME_REGEX.exec(trimmed)) !== null) {
      times.push(parseTimeToMs(match[1], match[2], match[3] || ''));
    }

    if (times.length === 0) continue;

    const text = trimmed.replace(LRC_TIME_REGEX, '').trim();

    if (!text) continue;
    for (const time of times) {
      result.push({ time, text });
    }
  }

  result.sort((a, b) => a.time - b.time);
  return result;
}

function parseYrcLine(line: string): { time: number; text: string; words: IWordData[] } | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  // /lyric/new 的逐字行用毫秒时间戳，兼容旧的 LRC 行头和尖括号时间标记。
  const yrc = /^\[(\d+),\d+\]/.exec(trimmed);
  const old = yrc ? null : /^\[(\d{1,2}):(\d{1,2})([.:]\d{1,3})?\]/.exec(trimmed);
  if (!yrc && !old) return null;
  const time = yrc ? Number(yrc[1]) : parseTimeToMs(old![1], old![2], old![3] || '');
  const content = trimmed.slice((yrc ?? old)![0].length);
  const tokens = [...content.matchAll(YRC_WORD_REGEX)];
  if (!tokens.length) return content.trim() ? { time, text: content.trim(), words: [] } : null;
  const words: IWordData[] = [];
  for (const [i, token] of tokens.entries()) {
    const prefix = i === 0 ? content.slice(0, token.index) : '';
    const text = prefix + content.slice(token.index! + token[0].length, tokens[i + 1]?.index);
    if (!text) continue;
    words.push({ text, startTime: Number(token[1] ?? token[3]), duration: Number(token[2] ?? token[4]) });
  }
  return words.length ? { time, text: words.map(word => word.text).join(''), words } : null;
}

function parseYrcLrc(lrcString: string): { time: number; text: string; words: IWordData[] }[] {
  const lines = lrcString.split('\n');
  const result: { time: number; text: string; words: IWordData[] }[] = [];

  for (const line of lines) {
    const parsed = parseYrcLine(line);
    if (parsed) {
      result.push(parsed);
    }
  }

  result.sort((a, b) => a.time - b.time);
  return result;
}

function parseTranslationLrc(lrcString: string): Map<number, string> {
  const parsed = parseStandardLrc(lrcString);
  const map = new Map<number, string>();
  for (const item of parsed) {
    map.set(item.time, item.text);
  }
  return map;
}

function matchTranslation(
  mainTime: number,
  translationMap: Map<number, string>,
  tolerance: number = 500
): string {
  if (translationMap.has(mainTime)) {
    return translationMap.get(mainTime) || '';
  }

  let closestTime = -1;
  let closestDiff = Infinity;

  for (const [time] of translationMap) {
    const diff = Math.abs(time - mainTime);
    if (diff < closestDiff && diff <= tolerance) {
      closestDiff = diff;
      closestTime = time;
    }
  }

  return closestTime >= 0 ? (translationMap.get(closestTime) || '') : '';
}

type TimedLine = { time: number; text: string; words: IWordData[]; originalTime?: number; credit?: boolean };

function credits(raw: string): TimedLine[] {
  const result: TimedLine[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trimStart().startsWith('{')) continue;
    try {
      const row = JSON.parse(line);
      if (!Number.isFinite(row.t) || row.t < 0 || !Array.isArray(row.c)) continue;
      const text = row.c.map((part: { tx?: string }) => typeof part?.tx === 'string' ? part.tx : '').join('').trim();
      if (text) result.push({ time: row.t, text, words: [], credit: true });
    } catch { /* 单条署名损坏不应影响歌词正文 */ }
  }
  return result;
}

const normalize = (text: string) => text.replace(/[\s，。！？、：:,.!?]/g, '').toLowerCase();

export function parseLyric(apiLyric: ApiLyric): MusicILyric | null {
  const raw = (value: unknown) => typeof value === 'string' ? value : '';
  const lrc = raw(apiLyric?.lrc?.lyric);
  const yrc = raw(apiLyric?.yrc?.lyric);
  const krc = raw(apiLyric?.klyric?.lyric);
  const timed = parseYrcLrc(yrc);
  const primary: TimedLine[] = timed.length ? timed : parseYrcLrc(krc);
  const lines = [...primary];
  // 同一行的两种时间轴可能有偏差。逐行配对，每个逐字行只能匹配一次，保留重复副歌。
  for (const line of parseStandardLrc(lrc)) {
    const key = normalize(line.text);
    const match = primary.filter(p => p.originalTime == null && Math.abs(p.time - line.time) <= 1800 &&
      (normalize(p.text) === key || Math.abs(p.time - line.time) < 100))
      .sort((a, b) => Math.abs(a.time - line.time) - Math.abs(b.time - line.time))[0];
    if (match) match.originalTime = line.time;
    else lines.push({ ...line, words: [] });
  }
  for (const credit of [...credits(yrc), ...credits(krc), ...credits(lrc)]) {
    if (!lines.some(p => normalize(p.text) === normalize(credit.text))) lines.push(credit);
  }
  lines.sort((a, b) => a.time - b.time || Number(!!b.credit) - Number(!!a.credit));
  const translation = parseTranslationLrc(raw(apiLyric?.tlyric?.lyric));
  const romanization = parseTranslationLrc(raw(apiLyric?.romalrc?.lyric));
  const yTranslation = parseTranslationLrc(raw(apiLyric?.ytlrc?.lyric));
  const yRomanization = parseTranslationLrc(raw(apiLyric?.yromalrc?.lyric));
  const secondary = (line: TimedLine, timedMap: Map<number, string>, normalMap: Map<number, string>) => {
    if (line.credit) return '';
    const originalTime = line.originalTime ?? line.time;
    return timedMap.get(line.time) || normalMap.get(originalTime) ||
      matchTranslation(line.time, timedMap) || matchTranslation(originalTime, normalMap);
  };
  if (!lines.length) return null;
  const lrcTimeArray = lines.map(line => line.time);
  const lrcArray: ILyricText[] = lines.map((line, i) => ({
    text: line.text,
    trText: secondary(line, yTranslation, translation),
    romanized: secondary(line, yRomanization, romanization),
    words: line.words.length ? line.words : undefined,
    hasWordByWord: line.words.length > 0,
    startTime: line.time,
    duration: i + 1 < lines.length ? lines[i + 1].time - line.time : 0,
  }));
  return { lrcTimeArray, lrcArray, hasWordByWord: lrcArray.some(line => line.hasWordByWord) };
}

export function findCurrentLineIndex(
  lrcTimeArray: number[],
  currentTimeMs: number
): number {
  if (lrcTimeArray.length === 0) return -1;

  if (currentTimeMs < lrcTimeArray[0]) return -1;

  for (let i = lrcTimeArray.length - 1; i >= 0; i--) {
    if (currentTimeMs >= lrcTimeArray[i]) {
      return i;
    }
  }

  return -1;
}

export function getWordProgress(
  words: IWordData[],
  currentTimeMs: number
): { wordIndex: number; progress: number } {
  if (!words || words.length === 0) {
    return { wordIndex: -1, progress: 0 };
  }

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const wordEnd = word.startTime + word.duration;
    if (currentTimeMs >= word.startTime && currentTimeMs < wordEnd) {
      const progress = (currentTimeMs - word.startTime) / word.duration;
      return { wordIndex: i, progress: Math.min(1, Math.max(0, progress)) };
    }
    if (currentTimeMs < word.startTime) {
      return { wordIndex: Math.max(0, i - 1), progress: i === 0 ? 0 : 1 };
    }
  }

  return { wordIndex: words.length - 1, progress: 1 };
}
