<script lang="ts">
  /**
   * 表盘式时间选择器（拖指针转圈）。
   *
   * 两段：先转小时（一圈 24 格），松手自动进分（一圈 12 格、5 分钟一格）。
   * 手指按下就跟着走 —— 不需要"先点数字再确认"，转到位松手就算选好；
   * 盘面上方的"14:30"实时跟着变，下面两个小按钮可以随时切回小时或直接跳分钟。
   */
  import { untrack } from 'svelte';
  import { fmt } from './data';
  import { degFromPoint, hourFromDeg, minuteFromDeg } from './dial';

  type Props = {
    title: string;
    /** 分钟数（0–1439）。 */
    value: number;
    onPick: (value: number) => void;
    onClose: () => void;
  };

  let { title, value, onPick, onClose }: Props = $props();

  const C = 120; // 圆心
  const R = 88; // 刻度环半径
  const STEP = 5; // 分钟一格的粒度

  let stage = $state<'h' | 'm'>('h');
  let hour = $state(untrack(() => Math.min(23, Math.floor(value / 60))));
  let minute = $state(untrack(() => (Math.min(59, Math.round((value % 60) / STEP) * STEP) % 60)));
  let dragging = $state(false);
  let svgEl = $state<SVGSVGElement | null>(null);

  const total = $derived(hour * 60 + minute);

  const hours = Array.from({ length: 24 }, (_, i) => i);
  const minutes = Array.from({ length: 12 }, (_, i) => i * STEP);

  /** 角度：0° 在正上方，顺时针为正。 */
  const at = (deg: number, r = R) => {
    const rad = (deg * Math.PI) / 180;
    return { x: C + r * Math.sin(rad), y: C - r * Math.cos(rad) };
  };

  const hourDeg = (h: number) => h * 15;
  const minuteDeg = (m: number) => m * 6;

  const handDeg = $derived(stage === 'h' ? hourDeg(hour) : minuteDeg(minute));
  const tip = $derived(at(handDeg));
  const tipLabel = $derived(stage === 'h' ? String(hour) : String(minute).padStart(2, '0'));

  function pickFromPoint(clientX: number, clientY: number) {
    const el = svgEl;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const x = clientX - (box.left + box.width / 2);
    const y = clientY - (box.top + box.height / 2);
    if (Math.hypot(x, y) < 12) return; // 圆心附近不判角度
    const deg = degFromPoint(x, y);
    // 分钟圈 12 个数字、一格 30° = 5 分钟：以前按 6°/格 算，指"05"会得到 25。
    if (stage === 'h') hour = hourFromDeg(deg);
    else minute = minuteFromDeg(deg);
  }

  function down(e: PointerEvent) {
    dragging = true;
    (e.currentTarget as SVGSVGElement).setPointerCapture?.(e.pointerId);
    pickFromPoint(e.clientX, e.clientY);
  }

  function move(e: PointerEvent) {
    if (!dragging) return;
    pickFromPoint(e.clientX, e.clientY);
  }

  function up() {
    if (!dragging) return;
    dragging = false;
    // 小时转完自动进分钟：一步接一步，不用再点一次。
    if (stage === 'h') stage = 'm';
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

    <div class="readout">{fmt(total)}</div>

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
        <circle class="ring" cx={C} cy={C} r={R} />

        {#if stage === 'h'}
          {#each hours as h (h)}
            {@const p = at(hourDeg(h))}
            {#if h !== hour}
              <text class="mark" x={p.x} y={p.y} text-anchor="middle" dominant-baseline="central">{h}</text>
            {/if}
          {/each}
        {:else}
          {#each minutes as m (m)}
            {@const p = at(minuteDeg(m))}
            {#if m !== minute}
              <text class="mark" x={p.x} y={p.y} text-anchor="middle" dominant-baseline="central"
                >{String(m).padStart(2, '0')}</text
              >
            {/if}
          {/each}
        {/if}

        <line class="hand" x1={C} y1={C} x2={tip.x} y2={tip.y} />
        <circle class="pivot" cx={C} cy={C} r="3.5" />
        <circle class="tip" cx={tip.x} cy={tip.y} r="15" />
        <text class="tip-label" x={tip.x} y={tip.y} text-anchor="middle" dominant-baseline="central"
          >{tipLabel}</text
        >
      </svg>
    </div>

    <div class="chips">
      <button class="chip" class:on={stage === 'h'} onclick={() => (stage = 'h')}>
        {String(hour).padStart(2, '0')} 时
      </button>
      <button class="chip" class:on={stage === 'm'} onclick={() => (stage = 'm')}>
        {String(minute).padStart(2, '0')} 分
      </button>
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
    /* 盘面不填色之后，盘边留白就成了唯一"占地方"的东西：原来 300px 宽 + 2px 上边距，
       读数和刻度环之间空出一大截。收到 264 并把上方留白压掉。 */
    margin: 0 auto;
    width: 100%;
    max-width: 264px;
  }

  /* 读数在盘面上方：指针指到 12 点时不会从数字中间穿过去。 */
  .readout {
    margin: 6px auto 0;
    font-size: var(--t-num);
    font-weight: 500;
    letter-spacing: 0.5px;
    text-align: center;
    color: var(--ink);
    pointer-events: none;
  }

  svg {
    width: 100%;
    height: auto;
    touch-action: none;
    user-select: none;
  }

  /* 盘面不填色：一整块淡蓝圆形是这张弹层里面积最大的色块，把刻度和指针都压下去了。
     留白当盘面，刻度自己会围成圆。 */
  .face {
    fill: none;
  }

  .ring {
    fill: none;
    stroke: none;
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
    font-size: var(--t-body);
    font-weight: 500;
    /* 底色是 accent，字用 --on-accent：浅色是白，深色 accent 提亮后自动换深墨。 */
    fill: var(--on-accent);
    font-variant-numeric: tabular-nums;
  }

  .chips {
    display: flex;
    justify-content: center;
    gap: 8px;
    padding-bottom: 4px;
  }

  .chip {
    padding: 6px 12px;
    font-size: var(--t-body);
    color: var(--ink-3);
    background: transparent;
    border: 0;
    border-radius: var(--r-input);
  }

  /* 选中的那一档用浅底 + 强调色文字，不再涂成整块实心蓝 —— 实心块在这张弹层里
     和指针、tip 抢同一种强调色。 */
  .chip.on {
    color: var(--accent-ink);
    background: var(--accent-soft);
    font-weight: 500;
  }
</style>
