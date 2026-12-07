// V229 (M-4・REQ_mobile_m4_io.md §3-4〜§3-9): **出し入れの口**（書き出したファイル・選んだ／受け取ったファイル・全部書き出す）。
//
// ★命令の名前と形の正は src/mobile/contract.json（v229_smoke [K] がこのファイルと突き合わせる・v202_smoke [K-2] の invoke の網もここを見る）。
//  保存のつなぎ（port.ts・session.ts）は変えない。断る値のうち出し入れで足したもの（IO_REFUSALS）はここに持つ。
// ★JS が Rust へ渡すのは、一時の場所の名札（16 桁の 16 進）とライブラリの作品の名前だけ。パスは渡さない・受け取らない（IO25）。
// ★大きいバイト列を IPC で数の配列にしない（V169・V212）: 書き出しは 4MiB 以下の塊で、Android は base64 の文字・iOS は生のボディ。
//  読むのも 4MiB 以下の切れ端（戻りは生のバイト列＝ArrayBuffer・Uint8Array・数の配列のどれでも asBytes で揃える）。
// ★ネイティブの画面（共有・保存・選ぶ）は、命令を送ったあと、結果が window.__mbIoDone(req, 結果) で返る（Android の MainActivity.kt）。
//  iOS は Mac の作業まで "unsupported" で断る。
// ★`@tauri-apps/api` はここでも読まない（invoke を受け取る形）。
import { asBytes, MobileRefusal, packRawBody, REFUSALS, type InvokeLike, type RefusalCode } from "./port";
import type { OutFile } from "./io/exportMobile";
import { IO_WAIT_MS, realTimers, withWait, type IoWait, type WaitTimers } from "./io/ioWait";

/** 出し入れで足した断る値（contract.json の refusals の後ろ 5 つ） */
export const IO_REFUSALS = ["unsupported-kind", "zip-unsafe", "zip-broken", "cancelled", "busy"] as const;
export type IoRefusalCode = RefusalCode | (typeof IO_REFUSALS)[number];
export class IoRefusal extends Error {
  readonly code: IoRefusalCode;
  constructor(code: IoRefusalCode) {
    super(`refused: ${code}`);
    this.code = code;
  }
}

/** 1 回に送る・受け取る大きさ（Rust の iotmp::PIECE_MAX と同じ 4MiB） */
export const IO_PIECE = 4 * 1024 * 1024;

/** 片付けた数（types.Cleaned） */
export interface Cleaned {
  removed: number;
}
/** 選んだ・受け取ったファイル 1 つ（types.InItem）。表示名・大きさは来なければ空・実の大きさ */
export interface InItem {
  tag: string;
  name: string;
  size: number;
}
/** 見分けた種類（types.SniffedKinds） */
export type SniffedKind = "workPv6" | "workPv5" | "kwz" | "ppm" | "zip" | "png" | "jpeg" | "heic" | "mp3" | "wav" | "ogg" | "isom" | "matroska" | "unknown";
/** 見分けた結果（types.Sniffed） */
export interface Sniffed {
  tag: string;
  kind: SniffedKind;
  size: number;
  name: string;
}
/** ライブラリに写したもの（types.Placed） */
export interface Placed {
  album: string;
  name: string;
  kind: SniffedKind;
}
/** 取り込みの結果（types.ImportOutcome） */
export interface ImportOutcome {
  placed: Placed[];
  skipped: number;
  albumsCreated: string[];
}
/** 全部書き出すの進み具合（types.ExportAllStatus） */
export interface ExportAllStatus {
  state: "running" | "done" | "failed" | "cancelled";
  done: number;
  total: number;
  bytes: number;
  totalBytes: number;
  skipped: number;
  tag: string | null;
  refusal: string | null;
}
/** .kwz・.ppm の一覧の 1 件（types.LibraryNote） */
export interface LibraryNote {
  album: string;
  name: string;
  size: number;
  sortedAt: number;
}
/** ★V231 (iOS): 共有を押したボタンの位置（WebView の CSS の px・getBoundingClientRect の値） */
export interface Anchor {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** ★V231 (iOS): ネイティブで符号にした音（AAC-LC の塊・頭の情報・前置きのサンプルの数） */
export interface NativeAacResult {
  asc: Uint8Array;
  packets: Uint8Array[];
  priming: number;
}
/** 選ぶもの（kind） */
export type PickKind = "works" | "image" | "audio" | "photo";

/** 決まった値の断りは IoRefusal に */
async function call<T>(p: Promise<unknown>): Promise<T> {
  try {
    return (await p) as T;
  } catch (e) {
    if (typeof e === "string" && ((REFUSALS as readonly string[]).includes(e) || (IO_REFUSALS as readonly string[]).includes(e))) throw new IoRefusal(e as IoRefusalCode);
    if (e instanceof MobileRefusal) throw new IoRefusal(e.code);
    throw e;
  }
}

/** base64（大きい塊は 32KiB ずつ文字に） */
function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000) as unknown as number[]);
  return btoa(s);
}

/** ネイティブの画面の結果を待つ（window.__mbIoDone(req, 結果の JSON か文字)） */
type Pending = { resolve: (v: unknown) => void };
const pending = new Map<string, Pending>();
let reqSeq = 0;
function installDone(): void {
  const w = globalThis as unknown as { __mbIoDone?: (req: string, result: unknown) => void };
  if (w.__mbIoDone) return;
  w.__mbIoDone = (req, result) => {
    const p = pending.get(req);
    if (!p) return;
    pending.delete(req);
    let v: unknown = result;
    if (typeof result === "string") {
      try {
        v = JSON.parse(result);
      } catch {
        v = result;
      }
    }
    p.resolve(v);
  };
}
function nextReq(): string {
  reqSeq = (reqSeq + 1) % 1_000_000;
  return `r${Date.now().toString(36)}-${reqSeq}`;
}

export interface IoPort {
  cleanup(startup: boolean): Promise<Cleaned>;
  /** 書き出しを始める（`name` は終えたときのファイル名の土台＝作品名） */
  beginOut(ext: string, name: string): Promise<OutFile>;
  /** ライブラリの作品を一時の場所へ写す（.memoanima を渡す）。名札を返す */
  outWork(album: string, name: string): Promise<string>;
  /** 共有。Android は開けたら "shared"（共有したかは Android では分からない）。★V231: iOS は押したボタン（anchor）から吹き出しで・
   *  やめたら "cancelled" */
  share(tag: string, anchor?: Anchor): Promise<"shared" | "cancelled" | "failed">;
  /** 保存（Android の ACTION_CREATE_DOCUMENT）。"saved"・"cancelled"・"failed" */
  saveAs(tag: string): Promise<"saved" | "cancelled" | "failed">;
  /** 選ぶ（Android の ACTION_OPEN_DOCUMENT・PickVisualMedia）。やめたら [] */
  pick(kind: PickKind, multiple: boolean): Promise<InItem[]>;
  /** 受け取ったもの（共有・このアプリで開く）。同じ画面（ページ）には 1 回だけ返る。
   *  ★V237 (A-181): 取り込めた・［やめる］を選んだ物は消える（importTo・discard）。取り込めなかった物は requeue で戻すと、次の受け取りでもう一度返る。
   *  選ぶ箱を通り終える前にページが終わった（アプリを止められた）物は、次のページにもう一度返る */
  received(): Promise<InItem[]>;
  /** ★V237 (A-181): 取り込めなかった受け取りを、受け取りの印に戻す */
  requeue(tag: string): Promise<void>;
  sniff(tag: string): Promise<Sniffed>;
  importTo(tag: string, album: string, fallback: string): Promise<ImportOutcome>;
  /** 画面が中身を読む（画像・音・作品をすぐ開く）。全部を 4MiB 以下の切れ端で */
  readAll(tag: string, size: number): Promise<Uint8Array>;
  discard(tag: string): Promise<void>;
  exportAllBegin(name: string): Promise<string>;
  exportAllStatus(job: string): Promise<ExportAllStatus>;
  exportAllCancel(job: string): Promise<void>;
  libraryNotes(): Promise<LibraryNote[]>;
  /** ★V231 (iOS・Q-1＝B): ネイティブの AAC を使えるか（Android とデスクトップは false） */
  aacAvailable(sampleRate: number, channels: number): Promise<boolean>;
  /** ★V231 (iOS): PCM（s16le・インターリーブ）をネイティブで AAC-LC にする。符号にできなければ null（呼ぶ側は「音つきは作れない」） */
  aacEncode(pcm: Int16Array, sampleRate: number, channels: number): Promise<NativeAacResult | null>;
}

/** 「4 バイトの長さ（LE）＋中身」の並びを塊に分ける（ネイティブの AAC の出力）。壊れていれば null */
export function splitLengthPrefixed(b: Uint8Array): Uint8Array[] | null {
  const out: Uint8Array[] = [];
  let at = 0;
  while (at < b.length) {
    if (at + 4 > b.length) return null;
    const n = b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24);
    at += 4;
    if (n < 0 || at + n > b.length) return null;
    out.push(b.subarray(at, at + n));
    at += n;
  }
  return out;
}
function unhex(h: string): Uint8Array {
  const out = new Uint8Array(h.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** ★V237 (A-181): 画面の印（16 桁の 16 進・ページを開くたびに変わる。作品名・パスを含まない） */
export function screenToken(): string {
  const b = new Uint8Array(8);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** ★出し入れの口。`platform` は書き出しの塊の送り方（Android は base64・iOS は生のボディ） */
export function makeIoPort(invoke: InvokeLike, platform: "android" | "ios", wait: IoWait = IO_WAIT_MS, timers: WaitTimers = realTimers): IoPort {
  installDone();
  // ★V237 (A-181): この画面（ページ）の印。受け取りを引き取った画面を Rust が控える（ページが終わったら、次のページにもう一度渡す）
  const screen = screenToken();
  // ★V236 (A-179 の④): 利用者が操作しない待ちの上限（io/ioWait.ts）。越えたら断り "io"（画面は「うまくいきませんでした」・呼んだ側が鍵を放す）
  const late = () => new IoRefusal("io");
  /** 小さい命令 1 回（4MiB 以下の塊・印・一覧・片付け） */
  const step = <T>(p: Promise<unknown>): Promise<T> => withWait(call<T>(p), wait.step, late, timers);
  /** 大きい命令 1 回（作品 1 つを写す・zip を取り込む） */
  const heavy = <T>(p: Promise<unknown>): Promise<T> => withWait(call<T>(p), wait.heavy, late, timers);
  /** ネイティブの結果を待つ。limitMs＝利用者が操作しない待ち（音の符号化）の上限。利用者が操作する待ち（選ぶ・共有・保存）は渡さない＝上限なし */
  const native = <T>(send: (req: string) => Promise<unknown>, limitMs = 0): Promise<T> => {
    const req = nextReq();
    const p = new Promise<T>((resolve, reject) => {
      pending.set(req, { resolve: resolve as (v: unknown) => void });
      call<null>(send(req)).catch((e) => {
        pending.delete(req);
        reject(e);
      });
    });
    return withWait(
      p,
      limitMs,
      () => {
        pending.delete(req); // あとから届いた答えは捨てる
        return late();
      },
      timers
    );
  };
  const readAll = async (tag: string, size: number): Promise<Uint8Array> => {
    const out = new Uint8Array(size);
    for (let offset = 0; offset < size; offset += IO_PIECE) {
      const len = Math.min(IO_PIECE, size - offset);
      const b = asBytes(await step<ArrayBuffer>(invoke("mobile_in_read", { args: { tag, offset, len } })));
      if (b.length !== len) throw new IoRefusal("io");
      out.set(b, offset);
    }
    return out;
  };
  return {
    cleanup: (startup) => step<Cleaned>(invoke("mobile_io_cleanup", { args: { startup } })),
    beginOut: async (ext, name) => {
      const tag = await step<string>(invoke("mobile_out_begin", { args: { ext } }));
      return {
        tag,
        write: async (position: number, bytes: Uint8Array) => {
          for (let off = 0; off < bytes.length; off += IO_PIECE) {
            const part = bytes.subarray(off, Math.min(bytes.length, off + IO_PIECE));
            if (platform === "android") await step<null>(invoke("mobile_out_write", { args: { tag, position: position + off, data: toBase64(part) } }));
            else await step<null>(invoke("mobile_out_write_raw", packRawBody({ tag, position: position + off }, [part])));
          }
        },
        finish: () => step<number>(invoke("mobile_out_finish", { args: { tag, name } })),
        abort: async () => void (await step<null>(invoke("mobile_out_abort", { args: { tag } }))),
      };
    },
    outWork: (album, name) => heavy<string>(invoke("mobile_out_work", { args: { album, name } })),
    share: (tag, anchor) =>
      platform === "ios" && anchor
        ? native<"shared" | "cancelled" | "failed">((req) => invoke("mobile_out_share_at", { args: { tag, req, x: Math.max(0, anchor.x), y: Math.max(0, anchor.y), w: Math.max(0, anchor.w), h: Math.max(0, anchor.h) } }))
        : native<"shared" | "cancelled" | "failed">((req) => invoke("mobile_out_share", { args: { tag, req } })),
    saveAs: (tag) => native<"saved" | "cancelled" | "failed">((req) => invoke("mobile_out_save", { args: { tag, req } })),
    pick: (kind, multiple) => native<InItem[]>((req) => invoke("mobile_in_pick", { args: { kind, multiple, req } })),
    // ★受け取ったものを引き取る命令には上限を置かない（独立レビューの記録 3）: Rust は呼ばれた時点で受け取りの印を使い切るので、
    //  ここで待ちを打ち切ると、受け取った物が選ぶ箱に出ないまま一時の場所に残る（24 時間で片付く）。待ち続ける方が失わない
    received: () => call<InItem[]>(invoke("mobile_in_received", { args: { screen } })),
    requeue: async (tag) => void (await step<null>(invoke("mobile_in_requeue", { args: { tag } }))),
    sniff: (tag) => step<Sniffed>(invoke("mobile_in_sniff", { args: { tag } })),
    importTo: (tag, album, fallback) => heavy<ImportOutcome>(invoke("mobile_in_import", { args: { tag, album, fallback } })),
    readAll,
    discard: async (tag) => void (await step<null>(invoke("mobile_in_discard", { args: { tag } }))),
    exportAllBegin: (name) => step<string>(invoke("mobile_export_all_begin", { args: { name } })),
    exportAllStatus: (job) => step<ExportAllStatus>(invoke("mobile_export_all_status", { args: { job } })),
    exportAllCancel: async (job) => void (await step<null>(invoke("mobile_export_all_cancel", { args: { job } }))),
    libraryNotes: () => step<LibraryNote[]>(invoke("mobile_library_notes")),
    aacAvailable: async (sampleRate, channels) => (platform === "ios" ? (await step<boolean>(invoke("mobile_aac_available", { args: { sampleRate, channels } }))) === true : false),
    aacEncode: async (pcm, sampleRate, channels) => {
      if (platform !== "ios") return null;
      // PCM は一時の場所へ 4MiB 以下の塊で（生のボディ）。ネイティブが読んで符号にし、塊の並びを一時の場所に置く
      const tag = await step<string>(invoke("mobile_out_begin", { args: { ext: "pcm" } }));
      const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      try {
        for (let off = 0; off < bytes.length; off += IO_PIECE) {
          const part = bytes.subarray(off, Math.min(bytes.length, off + IO_PIECE));
          await step<null>(invoke("mobile_out_write_raw", packRawBody({ tag, position: off }, [part])));
        }
      } catch (e) {
        await step<null>(invoke("mobile_out_abort", { args: { tag } })).catch(() => undefined);
        throw e;
      }
      // ★V236 (A-179 の④): 音の符号化は利用者が操作しない待ち＝上限つき
      const r = await native<{ tag: string; size: number; packets: number; priming: number; asc: string } | string>((req) => invoke("mobile_aac_encode", { args: { tag, sampleRate, channels, req } }), wait.heavy);
      if (typeof r === "string" || !r || typeof r.tag !== "string") return null;
      try {
        const packets = splitLengthPrefixed(await readAll(r.tag, r.size));
        if (!packets || packets.length !== r.packets) return null;
        return { asc: unhex(r.asc), packets, priming: r.priming };
      } finally {
        await step<null>(invoke("mobile_in_discard", { args: { tag: r.tag } })).catch(() => undefined);
      }
    },
  };
}

/** 全部書き出すの zip の名前（「メモアニマ_全作品_2026-11-17」の形。前半は画面の辞書の字・日付は端末の日付） */
export function exportAllName(prefix: string, now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${prefix}_${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
