import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const entry = (name: string) => fileURLToPath(new URL(name + '.html', import.meta.url));

export default defineConfig({
  build: {
    assetsInlineLimit: 0,
    rollupOptions: { input: [entry('index'), entry('sos'), entry('replay'), entry('daily')] },
  },
});
