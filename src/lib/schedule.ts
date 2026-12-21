/**
 * 学校课表分享链接的网络客户端。
 * 流程来自 LookLog.html / sso.js / curriculum.js 的实测：
 * SendWxStu -> authorize -> token -> CurrentWeek -> Studenttimetable。
 * 不在日志里输出 code/sign/token；链接只由用户粘贴、保存在本机设置。
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import {
  mapItemToCourse,
  parseShareUrl,
  shouldAutoSync,
  type NormalizedCourse,
  type PeriodGroup,
} from './schedule-core';
import { settings, setLastScheduleSync } from './settings.svelte';
import { importScheduleCourses } from './repo.svelte';

export type ScheduleSyncResult = {
  courses: NormalizedCourse[];
  week: number;
  weeks: number[];
  skipped: number;
  errors: string[];
};

type Json = any;
type RawResponse = { status: number; text: string; json: Json };
type RequestOptions = {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: string;
};

const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

async function rawRequest(opts: RequestOptions): Promise<RawResponse> {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (Capacitor.isNativePlatform() && !headers['User-Agent']) {
    headers['User-Agent'] = MOBILE_UA;
  }

  let status = 0;
  let text = '';

  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.request({
      method: opts.method,
      url: opts.url,
      headers,
      data: opts.body,
      responseType: 'text',
      // 原生请求不受 CORS 约束，超时与重定向得自己兜：
      // 不跟重定向 —— 换 token 之后的请求带 Authorization，跟到别的 host 会把令牌送出去。
      connectTimeout: 15_000,
      readTimeout: 25_000,
      disableRedirects: true,
    });
    status = res.status;
    const data = res.data;
    text = typeof data === 'string' ? data : data == null ? '' : JSON.stringify(data);
  } else {
    const res = await fetch(opts.url, {
      method: opts.method,
      headers,
      body: opts.body,
      // 浏览器预览本来就过不了对端 CORS；不跟重定向同理。
      redirect: 'error',
    });
    status = res.status;
    text = await res.text();
  }

  let json: Json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  if (status >= 400) {
    throw new Error(`课表服务器返回 ${status}`);
  }
  return { status, text, json };
}

export async function fetchScheduleCourses(
  input: string,
  periods: PeriodGroup[],
): Promise<ScheduleSyncResult> {
  try {
    const link = parseShareUrl(input);
    const { origin, code, sign, timestamp } = link;
    const referer =
      `${origin}/wx2jedu/jedu/LookLog.html?code=${encodeURIComponent(code)}` +
      `&sign=${encodeURIComponent(sign)}&timestamp=${encodeURIComponent(timestamp)}`;

    const baseHeaders = {
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'X-Requested-With': 'XMLHttpRequest',
      Origin: origin,
      Referer: referer,
    };
    const jsonHeaders = {
      ...baseHeaders,
      'Content-Type': 'application/json; charset=utf-8',
      Accept: 'application/json, text/javascript, */*; q=0.01',
    };
    const formHeaders = {
      ...baseHeaders,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Accept: 'application/json, text/javascript, */*; q=0.01',
    };

    // 1. 微信分享免登校验。
    const sso = await rawRequest({
      method: 'POST',
      url: `${origin}/eicrs/api/WXAPI/SendWxStu`,
      headers: jsonHeaders,
      body: JSON.stringify({ code, sign, timestamp }),
    });
    const ssoOk =
      sso.text.trim() === 'true' ||
      sso.json === true ||
      sso.json?.code === '000' ||
      sso.json?.result === true;
    if (!ssoOk) {
      throw new Error(sso.json?.msg || sso.json?.ErrorMsg || '课表链接校验失败，可能已过期或不完整');
    }

    // 2. authorization_code。
    const redirectUri = `${origin}/APIBM/authorization_code`;
    const authUrl =
      `${origin}/APIBM/authorize?grant_type=authorization_code&response_type=code` +
      `&client_id=${encodeURIComponent(code)}&redirect_uri=${encodeURIComponent(redirectUri)}`;
    const authRes = await rawRequest({
      method: 'GET',
      url: authUrl,
      headers: { ...baseHeaders, Accept: 'text/plain, */*' },
    });
    const authCode = (typeof authRes.json === 'string' ? authRes.json : authRes.text)
      .replace(/^"|"$/g, '')
      .trim();
    if (!authCode) {
      throw new Error('没有换到授权码，请重新从微信打开课表链接后复制完整地址');
    }

    // 3. access_token。
    const tokenForm = new URLSearchParams({
      grant_type: 'authorization_code',
      code: authCode,
      client_id: code,
      redirect_uri: redirectUri,
    }).toString();
    const tokenRes = await rawRequest({
      method: 'POST',
      url: `${origin}/APIBM/token`,
      headers: formHeaders,
      body: tokenForm,
    });
    const access = tokenRes.json?.access_token;
    if (!access) {
      throw new Error('没有换到访问令牌，请稍后重试或更新分享链接');
    }
    const authHeader = `bearer ${access}`;

    // 4. 当前教学周。
    const weekForm = new URLSearchParams({ xnxq: '', kh: '' }).toString();
    const weekRes = await rawRequest({
      method: 'POST',
      url: `${origin}/APIBM/JWGL/CurrentWeek`,
      headers: { ...formHeaders, Authorization: authHeader },
      body: weekForm,
    });
    const d = weekRes.json?.data;
    let week = NaN;
    if (Array.isArray(d) && d[0]) {
      week = Number(d[0].WEEK_ ?? d[0].week ?? d[0].zc);
    } else if (d && typeof d === 'object') {
      week = Number(d.WEEK_ ?? d.week ?? d.zc);
    } else if (weekRes.json?.WEEK_) {
      week = Number(weekRes.json.WEEK_);
    }
    if (!Number.isFinite(week) || week < 1 || week > 30) {
      throw new Error('没拿到当前教学周，课表接口可能已调整');
    }

    // 5. 拉本周和下周，周末/假期打开时也能看到即将到来的课。
    // 同步全部教学周：LookLog 周选择器为 1..25。非本周/未来周失败或无数据不阻断，本周失败才报错。
    const MAX_WEEK = 25;
    const weeks: number[] = [];
    for (let w = 1; w <= MAX_WEEK; w++) weeks.push(w);

    const courses: NormalizedCourse[] = [];
    const errors: string[] = [];
    const fetchedWeeks: number[] = [];
    let skipped = 0;

    for (const w of weeks) {
      const form = new URLSearchParams({ stu_no: code, zs: String(w) }).toString();
      let res: RawResponse;
      try {
        res = await rawRequest({
          method: 'POST',
          url: `${origin}/APIBM/jwgl/Studenttimetable`,
          headers: { ...formHeaders, Authorization: authHeader },
          body: form,
        });
      } catch (e) {
        if (w === week) throw e;
        // 过去/未来周可能无数据或限流：跳过该周，不把每个失败周都堆成错误。
        continue;
      }

      const body = res.json;
      if (body?.code !== '000' || !Array.isArray(body.data)) {
        if (w === week) throw new Error(body?.msg || `第 ${w} 周课表返回异常`);
        // 未来/假期周没有数据或业务返回非 000：静默跳过，避免“暂无数据”刷成失败列表。
        continue;
      }

      fetchedWeeks.push(w);
      for (const item of body.data) {
        const mapped = mapItemToCourse(item as Record<string, unknown>, periods);
        if (mapped.ok) {
          courses.push(mapped.course);
        } else {
          skipped++;
          if (errors.length < 5) errors.push(mapped.reason);
        }
      }
    }

    return { courses, week, weeks: fetchedWeeks, skipped, errors };
  } catch (e) {
    if (!Capacitor.isNativePlatform() && e instanceof TypeError) {
      throw new Error('浏览器预览会被 CORS 拦截；课表同步请在安装后的手机 App 里点“立即同步”');
    }
    throw e;
  }
}

type AutoSyncResult = {
  ran: boolean;
  ok?: boolean;
  added?: number;
  updated?: number;
  skipped?: number;
  error?: string;
};

let autoInflight: Promise<AutoSyncResult> | null = null;

/**
 * 打开/回前台时的机会型自动同步。
 * 真正的 04:00/16:00 后台准点需要原生 AlarmManager/WorkManager；
 * 这里只保证：过了同步点后第一次打开 App 会补一次，且并发/重复调用合并。
 */
export function maybeAutoSyncCourses(): Promise<AutoSyncResult> {
  if (autoInflight) return autoInflight;
  if (!Capacitor.isNativePlatform() || !settings.scheduleUrl) {
    return Promise.resolve({ ran: false });
  }
  if (!shouldAutoSync(new Date(), settings.lastScheduleSync)) {
    return Promise.resolve({ ran: false });
  }

  autoInflight = (async () => {
    try {
      const result = await fetchScheduleCourses(settings.scheduleUrl, settings.periods);
      const imported = await importScheduleCourses(result.courses);
      setLastScheduleSync(new Date().toISOString());
      return {
        ran: true,
        ok: true,
        added: imported.added,
        updated: imported.updated,
        skipped: result.skipped,
      };
    } catch (e) {
      return {
        ran: true,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      };
    } finally {
      autoInflight = null;
    }
  })();

  return autoInflight;
}
