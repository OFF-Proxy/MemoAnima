// V241d (M-3・要件 docs/REQ_mobile_m3_phone.md v0.6 §4-1・D-M3-17): スマホのツールの並び（8 つ）と、はじいて選ぶ扇の**決まり**。
//
// ★画面を持たない（DOM を読まない）。scripts/v241d_smoke.ts [T] が同じ関数を通す。
// ★並び（左から）: ペン▾・消しゴム▾・塗り・図形▾・文字・範囲選択▾・スポイト・移動。★V241k: 消しゴム▾＝消しゴム・このコマの絵を消す（手続き）
//  まとめ方: ペン▾＝ペン・ブラシ／図形▾＝直線・四角・丸・四角（塗り）・丸（塗り）／範囲選択▾＝範囲選択・変形・歪み。
//  ボタンの絵は、そのまとまりで最後に使ったもの。
// ★タップ＝そのまとまりで最後に使ったものに持ち替える。選んでいるツールをもう一度タップ＝そのツールの設定（スポイトは何もしない）。
//  押したまま上へ 8 以上か長押しで扇。離した所の種類に決まる。元のボタンの上か、どの種類でもない所で離すと何も変えない。
import type { Tool } from "../../editor/core/editorCore";
import type { MobileIconId } from "../../mobile/icons";

export type PhShapeKind = "line" | "rect" | "ellipse";

/** まとまりの中の 1 つ（ツールと、図形なら種類と塗り） */
export interface PhMember {
  id: string;
  tool: Tool;
  icon: MobileIconId;
  /** 名前のキー。pc＝PC の辞書（t）・mb＝モバイルの辞書（mt） */
  label: { pc: string } | { mb: string };
  shape?: { kind: PhShapeKind; fill: boolean };
  /** ★V241k (D-M3-44・A-211): ツールでなく、すぐ動かす手続き（扇の［このコマの絵を消す］）。「いまのツール」「最後に使ったもの」にはならない */
  action?: "clearFrame";
}

export interface PhGroup {
  key: "pen" | "eraser" | "fill" | "shape" | "text" | "select" | "eyedrop" | "move";
  members: readonly PhMember[];
  /** まとまりの読み上げ（▾ のあるものだけ。モバイルの辞書） */
  aria?: string;
}

const one = (tool: Tool, icon: MobileIconId, pc: string): PhMember => ({ id: tool, tool, icon, label: { pc } });

export const PH_GROUPS: readonly PhGroup[] = [
  { key: "pen", aria: "mb.ph.group.pen.title", members: [one("pen", "pen", "ed.tool.pen.label"), one("brush", "brush", "ed.tool.brush.label")] },
  // ★V241k (D-M3-44・A-211): 消しゴムを押したまま上へはじくと［消しゴム］と［このコマの絵を消す］（「その他」と同じ手続き・ツールは消しゴムのまま）
  {
    key: "eraser",
    aria: "mb.ph.group.eraser.title",
    members: [one("eraser", "eraser", "ed.tool.eraser.label"), { id: "eraser-clear", tool: "eraser", icon: "clear", label: { mb: "mb.more.clearFrame.btn" }, action: "clearFrame" }],
  },
  { key: "fill", members: [one("fill", "fill", "ed.tool.fill.label")] },
  {
    key: "shape",
    aria: "mb.ph.group.shape.title",
    members: [
      { id: "shape-line", tool: "shape", icon: "shape-line", label: { pc: "ed.shape.line.btn" }, shape: { kind: "line", fill: false } },
      { id: "shape-rect", tool: "shape", icon: "shape-rect", label: { pc: "ed.shape.rect.btn" }, shape: { kind: "rect", fill: false } },
      { id: "shape-ellipse", tool: "shape", icon: "shape-ellipse", label: { pc: "ed.shape.ellipse.btn" }, shape: { kind: "ellipse", fill: false } },
      { id: "shape-rect-fill", tool: "shape", icon: "shape-rect-fill", label: { mb: "mb.ph.shape.rectFill.label" }, shape: { kind: "rect", fill: true } },
      { id: "shape-ellipse-fill", tool: "shape", icon: "shape-ellipse-fill", label: { mb: "mb.ph.shape.ellipseFill.label" }, shape: { kind: "ellipse", fill: true } },
    ],
  },
  { key: "text", members: [one("text", "text", "ed.tool.text.label")] },
  { key: "select", aria: "mb.ph.group.select.title", members: [one("select", "select", "ed.tool.select.label"), one("transform", "transform", "ed.tool.transform.label"), one("warp", "warp", "ed.tool.warp.label")] },
  { key: "eyedrop", members: [one("eyedrop", "eyedrop", "ed.tool.eyedrop.label")] },
  { key: "move", members: [one("move", "move", "ed.tool.move.label")] },
];

/** いまのツール（と図形の種類・塗り）が、どのまとまりのどれか。並びに無いツール（手のひら）は null */
export function phCurrent(tool: Tool, shapeKind: string, shapeFill: boolean): { group: number; member: number } | null {
  for (let g = 0; g < PH_GROUPS.length; g++) {
    const ms = PH_GROUPS[g].members;
    for (let m = 0; m < ms.length; m++) {
      const x = ms[m];
      if (x.tool !== tool || x.action) continue; // ★V241k: 手続きの種類は「いまのツール」にならない
      if (!x.shape) return { group: g, member: m };
      // 直線は塗りが無い（塗りのスイッチがオンでも直線は直線）
      if (x.shape.kind === shapeKind && (shapeKind === "line" || x.shape.fill === shapeFill)) return { group: g, member: m };
    }
  }
  return null;
}

/** まとまりごとの「最後に使ったもの」（初めは先頭）。いまのツールで書き直す */
export function phRemember(last: readonly number[], cur: { group: number; member: number } | null): number[] {
  const out = PH_GROUPS.map((_, g) => last[g] ?? 0);
  if (cur) out[cur.group] = cur.member;
  return out;
}

/** ★タップ: 選んでいるまとまりなら設定（スポイトは何もしない）・ほかなら最後に使ったものに持ち替える */
export type PhTap = { kind: "switch"; member: PhMember } | { kind: "settings" } | { kind: "none" };
export function phTap(group: number, last: readonly number[], cur: { group: number; member: number } | null): PhTap {
  const g = PH_GROUPS[group];
  if (!g) return { kind: "none" };
  if (cur && cur.group === group) return g.key === "eyedrop" ? { kind: "none" } : { kind: "settings" };
  return { kind: "switch", member: g.members[last[group] ?? 0] ?? g.members[0] };
}

// ---------------- 扇（§4-1） ----------------

/** 扇の半径・丸の大きさ・指が丸に当たったとする半径・押したまま上へ動かして開く距離 */
export const FAN = { radius: 84, item: 44, hit: 30, flickUp: 8, edge: 8 } as const;

/** 扇の角度（度・右が 0・上が 90）。5 つ＝160・125・90・55・20／3 つ＝125・90・55／2 つ＝115・65 */
export function fanAngles(n: number): number[] {
  if (n === 5) return [160, 125, 90, 55, 20];
  if (n === 3) return [125, 90, 55];
  if (n === 2) return [115, 65];
  if (n <= 1) return [90];
  // ほかの数（今は無い）: 160〜20 に等しく
  return Array.from({ length: n }, (_, i) => 160 - (140 * i) / (n - 1));
}

/**
 * ★扇の丸の真ん中（画面の座標）。ボタンの真ん中から半径 84。画面の左右にはみ出すときは、はみ出さない所まで角度をずらす（半径は変えない）。
 *  角度はボタンより下へは回さない。それでも入らない端のボタンでは、扇ごと横へずらす
 */
export function fanPlace(cx: number, cy: number, n: number, screenW: number): { x: number; y: number; deg: number }[] {
  const base = fanAngles(n);
  const lo = FAN.edge + FAN.item / 2;
  const hi = screenW - FAN.edge - FAN.item / 2;
  const at = (shift: number) => base.map((d) => ({ deg: d + shift, x: cx + FAN.radius * Math.cos(((d + shift) * Math.PI) / 180), y: cy - FAN.radius * Math.sin(((d + shift) * Math.PI) / 180) }));
  const over = (pts: { x: number }[]): number => {
    const minX = Math.min(...pts.map((p) => p.x));
    const maxX = Math.max(...pts.map((p) => p.x));
    return maxX > hi ? maxX - hi : minX < lo ? minX - lo : 0;
  };
  let best = at(0);
  let o = over(best);
  if (o === 0) return best;
  // 右へはみ出す（o > 0）なら角度を増やして左へ回す・左へはみ出すなら減らす。1° ずつ、入るまで。
  // ただし、どの種類もボタンより下へは回さない（角度は 0°〜180° の内＝低では下が画面の外・狭では指の下になる）
  const dir = o > 0 ? 1 : -1;
  const room = dir > 0 ? 180 - Math.max(...base) : Math.min(...base);
  for (let s = 1; s <= room; s++) {
    const pts = at(dir * s);
    const oo = over(pts);
    if (oo === 0) return pts;
    if (Math.sign(oo) !== Math.sign(o)) return best;
    best = pts;
    o = oo;
  }
  // 角度だけでは入らない（ボタンが画面の端にある）: 残りは、扇ごと横へずらす（半径と角度はそのまま）
  return best.map((p) => ({ ...p, x: p.x - o }));
}

/** ★指の下の種類（丸の真ん中から hit 以内で一番近いもの）。無ければ −1 */
export function fanHit(x: number, y: number, pts: readonly { x: number; y: number }[]): number {
  let best = -1;
  let bd: number = FAN.hit;
  pts.forEach((p, i) => {
    const d = Math.hypot(x - p.x, y - p.y);
    if (d <= bd) {
      bd = d;
      best = i;
    }
  });
  return best;
}
