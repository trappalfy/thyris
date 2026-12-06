-- Thyris indexer schema v1. Amounts that feed math are NUMERIC integers (lamports, raw units, X18).

CREATE TABLE IF NOT EXISTS markets (
  mint               TEXT PRIMARY KEY,
  pool               TEXT NOT NULL UNIQUE,
  base_vault         TEXT NOT NULL,
  quote_vault        TEXT NOT NULL,
  base_token_program TEXT NOT NULL,
  decimals           SMALLINT NOT NULL,
  supply             NUMERIC(40,0) NOT NULL DEFAULT 0,
  symbol             TEXT NOT NULL,
  name               TEXT NOT NULL,
  image_source       TEXT,
  metadata_uri       TEXT,
  image_hidden       BOOLEAN NOT NULL DEFAULT FALSE,
  migrated_at        BIGINT NOT NULL DEFAULT 0,
  status             TEXT NOT NULL DEFAULT 'active',
  status_reason      TEXT,
  active             BOOLEAN NOT NULL DEFAULT TRUE,
  last_slot          BIGINT,
  last_price_x18     NUMERIC(60,0),
  last_q_eff         NUMERIC(40,0),
  last_depth         NUMERIC(40,0),
  backfilled_at      BIGINT,
  added_at           BIGINT NOT NULL,
  updated_at         BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS markets_active_idx ON markets (active);

CREATE TABLE IF NOT EXISTS candles (
  mint TEXT NOT NULL,
  tf   TEXT NOT NULL CHECK (tf IN ('1m','5m','15m','1h')),
  t    BIGINT NOT NULL,
  o    DOUBLE PRECISION NOT NULL,
  h    DOUBLE PRECISION NOT NULL,
  l    DOUBLE PRECISION NOT NULL,
  c    DOUBLE PRECISION NOT NULL,
  v    DOUBLE PRECISION NOT NULL DEFAULT 0,
  PRIMARY KEY (mint, tf, t)
);
CREATE INDEX IF NOT EXISTS candles_tf_t_idx ON candles (tf, t);

-- Test funds (paper trading). Owners are wallet addresses or anon-<uuid>; no IPs are stored anywhere.
CREATE TABLE IF NOT EXISTS paper_accounts (
  owner      TEXT PRIMARY KEY,
  balance    NUMERIC(40,0) NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS paper_positions (
  id                 TEXT PRIMARY KEY,
  owner              TEXT NOT NULL REFERENCES paper_accounts(owner) ON DELETE CASCADE,
  mint               TEXT NOT NULL,
  symbol             TEXT NOT NULL,
  side               TEXT NOT NULL CHECK (side IN ('long','short')),
  leverage           DOUBLE PRECISION NOT NULL,
  size               NUMERIC(40,0) NOT NULL,
  entry_price_x18    NUMERIC(60,0) NOT NULL,
  collateral         NUMERIC(40,0) NOT NULL,
  initial_collateral NUMERIC(40,0) NOT NULL,
  entry_notional     NUMERIC(40,0) NOT NULL,
  borrow_index_x18   NUMERIC(60,0) NOT NULL,
  l_max              INTEGER NOT NULL,
  decimals           SMALLINT NOT NULL,
  tp                 NUMERIC(60,0),
  sl                 NUMERIC(60,0),
  opened_at          BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS paper_positions_owner_idx ON paper_positions (owner);

CREATE TABLE IF NOT EXISTS paper_orders (
  id           TEXT PRIMARY KEY,
  owner        TEXT NOT NULL REFERENCES paper_accounts(owner) ON DELETE CASCADE,
  mint         TEXT NOT NULL,
  symbol       TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('market','limit','close','decrease')),
  side         TEXT NOT NULL CHECK (side IN ('long','short')),
  collateral   NUMERIC(40,0) NOT NULL,
  leverage     DOUBLE PRECISION NOT NULL,
  price_x18    NUMERIC(60,0) NOT NULL,
  tp           NUMERIC(60,0),
  sl           NUMERIC(60,0),
  reduce_only  BOOLEAN NOT NULL,
  created_slot BIGINT NOT NULL,
  created_at   BIGINT NOT NULL,
  state        TEXT NOT NULL CHECK (state IN ('pending','filled','cancelled','expired','rejected')),
  reason       TEXT,
  position_id  TEXT,
  fraction_e9  NUMERIC(20,0),
  decimals     SMALLINT NOT NULL DEFAULT 6,
  updated_at   BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS paper_orders_owner_idx ON paper_orders (owner, created_at DESC);
CREATE INDEX IF NOT EXISTS paper_orders_pending_idx ON paper_orders (state) WHERE state = 'pending';

CREATE TABLE IF NOT EXISTS paper_trades (
  id          TEXT PRIMARY KEY,
  owner       TEXT NOT NULL REFERENCES paper_accounts(owner) ON DELETE CASCADE,
  mint        TEXT NOT NULL,
  symbol      TEXT NOT NULL,
  side        TEXT NOT NULL,
  action      TEXT NOT NULL,
  reason      TEXT,
  price_sol   DOUBLE PRECISION NOT NULL,
  size_tokens DOUBLE PRECISION NOT NULL,
  pnl_sol     DOUBLE PRECISION,
  fees_sol    DOUBLE PRECISION NOT NULL,
  at          BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS paper_trades_owner_idx ON paper_trades (owner, at DESC);

CREATE TABLE IF NOT EXISTS paper_pool (
  id               INTEGER PRIMARY KEY CHECK (id = 1),
  borrow_index_x18 NUMERIC(60,0) NOT NULL,
  last_accrual     BIGINT NOT NULL,
  fees_pool        NUMERIC(40,0) NOT NULL DEFAULT 0,
  fees_treasury    NUMERIC(40,0) NOT NULL DEFAULT 0,
  updated_at       BIGINT NOT NULL
);
