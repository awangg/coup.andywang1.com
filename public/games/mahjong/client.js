// Mahjong, as players see it. See shell.js for what a game provides, and View in src/games/mahjong/types.ts
// for what the server sends. The game gives no hints, so nothing here points out what your tiles can do.

import { button, clock, h, move, nameOf, playerColor, render, rich, state, verb, who } from '../../shell.js';
import { calm, forget, getMode, getPicked, isHeld, setMode, sync, tray } from './hand.js';
import { help } from './help.js';
import { layout, stacks } from './layout.js';
import { over, scores } from './result.js';
import { die, face, faceOf, kindName, kindOf, shortName } from './tiles.js';

const NEEDS = { chi: 2, peng: 2, gang: 3 }; // tiles from your hand to claim a discard
const SEATS = ['bottom', 'right', 'top', 'left'];

let news = []; // what just happened, as a line
let landing; // the latest discard on its way to the table: { tile, seat, from, began }
let thrown; // where you let go of a tile: { tile, rect }
let drawn; // what the page shows now, reused while a tile is held
let size = [0, 0]; // of the table, in pixels
let showTable = false; // instead of the result

const scoreDialog = h('dialog', { className: 'mj-dialog' });
document.body.append(scoreDialog);

// --- State ---

const isOver = g => g.phase.name === 'over';
const meIn = g => g.players.find(p => p.id === state.you); // undefined if you joined after the hand
const myTurn = g => g.phase.name === 'turn' && g.turn === state.you;
const canAnswer = g => g.phase.name === 'claims' && g.phase.from !== state.you && !!meIn(g) && !g.phase.answered.includes(state.you);

/** Where a player sits, as you see it: an index into SEATS. */
const seatOf = (g, id) => (g.players.findIndex(p => p.id === id) - Math.max(0, g.players.indexOf(meIn(g))) + 4) % 4;

function update(before, next) {
  const g = next.game;
  if (!g) return;
  const old = before?.game;
  const fresh = old && old.moves !== g.moves ? g.events : []; // not when rejoining
  if (!old || !isOver(g) || !isOver(old)) showTable = false;
  if (!old) news = [];
  sync(meIn(g)?.hand ?? [], JSON.stringify([g.phase.name, g.turn, g.phase.tile, canAnswer(g), next.history.length]), fresh.some(e => e.type === 'deal'));

  for (const event of fresh) {
    if (event.type === 'discard') {
      landing = { tile: event.tile, seat: seatOf(g, event.player), from: thrown?.tile === event.tile ? thrown.rect : undefined, began: performance.now() };
      thrown = undefined;
    }
    news = tell(event) ?? news;
  }
}

const MELDS = { chi: '吃', peng: '碰', gang: '杠' };

function tell({ type, player, meld }) {
  switch (type) {
    case 'deal': return ['The tiles are dealt'];
    case 'claim': return verb(player, MELDS[meld.type], MELDS[meld.type]);
    case 'falseHu': return [...verb(player, 'call', 'calls'), ' 胡, but it’s not a winning hand'];
    case 'discard': return []; // the headline says it
  }
}

function headline(g) {
  const { phase, turn, dealer } = g;
  switch (phase.name) {
    case 'pickDie': return dealer === state.you ? ['You are the dealer. Pick a die'] : [who(dealer), ' is picking a die'];
    case 'turn': return turn === state.you ? ['Your turn'] : [who(turn), '’s turn'];
    case 'claims': {
      const kind = kindOf(phase.tile);
      const tile = { text: kindName(kind), kind }; // see draw()
      return phase.robbing ? [...verb(phase.from, 'add', 'adds'), ' the ', tile, ' to a 碰'] : [who(phase.from), ' threw the ', tile];
    }
    case 'over': return phase.result ? [...verb(phase.result.winner, 'win', 'wins'), '!'] : ['Nobody wins'];
  }
}

/** A line as elements, with a sign for each tile's suit. */
const draw = line => line.map(part => part.kind === undefined ? rich([part])[0] : shortName(part.kind));

// --- Actions ---

function throwTile(tile, rect = document.getElementById(`tile-${tile}`)?.getBoundingClientRect()) {
  thrown = { tile, rect };
  move({ type: 'discard', tile });
}

const canThrow = tile => myTurn(state.game) && !getMode() && kindOf(tile) !== state.game.wild;

/** A claim is sent as soon as enough tiles are picked. Your own gangs can take 1 or 4, so those have a button. */
function onPick() {
  const mode = getMode();
  if (mode && canAnswer(state.game) && getPicked().length === NEEDS[mode]) {
    move({ type: mode, tiles: getPicked() });
    setMode(mode); // start again, in case it's refused
  }
  render();
}

function choose(mode) {
  setMode(getMode() === mode ? undefined : mode);
  render();
}

document.addEventListener('keydown', e => {
  const g = drawn?.isConnected && state?.game;
  if (!g || e.repeat || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
  if (e.key.toLowerCase() === 'p' && canAnswer(g)) {
    move({ type: 'pass' });
  } else if (e.key === 'Escape' && getMode()) {
    choose(getMode());
  } else if (e.key === 'Enter') {
    const [tile] = getPicked();
    const other = document.activeElement.closest('button') && document.activeElement.id !== `tile-${tile}`; // let Enter press it
    if (tile === undefined || other || !canThrow(tile)) return;
    e.preventDefault();
    throwTile(tile);
  }
});

// --- The table ---

function table(g) {
  if (isHeld() && drawn) return drawn; // drawing it again would lose the tile you're holding
  if (isOver(g) && !showTable) {
    return drawn = over(g, rich(headline(g)), button('See the table', () => { showTable = true; render(); }, { className: 'quiet' }));
  }
  const me = meIn(g);
  const board = boardOf(g);
  drawn = h('div', { className: 'mj' },
    h('div', { className: 'mj-room' }, g.players.filter(p => p !== me).map(p => plate(g, p)), board),
    controls(g, me),
    me && h('section', { className: 'mj-tray', ariaLabel: 'Your hand' }, plate(g, me), tray({ canThrow, throwTile, onPick })),
  );
  queueMicrotask(() => { // once it is on the page
    watch.disconnect();
    if (!board.isConnected) return;
    arrange(board, g);
    land(board);
    watch.observe(board);
  });
  return drawn;
}

/** A player's name, in a box when it's their turn. */
function plate(g, p) {
  const tags = [
    p.id === g.dealer && 'dealer',
    p.gone ? 'left' : !state.players.find(s => s.id === p.id)?.online && 'offline',
    g.phase.name === 'claims' && g.phase.answered.includes(p.id) && '✓ answered',
  ];
  return h('div', { className: `mj-plate ${SEATS[seatOf(g, p.id)]} ${g.turn === p.id && !isOver(g) ? 'turn' : ''}` },
    h('b', { className: playerColor(p.id) }, nameOf(p.id)),
    tags.filter(Boolean).map(text => h('span', { className: 'tag' }, text)));
}

/** How many tiles are in each stack of each seat's wall. */
function wallsOf(g) {
  const left = stacks(g.wall);
  return SEATS.map((_, seat) => {
    const first = 17 * ((seatOf(g, g.dealer) - seat + 4) % 4); // stacks are numbered from the dealer's wall, going left
    return left.slice(first, first + 17);
  });
}

function boardOf(g) {
  const claimable = g.phase.name === 'claims' ? g.phase.tile : undefined;
  return h('section', { className: 'mj-board', ariaLabel: 'The table' },
    wallsOf(g).map(wall => h('div', { className: 'mj-wall', ariaHidden: 'true' }, wall.map(n => h('i', { className: `mj-stack n${n}` })))),
    h('div', { className: 'mj-pool', role: 'group', ariaLabel: 'Thrown tiles' },
      g.discards.map(t => face(t, { className: t === claimable ? 'claimable' : '' }))),
    g.players.map(p => h('div', { className: `mj-row ${SEATS[seatOf(g, p.id)]}` },
      p.id !== state.you && h('div', { className: 'mj-backs', role: 'img', ariaLabel: `${p.count} tiles` }, Array.from({ length: p.count }, () => h('i', {}))),
      h('div', { className: 'mj-melds' }, p.melds.map(m => h('span', { className: 'mj-meld', role: 'group', ariaLabel: m.type }, m.tiles.map(t => face(t))))))),
    g.phase.robbing && face(claimable, { className: `claimable robbing ${SEATS[seatOf(g, g.phase.from)]}` }),
    info(g),
  );
}

const info = g => h('div', { className: 'mj-info' },
  g.flipped !== undefined && h('figure', {}, face(g.flipped), h('figcaption', {}, 'Flipped')),
  g.wild !== undefined && h('figure', {}, faceOf(g.wild), h('figcaption', {}, 'Wild')),
  h('div', {},
    h('span', { className: 'mj-dice' }, g.dice.map((n, i) => die(n, i === g.die))),
    h('span', {}, `${g.wall.left} left`)),
);

/** Puts the walls and discards in place, which depends on how big the table turned out. */
function arrange(board, g) {
  size = [board.clientWidth, board.clientHeight];
  const { unit, shift, set, walls, pool } = layout(...size, g.discards.length, wallsOf(g));
  board.style.setProperty('--u', `${unit}px`);
  board.style.setProperty('--shift', `${shift}px`);
  board.style.setProperty('--set', `${set}px`);
  board.style.setProperty('--thrown', `${pool.size}px`);
  board.querySelectorAll('.mj-wall').forEach((wall, seat) => {
    const { x, y, degrees } = walls[seat];
    wall.style.transform = `translate(${x}px, ${y}px) rotate(${degrees}deg)`;
  });
  board.querySelectorAll('.mj-pool > *').forEach((tile, i) => {
    const [x, y] = pool.spots[i] ?? [0, 0];
    tile.style.left = `${x}px`;
    tile.style.top = `${y}px`;
  });
}

const watch = new ResizeObserver(([{ target }]) => {
  if (target.clientWidth !== size[0] || target.clientHeight !== size[1]) arrange(target, state.game);
});

/** Flies the latest discard in from whoever threw it. Picks up where it was if the table is drawn again. */
function land(board) {
  const gone = landing && performance.now() - landing.began;
  const tile = landing && board.querySelector('.mj-pool .claimable');
  if (!tile || gone > 600 || calm()) return;
  const to = tile.getBoundingClientRect();
  const around = board.getBoundingClientRect();
  const { from, seat } = landing;
  const x = from ? from.left + from.width / 2 : around.left + around.width * [.5, 1, .5, 0][seat];
  const y = from ? from.top + from.height / 2 : around.top + around.height * [1, .5, 0, .5][seat];
  tile.animate([
    { translate: `${x - to.left - to.width / 2}px ${y - to.top - to.height / 2}px`, rotate: '-14deg', scale: 1.5, easing: 'cubic-bezier(.3, .6, .5, 1)' },
    { translate: '0 0', rotate: '3deg', scale: .88, offset: .6 },
    { translate: '0 0', rotate: '-1deg', scale: 1.1, offset: .8 },
    { translate: '0 0', rotate: '0deg', scale: 1 },
  ], 600).currentTime = gone;
}

// --- Between the table and your tiles ---

/** What to do next, if it isn't obvious. */
function prompt(g) {
  const mode = getMode();
  if (mode) {
    if (myTurn(g)) return 'Select four tiles, or one to add to your 碰';
    return `Select the ${NEEDS[mode] === 2 ? 'two' : 'three'} tiles to go with it`;
  }
  if (news.length) return rich(news);
  if (myTurn(g)) return 'Drag a tile onto the table, or select it and press Enter';
  if (g.phase.name === 'claims' && g.phase.answered.includes(state.you)) return 'Waiting for the others';
}

function controls(g, me) {
  const hint = prompt(g);
  return h('section', { className: 'mj-controls', ariaLabel: 'Your moves' },
    h('div', { className: 'mj-news' }, h('h2', {}, draw(headline(g))), hint && h('p', { className: 'hint' }, hint)),
    me && !isOver(g) && h('div', { className: 'mj-answers' }, g.phase.name === 'pickDie' ? dice(g) : answers(g)),
    h('div', { className: 'mj-more' },
      isOver(g) && button('See the result', () => { showTable = false; render(); }, { className: 'primary' }),
      button('Scores', showScores, { className: 'quiet' })),
    clock(),
  );
}

const dice = g => g.dealer === state.you && [
  h('span', { className: 'hint' }, 'Stacks to skip:'),
  ...g.dice.map((n, i) => button(die(n), () => move({ type: 'pickDie', die: i }), { className: 'mj-roll', ariaLabel: `Skip ${n}` })),
];

/** Always the same buttons. They are only off when it isn't time for them, whatever tiles you have. */
function answers(g) {
  const mine = myTurn(g);
  const answering = canAnswer(g);
  const claiming = answering && !g.phase.robbing;
  const claim = (type, allowed) => button(`${MELDS[type]} (${type})`, () => choose(type), { id: `mj-${type}`, disabled: !allowed, ariaPressed: String(getMode() === type) });
  const picked = getPicked();
  return [
    claim('chi', claiming),
    claim('peng', claiming),
    claim('gang', claiming || mine),
    button('胡 (hu)', () => { setMode(); move({ type: 'hu' }); }, { id: 'mj-hu', disabled: !mine && !answering }),
    mine && getMode()
      ? button('杠 (gang) these', () => { move({ type: 'gang', tiles: picked }); choose('gang'); }, { className: 'primary mj-wide', disabled: picked.length !== 1 && picked.length !== 4 })
      : button(['Pass ', h('kbd', { ariaHidden: 'true' }, 'P')], () => move({ type: 'pass' }), { id: 'mj-pass', className: 'primary mj-wide', disabled: !answering }),
  ];
}

function showScores() {
  scoreDialog.replaceChildren(h('h2', {}, 'Scores'), scores(state.game), button('Close', () => scoreDialog.close(), { className: 'primary' }));
  scoreDialog.showModal();
}

/** A table of tiles can't be read at this size, so phones get this instead. */
const phone = () => h('section', { className: 'notice' },
  h('div', { className: 'tiles' }, [27, 31, 18].map(kind => faceOf(kind, { alt: '' }))), // east, hong zhong, 1 of wan
  h('h2', {}, 'Mahjong needs a bigger screen'),
  h('p', {}, 'There are too many tiles to fit on a phone. Play on a tablet or a computer.'),
);

export default {
  title: 'Mahjong',
  tagline: 'Draw and discard tiles to build a winning hand.',
  icon: 'assets/mahjong/hong_zhong.svg',
  minPlayers: 3,
  maxPlayers: 4,
  largeScreen: true,
  leaveWarning: 'Your tiles will be thrown for you, and you still pay if you lose this hand.',
  phone,
  isOver,
  update,
  reset() {
    forget();
    scoreDialog.close();
    [news, landing, thrown, drawn, showTable] = [[], undefined, undefined, undefined, false];
  },
  headline,
  table,
  help,
};
