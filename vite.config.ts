import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  // standalone：资源全部用相对路径，供 scripts/build-standalone.mjs 内联成单文件、双击可用。
  const standalone = mode === 'standalone';
  return {
    plugins: [react()],
    base: standalone ? './' : '/',
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:8788',
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir: standalone ? 'dist.standalone' : 'dist',
      assetsInlineLimit: standalone ? 0 : undefined,
    },
  };
});
