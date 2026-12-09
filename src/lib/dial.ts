/**
 * 表盘的角度数学。抽出来是因为这块以前写在组件里、算错过一次还被当成"手感问题"：
 * 分钟圈 12 个数字之间是 30°，代码却按 6° 一格算，结果 12 个刻里有 8 个指过去
 * 选出来的是别的数（指"05"得 25）。纯函数放在这里就能直接测，不用开浏览器。
 *
 * 约定：0° 在正上方，顺时针为正。
 */

/** 指针落在圆上哪个角度。dx 向右为正、dy 向下为正（屏幕坐标）。 */
export const degFromPoint = (dx: number, dy: number): number =>
  ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;

/** 最短角差（-180, 180]，跨 12 点不会当成整圈跳变。 */
export const shortestDelta = (from: number, to: number): number =>
  (((to - from + 540) % 360) - 180);

/**
 * 圈内分钟：一圈 360° 分 12 格，一格 30° = 5 分钟，转满一圈回到 0。
 * 注意不是 6° 一格 —— 那是"一度一分钟"的错觉，会让刻度与手指错位。
 */
export const minuteFromDeg = (deg: number): number => (Math.round(deg / 30) * 5) % 60;

/** 24 小时圈：一格 15° = 1 小时。 */
export const hourFromDeg = (deg: number): number => Math.round(deg / 15) % 24;

/** 分钟差超过这么多，认定是"拖过了 12 点"，小时才加减（防手指抖动反复进出）。 */
export const SEAM_THRESHOLD_MIN = 40;

/**
 * 指针越过 12 点时小时该加还是该减。
 *
 * 顺时针从 55 分滑到 0 分，分钟差是 -55（负得很大）→ 进一小时；
 * 逆时针从 0 分滑到 55 分，差是 +55 → 退一小时。
 * 没有越过接缝（差值在 ±40 分钟内）就不动小时。
 */
export const seamHourDelta = (prevMinute: number, minute: number): number => {
  const d = minute - prevMinute;
  if (d > SEAM_THRESHOLD_MIN) return -1;
  if (-d > SEAM_THRESHOLD_MIN) return 1;
  return 0;
};

export const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));

export const roundTo = (v: number, step: number): number => Math.round(v / step) * step;

/**
 * 盘心那个数可以直接打字。接受：`90`（纯数字=分钟）、`1h30m`、`1小时30分`、
 * `90m`、`1:30`。解析不出来返回 null，调用方保持原值。
 */
export const parseDuration = (raw: string): number | null => {
  const t = raw.trim().toLowerCase().replace(/\s+/g, '');
  if (!t) return null;

  const hm = /^(\d+)(?:h|小时|时)(?:(\d+)(?:m|分|分钟)?)?$/.exec(t);
  if (hm) return +hm[1] * 60 + (hm[2] ? +hm[2] : 0);

  const mins = /^(\d+)(?:m|分|分钟)$/.exec(t);
  if (mins) return +mins[1];

  const clock = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (clock) return +clock[1] * 60 + +clock[2];

  if (/^\d+$/.test(t)) return +t;
  return null;
};
