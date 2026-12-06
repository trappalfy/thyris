-- Last GeckoTerminal stats per market, so volume, trades and 24h change survive a restart
-- instead of reading 0 until GeckoTerminal answers again (it rate-limits with 429).
ALTER TABLE markets ADD COLUMN IF NOT EXISTS gt_stats JSONB;
