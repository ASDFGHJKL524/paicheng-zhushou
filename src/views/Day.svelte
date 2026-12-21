<script lang="ts">
  import { onDestroy, onMount, tick, untrack, type Component } from 'svelte';
  import { DAY_START_MIN, DAY_END_MIN, fmt } from '../lib/data';
  import { today } from '../lib/today.svelte';
  import { life } from '../lib/lifecycle.svelte';
import { isOutdoor, outdoorOk } from '../lib/weather.svelte';
import { weatherIcon } from '../lib/weather-icon';
  import { settings, setDefaultEst } from '../lib/settings.svelte';
  import { buriedIds as buriedSet } from '../lib/layout';
  import {
    day as store,
    ensureLoaded,
    insertWithReflow,
    moveTaskWithReflow,
    toggleTask,
    weather,
    removeTask,
    restoreTask,
    editTask,
    toggleTimer,
    sweepTimers,
    estimateForTitle,
    focus,
    clearFocus,
  } from '../lib/repo.svelte';
  import { elapsedMs, fmtElapsed, isRunning } from '../lib/timer';
  import type { TaskRow } from '../lib/db';
  import Icon from '../lib/Icon.svelte';
  import { Capacitor } from '@capacitor/core';
  import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { logTouch } from '../lib/touchlog';
  import { readiness } from '../lib/notify';

  /** Fire-and-forget tap feedback; silent in the browser and never throws. */
  function buzz(style: ImpactStyle = ImpactStyle.Light) {
    if (!Capacitor.isNativePlatform()) return;
    void Haptics.impact({ style }).catch(() => {});
  }

  let {
    iso,
    clock,
    onShift,
    onOpenSettings,
    onEdgeLock,
    settleIso,
    onSettled,
    preview = false,
    previewTasks = null,
    previewWeather = null,
    previewNowMin = null,
  }: {
    iso: string;
    /** 全应用共用的一秒拍子（由 App 在有人计时且前台时驱动）。 */
    clock: number;
    onShift: (delta: number) => void;
    onOpenSettings?: () => void;
    /** 草稿输入或编辑面板打开时，通知外层收起两侧的透明边缘热区。 */
    onEdgeLock?: (locked: boolean) => void;
    /** 边缘翻页落位握手：外层换成目标日后告诉本组件，等本页测量/落位/绘制都完成再揭开预览层。 */
    settleIso?: string;
    onSettled?: (iso: string) => void;
    /** 边缘翻页的预览实例：只用传入的本日数据/天气/时刻画真实 Day，不加载全局 store、不写数据、不绑手势。 */
    preview?: boolean;
    previewTasks?: TaskRow[] | null;
    previewWeather?: { hour: number; temp: number; precip: number; code?: number }[] | null;
    previewNowMin?: number | null;
  } = $props();

  const previewWeatherList = $derived(preview ? (previewWeather ?? []) : []);
  const computedTasks = $derived<TaskRow[]>(store.iso === iso ? store.tasks : []);
  const tasks = $derived<TaskRow[]>(preview ? (previewTasks ?? []) : computedTasks);
  const hourWeather = $derived(
    new Map((preview ? previewWeatherList : weather.date === iso ? weather.hourly : []).map((h) => [h.hour, h])),
  );

  const SLOT = 7; // one five-minute slot
  const NEW_EST = 30; // fallback only; settings.defaultEst wins
  const px = (min: number) => (min / 5) * SLOT;

  const isToday = $derived(iso === today.iso);

  /* ---------- 时间轴：真实时刻不变，短块/内容多的块把自己的时段等比例拉长 ----------
   * 基础比例仍是 5 分钟 = 7px。块按内容量出「完整显示所需高度」；若它原本的时段
   * 放不下，就在该任务的 [startMin, startMin+estMin] 区间里均匀增加像素（局部斜率
   * 变大、区间内仍等比例），之后所有刻度/任务/红线按同一张 piecewise-linear 映射
   * 落位。数据库里的 startMin/estMin 一个字节都不动，时刻标签也仍是真实时刻。 */
  type AxisExtra = { id: string; start: number; end: number; extra: number };

  function yWith(extras: AxisExtra[], min: number): number {
    const m = Math.min(DAY_END_MIN, Math.max(DAY_START_MIN, min));
    let y = px(m - DAY_START_MIN);
    for (const e of extras) {
      if (m <= e.start) continue;
      const span = e.end - e.start;
      if (span <= 0) continue;
      y += e.extra * Math.min(1, (m - e.start) / span);
    }
    return y;
  }

  function makeAxisExtras(list: TaskRow[], req: Record<string, number>): AxisExtra[] {
    const items = list
      .filter((t) => t.estMin > 0)
      .map((t) => ({
        id: t.id,
        start: Math.max(DAY_START_MIN, t.startMin),
        end: Math.min(DAY_END_MIN, t.startMin + t.estMin),
      }))
      .filter((i) => i.end > i.start)
      .sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
    const extras: AxisExtra[] = [];
    // 相邻/重叠的块会互相影响到拉伸量：多轮直到所有块都满足自己的需要。
    for (let pass = 0; pass < 12; pass++) {
      let changed = false;
      for (const item of items) {
        const need = (req[item.id] ?? 0) + 2; // +2：与原来 px(estMin)-2 的块间呼吸缝一致
        let rec = extras.find((e) => e.id === item.id);
        const have = yWith(extras, item.end) - yWith(extras, item.start);
        if (have < need - 0.5) {
          if (!rec) {
            rec = { ...item, extra: 0 };
            extras.push(rec);
          }
          rec.extra += need - have;
          changed = true;
        }
      }
      if (!changed) break;
    }
    return extras;
  }

  function makeAxis(extras: AxisExtra[]) {
    const y = (min: number) => yWith(extras, min);
    const minAt = (py: number): number => {
      if (py <= 0) return DAY_START_MIN;
      const total = y(DAY_END_MIN);
      if (py >= total) return DAY_END_MIN;
      let lo = DAY_START_MIN;
      let hi = DAY_END_MIN;
      for (let i = 0; i < 26; i++) {
        const mid = (lo + hi) / 2;
        if (y(mid) < py) lo = mid;
        else hi = mid;
      }
      return (lo + hi) / 2;
    };
    return { y, minAt, total: y(DAY_END_MIN) };
  }

  let reqHeights = $state<Record<string, number>>({});
  let viewportW = $state(typeof window === 'undefined' ? 390 : window.innerWidth);
  let alignedAxisFor = '';
  const axisExtras = $derived.by(() => makeAxisExtras(tasks, reqHeights));
  const timeAxis = $derived.by(() => makeAxis(axisExtras));

  /** 量的是块里的真实内容：标题行（最多两行）、完整备注、计时按钮；块本身多矮不影响。 */
  function measureBlocks() {
    if (!gridEl) return;
    const list = tasks;
    const next: Record<string, number> = {};
    for (const el of gridEl.querySelectorAll<HTMLElement>('.block[data-id]')) {
      const id = el.dataset.id;
      if (!id) continue;
      const cs = getComputedStyle(el);
      const padTop = parseFloat(cs.paddingTop) || 0;
      const padBottom = parseFloat(cs.paddingBottom) || 0;
      const border = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
      const head = el.querySelector<HTMLElement>('.head');
      const note = el.querySelector<HTMLElement>('.note');
      const btn = el.querySelector<HTMLElement>('.tbtn');
      let inner = padTop + padBottom + (head?.offsetHeight ?? 0);
      if (note) inner += 3 + note.scrollHeight; // .note margin-top: 3px
      if (btn) inner = Math.max(inner, 4 + btn.offsetHeight + 4); // top:4px + 26px + bottom:4px
      next[id] = Math.ceil(inner + border);
    }
    reqHeights = next;
    if (pendingRevealId) {
      const id = pendingRevealId;
      requestAnimationFrame(() => revealTask(id));
    } else if (isToday && life.active && list.length && alignedAxisFor !== iso) {
      // 首次量完这一天后，把“红线在视口上三分之一”的落位按真实拉伸后的轴重算一次。
      alignedAxisFor = iso;
      requestAnimationFrame(() => realign());
    }
  }

/**
 * 绘制顺序：已完成的先画、进行中的后画 —— 这就是"已完成垫在下面"的实现方式。
 * 不用 z-index，因为那会给每个块创建层叠上下文，块里的标题就压不到当前时刻那条
 * 红线上了（红线 z-index:2，标题 z-index:3 依赖两者在同一个层叠上下文里）。
 */
const doneTasks = $derived(tasks.filter((t) => t.done));
const liveTasks = $derived(tasks.filter((t) => !t.done));

  /** 已完成块里"一分钟都不露"的那些：只有它们需要右移露出轮廓。 */
  const buriedIds = $derived(buriedSet(tasks));

  let draft = $state<number | null>(null);
  let draftText = $state('');
  let inputEl = $state<HTMLTextAreaElement | null>(null);
  let scroller = $state<HTMLDivElement | null>(null);
  let gridEl = $state<HTMLDivElement | null>(null);

  /**
   * 新建是日程页自己的动作，不再占用底部导航：空日子的引导卡点一下就在当前时刻
   * （其他日子用工作开始）起草一条；有任务时双击空白处，落点就是那一刻。
   * 两种入口走同一个草稿框与同一套手势状态机。
   */
  function openNewTaskDraft() {
    const next = isToday
      ? Math.ceil((now.getHours() * 60 + now.getMinutes()) / 15) * 15
      : settings.workStart;
    draft = Math.max(DAY_START_MIN, Math.min(next, DAY_END_MIN - draftReserveMin()));
    draftText = '';
    focusDraft();
    ensureDraftVisible();
  }

  // The clock is real: the red mark walks down the timeline as the minutes pass.
  let now = $state(new Date());
  /**
   * 红线只跟分钟走，所以一分钟醒一次就够。原来每 10 秒醒一次去"猜"分钟变没变，
   * 屏幕上什么都没发生也要付 6 次唤醒；现在对齐到整分钟，一分钟一次。另外：
   *   · 不是今天的日子没有红线，根本不用走表；
   *   · 不在前台就停表（用的是 `life.active`，同时吃 visibilitychange 和
   *     Capacitor 的 appStateChange —— 熄屏时 WebView 有时会谎报 visible），
   *     回前台立刻补一次，否则红线还停在离开时的那一刻。
   */
  $effect(() => {
    if (preview || !isToday || !life.active) return;

    let timer = 0;

    // 和 `now` 的实际值比，不和闭包里的旧分钟比：回前台、effect 重建时也要能立刻
    // 对齐（否则红线会停在离开那一刻，直到下一个整分钟才追上来）。
    const sync = () => {
      const d = new Date();
      const prev = untrack(() => now);
      const nowMinute = d.getHours() * 60 + d.getMinutes();
      if (nowMinute !== prev.getHours() * 60 + prev.getMinutes()) now = d;
    };
    const later = () => {
      // 差多少等到下一个整分钟，再加 20ms 避免在边界上被舍回上一分钟。
      timer = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 20);
    };
    const tick = () => {
      // 停表的那一刻可能正好有一次已经排上的唤醒：醒来发现不在前台，直接收工，
      // 不再往后排。
      if (!life.active) {
        timer = 0;
        return;
      }
      sync();
      later();
    };

    sync();
    later();
    return () => {
      clearTimeout(timer);
      timer = 0;
    };
  });

  const nowMin = $derived(
    preview && previewNowMin !== null ? previewNowMin : now.getHours() * 60 + now.getMinutes(),
  );
  const nowOnTheHour = $derived(nowMin % 60 === 0);

  /* ---------- 手动计时 ---------- */
  /**
   * 计时的读数每秒走一次；但**长度不由这个定时器累计**（切后台会节流），
   * 只拿它当"刷新一下显示"的拍子，真实长度永远从时间戳现算。
   */
  // 秒表现在只在 App 里走一只：这里直接读传入的 clock，不再自己开第二个 setInterval。

  // 回到前台 / 进这一页：先把过期的计时截断（跑在别的日期上的也算）。
  $effect(() => {
    if (preview || !life.active) return;
    untrack(() => void sweepTimers());
  });

  /** 底部计时条点一下的落点：App 把任务 id 写进 focus，这里负责滚过去并闪一下。 */
  let flashId = $state<string | null>(null);
  let pendingRevealId: string | null = null;

  function revealTask(id: string): void {
    const t = store.tasks.find((x) => x.id === id);
    if (!t || !scroller) return;
    if (reqHeights[id] === undefined) {
      pendingRevealId = id;
      return;
    }
    pendingRevealId = null;
    scroller.scrollTo({
      top: Math.max(0, timeAxis.y(t.startMin) - scroller.clientHeight / 3),
      behavior: 'smooth',
    });
    flashId = t.id;
    window.setTimeout(() => {
      if (flashId === t.id) flashId = null;
    }, 1400);
  }

  // focus 可能在本组件挂载之前就写进去了（跨天跳转），所以用 effect 而不是事件。
  $effect(() => {
    const id = focus.id;
    if (preview || !id || !scroller) return;
    untrack(() => {
      revealTask(id);
      clearFocus();
    });
  });

  $effect(() => {
    if (preview) return;
    const which = iso;
    // 同 App：ensureLoaded 同步会读 day 状态，放进 untrack 防止 effect 跟着 day 重跑旧 iso。
    untrack(() => {
      void ensureLoaded(which);
    });
  });

  /**
   * 提醒坏掉时必须在这里说。
   *
   * 通知这类失败是**静默**的：权限没开、精确闹钟没允许、系统把闹钟清掉 —— 闹钟不响，
   * 而用户唯一的线索就是"怎么没提醒我"。所以只要设备侧报出一个明确的致命项，就在
   * 时间轴顶上挂一条，点一下去设置页看自检。没问题时这条完全不出现。
   */
  let warn = $state<string | null>(null);

  $effect(() => {
    // 跟着"今天这一页"和前台状态重新探一次；别的日子不管提醒的事。
    const active = life.active;
    const today = isToday;
    if (preview || !active || !today) return;
    let cancelled = false;
    /** 只有"确实没排上"才值得挂横幅；启动瞬间的那一下不算。 */
    const settle = async (r: { problem: string | null }) => {
      // 刚进应用时 App 那边可能还在重排（重排要落盘、要问系统），这一瞬间读到的
      // "存了 N 条、系统里 0 条"是中间态。等它落定再判一次，别闪一条假的"提醒坏了"。
      if (!r.problem || !r.problem.includes('系统里一条都没了')) return r.problem;
      await new Promise((res) => setTimeout(res, 1200));
      if (cancelled) return null;
      const again = await readiness();
      return again.problem;
    };
    void readiness().then(async (r) => {
      if (cancelled) return;
      warn = null;
      const problem = await settle(r);
      if (cancelled) return;
      warn = problem;
    });
    return () => {
      cancelled = true;
    };
  });

  const hours = Array.from(
    { length: (DAY_END_MIN - DAY_START_MIN) / 60 + 1 },
    (_, i) => DAY_START_MIN + i * 60,
  );

  /**
   * Put the now-line a third of the way down: on launch and on every return to
   * the foreground the current moment is what you see first, with the two hours
   * behind it still on screen. Other days have no "now", so they start at the
   * first task instead.
   */
  function realign() {
    if (!scroller) return;
    let top: number;
    if (isToday) {
      top = timeAxis.y(nowMin) - scroller.clientHeight / 3;
    } else {
      const first = tasks[0];
      top = first
        ? timeAxis.y(first.startMin) - 24
        : timeAxis.y(Math.max(DAY_START_MIN, 9 * 60));
    }
    scroller.scrollTop = Math.max(0, top);
  }

  /**
   * 回到"今天"就把轴落回此刻（红线在视口上三分之一）。
   *
   * 哥哥的要求：任何方式回到当天的时间轴，都要看得见红线 —— 和退出去再回来
   * 看到的一样。所以这里**先**把 `now` 换成真实时钟，**再**滚动；两帧各量一次
   * 是为了盖住 WebView 首帧 clientHeight 还是 0 的情况（那时算出来的 top 是错的，
   * 会把红线滚出屏幕，正是他看到的"没有红线"）。
   */
  function landOnNow(): void {
    if (!isToday) return;
    now = new Date();
    void tick().then(() => {
      realign();
      requestAnimationFrame(() => realign());
    });
  }

  /**
   * 三个"回到当天"的入口：切到这一页（iso 变了）、跨零点翻篇（today.iso 变了）、
   * 从后台回前台（life.active 变了）。三个都走同一个落位函数，不各写一套。
   */
  $effect(() => {
    const whichDay = iso;
    const todayIso = today.iso;
    const active = life.active;
    if (preview || !active || whichDay !== todayIso) return;
    untrack(() => landOnNow());
  });

  /**
   * 其他日子（月历点进来的过去/未来）没有红线可落位：等这一天真的载入后，
   * 落到第一件事，没排就落到工作开始时刻。旧版只在 landOnNow 里调用 realign，
   * 非今天永远停在 00:00，一打开先看见半屏午夜。
   */
  $effect(() => {
    const whichDay = iso;
    const todayIso = today.iso;
    const loadedIso = store.iso;
    const loading = store.loading;
    const active = life.active;
    if (preview || !active || whichDay === todayIso || loading || loadedIso !== whichDay) return;
    untrack(() => {
      void tick().then(() => {
        realign();
        requestAnimationFrame(() => realign());
      });
    });
  });

  onMount(() => {
    if (preview) {
      // 预览实例是只读的：不加载全局数据、不登记全局触摸/可见性监听、不触发提醒自检；
      // 只跟一次窗口宽度，保证卡片测量和真实页用同一份几何。
      const onResize = () => {
        viewportW = window.innerWidth;
      };
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }
    void ensureLoaded(iso).then(() => {
      if (isToday) landOnNow();
      else {
        realign();
        requestAnimationFrame(() => realign());
      }
    });

    // 任务编辑器是首次点开时才挂载的按需包。空闲时先把它预热好（真实页才做），
    // 第一次点任务/新建直接有面板，不用在点击后才去解析脚本、再等下一拍。
    let editorWarmTimer = 0;
    let editorWarmIdle = 0;
    const ric = (window as any).requestIdleCallback as
      | ((cb: () => void, opts?: { timeout: number }) => number)
      | undefined;
    if (ric) editorWarmIdle = ric(() => void loadEditor(), { timeout: 2200 });
    else editorWarmTimer = window.setTimeout(() => void loadEditor(), 900);

    const onVisible = () => {
      if (document.visibilityState === 'visible') landOnNow();
    };
    document.addEventListener('visibilitychange', onVisible);

    // 触摸诊断挂在 document 的捕获阶段：块上自己的 pointerdown 会 stopPropagation，
    // 挂在容器里就永远记录不到块上的按下 —— 而那正是要查的地方。
    document.addEventListener('pointerdown', logTouch, true);

    // 软键盘弹起/收起、横竖屏切换：重算可见区域；有草稿就把打字机锚点拉回。
    const onViewportChange = () => {
      viewportW = window.innerWidth;
      if (draft !== null) ensureDraftVisible();
    };
    window.addEventListener('resize', onViewportChange);
    window.visualViewport?.addEventListener('resize', onViewportChange);
    window.visualViewport?.addEventListener('scroll', onViewportChange);

    // 换天只读起点和落点，不拦 touchmove：滚动归浏览器，手势归我们。
    const el = scroller;
    el?.addEventListener('touchstart', onSwipeStart, { passive: true });
    el?.addEventListener('touchend', onSwipeEnd, { passive: true });
    el?.addEventListener('touchcancel', onSwipeEnd, { passive: true });

    return () => {
      if (ric) (window as any).cancelIdleCallback?.(editorWarmIdle);
      if (editorWarmTimer) window.clearTimeout(editorWarmTimer);
      document.removeEventListener('visibilitychange', onVisible);
      document.removeEventListener('pointerdown', logTouch, true);
      window.removeEventListener('resize', onViewportChange);
      window.visualViewport?.removeEventListener('resize', onViewportChange);
      window.visualViewport?.removeEventListener('scroll', onViewportChange);
      el?.removeEventListener('touchstart', onSwipeStart);
      el?.removeEventListener('touchend', onSwipeEnd);
      el?.removeEventListener('touchcancel', onSwipeEnd);
    };
  });

  // 任务/备注/字体/屏宽变化后，重新量每个块的内容需要多少高度；量完再算局部拉伸。
  $effect(() => {
    const _list = tasks;
    const _font = settings.fontScale;
    const _w = viewportW;
    const _grid = gridEl;
    if (!_grid) return;
    void tick().then(() => {
      untrack(() => measureBlocks());
    });
  });

  /**
   * 翻页落位握手（只在 settleIso 指定时跑，普通切日/滑动完全不经过）。
   * 换成目标日后，先等真实页的数据、块高度测量、局部放大坐标、滚动落位都稳定，
   * 再经过两帧让这一页真正画出来，最后才通知 App 撤掉预览层。
   * 否则在较慢的 WebView 上，预览层揭开的那一下真实页可能还没滚到目标位置，看上去就是闪一下/跳一下。
   */
  $effect(() => {
    if (preview) return;
    const which = settleIso;
    if (!which || iso !== which) return;
    if (store.loading || store.iso !== which) return;
    untrack(() => {
      void tick()
        .then(() => {
          measureBlocks();
          realign();
          return tick();
        })
        .then(() => {
          requestAnimationFrame(() => {
            realign();
            requestAnimationFrame(() => {
              if (iso === which && store.iso === which && !store.loading) onSettled?.(which);
            });
          });
        });
    });
  });

  // 预览实例的落位：数据和卡片量完后，按与真实页完全相同的规则滚到红线（今天）
  // 或第一件事/九点（其他日子）；它有自己的 scroller，绝不碰背景里的真实页。
  $effect(() => {
    if (!preview) return;
    const _list = tasks;
    const _grid = gridEl;
    if (!_grid) return;
    untrack(() => {
      void tick().then(() => {
        measureBlocks();
        realign();
        requestAnimationFrame(() => realign());
      });
    });
  });

  let touch: { x: number; y: number } | null = null;
  // 触摸横滑的锁要按“整段手势”记住：草稿打开时第一下空白 pointerdown 会按旧语义
  // 取消草稿，导致 pageTurnLocked 在 touchstart 前就变 false；若不记住手势开始时是锁着的，
  // 同一次横滑会先关掉草稿再把页面翻走。
  let gestureTurnLocked = false;

  // 触屏换天已经由下面的 touch 手势负责；指针这一支只给鼠标用（桌面浏览器），
  // 否则一次横滑会被两根线各判一次，直接跳过两天。
  function onDown(e: PointerEvent) {
    if (e.pointerType !== 'mouse' || pageTurnLocked) return;
    touch = { x: e.clientX, y: e.clientY };
  }

  function onUp(e: PointerEvent) {
    if (!touch) return;
    const dx = e.clientX - touch.x;
    const dy = e.clientY - touch.y;
    touch = null;
    if (!pageTurnLocked && Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      onShift(dx < 0 ? 1 : -1);
    }
  }

  /**
   * Double tap on empty space opens the draft.
   *
   * Two taps within 200 ms and within 20 px of each other; a tap that turns
   * into a scroll or a drag never creates anything, and a single tap just
   * dismisses an open draft.
   */
  const DOUBLE_MS = 200;
  const DOUBLE_SLOP = 20;
  let lastTap: { t: number; x: number; y: number } | null = null;
  let pressOrigin: { x: number; y: number } | null = null;

  /**
   * 空白处的时刻按"网格"算，不按点击落在哪个元素算：手势挂在整条时间轴上，
   * 所以 24:00 下面那条余量（以及将来任何 padding）双击也能新建，落点会自动
   * 夹到"还塞得下默认估时"的最后一格。
   */
  function draftAt(clientY: number) {
    const rect = gridEl?.getBoundingClientRect();
    if (!rect) return;
    const rel = Math.max(0, clientY - rect.top);
    const minutes = Math.floor(timeAxis.minAt(rel) / 5) * 5;
    // 草稿定位只按最多 1h 的交互预留，不能用可能被旧估时污染得很大的 defaultEst，
    // 否则深夜双击/长按新建会被“4h 都放得下”的假设夹回 20:00（1440-240=1200），底部像建不了任务。
    draft = Math.max(DAY_START_MIN, Math.min(minutes, DAY_END_MIN - draftReserveMin()));
    draftText = '';
    focusDraft();
    ensureDraftVisible();
  }

  /* ---------- 草稿框可以像任务块一样上下拖（长按起步，和块的手感一致） ---------- */
  let draftDrag = $state<{ y0: number; min0: number } | null>(null);
  let draftHold: { y0: number; min0: number } | null = null;
  let draftArm = 0;

  function clampDraft(min: number): number {
    return Math.max(DAY_START_MIN, Math.min(min, DAY_END_MIN - draftReserveMin()));
  }

  // 草稿/新任务在底部的交互预留封顶 1h：草稿卡固定 32px、按整段 defaultEst 高的 pending
  // 占位块早已 {#if false} 禁用，ensureDraftVisible 还会把靠下草稿滚入视口，无需按整段时长预留。
  // defaultEst≤60（默认 30 等常见值）时与旧行为完全一致；>60（旧自动估时污染/超大默认）封顶，
  // 真实时长不跨 24:00 的边界仍由提交后的 est + repo fit 保证。
  const DRAFT_RESERVE_CAP_MIN = 60;
  function draftReserveMin(): number {
    return Math.min(settings.defaultEst, DRAFT_RESERVE_CAP_MIN);
  }

  function draftPress(e: PointerEvent) {
    const el = e.target as HTMLElement;
    if (el.closest('.ok')) return; // 完成按钮不参与拖动
    e.stopPropagation();
    draftHold = { y0: e.clientY, min0: draft ?? DAY_START_MIN };
    window.addEventListener('pointermove', draftPreMove);
    window.addEventListener('pointerup', draftPressEnd);
    window.addEventListener('pointercancel', draftPressEnd);
    // 长按 240ms 进入拖动；在这之前手指移开 6px 就当普通滚动/选字，不抢。
    draftArm = window.setTimeout(() => {
      if (!draftHold) return;
      draftDrag = { ...draftHold };
      inputEl?.blur();
      void buzz();
      startDraftDrag();
    }, 240);
  }

  function draftPreMove(e: PointerEvent) {
    if (!draftHold || draftDrag) return;
    if (Math.abs(e.clientY - draftHold.y0) > 6) {
      clearTimeout(draftArm);
      draftArm = 0;
    }
  }

  function startDraftDrag() {
    window.removeEventListener('pointermove', draftPreMove);
    window.addEventListener('pointermove', draftMove);
    window.addEventListener('pointerup', draftDrop);
    window.addEventListener('pointercancel', draftDrop);
  }

  function draftPressEnd() {
    clearTimeout(draftArm);
    draftArm = 0;
    draftHold = null;
    window.removeEventListener('pointermove', draftPreMove);
    window.removeEventListener('pointerup', draftPressEnd);
    window.removeEventListener('pointercancel', draftPressEnd);
    if (!draftDrag) {
      window.removeEventListener('pointermove', draftMove);
      window.removeEventListener('pointerup', draftDrop);
      window.removeEventListener('pointercancel', draftDrop);
    }
  }

  function draftMove(e: PointerEvent) {
    if (!draftDrag) return;
    const dy = e.clientY - draftDrag.y0;
    const raw = timeAxis.minAt(timeAxis.y(draftDrag.min0) + dy);
    draft = clampDraft(Math.round(raw / 5) * 5);
  }

  function draftDrop() {
    if (!draftDrag) return;
    draftDrag = null;
    draftHold = null;
    window.removeEventListener('pointermove', draftMove);
    window.removeEventListener('pointerup', draftDrop);
    window.removeEventListener('pointercancel', draftDrop);
    window.removeEventListener('pointermove', draftPreMove);
    window.removeEventListener('pointerup', draftPressEnd);
    window.removeEventListener('pointercancel', draftPressEnd);
    ensureDraftVisible();
  }

  const DRAFT_MAX_H = 96;

  /** 草稿多行时随内容长高（上限 96px），不把第二行藏在 36px 的壳里。 */
  function growDraftInput() {
    const el = inputEl;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, DRAFT_MAX_H)}px`;
    el.style.overflowY = el.scrollHeight > DRAFT_MAX_H ? 'auto' : 'hidden';
  }

  /**
   * 打字机滚动：正在输入/新建的任务草稿始终留在可视区上三分之一附近。
   *
   * 不再只判断“在不在屏幕里”——那样键盘一弹、底边被挡，刚新建的块仍可能只剩
   * 半截。这里按 visualViewport（真机软键盘缩小的是它）取真实可见段：草稿一旦
   * 掉出舒适带（上 20%～下 62%），就把它的顶边滚回约 32% 处；输入、键盘弹起/
   * 收起、旋转屏幕、拖动草稿落位，都走这一只锚。
   */
  function ensureDraftVisible() {
    requestAnimationFrame(() => {
      if (!scroller || draft === null || draftDrag) return;
      const rect = scroller.getBoundingClientRect();
      const vv = window.visualViewport;
      const viewTop = vv ? vv.offsetTop : 0;
      const viewBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      const visTop = Math.max(0, viewTop - rect.top);
      const visBottom = Math.min(scroller.clientHeight, viewBottom - rect.top);
      const visH = visBottom - visTop;
      if (visH < 80) return;
      const draftEl = scroller.querySelector<HTMLElement>('.draft');
      const draftH = draftEl?.offsetHeight ?? 38;
      const blockTop = timeAxis.y(draft);
      const onScreenTop = blockTop - scroller.scrollTop;
      const comfortTop = visTop + visH * 0.2;
      const comfortBottom = visTop + visH * 0.62;
      const comfort = onScreenTop >= comfortTop && onScreenTop + draftH <= comfortBottom;
      if (comfort) return;
      const targetTop = visTop + Math.max(64, Math.min(visH * 0.32, 220));
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const to = Math.min(maxScroll, Math.max(0, blockTop - targetTop));
      if (Math.abs(to - scroller.scrollTop) < 1) return;
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      scroller.scrollTo({ top: to, behavior: reduce ? 'auto' : 'smooth' });
    });
  }

  /**
   * 触摸设备上，双击的第二下会补发一个 mousedown/click；它可能落在刚出现的
   * 草稿框上，把 `focus()` 的焦点抢走 —— 键盘不弹，看起来就是"点了没反应"。
   * 所以 tick 之后补一次，再晚一点兜一次底。
   */
  function focusDraft() {
    void tick().then(() => {
      inputEl?.focus();
      growDraftInput();
      ensureDraftVisible();
    });
    window.setTimeout(() => {
      if (draft !== null && document.activeElement !== inputEl) inputEl?.focus();
      if (draft !== null) {
        growDraftInput();
        ensureDraftVisible();
      }
    }, 120);
  }

  function blankDown(e: PointerEvent) {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('.draft, .block')) return;
    // A tap on empty space while the draft is open means never mind.
    if (draft !== null) {
      gestureTurnLocked = true;
      cancel();
      lastTap = null;
      return;
    }
    pressOrigin = { x: e.clientX, y: e.clientY };
    const now = performance.now();

    if (lastTap && now - lastTap.t <= DOUBLE_MS && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) <= DOUBLE_SLOP) {
      lastTap = null;
      void buzz();
      draftAt(e.clientY);
      return;
    }
    lastTap = { t: now, x: e.clientX, y: e.clientY };
  }

  function blankMove(e: PointerEvent) {
    if (!pressOrigin) return;
    if (Math.abs(e.clientX - pressOrigin.x) > 8 || Math.abs(e.clientY - pressOrigin.y) > 8) {
      // Scrolling is not tapping: forget the first tap of a would-be double tap.
      lastTap = null;
      pressOrigin = null;
    }
  }

  function blankUp() {
    pressOrigin = null;
    gestureTurnLocked = false;
  }

  /* ---------- 换一天：左右滑动 ---------- */
  /**
   * 一天的轴在 24:00 结束，屏幕边缘之外不再有"再往上拖就翻页"的手势：
   * 纵向永远是滚动。换天只走横向，一次一天，动画是"新的一天从侧面盖上来"
   * （App.svelte 里的 View Transition，浏览器不支持就瞬时切换）。
   */
  const TURN_X_PX = 64;

  let swipe: { x: number; y: number; locked: boolean } | null = null;

  function onSwipeStart(e: TouchEvent) {
    if (e.touches.length !== 1) return;
    // 任务块不在这里认领：块上的横滑由 blockMove/blockUp 自己判（快滑翻页、
    // 长按后滑删除），两条线都走会一次手势换两天。草稿框是一行正在输入的内容，
    // 横滑也不该翻页。
    const target = e.target as HTMLElement | null;
    if (target?.closest('.block, .draft')) return;
    const t = e.touches[0];
    swipe = { x: t.clientX, y: t.clientY, locked: pageTurnLocked || gestureTurnLocked };
  }

  function onSwipeEnd(e: TouchEvent) {
    const s = swipe;
    swipe = null;
    gestureTurnLocked = false;
    if (!s || s.locked || pageTurnLocked) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;

    // 横向要明显压过纵向才算横滑，斜着拖不会误伤滚动。
    if (Math.abs(dx) >= TURN_X_PX && Math.abs(dx) > Math.abs(dy) * 1.2) {
      buzz();
      onShift(dx < 0 ? 1 : -1);
    }
  }

  async function commit() {
    const lines = draftText.split('\n');
    const title = (lines[0] ?? '').trim();
    const note = lines
      .slice(1)
      .join('\n')
      .trim();
    const start = draft;
    draft = null;
    if (!title || start === null) return;

    // Outdoor work waits for a dry, mild hour inside the day. The task still
    // belongs to today; only its slot moves.
    let slot = start;
    if (isOutdoor(title)) {
      const good = weather.hourly
        .filter((h) => h.hour * 60 >= start && h.hour <= 21)
        .find((h) => outdoorOk(h));
      if (good) slot = Math.max(start, good.hour * 60);
    }

    // 估时按标题归类算（词表 / 历史近邻 / 默认值三选一），前端不显示分档与来源。
    const est = await estimateForTitle(title);
    const row = await insertWithReflow(iso, title, slot, est.minutes, note || undefined, est);
    // 先落库，再把详情（估时 / 开始时间 / 备注）直接打开 —— 建完不用再找那块点一下。
    editingId = row.id;
  }

  function cancel() {
    draft = null;
  }

  // Undo for completion only: a tap that marks a task done offers a short
  // window to take it back. Tracking never touches this.
  let undo = $state<{ id: string; title: string } | null>(null);
  let undoTimer: number | undefined;

  function toggle(id: string) {
    const t = store.tasks.find((x) => x.id === id);
    void toggleTask(id);
    if (!t || t.done) return;
    undo = { id, title: t.title };
    clearTimeout(undoTimer);
    undoTimer = window.setTimeout(() => (undo = null), 4500);
  }

  function takeBack() {
    if (!undo) return;
    const { id } = undo;
    undo = null;
    clearTimeout(undoTimer);
    void toggleTask(id);
  }

  // Dragging a block moves it in transform only (no layout), then one write on
  // release snaps it to a five-minute slot and pushes whatever it lands on.
  let dragId = $state<string | null>(null);
  let dragDy = $state(0);
  let dragState: { id: string; y: number; top: number; x: number; active: boolean } | null = null;

  /**
   * 横向手势 = "松手会发生什么"，只有三种意图，**在松手那一刻提交一次**。
   *
   * 为什么改成这样：原来（1.0.0.2 之前）滑过 60px 就在 `pointermove` 里立刻
   * `toggleTask()`，松手时 `blockUp` 又判一次 `armDone && dx > 60` 再 toggle 一次 ——
   * 两次正好抵消，于是"看到完成效果了，最后却没完成"；而中途手指抖回 60px 以内会把
   * `armDone` 清掉，下次再滑又重新 toggle 一遍，变成**奇数/偶数不定**。
   *
   * 现在：`pointermove` 只更新意图与跟手位移，一个字节的数据都不改；
   * `blockUp` 按最终意图提交一次。视觉和结论是同一份状态，不可能对不上。
   */
  type SwipeIntent = 'none' | 'done' | 'delete';
  let intent = $state<SwipeIntent>('none');
  /** 跟手位移：块跟着手指横着走，看得见"我现在滑到哪了"。 */
  let swipeDx = $state(0);
  /** 正在横滑的那一块（纵向拖动不算）。 */
  let swipeId = $state<string | null>(null);
  /** 这一下已经定轴：'x' 横向 / 'y' 纵向。定了就不再改主意。 */
  let axis: 'x' | 'y' | null = null;

  /** 先动这么多才定轴；斜着划也不会两边摇摆。 */
  const AXIS_LOCK = 10;
  /**
   * 右滑过这里 = 完成；左滑过这里 = 删除。
   *
   * 2026-12-11 从 72 降到 32：哥哥要「轻滑就触发」。72px 得刻意拖一小段，
   * 手机上一蹭根本到不了；32 大约是一根手指宽，轻带一下就过线。
   */
  const SWIPE_ON = 32;
  /** 已经武装后退回到这里以内才取消 —— 迟滞，防止手指轻微回弹导致提示闪烁。 */
  const SWIPE_OFF = 18;
  /** 视觉位移上限：再多也不跟着走了，免得块飞出屏幕。 */
  const SWIPE_MAX = 120;

  const clampSwipe = (dx: number) => Math.max(-SWIPE_MAX, Math.min(SWIPE_MAX, dx));

  /** 带迟滞的意图判定：跨过 72 才算，退到 44 以内才取消。 */
  function nextIntent(prev: SwipeIntent, dx: number): SwipeIntent {
    if (dx > 0) {
      const armed = prev === 'done';
      return dx >= (armed ? SWIPE_OFF : SWIPE_ON) ? 'done' : 'none';
    }
    if (dx < 0) {
      const armed = prev === 'delete';
      return -dx >= (armed ? SWIPE_OFF : SWIPE_ON) ? 'delete' : 'none';
    }
    return 'none';
  }

  /** 正在横滑的这块要跟手走多远：武装后钉在阈值处，手感上有"卡住"的确认感。 */
  const swipeOffset = (id: string) => (swipeId === id ? swipeDx : 0);
  /**
   * 右滑提示要说出**真实结果**：对手里这块已经完成的，松手是"取消完成"而不是"完成"。
   * 原来固定写"松手完成"，已完成的任务右滑时提示和结果正好相反（实测踩到）。
   */
  const swipedDone = $derived(
    swipeId ? (tasks.find((t) => t.id === swipeId)?.done ?? false) : false,
  );
  /** Block currently held down, for the press-in scale. */
  let pressedId = $state<string | null>(null);
  /** After a drop the block lands on its new slot through this 130ms coach,
      without animating 	op (which would relayout every frame). */
  let snap = $state<{ id: string; dy: number } | null>(null);
  /** The task whose editor sheet is open. */
  let editingId = $state<string | null>(null);
  const editingTask = $derived(tasks.find((t) => t.id === editingId) ?? null);
  // 编辑/新建草稿打开期间锁住换天：边缘热区、空白处/任务上的横滑、鼠标拖动都不能翻页。
  // 任务编辑里的「完成/删除」横滑是任务自身操作，不受这把锁影响。
  const pageTurnLocked = $derived(draft !== null || editingId !== null);
  $effect(() => {
    onEdgeLock?.(pageTurnLocked);
  });
  onDestroy(() => onEdgeLock?.(false));
  /**
   * 编辑面板连同滚轮、时长表盘只在点开任务时才需要，拆成按需包：
   * 首屏不必为 rarely-used 的表盘付出解析和内存成本；第一次点开时本地加载。
   */
  let TaskEditorView = $state<Component<any> | null>(null);
  let editorP: Promise<void> | null = null;
  function loadEditor() {
    if (!editorP) editorP = import('../lib/TaskEditor.svelte').then((m) => { TaskEditorView = m.default as Component<any>; });
    return editorP;
  }
  $effect(() => {
    if (editingTask) void loadEditor();
  });

  /**
   * Where the now line is actually drawn.
   *
   * Blocks span the full width, so dodging a title horizontally would leave no
   * line at all. Instead the line steps below the title of whichever block it
   * would cross: it stays continuous and never strikes a glyph.
   */
  const titleBand = 26;
  /**
   * 试过把红线/灰条改成 transform 定位（每分钟只改合成层、不动布局），
   * 当时测到滚动 p95 从 5.7 抬到 10.9、>33ms 帧从 0 变 1，就回退了。
   * **但复测基线快照得到同样的劣化**（p95 11.1、over33 1），说明那是机器负载噪声，
   * 不是 transform 造成的 —— 这套方案既没被证伪，也没测出收益。
   * 保持原来的 top/height：少三个合成层，代码也更简单。
   */
  /** 现在这一刻是否正落在某个任务块里：是的话时间标签要挪进刻度列，别压着块。 */
  const nowCovered = $derived(
    tasks.some((t) => nowMin >= t.startMin && nowMin < t.startMin + t.estMin),
  );

  const nowLineY = $derived.by(() => {
    const base = timeAxis.y(nowMin);
    const under = tasks.find(
      (t) => nowMin >= t.startMin && nowMin < t.startMin + t.estMin,
    );
    if (!under) return base;
    const blockTop = timeAxis.y(under.startMin);
    return Math.max(base, blockTop + titleBand);
  });
  /**
   * 红线压着任务时，红色时刻标签搬到左侧刻度列（.now-time.gutter）。
   * 如果它正落在某个整点文字/天气行上，那一列就会和灰色刻度叠字（例如 15:00 与 15:01）。
   * 这里按两者的实际视觉高度判断冲突，只隐藏被红标挡住的那一项，其余刻度照常显示。
   */
  const nowLabelInGutter = $derived(isToday && !nowOnTheHour && nowCovered && draft === null);
  function hourLabelCollides(h: number): boolean {
    if (!nowLabelInGutter) return false;
    const y = timeAxis.y(h);
    // 红标视觉范围约 [nowLineY-15, nowLineY-1]；整点文字约 [y-8, y+8]，各留 2px 呼吸。
    return y + 8 > nowLineY - 17 && y - 8 < nowLineY + 1;
  }
  function hourWeatherCollides(h: number): boolean {
    if (!nowLabelInGutter) return false;
    const y = timeAxis.y(h);
    // 天气行（图标 13px）在整点文字下方，约 [y+7, y+22]；与红标重叠就只藏这一行天气。
    return y + 23 > nowLineY - 16 && y + 7 < nowLineY;
  }
  /** The task just deleted, kept for the undo toast. */
  let deleted = $state<TaskRow | null>(null);

  /** 按住 200ms 才算"抓起来"：这段时间里的滑动归时间轴，不算拖任务。 */
  const ARM_MS = 200;
  let dragArmed = false;
  let armTimer: number | undefined;

  /**
   * 横向手势的语义，在**第一次横向移动时**就锁死：
   *   'turn' = 快滑翻页（当时还没按够 ARM_MS）
   *   'act'  = 按够了才滑，走完成/删除
   *   null   = 还没定轴
   *
   * 不能只看松手时的 `dragArmed`：那个计时器从按下就开始走，滑动期间也在跑，
   * 于是任何滑得慢一点（>200ms）的手势都会在途中被"武装"，最后判成删除 ——
   * 用户感受就是"想翻页结果删了任务"。所以要锁在你**开始横滑那一刻**的状态。
   */
  type SwipeMode = 'turn' | 'act' | null;
  let swipeMode = $state<SwipeMode>(null);

  function blockDown(e: PointerEvent, t: TaskRow) {
    if (e.button !== 0) return;
    // A press is a tap, a horizontal swipe, or — only after ARM_MS — a drag.
    // Anything faster than that is a mis-touch on a list you scroll every day.
    pressedId = t.id;
    dragState = { id: t.id, y: e.clientY, top: timeAxis.y(t.startMin), x: e.clientX, active: false };
    intent = 'none';
    swipeDx = 0;
    swipeId = null;
    axis = null;
    swipeMode = null;
    dragId = null;
    dragDy = 0;
    dragArmed = false;
    clearTimeout(armTimer);
    armTimer = window.setTimeout(() => {
      if (!dragState) return;
      dragArmed = true;
      // 已经在横滑了就别响：那一下会让人以为"动作变成删除了"。
      if (axis !== 'x') buzz(ImpactStyle.Light); // 轻轻一下：现在可以拖/滑出动作了
    }, ARM_MS);

    // 监听器必须比 setPointerCapture 先挂上：capture 在移动端 WebView 上可能抛
    // （pointerId 失效、元素刚被替换等）。一旦它先抛，后面的 addEventListener
    // 就全不执行 —— 表现正是"按下去有反馈，然后点不动也拖不动"。
    window.addEventListener('pointermove', blockMove);
    window.addEventListener('pointerup', blockUp, { once: true });
    window.addEventListener('pointercancel', blockCancel, { once: true });

    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // 拿不到指针捕获也能靠 window 上的监听继续，不影响手势本身
    }
  }

  /**
   * 拖块时的边缘自动滚页。
   *
   * 手指进入屏幕上下 80px 就开始滚，越贴边越快（最贴边约 6px/帧）；滚了多少，
   * 就把拖拽的参考点同步挪多少，块才会一直待在手指底下，松手落点也才准。
   */
  const EDGE = 80;
  const MAX_STEP = 6;
  let autoScrollSpeed = 0;
  let autoScrollFrame: number | undefined;

  function autoScrollTick() {
    const sc = scroller;
    if (!sc || !dragState?.active || autoScrollSpeed === 0) {
      autoScrollFrame = undefined;
      return;
    }
    const before = sc.scrollTop;
    sc.scrollTop = before + autoScrollSpeed;
    const moved = sc.scrollTop - before;
    if (moved !== 0) {
      dragState.y -= moved;
      dragDy += moved;
    }
    autoScrollFrame = requestAnimationFrame(autoScrollTick);
  }

  function updateAutoScroll(clientY: number) {
    const h = window.innerHeight;
    let speed = 0;
    if (clientY < EDGE) speed = -MAX_STEP * (1 - clientY / EDGE);
    else if (clientY > h - EDGE) speed = MAX_STEP * (1 - (h - clientY) / EDGE);
    speed = speed === 0 ? 0 : Math.sign(speed) * Math.max(1, Math.abs(speed));
    autoScrollSpeed = Math.round(speed);
    if (autoScrollSpeed !== 0 && autoScrollFrame === undefined) {
      autoScrollFrame = requestAnimationFrame(autoScrollTick);
    }
  }

  function stopAutoScroll() {
    autoScrollSpeed = 0;
  }

  /**
   * 在任务块上起手的滑动 = 滚时间轴。
   *
   * 块的 `touch-action` 是 none（要不拖拽做不到跟手），所以从块上起手时原生滚动
   * 不会发生。以前这种情况就"按下去有反馈、然后什么都不发生"；现在手动接管：
   * 手指往上，内容往上走，松手带一点惯性。
   */
  let panning = false;
  let panY = 0;
  let panVel = 0; // px/ms，带符号
  let panLastT = 0;
  let panFrame: number | undefined;

  function stopPanInertia() {
    if (panFrame !== undefined) cancelAnimationFrame(panFrame);
    panFrame = undefined;
  }

  function panStart(clientY: number) {
    panning = true;
    panY = clientY;
    panVel = 0;
    panLastT = performance.now();
    stopPanInertia();
  }

  function panMove(clientY: number) {
    if (!panning || !scroller) return;
    const now = performance.now();
    const delta = panY - clientY; // 手指往上（clientY 变小）→ 内容往下滚
    scroller.scrollTop += delta;
    const dt = Math.max(1, now - panLastT);
    panVel = delta / dt;
    panY = clientY;
    panLastT = now;
  }

  function panEnd() {
    if (!panning) return;
    panning = false;
    let v = panVel * 16; // 换算成每帧位移
    if (Math.abs(v) < 1) return;
    const step = () => {
      if (!scroller) {
        panFrame = undefined;
        return;
      }
      v *= 0.95;
      if (Math.abs(v) < 0.5) {
        panFrame = undefined;
        return;
      }
      scroller.scrollTop += v;
      panFrame = requestAnimationFrame(step);
    };
    panFrame = requestAnimationFrame(step);
  }

  function blockMove(e: PointerEvent) {
    if (!dragState) return;
    const dy = e.clientY - dragState.y;
    const dx = e.clientX - dragState.x;

    // 先定轴：一旦定了，这一下就不再改主意。斜着划不会在"完成/滚页"之间来回跳。
    if (axis === null) {
      if (Math.abs(dx) > AXIS_LOCK && Math.abs(dx) > Math.abs(dy) * 1.2) axis = 'x';
      else if (Math.abs(dy) > AXIS_LOCK) axis = 'y';
      if (axis === 'x') {
        // 块上的横滑**一律算操作**（完成/删除），不再要求先按住 200ms。
        // 哥哥 2026-12-11：「轻滑就触发」—— 原来没按够 ARM_MS 就退化成翻页，
        // 想删一块得先按住再滑，手感是反的。
        // 翻页仍然保留：从时间轴空白处横滑（handlePane* 那一路）照样能换天。
        swipeMode = 'act';
        clearTimeout(armTimer);
        dragState.active = false;
        if (panning) {
          panning = false;
          stopPanInertia();
        }
        swipeId = dragState.id;
      }
    }

    if (axis === 'x') {
      // 只更新意图与跟手位移。**这里一个字节的数据都不改** —— 提交只有 blockUp 一处。
      // 翻页模式（swipeMode === 'turn'）不算完成/删除意图，也不播"武装"震动。
      const prev = intent;
      const next = swipeMode === 'act' ? nextIntent(prev, dx) : 'none';
      if (next !== prev) {
        intent = next;
        if (next !== 'none') buzz(ImpactStyle.Medium);
      }
      swipeDx = clampSwipe(dx);
      return;
    }

    // 纵向：拖到屏幕上下边缘时自动滚页（手不动，页面继续走，块跟着手指）。
    if (dragState.active) updateAutoScroll(e.clientY);

    // 还没按住 200ms：这一下不是"抓块"，而是"在时间轴上滑动" —— 让页面跟着
    // 手指滚，而不是按下去有反馈却什么都不发生。
    if (!dragArmed) {
      if (Math.abs(dy) > 3) {
        clearTimeout(armTimer);
        if (!panning) panStart(e.clientY);
        else panMove(e.clientY);
      }
      return;
    }
    if (!dragState.active && Math.abs(dy) > 6) {
      dragState.active = true;
      dragId = dragState.id;
    }
    if (dragState.active) dragDy = dy;
  }

  function blockUp(e: PointerEvent) {
    clearTimeout(armTimer);
    dragArmed = false;
    panEnd();
    stopAutoScroll();
    pressedId = null;
    window.removeEventListener('pointermove', blockMove);
    window.removeEventListener('pointercancel', blockCancel);
    const st = dragState;
    const swiped = intent;
    const wasHorizontal = axis === 'x';
    const mode = swipeMode;
    const dxTotal = e.clientX - (st?.x ?? e.clientX);
    dragState = null;
    dragId = null;
    intent = 'none';
    swipeDx = 0;
    swipeId = null;
    axis = null;
    swipeMode = null;
    if (!st) return;

    // 横向：**唯一的提交点**。松手时意图是什么就做什么，一次，不多不少。
    //
    // 语义由 swipeMode 决定（开始横滑那一刻是否已按够 ARM_MS），不是松手时才判：
    //   'turn' → 换天，和空白处横滑完全一致；
    //   'act'  → 完成 / 删除。
    if (wasHorizontal) {
      dragDy = 0;
      if (mode !== 'act') {
        if (!pageTurnLocked && Math.abs(dxTotal) >= TURN_X_PX) {
          // 换天：左滑看下一天、右滑看上一天。跟空白处横滑同一判据，只是起点在块上。
          buzz();
          onShift(dxTotal < 0 ? 1 : -1);
        }
        return;
      }
      if (swiped === 'done') toggle(st.id);
      else if (swiped === 'delete') deleteWithUndo(st.id);
      // 按够了但没滑到阈值：什么都不发生（横向已经表达了意图，不当成一次"点"）。
      return;
    }

    if (!st.active) {
      // 只有"确实没动"才算点开详情：快速滑动（没武装成拖拽）不该顺手把详情弹出来。
      const moved = Math.abs(e.clientX - st.x) > 8 || Math.abs(e.clientY - st.y) > 8;
      dragDy = 0;
      if (!moved) {
        const target = tasks.find((x) => x.id === st.id);
        if (!target) return;
        // 自动局部拉伸后块里的标题/备注/按钮已经完整显示；点块任意位置都进详情。
        editingId = st.id;
      }
      return;
    }
    const raw = st.top + (e.clientY - st.y);
    const snapped = Math.round(timeAxis.minAt(raw) / 5) * 5;
    // 24:00 是轴的尽头：块不许被拖到轴外面去，按它自己的估时往回顶。
    const dragged = tasks.find((x) => x.id === st.id);
    const start = Math.min(
      Math.max(DAY_START_MIN, snapped),
      DAY_END_MIN - (dragged?.estMin ?? 30),
    );
    const dropDy = e.clientY - st.y;
    dragDy = 0;
    void moveTaskWithReflow(st.id, start);
    snap = { id: st.id, dy: dropDy };
    void tick().then(() => {
      if (snap?.id === st.id) snap = { id: st.id, dy: 0 };
    });
    window.setTimeout(() => {
      if (snap?.id === st.id) snap = null;
    }, 170);
  }

  /** 左滑松手：删掉，并留 4.5 秒撤销。 */
  function deleteWithUndo(id: string) {
    const target = tasks.find((x) => x.id === id);
    if (!target) return;
    void removeTask(id).then(() => {
      deleted = target;
      window.setTimeout(() => {
        if (deleted?.id === target.id) deleted = null;
      }, 4500);
    });
  }

  function blockCancel() {
    clearTimeout(armTimer);
    dragArmed = false;
    panning = false;
    stopPanInertia();
    stopAutoScroll();
    window.removeEventListener('pointermove', blockMove);
    dragState = null;
    dragId = null;
    dragDy = 0;
    intent = 'none';
    swipeDx = 0;
    swipeId = null;
    axis = null;
    swipeMode = null;
  }

</script>

<div class="day" class:pv={preview}>
  {#if warn}
    <button class="warn" onclick={() => onOpenSettings?.()}>
      <span class="w-dot"></span>
      <span class="w-text">{warn}</span>
      <span class="w-chev">›</span>
    </button>
  {/if}
      <div
        class="timeline"
        bind:this={scroller}
        onpointerdown={(e) => {
          onDown(e);
          blankDown(e);
        }}
        onpointermove={blankMove}
        onpointerup={(e) => {
          onUp(e);
          blankUp();
        }}
        onpointercancel={blankUp}
        role="region"
        aria-label="时间轴"
      >
    <div
      class="grid"
      bind:this={gridEl}
      style:height="{timeAxis.total}px"
      role="presentation"
    >
      {#each hours as h (h)}
        <div
          class="hour"
          class:currentHour={isToday && h === Math.floor(nowMin / 60) * 60}
          class:isNow={isToday && nowOnTheHour && h === nowMin}
          class:isPast={isToday && h < nowMin}
          class:labelHidden={hourLabelCollides(h)}
          class:wxHidden={hourWeatherCollides(h)}
          style:top="{timeAxis.y(h)}px"
        >
          <span class="num label">{fmt(h)}</span>
          {#if hourWeather.get(h / 60)}
            {@const w = hourWeather.get(h / 60)!}
            <span class="wx">
              <Icon
                name={weatherIcon(w.code, h / 60, w.precip)}
                size={13}
              />
              <span class="num">{w.temp}°</span>
            </span>
          {/if}
        </div>
      {/each}

      {#snippet blockRow(t)}
        <!-- 待办/计时中 = 白卡 + 单一蓝左竖条；已完成 = 冷灰蓝幽灵底 + 灰字删除线 + 小勾。
             重叠时不再按"重叠"另染一种绿色，叠序仍靠绘制顺序与 buried。 -->
        <div
          class="block"
          data-id={t.id}
          role="button"
          tabindex="0"
          aria-label={t.title}
          oncontextmenu={(e) => e.preventDefault()}
          class:done={t.done}
          class:tall={!t.done && t.estMin >= 35}
          class:buried={buriedIds.has(t.id)}
          class:dragging={dragId === t.id}
          class:pressing={pressedId === t.id}
          class:timing={isRunning(t)}
          class:flash={flashId === t.id}
          class:snapping={snap?.id === t.id}
          class:swiping={swipeId === t.id && swipeDx !== 0}
          class:arm-done={swipeId === t.id && intent === 'done'}
          class:arm-delete={swipeId === t.id && intent === 'delete'}
          style:top="{timeAxis.y(t.startMin)}px"
          style:height="{Math.max(20, timeAxis.y(Math.min(DAY_END_MIN, t.startMin + t.estMin)) - timeAxis.y(t.startMin) - 2)}px"
          style:transform={dragId === t.id
            ? `translateY(${dragDy}px) scale(1.01)`
            : snap?.id === t.id
              ? `translateY(${snap.dy}px)`
              : swipeOffset(t.id) !== 0
                ? `translateX(${swipeOffset(t.id)}px)`
                : undefined}
          onpointerdown={(e) => {
            e.stopPropagation();
            blockDown(e, t);
          }}
          onclick={(e) => e.stopPropagation()}
          onkeydown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggle(t.id);
            }
          }}
        >
          <span class="head">
            <span
              class="when"
              class:running={isRunning(t)}
            >{isRunning(t)
              ? fmtElapsed(elapsedMs(t, clock))
              : `${fmt(t.startMin)}–${fmt(t.startMin + t.estMin)}`}</span>
            <span class="title">{t.title}</span>
          </span>
          {#if t.done}
            <span class="dcheck" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M5 12.5l4.2 4.2L19 7" />
              </svg>
            </span>
          {/if}
          {#if t.note}
            <span class="note">{t.note}</span>
          {/if}
          {#if !t.done}
            <button
              class="tbtn"
              class:on={isRunning(t)}
              aria-label={isRunning(t) ? '暂停计时' : '开始计时'}
              onpointerdown={(e) => e.stopPropagation()}
              onclick={(e) => {
                e.stopPropagation();
                void toggleTimer(t.id);
              }}
            >
              <Icon
                name={isRunning(t) ? 'pause' : 'play'}
                size={11}
              />
            </button>
          {/if}
        </div>
      {/snippet}

      <!-- 绘制顺序就是叠序：**已完成的先画，进行中的后画**，所以压在上面的一定是
           进行中那张，已完成那垫在底下。不用 z-index，是因为给 .block 加 z-index 会
           创建层叠上下文，块里的标题就再也压不到"当前时刻"那条红线上（原本靠
           z-index:3 + 纸底色让红线从字后面绕过去），线会直接横穿文字。 -->
      {#each doneTasks as t (t.id)}
        {@render blockRow(t)}
      {/each}
      {#each liveTasks as t (t.id)}
        {@render blockRow(t)}
      {/each}

      {#if false}
        <div
          class="pending"
          style:top="{timeAxis.y(pendingSlot)}px"
          style:height="{px(settings.defaultEst)}px"
        ></div>
      {/if}

      {#if draft !== null}
        <div
          class="draft"
          class:dragging={draftDrag !== null}
          style:top="{timeAxis.y(draft)}px"
          onpointerdown={(e) => {
            // 触摸时第二下补发的 pointerdown 会落在刚出现的草稿框上：别让焦点
            // 被抢走（键盘不弹，看起来就是"双击没反应"）。长按则转为拖动。
            e.stopPropagation();
            draftPress(e);
          }}
          onclick={(e) => e.stopPropagation()}
          onkeydown={(e) => e.stopPropagation()}
          role="presentation"
        >
          <textarea
            bind:this={inputEl}
            bind:value={draftText}
            rows="1"
            placeholder="标题；回车后进详情改时间与时长"
            oninput={() => {
              growDraftInput();
              ensureDraftVisible();
            }}
            onfocus={() => {
              growDraftInput();
              ensureDraftVisible();
            }}
            onkeydown={(e) => {
              if (e.key === 'Escape') cancel();
              // 回车就是"确认标题"：先落库，然后直接把详情打开（Shift+回车
              // 仍然是换行，想写长标题/备注时用）。
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void commit();
              }
            }}
          ></textarea>
          <button class="ok" onclick={commit}>完成</button>
          <span class="hint">{fmt(draft)}</span>
        </div>
      {/if}

      {#if isToday}
        <div
          class="past"
          style:height="{timeAxis.y(nowMin)}px"
        ></div>
      {/if}

  <!-- 草稿打开时先收起红线与红色时刻胶囊：两者都会压在输入框/完成钮上，UI 冲突。
       草稿本身已用「HH:mm」写明开始时间；提交或取消后红线自动回来。 -->
  {#if isToday && !nowOnTheHour && draft === null}
        {#if !nowCovered}
          <!-- 红线落在任务块里时，块本身已有时间范围，红色时间药丸无论放左刻度还是块内
               都会压天气/任务标题；这时只保留红线和红点，不显示重复时间标签。 -->
          <div
            class="num now-time"
            style:top="{nowLineY}px"
          >{fmt(nowMin)}</div>
        {/if}
        <div
          class="now"
          style:top="{nowLineY}px"
        >
          <span class="dot"></span>
        </div>
      {/if}
    </div>
  </div>

  <!-- 并行计时提示：只在有任务在跑时出现，一行细字，点一下跳到那件任务。 -->
  {#if deleted}
    <div class="undo">
      <span class="u1">已删除「{deleted.title}」</span>
      <button
        onclick={() => {
          if (deleted) void restoreTask(deleted);
          deleted = null;
        }}
      >撤销</button>
    </div>
  {:else if undo}
    <div class="undo">
      <span class="u1">已完成「{undo.title}」</span>
      <button onclick={takeBack}>撤销</button>
    </div>
  {/if}

  {#if editingTask && TaskEditorView}
    <TaskEditorView
      task={editingTask}
      onSave={(patch) => void editTask(editingTask!.id, patch)}
      onDelete={() => {
        void removeTask(editingTask!.id);
        editingId = null;
      }}
      onClose={() => (editingId = null)}
    />
  {/if}
  {#if intent === 'delete' && swipeMode === 'act'}
    <div class="delete-armed">松手删除</div>
  {:else if intent === 'done' && swipeMode === 'act'}
    <div class="done-armed">{swipedDone ? '松手取消完成' : '松手完成'}</div>
  {:else if swipeMode === 'turn' && Math.abs(swipeDx) >= TURN_X_PX}
    <!-- 未武装的横滑是在翻页，提示必须跟着说翻页，不能说"松手删除"。 -->
    <div class="turn-armed">{swipeDx < 0 ? '松手看下一天' : '松手看上一天'}</div>
  {/if}

  <!-- 换天的一瞬间 store 还是前一天的数据，此时别把"这天还没排"闪出来。 -->
  {#if store.iso === iso && !store.loading && tasks.length === 0 && draft === null}
    <div class="empty">
      <button
        class="e-card"
        type="button"
        onclick={() => openNewTaskDraft()}
      >
        <span class="e-ico" aria-hidden="true">
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
        </span>
        <span class="e1">这一天还空着</span>
        <span class="e2">点这里新建，或在空白处双击</span>
      </button>
    </div>
  {/if}
</div>

<style>
  .day {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  /* 预览纸里的真实 Day 只负责画：点它由 App 的舞台层收起预览，不能在这里起草/计时/拖动。 */
  .day.pv {
    pointer-events: none;
  }

  /* 提醒坏掉时的提示条：只在设备侧明确报出致命项时出现，点一下去设置页。 */
  .warn {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: none;
    width: 100%;
    padding: 8px var(--pad);
    text-align: left;
    font-size: var(--t-sub);
    line-height: 1.35;
    /* 红字必须配红底：原来压的是 --accent-soft（蓝底），既不像警告也不好看。 */
    color: var(--danger);
    background: var(--danger-soft);
    border-bottom: 1px solid var(--line);
  }

  .warn .w-dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--now);
  }

  .warn .w-text {
    flex: 1 1 auto;
    min-width: 0;
  }

  .warn .w-chev {
    flex: none;
    font-size: 14px;
    line-height: 1;
    opacity: 0.6;
  }

  .timeline {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    /* 顶部留出 20px：00:00 的刻度字本身有 8px 上移（贴着它的横线），如果网格
       从 0 开始，字就正好顶在可视区边缘、被上面那层淡入遮罩糊掉上半截。 */
    padding-top: 20px;
    /* 底部留够跑道：只留 28px 时，最后两小时永远贴在屏幕最下沿，既压着系统
       手势区、又刚好被键盘/计时条挡住，看着就是"点不动"。多留 120px 就能把
       23 点那一段滚到视口中段再点。 */
    padding-bottom: calc(120px + env(safe-area-inset-bottom, 0px) + var(--bar-lift, 0px));
    -webkit-overflow-scrolling: touch;
    overflow-anchor: none;
    touch-action: pan-y;
    -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 10px);
    mask-image: linear-gradient(to bottom, transparent 0, #000 10px);
  }

  .grid {
    position: relative;
    margin-left: var(--gutter);
    margin-right: var(--pad);
  }

  /* The rule starts at the grid edge; the time and its weather sit to its left. */
  .hour {
    position: absolute;
    left: 0;
    right: 0;
    height: 1px;
    background: var(--line);
    pointer-events: none;
  }

  .hour .label {
    position: absolute;
    left: calc(var(--gutter) * -1);
    top: -8px;
    width: 44px;
    text-align: right;
    font-size: var(--t-sub);
    line-height: 1.2;
    color: var(--ink-3);
  }

  .hour .wx {
    position: absolute;
    left: calc(var(--gutter) * -1);
    top: 7px;
    width: 44px;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 2px;
    font-size: var(--t-micro);
    color: var(--ink-3);
    opacity: 0.95;
  }

  /* 每个整点都显示当时天气（图标 + 温度），与页头「当前整点」取同一份 hourly。 */


  .hour.isNow {
    background: var(--now);
    height: 1.5px;
  }

  .hour.isNow .label {
    color: var(--now-ink);
    font-weight: 500;
  }

  /* 当前时间标签被任务块挤到左侧刻度时，当前这一小时的天气会和红标抢同一列。
     只在 gutterNow 下隐藏该小时天气；visibility 保留刻度高度，不影响手势/布局。 */
  .grid.gutterNow .hour.currentHour .wx {
    visibility: hidden;
  }

  /* 红线标签被任务挤到左刻度列时，只隐藏会与它叠字/叠行的那一项刻度；
     其余整点文字与天气保持不动，红色时刻永远清楚可读。 */
  .grid.gutterNow .hour.labelHidden .label,
  .grid.gutterNow .hour.wxHidden .wx {
    visibility: hidden;
  }

  .block {
    position: absolute;
    left: 0;
    right: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    padding: 4px 12px 4px 16px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 13px;
    overflow: hidden;
    text-align: left;
    touch-action: none;
    /* 每张卡片是独立布局单元：拖动/改状态时样式与内部布局不扩散到旁边几十张卡。 */
    contain: layout style;
    /* 很轻的两层投影：让"待办/进行中"的白卡浮在瓷白纸面上，
       已完成的块在下面 .block.done 里压回平面。 */
    box-shadow:
      inset 3px 0 0 var(--accent),
      0 1px 2px rgb(20 33 61 / 5%),
      0 12px 26px -20px rgb(20 33 61 / 28%);
    /* 移动端手势：长按块不能被当成"选文本"或"弹系统菜单"，否则那一下会被
       浏览器吃掉 —— 表现就是块上某片区域按了没反应。 */
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    transition:
      opacity 120ms ease,
      background 120ms ease,
      box-shadow 120ms ease,
      border-color 120ms ease;
  }

  .block.tall {
    padding: 8px 12px 8px 16px;
  }

  /* 块内的文字只是画出来的，指针事件一律交给 .block 自己处理，避免某段文字
     把按下/长按截走。备注要单独响应展开，所以它保持 auto —— 但它**不再截
     pointerdown**（只认 click）。截上下文那一下，正是「有内容的地方按不动、
     也划不动」的根因：.note 是块里唯一还在自己收事件的子元素。 */
  .block .head,
  .block .title,
  .block .when {
    pointer-events: none;
  }

  .block .note {
    pointer-events: auto;
    /* 可点（展开/收起），但不能被系统当成可选文本 —— 那会重新把长按吃掉。 */
    cursor: pointer;
    /* 触摸时块自己 scrolls 的纵向手势要交给块：备注只认"点"，不认拖。 */
    touch-action: none;
    -webkit-user-select: none;
    user-select: none;
  }

  .block.pressing {
    transform: scale(0.968);
    transition: transform 80ms cubic-bezier(0.3, 0, 0.6, 1);
  }

  .block.snapping {
    /* 落位带一点回弹：松手时块"吸"回格子里，比匀速滑回更像实物。 */
    transition: transform 170ms cubic-bezier(0.34, 1.4, 0.64, 1);
  }

  .block.dragging {
    z-index: 5;
    /* Lifted: the card separates from the page while the finger carries it. */
    box-shadow:
      0 10px 24px rgb(23 24 26 / 14%),
      0 2px 6px rgb(23 24 26 / 7%);
    will-change: transform;
  }

  .block .note {
    display: block;
    position: relative;
    background: var(--card);
    margin-top: 3px;
    font-size: var(--t-sub);
    line-height: 1.35;
    color: var(--ink-2);
    white-space: pre-wrap;
    overflow: hidden;
    /* Sits in whatever room the block has left; the tap only matters when the
       text is clipped, which is decided at click time, not here. */
    flex: 1 1 auto;
    min-height: 0;
  }

  .block .note.open {
    overflow: visible;
  }

  .block .head {
    display: flex;
    align-items: baseline;
    gap: 8px;
    /* 收缩到内容宽度：完成态那条贯穿线按 .head 的宽度画，撑满整块的话
       会一直画到卡片右边、看着像分隔线而不是删除线。 */
    width: fit-content;
    max-width: 100%;
    min-width: 0;
    position: relative;
  }

  .block .when {
    /* 时间放在标题前面：宽度固定，多行块的标题左边缘才对得齐；红线从这块
       中间穿过时也只擦到标题行，不会把时间切开。 */
    flex: none;
    position: relative;
    z-index: 3;
    /* 纸底色 + 2px 内边距：红线从字后面经过时断在字周围，像"被字咬掉一口"，
       而不是直接在笔画上划过去。margin 抵掉内边距，排版不动。 */
    padding: 0 2px;
    margin: 0 -2px;
    background: var(--card);
    font-size: var(--t-micro);
    line-height: 1.2;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .block .title {
    /* 红线画在块之上（z-index 2），标题靠 z-index 3 + 自己的纸底色压住它：
       线经过时断在字周围，不会在笔画上划一道。 */
    position: relative;
    z-index: 3;
    padding: 0 2px;
    margin: 0 -2px;
    background: var(--card);
    /* 不能长（flex-grow 会把它撑满整行）：完成态的删除线是 title::after 的
       width:100%，标题撑满就会把右边的开始–结束时间一起划掉。 */
    flex: 0 1 auto;
    min-width: 0;
    width: fit-content;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: -0.015em;
    line-height: 1.2;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  /* 35 分钟以上的块放得下 15px 标题 + 两行：标题升到 --t-title、时间到 12px，
     短的 15/30 分钟块维持 13px + 11px，避免在矮块里裁字。 */
  .block.tall .title {
    font-size: var(--t-title);
  }

  .block.tall .when {
    font-size: var(--t-sub);
  }

  /* ---------- 计时中 ---------- */
  /* 哥哥定的：数字变红 + 左侧一条细竖线。竖线用 inset 阴影画，不动布局、不推字。 */
  .block.timing {
    box-shadow:
      inset 3px 0 0 var(--now),
      0 1px 2px rgb(20 33 61 / 5%),
      0 12px 26px -20px rgb(20 33 61 / 28%);
  }

  .block .when.running {
    color: var(--now);
    font-weight: 600;
  }

  .block.flash {
    animation: block-flash 1.3s ease;
  }

  @keyframes block-flash {
    0%,
    100% {
      box-shadow: inset 3px 0 0 var(--now);
    }

    25% {
      box-shadow:
        inset 3px 0 0 var(--now),
        0 0 0 2px var(--now);
    }
  }

  /* 开始/暂停：右上角 18px 的小圆，压在块上但不吃块的拖拽手势。 */
  .block .tbtn {
    position: absolute;
    right: 4px;
    top: 4px;
    /* 盒本身就给足 24px 点击目标（图标仍 11px 居中；白底层和块同色，看不出圆）。
       旧版 18px 盒 + ::before 透明外扩，design_audit 只量盒会报 tap-target。 */
    width: 26px;
    height: 26px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: var(--accent-ink);
    background: var(--accent-soft);
    pointer-events: auto;
    transition:
      background 140ms ease,
      color 140ms ease,
      transform 100ms ease;
  }

  .block .tbtn.on {
    color: var(--now);
    background: var(--danger-soft);
  }

  .block .tbtn:active {
    transform: scale(0.92);
  }

  /* 右上角留出按钮的位置，长标题不会从图标下面穿过去。 */
  .block .head {
    max-width: calc(100% - 30px);
  }

  @media (prefers-reduced-motion: reduce) {
    .block.flash {
      animation: none;
    }
  }

  .block.done {
    /* 已完成 = 退到纸面上的幽灵行：一档冷灰蓝底、无描边、灰字 + 一线划掉 + 右侧小勾。
       不再是一大张空白的白/灰卡，也没有重叠时的绿竖条。叠序仍靠模板绘制顺序。 */
    background: var(--done-surface);
    border-color: transparent;
    box-shadow: none;
    right: 8px;
  }

  .block.done .title {
    font-weight: 500;
    letter-spacing: -0.01em;
  }

  .block.done .dcheck {
    position: absolute;
    right: 8px;
    top: 5px;
    display: inline-flex;
    color: var(--ink-3);
    opacity: 0.65;
    pointer-events: none;
  }

  /* 整行划掉 = **一条线从头贯到尾**（哥哥：「你就不能一根线贯穿吗？」）。
     text-decoration 做不到：它给 .when 和 .title 各画一条，中间 7px 的空隙是断的。
     所以画一条绝对定位的线，宽度取 .head（已收缩到文字宽度），一条到底。
     位置按第一行的字高中点算，标题折成两行时线仍然压在首行上，不会掉到行间。 */
  .block.done .head::after {
    content: '';
    position: absolute;
    left: 0;
    top: 7.8px;
    width: 100%;
    height: 1px;
    border-radius: 1px;
    background: currentColor;
    /* 层级只到 3，和 .when/.title 同级：它们都是定位元素，同 z-index（3）按树序绘制，
       ::after 是 .head 的最后一个孩子，所以仍然压在自家时间/标题的纸底色上。
       原来写 4 会脱离本块的层级：已完成块被进行中的块压住时，这条线会穿过上面
       那张卡的纸面画出来（进行中的标题只有 3）；也不能给 .block.done 加 z-index /
       isolation 来关住它 —— 那会让已完成的标题压不住红线。 */
    z-index: 3;
    /* 实色线正好压在数字横笔上，18:30 会被读成 10:30；压到 55% 仍读得出是划掉，
       但时间还认得出。 */
    opacity: 0.55;
    transform: scaleX(0);
    transform-origin: left center;
    animation: strike 210ms cubic-bezier(0.65, 0, 0.35, 1) forwards;
  }

  @keyframes strike {
    to {
      transform: scaleX(1);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .block.done .head::after {
      animation: none;
      transform: scaleX(1);
    }
  }

  .block.done .title,
  .block.done .when,
  .block.done .note {
    color: var(--ink-3);
  }

  /* 这两个自带底色是为了切断穿过的红线，得跟着块底色一起换。 */
  .block.done .title,
  .block.done .when,
  .block.done .note {
    background: var(--done-surface);
  }

  /* 已完成块**完全**被别的块盖住时：整体右移，右边露一条出来。
     不用「缩右边」是因为上面那张更宽，缩进去等于躲到它后面；挪出来才看得见。
     错开压的情形不加 .buried —— 那种时候上半段本来就露着，位移只会让两张的
     右边界一起贴到屏幕边上。 */
  .block.done.buried {
    right: 0;
    transform: translateX(12px);
    /* 深色下卡底色与底板贴近，光靠 --line 那圈发丝线
       （对比 1.54:1）等于看不见。被埋住时靠下面那条自己的右边线报信 ——
       那条线才是"这里还有一件"的唯一证据。 */
  }

  /* 被埋住时的右边线：用 --ink-3，比 --line 亮得多，深浅两套主题都吃得下。 */
  .block.done.buried::after {
    content: '';
    position: absolute;
    top: 6px;
    bottom: 6px;
    right: 0;
    width: 2px;
    border-radius: 2px;
    background: var(--line);
  }

  /* 内容藏掉：两张字的左边缘差 12px，都画出来会糊成"看电影先衣服"这种叠字，
     比看不见更糟。留下的外轮廓足够说明"这底下还有一件做完了的"。 */
  .block.done.buried .head {
    opacity: 0;
  }

  .block.done.buried .dcheck {
    opacity: 0;
  }

  .draft textarea {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: none;
    resize: none;
    background: transparent;
    font: inherit;
    font-size: 13px;
    line-height: 1.35;
    color: var(--ink);
    max-height: 96px;
  }

  .draft .ok {
    flex: none;
    border: 0;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 12px;
    font-weight: 600;
    padding: 4px 10px;
    border-radius: 9px;
  }

  .draft {
    position: absolute;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 36px;
    padding: 0 5px 0 12px;
    background: var(--card);
    border: 1px solid var(--accent);
    border-radius: 12px;
    box-shadow: 0 8px 24px -14px rgb(20 33 61 / 30%);
    z-index: 4;
    /* 拖动时整块抬起来一点，像用手拎着它 */
    transition: box-shadow 120ms ease;
    touch-action: none;
  }

  .draft.dragging {
    z-index: 20;
    box-shadow: 0 10px 24px rgb(23 24 26 / 14%);
  }

  .draft .hint {
    font-size: 11px;
    color: var(--accent-ink);
    white-space: nowrap;
  }

  .past {
    position: absolute;
    left: calc(var(--gutter) * -1);
    top: 0;
    width: calc(var(--gutter) - 4px);
    z-index: 1;
    background: var(--accent-soft);
    opacity: 0.6;
    pointer-events: none;
  }

  .now {
    position: absolute;
    /* The grid is already offset by the gutter, so 0 is the axis itself.
       Never negative: the hour numbers and weather live left of it. */
    left: 0;
    right: 0;
    height: 1.5px;
    background: var(--now);
    pointer-events: none;
    /* Above blocks, below their titles: the line is always visible, and a title
       it would cross is masked by its own paper background. */
    z-index: 2;
    /* Moves once a minute; a real transition would animate it every second for
       no gain, so the position snaps and only the mark is redrawn. */
  }

  .now .dot {
    position: absolute;
    left: -3.5px;
    top: -2.75px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--now);
  }

  /* The time floats above blocks (the line itself stays beneath them) so the
     current moment is readable even when a long task covers that row. */
  .now-time {
    position: absolute;
    right: 2px;
    transform: translateY(-15px);
    font-size: var(--t-micro);
    font-weight: 600;
    color: var(--now-ink);
    background: var(--paper);
    padding: 0 4px;
    border-radius: 6px;
    white-space: nowrap;
    pointer-events: none;
    z-index: 6;
  }

  /* 被任务块盖住时：不再挤进左侧天气/刻度列（那样会压住整点天气），
     而是放在红线起点右侧的任务纸面上，用纸色小药丸保证可读；天气列保持可见。 */
  .now-time.gutter {
    left: 8px;
    right: auto;
    width: auto;
    text-align: left;
  }

  .undo {
    position: absolute;
    left: 16px;
    right: 16px;
    bottom: calc(20px + var(--bar-lift, 0px) + env(safe-area-inset-bottom));
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
    background: var(--ink);
    color: var(--paper);
    border-radius: 12px;
    font-size: 13px;
    box-shadow: 0 8px 24px rgb(0 0 0 / 18%);
    animation: undo-in 180ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .pending {
    position: absolute;
    left: 0;
    right: 0;
    border: 1px dashed var(--ink-3);
    border-radius: var(--r-block);
    background: rgb(255 255 255 / 55%);
    pointer-events: none;
    animation: pending-in 210ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
  }

  @keyframes pending-in {
    from {
      opacity: 0;
      transform: scaleY(0.96);
    }
    to {
      opacity: 0.7;
      transform: none;
    }
  }

  .delete-armed {
    position: absolute;
    left: 8px;
    top: 50%;
    transform: translateY(-50%);
    padding: 6px 10px;
    border-radius: 10px;
    background: var(--now);
    color: var(--on-accent);
    font-size: 12px;
    font-weight: 500;
    pointer-events: none;
    z-index: 9;
  }

  /* 右滑到位：贴在右侧，和"松手删除"镜像，说明松手会发生什么。 */
  .done-armed {
    position: absolute;
    right: 8px;
    top: 50%;
    transform: translateY(-50%);
    padding: 6px 10px;
    border-radius: 10px;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 12px;
    font-weight: 500;
    pointer-events: none;
    z-index: 9;
  }

  /* 未武装的横滑是翻页：提示用墨色底，和"删除"的红色明确分开。 */
  .turn-armed {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    padding: 6px 12px;
    border-radius: 10px;
    background: var(--ink);
    color: var(--paper);
    font-size: 12px;
    font-weight: 500;
    pointer-events: none;
    z-index: 9;
  }

  /* 横滑跟手：不加过渡，块才真的贴着手指走。 */
  .block.swiping {
    will-change: transform;
    z-index: 6;
  }

  .block.arm-done {
    border-color: var(--accent);
  }

  .block.arm-delete {
    border-color: var(--now);
  }

  .undo .u1 {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .undo button {
    color: var(--paper);
    font-size: 13px;
    font-weight: 500;
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  @keyframes undo-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  .empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-content: center;
    text-align: center;
    pointer-events: none;
  }

  /* 纸色留白：把后面的刻度线和红线从这块留白下面遮住，不像弹出的对话框。 */
  .empty .e-card {
    display: grid;
    justify-items: center;
    gap: 8px;
    pointer-events: auto;
    padding: 32px 36px;
    background: var(--paper);
    border: 0;
    border-radius: 32px;
    color: inherit;
    font: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  .empty .e-card:active .e-ico {
    transform: scale(0.94);
  }

  .empty .e-ico {
    width: 48px;
    height: 48px;
    margin-bottom: 8px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--accent-ink);
    background: var(--accent-soft);
    transition: transform 120ms ease;
  }

  .empty .e1 {
    font-size: 17px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--ink);
  }

  .empty .e2 {
    font-size: var(--t-sub);
    color: var(--ink-3);
  }

  /* 草稿随输入长高；多行时容器一起变高，不与下方时间刻度重叠。 */
  .draft {
    height: auto;
    min-height: 36px;
  }

  .draft textarea {
    max-height: 96px;
    overflow-y: hidden;
  }

  .draft .ok {
    min-height: 36px;
    padding: 0 12px;
  }

</style>
