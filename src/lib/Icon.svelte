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
    <circle cx="12" cy="12" r="4.2" />
    <path d="M12 3v2.4M12 18.6V21M3 12h2.4M18.6 12H21M5.6 5.6l1.7 1.7M16.7 16.7l1.7 1.7M18.4 5.6l-1.7 1.7M7.3 16.7l-1.7 1.7" />
  {:else if name === 'moon'}
    <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z" />
  {:else if name === 'close'}
    <path d="M6 6l12 12M18 6L6 18" />
  {:else if name === 'cloud'}
    <path d="M7.5 17a3.5 3.5 0 0 1-.4-6.98A5 5 0 0 1 17 10.3a3.4 3.4 0 0 1-.5 6.7z" />
  {:else if name === 'chevron-left'}
    <path d="M14.5 6l-6 6 6 6" />
  {:else if name === 'chevron-right'}
    <path d="M9.5 6l6 6-6 6" />
  {/if}
</svg>
