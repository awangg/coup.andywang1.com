/** Times the host can choose from, in seconds. 0 is off. */
export interface Timer {
  choices: number[];
  default: number; // one of choices
}

/**
 * What the server needs from a game. Rooms, seats, hosting and the clock are the server's job;
 * it never looks inside State. Games must not import the server or each other.
 *
 * State is plain data. Functions return a new state and leave their input untouched.
 */
export interface Game<State = unknown, Move = unknown> {
  maxPlayers: number;
  /** How long each decision can take. */
  turnTimer: Timer;
  /** Used instead of turnTimer while `claiming`, so a game with that needs this. Its choices can't include 0. */
  claimTimer?: Timer;
  /** Throws if that many players cannot play. `previous` is the room's last game, if it was this one. */
  newGame(players: string[], previous?: State): State;
  /** Throws if the move is illegal. Moves come straight from the browser, so check them fully. */
  apply(state: State, player: string, move: Move): State;
  /** Makes the default choice for whoever the game is waiting on. */
  timeOut(state: State): State;
  /** Carries on without a player who left. They may already be out of the game. */
  leave(state: State, player: string): State;
  isOver(state: State): boolean;
  /** Identifies what is being decided. The clock restarts whenever this changes. */
  decision(state: State): string;
  /** True while the clock should use the claim timer instead of the turn timer. */
  claiming?(state: State): boolean;
  /**
   * What builds up from game to game, which everyone may see. Only sent when it is not the same object as last time,
   * so it must be a new one whenever it changes, and only then.
   */
  history?(state: State): object;
  /** Everything else one player may see, and nothing that is secret from them. */
  view(state: State, player: string, nameOf: (player: string) => string): object;
}
