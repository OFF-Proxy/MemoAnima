// V225 (M-2c・指示書 ■3 の L-1): **画面の大きさを読む 1 か所**（描く画面・ライブラリ・設定が同じ口を使う）。
//
// ★`window.innerWidth`・`innerHeight` を直に読むのはここだけ（scripts/v225_smoke.ts [L] が src/mobileApp の全部を数える。
//  V222 までは描く画面の mbScreen の 1 か所だった＝v222 [C] は V225 の写しを外した字で見る）。
// ★確かめ画面の印のビルドだけ、差し替えた大きさを返す（区分の切り替え・案内・端末の表を、シミュレーターを替えずに見る口）。
let override: { w: number; h: number } | null = null;
let safeOverride: SafeInsets | null = null;
let cameraOverride: "left" | "right" | null | undefined;

/** ★V241 (M-3・REQ_mobile_m3_phone.md §3・§6): 安全域（CSS の px）。読むのもここだけ */
export interface SafeInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** 確かめ画面の印のビルドだけが呼ぶ（null で戻す）。★V241: 安全域も差し替えられる（差し替えた大きさでは、渡さなければ 0） */
export function setScreenOverride(size: { w: number; h: number } | null, safe: SafeInsets | null = null, camera?: "left" | "right" | null): void {
  override = size;
  safeOverride = size ? (safe ?? { top: 0, bottom: 0, left: 0, right: 0 }) : null;
  cameraOverride = size ? camera : undefined;
}
export function screenOverride(): { w: number; h: number } | null {
  return override ? { ...override } : null;
}

/** いまの画面（ウィンドウ）の大きさ（CSS の px） */
export function screenSize(): { w: number; h: number } {
  if (override) return { ...override };
  return { w: window.innerWidth, h: window.innerHeight };
}

/** 差し替えていない本物の幅（確かめ画面の数え＝横スクロールの有無を見るときだけ） */
export function realScreenWidth(): number {
  return window.innerWidth;
}

let safeProbe: HTMLElement | null = null;
/** ★V241: いまの安全域（`env(safe-area-inset-*)` を、見えない要素の余白にして読む）。iPad は今の置き方のまま使わない（狭の置き方だけが読む） */
export function safeInsets(): SafeInsets {
  if (safeOverride) return { ...safeOverride };
  if (typeof document === "undefined" || !document.body) return { top: 0, bottom: 0, left: 0, right: 0 };
  if (!safeProbe || !safeProbe.isConnected) {
    safeProbe = document.createElement("div");
    safeProbe.setAttribute("aria-hidden", "true");
    safeProbe.style.cssText =
      "position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)";
    document.body.append(safeProbe);
  }
  const cs = getComputedStyle(safeProbe);
  const n = (v: string) => Math.max(0, Math.round((parseFloat(v) || 0) * 100) / 100);
  return { top: n(cs.paddingTop), right: n(cs.paddingRight), bottom: n(cs.paddingBottom), left: n(cs.paddingLeft) };
}

/**
 * ★V241d (REQ_mobile_m3_phone.md §5-3・D-M3-12): カメラ（切り欠き）のある側を、安全域と向きから決める**決まり**（画面を持たない）。
 *  - 左右の片方だけに安全域がある（Android は切り欠きの側だけが返る）→ その側
 *  - 両方にある（横にした iPhone は左右に同じ値を返す）→ 端末の向き。angle＝90（端末の上が左へ倒れた）なら左・270（−90）なら右
 *  - どちらにも無い・縦 → null
 */
export function cameraSideOf(safe: SafeInsets, angle: number | null): "left" | "right" | null {
  const l = safe.left > 0;
  const r = safe.right > 0;
  if (!l && !r) return null;
  if (l !== r) return l ? "left" : "right";
  if (angle === null || !Number.isFinite(angle)) return null;
  const a = ((angle % 360) + 360) % 360;
  if (a === 90) return "left";
  if (a === 270) return "right";
  return null;
}

/** ★V241d: いまのカメラの側。端末の向き（`window.orientation`／`screen.orientation`）を読むのはここだけ */
export function cameraSide(): "left" | "right" | null {
  if (cameraOverride !== undefined) return cameraOverride;
  if (typeof window === "undefined") return null;
  const legacy = (window as unknown as { orientation?: number }).orientation;
  const angle = typeof legacy === "number" ? legacy : typeof screen !== "undefined" && screen.orientation ? screen.orientation.angle : null;
  return cameraSideOf(safeInsets(), angle);
}
