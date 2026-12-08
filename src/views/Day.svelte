<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { DAY_START_MIN, DAY_END_MIN, fmt } from '../lib/data';
  import { today } from '../lib/today.svelte';
  import { life } from '../lib/lifecycle.svelte';
  import { isOutdoor, outdoorOk } from '../lib/weather.svelte';
  import { settings, setDefaultEst } from '../lib/settings.svelte';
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
  } from '../lib/repo.svelte';
  import type { TaskRow } from '../lib/db';
  import Icon from '../lib/Icon.svelte';
  import TaskEditor from '../lib/TaskEditor.svelte';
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
    onShift,
    onOpenSettings,
  }: {
    iso: string;
    onShift: (delta: number) => void;
    onOpenSettings?: () => void;
  } = $props();

  const SLOT = 7; // one five-minute slot
  const NEW_EST = 30; // fallback only; settings.defaultEst wins
  const px = (min: number) => (min / 5) * SLOT;

  const isToday = $derived(iso === today.iso);
  const tasks = $derived<TaskRow[]>(store.iso === iso ? store.tasks : []);
  const hourWeather = $derived(new Map(weather.hourly.map((h) => [h.hour, h])));

  let draft = $state<number | null>(null);
  let draftText = $state('');
  let inputEl = $state<HTMLTextAreaElement | null>(null);
  let scroller = $state<HTMLDivElement | null>(null);
  let gridEl = $state<HTMLDivElement | null>(null);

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
    if (!isToday || !life.active) return;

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

  const nowMin = $derived(now.getHours() * 60 + now.getMinutes());
  const nowPx = $derived(px(nowMin - DAY_START_MIN));
  const nowOnTheHour = $derived(nowMin % 60 === 0);

  $effect(() => {
    void ensureLoaded(iso);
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
    if (!active || !today) return;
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

  const totalPx = px(DAY_END_MIN - DAY_START_MIN);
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
      top = px(nowMin - DAY_START_MIN) - scroller.clientHeight / 3;
    } else {
      const first = store.tasks[0];
      top = first
        ? px(first.startMin - DAY_START_MIN) - 24
        : px(Math.max(DAY_START_MIN, 9 * 60) - DAY_START_MIN);
    }
    scroller.scrollTop = Math.max(0, top);
  }

  onMount(() => {
    void ensureLoaded(iso).then(() => {
      void tick().then(realign);
    });

    const onVisible = () => {
      if (document.visibilityState === 'visible') realign();
    };
    document.addEventListener('visibilitychange', onVisible);

    // 触摸诊断挂在 document 的捕获阶段：块上自己的 pointerdown 会 stopPropagation，
    // 挂在容器里就永远记录不到块上的按下 —— 而那正是要查的地方。
    document.addEventListener('pointerdown', logTouch, true);

    // 换天只读起点和落点，不拦 touchmove：滚动归浏览器，手势归我们。
    const el = scroller;
    el?.addEventListener('touchstart', onSwipeStart, { passive: true });
    el?.addEventListener('touchend', onSwipeEnd, { passive: true });
    el?.addEventListener('touchcancel', onSwipeEnd, { passive: true });

    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      document.removeEventListener('pointerdown', logTouch, true);
      el?.removeEventListener('touchstart', onSwipeStart);
      el?.removeEventListener('touchend', onSwipeEnd);
      el?.removeEventListener('touchcancel', onSwipeEnd);
    };
  });

  let touch: { x: number; y: number } | null = null;

  // 触屏换天已经由下面的 touch 手势负责；指针这一支只给鼠标用（桌面浏览器），
  // 否则一次横滑会被两根线各判一次，直接跳过两天。
  function onDown(e: PointerEvent) {
    if (e.pointerType !== 'mouse') return;
    touch = { x: e.clientX, y: e.clientY };
  }

  function onUp(e: PointerEvent) {
    if (!touch) return;
    const dx = e.clientX - touch.x;
    const dy = e.clientY - touch.y;
    touch = null;
    if (Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy) * 1.5) {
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
    const minutes = DAY_START_MIN + Math.floor(rel / SLOT) * 5;
    draft = Math.max(DAY_START_MIN, Math.min(minutes, DAY_END_MIN - settings.defaultEst));
    draftText = '';
    focusDraft();
  }

  /**
   * 触摸设备上，双击的第二下会补发一个 mousedown/click；它可能落在刚出现的
   * 草稿框上，把 `focus()` 的焦点抢走 —— 键盘不弹，看起来就是"点了没反应"。
   * 所以 tick 之后补一次，再晚一点兜一次底。
   */
  function focusDraft() {
    void tick().then(() => inputEl?.focus());
    window.setTimeout(() => {
      if (draft !== null && document.activeElement !== inputEl) inputEl?.focus();
    }, 120);
  }

  function blankDown(e: PointerEvent) {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('.draft, .block')) return;
    // A tap on empty space while the draft is open means never mind.
    if (draft !== null) {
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
  }

  /* ---------- 换一天：左右滑动 ---------- */
  /**
   * 一天的轴在 24:00 结束，屏幕边缘之外不再有"再往上拖就翻页"的手势：
   * 纵向永远是滚动。换天只走横向，一次一天，动画是"新的一天从侧面盖上来"
   * （App.svelte 里的 View Transition，浏览器不支持就瞬时切换）。
   */
  const TURN_X_PX = 64;

  let swipe: { x: number; y: number } | null = null;

  function onSwipeStart(e: TouchEvent) {
    if (e.touches.length !== 1) return;
    // 任务块和草稿有自己的手势，按在它们身上不算换天。
    const target = e.target as HTMLElement | null;
    if (target?.closest('.block, .draft')) return;
    const t = e.touches[0];
    swipe = { x: t.clientX, y: t.clientY };
  }

  function onSwipeEnd(e: TouchEvent) {
    const s = swipe;
    swipe = null;
    if (!s) return;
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

    const row = await insertWithReflow(iso, title, slot, settings.defaultEst, note || undefined);
    // 先落库，再把详情（估时 / 开始时间 / 备注）直接打开 —— 建完不用再找那块点一下。
    editingId = row.id;
  }

  /**
   * Grow the tapped block by exactly what its text overflows, and push the rest
   * of the axis down by that much. Task clock times are not modified.
   *
   * 返回 true = 这次「点了有反应」（展开了，或收起了一条已展开的）。
   * 返回 false = 这条备注本来就能全显，没什么可展开的。
   */
  function toggleExpand(t: TaskRow, el: HTMLElement): boolean {
    if (expanded?.id === t.id) {
      expanded = null;
      return true;
    }
    const hidden = el.scrollHeight - el.clientHeight;
    if (hidden <= 2) return false;
    expanded = { id: t.id, afterMin: t.startMin, extra: hidden };
    return true;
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
  /** 右滑过这里 = 完成；左滑过这里 = 删除。 */
  const SWIPE_ON = 72;
  /** 已经武装后退回到这里以内才取消 —— 迟滞，防止手指轻微回弹导致提示闪烁。 */
  const SWIPE_OFF = 44;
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
  /**
   * 按下的那一下落在备注上吗？（记的是元素本身）
   *
   * 必须在 `pointerdown` 当场记：`blockDown` 会 `setPointerCapture`，此后的
   * pointermove/pointerup 的 `target` 一律变成块自己 —— 在 pointerup 里看
   * `e.target` 已经分辨不出手指落在备注还是别处了。
   */
  let notePressedEl: HTMLElement | null = null;

  /**
   * A block whose full text is being read. The axis below it is stretched by
   * xtra px, so nothing below keeps its screen position while every task
   * keeps its real clock time (no startMin is touched).
   */
  let expanded = $state<{ id: string; afterMin: number; extra: number } | null>(null);
  const shift = (min: number) => (expanded && min > expanded.afterMin ? expanded.extra : 0);
  const editingTask = $derived(tasks.find((t) => t.id === editingId) ?? null);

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
  const nowLineY = $derived.by(() => {
    const base = nowPx + shift(nowMin);
    const under = tasks.find(
      (t) => nowMin >= t.startMin && nowMin < t.startMin + t.estMin,
    );
    if (!under) return base;
    const blockTop = px(under.startMin - DAY_START_MIN) + shift(under.startMin);
    return Math.max(base, blockTop + titleBand);
  });
  /** The task just deleted, kept for the undo toast. */
  let deleted = $state<TaskRow | null>(null);

  /** 按住 300ms 才算"抓起来"：这段时间里的滑动归时间轴，不算拖任务。 */
  const ARM_MS = 200;
  let dragArmed = false;
  let armTimer: number | undefined;

  function blockDown(e: PointerEvent, t: TaskRow) {
    if (e.button !== 0) return;
    // A press is a tap, a horizontal swipe, or — only after ARM_MS — a drag.
    // Anything faster than that is a mis-touch on a list you scroll every day.
    pressedId = t.id;
    notePressedEl = (e.target as HTMLElement | null)?.closest?.('.note') ?? null;
    dragState = { id: t.id, y: e.clientY, top: px(t.startMin - DAY_START_MIN), x: e.clientX, active: false };
    intent = 'none';
    swipeDx = 0;
    swipeId = null;
    axis = null;
    dragId = null;
    dragDy = 0;
    dragArmed = false;
    clearTimeout(armTimer);
    armTimer = window.setTimeout(() => {
      if (!dragState) return;
      dragArmed = true;
      buzz(ImpactStyle.Light); // 轻轻一下：现在可以拖了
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
        // 横向手势不该顺便把"可以拖了"的震动打出来。
        clearTimeout(armTimer);
        dragArmed = false;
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
      const prev = intent;
      const next = nextIntent(prev, dx);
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
    const noteEl = notePressedEl;
    const swiped = intent;
    const wasHorizontal = axis === 'x';
    dragState = null;
    dragId = null;
    notePressedEl = null;
    intent = 'none';
    swipeDx = 0;
    swipeId = null;
    axis = null;
    if (!st) return;

    // 横向：**唯一的提交点**。松手时意图是什么就做什么，一次，不多不少。
    if (wasHorizontal) {
      dragDy = 0;
      if (swiped === 'done') toggle(st.id);
      else if (swiped === 'delete') deleteWithUndo(st.id);
      // 没到阈值就松手：什么都不发生（横向已经表达了意图，不当成一次"点"）。
      return;
    }

    if (!st.active) {
      // 只有"确实没动"才算点开详情：快速滑动（没武装成拖拽）不该顺手把详情弹出来。
      const moved = Math.abs(e.clientX - st.x) > 8 || Math.abs(e.clientY - st.y) > 8;
      dragDy = 0;
      if (!moved) {
        const target = tasks.find((x) => x.id === st.id);
        if (!target) return;
        // 落在备注上：先当成「展开/收起」。备注本来就能全显时不抢这一下，
        // 继续往下走开详情 —— 那是误点，用户想改这块。
        if (noteEl && toggleExpand(target, noteEl)) return;
        editingId = st.id;
      }
      return;
    }
    const raw = st.top + (e.clientY - st.y);
    const snapped = Math.round(raw / SLOT) * 5;
    // 24:00 是轴的尽头：块不许被拖到轴外面去，按它自己的估时往回顶。
    const dragged = tasks.find((x) => x.id === st.id);
    const start = Math.min(
      Math.max(DAY_START_MIN, snapped + DAY_START_MIN),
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
  }
</script>

<div class="day">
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
      style:height="{totalPx + (expanded?.extra ?? 0)}px"
      role="presentation"
    >
      {#each hours as h (h)}
        <div
          class="hour"
          class:isNow={isToday && nowOnTheHour && h === nowMin}
          class:isPast={isToday && h < nowMin}
          style:top="{px(h - DAY_START_MIN) + shift(h)}px"
        >
          <span class="num label">{fmt(h)}</span>
          {#if hourWeather.get(h / 60)}
            {@const w = hourWeather.get(h / 60)!}
            <span class="wx">
              <Icon
                name={w.precip > 0.1
                  ? 'cloud'
                  : h / 60 >= 8 && h / 60 <= 17
                    ? 'sun'
                    : h / 60 >= 21 || h / 60 <= 6
                      ? 'moon'
                      : 'cloud'}
                size={10}
              />
              <span class="num">{w.temp}°</span>
            </span>
          {/if}
        </div>
      {/each}

      {#each tasks as t (t.id)}
        <div
          class="block"
          role="button"
          tabindex="0"
          aria-label={t.title}
          oncontextmenu={(e) => e.preventDefault()}
          class:done={t.done}
          class:dragging={dragId === t.id}
          class:pressing={pressedId === t.id}
          class:snapping={snap?.id === t.id}
          class:swiping={swipeId === t.id && swipeDx !== 0}
          class:arm-done={swipeId === t.id && intent === 'done'}
          class:arm-delete={swipeId === t.id && intent === 'delete'}
          style:top="{px(t.startMin - DAY_START_MIN) + shift(t.startMin)}px"
          style:height="{Math.max(20, px(t.estMin) - 2) +
            (expanded?.id === t.id ? expanded.extra : 0)}px"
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
            <span class="when">{fmt(t.startMin)}–{fmt(t.startMin + t.estMin)}</span>
            <span class="title">{t.title}</span>
          </span>
          {#if t.note}
            <span
              class="note"
              class:open={expanded?.id === t.id}
              role="button"
              tabindex="0"
              aria-expanded={expanded?.id === t.id}
              onclick={(e) => {
                // 只停冒泡，不在这里做动作：备注上的单击已经由 blockUp 判完了
                // （它分得清「落在备注上」和「落在块上」）。这里再 toggle 一次
                // 就是点了展开、补发的 click 又把它收回去。
                e.stopPropagation();
              }}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  toggleExpand(t, e.currentTarget as HTMLElement);
                }
              }}
            >{t.note}</span>
          {/if}
        </div>
      {/each}

      {#if false}
        <div
          class="pending"
          style:top="{px(pendingSlot - DAY_START_MIN) + shift(pendingSlot)}px"
          style:height="{px(settings.defaultEst)}px"
        ></div>
      {/if}

      {#if draft !== null}
        <div
          class="draft"
          style:top="{px(draft - DAY_START_MIN) + shift(draft)}px"
          onpointerdown={(e) => {
            // 触摸时第二下补发的 pointerdown 会落在刚出现的草稿框上：别让焦点
            // 被抢走（键盘不弹，看起来就是"双击没反应"）。
            e.stopPropagation();
            inputEl?.focus();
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
          style:height="{nowPx + shift(nowMin)}px"
        ></div>
      {/if}

      {#if isToday && !nowOnTheHour}
        <div
          class="num now-time"
          style:top="{nowLineY}px"
        >{fmt(nowMin)}</div>
        <div
          class="now"
          style:top="{nowLineY}px"
        >
          <span class="dot"></span>
        </div>
      {/if}
    </div>
  </div>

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

  {#if editingTask}
    <TaskEditor
      task={editingTask}
      onSave={(patch) => void editTask(editingTask!.id, patch)}
      onDelete={() => {
        void removeTask(editingTask!.id);
        editingId = null;
      }}
      onClose={() => (editingId = null)}
    />
  {/if}
  {#if intent === 'delete'}
    <div class="delete-armed">松手删除</div>
  {:else if intent === 'done'}
    <div class="done-armed">{swipedDone ? '松手取消完成' : '松手完成'}</div>
  {/if}

  <!-- 换天的一瞬间 store 还是前一天的数据，此时别把"这天还没排"闪出来。 -->
  {#if store.iso === iso && !store.loading && tasks.length === 0}
    <div class="empty">
      <p class="e1">这天还没排</p>
      <p class="e2">点空白处写第一件事</p>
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

  /* 提醒坏掉时的提示条：只在设备侧明确报出致命项时出现，点一下去设置页。 */
  .warn {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: none;
    width: 100%;
    padding: 8px var(--pad);
    text-align: left;
    font-size: 12px;
    line-height: 1.35;
    color: var(--now-ink);
    background: var(--accent-soft);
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
    /* 轴到 24:00 就结束，只留一点余量让 24:00 的刻度字完整可读；原来这里是
       40vh 的空白，那是给"拖出底边翻页"留的跑道，手势没了就该去掉。 */
    padding-bottom: 28px;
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
    font-size: 11px;
    color: var(--ink-2);
  }

  .hour .wx {
    position: absolute;
    left: calc(var(--gutter) * -1);
    top: 6px;
    width: 44px;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 2px;
    font-size: 10px;
    color: var(--ink-2);
  }

  .hour.isNow {
    background: var(--now);
    height: 1.5px;
  }

  .hour.isNow .label {
    color: var(--now-ink);
    font-weight: 500;
  }

  .block {
    position: absolute;
    left: 0;
    right: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    padding: 4px 12px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--r-block);
    overflow: hidden;
    text-align: left;
    touch-action: none;
    /* 移动端手势：长按块不能被当成"选文本"或"弹系统菜单"，否则那一下会被
       浏览器吃掉 —— 表现就是块上某片区域按了没反应。 */
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    transition:
      opacity 120ms ease,
      background 120ms ease;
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
    font-size: 11.5px;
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
    gap: 7px;
    width: 100%;
    min-width: 0;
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
    font-size: 10.5px;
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
    font-weight: 500;
    letter-spacing: -0.01em;
    line-height: 1.2;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .block.done {
    opacity: 0.4;
  }

  /* The strike is drawn, not toggled: a completed task gets a line that runs
     left to right in 190ms, so the tap has a visible answer. */
  .block.done .title::after {
    content: '';
    position: absolute;
    left: 0;
    top: 52%;
    width: 100%;
    height: 1.5px;
    border-radius: 1px;
    background: currentColor;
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
    .block.done .title::after {
      animation: none;
      transform: scaleX(1);
    }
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
    color: #fff;
    font-size: 12px;
    font-weight: 600;
    padding: 3px 9px;
    border-radius: 8px;
  }

  .draft {
    position: absolute;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 4px 0 10px;
    background: var(--card);
    border: 1px solid var(--accent);
    border-radius: var(--r-block);
    z-index: 4;
  }

  .draft .hint {
    font-size: 11px;
    color: var(--accent);
    white-space: nowrap;
  }

  .past {
    position: absolute;
    left: calc(var(--gutter) * -1);
    top: 0;
    width: calc(var(--gutter) - 4px);
    z-index: 1;
    background: rgb(23 24 26 / 3%);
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
    font-size: 10.5px;
    font-weight: 600;
    color: var(--now-ink);
    background: var(--paper);
    padding: 0 4px;
    border-radius: 6px;
    white-space: nowrap;
    pointer-events: none;
    z-index: 6;
  }

  .undo {
    position: absolute;
    left: 16px;
    right: 16px;
    bottom: calc(20px + env(safe-area-inset-bottom));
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
    background: rgb(250 250 248 / 60%);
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
    color: #fff;
    font-size: 12px;
    font-weight: 600;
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
    color: #fff;
    font-size: 12px;
    font-weight: 600;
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
    gap: 6px;
    text-align: center;
    pointer-events: none;
  }

  .empty .e1 {
    margin: 0;
    font-size: 15px;
    color: var(--ink-2);
  }

  .empty .e2 {
    margin: 0;
    font-size: 12px;
    color: var(--ink-3);
  }
</style>