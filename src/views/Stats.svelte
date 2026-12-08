<script lang="ts">
  import { durShort } from '../lib/data';
  import { totalsBetween } from '../lib/db';

  /** 点某一天 → 交回 App，直接跳去那天的时间轴。 */
  let { onPick }: { onPick: (iso: string) => void } = $props();

  const pad = (n: number) => String(n).padStart(2, '0');
  const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  // Seven real days ending today; planned and spent come from the store.
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (6 - i));
    return {
      iso: isoOf(d),
      label: '一二三四五六日'[(d.getDay() + 6) % 7],
      isToday: i === 6,
      plannedMin: 0,
      spentMin: 0,
      doneMin: 0,
    };
  });

  let week = $state(days.map((d) => ({ ...d })));
  let selected = $state(6);

  $effect(() => {
    let alive = true;
    void totalsBetween(days[0].iso, days[6].iso).then((totals) => {
      if (!alive) return;
      const byDate = new Map(totals.map((t) => [t.date, t]));
      week = days.map((d) => {
        const t = byDate.get(d.iso);
        return { ...d, plannedMin: t?.planned ?? 0, spentMin: t?.spent ?? 0, doneMin: t?.doneMin ?? 0 };
      });
    });
    return () => {
      alive = false;
    };
  });

  // 柱子画的是「计划」：`spentMin` 没有采集来源（计时功能早就删了），按它画永远是空的。
  // 已完成的部分用深色从底部涨上来 —— 一根柱子同时说清"排了多少、做完多少"。
  const maxMin = $derived(Math.max(60, ...week.flatMap((w) => [w.plannedMin])));
  const barPx = (min: number) => (min === 0 ? 3 : Math.max(5, Math.round((min / maxMin) * 108)));
  const donePct = (w: { plannedMin: number; doneMin: number }) =>
    w.plannedMin === 0 ? 0 : Math.min(100, Math.round((w.doneMin / w.plannedMin) * 100));

  const day = $derived(week[selected]);
  const dayDone = $derived(day.doneMin);
  const weekPlanned = $derived(week.reduce((a, w) => a + w.plannedMin, 0));
  const weekDone = $derived(week.reduce((a, w) => a + w.doneMin, 0));

  /** 点柱子、周几、或者下面那一行，都去那一天。 */
  function choose(i: number) {
    selected = i;
    onPick(week[i].iso);
  }
</script>

<div class="wrap">
  <div class="headline">
    {#key day.iso}
      <span class="num big">{durShort(day.plannedMin)}</span>
    {/key}
    <span class="week num">本周计划 {durShort(weekPlanned)} · 已完成 {durShort(weekDone)}</span>
  </div>

  <div class="chart">
    {#each week as w, i (w.iso)}
      <button
        class="col"
        class:on={i === selected}
        onclick={() => choose(i)}
        aria-label={`周${w.label}`}
      >
        <span
          class="bar"
          style:height="{barPx(w.plannedMin)}px"
          style:--i="{i}"
        >
          <span class="fill" style:transform="scaleY({donePct(w) / 100})"></span>
        </span>
        <span class="lb num">{w.label}</span>
      </button>
    {/each}
  </div>

  <p class="foot">
    计划 {durShort(day.plannedMin)} · 已完成 {durShort(dayDone)}
    {#if day.spentMin > 0}· 用时 {durShort(day.spentMin)}{/if}
  </p>

  <ul>
    {#each week as w, i (w.iso)}
      <li>
        <button class:on={i === selected} onclick={() => choose(i)}>
          <span class="k">周{w.label}</span>
          <span class="v num">{durShort(w.plannedMin)}</span>
          <span class="p num">完成 {durShort(w.doneMin)}</span>
        </button>
      </li>
    {/each}
  </ul>
</div>

<style>
  .wrap {
    flex: 1;
    min-height: 0;
    padding: 8px var(--pad) 0;
    overflow-y: auto;
  }

  .headline {
    display: flex;
    align-items: baseline;
    gap: 10px;
    padding: 4px 0 24px;
  }

  .big {
    font-size: 34px;
    font-weight: 500;
    letter-spacing: -0.03em;
    line-height: 1;
    /* 换一天时数字是重新挂载的：淡入 + 4px 上浮，让"切了哪天"这件事有反馈。 */
    animation: num-in 260ms cubic-bezier(0.22, 1, 0.36, 1) both;
  }

  @keyframes num-in {
    from {
      opacity: 0;
      transform: translateY(4px);
    }
  }

  .week {
    font-size: 12px;
    color: var(--ink-3);
  }

  .chart {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 10px;
    height: 140px;
  }

  .col {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    height: 100%;
  }

  .bar {
    position: relative;
    display: block;
    width: 18px;
    border-radius: 4px;
    overflow: hidden;
    /* 浅色 = 还没做的计划；里面那层 .fill 从底部涨上来 = 已完成。 */
    background: #dcdedb;
    transform-origin: bottom center;
    /* 进页面时一根一根长出来，而不是整片同时出现。
       只动 scaleY 不动透明度：不然前 200ms 整张图是空的，看着像还没加载。 */
    animation: bar-in 380ms cubic-bezier(0.22, 1, 0.36, 1) both;
    animation-delay: calc(var(--i, 0) * 26ms);
  }

  :global(:root[data-theme='dark']) .bar {
    background: #2f333a;
  }

  .fill {
    position: absolute;
    inset: 0;
    background: var(--accent);
    transform-origin: bottom center;
    /* 白天数据变了（比如刚划掉一块），深色部分从当前高度滑到新高度。 */
    transition: transform 340ms cubic-bezier(0.22, 1, 0.36, 1);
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

  .foot {
    margin: 16px 0 0;
    font-size: 12px;
    color: var(--ink-3);
    text-align: center;
  }

  ul {
    margin: 20px 0 0;
    padding: 0;
    list-style: none;
    border-top: 1px solid var(--line);
  }

  li {
    border-bottom: 1px solid var(--line);
  }

  li button {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    height: 44px;
    padding: 0 8px;
    border-radius: 8px;
    text-align: left;
    /* 选中行换色走过渡，点哪一行眼睛跟得上。 */
    transition:
      background 180ms ease,
      color 180ms ease;
  }

  li button.on {
    background: var(--accent-soft);
  }

  .k {
    width: 40px;
    font-size: 12px;
    color: var(--ink-3);
  }

  .v {
    font-size: 14px;
  }

  .p {
    margin-left: auto;
    font-size: 12px;
    color: var(--ink-3);
  }

  li button.on .k,
  li button.on .v {
    color: var(--accent);
  }
</style>
