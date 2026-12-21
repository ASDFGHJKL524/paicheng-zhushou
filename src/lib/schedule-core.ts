/**
 * 课表同步的纯函数层：链接解析、节次时间映射、幂等 id、自动同步时刻判断。
 * 不碰网络和 Capacitor，方便 node --test 直接测。
 */

export type PeriodGroup = {
  id: string;
  label: string;
  /** 该组覆盖的起始/结束节次，按教务数据里的 1..12。 */
  startLesson: number;
  endLesson: number;
  /** 上课/下课时间，分钟数（从 00:00 起）。 */
  startMin: number;
  endMin: number;
};

/** 成都职业技术学院三校区统一行课时间表（2026-12 哥哥提供的照片）。 */
export const DEFAULT_PERIODS: PeriodGroup[] = [
  { id: 'p1-2', label: '第 1-2 节', startLesson: 1, endLesson: 2, startMin: 8 * 60 + 45, endMin: 10 * 60 + 15 },
  { id: 'p3-4', label: '第 3-4 节', startLesson: 3, endLesson: 4, startMin: 10 * 60 + 30, endMin: 12 * 60 },
  { id: 'p5-6', label: '第 5-6 节', startLesson: 5, endLesson: 6, startMin: 14 * 60, endMin: 15 * 60 + 30 },
  { id: 'p7-8', label: '第 7-8 节', startLesson: 7, endLesson: 8, startMin: 15 * 60 + 45, endMin: 17 * 60 + 15 },
  { id: 'p9-10', label: '第 9-10 节', startLesson: 9, endLesson: 10, startMin: 18 * 60, endMin: 19 * 60 + 30 },
  { id: 'p11-12', label: '第 11-12 节', startLesson: 11, endLesson: 12, startMin: 19 * 60 + 45, endMin: 21 * 60 + 15 },
];

export function cloneDefaultPeriods(): PeriodGroup[] {
  return DEFAULT_PERIODS.map((p) => ({ ...p }));
}

export function sanitizePeriods(value: unknown): PeriodGroup[] {
  if (!Array.isArray(value) || value.length !== DEFAULT_PERIODS.length) return cloneDefaultPeriods();
  const out: PeriodGroup[] = [];
  for (let i = 0; i < value.length; i++) {
    const raw = value[i] as Record<string, unknown> | null;
    const def = DEFAULT_PERIODS[i];
    if (!raw || typeof raw !== 'object') return cloneDefaultPeriods();
    const startLesson = Number(raw.startLesson);
    const endLesson = Number(raw.endLesson);
    const startMin = Number(raw.startMin);
    const endMin = Number(raw.endMin);
    if (![startLesson, endLesson, startMin, endMin].every(Number.isFinite)) {
      return cloneDefaultPeriods();
    }
    out.push({
      id: typeof raw.id === 'string' && raw.id ? raw.id : def.id,
      label: typeof raw.label === 'string' && raw.label ? raw.label : def.label,
      startLesson,
      endLesson,
      startMin,
      endMin,
    });
  }
  return out;
}

export type ShareLink = {
  origin: string;
  code: string;
  sign: string;
  timestamp: string;
};

const DEFAULT_ORIGIN = 'https://aic.cdp.edu.cn';

function extractShareUrl(input: string): string {
  const text = (input ?? '').trim().replace(/&amp;/g, '&');
  const m = text.match(/https?:\/\/[^\s<>"'）)。，；、]+/i);
  if (m) return m[0];

  // 允许直接粘贴 query：code=...&sign=...&timestamp=...
  if (
    /(^|[?&])code=[^&\s]+/i.test(text) &&
    /[?&]sign=[^&\s]+/i.test(text) &&
    /[?&]timestamp=[^&\s]+/i.test(text)
  ) {
    const q = text.includes('?') ? text.slice(text.indexOf('?')) : `?${text.replace(/^[?&]+/, '')}`;
    const query = q.startsWith('?') ? q : `?${q}`;
    return `${DEFAULT_ORIGIN}/wx2jedu/jedu/LookLog.html${query}`;
  }
  return text;
}

/**
 * 链接主机安全检查。
 *
 * 原生端请求走 CapacitorHttp（绕开 WebView 的 CORS，也不受浏览器同源策略约束），
 * 所以"用户粘贴什么就请求什么"等于把原生网络栈当代理用：`http://` 会把
 * code/sign 与换到的 token 明文放上网；`localhost` / `127.0.0.1` / 内网 IP 字面量
 * 会打到手机自己或局域网。这里只放行公网域名 + https；学校域名白名单不做死，
 * 以免换校区/换教务域名就同步不了。
 */
function isUnsafeHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  // IPv4 字面量 / IPv6 字面量（URL.hostname 对 IPv6 带方括号，已剥掉）；只认域名。
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
  if (h.includes(':')) return true;
  return false;
}

export function parseShareUrl(input: string): ShareLink {
  const text = (input ?? '').trim();
  if (!text) throw new Error('请先粘贴课表分享链接');
  const candidate = extractShareUrl(text);
  let u: URL;
  try {
    u = new URL(candidate);
  } catch {
    throw new Error('链接格式不对，需要包含 code/sign/timestamp 的完整链接');
  }
  if (u.protocol !== 'https:') {
    throw new Error('课表链接必须是 https 地址；http 会把分享凭证明文发出去，请重新从微信复制');
  }
  if (isUnsafeHost(u.hostname)) {
    throw new Error('课表链接指向本机或内网地址，已拒绝');
  }
  const code = u.searchParams.get('code') ?? '';
  const sign = u.searchParams.get('sign') ?? '';
  const timestamp = u.searchParams.get('timestamp') ?? '';
  if (!code || !sign || !timestamp) {
    throw new Error('链接缺少 code/sign/timestamp，请重新从微信分享复制完整链接');
  }
  return { origin: u.origin, code, sign, timestamp };
}

export type NormalizedCourse = {
  extId: string;
  date: string;
  title: string;
  startMin: number;
  estMin: number;
  note: string;
  teacher?: string;
  place?: string;
};

type MapResult = { ok: true; course: NormalizedCourse } | { ok: false; reason: string };

function hashString(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h << 5) - h + s.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h).toString(36);
}

export function mapItemToCourse(item: Record<string, unknown>, periods: PeriodGroup[]): MapResult {
  const rawDate = String(item.DATE_ ?? '').trim();
  const date = rawDate.includes('T') ? rawDate.split('T')[0] : rawDate.split(' ')[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { ok: false, reason: '课程日期缺失或格式不对' };
  }

  const startLesson = Number(item.START_LESSON_);
  const endLesson = Number(item.END_LESSON_);
  if (!Number.isFinite(startLesson) || !Number.isFinite(endLesson) || startLesson >= 100) {
    return { ok: false, reason: `第 ${startLesson} 节是特殊时段，暂不自动映射` };
  }

  const startGroup = periods.find((p) => startLesson >= p.startLesson && startLesson <= p.endLesson);
  const endGroup = periods.find((p) => endLesson >= p.startLesson && endLesson <= p.endLesson);
  if (!startGroup || !endGroup) {
    return { ok: false, reason: `第 ${startLesson}-${endLesson} 节没有对应作息时间` };
  }

  const startMin = startGroup.startMin;
  const endMin = endGroup.endMin;
  if (endMin <= startMin) {
    return { ok: false, reason: '作息时间结束早于开始，请检查节次时间表' };
  }

  const title = String(item.COURSE_NAME_ ?? '').trim() || '未命名课程';
  const teacher = String(item.TEACHER_NAME_ ?? '').trim();
  const place = String(item.PLACE_NAME_ ?? '').trim();
  const noteParts = [teacher ? `教师：${teacher}` : '', place ? `地点：${place}` : ''].filter(Boolean);

  const rawId = item.SCHE_INFO_ID_ ? String(item.SCHE_INFO_ID_).trim() : '';
  const extId = rawId
    ? `sched_${rawId}`
    : `sched_${date}_${startLesson}_${endLesson}_${hashString(`${title}|${place}`)}`;

  return {
    ok: true,
    course: {
      extId,
      date,
      title,
      startMin,
      estMin: endMin - startMin,
      note: noteParts.join('\n'),
      ...(teacher ? { teacher } : {}),
      ...(place ? { place } : {}),
    },
  };
}

/** HH:MM -> 分钟；非法返回 null。 */
export function parseClockInput(value: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((value ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/** 570 -> "09:30"。 */
export function toClockInput(min: number): string {
  const v = Math.max(0, Math.min(24 * 60, Math.round(min)));
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
}

/**
 * 每天 04:00、16:00 两个同步点。App 没在后台跑时不能保证准点，
 * 但打开/回前台时若发现最近一个同步点还没同步过，就补一次。
 */
export function shouldAutoSync(now: Date, lastSyncIso: string | null | undefined): boolean {
  const slots = [4, 16];
  const candidates: Date[] = [];
  for (const dayOffset of [0, -1]) {
    const d = new Date(now);
    d.setDate(d.getDate() + dayOffset);
    for (const hour of slots) {
      const s = new Date(d);
      s.setHours(hour, 0, 0, 0);
      if (s.getTime() <= now.getTime()) candidates.push(s);
    }
  }
  if (!candidates.length) return false;
  const latestSlot = Math.max(...candidates.map((d) => d.getTime()));
  if (!lastSyncIso) return true;
  const last = new Date(lastSyncIso);
  if (Number.isNaN(last.getTime())) return true;
  return last.getTime() < latestSlot;
}
