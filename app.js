// Shipped with the app and always available; the first one is the default. Imported decks
// are kept in IndexedDB. Bump a deck's version when its CSV changes, so phones re-import it.
const BUILTIN_DECKS = [
  { id: 'hsk1', name: 'HSK 1', url: 'data/hsk1.csv', version: 10, language: 'zh' },
  { id: 'english-c1', name: 'Anglais C1-C2', url: 'data/english-c1.csv', version: 4, language: 'en' },
];
const DEFAULT_DECK = BUILTIN_DECKS[0];

// Leitner boxes with a weighted random draw: a card in box n+1 is half as likely to come up
// as a card in box n, so on average box n+1 is reviewed once every 2 reviews of box n.
// "Je savais" moves a card up one box, "À revoir" sends it back to box 1, "Garder" leaves it.
// There is no last box: a card can keep climbing, and soon almost never comes up.
// Never-seen cards are only added to box 1 while it holds fewer than this many cards.
// Cards falling back from other boxes ignore the cap.
const FIRST_BOX_CAP = 10;

// Boxes are stored from 1 but shown to the user numbered from 0.
function boxName(box) {
  return `Boîte ${box - 1}`;
}

const els = {
  card: document.getElementById('card'),
  counter: document.getElementById('counter'),
  front: document.getElementById('front'),
  back: document.getElementById('back'),
  frontBack: document.getElementById('front-back'),
  frontHint: document.getElementById('front-hint'),
  pronunciation: document.getElementById('pronunciation'),
  backBox: document.getElementById('back-box'),
  aidsHint: document.getElementById('aids-hint'),
  hintBtn: document.getElementById('hint-btn'),
  hintExample: document.getElementById('hint-example'),
  stackFront: document.getElementById('stack-front'),
  stackBack: document.getElementById('stack-back'),
  newCards: document.getElementById('new-cards'),
  boxChart: document.getElementById('box-chart'),
  modeBtn: document.getElementById('mode-btn'),
  modeMenu: document.getElementById('mode-menu'),
  modePicker: document.getElementById('mode-picker'),
  boxesBtn: document.getElementById('boxes-btn'),
};

let db = null;               // null when IndexedDB is unavailable: progress then lives in memory only
let decks = [...BUILTIN_DECKS];
let activeDeck = DEFAULT_DECK;
let cards = [];              // cards of the active deck
let progress = new Map();    // card id -> { id, box, fails } (fails: consecutive "À revoir", missing = 0)
let current = null;
let revealed = false;         // answers (swipes) only count once the back has been seen
let hinted = false;           // the hint (the card's example) is shown on the front
let translated = false;       // the example's pinyin and translation are shown on the back
// The last answer, kept so it can be undone until the next card is flipped:
// { card, result, entry: copy of its progress before, added: ids put in box 1 by it, bestScore }.
let lastAnswer = null;
// After an answer is undone, the card that had come up next, so it comes up again next.
let comingNext = null;
// Review modes: 'normal' (Leitner boxes), 'training' (answers not counted, virtual boxes),
// 'evaluation' (every studied card once) and 'phrases' (Chinese decks only: an example sentence
// whose words are mini-cards, each answered as in Normal mode). Each uses the boxes picked with the "Boîtes" button.
// Remembered on this phone.
const MODES = {
  normal: { label: 'Normal' },
  training: { label: 'Entraînement' },
  evaluation: { label: 'Évaluation complète', short: 'Éval.' },
  phrases: { label: 'Phrases' },
};
let mode = 'normal';
try { const saved = localStorage.getItem('mode'); if (MODES[saved]) mode = saved; } catch {}

// Boxes used by every mode, picked on a selector card opened by the "Boîtes" button (a card
// that can't be flipped: a 5×3 grid, boxes 0 to 11 in the first four rows, "Valider" in the
// middle of the last). null means all boxes, the default; else a Set of boxes as stored
// (box 0 is 1). Remembered per deck on this phone.
let selectedBoxes = null;
const PICKER_BOXES = 12;
let pickerSelection = new Set();   // boxes checked on the selector, before "Valider"

function loadSelectedBoxes() {
  selectedBoxes = null;
  try {
    const saved = JSON.parse(localStorage.getItem(`boxes:${activeDeck.id}`));
    if (Array.isArray(saved) && saved.length) selectedBoxes = new Set(saved);
  } catch {}
}

function saveSelectedBoxes() {
  try {
    if (selectedBoxes) localStorage.setItem(`boxes:${activeDeck.id}`, JSON.stringify([...selectedBoxes]));
    else localStorage.removeItem(`boxes:${activeDeck.id}`);
  } catch {}
}

function inSelection(p) {
  return !selectedBoxes || selectedBoxes.has(p.box);
}

// Tells the saved virtual boxes or evaluation apart from those of another box selection.
function selectionKey() {
  return selectedBoxes ? [...selectedBoxes].sort((a, b) => a - b).join(',') : 'all';
}

// When no card is left in the chosen boxes, every box is used again. Returns false then.
function checkSelection() {
  if (!selectedBoxes || [...progress.values()].some(inSelection)) return true;
  selectedBoxes = null;
  saveSelectedBoxes();
  renderBoxesLabel();
  showToast('Plus de carte dans les boîtes choisies : toutes les boîtes sont utilisées');
  return false;
}

// "0, 2, 4-6" from stored boxes.
function boxList(boxes) {
  const shown = [...boxes].sort((a, b) => a - b).map(b => b - 1);
  const parts = [];
  for (let i = 0; i < shown.length; i++) {
    let j = i;
    while (j + 1 < shown.length && shown[j + 1] === shown[j] + 1) j++;
    parts.push(j > i ? `${shown[i]}-${shown[j]}` : `${shown[i]}`);
    i = j;
  }
  return parts.join(', ');
}

function renderBoxesLabel() {
  const text = selectedBoxes ? `${selectedBoxes.size > 1 ? 'Boîtes' : 'Boîte'} ${boxList(selectedBoxes)}` : 'Boîtes';
  els.boxesBtn.textContent = text;
  els.boxesBtn.classList.toggle('limited', Boolean(selectedBoxes));
  els.boxesBtn.setAttribute('aria-label', `Boîtes utilisées : ${selectedBoxes ? boxList(selectedBoxes) : 'toutes'}`);
}

const picker = document.getElementById('box-picker');

function showPicker() {
  toggleModeMenu(false);
  pickerSelection = new Set(selectedBoxes || Array.from({ length: PICKER_BOXES }, (_, i) => i + 1));
  picker.hidden = false;
  swipe.el.hidden = true;
  phraseEl.hidden = true;
  els.boxesBtn.setAttribute('aria-expanded', 'true');
  renderPicker();
}

function hidePicker() {
  picker.hidden = true;
  showReviewCard();
  els.boxesBtn.setAttribute('aria-expanded', 'false');
  renderChart();
}

function renderPicker() {
  const counts = {};
  progress.forEach(p => { counts[p.box] = (counts[p.box] || 0) + 1; });
  const buttons = [];
  for (let box = 1; box <= PICKER_BOXES; box++) {
    const n = counts[box] || 0;
    const button = Object.assign(document.createElement('button'), { type: 'button', className: 'picker-box' });
    button.append(Object.assign(document.createElement('span'), { className: 'picker-name', textContent: boxName(box) }),
      Object.assign(document.createElement('span'), { className: 'picker-count', textContent: `${n} carte${n > 1 ? 's' : ''}` }));
    button.setAttribute('aria-pressed', String(pickerSelection.has(box)));
    button.addEventListener('click', () => {
      if (pickerSelection.has(box)) pickerSelection.delete(box);
      else pickerSelection.add(box);
      renderPicker();
    });
    buttons.push(button);
  }
  const validate = Object.assign(document.createElement('button'), { type: 'button', className: 'picker-validate', textContent: 'Valider' });
  validate.disabled = !pickerSelection.size;
  validate.addEventListener('click', applyBoxes);
  // Bottom row: "Tout désélectionner", "Valider", "Tout sélectionner".
  const none = Object.assign(document.createElement('button'), { type: 'button', className: 'picker-all', textContent: 'Tout désélectionner' });
  none.disabled = !pickerSelection.size;
  none.addEventListener('click', () => { pickerSelection.clear(); renderPicker(); });
  const all = Object.assign(document.createElement('button'), { type: 'button', className: 'picker-all', textContent: 'Tout sélectionner' });
  all.disabled = pickerSelection.size === PICKER_BOXES;
  all.addEventListener('click', () => {
    pickerSelection = new Set(Array.from({ length: PICKER_BOXES }, (_, i) => i + 1));
    renderPicker();
  });
  picker.replaceChildren(...buttons, none, validate, all);
  renderChart(undefined, pickerSelection);
}

// "Valider": the checked boxes become the ones used; the training's virtual boxes and the
// evaluation start again on them.
function applyBoxes() {
  if (!pickerSelection.size) return;
  selectedBoxes = pickerSelection.size === PICKER_BOXES ? null : new Set(pickerSelection);
  saveSelectedBoxes();
  renderBoxesLabel();
  hidePicker();
  checkSelection();
  lastAnswer = null;
  comingNext = null;
  renderFrontHint();
  hideFailBanner();
  practice = null; savePractice();
  evaluation = null; saveEvaluation();
  ensurePractice();
  ensureEvaluation();
  showNext();
}

// Training mode: the cards of the chosen boxes go in virtual boxes of their own, a Leitner
// system apart: they all start in virtual box 0 (no card is added later), "Je savais" moves a
// card up one virtual box, "À revoir" sends it back to 0, "Garder" leaves it; a card in virtual
// box n+1 is half as likely to come up as one in box n. The real boxes and the score are never
// touched. Leaving the mode, or changing the boxes or the deck, wipes the virtual boxes.
// { deck, sel: selectionKey(), boxes: Map card id -> virtual box }, kept on this phone.
let practice = null;

function savePractice() {
  try {
    if (practice) localStorage.setItem('practice', JSON.stringify({ ...practice, boxes: [...practice.boxes] }));
    else localStorage.removeItem('practice');
  } catch {}
}

// Full evaluation mode: every studied card of the chosen boxes comes up once and only once,
// in random order, answered as in Normal mode (boxes and score change). When all have been
// answered, a popup says so and a new pass starts. Never-seen cards are left out.
// { deck, sel, total, left: Set of card ids not answered yet in this pass }, kept on this phone.
let evaluation = null;

function saveEvaluation() {
  try {
    if (evaluation) localStorage.setItem('evaluation', JSON.stringify({ ...evaluation, left: [...evaluation.left] }));
    else localStorage.removeItem('evaluation');
  } catch {}
}

function newEvaluation() {
  checkSelection();
  const ids = [...progress.values()].filter(inSelection).map(p => p.id);
  evaluation = { deck: activeDeck.id, sel: selectionKey(), total: ids.length, left: new Set(ids) };
  saveEvaluation();
}

// Makes sure the evaluation matches the current mode, deck and boxes: the saved one when it does.
function ensureEvaluation() {
  if (mode !== 'evaluation') { evaluation = null; saveEvaluation(); return; }
  if (evaluation?.deck === activeDeck.id && evaluation.sel === selectionKey()) return;
  try {
    const saved = JSON.parse(localStorage.getItem('evaluation'));
    if (saved?.deck === activeDeck.id && saved.sel === selectionKey()) {
      const left = new Set(saved.left.filter(id => progress.has(id)));
      if (left.size) { evaluation = { ...saved, left }; return; }
    }
  } catch {}
  newEvaluation();
}

const evalDone = document.getElementById('eval-done');
function showEvaluationDone(total) {
  document.getElementById('eval-done-text').textContent =
    `Les ${total} carte${total > 1 ? 's' : ''} ont été évaluée${total > 1 ? 's' : ''}. Une nouvelle évaluation commence.`;
  evalDone.hidden = false;
  document.getElementById('eval-done-ok').focus();
}
document.getElementById('eval-done-ok').addEventListener('click', () => { evalDone.hidden = true; });

// Makes sure the virtual boxes match the current mode, deck and boxes: the saved ones when
// they do, else new ones with every card of the chosen boxes in virtual box 0.
function ensurePractice() {
  if (mode !== 'training') { practice = null; savePractice(); return; }
  if (practice?.deck === activeDeck.id && practice.sel === selectionKey()) return;
  try {
    const saved = JSON.parse(localStorage.getItem('practice'));
    if (saved?.deck === activeDeck.id && saved.sel === selectionKey()) {
      const boxes = new Map(saved.boxes.filter(([id]) => progress.has(id)));
      if (boxes.size) { practice = { deck: saved.deck, sel: saved.sel, boxes }; return; }
    }
  } catch {}
  checkSelection();
  practice = { deck: activeDeck.id, sel: selectionKey(),
    boxes: new Map([...progress.values()].filter(inSelection).map(p => [p.id, 0])) };
  savePractice();
}

function shuffle(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Adds random never-seen cards to box 1 up to the cap, and returns them.
function fillFirstBox() {
  const inFirstBox = [...progress.values()].filter(p => p.box === 1).length;
  const room = FIRST_BOX_CAP - inFirstBox;
  if (room <= 0) return [];
  const unseen = shuffle(cards.filter(c => !progress.has(c.id)));
  // The card that came up after an undone answer is put back first, so it comes up again.
  const i = comingNext ? unseen.findIndex(c => c.id === comingNext.id) : -1;
  if (i > 0) unseen.unshift(...unseen.splice(i, 1));
  const added = unseen
    .slice(0, room)
    .map(c => ({ id: c.id, box: 1 }));
  added.forEach(p => progress.set(p.id, p));
  return added;
}

function weight(p) {
  return 2 ** (1 - p.box);
}

// Draws a card at random, weighted by its box, never the card just answered when another exists.
function drawCard() {
  const next = comingNext;
  comingNext = null;
  if (next && next.id !== current?.id && cards.includes(next)) {
    // Even when box 1 has no room left for it now, it comes up as it did before the undo.
    if (!progress.has(next.id)) {
      const entry = { id: next.id, box: 1 };
      progress.set(next.id, entry);
      persist([entry]);
    }
    return next;
  }
  if (evaluation) {
    // Every card left in this pass is equally likely; once none is left, a new pass starts.
    if (!evaluation.left.size) {
      const total = evaluation.total;
      newEvaluation();
      showEvaluationDone(total);
    }
    let left = [...evaluation.left];
    if (left.length > 1 && current) left = left.filter(id => id !== current.id);
    const id = left[Math.floor(Math.random() * left.length)];
    return cards.find(c => c.id === id);
  }
  // In training, the virtual boxes stand for the real ones (virtual box 0 weighs as box 1).
  // In Normal mode, only the cards of the chosen boxes come up.
  if (!practice) checkSelection();
  let pool = practice ? [...practice.boxes].map(([id, box]) => ({ id, box: box + 1 })) : [...progress.values()].filter(inSelection);
  if (pool.length > 1 && current) pool = pool.filter(p => p.id !== current.id);
  let r = Math.random() * pool.reduce((sum, p) => sum + weight(p), 0);
  const picked = pool.find(p => (r -= weight(p)) < 0) || pool[pool.length - 1];
  return cards.find(c => c.id === picked.id);
}

function persist(entries) {
  if (!db || !entries.length) return;
  saveProgress(db, entries).catch(err => {
    console.error('[DB] Sauvegarde impossible', err);
    showToast('⚠︎ Progression non sauvegardée');
  });
}

// Stack of cards, for the cards not in any box yet.
const CARDS_SVG = '<svg viewBox="0 0 56 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round" aria-hidden="true">'
  + '<rect x="11" y="3" width="34" height="42" rx="4" transform="rotate(12 28 24)"/><rect x="11" y="3" width="34" height="42" rx="4" fill="var(--bg)"/></svg>';
els.newCards.querySelector('.box-icon').insertAdjacentHTML('afterbegin', CARDS_SVG);

// Bar chart below the card: boxes 0 to 3 always, higher ones once a card reaches them.
// Bars are scaled to the fullest box. Nothing marks the current card's box, so the answer
// isn't hinted at; only the box a card just landed in gets a "+1".
const CHART_MIN_BOXES = 4;

// shownBoxes: the boxes to show as used (by default, the chosen ones).
function renderChart(arrivedBox, shownBoxes = selectedBoxes) {
  const counts = {};
  progress.forEach(p => { counts[p.box] = (counts[p.box] || 0) + 1; });
  const lastBox = Math.max(CHART_MIN_BOXES, ...Object.keys(counts).map(Number));
  const chart = els.boxChart;
  // Bars are kept from one render to the next, so their height changes are animated.
  while (chart.children.length < lastBox) {
    const li = document.createElement('li');
    li.innerHTML = '<span class="bar-count"></span><span class="bar-track"><span class="bar"></span></span><span class="bar-label"></span>';
    chart.append(li);
  }
  while (chart.children.length > lastBox) chart.lastChild.remove();
  const max = Math.max(1, ...Object.values(counts));
  const reviewed = shownBoxes;
  [...chart.children].forEach((li, i) => {
    const box = i + 1;
    const n = counts[box] || 0;
    li.setAttribute('aria-label', `${boxName(box)} : ${n} carte${n > 1 ? 's' : ''}`);
    li.querySelector('.bar-count').textContent = n;
    li.querySelector('.bar').style.height = `${(n / max) * 100}%`;
    li.querySelector('.bar-label').textContent = box - 1;
    // Boxes the current mode doesn't review are greyed out.
    li.classList.toggle('out-of-mode', Boolean(reviewed) && !reviewed.has(box));
  });
  // New cards only come in in Normal and Phrases modes, through box 0.
  els.newCards.classList.toggle('out-of-mode', (mode !== 'normal' && mode !== 'phrases') || Boolean(reviewed && !reviewed.has(1)));
  els.newCards.querySelector('.box-count').textContent = cards.length - progress.size;
  if (arrivedBox) {
    const plus = Object.assign(document.createElement('span'), { className: 'plus-one', textContent: '+1' });
    chart.children[arrivedBox - 1].append(plus);
    setTimeout(() => plus.remove(), 1350);
  }
}

// Mastery score: each card counts its box number as shown (box 0 counts nothing).
// Passing a new ten for the first time on this deck is celebrated.
let bestScore = 0;

function masteryScore() {
  let score = 0;
  progress.forEach(p => { score += p.box - 1; });
  return score;
}

function renderScore() {
  const score = masteryScore();
  const previous = Number(els.counter.dataset.score);
  els.counter.dataset.score = score;
  els.counter.textContent = `Maîtrise ${score}`;
  if (score > previous) {
    els.counter.classList.remove('pop');
    void els.counter.offsetWidth;   // restart the animation
    els.counter.classList.add('pop');
  }
  if (score > bestScore) {
    if (Math.floor(score / 10) > Math.floor(bestScore / 10)) celebrate(`🎉 Maîtrise ${Math.floor(score / 10) * 10} !`);
    bestScore = score;
    if (db) setMeta(db, `bestScore:${activeDeck.id}`, bestScore).catch(() => {});
  }
}

function celebrate(message) {
  const layer = Object.assign(document.createElement('div'), { className: 'confetti' });
  const colors = ['var(--accent)', '#f9a825', '#2e7d32', '#1e5bb8', '#c2185b', '#6a3fb5'];
  for (let i = 0; i < 60; i++) {
    const piece = document.createElement('span');
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.background = colors[i % colors.length];
    piece.style.animationDelay = `${Math.random() * 0.4}s`;
    piece.style.setProperty('--x', `${(Math.random() - 0.5) * 160}px`);
    piece.style.setProperty('--r', `${(Math.random() - 0.5) * 1080}deg`);
    layer.append(piece);
  }
  document.body.append(layer);
  setTimeout(() => layer.remove(), 2600);
  showToast(message);
}

// Grammar notes on a front (article, "sth"/"sb", "+ adj", anything in brackets) are shown in grey.
const FRONT_NOTE = /^(?:an?|the)(?= )|\([^)]*\)|\+ adj\b|\bto do sth\b|\b(?:sb\/sth|sth\/sb|sb|sth)\b/g;
function setFront(el, text) {
  const nodes = [];
  let last = 0;
  for (const match of text.matchAll(FRONT_NOTE)) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    nodes.push(Object.assign(document.createElement('span'), { className: 'front-note', textContent: match[0] }));
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  el.replaceChildren(...nodes);
}

function render(card) {
  setFront(els.front, card.front);
  // Short fronts (a few characters) are shown big; longer words and phrases get smaller.
  els.front.classList.toggle('long', card.front.length > 4);
  setFront(els.frontBack, card.front);
  els.frontBack.classList.toggle('long', card.front.length > 4);
  els.back.textContent = card.back;
  els.pronunciation.textContent = card.pronunciation || '';
  // Only on the back: seeing the box before answering would bias the answer.
  els.backBox.textContent = boxName(progress.get(card.id).box);
  els.aidsHint.hidden = !hasSheet(card);
  renderHint(card);
  renderStack(card);
  renderAids(card);
}

// ------------------------------
// Hint: the card's example, shown on the front under the word, without its translation or
// pronunciation. It has no effect on how the card is answered.
// ------------------------------
function renderHint(card) {
  els.hintBtn.hidden = hinted || !card.example;
  els.hintExample.hidden = !hinted;
  els.hintExample.textContent = card.example || '';
}

function showHint(event) {
  event.stopPropagation();   // the hint is inside the card: tapping it must not flip the card
  event.preventDefault();
  if (swipe.dragged || !current?.example) return;
  hinted = true;
  renderHint(current);
}

els.hintBtn.addEventListener('click', showHint);

// ------------------------------
// Stacked layout (Chinese and English decks): the front and the back hold the very same elements, at the
// same place and size. The back only makes more of them visible: the word's pinyin and meaning
// under the word, and the example's pinyin and meaning under the example. On the front they are
// there but invisible, so they keep their room and nothing moves when the card is flipped.
// On the front, an "Exemple" button stands for the example until tapped. The back always shows
// the example, but its pinyin and translation stay hidden under a "Traduction" button.
// ------------------------------
// Decks using this layout, with the label of their example button.
const STACKED_DECKS = new Map([['hsk1', 'Exemple'], ['english-c1', 'Example']]);
const EXAMPLE_ICON = els.hintBtn.querySelector('svg').outerHTML;

function isStacked() {
  return STACKED_DECKS.has(activeDeck?.id);
}

function stackPart(className, text = '', visible = true) {
  const el = Object.assign(document.createElement('span'), { className, textContent: text });
  if (!visible) el.classList.add('veiled');
  return el;
}

function stackFace(card, back) {
  const word = stackPart('stack-word');
  setFront(word, card.front);
  word.classList.toggle('long', card.front.length > 4);
  const head = stackPart('stack-head');
  head.append(word, stackPart('stack-pinyin', card.pronunciation || '', back), stackPart('stack-meaning', card.back, back));
  if (!card.example) return [head];

  // The example always keeps its room (invisible until shown), so the content can be centered
  // on the card without moving when the example appears or the card is flipped. Each button
  // sits over the room of what it reveals, at its top, and disappears once tapped.
  const slot = stackPart('stack-example-slot');
  const example = stackPart('stack-example-group', '', back || hinted);
  example.append(stackPart('stack-example', card.example));
  const hasTranslation = Boolean(card.examplePronunciation || card.exampleTranslation);
  if (hasTranslation) {
    const translation = stackPart('stack-example-translation');
    translation.append(stackPart('stack-example-pinyin', card.examplePronunciation || '', back && translated),
      stackPart('stack-example-meaning', card.exampleTranslation || '', back && translated));
    if (back && !translated) translation.append(stackButton('Traduction', showStackedTranslation));
    example.append(translation);
  }
  slot.append(example);
  if (!back && !hinted) slot.append(stackButton(STACKED_DECKS.get(activeDeck.id), showStackedExample));
  return [head, slot];
}

// A span, not a button: the card itself is a button.
function stackButton(label, onTap) {
  const button = stackPart('hint-btn stack-btn');
  button.innerHTML = EXAMPLE_ICON;
  button.append(label);
  button.setAttribute('role', 'button');
  button.tabIndex = 0;
  button.addEventListener('click', onTap);
  button.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') onTap(event);
  });
  return button;
}

function renderStack(card) {
  const stacked = isStacked();
  els.card.classList.toggle('stacked', stacked);
  els.card.dataset.deck = activeDeck.id;   // lets the style differ per deck
  els.stackFront.replaceChildren(...(stacked ? stackFace(card, false) : []));
  els.stackBack.replaceChildren(...(stacked ? stackFace(card, true) : []));
}

function showStackedExample(event) {
  event.stopPropagation();   // inside the card: tapping it must not flip the card
  event.preventDefault();
  if (swipe.dragged || !current?.example) return;
  hinted = true;
  renderStack(current);
}

function showStackedTranslation(event) {
  event.stopPropagation();   // inside the card: tapping it must not flip the card
  event.preventDefault();
  if (swipe.dragged || !current) return;
  translated = true;
  renderStack(current);
}
els.hintBtn.addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') showHint(event);
});

// ------------------------------
// Comprehension aids: a sheet rising from the bottom when the back is swiped up.
// ------------------------------
const aids = {
  sheet: document.getElementById('aids'),
  backdrop: document.getElementById('aids-backdrop'),
  grab: document.getElementById('aids-grab'),
  close: document.getElementById('aids-close'),
  word: document.getElementById('aids-word'),
  pronunciation: document.getElementById('aids-pronunciation'),
  back: document.getElementById('aids-back'),
  exampleBlock: document.getElementById('aids-example-block'),
  example: document.getElementById('aids-example'),
  examplePronunciation: document.getElementById('aids-example-pronunciation'),
  translation: document.getElementById('aids-translation'),
  elementsBlock: document.getElementById('aids-elements-block'),
  elements: document.getElementById('aids-elements'),
  relatedBlock: document.getElementById('aids-related-block'),
  confusableBlock: document.getElementById('aids-confusable-block'),
  confusable: document.getElementById('aids-confusable'),
  related: document.getElementById('aids-related'),
  sameKeyBlock: document.getElementById('aids-same-key-block'),
  sameKey: document.getElementById('aids-same-key'),
  previous: document.getElementById('aids-previous'),
  shown: null,     // { card, withBack } on display
  history: [],     // cards left by opening a related word, to come back to
  startY: null,
  dy: 0,
};

// Chinese characters of a text, each once, in order.
function hanChars(text) {
  return [...new Set(text.match(/\p{Script=Han}/gu) || [])];
}

// Other cards of the active deck sharing a character with this card's front, grouped by
// character: [{ char, cards }], characters with no other card left out.
function relatedWords(card) {
  return hanChars(card.front).map(char => ({
    char,
    cards: cards.filter(other => other.id !== card.id && other.front.includes(char))
      .sort((a, b) => cardNumber(a) - cardNumber(b)),
  })).filter(group => group.cards.length);
}

// The key (Kangxi radical) of a character: { num, form } with the form as written in it (辶 for
// 这), or undefined. Built from radicals.js on first use.
let radicalMap = null;
function radicalOf(char) {
  if (!radicalMap) {
    radicalMap = new Map();
    for (const line of RADICAL_TABLE.split('\n')) {
      const [num, form, chars] = line.split(' ');
      for (const c of chars) radicalMap.set(c, { num: Number(num), form });
    }
  }
  return radicalMap.get(char);
}

// Other cards of the active deck with a character sharing a key with one of this card's
// characters, grouped by key: [{ form, name, cards }], in the order of the card's characters.
// A card counts only through a character that isn't in this card (这个 isn't listed for 这,
// 这边 is, through 边): words sharing a character are already under "Mots liés".
function sameKeyWords(card) {
  const own = hanChars(card.front);
  const groups = new Map();
  for (const char of own) {
    const radical = radicalOf(char);
    if (radical && !groups.has(radical.num)) groups.set(radical.num, { form: radical.form, name: RADICAL_NAMES[radical.num], cards: [] });
  }
  if (!groups.size) return [];
  for (const other of cards) {
    if (other.id === card.id || other.front === card.front) continue;
    const nums = new Set(hanChars(other.front).filter(c => !own.includes(c)).map(c => radicalOf(c)?.num));
    for (const [num, group] of groups) if (nums.has(num)) group.cards.push(other);
  }
  return [...groups.values()].filter(group => group.cards.length)
    .map(group => ({ ...group, cards: group.cards.sort((a, b) => cardNumber(a) - cardNumber(b)) }));
}

// Chinese cards only: the pinyin without tones ("mǎi" and "mài" both give "mai"), or ''.
// Japanese cards (kana in the pronunciation) and other languages are left out.
function toneless(card) {
  if (!/\p{Script=Han}/u.test(card.front) || !card.pronunciation
    || /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(card.pronunciation)) return '';
  return pinyinKey(card.pronunciation);
}

// Other cards of the active deck pronounced the same but for the tones (or exactly the
// same), in the deck's order: "Même écriture, autres tons" in the sheet, before the elements.
function confusableWords(card) {
  const key = toneless(card);
  if (!key) return [];
  return cards.filter(other => other.id !== card.id && other.front !== card.front && toneless(other) === key)
    .sort((a, b) => cardNumber(a) - cardNumber(b));
}

// True when the card's sheet has something to show: aids, words not to confuse, related words.
function hasSheet(card) {
  return hasAids(card) || confusableWords(card).length > 0 || relatedWords(card).length > 0
    || sameKeyWords(card).length > 0;
}

// A row showing a card's front and pinyin on the left, its back (and deck) on the right.
function cardRow(card, onClick, deckName = '') {
  const li = document.createElement('li');
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'search-result' });
  const word = Object.assign(document.createElement('span'), { className: 'search-word' });
  const front = Object.assign(document.createElement('span'), { className: 'search-front' });
  setFront(front, card.front);
  word.append(front);
  if (card.pronunciation) word.append(Object.assign(document.createElement('span'), { className: 'search-pronunciation', textContent: card.pronunciation }));
  const meaning = Object.assign(document.createElement('span'), { className: 'search-meaning' });
  meaning.append(Object.assign(document.createElement('span'), { className: 'search-back', textContent: card.back }));
  if (deckName) meaning.append(Object.assign(document.createElement('span'), { className: 'search-deck', textContent: deckName }));
  button.append(word, meaning);
  button.addEventListener('click', onClick);
  li.append(button);
  return li;
}

// withBack: also show the card's back (the card's own back face isn't on screen, as in the search).
// Starts a new sheet: the way back through related words is forgotten.
function renderAids(card, withBack = false) {
  aids.history = [];
  showInSheet(card, withBack);
}

// Opens a related word in the sheet, keeping the way back to the word it was opened from.
function openRelated(card) {
  aids.history.push(aids.shown);
  showInSheet(card, true);
}

function sheetBack() {
  const previous = aids.history.pop();
  if (previous) showInSheet(previous.card, previous.withBack);
}

function showInSheet(card, withBack) {
  aids.shown = { card, withBack };
  aids.sheet.querySelector('.sheet-body').scrollTop = 0;
  aids.previous.hidden = !aids.history.length;
  setFront(aids.word, card.front);
  aids.pronunciation.textContent = card.pronunciation || '';
  aids.back.textContent = card.back;
  aids.back.hidden = !withBack;
  aids.example.textContent = card.example || '';
  aids.examplePronunciation.textContent = card.examplePronunciation || '';
  aids.translation.textContent = card.exampleTranslation || '';
  aids.exampleBlock.hidden = !card.example && !card.exampleTranslation;
  // The example's pinyin and translation stay hidden until the example is tapped, so they
  // can't be read at a glance. With no example to tap, the translation is shown as is.
  const hideable = Boolean(card.example && (card.examplePronunciation || card.exampleTranslation));
  aids.example.classList.toggle('revealable', hideable);
  aids.example.setAttribute('role', hideable ? 'button' : 'none');
  aids.example.tabIndex = hideable ? 0 : -1;
  setExampleRevealed(!hideable);
  aids.elements.replaceChildren(...(card.elements || []).flatMap(({ item, explanation }) => [
    Object.assign(document.createElement('dt'), { textContent: item }),
    Object.assign(document.createElement('dd'), { textContent: explanation }),
  ]));
  aids.elementsBlock.hidden = !card.elements?.length;
  const groups = relatedWords(card);
  aids.related.replaceChildren(...groups.map(({ char, cards: words }) => {
    const group = Object.assign(document.createElement('div'), { className: 'sheet-related-group' });
    const list = Object.assign(document.createElement('ul'), { className: 'rows search-results' });
    list.append(...words.map(word => cardRow(word, () => openRelated(word))));
    group.append(Object.assign(document.createElement('h4'), { className: 'sheet-related-char', textContent: char }), list);
    return group;
  }));
  aids.relatedBlock.hidden = !groups.length;
  const keys = sameKeyWords(card);
  aids.sameKey.replaceChildren(...keys.map(({ form, name, cards: words }) => {
    const group = Object.assign(document.createElement('div'), { className: 'sheet-related-group' });
    const list = Object.assign(document.createElement('ul'), { className: 'rows search-results' });
    list.append(...words.map(word => cardRow(word, () => openRelated(word))));
    const heading = Object.assign(document.createElement('h4'), { className: 'sheet-related-char', textContent: form });
    heading.append(Object.assign(document.createElement('span'), { className: 'sheet-key-name', textContent: `clé : ${name}` }));
    group.append(heading, list);
    return group;
  }));
  aids.sameKeyBlock.hidden = !keys.length;
  const confusable = confusableWords(card);
  aids.confusable.replaceChildren(...confusable.map(word => cardRow(word, () => openRelated(word))));
  aids.confusableBlock.hidden = !confusable.length;
}

function aidsOpen() {
  return aids.sheet.classList.contains('open');
}

function openAids() {
  aids.sheet.querySelector('.sheet-body').scrollTop = 0;
  aids.backdrop.hidden = false;
  aids.sheet.style.transform = '';
  aids.sheet.classList.add('open');
  aids.sheet.setAttribute('aria-hidden', 'false');
}

function closeAids() {
  // Back to the word the sheet was opened on, for the next time it opens.
  if (aids.history.length) { const first = aids.history[0]; renderAids(first.card, first.withBack); }
  aids.sheet.style.transform = '';
  aids.sheet.classList.remove('open');
  aids.sheet.setAttribute('aria-hidden', 'true');
  aids.backdrop.hidden = true;
}

aids.close.addEventListener('click', closeAids);
aids.previous.addEventListener('click', sheetBack);

function setExampleRevealed(revealed) {
  aids.exampleBlock.classList.toggle('revealed', revealed);
  if (aids.example.classList.contains('revealable')) aids.example.setAttribute('aria-expanded', String(revealed));
  else aids.example.removeAttribute('aria-expanded');
}

function toggleExample() {
  if (!aids.example.classList.contains('revealable')) return;
  // Don't toggle when the user is selecting text to copy it.
  if (String(window.getSelection?.() || '')) return;
  setExampleRevealed(!aids.exampleBlock.classList.contains('revealed'));
}

aids.example.addEventListener('click', toggleExample);
aids.example.addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  toggleExample();
});
aids.backdrop.addEventListener('click', closeAids);
document.addEventListener('keydown', event => { if (event.key === 'Escape' && aidsOpen()) closeAids(); });

// Dragging the top of the sheet down closes it.
aids.grab.addEventListener('pointerdown', event => {
  if (event.target.closest('button')) return;   // the "Retour" button is not a drag
  aids.startY = event.clientY;
  aids.dy = 0;
  aids.grab.setPointerCapture(event.pointerId);
  aids.sheet.classList.add('dragging');
});
aids.grab.addEventListener('pointermove', event => {
  if (aids.startY === null) return;
  aids.dy = Math.max(0, event.clientY - aids.startY);
  aids.sheet.style.transform = `translateY(${aids.dy}px)`;
});
function endAidsDrag() {
  if (aids.startY === null) return;
  aids.startY = null;
  aids.sheet.classList.remove('dragging');
  if (aids.dy > SWIPE_THRESHOLD) closeAids();
  else aids.sheet.style.transform = '';
}
aids.grab.addEventListener('pointerup', endAidsDrag);
aids.grab.addEventListener('pointercancel', endAidsDrag);

// arrivedBox: the box the card just answered moved to, if it moved.
function showNext(arrivedBox) {
  if (mode === 'phrases') { showPhrase(); return; }
  current = drawCard();
  revealed = false;
  hinted = false;
  translated = false;
  renderChart(arrivedBox);
  renderScore();
  renderModeLabel();
  if (els.card.classList.contains('flipped')) {
    // Swap content once the card has turned back, so the answer never flashes on the front.
    els.card.classList.remove('flipped');
    setTimeout(() => render(current), 220);
  } else {
    render(current);
  }
}

// result: "known" moves the card up a box, "again" sends it back to box 1, "keep" leaves it.
function answer(result) {
  if (!current) return;
  if (practice) {
    // Only the virtual box changes: the real box, the score and the stats stay as they are.
    const before = practice.boxes.get(current.id) ?? 0;
    const undo = { card: current, result, entry: { ...progress.get(current.id) }, bestScore, hinted, translated, ghost: ghostOf(els.card), added: [], virtualBox: before };
    if (result === 'known') practice.boxes.set(current.id, before + 1);
    if (result === 'again') practice.boxes.set(current.id, 0);
    savePractice();
    showNext();
    lastAnswer = undo;
    undo.next = current;
    renderFrontHint();
    hideFailBanner();
    return;
  }
  const p = progress.get(current.id);
  const before = p.box;
  const undo = { card: current, result, entry: { ...p }, bestScore, hinted, translated, ghost: ghostOf(els.card) };
  if (result === 'known') { p.box++; p.fails = 0; }
  if (result === 'again') { p.box = 1; p.fails = (p.fails || 0) + 1; }
  // "Garder" is neither a success nor a failure: the streak of failures is left as is.
  const failed = result === 'again' ? current : null;
  if (evaluation) {
    undo.evaluated = current.id;
    evaluation.left.delete(current.id);
    saveEvaluation();
  }
  // An evaluation only goes through the cards already studied: no new card comes in during it.
  const added = evaluation ? [] : fillFirstBox();
  undo.added = added.map(e => e.id);
  persist([p, ...added]);
  showNext(p.box !== before ? p.box : undefined);
  lastAnswer = undo;
  undo.next = current;
  renderFrontHint();
  if (failed && p.fails >= FAIL_STREAK_ALERT) showFailBanner(failed, p.fails);
  else hideFailBanner();
}

// A card failed this many times in a row is pointed out with a banner, until the next
// answer or until it is closed.
const FAIL_STREAK_ALERT = 5;
const failBanner = document.getElementById('fail-banner');

function showFailBanner(card, fails) {
  document.getElementById('fail-banner-text').textContent =
    `Vous avez raté « ${card.front} » ${fails} fois d'affilée.`;
  failBanner.hidden = false;
}

// The front says how to undo the last answer, while it can be.
const UNDO_HINT = { known: '← Annuler', again: 'Annuler →', keep: '↑ Annuler' };

function renderFrontHint() {
  els.frontHint.textContent = lastAnswer ? `Touchez pour retourner · ${UNDO_HINT[lastAnswer.result]}` : 'Touchez pour retourner';
}

// The swipe that undoes an answer: the opposite of the one that gave it.
const UNDO_SWIPE = { known: 'again', again: 'known', keep: 'up' };

// Puts the card answered last back on screen, on its back, with the progress it had before
// (box, failure streak, cards added to box 1 because of it), so it can be answered again.
function undoAnswer() {
  const undo = lastAnswer;
  lastAnswer = null;
  comingNext = null;
  renderFrontHint();
  if (!undo || !progress.has(undo.card.id)) return;
  progress.set(undo.card.id, undo.entry);
  if (undo.evaluated && evaluation) {
    evaluation.left.add(undo.evaluated);
    saveEvaluation();
  }
  if (undo.virtualBox !== undefined && practice?.boxes.has(undo.card.id)) {
    practice.boxes.set(undo.card.id, undo.virtualBox);
    savePractice();
  }
  undo.added.forEach(id => progress.delete(id));
  persist([undo.entry]);
  if (db && undo.added.length) clearProgress(db, undo.added).catch(err => console.error('[DB] Annulation incomplète', err));
  bestScore = undo.bestScore;
  if (db) setMeta(db, `bestScore:${activeDeck.id}`, bestScore).catch(() => {});
  hideFailBanner();
  comingNext = undo.next;
  current = undo.card;
  revealed = true;
  hinted = undo.hinted;
  translated = undo.translated;
  // Shown straight on its back, without the flip animation: the answer was already seen.
  els.card.style.transition = 'none';
  els.card.classList.add('flipped');
  render(current);
  void els.card.offsetWidth;
  els.card.style.transition = '';
  renderChart();
  renderScore();
  renderModeLabel();
}

function hideFailBanner() {
  failBanner.hidden = true;
}

document.getElementById('fail-banner-close').addEventListener('click', hideFailBanner);

els.card.addEventListener('click', () => {
  if (swipe.dragged) return;   // the end of a swipe is not a tap
  els.card.classList.toggle('flipped');
  if (current) revealed = true;   // stays true once the answer has been seen
  if (lastAnswer) { lastAnswer = null; renderFrontHint(); }   // flipping the next card keeps the last answer
});

// Once the answer has been seen: swipe right for "Je savais", left for "À revoir",
// down to leave the card in its box, up on the back to open the card's comprehension aids.
const SWIPE_THRESHOLD = 80;
const swipe = { el: document.getElementById('swipe'), startX: null, startY: null, dx: 0, dy: 0, dragged: false };

// A mostly horizontal drag answers left or right; a mostly downward one keeps the card;
// a mostly upward one on the back opens the aids, when the card has some.
// Before the card is flipped, only the swipe opposite to the last answer does something: 'undo'.
function swipeResult(dx, dy) {
  if (!revealed) return lastAnswer && rawSwipe(dx, dy) === UNDO_SWIPE[lastAnswer.result] ? 'undo' : null;
  const raw = rawSwipe(dx, dy);
  if (raw === 'up') return current && hasSheet(current) && els.card.classList.contains('flipped') ? 'aids' : null;
  return raw;
}

function rawSwipe(dx, dy) {
  if (Math.abs(dx) >= Math.abs(dy)) return Math.abs(dx) > SWIPE_THRESHOLD ? (dx > 0 ? 'known' : 'again') : null;
  if (dy < -SWIPE_THRESHOLD) return 'up';
  return dy > SWIPE_THRESHOLD ? 'keep' : null;
}

// While undoing, the answered card comes back over the next one, from the side it left by,
// following the finger: a copy of the card as it was answered (on its back) is kept for that.
const GHOST_TRAVEL = 250;   // drag distance bringing the card all the way back
const ghost = Object.assign(document.createElement('div'), { className: 'swipe-ghost' });
ghost.setAttribute('aria-hidden', 'true');
ghost.hidden = true;
swipe.el.append(ghost);

function ghostOf(card) {
  const copy = card.cloneNode(true);
  copy.removeAttribute('id');
  copy.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
  copy.classList.add('flipped');
  copy.tabIndex = -1;
  return copy;
}

// Places the answered card: 0 where it left the screen, 1 back at the center.
function setGhost(t) {
  const way = lastAnswer.result;
  const left = 1 - t;
  ghost.style.transform = way === 'keep' ? `translateY(${left * window.innerHeight}px)`
    : `translateX(${(way === 'known' ? 1 : -1) * left * window.innerWidth}px) rotate(${(way === 'known' ? 20 : -20) * left}deg)`;
}

// How far the drag brings the answered card back, from 0 to 1 (only in the undo direction).
function ghostProgress(dx, dy) {
  const way = lastAnswer.result;
  const along = way === 'known' ? -dx : way === 'again' ? dx : -dy;
  const across = way === 'keep' ? Math.abs(dx) : Math.abs(dy);
  return along > across ? Math.min(1, along / GHOST_TRAVEL) : 0;
}

function dragGhost(dx, dy) {
  if (!lastAnswer) return;
  if (ghost.hidden) {
    ghost.replaceChildren(lastAnswer.ghost);
    ghost.classList.remove('animate');
    setGhost(0);
    ghost.hidden = false;
  }
  setGhost(ghostProgress(dx, dy));
  ghost.classList.toggle('swipe-undo', swipeResult(dx, dy) === 'undo');
}

// Lets go of the answered card: back to the center and undone, or off screen again.
function releaseGhost(undo) {
  if (ghost.hidden) return;
  ghost.classList.add('animate');
  setGhost(undo ? 1 : 0);
  setTimeout(() => {
    if (undo) undoAnswer();
    ghost.hidden = true;
    ghost.classList.remove('animate', 'swipe-undo');
    ghost.replaceChildren();
  }, 200);
}

function setSwipe(dx, dy) {
  const down = dy > Math.abs(dx);
  const up = -dy > Math.abs(dx);
  // An upward drag only nudges the card: it doesn't answer, it opens the aids.
  swipe.el.style.transform = !dx && !dy ? ''
    : down ? `translateY(${dy}px)` : up ? `translateY(${Math.max(dy / 4, -40)}px)` : `translateX(${dx}px) rotate(${dx / 20}deg)`;
  const result = swipeResult(dx, dy);
  swipe.el.classList.toggle('swipe-known', result === 'known');
  swipe.el.classList.toggle('swipe-again', result === 'again');
  swipe.el.classList.toggle('swipe-keep', result === 'keep');
}

swipe.el.addEventListener('pointerdown', event => {
  swipe.dragged = false;
  swipe.startX = event.clientX;
  swipe.startY = event.clientY;
  swipe.dx = swipe.dy = 0;
  swipe.el.classList.remove('animate');
});

swipe.el.addEventListener('pointermove', event => {
  if (swipe.startX === null) return;
  swipe.dx = event.clientX - swipe.startX;
  swipe.dy = event.clientY - swipe.startY;
  if (!swipe.dragged && Math.hypot(swipe.dx, swipe.dy) > 10) {
    swipe.dragged = true;
    swipe.el.setPointerCapture(event.pointerId);   // keep following the finger outside the card
  }
  // Before the card is flipped it stays put: only the last answered card can be dragged back.
  if (swipe.dragged) {
    if (revealed) setSwipe(swipe.dx, swipe.dy);
    else dragGhost(swipe.dx, swipe.dy);
  }
});

function endSwipe() {
  if (swipe.startX === null) return;
  const result = swipeResult(swipe.dx, swipe.dy);
  swipe.startX = null;
  // Before the answer is shown, a drag can only bring the last answered card back; it still isn't a tap.
  if (!revealed) {
    releaseGhost(result === 'undo');
    return;
  }
  swipe.el.classList.add('animate');
  if (!result) {
    setSwipe(0, 0);
  } else if (result === 'aids') {
    setSwipe(0, 0);
    openAids();
  } else {
    // Fly off screen, answer, then fade the next card in at the center.
    swipe.el.style.transform = result === 'keep' ? `translateY(${window.innerHeight}px)`
      : `translateX(${(result === 'known' ? 1 : -1) * window.innerWidth}px) rotate(${result === 'known' ? 20 : -20}deg)`;
    setTimeout(() => {
      swipe.el.classList.remove('animate');
      swipe.el.style.opacity = '0';
      setSwipe(0, 0);
      answer(result);
      setTimeout(() => {
        swipe.el.classList.add('animate');
        swipe.el.style.opacity = '';
      }, 240);
    }, 200);
  }
}

swipe.el.addEventListener('pointerup', endSwipe);
swipe.el.addEventListener('pointercancel', endSwipe);

// ------------------------------
// Phrases mode (Chinese decks): the front of a card shows an example sentence, each of its
// deck words being a mini-card. A tap turns a mini-card over (pinyin, meaning, box); once turned,
// it is answered by a swipe as in Normal mode (right: "Je savais", left: "À revoir", down:
// "Garder", up: its comprehension aids). Several words are reviewed with one sentence.
// The sentence is the example of the card Normal mode would draw (weighted by box, in the
// chosen boxes), so the words of the lower boxes still come up most.
// ------------------------------
const phraseEl = document.getElementById('phrase-card');
const MINI_SWIPE_THRESHOLD = 40;
// { card: the drawn word, tokens: [{ text, card? }], ids: Set of the words' card ids,
//   answers: Map card id -> { result, entry (progress before, or null), added }, translated }
let phrase = null;
let phraseNextAt = 0;   // when "Phrase suivante" last drew a sentence

// Only Chinese decks with example sentences have this mode.
function phrasesAvailable() {
  const language = activeDeck?.language || (cards.length ? guessLanguage(cards, activeDeck?.name || '') : null);
  return language === 'zh' && cards.some(c => c.example);
}

// The swipe card or the phrase card, depending on the mode (the box picker hides both).
function showReviewCard() {
  if (!picker.hidden) return;
  swipe.el.hidden = mode === 'phrases';
  phraseEl.hidden = mode !== 'phrases';
}

// Draws the card whose example is shown, as Normal mode would draw a card, among those with an example.
function drawPhraseCard() {
  const byId = new Map(cards.map(c => [c.id, c]));
  const hasExample = p => byId.get(p.id)?.example;
  checkSelection();
  let pool = [...progress.values()].filter(p => inSelection(p) && hasExample(p));
  if (!pool.length) pool = [...progress.values()].filter(hasExample);
  if (!pool.length) pool = cards.filter(c => c.example).map(c => ({ id: c.id, box: 1 }));
  if (pool.length > 1 && phrase) pool = pool.filter(p => p.id !== phrase.card.id);
  if (!pool.length) return null;
  let r = Math.random() * pool.reduce((sum, p) => sum + weight(p), 0);
  const picked = pool.find(p => (r -= weight(p)) < 0) || pool[pool.length - 1];
  return byId.get(picked.id);
}

// Cuts a text into the deck's words, longest first from the left; the rest stays plain text.
function segmentWords(text, byFront, longest) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    let card = null;
    for (let len = Math.min(longest, text.length - i); len > 0 && !card; len--) {
      card = byFront.get(text.slice(i, i + len)) || null;
      if (card) { tokens.push({ text: card.front, card }); i += len; }
    }
    if (card) continue;
    const last = tokens[tokens.length - 1];
    if (last && !last.card) last.text += text[i];
    else tokens.push({ text: text[i] });
    i++;
  }
  return tokens;
}

// The drawn word is always one of the mini-cards, even when a longer word could overlap it.
function sentenceTokens(card) {
  const byFront = new Map();
  cards.forEach(c => { if (/\p{Script=Han}/u.test(c.front) && !byFront.has(c.front)) byFront.set(c.front, c); });
  const longest = Math.max(1, ...[...byFront.keys()].map(f => f.length));
  const text = card.example;
  const at = text.indexOf(card.front);
  if (at < 0) return segmentWords(text, byFront, longest);
  return [...segmentWords(text.slice(0, at), byFront, longest), { text: card.front, card },
    ...segmentWords(text.slice(at + card.front.length), byFront, longest)];
}

// Pinyin syllables, to give the words missing from the deck their pinyin from the example's.
const PINYIN_SYLLABLE = /^(?:zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])?(?:iang|iong|uang|ueng|ang|eng|ing|ong|uai|uan|ian|iao|van|ai|ei|ao|ou|an|en|er|in|un|vn|ia|ie|iu|ua|uo|ui|ue|ve|a|o|e|i|u|v)(r?)$/;
const TONE_MARK = /[\u0300-\u036f]/g;

// Splits one pinyin word ("xǐhuan", "nǚ'ér") into syllables, each with at most one tone mark.
function pinyinSyllables(word) {
  // Letters with their marks (tone, diaeresis) kept on them.
  const letters = [];
  for (const ch of word.normalize('NFD')) {
    if (/[\u0300-\u036f]/.test(ch) && letters.length) letters[letters.length - 1] += ch;
    else letters.push(ch);
  }
  const plain = s => s.replace(TONE_MARK, '').toLowerCase().replace(/ü/g, 'v');
  // An erhua "r" (nǎr) is only tried when the word can't be split otherwise (shēngrì).
  const split = (start, erhua) => {
    if (start === letters.length) return [];
    for (let end = Math.min(letters.length, start + 6); end > start; end--) {
      const syllable = letters.slice(start, end).join('');
      if ((syllable.match(/[\u0300\u0301\u030c\u0304]/g) || []).length > 1) continue;
      const match = plain(syllable).match(PINYIN_SYLLABLE);
      if (!match || (match[1] && !erhua)) continue;
      const rest = split(end, erhua);
      if (rest) return [syllable.normalize('NFC'), ...rest];
    }
    return null;
  };
  return split(0, false) || split(0, true);
}

// The syllables of an example's pinyin, in order, or null when it can't be split.
function sentenceSyllables(pinyin) {
  const words = (pinyin || '').split(/[^\p{L}\p{M}]+/u).filter(Boolean);
  const out = [];
  for (const word of words) {
    const syllables = pinyinSyllables(word);
    if (!syllables) return null;
    out.push(...syllables);
  }
  return out;
}

// Characters of the sentence missing from the deck become mini-cards too, for information only
// (they aren't answered): their pinyin is read from the example's, matched syllable by syllable,
// and a deck word holding their first character is given as a hint.
function markExtraWords(tokens, card) {
  const result = [];
  tokens.forEach(token => {
    if (token.card) { result.push(token); return; }
    for (const part of token.text.match(/\p{Script=Han}+|[^\p{Script=Han}]+/gu) || []) {
      result.push(/\p{Script=Han}/u.test(part) ? { text: part, extra: true } : { text: part });
    }
  });
  const syllables = sentenceSyllables(card.examplePronunciation);
  const counts = result.map(t => t.card ? (sentenceSyllables(t.card.pronunciation)?.length ?? t.text.length) : t.extra ? t.text.length : 0);
  const aligned = syllables && syllables.length === counts.reduce((a, b) => a + b, 0);
  let at = 0;
  result.forEach((token, i) => {
    if (token.extra) {
      if (aligned) token.pinyin = syllables.slice(at, at + counts[i]).join('').toLowerCase();
      // The shortest deck word holding the word, else its first character (没 → 没有).
      // Words starting with it come first (没 → 没有 rather than 这儿 for 儿).
      const holding = part => cards.filter(c => c.front.includes(part))
        .sort((x, y) => y.front.startsWith(part) - x.front.startsWith(part) || x.front.length - y.front.length)[0];
      const other = holding(token.text) || holding(token.text[0]);
      token.hint = other ? `cf. ${other.front} : ${other.back}` : 'hors du deck';
    }
    at += counts[i];
  });
  return result;
}

// A word missing from the deck: it turns over, but isn't answered.
function extraCard(token, index, appear) {
  const key = `extra:${index}`;
  const flipped = phrase.flipped.has(key);
  const el = Object.assign(document.createElement('button'), { type: 'button', className: 'mini-card extra' });
  el.classList.toggle('flipped', flipped);
  if (appear) el.classList.add('appear');
  el.append(
    Object.assign(document.createElement('span'), { className: 'mini-pinyin', textContent: token.pinyin || ' ' }),
    Object.assign(document.createElement('span'), { className: 'mini-word', textContent: token.text }),
    Object.assign(document.createElement('span'), { className: 'mini-meaning', textContent: token.hint }),
    Object.assign(document.createElement('span'), { className: 'mini-box', textContent: 'Hors deck' }));
  el.setAttribute('aria-label', flipped ? `${token.text}, ${token.pinyin || ''}, ${token.hint}` : `${token.text} : toucher pour retourner`);
  el.addEventListener('click', () => {
    if (phrase.flipped.has(key)) return;
    phrase.flipped.add(key);
    el.classList.add('flipped', 'flipping');
  });
  return el;
}

function showPhrase() {
  lastAnswer = null;
  comingNext = null;
  hideFailBanner();
  const card = drawPhraseCard();
  current = card;
  revealed = false;
  if (!card) {
    phrase = null;
    phraseEl.replaceChildren(Object.assign(document.createElement('p'), { className: 'phrase-empty', textContent: 'Aucune phrase d’exemple dans ce deck.' }));
  } else {
    const tokens = markExtraWords(sentenceTokens(card), card);
    phrase = { card, tokens, ids: new Set(tokens.filter(t => t.card).map(t => t.card.id)), answers: new Map(), flipped: new Set(), translated: false };
    renderPhrase(true);
  }
  renderChart();
  renderScore();
  renderModeLabel();
  renderAids(card || cards[0]);
}

const MINI_ARROW = { known: '↑', again: '↓', keep: '=' };

function miniCard(token, appear) {
  const { card } = token;
  const answered = phrase.answers.get(card.id);
  const flipped = phrase.flipped.has(card.id);
  const el = Object.assign(document.createElement('button'), { type: 'button', className: 'mini-card' });
  el.dataset.id = card.id;
  el.classList.toggle('target', card === phrase.card);
  el.classList.toggle('flipped', flipped);
  if (answered) el.classList.add(`answered-${answered.result}`);
  if (appear) el.classList.add('appear');
  const p = progress.get(card.id);
  const box = answered ? `${MINI_ARROW[answered.result]} ${boxName(p.box)}` : p ? boxName(p.box) : 'Nouveau';
  el.append(
    Object.assign(document.createElement('span'), { className: 'mini-pinyin', textContent: card.pronunciation || ' ' }),
    Object.assign(document.createElement('span'), { className: 'mini-word', textContent: card.front }),
    Object.assign(document.createElement('span'), { className: 'mini-meaning', textContent: card.back }),
    Object.assign(document.createElement('span'), { className: 'mini-box', textContent: box }));
  el.setAttribute('aria-label', flipped ? `${card.front}, ${card.pronunciation || ''}, ${card.back}, ${box}` : `${card.front} : toucher pour retourner`);
  attachMiniSwipe(el, card);
  return el;
}

// appear: a new sentence, its words fade in one after the other.
function renderPhrase(appear = false) {
  if (!phrase) return;
  const sentence = Object.assign(document.createElement('div'), { className: 'phrase-sentence', lang: 'zh' });
  // Punctuation stays with the word before it, so it never starts a line on its own.
  let group = null;
  phrase.tokens.forEach((token, index) => {
    const el = token.card ? miniCard(token, appear) : token.extra ? extraCard(token, index, appear)
      : Object.assign(document.createElement('span'), { className: 'phrase-text', textContent: token.text });
    if (!token.card && !token.extra && group) { group.append(el); return; }
    group = Object.assign(document.createElement('span'), { className: 'phrase-group' });
    group.append(el);
    sentence.append(group);
  });
  const { card } = phrase;
  const translation = Object.assign(document.createElement('div'), { className: 'phrase-translation' });
  if (phrase.translated) {
    translation.append(Object.assign(document.createElement('span'), { className: 'phrase-pinyin', textContent: card.examplePronunciation || '' }),
      Object.assign(document.createElement('span'), { className: 'phrase-meaning', textContent: card.exampleTranslation || '' }));
  } else if (card.examplePronunciation || card.exampleTranslation) {
    const button = Object.assign(document.createElement('button'), { type: 'button', className: 'hint-btn phrase-btn' });
    button.innerHTML = EXAMPLE_ICON;
    button.append('Traduction');
    button.addEventListener('click', () => { phrase.translated = true; renderPhrase(); });
    translation.append(button);
  }
  const words = phrase.ids.size;
  const done = phrase.answers.size;
  const next = Object.assign(document.createElement('button'), { type: 'button', className: 'phrase-next', textContent: 'Phrase suivante →' });
  next.classList.toggle('ready', done >= words);
  // Taken on the finger's release rather than on the click, which Safari on iPhone can drop
  // after a swipe; the click that follows (on the new sentence's button) is then ignored.
  const goNext = () => {
    if (Date.now() - phraseNextAt < 600) return;
    phraseNextAt = Date.now();
    showNext();
  };
  next.addEventListener('pointerup', event => { if (event.pointerType !== 'mouse') goNext(); });
  next.addEventListener('click', goNext);
  const status = Object.assign(document.createElement('span'), { className: 'phrase-count', textContent: `${done}/${words} mot${words > 1 ? 's' : ''} classé${done > 1 ? 's' : ''}` });
  const hint = Object.assign(document.createElement('span'), { className: 'hint phrase-hint',
    textContent: phrase.flipped.size ? '← À revoir · ↓ Garder · Je savais →' : 'Touchez un mot pour le retourner' });
  const row = Object.assign(document.createElement('div'), { className: 'phrase-row' });
  row.append(status, next);
  phraseEl.replaceChildren(sentence, translation, row, hint);
  fitPhrase(sentence);
}

// Shrinks a long sentence until the whole card fits on screen.
function fitPhrase(sentence) {
  let fit = 1;
  sentence.style.setProperty('--fit', fit);
  while (phraseEl.scrollHeight > phraseEl.clientHeight + 1 && fit > 0.45) {
    fit -= 0.05;
    sentence.style.setProperty('--fit', fit.toFixed(2));
  }
}

// Answers a word as in Normal mode. A word answered again in this sentence gets its earlier
// answer undone first, so only the last one counts.
function answerWord(card, result) {
  const earlier = phrase.answers.get(card.id);
  if (earlier) undoWord(card.id, earlier);
  let p = progress.get(card.id);
  const entry = p ? { ...p } : null;
  // A word never seen before comes into the boxes through box 1, as a new card would.
  if (!p) { p = { id: card.id, box: 1 }; progress.set(card.id, p); }
  const before = entry ? entry.box : 0;
  if (result === 'known') { p.box++; p.fails = 0; }
  if (result === 'again') { p.box = 1; p.fails = (p.fails || 0) + 1; }
  const added = fillFirstBox();
  phrase.answers.set(card.id, { result, entry, added: added.map(e => e.id) });
  persist([p, ...added]);
  renderChart(p.box !== before ? p.box : undefined);
  renderScore();
  if (result === 'again' && p.fails >= FAIL_STREAK_ALERT) showFailBanner(card, p.fails);
  else hideFailBanner();
  renderPhrase();
}

function undoWord(id, { entry, added }) {
  phrase.answers.delete(id);
  if (entry) { progress.set(id, entry); persist([entry]); }
  else { progress.delete(id); if (db) clearProgress(db, [id]).catch(() => {}); }
  // Cards put in box 1 by that answer go back out, unless answered since in this sentence.
  const out = added.filter(a => !phrase.answers.has(a) && a !== id);
  out.forEach(a => progress.delete(a));
  if (db && out.length) clearProgress(db, out).catch(err => console.error('[DB] Annulation incomplète', err));
}

function miniResult(dx, dy) {
  if (Math.abs(dx) >= Math.abs(dy)) return Math.abs(dx) > MINI_SWIPE_THRESHOLD ? (dx > 0 ? 'known' : 'again') : null;
  if (dy < -MINI_SWIPE_THRESHOLD) return 'aids';
  return dy > MINI_SWIPE_THRESHOLD ? 'keep' : null;
}

// A tap turns the mini-card over; once turned over, it is answered by a swipe.
function attachMiniSwipe(el, card) {
  const drag = { x: null, y: null, dx: 0, dy: 0, dragged: false };
  const setDrag = (dx, dy) => {
    const result = miniResult(dx, dy);
    el.style.transform = !dx && !dy ? '' : result === 'aids' ? `translateY(${Math.max(dy / 4, -12)}px)` : `translate(${dx}px, ${Math.max(0, dy)}px) rotate(${dx / 8}deg)`;
    ['known', 'again', 'keep'].forEach(r => el.classList.toggle(`swipe-${r}`, result === r));
  };
  el.addEventListener('pointerdown', event => {
    drag.x = event.clientX; drag.y = event.clientY; drag.dx = drag.dy = 0; drag.dragged = false;
    el.classList.remove('animate');
  });
  el.addEventListener('pointermove', event => {
    if (drag.x === null) return;
    drag.dx = event.clientX - drag.x;
    drag.dy = event.clientY - drag.y;
    if (!drag.dragged && Math.hypot(drag.dx, drag.dy) > 8) {
      drag.dragged = true;
      el.setPointerCapture(event.pointerId);
    }
    if (drag.dragged && phrase.flipped.has(card.id)) setDrag(drag.dx, drag.dy);
  });
  const end = event => {
    if (drag.x === null) return;
    drag.x = null;
    // Safari on iPhone can keep the finger captured by a mini-card removed from the page
    // (each answer redraws the sentence), and then swallows the next tap: let it go first.
    if (el.hasPointerCapture?.(event.pointerId)) el.releasePointerCapture(event.pointerId);
    if (!drag.dragged) return;
    const result = phrase.flipped.has(card.id) ? miniResult(drag.dx, drag.dy) : null;
    el.classList.add('animate');
    if (!result || result === 'aids') {
      setDrag(0, 0);
      if (result === 'aids') { renderAids(card, true); openAids(); }
      return;
    }
    el.style.transform = result === 'keep' ? 'translateY(50px)' : `translateX(${result === 'known' ? 90 : -90}px) rotate(${result === 'known' ? 12 : -12}deg)`;
    el.style.opacity = '0';
    setTimeout(() => answerWord(card, result), 160);
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('click', () => {
    if (drag.dragged || phrase.flipped.has(card.id)) return;   // the end of a swipe is not a tap
    phrase.flipped.add(card.id);
    revealed = true;
    el.classList.add('flipped', 'flipping');
    el.setAttribute('aria-label', `${card.front}, ${card.pronunciation || ''}, ${card.back}`);
    phraseEl.querySelector('.phrase-hint').textContent = '← À revoir · ↓ Garder · Je savais →';
  });
}

// ------------------------------
// Review mode button, between the deck name and the score.
// ------------------------------
// The button names the mode; during an evaluation it also counts the cards evaluated so far.
function renderModeLabel() {
  const { label, short } = MODES[mode];
  const count = evaluation ? ` ${evaluation.total - evaluation.left.size}/${evaluation.total}` : '';
  els.modeBtn.textContent = (short || label) + count;
  els.modeBtn.setAttribute('aria-label', `Mode de révision : ${label}${count}`);
}

function renderMode() {
  renderModeLabel();
  els.modeBtn.classList.toggle('limited', mode !== 'normal');
  renderChart();
  els.modeMenu.replaceChildren(...Object.entries(MODES).filter(([name]) => name !== 'phrases' || phrasesAvailable()).map(([name, { label }]) => {
    const li = document.createElement('li');
    li.setAttribute('role', 'none');
    const option = Object.assign(document.createElement('button'), { type: 'button', className: 'mode-option', textContent: label });
    option.setAttribute('role', 'menuitemradio');
    option.setAttribute('aria-checked', String(name === mode));
    option.addEventListener('click', () => {
      toggleModeMenu(false);
      setMode(name);
      if (name === 'normal' && current) showToast('Normal : les réponses font monter ou redescendre les cartes de boîte');
      if (name === 'evaluation' && current) showToast(`Évaluation : chacune des ${evaluation.total} cartes passera une fois`);
      if (name === 'training' && current) showToast('Entraînement : les réponses ne sont pas comptées');
      if (name === 'phrases' && current) showToast('Phrases : touchez un mot pour le retourner, puis faites-le glisser', 3500);
    });
    li.append(option);
    return li;
  }));
}

function setMode(next) {
  const changed = next !== mode;
  const left = mode;
  mode = next;
  try { localStorage.setItem('mode', mode); } catch {}
  // Leaving a mode wipes its virtual boxes or its evaluation.
  if (changed) { practice = null; savePractice(); evaluation = null; saveEvaluation(); }
  if (current) { ensurePractice(); ensureEvaluation(); }
  renderMode();
  if (!changed || !current) return;
  // An answer given in the other mode can't be undone from this one.
  lastAnswer = null;
  comingNext = null;
  renderFrontHint();
  hideFailBanner();
  // An evaluation starts on a card of its own, a training on one of its cards.
  showReviewCard();
  if (next === 'phrases' || left === 'phrases' || evaluation || (practice && !practice.boxes.has(current.id))) showNext();
}

function toggleModeMenu(show) {
  els.modeMenu.hidden = !show;
  els.modeBtn.setAttribute('aria-expanded', String(show));
}

els.modeBtn.addEventListener('click', () => toggleModeMenu(els.modeMenu.hidden));
// The "Boîtes" button opens the selector card, or closes it without changing anything.
els.boxesBtn.addEventListener('click', () => { if (picker.hidden) showPicker(); else hidePicker(); });
document.addEventListener('click', event => {
  if (!els.modeMenu.hidden && !els.modePicker.contains(event.target)) toggleModeMenu(false);
});
document.addEventListener('keydown', event => { if (event.key === 'Escape') toggleModeMenu(false); });
renderMode();

// Makes a deck the one being practised, with its own progress.
async function loadDeck(deck) {
  activeDeck = deck;
  cards = db ? await getCards(db, deck.id) : await fetchDeck(deck);
  const ids = new Set(cards.map(c => c.id));
  progress = new Map();
  if (db) (await getProgress(db)).forEach(p => { if (ids.has(p.id)) progress.set(p.id, p); });
  document.getElementById('page-flashcards').dataset.title = deck.name;
  if (!document.getElementById('page-flashcards').hidden) menu.title.textContent = deck.name;
  if (!cards.length) throw new Error('Aucun mot trouvé');
  current = null;
  lastAnswer = null;
  comingNext = null;
  renderFrontHint();
  persist(fillFirstBox());
  // Start from the best score already reached on this deck, so only new tens are celebrated.
  bestScore = Math.max(masteryScore(), (db && await getMeta(db, `bestScore:${deck.id}`)) || 0);
  delete els.counter.dataset.score;
  els.card.disabled = false;
  if (!picker.hidden) hidePicker();
  // The Phrases mode needs a Chinese deck with example sentences.
  if (mode === 'phrases' && !phrasesAvailable()) {
    mode = 'normal';
    try { localStorage.setItem('mode', mode); } catch {}
  }
  renderMode();
  showReviewCard();
  loadSelectedBoxes();
  renderBoxesLabel();
  checkSelection();
  ensurePractice();
  ensureEvaluation();
  showNext();
}

async function start() {
  try {
    let deck = DEFAULT_DECK;
    try {
      db = await openDb();
      for (const builtin of BUILTIN_DECKS) await importBuiltinDeck(db, builtin);
      decks = [...BUILTIN_DECKS, ...await getDecks(db)];
      const activeId = await getMeta(db, 'activeDeck');
      deck = decks.find(d => d.id === activeId) || DEFAULT_DECK;
      // Ask Safari not to evict our data when the phone runs low on space.
      navigator.storage?.persist?.().catch(() => {});
    } catch (err) {
      // Safari can refuse IndexedDB (private browsing, blocked cookies…): read the CSV directly instead.
      console.warn('[DB] IndexedDB indisponible, lecture directe du CSV', err);
      db = null;
      showToast('⚠︎ Progression non sauvegardée sur cet appareil', 4000);
    }
    await loadDeck(deck);
  } catch (err) {
    els.front.textContent = '⚠︎';
    els.counter.textContent = err.message;
    console.error(err);
  }
}

// ------------------------------
// Menu and pages
// ------------------------------
const menu = {
  panel: document.getElementById('menu'),
  backdrop: document.getElementById('menu-backdrop'),
  open: document.getElementById('menu-btn'),
  close: document.getElementById('menu-close'),
  items: document.querySelectorAll('.menu-item'),
  title: document.getElementById('page-title'),
  version: document.getElementById('sw-version'),
};

function toggleMenu(show) {
  menu.panel.hidden = menu.backdrop.hidden = !show;
  menu.open.setAttribute('aria-expanded', String(show));
}

// Fills a list with "label … n cartes" rows, like the Progression and Decks pages.
function renderRows(list, rows) {
  list.replaceChildren(...rows.map(([label, n]) => {
    const li = document.createElement('li');
    li.append(Object.assign(document.createElement('span'), { textContent: label }),
      Object.assign(document.createElement('span'), { textContent: `${n} carte${n > 1 ? 's' : ''}` }));
    return li;
  }));
}

function renderBoxCounts() {
  const counts = {};
  progress.forEach(p => { counts[p.box] = (counts[p.box] || 0) + 1; });
  const rows = [];
  // Boxes 0 to 4 are always listed, higher ones once a card reaches them.
  const lastBox = Math.max(5, ...[...progress.values()].map(p => p.box));
  for (let box = 1; box <= lastBox; box++) rows.push([boxName(box), counts[box] || 0]);
  rows.push(['Pas encore vues', cards.length - progress.size]);
  document.getElementById('boxes-deck').textContent = `Deck : ${activeDeck.name}`;
  renderRows(document.getElementById('box-counts'), rows);
}

// One row per deck: tap it to practise it; imported decks also get a delete button. Under it,
// buttons to add a card by hand, list its cards (to edit, delete or export them).
async function renderDecks() {
  const list = document.getElementById('deck-list');
  const counts = await Promise.all(decks.map(d => (d === activeDeck ? cards.length
    : db ? countCards(db, d.id) : fetchDeck(d).then(c => c.length))));
  list.replaceChildren(...decks.map((deck, i) => {
    const li = document.createElement('li');
    li.classList.toggle('active', deck === activeDeck);
    const select = Object.assign(document.createElement('button'), { type: 'button', className: 'deck-select' });
    select.append(Object.assign(document.createElement('span'), { textContent: deck === activeDeck ? `✓ ${deck.name}` : deck.name }),
      Object.assign(document.createElement('span'), { textContent: `${counts[i]} carte${counts[i] > 1 ? 's' : ''}` }));
    select.addEventListener('click', () => chooseDeck(deck));
    li.append(select);
    if (!BUILTIN_DECKS.includes(deck)) {
      const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'icon-btn deck-delete', textContent: '✕' });
      remove.setAttribute('aria-label', `Supprimer ${deck.name}`);
      remove.addEventListener('click', () => removeDeck(deck));
      li.append(remove);
    }
    const actions = Object.assign(document.createElement('div'), { className: 'deck-actions' });
    const add = Object.assign(document.createElement('button'), { type: 'button', className: 'deck-add', textContent: '+ Ajouter une carte' });
    add.addEventListener('click', () => openCardForm({ deck, returnTo: 'decks' }));
    const list = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Cartes' });
    list.addEventListener('click', () => openDeckCards(deck));
    const exportBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Exporter' });
    exportBtn.addEventListener('click', () => exportDeck(deck));
    actions.append(add, list, exportBtn);
    li.append(actions);
    return li;
  }));
}

async function chooseDeck(deck) {
  if (deck !== activeDeck && db && !await countCards(db, deck.id)) {
    showToast('Ce deck est vide : ajoutez-lui une carte d\'abord');
    return;
  }
  if (deck !== activeDeck) {
    await loadDeck(deck);
    if (db) await setMeta(db, 'activeDeck', deck.id);
  }
  renderDecks();
}

async function removeDeck(deck) {
  if (!confirm(`Supprimer le deck « ${deck.name} » et sa progression ?`)) return;
  await deleteDeck(db, deck.id);
  decks = decks.filter(d => d !== deck);
  if (deck === activeDeck) {
    await loadDeck(DEFAULT_DECK);
    await setMeta(db, 'activeDeck', DEFAULT_DECK.id);
  }
  renderDecks();
  showToast('✅ Deck supprimé');
}

// Everything an AI assistant needs to write a deck the import accepts, copied by the
// "Copier les instructions pour une IA" button. Keep it in line with cardsFromCsv (db.js).
const AI_DECK_PROMPT = `Crée un deck de flashcards pour mon application de révision (système de Leitner, sens en français). Livre le résultat sous forme d'un fichier CSV que je pourrai importer.

Ma demande : [langue, niveau ou thème, nombre de mots]

FORMAT DU FICHIER
- CSV encodé en UTF-8, séparateur virgule, une carte par ligne.
- Toute cellule contenant une virgule, un guillemet ou un retour à la ligne doit être entre guillemets doubles ; un guillemet à l'intérieur s'écrit "".
- Une cellule peut tenir sur plusieurs lignes si elle est entre guillemets (indispensable pour la colonne Éléments).
- Commence par cette ligne d'en-tête, exactement :
Recto,Verso,Prononciation,Exemple,Pinyin de l'exemple,Traduction,Éléments
- L'en-tête doit commencer par « Recto,Verso », sinon il est importé comme une carte. Les autres colonnes sont reconnues par leur nom : on peut en omettre une (colonne absente de l'en-tête) ou laisser la cellule vide.
- Une ligne sans recto ou sans verso est ignorée. Pas de ligne vide ni de commentaire.

COLONNES
1. Recto : le mot ou l'expression à apprendre, tel qu'il est demandé au recto.
2. Verso : son sens en français, court (plusieurs sens séparés par des virgules, précision éventuelle entre parenthèses).
3. Prononciation : affichée en couleur au verso.
4. Exemple : une phrase courte et naturelle utilisant le mot, dans la langue apprise. Elle sert aussi d'indice au recto : elle ne doit pas contenir la traduction.
5. Pinyin de l'exemple : la prononciation de la phrase d'exemple (pinyin pour le chinois, kana pour le japonais), vide pour les langues à alphabet latin.
6. Traduction : la traduction française de la phrase d'exemple.
7. Éléments : les éléments remarquables du mot, un par ligne, au format « élément : explication » (coupé au premier deux-points). Facultatif.

SELON LA LANGUE
- Chinois : Recto = caractères seuls, sans pinyin (ex. 我们). Prononciation = pinyin avec les accents de ton (ex. wǒmen). Pinyin de l'exemple = pinyin de la phrase avec accents et ponctuation (ex. Wǒmen shì péngyou.). Éléments = un caractère ou composant par ligne : sa clé (radical) et sa partie phonétique, avec leur sens (ex. 们 : marque du pluriel ; 亻 (homme) + 门 (porte, phonétique mén)). Le pinyin doit être exact et toujours accentué (pas de chiffres ni de ton oublié) : l'application liste sur la fiche de chaque mot les autres mots du deck qui ont le même pinyin aux tons près (ex. 买 mǎi / 卖 mài), relie automatiquement les mots qui partagent un caractère, et la recherche accepte le pinyin avec ou sans tons.
- Japonais : Recto = le mot tel qu'il s'écrit (kanji ou kana). Prononciation = kana puis rōmaji entre parenthèses (ex. わたし (watashi)) ; le rōmaji est indispensable à la recherche. Pinyin de l'exemple = la phrase en kana, mots séparés par des espaces (ex. わたしは がくせいです。). Éléments = pour chaque kanji : sens et lectures (ex. 私 : privé, personnel ; aussi « je » (シ / わたくし)).
- Autres langues (anglais, espagnol…) : Prononciation = API entre barres obliques (ex. /ˈmɪtɪɡeɪt/). Pinyin de l'exemple et Éléments en général vides. Au recto, les articles (a, an, the), « sth », « sb », « + adj » et le texte entre parenthèses s'affichent en gris : on peut les utiliser pour indiquer la construction (ex. to undermine sth/sb).

EXEMPLES DE LIGNES
Recto,Verso,Prononciation,Exemple,Pinyin de l'exemple,Traduction,Éléments
我们,nous,wǒmen,我们是朋友。,Wǒmen shì péngyou.,Nous sommes amis.,"我 : je, moi ; 手 (main) + 戈 (hallebarde)
们 : marque du pluriel ; 亻 (homme) + 门 (porte, phonétique mén)"
私,"je, moi",わたし (watashi),私は学生です。,わたしは がくせいです。,Je suis étudiant.,"私 : privé, personnel ; aussi « je » (シ / わたくし)"
to undermine sth/sb,"saper, affaiblir",/ˌʌndəˈmaɪn/,Constant criticism can undermine a child's confidence.,,Les critiques constantes peuvent saper la confiance d'un enfant.,

CONSIGNES
- Pas de doublon de recto ; classe les mots du plus courant au moins courant.
- Vérifie que chaque ligne a bien 7 cellules et que les guillemets sont équilibrés.
- Donne le fichier CSV complet, sans texte avant ou après dans le fichier.`;

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Older Safari or no permission: copy through a hidden text field.
    const area = Object.assign(document.createElement('textarea'), { value: text });
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    area.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    area.remove();
    if (!ok) throw new Error('copy refused');
  }
}

document.getElementById('copy-ai-prompt').addEventListener('click', async () => {
  try {
    await copyText(AI_DECK_PROMPT);
    showToast('✅ Instructions copiées');
  } catch (err) {
    console.error('[COPY] Erreur', err);
    showToast('⚠︎ Copie impossible');
  }
});

const deckFile = document.getElementById('deck-file');

document.getElementById('import-deck').addEventListener('click', () => {
  if (!db) { showToast('⚠︎ Import impossible : stockage indisponible'); return; }
  deckFile.click();
});

deckFile.addEventListener('change', async () => {
  const file = deckFile.files[0];
  deckFile.value = '';   // so picking the same file again still fires "change"
  if (!file) return;
  try {
    const id = `deck-${Date.now()}`;
    const deckCards = cardsFromCsv(await file.text(), id);
    if (!deckCards.length) { showToast('⚠︎ Aucune carte trouvée dans ce fichier'); return; }
    const name = prompt('Nom du deck', file.name.replace(/\.[^.]+$/, ''))?.trim();
    if (!name) return;
    const deck = { id, name, language: guessLanguage(deckCards, name) };
    await saveDeck(db, deck, deckCards);
    decks.push(deck);
    renderDecks();
    showToast(`✅ ${deckCards.length} cartes importées`);
  } catch (err) {
    console.error('[IMPORT] Erreur', err);
    showToast('⚠︎ Import impossible');
  }
});

// ------------------------------
// Cards added by hand, from the Decks page: a form whose labels and examples follow the
// deck's language, the list of a deck's cards (to edit or delete one) and the CSV export.
// A new card starts in "Boîte 0". Cards added by hand are marked custom: a built-in deck's
// update keeps them, and only they can be edited in a built-in deck.
// ------------------------------
const LANGUAGES = {
  zh: {
    front: '我们', frontHelp: 'Caractères seuls, sans le pinyin.', back: 'nous',
    pronunciationLabel: 'Pinyin', pronunciation: 'wǒmen', pronunciationHelp: 'Avec les accents de ton.',
    example: '我们是朋友。', examplePronunciationLabel: "Pinyin de l'exemple", examplePronunciation: 'Wǒmen shì péngyou.',
    translation: 'Nous sommes amis.', elements: '我 : je, moi\n们 : marque du pluriel',
  },
  ja: {
    front: '私', frontHelp: 'Le mot tel qu\'il s\'écrit, en kanji ou en kana.', back: 'je, moi',
    pronunciationLabel: 'Prononciation (kana et rōmaji)', pronunciation: 'わたし (watashi)',
    pronunciationHelp: 'Le rōmaji entre parenthèses permet de retrouver la carte dans la recherche.',
    example: '私は学生です。', examplePronunciationLabel: "Prononciation de l'exemple (kana)", examplePronunciation: 'わたしは がくせいです。',
    translation: 'Je suis étudiant.', elements: '私 : privé, personnel ; aussi « je »',
  },
  en: {
    front: 'to undermine sth/sb', frontHelp: 'Les articles, « sth », « sb », « + adj » et le texte entre parenthèses s\'affichent en gris.',
    back: 'saper, affaiblir', pronunciationLabel: 'Prononciation (API)', pronunciation: '/ˌʌndəˈmaɪn/', pronunciationHelp: '',
    example: 'Constant criticism can undermine a child\'s confidence.', examplePronunciationLabel: '',
    translation: 'Les critiques constantes peuvent saper la confiance d\'un enfant.', elements: '',
  },
  other: {
    front: '', frontHelp: '', back: '', pronunciationLabel: 'Prononciation', pronunciation: '', pronunciationHelp: '',
    example: '', examplePronunciationLabel: "Prononciation de l'exemple", examplePronunciation: '', translation: '', elements: '',
  },
};

const form = {
  el: document.getElementById('card-form'),
  page: document.getElementById('page-card-form'),
  deckFields: document.getElementById('deck-fields'),
  deckName: document.getElementById('f-deck-name'),
  deckLanguage: document.getElementById('f-deck-language'),
  deckLabel: document.getElementById('form-deck'),
  front: document.getElementById('f-front'),
  frontHelp: document.getElementById('f-front-help'),
  back: document.getElementById('f-back'),
  pronunciation: document.getElementById('f-pronunciation'),
  pronunciationLabel: document.getElementById('f-pronunciation-label'),
  pronunciationHelp: document.getElementById('f-pronunciation-help'),
  more: document.getElementById('more-fields'),
  example: document.getElementById('f-example'),
  examplePronunciationGroup: document.getElementById('f-example-pronunciation-group'),
  examplePronunciationLabel: document.getElementById('f-example-pronunciation-label'),
  examplePronunciation: document.getElementById('f-example-pronunciation'),
  translation: document.getElementById('f-translation'),
  elements: document.getElementById('f-elements'),
  submit: document.getElementById('form-submit'),
  remove: document.getElementById('form-delete'),
  // What the form is doing: { deck (null for a new deck), card (when editing), returnTo }.
  state: null,
};

function isBuiltin(deck) {
  return BUILTIN_DECKS.includes(deck);
}

// Cards of a deck: the ones in memory for the active deck, else read from the database.
async function deckCards(deck) {
  return deck === activeDeck ? cards : getCards(db, deck.id);
}

async function deckLanguage(deck) {
  return deck.language || guessLanguage(await deckCards(deck), deck.name);
}

function applyLanguage(language) {
  const lang = LANGUAGES[language] || LANGUAGES.other;
  const example = text => (text ? `ex. ${text}` : '');
  form.front.placeholder = example(lang.front);
  form.frontHelp.textContent = lang.frontHelp;
  form.back.placeholder = example(lang.back);
  form.pronunciationLabel.textContent = lang.pronunciationLabel;
  form.pronunciation.placeholder = example(lang.pronunciation);
  form.pronunciationHelp.textContent = lang.pronunciationHelp;
  form.example.placeholder = example(lang.example);
  // Latin-alphabet languages don't need the example's pronunciation.
  form.examplePronunciationGroup.hidden = !lang.examplePronunciationLabel;
  form.examplePronunciationLabel.textContent = lang.examplePronunciationLabel;
  form.examplePronunciation.placeholder = example(lang.examplePronunciation);
  form.translation.placeholder = example(lang.translation);
  form.elements.placeholder = lang.elements ? `ex.\n${lang.elements}` : 'élément : explication';
}

function fillForm(card = {}) {
  form.front.value = card.front || '';
  form.back.value = card.back || '';
  form.pronunciation.value = card.pronunciation || '';
  form.example.value = card.example || '';
  form.examplePronunciation.value = card.examplePronunciation || '';
  form.translation.value = card.exampleTranslation || '';
  form.elements.value = (card.elements || []).map(({ item, explanation }) => (explanation ? `${item} : ${explanation}` : item)).join('\n');
  form.more.open = Boolean(card.example || card.examplePronunciation || card.exampleTranslation || card.elements?.length);
}

// deck: the deck to add to or edit in, or null to create a new deck first.
// card: the card to edit. returnTo: the page to go back to.
async function openCardForm({ deck = null, card = null, returnTo = 'decks' }) {
  if (!db) { showToast('⚠︎ Impossible : stockage indisponible'); return; }
  form.state = { deck, card, returnTo };
  form.deckFields.hidden = Boolean(deck);
  form.deckLabel.hidden = !deck;
  form.deckLabel.textContent = deck ? `Deck : ${deck.name}` : '';
  form.submit.textContent = card ? 'Enregistrer' : 'Ajouter';
  form.remove.hidden = !card;
  if (!deck) { form.deckName.value = ''; form.deckLanguage.value = 'zh'; }
  applyLanguage(deck ? await deckLanguage(deck) : form.deckLanguage.value);
  fillForm(card || {});
  form.page.dataset.title = card ? 'Modifier la carte' : deck ? 'Nouvelle carte' : 'Nouveau deck';
  showPage('card-form');
  window.scrollTo(0, 0);
  (deck ? form.front : form.deckName).focus();
}

form.deckLanguage.addEventListener('change', () => applyLanguage(form.deckLanguage.value));

function cardFromForm(id, deckId, custom) {
  const card = { id, deck: deckId, front: form.front.value.trim(), back: form.back.value.trim(), pronunciation: form.pronunciation.value.trim() };
  if (custom) card.custom = true;
  const example = form.example.value.trim(), translation = form.translation.value.trim();
  const examplePronunciation = form.examplePronunciationGroup.hidden ? '' : form.examplePronunciation.value.trim();
  const elements = parseElements(form.elements.value);
  if (example) card.example = example;
  if (examplePronunciation) card.examplePronunciation = examplePronunciation;
  if (translation) card.exampleTranslation = translation;
  if (elements.length) card.elements = elements;
  return card;
}

// Keeps the deck being practised in step with a card added, changed or removed.
function cardAdded(card, entry) {
  cards.push(card);
  progress.set(entry.id, entry);
  if (practice && inSelection(entry)) { practice.boxes.set(card.id, 0); savePractice(); }
  renderChart();
}

function cardChanged(card) {
  const existing = cards.find(c => c.id === card.id);
  if (!existing) return;
  // Changed in place: the card on screen and the undo keep pointing to it.
  Object.keys(existing).forEach(key => { if (!(key in card)) delete existing[key]; });
  Object.assign(existing, card);
  if (current === existing) render(current);
  if (mode === 'phrases' && phrase?.ids.has(card.id)) renderPhrase();
}

async function cardRemoved(id) {
  cards = cards.filter(c => c.id !== id);
  progress.delete(id);
  if (practice?.boxes.delete(id)) savePractice();
  if (evaluation?.left.delete(id)) saveEvaluation();
  if (lastAnswer?.card.id === id) lastAnswer = null;
  if (comingNext?.id === id) comingNext = null;
  if (!cards.length) {
    // Nothing left to practise in this deck: back to the default one.
    await loadDeck(DEFAULT_DECK);
    await setMeta(db, 'activeDeck', DEFAULT_DECK.id);
  } else if (current?.id === id || phrase?.ids.has(id)) {
    current = null;
    persist(fillFirstBox());
    if (practice && !practice.boxes.size) { practice = null; ensurePractice(); }
    checkSelection();
    showNext();
  } else renderChart();
}

form.el.addEventListener('submit', async event => {
  event.preventDefault();
  const { card: editing, returnTo } = form.state;
  let { deck } = form.state;
  if (!deck && !form.deckName.value.trim()) { showToast('⚠︎ Donnez un nom au deck'); form.deckName.focus(); return; }
  if (!form.front.value.trim() || !form.back.value.trim()) {
    showToast('⚠︎ Le recto et le verso sont obligatoires');
    (form.front.value.trim() ? form.back : form.front).focus();
    return;
  }
  try {
    if (!deck) {
      deck = { id: `deck-${Date.now()}`, name: form.deckName.value.trim(), language: form.deckLanguage.value };
      await saveDeck(db, deck, []);
      decks.push(deck);
      form.state.deck = deck;
      form.deckFields.hidden = true;
      form.deckLabel.hidden = false;
      form.deckLabel.textContent = `Deck : ${deck.name}`;
      form.page.dataset.title = menu.title.textContent = 'Nouvelle carte';
    }
    if (editing) {
      const card = cardFromForm(editing.id, deck.id, editing.custom);
      await putCard(db, card);
      if (deck === activeDeck) cardChanged(card);
      showToast('✅ Carte modifiée');
      if (returnTo === 'deck-cards') openDeckCards(deck, true); else showPage(returnTo);
      return;
    }
    // Card ids end with a number, like the CSV ones, so the card lists keep their order.
    const card = cardFromForm(`${deck.id}-perso-${Date.now()}`, deck.id, true);
    const entry = { id: card.id, box: 1 };
    await putCard(db, card, entry);
    if (deck === activeDeck) cardAdded(card, entry);
    showToast(`✅ Carte ajoutée à « ${deck.name} » (Boîte 0)`);
    // Ready for the next card of the same deck.
    const keepOpen = form.more.open;
    fillForm();
    form.more.open = keepOpen;
    form.front.focus();
  } catch (err) {
    console.error('[CARD] Erreur', err);
    showToast('⚠︎ Enregistrement impossible');
  }
});

document.getElementById('form-cancel').addEventListener('click', () => {
  const { deck, returnTo } = form.state;
  if (returnTo === 'deck-cards' && deck) openDeckCards(deck, true); else showPage('decks');
});

form.remove.addEventListener('click', async () => {
  const { deck, card } = form.state;
  if (!card || !confirm(`Supprimer la carte « ${card.front} » et sa progression ?`)) return;
  try {
    await deleteCard(db, card.id);
    if (deck === activeDeck) await cardRemoved(card.id);
    showToast('✅ Carte supprimée');
    openDeckCards(deck, true);
  } catch (err) {
    console.error('[CARD] Erreur', err);
    showToast('⚠︎ Suppression impossible');
  }
});

// The cards of one deck, filtered like the search; tapping one opens it in the form.
const deckList = {
  page: document.getElementById('page-deck-cards'),
  filter: document.getElementById('deck-cards-filter'),
  status: document.getElementById('deck-cards-status'),
  list: document.getElementById('deck-cards-list'),
  deck: null,
  entries: [],
};
const DECK_LIST_LIMIT = 200;

// keepFilter: coming back from the form, the list stays filtered as it was.
async function openDeckCards(deck, keepFilter = false) {
  if (!db) { showToast('⚠︎ Impossible : stockage indisponible'); return; }
  deckList.deck = deck;
  deckList.entries = (await deckCards(deck)).slice().sort((a, b) => cardNumber(a) - cardNumber(b))
    .map(card => searchEntry(card, deck));
  deckList.page.dataset.title = deck.name;
  if (!keepFilter) deckList.filter.value = '';
  showPage('deck-cards');
  renderDeckCards();
}

function renderDeckCards() {
  const { deck, entries } = deckList;
  const query = deckList.filter.value;
  const shown = query.trim() ? searchCards(entries, query) : entries;
  deckList.status.textContent = !entries.length ? 'Aucune carte : ajoutez-en une.'
    : !shown.length ? 'Aucune carte trouvée'
    : `${shown.length} carte${shown.length > 1 ? 's' : ''}${shown.length > DECK_LIST_LIMIT ? `, les ${DECK_LIST_LIMIT} premières affichées` : ''}`
      + (isBuiltin(deck) ? ' · seules les cartes « perso » sont modifiables' : '');
  deckList.list.replaceChildren(...shown.slice(0, DECK_LIST_LIMIT).map(({ card }) => {
    const row = cardRow(card, () => {
      if (isBuiltin(deck) && !card.custom) { showToast('Les cartes d\'origine d\'un deck intégré ne sont pas modifiables'); return; }
      openCardForm({ deck, card, returnTo: 'deck-cards' });
    }, isBuiltin(deck) && card.custom ? 'perso' : '');
    row.querySelector('.search-deck')?.classList.add('custom-tag');
    return row;
  }));
}

deckList.filter.addEventListener('input', renderDeckCards);
deckList.filter.addEventListener('keydown', event => { if (event.key === 'Enter') deckList.filter.blur(); });
document.getElementById('deck-cards-add').addEventListener('click', () => openCardForm({ deck: deckList.deck, returnTo: 'deck-cards' }));
document.getElementById('deck-cards-export').addEventListener('click', () => exportDeck(deckList.deck));
document.getElementById('deck-cards-back').addEventListener('click', () => showPage('decks'));
document.getElementById('new-deck').addEventListener('click', () => openCardForm({ deck: null, returnTo: 'decks' }));

// Saves a deck as a CSV the import reads back: through the share sheet on a phone (to
// "Enregistrer dans Fichiers"…), else as a download.
async function exportDeck(deck) {
  try {
    const list = db ? await deckCards(deck) : await fetchDeck(deck);
    if (!list.length) { showToast('Ce deck est vide'); return; }
    const csv = cardsToCsv(list.slice().sort((a, b) => cardNumber(a) - cardNumber(b)));
    const name = `${deck.name.replace(/[\\/:*?"<>|]+/g, '-')}.csv`;
    const file = new File(['﻿' + csv], name, { type: 'text/csv' });
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: deck.name });
        return;
      } catch (err) {
        if (err.name === 'AbortError') return;
      }
    }
    const url = URL.createObjectURL(file);
    const link = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    showToast(`✅ ${list.length} carte${list.length > 1 ? 's' : ''} exportée${list.length > 1 ? 's' : ''}`);
  } catch (err) {
    console.error('[EXPORT] Erreur', err);
    showToast('⚠︎ Export impossible');
  }
}

// ------------------------------
// Search: the cards of the current deck, by characters, pinyin (any or no tones) or French.
// ------------------------------
const search = {
  input: document.getElementById('search-input'),
  status: document.getElementById('search-status'),
  results: document.getElementById('search-results'),
  entries: [],
};
const SEARCH_LIMIT = 100;

// Reads the current deck's cards again, so a deck switch or an import is taken into account.
async function loadSearchEntries() {
  search.entries = cards.slice().sort((a, b) => cardNumber(a) - cardNumber(b))
    .map(card => searchEntry(card, activeDeck));
}

// Card ids end with their CSV row: keeps results in the deck's own order.
function cardNumber(card) {
  return Number(card.id.split('-').pop()) || 0;
}

function renderSearch() {
  const query = search.input.value;
  if (!query.trim()) {
    search.status.textContent = `${search.entries.length} carte${search.entries.length > 1 ? 's' : ''} dans le deck « ${activeDeck.name} »`;
    search.results.replaceChildren();
    return;
  }
  const found = searchCards(search.entries, query);
  search.status.textContent = !found.length ? 'Aucune carte trouvée'
    : found.length > SEARCH_LIMIT ? `${found.length} cartes, les ${SEARCH_LIMIT} premières affichées`
    : `${found.length} carte${found.length > 1 ? 's' : ''}`;
  search.results.replaceChildren(...found.slice(0, SEARCH_LIMIT).map(({ card }) => cardRow(card, () => {
    search.input.blur();
    renderAids(card, true);
    openAids();
  })));
}

search.input.addEventListener('input', renderSearch);
search.input.addEventListener('keydown', event => { if (event.key === 'Enter') search.input.blur(); });

async function openSearch() {
  await loadSearchEntries();
  renderSearch();
  search.input.focus();
}

function showPage(name) {
  document.querySelectorAll('.page').forEach(page => {
    page.hidden = page.id !== `page-${name}`;
    if (!page.hidden) menu.title.textContent = page.dataset.title;
  });
  menu.items.forEach(item => {
    if (item.dataset.page === name) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  els.counter.hidden = els.modePicker.hidden = els.boxesBtn.hidden = name !== 'flashcards';
  toggleModeMenu(false);
  document.body.classList.toggle('no-scroll', name === 'flashcards');
  if (name === 'boxes') renderBoxCounts();
  if (name === 'decks') renderDecks();
  if (name === 'search') openSearch();
  // The sheet may hold a card opened from the search: give it back the current card.
  if (name === 'flashcards' && current) { closeAids(); renderAids(current); }
  if (name === 'maintenance') navigator.serviceWorker?.controller?.postMessage({ type: 'GET_VERSION' });
  toggleMenu(false);
}

menu.open.addEventListener('click', () => toggleMenu(menu.panel.hidden));
menu.close.addEventListener('click', () => toggleMenu(false));
menu.backdrop.addEventListener('click', () => toggleMenu(false));
menu.items.forEach(item => item.addEventListener('click', () => showPage(item.dataset.page)));
showPage('flashcards');

function showToast(msg, duration = 2800) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), duration);
}

// Clearing the cache offline would leave nothing to reload the app from, so both
// reset tools first check that the server answers (navigator.onLine is unreliable on iOS).
async function serverReachable() {
  try {
    const res = await fetch(`sw.js?check=${Date.now()}`, { cache: 'no-store' });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureOnline() {
  if (await serverReachable()) return true;
  showToast('📶 Connecte-toi à Internet d\'abord');
  return false;
}

async function clearCache() {
  if (!confirm('Vider le cache de l\'application ?')) return;
  if (!(await ensureOnline())) return;
  const keys = await caches.keys();
  for (const key of keys) await caches.delete(key);
  showToast('✅ Cache vidé');
}

// Full reset: update, activate any waiting SW, empty every cache, unregister, reload.
// IndexedDB is left alone, so the words stay on the phone.
async function hardResetPWA() {
  if (!confirm('Réinitialiser complètement l\'application ?')) return;
  if (!(await ensureOnline())) return;
  console.log('[RESET] Réinitialisation complète…');
  const reg = await navigator.serviceWorker?.getRegistration();

  try {
    // 1) Forcer une mise à jour (échoue hors ligne, on continue quand même)
    try { await reg?.update(); } catch (err) { console.warn('[RESET] update() impossible', err); }

    // 2) Forcer skipWaiting si un SW est en attente, sans bloquer plus de 3 s
    if (reg?.waiting) {
      reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      await new Promise(resolve => {
        navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
        setTimeout(resolve, 3000);
      });
    }

    // 3) Vider tous les caches
    for (const key of await caches.keys()) await caches.delete(key);

    // 4) Désenregistrer le SW
    await reg?.unregister();
  } catch (err) {
    console.error('[RESET] Erreur', err);
  }

  // 5) Reload final
  window.location.reload();
}

async function resetProgress() {
  if (!confirm(`Réinitialiser la progression du deck « ${activeDeck.name} » ? Toutes ses cartes redeviendront « pas encore vues ».`)) return;
  try {
    if (db) await clearProgress(db, cards.map(c => c.id));
  } catch (err) {
    console.error('[DB] Réinitialisation impossible', err);
    showToast('⚠︎ Réinitialisation impossible');
    return;
  }
  progress.clear();
  current = null;
  lastAnswer = null;
  comingNext = null;
  renderFrontHint();
  bestScore = 0;
  if (db) setMeta(db, `bestScore:${activeDeck.id}`, 0).catch(() => {});
  persist(fillFirstBox());
  practice = null;
  ensurePractice();
  evaluation = null;
  ensureEvaluation();
  showNext();
  showToast('✅ Progression réinitialisée');
}

document.getElementById('reset-progress').addEventListener('click', async () => {
  await resetProgress();
  renderBoxCounts();
});

// Theme color, remembered on this phone (orange is the default).
const swatches = document.querySelectorAll('.swatch');

function applyColor(color) {
  if (color === 'orange') delete document.documentElement.dataset.color;
  else document.documentElement.dataset.color = color;
  swatches.forEach(s => s.setAttribute('aria-pressed', String(s.dataset.color === color)));
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  document.querySelector('meta[name="theme-color"]').setAttribute('content', accent);
}

swatches.forEach(s => s.addEventListener('click', () => {
  applyColor(s.dataset.color);
  try { localStorage.setItem('color', s.dataset.color); } catch {}
}));
applyColor(document.documentElement.dataset.color || 'orange');
document.getElementById('clear-cache').addEventListener('click', clearCache);
document.getElementById('hard-reset').addEventListener('click', hardResetPWA);

// New version banner (same approach as the Kata app): a new sw.js installs in the
// background and waits; the banner lets the user activate it, then the page reloads.
const updateBanner = document.getElementById('update-banner');
let reloadOnUpdate = false;

function showUpdateBanner(reg) {
  updateBanner.hidden = false;
  document.getElementById('update-btn').onclick = () => {
    // After the reload, a banner offers to see what changed.
    try { localStorage.setItem('justUpdated', '1'); } catch {}
    if (!reg.waiting) return window.location.reload();
    reloadOnUpdate = true;
    reg.waiting.postMessage({ type: 'SKIP_WAITING' });
  };
}

// After an update the user asked for: what changed is the latest commit on GitHub.
function showUpdatedBanner() {
  try {
    if (!localStorage.getItem('justUpdated')) return;
    localStorage.removeItem('justUpdated');
  } catch { return; }
  const banner = document.getElementById('updated-banner');
  banner.hidden = false;
  const hide = () => { banner.hidden = true; };
  document.getElementById('updated-close').addEventListener('click', hide);
  document.getElementById('updated-link').addEventListener('click', hide);
}
showUpdatedBanner();

async function registerServiceWorker() {
  const reg = await navigator.serviceWorker.register('sw.js');
  // A version installed during an earlier visit and still waiting.
  if (reg.waiting && navigator.serviceWorker.controller) showUpdateBanner(reg);
  reg.addEventListener('updatefound', () => {
    const worker = reg.installing;
    worker?.addEventListener('statechange', () => {
      // Without a controller this is the very first install, not an update.
      if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(reg);
    });
  });
  // Only reload when the user asked for it: the first install and the hard reset also change the controller.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloadOnUpdate) window.location.reload();
  });
  // An installed PWA can stay open for days: check for a new version when it comes back
  // to the foreground, and every hour while it stays open.
  const checkForUpdate = () => reg.update().catch(() => {});
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate();
  });
  setInterval(checkForUpdate, 60 * 60 * 1000);
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', event => {
    if (event.data?.type === 'SW_VERSION') menu.version.textContent = `Service Worker ${event.data.version}`;
  });
  registerServiceWorker().catch(err => console.error('[SW] Enregistrement impossible', err));
}

start();
