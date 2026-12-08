import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  plugins: [svelte()],
  server: {
    host: '127.0.0.1',
    port: 4400,
    // Atomic editor writes land in sibling .*tmpdir folders; on Windows the
    // watcher hits EBUSY on them and kills the dev server. Ignore them.
    watch: { ignored: ['**/.*tmpdir/**', '**/*.tmp', '**/.tmp/**'] },
  },
});
