/**
 * Konfigurasi event promo — SERVER ONLY (PRD §5, §6).
 *
 * Jadwal & sesi flash sale Warehouse. Tanggal event di-set via env
 * (EVENT_START/EVENT_END) tiap bulan tanpa deploy ulang; default di bawah
 * adalah contoh event November 2026.
 * Semua nilai bisa dioverride lewat env tanpa deploy ulang kode:
 *   EVENT_START       default "2026-11-05" (WITA, jam 00:00)
 *   EVENT_END         default "2026-11-08" (WITA, sampai jam 23:59:59)
 *   FLASH_SESSIONS    default "12:00-13:00, 15:00-16:00, 18:30-19:30"
 *   FLASH_MODE        "sessions" (default) | "brand" — lihat bawah
 *   SHEET_TAB_*       nama tab pada spreadsheet (lihat sheets.ts)
 *
 * Waktu acuan selalu WITA (UTC+8) — dihitung di server, bukan jam HP (§6).
 */

const WITA_MS = 8 * 3600 * 1000;

export interface FlashSession {
  /** menit dari tengah malam WITA */
  startMin: number;
  endMin: number;
  label: string; // "12:00–13:00"
}

function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

/* ---------- Tanggal event ---------- */

/** "YYYY-MM-DD" (WITA) → epoch ms tengah malam WITA. Invalid → NaN. */
function parseWitaDate(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3]) - WITA_MS;
}

export const EVENT_START_MS = parseWitaDate(env("EVENT_START") ?? "2026-11-05");
/** akhir hari terakhir event (23:59:59.999 WITA) */
export const EVENT_END_MS = parseWitaDate(env("EVENT_END") ?? "2026-11-08") + 24 * 3600 * 1000 - 1;

/* ---------- Sesi flash sale ---------- */

const DEFAULT_SESSIONS = "12:00-13:00, 15:00-16:00, 18:30-19:30";

/** Mode jadwal flash: sesi global sama untuk semua produk, atau per-brand. */
export type FlashMode = "sessions" | "brand";

export const FLASH_MODE: FlashMode = env("FLASH_MODE") === "brand" ? "brand" : "sessions";

/**
 * Sesi flash global (FLASH_MODE=sessions) — dipakai juga sebagai fallback
 * bila produk di mode "brand" tidak terdeteksi brand-nya.
 */
export const FLASH_SESSIONS: FlashSession[] = parseSessions(env("FLASH_SESSIONS") ?? DEFAULT_SESSIONS);

function parseSessions(raw: string): FlashSession[] {
  const out: FlashSession[] = [];
  for (const part of raw.split(",")) {
    const m = /^\s*(\d{1,2})[.:](\d{2})\s*[-–]\s*(\d{1,2})[.:](\d{2})\s*$/.exec(part);
    if (!m) continue;
    const startMin = +m[1] * 60 + +m[2];
    const endMin = +m[3] * 60 + +m[4];
    if (endMin > startMin) {
      out.push({ startMin, endMin, label: `${fmtMin(startMin)}–${fmtMin(endMin)}` });
    }
  }
  return out.sort((a, b) => a.startMin - b.startMin);
}

function fmtMin(min: number): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(min / 60))}:${p(min % 60)}`;
}

/** Parser jam fleksibel: "10:00-12:00", "16.00 -18.00", "19.00 - 21.00" → menit. */
function parseFlexibleRange(raw: string): { startMin: number; endMin: number } | null {
  const m = /(\d{1,2})[.:](\d{2})\s*[-–]\s*(\d{1,2})[.:](\d{2})/.exec(raw);
  if (!m) return null;
  const startMin = +m[1] * 60 + +m[2];
  const endMin = +m[3] * 60 + +m[4];
  return endMin > startMin ? { startMin, endMin } : null;
}

/* ---------- Status event & sesi ---------- */

export type EventStatus = "before" | "live" | "after";

export function eventStatus(nowMs: number): EventStatus {
  if (nowMs < EVENT_START_MS) return "before";
  if (nowMs > EVENT_END_MS) return "after";
  return "live";
}

/**
 * Konversi epoch ms → menit-hari WITA + tanggal WITA (epoch tengah malam).
 * Keduanya dipakai untuk mencocokkan sesi harian dan tier tanggal LT PRO.
 */
export function witaParts(nowMs: number): { dayMin: number; dayStartMs: number } {
  const wita = new Date(nowMs + WITA_MS);
  return {
    dayMin: wita.getUTCHours() * 60 + wita.getUTCMinutes(),
    dayStartMs: Date.UTC(wita.getUTCFullYear(), wita.getUTCMonth(), wita.getUTCDate()) - WITA_MS
  };
}

/** Sesi yang sedang berjalan, atau null. */
export function sessionAt(nowMs: number): FlashSession | null {
  const { dayMin } = witaParts(nowMs);
  return FLASH_SESSIONS.find((s) => dayMin >= s.startMin && dayMin < s.endMin) ?? null;
}

export interface NextSession {
  session: FlashSession;
  /** epoch ms mulai sesi */
  startMs: number;
}

/**
 * Sesi flash berikutnya yang masih dalam rentang event (untuk countdown
 * "flash sale mulai jam X"). Null bila event belum mulai / sudah selesai
 * dan tidak ada sesi tersisa.
 */
export function nextSession(nowMs: number): NextSession | null {
  if (eventStatus(nowMs) !== "live") return null;
  const { dayMin, dayStartMs } = witaParts(nowMs);
  for (const s of FLASH_SESSIONS) {
    if (s.startMin > dayMin) {
      return { session: s, startMs: dayStartMs + s.startMin * 60_000 };
    }
  }
  return null;
}

/** Akhir sesi yang sedang berjalan (epoch ms) — dipakai sebagai ends_at countdown. */
export function sessionEndMs(session: FlashSession, nowMs: number): number {
  const { dayStartMs } = witaParts(nowMs);
  return dayStartMs + session.endMin * 60_000;
}

/* ---------- WITA util (dipakai lintas modul server) ---------- */

export function isoWita(ms: number): string {
  return new Date(ms + WITA_MS).toISOString().replace("Z", "+08:00");
}

/** epoch → "YYYY-MM-DD HH:mm" WITA */
export function witaOffset(from: Date, minutes = 0): string {
  const w = new Date(from.getTime() + minutes * 60000 + WITA_MS);
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${w.getUTCFullYear()}-${p(w.getUTCMonth() + 1)}-${p(w.getUTCDate())}` +
    ` ${p(w.getUTCHours())}:${p(w.getUTCMinutes())}`
  );
}

/* ---------- Jadwal flash per-brand (FLASH_MODE=brand) ---------- */

/**
 * Event Warehouse Desember: jam flash berbeda per brand (tab DAFTAR BRAND).
 * Format env (urutan bebas, dipisah koma/enter):
 *   BRAND_FLASH_SCHEDULE="G2G 10:00-12:00, MAYBELLINE 13:00-15:00, WARDAH 16:00-18:00"
 * Nama brand dinormalisasi (huruf+angka saja) agar cocok dgn prefix nama produk.
 * Sumber kebenaran tetap spreadsheet — env hanya berisi mapping ringkas yang
 * disalin dari tab DAFTAR BRAND saat ganti event.
 */
export interface BrandFlashSchedule {
  /** brand dinormalisasi (huruf+angka, uppercase) — dicocokkan sebagai prefix nama */
  key: string;
  /** nama tampilan, mis. "Maybelline" */
  label: string;
  window: FlashSession;
}

function parseBrandSchedule(raw: string): BrandFlashSchedule[] {
  const out: BrandFlashSchedule[] = [];
  for (const part of raw.split(/[,\n;]/)) {
    const m = /^\s*([A-Za-z0-9&+.' ]+?)\s+(\d{1,2}[.:]\d{2})\s*[-–]\s*(\d{1,2}[.:]\d{2})\s*$/.exec(part);
    if (!m) continue;
    const w = parseFlexibleRange(`${m[2]}-${m[3]}`);
    if (!w) continue;
    const label = m[1].trim();
    out.push({
      key: normBrand(label),
      // singkatan (G2G, OMG, KAHF) tetap kapital; nama panjang → Title Case
      label: smartBrandLabel(label),
      window: { startMin: w.startMin, endMin: w.endMin, label: `${fmtMin(w.startMin)}–${fmtMin(w.endMin)}` }
    });
  }
  return out.sort((a, b) => a.window.startMin - b.window.startMin);
}

/** "MAYBELLINE" → "Maybelline", "G2G" tetap "G2G" (singkatan ≤4 huruf). */
function smartBrandLabel(s: string): string {
  const t = s.trim();
  if (normBrand(t).length <= 4) return t.toUpperCase();
  return t.toLowerCase().replace(/(^|[\s&+.'-])(\p{L})/gu, (_, sp: string, c: string) => sp + c.toUpperCase());
}

/** Normalisasi nama brand/prefix produk: buang non-alfanumerik, uppercase. */
export function normBrand(s: string): string {
  return String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * Alias singkatan nama produk → brand jadwal. Nama di tab promo sering
 * memakai singkatan (MYBLN = Maybelline, dst). Key dinormalisasi, value =
 * label brand di BRAND_FLASH_SCHEDULE.
 */
const BRAND_ALIASES: Record<string, string> = {
  MYBLN: "MAYBELLINE",
  LOREAL: "MAYBELLINE"
};

/**
 * Mapping brand → jadwal flash. Kosong bila env tidak diisi.
 * Brand terakhir (key "*") = kelompok brand tanpa jam khusus → flash aktif
 * sepanjang event; otomatis ditambahkan bila FLASH_MODE=brand dan env diisi.
 */
export const BRAND_FLASH_SCHEDULE: BrandFlashSchedule[] = (() => {
  const parsed = parseBrandSchedule(env("BRAND_FLASH_SCHEDULE") ?? "");
  if (FLASH_MODE === "brand" && parsed.length > 0) {
    parsed.push({
      key: "*",
      label: "Brand lain",
      window: { startMin: 0, endMin: 24 * 60, label: "sepanjang event" }
    });
  }
  return parsed;
})();

/**
 * Sesi flash efektif untuk satu produk (FLASH_MODE=brand).
 * Dicocokkan dari prefix nama produk → brand. Brand tidak dikenal →
 * fallback sesi global (FLASH_SESSIONS). "all-day" → null.
 */
/**
 * Sesi flash efektif untuk satu produk (FLASH_MODE=brand).
 * Dicocokkan dari prefix nama produk → brand. Brand tidak dikenal →
 * jadwal "Brand lain" (sepanjang event) bila ada, selain itu sesi global.
 */
export function brandSessionsFor(nama: string): FlashSession[] | null {
  if (FLASH_MODE !== "brand") return FLASH_SESSIONS;
  const n = normBrand(nama);
  if (!n) return FLASH_SESSIONS;
  for (const b of BRAND_FLASH_SCHEDULE) {
    if (b.key !== "*" && n.startsWith(b.key)) return [b.window];
  }
  // cek alias: prefix nama cocok dgn singkatan brand terjadwal
  for (const [alias, brand] of Object.entries(BRAND_ALIASES)) {
    if (n.startsWith(alias)) {
      const b = BRAND_FLASH_SCHEDULE.find((x) => normBrand(x.label) === normBrand(brand));
      if (b) return [b.window];
    }
  }
  const other = BRAND_FLASH_SCHEDULE.find((b) => b.key === "*");
  return other ? [other.window] : FLASH_SESSIONS;
}

/**
 * Label jadwal untuk tampilan (payload event.sessions): saat mode brand,
 * gabungkan semua "Brand 10:00–12:00" agar kasir melihat ringkasan per-brand.
 */
export function flashScheduleLabels(): string[] {
  if (FLASH_MODE === "brand" && BRAND_FLASH_SCHEDULE.length > 0) {
    return BRAND_FLASH_SCHEDULE.map((b) => `${b.label} ${b.window.label}`);
  }
  return FLASH_SESSIONS.map((s) => s.label);
}

/**
 * Sesi yang sedang berjalan utk produk tertentu (mode brand: dari jadwal
 * brand-nya; mode sessions/fallback: dari FLASH_SESSIONS).
 */
export function sessionAtFor(nama: string, nowMs: number): FlashSession | null {
  const { dayMin } = witaParts(nowMs);
  const sessions = brandSessionsFor(nama) ?? FLASH_SESSIONS;
  return sessions.find((s) => dayMin >= s.startMin && dayMin < s.endMin) ?? null;
}

/** Jadwal flash milik produk (mode brand) → entry schedule, null bila tidak ada. */
export function brandWindowFor(nama: string): BrandFlashSchedule | null {
  if (FLASH_MODE !== "brand" || BRAND_FLASH_SCHEDULE.length === 0) return null;
  const n = normBrand(nama);
  if (!n) return BRAND_FLASH_SCHEDULE.find((b) => b.key === "*") ?? null;
  for (const b of BRAND_FLASH_SCHEDULE) {
    if (b.key !== "*" && n.startsWith(b.key)) return b;
  }
  for (const [alias, brand] of Object.entries(BRAND_ALIASES)) {
    if (n.startsWith(alias)) {
      const b = BRAND_FLASH_SCHEDULE.find((x) => normBrand(x.label) === normBrand(brand));
      if (b) return b;
    }
  }
  return BRAND_FLASH_SCHEDULE.find((b) => b.key === "*") ?? null;
}

/** Sesi flash berikutnya utk produk tertentu dalam rentang event. */
export function nextSessionFor(nama: string, nowMs: number): NextSession | null {
  if (eventStatus(nowMs) !== "live") return null;
  const { dayMin, dayStartMs } = witaParts(nowMs);
  const sessions = brandSessionsFor(nama) ?? FLASH_SESSIONS;
  for (const s of sessions) {
    if (s.startMin > dayMin) {
      return { session: s, startMs: dayStartMs + s.startMin * 60_000 };
    }
  }
  return null;
}

/** Akhir sesi yang sedang berjalan (epoch ms) — countdown ends_at. */
export function sessionEndMsFor(session: FlashSession, nowMs: number): number {
  const { dayStartMs } = witaParts(nowMs);
  return dayStartMs + session.endMin * 60_000;
}
