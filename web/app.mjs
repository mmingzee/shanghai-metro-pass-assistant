import { PLANS, money, shanghaiDate, evaluate } from './engine.mjs';
import { attachStationPicker } from './station-picker.mjs';
import './pwa.mjs';

const $ = id => document.getElementById(id);
const key = 'metro-pass-choice-v1';
const defaults = { plan: '', planConfirmed: false, mode: 'standard', remaining: '', expiry: '', useForecast: false, completeForecast: false, future: [], routes: [] };
let saved = {};
try { saved = JSON.parse(localStorage.getItem(key) || '{}'); } catch { saved = {}; }
if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};
const state = { ...defaults, ...saved, from: '', to: '', baseFare: '', customFare: '', scope: 'metro', manual: false, quoteStatus: 'idle', liveQuote: null };
if (!state.planConfirmed || !PLANS.some(p => p.id === state.plan)) state.plan = '';
let editingPlan = !state.plan;
if (!['standard', 'discount', 'custom'].includes(state.mode)) state.mode = 'standard';
if (!Array.isArray(state.routes)) state.routes = [];
state.routes = state.routes.filter(r => r && typeof r.from === 'string' && typeof r.to === 'string' && Number.isFinite(Number(r.fare)) && Number(r.fare) >= 0 && Number(r.fare) <= 999).slice(0, 100);
if (!Array.isArray(state.future)) state.future = [];
state.future = state.future.filter(r => r && typeof r === 'object').slice(0, 30);
if (typeof state.expiry !== 'string' || (state.expiry && !/^\d{4}-\d{2}-\d{2}$/.test(state.expiry))) state.expiry = '';
let previousRemaining = null;
let toastTimer;
let storageWarningShown = false;
let stationCatalog = [];
let stationLoadFailed = false;
let querySequence = 0;
let lookupTimer;
let quoteController;
let stationComposition = false;
const stationPickers = [];
const norm = text => String(text).trim().replace(/\s+/g, '');
function save() {
  const data = Object.fromEntries(Object.keys(defaults).map(k => [k, state[k]]));
  try { localStorage.setItem(key, JSON.stringify(data)); }
  catch { if (!storageWarningShown) { toast('当前浏览器不能保存设置，本次仍可使用判断功能。'); storageWarningShown = true; } }
}
function toast(message) { $('toast').textContent = message; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500); }
function make(tag, cls, content) { const e = document.createElement(tag); if (cls) e.className = cls; if (content !== undefined) e.textContent = content; return e; }
function findStation(value) {
  const target = norm(value).toLowerCase().replace(/[（]/g, '(').replace(/[）]/g, ')');
  const exact = stationCatalog.filter(s => norm(s.label).toLowerCase().replace(/[（]/g, '(').replace(/[）]/g, ')') === target || s.slug === target);
  if (exact.length === 1) return exact[0];
  const names = stationCatalog.filter(s => norm(s.name).toLowerCase() === target || String(s.search || '').toLowerCase().split('|').some(part => norm(part) === target));
  return names.length === 1 ? names[0] : null;
}
function resetQuote() {
  querySequence += 1;
  if (quoteController) quoteController.abort();
  state.liveQuote = null; state.quoteStatus = 'idle'; state.baseFare = ''; state.customFare = '';
  $('fare').value = ''; $('custom-fare').value = ''; $('quote-source').hidden = true;
}
function showStationOptions() {
  const dl = $('known-stations'); dl.replaceChildren();
  for (const s of stationCatalog) {
    const option = document.createElement('option'); option.value = s.label;
    option.label = (s.lines || []).join(' / ') + ' · ' + String(s.search || '').split('|').filter(x => /^[a-z]+$/.test(x)).slice(-2).join(' ');
    dl.append(option);
  }
  stationPickers.forEach(picker => picker.refresh());
}
async function loadStations() {
  stationLoadFailed = false;
  $('route-status').textContent = '正在载入普通地铁车站列表…';
  try {
    const response = await fetch('/api/stations'); const data = await response.json();
    if (!response.ok || !Array.isArray(data.stations) || data.stations.length < 300) throw new Error('车站列表暂时无法载入，请重试。');
    const counts = new Map(); data.stations.forEach(s => counts.set(s.name, (counts.get(s.name) || 0) + 1));
    stationCatalog = data.stations.map(s => ({ ...s, label: counts.get(s.name) > 1 ? s.name + '（' + (s.lines || []).join('/') + '）' : s.name }));
    showStationOptions(); routeLookup(); render(); scheduleLookup();
  } catch { stationLoadFailed = true; $('route-status').textContent = '车站列表暂时无法载入。点击下方按钮重试，或使用手动试算。'; render(); }
}
function scheduleLookup() {
  clearTimeout(lookupTimer);
  if (stationComposition || state.manual || !state.plan || !findStation($('from').value) || !findStation($('to').value)) return;
  lookupTimer = setTimeout(() => lookupFare(false), 450);
}
async function lookupFare(force = true) {
  clearTimeout(lookupTimer);
  readForm();
  if (!state.plan) return toast('请先选择实际购买的次卡套餐。');
  if (!stationCatalog.length) { await loadStations(); return; }
  const from = findStation(state.from), to = findStation(state.to);
  if (!from || !to) { $('route-status').textContent = '请从车站提示中选定起点和终点；同名车站请保留线路标识。'; return; }
  if (from.slug === to.slug) { resetQuote(); $('route-status').textContent = '起点与终点相同，请重新选择。'; render(); return; }
  const currentKey = from.slug + '|' + to.slug;
  if (!force && state.liveQuote?.key === currentKey && Date.now() - Date.parse(state.liveQuote.checkedAt) < 600000) { render(); return; }
  if (state.manual) setManual(false, false);
  resetQuote(); const sequence = querySequence;
  state.quoteStatus = 'loading'; $('route-status').textContent = '正在查询 ' + from.name + ' 至 ' + to.name + ' 的普通地铁票价…'; render();
  quoteController = new AbortController();
  try {
    const response = await fetch('/api/fare?from=' + encodeURIComponent(from.slug) + '&to=' + encodeURIComponent(to.slug), { signal: quoteController.signal });
    const quote = await response.json();
    if (sequence !== querySequence) return;
    if (!response.ok || !Number.isFinite(Number(quote.fare)) || Number(quote.fare) < 3 || Number(quote.fare) > 99) throw new Error(quote.error || '暂未取得可靠的普通地铁票价，请稍后重试。');
    state.baseFare = String(quote.fare); $('fare').value = state.baseFare; state.scope = 'metro'; $('scope').value = 'metro';
    state.liveQuote = { ...quote, key: currentKey }; state.quoteStatus = 'success';
    $('route-status').textContent = '已自动查询：' + from.name + ' 至 ' + to.name + '，普通票价 ' + money(quote.fare) + ' 元。';
    $('route-status').classList.add('found');
    $('quote-route').textContent = (quote.lines || []).join(' · ') + ((quote.transferStations || []).length ? '｜换乘：' + quote.transferStations.join('、') : '');
    const source = new URL(quote.sourceUrl);
    if (source.protocol !== 'https:' || source.hostname !== 'www.metroman.cn') throw new Error('来源链接校验失败，请重新查询。');
    $('quote-link').href = source.href;
    const timestamp = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(quote.checkedAt));
    $('quote-time').textContent = 'MetroMan · ' + timestamp + ' 查询' + (quote.queryMode === 'depart-noon' ? ' · 使用当日运营时段查票价，不代表现在可乘车' : '');
    $('quote-source').hidden = false; render();
  } catch (error) {
    if (sequence !== querySequence || error.name === 'AbortError') return;
    state.baseFare = ''; $('fare').value = ''; state.liveQuote = null; state.quoteStatus = 'error';
    $('route-status').textContent = error.message || '票价来源暂时无法访问，请重试。'; $('route-status').classList.remove('found'); $('quote-source').hidden = true; render();
  }
}
function setManual(value, shouldRender = true) {
  state.manual = value; resetQuote(); $('fare').readOnly = !value; $('manual-tools').hidden = !value;
  $('manual-toggle').textContent = value ? '返回自动查询' : '手动试算';
  $('fare').placeholder = value ? '输入票价' : '选两站后自动显示';
  $('route-status').textContent = value ? '手动试算：请自行确认输入金额，系统不会把它标作自动查价。' : '选择两站后自动查价，也可以点击查询按钮。';
  if (shouldRender) render();
}
function readForm() {
  state.from = $('from').value.trim(); state.to = $('to').value.trim(); state.baseFare = $('fare').value; state.customFare = $('custom-fare').value;
  state.scope = $('scope').value; state.remaining = $('remaining').value; state.expiry = $('expiry').value;
  state.useForecast = $('use-forecast').checked; state.completeForecast = $('complete-forecast').checked;
}
function renderPlans() {
  const grid = $('plan-grid'); grid.replaceChildren();
  for (const p of PLANS) {
    const b = make('button', 'plan-option' + (state.plan === p.id ? ' active' : ''));
    b.type = 'button'; b.setAttribute('aria-pressed', String(state.plan === p.id)); b.setAttribute('aria-label', p.trips + '次，' + p.price + '元');
    b.append(make('span', 'plan-trips', p.trips + ' 次'), make('span', 'plan-price', '¥ ' + p.price));
    b.addEventListener('click', () => { state.plan = p.id; state.planConfirmed = true; editingPlan = false; renderPlans(); render(); save(); scheduleLookup(); }); grid.append(b);
  }
}
function render() {
  const plan = PLANS.find(p => p.id === state.plan);
  $('pass-panel').classList.toggle('is-compact', Boolean(plan) && !editingPlan);
  $('pass-compact').hidden = !plan;
  $('selected-plan-name').textContent = plan ? plan.trips + ' 次 / ' + plan.price + ' 元' : '';
  $('selected-plan-unit').textContent = plan ? '用满均价 ¥' + money(plan.price / plan.trips) + ' / 次' : '';
  $('plan-average').textContent = plan ? money(plan.price / plan.trips) : '—';
  $('plan-tag').textContent = plan ? '已选择' : '必选';
  $('plan-hint').textContent = plan ? '已记住 ' + plan.trips + ' 次 / ' + plan.price + ' 元套餐。换卡时点选新套餐即可。' : '请选择实际购买的套餐，确认后自动计算次卡单价。';
  const threshold = plan ? Math.floor(plan.price / plan.trips) + 1 : 0;
  const discounted = plan ? Math.floor(plan.price / plan.trips / 0.9) + 1 : 0;
  $('plan-threshold').textContent = !plan ? '选好次卡后，再显示这趟适用的比较门槛。' : state.mode === 'discount' ? '已享九折时，原价 ' + discounted + ' 元及以上高于次卡均价。' : '无优惠时，' + threshold + ' 元及以上高于次卡均价。';
  $('remaining').max = plan ? plan.trips : 90;
  const remainingNumber = Number(state.remaining);
  const invalidRemaining = state.remaining !== '' && (!Number.isInteger(remainingNumber) || remainingNumber < 0 || remainingNumber > (plan ? plan.trips : 90));
  $('remaining').setAttribute('aria-invalid', String(invalidRemaining));
  $('validity-note').textContent = invalidRemaining ? '余次应为 0—' + (plan ? plan.trips : 90) + ' 的整数；请核对购票 App。暂不按余次调整。' : (state.expiry && state.expiry < shanghaiDate() ? '填写的次卡已过期，请核对或更新。' : '余次由你维护，以购票 App 为准。更换套餐不会重置余次。');
  const modeNotes = { standard: '按普通单程票价比较。', discount: '仅在本次已享九折时选择；跨过满 90 元门槛的这趟，不自动提前打折。', custom: '有公交换乘、支付优惠等情况时，直接填本次最终实付金额。' };
  $('mode-note').textContent = modeNotes[state.mode];
  $('custom-wrap').hidden = state.mode !== 'custom';
  document.querySelectorAll('[data-price]').forEach(b => b.classList.toggle('active', state.baseFare !== '' && Number(b.dataset.price) === Number(state.baseFare)));
  $('forecast-settings').hidden = !state.useForecast;
  const validFuture = state.future.every(x => x.fare !== '' && x.count !== '' && Number.isFinite(Number(x.fare)) && Number(x.fare) >= 0 && Number(x.fare) <= 999 && Number.isInteger(Number(x.count)) && Number(x.count) >= 1 && Number(x.count) <= 200);
  let status = '填好余次、到期日并确认已填完行程后，才会调整建议。';
  if (state.useForecast && !validFuture) status = '请补完整每项行程：金额为 0—999 元，次数为 1—200 的整数。';
  else if (state.useForecast && state.completeForecast && state.expiry && state.remaining !== '' && !invalidRemaining) status = '已启用：将把剩余权益优先分配给计划中实付更高的行程。';
  $('forecast-status').textContent = status;
  const result = evaluate({ ...state, ...(!state.manual && state.quoteStatus !== 'success' ? { baseFare: '', customFare: '' } : {}), completeForecast: state.completeForecast && validFuture });
  if (!state.manual && result.kind === 'empty') {
    result.title = state.quoteStatus === 'loading' ? '正在查票价…' : state.quoteStatus === 'error' ? '暂未取得票价' : state.quoteStatus === 'success' && state.mode === 'custom' ? '请填写本次优惠后的实付金额' : '选好两站，自动比较';
    result.reason = state.quoteStatus === 'loading' ? '正在获取普通地铁方案，返回后立即与所选次卡比较。' : state.quoteStatus === 'error' ? '请重新查询，或手动填写已核实的票价。不会用旧记录代替本次结果。' : state.quoteStatus === 'success' && state.mode === 'custom' ? '普通票价已经取得。你选择了自定义实付价，请填写金额或切换为原价、九折。' : '输入起点与终点，从提示中选定车站即可。';
  }
  $('result').className = 'result-card is-' + result.kind;
  $('result-label').textContent = result.basis === 'setup' ? '先完成次卡设置' : result.basis === 'forecast' ? '结合余次与行程计划' : result.basis === 'availability' ? '按次卡可用状态判断' : state.manual ? '手动金额 · 按用满均价比较' : '自动票价 · 按用满均价比较';
  $('result-title').textContent = result.title; $('result-reason').textContent = result.reason;
  const hasMobileResult = ['pass', 'cash', 'tie'].includes(result.kind);
  $('mobile-result').hidden = !hasMobileResult;
  $('mobile-result').className = 'mobile-result is-' + result.kind;
  document.body.classList.toggle('has-mobile-result', hasMobileResult);
  $('mobile-result-title').textContent = result.title;
  $('mobile-result-values').textContent = hasMobileResult ? '实付 ¥' + money(result.payable) + ' · 次卡用满均价 ¥' + money(result.average) : '';
  $('comparison').hidden = result.payable === null || result.kind === 'split';
  $('payable-value').textContent = result.payable === null ? '—' : '¥ ' + money(result.payable);
  $('average-value').textContent = result.average === null ? '—' : '¥ ' + money(result.average);
  const showDiff = result.basis === 'average' && ['cash', 'pass', 'tie'].includes(result.kind);
  $('difference').hidden = !showDiff;
  if (showDiff) $('difference').textContent = result.kind === 'tie' ? '本次实付与次卡均价相同。' : (result.kind === 'pass' ? '次卡用满均价' : '本次实付') + '低 ¥' + money(result.difference) + '。';
  let footnote = '前提：预计能用完次卡，且不会挤占更贵的后续行程。';
  if (result.kind === 'setup') footnote = '不会预设你的次卡类型；选好后可随时修改。';
  else if (result.kind === 'empty') footnote = '建议会随着票价和套餐实时更新。';
  else if (result.kind === 'split') footnote = '不要把市域线等额外费用一起拿来和普通地铁次卡均价比较。';
  else if (result.basis === 'forecast') footnote = '仅按你填的计划判断，未计入退票、续卡及后续优惠变化。';
  else if (result.basis === 'availability') footnote = '实际可用状态请以购票 App 显示为准。';
  else if (state.useForecast) footnote += ' 剩余行程资料还不完整，暂未据此调整。';
  $('result-footnote').textContent = footnote;
  $('used-pass').disabled = !plan || invalidRemaining || state.remaining === '' || remainingNumber <= 0 || (state.expiry && state.expiry < shanghaiDate());
  $('lookup-fare').disabled = !plan || state.quoteStatus === 'loading';
  $('lookup-fare').textContent = state.quoteStatus === 'loading' ? '正在查询…' : stationLoadFailed ? '重新载入车站' : state.quoteStatus === 'success' ? '重新查询票价' : '查票价并比较';
}
function syncInputs() {
  $('from').value = state.from; $('to').value = state.to; $('fare').value = state.baseFare; $('custom-fare').value = state.customFare;
  $('remaining').value = state.remaining; $('expiry').value = state.expiry; $('scope').value = state.scope;
  $('use-forecast').checked = Boolean(state.useForecast); $('complete-forecast').checked = Boolean(state.completeForecast);
  const radio = document.querySelector('input[name="mode"][value="' + state.mode + '"]'); if (radio) radio.checked = true;
}
function routeLookup(preserveCustom = false) {
  if (!state.manual) {
    const a = findStation($('from').value), b = findStation($('to').value);
    if (state.quoteStatus !== 'loading' && state.quoteStatus !== 'success') $('route-status').textContent = a && b ? '已选定两站，即将查询普通地铁票价。' : stationCatalog.length ? '已载入 ' + stationCatalog.length + ' 个普通地铁车站选项，输入站名或拼音选择。' : '正在载入车站列表…';
    return false;
  }
  const from = norm($('from').value), to = norm($('to').value);
  const route = state.routes.find(r => norm(r.from) === from && norm(r.to) === to);
  $('route-status').classList.toggle('found', Boolean(route));
  if (route) {
    state.baseFare = String(route.fare); state.scope = route.scope === 'mixed' ? 'mixed' : 'metro'; $('fare').value = state.baseFare; $('scope').value = state.scope;
    if (!preserveCustom) { $('custom-fare').value = ''; state.customFare = ''; }
    $('route-status').textContent = '已载入你确认的票价 · ' + (route.date || '日期未记录') + '。线路或票制有变化时请重新核实。';
  } else {
    $('route-status').textContent = from && to ? (from === to ? '起点和终点相同，请检查站名。' : '这段路线还没保存。请先查官方票价，再填写金额。') : '新路线需先查官方票价；已保存路线可以直接比较。';
  }
  return Boolean(route);
}
function renderRoutes() {
  $('route-count').textContent = state.routes.length + ' 条';
  const list = $('routes-list'); list.replaceChildren();
  if (!state.routes.length) { const p = make('p', 'empty-routes', '收藏上下班或常去的路线。下次点一下，重新查价并比较。'); list.append(p); }
  state.routes.forEach((r, i) => {
    const item = make('div', 'route-item'), use = make('button', 'route-use'), text = make('span');
    use.type = 'button'; text.append(make('span', 'route-names', r.from + ' 至 ' + r.to), make('span', 'route-meta', (r.source === 'MetroMan' ? '上次查询 · ' : '手动确认 · ') + (r.date || '未记录日期') + ' · 点击重新查询'));
    use.append(text, make('span', 'route-fare', '¥' + money(r.fare))); use.addEventListener('click', () => {
      state.from = r.from; state.to = r.to; state.baseFare = ''; state.customFare = ''; state.scope = 'metro'; setManual(false, false); syncInputs(); routeLookup(); render(); lookupFare(true);
      $('journey-heading').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    });
    const del = make('button', 'route-delete', '删除'); del.type = 'button'; del.setAttribute('aria-label', '删除路线 ' + r.from + ' 至 ' + r.to);
    del.addEventListener('click', () => { state.routes.splice(i, 1); save(); renderRoutes(); routeLookup(); toast('已删除这段路线，仍可用当前金额重新保存。'); });
    item.append(use, del); list.append(item);
  });
  showStationOptions();
}
function renderFuture() {
  const holder = $('future-rows'); holder.replaceChildren();
  state.future.forEach((row, index) => {
    const line = make('div', 'future-row');
    for (const [prop, label, placeholder] of [['fare', '每趟实付 / 元', '例如 8'], ['count', '还有多少趟', '例如 20']]) {
      const lab = make('label', '', label), input = document.createElement('input'); input.type = 'number'; input.min = prop === 'fare' ? '0' : '1'; input.max = prop === 'fare' ? '999' : '200'; input.step = prop === 'fare' ? '0.01' : '1'; input.inputMode = prop === 'fare' ? 'decimal' : 'numeric'; input.placeholder = placeholder; input.value = row[prop];
      input.setAttribute('aria-label', '后续行程 ' + (index + 1) + ' ' + label);
      input.addEventListener('input', () => { state.future[index][prop] = input.value; render(); save(); }); lab.append(input); line.append(lab);
    }
    const remove = make('button', 'future-remove', '×'); remove.type = 'button'; remove.setAttribute('aria-label', '移除后续行程 ' + (index + 1)); remove.addEventListener('click', () => { state.future.splice(index, 1); renderFuture(); render(); save(); }); line.append(remove); holder.append(line);
  });
}

['fare', 'custom-fare', 'remaining', 'expiry', 'scope', 'use-forecast', 'complete-forecast'].forEach(id => {
  $(id).addEventListener(id === 'scope' || id === 'use-forecast' || id === 'complete-forecast' ? 'change' : 'input', () => { readForm(); if (id === 'remaining') { previousRemaining = null; $('undo-pass').hidden = true; } render(); save(); });
});
['from', 'to'].forEach(id => {
  const input = $(id);
  input.addEventListener('compositionstart', () => { stationComposition = true; clearTimeout(lookupTimer); });
  input.addEventListener('compositionend', () => { stationComposition = false; readForm(); resetQuote(); routeLookup(); render(); scheduleLookup(); });
  input.addEventListener('input', e => { readForm(); resetQuote(); routeLookup(); render(); if (!e.isComposing) scheduleLookup(); });
  input.addEventListener('keydown', e => {
    if (e.isComposing || stationComposition || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); if (id === 'from') $('to').focus(); else { input.blur(); lookupFare(true); } }
  });
  stationPickers.push(attachStationPicker(input, () => stationCatalog, () => { if (id === 'from') $('to').focus(); else input.blur(); }));
});
document.querySelectorAll('input[name="mode"]').forEach(r => r.addEventListener('change', () => { state.mode = r.value; render(); save(); }));
document.querySelectorAll('[data-price]').forEach(b => b.addEventListener('click', () => { $('fare').value = b.dataset.price; readForm(); render(); }));
$('clear-fare').addEventListener('click', () => { $('fare').value = ''; $('custom-fare').value = ''; readForm(); render(); $('fare').focus(); });
$('swap').addEventListener('click', () => { const from = $('from').value; $('from').value = $('to').value; $('to').value = from; readForm(); resetQuote(); routeLookup(); render(); scheduleLookup(); });
$('save-route').addEventListener('click', () => {
  readForm();
  if (!state.from || !state.to || norm(state.from) === norm(state.to)) return toast('请填写不同的出发站和到达站。');
  if (state.baseFare === '' || !Number.isFinite(Number(state.baseFare)) || Number(state.baseFare) < 0 || Number(state.baseFare) > 999) return toast('请先填写官方查询到的普通单程票价。');
  const route = { from: state.from, to: state.to, fare: Math.round(Number(state.baseFare) * 100) / 100, scope: state.scope, date: shanghaiDate(), source: state.liveQuote ? 'MetroMan' : 'manual' };
  const existing = state.routes.findIndex(r => norm(r.from) === norm(route.from) && norm(r.to) === norm(route.to));
  if (existing >= 0) state.routes.splice(existing, 1); state.routes.unshift(route); state.routes = state.routes.slice(0, 100);
  save(); renderRoutes(); routeLookup(true); render(); toast('已保存普通票价；优惠状态会在每次比较时单独计算。');
});
$('add-future').addEventListener('click', () => { if (state.future.length >= 30) return toast('最多添加 30 类行程。'); state.future.push({ fare: '', count: '' }); state.completeForecast = false; $('complete-forecast').checked = false; renderFuture(); render(); save(); });
$('used-pass').addEventListener('click', () => { previousRemaining = state.remaining; state.remaining = String(Number(state.remaining) - 1); $('remaining').value = state.remaining; $('undo-pass').hidden = false; render(); save(); toast('手动余次已减 1；没有更改购票 App 内的记录。'); });
$('undo-pass').addEventListener('click', () => { if (previousRemaining !== null) { state.remaining = previousRemaining; $('remaining').value = state.remaining; previousRemaining = null; $('undo-pass').hidden = true; render(); save(); toast('已撤销这次手动扣次。'); } });

syncInputs(); renderPlans(); renderFuture(); renderRoutes(); render();
$('lookup-fare').addEventListener('click', () => lookupFare(true));
$('manual-toggle').addEventListener('click', () => { setManual(!state.manual); if (!state.manual) scheduleLookup(); });
$('change-plan').addEventListener('click', () => { editingPlan = true; render(); $('plan-grid').querySelector('button')?.focus(); });
$('mobile-result').addEventListener('click', () => $('result').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' }));
loadStations();
