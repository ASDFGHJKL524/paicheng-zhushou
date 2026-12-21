<script lang="ts">
  import { durShort, fmt } from '../lib/data';
  import { settings } from '../lib/settings.svelte';
  import { loadByDayOfMonth, tasksOn, getDay, type TaskRow } from '../lib/db';
  import Icon from '../lib/Icon.svelte';
  import { today } from '../lib/today.svelte';
  import { ensureHolidayYear, holidayInfo } from '../lib/holiday.svelte';

  let {
    iso,
    year,
    month,
    onPick,
    onSelect,
    onShift,
    onShiftDay,
    onOpenTask,
  }: {
    iso: string;
    year: number;
    /** 0-based, same as `Date` — App hands over `date.getMonth()`. */
    month: number;
    onPick: (day: number) => void;
    onSelect?: (day: number) => void;
    onShift: (delta: number) => void;
    /** 在下半部分当日议程横滑时按天换日；不传则退回整月 onShift。 */
    onShiftDay?: (delta: number) => void;
    onOpenTask?: (day: number, taskId: string) => void;
  } = $props();

  const pad = (n: number) => String(n).padStart(2, '0');
  const isoOfDay = (d: number) => `${year}-${pad(month + 1)}-${pad(d)}`;
  const WEEK = '一二三四五六日';

  // 网格跟着 `date` 走，不再读模块加载时算好的那个月：换月时格子、今天标记、
  // 选中日全部重算（原来读 `MONTH` 常量，所以左右滑只改了标题）。
  const daysInMonth = $derived(new Date(year, month + 1, 0).getDate());
  const firstWeekdayIndex = $derived((new Date(year, month, 1).getDay() + 6) % 7);
  const cells = $derived.by(() => {
    const out: (number | null)[] = [
      ...Array.from({ length: firstWeekdayIndex }, () => null),
      ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
    ];
    while (out.length % 7 !== 0) out.push(null);
    return out;
  });

  // 只有正在看的这一个月才有"今天"；`today` 是活的，跨零点自己会翻。
  const todayDay = $derived(
    today.iso.startsWith(`${year}-${pad(month + 1)}-`) ? Number(today.iso.slice(-2)) : 0,
  );

  const sel = $derived(iso.startsWith(`${year}-${pad(month + 1)}-`) ? Number(iso.slice(-2)) : 1);
  const selWeek = $derived(WEEK[(new Date(year, month, sel).getDay() + 6) % 7]);

  let loads = $state<Record<number, number>>({});
  let dayTasks = $state<TaskRow[]>([]);
  let city = $state<string | undefined>(undefined);

  $effect(() => {
    const y = year;
    const m = month;
    let alive = true;
    void ensureHolidayYear(y);
    void loadByDayOfMonth(y, m).then((v) => {
      if (alive) loads = v;
    });
    return () => {
      alive = false;
    };
  });

  $effect(() => {
    const key = isoOfDay(sel);
    let alive = true;
    void Promise.all([tasksOn(key), getDay(key)]).then(([rows, facts]) => {
      if (!alive) return;
      dayTasks = rows;
      city = facts?.city;
    });
    return () => {
      alive = false;
    };
  });

  const loadOf = (d: number) => loads[d] ?? 0;

  /**
   * 月历忙闲五档（按当天已排时长 / 一天预算）：
   *   空闲 free（无安排）→ 空心环
   *   轻闲 light（< 40%）→ 青绿
   *   适中 normal（40%–70%）→ 主蓝
   *   较满 busy（70%–100%）→ 琥珀
   *   超载 over（> 100%）→ 朱红
   * 颜色只落在 7px 的小圆点上，格子本身保持安静；图例放在网格与议程卡之间。
   */
  type LoadLevel = 'free' | 'light' | 'normal' | 'busy' | 'over';
  const LEVEL_LABEL: Record<LoadLevel, string> = {
    free: '空闲',
    light: '轻闲',
    normal: '适中',
    busy: '较满',
    over: '超载',
  };
  const LEGEND: { level: LoadLevel; label: string }[] = [
    { level: 'free', label: '空闲' },
    { level: 'light', label: '轻闲' },
    { level: 'normal', label: '适中' },
    { level: 'busy', label: '较满' },
    { level: 'over', label: '超载' },
  ];
  function levelOf(d: number): LoadLevel {
    const load = loadOf(d);
    if (load <= 0) return 'free';
    if (settings.dayBudget <= 0) return 'normal';
    const ratio = load / settings.dayBudget;
    if (ratio > 1) return 'over';
    if (ratio >= 0.7) return 'busy';
    if (ratio >= 0.4) return 'normal';
    return 'light';
  }
  const selLevel = $derived(levelOf(sel));
  const selPct = $derived(
    settings.dayBudget > 0 ? Math.min(100, Math.round((loadOf(sel) / settings.dayBudget) * 100)) : 0,
  );

  const holidayByDay = $derived.by(() => {
    const m = new Map<number, ReturnType<typeof holidayInfo>>();
    for (let d = 1; d <= daysInMonth; d++) {
      m.set(d, holidayInfo(isoOfDay(d)));
    }
    return m;
  });

  const selectedHoliday = $derived(holidayInfo(isoOfDay(sel)));

  let touch: { x: number; y: number; dayZone: boolean } | null = null;
  let suppressClick = false;
  let suppressTimer = 0;
</script>

<div
  class="wrap"
  onpointerdown={(e) => {
    const target = e.target as HTMLElement | null;
    const agendaEl = e.currentTarget.querySelector('.agenda') as HTMLElement | null;
    const agendaRect = agendaEl?.getBoundingClientRect();
    // 从议程卡或它下方的下半屏空白起手，都算“当日任务区”；上半日期网格/图例仍算换月区。
    const dayZone =
      !!target?.closest('.agenda') ||
      (!!agendaRect && e.clientY >= agendaRect.top - 12);
    touch = { x: e.clientX, y: e.clientY, dayZone };
  }}
  onpointerup={(e) => {
    if (!touch) return;
    const dx = e.clientX - touch.x;
    const dy = e.clientY - touch.y;
    const start = touch;
    touch = null;
    if (Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      const delta = dx < 0 ? 1 : -1;
      if (start.dayZone && onShiftDay) onShiftDay(delta);
      else onShift(delta);
      // 横滑松手时浏览器可能在任务/摘要按钮上补一次 click；吞掉，避免换日后误开任务。
      suppressClick = true;
      window.clearTimeout(suppressTimer);
      suppressTimer = window.setTimeout(() => {
        suppressClick = false;
      }, 350);
    }
  }}
  onclickcapture={(e) => {
    if (!suppressClick) return;
    e.stopPropagation();
    e.preventDefault();
    suppressClick = false;
    window.clearTimeout(suppressTimer);
  }}
  role="presentation"
>
  <div class="weekdays">
    {#each ['一', '二', '三', '四', '五', '六', '日'] as d, wi (d)}
      <span class:we={wi >= 5}>{d}</span>
    {/each}
  </div>

  <div class="grid">
    {#each cells as day, i (i)}
      {#if day === null}
        <span class="cell empty"></span>
      {:else}
        <button
          class="cell"
          class:we={i % 7 >= 5}
          class:today={day === todayDay}
          class:selected={day === sel}
          aria-label={`${month + 1}月${day}日 周${WEEK[i % 7]}，${LEVEL_LABEL[levelOf(day)]}`}
          aria-pressed={day === sel}
          onclick={() => {
            // 月历格只选中并看下方当天议程；要进时间轴点下面的摘要行/箭头。
            if (onSelect) onSelect(day);
            else onPick(day);
          }}
        >
          <span class="num d">{day}</span>
          {#if holidayByDay.get(day)?.badge}
            <span
              class="hmark {holidayByDay.get(day)?.kind}"
              title={holidayByDay.get(day)?.name ?? ''}
            >{holidayByDay.get(day)?.badge}</span>
          {/if}
          <span
            class="dot {levelOf(day)}"
            aria-hidden="true"
          ></span>
        </button>
      {/if}
    {/each}
  </div>

  <div
    class="legend"
    role="list"
    aria-label="月历忙闲图例"
  >
    <span class="lg-cap">忙闲</span>
    {#each LEGEND as item (item.level)}
      <span
        class="lg"
        role="listitem"
      ><i class="ld {item.level}"></i>{item.label}</span>
    {/each}
  </div>

  <section class="agenda">
    <button
      class="sum"
      onclick={() => onPick(sel)}
    >
      <span class="sum-lead">
        <span class="num s1">{sel}日</span>
        <span class="s0">周{selWeek}</span>
        {#if selectedHoliday.badge}
          <span class="hpill {selectedHoliday.kind}">
            {selectedHoliday.badge}{#if selectedHoliday.name} · {selectedHoliday.name}{/if}
          </span>
        {/if}
      </span>
      <span class="sum-trail">
        {#if loadOf(sel) === 0}
          <span class="s2">未安排</span>
        {:else}
          <span class="s2 num">已排 {durShort(loadOf(sel))}</span>
          <span class="s3 num">/ {durShort(settings.dayBudget)}</span>
        {/if}
        <Icon
          name="chevron-right"
          size={15}
        />
      </span>
    </button>

    {#if loadOf(sel) > 0}
      <div
        class="loadbar"
        role="presentation"
      >
        <span
          class="fill {selLevel}"
          style:width="{selPct}%"
        ></span>
      </div>
    {/if}

    {#if dayTasks.length}
      <ul>
        {#each dayTasks as t (t.id)}
          <li class:done={t.done}>
            <button
              class="task"
              type="button"
              aria-label={`在时间轴查看 ${fmt(t.startMin)} ${t.title}`}
              onclick={() => onOpenTask?.(sel, t.id)}
            >
              <span class="num t">{fmt(t.startMin)}</span>
              <span class="tt"><span class="txi">{t.title}</span></span>
              <span class="num d2">{durShort(t.estMin)}</span>
              <Icon name="chevron-right" size={13} />
            </button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="none">这天还没有安排</p>
    {/if}
  </section>
</div>

<style>
  .wrap {
    flex: 1;
    min-height: 0;
    padding: 4px var(--pad) 0;
    touch-action: pan-y;
    overflow-y: auto;
    padding-bottom: 32px;
  }

  .weekdays {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    padding: 2px 0 8px;
    font-size: var(--t-sub);
    color: var(--ink-3);
    text-align: center;
    letter-spacing: 0.04em;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 2px 0;
  }

  .cell {
    position: relative;
    height: 46px;
    border-radius: 14px;
    display: flex;
    justify-content: center;
    padding-top: 8px;
    font-size: var(--t-title);
    font-weight: 500;
    color: var(--ink);
    -webkit-tap-highlight-color: transparent;
    transition: background-color 0.15s ease;
  }

  .cell.empty {
    pointer-events: none;
  }

  /* 周末只做轻量字色提示，不再逐格贴“休”；法定休/班标记才是特殊安排。 */
  .cell.we .num {
    color: var(--ink-3);
  }

  .cell:active {
    background: var(--accent-soft);
  }

  .cell.selected {
    background: var(--accent-soft);
  }

  /* 今天：把数字染成强调色；选中态另由浅蓝底说明。不再给格子套描边框。 */
  .cell.today .d,
  .cell.selected .d {
    color: var(--accent-ink);
    font-weight: 600;
  }

  .cell .dot {
    position: absolute;
    left: 50%;
    bottom: 6px;
    transform: translateX(-50%);
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--load-normal);
  }

  .cell .dot.free {
    background: transparent;
    box-shadow: inset 0 0 0 1.5px var(--load-free);
  }

  .cell .dot.light {
    background: var(--load-light);
  }

  .cell .dot.normal {
    background: var(--load-normal);
  }

  .cell .dot.busy {
    background: var(--load-busy);
  }

  .cell .dot.over {
    background: var(--load-over);
  }

  /* 选中日只换格子底色，圆点保留忙闲档位色，不让"选中蓝"把负载语义盖掉。 */
  .cell.selected .dot.free {
    box-shadow: inset 0 0 0 1.5px var(--accent-ink);
    opacity: 0.55;
  }

  .hmark {
    position: absolute;
    top: 4px;
    right: 2px;
    font-size: var(--t-micro);
    line-height: 1;
    font-weight: 600;
    pointer-events: none;
  }

  .hmark.holiday {
    color: var(--now-ink);
  }

  .hmark.work {
    color: var(--ink-3);
  }

  .legend {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 9px 4px 0;
    font-size: var(--t-micro);
    line-height: 1;
    color: var(--ink-3);
    white-space: nowrap;
  }

  .legend .lg-cap {
    margin-right: auto;
    font-weight: 600;
    letter-spacing: 0.08em;
  }

  .legend .lg {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .legend .ld {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--load-normal);
  }

  .legend .ld.free {
    background: transparent;
    box-shadow: inset 0 0 0 1.5px var(--load-free);
  }

  .legend .ld.light {
    background: var(--load-light);
  }

  .legend .ld.normal {
    background: var(--load-normal);
  }

  .legend .ld.busy {
    background: var(--load-busy);
  }

  .legend .ld.over {
    background: var(--load-over);
  }

  .agenda {
    margin-top: 12px;
    padding: 10px 16px 6px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 22px;
    box-shadow: var(--shadow-card);
  }

  .sum {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    padding: 4px 0 10px;
    text-align: left;
    border-radius: var(--r-input);
    -webkit-tap-highlight-color: transparent;
  }

  .sum:active {
    opacity: 0.72;
  }

  .sum-lead {
    display: flex;
    align-items: baseline;
    gap: 8px;
    flex: 1 1 auto;
    min-width: 0;
    white-space: nowrap;
  }

  .sum-trail {
    display: inline-flex;
    align-items: baseline;
    gap: 4px;
    flex: none;
    color: var(--ink-3);
    white-space: nowrap;
  }

  .s1 {
    font-size: var(--t-num);
    font-weight: 600;
    letter-spacing: -0.02em;
    line-height: 1.1;
  }

  .s0 {
    font-size: var(--t-sub);
    color: var(--ink-3);
  }

  .hpill {
    align-self: center;
    font-size: var(--t-micro);
    line-height: 1;
    padding: 4px 8px;
    border-radius: var(--r-pill);
    max-width: 112px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .hpill.holiday {
    color: var(--now-ink);
    background: var(--danger-soft);
  }

  .hpill.work {
    color: var(--ink-2);
    background: var(--bar-track);
  }

  .s2 {
    font-size: var(--t-sub);
    color: var(--ink-2);
  }

  .s3 {
    font-size: var(--t-micro);
    color: var(--ink-3);
  }

  .loadbar {
    height: 4px;
    border-radius: var(--r-pill);
    background: var(--bar-track);
    overflow: hidden;
    margin: 0 0 8px;
  }

  .loadbar .fill {
    display: block;
    height: 100%;
    border-radius: var(--r-pill);
    background: var(--accent);
    transition: width 260ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .loadbar .fill.busy {
    background: var(--load-busy);
  }

  .loadbar .fill.light {
    background: var(--load-light);
  }

  .loadbar .fill.free {
    background: var(--load-free);
  }

  .loadbar .fill.over {
    background: var(--load-over);
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    position: relative;
    display: flex;
    align-items: center;
    height: 46px;
    border-bottom: 1px solid var(--line);
  }

  li:last-child {
    border-bottom: none;
  }

  li .task {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 2px;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    -webkit-tap-highlight-color: transparent;
  }

  li .task:active {
    background: var(--accent-soft);
  }

  li .task > :global(svg) {
    flex: none;
    color: var(--ink-3);
    opacity: 0.7;
  }

  /* 已完成：把任务本身划掉 —— 时间划一条、标题划一条，**数字（时长）不划**。 */
  li.done .t {
    text-decoration: line-through;
    text-decoration-color: currentColor;
    text-decoration-thickness: 1px;
  }

  /* 划在文字本身上（.txi 只有文字那么宽），不是划在 1fr 的格子上 */
  li.done .txi {
    text-decoration: line-through;
    text-decoration-thickness: 1px;
  }

  li.done,
  li.done .t,
  li.done .tt,
  li.done .d2 {
    color: var(--ink-3);
  }

  li .t {
    flex: none;
    width: 42px;
    font-size: var(--t-sub);
    color: var(--ink-3);
  }

  li .tt {
    flex: 1;
    font-size: var(--t-body);
    font-weight: 500;
    color: var(--ink);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  li .d2 {
    font-size: var(--t-sub);
    color: var(--ink-3);
  }

  .none {
    margin: 4px 0 12px;
    font-size: var(--t-sub);
    color: var(--ink-3);
  }
</style>
