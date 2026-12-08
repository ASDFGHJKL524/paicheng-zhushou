<script lang="ts">
  /**
   * 时长表盘：一圈 = 1 小时，继续转就继续加（一圈 5 分钟一格）。
   *
   * 时长不是时刻，所以没有天然的一圈 —— 这里约定「转满一圈 = +60 分钟」，
   * 指针经过 12 点时不跳回 0，而是接着累加；圈内刻度固定 0–55 分。
   * 手指标注的总是"当前总时长"，不用自己数转了几圈。
   */
  import { dur } from './data';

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
  const DEG_PER_MIN = 360 / 60; // 6° 一分钟：一圈正好一小时

  const clampDeg = (deg: number) => Math.min(max * DEG_PER_MIN, Math.max(min * DEG_PER_MIN, deg));

  let accum = $state(clampDeg(value * DEG_PER_MIN));
  let dragging = $state(false);
  let lastDeg = 0;
  let svgEl = $state<SVGSVGElement | null>(null);

  const total = $derived(Math.min(max, Math.max(min, Math.round(accum / DEG_PER_MIN / step) * step)));
  const turns = $derived(Math.floor(total / 60));
  const handDeg = $derived(((accum % 360) + 360) % 360);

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
    if (Math.hypot(x, y) < 14) return null;
    return ((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360;
  }

  /** 取最短角差，越过 12 点时才不会整圈跳变。 */
  const shortest = (delta: number) => (((delta % 360) + 540) % 360) - 180;

  function down(e: PointerEvent) {
    const d = degAt(e.clientX, e.clientY);
    if (d === null) return;
    dragging = true;
    lastDeg = d;
    (e.currentTarget as SVGSVGElement).setPointerCapture?.(e.pointerId);
  }

  function move(e: PointerEvent) {
    if (!dragging) return;
    const d = degAt(e.clientX, e.clientY);
    if (d === null) return;
    accum = clampDeg(accum + shortest(d - lastDeg));
    lastDeg = d;
  }

  function up() {
    dragging = false;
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

    <div class="dial">
      <div class="readout">{dur(total)}</div>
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
          {#if Math.abs(m - (((Math.round(accum / DEG_PER_MIN) % 60) + 60) % 60)) > 2}
            <text class="mark" x={p.x} y={p.y} text-anchor="middle" dominant-baseline="central">{m}</text>
          {/if}
        {/each}
        <line class="hand" x1={C} y1={C} x2={tip.x} y2={tip.y} />
        <circle class="pivot" cx={C} cy={C} r="3.5" />
        <circle class="tip" cx={tip.x} cy={tip.y} r="15" />
        <text class="tip-label" x={tip.x} y={tip.y} text-anchor="middle" dominant-baseline="central"
          >{Math.round(accum / DEG_PER_MIN) % 60}</text
        >
      </svg>
    </div>

    <div class="note">
      {#if turns >= 1}
        已转 {turns} 圈 · 一圈 1 小时
      {:else}
        一圈 1 小时，接着转继续加
      {/if}
    </div>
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
    border-radius: 16px 16px 0 0;
    box-shadow: 0 -8px 30px rgb(23 24 26 / 16%);
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 13px;
    color: var(--ink-2);
  }

  .done {
    font-size: 13px;
    font-weight: 600;
    color: var(--accent);
  }

  .dial {
    position: relative;
    display: grid;
    place-items: center;
    margin: 6px auto 0;
    width: 100%;
    max-width: 300px;
  }

  .readout {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%) translateY(-52px);
    font-size: 22px;
    font-weight: 600;
    color: var(--ink);
    pointer-events: none;
    white-space: nowrap;
  }

  svg {
    width: 100%;
    height: auto;
    touch-action: none;
    user-select: none;
  }

  .face {
    fill: var(--accent-soft);
  }

  .mark {
    font-size: 12px;
    fill: var(--ink-2);
    font-variant-numeric: tabular-nums;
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
    font-size: 13px;
    font-weight: 600;
    fill: #fff;
    font-variant-numeric: tabular-nums;
  }

  .note {
    padding: 2px 0 6px;
    text-align: center;
    font-size: 12px;
    color: var(--ink-3);
  }
</style>
