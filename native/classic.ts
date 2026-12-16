// The pure scripts, shared with the node tests and evaluated as classic
// scripts (their globals land on globalThis): the rules (rules.js: deal,
// bidding, legal plays, tricks, scoring, the AI), the save logic (store.js:
// snapshot checks, the browser build's checksummed doc, the merge).
import { loadClassic } from "starhermit:script";

for (const f of ["rules.js", "store.js"]) loadClassic(f);

export type Suit = "S" | "H" | "D" | "C";
export interface Card { suit: Suit; rank: string; tv?: number }
export interface Play { seat: number; card: Card }
export type NilBid = "nil" | "blind-nil";
export type Bid = number | NilBid;
export interface RoundState {
  phase: "bid" | "play" | "scored";
  currentBidder: number;
  bids: (Bid | null)[];
  handRevealed?: boolean;
  hands: Card[][];
  leadSuit: Suit | null;
  trick: Play[];
  tricksWon: number[];
  currentSeat: number;
  lastTrickWinner: number;
}
export type BidRule = "free" | "mirror" | "whiz" | "suicide";
export type DeckKind = "std" | "jja" | "jjda";
export interface MatchOpts {
  maxBid?: number; target?: number; solo?: boolean; bidRule?: BidRule; deck?: DeckKind; boston?: boolean;
  clock?: number; rounds?: number; handSize?: number; drill?: "bid" | "nil" | "bags";
}
export interface Knockout { seed: number; stage: number; alive: number[]; opp: number; purse: number; next?: boolean }
export interface Match {
  seed: number; round: number; scores: number[]; bags: number[];
  table?: "nil"; bagPenalty?: boolean; opts?: MatchOpts; ko?: Knockout;
  over: boolean; winner: number; endReason: string; tick: number; roundState: RoundState | null;
}
export interface TeamResult { contract: number; taken: number; delta: number; total: number; bagPenalty?: number }
export interface NilResult { seat: number; bid: NilBid; delta: number }
export interface RoundResult { round: number; teams: TeamResult[]; gameOver: boolean; winner: number; nilResults?: NilResult[]; boston?: number }

interface RulesApi {
  SUITS: Suit[]; RANKS: string[]; SEATS: string[]; ROUNDS_PER_MATCH: number;
  teamOf(seat: number): number;
  createMatch(seed?: number, table?: "nil", options?: MatchOpts & { bagPenalty?: boolean; bags?: number[] }): Match;
  bidChoices(m: Match, seat: number): Bid[];
  aiBidFor(m: Match, seat: number): Bid;
  groupsOf(m: Match): number[][];
  nilActive(m: Match): boolean;
  simulate(m: Match): Match;
  cardValue(c: Card): number;
  MAX_TARGET_ROUNDS: number;
  CLOCKS: number[];
  dealRound(m: Match): RoundState | null;
  legalPlays(m: Match, seat: number): number[];
  isLegal(m: Match, seat: number, idx: number): boolean;
  placeBid(m: Match, seat: number, bid: Bid): (Bid | null)[];
  revealHand(m: Match): boolean;
  contractBid(bid: Bid | null): number;
  aiBid(hand: Card[], nilAllowed?: boolean, maxBid?: number): Bid;
  trickWinner(trick: Play[]): number;
  playCard(m: Match, seat: number, idx: number): { card: Card; completed: { winner: number; team: number } | null };
  collectTrick(m: Match): RoundResult | null;
  aiChoose(m: Match, seat: number): number;
}
interface StoreApi {
  pickMatch(a: Match | null, b: Match | null, preferB: boolean): Match | null;
  sanitizeMatch(m: unknown, rules: RulesApi): Match | null;
  readForeign(text: string | null): { savedAt: string; match: Match | null } | null;
  canon(v: unknown): string;
}
const G = globalThis as unknown as {
  Rules: RulesApi; SpadeStore: StoreApi;
};
export const Rules = G.Rules;
export const Store = G.SpadeStore;
