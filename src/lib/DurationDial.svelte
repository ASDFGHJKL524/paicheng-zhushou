<script lang="ts">
  /**
   * 时长表盘（照 sp-fork 的 input-duration-slider 那套）。
   *
   * 以前的写法是「角度一直累加、转一圈 +60 分钟」，问题是指针指到 3 点位置既可能是
   * 15 分也可能是 75 分 / 135 分 —— 位置不再表示数值，得靠"已转几圈"那行字去数，
   * 转起来自然别扭。
   *
   * 现在：
   * - 指针角度只表示圈内分钟（一圈 0–55，一格 5 分钟），和真表盘同构；
   * - 拖过 12 点时（分钟差超过 40 分）才 ±1 小时，手指在接缝附近抖不会乱加；
   * - 加了几个小时用盘外那圈小圆点显示（一个点一小时）；
   * - 上面那个数可以直接打字：`90` / `1h30m` / `1小时30分` / `1:30` 都认。
   */
  import { untrack } from 'svelte';
  import { dur } from './data';
  import {
    clamp,
    degFromPoint,
    minuteFromDeg,
    parseDuration,
    roundTo,
    seamHourDelta,
  } from './dial';

  type Props = {
    title: string;
    /** 分钟数。 */
    value: number;
    min?: number;
    max?: number;
    step?: number;
    onPick: (value: number) => void;
    onClose: () => void;
  };

  let { title, value, min = 5, max = 240, step = 5, onPick, onClose }: Props = $props();

  const C = 120;
  const R = 88;
  /** 小时圆点的半径：放在数字圈外面，免得压住上面的读数。 */
  const DOT_R = 104;
  const MAX_HOURS = untrack(() => Math.floor(max / 60));

  /** 初值只取一次：每次打开都是一次新的选择，两个 $state 都从它出发。 */
  const initial = untrack(() => clamp(roundTo(value, step), min, max));

  let total = $state(initial);
  let dragging = $state(false);
  let editing = $state(false);
  let text = $state(dur(initial));
  /** 上一次指针所在的分钟格（不是状态：只服务于接缝判断）。 */
  let lastMinute = initial % 60;
  let svgEl = $state<SVGSVGElement | null>(null);

  /** 上面的数跟着表盘走，但用户正在里面打字时不覆盖他。 */
  $effect(() => {
    const t = total;
    if (!editing) text = dur(t);
  });

  const hours = $derived(Math.floor(total / 60));
  const minute = $derived(total % 60);
  const handDeg = $derived(minute * 6);
  const marks = Array.from({ length: 12 }, (_, i) => i * 5);

  const at = (deg: number, r = R) => {
    const rad = (deg * Math.PI) / 180;
    return { x: C + r * Math.sin(rad), y: C - r * Math.cos(rad) };
  };

  const tip = $derived(at(handDeg));

  function degAt(clientX: number, clientY: number): number | null {
    const el = svgEl;
    if (!el) return null;
    const box = el.getBoundingClientRect();
    const x = clientX - (box.left + box.width / 2);
    const y = clientY - (box.top + box.height / 2);
    // 圆心附近角度没有意义，但也不冻结：直接当没动过，别把 lastMinute 弄乱。
    if (Math.hypot(x, y) < 8) return null;
    return degFromPoint(x, y);
  }

  /** 把指针角度落成一个时长：先按角度定分钟，再按是否越过 12 点定小时。 */
  function applyDeg(deg: number) {
    const m = minuteFromDeg(deg);
    const dh = seamHourDelta(lastMinute, m);
    lastMinute = m;

    const rawHours = Math.floor(total / 60) + dh;
    if (rawHours < 0) {
      total = min;
      return;
    }
    if (rawHours > MAX_HOURS) {
      total = max;
      return;
    }
    total = clamp(roundTo(rawHours * 60 + m, step), min, max);
  }

  function down(e: PointerEvent) {
    const d = degAt(e.clientX, e.clientY);
    if (d === null) return;
    dragging = true;
    editing = false;
    lastMinute = total % 60;
    (e.currentTarget as SVGSVGElement).setPointerCapture?.(e.pointerId);
    applyDeg(d);
  }

  function move(e: PointerEvent) {
    if (!dragging) return;
    const d = degAt(e.clientX, e.clientY);
    if (d === null) return;
    applyDeg(d);
  }

  function up() {
    dragging = false;
  }

  /** 直接打字：认不出来就退回当前值，不写脏数据。 */
  function commitText() {
    const v = parseDuration(text);
    editing = false;
    if (v === null) {
      text = dur(total);
      return;
    }
    total = clamp(roundTo(v, step), min, max);
    text = dur(total);
  }

  function confirm() {
    onPick(total);
    onClose();
  }
</script>

<div class="wrap">
  <button class="scrim" aria-label="取消" onpointerdown={onClose}></button>
  <div class="sheet">
    <div class="head">
      <span class="title">{title}</span>
      <button class="done" onclick={confirm}>完成</button>
    </div>

    <input
      class="readout"
      bind:value={text}
      onfocus={() => (editing = true)}
      onblur={commitText}
      onkeydown={(e) => {
        if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
      }}
      aria-label="时长，可直接输入"
      spellcheck="false"
      inputmode="text"
    />

    <div class="dial">
      <svg
        bind:this={svgEl}
        viewBox="0 0 240 240"
        onpointerdown={down}
        onpointermove={move}
        onpointerup={up}
        onpointercancel={up}
        role="presentation"
      >
        <circle class="face" cx={C} cy={C} r={R + 22} />

        {#each marks as m (m)}
          {@const p = at(m * 6)}
          {#if m !== minute}
            <text class="mark" x={p.x} y={p.y} text-anchor="middle" dominant-baseline="central"
              >{String(m).padStart(2, '0')}</text
            >
          {/if}
        {/each}

        {#each Array.from({ length: hours }, (_, i) => i) as i (i)}
          {@const p = at((i + 1) * 30, DOT_R)}
          <circle class="hrdot" cx={p.x} cy={p.y} r="3" />
        {/each}

        <line class="hand" x1={C} y1={C} x2={tip.x} y2={tip.y} />
        <circle class="pivot" cx={C} cy={C} r="3.5" />
        <circle class="tip" cx={tip.x} cy={tip.y} r="15" />
        <text class="tip-label" x={tip.x} y={tip.y} text-anchor="middle" dominant-baseline="central"
          >{String(minute).padStart(2, '0')}</text
        >
      </svg>
    </div>

    <div class="note">拖过 12 点 ±1 小时 · 数值可直接输入</div>
  </div>
</div>

<style>
  .wrap {
    position: fixed;
    inset: 0;
    z-index: 40;
    display: flex;
    align-items: flex-end;
  }

  .scrim {
    position: absolute;
    inset: 0;
    background: rgb(23 24 26 / 32%);
  }

  .sheet {
    position: relative;
    width: 100%;
    max-width: 520px;
    margin: 0 auto;
    padding: 12px 16px max(12px, env(safe-area-inset-bottom));
    background: var(--card);
    border-radius: var(--r-sheet) var(--r-sheet) 0 0;
    box-shadow: 0 -8px 30px rgb(23 24 26 / 16%);
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 2px 0 8px;
    font-size: var(--t-title);
    font-weight: 500;
    color: var(--ink);
  }

  .done {
    font-size: var(--t-body);
    font-weight: 500;
    color: var(--accent);
  }

  .dial {
    position: relative;
    display: grid;
    place-items: center;
    /* 去盘面后盘边留白成了唯一占地方的东西，收到 264 并把上方空隙压掉。 */
    margin: 0 auto;
    width: 100%;
    max-width: 264px;
  }

  /* 读数搬到盘面上方：指针指到 12 点时不会再从数字中间穿过去。 */
  .readout {
    display: block;
    width: 100%;
    max-width: 220px;
    margin: 6px auto 0;
    padding: 2px 8px;
    font-size: var(--t-num);
    font-weight: 500;
    font-family: inherit;
    text-align: center;
    color: var(--ink);
    background: transparent;
    border: none;
    /* 平时就是一行粗字；能打字这件事靠 hover / focus 那一条细线露出来。 */
    border-bottom: 1px solid transparent;
    border-radius: var(--r-block);
    outline: none;
    white-space: nowrap;
    transition:
      border-color 120ms,
      background-color 120ms;
  }

  .readout:hover {
    border-bottom-color: var(--line);
  }

  .readout:focus {
    background: var(--paper);
    border-bottom-color: var(--accent);
  }

  svg {
    width: 100%;
    height: auto;
    touch-action: none;
    user-select: none;
  }

  .face {
    fill: none;
  }

  .mark {
    font-size: 12px;
    fill: var(--ink-2);
    font-variant-numeric: tabular-nums;
  }

  .hrdot {
    fill: var(--ink-3);
  }

  .hand {
    stroke: var(--accent);
    stroke-width: 2;
    stroke-linecap: round;
  }

  .pivot {
    fill: var(--accent);
  }

  .tip {
    fill: var(--accent);
  }

  .tip-label {
    font-size: var(--t-body);
    font-weight: 500;
    /* 底色是 accent，字用 --on-accent：浅色是白，深色 accent 提亮后自动换深墨。 */
    fill: var(--on-accent);
    font-variant-numeric: tabular-nums;
  }

  .note {
    padding: 2px 0 6px;
    text-align: center;
    font-size: var(--t-sub);
    color: var(--ink-3);
  }
</style>
