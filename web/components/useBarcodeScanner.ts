"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type ScannerStatus = "idle" | "starting" | "running" | "unsupported" | "denied" | "error";
export type TorchResult = "on" | "off" | "unsupported" | "failed";

const ZXING_CDN = "https://cdn.jsdelivr.net/npm/@zxing/browser@0.1.5/+esm";
const REPEAT_IGNORE_MS = 1400;
// pengukur cahaya: sampel luminance rata-rata untuk menyarankan senter saat gelap
const LUX_SAMPLE_MS = 1800;
const LUX_DARK_THRESHOLD = 48; // rata-rata luminance 0-255; di bawah ini dianggap gelap
const LUX_DARK_STREAK = 2; // butuh 2 sampel gelap berturut agar tidak false alarm
// Chrome Android baru mengisi capability image-capture (torch dll) beberapa saat
// setelah frame pertama — tidak ada event khusus, jadi polling sampai batas ini
const CAPS_WAIT_MS = 1500;
const CAPS_POLL_MS = 150;
// kamera belakang yang terbukti punya senter (HP multi-kamera) — dipakai lagi saat start
const TORCH_CAM_KEY = "beauty_torch_camera";
const VIDEO_SIZE = { width: { ideal: 1280 }, height: { ideal: 720 } };

interface BarcodeDetectorLike {
  detect(video: HTMLVideoElement): Promise<Array<{ rawValue: string }>>;
}

/** Capability track yang dipakai app — tidak semua browser melapor semuanya */
interface TrackCapsLike {
  torch?: boolean;
  focusMode?: string[];
  exposureMode?: string[];
}

/* ---------- util kamera & senter ---------- */

function isAndroid(): boolean {
  return typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
}

function readTorchCam(): string | null {
  try {
    return localStorage.getItem(TORCH_CAM_KEY);
  } catch {
    return null;
  }
}

function writeTorchCam(deviceId: string | null) {
  try {
    if (deviceId) localStorage.setItem(TORCH_CAM_KEY, deviceId);
    else localStorage.removeItem(TORCH_CAM_KEY);
  } catch {
    /* mode privat / storage penuh — cukup tidak diingat */
  }
}

function videoConstraints(deviceId?: string): MediaTrackConstraints {
  return deviceId
    ? { ...VIDEO_SIZE, deviceId: { exact: deviceId } }
    : { ...VIDEO_SIZE, facingMode: { ideal: "environment" } };
}

/** true bila track melaporkan capability torch saat ini. */
function hasTorchCap(track: MediaStreamTrack | null): boolean {
  if (!track?.getCapabilities) return false;
  try {
    return (track.getCapabilities() as TrackCapsLike).torch === true;
  } catch {
    return false;
  }
}

/**
 * Tunggu frame pertama lalu polling capability torch sampai CAPS_WAIT_MS.
 * Membaca getCapabilities() langsung setelah play() sering belum memuat torch
 * di Chrome Android, sehingga senter dianggap tidak didukung.
 */
async function waitForTorchCap(video: HTMLVideoElement, track: MediaStreamTrack): Promise<boolean> {
  if (video.readyState < 2) {
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      video.addEventListener("loadeddata", done, { once: true });
      setTimeout(done, CAPS_WAIT_MS);
    });
  }
  const until = Date.now() + CAPS_WAIT_MS;
  while (track.readyState === "live") {
    if (hasTorchCap(track)) return true;
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, CAPS_POLL_MS));
  }
  return false;
}

/**
 * Kamera belakang lain di Android, urut "camera2 0", "camera2 2", … — kamera
 * utama (yang punya flash) hampir selalu indeks terkecil. Label baru terisi
 * setelah izin kamera diberikan.
 */
async function otherRearCameras(excludeId: string | undefined): Promise<string[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  const index = (label: string) => Number(/(\d+)/.exec(label)?.[1] ?? 99);
  return devices
    .filter((d) => d.kind === "videoinput" && d.deviceId && d.deviceId !== excludeId)
    .filter((d) => /back|rear|environment|belakang/i.test(d.label))
    .sort((a, b) => index(a.label) - index(b.label))
    .map((d) => d.deviceId);
}

/**
 * Hook scan barcode: BarcodeDetector bila tersedia (Chrome Android/desktop),
 * fallback @zxing/browser via CDN (Safari iOS). HTTPS/localhost wajib untuk kamera.
 * Senter hanya didukung Chrome Android dkk — iOS Safari tidak punya API torch,
 * jadi toggleTorch memakai TorchResult agar UI bisa memberi umpan balik.
 *
 * Chrome Android: HP multi-kamera kadang membuka kamera wide-angle tanpa flash
 * untuk facingMode "environment". Bila senter ditekan dan kamera aktif tidak
 * punya torch, hook mencoba kamera belakang lain lalu mengingat yang berhasil.
 */
export function useBarcodeScanner(onDetected: (code: string) => void) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [status, setStatus] = useState<ScannerStatus>("idle");
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState<boolean | null>(null); // null = belum diketahui
  const [lowLight, setLowLight] = useState(false);

  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const rafRef = useRef<number | null>(null);
  const zxingRef = useRef<{ reset: () => void } | null>(null);
  const lastCodeRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  const torchOnRef = useRef(false);
  const torchBusyRef = useRef(false);
  /** naik tiap start/stop — operasi async kamera yang basi tidak boleh menimpa state */
  const sessionRef = useRef(0);
  const darkStreakRef = useRef(0);
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;

  const handle = useCallback((code: string) => {
    const now = Date.now();
    if (code === lastCodeRef.current.code && now - lastCodeRef.current.at < REPEAT_IGNORE_MS) return;
    lastCodeRef.current = { code, at: now };
    onDetectedRef.current(code);
  }, []);

  const stop = useCallback(() => {
    sessionRef.current += 1;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (zxingRef.current) {
      try {
        zxingRef.current.reset();
      } catch {
        /* noop */
      }
      zxingRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    trackRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    torchOnRef.current = false;
    darkStreakRef.current = 0;
    setTorchOn(false);
    setTorchSupported(null);
    setLowLight(false);
    setStatus("idle");
  }, []);

  /** Paksa fokus & paparan kontinu — kunci AF di malam hari sering gagal karena
   * mode default perangkat single-shot. Browser lain yang tak mendukung akan
   * mengabaikan constraint ini. */
  const applyOptimalTrackSettings = useCallback(async (track: MediaStreamTrack | null) => {
    if (!track?.getCapabilities) return;
    let caps: TrackCapsLike;
    try {
      caps = track.getCapabilities() as TrackCapsLike;
    } catch {
      return;
    }
    const advanced: Record<string, unknown>[] = [];
    if (Array.isArray(caps.focusMode) && caps.focusMode.includes("continuous")) advanced.push({ focusMode: "continuous" });
    if (Array.isArray(caps.exposureMode) && caps.exposureMode.includes("continuous")) advanced.push({ exposureMode: "continuous" });
    if (!advanced.length) return;
    try {
      await track.applyConstraints({ advanced } as unknown as MediaTrackConstraints);
    } catch {
      /* tidak krusial — biarkan pengaturan default */
    }
  }, []);

  /** Pasang stream ke <video> dan jadikan track aktif (dipakai saat start & ganti kamera). */
  const attachStream = useCallback(async (video: HTMLVideoElement, stream: MediaStream) => {
    streamRef.current = stream;
    trackRef.current = stream.getVideoTracks()[0] ?? null;
    video.srcObject = stream;
    video.setAttribute("playsinline", "true");
    try {
      await video.play();
    } catch {
      /* autoplay guard */
    }
  }, []);

  /**
   * Status senter setelah capability sempat dimuat: true = siap, false = tidak
   * ada harapan, null = kamera ini tanpa flash tapi masih ada kamera belakang
   * lain yang bisa dicoba saat tombol senter ditekan (Android).
   */
  const refreshTorchSupport = useCallback(async (video: HTMLVideoElement, track: MediaStreamTrack) => {
    const session = sessionRef.current;
    const ok = await waitForTorchCap(video, track);
    if (session !== sessionRef.current || trackRef.current !== track) return;
    if (ok) {
      setTorchSupported(true);
      return;
    }
    const others = isAndroid() ? await otherRearCameras(track.getSettings().deviceId).catch(() => []) : [];
    if (session !== sessionRef.current || trackRef.current !== track) return;
    setTorchSupported(others.length > 0 ? null : false);
  }, []);

  /**
   * Cari kamera belakang lain yang punya senter (Android multi-kamera). Kamera
   * aktif dilepas dulu karena Android umumnya tak bisa membuka 2 kamera
   * sekaligus; bila tidak ada yang cocok, kamera semula dibuka lagi.
   * Mengembalikan track baru yang punya torch, atau null.
   */
  const switchToTorchCamera = useCallback(
    async (video: HTMLVideoElement, current: MediaStreamTrack): Promise<MediaStreamTrack | null> => {
      const session = sessionRef.current;
      const currentId = current.getSettings().deviceId;
      const candidates = await otherRearCameras(currentId).catch(() => [] as string[]);
      if (!candidates.length || session !== sessionRef.current) return null;

      streamRef.current?.getTracks().forEach((t) => t.stop());
      for (const id of candidates) {
        let stream: MediaStream | null = null;
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(id), audio: false });
          if (session === sessionRef.current) {
            await attachStream(video, stream);
            const track = trackRef.current;
            if (track && (await waitForTorchCap(video, track)) && session === sessionRef.current) {
              writeTorchCam(id);
              void applyOptimalTrackSettings(track);
              return track;
            }
          }
        } catch {
          /* kamera ini gagal dibuka — coba kandidat berikutnya */
        }
        // kamera ini tanpa senter, atau scanner sudah ditutup → lepas kamera
        stream?.getTracks().forEach((t) => t.stop());
        if (session !== sessionRef.current) return null;
      }

      // tidak ada kamera bersenter → kembalikan kamera semula agar scan tetap jalan
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(currentId), audio: false });
        await attachStream(video, stream);
        void applyOptimalTrackSettings(trackRef.current);
      } catch {
        setStatus("error");
      }
      return null;
    },
    [attachStream, applyOptimalTrackSettings]
  );

  const start = useCallback(async () => {
    const video = videoRef.current;
    if (!video || status === "running" || status === "starting") return;

    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus("unsupported");
      return;
    }

    setStatus("starting");
    sessionRef.current += 1;
    try {
      // Android: pakai lagi kamera belakang yang terbukti punya senter
      const saved = isAndroid() ? readTorchCam() : null;
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(saved ?? undefined), audio: false });
      } catch (err) {
        if (!saved) throw err;
        writeTorchCam(null); // kamera tersimpan sudah tidak ada / berubah id
        stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(), audio: false });
      }
      await attachStream(video, stream);
      const track = trackRef.current;
      setTorchSupported(hasTorchCap(track) ? true : null);
      if (track) void refreshTorchSupport(video, track);
      void applyOptimalTrackSettings(track);
    } catch (err) {
      setStatus(err instanceof DOMException && err.name === "NotAllowedError" ? "denied" : "error");
      return;
    }

    // pilih mesin deteksi
    const w = window as unknown as { BarcodeDetector?: new (o: { formats?: string[] }) => BarcodeDetectorLike };
    if (w.BarcodeDetector) {
      try {
        const formats = (await w.BarcodeDetector.prototype.detect ? ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "qr_code"] : []);
        void formats;
        const detector = new w.BarcodeDetector({});
        const tick = async () => {
          try {
            const codes = await detector.detect(video);
            if (codes.length) handle(codes[0].rawValue);
          } catch {
            /* frame gagal: lanjut */
          }
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
        setStatus("running");
        return;
      } catch {
        /* jatuh ke zxing */
      }
    }

    try {
      const mod = await import(/* webpackIgnore: true */ ZXING_CDN);
      const Reader = (mod as { BrowserMultiFormatReader: new () => { decodeFromVideoElement: (v: HTMLVideoElement, cb: (r: { getText(): string } | undefined) => void) => Promise<void>; reset: () => void } })
        .BrowserMultiFormatReader;
      const reader = new Reader();
      await reader.decodeFromVideoElement(video, (result) => {
        if (result) handle(result.getText());
      });
      zxingRef.current = reader;
      setStatus("running");
    } catch {
      setStatus("unsupported");
    }
  }, [handle, status, attachStream, refreshTorchSupport, applyOptimalTrackSettings]);

  const toggleTorch = useCallback(async (): Promise<TorchResult> => {
    const video = videoRef.current;
    let track = trackRef.current;
    if (!video || !track) return "unsupported";
    if (torchBusyRef.current) return torchOnRef.current ? "on" : "off"; // tap ganda saat mencari kamera
    const next = !torchOnRef.current;
    torchBusyRef.current = true;
    try {
      if (next && !hasTorchCap(track)) {
        // capability mungkin belum dimuat; bila tetap tidak ada, coba kamera belakang lain
        if (!(await waitForTorchCap(video, track))) {
          track = isAndroid() ? await switchToTorchCamera(video, track) : null;
          if (!track) {
            setTorchSupported(false);
            return "unsupported";
          }
        }
        setTorchSupported(true);
      }
      await track.applyConstraints({ advanced: [{ torch: next }] } as unknown as MediaTrackConstraints);
      torchOnRef.current = next;
      setTorchOn(next);
      return next ? "on" : "off";
    } catch {
      return "failed";
    } finally {
      torchBusyRef.current = false;
    }
  }, [switchToTorchCamera]);

  // pengukur cahaya: selama kamera berjalan, sampel frame ke kanvas 32px tiap ~2 dtk;
  // dua sampel gelap berturut → lowLight aktif (UI menyarankan senter)
  useEffect(() => {
    if (status !== "running") return;
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    darkStreakRef.current = 0;
    const timer = setInterval(() => {
      const v = videoRef.current;
      if (!v || v.readyState < 2) return;
      try {
        ctx.drawImage(v, 0, 0, 32, 32);
        const { data } = ctx.getImageData(0, 0, 32, 32);
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        const dark = sum / (data.length / 4) < LUX_DARK_THRESHOLD;
        darkStreakRef.current = dark ? darkStreakRef.current + 1 : 0;
        const isDark = darkStreakRef.current >= LUX_DARK_STREAK;
        setLowLight((prev) => (prev === isDark ? prev : isDark));
      } catch {
        /* frame belum siap — coba lagi pada interval berikutnya */
      }
    }, LUX_SAMPLE_MS);
    return () => clearInterval(timer);
  }, [status]);

  /** Simulasi scan (tombol demo / keyboard di desktop) */
  const simulate = useCallback((code: string) => handle(code), [handle]);

  useEffect(() => stop, [stop]);

  return { videoRef, status, torchOn, torchSupported, lowLight, start, stop, toggleTorch, simulate };
}
