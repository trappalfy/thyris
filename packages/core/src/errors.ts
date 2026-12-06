/** User-facing error copy (§11). Keys match program error names where they exist. */
export const ERROR_COPY = {
  NotEnoughMargin: (addSol: string) => `Not enough margin in your vault. Add ${addSol} SOL or lower the size.`,
  ReduceOnly: () => "This market is reduce-only right now.",
  SideFull: () => "This side is full for now. Try a smaller size.",
  Slippage: () => "Price moved past your slippage. Nothing was charged.",
  Expired: () => "Your order expired before it filled. The margin is back in your vault.",
  PoolTooThin: (maxSol: string) => `The pool is too thin for this size. Try ${maxSol} SOL or less.`,
  PriceCatchingUp: () => "Price data is catching up. Try again in a few seconds.",
  BelowMinCollateral: (minSol: string) => `The smallest margin is ${minSol} SOL.`,
  AboveMaxCollateral: (maxSol: string) => `The largest margin per position is ${maxSol} SOL for now.`,
  LeverageTooHigh: (lMax: string) => `This market allows up to ${lMax}x.`,
  Settling: () => "This market is settling. Open positions close at the pool's average price.",
  Delisted: () => "This market is closed.",
  RecoveryActive: () => "Recovery is running on this vault. You can close positions, not open new ones.",
  MarketsFull: () => "Too many markets have open positions right now. Try one that already has positions. Nothing was charged.",
  AtProfitCap: () => "This position is at its profit cap. Close it before adding to it. Nothing was charged.",
} as const;

export type ErrorKey = keyof typeof ERROR_COPY;
