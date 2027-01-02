import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, mock, test } from 'node:test';
import { WebSocket } from 'ws';
import type { Game } from '../src/game.ts';
import { games } from '../src/games/index.ts';
import { server } from '../src/server.ts';

let port: number;
const open: WebSocket[] = [];

before(async () => {
  process.env.TRUST_PROXY = '1'; // so tests can come from different addresses
  server.listen(0);
  await once(server, 'listening');
  port = (server.address() as AddressInfo).port;
});
// Everyone leaves, so the next test starts with no rooms.
afterEach(async () => {
  await Promise.all(open.splice(0).filter(s => s.readyState === WebSocket.OPEN).map(socket => {
    socket.send(JSON.stringify({ type: 'leave' }));
    socket.close();
    return once(socket, 'close');
  }));
});
after(() => server.close());

async function connect(address = '10.0.0.1') {
  const socket = new WebSocket(`ws://localhost:${port}`, { headers: { 'X-Forwarded-For': address } });
  open.push(socket);
  const inbox: any[] = [];
  let wake = () => {};
  socket.on('message', data => {
    inbox.push(JSON.parse(data.toString()));
    wake();
  });
  await once(socket, 'open');
  return {
    socket,
    send: (message: object) => socket.send(JSON.stringify(message)),
    /** Reads messages in order until one matches. */
    async until(type: string, matches: (m: any) => unknown = () => true) {
      const timeout = AbortSignal.timeout(2000);
      while (true) {
        while (inbox.length) {
          const message = inbox.shift();
          if (message.type === type && matches(message)) return message;
        }
        await new Promise<void>((resolve, reject) => {
          wake = resolve;
          timeout.onabort = () => reject(new Error(`Timed out waiting for ${type}`));
        });
      }
    },
  };
}

/** Seats the named players in a new room, with no game picked; the first is the host. */
async function newRoom(...names: string[]) {
  const clients = [];
  let code = '';
  for (const name of names) {
    const client = await connect();
    client.send(code ? { type: 'join', code: code.toLowerCase(), name } : { type: 'create', name });
    const joined = await client.until('joined');
    code = joined.code;
    const { you } = await client.until('state');
    clients.push({ ...client, id: you as string, token: joined.token as string });
  }
  return { code, clients };
}

/** A new room where the host has picked Coup. */
async function lobby(...names: string[]) {
  const room = await newRoom(...names);
  room.clients[0].send({ type: 'pick', game: 'coup' });
  for (const client of room.clients) await client.until('state', m => m.gameId === 'coup');
  return room;
}

test('the host picks the game, and can pick again until it starts', async () => {
  const { clients: [ann, bo] } = await newRoom('Ann', 'Bo');
  ann.send({ type: 'start' });
  assert.match((await ann.until('error')).message, /Choose a game first/);
  bo.send({ type: 'pick', game: 'coup' });
  assert.match((await bo.until('error')).message, /Only the host/);
  for (const game of ['chess', 'constructor', undefined, ['coup']]) {
    ann.send({ type: 'pick', game });
    assert.match((await ann.until('error')).message, /from the list/);
  }
  ann.send({ type: 'pick', game: 'coup' });
  await bo.until('state', m => m.gameId === 'coup');
  ann.send({ type: 'pick', game: null });
  await bo.until('state', m => !m.gameId);
  ann.send({ type: 'pick', game: 'coup' });
  ann.send({ type: 'start' });
  await ann.until('state', m => m.game);
  ann.send({ type: 'pick', game: null });
  assert.match((await ann.until('error')).message, /already started/);
});

test('after a game, the host can go back to choosing', async () => {
  const { code, clients: [ann, bo] } = await lobby('Ann', 'Bo');
  ann.send({ type: 'start' });
  await ann.until('state', m => m.game);
  bo.send({ type: 'leave' });
  await ann.until('state', m => m.game.phase.name === 'over');
  ann.send({ type: 'pick', game: null });
  const state = await ann.until('state');
  assert.deepEqual([state.gameId, state.game, state.players.length], [undefined, undefined, 1]);

  bo.send({ type: 'join', code, name: 'Bo' });
  await bo.until('joined');
  ann.send({ type: 'pick', game: 'coup' });
  ann.send({ type: 'start' });
  assert.equal((await ann.until('state', m => m.game)).game.players.length, 2);
});

test('a room fills up even before a game is picked', async () => {
  const { code } = await newRoom('A', 'B', 'C', 'D', 'E', 'F');
  const guest = await connect();
  guest.send({ type: 'join', code, name: 'G' });
  assert.match((await guest.until('error')).message, /full/);
});

test('players see their own hand and nothing else that is secret', async () => {
  const { clients } = await lobby('Ann', 'Bo', 'Cy');
  clients[0].send({ type: 'start' });
  for (const client of clients) {
    const state = await client.until('state', m => m.game);
    assert.equal(state.game.deck, 9);
    for (const p of state.game.players) {
      assert.equal(p.cards, 2);
      assert.equal(p.hand?.length, p.id === client.id ? 2 : undefined);
    }
    assert.ok(!clients.some(c => JSON.stringify(state).includes(c.token)));
  }
});

test('a whole game can be played, then restarted', async () => {
  const { clients } = await lobby('Ann', 'Bo');
  clients[0].send({ type: 'start' });
  let state = await clients[0].until('state', m => m.game);
  while (state.game.phase.name !== 'over') {
    const { phase, turn, players } = state.game;
    const id = phase.name === 'lose' ? phase.player : turn;
    const target = players.find((p: any) => p.id !== id).id;
    const rich = players.find((p: any) => p.id === id).coins >= 7;
    const move = phase.name === 'lose' ? { type: 'lose', card: 0 }
      : { type: 'action', ...(rich ? { action: 'coup', target } : { action: 'income' }) };
    clients.find(c => c.id === id)!.send({ type: 'move', move });
    state = await clients[0].until('state');
  }
  clients[0].send({ type: 'start' });
  assert.equal((await clients[0].until('state')).game.phase.name, 'action');
});

test('a token gets a player back into their seat', async () => {
  const { code, clients: [ann, bo] } = await lobby('Ann', 'Bo');
  ann.send({ type: 'start' });
  const { game } = await bo.until('state', m => m.game);
  bo.socket.close();
  await ann.until('state', m => m.players.some((p: any) => !p.online));

  const back = await connect();
  back.send({ type: 'rejoin', code, token: 'wrong' });
  assert.match((await back.until('error')).message, /no longer/);
  back.send({ type: 'rejoin', code, token: bo.token });
  const state = await back.until('state');
  assert.equal(state.you, bo.id);
  assert.deepEqual(state.game, game);

  const tab = await connect();
  tab.send({ type: 'rejoin', code, token: bo.token });
  const [closeCode] = await once(back.socket, 'close');
  assert.equal(closeCode, 4000);
  assert.ok((await tab.until('state')).players.every((p: any) => p.online));
});

test('only the host can start and remove players', async () => {
  const { code, clients: [ann, bo, cy] } = await lobby('Ann', 'Bo', 'Cy');
  bo.send({ type: 'start' });
  assert.match((await bo.until('error')).message, /Only the host/);
  bo.send({ type: 'remove', player: cy.id });
  assert.match((await bo.until('error')).message, /Only the host/);

  ann.send({ type: 'start' });
  await ann.until('state', m => m.game);
  ann.send({ type: 'remove', player: cy.id });
  await cy.until('left');
  const state = await ann.until('state', m => m.players.length === 2);
  const gone = state.game.players.find((p: any) => p.id === cy.id);
  assert.deepEqual([gone.name, gone.cards], ['Cy', 0]);
  cy.send({ type: 'rejoin', code, token: cy.token });
  assert.match((await cy.until('error')).message, /no longer/);

  ann.send({ type: 'leave' });
  const last = await bo.until('state', m => m.players.length === 1);
  assert.equal(last.host, bo.id);
  assert.deepEqual(last.game.phase, { name: 'over', winner: bo.id });
});

test('the clock decides for players who take too long', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { clients } = await lobby('Ann', 'Bo', 'Cy');
    const [ann] = clients;
    ann.send({ type: 'start' });
    const start = await ann.until('state', m => m.game);
    assert.deepEqual(start.clock, { total: 20_000, left: 20_000 });
    mock.timers.tick(20_000);
    const next = await ann.until('state');
    assert.notEqual(next.game.turn, start.game.turn);
    assert.equal(next.game.players.find((p: any) => p.id === start.game.turn).coins, 3);

    // One answer does not restart the clock for the others.
    clients.find(c => c.id === next.game.turn)!.send({ type: 'move', move: { type: 'action', action: 'tax' } });
    const claim = await ann.until('state');
    assert.deepEqual(claim.clock, { total: 20_000, left: 20_000 });
    mock.timers.tick(15_000);
    clients.find(c => c.id === claim.game.phase.waiting[0])!.send({ type: 'move', move: { type: 'pass' } });
    assert.deepEqual((await ann.until('state')).clock, { total: 20_000, left: 5_000 });
    mock.timers.tick(5_000);
    assert.equal((await ann.until('state')).game.phase.name, 'action');
  } finally {
    mock.timers.reset();
  }
});

test('the host can change the timer or turn it off before a game', async () => {
  const { clients: [ann, bo] } = await lobby('Ann', 'Bo');
  bo.send({ type: 'turnTimer', seconds: 0 });
  assert.match((await bo.until('error')).message, /Only the host/);
  for (const [type, seconds] of [['turnTimer', 60], ['turnTimer', '10'], ['claimTimer', 10]]) { // Coup has no claim timer
    ann.send({ type, seconds });
    assert.match((await ann.until('error')).message, /Choose a time/);
  }
  ann.send({ type: 'turnTimer', seconds: 10 });
  const { turnTimer, claimTimer } = await ann.until('state', m => m.turnTimer.seconds === 10);
  assert.deepEqual([turnTimer.choices, claimTimer], [[0, 10, 15, 20, 25, 30], undefined]);
  ann.send({ type: 'turnTimer', seconds: 0 });
  await ann.until('state', m => m.turnTimer.seconds === 0);
  ann.send({ type: 'start' });
  assert.equal((await ann.until('state', m => m.game)).clock, undefined);
  ann.send({ type: 'turnTimer', seconds: 10 });
  assert.match((await ann.until('error')).message, /already started/);
});

/** A game that counts its rounds and remembers everyone who ever played. Moves just set the phase. */
interface Tally { round: number; everyone: string[]; phase: 'turn' | 'claims' | 'over' }
const tally: Game<Tally, { phase: Tally['phase'] }> = {
  maxPlayers: 4,
  turnTimer: { choices: [0, 60, 120], default: 60 },
  claimTimer: { choices: [5, 10], default: 10 },
  newGame: (players, previous) => ({
    round: (previous?.round ?? 0) + 1,
    everyone: [...new Set([...(previous?.everyone ?? []), ...players])],
    phase: 'turn',
  }),
  apply: (state, _, { phase }) => ({ ...state, phase }),
  timeOut: state => ({ ...state, phase: 'turn' }),
  leave: state => ({ ...state, phase: 'over' }),
  isOver: state => state.phase === 'over',
  decision: state => state.phase,
  claiming: state => state.phase === 'claims',
  view: (state, _, nameOf) => ({ ...state, names: state.everyone.map(nameOf) }),
};

/** A new room where the host has picked the game above. */
async function tallyRoom(...names: string[]) {
  games.tally = tally as Game;
  const room = await newRoom(...names);
  room.clients[0].send({ type: 'pick', game: 'tally' });
  for (const client of room.clients) await client.until('state', m => m.gameId === 'tally');
  return room;
}

test('claims have their own timer, even with the turn timer off', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { clients: [ann, bo] } = await tallyRoom('Ann', 'Bo');
    bo.send({ type: 'claimTimer', seconds: 5 });
    assert.match((await bo.until('error')).message, /Only the host/);
    for (const seconds of [0, 7, '5', undefined]) {
      ann.send({ type: 'claimTimer', seconds });
      assert.match((await ann.until('error')).message, /Choose a time/);
    }
    ann.send({ type: 'turnTimer', seconds: 0 });
    assert.deepEqual((await ann.until('state', m => m.turnTimer.seconds === 0)).claimTimer, { choices: [5, 10], seconds: 10 });
    ann.send({ type: 'claimTimer', seconds: 5 });
    await ann.until('state', m => m.claimTimer.seconds === 5);

    ann.send({ type: 'start' });
    assert.equal((await ann.until('state', m => m.game)).clock, undefined);
    ann.send({ type: 'claimTimer', seconds: 10 });
    assert.match((await ann.until('error')).message, /already started/);
    ann.send({ type: 'move', move: { phase: 'claims' } });
    assert.deepEqual((await ann.until('state')).clock, { total: 5_000, left: 5_000 });
    mock.timers.tick(5_000);
    const after = await ann.until('state');
    assert.deepEqual([after.game.phase, after.clock], ['turn', undefined]);
  } finally {
    mock.timers.reset();
  }
});

test('each game brings its own timers', async () => {
  const { clients: [ann] } = await tallyRoom('Ann');
  const timers = ({ turnTimer, claimTimer }: any) => [turnTimer?.seconds, claimTimer?.seconds];
  ann.send({ type: 'turnTimer', seconds: 120 });
  assert.deepEqual(timers(await ann.until('state')), [120, 10]);
  ann.send({ type: 'pick', game: 'coup' });
  assert.deepEqual(timers(await ann.until('state')), [20, undefined]);
  ann.send({ type: 'pick', game: 'tally' });
  assert.deepEqual(timers(await ann.until('state')), [60, 10]);
  ann.send({ type: 'pick', game: null });
  assert.deepEqual(timers(await ann.until('state')), [undefined, undefined]);
  ann.send({ type: 'turnTimer', seconds: 60 });
  assert.match((await ann.until('error')).message, /Choose a game first/);
});

test('a new game follows on from the last, and still knows who left', async () => {
  const { code, clients: [ann, bo] } = await tallyRoom('Ann', 'Bo');
  ann.send({ type: 'start' });
  await ann.until('state', m => m.game);
  bo.send({ type: 'leave' });
  await ann.until('state', m => m.game?.phase === 'over');

  // Cy comes and goes between games, so never plays.
  const cy = await connect();
  cy.send({ type: 'join', code, name: 'Cy' });
  await cy.until('joined');
  cy.send({ type: 'leave' });
  await cy.until('left');

  const dee = await connect();
  dee.send({ type: 'join', code, name: 'Dee' });
  await dee.until('joined');
  for (const round of [2, 3]) {
    ann.send({ type: 'start' });
    const { game, players } = await ann.until('state', m => m.game?.round === round);
    assert.deepEqual(game.names, ['Ann', 'Bo', 'Dee']);
    assert.equal(players.length, 2);
    ann.send({ type: 'move', move: { phase: 'over' } });
    await ann.until('state', m => m.game.phase === 'over');
  }

  ann.send({ type: 'pick', game: 'tally' });
  await ann.until('state', m => !m.game);
  ann.send({ type: 'start' });
  const { game } = await ann.until('state', m => m.game);
  assert.deepEqual([game.round, game.names], [1, ['Ann', 'Dee']]);
});

test('another player hosts while the host is offline', async () => {
  const { code, clients: [ann, bo] } = await lobby('Ann', 'Bo');
  ann.socket.close();
  await bo.until('state', m => m.host === bo.id);
  const back = await connect();
  back.send({ type: 'rejoin', code, token: ann.token });
  await bo.until('state', m => m.host === ann.id);
});

test('only three rooms can be open at once', async () => {
  const { code } = await lobby('Ann');
  const { clients: [bo] } = await lobby('Bo');
  const extra = await connect();
  extra.send({ type: 'create', name: 'Cy' });
  assert.match((await extra.until('error')).message, /too many rooms/); // leaving the last for someone else
  const cy = await connect('10.0.0.2');
  cy.send({ type: 'create', name: 'Cy' });
  await cy.until('joined');

  const guest = await connect('10.0.0.3');
  guest.send({ type: 'create', name: 'Dee' });
  assert.match((await guest.until('error')).message, /in use/);
  guest.send({ type: 'join', code, name: 'Dee' });
  await guest.until('joined');

  bo.send({ type: 'leave' });
  await bo.until('left');
  bo.send({ type: 'create', name: 'Bo' });
  await bo.until('joined');
});

test('room codes cannot be found by trying them all', async () => {
  const { code, clients: [ann] } = await lobby('Ann');
  const guesser = await connect('10.1.0.1');
  for (let i = 0; i < 20; i++) {
    guesser.send({ type: 'join', code: 'AAAA', name: 'Bo' });
    assert.match((await guesser.until('error')).message, /not found/);
  }
  guesser.send({ type: 'join', code, name: 'Bo' });
  assert.match((await guesser.until('error')).message, /Too many wrong codes/);
  const again = await connect('10.1.0.1');
  again.send({ type: 'join', code, name: 'Bo' });
  assert.match((await again.until('error')).message, /Too many wrong codes/);

  // Rejoining doesn't tell either, and still works for someone at the same address.
  again.send({ type: 'rejoin', code, token: 'wrong' });
  const real = (await again.until('error')).message;
  again.send({ type: 'rejoin', code: 'AAAA', token: 'wrong' });
  assert.equal((await again.until('error')).message, real);
  again.send({ type: 'rejoin', code, token: ann.token });
  await again.until('joined');

  const other = await connect('10.1.0.2');
  other.send({ type: 'join', code, name: 'Bo' });
  await other.until('joined');
});

test('a socket that sends too much is dropped', async () => {
  for (const flood of [(s: WebSocket) => s.send('""'), (s: WebSocket) => s.ping()]) {
    const { socket } = await connect();
    const closed = once(socket, 'close');
    for (let i = 0; i < 200; i++) flood(socket);
    await closed;
  }
});

test('a socket that stops reading is dropped', async () => {
  games.huge = { ...tally, view: (s: Tally, id: string) => ({ text: 'x'.repeat(id === s.everyone[1] ? 1_000_000 : 0) }) } as Game;
  const { clients: [ann, bo] } = await newRoom('Ann', 'Bo');
  ann.send({ type: 'pick', game: 'huge' });
  ann.send({ type: 'start' });
  await bo.until('state', m => m.game);
  bo.socket.pause();
  for (let i = 0; i < 16; i++) {
    ann.send({ type: 'move', move: { phase: 'turn' } });
    await ann.until('state');
  }
  ann.send({ type: 'move', move: { phase: 'over' } });
  await ann.until('state', m => m.players.some((p: any) => !p.online));
  bo.socket.terminate();
});

test('one address can only open so many sockets', async () => {
  for (let i = 0; i < 50; i++) await connect('10.2.0.1');
  await assert.rejects(connect('10.2.0.1'), /429/);
  await connect('10.2.0.2');
  open.splice(open.findIndex(s => s.readyState === WebSocket.CLOSED), 1);
});

test('other sites cannot open sockets', async () => {
  const from = async (origin: string, headers = {}) => {
    const socket = new WebSocket(`ws://localhost:${port}`, { origin, headers });
    await once(socket, 'open');
    socket.terminate();
  };
  await from(`http://localhost:${port}`);
  await from('https://games.example', { 'X-Forwarded-Host': 'games.example' });
  await assert.rejects(from('https://evil.example'), /403/);
  await assert.rejects(from('null'), /403/);
  process.env.SITE_HOST = 'games.example';
  try {
    await from('https://games.example');
  } finally {
    delete process.env.SITE_HOST;
  }
});

test('a bug in a game ends that game, not the server', async () => {
  const log = mock.method(console, 'error', () => {});
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    games.broken = { ...tally, timeOut: () => { throw new Error('Oops'); } } as Game;
    const { clients: [ann, bo] } = await newRoom('Ann', 'Bo');
    ann.send({ type: 'pick', game: 'broken' });
    ann.send({ type: 'start' });
    await bo.until('state', m => m.game);
    mock.timers.tick(60_000);
    const state = await bo.until('state');
    assert.deepEqual([state.gameId, state.game, state.clock, state.players.length], ['broken', undefined, undefined, 2]);
    assert.equal(log.mock.callCount(), 1);
    ann.send({ type: 'start' });
    await bo.until('state', m => m.game);
  } finally {
    mock.timers.reset();
    log.mock.restore();
  }
});

test('history is only sent when it changes, or to someone who just arrived', async () => {
  games.chronicle = { ...tally, history: (s: Tally) => s.everyone } as Game;
  const { code, clients: [ann, bo] } = await newRoom('Ann', 'Bo');
  ann.send({ type: 'pick', game: 'chronicle' });
  ann.send({ type: 'start' });
  assert.equal((await bo.until('state', m => m.game)).history.length, 2);
  ann.send({ type: 'move', move: { phase: 'claims' } });
  assert.ok(!('history' in await bo.until('state')));

  const back = await connect();
  back.send({ type: 'rejoin', code, token: bo.token });
  assert.equal((await back.until('state')).history.length, 2);
  await ann.until('state', m => m.game?.phase === 'claims');
  ann.send({ type: 'move', move: { phase: 'over' } });
  ann.send({ type: 'start' });
  const next = await ann.until('state', m => m.game.round === 2);
  assert.equal(next.history.length, 2);
});

test('bad requests get an error and change nothing', async () => {
  const { code, clients: [ann] } = await lobby('Ann');
  ann.send({ type: 'start' });
  assert.match((await ann.until('error')).message, /2-6/);
  ann.send({ type: 'move', move: { type: 'pass' } });
  assert.match((await ann.until('error')).message, /not started/);
  ann.socket.send('not json');
  await ann.until('error');
  ann.socket.send('null');
  await ann.until('error');

  const guest = await connect();
  for (const [message, error] of [
    [{ type: 'start' }, /Join a room/],
    [{ type: 'join', code: 'AAAA', name: 'Bo' }, /not found/],
    [{ type: 'join', code, name: '  ' }, /Enter a name/],
    [{ type: 'join', code, name: 'ann' }, /taken/],
  ] as const) {
    guest.send(message);
    assert.match((await guest.until('error')).message, error);
  }
});

test('browsers only download files again once they change', async () => {
  const first = await fetch(`http://localhost:${port}/`);
  assert.match(first.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
  assert.equal(first.headers.get('x-content-type-options'), 'nosniff');
  const etag = first.headers.get('etag')!;
  const ask = (tag: string) => fetch(`http://localhost:${port}/`, { headers: { 'If-None-Match': tag } });
  assert.equal((await ask(etag)).status, 304);
  assert.equal((await ask(`W/${etag}`)).status, 304); // proxies that compress weaken it
  const changed = await ask('"old"');
  assert.deepEqual([changed.status, await changed.text()], [200, await first.text()]);
});

test('files in public/ are served, and nothing outside it', async () => {
  for (const path of ['/', '/shell.js', '/games/coup/client.js', '/games/mahjong/client.js', '/assets/coup/duke.svg', '/assets/entrance.jpg']) {
    assert.equal((await fetch(`http://localhost:${port}${path}`)).status, 200);
  }
  for (const path of ['/..%2fpackage.json', '/%2e%2e/src/server.ts', '/..%5cpackage.json', '/games/..%2f..%2fpackage.json', '/games/%2e%2e/%2e%2e/src/server.ts', '/games//shell.js', '/games/coup', '/missing.html']) {
    assert.equal((await fetch(`http://localhost:${port}${path}`)).status, 404);
  }
});
