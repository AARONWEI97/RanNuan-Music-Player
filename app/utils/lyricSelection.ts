/** 每行实际高度包含译文、音译及换行。滑动时只选中最接近视口中心的一行。 */
export function centeredLyric(centers: number[], scrollY: number, height: number): number | null {
  if (height <= 0) return null;
  const y = scrollY + height / 2;
  let best = Infinity;
  let index: number | null = null;
  centers.forEach((value, i) => {
    const distance = Math.abs(value - y);
    if (distance < best) { best = distance; index = i; }
  });
  return index;
}

export function lyricSeekSeconds(timeMs: number, offsetMs: number) {
  return Math.max(0, (timeMs - offsetMs) / 1000);
}

// 只允许从标题、退出提示或列表起点下拉退出，正常往回找歌词时不收起。
export function pullToCover(atTop: boolean, dx: number, dy: number) {
  return atTop && dy > 65 && dy > Math.abs(dx) * 1.5;
}
