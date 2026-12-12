import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import { notices } from './scripts/notices.mjs';
import react from '@vitejs/plugin-react';
import { makeApi, modelConfig } from './server/assist.mjs';
import { makeProjectApi } from './server/projects.mjs';

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    {
      name: 'paperalong-local-api',
      generateBundle() {
        for (const name of ['LICENSE', 'NOTICE']) {
          this.emitFile({ type: 'asset', fileName: name + '.txt', source: readFileSync(name, 'utf8') });
        }
        this.emitFile({ type: 'asset', fileName: 'THIRD_PARTY_NOTICES.txt', source: notices() });
      },
      configureServer(server) {
        const env = loadEnv(mode, process.cwd(), 'PAPERALONG_');
        if (env.PAPERALONG_MODE?.trim() === 'hosted')
          throw Error('外部登录请使用 npm run build 和 npm start。');
        const api = makeProjectApi(makeApi(modelConfig(env)), env);
        server.httpServer?.once('close', () => api.close());
        server.middlewares.use((req, res, next) => {
          if (req.url?.startsWith('/api/')) void api(req, res);
          else next();
        });
      },
    },
  ],
  server: { host: '127.0.0.1', cors: false },
  build: { target: 'es2022' },
}));
