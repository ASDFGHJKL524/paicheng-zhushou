<!--
  边缘翻页时露出来的“相邻那一天”。
  只负责画出一张和日程页同纸色、同页头、同时间轴、同底栏的预览页：
  第一次点边缘把它推进来 1/5，第二次点由 App 把整张纸推到位，再换成真正的 Day。
  预览不写数据、不绑手势，纯展示。
-->
<script lang="ts">
  import { DAY_START_MIN, DAY_END_MIN } from './data';
  import type { TaskRow } from './db';
  import Icon from './Icon.svelte';

  let {
    label,
    tasks,
    scrollTop = 0,
    isToday = false,
    nowMin = 0,
  }: {
    label: string;
    tasks: TaskRow[];
    scrollTop?: number;
    isToday?: boolean;
    nowMin?: number;
  } = $props();

  const HOURS = Array.from({ length: 24 }, (_, h) => h * 60);
  const TOP = (min: number) => ((min - DAY_START_MIN) / 5) * 7;
  const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const sorted = $derived([...tasks].sort((a, b) => a.startMin - b.startMin));
</script>

<div class="pk-shell" aria-hidden="true">
  <header>
    <div class="pk-lead">
      <span class="pk-title">{label}</span>
      {#if !isToday}
        <span class="pk-today">回到今天</span>
      {/if}
    </div>
  </header>

  <div class="pk-pane">
    <div class="pk-timeline">
      <div
        class="pk-grid"
        style:height="{TOP(DAY_END_MIN)}px"
        style:transform="translateY(-{scrollTop}px)"
      >
        {#each HOURS as h (h)}
          <div class="pk-hour" style:top="{TOP(h)}px">
            <span class="pk-label num">{fmt(h)}</span>
            <span class="pk-line"></span>
          </div>
        {/each}
        {#each sorted as t (t.id)}
          <div
            class="pk-block"
            class:done={t.done}
            class:tall={!t.done && t.estMin >= 35}
            style:top="{TOP(t.startMin)}px"
            style:height="{Math.max(34, TOP(t.estMin) - 2)}px"
          >
            <div class="pk-block-head">
              <span class="pk-when num">{fmt(t.startMin)}–{fmt(t.startMin + t.estMin)}</span>
              <span class="pk-ptitle">{t.title}</span>
            </div>
            {#if t.note}
              <span class="pk-note">{t.note}</span>
            {/if}
            {#if !t.done}
              <span class="pk-play">
                <Icon name="play" size={11} />
              </span>
            {/if}
          </div>
        {/each}
        {#if isToday}
          <div class="pk-now" style:top="{TOP(nowMin)}px">
            <span class="pk-now-label num">{fmt(nowMin)}</span>
          </div>
        {/if}
      </div>
    </div>
    {#if sorted.length === 0}
      <div class="pk-empty">
        <div class="pk-e-card">
          <span class="pk-e-ico">
            <svg
              viewBox="0 0 24 24"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
          </span>
          <span class="pk-e1">这一天还空着</span>
          <span class="pk-e2">点这里新建，或在空白处双击</span>
        </div>
      </div>
    {/if}
  </div>

  <!-- 底栏是固定在外层舞台上的，不跟纸页走；这里只占同样高度，保证时间轴高度与真实页一致。 -->
  <div class="pk-dock-space" aria-hidden="true"></div>
</div>

<style>
  .pk-shell {
    display: flex;
    flex-direction: column;
    height: 100%;
    background: var(--paper);
    color: var(--ink);
    overflow: hidden;
  }

  header {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 52px;
    padding: calc(max(env(safe-area-inset-top, 0px), 8px) + 4px) 8px 8px var(--pad);
    flex: none;
  }

  .pk-lead {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1 1 auto;
    min-width: 0;
  }

  .pk-title {
    display: flex;
    align-items: center;
    height: 44px;
    font-size: 20px;
    font-weight: 600;
    letter-spacing: -0.02em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--ink);
  }

  .pk-today {
    display: inline-flex;
    align-items: center;
    height: 24px;
    padding: 0 8px;
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--accent-ink);
    font-size: var(--t-micro);
    font-weight: 500;
    white-space: nowrap;
  }

  .pk-pane {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--paper);
    overflow: hidden;
  }

  .pk-timeline {
    position: relative;
    flex: 1;
    min-height: 0;
    padding-top: 20px;
    overflow: hidden;
  }

  .pk-grid {
    position: relative;
    width: 100%;
    will-change: transform;
  }

  .pk-hour {
    position: absolute;
    left: 0;
    right: 0;
    height: 0;
  }

  .pk-label {
    position: absolute;
    left: 0;
    top: -8px;
    width: 44px;
    text-align: right;
    font-size: var(--t-sub);
    line-height: 1.2;
    color: var(--ink-3);
  }

  .pk-line {
    position: absolute;
    left: 48px;
    right: 16px;
    top: 0;
    height: 1px;
    background: var(--line);
  }

  .pk-block {
    position: absolute;
    left: 48px;
    right: 16px;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    padding: 4px 12px 4px 16px;
    border: 1px solid var(--line);
    border-radius: 13px;
    background: var(--card);
    box-shadow:
      inset 3px 0 0 var(--accent),
      0 1px 2px rgb(20 33 61 / 5%),
      0 12px 26px -20px rgb(20 33 61 / 28%);
    overflow: hidden;
    text-align: left;
  }

  .pk-block:not(.done) {
    padding-right: 12px;
  }

  .pk-block.tall {
    padding: 8px 12px 8px 16px;
  }

  .pk-block.done {
    background: var(--done-surface);
    border-color: transparent;
    box-shadow: none;
    right: 8px;
  }

  .pk-block-head {
    display: flex;
    align-items: baseline;
    gap: 8px;
    width: fit-content;
    max-width: 100%;
    min-width: 0;
    position: relative;
  }

  .pk-when {
    flex: none;
    position: relative;
    z-index: 3;
    padding: 0 2px;
    margin: 0 -2px;
    background: var(--card);
    font-size: var(--t-micro);
    line-height: 1.2;
    color: var(--ink-3);
    white-space: nowrap;
  }

  .pk-ptitle {
    position: relative;
    z-index: 3;
    padding: 0 2px;
    margin: 0 -2px;
    background: var(--card);
    flex: 0 1 auto;
    min-width: 0;
    width: fit-content;
    max-width: 100%;
    font-size: var(--t-title);
    font-weight: 600;
    letter-spacing: -0.015em;
    line-height: 1.2;
    color: var(--ink);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .pk-block:not(.tall) .pk-ptitle {
    font-size: 13px;
  }

  .pk-block.tall .pk-when {
    font-size: var(--t-sub);
  }

  .pk-block.tall .pk-ptitle {
    font-size: var(--t-title);
  }

  .pk-block.done .pk-ptitle {
    color: var(--ink-3);
    text-decoration: line-through;
    font-weight: 500;
  }

  .pk-note {
    display: block;
    position: relative;
    background: var(--card);
    margin-top: 3px;
    font-size: var(--t-sub);
    line-height: 1.35;
    color: var(--ink-2);
    overflow: hidden;
  }

  .pk-play {
    position: absolute;
    right: 4px;
    top: 4px;
    width: 26px;
    height: 26px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: var(--accent-ink);
    background: var(--accent-soft);
  }

  .pk-empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-content: center;
    text-align: center;
    pointer-events: none;
  }

  .pk-e-card {
    display: grid;
    justify-items: center;
    gap: 8px;
    padding: 32px 36px;
    background: var(--paper);
    border-radius: 32px;
  }

  .pk-e-ico {
    width: 48px;
    height: 48px;
    margin-bottom: 8px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--accent-ink);
    background: var(--accent-soft);
  }

  .pk-e1 {
    font-size: 17px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--ink);
  }

  .pk-e2 {
    font-size: var(--t-sub);
    color: var(--ink-3);
  }

  .pk-now {
    position: absolute;
    left: 0;
    right: 16px;
    height: 0;
    z-index: 3;
    pointer-events: none;
  }

  .pk-now::before {
    content: '';
    position: absolute;
    left: 48px;
    right: 0;
    top: -1px;
    height: 2px;
    border-radius: 1px;
    background: var(--now);
  }

  .pk-now::after {
    content: '';
    position: absolute;
    left: 44px;
    top: -4px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--now);
  }

  .pk-now-label {
    position: absolute;
    right: 0;
    top: -18px;
    padding: 0 3px;
    background: var(--paper);
    color: var(--now-ink);
    font-size: var(--t-sub);
    font-weight: 600;
    line-height: 1.2;
  }

  .pk-dock-space {
    flex: none;
    height: calc(78px + env(safe-area-inset-bottom, 0px));
  }
</style>
