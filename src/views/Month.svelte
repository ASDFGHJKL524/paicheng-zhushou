<script lang="ts">
  import { durShort, fmt } from '../lib/data';
  import { settings } from '../lib/settings.svelte';
  import { loadByDayOfMonth, tasksOn, getDay, type TaskRow } from '../lib/db';
  import Icon from '../lib/Icon.svelte';
  import { today } from '../lib/today.svelte';

  let {
    iso,
    year,
    month,
    onPick,
    onShift,
  }: {
    iso: string;
    year: number;
    /** 0-based, same as `Date` — App hands over `date.getMonth()`. */
    month: number;
    onPick: (day: number) => void;
    onShift: (delta: number) => void;
  } = $props();

  const pad = (n: number) => String(n).padStart(2, '0');
  const isoOfDay = (d: number) => `${year}-${pad(month + 1)}-${pad(d)}`;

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

  // A tap on a date opens that day straight away. The strip below is the
  // "where am I" view: it shows the day you are on, its city and its list, and
  // its summary row can open that day too.
  const sel = $derived(iso.startsWith(`${year}-${pad(month + 1)}-`) ? Number(iso.slice(-2)) : 1);
  let loads = $state<Record<number, number>>({});
  let dayTasks = $state<TaskRow[]>([]);
  let city = $state<string | undefined>(undefined);

  $effect(() => {
    const y = year;
    const m = month;
    let alive = true;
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
  const toneOf = (d: number) => {
    const ratio = loadOf(d) / settings.dayBudget;
    if (ratio >= 0.9) return 'full';
    if (ratio >= 0.6) return 'mid';
    if (ratio > 0) return 'low';
    return 'none';
  };

  let touch: { x: number; y: number } | null = null;
</script>

<div
  class="wrap"
  onpointerdown={(e) => (touch = { x: e.clientX, y: e.clientY })}
  onpointerup={(e) => {
    if (!touch) return;
    const dx = e.clientX - touch.x;
    const dy = e.clientY - touch.y;
    touch = null;
    if (Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      onShift(dx < 0 ? 1 : -1);
    }
  }}
  role="presentation"
>
  <div class="weekdays">
    {#each ['一', '二', '三', '四', '五', '六', '日'] as d (d)}
      <span>{d}</span>
    {/each}
  </div>

  <div class="grid">
    {#each cells as day, i (i)}
      {#if day === null}
        <span class="cell empty"></span>
      {:else}
        <button
          class="cell"
          class:today={day === todayDay}
          class:selected={day === sel}
          onclick={() => {
            // 点日期就进那一天，不再要求"先选中、再点下面那行摘要"。
            onPick(day);
          }}
        >
          <span class="num d">{day}</span>
          <span class="load {toneOf(day)}"></span>
        </button>
      {/if}
    {/each}
  </div>

  <div class="day-part">
    <button
      class="sum"
      onclick={() => onPick(sel)}
    >
      <span class="num s1">{sel} 日</span>
      {#if city}
        <span class="s0">{city}</span>
      {/if}
      <span class="num s2">
        {loadOf(sel) === 0 ? '空' : `已排 ${durShort(loadOf(sel))}`} / {durShort(settings.dayBudget)}
      </span>
      <Icon
        name="chevron-right"
        size={14}
      />
    </button>

    {#if dayTasks.length}
      <ul>
        {#each dayTasks as t (t.id)}
          <li>
            <span class="num t">{fmt(t.startMin)}</span>
            <span class="tt" class:done={t.done}>{t.title}</span>
            <span class="num d2">{durShort(t.estMin)}</span>
          </li>
        {/each}
      </ul>
    {:else if loadOf(sel) === 0}
      <p class="none">这天还没排</p>
    {/if}
  </div>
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
    padding-bottom: 4px;
    font-size: 11px;
    color: var(--ink-3);
    text-align: center;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 2px;
  }

  .cell {
    position: relative;
    height: 48px;
    border-radius: 8px;
    display: flex;
    justify-content: center;
    padding-top: 8px;
    font-size: 12px;
  }

  .cell.empty {
    pointer-events: none;
  }

  .cell.selected {
    background: var(--accent-soft);
  }

  .cell.today {
    box-shadow: inset 0 0 0 1px var(--accent);
  }

  .cell .load {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    bottom: 8px;
    width: 18px;
    height: 3px;
    border-radius: 2px;
    background: transparent;
  }

  .load.low {
    background: var(--load-low);
  }

  .load.mid {
    background: var(--load-mid);
  }

  .load.full {
    background: var(--load-full);
  }

  .day-part {
    margin-top: 20px;
    border-top: 1px solid var(--line);
    padding-top: 8px;
  }

  .sum {
    display: flex;
    align-items: baseline;
    gap: 6px;
    width: 100%;
    padding: 6px 2px 8px;
    text-align: left;
  }

  .s1 {
    font-size: 15px;
    font-weight: 500;
  }

  .s0 {
    font-size: 12px;
    color: var(--ink-2);
  }

  .s2 {
    margin-left: auto;
    font-size: 12px;
    color: var(--ink-3);
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 44px;
    border-bottom: 1px solid var(--line);
  }

  li:last-child {
    border-bottom: none;
  }

  li .t {
    width: 44px;
    font-size: 12px;
    color: var(--ink-3);
  }

  li .tt {
    flex: 1;
    font-size: 14px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  li .tt.done {
    color: var(--ink-3);
    text-decoration: line-through;
  }

  li .d2 {
    font-size: 12px;
    color: var(--ink-3);
  }

  .none {
    margin: 8px 2px;
    font-size: 13px;
    color: var(--ink-3);
  }
</style>
