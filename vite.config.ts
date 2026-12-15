import { defineConfig } from 'vite';

declare const process: { env: Record<string, string | undefined> };

const configured = process.env.THUNDERCAT_BACKEND_PORT;
const port = configured && /^\d{1,5}$/.test(configured) ? Number(configured) : 0;
const backend = port > 0 && port <= 65535;
const proxy = backend ? { '/api': { target: 'http://127.0.0.1:' + port, changeOrigin: true } } : undefined;

const api = process.env.VITE_API_ORIGIN ?? '';
if (api && !/^https:\/\/[a-z0-9-]+\.bothost\.tech$/.test(api)) throw new Error('Invalid BotHost origin');
export default defineConfig(({ command }) => ({
  envDir: false,
  base: command === 'build' ? '/thundercat-ai/' : '/',
  define: { __THUNDERCAT_BACKEND__: JSON.stringify(command === 'build' ? !!api : backend),
    __API_ORIGIN__: JSON.stringify(command === 'build' ? api : '') },
  server: { host: '127.0.0.1', strictPort: true, proxy },
  preview: { host: '127.0.0.1', strictPort: true, proxy },
}));
