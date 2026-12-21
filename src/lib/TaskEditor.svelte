<script lang="ts">
  /**
   * Task editor.
   *
   * Opened from the "⋯" on a block. Title and note are plain fields; the two
   * numbers use the same wheel as the settings, so the app has one way of
   * picking a value. Saving goes through repo.editTask, which reflows collisions.
   */
  import Picker from './Picker.svelte';
  import ClockDial from './ClockDial.svelte';
  import DurationDial from './DurationDial.svelte';
  import { fmtDur, settings } from './settings.svelte';
  import type { TaskRow } from './db';
  import { onMount } from 'svelte';
  import { elapsedMs, fmtElapsed, isRunning } from './timer';
  import { toggleTimer } from './repo.svelte';
  import Icon from './Icon.svelte';

  type Props = {
    task: TaskRow;
    onSave: (patch: { title: string; note: string; estMin: number; startMin: number }) => void;
    onDelete: () => void;
    onClose: () => void;
  };

  let { task, onSave, onDelete, onClose }: Props = $props();

  let title = $state(task.title);
  let note = $state(task.note ?? '');
  let estMin = $state(task.estMin);
  let startMin = $state(task.startMin);
  let picker = $state<'est' | 'start' | null>(null);

  /**
   * 计时只在详情页里显示读数。真实长度从时间戳现算，这个拍子只负责刷新数字。
   * 已完成的、或者本来就没计过时的任务，这一行不出现 —— 保持详情页干净。
   */
  let tickClock = $state(Date.now());
  $effect(() => {
    if (!isRunning(task)) return;
    const id = window.setInterval(() => (tickClock = Date.now()), 1000);
    return () => clearInterval(id);
  });
  const timed = $derived(elapsedMs(task, tickClock));
  const showTimer = $derived(!task.done);

  /**
   * 编辑器是被"手指抬起"打开的（块上的 pointerup），触摸设备会在之后补发一个
   * click —— 那时遮罩已经铺满屏幕，于是它立刻被当成"点了遮罩"关掉，看起来就是
   * 点任务块没反应。遮罩只认 pointerdown（补发的 click 没有 pointerdown），
   * 再加 250ms 的出生保护，把这一下回弹彻底挡住。
   */
  let ready = false;
  onMount(() => {
    const id = window.setTimeout(() => (ready = true), 250);
    return () => clearTimeout(id);
  });
  const closeByScrim = () => {
    if (ready) onClose();
  };

  const range = (from: number, to: number, step: number) => {
    const out: number[] = [];
    for (let v = from; v <= to; v += step) out.push(v);
    return out;
  };

  const clock = (min: number) =>
    `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

  function save() {
    if (!title.trim()) return;
    onSave({ title: title.trim(), note: note.trim(), estMin, startMin });
    onClose();
  }
</script>

<div class="wrap">
  <button class="scrim" aria-label="关闭" onpointerdown={closeByScrim}></button>
  <div class="sheet">
    <div class="head">
      <button class="ghost" onclick={onClose}>取消</button>
      <span>编辑任务</span>
      <button class="done" onclick={save}>保存</button>
    </div>

    <label class="field">
      <span>标题</span>
      <input bind:value={title} placeholder="做什么" />
    </label>

    <label class="field">
      <span>内容</span>
      <textarea bind:value={note} rows="3" placeholder="补充说明（可空）"></textarea>
    </label>

    <div class="picks">
      <button class="pick" onclick={() => (picker = 'start')}>
        <span>开始</span>
        <b class="num">{clock(startMin)}</b>
      </button>
      <button class="pick" onclick={() => (picker = 'est')}>
        <span>估时</span>
        <b class="num">{fmtDur(estMin)}</b>
      </button>
    </div>

    {#if showTimer}
      <div class="timer">
        <span class="tl">计时</span>
        <b class="num tv">{fmtElapsed(timed)}</b>
        <button
          class="tb"
          onclick={() => void toggleTimer(task.id)}
        >
          <Icon
            name={isRunning(task) ? 'pause' : 'play'}
            size={12}
          />
          <span>{isRunning(task) ? '暂停' : '开始'}</span>
        </button>
      </div>
      <p class="thint">实测只记用时，不会改你排的估时</p>
    {/if}

    <button class="remove" onclick={onDelete}>删除这个任务</button>
  </div>
</div>

{#if picker === 'est'}
  <DurationDial
    title="估时"
    value={estMin}
    min={5}
    max={240}
    onPick={(v) => (estMin = v)}
    onClose={() => (picker = null)}
  />
{/if}

{#if picker === 'start'}
  <ClockDial
    title="开始时间"
    value={Math.min(startMin, 24 * 60 - 5)}
    onPick={(v) => (startMin = v)}
    onClose={() => (picker = null)}
  />
{/if}

<style>
  .wrap {
    position: fixed;
    inset: 0;
    z-index: 35;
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
    padding: 8px var(--pad) calc(16px + env(safe-area-inset-bottom));
    background: var(--card);
    border-radius: var(--r-sheet) var(--r-sheet) 0 0;
    box-shadow: 0 -8px 30px rgb(23 24 26 / 16%);
    animation: rise 170ms cubic-bezier(0.22, 1, 0.36, 1);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 0 8px;
  }

  /* 标题是这层的名字：15px/500，压在中间，不跟两侧按钮抢。 */
  .head > span {
    font-size: var(--t-title);
    font-weight: 500;
    color: var(--ink);
  }

  .ghost,
  .done {
    font-size: var(--t-body);
    padding: 4px 2px;
    border-radius: 6px;
  }

  .ghost {
    color: var(--ink-2);
  }

  .done {
    color: var(--accent-ink);
    font-weight: 500;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .field > span {
    font-size: var(--t-sub);
    color: var(--ink-3);
  }

  input,
  textarea {
    width: 100%;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-input);
    background: var(--paper);
    font: inherit;
    font-size: var(--t-title);
    line-height: 1.4;
    color: var(--ink);
    resize: none;
    transition: border-color 140ms ease;
  }

  input:focus,
  textarea:focus {
    outline: none;
    border-color: var(--accent);
  }

  .picks {
    display: flex;
    gap: 10px;
  }

  .pick {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 11px 13px;
    border: 1px solid var(--line);
    border-radius: var(--r-input);
    font-size: var(--t-sub);
    color: var(--ink-3);
  }

  .pick b {
    color: var(--ink);
    font-weight: 500;
    font-size: var(--t-body);
  }

  .timer {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 13px;
    border: 1px solid var(--line);
    border-radius: var(--r-input);
  }

  .timer .tl {
    font-size: var(--t-sub);
    color: var(--ink-3);
  }

  .timer .tv {
    flex: 1;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    color: var(--ink);
  }

  .timer .tb {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 6px 10px;
    border-radius: var(--r-pill);
    background: var(--paper);
    border: 1px solid var(--line);
    font-size: var(--t-sub);
    color: var(--ink-2);
  }

  .thint {
    margin: -6px 2px 0;
    font-size: var(--t-micro);
    color: var(--ink-3);
  }

  /* 删除是危险动作：红字必须配**红色的浅底**。原来配的是 --accent-soft（蓝底），
     红字压在蓝底上既不像警告也不好看。 */
  .remove {
    margin-top: 2px;
    padding: 12px;
    border-radius: var(--r-input);
    font-size: var(--t-body);
    font-weight: 500;
    color: var(--danger);
    background: var(--danger-soft);
  }

  @keyframes rise {
    from {
      transform: translateY(100%);
    }
  }
</style>
