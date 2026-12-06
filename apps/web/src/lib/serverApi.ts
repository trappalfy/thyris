/**
 * Server components only.
 * Server-side reads from the indexer, for data rendered into the first HTML. Short cache, hard 1.5 s cap:
 * a slow or missing indexer only means the client loads the data itself, the page never waits on it.
 */
export async function serverGet<T>(path: string, revalidateSecs: number): Promise<T | null> {
  const base = (process.env.INDEXER_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL || "").replace(/\/$/, "");
  if (!base) return null;
  try {
    const res = await fetch(`${base}${path}`, { next: { revalidate: revalidateSecs }, signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}
