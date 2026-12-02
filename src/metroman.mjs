/**
 * Small server-side adapter for publicly rendered MetroMan Shanghai pages.
 * No browser, dependency, credential, or copied MetroMan application code.
 * The output is a third-party quoted fare, not an official settlement record.
 */
const ORIGIN = 'https://www.metroman.cn';
const STATIONS_URL = ORIGIN + '/planner/shanghai';
const STATIONS_TTL = 6 * 60 * 60 * 1000;
const FARE_TTL = 10 * 60 * 1000;
const TIMEOUT = 20_000;
const MAX_HTML = 2_000_000;
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const stationState = { value: null, at: 0, pending: null };
const fareCache = new Map();
const farePending = new Map();

export class FareSourceError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.name = 'FareSourceError';
    this.code = code;
    this.status = status;
  }
}
const fail = (code, message, status) => { throw new FareSourceError(code, message, status); };

function decodeEntities(value) {
  const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', yen: '¥', middot: '·' };
  return String(value).replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt|nbsp|yen|middot);/gi, (original, entity) => {
    if (entity[0] !== '#') return named[entity.toLowerCase()] ?? original;
    const number = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff) ? String.fromCodePoint(number) : '\uFFFD';
  });
}
function attributes(source) {
  const attrs = Object.create(null);
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (const match of source.matchAll(re)) attrs[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  return attrs;
}

/** A minimal balanced-element reader; script/style bodies are opaque text. */
function readHTML(html) {
  if (typeof html !== 'string' || !html || html.length > MAX_HTML) fail('UPSTREAM_PARSE_ERROR', '票价来源页面为空或格式异常。');
  const root = { tag: '#root', attrs: {}, children: [], openEnd: 0, closeStart: html.length, end: html.length };
  const stack = [root];
  const lower = html.toLowerCase();
  let cursor = 0;
  while (cursor < html.length) {
    const start = html.indexOf('<', cursor);
    if (start < 0) break;
    if (html.startsWith('<!--', start)) {
      const close = html.indexOf('-->', start + 4);
      cursor = close < 0 ? html.length : close + 3;
      continue;
    }
    if (!/^<\/?[a-zA-Z!]/.test(html.slice(start, start + 3))) { cursor = start + 1; continue; }
    let quote = '', end = start + 1;
    for (; end < html.length; end++) {
      const char = html[end];
      if (quote) { if (char === quote) quote = ''; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === '>') break;
    }
    if (end >= html.length) break;
    const token = html.slice(start + 1, end);
    cursor = end + 1;
    if (token[0] === '!') continue;
    const tagMatch = /^\/?\s*([a-zA-Z][a-zA-Z0-9:-]*)/.exec(token);
    if (!tagMatch) continue;
    const tag = tagMatch[1].toLowerCase();
    if (token[0] === '/') {
      let index = stack.length - 1;
      while (index > 0 && stack[index].tag !== tag) index--;
      if (index === 0) continue;
      while (stack.length > index) {
        const node = stack.pop();
        node.closeStart = start;
        node.end = end + 1;
      }
      continue;
    }
    const node = { tag, attrs: attributes(token.slice(tagMatch[0].length)), children: [], start, openEnd: end + 1, closeStart: end + 1, end: end + 1 };
    stack[stack.length - 1].children.push(node);
    if (VOID_TAGS.has(tag) || /\/\s*$/.test(token)) continue;
    if (tag === 'script' || tag === 'style' || tag === 'textarea') {
      const close = lower.indexOf('</' + tag, cursor);
      if (close < 0) fail('UPSTREAM_PARSE_ERROR', '票价来源页面不完整。');
      const closeEnd = html.indexOf('>', close);
      if (closeEnd < 0) fail('UPSTREAM_PARSE_ERROR', '票价来源页面不完整。');
      node.closeStart = close; node.end = closeEnd + 1; cursor = node.end;
      continue;
    }
    stack.push(node);
  }
  return root;
}
function descendants(node, predicate) {
  const output = [], pending = [...node.children].reverse();
  while (pending.length) {
    const current = pending.pop();
    if (predicate(current)) output.push(current);
    for (let i = current.children.length - 1; i >= 0; i--) pending.push(current.children[i]);
  }
  return output;
}
function hasClass(node, name) { return (node.attrs.class || '').split(/\s+/).includes(name); }
function textOf(html, node) { return decodeEntities(html.slice(node.openEnd, node.closeStart).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim(); }
function supportedLine(line) {
  if (line === '浦江线') return true;
  const match = /^(\d{1,2})号线$/.exec(line);
  return Boolean(match && Number(match[1]) >= 1 && Number(match[1]) <= 18);
}
function validSlug(slug) { return typeof slug === 'string' && slug.length <= 150 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug); }
function unique(items) { return [...new Set(items)]; }
function shanghaiDate() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  return ['year', 'month', 'day'].map(type => parts.find(p => p.type === type).value).join('-');
}

/** Return the ordinary metro dictionary only. Slugs, not names, are identities. */
export function parseStations(html) {
  const root = readHTML(html);
  const groups = descendants(root, n => hasClass(n, 'planner-station-modal__group'));
  const bySlug = new Map();
  for (const group of groups) {
    const heading = descendants(group, n => n.tag === 'h3' && hasClass(n, 'planner-station-modal__line-title'))[0];
    const line = heading && textOf(html, heading);
    if (!line || !supportedLine(line)) continue;
    for (const node of descendants(group, n => Boolean(n.attrs['data-station-slug']))) {
      const slug = node.attrs['data-station-slug'];
      const name = node.attrs['data-station-name']?.trim();
      if (!validSlug(slug) || !name) continue;
      const existing = bySlug.get(slug);
      const key = node.attrs['data-key'] || node.attrs['data-station-key'] || '';
      if (existing) {
        if (existing.name !== name) fail('UPSTREAM_STATION_MISMATCH', '来源中的站点标识与名称不一致，暂时不能查询。');
        existing.lines = unique([...existing.lines, line]);
        existing.search = unique([existing.search, key, line]).join('|');
      } else bySlug.set(slug, { name, slug, search: [name, slug, key, line].filter(Boolean).join('|'), lines: [line] });
    }
  }
  const stations = [...bySlug.values()];
  if (!stations.length) fail('UPSTREAM_STATIONS_INCOMPLETE', '来源没有可识别的普通地铁站点。');
  return stations;
}

/**
 * Parse only the successful cheapest-fare panel. Never scrape a fare out of CSS,
 * a different recommendation group, or a price printed beside a single leg.
 * fromSlug/toSlug are required and compared with the card's map JSON.
 */
export function parseFarePage(html, fromSlug, toSlug) {
  if (!validSlug(fromSlug) || !validSlug(toSlug)) fail('INVALID_STATION', '请选择有效的起点和终点。', 400);
  const root = readHTML(html);
  const panel = descendants(root, n => n.tag === 'section' && n.attrs['data-planner-panel'] === 'fare')[0];
  if (!panel) fail('UPSTREAM_PARSE_ERROR', '来源没有返回可识别的票价结果，请稍后重试。');
  if (panel.attrs['data-status'] !== 'Ok') {
    const visible = textOf(html, panel);
    if (panel.attrs['data-status'] === 'TooLate' || /停运|运营时间|营业时间|末班车|首班车|暂无.*(?:方案|路线)|没有.*(?:方案|路线)|无法.*(?:方案|路线)|no (?:route|service)|not.*service/i.test(visible)) {
      fail('NO_SERVICE', '当前时段没有可用乘车方案。', 422);
    }
    fail('UPSTREAM_NO_RESULT', '来源当前没有可核验的票价结果。', 422);
  }
  const cards = descendants(panel, n => n.tag === 'article' && hasClass(n, 'planner-result-card'));
  if (!cards.length) fail('UPSTREAM_PARSE_ERROR', '来源票价结果格式已变化，请稍后重试。');
  const valid = [];
  let unsafeRoute = false, mismatchedRoute = false, malformed = false;
  for (const card of cards) {
    const meta = descendants(card, n => hasClass(n, 'planner-result-card__summary-meta'))[0];
    const fareMatch = meta && /^\s*(\d+(?:\.\d{1,2})?)\s*元(?:\s|$)/.exec(textOf(html, meta));
    const fare = fareMatch ? Number(fareMatch[1]) : NaN;
    if (!Number.isFinite(fare) || fare < 3 || fare > 999 || !Number.isInteger(fare)) { malformed = true; continue; }
    const preview = descendants(card, n => hasClass(n, 'planner-route-preview'))[0];
    const previewLines = preview ? descendants(preview, n => hasClass(n, 'planner-route-preview__line')).map(n => (n.attrs.title || '').trim()) : [];
    const detailLines = descendants(card, n => hasClass(n, 'planner-result-card__line-name')).map(n => textOf(html, n));
    const lines = unique([...previewLines, ...detailLines]);
    const reset = descendants(card, n => hasClass(n, 'planner-result-card__connection-fare-reset')).length > 0;
    if (!previewLines.length || !detailLines.length) { malformed = true; continue; }
    if (reset || lines.some(line => !supportedLine(line))) { unsafeRoute = true; continue; }
    const mapNode = descendants(card, n => n.tag === 'script' && n.attrs.type === 'application/json' && /^planner-fare-\d+-map$/.test(n.attrs.id || ''))[0];
    if (!mapNode) { malformed = true; continue; }
    let map;
    try { map = JSON.parse(html.slice(mapNode.openEnd, mapNode.closeStart)); }
    catch { malformed = true; continue; }
    if (map?.from?.slug !== fromSlug || map?.to?.slug !== toSlug) { mismatchedRoute = true; continue; }
    if (!Array.isArray(map.legs) || !map.legs.some(leg => leg.ride === true)) { malformed = true; continue; }
    const transfers = preview ? descendants(preview, n => hasClass(n, 'planner-route-preview__station')).map(n => textOf(html, n)).filter(Boolean) : [];
    valid.push({ fare, lines, transferStations: unique(transfers), from: { slug: fromSlug }, to: { slug: toSlug } });
  }
  if (valid.length) return valid.sort((a, b) => a.fare - b.fare || a.transferStations.length - b.transferStations.length)[0];
  if (mismatchedRoute) fail('UPSTREAM_ROUTE_MISMATCH', '来源返回的起终点与本次查询不一致，已停止给出建议。');
  if (unsafeRoute) fail('UNSUPPORTED_ROUTE', '当前返回的路线含其他票制或重新计费换乘，不能直接用普通地铁次卡比较。', 422);
  if (malformed) fail('UPSTREAM_PARSE_ERROR', '来源票价结果未通过完整性校验，请稍后重试。');
  fail('UPSTREAM_NO_RESULT', '来源没有可核验的普通地铁票价。', 422);
}

async function fetchPage(url) {
  let target = new URL(url);
  if (target.origin !== ORIGIN || !(target.pathname === '/planner/shanghai' || target.pathname.startsWith('/planner/shanghai/'))) fail('INVALID_SOURCE', '查询地址无效。', 400);
  const original = new URL(target.href);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  try {
    let response;
    for (let redirects = 0; redirects <= 2; redirects++) {
      response = await fetch(target.href, {
        method: 'GET', redirect: 'manual', signal: controller.signal,
        headers: { Accept: 'text/html', 'Accept-Language': 'zh-CN,zh;q=0.9' },
      });
      if (response.status < 300 || response.status >= 400) break;
      const location = response.headers.get('location');
      if (redirects === 2 || !location) fail('UPSTREAM_REDIRECT', '票价来源发生无法核验的跳转，请稍后重试。', 503);
      const next = new URL(location, target);
      const names = [...next.searchParams.keys()];
      const mode = next.searchParams.get('mode');
      const departure = next.searchParams.get('datetime');
      // The live site normalizes `now` to a same-station `depart` URL. Follow
      // only that observed query format, never another host, path, or fare type.
      const day = original.searchParams.get('datetime')?.slice(0, 8) || shanghaiDate().replace(/-/g, '');
      const validQuery = original.searchParams.get('fare') === 'cash' && next.searchParams.get('fare') === 'cash'
        && names.every(name => ['mode', 'datetime', 'fare'].includes(name)) && new Set(names).size === names.length
        && ((mode === 'now' && !departure) || (mode === 'depart' && /^\d{12}$/.test(departure || '') && departure.startsWith(day)))
        && (original.searchParams.get('mode') !== 'depart' || departure === original.searchParams.get('datetime'));
      if (next.origin !== ORIGIN || next.pathname !== original.pathname || next.username || next.password || next.hash || !validQuery) {
        fail('UPSTREAM_REDIRECT', '票价来源跳转到未核验的查询，已停止访问。', 503);
      }
      if (response.body) await response.body.cancel();
      target = next;
    }
    if (response.status === 401 || response.status === 403) fail('UPSTREAM_ACCESS_DENIED', '票价来源暂时拒绝访问，请稍后再试。', 503);
    if (response.status === 429) fail('UPSTREAM_RATE_LIMIT', '票价来源查询繁忙，请稍后再试。', 503);
    if (!response.ok) fail('UPSTREAM_UNAVAILABLE', '票价来源暂时不可用，请稍后再试。', 503);
    if (Number(response.headers.get('content-length') || 0) > MAX_HTML) fail('UPSTREAM_PARSE_ERROR', '票价来源页面过大，已停止解析。');
    const html = await response.text();
    if (html.length > MAX_HTML) fail('UPSTREAM_PARSE_ERROR', '票价来源页面过大，已停止解析。');
    return html;
  } catch (error) {
    if (error instanceof FareSourceError) throw error;
    if (controller.signal.aborted || error?.name === 'AbortError') fail('UPSTREAM_TIMEOUT', '票价来源响应超时，请稍后再试。', 504);
    fail('UPSTREAM_NETWORK_ERROR', '暂时连接不到票价来源，请稍后再试。', 503);
  } finally { clearTimeout(timer); }
}

/** {stations: [{name,slug,search,lines}], checkedAt, sourceUrl}; 6-hour cache. */
export async function getStations() {
  if (stationState.value && Date.now() - stationState.at < STATIONS_TTL) return stationState.value;
  if (stationState.pending) return stationState.pending;
  stationState.pending = (async () => {
    const stations = parseStations(await fetchPage(STATIONS_URL));
    if (stations.length < 300) fail('UPSTREAM_STATIONS_INCOMPLETE', '来源站点列表不完整，暂时不能提供全网查询。');
    const value = { stations, checkedAt: new Date().toISOString(), sourceUrl: STATIONS_URL };
    stationState.value = value; stationState.at = Date.now();
    return value;
  })();
  try { return await stationState.pending; }
  finally { stationState.pending = null; }
}

/**
 * Both slugs must be in the fresh ordinary-metro dictionary. Mode is `now`, or
 * `depart-noon` only after an explicit no-service result; no network-error retry.
 * queryDate is the requested Shanghai calendar date, not the data update date.
 */
export async function getFare(fromSlug, toSlug) {
  if (!validSlug(fromSlug) || !validSlug(toSlug)) fail('INVALID_STATION', '请从站点列表选择起点和终点。', 400);
  if (fromSlug === toSlug) fail('SAME_STATION', '起点和终点相同，请重新选择。', 400);
  const { stations } = await getStations();
  const from = stations.find(station => station.slug === fromSlug);
  const to = stations.find(station => station.slug === toSlug);
  if (!from || !to) fail('INVALID_STATION', '该站点不在当前支持的普通地铁范围内。', 400);
  const queryDate = shanghaiDate();
  const key = queryDate + ':' + fromSlug + ':' + toSlug;
  const cached = fareCache.get(key);
  if (cached && Date.now() - cached.at < FARE_TTL) return cached.value;
  if (farePending.has(key)) return farePending.get(key);
  const request = (async () => {
    const url = new URL('/planner/shanghai/' + fromSlug + '-to-' + toSlug, ORIGIN);
    url.searchParams.set('mode', 'now'); url.searchParams.set('fare', 'cash');
    let quote, queryMode = 'now';
    try { quote = parseFarePage(await fetchPage(url.href), fromSlug, toSlug); }
    catch (error) {
      if (error?.code !== 'NO_SERVICE') throw error;
      url.searchParams.set('mode', 'depart');
      url.searchParams.set('datetime', queryDate.replace(/-/g, '') + '1200');
      queryMode = 'depart-noon';
      quote = parseFarePage(await fetchPage(url.href), fromSlug, toSlug);
    }
    const result = { ...quote, from: { name: from.name, slug: from.slug }, to: { name: to.name, slug: to.slug }, sourceUrl: url.href, checkedAt: new Date().toISOString(), queryDate, queryMode };
    for (const [oldKey, item] of fareCache) if (Date.now() - item.at >= FARE_TTL) fareCache.delete(oldKey);
    if (fareCache.size >= 500) fareCache.delete(fareCache.keys().next().value);
    fareCache.set(key, { value: result, at: Date.now() });
    return result;
  })();
  farePending.set(key, request);
  try { return await request; }
  finally { farePending.delete(key); }
}
