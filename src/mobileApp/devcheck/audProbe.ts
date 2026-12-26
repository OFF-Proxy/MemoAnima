// ★V245v (A-267): 音の記録の道具。確かめ画面の印のビルドだけに入る（screen.ts の startDevcheck が 1 回だけ付ける）。
// 製品の字は変えず、口と部品の外側から見張る。記録に作品の名前・ファイルの名前・パスは書かない（長さ・指紋の頭 8 桁・数だけ）。
import { audioResetLog, audioSessionOf, onAudioReset } from "../ios/audioSession";
import { AudioPreview } from "../../editor/audio";
import { io } from "../library/ioSheets";

type Ctx = AudioContext & { __mbNo?: number; __mbTap?: AnalyserNode };

let out: (line: string) => void = () => {};
let installed = false;
let count = 0;
let last: Ctx | null = null;
let decode = "-";
let bgm = "-";
let wrote = "-";
let lastPeak = "-";
let watching = false;

async function fp(data: ArrayBuffer | Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", data as BufferSource);
  return [...new Uint8Array(d).slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function peak(ctx: Ctx): number {
  const a = ctx.__mbTap;
  if (!a) return -1;
  const d = new Uint8Array(a.fftSize);
  a.getByteTimeDomainData(d);
  let m = 0;
  for (const v of d) m = Math.max(m, Math.abs(v - 128));
  return m;
}

/** 今の 1 行 */
export function audLine(why: string, adv = "-"): string {
  const s = audioSessionOf();
  return `[V245v aud] ${why} session=${s ? `${s.type}/${s.state ?? "-"}` : "none"} wrote=${wrote} ctx=#${last?.__mbNo ?? 0}/${count} ${last?.state ?? "-"} t=${last ? last.currentTime.toFixed(2) : "-"} adv=${adv} peak=${lastPeak} reset=${audioResetLog.n}/${audioResetLog.last} bgm=${bgm} decode=${decode} vis=${document.visibilityState}`;
}

const note = (why: string) => out(audLine(why));

/** 300ms で時計が進んだかと、出口の手前の音の山（0 なら何も出ていない） */
export function audWatch(why: string): void {
  if (watching) return;
  watching = true;
  const ctx = last;
  const t0 = ctx?.currentTime ?? 0;
  let top = -1;
  const sample = () => {
    if (ctx) top = Math.max(top, peak(ctx));
  };
  const h = setInterval(sample, 30);
  setTimeout(() => {
    clearInterval(h);
    sample();
    watching = false;
    lastPeak = String(top);
    out(audLine(why, ctx ? (ctx.currentTime - t0).toFixed(2) : "-"));
  }, 300);
}

export function installAudProbe(log: (line: string) => void): void {
  out = log;
  if (installed || typeof window.AudioContext !== "function") return;
  installed = true;

  const AC = window.AudioContext;
  window.AudioContext = class extends AC {
    constructor(o?: AudioContextOptions) {
      super(o);
      const c = this as Ctx;
      c.__mbNo = ++count;
      last = c;
      const a = this.createAnalyser();
      a.fftSize = 2048;
      c.__mbTap = a;
      this.addEventListener("statechange", () => note(`ctx#${c.__mbNo}-statechange=${this.state}`));
      note(`ctx#${c.__mbNo}-new`);
    }
  };

  const connect = AudioNode.prototype.connect as (this: AudioNode, ...a: unknown[]) => unknown;
  (AudioNode.prototype as unknown as { connect: unknown }).connect = function (this: AudioNode, ...a: unknown[]) {
    const tap = (this.context as Ctx).__mbTap;
    if (tap && a[0] === this.context.destination) connect.call(this, tap);
    return connect.apply(this, a);
  };

  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, ...a: [number?, number?, number?]) {
    start.apply(this, a);
    if (this.context === last) audWatch("started+300");
  };

  const dec = BaseAudioContext.prototype.decodeAudioData;
  BaseAudioContext.prototype.decodeAudioData = function (this: BaseAudioContext, ab: ArrayBuffer, ...rest: unknown[]) {
    const copy = ab.slice(0);
    const len = ab.byteLength;
    const p = (dec as (...a: unknown[]) => Promise<AudioBuffer>).call(this, ab, ...rest);
    void p.then(
      async (b) => {
        decode = `ok/${b.duration.toFixed(1)}s/${len}/${await fp(copy)}`;
        note("decoded");
      },
      async (e: unknown) => {
        decode = `NG/${(e as Error)?.name ?? "error"}/${len}/${await fp(copy)}`;
        note("decode-failed");
      }
    );
    return p;
  } as typeof dec;

  const load = AudioPreview.prototype.loadBgm;
  AudioPreview.prototype.loadBgm = async function (this: AudioPreview, track) {
    const cached = (this as unknown as { bgmCache: { data: Uint8Array } | null }).bgmCache?.data === track.data;
    note("play-prepare");
    const r = await load.call(this, track);
    bgm = `${cached ? "cached" : "fresh"}/${r ? "ok" : "null"}/${track.data.byteLength}/${await fp(track.data.slice())}`;
    note("play-prepared");
    return r;
  };

  const s = audioSessionOf() as (EventTarget & { type: string; state?: string }) | null;
  if (s) {
    const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(s), "type");
    if (d?.get && d.set) {
      Object.defineProperty(s, "type", {
        configurable: true,
        get: () => d.get!.call(s) as string,
        set: (v: string) => {
          d.set!.call(s, v);
          wrote = `${v}->${String(d.get!.call(s))}`;
          note("session-write");
        },
      });
    }
    s.addEventListener?.("statechange", () => note("session-statechange"));
  }
  document.addEventListener("visibilitychange", () => note("visibilitychange"));
  onAudioReset(() => setTimeout(() => note("reset"), 0));

  const port = io();
  const wrap = <K extends "pick" | "share" | "saveAs">(k: K) => {
    const f = port[k] as (...a: unknown[]) => Promise<unknown>;
    port[k] = (async (...a: unknown[]) => {
      note(`${k}-open`);
      try {
        return await f.apply(port, a);
      } finally {
        note(`${k}-back`);
      }
    }) as (typeof port)[K];
  };
  wrap("pick");
  wrap("share");
  wrap("saveAs");

  let boxes = 0;
  new MutationObserver(() => {
    const n = document.querySelectorAll(".mb-io-sheet").length;
    if (n < boxes) note("sheet-closed");
    boxes = n;
  }).observe(document.documentElement, { childList: true, subtree: true });
}

// ★V245v (部B の (オ)・(カ)・部A の 4): 試しの札の中身（確かめ画面の印のビルドだけ）。作品にもファイルにも触らない

/** (オ) 閉じ始めた直後に、次に使う人へ何が渡るか（同じ物が running のまま渡れば、予約した音は鳴らない） */
export async function audTestClosing(log: (l: string) => void): Promise<void> {
  const AU = await import("../../editor/audio");
  const a = AU.getAudioCtx();
  await a.resume().catch(() => {});
  const p = a.close().catch(() => {});
  const b = AU.getAudioCtx();
  log(`[V245v o] after close() (not awaited) same=${a === b} state=${b.state}`);
  await p;
  log(`[V245v o] after close resolved old=${a.state} next=${AU.getAudioCtx().state}`);
}

/** (カ) 押してから 600ms あと（操作の中ではない）で作り直して、resume() が通り時計が進むか */
export async function audTestResumeLater(log: (l: string) => void): Promise<void> {
  const AU = await import("../../editor/audio");
  setTimeout(() => {
    void (async () => {
      await AU.getAudioCtx().close().catch(() => {});
      const c = AU.getAudioCtx();
      const first = c.state;
      const r = await Promise.race([c.resume().then(() => "ok", (e: unknown) => (e as Error)?.name ?? "error"), new Promise<string>((f) => setTimeout(() => f("timeout"), 1500))]);
      const t0 = c.currentTime;
      setTimeout(() => log(`[V245v k] new ctx first=${first} resume=${r} state=${c.state} adv=${(c.currentTime - t0).toFixed(2)}`), 300);
    })();
  }, 600);
}

const hogJs: Uint8Array[] = [];
const hogCanvas: HTMLCanvasElement[] = [];
const hogTex: WebGLTexture[] = [];
let hogGl: WebGL2RenderingContext | null = null;
const hogState = (): string => `js=${hogJs.length * 100}MB canvas=${hogCanvas.length} tex=${hogTex.length}`;

/** わざとメモリを埋める: js＝100MB の配列・gpu＝4096×4096 の canvas（作れなくなったら WebGL のテクスチャ）・off＝全部手放す */
export function audHog(kind: "js" | "gpu" | "off", log: (l: string) => void): string {
  let note = "";
  try {
    if (kind === "js") hogJs.push(new Uint8Array(100 << 20).fill(1));
    else if (kind === "off") {
      hogJs.length = 0;
      for (const c of hogCanvas) c.width = c.height = 0;
      hogCanvas.length = 0;
      for (const t of hogTex) hogGl?.deleteTexture(t);
      hogTex.length = 0;
    } else {
      const cv = document.createElement("canvas");
      cv.width = cv.height = 4096;
      const cx = hogTex.length ? null : cv.getContext("2d");
      if (cx) {
        cx.fillStyle = "#123456";
        cx.fillRect(0, 0, 4096, 4096);
      }
      if (cx && cx.getImageData(4095, 4095, 1, 1).data[3] === 255) hogCanvas.push(cv);
      else {
        cv.width = cv.height = 0;
        hogGl ??= document.createElement("canvas").getContext("webgl2");
        const t = hogGl?.createTexture();
        if (hogGl && t) {
          hogGl.bindTexture(hogGl.TEXTURE_2D, t);
          hogGl.texImage2D(hogGl.TEXTURE_2D, 0, hogGl.RGBA, 4096, 4096, 0, hogGl.RGBA, hogGl.UNSIGNED_BYTE, null);
          hogGl.clearColor(1, 0, 0, 1);
          const fb = hogGl.createFramebuffer();
          hogGl.bindFramebuffer(hogGl.FRAMEBUFFER, fb);
          hogGl.framebufferTexture2D(hogGl.FRAMEBUFFER, hogGl.COLOR_ATTACHMENT0, hogGl.TEXTURE_2D, t, 0);
          hogGl.clear(hogGl.COLOR_BUFFER_BIT);
          hogGl.deleteFramebuffer(fb);
          hogTex.push(t);
          note = ` glError=${hogGl.getError()}`;
        } else note = " cannot";
      }
    }
  } catch (e) {
    note = ` failed=${(e as Error)?.name ?? "error"}`;
  }
  const s = hogState();
  log(`[V245v hog] ${kind} ${s}${note}`);
  return s;
}
