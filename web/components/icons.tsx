/* Ikon SVG inline — stroke konsisten 1.7, tanpa emoji */

import Image from "next/image";

/** Logo resmi: hati "b" (public/logo-heart.png, rasio 262×240). `size` = tinggi. */
export function BrandLogo({ size = 28, className = "" }: { size?: number; className?: string }) {
  const width = Math.round((size * 262) / 240);
  return <Image src="/logo-heart.png" alt="" width={width} height={size} priority className={className} />;
}

export const Icon = {
  back: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M14.5 6 8.5 12l6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  bolt: (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M13.2 2.5 5.6 13.1c-.4.5 0 1.2.6 1.2h4.1l-1.4 6.8c-.1.7.7 1.1 1.1.5l7.7-10.6c.4-.5 0-1.2-.6-1.2h-4.2l1.5-6.7c.1-.7-.8-1.1-1.2-.6Z" />
    </svg>
  ),
  camera: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.1a1.6 1.6 0 0 0 1.4-.8l.6-1a1.6 1.6 0 0 1 1.4-.7h2a1.6 1.6 0 0 1 1.4.7l.6 1a1.6 1.6 0 0 0 1.4.8h1.1A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5v-8Z"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <circle cx="12" cy="12.3" r="3.2" stroke="currentColor" strokeWidth="1.7" />
    </svg>
  ),
  check: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" />
      <path d="m8.5 12.3 2.3 2.3 4.7-4.9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  clock: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" />
      <path d="M12 7.5V12l2.8 2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  ),
  close: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.6" />
      <path d="m9.5 9.5 5 5m0-5-5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  ),
  history: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 7.5V12l2.8 2M20 12a8 8 0 1 1-2.34-5.66" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M20 4.5V7h-2.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  install: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 3.5v10M8.2 10.2l3.8 3.8 3.8-3.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 19.5h14" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  ),
  lines: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M5 6.5h14M5 12h14M5 17.5h8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  ),
  lock: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M15.5 9.5V7a3.5 3.5 0 1 0-7 0v2.5M9 13.8h6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <rect x="5" y="9.5" width="14" height="10" rx="2.6" stroke="currentColor" strokeWidth="1.7" />
    </svg>
  ),
  scan: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 8V6.5A2.5 2.5 0 0 1 6.5 4H8M16 4h1.5A2.5 2.5 0 0 1 20 6.5V8M20 16v1.5a2.5 2.5 0 0 1-2.5 2.5H16M8 20H6.5A2.5 2.5 0 0 1 4 17.5V16"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <path d="M4 12h16" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  ),
  search: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="1.7" />
      <path d="m16.5 16.5 3.5 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  ),
  tag: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 11.2V5.5A1.5 1.5 0 0 1 5.5 4h5.7a2 2 0 0 1 1.4.6l7 7a2 2 0 0 1 0 2.8l-5.2 5.2a2 2 0 0 1-2.8 0l-7-7a2 2 0 0 1-.6-1.4Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <circle cx="8.8" cy="8.8" r="1.3" fill="currentColor" />
    </svg>
  ),
  torch: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M9 3.5h6v2.8a2 2 0 0 1-.4 1.2L13 10v9a1.5 1.5 0 0 1-1.5 1.5h0A1.5 1.5 0 0 1 10 19v-9L8.4 7.5a2 2 0 0 1-.4-1.2V3.5Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path d="M10 12.5h3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  ),
  warn: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M10.6 4.6 3.9 16.4a1.8 1.8 0 0 0 1.6 2.7h13a1.8 1.8 0 0 0 1.6-2.7L13.4 4.6a1.6 1.6 0 0 0-2.8 0Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path d="M12 8.5v4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="12" cy="16.6" r="1" fill="currentColor" />
    </svg>
  ),
  info: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" />
      <path d="M12 11v5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="12" cy="7.8" r="1" fill="currentColor" />
    </svg>
  )
} as const;

/** Warna thumbnail inisial produk — deterministik dari nama (aman utk input kosong).
 *  Gaya stiker pop: bg pekat + tinta gelap khas tiap tone. */
export function toneOf(name: string): string {
  const tones = [
    "bg-[#ffd9e8] text-[#8b2753] border-[#201b15]",
    "bg-[#c8f2df] text-[#0d6b48] border-[#201b15]",
    "bg-[#dbeafe] text-[#1e4e8c] border-[#201b15]",
    "bg-[#ffe9b8] text-[#6b4e00] border-[#201b15]",
    "bg-[#e6ddfa] text-[#4c3a8f] border-[#201b15]",
    "bg-[#ffdec4] text-[#8a4113] border-[#201b15]"
  ];
  if (!name) return tones[0];
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return tones[h % tones.length];
}

export function initialsOf(name: string): string {
  const words = (name || "").split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  return (words[0][0] + (words[1] ? words[1][0] : words[0][1] || "")).toUpperCase();
}
