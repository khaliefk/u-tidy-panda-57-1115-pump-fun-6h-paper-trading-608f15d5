// Pump.fun 6H Paper Trading Sprint entry. The grader runs `node /bot/main.ts`;
// the strategy lives in strategy.ts and the protocol shim is vendored in vendor/.
import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
