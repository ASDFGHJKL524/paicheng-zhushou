<script lang="ts">
  import Day from './views/Day.svelte';
  import Icon from './lib/Icon.svelte';
  import { isoOf } from './lib/data';
  import { tasksOn, getDay, type TaskRow } from './lib/db';
  import { today, refreshToday } from './lib/today.svelte';
  import { life } from './lib/lifecycle.svelte';
  import { weatherIcon, type WeatherIcon } from './lib/weather-icon';
  import {
    readingAt,
    cachedWeatherFor,
    ensureWeather,
    type DayWeather,
  } from './lib/weather.svelte';
import {
  day as store,
  ensureLoaded,
  adoptWeatherSnapshot,
  refreshWeather,
  refreshRunning,
  running,
  sweepTimers,
  focus,
  requestFocus,
} from './lib/repo.svelte';
  import { elapsedMs, fmtElapsed, overCap } from './lib/timer';
  import { reschedule } from './lib/notify';
  import { weather } from './lib/repo.svelte';
  import { loadSettings, settings, FONT_PX } from './lib/settings.svelte';
  import { ensureHolidayYear, holidayInfo } from './lib/holiday.svelte';
  import { App as CapApp } from '@capacitor/app';
  import { tick, untrack, onMount, type Component } from 'svelte';
  import { syncSystemBars } from './lib/systemBars';

  type View = 'day' | 'month' | 'stats' | 'settings';

  let view = $state<View>('day');
  /**
   * 首屏只带日程页。月历/统计/设置拆成按需小包：首屏少解析约三成 JS/CSS，
   * 启动后在空闲时预取；用户先点也能立刻加载，不改变交互。
   */
  let MonthView = $state<Component<any> | null>(null);
  let StatsView = $state<Component<any> | null>(null);
  let SettingsView = $state<Component<any> | null>(null);
  let monthP: Promise<void> | null = null;
  let statsP: Promise<void> | null = null;
  let settingsP: Promise<void> | null = null;
  function loadMonthView() {
    if (!monthP) monthP = import('./views/Month.svelte').then((m) => { MonthView = m.default as Component<any>; });
    return monthP;
  }
  function loadStatsView() {
    if (!statsP) statsP = import('./views/Stats.svelte').then((m) => { StatsView = m.default as Component<any>; });
    return statsP;
  }
  function loadSettingsView() {
    if (!settingsP) settingsP = import('./views/Settings.svelte').then((m) => { SettingsView = m.default as Component<any>; });
    return settingsP;
  }
  onMount(() => {
    let timer = 0;
    let idleId = 0;
    const preload = () => {
      void loadMonthView();
      void loadStatsView();
      void loadSettingsView();
    };
    const ric = (window as any).requestIdleCallback as
      | ((cb: () => void, opts?: { timeout: number }) => number)
      | undefined;
    if (ric) idleId = ric(preload, { timeout: 1500 });
    else timer = window.setTimeout(preload, 300);
    return () => {
      window.clearTimeout(timer);
      if (idleId) (window as any).cancelIdleCallback?.(idleId);
    };
  });

  loadSettings();
  let date = $state(new Date());
  // 整个进程只强制定位一次（"每次打开都更新"）。换天/换视图都不再唤醒 GPS。
  let openedLocated = false;

// 主页面之间的切换只认底部胶囊 Dock。旧版「设置右滑回日程、月历/统计上滑回日程」
// 的隐藏返回手势已删除；月历左右滑换月、时间轴内横滑换日仍保留，它们是页内导航。

  /**
   * 跨零点：把「今天」翻篇。正看着昨天的话，跟着翻到新的今天 —— 不然整夜挂着
   * 的应用第二天早上还停在昨天，红线也没了。新的一天要重新定位一次，「一天至少
   * 一次」就是这个点。
   */
  function syncToday() {
    const wasToday = untrack(() => iso === today.iso);
    if (!refreshToday()) return;
    if (wasToday) {
      date = new Date();
      void refreshForToday({ fresh: true });
    }
  }

  /** Re-check the position and the day's weather; used on launch and on resume. */
  async function refreshForToday(opts: { fresh?: boolean } = {}) {
    // 课表自动同步不是首屏所需：连同它的解析/签名代码一起放到按需小包里。
    void import('./lib/schedule')
      .then((m) => m.maybeAutoSyncCourses())
      .catch(() => {});
    await refreshWeather(today.iso, opts);
  }

  // Theme and type scale live on the root element, so every view inherits them
  // without knowing they exist.
  $effect(() => {
    document.documentElement.dataset.theme = settings.theme;
    document.documentElement.style.fontSize = `${FONT_PX[settings.fontScale]}px`;
    // 让原生状态栏/刘海与导航栏也使用同一张纸色，并随主题切换图标明暗。
    syncSystemBars(settings.theme === 'dark');
  });

  const WEEK = '日一二三四五六';

  const places = [
    { id: 'day', label: '日程', icon: 'timeline' },
    { id: 'month', label: '月历', icon: 'calendar' },
    { id: 'stats', label: '统计', icon: 'chart' },
    { id: 'settings', label: '设置', icon: 'sliders' },
  ] as const;

  function shift(delta: number) {
    const next = new Date(date);
    next.setDate(next.getDate() + delta);
    date = next;
  }

  const dayLabel = $derived(
    `${date.getMonth() + 1}月${date.getDate()}日 周${WEEK[date.getDay()]}`,
  );
  const iso = $derived(
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
      date.getDate(),
    ).padStart(2, '0')}`,
  );
  // The header reads the same hourly series the gutter does: today shows the
  // current hour, other days show noon. No mock fallback — an empty chip is
  // honest, a made-up 24° is not.
  const travel = $derived.by(() => {
    const city = store.iso === iso ? store.city : '';
    if (!city) return { city: '', temp: null as number | null, icon: null as WeatherIcon | null };
    const series = store.iso === iso && weather.date === iso ? weather.hourly : [];
    // 逐时序列还没就位（冷启动/跨天/回前台竞态）时，温度先用 days 表持久化的当天值兜底，
    // 不要让城市名旁边整块空白；图标仍等 hourly（code 没有持久化），补拉 effect 会尽快取回。
    if (!series.length) return { city, temp: store.temp ?? null, icon: null as WeatherIcon | null };
    const hour = iso === today.iso ? new Date().getHours() : 12;
    // 正点优先：温度和图标必须出自同一条读数，不能一个取最近的、一个取正点的。
    const at = readingAt(series, hour);
    if (!at) return { city, temp: store.temp ?? null, icon: null as WeatherIcon | null };
    return {
      city,
      temp: at.temp ?? null,
      icon: weatherIcon(at.code, at.hour, at.precip ?? 0),
    };
  });

  // 有城市、但当天逐时天气没和当前页对齐时补拉一次。成功后 weather.date/hourly 对齐 iso，
  // 下面的守卫转 false；失败不改 weather，$effect 不会因无信号变化自我重跑，加上
  // ensureWeather 的在途合并与按天缓存，不会重复打网络。正常路径（已对齐）直接返回。
  $effect(() => {
    if (view !== 'day') return;
    if (store.iso !== iso || !store.city) return;
    if (weather.date === iso && weather.hourly.length > 0) return;
    void refreshWeather(iso);
  });

  // 天气预载：当前日天气一对齐，就预热相邻日的天气缓存。未来几天通常已随当天
  // 一次请求写进缓存（这里同步命中，不额外联网）；只有缺了明天的数据才补一次请求，
  // 这样边缘预览被唤出时页头和逐时温度从第一帧就带着，不用等翻过去以后再补。
  $effect(() => {
    if (view !== 'day') return;
    if (store.iso !== iso) return;
    if (weather.date !== iso || !weather.hourly.length) return;
    const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
    const nextIso = isoOf(next);
    if (!cachedWeatherFor(nextIso)) void ensureWeather(nextIso);
  });

  const title = $derived(
    view === 'month'
      ? `${date.getFullYear()}年${date.getMonth() + 1}月`
      : view === 'stats'
        ? '计划统计'
        : view === 'settings'
          ? '设置'
          : dayLabel,
  );
  const dayHoliday = $derived(holidayInfo(iso));

  $effect(() => {
    const which = iso;
    const year = date.getFullYear();
    // ensureLoaded() 同步会读 day 状态；必须放进 untrack，否则这个 effect 会订阅 day，
    // 切日时用旧 iso 再发起一次加载，旧请求回来把新日期覆盖掉（翻页后闪一下/跳回旧页）。
    untrack(() => {
      void ensureLoaded(which);
      void ensureHolidayYear(year);
    });
  });

  /* 底部"有人在计时"的条要跨天存在：它看的是全库在跑的任务，不是当前这一天。 */
  let clock = $state(Date.now());
  $effect(() => {
    void refreshRunning();
  });
  $effect(() => {
    if (!running.rows.length) return;
    if (!life.active) return;
    const id = window.setInterval(() => {
      const nowMs = Date.now();
      clock = nowMs;
      // 全应用只留这一只秒表：底部计时条和日程页块头共用同一个 clock。
      // 到上限就在这一秒截断，不等下一次回前台。
      if (running.rows.some((r) => overCap(r, nowMs))) void sweepTimers();
    }, 1000);
    return () => clearInterval(id);
  });

  /** 点底部条：跳到那件任务所在的那一天，并让它闪一下。 */
  async function jumpToRunning(): Promise<void> {
    const t = running.rows[running.rows.length - 1];
    if (!t) return;
    const [y, m, d] = t.date.split('-').map(Number);
    const target = new Date(y, m - 1, d);
    const same = iso === t.date;
    date = target;
    view = 'day';
    if (!same) await ensureLoaded(t.date);
    await tick();
    requestFocus(t.id);
  }

  // Any change to today's tasks rebuilds the reminder batch. Debounced so a
  // drag that fires several writes only schedules once.
  $effect(() => {
    const list = store.tasks;
    const dayIso = store.iso;
    if (!list.length || dayIso !== iso) return;
    const handle = setTimeout(() => {
      const clock = new Date();
      void reschedule(dayIso, list, clock.getHours() * 60 + clock.getMinutes());
    }, 500);
    return () => clearTimeout(handle);
  });

  // Launch and every return to the foreground re-check where we are, then fix
  // the city and the day's weather. Navigation stays instant: this runs behind
  // the first paint.
  $effect(() => {
    // Nothing on the first screen depends on the weather or on the reminder
    // batch, so both wait for the browser to be idle. Opening the app is a
    // first-paint problem; the network belongs after it.
    const idle = (fn: () => void) => {
      const ric = (window as any).requestIdleCallback as
        | ((cb: () => void, opts?: { timeout: number }) => number)
        | undefined;
      if (ric) ric(fn, { timeout: 1200 });
      else window.setTimeout(fn, 200);
    };

    // 「每次打开都更新一次定位」：只有整个进程的第一次挂载才强制重定位，
    // 之后换天、换视图都不会再唤醒 GPS；同一天再回前台只读缓存。
    if (!openedLocated) {
      openedLocated = true;
      void refreshForToday({ fresh: true });
    }

    // 零点那一刻翻篇：只订一个到午夜的定时器，不是每分钟醒一次。
    let midnight = 0;
    const armMidnight = () => {
      window.clearTimeout(midnight);
      const now = new Date();
      const nextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 200);
      midnight = window.setTimeout(() => {
        syncToday();
        armMidnight();
      }, nextDay.getTime() - now.getTime());
    };
    untrack(() => syncToday());
    armMidnight();

    idle(() => {
      if (untrack(() => iso === today.iso)) void refreshForToday();
    });

    const onVisible = () => {
      life.active = document.visibilityState === 'visible';
      if (document.visibilityState !== 'visible') return;
      syncToday();
      if (untrack(() => iso === today.iso)) void refreshForToday();
    };
    document.addEventListener('visibilitychange', onVisible);

    const listener = Capacitor.isNativePlatform()
      ? CapApp.addListener('appStateChange', ({ isActive }) => {
          life.active = isActive;
          if (!isActive) return;
          syncToday();
          if (untrack(() => iso === today.iso)) void refreshForToday();
        })
      : Promise.resolve();

    return () => {
      window.clearTimeout(midnight);
      document.removeEventListener('visibilitychange', onVisible);
      void listener.then((l) => l?.remove());
    };
  });

  function pick(day: number) {
    date = new Date(date.getFullYear(), date.getMonth(), day);
    view = 'day';
  }

  /** 月历点日期只切换选中日和下方议程，不直接跳进时间轴。 */
  function previewDay(day: number) {
    const next = new Date(date.getFullYear(), date.getMonth(), day);
    if (Number.isNaN(next.getTime())) return;
    date = next;
  }

  /**
   * 统计页点某一天：直接跳到那天的时间轴。
   *
   * 原来统计页里点柱子和行只是换个选中项、把下面那行数字换掉，看起来像"点不动"——
   * 手指点上去要有反应，最直接的反应就是去那天看看。
   */
  function pickIso(isoStr: string) {
    const [y, m, d] = isoStr.split('-').map(Number);
    const next = new Date(y, m - 1, d);
    if (Number.isNaN(next.getTime())) return;
    date = next;
    view = 'day';
  }

  /** 月历议程里点某条任务：切到那一天的时间轴，滚到这条任务并闪一下。 */
  async function openTaskFromMonth(day: number, taskId: string): Promise<void> {
    const target = new Date(date.getFullYear(), date.getMonth(), day);
    const targetIso = isoOf(target);
    date = target;
    view = 'day';
    await ensureLoaded(targetIso);
    await tick();
    requestFocus(taskId);
  }

  /**
   * 换一天 / 换一个月。
   *
   * 手指横扫之后，新的一天从侧面"盖"上来：旧页原地不动，新页带着一条投影滑入。
   * 这一版用 View Transition 做 —— 浏览器只搬两张快照，不重排、不重绘整页，所以
   * 不掉帧；不支持这个 API 的 WebView 就直接换过去（`startVT` 为空那条路），
   * 不做假的降级动画。
   */
  function shiftWindow(delta: number) {
    dropPeek();
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    let target: Date;
    if (view === 'month') {
      const firstOfTargetMonth = new Date(date.getFullYear(), date.getMonth() + delta, 1);
      // 月历左右滑是“整月翻页”，默认落在目标月 1 号；但如果这一翻正好回到真实当前月，
      // 要自动追踪到今天，而不是让议程/选中格停在 1 号——否则从下月滑回本月时会像丢了今天。
      if (
        firstOfTargetMonth.getFullYear() === today.getFullYear() &&
        firstOfTargetMonth.getMonth() === today.getMonth()
      ) {
        target = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      } else {
        target = firstOfTargetMonth;
      }
    } else {
      const next = new Date(date);
      next.setDate(next.getDate() + delta);
      target = new Date(next.getFullYear(), next.getMonth(), next.getDate());
    }

    const nextIso = isoOf(target);
    document.documentElement.dataset.slide = delta > 0 ? 'fwd' : 'back';

    const doc = document as Document & {
      startViewTransition?: (cb: () => Promise<void>) => unknown;
    };
    // 日视图和月历都是"一页纸换一页纸"：月历的网格已经跟着 `date` 走了，
    // 所以两边都能用同一版覆盖动效。
    if (!doc.startViewTransition) {
      date = target;
      if (view !== 'month') void ensureLoaded(nextIso);
      return;
    }

    void doc.startViewTransition(async () => {
      date = target;
      // 快照落地前把目标日的数据取回来，否则新页是一张空白的时间轴。
      if (view !== 'month') await ensureLoaded(nextIso);
      await tick();
    });
  }

  /**
   * 月历下半个议程区横滑：按“天”换，而不是整月换。
   * 直接移动当前选中日；若滑过月末，Month 的 year/month/iso 会一起切到相邻月。
   * 不进日视图、不触发日页 ensureLoaded：月历议程自己按 iso 加载 tasksOn/getDay。
   */
  function shiftMonthDay(delta: number) {
    dropPeek();
    const base = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    base.setDate(base.getDate() + delta);
    date = base;
  }

  /* ---------- 屏幕两侧边缘：第一次点只翻出 1/5 相邻日，第二次点才整页翻过去 ----------
   * 不再挂任何可见按钮/箭头。热区是贴在屏幕最左/最右的透明窄条，停在原地不跟着页面跑。
   * 点右侧：当前页保持不动，下一日像一张新纸从右边“盖”上来 20%（左侧圆角+投影）；
   * 再点右侧，新纸继续盖满剩下 80%，到位并等目标日数据就绪后才换真实日期，最后淡出预览层。
   * 点左侧对称。点页面其它位置则把刚才盖进来的 1/5 退回去。预览阶段不写数据。
   */
  type PeekDir = -1 | 1;
  type PeekMode = 'idle' | 'peek' | 'completing' | 'canceling';
  const PEEK_WAIT_MS = 330;
  // 第一次点完、预览停住后，最多等 1 秒第二下；超时自动退回，不把界面留在预览态。
  const PEEK_AUTO_MS = 1000;
  let peekDir = $state<PeekDir | null>(null);
  let peekMode = $state<PeekMode>('idle');
  let peekTarget = $state<Date | null>(null);
  let peekTasks = $state<TaskRow[]>([]);
  let peekFacts = $state<{ city?: string; temp?: number } | null>(null);
  let peekWx = $state<DayWeather | null>(null);
  let peekNowMin = $state(0);
  // 新页必须先以“在屏幕外”的初始位置挂进 DOM，下一帧再加 peeking 类，滑入才会有过渡；
  // 若挂进来时就已经在 80% 位置，浏览器不会补动画，第一次点会直接跳到 1/5。
  let peekEntered = $state(false);
  // 左翻收尾：先把仍在原地的预览纸提到最上层，再让真实页在它下面瞬时归位，最后才撤预览。
  let peekReveal = $state(false);
  let dayEdgeLocked = $state(true);
  // 翻页落位握手：App 把目标日交给 Day，等 Day 回话说“已测量、已落位、已绘制”，才揭开预览层。
  let daySettleIso = $state('');
  let daySettledIso = $state('');
  let peekTimer = 0;
  let peekAutoTimer = 0;
  let peekSeq = 0;

  const peekLabel = $derived(
    peekTarget
      ? `${peekTarget.getMonth() + 1}月${peekTarget.getDate()}日 周${WEEK[peekTarget.getDay()]}`
      : '',
  );
  const peekTargetIso = $derived(peekTarget ? isoOf(peekTarget) : '');
  const peekHoliday = $derived(peekTarget ? holidayInfo(peekTargetIso) : null);
  const peekTravel = $derived.by(() => {
    const city = peekWx?.city || peekFacts?.city || '';
    if (!city) return { city: '', temp: null as number | null, icon: null as WeatherIcon | null };
    const series = peekWx?.hourly ?? [];
    if (!series.length) {
      return {
        city,
        temp: peekFacts?.temp ?? peekWx?.temp ?? (null as number | null),
        icon: null as WeatherIcon | null,
      };
    }
    const hour = peekTargetIso === today.iso ? new Date().getHours() : 12;
    const at = readingAt(series, hour);
    if (!at) {
      return {
        city,
        temp: peekWx?.temp ?? peekFacts?.temp ?? (null as number | null),
        icon: null as WeatherIcon | null,
      };
    }
    return {
      city,
      temp: at.temp ?? peekFacts?.temp ?? peekWx?.temp ?? (null as number | null),
      icon: weatherIcon(at.code ?? -1, at.hour, at.precip ?? 0),
    };
  });
  const peekWait = () =>
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ? 25
      : PEEK_WAIT_MS;
  const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

  async function waitDaySettled(targetIso: string): Promise<void> {
    const started = performance.now();
    while (daySettledIso !== targetIso && performance.now() - started < 700) {
      await nextPaint();
    }
  }

  function peekDateFor(dir: PeekDir): Date {
    const d = new Date(date);
    d.setDate(d.getDate() + dir);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }

  function loadPeekTasks(isoTarget: string) {
    const seq = ++peekSeq;
    peekTasks = [];
    peekFacts = null;
    // 页头天气先用本地缓存同步画上，再让同源的天气接口补齐；只写本预览状态，不碰全局 day/weather。
    peekWx = cachedWeatherFor(isoTarget);
    void tasksOn(isoTarget)
      .then((rows) => {
        if (seq === peekSeq) peekTasks = rows;
      })
      .catch(() => {
        if (seq === peekSeq) peekTasks = [];
      });
    void getDay(isoTarget)
      .then((facts) => {
        if (seq === peekSeq) peekFacts = facts ?? null;
      })
      .catch(() => {});
    if (!peekWx) {
      void ensureWeather(isoTarget)
        .then((wx) => {
          if (seq === peekSeq && wx) peekWx = wx;
        })
        .catch(() => {});
    }
  }

  function dropPeek() {
    if (peekTimer) {
      window.clearTimeout(peekTimer);
      peekTimer = 0;
    }
    if (peekAutoTimer) {
      window.clearTimeout(peekAutoTimer);
      peekAutoTimer = 0;
    }
    peekSeq++;
    peekDir = null;
    peekTarget = null;
    peekMode = 'idle';
    peekTasks = [];
    peekFacts = null;
    peekWx = null;
    peekEntered = false;
    peekReveal = false;
    daySettleIso = '';
    daySettledIso = '';
  }

  function cancelPeek() {
    if (peekMode !== 'peek') return;
    if (peekTimer) {
      window.clearTimeout(peekTimer);
      peekTimer = 0;
    }
    if (peekAutoTimer) {
      window.clearTimeout(peekAutoTimer);
      peekAutoTimer = 0;
    }
    peekMode = 'canceling';
    const seq = peekSeq;
    peekTimer = window.setTimeout(() => {
      peekTimer = 0;
      if (peekMode === 'canceling' && seq === peekSeq) dropPeek();
    }, peekWait());
  }

  function onScreenPointerDown(e: PointerEvent) {
    if (peekMode !== 'peek') return;
    const t = e.target as Element | null;
    if (t?.closest?.('.edge-tap')) return;
    cancelPeek();
  }

  function completePeek() {
    if (peekMode !== 'peek' || peekDir === null || !peekTarget) return;
    const target = peekTarget;
    const targetIso = isoOf(target);
    if (peekTimer) {
      window.clearTimeout(peekTimer);
      peekTimer = 0;
    }
    if (peekAutoTimer) {
      window.clearTimeout(peekAutoTimer);
      peekAutoTimer = 0;
    }
    const dir = peekDir;
    peekMode = 'completing';
    const ms = peekWait();
    const seq = peekSeq;
    peekTimer = window.setTimeout(() => {
      peekTimer = 0;
      if (seq !== peekSeq || peekMode !== 'completing') return;
      // 翻页到位（右：新纸盖满；左：旧页已滑出右边、上一日铺满）后才加载目标日，
      // 旧页不会在过渡中露出空白。数据与真实页都就绪后再一次揭开预览层。
      void (async () => {
        try {
          await ensureLoaded(targetIso);
        } catch {
          // 即使取数失败也要落位，由目标页自己显示空态，不能把用户卡在预览层。
        }
        if (seq !== peekSeq || peekMode !== 'completing') return;
        // 天气同步：把预览已经拿到的同一份目标日天气/城市事实先装进全局状态，
        // 让背后的真实 Day 与页头从第一帧起就和预览一致；否则真实页会先缺天气、
        // 等 refreshWeather 回来再冒出图标/温度/逐时行，那就是翻页后的闪烁。
        adoptWeatherSnapshot(targetIso, peekWx, peekFacts);
        // 先把目标日交给 Day：它会等数据、块高测量、局部坐标和滚动落位全部稳定并画出两帧，
        // 再回话；这期间预览层仍 100% 盖在上面。不能只等一个 tick 就揭开——真机上慢半拍
        // 就会让旧页的顶部/空内容露出来，看到的就是翻页后“闪一下”。
        daySettledIso = '';
        daySettleIso = targetIso;
        date = target;
        await tick();
        await waitDaySettled(targetIso);
        if (seq !== peekSeq || peekMode !== 'completing') return;
        // 再让出一整帧：此时真实页已经在预览层下面真正绘制好了，撤掉预览层不会再露出白纸。
        await nextPaint();
        if (seq !== peekSeq || peekMode !== 'completing') return;
        let shellEl: HTMLElement | null = null;
        if (dir === -1) {
          // 左翻时旧页此刻在 +100%：先关掉过渡并让它瞬时到 0，在预览层揭开前就已经是最终页；
          // 否则真实页会从屏幕右边再滑回来一次，那就是回弹/闪动。
          shellEl = document.querySelector('.shell') as HTMLElement | null;
          if (shellEl) {
            // 先把已经铺满的上一日预览纸抬到最上层（它此刻就显示在屏幕上），真实页在下面归位，
            // 用户看不到任何一层跳变；归位画好后再撤预览，露出同一张真实页。
            peekReveal = true;
            await tick();
            shellEl.style.transition = 'none';
            shellEl.style.transform = 'translateX(0px)';
          }
          await nextPaint();
          if (seq !== peekSeq || peekMode !== 'completing') {
            if (shellEl) {
              shellEl.style.transition = '';
              shellEl.style.transform = '';
            }
            return;
          }
        }
        // 落位期间若天气/城市事实刚好异步到达，再同步一次并用一帧让真实页跟上，
        // 然后才撤掉预览层——保证揭开那一帧两层天气完全一致。
        adoptWeatherSnapshot(targetIso, peekWx, peekFacts);
        await nextPaint();
        if (seq !== peekSeq || peekMode !== 'completing') {
          if (shellEl) {
            shellEl.style.transition = '';
            shellEl.style.transform = '';
          }
          return;
        }
        dropPeek();
        if (shellEl) {
          // 归位已经在上一帧画好；这里立即撤掉内联 transform（类也已撤销），下一帧只恢复过渡。
          shellEl.style.transform = '';
          requestAnimationFrame(() => {
            shellEl.style.transition = '';
          });
        }
      })();
    }, ms);
  }

  function edgeTap(side: 'left' | 'right') {
    // 编辑/新建草稿期间锁住翻页：热区本来就会收起，这里再兜底，防止残留事件把预览翻出来。
    if (view !== 'day' || dayEdgeLocked || peekMode === 'completing') return;
    const dir: PeekDir = side === 'right' ? 1 : -1;
    if (peekMode === 'peek' && peekDir === dir) {
      completePeek();
      return;
    }
    if (peekMode === 'canceling') dropPeek();
    const switching = peekMode === 'peek' && peekDir !== dir;
    if (!switching) peekMode = 'peek';
    peekEntered = false;
    if (peekAutoTimer) {
      window.clearTimeout(peekAutoTimer);
      peekAutoTimer = 0;
    }
    const target = peekDateFor(dir);
    peekDir = dir;
    peekTarget = target;
    void ensureHolidayYear(target.getFullYear());
    const now = new Date();
    peekNowMin = now.getHours() * 60 + now.getMinutes();
    loadPeekTasks(isoOf(target));
    const enterSeq = peekSeq;
    void tick().then(() => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (enterSeq === peekSeq && peekMode === 'peek' && peekDir === dir) {
            peekEntered = true;
            peekAutoTimer = window.setTimeout(() => {
              peekAutoTimer = 0;
              if (enterSeq === peekSeq && peekMode === 'peek' && peekDir === dir) cancelPeek();
            }, PEEK_AUTO_MS);
          }
        });
      });
    });
  }

  function go(next: View) {
    dropPeek();
    // 「今天」这个按钮就是"回到今天"，不是"留在当前这一天"：原来在别的日期上
    // 点它什么都不发生，红线也就永远看不到。
    if (next === 'month') void loadMonthView();
    else if (next === 'stats') void loadStatsView();
    else if (next === 'settings') void loadSettingsView();
    // 从月历选中某天后点底部「日程」，回到的是选中的那天，不再强制跳回今天。
    // 回今天有页头的「回到今天」按钮，语义各自单一。
    view = next;
  }

</script>

<div
  class="screen"
      class:peeking-right={peekMode === 'peek' && peekEntered && peekDir === 1}
      class:peeking-left={peekMode === 'peek' && peekEntered && peekDir === -1}
      class:completing-right={peekMode === 'completing' && peekDir === 1}
      class:completing-left={peekMode === 'completing' && peekDir === -1}
      class:peek-reveal={peekReveal}
      onpointerdowncapture={onScreenPointerDown}
>
<div
  class="shell"
  style:--bar-lift={running.rows.length ? '42px' : '0px'}
>
  <header>
    <div class="lead">
      {#if view === 'day'}
        <button
          class="title title-btn"
          type="button"
          title="打开月历"
          onclick={() => go('month')}
        >
          {title}
        </button>
      {:else}
        <h1 class="title">{title}</h1>
      {/if}

      {#if view === 'day' && iso !== today.iso}
        <button
          class="today-jump"
          aria-label="回到今天"
          onclick={() => (date = new Date())}
        >
          <span>回到今天</span>
        </button>
      {/if}

      {#if view === 'day' && dayHoliday.badge}
        <span class="hchip {dayHoliday.kind}" title={dayHoliday.name ?? ''}>
          <span class="hbadge">{dayHoliday.badge}</span>
          {#if dayHoliday.name && dayHoliday.kind !== 'rest'}
            <span class="hname">· {dayHoliday.name}</span>
          {/if}
        </span>
      {/if}

      {#if view === 'day' && travel.city}
        <span class="wx">
          {#if travel.icon}
            <span class="wxi">
              <Icon
                name={travel.icon}
                size={15}
              />
            </span>
          {/if}
          <span class="city">{travel.city}</span>
          {#if travel.temp !== null}
            <span class="num">{travel.temp}°</span>
          {/if}
        </span>
      {/if}
    </div>

  </header>

  <main class:bar={running.rows.length > 0}>
    <!-- Keyed on the view so each switch mounts a fresh pane and plays its own
         140ms entrance: the change of page is felt, not snapped. -->
    {#key view}
      <div class="pane">
        {#if view === 'day'}
          <Day
            {iso}
            {clock}
            onShift={shiftWindow}
            onOpenSettings={() => go('settings')}
            onEdgeLock={(locked) => (dayEdgeLocked = locked)}
            settleIso={daySettleIso}
            onSettled={(readyIso) => (daySettledIso = readyIso)}
          />
        {:else if view === 'month'}
          {#if MonthView}
            <MonthView
              {iso}
              year={date.getFullYear()}
              month={date.getMonth()}
              onPick={pick}
              onSelect={previewDay}
              onShift={shiftWindow}
              onShiftDay={shiftMonthDay}
              onOpenTask={openTaskFromMonth}
            />
          {/if}
        {:else if view === 'stats'}
          {#if StatsView}
            <StatsView onPick={pickIso} />
          {/if}
        {:else}
          {#if SettingsView}
            <SettingsView />
          {/if}
        {/if}
      </div>
    {/key}
  </main>

  <!-- 给固定底栏留出原位：底栏本身挪到 .screen 上不随翻页纸移动，否则翻页时会出现两截底栏。 -->
  <div
    class="dock-holder"
    aria-hidden="true"
  ></div>

  <!-- 有人在计时：任何页面都看得见。点一下跳到那件任务所在的那一天。 -->
  {#if running.rows.length}
    {@const active = running.rows[running.rows.length - 1]}
    <button
      class="tbar"
      onclick={jumpToRunning}
      aria-label="跳到正在计时的任务"
    >
      <span class="tb-dot"></span>
      <span class="tb-main">{running.rows.length} 件计时中 · {active.title}</span>
      <span class="tb-time num">{fmtElapsed(elapsedMs(active, clock))}</span>
      {#if running.rows.length > 2}
        <span class="tb-more">+{running.rows.length - 2}</span>
      {/if}
    </button>
  {/if}
</div>

  <!-- 主导航：常驻底部的悬浮纸岛，只负责四个主页面的切换，不混入「新建任务」这类
       页内动作。选中项用浅蓝药丸底 + 蓝墨字，未选中为中性灰。
       它在 .shell 外面：翻页时只有纸页滑动，底栏像真实界面外壳一样留在原地。 -->
  <nav
    class="dock dock-fixed"
    aria-label="主导航"
  >
    <div class="dock-in">
      {#each places as place (place.id)}
        <button
          class="dock-btn"
          class:on={view === place.id}
          aria-label={place.label}
          aria-current={view === place.id ? 'page' : undefined}
          onclick={() => go(place.id)}
        >
          <Icon
            name={place.icon}
            size={19}
          />
          <span class="dock-label">{place.label}</span>
        </button>
      {/each}
    </div>
  </nav>

  {#if peekDir !== null && peekTarget}
    {#key peekDir}
      <div
        class="peek-page"
        class:next={peekDir === 1}
        class:prev={peekDir === -1}
        aria-hidden="true"
      >
        <!-- 预览纸就是目标日的真实页头和真实 Day（只读数据源），在第一次点边缘被唤出时
             就完成渲染、块高测量与落位；第二次点只是把这张已经画好的纸滑到位，再无缝换成背后的真实页。 -->
        <header>
          <div class="lead">
            <h1 class="title">{peekLabel}</h1>
            {#if peekTargetIso !== today.iso}
              <span class="today-jump">
                <span>回到今天</span>
              </span>
            {/if}
            {#if peekHoliday?.badge}
              <span class="hchip {peekHoliday.kind}" title={peekHoliday.name ?? ''}>
                <span class="hbadge">{peekHoliday.badge}</span>
                {#if peekHoliday.name && peekHoliday.kind !== 'rest'}
                  <span class="hname">· {peekHoliday.name}</span>
                {/if}
              </span>
            {/if}
            {#if peekTravel.city}
              <span class="wx">
                {#if peekTravel.icon}
                  <span class="wxi">
                    <Icon
                      name={peekTravel.icon}
                      size={15}
                    />
                  </span>
                {/if}
                <span class="city">{peekTravel.city}</span>
                {#if peekTravel.temp !== null}
                  <span class="num">{peekTravel.temp}°</span>
                {/if}
              </span>
            {/if}
          </div>
        </header>
        <div class="preview-body">
          <Day
            preview
            iso={peekTargetIso}
            {clock}
            onShift={() => {}}
            previewTasks={peekTasks}
            previewWeather={peekWx?.hourly ?? []}
            previewNowMin={peekNowMin}
          />
        </div>
        <!-- 固定底栏仍在舞台最上层，这里只留同高占位，时间轴高度与真实页一致。 -->
        <div
          class="dock-holder"
          aria-hidden="true"
        ></div>
      </div>
    {/key}
  {/if}

  {#if view === 'day' && !dayEdgeLocked}
    <button
      class="edge-tap left"
      type="button"
      aria-label="预览上一天，再点一次翻到上一天"
      onclick={() => edgeTap('left')}
    ></button>
    <button
      class="edge-tap right"
      type="button"
      aria-label="预览下一天，再点一次翻到下一天"
      onclick={() => edgeTap('right')}
    ></button>
  {/if}
</div>

<style>
  .screen {
    position: relative;
    width: 100%;
    height: 100dvh;
    max-width: 520px;
    margin: 0 auto;
    overflow: hidden;
    background: var(--paper);
  }

  .shell {
    position: relative;
    z-index: 2;
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--paper);
    transition:
      transform 320ms cubic-bezier(0.22, 0.8, 0.28, 1);
  }

  .dock-holder {
    flex: none;
    height: calc(78px + env(safe-area-inset-bottom, 0px));
  }

  /* 底栏固定在外层舞台，不属于任何一张会滑动的纸。 */
  .dock-fixed {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 6;
  }

  /* 边缘翻页（底栏始终固定不动）：
     · 点右边：下一日的新纸从右侧盖到旧页上，旧页原地不动；露出的前沿有左侧圆角和投影。
     · 点左边：上一日的纸在下面，旧页像一张卡片向右让开 20%，露出左边的上一日；
       旧页左沿有圆角和投影。这样旧页左上角的日期不会在左侧被竖着切掉半截。
     第一次都只走 20% 并停住；第二次继续走完剩下 80%，到位后换成真实页。 */
  .peek-page {
    position: absolute;
    inset: 0;
    z-index: 3;
    width: 100%;
    height: 100%;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    background: var(--paper);
    pointer-events: auto;
    will-change: transform;
    /* 预览纸只用自己的合成层动：内部样式/布局不向外传播，圆角和投影随状态一步到位，
       动画期间只跑 transform，避免每帧重绘大面积投影/圆角。 */
    contain: layout paint style;
    transition:
      transform 320ms cubic-bezier(0.22, 0.8, 0.28, 1);
  }

  .peek-page.next {
    z-index: 3;
    transform: translateX(100%);
    border-radius: 0 0 0 0;
  }

  .peek-page.prev {
    z-index: 1;
    transform: translateX(-100%);
    border-radius: 0 0 0 0;
  }

  .preview-body {
    position: relative;
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }

  .screen.peeking-right .peek-page.next {
    transform: translateX(80%);
    border-radius: 24px 0 0 24px;
    box-shadow:
      -16px 0 38px -14px rgb(15 23 42 / 36%),
      -2px 0 8px rgb(15 23 42 / 8%);
  }

  .screen.peeking-left .peek-page.prev {
    transform: translateX(-80%);
    border-radius: 0;
    box-shadow: none;
  }

  .screen.peeking-left .shell {
    transform: translateX(20%);
    border-radius: 24px 0 0 24px;
    box-shadow:
      -16px 0 38px -14px rgb(15 23 42 / 36%),
      -2px 0 8px rgb(15 23 42 / 8%);
  }

  /* 只有左翻时真实页（shell）会位移；仅在这两段状态把它提成合成层，撤层后立即释放。 */
  .screen.peeking-left .shell,
  .screen.completing-left .shell {
    will-change: transform;
  }

  .screen.completing-right .peek-page.next {
    transform: translateX(0);
    border-radius: 0;
    box-shadow: 0 0 0 rgb(15 23 42 / 0%);
  }

  .screen.completing-left .peek-page.prev {
    transform: translateX(0);
    border-radius: 0;
    box-shadow: 0 0 0 rgb(15 23 42 / 0%);
  }

  .screen.completing-left .shell {
    transform: translateX(100%);
    border-radius: 0;
    box-shadow: 0 0 0 rgb(15 23 42 / 0%);
  }

  .screen.peek-reveal .peek-page.prev {
    z-index: 5;
  }

  @media (prefers-reduced-motion: reduce) {
    .peek-page,
    .shell {
      transition: none;
    }
  }

  /* 屏幕两侧的透明热区：不画箭头、不画拉手、不跟页面移动。
     草稿输入或编辑面板打开时由 Day 通知收起；水平滑动仍走原来的翻日手势。 */
  .edge-tap {
    position: absolute;
    top: 0;
    bottom: 0;
    z-index: 8;
    width: 22px;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: pointer;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
  }

  .edge-tap.left {
    left: 0;
  }

  .edge-tap.right {
    right: 0;
  }

  .edge-tap:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -3px;
    border-radius: 4px;
  }

  .pane {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    /* 换天时就是这张纸：给它一个名字，View Transition 才能把翻走的那一天和
       盖上来的那一天当成两个快照搬动。纸必须不透明，否则会透出下面那张。 */
    view-transition-name: page;
    background: var(--paper);
    animation: pane-in 150ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  @keyframes pane-in {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .pane {
      animation: none;
    }
  }

  header {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 52px;
    /* Safe area: on a punch-hole phone the status bar owns the top strip, so the
       header starts below it instead of under the camera. */
    padding: calc(max(env(safe-area-inset-top, 0px), 8px) + 4px) 8px 8px var(--pad);
    flex: none;
  }

  .lead {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1 1 auto;
    min-width: 0;
  }

  .title {
    display: flex;
    align-items: center;
    margin: 0;
    /* 日期标题不参与压缩：空间不够时先收角标名称和城市名，日期永远完整。 */
    flex: none;
    min-width: 0;
    max-width: 100%;
    height: 44px;
    font-size: 20px;
    font-weight: 600;
    letter-spacing: -0.02em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  button.title-btn {
    appearance: none;
    background: transparent;
    border: 0;
    padding: 0;
    color: inherit;
    font-family: inherit;
    text-align: left;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    border-radius: 8px;
  }

  button.title-btn:active {
    opacity: 0.68;
  }

  .wx {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    /* 靠右独立成组，和左边的日期/节假日角标留出呼吸；空间不足时才收缩。 */
    flex: 0 1 auto;
    min-width: 0;
    margin-left: auto;
    font-size: var(--t-body);
    color: var(--ink-3);
    padding: 8px 4px;
    white-space: nowrap;
  }

  .today-jump {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 44px;
    padding: 0 2px;
    color: var(--accent-ink);
    font-size: var(--t-micro);
    font-weight: 500;
  }

  .today-jump span {
    display: inline-flex;
    align-items: center;
    height: 24px;
    padding: 0 8px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    white-space: nowrap;
  }

  .wx .wxi {
    flex: none;
    display: inline-flex;
  }

  .wx .city {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--t-sub);
    color: var(--ink-3);
  }

  .wx .num {
    flex: none;
    font-size: var(--t-title);
    font-weight: 600;
    color: var(--ink-2);
  }

  /* ---------- 常驻底部悬浮纸岛导航 ----------
     代替原来藏在右上角「…」里的扇出：视图常驻可见、拇指可及。
     外壳是瓷白卡 + 同族浅蓝药丸底 + 唯一蓝强调色，不另造配色。 */
  .dock {
    flex: none;
    padding: 8px 16px calc(12px + env(safe-area-inset-bottom, 0px));
  }

  .dock-in {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 4px;
    padding: 4px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 28px;
    box-shadow: var(--shadow-card);
  }

  .dock-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    height: 48px;
    border-radius: 20px;
    color: var(--ink-3);
    transition:
      background 160ms ease,
      color 160ms ease,
      transform 120ms ease;
  }

  .dock-btn .dock-label {
    font-size: var(--t-micro);
    line-height: 1;
    font-weight: 500;
    letter-spacing: 0.01em;
  }

  .dock-btn.on {
    background: var(--accent-soft);
    color: var(--accent-ink);
  }

  .dock-btn:active {
    transform: scale(0.96);
  }

  main {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding-bottom: 0;
    transition: padding-bottom 0.18s ease;
  }

  /* 底部有计时条时把内容抬起来，最后一块不会被条压住（安全区已由下面的 Dock 占着）。 */
  main.bar {
    padding-bottom: 52px;
  }

  /* ---------- 跨天计时提示条 ---------- */
  .tbar {
    position: fixed;
    left: 50%;
    bottom: calc(88px + env(safe-area-inset-bottom, 0px));
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 8px;
    height: 28px;
    max-width: calc(100% - 32px);
    padding: 0 14px;
    border-radius: 14px;
    background: var(--card);
    border: 1px solid var(--line);
    box-shadow: 0 4px 14px rgb(20 33 61 / 9%);
    font-size: 12px;
    color: var(--ink-2);
    z-index: 30;
  }

  /* 编辑任务、滚轮/表盘、课表设置等模态打开时，全局计时条和撤销条不要浮在遮罩/弹层上。
     各弹层分属不同视图层叠上下文，单纯抬 z-index 不一定跨得过去；:has 只在弹层真实挂载时生效。 */
  :global(body:has(.scrim) .dock-fixed),
  :global(body:has(.overlay) .dock-fixed),
  :global(body:has(.mask) .dock-fixed),
  :global(body:has(.scrim) .tbar),
  :global(body:has(.overlay) .tbar),
  :global(body:has(.mask) .tbar),
  :global(body:has(.scrim) .undo),
  :global(body:has(.overlay) .undo),
  :global(body:has(.mask) .undo) {
    visibility: hidden;
    pointer-events: none;
  }

  .tb-dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--now);
    /* 计时开始后呼吸三下就停，之后保持常亮：告诉你有计时在跑，不再整夜占动画帧。 */
    animation: tb-breathe 2s ease-in-out 3;
  }

  .tb-main {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .tb-time {
    flex: none;
    color: var(--now);
    font-weight: 500;
  }

  .tb-more {
    flex: none;
    color: var(--ink-3);
  }

  @keyframes tb-breathe {
    50% {
      opacity: 0.35;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .tb-dot {
      animation: none;
    }
  }

  .hchip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: 0 1 auto;
    min-width: 0;
    max-width: 42%;
    overflow: hidden;
    white-space: nowrap;
    font-size: var(--t-micro);
    line-height: 1;
    padding: 4px 8px;
    border-radius: 999px;
    border: 1px solid var(--line);
    color: var(--ink-2);
    background: var(--card);
  }

  .hchip .hbadge {
    flex: none;
  }

  .hchip .hname {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .hchip.holiday {
    background: var(--danger);
    border-color: var(--danger);
    color: var(--on-accent);
  }

  .hchip.work {
    background: var(--ink-2);
    border-color: var(--ink-2);
    color: var(--on-accent);
  }

  .hchip.rest {
    color: var(--ink-3);
    background: transparent;
  }

  /* 深色主题下实底角标的文字色由 --on-accent 自动切到深墨，保证对比度。 */
  :root[data-theme='dark'] .hchip.holiday,
  :root[data-theme='dark'] .hchip.work {
    color: var(--on-accent);
  }
</style>
