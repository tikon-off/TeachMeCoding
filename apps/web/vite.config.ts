import { defineConfig, type Plugin } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { parsePreviewOrigin, previewFrameAncestors } from '@remind-me-how-to-code/contracts';
import { startupEnvironment } from '@remind-me-how-to-code/contracts/startup';

const environment = startupEnvironment();
const previewOrigin = parsePreviewOrigin(environment.RMHTC_PREVIEW_ORIGIN);

// Vite denies an existing .env through server.fs.deny, but a missing one falls through to the SPA
// fallback and answers 200 with the app shell. Refuse every dotfile or dot-directory path inside the
// repository outright (except Vite's and pnpm's dependency folders) so no environment file can ever be
// served, present or not. A checkout that itself lives under a dot-directory stays usable.
const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
function denyDotfiles(): Plugin {
  return {
    name: 'rmhtc-deny-dotfiles',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        let pathname: string;
        try { pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname); } catch { pathname = '/.invalid'; }
        const local = (pathname.startsWith('/@fs/') ? pathname.slice(4) : pathname).replace(repositoryRoot, '')
          .replace('/node_modules/.vite/', '/').replace('/node_modules/.pnpm/', '/');
        const hidden = local.split('/').some((segment) => segment.startsWith('.') && segment !== '.' && segment !== '..');
        if (!hidden) return next();
        response.statusCode = 403;
        response.end('Forbidden');
      });
    },
  };
}

export default defineConfig({
  plugins: [denyDotfiles(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    host: '127.0.0.1',
    port: Number(environment.RMHTC_WEB_PORT ?? 5173),
    strictPort: true,
    cors: false,
    headers: {
      ...(previewOrigin
        ? { 'Content-Security-Policy': `frame-ancestors ${previewFrameAncestors(previewOrigin)}` }
        : { 'X-Frame-Options': 'DENY' }),
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
    },
    proxy: { '/api': {
      target: `http://127.0.0.1:${environment.PORT ?? '4310'}`,
      changeOrigin: false,
      ws: true,
    } },
  },
});
