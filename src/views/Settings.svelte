<script lang="ts">
  import { dumpAll, restoreAll } from '../lib/db';
  import { day as store, ensureLoaded, refreshWeather } from '../lib/repo.svelte';
  import { today } from '../lib/today.svelte';
  import {
    pendingCount,
    reschedule,
    ensurePermission,
    permissionState,
    scheduleTest,
    exactAlarmState,
    openExactAlarmSetting,
    diagnose,
  } from '../lib/notify';
  import { formatTouchLog } from '../lib/touchlog';
  import Picker from '../lib/Picker.svelte';
  import ClockDial from '../lib/ClockDial.svelte';
  import {
    settings,
    setDefaultEst,
    setDayBudget,
    setLeadMin,
    setTheme,
    setFontScale,
    setWorkWindow,
    setAutoAdapt,
    fmtDur,
    fmtClock,
  } from '../lib/settings.svelte';
  import { weatherStatus, resetLocation } from '../lib/weather.svelte';
  import ScheduleSettings from '../lib/ScheduleSettings.svelte';
  import HabitSettings from '../lib/HabitSettings.svelte';

  type Row = {
    label: string;
    value?: string;
    /** 标签下面的解释行：长句放这里，不跟标签抢那一行的宽度。 */
    sub?: string;
    /** 值用危险色（比如"失败"），让出错这一行自己跳出来。 */
    warn?: boolean;
    chevron?: boolean;
    danger?: boolean;
    action?:
      | 'export'
      | 'import'
      | 'clear'
      | 'est'
      | 'budget'
      | 'relocate'
      | 'lead'
      | 'theme'
      | 'font'
      | 'workStart'
      | 'workEnd'
      | 'remind'
      | 'test'
      | 'adapt'
      | 'schedule'
      | 'habits';
  };
  type Group = { title: string; rows: Row[] };

  let note = $state('');
  let pending = $state(0);
  let notifyOn = $state(false);
  let perm = $state<'granted' | 'denied' | 'prompt' | 'unsupported'>('prompt');
  let exact = $state<'granted' | 'denied' | 'prompt' | 'unsupported'>('prompt');
  let fileInput = $state<HTMLInputElement | null>(null);
  let scheduleOpen = $state(false);
  let habitOpen = $state(false);

  type PickKind = 'lead' | 'est' | 'budget' | 'workStart' | 'workEnd' | 'theme' | 'font';
  let picker = $state<{
    kind: PickKind;
    title: string;
    options: { value: number; label: string }[];
    value: number;
  } | null>(null);

  const range = (from: number, to: number, step: number) => {
    const out: number[] = [];
    for (let v = from; v <= to; v += step) out.push(v);
    return out;
  };

  $effect(() => {
    void permissionState().then((s) => {
      perm = s;
      notifyOn = s === 'granted';
    });
    void pendingCount().then((n) => (pending = n));
    void exactAlarmState().then((v) => (exact = v));
  });

  const groups: Group[] = $derived.by(() => [
    {
      title: '外观',
      rows: [
        {
          label: '主题',
          value: settings.theme === 'dark' ? '深色' : '浅色',
          action: 'theme',
          chevron: true,
        },
        {
          label: '字体大小',
          value:
            settings.fontScale === 'small' ? '小' : settings.fontScale === 'large' ? '大' : '标准',
          action: 'font',
          chevron: true,
        },
      ],
    },
    {
      title: '时间',
      rows: [
        { label: '工作开始', value: fmtClock(settings.workStart), action: 'workStart', chevron: true },
        { label: '工作结束', value: fmtClock(settings.workEnd), action: 'workEnd', chevron: true },
        {
          label: '新任务默认估时',
          value: fmtDur(settings.defaultEst),
          action: 'est',
          chevron: true,
        },
        { label: '一天预算', value: fmtDur(settings.dayBudget), action: 'budget', chevron: true },
        {
          label: '自动估时',
          value: settings.autoAdapt ? '开' : '关',
          action: 'adapt',
          chevron: true,
        },
      ],
    },
    {
      title: '习惯',
      rows: [
        {
          label: '惯性任务',
          value: settings.habits.length ? `${settings.habits.length} 条` : '未设置',
          action: 'habits',
          chevron: true,
          sub: '设置固定要做的事，可按每周哪几天和是否跳过法定节假日，再批量加到日历；重复添加会自动跳过。',
        },
      ],
    },
    {
      title: '课表',
      rows: [
        {
          label: '课表同步',
          value: settings.scheduleUrl ? '已保存链接' : '未设置',
          action: 'schedule',
          chevron: true,
          sub: '粘贴微信分享链接；可在下面手动维护节次上下课时间，并按课程 id 幂等导入。',
        },
      ],
    },
    {
      title: '天气',
      rows: [
        {
          label: '城市',
          value: weatherStatus.city || '自动定位中',
          action: 'relocate',
          chevron: true,
        },
        {
          label: '数据来源',
          value:
            weatherStatus.state === 'ok'
              ? 'Open-Meteo'
              : weatherStatus.state === 'loading'
                ? '请求中…'
                : weatherStatus.state === 'fail'
                  ? '失败'
                  : '未请求',
          warn: weatherStatus.state === 'fail',
          // 失败原因是一整句话，放在标签下面单独一行，别塞进右侧值里挤标签。
          sub:
            weatherStatus.state === 'fail'
              ? `${weatherStatus.reason}（点「城市」重新定位）`
              : undefined,
        },
      ],
    },
    {
      title: '通知',
      rows: [
        {
          label: '到点提醒',
          value:
            perm === 'unsupported'
              ? '仅手机可用'
              : perm === 'denied'
                ? '被拒绝'
                : perm === 'prompt'
                  ? '点此授权'
                  : pending
                    ? `已排 ${pending} 条`
                    : '已授权',
          action: 'remind',
          chevron: true,
        },
        {
          label: '精确闹钟',
          value:
            exact === 'unsupported'
              ? '仅手机可用'
              : exact === 'granted'
                ? '已允许'
                : '未允许 · 点此去开',
          action: 'exact',
          chevron: true,
        },
        { label: '测试提醒', value: '10 秒后响', action: 'test', chevron: true },
        { label: '通知诊断', value: '点一下看各环节状态', action: 'diagnose', chevron: true },
  { label: '触摸诊断', value: '点一下看手指落在哪个元素上', action: 'touch', chevron: true },
        {
          label: '提前多久',
          value: settings.leadMin > 0 ? `提前 ${settings.leadMin} 分钟` : '准点提醒',
          action: 'lead',
          chevron: true,
        },
      ],
    },
    {
      title: '数据',
      rows: [
        { label: '导出 JSON', action: 'export', chevron: true },
        { label: '导入 JSON', action: 'import', chevron: true },
        { label: '清空数据', action: 'clear', danger: true },
      ],
    },
  ]);

  const pad = (n: number) => String(n).padStart(2, '0');

  async function onExport() {
    const { tasks, days } = await dumpAll();
    const blob = new Blob([JSON.stringify({ tasks, days }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date();
    a.href = url;
    a.download = `排程助手-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    note = `已导出 ${tasks.length} 条任务、${days.length} 天记录`;
  }

  function pickFile() {
    fileInput?.click();
  }

  async function onFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    try {
      const data = JSON.parse(await file.text()) as { tasks?: unknown; days?: unknown };
      if (!Array.isArray(data.tasks)) throw new Error('文件里没有 tasks 数组');
      const tasks = (data.tasks as Record<string, unknown>[]).filter(
        (t) => typeof t?.id === 'string' && typeof t?.date === 'string' && typeof t?.title === 'string',
      ) as never[];
      const days = Array.isArray(data.days) ? (data.days as never[]) : [];
      if (!tasks.length) throw new Error('没有可导入的任务');
      await restoreAll({ tasks, days });
      await ensureLoaded(today.iso);
      note = `已导入 ${tasks.length} 条任务`;
    } catch (err) {
      note = `导入失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  async function onClear() {
    if (!confirm('清空全部任务和天气记录？此操作不可撤销。')) return;
    await restoreAll({ tasks: [], days: [] });
    note = '已清空（旧数据已被覆盖，可用导出的 JSON 恢复）';
  }

  /** Location is automatic: ask the system again, then refetch the day. */
  async function relocate() {
    resetLocation();
    note = '正在定位…';
    const wx = await refreshWeather(today.iso);
    note = wx
      ? `已定位到 ${wx.city}，${wx.hourly.length} 小时读数`
      : weatherStatus.reason.includes('没有定位')
        ? '没拿到位置：请在系统设置里允许本应用使用定位'
        : `定位到了，但天气没取到（${weatherStatus.reason}）`;
  }

  function openPicker(
    kind: PickKind,
    title: string,
    options: { value: number; label: string }[],
    value: number,
  ) {
    picker = { kind, title, options, value };
  }

  function applyPick(v: number) {
    const kind = picker?.kind;
    if (!kind) return;
    if (kind === 'lead') {
      setLeadMin(v);
      note = v > 0 ? `以后提前 ${v} 分钟提醒` : '改成准点提醒';
      void reschedule(store.iso, store.tasks, new Date().getHours() * 60 + new Date().getMinutes());
    }
    if (kind === 'est') {
      setDefaultEst(v);
      note = `新任务默认按 ${fmtDur(v)} 估`;
    }
    if (kind === 'budget') {
      setDayBudget(v);
      note = `一天预算改为 ${fmtDur(v)}`;
    }
    if (kind === 'workStart') {
      setWorkWindow(Math.min(v, settings.workEnd - 30), settings.workEnd);
      note = `工作时段从 ${fmtClock(settings.workStart)} 开始`;
    }
    if (kind === 'workEnd') {
      setWorkWindow(settings.workStart, Math.max(v, settings.workStart + 30));
      note = `下班时间 ${fmtClock(settings.workEnd)}`;
    }
    if (kind === 'theme') setTheme(v === 1 ? 'dark' : 'light');
    if (kind === 'font') setFontScale(v === 0 ? 'small' : v === 2 ? 'large' : 'std');
  }

  /** Ask the OS for notification permission, then say plainly what happened. */
  async function askNotify() {
    const granted = await ensurePermission();
    notifyOn = granted;
    if (!granted) {
      note = '未授权：去 系统设置 → 应用 → 排程助手 → 通知 打开';
      return;
    }
    const n = await reschedule(
      store.iso,
      store.tasks,
      new Date().getHours() * 60 + new Date().getMinutes(),
    );
    pending = n;
    note = n ? `已授权，排了 ${n} 条提醒` : '已授权；今天没有需要提醒的任务';
  }

  function run(row: Row) {
    if (row.action === 'schedule') scheduleOpen = true;
    if (row.action === 'habits') habitOpen = true;
    if (row.action === 'remind') void askNotify();
    if (row.action === 'diagnose') {
      void diagnose().then((text) => (note = text));
    }
    if (row.action === 'touch') {
      note = formatTouchLog();
    }
    if (row.action === 'exact') {
      void openExactAlarmSetting().then((ok) => {
        note = ok
          ? '已打开系统的闹钟和提醒设置：把「允许」打开，到点提醒才能在后台准点响'
          : '这台设备没有这个设置项，提醒会由系统自己决定是否准时';
        void exactAlarmState().then((v) => (exact = v));
      });
    }
    if (row.action === 'test') {
      void scheduleTest().then((ok) => {
        note = ok ? '已排好，10 秒后应弹出一条「测试提醒」' : '排不上：先点「到点提醒」把权限打开';
        void permissionState().then((s) => (perm = s));
      });
    }
    if (row.action === 'adapt') {
      setAutoAdapt(!settings.autoAdapt);
      note = settings.autoAdapt
        ? '已开启：新任务按各自的标题和历史用时估时'
        : '已关闭：新任务统一用上面的默认估时';
    }
    if (row.action === 'theme') {
      openPicker(
        'theme',
        '主题',
        [0, 1].map((v) => ({ value: v, label: v === 1 ? '深色' : '浅色' })),
        settings.theme === 'dark' ? 1 : 0,
      );
    }
    if (row.action === 'font') {
      openPicker(
        'font',
        '字体大小',
        [0, 1, 2].map((v) => ({ value: v, label: v === 0 ? '小' : v === 2 ? '大' : '标准' })),
        settings.fontScale === 'small' ? 0 : settings.fontScale === 'large' ? 2 : 1,
      );
    }
    if (row.action === 'workStart') {
      openPicker(
        'workStart',
        '工作开始',
        range(0, 23 * 60, 30).map((v) => ({ value: v, label: fmtClock(v) })),
        settings.workStart,
      );
    }
    if (row.action === 'workEnd') {
      openPicker(
        'workEnd',
        '工作结束',
        range(0, 24 * 60, 30).map((v) => ({ value: v, label: fmtClock(v) })),
        settings.workEnd,
      );
    }
    if (row.action === 'lead') {
      openPicker(
        'lead',
        '提前多久提醒',
        range(0, 240, 5).map((v) => ({
          value: v,
          label: v === 0 ? '准点提醒' : `提前 ${v} 分钟`,
        })),
        settings.leadMin,
      );
    }
    if (row.action === 'relocate') void relocate();
    if (row.action === 'est') {
      openPicker(
        'est',
        '新任务默认估时',
        range(5, 240, 5).map((v) => ({ value: v, label: fmtDur(v) })),
        settings.defaultEst,
      );
    }
    if (row.action === 'budget') {
      openPicker(
        'budget',
        '一天预算',
        range(60, 960, 30).map((v) => ({ value: v, label: fmtDur(v) })),
        settings.dayBudget,
      );
    }
    if (row.action === 'export') void onExport();
    if (row.action === 'import') pickFile();
    if (row.action === 'clear') void onClear();
  }
</script>

<div class="scroll">
  {#each groups as g (g.title)}
    <section>
      <h2>{g.title}</h2>
      <div class="card">
        {#each g.rows as r (r.label)}
          <button
            class="row"
            class:danger={r.danger}
            class:actionable={!!r.action}
            onclick={() => run(r)}
          >
            <!-- 第一行：标签 / 值 / 箭头。解释单独占下面一行，
                 否则长句会把右侧的值挤成 "失…"。 -->
            <span class="top">
              <span class="label">{r.label}</span>
              {#if r.value}
                <span class="value num" class:warn={r.warn}>{r.value}</span>
              {/if}
              {#if r.chevron}
                <span class="chev">›</span>
              {/if}
            </span>
            {#if r.sub}
              <span class="sub">{r.sub}</span>
            {/if}
          </button>
        {/each}
      </div>
    </section>
  {/each}

  {#if note}
    <p class="note">{note}</p>
  {/if}
</div>

{#if picker}
  {#if picker.kind === 'workStart' || picker.kind === 'workEnd'}
    <ClockDial
      title={picker.title}
      value={picker.value}
      onPick={(v) => applyPick(v)}
      onClose={() => (picker = null)}
    />
  {:else}
    <Picker
      title={picker.title}
      options={picker.options}
      value={picker.value}
      onPick={(v) => applyPick(v)}
      onClose={() => (picker = null)}
    />
  {/if}
{/if}

<input
  bind:this={fileInput}
  type="file"
  accept="application/json"
  onchange={onFile}
  hidden
/>

<ScheduleSettings open={scheduleOpen} onClose={() => (scheduleOpen = false)} />
<HabitSettings open={habitOpen} onClose={() => (habitOpen = false)} />

<style>
  .scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 4px var(--pad) calc(80px + env(safe-area-inset-bottom));
  }

  h2 {
    margin: 18px 0 6px;
    font-size: 12px;
    font-weight: 500;
    color: var(--ink-3);
    letter-spacing: 0.02em;
  }

  .card {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: var(--r-card);
    overflow: hidden;
  }

  .row {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 3px;
    width: 100%;
    min-height: 46px;
    padding: 11px 14px;
    text-align: left;
    border-bottom: 1px solid var(--line);
  }

  .row:last-child {
    border-bottom: 0;
  }

  .row.actionable:active {
    background: var(--accent-soft);
  }

  .row.danger .label {
    color: var(--danger);
  }

  /* 标签 / 值 / 箭头这一行：值贴着右边，标签让位给省略号。 */
  .top {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
  }

  .label {
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--t-body);
    color: var(--ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* 解释行：独占整行宽度，能完整折行，不和值抢地方。 */
  .sub {
    font-size: var(--t-sub);
    line-height: 1.45;
    color: var(--ink-3);
  }

  .value.warn {
    color: var(--danger);
    font-weight: 500;
  }

  .value {
    flex: none;
    max-width: 56%;
    text-align: right;
    font-size: var(--t-sub);
    color: var(--ink-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .chev {
    flex: none;
    color: var(--ink-3);
    font-size: var(--t-title);
    line-height: 1;
  }

  .note {
    margin: 12px 4px 0;
    font-size: var(--t-sub);
    line-height: 1.5;
    color: var(--ink-2);
  }

  /* ---------- 重塑：更松的呼吸、更轻的卡片 ---------- */
  .scroll {
    padding: 4px var(--pad) 32px;
  }

  h2 {
    margin: 22px 0 8px;
    padding-left: 4px;
    font-size: var(--t-micro);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.08em;
  }

  section:first-of-type h2 {
    margin-top: 8px;
  }

  .card {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 20px;
    box-shadow: var(--shadow-card);
  }

  .row {
    min-height: 52px;
    padding: 13px 16px;
    gap: 4px;
  }

  .label {
    font-size: 14px;
    font-weight: 500;
  }

  .value {
    font-size: var(--t-sub);
    color: var(--ink-3);
  }

  .chev {
    color: var(--ink-3);
    font-size: 18px;
    font-weight: 300;
  }

  .sub {
    font-size: var(--t-sub);
    line-height: 1.5;
    color: var(--ink-3);
  }
</style>
