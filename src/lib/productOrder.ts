type OrderableProduct = {
  sortOrder?: number | null;
  name?: string | null;
};

// Products keep the order set with the arrows in "Gérer"; unordered ones follow alphabetically.
export function compareProductOrder(a: OrderableProduct, b: OrderableProduct) {
  const left = typeof a.sortOrder === "number" ? a.sortOrder : Number.POSITIVE_INFINITY;
  const right = typeof b.sortOrder === "number" ? b.sortOrder : Number.POSITIVE_INFINITY;
  if (left !== right) return left < right ? -1 : 1;
  return String(a.name ?? "").localeCompare(String(b.name ?? ""), "fr");
}

export function sortProductDocs<T extends { data: () => unknown }>(docs: T[]) {
  return [...docs].sort((a, b) =>
    compareProductOrder(a.data() as OrderableProduct, b.data() as OrderableProduct),
  );
}
