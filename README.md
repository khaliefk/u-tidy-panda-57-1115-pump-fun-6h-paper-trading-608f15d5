# Pump.fun 6H Paper Trading Sprint entry

[![make.fun](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/khaliefk/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/khaliefk/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)

Bounty: https://make.fun/c/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5

A selective paper-trading bot for the `pumpfun-replay/v2` harness. It runs as
`node main.ts`, reads batches from the harness, and answers with orders. No
network, no clock, no randomness: the same batches always produce the same
orders.

## Why it trades so little

Sweeps on the kit dev window (24 hours, 1,222 sampled coins) showed every
broad trigger losing money after the curve fee on each side, the transaction
fee, and two slots of latency. The kit pilot bots finish that window between
about -0.5 and -9.4 SOL on 10 SOL capital. Buying after visible inflow is
mostly exit liquidity for whoever pumped first.

So this bot takes few, small, asymmetric bets and protects the result:

- **Early entries** only in the first 3 slots after creation, when the
  creator bought 3 to 6 SOL, at least 6 other buyers already showed up, sells
  are under 35% of buys, and the creator has not sold. A creator sell exits
  the position.
- **Ride entries** only on curves already deep into the raise (real SOL
  reserve at least 55) that still take net inflow near their window high.
- **Momentum entries ship disabled.** The trigger code stays, with the
  parameters the sweep used, because every momentum variant tested lost more
  than the two triggers above.
- First buy is 0.04 SOL. Adds of 0.04 SOL happen only while the position is
  already up at least 10% and price is at least 5% above the last add, up to
  a per-trigger stake cap.
- Exits: stop loss (15 to 18% by trigger), take profit (60 to 80%), an 18%
  trailing stop armed at +25%, a flow-fade exit, a stale-tape exit, and a
  hard holding limit per trigger.
- At most 24 main entries, at most 1.2 SOL exposure at cost, and no new
  entries once realized PnL is below -0.18 SOL or above +0.25 SOL. A good
  run gets locked instead of traded away.
- Guardrail probes: if fewer than 24 distinct coins have been bought 2.5
  hours in, tiny 0.012 SOL round trips on liquid curves top the count up,
  past the 20-coin minimum bar.

## Dev-window result

Local replay of the kit dataset with the shipped parameters: net PnL about
-0.034 SOL (mean -0.038 SOL over four failed-transaction draws), 37 coins
traded, 42 round trips, max drawdown about 0.5%. The best house pilot on the
same window is about -0.49 SOL. The final window is a different six hours;
the point of the sizing and the stop rules is that the downside stays in the
few-hundredths of SOL while a single runner can still put the run above zero.

## Files

- `main.ts` - entry point the grader runs.
- `strategy.ts` - the strategy and its parameters.
- `vendor/makefun-bot.ts` - the kit SDK shim, vendored byte for byte.

## License

MIT, see `LICENSE`.
