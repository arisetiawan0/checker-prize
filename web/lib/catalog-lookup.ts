import type { CatalogCache, MasterRow, PromoRow } from "./catalog";

type CatalogLookup = Pick<CatalogCache, "promo" | "master">;

interface CatalogProduct {
  promo: PromoRow | undefined;
  master: MasterRow | undefined;
}

/**
 * Kunci barcode tanpa nol di depan. "0041554589528" (EAN-13), "041554589528"
 * (UPC-A) dan "41554589528" (nol hilang di spreadsheet) adalah GTIN yang sama.
 * Kode non-digit (SKU internal) dikembalikan apa adanya, lowercase.
 */
export function barcodeKey(code: string): string {
  const key = code.trim().toLowerCase();
  return /^\d+$/.test(key) ? key.replace(/^0+(?=\d)/, "") : key;
}

/**
 * Urutan pencocokan, per sumber (promo & master dicari terpisah):
 *   1. barcode persis sama
 *   2. barcode sama setelah nol depan dibuang — hanya bila unik, karena master
 *      POS punya beberapa pasang kode yang cuma beda nol depan
 *   3. potongan digit akhir (≥6 digit) — hanya bila unik
 */
export function findCatalogProduct(catalog: CatalogLookup, code: string): CatalogProduct | null {
  const key = code.trim().toLowerCase();
  const promo = catalog.promo.get(key) ?? findByZeroless(catalog.promo, key);
  const master = catalog.master.get(key) ?? findByZeroless(catalog.master, key);
  if (promo || master) return { promo, master };

  if (!/^\d{6,}$/.test(key)) return null;

  let matchedKey: string | null = null;
  for (const rows of [catalog.promo, catalog.master]) {
    for (const barcode of rows.keys()) {
      if (!barcode.endsWith(key)) continue;
      // Jangan menampilkan harga barang lain bila potongan barcode ambigu.
      if (matchedKey !== null && matchedKey !== barcode) return null;
      matchedKey = barcode;
    }
  }

  if (matchedKey === null) return null;
  return {
    promo: catalog.promo.get(matchedKey),
    master: catalog.master.get(matchedKey)
  };
}

/** Baris yang barcode-nya sama dengan `key` bila nol depan diabaikan; undefined bila tidak ada/ambigu. */
function findByZeroless<T>(rows: Map<string, T>, key: string): T | undefined {
  if (!/^\d{6,}$/.test(key)) return undefined;
  const want = barcodeKey(key);
  if (want.length < 6) return undefined;
  let found: T | undefined;
  for (const [barcode, row] of rows) {
    if (!barcode.endsWith(want) || barcodeKey(barcode) !== want) continue;
    if (found !== undefined && found !== row) return undefined;
    found = row;
  }
  return found;
}
