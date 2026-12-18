const nf0 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });

const ok = (n) => n != null && Number.isFinite(n);

export const fmtInt = (n) => (ok(n) ? nf0.format(Math.round(n)) : '—');

export function fmtCompact(n) {
  if (!ok(n)) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return `${nf1.format(n / 1e9)} Md`;
  if (a >= 1e6) return `${nf1.format(n / 1e6)} M`;
  if (a >= 1e4) return `${nf0.format(n / 1e3)} k`;
  return nf0.format(n);
}

export const fmtEur = (n) => (ok(n) ? `${nf0.format(Math.round(n))} €` : '—');
export const fmtEurCompact = (n) => (ok(n) ? `${fmtCompact(n)} €` : '—');
export const fmtPm2 = (n) => (ok(n) ? `${n < 10 ? nf2.format(n) : nf0.format(Math.round(n))} €/m²` : '—');
export const fmtM2 = (n) => (ok(n) && n > 0 ? `${nf0.format(n)} m²` : '—');

export function fmtPct(d) {
  if (!ok(d)) return '—';
  const s = Math.abs(d) < 10 ? nf1.format(d) : nf0.format(d);
  return `${d > 0 ? '+' : d < 0 ? '' : '±'}${s} %`;
}

export function pctChange(b, a) {
  if (!ok(a) || !ok(b) || a === 0) return null;
  return (b / a - 1) * 100;
}

const EPOCH = Date.UTC(2000, 0, 1);
export function dayToDate(d) {
  return new Date(EPOCH + d * 86400000);
}
export function fmtDay(d) {
  const dt = dayToDate(d);
  return `${String(dt.getUTCDate()).padStart(2, '0')}/${String(dt.getUTCMonth() + 1).padStart(2, '0')}/${dt.getUTCFullYear()}`;
}

const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
export function periodLabel(step, idx, y0) {
  if (step === 'y') return String(y0 + idx);
  if (step === 'q') return `T${(idx % 4) + 1} ${y0 + Math.floor(idx / 4)}`;
  return `${MONTHS[idx % 12]} ${y0 + Math.floor(idx / 12)}`;
}

export function yearsLabel(r) {
  return r[0] === r[1] ? String(r[0]) : `${r[0]}–${r[1]}`;
}

export const METRICS = {
  n: { label: 'Nombre de transactions', short: 'Transactions', fmt: fmtInt, axis: fmtCompact },
  v: { label: 'Montant total des transactions', short: 'Montant total', fmt: fmtEurCompact, axis: fmtCompact },
  mv: { label: 'Prix médian', short: 'Prix médian', fmt: fmtEur, axis: fmtCompact },
  mp: { label: 'Prix médian au m²', short: 'Prix médian au m²', fmt: fmtPm2, axis: fmtCompact },
};

export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}
