<script lang="ts">
  import Day from './views/Day.svelte';
  import Month from './views/Month.svelte';
  import Stats from './views/Stats.svelte';
  import Settings from './views/Settings.svelte';
  import Icon from './lib/Icon.svelte';
  import { isoOf } from './lib/data';
  import { today, refreshToday } from './lib/today.svelte';
  import { life } from './lib/lifecycle.svelte';
  import { tempAt } from './lib/weather.svelte';
  import { day as store, ensureLoaded, refreshWeather } from './lib/repo.svelte';
  import { reschedule } from './lib/notify';
  import { weather } from './lib/repo.svelte';
  import { loadSettings, settings, FONT_PX } from './lib/settings.svelte';
  import { App as CapApp } from '@capacitor/app';
  import { tick } from 'svelte';

  type View = 'day' | 'month' | 'stats' | 'settings';

  let view = $state<View>('day');

  loadSettings();
  let date = $state(new Date());
  let menuOpen = $state(false);
  // 整个进程只强制定位一次（"每次打开都更新"）。换天/换视图都不再唤醒 GPS。
  let openedLocated = false;

/**
 * 退出当前页的手势：设置页右滑，月历/统计上滑，回到时间轴。
 *
 * 时间轴本身是"家"，不从它退出；浮层（滚轮、表盘）在自己的 .sheet 里，
 * 拖动不能被当成页面手势。
 */
let touchStart: { x: number; y: number } | null = null;

/** 内容还能继续往下滚时，上滑先滚动，不退出。 */
function canScrollOn(node: EventTarget | null): boolean {
  let n = node as HTMLElement | null;
  while (n && n !== document.body) {
    const st = getComputedStyle(n);
    if (/(auto|scroll)/.test(st.overflowY) && n.scrollHeight - n.clientHeight > 8) {
      return n.scrollTop + n.clientHeight < n.scrollHeight - 8;
    }
    n = n.parentElement;
  }
  return false;
}

function paneDown(e: TouchEvent) {
  const target = e.target as HTMLElement | null;
  if (view === 'day' || target?.closest('.sheet')) return;
  touchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
}

function paneUp(e: TouchEvent) {
  const from = touchStart;
  touchStart = null;
  if (!from || view === 'day') return;
  const t = e.changedTouches[0];
  const dx = t.clientX - from.x;
  const dy = t.clientY - from.y;

  // 不能在 touchend 里同步切视图：那一刻要卸载的正是承载这个事件的 pane，
  // Svelte 会把整页清空。放到冒泡结束之后再换。
  const exit = () => {
    window.setTimeout(() => {
      view = 'day';
    }, 0);
  };

  if (view === 'settings') {
    // 设置页：往右滑。
    if (dx > 64 && Math.abs(dx) > Math.abs(dy) * 1.5) exit();
    return;
  }
  // 月历 / 统计：往上滑（月历的左右滑留给换月，别抢）。
  if (dy < -64 && Math.abs(dy) > Math.abs(dx) * 1.5 && !canScrollOn(e.target)) exit();
}

  /**
   * 跨零点：把「今天」翻篇。正看着昨天的话，跟着翻到新的今天 —— 不然整夜挂着
   * 的应用第二天早上还停在昨天，红线也没了。新的一天要重新定位一次，「一天至少
   * 一次」就是这个点。
   */
  function syncToday() {
    const wasToday = iso === today.iso;
    if (!refreshToday()) return;
    if (wasToday) {
      date = new Date();
      void refreshForToday({ fresh: true });
    }
  }

  /** Re-check the position and the day's weather; used on launch and on resume. */
  async function refreshForToday(opts: { fresh?: boolean } = {}) {
    await refreshWeather(today.iso, opts);
  }

  // Theme and type scale live on the root element, so every view inherits them
  // without knowing they exist.
  $effect(() => {
    document.documentElement.dataset.theme = settings.theme;
    document.documentElement.style.fontSize = `${FONT_PX[settings.fontScale]}px`;
  });

  const WEEK = '日一二三四五六';

  /** Fan the four views around the master button, left-down along a quarter arc. */
  const RADIAL = true;
  const RADIUS = 92;
  const ARC = [180, 154, 129, 104].map((deg) => {
    const rad = (deg * Math.PI) / 180;
    return {
      dx: `${(Math.cos(rad) * RADIUS).toFixed(1)}px`,
      dy: `${(Math.sin(rad) * RADIUS).toFixed(1)}px`,
    };
  });

  const places = [
    { id: 'day', label: '今天', icon: 'timeline' },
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
    if (!city) return { city: '', temp: null as number | null };
    const series = store.iso === iso && weather.date === iso ? weather.hourly : [];
    if (!series.length) return { city, temp: null };
    const hour = iso === today.iso ? new Date().getHours() : 12;
    return { city, temp: tempAt(series, hour) };
  });

  const title = $derived(
    view === 'month'
      ? `${date.getFullYear()}年${date.getMonth() + 1}月`
      : view === 'stats'
        ? '本周'
        : view === 'settings'
          ? '设置'
          : dayLabel,
  );

  $effect(() => {
    void ensureLoaded(iso);
  });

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

    void ensureLoaded(iso);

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
    syncToday();
    armMidnight();

    idle(() => {
      if (iso === today.iso) void refreshForToday();
    });

    const onVisible = () => {
      life.active = document.visibilityState === 'visible';
      if (document.visibilityState !== 'visible') return;
      syncToday();
      if (iso === today.iso) void refreshForToday();
    };
    document.addEventListener('visibilitychange', onVisible);

    const listener = Capacitor.isNativePlatform()
      ? CapApp.addListener('appStateChange', ({ isActive }) => {
          life.active = isActive;
          if (!isActive) return;
          syncToday();
          if (iso === today.iso) void refreshForToday();
        })
      : Promise.resolve();

    return () => {
      window.clearTimeout(midnight);
      document.removeEventListener('visibilitychange', onVisible);
      void listener.then((l) => l?.remove());
    };
  });

  // Android back: close the menu, then walk back to the timeline, then leave.
  $effect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const sub = CapApp.addListener('backButton', () => {
      if (menuOpen) {
        menuOpen = false;
        return;
      }
      if (view !== 'day') {
        view = 'day';
        return;
      }
      void CapApp.exitApp();
    });
    return () => void sub.then((l) => l.remove());
  });

  function pick(day: number) {
    date = new Date(date.getFullYear(), date.getMonth(), day);
    view = 'day';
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

  /**
   * 换一天 / 换一个月。
   *
   * 手指横扫之后，新的一天从侧面"盖"上来：旧页原地不动，新页带着一条投影滑入。
   * 这一版用 View Transition 做 —— 浏览器只搬两张快照，不重排、不重绘整页，所以
   * 不掉帧；不支持这个 API 的 WebView 就直接换过去（`startVT` 为空那条路），
   * 不做假的降级动画。
   */
  function shiftWindow(delta: number) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    let target: Date;
    if (view === 'month') {
      target = new Date(date.getFullYear(), date.getMonth() + delta, 1);
    } else {
      const next = new Date(date);
      next.setDate(next.getDate() + delta);
      target = new Date(next.getFullYear(), next.getMonth(), next.getDate());
      // 时间轴只往前走：更早的日子从月历进。
      if (target < today) return;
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

  function go(next: View) {
    view = next;
    menuOpen = false;
  }
</script>

<div class="shell">
  <header>
    <div class="lead">
      <button
        class="title"
        onclick={() => (view = view === 'month' ? 'day' : 'month')}
      >
        {title}
      </button>

      {#if view === 'day' && travel.city}
        <span class="wx">
          <Icon
            name="cloud"
            size={14}
          />
          <span class="city">{travel.city}</span>
          {#if travel.temp !== null}
            <span class="num">{travel.temp}°</span>
          {/if}
        </span>
      {/if}
    </div>

    <div
      class="cluster"
      class:radial={RADIAL}
      class:open={menuOpen}
    >
      {#if RADIAL && menuOpen}
        <button
          class="arc-scrim"
          aria-label="收起"
          onclick={() => (menuOpen = false)}
        ></button>
      {/if}

      <div class="tools">
        {#each places as place, i (place.id)}
          <button
            class="tool"
            class:on={view === place.id}
            style:--dx={ARC[i].dx}
            style:--dy={ARC[i].dy}
            style:--lx={ARC[i].lx}
            style:--ly={ARC[i].ly}
            aria-label={place.label}
            tabindex={menuOpen ? 0 : -1}
            onclick={() => go(place.id)}
          >
            <Icon name={place.icon} />
            <span class="tool-label">{place.label}</span>
          </button>
        {/each}
      </div>

      <button
        class="tool master"
        aria-label={menuOpen ? '收起' : '更多'}
        onclick={() => (menuOpen = !menuOpen)}
      >
        <Icon name={menuOpen ? 'close' : 'more'} />
      </button>
    </div>
  </header>

  <main ontouchstart={paneDown} ontouchend={paneUp}>
    <!-- Keyed on the view so each switch mounts a fresh pane and plays its own
         140ms entrance: the change of page is felt, not snapped. -->
    {#key view}
      <div class="pane">
        {#if view === 'day'}
          <Day
            {iso}
            onShift={shiftWindow}
            onOpenSettings={() => go('settings')}
          />
        {:else if view === 'month'}
          <Month
            {iso}
            year={date.getFullYear()}
            month={date.getMonth()}
            onPick={pick}
            onShift={shiftWindow}
          />
        {:else if view === 'stats'}
          <Stats onPick={pickIso} />
        {:else}
          <Settings />
        {/if}
      </div>
    {/key}
  </main>
</div>

<style>
  .shell {
    display: flex;
    flex-direction: column;
    height: 100dvh;
    max-width: 520px;
    margin: 0 auto;
    overflow: hidden;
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
    padding: calc(max(env(safe-area-inset-top, 0px), 8px) + 4px) 8px 6px var(--pad);
    flex: none;
  }

  .lead {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 1 1 auto;
    min-width: 0;
  }

  .title {
    display: flex;
    align-items: center;
    flex: 0 1 auto;
    min-width: 0;
    max-width: 100%;
    height: 44px;
    font-size: 15px;
    font-weight: 500;
    letter-spacing: -0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .wx {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
    font-size: 13px;
    color: var(--ink-3);
    padding: 8px 4px;
    white-space: nowrap;
  }

  .wx .city {
    font-size: 12px;
    color: var(--ink-3);
  }

  .cluster {
    display: flex;
    align-items: center;
    flex: none;
    margin-left: auto;
  }

  /* The tool row grows out of the master icon, to its left. */
  .tools {
    display: flex;
    max-width: 0;
    overflow: hidden;
    transition: max-width 240ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  /* Radial mode: the four views sit on a quarter arc around the master button,
     so opening reads as one gesture instead of a toolbar appearing. */
  .cluster.radial {
    position: relative;
    z-index: 7;
  }

  .cluster.radial .tools {
    position: absolute;
    z-index: 2;
    right: 0;
    top: 0;
    width: 44px;
    height: 44px;
    max-width: none;
    overflow: visible;
    display: block;
  }

  .cluster.radial .tools .tool {
    position: absolute;
    inset: 0;
    margin: auto;
    width: 44px;
    height: 44px;
    background: var(--card);
    border: 1px solid var(--line);
    box-shadow: 0 6px 18px rgb(0 0 0 / 10%);
    opacity: 0;
    transform: translate(0, 0) scale(0.5);
    transition:
      transform 280ms cubic-bezier(0.22, 1, 0.36, 1),
      opacity 180ms ease,
      box-shadow 180ms ease;
    pointer-events: none;
  }

  .cluster.radial.open .tools .tool {
    opacity: 1;
    transform: translate(var(--dx), var(--dy)) scale(1);
    pointer-events: auto;
  }

  .cluster.radial .tools .tool:nth-child(2) {
    transition-delay: 28ms;
  }

  .cluster.radial .tools .tool:nth-child(3) {
    transition-delay: 56ms;
  }

  .cluster.radial .tools .tool:nth-child(4) {
    transition-delay: 84ms;
  }

  .cluster.radial .tool.master {
    position: relative;
    z-index: 3;
    transition: transform 280ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .cluster.radial.open .tool.master {
    transform: rotate(90deg);
  }

  /* Labels only exist while the fan is open: eight characters of chrome on a
     closed header would be noise. */
  /* Caption lives inside the circle, under the glyph: outside the circle it
     collided with the next button however the fan was curved. */
  .cluster.radial .tools .tool {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0;
  }

  .cluster.radial .tools .tool .tool-label {
    display: block;
    margin-top: -1px;
    font-size: 8.5px;
    line-height: 1;
    letter-spacing: -0.01em;
    color: var(--ink-3);
    white-space: nowrap;
    opacity: 0;
    transition: opacity 140ms ease 60ms;
    pointer-events: none;
  }

  .cluster.radial.open .tools .tool .tool-label {
    opacity: 1;
  }

  .arc-scrim {
    position: fixed;
    inset: 0;
    z-index: 1;
    /* 整屏 backdrop-filter 是 WebView 里最贵的一类合成，菜单打开期间每一帧都要
       重新模糊一次；这里 blur(1px) 的观感差别看不出来，所以换成纯半透明。 */
    background: rgb(250 250 248 / 62%);
  }

  .cluster.open .tools {
    max-width: 176px;
  }

  .tool {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: var(--r-pill);
    color: var(--ink-3);
  }

  .tools .tool {
    width: 44px;
    opacity: 0;
    transform: translateX(14px);
    transition:
      opacity 140ms ease,
      transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .cluster.open .tools .tool {
    opacity: 1;
    transform: none;
  }

  .tools .tool:nth-child(2) {
    transition-delay: 20ms;
  }

  .tools .tool:nth-child(3) {
    transition-delay: 40ms;
  }

  .tools .tool:nth-child(4) {
    transition-delay: 60ms;
  }

  .tool.on {
    color: var(--ink);
  }

  .master {
    color: var(--ink-2);
  }

  main {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }
</style>
