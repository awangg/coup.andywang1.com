import { random as secure } from '../../random.ts';
import { score } from './score.ts';
import { TILES, isSame, isStraight, kindOf, wildAfter } from './tiles.ts';
import type { Event, Kind, Meld, Move, Result, Score, Source, Tile } from './types.ts';

// The rules are in RULES.md. One State is one hand; the scores carry over from the hand before.

export interface Player {
  id: string;
  hand: Tile[]; // secret
  melds: Meld[];
  gone: boolean; // left, so the engine passes and discards for them
}

/** A valid answer to a discard. Secret until the window closes. */
export type Answer = Extract<Move, { type: 'chi' | 'peng' | 'gang' | 'hu' | 'pass' }>;

export type Phase =
  | { name: 'pickDie' }
  | { name: 'turn' }
  /** When robbing, the tile is still in the hand of `from`, who is adding it to a peng. */
  | { name: 'claims'; tile: Tile; from: string; robbing: boolean; answers: Record<string, Answer> }
  | { name: 'over'; result?: Result };

export interface State {
  players: Player[]; // in turn order, going right
  dealer: number; // index into players
  turn: number; // index into players; during claims, whoever discarded
  dice: [number, number];
  die?: 0 | 1;
  flipped?: Tile;
  wild?: Kind;
  discards: Tile[]; // everyone's, oldest first. A claimed tile is taken out
  wall: Tile[]; // secret: what is left, in drawing order. Gang replacements come off the end
  start?: number; // the stack drawing started from
  front: number; // tiles taken from each end
  back: number;
  drawn?: Tile; // what the current player just drew; missing if they claimed a tile instead
  gangDraw: boolean; // it replaced a gang
  phase: Phase;
  events: Event[]; // from the last move only
  moves: number;
  scores: { players: string[]; hands: Score[] }; // never modified, only replaced, so that moves need not copy it
}

type Random = () => number;
type Claims = Extract<Phase, { name: 'claims' }>;

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

const roll = (sides: number, random: Random) => Math.floor(random() * sides);

function shuffle<T>(items: T[], random: Random): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = roll(i + 1, random);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export function newGame(ids: string[], previous?: State, random: Random = secure): State {
  check(ids.length >= 3 && ids.length <= 4, 'Mahjong needs 3 or 4 players');
  check(new Set(ids).size === ids.length, 'Player ids must be unique');
  const s: State = {
    players: ids.map(id => ({ id, hand: [], melds: [], gone: false })),
    dealer: nextDealer(ids, previous) ?? roll(ids.length, random),
    turn: 0,
    dice: [1 + roll(6, random), 1 + roll(6, random)],
    discards: [],
    wall: shuffle(Array.from({ length: TILES }, (_, i) => i), random),
    front: 0,
    back: 0,
    gangDraw: false,
    phase: { name: 'pickDie' },
    events: [],
    moves: 0,
    scores: {
      players: [...new Set([...previous?.scores.players ?? [], ...ids])],
      hands: previous?.scores.hands ?? [],
    },
  };
  s.turn = s.dealer;
  return s;
}

/** Skips anyone who has since left the room. Undefined if there is nobody to carry over. */
function nextDealer(ids: string[], previous?: State): number | undefined {
  if (!previous) return;
  const { players, dealer, phase } = previous;
  const winner = phase.name === 'over' && phase.result?.winner;
  const first = !winner || winner === players[dealer].id ? dealer : dealer + 1;
  for (let i = 0; i < players.length; i++) {
    const index = ids.indexOf(players[(first + i) % players.length].id);
    if (index >= 0) return index;
  }
}

/** Returns the state after a move, leaving the input untouched. Throws if the move is illegal. */
export function apply(state: State, playerId: string, move: Move): State {
  const s = next(state);
  const { phase } = s;
  const me = s.players.find(p => p.id === playerId);
  check(phase.name !== 'over', 'The hand is over');
  check(me && !me.gone, 'You are not in this game');

  if (phase.name === 'claims') {
    answer(s, phase, me, move);
  } else {
    check(me === s.players[s.turn], 'It is not your turn');
    if (phase.name === 'pickDie') {
      check(move.type === 'pickDie' && (move.die === 0 || move.die === 1), 'Choose one of the dice');
      deal(s, move.die);
    } else if (move.type === 'discard') {
      discard(s, move.tile);
    } else if (move.type === 'gang') {
      gang(s, me, move.tiles);
    } else {
      check(move.type === 'hu', 'Choose a tile to discard');
      check(s.drawn !== undefined, 'You can only hu on a tile you drew, or as you claim one');
      const result = win(s, me, s.drawn, { type: 'draw', gang: s.gangDraw });
      if (result) finish(s, result);
      else s.events.push({ type: 'falseHu', player: me.id });
    }
  }
  autoPlay(s);
  return s;
}

/** Makes the default choice for whoever the game is waiting on. */
export function timeOut(state: State): State {
  if (state.phase.name === 'over') return state;
  const s = next(state);
  defaultMove(s);
  autoPlay(s);
  return s;
}

/** Plays on without someone. They still pay if they lose. */
export function leave(state: State, playerId: string): State {
  const s = next(state);
  const me = s.players.find(p => p.id === playerId);
  if (!me || me.gone || s.phase.name === 'over') return state;
  me.gone = true;
  if (s.phase.name === 'claims') delete s.phase.answers[me.id];
  autoPlay(s);
  return s;
}

// The helpers below modify the copy that next() made.

const next = ({ scores, ...rest }: State): State => ({ ...structuredClone(rest), scores, events: [], moves: rest.moves + 1 });

/** Plays for anyone who left, until the game needs someone who is still here. */
function autoPlay(s: State) {
  while (s.phase.name !== 'over') {
    const { phase } = s;
    const waiting = phase.name === 'claims'
      ? s.players.some(p => p.id !== phase.from && !p.gone && !phase.answers[p.id])
      : !s.players[s.turn].gone;
    if (waiting) return;
    defaultMove(s);
  }
}

function defaultMove(s: State) {
  if (s.phase.name === 'pickDie') return deal(s, 0);
  if (s.phase.name === 'claims') return resolve(s, s.phase);
  const me = s.players[s.turn];
  const ok = (tile: Tile) => kindOf(tile) !== s.wild;
  const tile = s.drawn !== undefined && ok(s.drawn) ? s.drawn : me.hand.findLast(ok);
  if (tile !== undefined) return discard(s, tile);
  // Two wilds beside four sets cannot be discarded, but always win.
  finish(s, win(s, me, s.drawn!, { type: 'draw', gang: s.gangDraw })!);
}

function deal(s: State, die: 0 | 1) {
  const count = s.players.length;
  const give = (i: number, tiles: number) => s.players[(s.dealer + i) % count].hand.push(...s.wall.splice(0, tiles));
  s.die = die;
  s.start = (s.dice[0] + s.dice[1] - 1) % 4 * 17 + s.dice[die];
  for (const tiles of [4, 4, 4, 1]) for (let i = 0; i < count; i++) give(i, tiles);
  give(0, 1);
  s.drawn = s.players[s.dealer].hand.at(-1);
  s.flipped = s.wall.shift()!;
  s.wild = wildAfter(kindOf(s.flipped));
  s.front = TILES - s.wall.length;
  s.phase = { name: 'turn' };
  s.events.push({ type: 'deal', player: s.players[s.dealer].id });
}

/** Draws for the current player. The wall must not be empty. */
function draw(s: State, replacesGang: boolean) {
  const me = s.players[s.turn];
  s.drawn = replacesGang ? s.wall.pop()! : s.wall.shift()!;
  if (replacesGang) s.back++;
  else s.front++;
  s.gangDraw = replacesGang;
  me.hand.push(s.drawn);
  s.phase = { name: 'turn' };
  s.events.push({ type: 'draw', player: me.id });
}

function discard(s: State, tile: Tile) {
  const me = s.players[s.turn];
  check(me.hand.includes(tile), 'Choose a tile from your hand');
  check(kindOf(tile) !== s.wild, 'You cannot discard a wild tile');
  take(me, [tile]);
  s.discards.push(tile);
  s.events.push({ type: 'discard', player: me.id, tile });
  openClaims(s, tile, false);
}

function openClaims(s: State, tile: Tile, robbing: boolean) {
  s.phase = { name: 'claims', tile, from: s.players[s.turn].id, robbing, answers: {} };
  s.drawn = undefined;
  s.gangDraw = false;
}

/** A gang on your own turn: four you hold, or the fourth tile of your own peng. */
function gang(s: State, me: Player, tiles: Tile[]) {
  checkTiles(s, me, tiles);
  check(s.wall.length, 'There is no tile left to replace a gang');
  if (tiles.length === 1) {
    check(pengOf(me, tiles[0]), 'You have no peng of that tile');
    return openClaims(s, tiles[0], true);
  }
  check(tiles.length === 4 && isSame(tiles), 'Choose four of the same tile, or one to add to your peng');
  take(me, tiles);
  show(s, me, { type: 'gang', tiles });
  draw(s, true);
}

const pengOf = (p: Player, tile: Tile) => p.melds.find(m => m.type === 'peng' && kindOf(m.tiles[0]) === kindOf(tile));

function answer(s: State, phase: Claims, me: Player, move: Move) {
  const { tile, from, robbing } = phase;
  check(me.id !== from, 'Wait for the other players to answer');
  check(!phase.answers[me.id], 'You have already answered');
  switch (move.type) {
    case 'pass':
      phase.answers[me.id] = { type: 'pass' };
      return;
    case 'hu':
      if (win(s, me, tile, { type: robbing ? 'robbed' : 'discard', from })) phase.answers[me.id] = { type: 'hu' };
      else s.events.push({ type: 'falseHu', player: me.id });
      return;
    case 'chi':
    case 'peng':
    case 'gang': {
      const { type, tiles } = move;
      check(!robbing, 'You can only hu on this tile');
      checkTiles(s, me, tiles);
      const size = type === 'gang' ? 3 : 2;
      check(tiles.length === size, `Choose ${size} tiles from your hand`);
      if (type === 'chi') {
        check(me === s.players[(s.turn + 1) % s.players.length], 'Only the next player can chi');
        check(isStraight([...tiles, tile]), 'Those tiles do not make a straight');
      } else {
        check(isSame([...tiles, tile]), 'Those tiles do not match');
      }
      if (type === 'gang') check(s.wall.length, 'There is no tile left to replace a gang');
      else check(me.hand.some(t => !tiles.includes(t) && kindOf(t) !== s.wild), 'That would leave you nothing to discard');
      phase.answers[me.id] = { type, tiles };
      return;
    }
    default:
      check(false, 'Claim the tile or pass');
  }
}

/** Closes the claim window. Anyone who has not answered passes. */
function resolve(s: State, { tile, from, robbing, answers }: Claims) {
  const count = s.players.length;
  const discarder = s.players[s.turn];
  const right = Array.from({ length: count - 1 }, (_, i) => s.players[(s.turn + 1 + i) % count]);
  const first = (...types: Answer['type'][]) => right.find(p => types.includes(answers[p.id]?.type));

  const winner = first('hu');
  if (winner) {
    const result = win(s, winner, tile, { type: robbing ? 'robbed' : 'discard', from })!;
    if (robbing) take(discarder, [tile]);
    else s.discards.pop();
    winner.hand.push(tile);
    return finish(s, result);
  }

  if (robbing) { // nobody did, so the gang goes ahead
    const meld = pengOf(discarder, tile)!;
    take(discarder, [tile]);
    meld.type = 'gang';
    meld.tiles.push(tile);
    s.events.push({ type: 'claim', player: discarder.id, meld: structuredClone(meld) });
    return draw(s, true);
  }

  const claimant = first('peng', 'gang') ?? first('chi');
  if (claimant) {
    const { type, tiles } = answers[claimant.id] as Extract<Answer, { tiles: Tile[] }>;
    s.discards.pop();
    take(claimant, tiles);
    show(s, claimant, { type, tiles: [...tiles, tile].sort((a, b) => a - b), from });
    s.turn = s.players.indexOf(claimant);
    s.phase = { name: 'turn' };
    if (type === 'gang') draw(s, true);
    return;
  }

  if (!s.wall.length) {
    s.events.push({ type: 'exhausted' });
    return finish(s);
  }
  s.turn = (s.turn + 1) % count;
  draw(s, false);
}

function checkTiles(s: State, me: Player, tiles: unknown): asserts tiles is Tile[] {
  check(Array.isArray(tiles) && tiles.length && new Set(tiles).size === tiles.length && tiles.every(t => me.hand.includes(t)),
    'Choose tiles from your hand');
  check(tiles.every(t => kindOf(t) !== s.wild), 'Wild tiles can only be used to hu');
}

function take(p: Player, tiles: Tile[]) {
  p.hand = p.hand.filter(t => !tiles.includes(t));
}

function show(s: State, p: Player, meld: Meld) {
  p.melds.push(meld);
  s.events.push({ type: 'claim', player: p.id, meld: structuredClone(meld) });
}

/** What they win with this tile, or undefined if it does not win. */
function win(s: State, p: Player, tile: Tile, source: Source): Result | undefined {
  return score({
    winner: p.id,
    dealer: s.players[s.dealer].id,
    players: s.players.map(({ id, melds }) => ({ id, melds })),
    hand: source.type === 'draw' ? p.hand : [...p.hand, tile],
    tile,
    wild: s.wild!,
    source,
  });
}

/** Ends the hand, with no result if the wall ran out. */
function finish(s: State, result?: Result) {
  const points = Object.fromEntries(s.players.map(p => [p.id, 0]));
  for (const { player, total } of result?.payments ?? []) {
    points[player] -= total;
    points[result!.winner] += total;
  }
  if (result) s.events.push({ type: 'hu', player: result.winner });
  const hand = { dealer: s.players[s.dealer].id, ...(result && { result }), points };
  s.scores = { ...s.scores, hands: [...s.scores.hands, hand] };
  s.drawn = undefined;
  s.phase = { name: 'over', ...(result && { result }) };
}
