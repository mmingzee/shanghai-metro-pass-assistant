export const PLANS = [
  { id: '35', trips: 35, price: 190 },
  { id: '45', trips: 45, price: 210 },
  { id: '60', trips: 60, price: 270 },
  { id: '90', trips: 90, price: 390 },
];

export const money = (n) => Number(n).toFixed(2);
export function shanghaiDate() {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  return ['year', 'month', 'day'].map(k => p.find(x => x.type === k).value).join('-');
}
export function payable(base, mode, custom) {
  const value = mode === 'custom' ? custom : base;
  if (value === '' || value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 999) return null;
  return Math.round(n * (mode === 'discount' ? 0.9 : 1) * 100) / 100;
}
export function evaluate(input) {
  const plan = PLANS.find(p => p.id === input.plan);
  if (!plan) return { average: null, payable: null, difference: null, plan: null, basis: 'setup', kind: 'setup', title: '先选择你买的次卡', reason: '选择实际购买的套餐后，再自动计算单价并给出支付建议。' };
  const avg = plan.price / plan.trips;
  const q = payable(input.baseFare, input.mode, input.customFare);
  const common = { average: avg, payable: q, basis: 'average', difference: q === null ? null : Math.abs(q - avg), plan };
  if (q === null) return { ...common, kind: 'empty', title: '选一个票价，看看这趟怎么付', reason: '输入普通票价，或直接填写优惠后的实付金额。' };
  if (input.scope !== 'metro') return { ...common, kind: 'split', title: '这段行程需要拆开比较', reason: '普通地铁次卡不覆盖市域线、磁浮线及金山铁路。请只填写次卡可抵扣部分的票价后，再选择普通地铁。' };
  if (q === 0) return { ...common, kind: 'cash', title: '本次实付为 0 元', reason: '无需消耗次卡次数。', basis: 'availability' };
  const r = input.remaining === '' || input.remaining === null || input.remaining === undefined ? null : Number(input.remaining);
  const validRemaining = Number.isInteger(r) && r >= 0 && r <= plan.trips;
  if (validRemaining && r === 0) return { ...common, kind: 'cash', title: '本次实付', reason: '你记录的次卡余次为 0，请先核对购票 App；这张次卡没有可用次数。', basis: 'availability' };
  if (input.expiry && input.expiry < (input.today || shanghaiDate())) return { ...common, kind: 'cash', title: '本次实付', reason: '填写的次卡到期日已过。如已续购，请更新次卡信息。', basis: 'availability' };

  if (input.useForecast && input.completeForecast && validRemaining && r > 0 && input.expiry) {
    const rows = (input.future || []).filter(x => Number.isFinite(Number(x.fare)) && Number(x.fare) >= 0 && Number(x.fare) <= 999 && Number.isInteger(Number(x.count)) && Number(x.count) > 0 && Number(x.count) <= 200).map(x => ({ fare: Math.round(Number(x.fare) * 100), count: Number(x.count) })).sort((a, b) => b.fare - a.fare);
    const total = rows.reduce((s, x) => s + x.count, 0);
    if (r > total) return { ...common, kind: 'pass', title: '这趟可以用次卡', reason: '按你填写的计划，还剩 ' + r + ' 次，之后只有 ' + total + ' 趟。即使这趟较便宜，用卡也不会挤占计划内的后续行程。', basis: 'forecast', projectedSpare: r - total - 1 };
    let seen = 0, cutoff = 0;
    for (const row of rows) { seen += row.count; if (seen >= r) { cutoff = row.fare; break; } }
    const current = Math.round(q * 100);
    if (current > cutoff) return { ...common, kind: 'pass', title: '把次卡用在这趟', reason: '按剩余 ' + r + ' 次和已填计划，这趟 ' + money(q) + ' 元比会被替代的 ' + money(cutoff / 100) + ' 元行程更贵。', basis: 'forecast', cutoff: cutoff / 100 };
    if (current < cutoff) return { ...common, kind: 'cash', title: '实付，把次数留给后面的行程', reason: '按已填计划，这次权益可留给至少 ' + money(cutoff / 100) + ' 元的后续行程，比现在抵扣 ' + money(q) + ' 元更合适。', basis: 'forecast', cutoff: cutoff / 100 };
    return { ...common, kind: 'tie', title: '两种选择花费相同', reason: '这趟票价与可留待后续抵扣的行程相同。按当前计划，先用或后用不会改变合计实付。', basis: 'forecast', cutoff: cutoff / 100 };
  }
  const comparison = Math.round(q * 100) * plan.trips - plan.price * 100;
  if (comparison > 0) return { ...common, kind: 'pass', title: '这趟建议用次卡', reason: '本次实付高于次卡用满后的单次均价。', basis: 'average' };
  if (comparison < 0) return { ...common, kind: 'cash', title: '这趟建议实付', reason: '本次实付低于次卡用满后的单次均价，先保留一次权益。', basis: 'average' };
  return { ...common, kind: 'tie', title: '金额持平，可以保留次数', reason: '本次实付与次卡均价一致。若临近到期且用不完，可以使用次卡。', basis: 'average' };
}
