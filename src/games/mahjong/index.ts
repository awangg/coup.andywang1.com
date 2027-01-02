import type { Game } from '../../game.ts';
import { apply, leave, newGame, timeOut, type Phase, type State } from './engine.ts';
import type { Move, View, ViewPhase } from './types.ts';

/** Says who has answered a discard, but not what they answered. */
function viewPhase(phase: Phase): ViewPhase {
  if (phase.name !== 'claims') return phase;
  const { answers, ...rest } = phase;
  return { ...rest, answered: Object.keys(answers) };
}

export const mahjong: Game<State, Move> = {
  maxPlayers: 4,
  turnTimer: { choices: [0, 30, 60, 120], default: 60 },
  claimTimer: { choices: [5, 10, 15, 20], default: 10 },
  newGame: (players, previous) => newGame(players, previous),
  apply,
  timeOut,
  leave,
  isOver: state => state.phase.name === 'over',
  claiming: state => state.phase.name === 'claims',

  /** Ignores answers and false hus, so neither restarts the clock. */
  decision: ({ turn, drawn, wall, phase }) =>
    JSON.stringify([turn, drawn, wall.length, phase.name, phase.name === 'claims' && phase.tile]),

  history: state => state.scores.hands,

  /** Leaves out the wall, other players' hands until the end and what they drew, and unresolved claims. */
  view: (state, player, nameOf): View => ({
    players: state.players.map(p => ({
      id: p.id,
      name: nameOf(p.id),
      count: p.hand.length,
      melds: p.melds,
      gone: p.gone,
      ...((p.id === player || state.phase.name === 'over') && { hand: p.hand }),
    })),
    dealer: state.players[state.dealer].id,
    turn: state.players[state.turn].id,
    ...(state.players[state.turn].id === player && { drawn: state.drawn }),
    discards: state.discards,
    dice: state.dice,
    die: state.die,
    flipped: state.flipped,
    wild: state.wild,
    wall: { start: state.start, front: state.front, back: state.back, left: state.wall.length },
    phase: viewPhase(state.phase),
    events: state.events,
    moves: state.moves,
    scorers: state.scores.players.map(id => ({ id, name: nameOf(id) })),
  }),
};
