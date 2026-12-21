/**
 * Weather. Open-Meteo needs no key; readings are cached per (date, place) so a
 * moved user never sees yesterday's city, and a stationary user costs one
 * request per day.
 *
 * Two rules this module enforces:
 *   1. No location -> no weather. There is no fallback city: showing 杭州 to a
 *      user in 成都 is a lie, not a degradation.
 *   2. The header reads the same hourly series the gutter does, so the two can
 *      never disagree.
 */

/** `code` 是 WMO 天气码（0 晴、3 阴、61 小雨、71 雪…）；老缓存没有它，按 -1 处理。 */
export type HourWeather = { hour: number; temp: number; precip: number; code?: number };
export type DayWeather = { date: string; city: string; hourly: HourWeather[]; temp?: number };

const CACHE_KEY = 'tk.weather.v3';
const PLACE_KEY = 'tk.place.v2';

/** ~2 km: inside this radius the city name and the readings are the same place. */
const SAME_PLACE = 0.02;

type Cache = Record<string, DayWeather>;
type Place = { lat: number; lon: number; name: string };

export const weatherStatus = $state<{
  state: 'idle' | 'loading' | 'ok' | 'fail';
  city: string;
  at: number;
  reason: string;
  located: boolean;
}>({ state: 'idle', city: '', at: 0, reason: '', located: false });

const keyOf = (iso: string, p: { lat: number; lon: number }) =>
  `${iso}@${p.lat.toFixed(2)},${p.lon.toFixed(2)}`;

function readCache(): Cache {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}') as Cache;
  } catch {
    return {};
  }
}

function writeCache(cache: Cache) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    // storage full or private mode: refetches next launch
  }
}

export function readPlace(): Place | null {
  try {
    const raw = localStorage.getItem(PLACE_KEY);
    return raw ? (JSON.parse(raw) as Place) : null;
  } catch {
    return null;
  }
}

/** 同步读取某天已缓存的天气；不定位、不请求网络，供边缘预览先把目标页头画对。 */
export function cachedWeatherFor(iso: string): DayWeather | null {
  const known = readPlace();
  if (!known?.name) return null;
  const hit = readCache()[keyOf(iso, known)];
  return hit?.hourly?.length ? hit : null;
}

function writePlace(place: Place) {
  try {
    localStorage.setItem(PLACE_KEY, JSON.stringify(place));
  } catch {
    // ignore
  }
}

/** fetch with a hard deadline — AbortSignal.timeout is missing on older WebViews. */
async function getJson<T>(url: string, ms: number): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

/** Reverse geocode so the city name comes from the position, never from a list. */
async function nameFor(lat: number, lon: number): Promise<string> {
  try {
    const data = await getJson<{ city?: string; locality?: string; principalSubdivision?: string }>(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=zh`,
      6000,
    );
    return data.city || data.locality || data.principalSubdivision || '当前位置';
  } catch {
    return '当前位置';
  }
}

/** Drop the cached position; the next request asks the system again. */
export function resetLocation(): void {
  try {
    localStorage.removeItem(PLACE_KEY);
  } catch {
    // ignore
  }
  writeCache({});
  weatherStatus.state = 'idle';
  weatherStatus.city = '';
  weatherStatus.reason = '';
  weatherStatus.located = false;
}

/** `fresh` asks the system for a new fix instead of trusting the last one. */
async function browserPosition(fresh: boolean): Promise<{ lat: number; lon: number } | null> {
  if (!navigator.geolocation) return null;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), fresh ? 8000 : 5000);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        clearTimeout(timer);
        resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude });
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
      {
        timeout: fresh ? 8000 : 5000,
        // 天气是按天缓存的，位置在一天里不会变得有意义地不同 —— 所以"不是强制
        // 刷新"的那条路径可以接受 6 小时内的旧定位：系统直接给上次的坐标，不唤醒
        // GPS。以前是 10 分钟，等于每次冷启动都可能真定一次位。
        maximumAge: fresh ? 0 : 6 * 60 * 60_000,
        enableHighAccuracy: false,
      },
    );
  });
}

type SpacePlace = { lat: number; lon: number; name: string };

async function resolvePlace(fresh: boolean): Promise<SpacePlace | null> {
  const stored = readPlace();
  const pos = await browserPosition(fresh);
  // No fix: keep the last known place, but say so instead of pretending it is new.
  if (!pos) {
    weatherStatus.located = false;
    return stored;
  }
  weatherStatus.located = true;
  const near =
    stored &&
    Math.abs(stored.lat - pos.lat) < SAME_PLACE &&
    Math.abs(stored.lon - pos.lon) < SAME_PLACE;
  if (near && stored) return { ...stored, lat: pos.lat, lon: pos.lon };
  return { lat: pos.lat, lon: pos.lon, name: '' };
}

type OpenMeteo = {
  hourly?: {
    time?: string[];
    temperature_2m?: (number | null)[];
    precipitation?: (number | null)[];
    weather_code?: (number | null)[];
  };
};

/** Keep the cache small: today and the six days the API returns. */
function pruneOld(cache: Cache): Cache {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const oldest = new Date(today);
  oldest.setDate(oldest.getDate() - 2);
  const cut = `${oldest.getFullYear()}-${String(oldest.getMonth() + 1).padStart(2, '0')}-${String(
    oldest.getDate(),
  ).padStart(2, '0')}`;
  const kept: Cache = {};
  for (const [key, value] of Object.entries(cache)) {
    if (value.date >= cut) kept[key] = value;
  }
  return kept;
}

/**
 * Fetch (or reuse) the weather for one date. `fresh` re-checks the position
 * first, which is what the launch and foreground-resume paths ask for.
 *
 * 同一份天气一次冷启动会被三路同时要（App 的加载、App 的前台刷新、Day 的
 * ensureLoaded），以前每一条都自己走一遍"定位 → 反查地名 → 请求"，实测开一次
 * 应用就是 3 次 GPS + 3 次 open-meteo。这里按 (日期, fresh) 合并同一个在途请求，
 * 三路共用一次。
 */
let inflight: Promise<DayWeather | null> | null = null;
let inflightIso = '';

export function ensureWeather(
  iso: string,
  opts: { fresh?: boolean } = {},
): Promise<DayWeather | null> {
  // 同一天只跑一份：先发起的那一路决定要不要真定位（冷启动时 App 会先发
  // fresh 那一次，后续的普通请求直接复用它）。
  if (inflight && inflightIso === iso) return inflight;

  inflightIso = iso;
  inflight = loadWeather(iso, opts).finally(() => {
    if (inflightIso === iso) {
      inflight = null;
      inflightIso = '';
    }
  });
  return inflight;
}

async function loadWeather(
  iso: string,
  opts: { fresh?: boolean } = {},
): Promise<DayWeather | null> {
  const cache = readCache();
  const known = readPlace();

  if (!opts.fresh && known?.name) {
    const hit = cache[keyOf(iso, known)];
    if (hit?.hourly?.length) {
      weatherStatus.state = 'ok';
      weatherStatus.city = hit.city;
      weatherStatus.at = Date.now();
      weatherStatus.reason = '';
      return hit;
    }
  }

  weatherStatus.state = 'loading';
  weatherStatus.reason = '';

  const place = await resolvePlace(!!opts.fresh);
  if (!place) {
    // fresh 失败（没权限 / 超时）不该把已经拿到的今日读数清空：回落到已知地点
    // 的缓存，页面照常显示昨天那次定位的结果。
    if (known?.name) {
      const hit = cache[keyOf(iso, known)];
      if (hit?.hourly?.length) {
        weatherStatus.state = 'ok';
        weatherStatus.city = hit.city;
        weatherStatus.at = Date.now();
        weatherStatus.reason = '';
        return hit;
      }
    }
    weatherStatus.state = 'fail';
    weatherStatus.reason = '没有定位，请在系统设置里允许使用位置';
    weatherStatus.at = Date.now();
    return null;
  }

  // Same place, already fetched: reuse without another request.
  const cached = cache[keyOf(iso, place)];
  if (cached?.hourly?.length) {
    weatherStatus.state = 'ok';
    weatherStatus.city = cached.city;
    weatherStatus.at = Date.now();
    return cached;
  }

  let payload: OpenMeteo;
  try {
    payload = await getJson<OpenMeteo>(
      `https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}` +
        '&hourly=temperature_2m,precipitation,weather_code&timezone=auto&forecast_days=7',
      9000,
    );
  } catch (err) {
    weatherStatus.state = 'fail';
    weatherStatus.reason = err instanceof Error ? err.message : String(err);
    weatherStatus.at = Date.now();
    return null;
  }

  const times = payload.hourly?.time ?? [];
  const temps = payload.hourly?.temperature_2m ?? [];
  const precs = payload.hourly?.precipitation ?? [];
  const codes = payload.hourly?.weather_code ?? [];
  const byDate = new Map<string, HourWeather[]>();

  for (let i = 0; i < times.length; i++) {
    const [date, clock] = times[i].split('T');
    const hour = Number(clock?.slice(0, 2));
    const temp = temps[i];
    if (!date || Number.isNaN(hour) || temp === null || temp === undefined) continue;
    const list = byDate.get(date) ?? [];
    list.push({
      hour,
      temp: Math.round(temp),
      precip: precs[i] ?? 0,
      code: codes[i] ?? -1,
    });
    byDate.set(date, list);
  }

  if (!byDate.size) {
    weatherStatus.state = 'fail';
    weatherStatus.reason = '接口没有返回逐时数据';
    weatherStatus.at = Date.now();
    return null;
  }

  const city = place.name || (await nameFor(place.lat, place.lon));
  writePlace({ lat: place.lat, lon: place.lon, name: city });

  const next: Cache = { ...pruneOld(cache) };
  for (const [date, hourly] of byDate) {
    next[keyOf(date, place)] = { date, city, hourly };
  }
  writeCache(next);

  weatherStatus.state = 'ok';
  weatherStatus.city = city;
  weatherStatus.at = Date.now();
  weatherStatus.reason = '';

  return next[keyOf(iso, place)] ?? null;
}

/** Comfortable for being outside: no rain, 8-30C. */
export function outdoorOk(h: HourWeather | undefined): boolean {
  if (!h) return false;
  return h.precip <= 0.1 && h.temp >= 8 && h.temp <= 30;
}

/** Outdoor tasks are the ones the weather rule is allowed to move. */
const OUTDOOR_WORDS = ['跑步', '散步', '骑行', '骑车', '遛狗', '买菜', '爬山', '户外', '打球'];
export function isOutdoor(title: string): boolean {
  return OUTDOOR_WORDS.some((w) => title.includes(w));
}

/** Same reading the gutter shows for that hour, so the header cannot disagree. */
export function tempAt(hourly: HourWeather[], hour: number): number | null {
  if (!hourly.length) return null;
  let best = hourly[0];
  for (const h of hourly) if (Math.abs(h.hour - hour) < Math.abs(best.hour - hour)) best = h;
  return best.temp ?? null;
}

/**
 * 取某个整点的读数：有正点就用正点（今天 21:40 仍看 21:00 这一格，不提前拿
 * 22:00 的预报），缺正点才退到最近的一格。页头和左侧刻度共用这一条规则。
 */
export function readingAt(hourly: HourWeather[], hour: number): HourWeather | null {
  if (!hourly.length) return null;
  const exact = hourly.find((h) => h.hour === hour);
  if (exact) return exact;
  let best = hourly[0];
  for (const h of hourly) if (Math.abs(h.hour - hour) < Math.abs(best.hour - hour)) best = h;
  return best;
}
