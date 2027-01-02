// Everything around the game: the connection, the room and the screens outside play.
// The server decides everything; this only draws its state and sends messages.
//
// Each game is public/games/<game>/client.js, and the style.css beside it, which only applies while that game is picked.
// client.js may import from this file, and its default export has:
//   title, tagline, icon      shown in the game picker
//   minPlayers, maxPlayers
//   largeScreen               true if it can't be played on a phone
//   phone(game)               the elements phones get instead of the table, if largeScreen
//   comingSoon                true to list it without letting anyone choose it; it then needs nothing below
//   leaveWarning              what leaving mid-game costs you
//   isOver(game)
//   update(before, next)      called before each draw, when `state` is already `next`; `before` may be undefined
//   reset()                   you left the game or the room, so forget anything kept about it
//   headline(game)            what is happening now, as a line (see `who`)
//   table(game)               the elements to draw during and after a game
//   help()                    the elements of the rules
// Here `game` is the server's view of the game, state.game. Its players must each have an id and a name.
// state.history is what the game keeps from one game to the next, if it keeps anything.

const $ = id => document.getElementById(id);
const app = $('app');

const SITE = '1312';
const GAMES = ['coup', 'mahjong']; // folders in public/games/, in the order the picker lists them
// Phones are narrow upright and short on their side. The width matches the tablet layout in style.css.
const largeScreen = matchMedia('(min-width: 44rem) and (min-height: 30rem)');

const games = {}; // the loaded game modules, by id
const styles = {}; // the <link>s to their stylesheets, by id
let game; // the one the host picked, if any
let ws;
export let state; // the latest view from the server
let clockEnds = 0; // when this decision times out, by this device's clock
let retry;
let rejoining = false;
let hiddenAt = 0;
let toastTimer;

/** Builds an element. Text is always inserted as text, so player names cannot inject HTML. */
export function h(tag, props, ...children) {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children.flat().filter(c => c || c === 0));
  return element;
}

export const button = (label, onclick, props) => h('button', { type: 'button', onclick, ...props }, label);

// --- Connection ---

const saved = {
  get: () => JSON.parse(localStorage.getItem('seat') ?? 'null'),
  set: seat => localStorage.setItem('seat', JSON.stringify(seat)),
  clear: () => localStorage.removeItem('seat'),
};

const invite = () => location.hash.slice(1).toUpperCase();

function connect(first) {
  clearTimeout(retry);
  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  ws?.close();
  ws = socket;

  socket.onopen = () => {
    $('offline').hidden = true;
    app.inert = false;
    rejoining = !first && !!saved.get();
    if (first) send(first);
    else if (rejoining) send({ type: 'rejoin', ...saved.get() });
  };
  socket.onmessage = event => {
    if (socket === ws) receive(JSON.parse(event.data));
  };
  socket.onclose = event => {
    if (socket !== ws) return; // already replaced
    if (event.code === 4000) return elsewhere();
    $('offline').hidden = false;
    retry = setTimeout(connect, 1500);
  };
}

function send(message, wait = true) {
  if (ws?.readyState !== WebSocket.OPEN) return;
  app.inert = wait; // until the server answers, so a double tap can't send twice
  ws.send(JSON.stringify(message));
}

export const move = m => send({ type: 'move', move: m });

function receive(message) {
  app.inert = false;
  switch (message.type) {
    case 'joined':
      rejoining = false;
      saved.set({ code: message.code, token: message.token });
      history.replaceState(null, '', `#${message.code}`);
      break;
    case 'state':
      update(message);
      break;
    case 'left':
      forget();
      home();
      break;
    case 'error':
      toast(message.message);
      if (rejoining) { // the seat or room no longer exists
        rejoining = false;
        forget();
        home();
      }
  }
}

function forget() {
  $('room').close();
  game?.reset();
  game = undefined;
  applyStyle();
  saved.clear();
  state = undefined;
  history.replaceState(null, '', location.pathname);
}

function toast(text) {
  $('toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').textContent = ''), 4000);
}

// Phones drop sockets silently while asleep, so start fresh after a long absence.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (state && (ws.readyState !== WebSocket.OPEN || Date.now() - hiddenAt > 30_000)) connect();
});

// --- State ---

export const nameOf = (id, g = state.game) =>
  id === state.you ? 'You' : (g?.players ?? state.players).find(p => p.id === id)?.name ?? 'Someone';

// Event lines are lists of plain text and { text, id | role } parts, so names and roles can be colored.
// A role is a class name from the game's stylesheet.
export const who = (id, text = nameOf(id)) => ({ id, text });
export const verb = (id, plural, singular) => [who(id), ` ${id === state.you ? plural : singular}`];
export const plain = line => line.map(part => part.text ?? part).join('');
export const rich = line => line.map(part => part.text ? h('b', { className: part.role ?? playerColor(part.id) }, part.text) : part);
export const playerColor = id => `player-${state.game.players.findIndex(p => p.id === id)}`;

const inGame = () => state.game && !game.isOver(state.game);

function update(next) {
  if (next.game && !('history' in next)) next.history = state?.history; // only sent when it changes
  let before = state;
  if (before && (before.gameId !== next.gameId || (before.game && !next.game))) { // not the same game any more
    game?.reset();
    before = undefined;
  }
  state = next;
  game = games[next.gameId];
  applyStyle(next.gameId);
  clockEnds = Date.now() + (next.clock?.left ?? 0);
  game?.update(before, next);
  render();
}

// --- Screens ---

function show(...children) {
  const focused = document.activeElement.id;
  app.replaceChildren(...children.flat().filter(Boolean));
  if (focused) $(focused)?.focus(); // so arrow keys keep moving the timer slider
}

const title = () => h('h1', {}, SITE);

function home() {
  const seat = saved.get();
  const name = h('input', { id: 'name', maxLength: 20, autocomplete: 'nickname', required: true, value: localStorage.getItem('name') ?? '' });
  const code = h('input', { id: 'code', maxLength: 4, autocomplete: 'off', autocapitalize: 'characters', spellcheck: false, required: true, value: invite() });
  const enter = type => {
    if (!name.reportValidity()) return; // joining also needs a code, which the form checks
    localStorage.setItem('name', name.value.trim());
    const message = { type, name: name.value, code: code.value };
    if (ws?.readyState === WebSocket.OPEN) send(message);
    else connect(message);
  };
  show(h('div', { className: 'home' },
    title(),
    h('img', { className: 'photo', src: 'assets/entrance.jpg', alt: 'The entrance hallway of our apartment' }),
    seat && button(`Return to room ${seat.code}`, () => connect(), { className: 'primary' }),
    h('form', { onsubmit: e => { e.preventDefault(); enter('join'); } },
      h('label', { htmlFor: 'name' }, 'Your name (required)'), name,
      h('hr'),
      h('label', { htmlFor: 'code' }, 'Enter a room code'),
      h('div', { className: 'row' }, code, h('button', { className: 'primary' }, 'Join')),
      h('p', { className: 'or' }, 'or'),
      button('Create a new room', () => enter('create')),
    ),
  ));
}

function elsewhere() {
  show(h('div', { className: 'home' }, title(),
    h('p', { className: 'lead' }, 'This room is open in another tab.'),
    button('Play here instead', () => connect(), { className: 'primary' })));
}

export function render() {
  const { game: g } = state;
  show(topBar(), !g ? lobby() : tooSmall(game) ? phoneScreen(g) : game.table(g));
  if ($('room').open) roomPanel();
  $('live').textContent = g ? plain(game.headline(g)) : `${state.players.length} in the room. ${game ? `The game is ${game.title}` : choosing()}`;
}

const topBar = () => h('header', {},
  h('strong', {}, game?.title ?? SITE),
  button(`Room ${state.code}`, () => { roomPanel(); $('room').showModal(); }, { className: 'quiet' }),
  game && button('Rules', help, { className: 'quiet' }),
  button('Leave', () => {
    if (!inGame() || confirm(`Leave the game? ${game.leaveWarning}`)) send({ type: 'leave' });
  }, { className: 'quiet' }),
);

async function share() {
  const link = { title: game?.title ?? SITE, url: location.href };
  try {
    if (navigator.share) await navigator.share(link);
    else {
      await navigator.clipboard.writeText(link.url);
      toast('Invite link copied');
    }
  } catch (error) {
    if (error.name !== 'AbortError') toast(`Share this code: ${state.code}`);
  }
}

const canRemove = id => state.host === state.you && id !== state.you && state.players.some(p => p.id === id);
const removeButton = (id, name) => canRemove(id) && button('Remove', () => {
  if (confirm(`Remove ${name} from the room?`)) send({ type: 'remove', player: id });
}, { className: 'quiet small', ariaLabel: `Remove ${name}` });

/** A slider for the host, with a stop for each of the game's choices. Everyone else just sees the setting. */
function timerSetting(hosting, label, type) {
  if (!state[type]) return; // not every game has a claim timer
  const { choices, seconds: current } = state[type];
  const text = seconds => seconds ? `${seconds}s` : 'Off';
  const value = h('b', {}, text(current));
  const seconds = e => choices[e.target.value];
  return h('label', { className: 'timer' }, label,
    hosting && h('input', {
      id: type, type: 'range', min: 0, max: choices.length - 1, value: choices.indexOf(current),
      oninput: e => { value.textContent = e.target.ariaValueText = text(seconds(e)); },
      onchange: e => send({ type, seconds: seconds(e) }, false),
      ariaValueText: text(current),
    }),
    value);
}

/** Who is in the room, and the host's buttons to start or change the game if a label is given. */
export function roster(startLabel) {
  const { players, host, you } = state;
  const hosting = host === you;
  const missing = startLabel ? game.minPlayers - players.length : 0;
  return [
    h('ul', { className: 'roster' }, players.map(p => h('li', {},
      h('span', { className: 'who' }, p.name),
      h('span', { className: 'tag' }, [p.id === you && 'you', p.id === host && 'host', !p.online && 'offline'].filter(Boolean).join(', ')),
      removeButton(p.id, p.name),
    ))),
    startLabel && timerSetting(hosting, 'Turn timer', 'turnTimer'),
    startLabel && timerSetting(hosting, 'Claim timer', 'claimTimer'),
    startLabel && (hosting
      ? button(missing > 0 ? `Waiting for ${missing === 1 ? 'another player' : `${missing} more players`}` : startLabel, () => send({ type: 'start' }), { className: 'primary', disabled: missing > 0 })
      : h('p', { className: 'hint' }, `Waiting for ${nameOf(host, null)} to start`)),
    startLabel && hosting && button('Choose another game', () => pick(null), { className: 'quiet' }),
  ];
}

function roomPanel() {
  $('room').replaceChildren(
    h('h2', {}, `Room ${state.code}`),
    ...roster().flat().filter(Boolean),
    button('Share invite', share),
    button('Close', () => $('room').close(), { className: 'primary' }),
  );
}

const lobby = () => h('section', { className: 'lobby' },
  h('div', { className: 'invite' },
    h('p', {}, 'Room code'),
    h('p', { className: 'code' }, state.code),
    button('Share invite', share),
  ),
  game && gameCard(game),
  h('div', {},
    h('h2', {}, game ? `Players (${state.players.length} of ${game.maxPlayers})` : `Players (${state.players.length})`),
    roster(game && 'Start game'),
    !game && state.host !== state.you && h('p', { className: 'hint choosing' }, choosing()),
  ),
  !game && state.host === state.you && picker(),
);

// --- Choosing a game ---

const pick = id => send({ type: 'pick', game: id });
const tooSmall = g => g.largeScreen && !largeScreen.matches;
const choosing = () => `${nameOf(state.host, null)} ${state.host === state.you ? 'are' : 'is'} choosing a game…`;

const picker = () => h('div', {},
  h('h2', {}, 'Choose a game'),
  h('ul', { className: 'games' }, Object.entries(games).map(([id, g]) => {
    const unavailable = g.comingSoon ? 'Coming soon' : state.players.length > g.maxPlayers && 'Too many players';
    return h('li', {}, button(about(g, unavailable), () => pick(id), { className: 'game', disabled: !!unavailable }));
  })),
);

/** Instead of the table. The host may be on a phone, so the buttons after a game are still here. */
const phoneScreen = g => [game.phone(g), !inGame() && h('section', { className: 'after' }, roster('Play again'))];

/** The game everyone is about to play. */
const gameCard = g => h('section', { className: 'game' }, about(g),
  tooSmall(g) && h('p', { className: 'warning' }, 'This screen is too small for this game. Join from a tablet or a computer to play.'));

/** What a game is, and what it needs. */
function about(g, unavailable) {
  const { minPlayers: min, maxPlayers: max } = g;
  const needs = [min === max ? `${min} players` : `${min}–${max} players`, g.largeScreen && 'Tablet or larger screen', unavailable];
  return [
    h('img', { className: 'art', src: g.icon, alt: '' }),
    h('span', { className: 'about' },
      h('b', {}, g.title),
      h('span', {}, g.tagline),
      h('span', { className: 'needs' }, needs.filter(Boolean).map(text => h('span', {}, text))),
    ),
  ];
}

// Turning or resizing the screen can change whether a game fits.
largeScreen.addEventListener('change', () => { if (state) render(); });

// Clicking outside a dialog closes it. The space around one counts as the dialog itself, so compare positions.
document.addEventListener('click', e => {
  if (e.target.tagName !== 'DIALOG' || !e.target.open) return;
  const { left, right, top, bottom } = e.target.getBoundingClientRect();
  if (e.clientX < left || e.clientX > right || e.clientY < top || e.clientY > bottom) e.target.close();
});

/** A bar that shrinks as time runs out. Redrawing it picks up where it was. */
export function clock() {
  if (!state.clock) return;
  const { total } = state.clock;
  const bar = h('span', { className: 'clock', ariaHidden: 'true' });
  bar.style.setProperty('--total', `${total}ms`);
  bar.style.setProperty('--gone', `${total - (clockEnds - Date.now())}ms`);
  return bar;
}

function help() {
  $('help').replaceChildren(
    ...game.help(),
    button('Close', () => $('help').close(), { className: 'primary' }),
  );
  $('help').showModal();
}

/** Applies one game's stylesheet, or none. */
function applyStyle(id) {
  for (const [key, link] of Object.entries(styles)) link.media = key === id ? 'all' : 'not all';
}

/** Fetches a game's stylesheet without applying it, so that picking the game never shows it unstyled. */
const loadStyle = id => new Promise(done => {
  styles[id] = h('link', { rel: 'stylesheet', href: `games/${id}/style.css`, media: 'not all', onload: done, onerror: done });
  document.head.append(styles[id]);
});

async function load(id) {
  const { default: module } = await import(`./games/${id}/client.js`);
  if (!module.comingSoon) await loadStyle(id);
  return module;
}

// Loaded from here, not imported at the top, because games import this file.
Promise.all(GAMES.map(load)).then(modules => {
  GAMES.forEach((id, i) => { games[id] = modules[i]; });
  // An invite to a different room should not silently drop you back into your old one.
  const seat = saved.get();
  if (seat && (!invite() || invite() === seat.code)) {
    show(h('div', { className: 'home' }, title(), h('p', { className: 'lead' }, `Rejoining room ${seat.code}…`)));
    connect();
  } else home();
});
