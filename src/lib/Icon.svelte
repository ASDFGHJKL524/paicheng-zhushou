<script lang="ts">
  let { name, size = 20 }: { name: string; size?: number } = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.6"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  {#if name === 'calendar'}
    <rect
      x="3.5"
      y="5"
      width="17"
      height="15.5"
      rx="3"
    />
    <path d="M3.5 10h17M8.5 3v4M15.5 3v4" />
  {:else if name === 'timeline'}
    <path d="M5.5 4v16" />
    <rect
      x="10"
      y="6.5"
      width="9"
      height="4.5"
      rx="2.25"
    />
    <rect
      x="10"
      y="14"
      width="6"
      height="4.5"
      rx="2.25"
    />
  {:else if name === 'chart'}
    <path d="M5 19V9M12 19V5M19 19v-6" />
  {:else if name === 'grid'}
    <rect x="4" y="4" width="7" height="7" rx="2" />
    <rect x="13" y="4" width="7" height="7" rx="2" />
    <rect x="4" y="13" width="7" height="7" rx="2" />
    <rect x="13" y="13" width="7" height="7" rx="2" />
  {:else if name === 'sliders'}
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle
      cx="15"
      cy="7"
      r="2"
      fill="currentColor"
      stroke="none"
    />
    <circle
      cx="9"
      cy="17"
      r="2"
      fill="currentColor"
      stroke="none"
    />
  {:else if name === 'more'}
    <circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" />
  {:else if name === 'sun'}
    <g stroke="var(--wx-ink, #5f6368)" stroke-width="2.2">
      <circle cx="12" cy="12" r="4.4" />
      <path d="M12 2.6v2.6M12 18.8v2.6M2.6 12h2.6M18.8 12h2.6" />
      <path d="M5.1 5.1l1.9 1.9M17 17l1.9 1.9M18.9 5.1L17 7M7 17l-1.9 1.9" />
    </g>
  {:else if name === 'moon'}
    <g stroke="var(--wx-ink, #5f6368)" stroke-width="2.1">
      <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z" />
    </g>
  {:else if name === 'close'}
    <path d="M6 6l12 12M18 6L6 18" />
  {:else if name === 'cloud'}
    <g stroke="var(--wx-ink, #5f6368)" stroke-width="2.1">
      <path d="M7.5 16a3.5 3.5 0 0 1-.4-6.98A5 5 0 0 1 17 9.3a3.4 3.4 0 0 1-.5 6.7z" />
    </g>
  {:else if name === 'partly'}
    <!-- 太阳与云都描边，两者分开不叠：实心点压上去放大像只小虫 -->
    <g stroke="var(--wx-ink, #5f6368)" stroke-width="2">
      <circle cx="7.4" cy="7.6" r="2.9" />
      <path d="M7.4 2.2v1.6M2 7.6h1.6M3.6 3.8l1.2 1.2M11.2 3.8l-1.2 1.2" />
    </g>
    <g stroke="var(--wx-ink, #5f6368)" stroke-width="2.1">
      <path d="M10.8 20.6a3.3 3.3 0 0 1-.5-6.6A4.3 4.3 0 0 1 18.9 15.4a2.8 2.8 0 0 1-.4 5.2z" />
    </g>
  {:else if name === 'fog'}
    <!-- 云 + 两条直横线（不是波纹：波纹读作水）。线一长一短，像被压低的能见度 -->
    <g stroke="var(--wx-ink, #5f6368)" stroke-width="2.1">
      <g transform="translate(0,-3.4)">
        <path d="M7.5 16a3.5 3.5 0 0 1-.4-6.98A5 5 0 0 1 17 9.3a3.4 3.4 0 0 1-.5 6.7z" />
      </g>
      <path d="M6 17h12.5M8.4 20.6h7.6" stroke-width="2.2" />
    </g>
  {:else if name === 'drizzle'}
    <!-- 细密的小圆点：轻、细、两颗（哥哥选的 A：1.0.0.17 的两点，冷蓝） -->
    <g stroke="var(--wx-ink, #5f6368)" stroke-width="2.1">
      <g transform="translate(0,-3)">
        <path d="M7.5 16a3.5 3.5 0 0 1-.4-6.98A5 5 0 0 1 17 9.3a3.4 3.4 0 0 1-.5 6.7z" />
      </g>
    </g>
    <g fill="var(--wx-wet, #3f6f96)">
      <circle cx="9.4" cy="18.4" r="1.15" />
      <circle cx="14.4" cy="20" r="1.15" />
    </g>
  {:else if name === 'rain'}
    <g stroke="var(--wx-ink, #5f6368)" stroke-width="2.1">
      <g transform="translate(0,-3)">
        <path d="M7.5 16a3.5 3.5 0 0 1-.4-6.98A5 5 0 0 1 17 9.3a3.4 3.4 0 0 1-.5 6.7z" />
      </g>
    </g>
    <path
      d="M9.4 17l-.9 4.2M14.6 17l-.9 4.2"
      stroke="var(--wx-wet, #3f6f96)"
      stroke-width="2.3"
    />
  {:else if name === 'heavy-rain'}
    <g stroke="var(--wx-ink, #5f6368)" stroke-width="2.1">
      <g transform="translate(0,-3.2)">
        <path d="M7.5 16a3.5 3.5 0 0 1-.4-6.98A5 5 0 0 1 17 9.3a3.4 3.4 0 0 1-.5 6.7z" />
      </g>
    </g>
    <path
      d="M7.4 16.4l-1 4.8M12 16.4l-1 4.8M16.6 16.4l-1 4.8"
      stroke="var(--wx-wet, #3f6f96)"
      stroke-width="2.3"
    />
  {:else if name === 'snow'}
    <!-- 一整片六角雪花（三条线交叉），不是两颗小十字：和毛毛雨的圆点彻底分开 -->
    <g stroke="var(--wx-ink, #5f6368)" stroke-width="2.1">
      <g transform="translate(0,-3.4)">
        <path d="M7.5 16a3.5 3.5 0 0 1-.4-6.98A5 5 0 0 1 17 9.3a3.4 3.4 0 0 1-.5 6.7z" />
      </g>
    </g>
    <path
      d="M12 16.2v6.4M9.2 17.6l5.6 3.2M14.8 17.6l-5.6 3.2"
      stroke="var(--wx-wet, #3f6f96)"
      stroke-width="1.9"
    />
  {:else if name === 'thunder'}
    <!-- 云是墨灰，闪电是实心琥珀黄：雷天唯一的一抹暖色 -->
    <g stroke="var(--wx-ink, #5f6368)" stroke-width="2.1">
      <g transform="translate(0,-3.2)">
        <path d="M7.5 16a3.5 3.5 0 0 1-.4-6.98A5 5 0 0 1 17 9.3a3.4 3.4 0 0 1-.5 6.7z" />
      </g>
    </g>
    <path
      d="M13.9 14.6L9.2 20.3h3l-1.1 4.2 5-6.2h-3.2l1-3.7z"
      fill="var(--wx-bolt, #bf7f14)"
      stroke="var(--wx-bolt, #bf7f14)"
      stroke-width="0.8"
    />  {:else if name === 'chevron-left'}
    <path d="M14.5 6l-6 6 6 6" />
  {:else if name === 'chevron-right'}
    <path d="M9.5 6l6 6-6 6" />
  {:else if name === 'play'}
    <path
      d="M8.5 5.6v12.8a.6.6 0 0 0 .92.5l10-6.4a.6.6 0 0 0 0-1l-10-6.4a.6.6 0 0 0-.92.5z"
      fill="currentColor"
      stroke="none"
    />
  {:else if name === 'pause'}
    <rect
      x="7.5"
      y="5.5"
      width="3.4"
      height="13"
      rx="1.2"
      fill="currentColor"
      stroke="none"
    />
    <rect
      x="13.1"
      y="5.5"
      width="3.4"
      height="13"
      rx="1.2"
      fill="currentColor"
      stroke="none"
    />
  {/if}
</svg>
