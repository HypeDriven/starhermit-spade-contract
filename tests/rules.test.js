'use strict';
// The rules (rules.js): deal, bidding, follow suit, trump,
// scoring, a whole AI-played match, and determinism by seed.
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../rules.js');

test('a deal gives 13 cards each, sorted by suit then rank, from a 52-card deck', () => {
  const m = R.createMatch(42);
  const rs = R.dealRound(m);
  assert.equal(m.round, 1);
  const all = rs.hands.flat().map((c) => c.suit + c.rank);
  assert.equal(new Set(all).size, 52);
  for (const h of rs.hands) {
    assert.equal(h.length, 13);
    for (let i = 1; i < h.length; i++) {
      const a = h[i - 1], b = h[i];
      const so = R.SUITS.indexOf(a.suit) - R.SUITS.indexOf(b.suit);
      assert.ok(so < 0 || (so === 0 && R.rankValue(a.rank) > R.rankValue(b.rank)));
    }
  }
  assert.deepEqual(R.dealRound(R.createMatch(42)).hands, rs.hands);
});

test('bidding goes South, West, North, East, then South leads', () => {
  const m = R.createMatch(7);
  R.dealRound(m);
  assert.throws(() => R.placeBid(m, 1, 1));
  assert.throws(() => R.placeBid(m, 0, 4));
  [2, 1, 0, 3].forEach((b, seat) => R.placeBid(m, seat, b));
  assert.equal(m.roundState.phase, 'play');
  assert.equal(m.roundState.currentSeat, 0);
  assert.deepEqual(R.legalPlays(m, 0).length, 13);
  assert.deepEqual(R.legalPlays(m, 1), []);
});

test('only a hidden South hand allows Blind Nil, and only the Nil Table has nil bids', () => {
  const classic = R.createMatch(7);
  R.dealRound(classic);
  assert.throws(() => R.placeBid(classic, 0, 'nil'), /unavailable/);
  assert.equal(R.revealHand(classic), false);
  R.placeBid(classic, 0, 0);
  assert.equal(classic.roundState.bids[0], 0);
  const match = R.createMatch(7, 'nil');
  const round = R.dealRound(match);
  assert.throws(() => R.placeBid(match, 0, 1), /reveal/);
  assert.throws(() => R.placeBid(match, 0, 'nil'), /reveal/);
  R.placeBid(match, 0, 'blind-nil');
  assert.equal(R.revealHand(match), false);
  assert.equal(round.handRevealed, false);
  assert.throws(() => R.placeBid(match, 1, 'blind-nil'), /blind/);
  [1, 'nil', 2].forEach((b, seat) => R.placeBid(match, seat + 1, b));
  assert.equal(round.phase, 'play');
  assert.equal(round.handRevealed, true);
  const next = R.dealRound(match);
  assert.equal(next.handRevealed, false);
  assert.equal(R.revealHand(match), true);
  assert.equal(R.revealHand(match), false);
  assert.throws(() => R.placeBid(match, 0, 'blind-nil'), /blind/);
  assert.throws(() => R.placeBid(match, 0, 0), /out of range/);
  R.placeBid(match, 0, 'nil');
  assert.equal(next.bids[0], 'nil');
});

test('Nil and Blind Nil bonuses are independent of the contract and failed Nil tricks only add bags', () => {
  const match = R.createMatch(7, 'nil');
  const round = R.dealRound(match);
  round.bids = ['blind-nil', 'nil', 3, 1];
  round.tricksWon = [2, 0, 2, 9];
  const result = R.scoreRound(match);
  assert.deepEqual(result.teams.map(t => [t.contract, t.taken, t.delta]), [[3, 2, -228], [1, 9, 118]]);
  assert.deepEqual(result.nilResults, [{ seat: 0, bid: 'blind-nil', delta: -200 }, { seat: 1, bid: 'nil', delta: 100 }]);
  assert.deepEqual(match.bags, [2, 8]);
  round.tricksWon = [0, 1, 3, 9];
  assert.deepEqual(R.scoreRound(match).teams.map(t => t.delta), [230, -81]);
});

test('a live Nil AI sheds the highest card that still loses the current trick', () => {
  const match = R.createMatch(7, 'nil');
  const round = R.dealRound(match);
  round.phase = 'play';
  round.bids = [1, 'nil', 2, 2];
  round.currentSeat = 1;
  round.leadSuit = 'C';
  round.trick = [{ seat: 0, card: { suit: 'C', rank: '10' } }];
  round.hands[1] = ['J', '9', '4'].map(rank => ({ suit: 'C', rank }));
  assert.equal(R.aiChoose(match, 1), 1);
});

test('follow suit when you can; spades trump', () => {
  const trick = [
    { seat: 0, card: { suit: 'H', rank: 'K' } },
    { seat: 1, card: { suit: 'H', rank: 'A' } },
    { seat: 2, card: { suit: 'S', rank: '2' } },
    { seat: 3, card: { suit: 'D', rank: 'A' } },
  ];
  assert.equal(R.trickWinner(trick), 2);
  assert.equal(R.trickWinner(trick.slice(0, 2)), 1);
  const m = R.createMatch(9);
  R.dealRound(m);
  [0, 0, 0, 0].forEach((b, s) => R.placeBid(m, s, b));
  R.playCard(m, 0, 0);
  const lead = m.roundState.leadSuit;
  const legal = R.legalPlays(m, 1);
  const hand = m.roundState.hands[1];
  if (hand.some((c) => c.suit === lead)) assert.ok(legal.every((i) => hand[i].suit === lead));
  else assert.equal(legal.length, hand.length);
});

test('scoring: +10 a trick bid and +1 an extra trick, -10 a trick bid when missed', () => {
  const m = R.createMatch(1);
  R.dealRound(m);
  const rs = m.roundState;
  rs.bids = [2, 1, 1, 1];
  rs.tricksWon = [3, 2, 4, 4];
  rs.phase = 'scored';
  const r = R.scoreRound(m);
  assert.deepEqual(r.teams.map((t) => t.delta), [30 + 4, 20 + 4]);
  assert.deepEqual(m.bags, [4, 4]);
  rs.tricksWon = [1, 6, 1, 5];
  const r2 = R.scoreRound(m);
  assert.deepEqual(r2.teams.map((t) => t.delta), [-30, 20 + 9]);
});

test('opt-in bag penalty: crossing 10 bags costs 100 and rolls the count back; default scoring is unchanged', () => {
  const m = R.createMatch(1, undefined, { bagPenalty: true });
  assert.equal(m.bagPenalty, true);
  const rs = R.dealRound(m);
  rs.bids = [1, 1, 1, 1];
  m.bags = [8, 0];
  rs.tricksWon = [4, 2, 1, 6]; // team A takes 5 for 2 (3 bags), team B 8 for 2 (6 bags)
  const r = R.scoreRound(m);
  assert.deepEqual(r.teams.map((t) => [t.delta, t.bagPenalty]), [[20 + 3 - 100, 100], [20 + 6, 0]]);
  assert.deepEqual(m.bags, [1, 6]);
  const plain = R.createMatch(1);
  assert.equal('bagPenalty' in plain, false);
  const p = R.dealRound(plain);
  p.bids = [1, 1, 1, 1];
  plain.bags = [8, 0];
  p.tricksWon = [4, 2, 1, 6];
  assert.deepEqual(R.scoreRound(plain).teams.map((t) => t.delta), [23, 26]);
  assert.deepEqual(plain.bags, [11, 6]);
});

function playMatch(seed) {
  const m = R.createMatch(seed);
  const log = [];
  while (!m.over) {
    R.dealRound(m);
    const rs = m.roundState;
    for (let s = 0; s < 4; s++) R.placeBid(m, s, R.aiBid(rs.hands[s]));
    while (rs.phase === 'play') {
      const seat = rs.currentSeat;
      const p = R.playCard(m, seat, R.aiChoose(m, seat));
      log.push(p.card.suit + p.card.rank);
      if (p.completed) R.collectTrick(m);
    }
  }
  return { m, log };
}

test('a whole AI match ends after five rounds with a winner; the same seed plays the same', () => {
  const a = playMatch(12345), b = playMatch(12345);
  assert.equal(a.m.round, 5);
  assert.ok(a.m.over);
  assert.equal(a.log.length, 5 * 52);
  assert.deepEqual(a.log, b.log);
  assert.ok([0, 1, 2].includes(a.m.winner));
  for (let s = 1; s < 40; s++) {
    const { m } = playMatch(s * 7919);
    assert.ok(m.scores.every((v) => v >= -1000 && v <= 1000), 'within the board range');
  }
});

// --- table options -----------------------------------------------------------------------
function play(m) { return R.simulate(m); }
function legalBids(m, seat) { return R.bidChoices(m, seat); }

test('book bids reach 13 and the contract is the sum', () => {
  const m = R.createMatch(3, undefined, { maxBid: 13 });
  R.dealRound(m);
  assert.equal(legalBids(m, 0).length, 14);
  assert.throws(() => R.placeBid(m, 0, 14), /out of range/);
  [6, 2, 5, 0].forEach((b, s) => R.placeBid(m, s, b));
  assert.equal(R.contractBid(m.roundState.bids[0]) + R.contractBid(m.roundState.bids[2]), 11);
  const classic = R.createMatch(3);
  R.dealRound(classic);
  assert.throws(() => R.placeBid(classic, 0, 4), /out of range/);
});

test('the bag penalty costs 100 at ten bags and rolls the count back', () => {
  const m = R.createMatch(5, undefined, { bagPenalty: true, bags: [8, 0], handSize: 5, rounds: 1 });
  assert.deepEqual(m.bags, [8, 0]);
  R.dealRound(m);
  [0, 0, 0, 0].forEach((b, s) => R.placeBid(m, s, b));
  const rs = m.roundState;
  rs.tricksWon = [3, 1, 1, 0];
  const r = R.scoreRound(m);
  assert.equal(r.teams[0].bagPenalty, 100);
  assert.equal(m.bags[0], 2);
  assert.equal(r.teams[0].delta, 4 - 100);
});

test('play to a target score ends when one side reaches it, not after five hands', () => {
  const m = R.createMatch(8, undefined, { target: 100 });
  play(m);
  assert.ok(m.over);
  assert.ok(Math.max(...m.scores) >= 100 || m.round === R.MAX_TARGET_ROUNDS);
  assert.ok(m.endReason.startsWith('target') || m.endReason === 'round limit reached');
  assert.deepEqual(R.normOpts({ target: 10 }), {});
});

test('solo scores every seat on its own bid', () => {
  const m = R.createMatch(9, undefined, { solo: true });
  assert.equal(m.scores.length, 4);
  R.dealRound(m);
  [2, 1, 3, 0].forEach((b, s) => R.placeBid(m, s, b));
  m.roundState.tricksWon = [3, 1, 2, 7];
  const r = R.scoreRound(m);
  assert.deepEqual(r.teams.map((t) => t.delta), [21, 10, -30, 7]);
  assert.deepEqual(m.bags, [1, 0, 0, 7]);
});

test('Mirror locks the bid to the spades dealt; Whiz allows nil or that count', () => {
  const m = R.createMatch(11, undefined, { bidRule: 'mirror' });
  R.dealRound(m);
  const spades = m.roundState.hands[0].filter((c) => c.suit === 'S').length;
  assert.deepEqual(legalBids(m, 0), [spades]);
  assert.throws(() => R.placeBid(m, 0, spades + 1), /out of range|not allowed/);
  R.placeBid(m, 0, spades);
  const w = R.createMatch(11, undefined, { bidRule: 'whiz' });
  R.dealRound(w);
  const ws = w.roundState.hands[0].filter((c) => c.suit === 'S').length;
  assert.deepEqual(legalBids(w, 0), ws ? ['nil', ws] : ['nil']);
  assert.throws(() => R.placeBid(w, 0, 0), /out of range/);
});

test('Suicide makes one partner bid nil and the other at least four', () => {
  const m = R.createMatch(12, undefined, { bidRule: 'suicide' });
  R.dealRound(m);
  assert.deepEqual(legalBids(m, 0).slice(0, 2), ['nil', 4]);
  R.placeBid(m, 0, 'nil');
  R.placeBid(m, 1, 'nil');
  assert.equal(legalBids(m, 2).includes('nil'), false);
  assert.equal(Math.min(...legalBids(m, 2)), 4);
  assert.throws(() => R.placeBid(m, 2, 3));
  R.placeBid(m, 2, 5);
  assert.deepEqual(legalBids(m, 3), Math.min(...legalBids(m, 3)) === 4 ? legalBids(m, 3) : []);
  assert.deepEqual(R.normOpts({ solo: true, bidRule: 'suicide' }), { solo: true });
});

test('the joker decks deal 52 cards and rank jokers over the ace', () => {
  for (const deck of ['jja', 'jjda']) {
    const m = R.createMatch(4, undefined, { deck });
    const rs = R.dealRound(m);
    const all = rs.hands.flat();
    assert.equal(all.length, 52);
    assert.ok(all.some((c) => c.rank === 'BJ') && all.some((c) => c.rank === 'LJ'));
    assert.equal(all.filter((c) => c.rank === '2').length, 2);
  }
  const big = { suit: 'S', rank: 'BJ', tv: 200 }, lit = { suit: 'S', rank: 'LJ', tv: 199 };
  const two = { suit: 'S', rank: '2', tv: 198 }, ace = { suit: 'S', rank: 'A' };
  assert.equal(R.trickWinner([{ seat: 0, card: ace }, { seat: 1, card: two }, { seat: 2, card: lit }, { seat: 3, card: big }]), 3);
  assert.equal(R.trickWinner([{ seat: 0, card: ace }, { seat: 1, card: two }]), 1);
});

test('Boston: taking every trick wins the match at once', () => {
  const m = R.createMatch(6, undefined, { boston: true });
  R.dealRound(m);
  [3, 1, 3, 1].forEach((b, s) => R.placeBid(m, s, b));
  m.roundState.tricksWon = [7, 0, 6, 0];
  const r = R.scoreRound(m);
  assert.equal(r.gameOver, true);
  assert.equal(m.winner, 0);
  assert.equal(r.boston, 0);
  assert.equal(m.round, 1);
});

test('every option combination plays out between AI seats and stays legal', () => {
  const combos = [{ maxBid: 13 }, { bidRule: 'mirror' }, { bidRule: 'whiz' }, { bidRule: 'suicide' }, { solo: true, target: 80 }, { deck: 'jjda', boston: true }, { deck: 'jja', solo: true }];
  for (const [i, o] of combos.entries()) for (const t of [undefined, 'nil']) {
    const m = play(R.createMatch(50 + i, t, o));
    assert.ok(m.over, JSON.stringify(o));
    assert.ok(m.scores.every(Number.isFinite));
  }
});
