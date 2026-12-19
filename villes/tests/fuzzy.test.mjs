import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalize,
  phonetic,
  editDistance,
  partialDistance,
  effectiveTolerance,
  createMatcher,
} from '../js/fuzzy.js';

const item = (name) => ({ name, norm: normalize(name) });
const opts = (extra = {}) => ({ mode: 'fuzzy', tolerance: 'auto', partial: true, phonetic: false, ...extra });

test('normalize retire accents, ponctuation et développe St/Ste', () => {
  assert.equal(normalize("Châteauneuf-sur-Loire"), 'chateauneuf sur loire');
  assert.equal(normalize("L'Haÿ-les-Roses"), 'l hay les roses');
  assert.equal(normalize('St-Cyr-sur-Loire'), 'saint cyr sur loire');
  assert.equal(normalize('Ste Œuvre'), 'sainte oeuvre');
});

test('editDistance compte les transpositions comme une seule erreur', () => {
  assert.equal(editDistance('tours', 'tours'), 0);
  assert.equal(editDistance('tours', 'touts'), 1);
  assert.equal(editDistance('tours', 'toursr'), 1);
  assert.equal(editDistance('tours', 'tuors'), 1);
  assert.equal(editDistance('kitten', 'sitting'), 3);
  assert.equal(editDistance('kitten', 'sitting', 1), 2);
});

test('partialDistance trouve la meilleure partie du texte', () => {
  assert.equal(partialDistance('loire', 'chateauneuf sur loire'), 0);
  assert.equal(partialDistance('loir', 'chateauneuf sur loire'), 0);
  assert.equal(partialDistance('chatoneuf', 'chateauneuf sur loire'), 3);
  assert.equal(partialDistance('chatauneuf', 'chateauneuf sur loire'), 1);
  assert.equal(partialDistance('xyz', 'abc', 1), 2);
});

test('la tolérance effective ne dépasse pas la moitié du texte', () => {
  assert.equal(effectiveTolerance('Tours', 'auto'), 1);
  assert.equal(effectiveTolerance('Chateauneuf', 'auto'), 3);
  assert.equal(effectiveTolerance('Aix', 5), 1);
  assert.equal(effectiveTolerance('ab', 3), 0);
});

test('phonetic rapproche des graphies homophones', () => {
  assert.equal(phonetic('Château'), phonetic('Chato'));
  assert.equal(phonetic('Saint-Cyr'), phonetic('Sincir'));
  assert.equal(phonetic('Beaulieu'), phonetic('Bolieu'));
  assert.equal(phonetic('Philippe'), phonetic('Filipe'));
  assert.equal(phonetic('Alençon'), phonetic('Alanson'));
});

test('le matcher classe exact < préfixe < approximatif', () => {
  const m = createMatcher('Tours', opts());
  const exact = m.test(item('Tours'));
  const prefix = m.test(item('Tours-en-Savoie'));
  const fuzzy = m.test(item('Touts'));
  assert.ok(exact && prefix && fuzzy);
  assert.ok(exact.score < prefix.score && prefix.score < fuzzy.score);
  assert.equal(m.test(item('Paris')), null);
});

test('mode partiel désactivé : le nom entier doit correspondre', () => {
  const m = createMatcher('chateauneuf', opts({ partial: false }));
  assert.ok(m.test(item('Châteauneuf')));
  assert.ok(m.test(item('Chateauneuff')));
  assert.equal(m.test(item('Châteauneuf-sur-Loire')), null);
});

test('modes exact, commence par et contient', () => {
  assert.ok(createMatcher('tours', opts({ mode: 'exact' })).test(item('Tours')));
  assert.equal(createMatcher('tour', opts({ mode: 'exact' })).test(item('Tours')), null);
  assert.ok(createMatcher('tour', opts({ mode: 'prefix' })).test(item('Tours')));
  assert.equal(createMatcher('ours', opts({ mode: 'prefix' })).test(item('Tours')), null);
  assert.ok(createMatcher('loire', opts({ mode: 'contains' })).test(item('Saint-Cyr-sur-Loire')));
});

test('le mode phonétique trouve des orthographes différentes', () => {
  const name = item('Beaulieu-lès-Loches');
  assert.equal(createMatcher('bolieu', opts({ tolerance: 0 })).test(name), null);
  const m = createMatcher('bolieu', opts({ tolerance: 0, phonetic: true })).test(name);
  assert.ok(m);
  assert.equal(m.how, 'phonetic');
});

test('espaces, tirets et apostrophes ne comptent pas comme des fautes', () => {
  const m = createMatcher('jouelestours', opts()).test(item('Joué-lès-Tours'));
  assert.equal(m.score, 0);
  assert.equal(createMatcher('notre dame d oe', opts()).test(item("Notre-Dame-d'Oé")).score, 0);
  const prefix = createMatcher('chateauneuf', opts({ mode: 'prefix' })).test(item('Château Neuf du Pape'));
  assert.ok(prefix);
});

test('un début de mot est mieux classé qu’un milieu de mot', () => {
  const m = createMatcher('chateau', opts());
  assert.ok(m.test(item('Le Château')).score < m.test(item('Malechateau')).score);
});

test('une recherche vide accepte tout', () => {
  const m = createMatcher('  ', opts());
  assert.ok(m.empty);
  assert.ok(m.test(item('Nimporte')));
});
