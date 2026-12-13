// Keeps the n8n product cache (and the products sheet) in step with stock.
//
// The admin picks categories on the Images page and syncs them by hand. That
// selection is remembered here, and whenever a product goes out of stock or
// comes back, the same categories are sent again. Nothing is sent until one
// manual sync has recorded a selection, or when no webhook is configured.
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { categories, products, siteSettings } from "@/db/schema";
import { productCacheWebhookUrl } from "@/features/google-sheets/product-cache-webhook";
import { replaceProductsSheet, type ProductSheetRow } from "@/lib/google-sheets-products";

const SELECTION_KEY = "n8n_product_sync_categories";
const BATCH_SIZE = 15;
const SYNC_DELAY_MS = 5_000;

export function toProductRows(
  list: {
    name: string;
    price: number;
    stock: number;
    images: string[] | null;
    category: { label: string } | null;
  }[],
): ProductSheetRow[] {
  // Only in-stock products reach the cache: the automation must not offer
  // something that cannot be bought.
  return list.filter((product) => product.stock > 0).flatMap((product) =>
    // A product with no images still gets one row, with no image URL.
    (product.images?.length ? product.images : [""]).map((imageUrl) => ({
      name: product.name,
      category: product.category?.label ?? "Uncategorized",
      price: product.price,
      isAvailable: true,
      imageUrl,
    })),
  );
}

export async function productRowsForCategories(labels: string[]): Promise<ProductSheetRow[]> {
  const matched = await db.query.categories.findMany({ where: inArray(categories.label, labels) });
  if (matched.length === 0) return [];
  const list = await db.query.products.findMany({
    where: inArray(products.categoryId, matched.map((category) => category.id)),
    with: { category: true },
  });
  return toProductRows(list);
}

/** A manual sync arrives in batches: the first clears, the rest append. */
export function nextSyncCategories(current: string[], incoming: string[], clear: boolean): string[] {
  return [...new Set([...(clear ? [] : current), ...incoming])];
}

export function toBatches<T>(rows: T[], size: number): { clear: boolean; products: T[] }[] {
  // At least one batch: an empty clearing batch is how the cache gets emptied.
  const batches: { clear: boolean; products: T[] }[] = [];
  for (let i = 0; i === 0 || i < rows.length; i += size) {
    batches.push({ clear: i === 0, products: rows.slice(i, i + size) });
  }
  return batches;
}

async function readSelection(): Promise<string[]> {
  const row = await db.query.siteSettings.findFirst({ where: eq(siteSettings.key, SELECTION_KEY) });
  if (!row) return [];
  try {
    const value: unknown = JSON.parse(row.value);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export async function rememberSyncSelection(incoming: string[], clear: boolean): Promise<void> {
  const value = JSON.stringify(nextSyncCategories(clear ? [] : await readSelection(), incoming, clear));
  await db
    .insert(siteSettings)
    .values({ key: SELECTION_KEY, value })
    .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: new Date() } });
}

async function syncProductCache(): Promise<void> {
  const webhookUrl = productCacheWebhookUrl();
  if (!webhookUrl) return;

  const labels = await readSelection();
  if (labels.length === 0) return;

  const rows = await productRowsForCategories(labels);
  for (const batch of toBatches(rows, BATCH_SIZE)) {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(batch),
    });
    if (!res.ok) throw new Error(`n8n webhook responded with status ${res.status}`);
  }

  await replaceProductsSheet(rows);
}

let timer: ReturnType<typeof setTimeout> | null = null;
let running: Promise<void> = Promise.resolve();

/**
 * Coalesced and fire-and-forget, like purgeCdn(): an order must never wait on,
 * or fail because of, n8n. Runs are chained so two never interleave batches.
 */
export function scheduleProductCacheSync(): void {
  if (!productCacheWebhookUrl()) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    running = running.then(syncProductCache).catch((err) => {
      console.error("[product-cache-sync] failed:", err);
    });
  }, SYNC_DELAY_MS);
}
