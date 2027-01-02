// The shapes shared by the rules, the scoring and the browser. The rules are in RULES.md.

/** 0-135, four copies of each kind in a row: kind = floor(tile / 4). */
export type Tile = number;

/** 0-33: dots 1-9, bamboo 1-9, characters 1-9, east, south, west, north, zhong, fa, bai. */
export type Kind = number;

/** A set on the table. `from` is who it was claimed from, and is missing for a gang drawn entirely by its owner. */
export interface Meld {
  type: 'chi' | 'peng' | 'gang';
  tiles: Tile[];
  from?: string;
}

export type Big = 'qingYiSe' | 'fengYiSe' | 'jiangYiSe' | 'sevenPairs';
export type Medium = 'pengPengHu' | 'menQianQing' | 'quanQiuRen';

/** Where the winning tile came from. */
export type Source =
  | { type: 'draw'; gang: boolean } // gang: it replaced a gang
  | { type: 'discard' | 'robbed'; from: string };

/** score(claim: Claim): Result | undefined, which is undefined if the hand does not win. */
export interface Claim {
  winner: string;
  dealer: string;
  players: { id: string; melds: Meld[] }[]; // in turn order, winner included
  hand: Tile[]; // the winner's tiles that are not in melds, including the winning tile
  tile: Tile; // the winning tile
  wild: Kind;
  source: Source;
}

export type Doubling = 'winnerGang' | 'ownGang' | 'ying' | 'fourOfAKind' | 'gangDraw';

export interface Payment {
  player: string;
  base: number; // after doubling for a draw or discard, before bonuses
  doublings: Doubling[]; // one entry per doubling
  total: number;
}

export interface Result {
  winner: string;
  hand: Tile[];
  tile: Tile;
  source: Source;
  big: Big[];
  medium: Medium[];
  payments: Payment[]; // one per loser
}

/** How one hand ended. The server sends a list of these separately from the view, as the game's history. */
export interface Score {
  dealer: string;
  result?: Result;
  points: Record<string, number>; // for only who played it
}

export type Move =
  | { type: 'pickDie'; die: 0 | 1 } // index into dice
  | { type: 'discard'; tile: Tile }
  | { type: 'chi' | 'peng'; tiles: Tile[] } // the two from your hand
  | { type: 'gang'; tiles: Tile[] } // three from your hand on a claim; on your turn, four, or one to add to a peng
  | { type: 'hu' }
  | { type: 'pass' };

/** What the last move caused, in order, for headlines and animation. */
export type Event =
  | { type: 'deal' | 'draw' | 'falseHu' | 'hu'; player: string }
  | { type: 'discard'; player: string; tile: Tile }
  | { type: 'claim'; player: string; meld: Meld } // also gangs on your own turn
  | { type: 'exhausted' };

export type ViewPhase =
  | { name: 'pickDie' } // the dealer
  | { name: 'turn' } // the player whose turn it is
  | { name: 'claims'; tile: Tile; from: string; robbing: boolean; answered: string[] } // never what they answered
  | { name: 'over'; result?: Result }; // no result if the wall ran out

/**
 * What one player sees. players is in turn order, going right, and the player at index i sits at
 * table position i of 4. With 3 players, position 3 is empty but still has a wall.
 */
export interface View {
  players: {
    id: string;
    name: string;
    count: number; // tiles in hand
    melds: Meld[];
    gone: boolean;
    hand?: Tile[]; // only your own, until the hand is over
  }[];
  dealer: string;
  turn: string; // during claims, whoever discarded
  drawn?: Tile; // what you just drew, on your own turn
  discards: Tile[]; // everyone's, oldest first, without claimed ones
  dice: [number, number];
  die?: 0 | 1; // missing until picked, as are flipped and wild
  flipped?: Tile;
  wild?: Kind;
  /**
   * Stacks are numbered 0-67 from the right end of the dealer's wall, 17 to a wall, and each next
   * wall is the one to the left: wall w belongs to position (dealer's index - w) mod 4.
   * Tiles are taken forwards from stack `start`, and gang replacements backwards from the stack before it.
   */
  wall: { start?: number; front: number; back: number; left: number }; // front and back count tiles taken, including the flipped one
  phase: ViewPhase;
  events: Event[];
  moves: number; // goes up with every move, so events are only shown once
  scorers: { id: string; name: string }[]; // everyone who has played, even if they left
}
