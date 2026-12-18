import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const root = fileURLToPath(new URL('.', import.meta.url));
const envDir = fileURLToPath(new URL('../', import.meta.url));
const appPage = /^\/(?:$|(?:about|our-story|why-ruhmaya|how-we-work|faq|services|enquiry|contact|intake|onboarding|staff|owner|client|book|booking|reflect|assistant)(?:\/|$))/;

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, envDir, ['BRAINER_DEV_API_PORT', 'BRAINER_PORT', 'PORT']);
  const target = 'http://127.0.0.1:' + (env.BRAINER_DEV_API_PORT ?? env.BRAINER_PORT ?? env.PORT ?? '3000');
  const ruhmaya = mode === 'ruhmaya';
  return {
    root,
    base: ruhmaya ? '/_ruhmaya/' : './',
    plugins: [react(), {
      name: 'ruhmaya-browser-routes',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const url = req.url ?? '';
          const path = url.split('?')[0];
          if (path === '/api/public/preview-sign-in') {
            res.writeHead(302, { Location: '/client/sign-in' + url.slice(path.length) });
            res.end();
            return;
          }
          if (req.headers.accept?.includes('text/html')) {
            if (path === '/brainer') {
              res.writeHead(308, { Location: '/brainer/' + url.slice(path.length) });
              res.end();
              return;
            }
            if (appPage.test(path)) req.url = '/ruhmaya.html';
            if (path === '/brainer/') req.url = '/index.html';
          }
          next();
        });
      }
    }],
    build: {
      outDir: ruhmaya ? '../server/dist/ruhmaya-client' : '../server/dist/client',
      emptyOutDir: true,
      ...(ruhmaya && { rolldownOptions: { input: fileURLToPath(new URL('ruhmaya.html', import.meta.url)) } })
    },
    server: { proxy: { '/api': { target, changeOrigin: false }, '/healthz': target, '/brainer/api': target } }
  };
});
