import { net, protocol, type Session } from 'electron';
import { realpathSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const rendererLocation = 'sqlstudio://app/';

export function declareRendererProtocol(): void {
  protocol.registerSchemesAsPrivileged([{
    scheme: 'sqlstudio',
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  }]);
}

const assets = new Set(['.html', '.js', '.css', '.json', '.svg', '.png', '.jpg', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.eot']);
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; worker-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'";

export function serveRenderer(session: Session, root: string): void {
  const base = realpathSync(root);
  session.protocol.handle('sqlstudio', async request => {
    try {
      const url = new URL(request.url);
      if (url.host !== 'app' || url.username || url.password || request.method !== 'GET') return new Response(null, { status: 404 });
      const pathname = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
      const requested = resolve(base, pathname);
      if (!assets.has(extname(requested).toLowerCase())) return new Response(null, { status: 404 });
      const within = relative(base, requested);
      if (!within || within === '..' || within.startsWith('../') || within.startsWith('..\\') || isAbsolute(within)) {
        return new Response(null, { status: 404 });
      }
      const path = realpathSync(requested);
      if (relative(base, path) !== within) return new Response(null, { status: 404 });
      const response = await net.fetch(pathToFileURL(path).href);
      const headers = new Headers(response.headers);
      headers.set('Content-Security-Policy', csp);
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('Referrer-Policy', 'no-referrer');
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}
