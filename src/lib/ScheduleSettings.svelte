<script lang="ts">
  import { settings, setScheduleUrl, setPeriodTime, setLastScheduleSync } from './settings.svelte';
  import { fetchScheduleCourses } from './schedule';
  import { importScheduleCourses } from './repo.svelte';
  import { parseClockInput, toClockInput } from './schedule-core';

  let { open, onClose }: { open: boolean; onClose: () => void } = $props();

  let url = $state(settings.scheduleUrl);
  let busy = $state(false);
  let status = $state('');

  $effect(() => {
    if (open) {
      url = settings.scheduleUrl;
      status = '';
    }
  });

  function onTime(id: string, field: 'startMin' | 'endMin', e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const v = parseClockInput(input.value);
    if (v === null) {
      status = '时间格式不对，请用 HH:MM';
      return;
    }
    setPeriodTime(id, field, v);
  }

  async function saveOnly() {
    setScheduleUrl(url);
    status = '链接已保存在本机';
  }

  async function pasteClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        url = text.trim();
        status = '已从剪贴板粘贴，点“保存并立即同步”';
      } else {
        status = '剪贴板为空，请长按输入框手动粘贴';
      }
    } catch {
      status = '读不到剪贴板，请长按输入框手动粘贴';
    }
  }

  async function syncNow() {
    if (busy) return;
    busy = true;
    status = '正在校验并同步…';
    try {
      setScheduleUrl(url);
      const result = await fetchScheduleCourses(settings.scheduleUrl, settings.periods);
      const imported = await importScheduleCourses(result.courses);
      setLastScheduleSync(new Date().toISOString());
      const parts = [
        `新增 ${imported.added}`,
        `更新 ${imported.updated}`,
        `跳过 ${result.skipped}`,
        `已取 ${result.weeks.length} 周`,
      ];
      status = `同步完成：${parts.join('，')}`;
      if (result.errors.length) status += `；${result.errors.slice(0, 2).join('；')}`;
    } catch (e) {
      status = `同步失败：${e instanceof Error ? e.message : String(e)}`;
    } finally {
      busy = false;
    }
  }

  function fmtSync(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}-${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
</script>

{#if open}
  <div class="overlay">
    <button class="mask" type="button" aria-label="关闭课表同步" onclick={onClose}></button>
    <div class="sheet" role="dialog" aria-modal="true" aria-label="课表同步" tabindex="-1">
      <header>
        <h3>课表同步</h3>
        <button class="x" onclick={onClose} aria-label="关闭">×</button>
      </header>

      <label class="field">
        <span>微信分享链接</span>
        <textarea
          rows="3"
          bind:value={url}
          placeholder="粘贴 LookLog 课表链接…"
          autocapitalize="off"
          autocorrect="off"
          spellcheck={false}
        ></textarea>
      </label>

      <div class="actions">
        <button type="button" class="ghost" disabled={busy} onclick={pasteClipboard}>
          从剪贴板粘贴
        </button>
        <button class="primary" disabled={busy || !url.trim()} onclick={syncNow}>
          {busy ? '同步中…' : '保存并立即同步'}
        </button>
        <button class="ghost" disabled={busy} onclick={saveOnly}>仅保存链接</button>
      </div>

      {#if status}
        <p class="status" class:error={status.startsWith('同步失败')}>{status}</p>
      {/if}
      {#if settings.lastScheduleSync}
        <p class="hint">上次成功同步：{fmtSync(settings.lastScheduleSync)}</p>
      {/if}
      <p class="hint">
        分享链接相当于课表读取凭证：只保存在本机设置里，请求只直连链接里的学校地址，不会发到别处，也别把链接转发给别人；换手机或失效后需从微信重新复制。
      </p>
      <p class="hint">
        同步时机：只在打开应用或回到前台时，若已过 04:00 / 16:00 且那一次还没同步，就补做一次。
        04:00 / 16:00 的原生后台准点同步尚未实现——应用不在前台时不会自动拉课表，闹钟只用于任务提醒。
      </p>

      <div class="periods">
        <h4>节次 / 固定时间段</h4>
        {#each settings.periods as p (p.id)}
          <div class="period">
            <span class="plabel">{p.label}</span>
            <input
              type="time"
              step="300"
              value={toClockInput(p.startMin)}
              onchange={(e) => onTime(p.id, 'startMin', e)}
              aria-label={`${p.label} 上课时间`}
            />
            <span class="sep">至</span>
            <input
              type="time"
              step="300"
              value={toClockInput(p.endMin)}
              onchange={(e) => onTime(p.id, 'endMin', e)}
              aria-label={`${p.label} 下课时间`}
            />
          </div>
        {/each}
      </div>
    </div>
  </div>
{/if}

<style>
  .overlay {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }

  .mask {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border: 0;
    padding: 0;
    background: rgba(0, 0, 0, 0.45);
  }

  .sheet {
    position: relative;
    z-index: 1;
    width: min(440px, 100%);
    max-height: 88vh;
    overflow-y: auto;
    padding: 16px;
    border: 1px solid var(--line);
    border-radius: 18px;
    background: var(--card);
    color: var(--ink);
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
    width: 32px;
    height: 32px;
    border: 0;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--ink-2);
    font-size: 20px;
    line-height: 1;
  }

  .field {
    display: grid;
    gap: 6px;
    margin: 14px 0 10px;
    font-size: var(--t-sub);
    color: var(--ink-2);
  }

  textarea {
    width: 100%;
    min-height: 72px;
    resize: vertical;
    padding: 10px;
    border: 1px solid var(--line);
    border-radius: var(--r-input, 12px);
    background: var(--paper, var(--card));
    color: var(--ink);
    font: inherit;
    font-size: var(--t-body);
  }

  .actions {
    display: grid;
    gap: 8px;
  }

  .actions button {
    width: 100%;
    padding: 11px 14px;
    border: 0;
    border-radius: 12px;
    font: inherit;
    font-size: var(--t-body);
  }

  .primary {
    background: var(--accent);
    color: var(--on-accent);
  }

  .ghost {
    background: var(--accent-soft);
    color: var(--accent-ink);
  }

  button:disabled {
    opacity: 0.6;
  }

  .status {
    margin: 10px 2px 0;
    font-size: var(--t-sub);
    line-height: 1.45;
    color: var(--ink-2);
  }

  .status.error {
    color: var(--danger);
  }

  .hint {
    margin: 8px 2px 0;
    font-size: var(--t-sub);
    line-height: 1.5;
    color: var(--ink-3);
  }

  .periods {
    margin-top: 14px;
    border-top: 1px solid var(--line);
    padding-top: 10px;
  }

  h4 {
    margin: 4px 0 8px;
    font-size: var(--t-body);
    font-weight: 600;
  }

  .period {
    display: grid;
    grid-template-columns: 1fr 78px 16px 78px;
    gap: 6px;
    align-items: center;
    padding: 7px 0;
    border-bottom: 1px solid var(--line);
  }

  .period:last-child {
    border-bottom: 0;
  }

  .plabel {
    font-size: var(--t-sub);
    color: var(--ink);
    white-space: nowrap;
  }

  .sep {
    text-align: center;
    color: var(--ink-3);
    font-size: var(--t-sub);
  }

  input[type='time'] {
    width: 100%;
    min-width: 0;
    padding: 4px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--paper, var(--card));
    color: var(--ink);
    font: inherit;
    font-size: var(--t-sub);
  }
</style>
