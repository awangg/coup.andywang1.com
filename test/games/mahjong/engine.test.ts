import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, leave, newGame, timeOut, type State } from '../../../src/games/mahjong/engine.ts';
import { mahjong } from '../../../src/games/mahjong/index.ts';
import type { Move, Tile, View } from '../../../src/games/mahjong/types.ts';
import { game, kinds } from './helpers.ts';

const pass: Move = { type: 'pass' };
const hu: Move = { type: 'hu' };
const player = (s: State, id: string) => s.players.find(p => p.id === id)!;
const current = (s: State) => s.players[s.turn].id;

/** Tiles of these kinds from a hand. */
function pick(s: State, id: string, text: string): Tile[] {
  const hand = [...player(s, id).hand];
  return kinds(text).map(kind => hand.splice(hand.findIndex(t => t >> 2 === kind), 1)[0]);
}

type Step = [id: string, move: Move | [type: 'chi' | 'peng' | 'gang' | 'discard', tiles: string]];
const play = (s: State, ...steps: Step[]) => steps.reduce((s, [id, move]) => {
  if (!Array.isArray(move)) return apply(s, id, move);
  const tiles = pick(s, id, move[1]);
  return apply(s, id, move[0] === 'discard' ? { type: 'discard', tile: tiles[0] } : { type: move[0], tiles });
}, s);
const allPass = (s: State, ...ids: string[]) => play(s, ...ids.map(id => [id, pass] as Step));
const phase = <N extends State['phase']['name']>(s: State, name: N) => {
  assert.equal(s.phase.name, name);
  return s.phase as Extract<State['phase'], { name: N }>;
};
const melds = (s: State, id: string) => player(s, id).melds.map(m => [m.type, m.tiles.map(t => t >> 2), m.from]);

// Nobody can hu with these.
const JUNK = '147d 147b 147c 1234z';
const WAITING = '123456789d 55b 34c'; // for 2 or 5 of characters

test('the deal gives 13 tiles each and the dealer 14, then flips one', () => {
  for (const ids of [['a', 'b', 'c'], ['a', 'b', 'c', 'd']]) {
    const s = newGame(ids);
    assert.ok(s.players.every(p => p.hand.length === 0));
    const dealer = current(s);
    const other = ids.find(id => id !== dealer)!;
    assert.throws(() => apply(s, other, { type: 'pickDie', die: 0 }), /not your turn/);
    assert.throws(() => apply(s, dealer, { type: 'pickDie', die: 2 as 1 }), /one of the dice/);
    const dealt = apply(s, dealer, { type: 'pickDie', die: 1 });
    for (const p of dealt.players) assert.equal(p.hand.length, p.id === dealer ? 14 : 13);
    assert.equal(dealt.front, ids.length * 13 + 2);
    assert.equal(dealt.wall.length, 136 - dealt.front);
    assert.equal(dealt.flipped, s.wall[ids.length * 13 + 1]);
    assert.equal(dealt.start, (s.dice[0] + s.dice[1] - 1) % 4 * 17 + s.dice[1]);
    assert.equal(current(dealt), dealer);
  }
  assert.throws(() => newGame(['a', 'b']), /3 or 4/);
  assert.throws(() => newGame(['a', 'b', 'c', 'd', 'e']), /3 or 4/);
  assert.throws(() => newGame(['a', 'a', 'b']), /unique/);
});

test('the wild is the kind after the flipped tile, wrapping within a suit and the honors', () => {
  const after = { '1d': '2d', '9d': '1d', '9b': '1b', '9c': '1c', '1z': '2z', '4z': '5z', '7z': '1z' };
  for (const [flipped, wild] of Object.entries(after)) {
    const s = newGame(['a', 'b', 'c']);
    const at = s.wall.findIndex(t => t >> 2 === kinds(flipped)[0]);
    [s.wall[40], s.wall[at]] = [s.wall[at], s.wall[40]];
    assert.equal(apply(s, current(s), { type: 'pickDie', die: 0 }).wild, kinds(wild)[0]);
  }
});

test('apply does not change its input', () => {
  const s = game({ a: JUNK + ' 9d', b: JUNK, c: JUNK });
  const before = structuredClone(s);
  play(s, ['a', ['discard', '9d']], ['b', pass], ['c', pass]);
  assert.deepEqual(s, before);
});

test('an unclaimed discard passes the turn to the right', () => {
  let s = play(game({ a: JUNK + ' 9d', b: JUNK, c: JUNK }, { next: '8b' }), ['a', ['discard', '9d']]);
  assert.throws(() => apply(s, 'a', pass), /Wait/);
  s = apply(s, 'b', pass);
  assert.throws(() => apply(s, 'b', pass), /already answered/);
  phase(s, 'claims');
  s = apply(s, 'c', pass);
  phase(s, 'turn');
  assert.equal(current(s), 'b');
  assert.equal(s.drawn! >> 2, kinds('8b')[0]);
  assert.deepEqual(s.discards.map(t => t >> 2), kinds('9d'));
  assert.deepEqual(s.events.map(e => e.type), ['draw']);
});

test('only the next player can chi, and only a straight', () => {
  const s = play(game({ a: JUNK + ' 8d', b: '679d 9b 1c 123z', c: '679d 147b 12z' }), ['a', ['discard', '8d']]);
  assert.throws(() => play(s, ['c', ['chi', '79d']]), /next player/);
  assert.throws(() => play(s, ['b', ['chi', '69d']]), /straight/);
  assert.throws(() => play(s, ['b', ['chi', '9b1c']]), /straight/); // in a row, but in different suits
  const after = play(s, ['b', ['chi', '79d']], ['c', pass]);
  assert.deepEqual(melds(after, 'b'), [['chi', kinds('789d'), 'a']]);
  assert.deepEqual(after.discards, []);
  assert.equal(current(after), 'b');
  assert.equal(after.drawn, undefined);
  assert.equal(after.front, s.front); // they did not draw
});

test('honors do not make straights', () => {
  const s = play(game({ a: JUNK + ' 1z', b: '23z 1d', c: '9d' }), ['a', ['discard', '1z']]);
  assert.throws(() => play(s, ['b', ['chi', '23z']]), /straight/);
});

test('peng beats chi and skips to whoever claimed', () => {
  const s = play(game({ a: JUNK + ' 8d', b: '79d 1z', c: '88d 5b', d: '99c' }),
    ['a', ['discard', '8d']], ['b', ['chi', '79d']], ['c', ['peng', '88d']], ['d', pass]);
  assert.deepEqual(melds(s, 'b'), []);
  assert.deepEqual(melds(s, 'c'), [['peng', kinds('888d'), 'a']]);
  assert.equal(current(s), 'c');
  const after = allPass(play(s, ['c', ['discard', '5b']]), 'a', 'b', 'd');
  assert.equal(current(after), 'd');
});

test('a claimed gang draws its replacement from the end of the wall', () => {
  const s = play(game({ a: JUNK + ' 8d', b: '1z', c: '888d 5b' }, { last: '3c' }),
    ['a', ['discard', '8d']], ['b', pass], ['c', ['gang', '888d']]);
  assert.deepEqual(melds(s, 'c'), [['gang', kinds('8888d'), 'a']]);
  assert.equal(s.drawn! >> 2, kinds('3c')[0]);
  assert.equal(s.back, 1);
  assert.ok(s.gangDraw);
  assert.deepEqual(s.events.map(e => e.type), ['claim', 'draw']);
});

test('tiles must match, be yours, and be the right number', () => {
  const s = play(game({ a: JUNK + ' 8d', b: '888d 79d 1z', c: '1z' }), ['a', ['discard', '8d']]);
  const [x, y, z] = pick(s, 'b', '888d');
  const theirs = player(s, 'a').hand[0];
  for (const tiles of [[x, x], [x, theirs], [], undefined, 'no', [x, 1.5]] as Tile[][]) {
    assert.throws(() => apply(s, 'b', { type: 'peng', tiles }), /from your hand/);
  }
  assert.throws(() => apply(s, 'b', { type: 'peng', tiles: [x, y, z] }), /2 tiles/);
  assert.throws(() => apply(s, 'b', { type: 'gang', tiles: [x, y] }), /3 tiles/);
  assert.throws(() => play(s, ['b', ['peng', '8d1z']]), /match/);
  assert.throws(() => apply(s, 'b', { type: 'discard', tile: x }), /Claim the tile or pass/);
  assert.throws(() => apply(s, 'nobody', pass), /not in this game/);
});

test('wilds cannot be discarded, or used in a set', () => {
  // 7 of dots flipped, so 8 is wild
  const s = game({ a: '8888d 1z 9d', b: '1z', c: '1z' }, { flipped: '7d' });
  assert.throws(() => play(s, ['a', ['discard', '8d']]), /wild/);
  assert.throws(() => play(s, ['a', ['gang', '8888d']]), /only be used to hu/);
  const t = game({ a: JUNK + ' 9d', b: '78d 9d 1z', c: '1z' }, { flipped: '7d' });
  const thrown = play(t, ['a', ['discard', '9d']]);
  assert.throws(() => play(thrown, ['b', ['chi', '78d']]), /only be used to hu/);
  assert.throws(() => play(thrown, ['b', ['peng', '89d']]), /only be used to hu/);
});

test('a claim cannot leave only wilds', () => {
  const s = play(game({ a: JUNK + ' 9d', b: '99d 88d', c: '1z' }, { flipped: '7d' }), ['a', ['discard', '9d']]);
  assert.throws(() => play(s, ['b', ['peng', '99d']]), /nothing to discard/);
});

test('your own gang is never claimable', () => {
  const s = play(game({ a: '9999d 147b 147c 123z 5d', b: JUNK, c: JUNK }, { last: '3c' }), ['a', ['gang', '9999d']]);
  phase(s, 'turn');
  assert.deepEqual(melds(s, 'a'), [['gang', kinds('9999d'), undefined]]);
  assert.equal(s.drawn! >> 2, kinds('3c')[0]);
  assert.throws(() => play(s, ['a', ['gang', '147b1c']]), /four of the same/);
  assert.throws(() => play(s, ['a', ['gang', '5d']]), /no peng/);
});

test('adding to a peng can be robbed', () => {
  const start = game({ a: '147b 147c 1234z 2c', b: WAITING, c: JUNK },
    { melds: { a: [['peng', '222c', 'c']] }, last: '9b' });
  const s = play(start, ['a', ['gang', '2c']]);
  assert.ok(phase(s, 'claims').robbing);
  assert.deepEqual(melds(s, 'a'), [['peng', kinds('222c'), 'c']]);

  const safe = allPass(s, 'b', 'c');
  assert.deepEqual(melds(safe, 'a'), [['gang', kinds('2222c'), 'c']]);
  assert.equal(current(safe), 'a');
  assert.equal(safe.drawn! >> 2, kinds('9b')[0]);

  assert.throws(() => play(s, ['b', ['chi', '34c']]), /only hu/);
  const robbed = play(s, ['b', hu], ['c', pass]);
  assert.deepEqual(melds(robbed, 'a'), [['peng', kinds('222c'), 'c']]);
  const { result } = phase(robbed, 'over');
  assert.deepEqual(result!.source, { type: 'robbed', from: 'a' });
  assert.equal(player(robbed, 'a').hand.length, 10);
  assert.equal(player(robbed, 'b').hand.length, 14);
});

test('no gang without a replacement tile', () => {
  const s = game({ a: '9999d 5d 2c', b: '555d 1z', c: '1z' }, { wall: 0, melds: { a: [['peng', '222c', 'c']] } });
  assert.throws(() => play(s, ['a', ['gang', '9999d']]), /no tile left/);
  assert.throws(() => play(s, ['a', ['gang', '2c']]), /no tile left/);
  const thrown = play(s, ['a', ['discard', '5d']]);
  assert.throws(() => play(thrown, ['b', ['gang', '555d']]), /no tile left/);
  assert.equal(current(play(thrown, ['b', ['peng', '55d']], ['c', pass])), 'b');
});

test('hu beats every other claim, and the first to the right wins a tie', () => {
  const s = play(game({ a: JUNK + ' 2c', b: '22c 1z', c: WAITING, d: '123456789b 55d 34c' }), ['a', ['discard', '2c']]);
  const over = play(s, ['d', hu], ['b', ['peng', '22c']], ['c', hu]);
  const { result } = phase(over, 'over');
  assert.equal(result!.winner, 'c');
  assert.deepEqual(result!.source, { type: 'discard', from: 'a' });
  assert.deepEqual(over.discards, []);
  assert.equal(player(over, 'c').hand.length, 14);
  // a is the dealer and threw it, without wilds: (2 x 2) x 2. The others pay 1 x 2
  assert.deepEqual(over.scores.hands, [{ dealer: 'a', result, points: { a: -8, b: -2, c: 12, d: -2 } }]);
  assert.throws(() => apply(over, 'a', pass), /over/);
  assert.equal(timeOut(over), over);
});

test('hu on your own draw, including the dealer\'s first tiles', () => {
  const s = apply(game({ a: WAITING + ' 2c', b: JUNK, c: JUNK }), 'a', hu);
  const { result } = phase(s, 'over');
  assert.deepEqual(result!.source, { type: 'draw', gang: false });
  assert.deepEqual(result!.medium, ['menQianQing']);
  assert.equal(result!.payments[0].total, (2 * 2 + 5) * 2);
});

test('hu on a gang replacement', () => {
  const s = play(game({ a: '9999b 123456d 55b 34c', b: JUNK, c: JUNK }, { last: '2c' }), ['a', ['gang', '9999b']], ['a', hu]);
  assert.deepEqual(phase(s, 'over').result!.source, { type: 'draw', gang: true });
});

test('a false hu is announced and changes nothing else', () => {
  const s = game({ a: JUNK + ' 8d', b: JUNK, c: JUNK });
  const mine = apply(s, 'a', hu);
  assert.deepEqual(mine.events, [{ type: 'falseHu', player: 'a' }]);
  assert.equal(mahjong.decision(mine), mahjong.decision(s));
  const thrown = play(mine, ['a', ['discard', '8d']]);
  const theirs = apply(thrown, 'b', hu);
  assert.deepEqual(theirs.events, [{ type: 'falseHu', player: 'b' }]);
  assert.deepEqual(phase(theirs, 'claims').answers, {});
  assert.equal(current(allPass(theirs, 'b', 'c')), 'b');
});

test('you cannot hu right after a chi or peng', () => {
  const s = play(game({ a: JUNK + ' 8d', b: '88d 5b', c: '1z' }), ['a', ['discard', '8d']], ['b', ['peng', '88d']], ['c', pass]);
  assert.throws(() => apply(s, 'b', hu), /tile you drew/);
});

test('the hand ends unpaid when the last discard is not claimed', () => {
  const s = allPass(play(game({ a: JUNK + ' 9d', b: JUNK, c: JUNK }, { wall: 0 }), ['a', ['discard', '9d']]), 'b', 'c');
  assert.equal(phase(s, 'over').result, undefined);
  assert.deepEqual(s.events, [{ type: 'exhausted' }]);
  assert.deepEqual(s.scores.hands, [{ dealer: 'a', points: { a: 0, b: 0, c: 0 } }]);
});

test('running out of time picks a die, discards the drawn tile, and closes the claims', () => {
  const s = newGame(['a', 'b', 'c']);
  assert.equal(timeOut(s).die, 0);

  const thrown = timeOut(game({ a: '9d ' + JUNK, b: '44z 1d', c: '1b' }));
  assert.equal((phase(thrown, 'claims').tile) >> 2, kinds('4z')[0]);
  const claimed = timeOut(play(thrown, ['b', ['peng', '44z']]));
  assert.equal(current(claimed), 'b');
  assert.deepEqual(melds(claimed, 'b'), [['peng', kinds('444z'), 'a']]);
  const after = timeOut(claimed); // drew nothing, so the last tile in hand
  assert.equal((phase(after, 'claims').tile) >> 2, kinds('1d')[0]);

  const wild = timeOut(game({ a: '1d 2d 8d', b: '1z', c: '1z' }, { flipped: '7d' }));
  assert.equal((phase(wild, 'claims').tile) >> 2, kinds('2d')[0]);
});

test('with only wilds left, running out of time wins', () => {
  const s = game({ a: '88d', b: '1z', c: '1z' },
    { flipped: '7d', melds: { a: [['peng', '111b', 'b'], ['peng', '222b', 'b'], ['chi', '345b', 'c'], ['peng', '999c', 'c']] } });
  assert.equal(phase(timeOut(s), 'over').result!.winner, 'a');
});

test('the game plays on for anyone who leaves', () => {
  let s = play(game({ a: JUNK + ' 9d', b: '99d 1z', c: JUNK }), ['a', ['discard', '9d']], ['b', ['peng', '99d']]);
  s = leave(s, 'b'); // takes their claim with them
  assert.deepEqual(phase(s, 'claims').answers, {});
  assert.throws(() => apply(s, 'b', pass), /not in this game/);
  s = apply(s, 'c', pass);
  assert.deepEqual(s.events.map(e => e.type), ['draw', 'discard']);
  assert.equal(phase(s, 'claims').from, 'b');
  assert.equal(leave(s, 'b'), s);
  for (const id of ['a', 'c']) s = leave(s, id);
  phase(s, 'over');
});

test('if the dealer leaves before the deal, the hand still starts', () => {
  const s = newGame(['a', 'b', 'c']);
  const after = leave(s, current(s));
  phase(after, 'claims');
  assert.deepEqual(after.events.map(e => e.type), ['deal', 'discard']);
});

test('the dealer stays on a win or a drawn hand, and otherwise passes right', () => {
  const ids = ['a', 'b', 'c'];
  const over = (dealer: string, winner?: string): State => {
    const s = game({ a: '', b: '', c: '' }, { dealer });
    return { ...s, phase: { name: 'over', ...(winner && { result: { winner } as never }) } };
  };
  const dealer = (previous: State, players = ids) => current(newGame(players, previous));
  assert.equal(dealer(over('b', 'b')), 'b');
  assert.equal(dealer(over('b')), 'b');
  assert.equal(dealer(over('b', 'a')), 'c');
  assert.equal(dealer(over('c', 'a')), 'a');
  assert.equal(dealer(over('b', 'a'), ['a', 'b', 'd']), 'a'); // c left, so it passes on
  assert.equal(dealer(over('b', 'b'), ['d', 'a', 'c']), 'c');
  assert.ok(['x', 'y', 'z'].includes(dealer(over('b', 'b'), ['x', 'y', 'z'])));
});

test('scores carry over, with people who have left', () => {
  const first = apply(game({ a: WAITING + ' 2c', b: JUNK, c: JUNK }), 'a', hu);
  const second = newGame(['a', 'b', 'd'], first);
  assert.deepEqual(second.scores.players, ['a', 'b', 'c', 'd']);
  assert.deepEqual(second.scores.hands, first.scores.hands);
  assert.equal(mahjong.history!(second), mahjong.history!(first)); // the same object, so it isn't sent again
  assert.equal(mahjong.history!(apply(second, second.players[second.dealer].id, { type: 'pickDie', die: 0 })), mahjong.history!(first));
  const view = mahjong.view(second, 'a', id => `name ${id}`) as View;
  assert.deepEqual(view.scorers[2], { id: 'c', name: 'name c' });
});

test('the clock restarts for each decision, but not for each answer', () => {
  const s = game({ a: JUNK + ' 9d', b: JUNK, c: JUNK });
  const thrown = play(s, ['a', ['discard', '9d']]);
  const answered = apply(thrown, 'b', pass);
  const drawn = apply(answered, 'c', pass);
  assert.notEqual(mahjong.decision(s), mahjong.decision(thrown));
  assert.equal(mahjong.decision(thrown), mahjong.decision(answered));
  assert.notEqual(mahjong.decision(answered), mahjong.decision(drawn));
  assert.deepEqual([s, thrown, drawn].map(s => mahjong.claiming!(s)), [false, true, false]);
});

test('someone who joined the room after the hand began sees no secrets', () => {
  const s = game({ a: JUNK + ' 9d', b: JUNK, c: JUNK });
  const view = mahjong.view(s, 'new', id => id) as View;
  assert.ok(view.players.every(p => !('hand' in p)));
  assert.ok(!('drawn' in view));
});

test('everyone sees every hand once it is over, but not before', () => {
  const s = game({ a: JUNK + ' 9d', b: JUNK, c: JUNK });
  const hands = (s: State) => (mahjong.view(s, 'b', id => id) as View).players.map(p => p.hand);
  assert.deepEqual(hands(s), [undefined, player(s, 'b').hand, undefined]);
  const over: State = { ...s, phase: { name: 'over' } };
  assert.deepEqual(hands(over), s.players.map(p => p.hand));
});

test('others see that you answered, but not what', () => {
  const s = play(game({ a: JUNK + ' 9d', b: '99d 1z', c: JUNK }), ['a', ['discard', '9d']], ['b', ['peng', '99d']]);
  const view = mahjong.view(s, 'c', id => id) as { phase: object };
  assert.deepEqual(view.phase, { name: 'claims', tile: phase(s, 'claims').tile, from: 'a', robbing: false, answered: ['b'] });
});
