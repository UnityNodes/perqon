import { defineConfig, loadEnv } from 'vite';
import { resolve } from 'node:path';
import { shellStart, shellEnd } from './src/lib/shell-html.js';

const root = import.meta.dirname;

// every page of the site; /earn, /options ... are served from earn.html, options.html ...
const PAGES = ['index', 'earn', 'options', 'pool', 'portfolio', 'desk', 'docs', 'perps', 'spot', 'cash', 'leaderboard', 'invite'];

/** Injects the app shell markup where a page has <!-- shell-start:page --> / <!-- shell-end:page -->. */
function vitaShell() {
  return {
    name: 'vita-shell',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        return html
          .replace(/<!--\s*shell-start:([\w-]+)\s*-->/, (_, p) => shellStart(p))
          .replace(/<!--\s*shell-end:([\w-]+)\s*-->/, (_, p) => shellEnd(p));
      },
    },
  };
}

/** Clean URLs in dev and preview (/earn -> /earn.html). Static hosts do the same in production. */
function cleanUrls() {
  const mw = (req, _res, next) => {
    const [path, query] = req.url.split('?');
    const name = path.replace(/^\/+|\/+$/g, '');
    if (PAGES.includes(name) && name !== 'index') req.url = `/${name}.html${query ? `?${query}` : ''}`;
    next();
  };
  return {
    name: 'vita-clean-urls',
    configureServer(s) {
      s.middlewares.use(mw);
    },
    configurePreviewServer(s) {
      s.middlewares.use(mw);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, root, 'VITE_');
  return {
    plugins: [vitaShell(), cleanUrls()],
    build: {
      target: 'es2022',
      rolldownOptions: {
        input: Object.fromEntries(PAGES.map((p) => [p, resolve(root, `${p}.html`)])),
      },
    },
    // without VITE_API_URL the dev server forwards /api to a desk server on this machine
    server: env.VITE_API_URL ? {} : { proxy: { '/api': 'http://127.0.0.1:8790' } },
  };
});
