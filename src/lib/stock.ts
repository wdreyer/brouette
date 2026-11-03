// Shared stock for products with a "Stock limite": the limit applies to all members together,
// per product and pickup date, and cancelled orders give their quantities back.

export type StockOrderItem = { productId?: string | null; saleDateKey?: string | null; quantity?: number | null };

export function stockKey(productId: string, saleDateKey?: string | null) {
  return `${productId}::${saleDateKey ?? ""}`;
}

export function isCancelledOrderStatus(status?: string | null) {
  const normalized = String(status ?? "").toLowerCase();
  return ["annulee", "annule", "cancelled", "canceled"].includes(normalized);
}

export function sumOrderedByKey(items: StockOrderItem[], keys: Set<string>) {
  const ordered = new Map<string, number>();
  items.forEach((item) => {
    if (!item.productId) return;
    const key = stockKey(item.productId, item.saleDateKey);
    if (!keys.has(key)) return;
    ordered.set(key, (ordered.get(key) ?? 0) + Number(item.quantity ?? 0));
  });
  return ordered;
}

export function remainingStock(limit: number, ordered: number) {
  return Math.max(0, Math.floor(limit - ordered));
}

export function stockHint(remaining: number) {
  if (remaining <= 0) return "Épuisé";
  if (remaining <= 10) return `Plus que ${remaining}`;
  return `${remaining} disponibles`;
}

/** Remaining quantity by stockKey for the limited products of a distribution; empty if unavailable. */
export async function fetchRemainingStock(distributionId: string): Promise<Record<string, number>> {
  try {
    const response = await fetch(`/api/stock?distributionId=${encodeURIComponent(distributionId)}`);
    if (!response.ok) return {};
    const data = (await response.json()) as { remaining?: Record<string, number> };
    return data.remaining ?? {};
  } catch {
    return {};
  }
}
