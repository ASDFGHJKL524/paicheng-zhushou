<script lang="ts">
  import { durShort } from '../lib/data';
  import { totalsBetween, efficiency, tasksOn, reliableSpent, MIN_EFF_SPENT, type TaskRow } from '../lib/db';
  import Icon from '../lib/Icon.svelte';

  /** 点某一天 → 交回 App，直接跳去那天的时间轴。 */
  let { onPick }: { onPick: (iso: string) => void } = $props();

  const pad = (n: number) => String(n).padStart(2, '0');
  const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  // 周一到周日一列一周；weekOffset=0 是本周，-1 上一周，+1 下一周……
  // 原来 monday/days 是组件初始化时算死的，所以只能看本周。
  const todayDate = new Date();
  const todayIso = isoOf(todayDate);
  const mondayOf = (d: Date) => {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x;
  };
  const addDays = (d: Date, n: number) => {
    const x = new Date(d);
    x.setDate(x.getDate() + n);
    return x;
  };
  const thisMonday = mondayOf(todayDate);
  const todayIndex = (todayDate.getDay() + 6) % 7;
  let weekOffset = $state(0);
  let selected = $state(todayIndex);

  const weekStart = $derived(addDays(thisMonday, weekOffset * 7));
  const days = $derived(
    Array.from({ length: 7 }, (_, i) => {
      const d = addDays(weekStart, i);
      const iso = isoOf(d);
      return {
        iso,
        label: '一二三四五六日'[i],
        isToday: iso === todayIso,
        plannedMin: 0,
        spentMin: 0,
        doneMin: 0,
        effPlanned: 0,
        effSpent: 0,
        effSkipped: 0,
      };
    }),
  );
  let week = $state(days.map((d) => ({ ...d })));

  $effect(() => {
    const ds = days;
    let alive = true;
    // 切周先清成空周，避免旧一周的数字在新日期标题下停留一帧。
    week = ds.map((d) => ({ ...d }));
    void totalsBetween(ds[0].iso, ds[6].iso).then((totals) => {
      if (!alive) return;
      const byDate = new Map(totals.map((t) => [t.date, t]));
      week = ds.map((d) => {
        const t = byDate.get(d.iso);
        return {
          ...d,
          plannedMin: t?.planned ?? 0,
          spentMin: t?.spent ?? 0,
          doneMin: t?.doneMin ?? 0,
          effPlanned: t?.effPlanned ?? 0,
          effSpent: t?.effSpent ?? 0,
          effSkipped: t?.effSkipped ?? 0,
        };
      });
    });
    return () => {
      alive = false;
    };
  });

  const isThisWeek = $derived(weekOffset === 0);
  const weekLabel = $derived(
    weekOffset === 0
      ? '本周'
      : weekOffset === -1
        ? '上周'
        : weekOffset === 1
          ? '下周'
          : `${weekStart.getMonth() + 1}月${weekStart.getDate()}日那周`,
  );
  const weekRange = $derived.by(() => {
    const a = weekStart;
    const b = addDays(weekStart, 6);
    const sameMonth = a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
    const showYearA = a.getFullYear() !== todayDate.getFullYear() || a.getFullYear() !== b.getFullYear();
    const left = `${showYearA ? `${a.getFullYear()}年` : ''}${a.getMonth() + 1}月${a.getDate()}日`;
    const right = sameMonth
      ? `${b.getDate()}日`
      : `${a.getFullYear() !== b.getFullYear() ? `${b.getFullYear()}年` : ''}${b.getMonth() + 1}月${b.getDate()}日`;
    return `${left} – ${right}`;
  });

  function shiftWeek(delta: number) {
    weekOffset += delta;
  }

  function backToThisWeek() {
    weekOffset = 0;
    selected = todayIndex;
  }

  // 柱子画「当天已完成的任务计划量」，高度按本周完成最多的一天归一化（不再用最大
  // 计划量做分母，那样大多数柱子都矮得像小圆点）。计划/完成/用时的绝对数字在
  // 选中日那一行照常给出，柱高只表达相对多少。
  const maxDone = $derived(Math.max(60, ...week.map((w) => w.doneMin)));
  const barPx = (min: number) =>
    min <= 0 ? 0 : Math.max(8, Math.round((min / maxDone) * 96));

  const day = $derived(week[selected]);

  /* ---------- 选中那天的任务 + 每件任务自己的效率 ---------- */
  /**
   * 逐日列表原来写的是"这周七天的计划量"，哥哥说「这些全部删除，它们本来就没有作用，
   * 空出来的地方改为放当日的任务以及每个任务的完成效率」。
   *
   * 单件效率必须和全天/全周同一套口径（`accumulateInto`）：可信（`reliableSpent`：
   * 实测，或推算里不提前、不迟补、不超 sanity）且用时 ≥ 5 分钟才算，否则显示 "—"。
   * 原来这里自己写了半套判据（只查提前/过短，没查可靠性和迟补），结果同一件任务
   * 在日效率里被剔掉、在下面的列表里却显示一个效率 —— 两处对不上。
   */
  let dayTasks = $state<TaskRow[]>([]);
  $effect(() => {
    let alive = true;
    const iso = day.iso;
    dayTasks = [];
    void tasksOn(iso).then((rows) => {
      if (!alive) return;
      dayTasks = rows;
    });
    return () => {
      alive = false;
    };
  });

  const taskEff = (t: TaskRow): number | null => {
    if (!t.done || t.estMin <= 0) return null;
    if (!reliableSpent(t)) return null;
    if (t.spentMin < MIN_EFF_SPENT) return null;
    return clampPct(efficiency({ effPlanned: t.estMin, effSpent: t.spentMin }));
  };

  const hhmm = (min: number) => `${pad(Math.floor(min / 60) % 24)}:${pad(min % 60)}`;
  const weekPlanned = $derived(week.reduce((a, w) => a + w.plannedMin, 0));
  const weekDone = $derived(week.reduce((a, w) => a + w.doneMin, 0));

  /**
   * 本周效率 = 本周所有「能算的」任务合计：总计划 ÷ 总用时。
   * 加权而不是简单平均 —— 一件 3 小时的任务做慢了，该盖过三件 10 分钟的做快了。
   */
  const weekEffPlanned = $derived(week.reduce((a, w) => a + w.effPlanned, 0));
  const weekEffSpent = $derived(week.reduce((a, w) => a + w.effSpent, 0));
  const weekEffSkipped = $derived(week.reduce((a, w) => a + w.effSkipped, 0));
  const weekEff = $derived(
    efficiency({ effPlanned: weekEffPlanned, effSpent: weekEffSpent }),
  );

  /** 选中那天的效率。口径和周效率完全一样（同一批 effPlanned / effSpent），只是范围是一天。 */
  const dayEff = $derived(efficiency({ effPlanned: day.effPlanned, effSpent: day.effSpent }));

  /**
   * 展示封顶 50%–400%：再离谱的数会让人怀疑整页，而不是怀疑某件任务。
   * 日和周共用这一份，免得两处算出不同的夹取范围。
   */
  const clampPct = (v: number | null): number | null =>
    v === null ? null : Math.round(Math.min(4, Math.max(0.5, v)) * 100);
  const isClamped = (v: number | null): boolean => v !== null && (v > 4 || v < 0.5);

  const effShown = $derived(clampPct(weekEff));
  const effClamped = $derived(isClamped(weekEff));
  const dayEffShown = $derived(clampPct(dayEff));
  const dayEffClamped = $derived(isClamped(dayEff));

  /**
   * 点柱子 = **只选中**，不跳走。
   *
   * 原来点柱子会直接跳到那天的时间轴，但日效率需要"在统计页里切选中日"，
   * 跳走就没法看了。现在：点一下选中（下面日效率跟着变），下面的列表行才负责跳转。
   */
  /**
   * 拖动结束后浏览器会给松手位置补一个 click（落在某根柱子上），把刚拖到的日子覆盖掉。
   * 实测：只拖了 8px 也会被覆盖成"手指松开处那一根"，所以必须在**捕获阶段**吞掉 ——
   * 只靠 select() 里的时间判断拦不住（click 落点不经过 select）。
   */
  function swallowClickAfterDrag(e: MouseEvent) {
    if (Date.now() - lastDragEnd < 600) {
      e.stopPropagation();
      e.preventDefault();
    }
  }

  function select(i: number) {
    // 拖动结束后浏览器还会补一个 click 落在起点那根柱子上 —— 它会把刚拖到的日子覆盖掉，
    // 表现就是"松手后又跳回去了"。拖动后 250ms 内的 click 一律不理。
    if (Date.now() - lastDragEnd < 600) return;
    selected = i;
  }

  /** 点列表行：既选中，也跳去那天（这是原本就有的"去这天"入口，保留）。 */
  function openDay(i: number) {
    selected = i;
    onPick(week[i].iso);
  }

  /* ---------- 柱子区：跟手拖动 + 松手吸附到最近的一天 ---------- */
  /**
   * 哥哥要的效果：「跟手拖动 + 吸附到某天」，始终只显示本周七天。
   *
   * 做法：拖动时整排柱子跟着手指位移（最多 ±26px，像橡皮筋），同时**选中高亮实时跟着
   * 手指走**；松手时吸附到最近的那一天，位移回弹到 0。
   *
   * 仍然只认横向：|dx| 要压过 |dy|，纵向一律交给外层（上滑退出统计页）。
   */
  const DRAG_MAX = 26;
  /** 手指横移多少像素换一天：一天大约占 (宽度 / 7)。 */
  const DAY_PITCH = 44;
  let chartSwipe: { x: number; y: number; base: number } | null = null;
  let dragX = $state(0);
  let dragAxis = $state<'x' | null>(null);
  let lastDragEnd = 0;

  function chartDown(e: TouchEvent) {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    chartSwipe = { x: t.clientX, y: t.clientY, base: selected };
    dragX = 0;
    dragAxis = null;
  }

  function chartMove(e: TouchEvent) {
    const s = chartSwipe;
    if (!s || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    // 先判走向：纵向明显更大就不接管，免得抢滚动/退出。
    if (dragAxis === null) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      dragAxis = Math.abs(dx) > Math.abs(dy) ? 'x' : null;
      if (dragAxis === null) return;
    }
    // 橡皮筋：越界越拖不动。
    const over = dragX > DRAG_MAX || dragX < -DRAG_MAX;
    dragX = Math.max(-DRAG_MAX * 1.4, Math.min(DRAG_MAX * 1.4, dx * (over ? 0.25 : 0.6)));
    // 高亮实时跟手
    const shift = Math.round(-dx / DAY_PITCH);
    selected = Math.max(0, Math.min(week.length - 1, s.base + shift));
  }

  function chartUp() {
    const dragged = dragAxis === 'x';
    if (!chartSwipe) return;
    chartSwipe = null;
    dragAxis = null;
    dragX = 0; // 吸附：回弹到列位，选中日已经跟过来了
    if (dragged) lastDragEnd = Date.now();
  }
</script>

<div class="wrap">
  <nav class="weeknav" aria-label="统计周切换">
    <button class="weekbtn" type="button" aria-label="上一周" onclick={() => shiftWeek(-1)}>
      <Icon name="chevron-left" size={18} />
    </button>
    <div class="weekmid">
      <span class="weekrange num">{weekRange}</span>
      {#if !isThisWeek}
        <button class="weekback" type="button" onclick={backToThisWeek}>回到本周</button>
      {/if}
    </div>
    <button class="weekbtn" type="button" aria-label="下一周" onclick={() => shiftWeek(1)}>
      <Icon name="chevron-right" size={18} />
    </button>
  </nav>

  <!-- 深墨主卡：本周计划量是唯一主角，用时退到右上角。 -->
  <section class="hero">
    <div class="hero-top">
      <span class="hero-label">{weekLabel}已排</span>
      <span class="hero-side num">用时 {durShort(weekEffSpent)}</span>
    </div>
    <div class="hero-num num">{durShort(weekPlanned)}</div>
    <div class="hero-foot">
      <span class="hero-done num">已完成 {durShort(weekDone)}</span>
      {#if weekPlanned > 0}
        <span class="hero-track" aria-hidden="true">
          <span
            class="hero-fill"
            style:width="{Math.min(100, Math.round((weekDone / weekPlanned) * 100))}%"
          ></span>
        </span>
      {/if}
    </div>
  </section>

  <div
    class="chart"
    class:dragging={dragAxis === 'x'}
    style:transform="translateX({dragX}px)"
    ontouchstart={chartDown}
    ontouchmove={chartMove}
    ontouchend={chartUp}
    ontouchcancel={chartUp}
    onclickcapture={swallowClickAfterDrag}
  >
    {#each week as w, i (w.iso)}
      <button
        class="col"
        class:on={i === selected}
        onclick={() => select(i)}
        aria-label={`周${w.label}，计划 ${durShort(w.plannedMin)}`}
        aria-pressed={i === selected}
      >
        <span class="barwrap">
          {#if w.doneMin > 0}
            <span
              class="bar"
              style:height="{barPx(w.doneMin)}px"
              style:--i="{i}"
            ></span>
          {/if}
        </span>
        <span class="lb num">{w.label}</span>
      </button>
    {/each}
  </div>

  <section class="panel">
  <div class="dayrow">
    <span class="m-label day-name">周{day.label}</span>
    <span class="m-meta num">
      计划 {durShort(day.plannedMin)} · 完成 {durShort(day.doneMin)}
      {#if day.spentMin > 0}· 用时 {durShort(day.spentMin)}{/if}
    </span>
  </div>

  <div class="pair">
    <div class="cell">
      <span class="m-label">{weekLabel}效率</span>
      {#if effShown === null}
        <span class="m-value num dim">—</span>
      {:else}
        <span class="m-value num" class:warn={effShown < 100}>{effShown}<small>%</small></span>
      {/if}
    </div>
    <span class="pair-divider" aria-hidden="true"></span>
    <div class="cell">
      <span class="m-label">当日效率</span>
      {#if dayEffShown === null}
        <span class="m-value num dim">—</span>
      {:else}
        <span class="m-value num" class:warn={dayEffShown < 100}>{dayEffShown}<small>%</small></span>
      {/if}
    </div>
  </div>

  <!-- 口径写在数字下面一行，其余（封顶、未计入）只在真的发生时出现。 -->
  <p class="m-sub num">
    {#if weekEff === null}
      {weekLabel}还没有能算效率的任务
    {:else}
      可算效率的任务：计划 {durShort(weekEffPlanned)} ÷ 用时 {durShort(weekEffSpent)}
      {#if effClamped}（实际 {Math.round(weekEff * 100)}%，显示已封顶）{/if}
    {/if}
    {#if weekEffSkipped > 0} · {weekEffSkipped} 件未计入{/if}
  </p>

  {#if dayEffClamped || day.effSkipped > 0}
    <p class="m-sub num">
      {#if dayEffClamped}当日实际 {Math.round((dayEff ?? 0) * 100)}%，显示已封顶{/if}
      {#if day.effSkipped > 0}{dayEffClamped ? ' · ' : ''}{day.effSkipped} 件未计入{/if}
    </p>
  {/if}

  <ul class="tasks">
    {#each dayTasks as t (t.id)}
      {@const e = taskEff(t)}
      <li class:done={t.done}>
        <button onclick={() => onPick(day.iso)}>
          <span class="k num">{hhmm(t.startMin)}</span>
          <span class="tt">{t.title}</span>
          <span class="e num" class:dim={e === null} class:warn={e !== null && e < 100}>
            {e === null ? '—' : `${e}%`}
          </span>
        </button>
      </li>
    {:else}
      <li class="empty">这天还没有任务</li>
    {/each}
  </ul>
  </section>
</div>

<style>
  .wrap {
    flex: 1;
    min-height: 0;
    padding: 8px var(--pad) 24px;
    overflow-y: auto;
  }

  .chart {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 8px;
    /* 100 柱位 + 8 间距 + 星期的字高，留够，不然标签会被挤出去。 */
    height: 124px;
    /* 横向手势归自己（切选中日），纵向留给滚动/退出。 */
    touch-action: pan-y;
    /* 跟手拖动时整排位移，松手回弹；只动 transform，不触发布局。 */
    transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
    will-change: transform;
  }

  .chart.dragging {
    transition: none;
  }

  .col {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    height: 100%;
    border-radius: 8px;
    /* 选中的那天只把星期字加重加色。**不给未选中的柱子降透明度**：
       那是在用选中态压数据，没选中的日子会看起来像失效了。 */
    transition: opacity 180ms ease;
  }

  /* 柱位：固定 100px 高，柱子从这里往上量。
     **必须 flex: none**：放任压缩的话它会被压到 94px。 */
  .barwrap {
    position: relative;
    flex: none;
    display: flex;
    align-items: flex-end;
    width: 100%;
    height: 100px;
  }

  .bar {
    position: relative;
    display: block;
    width: 16px;
    margin: 0 auto;
    border-radius: 5px;
    /* 实心蓝 = 已完成量。没有"剩余"那一段，所以不会被读成进度条。 */
    background: var(--accent);
    transform-origin: bottom center;
    /* 进页面时一根一根长出来，而不是整片同时出现。 */
    animation: bar-in 380ms cubic-bezier(0.22, 1, 0.36, 1) both;
    animation-delay: calc(var(--i, 0) * 26ms);
    transition: height 340ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  @keyframes bar-in {
    from {
      transform: scaleY(0.04);
    }
  }

  .lb {
    font-size: 11px;
    color: var(--ink-3);
  }

  .col.on .lb {
    color: var(--ink);
    font-weight: 500;
  }

  /* — 指标组：标签在左、数字在右，两个百分比竖着对齐成一列 — */
  /* 当日那行元信息：日名 + 计划/完成/用时，一行说完。 */
  .dayrow {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    margin-top: 18px;
    padding-top: 16px;
    border-top: 1px solid var(--line);
  }

  /* 本周效率 / 当日效率 并排：同一个指标的两个范围，左右各一半。 */
  .pair {
    display: flex;
    gap: 16px;
    margin-top: 14px;
  }

  .cell {
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex: 1;
    min-width: 0;
  }

  .m-label {
    font-size: 12px;
    color: var(--ink-3);
  }

  /* 这一行说的是哪天：给它主语的分量。 */
  .m-label.day-name {
    font-size: 14px;
    font-weight: 500;
    color: var(--ink);
  }

  .m-meta {
    font-size: 12px;
    color: var(--ink-3);
    text-align: right;
  }

  /* 两列同档：并排的数字必须一样大，否则会被读成主次。 */
  .m-value {
    font-size: var(--t-num);
    font-weight: 500;
    letter-spacing: -0.03em;
    line-height: 1;
  }

  .m-value small {
    font-size: var(--t-sub);
    font-weight: 400;
    letter-spacing: 0;
    margin-left: 1px;
  }

  /* 低于 100% = 比计划慢，用红线那个红，和负载"满"同一支。 */
  .m-value.warn {
    color: var(--load-full);
  }

  .m-value.dim {
    color: var(--ink-3);
    font-weight: 400;
  }

  .m-sub {
    margin: 0;
    font-size: 12px;
    color: var(--ink-3);
    line-height: 1.5;
  }

  ul {
    margin: 18px 0 0;
    padding: 0;
    list-style: none;
    border-top: 1px solid var(--line);
  }

  li {
    border-bottom: 1px solid var(--line);
  }

  /* 时间 / 任务名 / 这件任务自己的效率。 */
  li button {
    display: grid;
    grid-template-columns: 44px 1fr 48px;
    align-items: center;
    gap: 10px;
    width: 100%;
    height: 44px;
    padding: 0 8px;
    border-radius: 8px;
    text-align: left;
  }

  .k {
    font-size: 12px;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
  }

  .tt {
    font-size: 14px;
    color: var(--ink);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* 已完成的任务：名字压灰、整行一条线划掉（和日视图、月历页同一口径）。 */
  li.done .tt,
  li.done .k {
    color: var(--ink-3);
  }

  /* 和月历页同一个口径：时间划一条、标题划一条，数字不划 */
  li.done .k {
    text-decoration: line-through;
    text-decoration-thickness: 1px;
  }

  li.done .tt {
    position: relative;
    /* 网格的中列是 1fr，不收缩就等于把删除线从任务名一路划到效率列。 */
    justify-self: start;
    max-width: 100%;
  }

  li.done .tt::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    height: 1px;
    border-radius: 1px;
    background: currentColor;
    opacity: 0.55;
  }

  /* 行尾的效率：固定宽度右对齐，一列数字竖着扫。 */
  .e {
    text-align: right;
    font-size: 12px;
    font-weight: 500;
    color: var(--ink-2);
  }

  .e.warn {
    color: var(--load-full);
  }

  .e.dim {
    color: var(--ink-3);
    font-weight: 400;
  }

  li.empty {
    padding: 0 8px;
    height: 44px;
    display: flex;
    align-items: center;
    font-size: 12px;
    color: var(--ink-3);
  }

  /* ---------- 重塑：深墨主卡 + 白卡明细 ---------- */
  .wrap {
    padding: 6px var(--pad) 32px;
  }

  .hero {
    padding: 18px 20px 16px;
    border-radius: 24px;
    background: var(--hero-bg);
    color: var(--hero-ink);
    box-shadow: 0 18px 36px -26px rgb(15 25 44 / 55%);
  }

  .hero-top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }

  .hero-label {
    font-size: var(--t-sub);
    color: var(--hero-muted);
    letter-spacing: 0.04em;
  }

  .hero-side {
    font-size: var(--t-sub);
    color: var(--hero-muted);
  }

  .hero-num {
    margin-top: 8px;
    font-size: 40px;
    font-weight: 600;
    letter-spacing: -0.035em;
    line-height: 1.05;
  }

  .hero-foot {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 14px;
  }

  .hero-done {
    flex: none;
    font-size: var(--t-micro);
    color: var(--hero-muted);
  }

  .hero-track {
    flex: 1;
    height: 4px;
    border-radius: var(--r-pill);
    background: var(--hero-track);
    overflow: hidden;
  }

  .hero-fill {
    display: block;
    height: 100%;
    border-radius: var(--r-pill);
    background: var(--hero-fill);
    transition: width 320ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .chart {
    margin-top: 18px;
    padding: 0 2px;
    height: 124px;
  }

  .barwrap {
    height: 96px;
  }

  .bar {
    width: 20px;
    border-radius: 8px;
    background: var(--accent);
  }

  .col.on .bar {
    background: var(--accent-ink);
  }

  .lb {
    font-size: var(--t-sub);
    color: var(--ink-3);
  }

  .col.on .lb {
    color: var(--accent-ink);
    font-weight: 600;
  }

  .panel {
    margin-top: 16px;
    padding: 16px 16px 6px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 22px;
    box-shadow: var(--shadow-card);
  }

  .dayrow {
    margin-top: 0;
    padding-top: 0;
    border-top: 0;
    gap: 8px;
  }

  .m-label.day-name {
    font-size: 20px;
    font-weight: 600;
    letter-spacing: -0.02em;
  }

  .m-meta {
    font-size: var(--t-micro);
    color: var(--ink-3);
  }

  .pair {
    margin-top: 14px;
    gap: 0;
    align-items: stretch;
  }

  .pair-divider {
    flex: none;
    width: 1px;
    margin: 2px 16px;
    background: var(--line);
  }

  .cell {
    gap: 6px;
  }

  .m-label {
    font-size: var(--t-micro);
    color: var(--ink-3);
  }

  .m-value {
    font-size: 28px;
    font-weight: 600;
    letter-spacing: -0.03em;
  }

  .m-value small {
    font-size: var(--t-sub);
    font-weight: 500;
    margin-left: 2px;
  }

  .m-value.warn {
    color: var(--now-ink);
  }

  .m-sub {
    margin-top: 10px;
    font-size: var(--t-micro);
    color: var(--ink-3);
    line-height: 1.55;
  }

  .tasks {
    margin: 14px 0 0;
    border-top: 1px solid var(--line);
  }

  .tasks li:last-child {
    border-bottom: none;
  }

  .tasks li button {
    grid-template-columns: 44px 1fr 48px;
    gap: 8px;
    height: 46px;
    padding: 0 2px;
    border-radius: 10px;
  }

  .tasks li button:active {
    background: var(--accent-soft);
  }

  .k {
    font-size: var(--t-sub);
    color: var(--ink-3);
  }

  .tt {
    font-size: var(--t-body);
    font-weight: 500;
  }

  .e {
    font-size: var(--t-sub);
    font-weight: 600;
    color: var(--ink-2);
  }

  .e.warn {
    color: var(--now-ink);
  }

  .e.dim {
    color: var(--ink-3);
    font-weight: 400;
  }

  .tasks li.empty {
    padding: 0 2px;
    height: 46px;
    font-size: var(--t-sub);
  }

  /* 周切换：两侧 44px 圆钮保持和 Dock 同一套纸面/描边/浅蓝按压反馈。 */
  .weeknav {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 10px;
  }

  .weekbtn {
    flex: none;
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 1px solid var(--line);
    border-radius: 50%;
    background: var(--card);
    color: var(--ink-2);
    box-shadow: var(--shadow-card);
    -webkit-tap-highlight-color: transparent;
  }

  .weekbtn:active {
    background: var(--accent-soft);
    color: var(--accent-ink);
  }

  .weekmid {
    flex: 1;
    min-width: 0;
    min-height: 44px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    line-height: 1.2;
  }

  .weekrange {
    font-size: var(--t-sub);
    font-weight: 600;
    color: var(--ink);
    white-space: nowrap;
  }

  .weekback {
    border: 0;
    padding: 5px 12px;
    min-height: 32px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent-ink);
    font-size: var(--t-micro);
    font-weight: 600;
    -webkit-tap-highlight-color: transparent;
  }

  .weekback:active {
    opacity: 0.72;
  }

  /* 柱底基线：只有少数几天有完成量时，这条细线把“没有柱子”读成 0，而不是空白。 */
  .chart {
    position: relative;
  }

  .chart::before {
    content: '';
    position: absolute;
    left: 4px;
    right: 4px;
    bottom: 25px;
    height: 1px;
    background: var(--line);
    opacity: 0.8;
    pointer-events: none;
  }
</style>
