export type SectionOrder = { order: string[]; hidden: string[] };

export function arrangeSections<T extends { key: string }>(items: readonly T[], saved?: SectionOrder) {
  const available = new Map(items.map(item => [item.key, item]));
  const ordered: T[] = [];
  for (const key of saved?.order ?? []) {
    const item = available.get(key);
    if (item) ordered.push(item);
    available.delete(key);
  }
  ordered.push(...available.values());
  const visible = ordered.filter(item => !saved?.hidden.includes(item.key));
  return { ordered, visible: visible.length ? visible : ordered };
}

export function moveSection(items: string[], index: number, step: 1 | -1) {
  const dest = index + step;
  if (index < 0 || dest < 0 || index >= items.length || dest >= items.length) return items;
  const order = items.slice();
  order.splice(dest, 0, ...order.splice(index, 1));
  return order;
}
