<script lang="ts">
  /**
   * Bottom wheel picker.
   *
   * Rows are plain buttons scrolled by CSS scroll-snap, so it works with a
   * finger flick as well as a mouse wheel, and the value is whatever is nearest
   * the centre line on release — no custom drag maths to get wrong.
   */
  type Props = {
    title: string;
    options: { value: number; label: string }[];
    value: number;
    onPick: (value: number) => void;
    onClose: () => void;
  };

  let { title, options, value, onPick, onClose }: Props = $props();

  let listEl = $state<HTMLDivElement | null>(null);
  const ROW = 44;

  // Scroll to the current value once the rows exist. A single frame is enough
  // and avoids fighting the snap animation on open.
  $effect(() => {
    const el = listEl;
    if (!el) return;
    const i = Math.max(0, options.findIndex((o) => o.value === value));
    requestAnimationFrame(() => {
      el.scrollTop = i * ROW;
    });
  });

  let current = $state(value);

  /**
   * 滚轮高度跟选项数走：只有两项时（浅色/深色）留 220px 会空一大片。
   * 行数 = 选项数 + 上下各一行留白，夹在 3–5 行之间。
   */
  const rows = $derived(Math.min(5, Math.max(3, options.length + 2)));
  const wheelH = $derived(rows * ROW);

  function onScroll() {
    if (!listEl) return;
    const i = Math.round(listEl.scrollTop / ROW);
    const o = options[Math.min(options.length - 1, Math.max(0, i))];
    if (o) current = o.value;
  }

  function confirm() {
    onPick(current);
    onClose();
  }
</script>

<div class="sheet-wrap">
  <button
    class="scrim"
    aria-label="取消"
    onpointerdown={onClose}
  ></button>
  <div class="sheet">
    <div class="head">
      <span>{title}</span>
      <button class="done" onclick={confirm}>完成</button>
    </div>
    <div class="wheel-wrap">
      <div
        class="wheel"
        bind:this={listEl}
        onscroll={onScroll}
        role="listbox"
        aria-label={title}
        tabindex="-1"
        style:height="{wheelH}px"
      >
      <div class="space" style:height="{(wheelH - ROW) / 2}px"></div>
      {#each options as o (o.value)}
        <button
          class="opt"
          class:on={o.value === current}
          role="option"
          aria-selected={o.value === current}
          onclick={() => {
            current = o.value;
            listEl?.scrollTo({ top: options.indexOf(o) * ROW, behavior: 'smooth' });
          }}
        >{o.label}</button>
      {/each}
        <div class="space" style:height="{(wheelH - ROW) / 2}px"></div>
      </div>
      <div class="band"></div>
    </div>
  </div>
</div>

<style>
  .sheet-wrap {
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
    animation: fade 140ms ease-out;
  }

  .sheet {
    position: relative;
    width: 100%;
    max-width: 520px;
    margin: 0 auto;
    background: var(--card);
    border-radius: var(--r-sheet) var(--r-sheet) 0 0;
    padding-bottom: max(8px, env(safe-area-inset-bottom));
    box-shadow: 0 -8px 30px rgb(23 24 26 / 16%);
    animation: rise 170ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px var(--pad) 8px;
    font-size: var(--t-title);
    font-weight: 500;
    color: var(--ink);
  }

  .done {
    font-size: var(--t-body);
    font-weight: 500;
    color: var(--accent-ink);
  }

  .wheel-wrap {
    position: relative;
    /* 高度由选项数算（见 rows / wheelH），不再写死 220px。 */
    height: auto;
  }

  .wheel {
    position: relative;
    /* 高亮块（.band）是后面那个兄弟，背景不透明；滚轮必须在它上面，否则中间
       选中那一项的文字会被整块盖住，看起来就是"中间一格是空的"。 */
    z-index: 1;
    height: 100%;
    overflow-y: auto;
    scroll-snap-type: y mandatory;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
  }

  .wheel::-webkit-scrollbar {
    display: none;
  }

  .space {
    height: 88px;
  }

  .opt {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 44px;
    scroll-snap-align: center;
    font-size: var(--t-title);
    color: var(--ink-3);
    transition: color 120ms ease;
  }

  .opt.on {
    color: var(--ink);
    font-weight: 500;
  }

  /* 选中的那一行不再用强调色底 —— 滚轮里那一格是"位置"不是"按钮"，
     浅蓝底会让整块弹层多一个色块。中性纸色 + 一根发丝线就够定位。 */
  .band {
    position: absolute;
    left: 12px;
    right: 12px;
    top: calc(50% - 22px);
    height: 44px;
    border-radius: var(--r-input);
    background: var(--paper);
    box-shadow: inset 0 0 0 1px var(--line);
    pointer-events: none;
  }

  @keyframes fade {
    from {
      opacity: 0;
    }
  }

  @keyframes rise {
    from {
      transform: translateY(100%);
    }
  }
</style>
