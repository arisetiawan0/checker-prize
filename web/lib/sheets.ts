/**
 * Koneksi Google Sheets — SERVER ONLY (PRD §5, §7.4).
 *
 * gaya: Service Account (read-only) + Sheets REST API v4, TANPA dependensi
 * tambahan (JWT ditandatangani pakai node:crypto). Token akses di-cache
 * sampai ~5 menit sebelum kadaluarsa.
 *
 * Spreadsheet promo Warehouse berisi beberapa tab (nama bisa dioverride
 * env SHEET_TAB_*, lihat promo-config.ts / .env.example):
 *   - tab promo utama (REGULER & FLASH SALE): BARCODE, NAMA, H. JUAL,
 *     DISC REGULER, H. DISC REGULER, DISC FLASH SALE, H. DISC FLASH SALE,
 *     PARETO
 *   - tab disc 10% reguler                   : struktur sama dgn tab utama
 *   - tab hanya disc reguler                 : sama, kolom DISC FLASH kosong/"-"
 *   - tab hanya flash sale                   : kolom DISC REGULER kosong/"-"
 *   - tab LT PRO (opsional)                  : DIS (5-7 NOVEMBER) / DIS (8 NOVEMBER)
 *   - master POS tersisip di kolom kanan     : BarcodeAktif, Nama, HJual, Pareto
 *
 * Tab yang tidak ada di spreadsheet (mis. LT PRO tidak dipakai lagi) otomatis
 * dilewati — dicek via metadata spreadsheet, bukan ditebak dari error.
 * Tab promo yang DISEMBUNYIKAN (hide sheet) juga dilewati: menyembunyikan tab
 * = menonaktifkan promonya. API tetap mengembalikan isi tab tersembunyi, jadi
 * tanpa cek ini staff melihat promo yang tidak tampil di spreadsheet.
 *
 * Semua tab diambil dalam SATU permintaan values:batchGet per refresh —
 * frekuensi refresh dibatasi cache TTL 45 dtk di catalog.ts.
 *
 * Env yang dibaca (lihat web/.env.example):
 *   SPREADSHEET_ID                 id spreadsheet (/d/INI_ID/edit)
 *   GOOGLE_SERVICE_ACCOUNT_EMAIL   client_email dari file JSON key
 *   GOOGLE_PRIVATE_KEY             private_key dari file JSON key
 *
 * Kalau env belum diisi → tryLoadSheetRows() mengembalikan null (bukan error)
 * dan aplikasi lanjut memakai data demo. Jadi deploy kosong tetap jalan.
 */

import { createSign } from "node:crypto";
import type { PromoRow, PromoTab, MasterRow } from "./catalog";
import { barcodeKey } from "./catalog-lookup";
import { EVENT_START_MS } from "./promo-config";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SHEETS_BASE = "https://sheets.googleapis.com/v4/spreadsheets";
const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
/** Refresh token akses 5 menit sebelum benar-benar kadaluarsa. */
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

export class SheetsConfigError extends Error {}
export class SheetsFetchError extends Error {}
export class SheetsParseError extends Error {}

export interface LoadedCatalog {
  promoRows: PromoRow[];
  masterRows: MasterRow[];
  fetchedAt: number;
}

/* ---------- Env ---------- */

function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

function tabName(envName: string, fallback: string): string {
  return env(envName) ?? fallback;
}

export function sheetsConfigured(): boolean {
  return Boolean(env("SPREADSHEET_ID") && env("GOOGLE_SERVICE_ACCOUNT_EMAIL") && env("GOOGLE_PRIVATE_KEY"));
}

/** Kembalikan null jika env belum lengkap (mode demo). */
export async function tryLoadSheetRows(): Promise<LoadedCatalog | null> {
  if (!sheetsConfigured()) return null;
  const { promoRows, masterRows } = await loadCatalog();
  return { promoRows, masterRows, fetchedAt: Date.now() };
}

/* ---------- Definisi range batchGet ---------- */

interface TabSpec {
  key: PromoTab;
  envName: string;
  fallback: string;
  /** true = tab boleh tidak ada di spreadsheet (dilewati tanpa error) */
  optional?: boolean;
}

/**
 * Urutan TAB_SPECS = urutan PRIORITAS saat barcode sama muncul di >1 tab
 * (spreadsheet Desember punya ~513 barcode lintas-tab dgn nilai beda).
 * Tab paling spesifik menang:
 *   1. ONLY DISC REGULER / ONLY FLASH SALE — persen khusus per kelompok brand
 *      (mis. NIVEA 45%, PANTENE 30%) yang menimpa disc generik di tab lain
 *   2. REGULER & FLASH SALE — paket reguler+flash utk brand flash terjadwal
 *   3. DISC 10% REGULER — paling generik (baseline 10% + flash 20-35%),
 *      dipakai hanya bila barcode tidak ada di tab lain
 *   4. LT PRO — tier tanggal, tidak pernah tumpang-tindih
 */
const TAB_SPECS: TabSpec[] = [
  { key: "only-reguler", envName: "SHEET_TAB_ONLY_REGULER", fallback: "ONLY DISC REGULER" },
  { key: "only-flash", envName: "SHEET_TAB_ONLY_FLASH", fallback: "ONLY FLASH SALE" },
  { key: "promo", envName: "SHEET_TAB_PROMO", fallback: "REGULER & FLASH SALE" },
  { key: "promo-10", envName: "SHEET_TAB_PROMO_10", fallback: "DISC 10% REGULER", optional: true },
  { key: "lt-pro", envName: "SHEET_TAB_LT_PRO", fallback: "LT PRO", optional: true }
];

/** Kolom master POS tersisip di tiap tab: N..Q = BarcodeAktif, Nama, HJual, Pareto */
const MASTER_RANGE_COLUMNS = "N1:Q100000";
const PROMO_RANGE_COLUMNS = "A1:H100000";

/**
 * Susun ranges batchGet + peta index→tab. Baris data: values[i] sesuai urutan
 * ranges yang dikirim. Master diambil dari tab promo utama saja (identik di
 * semua tab).
 */
function buildRequestPlan({ titles: tabTitles, hidden }: TabTitles) {
  const ranges: string[] = [];
  const plan: Array<{ kind: "promo"; spec: TabSpec } | { kind: "master" }> = [];
  for (const spec of TAB_SPECS) {
    const title = tabTitles.get(spec.key);
    if (!title) {
      if (!spec.optional) {
        throw new SheetsFetchError(`Tab "${tabName(spec.envName, spec.fallback)}" tidak ada di spreadsheet`);
      }
      console.info(`[sheets] tab "${tabName(spec.envName, spec.fallback)}" tidak ada — dilewati`);
      continue;
    }
    if (hidden.has(spec.key)) {
      console.info(`[sheets] tab "${title}" disembunyikan di spreadsheet — promonya dilewati`);
      continue;
    }
    ranges.push(`'${title}'!${PROMO_RANGE_COLUMNS}`);
    plan.push({ kind: "promo", spec });
  }
  // master POS identik di semua tab dan tetap valid walau tabnya disembunyikan.
  // Hanya tab 8 kolom yang menaruh master di N:Q (tab ONLY* di L:O).
  const masterTitle = tabTitles.get("promo") ?? tabTitles.get("promo-10");
  if (masterTitle) {
    ranges.push(`'${masterTitle}'!${MASTER_RANGE_COLUMNS}`);
    plan.push({ kind: "master" });
  }
  return { ranges, plan };
}

async function loadCatalog(): Promise<{ promoRows: PromoRow[]; masterRows: MasterRow[] }> {
  const spreadsheetId = env("SPREADSHEET_ID") as string;
  const email = env("GOOGLE_SERVICE_ACCOUNT_EMAIL") as string;
  const privateKey = normalizeKey(env("GOOGLE_PRIVATE_KEY") as string);

  const token = await getAccessToken(email, privateKey);

  // daftar tab aktual dari metadata — tab opsional yang hilang / tab yang
  // disembunyikan otomatis dilewati
  const tabTitles = await fetchTabTitles(spreadsheetId, token);

  const { ranges, plan } = buildRequestPlan(tabTitles);
  const values = await batchGetValues(spreadsheetId, ranges, token);

  const promoRows: PromoRow[] = [];
  const seen = new Set<string>();
  const dupes: string[] = [];
  let masterRows: MasterRow[] = [];

  plan.forEach((entry, i) => {
    if (entry.kind === "master") {
      masterRows = parseMasterTab(values[i] ?? []);
      if (masterRows.length === 0) {
        console.warn("[sheets] master POS kosong — barang non-promo tidak akan dikenali");
      }
      return;
    }
    const grid = values[i] ?? [];
    const parsed = parsePromoTab(grid, entry.spec.key);
    for (const row of parsed) {
      // nol depan diabaikan: "41554589528" dan "0041554589528" = produk sama
      const k = barcodeKey(row.barcode);
      if (seen.has(k)) {
        dupes.push(`${row.barcode} (${entry.spec.key})`);
        continue;
      }
      seen.add(k);
      promoRows.push(row);
    }
  });

  // ringkas (bukan per baris): log Vercel memotong >256 baris per request
  if (dupes.length > 0) {
    console.warn(
      `[sheets] ${dupes.length} barcode duplikat, baris tab prioritas lebih tinggi dipakai. ` +
        `Dilewati: ${dupes.slice(0, 5).join(", ")}${dupes.length > 5 ? ", …" : ""}`
    );
  }

  const posFixed = applyPosPrice(promoRows, masterRows);
  if (posFixed.length > 0) {
    console.warn(
      `[sheets] ${posFixed.length} baris H. JUAL promo beda dgn HJual POS — pakai harga POS. ` +
        `Contoh: ${posFixed.slice(0, 5).join(", ")}${posFixed.length > 5 ? ", …" : ""}`
    );
  }

  console.info(`[sheets] selesai: ${promoRows.length} baris promo, ${masterRows.length} master`);
  return { promoRows, masterRows };
}

/**
 * H. JUAL di tab promo bisa basi (Desember: PONDS/DOVE/PANTENE di DISC 10%
 * REGULER ~5% di bawah POS). Harga POS = yang ditagih kasir, jadi bila beda
 * ≥ Rp1, harga jual diganti HJual master dan harga diskon dihitung ulang dari
 * persen di spreadsheet. Selisih desimal ("Rp 55.000,30") diabaikan.
 * Mengembalikan daftar "barcode lama→baru" untuk log.
 */
function applyPosPrice(promoRows: PromoRow[], masterRows: MasterRow[]): string[] {
  const exact = new Map<string, MasterRow>();
  // null = ambigu (master punya >1 kode yang cuma beda nol depan, mis. 71249094303 vs 071249094303)
  const zeroless = new Map<string, MasterRow | null>();
  for (const m of masterRows) {
    const k = m.barcode.toLowerCase();
    if (!exact.has(k)) exact.set(k, m);
    const z = barcodeKey(m.barcode);
    const prev = zeroless.get(z);
    zeroless.set(z, prev === undefined || prev?.barcode.toLowerCase() === k ? m : null);
  }

  const changed: string[] = [];
  for (const row of promoRows) {
    const m = exact.get(row.barcode.toLowerCase()) ?? zeroless.get(barcodeKey(row.barcode)) ?? undefined;
    if (!m) continue;
    const pos = Math.round(m.harga_jual);
    if (Math.abs(pos - row.harga_jual) < 1) continue;
    changed.push(`${row.barcode} ${row.harga_jual}→${pos}`);
    row.harga_jual = pos;
    if (row.disc_reguler !== null && row.harga_reguler_diskon !== undefined) {
      row.harga_reguler_diskon = hargaDiskon(pos, row.disc_reguler) ?? undefined;
    }
    if (row.disc_flash !== null && row.harga_flash_diskon !== undefined) {
      row.harga_flash_diskon = hargaDiskon(pos, row.disc_flash) ?? undefined;
    }
  }
  return changed;
}

interface TabTitles {
  /** key tab aplikasi → judul tab aktual (termasuk yang disembunyikan) */
  titles: Map<PromoTab, string>;
  /** tab yang di-hide di spreadsheet — promonya tidak dipakai */
  hidden: Set<PromoTab>;
}

/**
 * Judul tab aktual (dinormalisasi) → key tab aplikasi. Dipakai untuk:
 * 1. melewati tab opsional yang tidak ada (mis. LT PRO di event Desember),
 * 2. melewati tab yang disembunyikan (mis. DISC 10% REGULER Desember),
 * 3. mengarahkan SHEET_TAB_* ke judul tab yang benar sebelum batchGet.
 */
async function fetchTabTitles(spreadsheetId: string, token: string): Promise<TabTitles> {
  const url = `${SHEETS_BASE}/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(title,hidden)`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    throw new SheetsFetchError(
      `Sheets API (metadata) HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`
    );
  }
  const data = (await res.json()) as { sheets?: Array<{ properties?: { title?: string; hidden?: boolean } }> };
  const tabs = (data.sheets ?? [])
    .map((s) => ({ title: s.properties?.title ?? "", hidden: s.properties?.hidden === true }))
    .filter((t) => t.title.trim() !== "");

  const titles = new Map<PromoTab, string>();
  const hidden = new Set<PromoTab>();
  for (const spec of TAB_SPECS) {
    const wanted = tabName(spec.envName, spec.fallback);
    const found = tabs.find((t) => t.title.trim().toLowerCase() === wanted.toLowerCase());
    if (!found) continue;
    titles.set(spec.key, found.title);
    if (found.hidden) hidden.add(spec.key);
  }
  return { titles, hidden };
}

function normalizeKey(raw: string): string {
  // Vercel/dotenv sering menyimpan \n sebagai backslash-n
  return raw.includes("\\n") ? raw.replace(/\\n/g, "\n") : raw;
}

/* ---------- Auth: JWT RS256 → access token ---------- */

interface TokenEntry {
  token: string;
  expiresAtMs: number;
}

// simpan di globalThis agar selamat dari reload modul (dev HMR/runtime panas)
const g = globalThis as unknown as { __beautySheetsToken?: TokenEntry };

async function getAccessToken(email: string, privateKey: string): Promise<string> {
  const now = Date.now();
  if (g.__beautySheetsToken && g.__beautySheetsToken.expiresAtMs > now) {
    return g.__beautySheetsToken.token;
  }

  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    iss: email,
    scope: SHEETS_SCOPE,
    aud: TOKEN_URL,
    iat: Math.floor(now / 1000),
    exp: Math.floor(now / 1000) + 3600
  };

  const assertion = `${b64urlJson(header)}.${b64urlJson(claims)}`;
  const signature = createSign("RSA-SHA256").update(assertion).sign(privateKey);
  const jwt = `${assertion}.${toB64url(signature)}`;

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt
    })
  });

  if (!res.ok) {
    throw new SheetsFetchError(`Google OAuth gagal: HTTP ${res.status} — ${(await res.text()).slice(0, 300)}`);
  }

  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) throw new SheetsFetchError("Google OAuth: respons tanpa access_token");

  g.__beautySheetsToken = {
    token: data.access_token,
    expiresAtMs: now + Math.max(60, (data.expires_in ?? 3600) * 1000) - TOKEN_REFRESH_MARGIN_MS
  };
  return g.__beautySheetsToken.token;
}

async function batchGetValues(
  spreadsheetId: string,
  ranges: string[],
  token: string
): Promise<string[][][]> {
  const params = new URLSearchParams({ majorDimension: "ROWS", valueRenderOption: "FORMATTED_VALUE" });
  for (const r of ranges) params.append("ranges", r);
  const url = `${SHEETS_BASE}/${encodeURIComponent(spreadsheetId)}/values:batchGet?${params.toString()}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });

  if (res.status === 403) {
    throw new SheetsFetchError(
      "Sheets API 403 — pastikan spreadsheet di-share ke email service account (role Viewer)"
    );
  }
  if (res.status === 404) {
    throw new SheetsFetchError("Sheets API 404 — SPREADSHEET_ID salah atau nama tab tidak ada");
  }
  if (!res.ok) {
    throw new SheetsFetchError(`Sheets API HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }

  const data = (await res.json()) as { valueRanges?: Array<{ values?: unknown }> };
  if (!Array.isArray(data.valueRanges)) throw new SheetsFetchError("Sheets API: respons tanpa valueRanges");
  return data.valueRanges.map((vr) => (Array.isArray(vr.values) ? (vr.values as string[][]) : []));
}

/* ---------- Parse sel ---------- */

/** Normalisasi sel: trim, buang tanda kutip formula, collapse spasi ganda. */
function cell(v: unknown): string {
  return String(v ?? "")
    .replace(/^'/, "")
    .trim();
}

/**
 * "34.000", "Rp 29.900,00", " Rp33,920" → 34000 / 29900 / 33920 (PRD §5.3:
 * sel non-angka → null). Konvensi Indonesia: titik = ribuan, koma = desimal —
 * TAPI operator kadang menulis ribuan gaya US ("Rp34,000"). Aturan:
 *   - titik DAN koma     → pemisah terakhir = desimal, lainnya ribuan
 *                          ("29.900,00" → 29900, "29,900.00" → 29900)
 *   - hanya koma         → ribuan bila tiap kelompok di belakangnya pas 3 digit
 *                          ("33,920" → 33920, "1,234,567" → 1234567),
 *                          selain itu desimal ("33,92" → 33,92)
 *   - hanya titik        → aturan sama ("34.000" → 34000, "34.5" → 34,5)
 * Harga rupiah di data ini selalu bulat, jadi "Rp33,920" nyaris pasti 33.920.
 */
export function parseRupiahID(s: string): number | null {
  const t = cell(s);
  if (!t || t === "-") return null;
  // buang semua kecuali digit, koma, titik, minus
  let cleaned = t.replace(/[^\d.,-]/g, "");
  if (!cleaned || !/\d/.test(cleaned)) return null;
  const neg = cleaned.startsWith("-");
  cleaned = cleaned.replace(/-/g, "");
  if (!cleaned) return null;

  const hasDot = cleaned.includes(".");
  const hasComma = cleaned.includes(",");
  if (hasDot && hasComma) {
    // pemisah yang paling kanan = desimal
    if (cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")) {
      cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      cleaned = cleaned.replace(/,/g, "");
    }
  } else if (hasComma && kelompok3(cleaned, ",")) {
    cleaned = cleaned.replace(/,/g, "");
  } else if (hasComma) {
    cleaned = cleaned.replace(",", ".");
  } else if (hasDot && kelompok3(cleaned, ".")) {
    cleaned = cleaned.replace(/\./g, "");
  }
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  return neg ? -n : n;
}

/** true bila `s` cuma pakai `sep` sebagai pemisah ribuan: tiap kelompok di belakangnya tepat 3 digit ("33,920", "1,234,567"). */
function kelompok3(s: string, sep: string): boolean {
  const parts = s.split(sep);
  return parts.length > 1 && parts.slice(1).every((p) => /^\d{3}$/.test(p));
}

/** "15%", "25", "-" → 15 / 25 / null (persen diskon). */
export function parsePercent(s: string): number | null {
  const t = cell(s);
  if (!t || t === "-") return null;
  const m = /(\d+(?:[.,]\d+)?)/.exec(t);
  if (!m) return null;
  const n = Number(m[1].replace(",", "."));
  if (!Number.isFinite(n) || n <= 0 || n >= 100) return null;
  return n;
}

/* ---------- Parse tab promo ---------- */

const BULAN_ID: Record<string, number> = {
  januari: 0, februari: 1, maret: 2, april: 3, mei: 4, juni: 5,
  juli: 6, agustus: 7, september: 8, oktober: 9, november: 10, desember: 11
};

/**
 * Header tier LT PRO seperti "DIS (5-7 NOVEMBER)" → rentang tanggal WITA
 * pada tahun event. Tidak cocok → null.
 */
function parseTierHeader(header: string): { startMs: number; endMs: number } | null {
  const m = /(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\s+([A-Za-z]+)/.exec(header);
  if (!m) return null;
  const month = BULAN_ID[m[3].toLowerCase()];
  if (month === undefined) return null;
  const year = new Date(EVENT_START_MS + 8 * 3600 * 1000).getUTCFullYear();
  const WITA_MS = 8 * 3600 * 1000;
  const dayA = +m[1];
  const dayB = m[2] ? +m[2] : dayA;
  const startMs = Date.UTC(year, month, dayA) - WITA_MS;
  const endMs = Date.UTC(year, month, dayB + 1) - WITA_MS - 1;
  return { startMs, endMs };
}

/**
 * Parse satu tab promo. Baris dipakai jika kolom A berisi angka ≥6 digit
 * (barcode). Baris master (N–Q) yang menerus di kolom A kosong otomatis
 * terlewati. Struktur kolom tetap dibaca per posisi (A..H) sesuai layout
 * spreadsheet, bukan per nama header — karena tiap tab beda label.
 */
function parsePromoTab(grid: string[][], tab: PromoTab): PromoRow[] {
  const out: PromoRow[] = [];
  for (const raw of grid) {
    const barcode = cell(raw[0]);
    if (!/^\d{6,}$/.test(barcode)) continue;

    const nama = cell(raw[1]);
    const harga_jual = parseRupiahID(raw[2]);
    if (!nama || harga_jual === null) {
      console.warn(`[sheets] baris dilewati (${tab}, barcode=${barcode}): nama/harga jual kosong`);
      continue;
    }

    // Pareto selalu kolom H (index 7) di tab 8 kolom; tab 6 kolom di F (index 5)
    const pareto = (tab === "only-reguler" || tab === "only-flash" ? cell(raw[5]) : cell(raw[7])).toUpperCase();

    if (tab === "lt-pro") {
      // LT PRO (8 kolom): D=DIS tier-1, E=H. DIS tier-1, F=DIS tier-2 (8 Nov),
      // G=H. DIS tier-2, H=PARETO. Header tier ada di baris pertama grid (D dan F).
      const headD = grid[0]?.[3] ?? "";
      const headF = grid[0]?.[5] ?? "";
      const tierA = parseTierHeader(headD) ?? { startMs: Number.NEGATIVE_INFINITY, endMs: Number.POSITIVE_INFINITY };
      const tierB = parseTierHeader(headF);
      const discA = parsePercent(raw[3]);
      const discB = parsePercent(raw[5]);
      if (discA === null) {
        console.warn(`[sheets] baris dilewati (lt-pro, barcode=${barcode}): disc tier 1 kosong`);
        continue;
      }
      out.push({
        barcode,
        nama,
        tab,
        pareto,
        harga_jual,
        disc_reguler: discA,
        disc_flash: null,
        tier2: tierB && discB !== null ? { window: tierB, disc: discB } : undefined
      });
      continue;
    }

    // Layout menurut spreadsheet asli:
    //   REGULER & FLASH SALE / DISC 10% (8 kolom): D=DISC REGULER, E=H. DISC REGULER,
    //     F=DISC FLASH, G=H. DISC FLASH, H=PARETO
    //   ONLY DISC REGULER (6 kolom): D=DISC, E=H. DISC, F=PARETO
    //   ONLY FLASH SALE  (6 kolom): D=DISC FLASH, E=H. DISC FLASH, F=PARETO
    let dR: number | null = null;
    let hR: number | undefined;
    let dF: number | null = null;
    let hF: number | undefined;
    if (tab === "promo" || tab === "promo-10") {
      dR = parsePercent(raw[3]);
      hR = parseRupiahID(raw[4]) ?? (dR !== null ? hargaDiskon(harga_jual, dR) ?? undefined : undefined);
      dF = parsePercent(raw[5]);
      hF = parseRupiahID(raw[6]) ?? (dF !== null ? hargaDiskon(harga_jual, dF) ?? undefined : undefined);
    } else if (tab === "only-reguler") {
      dR = parsePercent(raw[3]);
      hR = parseRupiahID(raw[4]) ?? (dR !== null ? hargaDiskon(harga_jual, dR) ?? undefined : undefined);
    } else {
      // only-flash
      dF = parsePercent(raw[3]);
      hF = parseRupiahID(raw[4]) ?? (dF !== null ? hargaDiskon(harga_jual, dF) ?? undefined : undefined);
    }

    if (hR === undefined && hF === undefined) {
      console.warn(`[sheets] baris dilewati (${tab}, barcode=${barcode}): tidak ada diskon valid`);
      continue;
    }

    out.push({
      barcode,
      nama,
      tab,
      pareto,
      harga_jual,
      disc_reguler: hR !== undefined ? (dR ?? persenDari(harga_jual, hR)) : null,
      harga_reguler_diskon: hR,
      disc_flash: hF !== undefined ? (dF ?? persenDari(harga_jual, hF)) : null,
      harga_flash_diskon: hF
    });
  }
  return out;
}

/** Harga diskon dari persen, dibulatkan ke rupiah penuh. */
function hargaDiskon(harga: number, pct: number): number | null {
  const n = Math.round(harga * (1 - pct / 100));
  return n > 0 ? n : null;
}

/** Persen efektif dari pasangan harga (untuk tampilan chip hemat). */
function persenDari(harga: number, diskon: number): number {
  return Math.max(1, Math.round(((harga - diskon) / harga) * 100));
}

/* ---------- Parse master POS ---------- */

/**
 * Master POS tersisip: kolom N=BarcodeAktif, O=Nama, P=HJual, Q=Pareto.
 * H. jual berformat "Rp 29.900,00".
 */
function parseMasterTab(grid: string[][]): MasterRow[] {
  const out: MasterRow[] = [];
  for (const raw of grid) {
    const barcode = cell(raw[0]); // kolom N → index 0 dari range N:Q
    if (!/^\d{6,}$/.test(barcode)) continue;
    const nama = cell(raw[1]);
    const harga_jual = parseRupiahID(raw[2]);
    if (!nama || harga_jual === null) continue;
    out.push({ barcode, nama, harga_jual, pareto: cell(raw[3]).toUpperCase() });
  }
  return out;
}

/* ---------- util base64url ---------- */

function toB64url(buf: Uint8Array): string {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlJson(v: unknown): string {
  return toB64url(Buffer.from(JSON.stringify(v), "utf8"));
}
