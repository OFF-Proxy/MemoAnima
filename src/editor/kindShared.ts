/**
 * ★V244b (A-226・REQ_pc_next §9-1): トーンとペンの種類の一覧を「右の列の横に並べる」「別ウィンドウに切り離す」ための、
 * 描く画面（editor.ts）と別ウィンドウの頁（src/kindpanel/main.ts）が分け合う決まり。画面の大きな部品は持たない。
 *
 * - 別ウィンドウはメモアニマの窓（"main"）が持つ状態の写しを受け取って描くだけ（作品と設定に触る手続きは全部 main が呼ぶ）
 * - やりとりは Tauri のイベント: main → 別ウィンドウ＝KP_STATE（KindSnap）・別ウィンドウ → main＝KP_ACT（KindAct）・
 *   Rust → main＝KP_GEOM（動かした・大きさを変えた）と KP_CLOSED（閉じた）
 * - 別ウィンドウの頁はこのファイルのほかに描く画面の部品を読まない（字も柄もアイコンも写しで受け取る）。頁の束を小さく保ち、
 *   メモアニマの窓の束の分け方を大きく変えないため。だからここもほかのファイルを読まない
 */

export type KindMode = "brush" | "fill" | "eraser" | "pen" | "none";
export type KindForm = "dock" | "window";
/** 別ウィンドウの場所と大きさ（物理の画素・外の枠の左上と、中の大きさ） */
export interface KindWinGeom {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 別ウィンドウの名前（Rust の kindwin.rs の LABEL・capabilities/kindpanel.json と同じ字） */
export const KIND_WIN_LABEL = "kindpanel";
export const KP_STATE = "kp:state";
export const KP_ACT = "kp:act";
export const KP_GEOM = "kp:geom";
export const KP_CLOSED = "kp:closed";

/** 並べた列: 40px の四角が 1 行に 6 つ（間 4）＋左右の余白 10×2＋枠 2×2＋スクロールバーの溝 14（§9-3）＝298。列の右の間 10 を足したのが列の幅 */
export const KIND_DOCK_W = 298;
export const KIND_DOCK_GAP = 10;
export const KIND_DOCK_TRACK = KIND_DOCK_W + KIND_DOCK_GAP;
/** 並べたあとの絵の場所の幅がこれより狭くなるなら、並べずに別ウィンドウで開く（§9-1 の 3） */
export const KIND_DOCK_MIN_STAGE = 340;
/** 見本の大きさ（CSS の px）: 並べた列と別ウィンドウ＝18×18 ドット（2 倍）・マイ柄＝32×32 ドット（2 倍）。editor.ts の同じ名前の値と同じ（v244b_smoke [S] が見る） */
export const TONE_CHIP_PANEL_CSS = 36;
export const CUSTOM_CHIP_CSS = 64;
export const CUSTOM_CHIP_CHECKER = 4;
/** 別ウィンドウへ送るトーンの柄の大きさ（ドット）。見本は 36px なので、どの密度でも描くドットは 26 以下（k＝max(1, round(2×密度))）＝ここに収まる */
export const KIND_TONE_SAMPLE = 32;

/** main → 別ウィンドウ: 今の一覧の写し（字は main が今の言語で引いて渡す＝別ウィンドウは辞書を持たない） */
export interface KindSnap {
  v: 1;
  title: string;
  theme: "light" | "dark";
  lang: string;
  mode: KindMode;
  texts: {
    dock: string;
    dockTitle: string;
    close: string;
    noneMsg: string;
    dither: string;
    ditherTitle: string;
    eraserHint: string;
    customHead: string;
    customEmpty: string;
    customColor: string;
  };
  /** 選んでいる物の名前（下の行・乗せていないとき） */
  selectedName: string;
  /** ブラシ・塗り・消しゴム: TONE_TILES の順。bits＝絵の左上から KIND_TONE_SAMPLE×KIND_TONE_SAMPLE ドットの柄（"1"＝塗る・raster.ts の toneAt で作る） */
  tones?: { id: string; name: string; on: boolean; bits: string }[];
  /** ペン: 種類の名前のボタン */
  pens?: { key: string; name: string; on: boolean }[];
  /** 「コマでずらす」の行（トーンの一覧の先頭・ペンはマイ柄の節の中）。null＝出さない */
  dither: boolean | null;
  /** マイ柄の節 */
  customs: { id: number; key: string; title: string; w: number; h: number; colors: string[]; on: boolean }[];
  /** 「登録した色で塗る」の行。null＝出さない（かすり消し・マイ柄が無い） */
  customColor: boolean | null;
  /** アイコン（src/icons の SVG の字・main が作る） */
  icons: { close: string; dither: string; palette: string };
}

/** 別ウィンドウ → main */
export type KindAct =
  | { a: "ready" }
  | { a: "tone"; id: string }
  | { a: "pen"; key: string }
  | { a: "custom"; key: string }
  | { a: "dither" }
  | { a: "customColor" }
  | { a: "customDelete"; id: number }
  | { a: "dock" }
  | { a: "close" }
  | { a: "key"; type: "keydown" | "keyup"; key: string; code: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean; repeat: boolean };

const str = (v: unknown, max = 64): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const bool = (v: unknown): boolean => v === true;

/** 別ウィンドウから来た知らせを確かめる（形の違うものは捨てる＝null） */
export function sanitizeKindAct(v: unknown): KindAct | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  switch (o.a) {
    case "ready":
    case "dither":
    case "customColor":
    case "dock":
    case "close":
      return { a: o.a };
    case "tone":
      return str(o.id) ? { a: "tone", id: o.id } : null;
    case "pen":
    case "custom":
      return str(o.key) ? { a: o.a, key: o.key } : null;
    case "customDelete":
      return typeof o.id === "number" && Number.isInteger(o.id) ? { a: "customDelete", id: o.id } : null;
    case "key":
      if ((o.type !== "keydown" && o.type !== "keyup") || typeof o.key !== "string" || o.key.length > 32 || typeof o.code !== "string" || o.code.length > 32) return null;
      return { a: "key", type: o.type, key: o.key, code: o.code, ctrlKey: bool(o.ctrlKey), shiftKey: bool(o.shiftKey), altKey: bool(o.altKey), metaKey: bool(o.metaKey), repeat: bool(o.repeat) };
    default:
      return null;
  }
}

/** 覚えた場所と大きさ（設定・Rust の知らせ）。有限の整数で、大きさは 1〜20000 のものだけ（壊れた値は null＝既定の場所） */
export function sanitizeKindWin(v: unknown): KindWinGeom | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const int = (n: unknown, lo: number, hi: number): n is number => typeof n === "number" && Number.isInteger(n) && n >= lo && n <= hi;
  if (!int(o.x, -100000, 100000) || !int(o.y, -100000, 100000) || !int(o.w, 1, 20000) || !int(o.h, 1, 20000)) return null;
  return { x: o.x, y: o.y, w: o.w, h: o.h };
}

/** 設定 `kindPanel` を読む。V244 の形（{ open, x, y }）は、開いていたら並べる（浮いた場所 x・y は捨てる） */
export function readKindPanelSetting(v: unknown): { form: KindForm | null; last: KindForm; win: KindWinGeom | null } {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const form = (x: unknown): KindForm | null => (x === "dock" || x === "window" ? x : null);
  const now = "mode" in o ? form(o.mode) : o.open === true ? "dock" : null;
  return { form: now, last: form(o.last) ?? now ?? "dock", win: sanitizeKindWin(o.win) };
}

/**
 * ★V244 (§7-1 の 8): トーンの見本を、**1 ドット＝画面の物理の画素 k 個**（いつも同じ整数）で描く。
 * 前は小さい canvas を CSS で 2 倍に伸ばしていたので、Windows の表示の拡大が 125%・175% だと 1 ドットが 2.5 個・3.5 個ぶんになり、
 * 2 個と 3 個に分かれて市松や整列ドットの並びが崩れて見えた（作者・2026-12-12）。
 * - k＝max(1, round(2×密度))・canvas の中は物理の画素・CSS の大きさ＝物理の画素 ÷ 密度（等倍に貼る＝伸ばさない）
 * - 入るだけのドットを描く（右と下の端のドットは途中で切れてよい）。柄は呼ぶ側が絵の左上（0,0）から数えて返す
 * ★V244b: editor.ts から移した（別ウィンドウの頁も同じ描き方をする）。中身は 1 字も変えていない
 */
export function paintDotPreview(cv: HTMLCanvasElement, cssPx: number, colorAt: (x: number, y: number) => string): void {
  const dpr = dprNow();
  const k = Math.max(1, Math.round(2 * dpr));
  const px = Math.max(1, Math.floor(cssPx * dpr));
  cv.width = px;
  cv.height = px;
  cv.style.width = cv.style.height = `${px / dpr}px`;
  const ctx = cv.getContext("2d");
  if (!ctx) return;
  for (let y = 0; y * k < px; y++)
    for (let x = 0; x * k < px; x++) {
      ctx.fillStyle = colorAt(x, y);
      ctx.fillRect(x * k, y * k, k, k);
    }
}

/** 画面の密度（scaledView.ts の currentDpr と同じ字・このファイルはほかを読まないので写した。v244b_smoke [S] が同じ字かを見る） */
function dprNow(): number {
  const d = typeof window !== "undefined" ? window.devicePixelRatio : 1;
  return d > 0 && Number.isFinite(d) ? d : 1;
}

/** 送ったトーンの柄の (x, y) のドット（範囲の外は繰り返す＝36px の見本では届かない） */
export function toneBitAt(bits: string, x: number, y: number): boolean {
  const n = KIND_TONE_SAMPLE;
  return bits.charCodeAt((y % n) * n + (x % n)) === 49;
}

/** マイ柄の見本の色（透明は市松）。右の列・並べた列・別ウィンドウで同じ */
export function customChipColor(c: { w: number; h: number; colors: string[] }, x: number, y: number): string {
  return c.colors[(y % c.h) * c.w + (x % c.w)] || ((((x / CUSTOM_CHIP_CHECKER) | 0) + ((y / CUSTOM_CHIP_CHECKER) | 0)) & 1 ? "#ddd" : "#fff");
}
