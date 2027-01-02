// The end of a hand, and the score table.

import { h, nameOf, playerColor, roster, state } from '../../shell.js';
import { face } from './tiles.js';

const HUS = {
  qingYiSe: ['清一色', 10], fengYiSe: ['风一色', 10], jiangYiSe: ['将一色', 10], sevenPairs: ['七对', 10],
  pengPengHu: ['碰碰胡', 5], menQianQing: ['门前清', 5], quanQiuRen: ['全求人', 5],
};
const DOUBLINGS = { winnerGang: 'winner’s 杠', ownGang: 'own 杠', ying: '硬胡', fourOfAKind: 'four of a kind', gangDraw: '杠上开花' };

const signed = n => n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0';
const whose = id => id === state.you ? 'your' : `${nameOf(id)}’s`;

function how({ source, winner }) {
  if (source.type === 'discard') return `Won on ${whose(source.from)} discard`;
  if (source.type === 'robbed') return `Won by robbing ${whose(source.from)} 杠`;
  return source.gang ? 'Won on the tile that replaced a 杠' : `Drew the winning tile ${winner === state.you ? 'yourself' : 'themselves'}`;
}

/** Such as "×4 winner's 杠 (2)", for each reason to double. */
function doubled(list) {
  const counts = {};
  for (const d of list) counts[d] = (counts[d] ?? 0) + 1;
  return Object.entries(counts).map(([d, n]) => `×${2 ** n} ${DOUBLINGS[d]}${n > 1 ? ` (${n})` : ''}`);
}

const husOf = ({ big, medium }) => [...big, ...medium].map(id => HUS[id]).map(([name, n]) => `${name} +${n}`);

/** Everyone's tiles, starting with the winner's. */
function hands(g) {
  const { result } = g.phase;
  const first = g.players.findIndex(p => p.id === result?.winner);
  const order = first < 0 ? g.players : [...g.players.slice(first), ...g.players.slice(0, first)];
  return h('ul', { className: 'mj-hands' }, order.map(p => {
    const won = p.id === result?.winner;
    const rest = p.hand.filter(t => !won || t !== result.tile).sort((a, b) => a - b);
    return h('li', { className: won ? 'won' : '' },
      h('b', { className: playerColor(p.id) }, nameOf(p.id)),
      h('div', {},
        p.melds.map(m => h('span', { className: 'mj-meld' }, m.tiles.map(t => face(t)))),
        h('span', { className: 'mj-meld' }, rest.map(t => face(t))),
        won && h('span', { className: 'mj-meld last', title: 'The winning tile' }, face(result.tile)),
      ));
  }));
}

/** How someone's points for a hand came about, as lines. */
function breakdown(result, id, name) {
  if (id === result.winner) return [...husOf(result), ...result.payments.map(p => `${p.total} from ${name(p.player)}`), `Gets ${result.payments.reduce((sum, p) => sum + p.total, 0)}`];
  const { base, doublings, total } = result.payments.find(p => p.player === id);
  return [`Base ${base}`, ...husOf(result), ...doubled(doublings), `Pays ${total}`];
}

/** Points that explain themselves when you point at them, tap them or tab to them. */
function explained(points, lines) {
  const tip = h('span', { className: 'mj-tip', popover: 'manual', ariaHidden: 'true' }, lines.map(line => h('span', {}, line)));
  const show = e => {
    tip.showPopover();
    const at = e.currentTarget.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const below = at.bottom + 6 + height < innerHeight;
    tip.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, at.right - width))}px`;
    tip.style.top = `${below ? at.bottom + 6 : at.top - height - 6}px`;
  };
  const hide = () => tip.hidePopover();
  return [h('button', { type: 'button', className: 'mj-why', ariaLabel: `${points}. ${lines.join(', ')}`, onpointerenter: show, onfocus: show, onpointerleave: hide, onblur: hide }, points), tip];
}

/** Names on top, a row for each hand, and totals. */
export function scores({ scorers: players }) {
  const hands = state.history;
  if (!hands.length) return h('p', { className: 'hint' }, 'No hands finished yet.');
  const name = id => nameOf(id, { players });
  const color = n => n > 0 ? 'up' : n < 0 ? 'down' : '';
  const headings = ['Hand', ...players.map(p => name(p.id))];
  const box = h('div', { className: 'mj-scroll' }, h('table', { className: 'mj-scores' },
    h('thead', {}, h('tr', {}, headings.map(text => h('th', { scope: 'col' }, text)))),
    h('tbody', {}, hands.map(({ points, result }, i) => h('tr', {}, h('th', { scope: 'row' }, i + 1), players.map(({ id }) => {
      const n = points[id]; // undefined if they didn't play it
      return h('td', { className: color(n) }, n === undefined ? '' : result ? explained(signed(n), breakdown(result, id, name)) : signed(n));
    })))),
    h('tfoot', {}, h('tr', {}, h('th', { scope: 'row' }, 'Total'), players.map(p => {
      const sum = hands.reduce((total, { points }) => total + (points[p.id] ?? 0), 0);
      return h('td', { className: color(sum) }, signed(sum));
    }))),
  ));
  setTimeout(() => { box.scrollTop = box.scrollHeight; }); // to the latest hand, once it is on the page
  return box;
}

export function over(g, heading, showTable) {
  const { result } = g.phase;
  return h('div', { className: 'mj-over' },
    h('section', {},
      h('div', { className: 'row' }, h('h2', {}, heading), showTable),
      h('p', { className: 'lead' }, result ? how(result) : 'The wall ran out. Nobody pays, and the dealer stays.'),
      result && h('ul', { className: 'mj-hus' }, (husOf(result).length ? husOf(result) : ['No bonus hands']).map(text => h('li', {}, text))),
      hands(g),
    ),
    h('div', {},
      h('section', {}, h('h2', {}, 'Scores'), scores(g)),
      h('section', {}, roster('Next hand')),
    ),
  );
}
