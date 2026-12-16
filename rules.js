'use strict';

/* Spade Contract — Spades-style trick-taking rules engine.
 * Pure, deterministic, and browser-safe: exposes window.Rules in the page
 * and module.exports under Node. Rendering layers query legality and apply
 * transitions only through the functions exported here. */

(function (global) {

const SUITS = ['S', 'H', 'D', 'C']; // spade, heart, diamond, club
const RANKS = ['A', 'K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3', '2'];

// 0=South(bottom) 1=West(left) 2=North(top) 3=East(right)
const SEATS = ['south', 'west', 'north', 'east'];

const ROUNDS_PER_MATCH = 5;
const POINTS_PER_TRICK_BID = 10;
const BAG_LIMIT = 10;
const BAG_PENALTY = 100;
const MAX_TARGET_ROUNDS = 20;
const BIDRULES = ['free', 'mirror', 'whiz', 'suicide'];
const DECKS = ['std', 'jja', 'jjda'];
const CLOCKS = [0, 7, 15, 30, 60];
const DRILLS = ['bid', 'nil', 'bags'];

/* Table options (match.opts keeps only the non-default keys, so older saves
 * and default matches are unchanged): maxBid 3|13, target 0|score, solo,
 * bidRule free|mirror|whiz|suicide, deck std|jja|jjda (jokers), boston,
 * clock seconds, rounds, handSize, drill, bags (starting bags). */
function normOpts(o) {
  const out = {};
  if (!o || typeof o !== 'object') return out;
  const solo = o.solo === true;
  let rule = BIDRULES.indexOf(o.bidRule) > 0 ? o.bidRule : 'free';
  if (solo && rule === 'suicide') rule = 'free';
  if (rule !== 'free') out.bidRule = rule;
  if (o.maxBid === 13 || rule !== 'free') out.maxBid = 13;
  if (Number.isInteger(o.target) && o.target >= 50 && o.target <= 1000) out.target = o.target;
  if (solo) out.solo = true;
  if (DECKS.indexOf(o.deck) > 0) out.deck = o.deck;
  if (o.boston === true) out.boston = true;
  if (CLOCKS.indexOf(o.clock) > 0) out.clock = o.clock;
  if (Number.isInteger(o.rounds) && o.rounds >= 1 && o.rounds <= 9) out.rounds = o.rounds;
  if (Number.isInteger(o.handSize) && o.handSize >= 3 && o.handSize <= 13) out.handSize = o.handSize;
  if (DRILLS.indexOf(o.drill) !== -1) out.drill = o.drill;
  return out;
}
function opt(match, key, dflt) {
  const v = match && match.opts ? match.opts[key] : undefined;
  return v === undefined ? dflt : v;
}
function groupsOf(match) { return opt(match, 'solo', false) ? [[0], [1], [2], [3]] : [[0, 2], [1, 3]]; }
function nilActive(match) {
  const r = opt(match, 'bidRule', 'free');
  return match.table === 'nil' || r === 'whiz' || r === 'suicide';
}

function teamOf(seat) {
  // South+North = team A (0), West+East = team B (1)
  return seat % 2 === 0 ? 0 : 1;
}

/* deck: 'std' | 'jja' (joker, joker, ace) | 'jjda' (joker, joker, deuce, ace).
 * Jokers are the top spades; with them the 2♥ and 2♦ leave so 52 cards deal evenly.
 * Cards that outrank their face carry tv, the trump value. */
function makeDeck(deck) {
  const cards = [];
  const jokers = deck === 'jja' || deck === 'jjda';
  for (let s = 0; s < SUITS.length; s++) {
    for (let r = 0; r < RANKS.length; r++) {
      if (jokers && RANKS[r] === '2' && SUITS[s] !== 'S' && (SUITS[s] === 'H' || SUITS[s] === 'D')) continue;
      const c = { suit: SUITS[s], rank: RANKS[r] };
      if (deck === 'jjda' && c.suit === 'S' && c.rank === '2') c.tv = 198;
      cards.push(c);
    }
  }
  if (jokers) {
    cards.push({ suit: 'S', rank: 'BJ', tv: 200 });
    cards.push({ suit: 'S', rank: 'LJ', tv: 199 });
  }
  return cards;
}

/* Deterministic Fisher-Yates shuffle driven by a LCG seeded stream. */
function shuffle(deck, seed) {
  let s = (seed >>> 0) || 1;
  for (let i = deck.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const j = s % (i + 1);
    const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
  }
  return deck;
}

function rankValue(rank) {
  // A=13 (highest) ... 2=1 (lowest)
  const i = RANKS.indexOf(rank);
  return i < 0 ? 0 : RANKS.length - i;
}

function cardValue(card) { return card.tv || rankValue(card.rank); }

/* --- match / round state --- */

/* options.bagPenalty (opt-in): every 10 accumulated bags cost 100 points and
 * the bag count rolls back by 10. Absent, matches and saves score as before. */
function createMatch(seed, table, options) {
  const s = (typeof seed === 'number' && isFinite(seed)) ? (seed >>> 0)
    : ((Date.now() ^ 0x9e3779b9) >>> 0);
  const opts = normOpts(options);
  const nilTable = table === 'nil' && opts.bidRule !== 'mirror';
  const n = opts.solo ? 4 : 2;
  const bags = new Array(n).fill(0);
  if (options && Array.isArray(options.bags) && options.bags.length === n) {
    for (let i = 0; i < n; i++) bags[i] = Math.max(0, Math.min(9, options.bags[i] | 0));
  }
  return {
    seed: s,
    ...(nilTable ? { table: 'nil' } : {}),
    ...(options && options.bagPenalty ? { bagPenalty: true } : {}),
    ...(Object.keys(opts).length ? { opts: opts } : {}),
    round: 0,
    scores: new Array(n).fill(0),      // team A, team B (or the four seats when solo)
    bags: bags,
    over: false,
    winner: -1,          // -1 undecided, 0 team A, 1 team B, 2 tie
    endReason: '',
    tick: 0,
    roundState: null,
  };
}

function dealRound(match) {
  if (match.over) return null;
  match.round += 1;
  const deck = shuffle(makeDeck(opt(match, 'deck', 'std')), (match.seed ^ (match.round * 2654435761)) >>> 0);
  const size = opt(match, 'handSize', 13);
  const hands = [[], [], [], []];
  for (let i = 0; i < size * 4; i++) {
    hands[i % 4].push(deck[i]);
  }
  // sort each hand by suit then rank for readability
  for (const hand of hands) {
    hand.sort((a, b) => (SUITS.indexOf(a.suit) - SUITS.indexOf(b.suit)) ||
      (cardValue(b) - cardValue(a)));
  }
  match.roundState = {
    phase: 'bid',                 // bid | play | scored
    ...(match.table === 'nil' ? { handRevealed: false } : {}),
    currentBidder: 0,
    bids: [null, null, null, null],
    hands: hands,
    leadSuit: null,
    trick: [],                    // [{ seat, card }] in play order
    tricksWon: [0, 0, 0, 0],
    currentSeat: 0,
    lastTrickWinner: -1,
  };
  return match.roundState;
}

/* --- legality --- */

function legalPlays(match, seat) {
  const rs = match.roundState;
  if (!rs || match.over || rs.phase !== 'play') return [];
  if (seat !== rs.currentSeat) return [];
  const hand = rs.hands[seat];
  const legal = [];
  let hasLead = false;
  if (rs.leadSuit) {
    for (let i = 0; i < hand.length; i++) {
      if (hand[i].suit === rs.leadSuit) { hasLead = true; break; }
    }
  }
  for (let i = 0; i < hand.length; i++) {
    if (!rs.leadSuit || !hasLead || hand[i].suit === rs.leadSuit) legal.push(i);
  }
  return legal;
}

function isLegal(match, seat, cardIdx) {
  return legalPlays(match, seat).indexOf(cardIdx) !== -1;
}

/* --- bidding --- */

function nilPoints(bid) {
  return bid === 'nil' ? 100 : bid === 'blind-nil' ? 200 : 0;
}

function contractBid(bid) {
  return typeof bid === 'number' ? bid : 0;
}

function revealHand(match) {
  const rs = match.roundState;
  if (match.table !== 'nil' || !rs || match.over || rs.phase !== 'bid' || rs.currentBidder !== 0 || rs.handRevealed) return false;
  rs.handRevealed = true;
  match.tick++;
  return true;
}

function spadeCount(hand) {
  let n = 0;
  for (const c of hand) if (c.suit === 'S') n++;
  return n;
}

/* The bids a seat may make right now under the table's options. */
function bidChoices(match, seat) {
  const rs = match.roundState;
  if (!rs || match.over || rs.phase !== 'bid' || seat !== rs.currentBidder) return [];
  const rule = opt(match, 'bidRule', 'free');
  const max = opt(match, 'maxBid', 3);
  const nil = nilActive(match);
  if (match.table === 'nil' && seat === 0 && rs.handRevealed === false) return ['blind-nil'];
  const num = (n) => (n === 0 && nil ? 'nil' : n);
  const spades = spadeCount(rs.hands[seat]);
  let list = [];
  if (rule === 'mirror') list = [num(spades)];
  else if (rule === 'whiz') list = spades > 0 ? ['nil', spades] : ['nil'];
  else if (rule === 'suicide') {
    const pb = rs.bids[(seat + 2) % 4];
    const high = [];
    for (let n = 4; n <= max; n++) high.push(n);
    if (pb === null || pb === undefined) list = ['nil'].concat(high);
    else list = (pb === 'nil' || pb === 'blind-nil') ? high : ['nil'];
  } else {
    for (let n = 0; n <= max; n++) list.push(num(n));
    if (match.table === 'nil') list = list.filter((b) => b !== 0);
  }
  return list;
}

function placeBid(match, seat, bid) {
  const rs = match.roundState;
  if (!rs || match.over || rs.phase !== 'bid') throw new Error('not bidding phase');
  if (seat !== rs.currentBidder) throw new Error('not this seat\'s bid');
  if (nilPoints(bid)) {
    if (!nilActive(match)) throw new Error('nil bids are unavailable');
    if (bid === 'blind-nil' && (seat !== 0 || rs.handRevealed !== false)) throw new Error('the bid must be blind');
  } else if (!Number.isInteger(bid) || bid < (nilActive(match) ? 1 : 0) || bid > opt(match, 'maxBid', 3)) {
    throw new Error('bid out of range');
  }
  if (match.table === 'nil' && seat === 0 && bid !== 'blind-nil' && !rs.handRevealed) throw new Error('reveal the hand before bidding');
  if (bidChoices(match, seat).indexOf(bid) === -1) throw new Error('bid not allowed at this table');
  rs.bids[seat] = bid;
  rs.currentBidder = (rs.currentBidder + 1) % 4;
  if (rs.bids.every(b => b !== null)) {
    if (match.table === 'nil') rs.handRevealed = true;
    rs.phase = 'play';
    rs.currentSeat = 0;
    rs.leadSuit = null;
    rs.trick = [];
  }
  match.tick++;
  return rs.bids.slice();
}

/* Heuristic AI bid: expected tricks from trump length and high cards. With
 * book bids (maxBid above 3) it estimates the real trick count. */
function aiBid(hand, nilAllowed, maxBid) {
  const spades = spadeCount(hand);
  if (nilAllowed && spades <= 2 &&
      !hand.some(c => c.suit === 'S' && cardValue(c) >= 10) &&
      hand.filter(c => c.suit !== 'S' && rankValue(c.rank) >= 12).length <= 1) return 'nil';
  if (maxBid > 3) {
    let tricks = 0;
    for (const c of hand) {
      const v = cardValue(c);
      if (c.suit === 'S' && v >= 13) tricks += 1;
      else if (c.rank === 'A') tricks += 1;
      else if (c.rank === 'K') tricks += c.suit === 'S' ? 0.8 : 0.6;
      else if (c.rank === 'Q') tricks += 0.25;
    }
    if (spades > 3) tricks += (spades - 3) * 0.8;
    const suitCount = (s) => hand.filter(c => c.suit === s).length;
    for (const s of ['H', 'D', 'C']) if (suitCount(s) === 0 && spades >= 2) tricks += 0.5;
    return Math.max(nilAllowed ? 1 : 0, Math.min(maxBid, Math.round(tricks)));
  }
  let strength = 0;
  for (const c of hand) {
    if (c.suit === 'S') strength += 0.6;
    if (c.rank === 'A') strength += 0.75;
    else if (c.rank === 'K') strength += 0.4;
    if (c.rank === 'BJ' || c.rank === 'LJ') strength += 0.75;
  }
  return Math.max(nilAllowed ? 1 : 0, Math.min(3, Math.round(strength / 2)));
}

/* The AI's bid for a seat, bent to what the table's bidding rule allows. */
function aiBidFor(match, seat) {
  const rs = match.roundState;
  const choices = bidChoices(match, seat);
  const max = opt(match, 'maxBid', 3);
  const rule = opt(match, 'bidRule', 'free');
  let want = aiBid(rs.hands[seat], nilActive(match), max);
  if (rule === 'suicide' && want !== 'nil') {
    const pb = rs.bids[(seat + 2) % 4];
    if (pb === null) {
      const strength = rs.hands[seat].filter(c => c.suit === 'S').length + rs.hands[seat].filter(c => rankValue(c.rank) >= 13).length;
      if (strength < 4) want = 'nil';
    }
  }
  if (choices.indexOf(want) !== -1) return want;
  const nums = choices.filter(c => typeof c === 'number');
  if (!nums.length) return choices[0];
  if (want === 'nil') return nums[0];
  return nums.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));
}

/* --- trick play --- */

function cardBeats(a, b, leadSuit) {
  // true if card a beats card b, given b was played earlier this trick
  if (a.suit === b.suit) return cardValue(a) > cardValue(b);
  if (a.suit === 'S') return true;
  if (b.suit === 'S') return false;
  return a.suit === leadSuit && b.suit !== leadSuit;
}

function trickWinner(trick) {
  let best = trick[0];
  const leadSuit = trick[0].card.suit;
  for (let i = 1; i < trick.length; i++) {
    if (cardBeats(trick[i].card, best.card, leadSuit)) best = trick[i];
  }
  return best.seat;
}

function playCard(match, seat, cardIdx) {
  const rs = match.roundState;
  if (!isLegal(match, seat, cardIdx)) throw new Error('illegal move');
  const card = rs.hands[seat].splice(cardIdx, 1)[0];
  if (rs.trick.length === 0) rs.leadSuit = card.suit;
  rs.trick.push({ seat: seat, card: card });
  rs.currentSeat = (seat + 1) % 4;

  let completed = null;
  if (rs.trick.length === 4) {
    const winner = trickWinner(rs.trick);
    rs.tricksWon[winner]++;
    rs.lastTrickWinner = winner;
    completed = { winner: winner, team: teamOf(winner) };
  }
  match.tick++;
  return { card: card, completed: completed };
}

/* Called after the UI has shown a finished trick. Clears it and, when the
 * hand is empty, scores the round and possibly ends the match. */
function collectTrick(match) {
  const rs = match.roundState;
  if (!rs || rs.trick.length < 4) return null;
  rs.trick = [];
  rs.leadSuit = null;
  rs.currentSeat = rs.lastTrickWinner;
  if (rs.hands[0].length === 0) {
    rs.phase = 'scored';
    return scoreRound(match);
  }
  return null;
}

function scoreRound(match) {
  const rs = match.roundState;
  const groups = groupsOf(match);
  const solo = groups.length === 4;
  const tie = solo ? 4 : 2;
  const size = opt(match, 'handSize', 13);
  const result = { round: match.round, teams: [], gameOver: false, winner: -1 };
  const taken = [];
  groups.forEach((seats, team) => {
    let contract = 0;
    let took = 0;
    let nilDelta = 0;
    let nilBags = 0;
    let all = 0;
    for (const seat of seats) {
      const bid = rs.bids[seat];
      const tricks = rs.tricksWon[seat];
      all += tricks;
      const points = nilActive(match) ? nilPoints(bid) : 0;
      if (points) {
        const delta = tricks === 0 ? points : -points;
        if (!result.nilResults) result.nilResults = [];
        result.nilResults.push({ seat, bid, delta });
        nilDelta += delta;
        nilBags += tricks;
      } else {
        contract += contractBid(bid);
        took += tricks;
      }
    }
    taken.push(all);
    let delta;
    if (took >= contract) {
      delta = contract * POINTS_PER_TRICK_BID + (took - contract);
      match.bags[team] += took - contract;
    } else {
      delta = -contract * POINTS_PER_TRICK_BID;
    }
    match.bags[team] += nilBags;
    delta += nilDelta + nilBags;
    let bagPenalty = 0;
    if (match.bagPenalty) {
      while (match.bags[team] >= BAG_LIMIT) {
        match.bags[team] -= BAG_LIMIT;
        bagPenalty += BAG_PENALTY;
      }
      delta -= bagPenalty;
    }
    match.scores[team] += delta;
    const entry = { contract: contract, taken: took, delta: delta, total: match.scores[team] };
    if (match.bagPenalty) entry.bagPenalty = bagPenalty;
    result.teams.push(entry);
  });
  const leaders = () => {
    const best = Math.max.apply(null, match.scores);
    const at = [];
    match.scores.forEach((v, i) => { if (v === best) at.push(i); });
    return at;
  };
  const finish = (winner, reason) => {
    match.over = true;
    match.winner = winner;
    match.endReason = reason;
    result.gameOver = true;
    result.winner = winner;
  };
  const boston = opt(match, 'boston', false) && size === 13 ? taken.indexOf(13) : -1;
  const target = opt(match, 'target', 0);
  if (boston !== -1) {
    result.boston = boston;
    finish(boston, 'boston after ' + match.round + ' rounds');
  } else if (target) {
    const at = leaders();
    if (match.scores[at[0]] >= target && at.length === 1) finish(at[0], 'target ' + target + ' reached after ' + match.round + ' rounds');
    else if (match.round >= MAX_TARGET_ROUNDS) finish(at.length === 1 ? at[0] : tie, 'round limit reached');
  } else if (match.round >= opt(match, 'rounds', ROUNDS_PER_MATCH)) {
    const at = leaders();
    finish(at.length === 1 ? at[0] : tie, 'match complete after ' + match.round + ' rounds');
  }
  return result;
}

/* Play a whole match with the AI in every seat (the other tables of a knockout). */
function simulate(match) {
  let guard = 0;
  while (!match.over && guard++ < 40) {
    dealRound(match);
    let rs = match.roundState;
    revealHand(match);
    while (rs.phase === 'bid') {
      const seat = rs.currentBidder;
      placeBid(match, seat, aiBidFor(match, seat));
    }
    while (rs.phase === 'play') {
      if (rs.trick.length === 4) { collectTrick(match); continue; }
      playCard(match, rs.currentSeat, aiChoose(match, rs.currentSeat));
    }
  }
  return match;
}

/* Simple AI card choice over legal indices. */
function aiChoose(match, seat) {
  const rs = match.roundState;
  const legal = legalPlays(match, seat);
  if (legal.length === 0) return -1;
  const hand = rs.hands[seat];

  const lowest = (idxs) => idxs.reduce((a, b) =>
    cardValue(hand[a]) < cardValue(hand[b]) ? a : b);
  const byStrength = (a, b) => cardValue(hand[a]) - cardValue(hand[b]);

  if (rs.trick.length === 0) {
    // lead: cheapest non-trump if possible, else cheapest card
    const nonTrump = legal.filter(i => hand[i].suit !== 'S');
    return lowest(nonTrump.length ? nonTrump : legal);
  }

  // partner's card currently winning? then duck with the cheapest card
  const currentWinnerSeat = trickWinner(rs.trick);
  const partnerWinning = teamOf(currentWinnerSeat) === teamOf(seat) && currentWinnerSeat !== seat;

  const winning = legal.filter(i => {
    const candidate = { seat: seat, card: hand[i] };
    return cardBeats(candidate.card, rs.trick.find(t => t.seat === currentWinnerSeat).card, rs.leadSuit);
  });

  if (nilActive(match)) {
    if (nilPoints(rs.bids[seat]) && rs.tricksWon[seat] === 0) {
      const losing = legal.filter(i => !winning.includes(i));
      if (losing.length) return losing.slice().sort(byStrength).pop();
      return lowest(legal);
    }
    const partner = (seat + 2) % 4;
    if (nilPoints(rs.bids[partner]) && rs.tricksWon[partner] === 0 && winning.length &&
        (currentWinnerSeat === partner || !rs.trick.some(t => t.seat === partner))) {
      return winning.slice().sort(byStrength).pop();
    }
  }

  if (partnerWinning || winning.length === 0) {
    return lowest(legal);
  }
  // win as cheaply as possible
  return winning.slice().sort(byStrength)[0];
}

const Rules = {
  SUITS: SUITS,
  RANKS: RANKS,
  SEATS: SEATS,
  ROUNDS_PER_MATCH: ROUNDS_PER_MATCH,
  BAG_LIMIT: BAG_LIMIT,
  BAG_PENALTY: BAG_PENALTY,
  teamOf: teamOf,
  makeDeck: makeDeck,
  shuffle: shuffle,
  rankValue: rankValue,
  createMatch: createMatch,
  dealRound: dealRound,
  legalPlays: legalPlays,
  isLegal: isLegal,
  placeBid: placeBid,
  revealHand: revealHand,
  contractBid: contractBid,
  aiBid: aiBid,
  aiBidFor: aiBidFor,
  bidChoices: bidChoices,
  normOpts: normOpts,
  groupsOf: groupsOf,
  nilActive: nilActive,
  cardValue: cardValue,
  simulate: simulate,
  MAX_TARGET_ROUNDS: MAX_TARGET_ROUNDS,
  CLOCKS: CLOCKS,
  trickWinner: trickWinner,
  playCard: playCard,
  collectTrick: collectTrick,
  scoreRound: scoreRound,
  aiChoose: aiChoose,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Rules;
}
global.Rules = Rules;

})(typeof window !== 'undefined' ? window : globalThis);
