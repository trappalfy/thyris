/** Public env, read once. Next inlines NEXT_PUBLIC_* at build time. */
const bool = (v: string | undefined) => v === "true" || v === "1";

export const env = {
  siteUrl: process.env.NEXT_PUBLIC_SITE_URL || "https://thyris.fun",
  appLive: bool(process.env.NEXT_PUBLIC_APP_LIVE),
  lpOpen: bool(process.env.NEXT_PUBLIC_LP_OPEN),
  xUrl: process.env.NEXT_PUBLIC_X_URL || "",
  tokenTicker: process.env.NEXT_PUBLIC_TOKEN_TICKER || "",
  tokenCa: process.env.NEXT_PUBLIC_TOKEN_CA || "",
  apiUrl: (process.env.NEXT_PUBLIC_API_URL || "").replace(/\/$/, ""),
  wsUrl: process.env.NEXT_PUBLIC_WS_URL || "",
  rpcUrl: process.env.NEXT_PUBLIC_SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com",
  cluster: (process.env.NEXT_PUBLIC_SOLANA_CLUSTER || "mainnet-beta") as "mainnet-beta" | "localnet",
  perpsProgramId: process.env.NEXT_PUBLIC_PERPS_PROGRAM_ID || "",
  vaultProgramId: process.env.NEXT_PUBLIC_VAULT_PROGRAM_ID || "",
  reportBugUrl: process.env.NEXT_PUBLIC_REPORT_BUG_URL || "",
} as const;

/** §1: the $TICKER button only shows when both ticker and CA are set. */
export const showTokenButton = Boolean(env.tokenTicker && env.tokenCa);
