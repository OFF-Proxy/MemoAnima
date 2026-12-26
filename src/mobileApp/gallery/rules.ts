// V245 (M-5・部A/F): アプリの中のギャラリーの「決まり」（画面もネイティブも持たない純関数）。
// ★語と数は約束の写し（src/gallery/contract.json）から読む。字で 2 か所に書かない（v245_smoke [A]）。
// ★ネイティブ（MAGallery.m）にも同じ決まりがある（道の分け方・work_id・HTTP→語）。両方を v245_smoke の同じ表で突き合わせる。
import contract from "../../gallery/contract.json";

export const GALLERY_ORIGIN: string = contract.origin;
export const BRIDGE = contract.bridge;
export const GESTURE_MS: number = BRIDGE.gesture_ms;
export const PART_BYTES: number = BRIDGE.part_bytes;
export const HANDOVER_KEEP_S: number = BRIDGE.handover_keep_seconds;
export const BRIDGE_ERRORS: readonly string[] = BRIDGE.errors;
export const BLOCKED_ORIGINS: readonly string[] = BRIDGE.blocked_origins;
export const WORK_ID_RE = new RegExp(BRIDGE.ops.receive.args.work_id);
export const STATUS_TO_ERROR: Readonly<Record<string, string>> = BRIDGE.ops.receive.status_to_error;

/** 受け取ったアルバム（固定の名前・フォルダ名なので 7 言語に替えない＝要件 §5-1 の 3） */
export const GALLERY_ALBUM = "ギャラリーから";

export function isWorkId(s: unknown): s is string {
  return typeof s === "string" && WORK_ID_RE.test(s);
}

/** ★V245d (M6): ローカルの作品の番号（PV6 の meta.workId＝36 字の UUID・小文字。Rust の find.rs is_work_id と同じ形）。ギャラリーの番号（isWorkId＝26 字の ULID）とは別物 */
const LOCAL_WORK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function isLocalWorkId(s: unknown): s is string {
  return typeof s === "string" && LOCAL_WORK_ID_RE.test(s);
}

/** /dl/:id の答えの HTTP の数 → 橋の語（約束の status_to_error）。成功は null・ほかは failed */
export function dlStatusToError(status: number): string | null {
  if (status >= 200 && status < 300) return null;
  return STATUS_TO_ERROR[String(status)] ?? "failed";
}

/** 渡す塊の数（大きさ 0 でも 1 塊） */
export function handoverParts(size: number): number {
  return Math.max(1, Math.ceil(size / PART_BYTES));
}
/** part 番目の [始め, 終わり) */
export function handoverSlice(size: number, part: number): [number, number] | null {
  const n = handoverParts(size);
  if (!Number.isInteger(part) || part < 0 || part >= n) return null;
  return [part * PART_BYTES, Math.min(size, (part + 1) * PART_BYTES)];
}

export type NavRoute = "allow" | "login" | "logout" | "external" | "block";
export interface NavDecision {
  route: NavRoute;
  /** login のとき: 入る札のあとに戻る道（/ で始まらなければ /） */
  returnTo?: string;
}

/** 道の分け方（いちばん外のページの移動の決まり＝部B-3）。url は絶対 URL */
export function routeFor(urlStr: string): NavDecision {
  let u: URL;
  try {
    u = new URL(urlStr);
  } catch {
    return { route: "block" };
  }
  if (u.protocol === "about:" || urlStr === "about:blank") return { route: "allow" };
  if (BLOCKED_ORIGINS.includes(u.origin)) return { route: "block" };
  if (u.origin !== GALLERY_ORIGIN) {
    return { route: u.protocol === "https:" ? "external" : "block" };
  }
  const p = u.pathname;
  if (p === "/auth/logout") return { route: "logout" };
  if (p === "/login") {
    const r = u.searchParams.get("return_to");
    return { route: "login", returnTo: safeReturn(r) };
  }
  if (/^\/auth\/(google|x|discord|apple)$/.test(p)) return { route: "login", returnTo: "/" };
  return { route: "allow" };
}

/** return_to は / で始まる道だけ（// とバックスラッシュは断る） */
export function safeReturn(r: string | null | undefined): string {
  if (!r || r[0] !== "/" || r.startsWith("//") || r.includes("\\") || /[\r\n]/.test(r)) return "/";
  return r;
}

/** 道が /post のページか（/post と /post/… と /post?…。/postcard は違う） */
export function isPostPath(pathname: string): boolean {
  return pathname === "/post" || pathname.startsWith("/post/");
}

/** 投稿画面を開く道 */
export function postPath(parent: string | null): string {
  return parent && isWorkId(parent) ? `/post?app=1&parent=${parent}` : "/post?app=1";
}

/** 投稿が済んだか（投稿画面から作品のページ /w/<番号> へ移った） */
export function isWorkPagePath(pathname: string): boolean {
  return /^\/w\/[^/]+\/?$/.test(pathname);
}

/** 四角（枠の下・安全域の内）。すべて CSS の px */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export function galleryRect(view: { w: number; h: number }, top: number, insets: { l: number; r: number; b: number }, left = 0): Rect {
  const x = Math.max(0, left) + insets.l;
  const y = Math.max(0, top);
  return { x, y, w: Math.max(0, view.w - x - insets.r), h: Math.max(0, view.h - y - insets.b) };
}

// ─── 続きの控え（要件 §5-3）───────────────────────────────────
export const CONTINUE_MAX = 200;
export const CONTINUE_DAYS = 180;
export interface ContinueEntry {
  work: string;
  at: number;
}

/** 名前の指紋（53 ビットの 2 本・非暗号。作品名を設定に書かないための折りたたみで、秘密ではない） */
export function nameTag(album: string, name: string): string {
  const str = JSON.stringify([album, name]);
  const h = (seed: number) => {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  };
  return `${h(1)}.${h(2)}`;
}
export type ContinueMap = Record<string, ContinueEntry>;

/**
 * ★V245l (部C・要件 §5-3 v0.6): 続きの控えの鍵＝ローカルの作品の番号と、アルバム・作品名の指紋の組（`<番号>.<指紋>`）。
 * 同じ作品を 2 回［続きを描く］で取り込むと 2 つのコピーは同じ番号を持つので、番号だけの鍵では片方の控えがもう片方を上書きしていた。
 * 名前を変えた・移したコピーは指紋が変わるので鍵が合わず、親を付けない（誤った「続き」を付けるより付けない方へ倒す）。名前そのものは書かない。
 */
export function continueKey(localWorkId: unknown, album: string, name: string): string | null {
  return isLocalWorkId(localWorkId) ? `${localWorkId}.${nameTag(album, name)}` : null;
}
const CONTINUE_KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[0-9a-z]{1,12}\.[0-9a-z]{1,12}$/;
export function isContinueKey(s: unknown): s is string {
  return typeof s === "string" && CONTINUE_KEY_RE.test(s);
}

/** 古い物（180 日を過ぎた）と 200 件を超えた分を古い順に外す。形の違う項目は捨てる */
export function pruneContinue(map: unknown, now: number): ContinueMap {
  const out: ContinueMap = {};
  if (!map || typeof map !== "object") return out;
  const limit = now - CONTINUE_DAYS * 86400_000;
  const live = Object.entries(map as Record<string, unknown>)
    .filter(([k, v]) => {
      // ★V245l: 鍵は continueKey の形（作品の番号と名前の指紋の組）だけ。前の形（番号だけ）・形の違う鍵は読まずに捨てる（まだ配っていない）。値の work はギャラリーの番号（isWorkId）。作品名やアルバム名を設定に書かない（要件 §5-3）
      if (!isContinueKey(k)) return false;
      const e = v as Partial<ContinueEntry> | null;
      return !!e && isWorkId(e.work) && typeof e.at === "number" && Number.isFinite(e.at) && e.at >= limit;
    })
    .sort((a, b) => (b[1] as ContinueEntry).at - (a[1] as ContinueEntry).at)
    .slice(0, CONTINUE_MAX);
  for (const [k, v] of live) {
    const e = v as ContinueEntry;
    out[k] = { work: e.work, at: e.at };
  }
  return out;
}

/** ★V246f (部E): `.ppm`（3DS の作品）は投稿に渡さない（ギャラリーの投稿画面は読まない）。名前の終わりで見る・大文字も */
export function isPpmName(name: string): boolean {
  return /\.ppm$/i.test(name);
}
