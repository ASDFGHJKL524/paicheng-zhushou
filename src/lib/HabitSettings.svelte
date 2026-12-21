<script lang="ts">
  import { tick } from 'svelte';
  import { settings, setHabits, fmtDur, fmtClock, type HabitTask } from './settings.svelte';
  import { addHabitTasks } from './repo.svelte';
  import { today } from './today.svelte';
  import { ensureHolidayYear } from './holiday.svelte';

  let { open, onClose }: { open: boolean; onClose: () => void } = $props();

  const pad = (n: number) => String(n).padStart(2, '0');
  const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  let editingId = $state<string | null>(null);
  let title = $state('');
  let startClock = $state('08:00');
  let estMin = $state(30);
  let note = $state('');
  let weekdays = $state<number[]>([1, 2, 3, 4, 5, 6, 7]);
  let includeHolidays = $state(true);
  let fromDate = $state(today.iso);
  let dayCount = $state(7);
  let busy = $state(false);
  let status = $state('');
  let formEl = $state<HTMLDivElement | null>(null);
  let statusEl = $state<HTMLParagraphElement | null>(null);

  const WDS = [
    { n: 1, label: '一' },
    { n: 2, label: '二' },
    { n: 3, label: '三' },
    { n: 4, label: '四' },
    { n: 5, label: '五' },
    { n: 6, label: '六' },
    { n: 7, label: '日' },
  ];
  const CN = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];

  function weekdaySummary(ds: number[]): string {
    const s = [...ds].sort((a, b) => a - b);
    if (s.length === 7) return '每天';
    if (s.length === 5 && s.every((v, i) => v === i + 1)) return '周一至周五';
    if (s.length === 2 && s[0] === 6 && s[1] === 7) return '周末';
    return s.map((v) => CN[v]).join('、');
  }

  function toggleWeekday(n: number) {
    weekdays = weekdays.includes(n)
      ? weekdays.filter((x) => x !== n)
      : [...weekdays, n].sort((a, b) => a - b);
  }

  function say(msg: string) {
    status = msg;
    void tick().then(() => statusEl?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  $effect(() => {
    if (open) {
      status = '';
      fromDate = today.iso;
      dayCount = 7;
    }
  });

  function toMinutes(v: string): number | null {
    const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (h < 0 || h > 23 || mi < 0 || mi > 59) return null;
    return h * 60 + mi;
  }

  function resetForm() {
    editingId = null;
    title = '';
    startClock = '08:00';
    estMin = 30;
    note = '';
    weekdays = [1, 2, 3, 4, 5, 6, 7];
    includeHolidays = true;
  }

  function editHabit(h: HabitTask) {
    editingId = h.id;
    title = h.title;
    startClock = fmtClock(h.startMin);
    estMin = h.estMin;
    note = h.note ?? '';
    weekdays = [...(h.weekdays?.length ? h.weekdays : [1, 2, 3, 4, 5, 6, 7])];
    includeHolidays = h.includeHolidays !== false;
    status = '';
    formEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function saveTemplate() {
    const clean = title.trim();
    if (!clean) {
      say('先写任务标题');
      return;
    }
    const start = toMinutes(startClock);
    if (start === null) {
      say('开始时间格式不对，请用 HH:MM');
      return;
    }
    const minutes = Math.max(5, Math.min(24 * 60, Math.round((Number(estMin) || 30) / 5) * 5));
    if (start + minutes > 24 * 60) {
      say('开始时间加时长超过 24:00，请把开始时间调早或缩短时长');
      return;
    }
    if (!weekdays.length) {
      say('每周至少选一天');
      return;
    }
    const rec: HabitTask = {
      id: editingId ?? `habit-${crypto.randomUUID()}`,
      title: clean.slice(0, 200),
      startMin: start,
      estMin: minutes,
      weekdays: [...weekdays].sort((a, b) => a - b),
      includeHolidays,
      ...(note.trim() ? { note: note.trim() } : {}),
    };
    setHabits(editingId ? settings.habits.map((h) => (h.id === editingId ? rec : h)) : [...settings.habits, rec]);
    say(editingId ? `已更新「${rec.title}」` : `已添加「${rec.title}」到惯性任务`);
    resetForm();
  }

  function deleteHabit(h: HabitTask) {
    if (!window.confirm(`从惯性任务里删除「${h.title}」？已经加到日历里的任务不受影响。`)) return;
    setHabits(settings.habits.filter((x) => x.id !== h.id));
    if (editingId === h.id) resetForm();
    say(`已删除惯性任务「${h.title}」`);
  }

  function datesFrom(): string[] {
    const [y, m, d] = fromDate.split('-').map(Number);
    if (!y || !m || !d) return [];
    const n = Math.max(1, Math.min(366, Math.round(Number(dayCount) || 1)));
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const x = new Date(y, m - 1, d + i);
      out.push(isoOf(x));
    }
    return out;
  }

  async function applyHabits() {
    if (busy) return;
    if (!settings.habits.length) {
      say('先添加至少一条惯性任务，再批量添加');
      return;
    }
    const dates = datesFrom();
    if (!dates.length) {
      say('开始日期不对');
      return;
    }
    busy = true;
    say('正在批量添加…');
    try {
      // 内置/已缓存年份在 ensureHolidayYear 里是同步生效的；剩下的联网更新可能很慢
      // （原生 CapacitorHttp 在离线/被墙时要等十秒左右），绝不能卡住批量写入。
      // 所以最多等 300ms 让快网的新数据赶上，慢网/离线直接按内置快照与本地星期规则继续。
      const years = [...new Set(dates.map((d) => Number(d.slice(0, 4))))];
      const refresh = Promise.all(years.map((y) => ensureHolidayYear(y).catch(() => {})));
      await Promise.race([refresh, new Promise<void>((resolve) => setTimeout(resolve, 300))]);
      const res = await addHabitTasks(settings.habits, dates);
      const parts = res.days === 0 && res.filtered > 0
        ? ['这段时间没有符合星期/节假日规则的日期']
        : [`已加到 ${res.days} 天：新增 ${res.added} 条`];
      if (res.skipped) parts.push(`跳过已存在 ${res.skipped} 条`);
      if (res.moved) parts.push(`顺延相撞任务 ${res.moved} 条`);
      if (res.filtered) parts.push(`按星期/节假日略过 ${res.filtered} 天次`);
      say(parts.join('，'));
    } catch (e) {
      say(`批量添加失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      busy = false;
    }
  }
</script>

{#if open}
  <div class="overlay">
    <button class="mask" type="button" aria-label="关闭惯性任务" onclick={onClose}></button>
    <div class="sheet" role="dialog" aria-modal="true" aria-label="惯性任务" tabindex="-1">
      <header>
        <h3>惯性任务</h3>
        <button class="x" type="button" onclick={onClose} aria-label="关闭">×</button>
      </header>
      {#if status}
        <p class="status" role="status" bind:this={statusEl}>{status}</p>
      {/if}
      <p class="hint">
        把每天都会做的事存成模板（比如喝水、背单词、晚上拉伸）。选一个起始日期和天数，一键加到每一天；
        每条模板可以指定每周哪几天、以及法定节假日是否也添加；重复点不会重复添加，已经存在的同模板任务会跳过。
      </p>

      <div class="templates" bind:this={formEl}>
        {#if settings.habits.length}
          {#each settings.habits as h (h.id)}
            <div class="tpl" class:editing={editingId === h.id}>
              <div class="tpl-main">
                <span class="tpl-title">{h.title}</span>
                <span class="tpl-meta num">{fmtClock(h.startMin)} · {fmtDur(h.estMin)}{#if h.note} · 有备注{/if}</span>
                <span class="tpl-days">{weekdaySummary(h.weekdays)} · {h.includeHolidays ? '节假日也添加' : '跳过法定节假日'}</span>
              </div>
              <button class="mini" type="button" onclick={() => editHabit(h)}>编辑</button>
              <button class="mini danger" type="button" onclick={() => deleteHabit(h)}>删除</button>
            </div>
          {/each}
        {:else}
          <p class="empty">还没有惯性任务。先在下面写一条。</p>
        {/if}
      </div>

      <div class="form">
        <h4>{editingId ? '编辑惯性任务' : '添加惯性任务'}</h4>
        <label class="field">
          <span>任务标题</span>
          <input bind:value={title} type="text" maxlength="200" placeholder="比如：喝水、背单词、拉伸" />
        </label>
        <div class="two">
          <label class="field">
            <span>开始时间</span>
            <input bind:value={startClock} type="time" step="300" />
          </label>
          <label class="field">
            <span>时长（分钟）</span>
            <input bind:value={estMin} type="number" min="5" max="1440" step="5" inputmode="numeric" />
          </label>
        </div>
        <label class="field">
          <span>备注（可空）</span>
          <input bind:value={note} type="text" maxlength="500" placeholder="可选，显示在时间轴任务块里" />
        </label>
        <div class="field">
          <span>每周哪几天</span>
          <div class="wdays" role="group" aria-label="每周重复日">
            {#each WDS as w (w.n)}
              <button
                type="button"
                class="wday"
                class:on={weekdays.includes(w.n)}
                aria-pressed={weekdays.includes(w.n)}
                aria-label={`周${w.label}`}
                onclick={() => toggleWeekday(w.n)}
              >{w.label}</button>
            {/each}
          </div>
        </div>
        <label class="check">
          <input type="checkbox" bind:checked={includeHolidays} />
          <span>法定节假日也添加</span>
        </label>
        <p class="hint small">关掉后，遇到法定休假日（含连休）自动跳过；调休上班日按上面所选的星期照常判断。</p>
        <div class="form-actions">
          <button class="primary" type="button" onclick={saveTemplate}>{editingId ? '保存修改' : '添加为惯性任务'}</button>
          {#if editingId}
            <button class="ghost" type="button" onclick={() => { resetForm(); status = ''; }}>取消编辑</button>
          {/if}
        </div>
      </div>

      <div class="batch">
        <h4>批量加到日历</h4>
        <div class="two">
          <label class="field">
            <span>从哪天开始</span>
            <input bind:value={fromDate} type="date" />
          </label>
          <label class="field">
            <span>连续天数</span>
            <input bind:value={dayCount} type="number" min="1" max="366" step="1" inputmode="numeric" />
          </label>
        </div>
        <p class="hint small">从开始日期起共 {Math.max(1, Math.min(366, Math.round(Number(dayCount) || 1)))} 个自然日。每条惯性任务按自己的星期与节假日规则筛选，不符合的日子不会添加；标题、开始时间和时长可在每条任务里继续改。</p>
        <button class="primary wide" type="button" disabled={busy || !settings.habits.length} onclick={applyHabits}>
          {busy ? '正在添加…' : `把 ${settings.habits.length} 条惯性任务批量加进日历`}
        </button>
      </div>

    </div>
  </div>
{/if}

<style>
  .overlay {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: grid;
    place-items: center;
    padding: 16px;
  }

  .mask {
    position: absolute;
    inset: 0;
    border: 0;
    padding: 0;
    background: rgba(0, 0, 0, 0.45);
  }

  .sheet {
    position: relative;
    z-index: 1;
    width: min(440px, 100%);
    max-height: 90vh;
    overflow-y: auto;
    padding: 16px;
    border: 1px solid var(--line);
    border-radius: 18px;
    background: var(--card);
    color: var(--ink);
    box-shadow: 0 18px 50px -20px rgb(15 23 42 / 35%);
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  h3 {
    margin: 0;
    font-size: var(--t-title);
    font-weight: 600;
  }

  .x {
    width: 36px;
    height: 36px;
    border: 0;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--ink-2);
    font-size: 21px;
    line-height: 1;
  }

  h4 {
    margin: 0 0 2px;
    font-size: var(--t-body);
    font-weight: 600;
  }

  .hint {
    margin: 10px 2px 0;
    font-size: var(--t-sub);
    line-height: 1.5;
    color: var(--ink-3);
  }

  .hint.small {
    font-size: var(--t-micro);
    margin: 2px 0 10px;
  }

  .templates {
    display: grid;
    gap: 6px;
    margin-top: 12px;
  }

  .tpl {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 46px;
    padding: 7px 8px 7px 12px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--paper);
  }

  .tpl.editing {
    border-color: var(--accent);
    background: var(--accent-soft);
  }

  .tpl-main {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 2px;
  }

  .tpl-title {
    font-size: var(--t-body);
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tpl-meta {
    font-size: var(--t-micro);
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tpl-days {
    font-size: var(--t-micro);
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .empty {
    margin: 4px 0;
    font-size: var(--t-sub);
    color: var(--ink-3);
  }

  .form,
  .batch {
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }

  .field {
    display: grid;
    gap: 5px;
    margin: 9px 0;
    font-size: var(--t-sub);
    color: var(--ink-2);
  }

  input {
    width: 100%;
    min-width: 0;
    height: 40px;
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--paper);
    color: var(--ink);
    font: inherit;
    font-size: var(--t-body);
  }

  input:focus {
    outline: 2px solid var(--accent-soft);
    border-color: var(--accent);
  }

  .wdays {
    display: flex;
    gap: 6px;
  }

  .wday {
    flex: 1;
    min-width: 0;
    height: 40px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--paper);
    color: var(--ink-2);
    font-size: var(--t-sub);
    font-weight: 600;
  }

  .wday.on {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--on-accent);
  }

  .check {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
    margin: 8px 0 2px;
    font-size: var(--t-body);
    color: var(--ink);
    cursor: pointer;
  }

  .check input[type='checkbox'] {
    flex: none;
    width: 20px;
    height: 20px;
    padding: 0;
    margin: 0;
    accent-color: var(--accent);
  }

  .two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .form-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 4px;
  }

  button {
    font: inherit;
    -webkit-tap-highlight-color: transparent;
  }

  .primary,
  .ghost,
  .mini {
    border: 0;
    border-radius: 10px;
    padding: 10px 14px;
    font-size: var(--t-sub);
    font-weight: 600;
  }

  .primary {
    background: var(--accent);
    color: var(--on-accent);
  }

  .primary.wide {
    width: 100%;
    min-height: 44px;
    padding: 12px 14px;
    font-size: var(--t-body);
  }

  .ghost {
    background: var(--accent-soft);
    color: var(--accent-ink);
  }

  .mini {
    flex: none;
    min-width: 44px;
    min-height: 36px;
    padding: 6px 8px;
    background: var(--accent-soft);
    color: var(--accent-ink);
    font-size: var(--t-micro);
  }

  .mini.danger {
    color: var(--danger);
    background: var(--danger-soft);
  }

  .primary:disabled {
    opacity: 0.55;
  }

  .status {
    margin: 12px 2px 0;
    padding: 9px 11px;
    border-radius: 10px;
    background: var(--accent-soft);
    color: var(--ink-2);
    font-size: var(--t-sub);
    line-height: 1.5;
  }
</style>
