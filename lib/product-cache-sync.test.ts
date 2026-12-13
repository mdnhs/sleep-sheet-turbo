import { describe, expect, it } from "vitest";
import { nextSyncCategories, toBatches, toProductRows } from "@/lib/product-cache-sync";

describe("toProductRows", () => {
  it("leaves out-of-stock products out and makes one row per image", () => {
    const rows = toProductRows([
      { name: "A", price: 10, stock: 4, images: ["1.jpg", "2.jpg"], category: { label: "Bed" } },
      { name: "Gone", price: 10, stock: 0, images: ["3.jpg"], category: { label: "Bed" } },
    ]);
    expect(rows).toEqual([
      { name: "A", category: "Bed", price: 10, isAvailable: true, imageUrl: "1.jpg" },
      { name: "A", category: "Bed", price: 10, isAvailable: true, imageUrl: "2.jpg" },
    ]);
  });

  it("keeps a product with no images as one row", () => {
    const rows = toProductRows([{ name: "B", price: 5, stock: 3, images: [], category: null }]);
    expect(rows).toEqual([{ name: "B", category: "Uncategorized", price: 5, isAvailable: true, imageUrl: "" }]);
  });
});

describe("nextSyncCategories", () => {
  it("replaces the selection on a clearing batch", () => {
    expect(nextSyncCategories(["Old"], ["Bed", "Bed"], true)).toEqual(["Bed"]);
  });

  it("adds to the selection on a follow-up batch", () => {
    expect(nextSyncCategories(["Bed"], ["Comforter", "Bed"], false)).toEqual(["Bed", "Comforter"]);
  });
});

describe("toBatches", () => {
  it("splits rows the way the manual sync does: only the first batch clears", () => {
    const batches = toBatches([1, 2, 3], 2);
    expect(batches).toEqual([
      { clear: true, products: [1, 2] },
      { clear: false, products: [3] },
    ]);
  });

  it("still sends a clearing batch when nothing is left, so the cache empties", () => {
    expect(toBatches([], 2)).toEqual([{ clear: true, products: [] }]);
  });
});
