import type {
  CandlesResponse,
  MarketDetail,
  MarketsResponse,
  MarketTab,
  PaperAccount,
  PaperOpenRequest,
  PoolStats,
  Timeframe,
} from "@thyris/core";
import { env } from "./env";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function get<T>(path: string, init?: RequestInit & { timeoutMs?: number }): Promise<T> {
  if (!env.apiUrl) throw new ApiError(0, "API not configured");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), init?.timeoutMs ?? 8000);
  try {
    const res = await fetch(`${env.apiUrl}${path}`, { ...init, signal: ctrl.signal, headers: { accept: "application/json" } });
    if (!res.ok) throw new ApiError(res.status, await res.text().catch(() => res.statusText));
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function post<T>(path: string, body: unknown): Promise<T> {
  if (!env.apiUrl) throw new ApiError(0, "API not configured");
  const res = await fetch(`${env.apiUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
  return data as T;
}

export const api = {
  markets: (tab: MarketTab = "trending", limit = 60) => get<MarketsResponse>(`/markets?tab=${tab}&limit=${limit}`),
  market: (mint: string) => get<MarketDetail>(`/markets/${encodeURIComponent(mint)}`),
  candles: (mint: string, tf: Timeframe, limit = 300) =>
    get<CandlesResponse>(`/candles/${encodeURIComponent(mint)}?tf=${tf}&limit=${limit}`),
  pool: () => get<PoolStats>(`/pool`),
  params: () => get<Record<string, string>>(`/params`),
  paperAccount: (owner: string) => get<PaperAccount>(`/paper/${encodeURIComponent(owner)}`),
  paperOpen: (body: PaperOpenRequest) => post<{ orderId: string }>(`/paper/order`, body),
  paperClose: (body: { owner: string; positionId: string; fractionE9?: string }) => post<{ orderId: string }>(`/paper/close`, body),
  paperCancel: (body: { owner: string; orderId: string }) => post<{ ok: true }>(`/paper/cancel`, body),
  paperReset: (owner: string) => post<PaperAccount>(`/paper/reset`, { owner }),
  paperTrigger: (body: { owner: string; positionId: string; tpX18: string | null; slX18: string | null }) => post<{ ok: true }>(`/paper/trigger`, body),
};
