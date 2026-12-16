// The game controller (the browser build's ui.js without its DOM): the
// match state from rules.js, bidding and trick play for the human (South)
// and the three AI seats, the pacing between AI steps (650 ms a bid or card,
// 1.1 s to show a finished trick, 2.5 s between rounds), the round and match
// results, the status line, the leaderboard post, and the save mirror. Time
// is the runtime's fixed steps (60 a second): a pending step counts down in
// onFixedUpdate, so slow frames, a hidden window and play scripts never
// change the pacing. A new match bumps the generation and drops the pending
// step, so a step queued for the previous match never acts on the new one.
import { Rules, type Bid, type BidRule, type Card, type DeckKind, type Match, type MatchOpts, type NilResult, type RoundResult, type Suit } from "./classic.ts";
import * as audio from "./audio.ts";
import { N, S, T } from "./i18n.ts";
import * as platform from "./platform.ts";

export const HUMAN = 0;
const STEP_HZ = 60;
const AI_DELAY = Math.round(0.45 * STEP_HZ);
const TRICK_PAUSE = Math.round(0.8 * STEP_HZ);
const ROUND_PAUSE = Math.round(2 * STEP_HZ);

const SUIT_GLYPH: Record<Suit, string> = { S: "♠", H: "♥", D: "♦", C: "♣" };
const SUIT_NAME: Record<Suit, string> = { S: N("Spades"), H: N("Hearts"), D: N("Diamonds"), C: N("Clubs") };
const SEAT_NAMES = [N("South (You)"), N("West"), N("North (Partner)"), N("East")];
const SEAT_SHORT = [N("South"), N("West"), N("North"), N("East")];
export const seatLabel = (seat: number): string => T(SEAT_NAMES[seat]!);
export const suitName = (s: Suit): string => T(SUIT_NAME[s]);
export const cardText = (c: Card): string => c.rank + SUIT_GLYPH[c.suit];
export const cardAria = (c: Card): string => c.rank === "BJ" ? T("Big Joker") : c.rank === "LJ" ? T("Little Joker")
  : T("{rank} of {suit}", { rank: c.rank, suit: suitName(c.suit) });
export const isRed = (c: Card): boolean => c.suit === "H" || c.suit === "D";

export const state = {
  match: null as Match | null,
  busy: false,
  /** A transient status line (the follow-suit notice) until the next state change. */
  notice: null as (() => string) | null,
  /** The last round's result line, shown while the round is scored. */
  roundLine: null as (() => string) | null,
  nilResults: [] as NilResult[],
  /** The drill's coaching line once its hand is scored. */
  coach: null as (() => string) | null,
  /** The knockout line (who you face, or how it ended). */
  koLine: null as (() => string) | null,
  /** The knockout match is over and you advance: the button starts the next round. */
  koNext: false,
  /** Final score / winner lines once the match is over. */
  result: null as { score: () => string; winner: () => string } | null,
  /** The leaderboard line (signed in only). */
  lb: null as platform.Posted | "posting" | null,
  /** Bumped on every state change (the save mirror, focus and announcements follow it). */
  version: 0,
};

// -- table rules (the Table rules dialog; every new match uses them) -----------------------
export const BID_RULES: BidRule[] = ["free", "mirror", "whiz", "suicide"];
export const DECKS: DeckKind[] = ["std", "jja", "jjda"];
export const TARGETS = [0, 200, 300, 500];
export interface TableRules { nil: boolean; maxBid: number; bagPenalty: boolean; target: number; solo: boolean; bidRule: BidRule; deck: DeckKind; boston: boolean; clock: number; quick: boolean }
export const rules: TableRules = { nil: false, maxBid: 3, bagPenalty: false, target: 0, solo: false, bidRule: "free", deck: "std", boston: false, clock: 0, quick: false };
export function cycleRule(key: keyof TableRules): void {
  const next = <T>(list: T[], v: T): T => list[(list.indexOf(v) + 1) % list.length]!;
  switch (key) {
    case "maxBid": rules.maxBid = rules.maxBid === 3 ? 13 : 3; break;
    case "target": rules.target = next(TARGETS, rules.target); break;
    case "bidRule": rules.bidRule = next(BID_RULES, rules.bidRule); break;
    case "deck": rules.deck = next(DECKS, rules.deck); break;
    case "clock": rules.clock = next(Rules.CLOCKS, rules.clock); break;
    default: (rules[key] as boolean) = !rules[key];
  }
  if (rules.solo && rules.bidRule === "suicide") rules.bidRule = "free";
  if (rules.bidRule !== "free") rules.maxBid = 13;
}
function rulesOptions(): MatchOpts & { bagPenalty?: boolean } {
  return {
    maxBid: rules.maxBid, target: rules.target, solo: rules.solo, bidRule: rules.bidRule, deck: rules.deck,
    boston: rules.boston, clock: rules.clock, ...(rules.quick ? { rounds: 3, handSize: 7 } : {}), ...(rules.bagPenalty ? { bagPenalty: true } : {}),
  };
}
/** A resumed match shows its own rules in the dialog. */
function adoptRules(m: Match): void {
  const o = m.opts ?? {};
  Object.assign(rules, { nil: m.table === "nil", maxBid: o.maxBid ?? 3, bagPenalty: !!m.bagPenalty, target: o.target ?? 0, solo: !!o.solo,
    bidRule: o.bidRule ?? "free", deck: o.deck ?? "std", boston: !!o.boston, clock: o.clock ?? 0, quick: o.handSize === 7 && o.rounds === 3 });
}

// -- events for the view (sparks, the fresh-card animation) -------------------------------
export type ViewEvent = { type: "card"; seat: number } | { type: "trick"; seat: number; ours: boolean } | { type: "match"; won: boolean } | { type: "deal" };
const viewListeners: ((e: ViewEvent) => void)[] = [];
export function onView(fn: (e: ViewEvent) => void): void { viewListeners.push(fn); }
const emit = (e: ViewEvent): void => { for (const fn of viewListeners) fn(e); };
let announceHook: (text: string) => void = () => undefined;
export function onAnnounce(fn: (text: string) => void): void { announceHook = fn; }

// -- pacing ---------------------------------------------------------------------------------
let generation = 0;
let pending: { steps: number; gen: number; fn: () => void } | null = null;
function later(fn: () => void, steps: number): void { pending = { steps, gen: generation, fn }; }
// -- bid and play clocks (Table rules: 7, 15, 30 or 60 s) --------------------------------------
let clockSteps = 0;
let clockKey = -1;
/** Seconds left on your clock, or null when no clock runs. */
export function clockLeft(): number | null {
  const limit = state.match?.opts?.clock;
  if (!limit || clockKey !== state.version || !(humanBidding() || humanPlaying())) return null;
  return Math.max(0, Math.ceil(clockSteps / STEP_HZ));
}
function tickClock(): void {
  const m = state.match;
  const limit = m?.opts?.clock;
  if (!m || !limit || !(humanBidding() || humanPlaying())) { clockKey = -1; return; }
  if (clockKey !== state.version) { clockKey = state.version; clockSteps = limit * STEP_HZ; return; }
  if (--clockSteps > 0) return;
  clockKey = -1;
  if (humanBidding()) {
    if (handHidden()) revealHand();
    const choices = Rules.bidChoices(m, HUMAN);
    const pick = choices.includes("nil") ? "nil" : choices.filter((c): c is number => typeof c === "number").sort((x, y) => x - y)[0] ?? choices[0]!;
    onBid(pick);
  } else onCardClick(Rules.aiChoose(m, HUMAN));
}
/** One fixed step (onFixedUpdate). */
export function step(): void {
  tickClock();
  if (!pending) return;
  if (--pending.steps > 0) return;
  const p = pending;
  pending = null;
  if (p.gen === generation) p.fn();
}

function changed(): void {
  state.version++;
  state.notice = null;
  platform.saveMatch(state.match);
}

/** A spade cutting a non-spade lead gets the trump accent; every other play is a plain card sound. */
function playCardSfx(card: Card): void {
  const rs = state.match?.roundState;
  if (card.suit === "S" && rs && rs.leadSuit && rs.leadSuit !== "S") audio.play("spadeTrump");
  else audio.play("cardPlay");
}

// -- the status line and titles (ui.js renderPhase) ---------------------------------------
export function bidLabel(bid: Bid | null): string {
  if (bid === "nil") return T("Nil");
  if (bid === "blind-nil") return T("Blind Nil");
  return bid === null ? "…" : String(bid);
}
export function nilResultLabel(result: NilResult): string {
  return T("{seat}: {bid} ({points})", { seat: seatLabel(result.seat), bid: bidLabel(result.bid),
    points: `${result.delta > 0 ? "+" : ""}${result.delta}` });
}
export const isSolo = (m: Match | null = state.match): boolean => !!m?.opts?.solo;
export function scorerLabel(i: number): string { return isSolo() ? seatLabel(i) : i === 0 ? T("Team A (South / North)") : T("Team B (West / East)"); }
function bidSummary(): string {
  const rs = state.match!.roundState!;
  return rs.bids.map((b, i) => `${T(SEAT_SHORT[i]!)} ${bidLabel(b)}`).join(" · ");
}
export function phaseTitle(): string {
  const m = state.match, rs = m?.roundState;
  if (!m || !rs) return T("Welcome");
  if (m.over) return T("Results");
  if (rs.phase === "bid") return T("Bid");
  if (rs.phase === "play") return T("Play");
  return T("Round {n} scored", { n: m.round });
}
export function statusLine(): string {
  if (state.notice) return state.notice();
  const m = state.match, rs = m?.roundState;
  if (!m || !rs) return T("Press New Game to start a match.");
  if (rs.phase === "scored" && !m.over) return state.roundLine ? state.roundLine() : "";
  if (m.over || (rs.phase === "play" && rs.trick.length === 4)) {
    return rs.lastTrickWinner >= 0 ? T("{seat} wins the trick.", { seat: seatLabel(rs.lastTrickWinner) }) : "";
  }
  if (rs.phase === "bid") {
    if (humanBidding() && handHidden()) return T("Choose Blind Nil or reveal your hand.");
    return rs.currentBidder === HUMAN
      ? T("Your bid: how many tricks will you take? ({bids})", { bids: bidSummary() })
      : T("{seat} is bidding… ({bids})", { seat: seatLabel(rs.currentBidder), bids: bidSummary() });
  }
  const a = Rules.contractBid(rs.bids[0]!) + Rules.contractBid(rs.bids[2]!);
  const b = Rules.contractBid(rs.bids[1]!) + Rules.contractBid(rs.bids[3]!);
  if (isSolo(m)) {
    return rs.currentSeat === HUMAN
      ? T("Your turn — play a highlighted card. Bids: {bids}.", { bids: bidSummary() })
      : T("{seat} is playing… Bids: {bids}.", { seat: seatLabel(rs.currentSeat), bids: bidSummary() });
  }
  return rs.currentSeat === HUMAN
    ? T("Your turn — play a highlighted card. Contracts: A {a}, B {b}.", { a, b })
    : T("{seat} is playing… Contracts: A {a}, B {b}.", { seat: seatLabel(rs.currentSeat), a, b });
}
export function roundLabel(): string {
  const m = state.match;
  const n = m ? Math.max(m.round, 1) : 0;
  if (m?.opts?.target) return T("Round {n} · first to {target}", { n, target: m.opts.target });
  return T("Round {n} / {total}", { n, total: m?.opts?.rounds ?? Rules.ROUNDS_PER_MATCH });
}
export function humanBidding(): boolean {
  const m = state.match, rs = m?.roundState;
  return !!(m && rs && rs.phase === "bid" && rs.currentBidder === HUMAN && !m.over);
}
export function handHidden(): boolean {
  return state.match?.roundState?.handRevealed === false;
}
export function revealHand(): void {
  const match = state.match;
  if (match && Rules.revealHand(match)) { audio.play("cardDeal"); changed(); }
}
export function humanPlaying(): boolean {
  const m = state.match, rs = m?.roundState;
  return !!(m && rs && !m.over && rs.phase === "play" && rs.currentSeat === HUMAN && rs.trick.length < 4 && !state.busy);
}
export function lbLine(): string | null {
  const r = state.lb;
  if (!r) return null;
  if (r === "posting") return S("leaderboardPosting");
  return !r.posted ? S("leaderboardNotPosted") : r.rank ? S("leaderboardRank", { rank: r.rank }) : S("leaderboardPosted");
}

// -- flow ---------------------------------------------------------------------------------------
function reset(): void {
  generation++;
  pending = null;
  state.busy = false;
  state.result = null;
  state.roundLine = null;
  state.nilResults = [];
  state.coach = null;
  state.koLine = null;
  state.koNext = false;
  clockKey = -1;
  state.lb = null;
}

const STAGES = [N("Round of 16"), N("Quarterfinal"), N("Semifinal"), N("Final")];
export const stageName = (stage: number): string => T(STAGES[stage]!);
const PRIZES = [0, 50, 100, 200];
let drillHand: Card[] = [];

function begin(m: Match): void {
  state.match = m;
  Rules.dealRound(m);
  drillHand = m.opts?.drill ? m.roundState!.hands[HUMAN]!.map((c) => ({ ...c })) : [];
  audio.play("cardDeal");
  emit({ type: "deal" });
  changed();
  advanceAI();
}
export function newMatch(table?: "nil"): void {
  audio.play("newGame");
  reset();
  begin(Rules.createMatch(undefined, table ?? (rules.nil ? "nil" : undefined), rulesOptions()));
}

/** The play-money knockout: 16 partnerships, four rounds; you play your table, the AI plays the others. */
function koMatch(ko: { seed: number; stage: number; alive: number[]; opp: number; purse: number }): Match {
  const m = Rules.createMatch(ko.seed + ko.stage * 7919, undefined, { boston: false });
  m.ko = ko;
  return m;
}
export function newKnockout(): void {
  audio.play("newGame");
  reset();
  const seed = (Date.now() ^ 0x5bd1e995) >>> 0;
  const m = koMatch({ seed, stage: 0, alive: Array.from({ length: 16 }, (_v, i) => i), opp: 1, purse: 0 });
  state.koLine = () => T("Knockout — {stage}: you face Team {n}.", { stage: stageName(0), n: 2 });
  begin(m);
}
export function koNextRound(): void {
  const m = state.match;
  if (!m?.ko || !state.koNext) return;
  const ko = m.ko;
  audio.play("newGame");
  reset();
  const next = koMatch(ko);
  state.koLine = () => T("Knockout — {stage}: you face Team {n}.", { stage: stageName(ko.stage), n: ko.opp + 1 });
  begin(next);
}
function koAfterMatch(m: Match, winner: number): void {
  const ko = m.ko!;
  const advance = winner !== 1;
  const alive: number[] = [];
  for (let k = 0; k < ko.alive.length / 2; k++) {
    const a = ko.alive[2 * k]!, b = ko.alive[2 * k + 1]!;
    if (k === 0) { alive.push(advance ? a : b); continue; }
    const sim = Rules.createMatch(ko.seed ^ (ko.stage * 7919) ^ (k * 104729));
    Rules.simulate(sim);
    alive.push(sim.winner === 1 ? b : a);
  }
  if (!advance) {
    const prize = PRIZES[ko.stage]!;
    state.koLine = () => T("You are out in the {stage}. Prize: {n} chips.", { stage: stageName(ko.stage), n: prize });
  } else if (ko.stage === 3) {
    const prize = ko.purse + 500;
    state.koLine = () => T("You win the knockout! Prize: {n} chips.", { n: prize });
  } else {
    const stage = ko.stage + 1;
    m.ko = { ...ko, stage, alive, opp: alive[1]!, purse: PRIZES[stage]! };
    m.ko.next = true;
    state.koNext = true;
    state.koLine = () => T("You advance to the {stage}. Prize so far: {n} chips.", { stage: stageName(stage), n: PRIZES[stage]! });
  }
}

/** Short dealt hands that coach bidding: Bid, Nil and Bag drills. */
export function newDrill(kind: "bid" | "nil" | "bags"): void {
  audio.play("newGame");
  reset();
  const opts: MatchOpts & { bagPenalty?: boolean; bags?: number[] } = { handSize: 5, rounds: 1, drill: kind };
  if (kind === "bags") { opts.bagPenalty = true; opts.bags = [8, 8]; }
  begin(Rules.createMatch(undefined, kind === "nil" ? "nil" : undefined, opts));
}
function drillCoach(m: Match, result: RoundResult): () => string {
  const rs = m.roundState!;
  const bid = rs.bids[HUMAN]!;
  const took = rs.tricksWon[HUMAN]!;
  const kind = m.opts!.drill;
  if (kind === "nil") {
    const ideal = Rules.aiBid(drillHand, true) === "nil";
    return () => ideal ? T("Coach: this hand was a good Nil: few spades and no high cards.") : T("Coach: this hand was too strong for Nil.");
  }
  if (kind === "bags") {
    const hit = result.teams[0]!.bagPenalty ?? 0;
    return () => hit ? T("Coach: the bag penalty cost you {n} points. Duck tricks once your contract is made.", { n: hit })
      : T("Coach: no bag penalty. Duck extra tricks once your contract is made.");
  }
  const ideal = Rules.aiBid(drillHand, false);
  const line = (): string => T("Coach: you bid {bid} and took {n}. A solid bid for that hand was {ideal}.", { bid: bidLabel(bid), n: took, ideal });
  return line;
}

/** ui.js resumeMatch: take a saved (or another device's) snapshot back. */
export function resumeMatch(m: Match): void {
  reset();
  state.match = m;
  adoptRules(m);
  if (m.ko) {
    const ko = m.ko;
    if (!m.over) state.koLine = () => T("Knockout — {stage}: you face Team {n}.", { stage: stageName(ko.stage), n: ko.opp + 1 });
    else if (ko.next) { state.koNext = true; state.koLine = () => T("You advance to the {stage}. Prize so far: {n} chips.", { stage: stageName(ko.stage), n: ko.purse }); }
    else if (m.winner === 1) state.koLine = () => T("You are out in the {stage}. Prize: {n} chips.", { stage: stageName(ko.stage), n: PRIZES[ko.stage]! });
    else state.koLine = () => T("You win the knockout! Prize: {n} chips.", { n: ko.purse + 500 });
  }
  const rs = m.roundState;
  // Saved during the inter-round pause (or before the first deal): settle straight into the next deal.
  if (!m.over && (!rs || rs.phase === "scored")) Rules.dealRound(m);
  emit({ type: "deal" });
  changed();
  advanceAI();
}

function advanceAI(): void {
  const m = state.match;
  if (!m || m.over || state.busy) return;
  const rs = m.roundState!;
  if (rs.phase === "bid" && rs.currentBidder !== HUMAN) {
    state.busy = true;
    later(() => {
      const seat = rs.currentBidder;
      const bid = Rules.aiBidFor(m, seat);
      Rules.placeBid(m, seat, bid);
      audio.play(bid === 0 ? "bidPass" : "bidPlace");
      state.busy = false;
      changed();
      advanceAI();
    }, AI_DELAY);
    return;
  }
  if (rs.phase !== "play") return;
  if (rs.trick.length === 4) {
    state.busy = true;
    const winner = rs.lastTrickWinner;
    emit({ type: "trick", seat: winner, ours: Rules.teamOf(winner) === 0 });
    announceHook(T("{seat} wins the trick.", { seat: seatLabel(winner) }));
    later(() => {
      const result = Rules.collectTrick(m);
      audio.play(Rules.teamOf(rs.lastTrickWinner) === 0 ? "trickWin" : "trickLose");
      state.busy = false;
      if (result) onRoundScored(result);
      else { changed(); advanceAI(); }
    }, TRICK_PAUSE);
    return;
  }
  if (rs.currentSeat !== HUMAN) {
    state.busy = true;
    later(() => {
      const seat = rs.currentSeat;
      const idx = Rules.aiChoose(m, seat);
      const played = Rules.playCard(m, seat, idx);
      playCardSfx(played.card);
      emit({ type: "card", seat });
      state.busy = false;
      changed();
      advanceAI();
    }, AI_DELAY);
  }
}

function onRoundScored(result: RoundResult): void {
  const m = state.match!;
  const solo = isSolo(m);
  const a = result.teams[0]!, b = result.teams[1]!;
  state.nilResults = result.nilResults ?? [];
  const sign = (d: number): string => (d >= 0 ? "+" : "") + d;
  const totals = (): string => result.teams.map((t, i) => `${T(SEAT_SHORT[i]!)} ${t.total}`).join(" · ");
  if (result.gameOver) {
    const w = result.winner;
    const you = w === HUMAN;
    state.result = {
      score: () => solo ? T("Final — {scores}", { scores: totals() }) : T("Final — Team A: {a} · Team B: {b}", { a: a.total, b: b.total }),
      winner: () => {
        if (m.opts?.drill) return state.coach ? state.coach() : "";
        if (result.boston !== undefined) {
          return solo ? T("Boston! {seat} took every trick and wins the match.", { seat: seatLabel(result.boston) })
            : T("Boston! {team} took every trick and wins the match.", { team: result.boston === 0 ? T("Team A") : T("Team B") });
        }
        if (solo) return w >= 4 ? T("The match is a tie.") : you ? T("You win the match!") : T("{seat} wins the match.", { seat: seatLabel(w) });
        return w === 2 ? T("The match is a tie.") : w === 0 ? T("Team A (your team) wins the contract!") : T("Team B wins the contract.");
      },
    };
    if (m.opts?.drill) state.coach = drillCoach(m, result);
    if (m.ko) koAfterMatch(m, w);
    audio.play(you || (!solo && w === 0) ? "gameWin" : "gameLose");
    if (!m.table && !m.ko && !m.bagPenalty && Object.keys(m.opts ?? {}).every((k) => k === "clock")) postToLeaderboard(a.total);
    emit({ type: "match", won: you || (!solo && w === 0) });
    announceHook(`${state.result.score()} ${state.result.winner()}`);
  } else {
    state.roundLine = () => solo
      ? T("Round {n} scored: {scores}", { n: result.round, scores: result.teams.map((t, i) => `${T(SEAT_SHORT[i]!)} ${sign(t.delta)}`).join(" · ") })
      : T("A: bid {bidA}, took {tookA} ({deltaA}) · B: bid {bidB}, took {tookB} ({deltaB})", {
        bidA: a.contract, tookA: a.taken, deltaA: sign(a.delta), bidB: b.contract, tookB: b.taken, deltaB: sign(b.delta),
      });
    audio.play("roundEnd");
    announceHook(state.roundLine());
  }
  changed();
  if (!result.gameOver) {
    state.busy = true;
    later(() => {
      state.busy = false;
      Rules.dealRound(m);
      audio.play("roundStart");
      emit({ type: "deal" });
      changed();
      advanceAI();
    }, ROUND_PAUSE);
  }
}

/** Signed in only: post your team's final match score and show the board rank. */
function postToLeaderboard(score: number): void {
  state.lb = null;
  if (!platform.signedIn()) return;
  state.lb = "posting";
  const gen = generation;
  void platform.postScore(score).then((r) => { if (gen === generation) state.lb = r; });
}

export function onBid(bid: Bid): void {
  const m = state.match, rs = m?.roundState;
  if (!m || !rs || m.over || rs.phase !== "bid" || rs.currentBidder !== HUMAN || state.busy) return;
  if (!Rules.bidChoices(m, HUMAN).includes(bid)) return;
  audio.play(bid === 0 ? "bidPass" : "bidPlace");
  Rules.placeBid(m, HUMAN, bid);
  changed();
  advanceAI();
}

export function onCardClick(idx: number): void {
  audio.play("cardSelect");
  const m = state.match, rs = m?.roundState;
  if (!m || !rs || m.over || rs.phase !== "play" || rs.currentSeat !== HUMAN || state.busy) return;
  if (!Rules.isLegal(m, HUMAN, idx)) {
    const lead = rs.leadSuit!;
    const text = (): string => T("You must follow {suit} if you can.", { suit: suitName(lead) });
    state.notice = text;
    announceHook(text());
    audio.play("invalidMove");
    return;
  }
  const played = Rules.playCard(m, HUMAN, idx);
  playCardSfx(played.card);
  emit({ type: "card", seat: HUMAN });
  changed();
  advanceAI();
}
