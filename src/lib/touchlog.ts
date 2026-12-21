/**
 * 触摸诊断：记下最近几次按下命中的元素。
 *
 * 起因是一个只在真机上出现的问题 —— 任务块左半部分点按没反应、按住也拖不动，
 * 而在桌面 Chromium 里逐点探测（`elementFromPoint`）命中的明明就是块本身。
 * 桌面复现不了的触摸问题，只能让手机自己说：按下时到底是谁接住了这一下。
 */
const KEY = 'tk-touch-log';
const MAX = 6;
let ring: TouchHit[] | null = null;
let saveTimer: ReturnType<typeof setTimeout> | 0 = 0;

function loadRing(): TouchHit[] {
  if (ring) return ring;
  try {
    ring = JSON.parse(localStorage.getItem(KEY) ?? '[]') as TouchHit[];
  } catch {
    ring = [];
  }
  return ring;
}

function persistNow() {
  if (!ring) return;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = 0;
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(ring.slice(0, MAX)));
  } catch {
    // 诊断本身不许影响主流程
  }
}

function schedulePersist() {
  if (saveTimer) clearTimeout(saveTimer);
  // 一次横滑/连点会产生一串 pointerdown：合并成一次写，不在每次按下都同步读改写 localStorage。
  saveTimer = setTimeout(persistNow, 500);
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') persistNow();
  });
}

export type TouchHit = { at: number; tag: string; cls: string; x: number; y: number };

const describe = (el: Element | null): { tag: string; cls: string } => {
  if (!el) return { tag: 'null', cls: '' };
  const cls = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean).slice(0, 3).join('.');
  return { tag: el.tagName.toLowerCase(), cls };
};

export function logTouch(e: PointerEvent): void {
  try {
    const { tag, cls } = describe(e.target as Element | null);
    const hit: TouchHit = { at: Date.now(), tag, cls, x: Math.round(e.clientX), y: Math.round(e.clientY) };
    const list = loadRing();
    list.unshift(hit);
    ring = list.slice(0, MAX);
    schedulePersist();
  } catch {
    // 诊断本身不许影响主流程
  }
}

export function readTouchLog(): TouchHit[] {
  const list = loadRing();
  // 诊断页打开时立刻落盘，避免还有 500ms 合并窗口没写到 localStorage。
  if (saveTimer) persistNow();
  return list;
}

export function clearTouchLog(): void {
  ring = [];
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = 0;
  }
  try {
    ring = [];
    localStorage.removeItem(KEY);
  } catch {
    // 忽略
  }
}

export function formatTouchLog(): string {
  const rows = readTouchLog();
  if (!rows.length) return '还没有记录：在时间轴上按一下，再回来看。';
  return rows
    .map((r) => {
      const t = new Date(r.at);
      const hh = String(t.getHours()).padStart(2, '0');
      const mm = String(t.getMinutes()).padStart(2, '0');
      return `${hh}:${mm} (${r.x},${r.y}) ${r.tag}${r.cls ? '.' + r.cls : ''}`;
    })
    .join('\n');
}
