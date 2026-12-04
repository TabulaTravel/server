// Старые строки регионов (фильтр region= и поле region в ответе) ↔ пункты фильтра в areas.
// Фронт пока шлёт и показывает старые строки; новый формат вводим вместе с фронтом (план, раздел 7)

/** Пункт фильтра (первый сегмент пути после страны) → старая строка */
const TOP_TO_LEGACY: Record<string, string> = {
  north: 'Northern Israel',
  'haifa-carmel': 'Northern Israel',
  center: 'Central Israel',
  jerusalem: 'Jerusalem',
  south: 'Southern Israel',
  'dead-sea': 'Dead Sea',
  'judea-samaria': 'Judea and Samaria',
};

/** Путь области места ('il/north/golan') → старая строка региона */
export function legacyRegion(path: string | null): string {
  const top = path?.split('/')[1];
  return (top && TOP_TO_LEGACY[top]) || '';
}

/**
 * region= из запроса → префиксы путей. Принимает старую строку ('Northern Israel') и новые slug
 * (группа 'north' или регион 'golan' — их путь ищется в базе вызывающим кодом)
 */
export function legacyRegionPaths(region: string): string[] | null {
  const tops = Object.entries(TOP_TO_LEGACY).filter(([, legacy]) => legacy === region).map(([top]) => `il/${top}`);
  return tops.length ? tops : null;
}
