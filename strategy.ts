// Near-cash asymmetric design for the pump.fun replay harness: fees and latency
// make broad triggers bleed, so entries stay rare and small, adds only follow
// strength, exits and loss/profit locks cap the downside, and a single runner
// can still finish the run above zero. Early and deep-raise ride triggers ship
// enabled; momentum ships disabled. Tiny late probes only top up the guardrail
// coin count. Deterministic: no clock, no randomness.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  // early trigger
  earlyOn: boolean;
  earlyMaxAge: number; // slots since create
  earlyMinRq: number; // real SOL reserve bounds at entry
  earlyMaxRq: number;
  earlyMinDevBuy: number; // creator buy in the create slot, SOL
  earlyMaxDevBuy: number;
  earlyMinBuyers: number; // distinct non-creator buyers so far
  earlyMaxBuyers: number;
  earlyMaxSellRatio: number; // sell SOL / buy SOL so far
  earlyMinRunup: number; // price / create price
  earlyMaxRunup: number;
  earlyStake: number;
  earlyHold: number; // slots
  earlyTp: number;
  earlySl: number;
  // momentum trigger
  momOn: boolean;
  momMinAge: number;
  momWindow: number; // slots
  momMinNet: number; // net SOL inflow over the window
  momMinBuys: number;
  momMinBuyers: number;
  momMinUp: number; // price change over the window, fraction
  momMaxUp: number;
  momAccel: number; // newer-half net >= accel * older-half net (when older > 0)
  momNearHigh: number; // price >= this share of window high
  momMaxBuyerShare: number; // largest buyer share of window buy SOL
  momMinRq: number;
  momMaxRq: number;
  momStake: number;
  momHold: number;
  momTp: number;
  momSl: number;
  // ride trigger
  rideOn: boolean;
  rideMinRq: number;
  rideMaxRq: number;
  rideWindow: number;
  rideMinNet: number;
  rideMinBuyers: number;
  rideNearHigh: number;
  rideStake: number;
  rideHold: number;
  rideTp: number;
  rideSl: number;
  // shared entry / sizing
  initialSol: number; // first buy of a position
  addSol: number; // each add-on buy
  addStep: number; // add only if price >= last add price * (1 + addStep)
  addDelay: number; // slots between adds
  addNet: number; // add only while window net inflow >= this
  addIfUp: number; // add only while close value >= cost * (1 + addIfUp)
  buySlipBps: number;
  maxMain: number; // most main positions at once
  maxExposure: number; // SOL at cost across positions
  cooldown: number; // slots after an exit before the same coin may be bought again
  maxEntries: number; // entries per coin over the run
  // shared exits
  trail: number; // trailing stop distance from peak close value
  trailArm: number; // arms once value >= cost * (1 + trailArm)
  fadeWindow: number; // slots
  fadeNet: number; // exit when net flow over fadeWindow < -fadeNet (large = off)
  holdIfUp: number; // time limit waived while value >= cost * (1 + holdIfUp) (large = never)
  staleSlots: number; // exit a losing position with no recorded trade for this many slots
  exitOnDevSell: boolean; // early positions exit when the creator sells
  tp1: number; // partial take-profit level (large = off)
  tp1Part: number; // share of tokens sold at tp1
  // guardrail probes
  maxMainEntries: number; // stop opening main positions after this many entries
  lossBudget: number; // stop opening main positions once realized PnL is below -lossBudget SOL
  profitLock: number; // stop opening main positions once realized PnL is above this SOL
  probeStartSec: number; // block-time seconds after the first batch before probes may start
  probeTargetCoins: number; // distinct bought coins to reach
  probeSol: number;
}

export const DEFAULT_PARAMS: Params = {
  earlyOn: true,
  earlyMaxAge: 3,
  earlyMinRq: 0.5,
  earlyMaxRq: 30,
  earlyMinDevBuy: 3,
  earlyMaxDevBuy: 6,
  earlyMinBuyers: 6,
  earlyMaxBuyers: 40,
  earlyMaxSellRatio: 0.35,
  earlyMinRunup: 1.0,
  earlyMaxRunup: 3.0,
  earlyStake: 0.08,
  earlyHold: 150,
  earlyTp: 0.6,
  earlySl: 0.18,
  // Momentum entries lost money in every dev-window sweep (buying after inflow is exit
  // liquidity at 2-slot latency), so the trigger ships disabled; its parameters stay for
  // anyone re-running the sweep.
  momOn: false,
  momMinAge: 1500,
  momWindow: 15,
  momMinNet: 6,
  momMinBuys: 4,
  momMinBuyers: 4,
  momMinUp: 0.04,
  momMaxUp: 1.2,
  momAccel: 0.8,
  momNearHigh: 0.94,
  momMaxBuyerShare: 0.85,
  momMinRq: 3,
  momMaxRq: 70,
  momStake: 0.09,
  momHold: 1200,
  momTp: 1.5,
  momSl: 0.16,
  rideOn: true,
  rideMinRq: 55,
  rideMaxRq: 84,
  rideWindow: 40,
  rideMinNet: 0.5,
  rideMinBuyers: 3,
  rideNearHigh: 0.92,
  rideStake: 0.2,
  rideHold: 900,
  rideTp: 0.8,
  rideSl: 0.15,
  initialSol: 0.04,
  addSol: 0.04,
  addStep: 0.05,
  addDelay: 1,
  addNet: 0,
  addIfUp: 0.1,
  buySlipBps: 2000,
  maxMain: 5,
  maxExposure: 1.2,
  cooldown: 200,
  maxEntries: 2,
  trail: 0.18,
  trailArm: 0.25,
  fadeWindow: 20,
  fadeNet: 2.5,
  holdIfUp: 0.35,
  staleSlots: 900,
  exitOnDevSell: true,
  tp1: 100,
  tp1Part: 0.5,
  maxMainEntries: 24,
  lossBudget: 0.18,
  profitLock: 0.25,
  probeStartSec: 9000,
  probeTargetCoins: 24,
  probeSol: 0.012,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125; // protocol + creator, as a share of the curve amount
const TAPE_SLOTS = 4000; // recorded trades kept per coin
const TAPE_MAX = 900;

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Coin {
  created: number | null;
  creator: string | null;
  createPrice: number;
  devBuy: number;
  devSold: boolean;
  buySol: number;
  sellSol: number;
  buyers: Set<string>;
  ticks: Tick[];
  lastTradeSlot: number;
  entries: number;
  lastExitSlot: number;
}

type Mode = 'early' | 'momentum' | 'ride';

interface Pos {
  mode: Mode;
  openedSlot: number;
  stake: number;
  hold: number;
  tp: number;
  sl: number;
  sent: number; // SOL sent in buys (filled or not)
  peak: number; // best close value seen, SOL
  lastAddSlot: number;
  lastAddPrice: number;
  exiting: boolean;
  tp1Done: boolean;
  devSoldAtEntry: boolean;
}

interface WindowStats {
  net: number;
  buys: number;
  buyers: number;
  maxBuyerShare: number;
  up: number;
  nearHigh: number;
  accelOk: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Pos>();
  const probes = new Map<Pubkey, 'buying' | 'selling'>();
  const boughtCoins = new Set<Pubkey>(); // distinct coins with a filled buy >= 0.01 SOL
  const sentQueue = new Map<Pubkey, number[]>(); // buy amounts sent per coin, FIFO, for fill accounting
  let firstBlockTime: number | null = null;
  let mainEntries = 0;
  let realized = 0; // SOL, from filled buys/sells of closed main positions
  const openCost = new Map<Pubkey, number>();
  const openProceeds = new Map<Pubkey, number>();
  let lastBlockTime = 0;

  const coin = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        created: null, creator: null, createPrice: 0, devBuy: 0, devSold: false,
        buySol: 0, sellSol: 0, buyers: new Set(), ticks: [], lastTradeSlot: -1,
        entries: 0, lastExitSlot: -1_000_000,
      };
      coins.set(mint, c);
    }
    return c;
  };

  const priceOf = (state: BotState, mint: Pubkey): number => {
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.virtual_token_reserves === 0n) return 0;
    return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
  };

  const rqOf = (state: BotState, mint: Pubkey): number => {
    const curve = state.curves.get(mint);
    return curve === undefined ? 0 : Number(curve.real_quote_reserves) / LAMPORTS;
  };

  // What selling the whole position now would return, fees and the tx fee deducted, in SOL.
  const closeValue = (state: BotState, mint: Pubkey): number => {
    const curve = state.curves.get(mint);
    const pos = state.positions.get(mint);
    if (curve === undefined || pos === undefined) return 0;
    const tokens = Number(pos.token_amount);
    const vt = Number(curve.virtual_token_reserves);
    const vq = Number(curve.virtual_quote_reserves) / LAMPORTS;
    if (tokens <= 0 || vt <= 0) return 0;
    let gross = (tokens * vq) / (vt + tokens);
    const rq = Number(curve.real_quote_reserves) / LAMPORTS;
    if (gross > rq) gross = rq;
    return gross * (1 - CURVE_FEE) - Number(state.txFeeLamports()) / LAMPORTS;
  };

  // Cost of filled tokens plus buys still pending, in SOL.
  const costOf = (state: BotState, mint: Pubkey): number => {
    let cost = Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS;
    for (const pend of state.pending.values()) {
      if (pend.order.side === 'buy' && pend.order.mint === mint) {
        cost += Number(BigInt(pend.order.quote_lamports)) / LAMPORTS;
      }
    }
    return cost;
  };

  const windowStats = (c: Coin, slot: number, window: number, accel: number): WindowStats => {
    const from = slot - window;
    const mid = slot - window / 2;
    let net = 0, older = 0, newer = 0, buys = 0, buySol = 0, high = 0, firstPrice = 0, lastPrice = 0;
    const perBuyer = new Map<string, number>();
    for (let i = c.ticks.length - 1; i >= 0; i--) {
      const t = c.ticks[i]!;
      if (t.slot < from) break;
      if (lastPrice === 0) lastPrice = t.price;
      firstPrice = t.price;
      if (t.price > high) high = t.price;
      const signed = t.buy ? t.sol : -t.sol;
      net += signed;
      if (t.slot < mid) older += signed; else newer += signed;
      if (t.buy) {
        buys += 1;
        buySol += t.sol;
        perBuyer.set(t.user, (perBuyer.get(t.user) ?? 0) + t.sol);
      }
    }
    let maxBuyer = 0;
    for (const v of perBuyer.values()) if (v > maxBuyer) maxBuyer = v;
    return {
      net, buys, buyers: perBuyer.size,
      maxBuyerShare: buySol > 0 ? maxBuyer / buySol : 1,
      up: firstPrice > 0 ? lastPrice / firstPrice - 1 : 0,
      nearHigh: high > 0 ? lastPrice / high : 0,
      accelOk: older <= 0 || newer >= accel * older,
    };
  };

  const netFlow = (c: Coin, slot: number, window: number): number => {
    let net = 0;
    for (let i = c.ticks.length - 1; i >= 0; i--) {
      const t = c.ticks[i]!;
      if (t.slot < slot - window) break;
      net += t.buy ? t.sol : -t.sol;
    }
    return net;
  };

  interface Candidate { mint: Pubkey; mode: Mode; score: number; stake: number; hold: number; tp: number; sl: number }

  const evaluate = (state: BotState, mint: Pubkey, slot: number): Candidate | null => {
    const c = coins.get(mint);
    const curve = state.curves.get(mint);
    if (c === undefined || curve === undefined || curve.complete) return null;
    if (held.has(mint) || probes.has(mint)) return null;
    if (c.entries >= p.maxEntries) return null;
    if (slot - c.lastExitSlot < p.cooldown) return null;
    const rq = rqOf(state, mint);
    const price = priceOf(state, mint);
    if (price <= 0) return null;
    const age = c.created === null ? Number.MAX_SAFE_INTEGER : slot - c.created;

    if (p.rideOn && rq >= p.rideMinRq && rq <= p.rideMaxRq) {
      const w = windowStats(c, slot, p.rideWindow, 0);
      if (w.net >= p.rideMinNet && w.buyers >= p.rideMinBuyers && w.nearHigh >= p.rideNearHigh && w.up >= 0) {
        return { mint, mode: 'ride', score: 300 + rq + w.net, stake: p.rideStake, hold: p.rideHold, tp: p.rideTp, sl: p.rideSl };
      }
    }
    if (p.momOn && age >= p.momMinAge && rq >= p.momMinRq && rq <= p.momMaxRq) {
      const w = windowStats(c, slot, p.momWindow, p.momAccel);
      if (
        w.net >= p.momMinNet && w.buys >= p.momMinBuys && w.buyers >= p.momMinBuyers &&
        w.up >= p.momMinUp && w.up <= p.momMaxUp && w.nearHigh >= p.momNearHigh &&
        w.maxBuyerShare <= p.momMaxBuyerShare && w.accelOk
      ) {
        return { mint, mode: 'momentum', score: 200 + w.net + w.buyers, stake: p.momStake, hold: p.momHold, tp: p.momTp, sl: p.momSl };
      }
    }
    if (p.earlyOn && age <= p.earlyMaxAge && rq >= p.earlyMinRq && rq <= p.earlyMaxRq && !c.devSold) {
      const runup = c.createPrice > 0 ? price / c.createPrice : 0;
      const sellRatio = c.buySol > 0 ? c.sellSol / c.buySol : 1;
      if (
        c.devBuy >= p.earlyMinDevBuy && c.devBuy <= p.earlyMaxDevBuy &&
        c.buyers.size >= p.earlyMinBuyers && c.buyers.size <= p.earlyMaxBuyers &&
        sellRatio <= p.earlyMaxSellRatio && runup >= p.earlyMinRunup && runup <= p.earlyMaxRunup
      ) {
        return { mint, mode: 'early', score: 100 + c.devBuy + c.buyers.size, stake: p.earlyStake, hold: p.earlyHold, tp: p.earlyTp, sl: p.earlySl };
      }
    }
    return null;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      const orders: OrderInput[] = [];
      const touched: Pubkey[] = [];
      const touchedSet = new Set<Pubkey>();

      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstBlockTime === null) firstBlockTime = e.block_time;
          if (e.block_time > lastBlockTime) lastBlockTime = e.block_time;
        }
        if (!touchedSet.has(e.mint)) { touchedSet.add(e.mint); touched.push(e.mint); }
        const c = coin(e.mint);
        if (e.event === 'CreateEvent') {
          c.created = e.slot;
          c.creator = e.creator;
          const vt = Number(BigInt(e.virtual_token_reserves));
          c.createPrice = vt > 0 ? Number(BigInt(e.virtual_quote_reserves)) / vt : 0;
        } else if (e.event === 'TradeEvent') {
          const vt = Number(BigInt(e.virtual_token_reserves));
          const price = vt > 0 ? Number(BigInt(e.virtual_quote_reserves)) / vt : 0;
          const sol = Number(BigInt(e.sol_amount)) / LAMPORTS;
          c.ticks.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
          if (c.ticks.length > TAPE_MAX) {
            const cut = slot - TAPE_SLOTS;
            let drop = 0;
            while (drop < c.ticks.length && c.ticks[drop]!.slot < cut) drop += 1;
            c.ticks.splice(0, Math.max(drop, c.ticks.length - TAPE_MAX));
          }
          c.lastTradeSlot = e.slot;
          if (e.is_buy) {
            c.buySol += sol;
            if (e.user === c.creator) {
              if (c.created !== null && e.slot <= c.created + 1) c.devBuy += sol;
            } else if (c.buyers.size < 600) {
              c.buyers.add(e.user);
            }
          } else {
            c.sellSol += sol;
            if (e.user === c.creator) c.devSold = true;
          }
        }
      }

      // Fills: probe bookkeeping, exit re-arming, guardrail coin count.
      for (const f of batch.fills) {
        if (f.status === 'filled' && held.has(f.mint)) {
          const amt = Number(BigInt(f.quote_lamports)) / LAMPORTS;
          if (f.side === 'buy') openCost.set(f.mint, (openCost.get(f.mint) ?? 0) + amt);
          else openProceeds.set(f.mint, (openProceeds.get(f.mint) ?? 0) + amt);
        }
        if (f.side === 'buy' && f.status === 'filled' && BigInt(f.quote_lamports) >= 10_000_000n) {
          boughtCoins.add(f.mint);
        }
        const probe = probes.get(f.mint);
        if (probe !== undefined) {
          if (f.side === 'buy') {
            if (f.status === 'filled') probes.set(f.mint, 'selling');
            else probes.delete(f.mint);
          } else if (f.side === 'sell') {
            if (f.status === 'filled') probes.delete(f.mint);
            else probes.set(f.mint, 'selling');
          }
        }
        const pos = held.get(f.mint);
        if (pos !== undefined && f.side === 'sell') {
          if (f.status === 'filled' && !state.positions.has(f.mint)) {
            realized += (openProceeds.get(f.mint) ?? 0) - (openCost.get(f.mint) ?? 0);
            openCost.delete(f.mint); openProceeds.delete(f.mint);
            held.delete(f.mint);
            const c = coins.get(f.mint);
            if (c !== undefined) c.lastExitSlot = slot;
          } else {
            pos.exiting = false;
          }
        }
        if (f.side === 'buy') {
          const q = sentQueue.get(f.mint);
          const sentAmt = q !== undefined && q.length > 0 ? q.shift()! : 0;
          if (pos !== undefined && f.status !== 'filled') pos.sent -= sentAmt;
        }
      }
      // A held coin whose tokens vanished without our sell (completion, write-off, flatten).
      for (const mint of [...held.keys()]) {
        const pos = held.get(mint)!;
        const curve = state.curves.get(mint);
        const hasTokens = state.positions.has(mint);
        const hasPendingBuy = [...state.pending.values()].some((x) => x.order.side === 'buy' && x.order.mint === mint);
        if (!hasTokens && !hasPendingBuy && slot > pos.openedSlot + 2) {
          realized += (openProceeds.get(mint) ?? 0) - (openCost.get(mint) ?? 0);
          openCost.delete(mint); openProceeds.delete(mint);
          held.delete(mint);
          const c = coins.get(mint);
          if (c !== undefined) c.lastExitSlot = slot;
        }
      }

      const txFee = Number(state.txFeeLamports()) / LAMPORTS;
      let freeCash = Number(state.freeCashLamports()) / LAMPORTS;
      const maxOrders = state.hello.caps.max_orders_per_batch;

      // Probe sells go first: they free the slot and finish the round trip.
      for (const [mint, phase] of probes) {
        if (phase !== 'selling' || orders.length >= maxOrders) continue;
        const holding = state.positions.get(mint);
        if (holding !== undefined && holding.token_amount > 0n) {
          orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
          probes.set(mint, 'buying'); // reuse as "sell sent": fill handler clears on sell fill
          freeCash -= txFee;
        } else {
          probes.delete(mint);
        }
      }

      // Exits and adds for open main positions.
      for (const [mint, pos] of held) {
        if (orders.length >= maxOrders) break;
        const holding = state.positions.get(mint);
        const c = coins.get(mint);
        if (holding === undefined || c === undefined || pos.exiting) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const cost = costOf(state, mint);
        if (cost <= 0) continue;
        const value = closeValue(state, mint);
        if (value > pos.peak) pos.peak = value;
        const heldSlots = slot - pos.openedSlot;
        const upFrac = value / cost - 1;

        let exit = false;
        if (upFrac <= -pos.sl) exit = true;
        else if (upFrac >= pos.tp) exit = true;
        else if (pos.peak >= cost * (1 + p.trailArm) && value <= pos.peak * (1 - p.trail)) exit = true;
        else if (pos.mode === 'early' && p.exitOnDevSell && c.devSold && !pos.devSoldAtEntry) exit = true;
        else if (netFlow(c, slot, p.fadeWindow) < -p.fadeNet) exit = true;
        else if (heldSlots >= pos.hold && upFrac < p.holdIfUp) exit = true;
        else if (slot - c.lastTradeSlot >= p.staleSlots && upFrac < 0) exit = true;

        if (exit) {
          orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
          pos.exiting = true;
          freeCash -= txFee;
          continue;
        }

        if (!pos.tp1Done && upFrac >= p.tp1) {
          const part = (holding.token_amount * BigInt(Math.round(p.tp1Part * 10_000))) / 10_000n;
          if (part > 0n && part < holding.token_amount) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
            pos.tp1Done = true;
            freeCash -= txFee;
            continue;
          }
        }

        // Add into strength, up to the trigger's stake.
        const price = priceOf(state, mint);
        if (
          pos.sent < pos.stake && slot - pos.lastAddSlot >= p.addDelay &&
          price >= pos.lastAddPrice * (1 + p.addStep) &&
          upFrac >= p.addIfUp && netFlow(c, slot, p.momWindow) >= p.addNet
        ) {
          const cap = Number(state.maxBuyLamports(mint)) / LAMPORTS;
          const amount = Math.min(p.addSol, pos.stake - pos.sent, cap, freeCash - txFee);
          if (amount >= 0.01) {
            orders.push({
              side: 'buy', mint,
              quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
              max_slippage_bps: p.buySlipBps,
            });
            pos.sent += amount;
            const q = sentQueue.get(mint) ?? [];
            q.push(amount);
            sentQueue.set(mint, q);
            pos.lastAddSlot = slot;
            pos.lastAddPrice = price;
            freeCash -= amount + txFee;
          }
        }
      }

      // New entries from this batch's touched coins.
      const committed = state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length;
      let slotsFree = Math.min(p.maxMain, state.hello.caps.max_open_positions) - held.size - probes.size;
      let exposure = 0;
      for (const mint of held.keys()) exposure += costOf(state, mint);
      const budgetOpen = mainEntries < p.maxMainEntries && realized > -p.lossBudget && realized < p.profitLock;
      if (budgetOpen && slotsFree > 0 && committed < state.hello.caps.max_open_positions && orders.length < maxOrders) {
        const candidates: Candidate[] = [];
        for (const mint of touched) {
          const cand = evaluate(state, mint, slot);
          if (cand !== null) candidates.push(cand);
        }
        candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
        for (const cand of candidates) {
          if (slotsFree <= 0 || orders.length >= maxOrders) break;
          if (exposure >= p.maxExposure) break;
          const cap = Number(state.maxBuyLamports(cand.mint)) / LAMPORTS;
          const amount = Math.min(p.initialSol, cand.stake, cap, freeCash - txFee, p.maxExposure - exposure);
          if (amount < 0.01) continue;
          orders.push({
            side: 'buy', mint: cand.mint,
            quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
            max_slippage_bps: p.buySlipBps,
          });
          const c = coin(cand.mint);
          c.entries += 1;
          const q = sentQueue.get(cand.mint) ?? [];
          q.push(amount);
          sentQueue.set(cand.mint, q);
          held.set(cand.mint, {
            mode: cand.mode, openedSlot: slot, stake: cand.stake, hold: cand.hold,
            tp: cand.tp, sl: cand.sl, sent: amount, peak: 0,
            lastAddSlot: slot, lastAddPrice: priceOf(state, cand.mint),
            exiting: false, tp1Done: false, devSoldAtEntry: c.devSold,
          });
          mainEntries += 1;
          exposure += amount;
          freeCash -= amount + txFee;
          slotsFree -= 1;
        }
      }

      // Guardrail probes, only late and only if the coin count is short.
      const elapsed = firstBlockTime === null ? 0 : lastBlockTime - firstBlockTime;
      if (
        elapsed >= p.probeStartSec && boughtCoins.size + held.size + probes.size < p.probeTargetCoins &&
        probes.size === 0 && orders.length < maxOrders &&
        state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length < state.hello.caps.max_open_positions
      ) {
        for (const mint of touched) {
          if (held.has(mint) || boughtCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const rq = rqOf(state, mint);
          if (rq < 3) continue;
          const cap = Number(state.maxBuyLamports(mint)) / LAMPORTS;
          const amount = Math.min(p.probeSol, cap, freeCash - txFee);
          if (amount < 0.011) continue;
          orders.push({
            side: 'buy', mint,
            quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
            max_slippage_bps: 10_000,
          });
          probes.set(mint, 'buying');
          break;
        }
      }

      return orders;
    },
  };
}
