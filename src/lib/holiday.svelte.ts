/**
 * 中国节假日/调休上班日：响应式状态 + 取数 + 缓存。
 *
 * 缓存策略：
 *   - 先用（未过期的）本地缓存，命中就不发请求；
 *   - 缓存过期或来自旧版格式：先用着，后台刷新一次（10 分钟内不重复打网络）；
 *   - 没缓存：立即套用内置的 2026 快照（离线也有休/班），再尝试网络更新；
 *   - 网络顺序 holiday-cn → timor → 内置快照，只认第一个可用源。
 *
 * 只缓存日期与休/班/节日名，不发送任何任务内容或设备信息；请求仅带年份。
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import holidayCn2026 from './holiday-cn-2026.json';
import {
  holidayCacheKey,
  holidayCnUrl,
  timorYearUrl,
  decodeHolidayCache,
  encodeHolidayCache,
  holidayInfoFrom,
  normalizeHolidayCn,
  normalizeTimor,
  type HolidayInfo,
  type HolidayKind,
  type HolidayRaw,
} from './holiday-core';

export type { HolidayInfo, HolidayKind } from './holiday-core';

const holidayMap = $state<Record<string, HolidayRaw>>({});
const inflight = new Map<number, Promise<void>>();
/** 已应用到 holidayMap 的版本（缓存 at 时间戳；-1 = 内置快照），避免同一年反复重放。 */
const appliedVersion = new Map<number, number>();
/** 同一年失败后的冷却：别每切一天就重打一次失败的网络。 */
const lastAttemptAt = new Map<number, number>();
const RETRY_COOLDOWN_MS = 10 * 60 * 1000;

const bundledDays: Record<number, Record<string, HolidayRaw>> = {
  2026: normalizeHolidayCn(holidayCn2026),
};

function applyYear(year: number, days: Record<string, HolidayRaw>): void {
  const prefix = `${year}-`;
  // 整年替换：官方撤掉的休/班日不能留在 holidayMap 里变成幽灵角标。
  for (const k of Object.keys(holidayMap)) {
    if (k.startsWith(prefix)) delete holidayMap[k];
  }
  for (const [k, v] of Object.entries(days)) holidayMap[k] = v;
}

function readCache(year: number) {
  try {
    return decodeHolidayCache(localStorage.getItem(holidayCacheKey(year)), Date.now());
  } catch {
    return null;
  }
}

function writeCache(year: number, days: Record<string, HolidayRaw>): number {
  const at = Date.now();
  try {
    localStorage.setItem(holidayCacheKey(year), encodeHolidayCache(days, at));
  } catch {
    // 隐私模式/配额失败：内存里仍可用，下次再取
  }
  return at;
}

async function getJson(url: string, ms: number): Promise<any> {
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.request({
      method: 'GET',
      url,
      headers: { Accept: 'application/json, text/plain, */*' },
      responseType: 'text',
      connectTimeout: ms,
      readTimeout: ms + 4000,
      disableRedirects: true,
    });
    if (res.status >= 400) throw new Error(`holiday HTTP ${res.status}`);
    const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '');
    return JSON.parse(text);
  }
  // 浏览器预览：jsDelivr 带 CORS 可用；timor 多半没有 CORS，失败由上层吞掉。
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json, text/plain, */*' },
      signal: ctrl.signal,
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`holiday HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** 按顺序问两个源，拿到第一个有内容的就回；都没拿到回 null。 */
async function fetchYearFromNetwork(year: number): Promise<Record<string, HolidayRaw> | null> {
  try {
    const days = normalizeHolidayCn(await getJson(holidayCnUrl(year), 8000));
    if (Object.keys(days).length) return days;
  } catch {
    // 换下一个源
  }
  try {
    const days = normalizeTimor(await getJson(timorYearUrl(year), 8000), year);
    if (days && Object.keys(days).length) return days;
  } catch {
    // 两个源都没拿到
  }
  return null;
}

async function refreshYear(year: number): Promise<void> {
  const fresh = await fetchYearFromNetwork(year);
  if (!fresh) throw new Error('all holiday sources failed');
  const at = writeCache(year, fresh);
  applyYear(year, fresh);
  appliedVersion.set(year, at);
}

export function ensureHolidayYear(year: number): Promise<void> {
  if (!Number.isFinite(year)) return Promise.resolve();

  const cached = readCache(year);
  if (cached) {
    if (appliedVersion.get(year) !== cached.at) {
      applyYear(year, cached.days);
      appliedVersion.set(year, cached.at);
    }
    if (!cached.stale) return Promise.resolve();
  } else if (bundledDays[year]) {
    // 没缓存：内置快照先顶上（同步生效，首屏就有休/班），再去联网更新。
    if (appliedVersion.get(year) !== -1) {
      applyYear(year, bundledDays[year]);
      appliedVersion.set(year, -1);
    }
  }

  const existing = inflight.get(year);
  if (existing) return existing;

  const now = Date.now();
  if (now - (lastAttemptAt.get(year) ?? 0) < RETRY_COOLDOWN_MS) return Promise.resolve();
  lastAttemptAt.set(year, now);

  const p = refreshYear(year)
    .catch(() => {
      // 离线/限流/接口变动：现有缓存或内置快照仍在，普通周末照常按本地星期算。
    })
    .finally(() => {
      inflight.delete(year);
    });
  inflight.set(year, p);
  return p;
}

export function holidayInfo(iso: string): HolidayInfo {
  return holidayInfoFrom(holidayMap, iso);
}
