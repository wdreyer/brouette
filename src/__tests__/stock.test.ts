import { describe, expect, it } from "vitest";
import { isCancelledOrderStatus, remainingStock, stockHint, stockKey, sumOrderedByKey } from "@/lib/stock";
import { compareProductOrder } from "@/lib/productOrder";

describe("stock partagé", () => {
  it("additionne les quantités commandées par produit et date", () => {
    const keys = new Set([stockKey("oeufs", "2026-12-12")]);
    const ordered = sumOrderedByKey(
      [
        { productId: "oeufs", saleDateKey: "2026-12-12", quantity: 20 },
        { productId: "oeufs", saleDateKey: "2026-12-12", quantity: 6 },
        { productId: "oeufs", saleDateKey: "2026-12-19", quantity: 4 },
        { productId: "pain", saleDateKey: "2026-12-12", quantity: 3 },
      ],
      keys,
    );
    expect(ordered.get(stockKey("oeufs", "2026-12-12"))).toBe(26);
    expect(ordered.size).toBe(1);
  });

  it("calcule le reste sans descendre sous zéro", () => {
    expect(remainingStock(35, 26)).toBe(9);
    expect(remainingStock(35, 40)).toBe(0);
  });

  it("formule le décompte", () => {
    expect(stockHint(0)).toBe("Épuisé");
    expect(stockHint(9)).toBe("Plus que 9");
    expect(stockHint(25)).toBe("25 disponibles");
  });

  it("reconnaît les commandes annulées", () => {
    expect(isCancelledOrderStatus("cancelled")).toBe(true);
    expect(isCancelledOrderStatus("Annulee")).toBe(true);
    expect(isCancelledOrderStatus("validated")).toBe(false);
  });
});

describe("compareProductOrder", () => {
  it("respecte l'ordre choisi puis l'ordre alphabétique", () => {
    const sorted = [
      { name: "Dinde" },
      { name: "Poulet", sortOrder: 1 },
      { name: "Chapon" },
      { name: "Pintade", sortOrder: 0 },
    ].sort(compareProductOrder);
    expect(sorted.map((item) => item.name)).toEqual(["Pintade", "Poulet", "Chapon", "Dinde"]);
  });
});
