// Recherche approximative de noms de lieux : normalisation, clé phonétique
// française et distances d'édition (Damerau-Levenshtein restreinte).

const ABBREVIATIONS = new Map([
  ['st', 'saint'],
  ['ste', 'sainte'],
  ['sts', 'saints'],
  ['stes', 'saintes'],
]);

/** Minuscules, sans accents ni ponctuation, « St » → « saint ». */
export function normalize(text) {
  const s = String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!s) return '';
  return s
    .split(' ')
    .map((w) => ABBREVIATIONS.get(w) ?? w)
    .join(' ');
}

// Règles appliquées dans l'ordre. Les majuscules servent de symboles de sons :
// X = « ch », N = « gn », U = « ou », W = « w », E = « è/é », O9 = « eu »,
// 1 = « in », 2 = « an », 3 = « on ».
const PHONETIC_RULES = [
  [/^h/, ''],
  [/(.)\1+/g, '$1'],
  [/ph/g, 'f'],
  [/th/g, 't'],
  [/sch/g, 'X'],
  [/[cs]h/g, 'X'],
  [/gn/g, 'N'],
  [/qu/g, 'k'],
  [/q/g, 'k'],
  [/ck/g, 'k'],
  [/c(?=[eiy])/g, 's'],
  [/c/g, 'k'],
  [/gu(?=[eiy])/g, 'G'],
  [/ge(?=[aou])/g, 'j'],
  [/g(?=[eiy])/g, 'j'],
  [/G/g, 'g'],
  [/(au|eu|ou)x$/, '$1'],
  [/x/g, 'ks'],
  [/w/g, 'v'],
  [/y/g, 'i'],
  [/z/g, 's'],
  [/h/g, ''],
  [/oin(?![aeiou])/g, 'W1'],
  [/(ain|ein|aim|eim)(?![aeiou])/g, '1'],
  [/(in|im|un|um)(?![aeiou])/g, '1'],
  [/(an|am|en|em)(?![aeiou])/g, '2'],
  [/(on|om)(?![aeiou])/g, '3'],
  [/eau/g, 'o'],
  [/au/g, 'o'],
  [/oeu|eu/g, '9'],
  [/ou/g, 'U'],
  [/oi/g, 'Wa'],
  [/ai|ei/g, 'E'],
  [/(er|ez|et)$/, 'E'],
  [/(?<=.)[stdpx]$/, ''],
  [/(?<=.)e$/, ''],
  [/(.)\1+/g, '$1'],
];

function phoneticWord(word) {
  if (/^\d+$/.test(word)) return word;
  let s = word;
  for (const [re, rep] of PHONETIC_RULES) s = s.replace(re, rep);
  return s;
}

/**
 * Clé phonétique (approximation du français), sans espaces :
 * « Château » et « Chato » donnent la même clé.
 */
export function phonetic(text) {
  const n = normalize(String(text).replace(/[çÇ]/g, 's'));
  if (!n) return '';
  return n.split(' ').map(phoneticWord).join('').replace(/(.)\1+/g, '$1');
}

// Tampons réutilisés pour éviter les allocations sur des dizaines de milliers de noms.
let bufA = new Int32Array(64);
let bufB = new Int32Array(64);
let bufC = new Int32Array(64);

function ensureBuffers(n) {
  if (bufA.length > n) return;
  const size = Math.max(n + 1, bufA.length * 2);
  bufA = new Int32Array(size);
  bufB = new Int32Array(size);
  bufC = new Int32Array(size);
}

/**
 * Distance de Damerau-Levenshtein (variante OSA) entre a et b.
 * Retourne max + 1 dès que la distance dépasse max.
 */
export function editDistance(a, b, max = Infinity) {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  if (la === 0) return lb <= max ? lb : max + 1;
  if (lb === 0) return la <= max ? la : max + 1;
  ensureBuffers(lb);
  let prev2 = bufA;
  let prev = bufB;
  let cur = bufC;
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    const ca = a.charCodeAt(i - 1);
    cur[0] = i;
    let rowMin = i;
    for (let j = 1; j <= lb; j++) {
      const cb = b.charCodeAt(j - 1);
      let v = prev[j - 1] + (ca === cb ? 0 : 1);
      if (prev[j] + 1 < v) v = prev[j] + 1;
      if (cur[j - 1] + 1 < v) v = cur[j - 1] + 1;
      if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb && prev2[j - 2] + 1 < v) {
        v = prev2[j - 2] + 1;
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    const t = prev2;
    prev2 = prev;
    prev = cur;
    cur = t;
  }
  return prev[lb] <= max ? prev[lb] : max + 1;
}

/**
 * Plus petite distance d'édition entre le motif et n'importe quelle partie du texte
 * (algorithme de Sellers). Retourne max + 1 au-delà de max.
 */
export function partialDistance(pattern, text, max = Infinity) {
  const m = pattern.length;
  const n = text.length;
  if (m === 0) return 0;
  if (n === 0) return m <= max ? m : max + 1;
  ensureBuffers(n);
  let prev2 = bufA;
  let prev = bufB;
  let cur = bufC;
  // Ligne 0 : début libre dans le texte.
  for (let j = 0; j <= n; j++) prev[j] = 0;
  for (let i = 1; i <= m; i++) {
    const cp = pattern.charCodeAt(i - 1);
    cur[0] = i;
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const ct = text.charCodeAt(j - 1);
      let v = prev[j - 1] + (cp === ct ? 0 : 1);
      if (prev[j] + 1 < v) v = prev[j] + 1;
      if (cur[j - 1] + 1 < v) v = cur[j - 1] + 1;
      if (i > 1 && j > 1 && cp === text.charCodeAt(j - 2) && pattern.charCodeAt(i - 2) === ct && prev2[j - 2] + 1 < v) {
        v = prev2[j - 2] + 1;
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    const t = prev2;
    prev2 = prev;
    prev = cur;
    cur = t;
  }
  let best = prev[0];
  for (let j = 1; j <= n; j++) if (prev[j] < best) best = prev[j];
  return best <= max ? best : max + 1;
}

/** Tolérance automatique selon la longueur du texte recherché. */
export function autoTolerance(length) {
  if (length <= 3) return 0;
  if (length <= 6) return 1;
  if (length <= 10) return 2;
  return 3;
}

/**
 * Tolérance réellement appliquée : on n'accepte jamais d'erreurs sur plus de la
 * moitié des lettres, sinon tout correspondrait.
 */
export function effectiveTolerance(query, tolerance) {
  const q = normalize(query).replace(/ /g, '');
  const wanted = tolerance === 'auto' ? autoTolerance(q.length) : Number(tolerance) || 0;
  return Math.max(0, Math.min(wanted, Math.floor((q.length - 1) / 2)));
}

// Les comparaisons se font sur les noms « compacts » (sans espaces) pour que
// « jouelestours » corresponde exactement à « Joué-lès-Tours » ; le nom avec
// espaces sert seulement à repérer un début de mot.
// Score : plus petit = plus pertinent. Les dizaines comptent les erreurs,
// les unités la position de la correspondance dans le nom.
function literalScore(q, name, opts, k) {
  if (name.compact === q.compact) return { score: 0, edits: 0 };
  switch (opts.mode) {
    case 'exact':
      return null;
    case 'prefix':
      return name.compact.startsWith(q.compact) ? { score: 1, edits: 0 } : null;
    case 'contains':
      return containsScore(q, name);
    default: {
      if (opts.partial) {
        const exact = containsScore(q, name);
        if (exact) return exact;
      }
      const whole = editDistance(q.compact, name.compact, k);
      if (whole <= k) return { score: whole * 10 + 1, edits: whole };
      if (!opts.partial) return null;
      const part = partialDistance(q.compact, name.compact, k);
      if (part <= k) return { score: part * 10 + 5, edits: part };
      return null;
    }
  }
}

function containsScore(q, name) {
  if (name.compact.startsWith(q.compact)) return { score: 1, edits: 0 };
  if (!name.compact.includes(q.compact)) return null;
  return { score: name.spaced.includes(` ${q.spaced}`) ? 2 : 4, edits: 0 };
}

const forms = (spaced) => ({ spaced, compact: spaced.replace(/ /g, '') });

/**
 * Prépare une fonction de correspondance pour un texte et des paramètres.
 * Les éléments testés doivent avoir `name` et `norm` (nom normalisé) ; la forme
 * compacte et la clé phonétique sont calculées à la demande et mémorisées.
 *
 * opts : { mode: 'fuzzy'|'contains'|'prefix'|'exact', tolerance: 'auto'|number,
 *          partial: boolean, phonetic: boolean }
 */
export function createMatcher(query, opts) {
  const q = normalize(query);
  if (!q) {
    return { empty: true, tolerance: 0, test: () => ({ score: 0, edits: 0, how: 'all' }) };
  }
  const k = effectiveTolerance(query, opts.tolerance);
  const qForms = forms(q);
  const qp = opts.phonetic ? phonetic(query) : '';
  const qPhon = qp ? { spaced: qp, compact: qp } : null;
  const phonK = Math.max(0, Math.min(k, Math.floor((qp.length - 1) / 2)));

  return {
    empty: false,
    tolerance: k,
    test(item) {
      if (item.compact === undefined) item.compact = item.norm.replace(/ /g, '');
      const lit = literalScore(qForms, { spaced: item.norm, compact: item.compact }, opts, k);
      if (lit && lit.score === 0) return { ...lit, how: 'text' };
      let phon = null;
      if (qPhon) {
        if (item.phon === undefined) item.phon = phonetic(item.name);
        phon = literalScore(qPhon, { spaced: item.phon, compact: item.phon }, opts, phonK);
      }
      if (phon && (!lit || phon.score + 3 < lit.score)) {
        return { score: phon.score + 3, edits: phon.edits, how: 'phonetic' };
      }
      return lit ? { ...lit, how: 'text' } : null;
    },
  };
}
