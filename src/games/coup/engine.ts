import { random as secure } from '../../random.ts';

export const ROLES = ['duke', 'assassin', 'captain', 'ambassador', 'contessa'] as const;
export type Role = (typeof ROLES)[number];
export type Action = 'income' | 'foreignAid' | 'coup' | 'tax' | 'assassinate' | 'steal' | 'exchange';

interface Rule {
  role?: Role; // the claim others may challenge
  cost?: number;
  targeted?: boolean;
  blockedBy?: Role[]; // by the target, or by anyone if untargeted
}

export const ACTIONS: Record<Action, Rule> = {
  income: {},
  foreignAid: { blockedBy: ['duke'] },
  coup: { cost: 7, targeted: true },
  tax: { role: 'duke' },
  assassinate: { role: 'assassin', cost: 3, targeted: true, blockedBy: ['contessa'] },
  steal: { role: 'captain', targeted: true, blockedBy: ['captain', 'ambassador'] },
  exchange: { role: 'ambassador' },
};

export interface Player {
  id: string;
  coins: number;
  hand: Role[]; // secret
  lost: Role[]; // face up
}

/** Where to continue once a card has been lost. */
type Step = 'block' | 'resolve' | 'end';

export type Phase =
  | { name: 'action' }
  | { name: 'challenge' | 'block' | 'challengeBlock'; waiting: string[] }
  | { name: 'lose'; player: string; then: Step }
  | { name: 'exchange' } // the actor's two drawn cards are the last two in their hand
  | { name: 'over'; winner: string };

export interface State {
  players: Player[];
  deck: Role[]; // secret
  turn: number; // index into players
  phase: Phase;
  pending?: { action: Action; target?: string; block?: { by: string; role: Role } };
}

export type Move =
  | { type: 'action'; action: Action; target?: string }
  | { type: 'pass' }
  | { type: 'challenge' }
  | { type: 'block'; role: Role }
  | { type: 'lose'; card: number } // index into hand
  | { type: 'exchange'; keep: number[] } // indexes into hand
  | { type: 'forfeit' }; // legal at any time

type Random = () => number;

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function shuffle<T>(items: T[], random: Random): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export const alive = (p: Player) => p.hand.length > 0;
const find = (s: State, id?: string) => s.players.find(p => p.id === id);
const others = (s: State, id: string) => s.players.filter(p => alive(p) && p.id !== id).map(p => p.id);

export function newGame(ids: string[], random: Random = secure): State {
  check(ids.length >= 2 && ids.length <= 6, 'Coup needs 2-6 players');
  check(new Set(ids).size === ids.length, 'Player ids must be unique');
  const deck = shuffle([...ROLES, ...ROLES, ...ROLES], random);
  const players = ids.map(id => ({ id, coins: 2, hand: deck.splice(-2), lost: [] }));
  return { players, deck, turn: Math.floor(random() * ids.length), phase: { name: 'action' } };
}

/** Returns the state after a move, leaving the input untouched. Throws if the move is illegal. */
export function apply(state: State, playerId: string, move: Move, random: Random = secure): State {
  const s = structuredClone(state);
  const { phase, pending } = s;
  const actor = s.players[s.turn];
  const me = find(s, playerId);
  check(phase.name !== 'over', 'The game is over');
  check(me && alive(me), 'You are not in this game');

  if (move.type === 'forfeit') {
    forfeit(s, me, random);
    return s;
  }

  switch (phase.name) {
    case 'action': {
      check(me === actor, 'It is not your turn');
      check(move.type === 'action' && Object.hasOwn(ACTIONS, move.action), 'Choose an action');
      const { action, target } = move;
      const { role, cost = 0, targeted } = ACTIONS[action];
      check(me.coins < 10 || action === 'coup', 'With 10 or more coins you must coup');
      check(me.coins >= cost, 'Not enough coins');
      if (targeted) check(target && others(s, me.id).includes(target), 'Choose another player still in the game');
      me.coins -= cost;
      s.pending = targeted ? { action, target } : { action };
      if (role) s.phase = { name: 'challenge', waiting: others(s, me.id) };
      else go(s, 'block');
      break;
    }

    case 'challenge':
    case 'block':
    case 'challengeBlock': {
      check(phase.waiting.includes(me.id), 'You have nothing to respond to');
      const { action, block } = pending!;
      if (move.type === 'pass') {
        pass(s, me.id);
      } else if (phase.name === 'block') {
        check(move.type === 'block' && ACTIONS[action].blockedBy!.includes(move.role), 'That does not block this action');
        pending!.block = { by: me.id, role: move.role };
        s.phase = { name: 'challengeBlock', waiting: others(s, me.id) };
      } else {
        check(move.type === 'challenge', 'Challenge or pass');
        const claimant = block ? find(s, block.by)! : actor;
        const role = block ? block.role : ACTIONS[action].role!;
        const card = claimant.hand.indexOf(role);
        if (card >= 0) {
          // The claim was true: swap the shown card for a new one, and the challenger pays.
          returnToDeck(s, claimant.hand.splice(card, 1), random);
          claimant.hand.push(s.deck.pop()!);
          lose(s, me, block ? 'end' : 'block');
        } else {
          if (!block) actor.coins += ACTIONS[action].cost ?? 0;
          lose(s, claimant, block ? 'resolve' : 'end');
        }
      }
      break;
    }

    case 'lose':
      check(phase.player === me.id, 'Another player is choosing a card to lose');
      check(move.type === 'lose' && isCard(me, move.card), 'Choose a card to lose');
      reveal(me, move.card);
      go(s, phase.then);
      break;

    case 'exchange': {
      check(me === actor, 'Another player is exchanging cards');
      check(move.type === 'exchange' && Array.isArray(move.keep), 'Choose cards to keep');
      const keep = new Set(move.keep);
      check(
        keep.size === move.keep.length && keep.size === me.hand.length - 2 && move.keep.every(i => isCard(me, i)),
        `Choose ${me.hand.length - 2} to keep`,
      );
      returnToDeck(s, me.hand.filter((_, i) => !keep.has(i)), random);
      me.hand = me.hand.filter((_, i) => keep.has(i));
      go(s, 'end');
    }
  }
  return s;
}

/** Makes the default choice for whoever the game is waiting on. */
export function timeOut(state: State, random: Random = secure): State {
  const { phase, players, turn } = state;
  const pick = (n: number) => Math.floor(random() * n);
  const actor = players[turn];
  switch (phase.name) {
    case 'action': {
      const targets = others(state, actor.id);
      const move: Move = actor.coins >= 10
        ? { type: 'action', action: 'coup', target: targets[pick(targets.length)] }
        : { type: 'action', action: 'income' };
      return apply(state, actor.id, move, random);
    }
    case 'lose':
      return apply(state, phase.player, { type: 'lose', card: pick(find(state, phase.player)!.hand.length) }, random);
    case 'exchange':
      return apply(state, actor.id, { type: 'exchange', keep: actor.hand.slice(0, -2).map((_, i) => i) }, random);
    case 'over':
      return state;
    default:
      return phase.waiting.reduce((s, id) => apply(s, id, { type: 'pass' }, random), state);
  }
}

// The helpers below modify the copy that apply() made.

const isCard = (p: Player, i: number) => Number.isInteger(i) && i >= 0 && i < p.hand.length;

function returnToDeck(s: State, cards: Role[], random: Random) {
  s.deck = shuffle([...s.deck, ...cards], random);
}

function reveal(p: Player, card: number) {
  p.lost.push(...p.hand.splice(card, 1));
  if (!alive(p)) p.coins = 0;
}

/** Makes a player lose a card, asking which one only if they have a choice. */
function lose(s: State, p: Player, then: Step) {
  if (p.hand.length > 1) {
    s.phase = { name: 'lose', player: p.id, then };
    return;
  }
  if (alive(p)) reveal(p, 0);
  go(s, then);
}

function pass(s: State, id: string) {
  const phase = s.phase as Extract<Phase, { waiting: string[] }>;
  phase.waiting = phase.waiting.filter(w => w !== id);
  if (phase.waiting.length) return;
  go(s, phase.name === 'challenge' ? 'block' : phase.name === 'block' ? 'resolve' : 'end');
}

function go(s: State, step: Step) {
  const actor = s.players[s.turn];
  const left = s.players.filter(alive);
  if (left.length === 1) {
    s.phase = { name: 'over', winner: left[0].id };
    delete s.pending;
  } else if (step === 'end' || !alive(actor)) {
    do s.turn = (s.turn + 1) % s.players.length;
    while (!alive(s.players[s.turn]));
    s.phase = { name: 'action' };
    delete s.pending;
  } else if (step === 'block') {
    const { action, target } = s.pending!;
    const { blockedBy, targeted } = ACTIONS[action];
    const waiting = blockedBy ? others(s, actor.id).filter(id => !targeted || id === target) : [];
    if (waiting.length) s.phase = { name: 'block', waiting };
    else go(s, 'resolve');
  } else {
    resolve(s, actor);
  }
}

function resolve(s: State, actor: Player) {
  const { action, target: targetId } = s.pending!;
  const target = find(s, targetId);
  switch (action) {
    case 'income': actor.coins += 1; break;
    case 'foreignAid': actor.coins += 2; break;
    case 'tax': actor.coins += 3; break;
    case 'steal': {
      const taken = Math.min(2, target!.coins);
      target!.coins -= taken;
      actor.coins += taken;
      break;
    }
    case 'coup':
    case 'assassinate':
      return lose(s, target!, 'end');
    case 'exchange':
      actor.hand.push(...s.deck.splice(-2));
      s.phase = { name: 'exchange' };
      return;
  }
  go(s, 'end');
}

/** Takes a player out of the game without stalling whatever was in progress. */
function forfeit(s: State, p: Player, random: Random) {
  const { phase, pending } = s;
  const actor = s.players[s.turn];
  if (phase.name === 'exchange' && (p === actor || others(s, p.id).length === 1)) {
    returnToDeck(s, actor.hand.splice(-2), random); // the exchange ends here, so undo the draw
  }
  while (alive(p)) reveal(p, 0);

  if (phase.name === 'lose') {
    if (phase.player === p.id) go(s, phase.then);
    else if (s.players.filter(alive).length === 1) go(s, 'end');
  } else if (p === actor) {
    go(s, 'end');
  } else if (phase.name === 'challengeBlock' && pending!.block!.by === p.id) {
    delete pending!.block;
    go(s, 'block'); // the block goes with them; anyone else may still block
  } else if ('waiting' in phase) {
    pass(s, p.id);
  } else if (s.players.filter(alive).length === 1) {
    go(s, 'end');
  }
}
