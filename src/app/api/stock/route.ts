import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import {
  isCancelledOrderStatus,
  remainingStock,
  stockKey,
  sumOrderedByKey,
  type StockOrderItem,
} from "@/lib/stock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_TTL_MS = 20_000;
const cache = new Map<string, { at: number; remaining: Record<string, number> }>();

async function computeRemaining(distributionId: string) {
  const db = getAdminDb();
  const distributionRef = db.collection("distributionDates").doc(distributionId);

  const offerSnap = await distributionRef.collection("offerItems").get();
  const limitByKey = new Map<string, number>();
  offerSnap.docs.forEach((offerDoc) => {
    const data = offerDoc.data() as { productId?: string; saleDateKey?: string; limitTotal?: number };
    const limit = Number(data.limitTotal ?? 0);
    if (!data.productId || !(limit > 0)) return;
    limitByKey.set(stockKey(data.productId, data.saleDateKey), limit);
  });
  if (limitByKey.size === 0) return {};

  const ordersSnap = await db.collection("orders").where("distributionId", "==", distributionId).get();
  const activeOrders = ordersSnap.docs.filter(
    (orderDoc) => !isCancelledOrderStatus((orderDoc.data() as { status?: string }).status),
  );
  const itemsSnaps = await Promise.all(activeOrders.map((orderDoc) => orderDoc.ref.collection("items").get()));
  const items = itemsSnaps.flatMap((snap) => snap.docs.map((itemDoc) => itemDoc.data() as StockOrderItem));
  const ordered = sumOrderedByKey(items, new Set(limitByKey.keys()));

  const remaining: Record<string, number> = {};
  limitByKey.forEach((limit, key) => {
    remaining[key] = remainingStock(limit, ordered.get(key) ?? 0);
  });
  return remaining;
}

export async function GET(request: Request) {
  const distributionId = new URL(request.url).searchParams.get("distributionId")?.trim() ?? "";
  if (!distributionId || distributionId.includes("/")) {
    return NextResponse.json({ ok: false, error: "Distribution manquante." }, { status: 400 });
  }

  try {
    const cached = cache.get(distributionId);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return NextResponse.json({ ok: true, remaining: cached.remaining });
    }
    const remaining = await computeRemaining(distributionId);
    cache.set(distributionId, { at: Date.now(), remaining });
    return NextResponse.json({ ok: true, remaining });
  } catch (error) {
    console.error("stock computation failed", error);
    return NextResponse.json({ ok: false, error: "Stock indisponible." }, { status: 500 });
  }
}
