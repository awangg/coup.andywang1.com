import { createHash, randomInt, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { addressOf, isOurs } from './address.ts';
import type { Game } from './game.ts';
import { games } from './games/index.ts';

const PING_MS = 30_000;
const MAX_ROOMS = 3;
const MAX_ROOMS_EACH = 2; // per address, so nobody can take every room
const MAX_SOCKETS_EACH = 50; // per address, which a whole household may share
const MAX_WRONG_CODES = 20; // per address and minute, so codes can't be found by trying them all
const MESSAGE_BURST = 100; // how many messages a socket can send at once
const MESSAGES_PER_SECOND = 20; // and how fast it can go on
const MAX_UNREAD = 1_000_000; // bytes waiting for a socket that isn't reading them
const IDLE_ROOM_MS = 10 * 60_000; // short, because an abandoned room takes up a place
const MAX_GONE = 50; // how many players who left a room keeps the names of
const MAX_SEATS = Math.max(...Object.values(games).map(g => g.maxPlayers)); // until a game is picked
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, so no accidental words

interface Seat {
  id: string; // public
  token: string; // secret: lets this browser rejoin
  name: string;
  socket?: WebSocket;
  played?: boolean; // since the game was picked, so its state may mention them
  gone?: boolean; // left after playing; kept so the game can still show their name
  history?: unknown; // the last one sent to this socket
}

interface Room {
  code: string;
  creator: string; // their address
  seats: Seat[];
  gameId?: string; // a key of games, once the host has picked one
  state?: unknown; // of the current or last game, so only set if gameId is; change it with setState
  turnTimer?: number; // in seconds, from the game's choices, like claimTimer; 0 is off
  claimTimer?: number;
  clock?: { total: number; endsAt: number; timeout: NodeJS.Timeout }; // in ms
  idleSince?: number;
}

type Message =
  | { type: 'create'; name: string }
  | { type: 'join'; code: string; name: string }
  | { type: 'rejoin'; code: string; token: string }
  | { type: 'pick'; game: string | null } // null goes back to choosing
  | { type: 'start' }
  | { type: 'turnTimer' | 'claimTimer'; seconds: number }
  | { type: 'remove'; player: string }
  | { type: 'leave' }
  | { type: 'move'; move: unknown };

const rooms = new Map<string, Room>();
const seated = new Map<WebSocket, { room: Room; seat: Seat }>();
const addresses = new WeakMap<WebSocket, string>();
const wrongCodes = new Map<string, number>(); // by address, in the current minute

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function send(socket: WebSocket | undefined, message: object) {
  if (socket && socket.bufferedAmount > MAX_UNREAD) socket.terminate();
  else socket?.send(JSON.stringify(message));
}
const active = (room: Room) => room.seats.filter(s => !s.gone);
const gameOf = (room: Room): Game | undefined => room.gameId === undefined ? undefined : games[room.gameId];
const playing = (room: Room) => room.state !== undefined && !gameOf(room)!.isOver(room.state);

/** The longest-seated player who is online, so a room never gets stuck without a host. */
const hostOf = (room: Room) => active(room).find(s => s.socket) ?? active(room)[0];

function setState(room: Room, state: unknown) {
  const game = gameOf(room)!;
  const same = room.state !== undefined && game.decision(room.state) === game.decision(state);
  room.state = state;
  if (same) return;
  stopClock(room);
  const seconds = game.claiming?.(state) ? room.claimTimer : room.turnTimer;
  if (!seconds || !playing(room)) return;
  const total = seconds * 1000;
  const timeout = setTimeout(() => guard(room, () => {
    setState(room, game.timeOut(room.state));
    broadcast(room);
  }), total).unref();
  room.clock = { total, endsAt: Date.now() + total, timeout };
}

function stopClock(room: Room) {
  clearTimeout(room.clock?.timeout);
  room.clock = undefined;
}

/** Runs something no player asked for. If a bug in the game makes it fail, only that game ends, not the whole server. */
function guard(room: Room, run: () => void) {
  try {
    run();
  } catch (error) {
    console.error(`${room.gameId} failed:`, error);
    backToLobby(room);
    broadcast(room);
  }
}

function backToLobby(room: Room) {
  stopClock(room);
  room.state = undefined;
  room.seats = active(room);
  for (const s of room.seats) s.played = false;
}

function deleteRoom(room: Room) {
  stopClock(room);
  rooms.delete(room.code);
}

/** One of the game's timers, for the host to change, if a game is picked and has it. */
function timerOf(room: Room, type: 'turnTimer' | 'claimTimer') {
  const timer = gameOf(room)?.[type];
  return timer && { choices: timer.choices, seconds: room[type] };
}

/** Everything one player may see: no tokens, and only their own view of the game. */
function view(room: Room, seat: Seat) {
  const { state, clock } = room;
  return {
    type: 'state',
    code: room.code,
    you: seat.id,
    host: hostOf(room).id,
    players: active(room).map(s => ({ id: s.id, name: s.name, online: !!s.socket })),
    turnTimer: timerOf(room, 'turnTimer'),
    claimTimer: timerOf(room, 'claimTimer'),
    clock: clock && { total: clock.total, left: clock.endsAt - Date.now() }, // not a time of day, since devices disagree on it
    gameId: room.gameId,
    game: state === undefined ? undefined : gameOf(room)!.view(state, seat.id, id => room.seats.find(s => s.id === id)?.name ?? 'Someone'),
  };
}

function broadcast(room: Room) {
  const history = room.state === undefined ? undefined : gameOf(room)!.history?.(room.state);
  for (const seat of active(room)) {
    send(seat.socket, { ...view(room, seat), ...(history !== seat.history && { history }) });
    seat.history = history;
  }
}

function sit(socket: WebSocket, room: Room, seat: Seat) {
  seat.socket = socket;
  seat.history = undefined;
  seated.set(socket, { room, seat });
  send(socket, { type: 'joined', code: room.code, token: seat.token });
  broadcast(room);
}

function addSeat(socket: WebSocket, room: Room, name: unknown) {
  const clean = String(name ?? '').trim().slice(0, 20);
  check(clean, 'Enter a name');
  check(!playing(room), 'That game has already started');
  check(active(room).length < (gameOf(room)?.maxPlayers ?? MAX_SEATS), 'That room is full');
  check(!active(room).some(s => s.name.toLowerCase() === clean.toLowerCase()), 'That name is taken');
  const seat: Seat = { id: randomUUID(), token: randomUUID(), name: clean };
  room.seats.push(seat);
  rooms.set(room.code, room);
  sit(socket, room, seat);
}

function removeSeat(room: Room, seat: Seat) {
  if (seat.played) {
    seat.gone = true;
    if (playing(room)) setState(room, gameOf(room)!.leave(room.state, seat.id));
  } else {
    room.seats = room.seats.filter(s => s !== seat);
  }
  if (seat.socket) seated.delete(seat.socket);
  send(seat.socket, { type: 'left' });
  seat.socket = undefined;
  if (active(room).length) broadcast(room);
  else deleteRoom(room);
}

function newCode(): string {
  const code = Array.from({ length: 4 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
  return rooms.has(code) ? newCode() : code;
}

const findRoom = (code: unknown) => rooms.get(String(code).trim().toUpperCase());

function handle(socket: WebSocket, message: Message) {
  const here = seated.get(socket);

  if (!here) {
    const address = addresses.get(socket)!;
    switch (message.type) {
      case 'create':
        check(rooms.size < MAX_ROOMS, 'Every room is in use. Try again later');
        check([...rooms.values()].filter(r => r.creator === address).length < MAX_ROOMS_EACH, 'You have too many rooms open. Close one first');
        return addSeat(socket, { code: newCode(), creator: address, seats: [] }, message.name);
      case 'join': {
        const wrong = wrongCodes.get(address) ?? 0;
        check(wrong < MAX_WRONG_CODES, 'Too many wrong codes. Try again in a minute');
        const room = findRoom(message.code);
        if (!room) wrongCodes.set(address, wrong + 1);
        check(room, 'Room not found');
        return addSeat(socket, room, message.name);
      }
      case 'rejoin': {
        // Not limited, since a refusal makes the browser forget its seat. So it must not tell whether the room exists.
        const room = findRoom(message.code);
        const seat = room && active(room).find(s => s.token === message.token);
        check(seat, 'You are no longer in that room');
        if (seat.socket) {
          seated.delete(seat.socket);
          seat.socket.close(4000, 'Opened in another tab');
        }
        return sit(socket, room, seat);
      }
    }
    throw new Error('Join a room first');
  }

  const { room, seat } = here;
  switch (message.type) {
    case 'pick': {
      check(seat === hostOf(room), 'Only the host can choose the game');
      check(!playing(room), 'The game has already started');
      const id = message.game;
      if (id !== null) {
        check(typeof id === 'string' && Object.hasOwn(games, id), 'Choose a game from the list');
        check(active(room).length <= games[id].maxPlayers, 'There are too many players for that game');
      }
      room.gameId = id ?? undefined;
      room.turnTimer = gameOf(room)?.turnTimer.default;
      room.claimTimer = gameOf(room)?.claimTimer?.default;
      backToLobby(room); // if a game just ended
      return broadcast(room);
    }
    case 'start':
      check(seat === hostOf(room), 'Only the host can start the game');
      check(!playing(room), 'The game has already started');
      check(room.gameId !== undefined, 'Choose a game first');
      setState(room, gameOf(room)!.newGame(active(room).map(s => s.id), room.state));
      room.seats = [...room.seats.filter(s => s.gone).slice(-MAX_GONE), ...active(room)];
      for (const s of active(room)) s.played = true;
      return broadcast(room);
    case 'turnTimer':
    case 'claimTimer':
      check(seat === hostOf(room), 'Only the host can change the timer');
      check(!playing(room), 'The game has already started');
      check(room.gameId !== undefined, 'Choose a game first');
      check(gameOf(room)![message.type]?.choices.includes(message.seconds), 'Choose a time from the list');
      room[message.type] = message.seconds;
      return broadcast(room);
    case 'remove': {
      check(seat === hostOf(room), 'Only the host can remove players');
      const target = active(room).find(s => s.id === message.player);
      check(target && target !== seat, 'Choose another player');
      return removeSeat(room, target);
    }
    case 'leave':
      return removeSeat(room, seat);
    case 'move':
      check(room.state !== undefined, 'The game has not started');
      check(message.move && typeof message.move === 'object', 'Invalid move');
      setState(room, gameOf(room)!.apply(room.state, seat.id, message.move));
      return broadcast(room);
  }
  throw new Error('You are already in a room');
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
};

interface File { body: Buffer; etag: string }
const files = new Map<string, { version: string; file: Promise<File> }>(); // everything served so far, so that slow downloads share one copy

/** Reads a file in public/, unless it is unchanged since last time. */
async function load(name: string): Promise<File> {
  const url = new URL(`../public/${name}`, import.meta.url);
  const { mtimeMs, size } = await stat(url);
  const version = `${mtimeMs} ${size}`;
  const known = files.get(name);
  if (known?.version === version) return known.file;
  const file = readFile(url).then(body => ({ body, etag: `"${createHash('sha256').update(body).digest('base64url')}"` }));
  files.set(name, { version, file }); // before it is read, so that requests at the same time share it too
  file.catch(() => files.delete(name));
  return file;
}

// Only our own scripts, styles, images and sockets, and no showing the site inside another.
const PAGE_POLICY = "default-src 'self'; base-uri 'none'; object-src 'none'; form-action 'self'; frame-ancestors 'none'";

export const server = createServer(async (req, res) => {
  const path = req.url!.split('?')[0];
  const file = path === '/' ? 'index.html' : path.slice(1);
  const type = TYPES[extname(file)];
  try {
    // Only plain file and folder names, and folder names have no dots, so path traversal is impossible.
    check(type && /^([\w-]+\/)*[\w-]+\.\w+$/.test(file), 'Not found');
    const { body, etag } = await load(file);
    res.setHeader('Cache-Control', 'no-cache'); // browsers keep a copy, but ask whether it has changed
    res.setHeader('ETag', etag);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (type.startsWith('text/html')) res.setHeader('Content-Security-Policy', PAGE_POLICY);
    if (req.headers['if-none-match']?.includes(etag)) res.writeHead(304).end();
    else res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length }).end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
});

const sockets = new WebSocketServer({
  server,
  maxPayload: 4096,
  verifyClient: ({ req }, done) => {
    if (!isOurs(req)) return done(false, 403);
    const address = addressOf(req);
    done([...sockets.clients].filter(s => addresses.get(s) === address).length < MAX_SOCKETS_EACH, 429);
  },
});
const unanswered = new WeakSet<WebSocket>();

/** Returns a function that takes one message from a socket's allowance, and is false once it has run out. */
function allowance() {
  let left = MESSAGE_BURST;
  let since = performance.now();
  return () => {
    const now = performance.now();
    left = Math.min(MESSAGE_BURST, left + (now - since) / 1000 * MESSAGES_PER_SECOND);
    since = now;
    return left >= 1 && !!left--;
  };
}

let warned = false;

sockets.on('connection', (socket, req) => {
  addresses.set(socket, addressOf(req));
  if (req.headers['x-forwarded-for'] && !process.env.TRUST_PROXY && !warned) {
    warned = true;
    console.warn('This seems to be behind a proxy. Set TRUST_PROXY, or everyone shares the limits that are per person');
  }
  const allowed = allowance();
  socket.on('ping', () => { if (!allowed()) socket.terminate(); }); // ws answers these, so they count too
  socket.on('error', () => {}); // 'close' always follows
  socket.on('pong', () => unanswered.delete(socket));
  socket.on('message', data => {
    if (!allowed()) return socket.terminate();
    try {
      handle(socket, JSON.parse(data.toString()));
    } catch (error) {
      send(socket, { type: 'error', message: (error as Error).message });
    }
  });
  socket.on('close', () => {
    const here = seated.get(socket);
    if (!here) return;
    seated.delete(socket);
    here.seat.socket = undefined;
    guard(here.room, () => broadcast(here.room));
  });
});

setInterval(() => {
  for (const socket of sockets.clients) {
    if (unanswered.has(socket)) {
      socket.terminate();
    } else {
      unanswered.add(socket);
      socket.ping();
    }
  }
  for (const room of rooms.values()) {
    if (room.seats.some(s => s.socket)) room.idleSince = undefined;
    else if (Date.now() - (room.idleSince ??= Date.now()) > IDLE_ROOM_MS) deleteRoom(room);
  }
}, PING_MS).unref();

setInterval(() => wrongCodes.clear(), 60_000).unref();

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, () => console.log(`Listening on http://localhost:${port}`));
}
