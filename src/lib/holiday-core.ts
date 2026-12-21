/**
 * 中国节假日/调休上班日的纯逻辑层：两个数据源的归一化、缓存编解码、日期查询。
 * 不碰网络、不碰 Svelte 状态，node --test 可以直接测；取数与响应式在 holiday.svelte.ts。
 *
 * 两个源（按顺序尝试，前一个拿不到/为空才用下一个）：
 *   1. holiday-cn（NateScarlet/holiday-cn，jsDelivr CDN）：国务院通知的结构化结果，
 *      字段 date / name / isOffDay 最稳；
 *   2. timor.tech 年度接口：code === 0 且 holiday 是对象才认；条目 key 是 MM-DD，
 *      值里带 date / holiday / name。
 * 再拿不到就用 2026 的内置快照（随包发布，离线也能标休/班）。
 *
 * 只存日期、休/班与节日名，不涉及任何用户数据。
 */

export type HolidayRaw = {
  date?: string;
  holiday?: boolean;
  name?: string;
};

export type HolidayCnDay = { name: string; date: string; isOffDay: boolean };

export type HolidayKind = 'holiday' | 'work' | 'rest' | 'normal';
export type HolidayInfo = {
  kind: HolidayKind;
  badge?: '休' | '班';
  name?: string;
};

/** 缓存版本写在 key 里：旧版平铺 map 仍可读（按 stale 处理，下次联网会被新版覆盖）。 */
export const HOLIDAY_CACHE_KEY_PREFIX = 'tk.holiday.v2.';
/** 节假日安排可能被国务院临时调整；缓存超过这个时长就后台刷新一次（但仍先用旧数据）。 */
export const HOLIDAY_TTL_MS = 3 * 24 * 60 * 60 * 1000;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 严格日期：格式 + 真实存在的日历日（2026-13-01、2026-02-30 都不认）。 */
function isIsoDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function holidayCacheKey(year: number): string {
  return `${HOLIDAY_CACHE_KEY_PREFIX}${year}`;
}

export const holidayCnUrl = (year: number) =>
  `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/${year}.json`;
export const timorYearUrl = (year: number) => `https://timor.tech/api/holiday/year/${year}`;

/**
 * 归一化 holiday-cn 负载：`{ days: [{ date, name, isOffDay }] }`。
 * 非数组/坏条目丢弃；返回空对象表示"这一源没给出可用数据"，由调用方换源。
 */
export function normalizeHolidayCn(payload: unknown): Record<string, HolidayRaw> {
  const out: Record<string, HolidayRaw> = {};
  const days = (payload as { days?: unknown } | null)?.days;
  if (!Array.isArray(days)) return out;
  for (const item of days as Array<Record<string, unknown>>) {
    const date = typeof item?.date === 'string' ? item.date.trim() : '';
    if (!isIsoDate(date)) continue;
    const isOff = item.isOffDay === true;
    const festival =
      typeof item.name === 'string' && item.name.trim() ? item.name.trim() : isOff ? '节假日' : '调休';
    out[date] = { date, holiday: isOff, name: isOff ? festival : `${festival}补班` };
  }
  return out;
}

/**
 * 归一化 timor 年度接口：`{ code: 0, holiday: { "01-01": { date?, holiday, name? } } }`。
 * 负载不合法返回 null（和"合法但空"区分开，方便上层判断）。
 */
export function normalizeTimor(payload: unknown, year: number): Record<string, HolidayRaw> | null {
  const body = payload as { code?: unknown; holiday?: unknown } | null;
  if (!body || body.code !== 0 || !body.holiday || typeof body.holiday !== 'object') return null;
  if (Array.isArray(body.holiday)) return null;
  const out: Record<string, HolidayRaw> = {};
  for (const [mmdd, raw] of Object.entries(body.holiday as Record<string, unknown>)) {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.holiday !== 'boolean') continue;
    const rawDate = typeof v.date === 'string' && v.date ? v.date : `${year}-${mmdd}`;
    if (!isIsoDate(rawDate)) continue;
    const name = typeof v.name === 'string' && v.name.trim() ? v.name.trim() : undefined;
    out[rawDate] = {
      date: rawDate,
      holiday: v.holiday,
      ...(name ? { name } : {}),
    };
  }
  return out;
}

/** 只保留合法条目（缓存文件可能被手改/写坏）。 */
function sanitizeDays(value: unknown): Record<string, HolidayRaw> {
  const out: Record<string, HolidayRaw> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [date, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isIsoDate(date)) continue;
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v.holiday !== 'boolean') continue;
    const name = typeof v.name === 'string' && v.name.trim() ? v.name.trim() : undefined;
    out[date] = { date, holiday: v.holiday, ...(name ? { name } : {}) };
  }
  return out;
}

export type DecodedHolidayCache = {
  days: Record<string, HolidayRaw>;
  /** 写入时间（epoch ms）；旧版平铺缓存没有时间，记 0。 */
  at: number;
  /** 过期（超过 TTL）或来自无时间戳的旧版格式：仍可用，但应后台刷新。 */
  stale: boolean;
};

/**
 * 解缓存。
 * - 新版：`{ v: 2, at, days }`；`at` 缺失/非数/超过 TTL 视为 stale。
 * - 旧版（1.0.0.23–1.0.0.28 写的平铺 `{ "2026-01-01": {...} }`）：可读，恒为 stale。
 * - 解析失败/没有合法日期 → null。
 */
export function decodeHolidayCache(raw: string | null, now: number): DecodedHolidayCache | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const wrapped = obj.days && typeof obj.days === 'object' && !Array.isArray(obj.days);
  const days = sanitizeDays(wrapped ? obj.days : obj);
  if (Object.keys(days).length === 0) return null;
  const at = wrapped ? Number(obj.at) : 0;
  const hasAt = Number.isFinite(at) && at > 0;
  const stale = !hasAt || now - at >= HOLIDAY_TTL_MS || at > now + 24 * 60 * 60 * 1000;
  return { days, at: hasAt ? at : 0, stale };
}

export function encodeHolidayCache(days: Record<string, HolidayRaw>, at: number): string {
  return JSON.stringify({ v: 2, at, days });
}

/**
 * 查一天的节假日状态。
 * 普通周六日不逐格贴"休"（列头已区分六/日），只有休/班角标才是特殊安排。
 */
export function holidayInfoFrom(days: Record<string, HolidayRaw>, iso: string): HolidayInfo {
  const raw = days[iso];
  if (raw) {
    if (raw.holiday === true) {
      return { kind: 'holiday', badge: '休', name: raw.name || '节假日' };
    }
    if (raw.holiday === false) {
      return { kind: 'work', badge: '班', name: raw.name || '调休上班' };
    }
  }
  return { kind: 'normal' };
}
