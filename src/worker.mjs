import { getStations, getFare } from './metroman.mjs';

const SITE_ASSETS = __SITE_ASSETS__;
const siteJson = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

export default {
  async fetch(request) {
    const siteUrl = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') return siteJson({ error: '仅支持查询请求。' }, 405);
    try {
      if (siteUrl.pathname === '/api/stations') return siteJson(await getStations());
      if (siteUrl.pathname === '/api/fare') {
        const from = siteUrl.searchParams.get('from') || '';
        const to = siteUrl.searchParams.get('to') || '';
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(from) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(to) || from.length > 100 || to.length > 100) return siteJson({ error: '请选择有效的起点和终点。', code: 'INVALID_STATION' }, 400);
        return siteJson(await getFare(from, to));
      }
      const path = siteUrl.pathname === '/' ? '/index.html' : siteUrl.pathname;
      const asset = SITE_ASSETS[path];
      if (!asset) return new Response('Not found', { status: 404 });
      const body = asset.binary ? Uint8Array.from(atob(asset.body), character => character.charCodeAt(0)) : asset.body;
      const alwaysCheck = ['/index.html', '/sw.js', '/manifest.webmanifest'].includes(path);
      return new Response(request.method === 'HEAD' ? null : body, { headers: { 'Content-Type': asset.type, 'Cache-Control': alwaysCheck ? 'no-cache' : 'public, max-age=300', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' } });
    } catch (error) {
      const code = String(error.code || 'SOURCE_UNAVAILABLE');
      const safeCodes = new Set(['INVALID_STATION', 'SAME_STATION', 'NO_STANDARD_ROUTE', 'UNSUPPORTED_ROUTE', 'NO_SERVICE', 'SOURCE_CHANGED', 'SOURCE_UNAVAILABLE', 'SOURCE_TIMEOUT', 'UPSTREAM_ERROR', 'NO_ROUTE']);
      const message = (safeCodes.has(code) || (error.name === 'FareSourceError' && code.startsWith('UPSTREAM_'))) && error.message ? String(error.message) : '票价来源暂时无法访问，请稍后重新查询。';
      return siteJson({ error: message, code, source: 'MetroMan', checkedAt: new Date().toISOString() }, code === 'INVALID_STATION' || code === 'SAME_STATION' ? 400 : 502);
    }
  },
};
