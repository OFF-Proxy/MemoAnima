// V241d (M-3・要件 docs/REQ_mobile_m3_phone.md v0.6 §3): スマホの置き方（狭・低）の**絵の見え方の決まり**。
//
// ★画面を持たない（DOM を読まない・時計を使わない）。scripts/v241d_smoke.ts [V] が、決めた列と乱数で同じ関数を通す。
// ★広と中（iPad）はこのファイルを通らない（今までどおり view/zoom.ts の viewGeo・settleGeo・clampToEdges・carryViewGeo）。
// ★決まり（§3）:
//  - 倍率は自由（寄せない・補間しない）。範囲は「全体」〜×32 で、触れている間も外へ出ない（§3-2）
//    ★V241k (REQ v0.14・D-M3-38・A-205): 下限は「全体の倍率の半分」（PHONE_ZOOM_MIN_FRAC）。離しても戻らない（寄せない）
//  - ずらせる範囲は「絵の場所の真ん中の点が、いつも絵の上」（端を含む・回した形も同じ・§3-3）。行き過ぎて戻る動きは無い
//  - ★V241f (v0.7 §3-3・D-M3-22): 全体の倍率でも、同じ決まりの中でずらせる（全体の位置に固定しない）。全体と数えるのは倍率と位置の両方が同じときだけ
//  - 絵の場所が変わるとき（隠す／表示・縦と横・大きさ）は phoneCarry の 1 つ（§3-8）
//  - 絵の箱は、幅と高さも物理画素の整数。格子・地図の枠・触った所のドットは、その箱から数える（§3-6）
// ★位置（View の x・y）の約束は view/zoom.ts と同じ: 絵の中身（縁を含めない）の、回した外接の箱の左上。
import { PIC_W, PIC_H, PIC_BORDER, alignToDevice, snapRotation, type Rect, type View } from "./zoom";

/** 上限（1 ドットが 32pt）と、1 こまの間に変わる比の限り（壊れた入力で飛ばない） */
export const PHONE_ZOOM_MAX = 32;
/** ★V241k (D-M3-38): 倍率の下限＝全体の倍率 × この値（全体より小さくして、絵いっぱいの選択範囲の取っ手と回転の輪を画面の内に入れる） */
export const PHONE_ZOOM_MIN_FRAC = 0.5;
export const PHONE_STEP_MIN = 0.25;
export const PHONE_STEP_MAX = 4;
/** 全体の空き（絵の中身から絵の場所の端まで）: ふつうは 6・低でツールを隠しているときは 3 */
export const PHONE_FIT_PAD = 6;
export const PHONE_FIT_PAD_TIGHT = 3;
/** 縁の線の太さ（地図を出す条件の箱に足す） */
export const PHONE_LINE = 2;
/** 格子を出す倍率 */
export const PHONE_GRID_MIN = 8;
/**
 * ★格子を出す倍率（×8 以上）では、絵の箱の長い辺（320 ドットの側）を物理画素の 16 の倍数・短い辺（240 ドットの側）を 12 の倍数にする（§3-6）。
 *  こうすると、ドットの境目は画素の 1/20 の刻みにしか現れない（境目＝番号×16n÷320＝番号×n÷20）。境目が画素の真ん中ちょうどに来るか、
 *  真ん中から 1/20 画素以上離れるかのどちらかになり、「真ん中すれすれ」（WebKit の拡大の計算の誤差で、絵と線が 1 画素食い違う所）が無くなる。
 *  シミュレーターの写しから測って決めた: 箱を物理画素の整数にしただけでは、境目が真ん中から 0.004 画素の所で、絵の 1 行の一部が食い違った。
 *  倍率の刻みは 16÷(320×密度)＝3 倍の画面で約 0.017（×8 で 0.2%）＝目には続いて見える。×8 未満（格子を出さない）は、ただの物理画素の整数
 */
export const PHONE_BOX_STEP = 16;
/**
 * ★絵を左上へ寄せる量（物理画素・33/1280＝約 1/39）。境目が画素の真ん中に来たとき、その画素が次のドットを映すように、絵を少しだけ左上へ寄せる（§3-6）。
 *  - ×8 以上（箱が 16 と 12 の倍数）: 境目は 1/20 の刻みなので、この量はそのほぼ半分＝真ん中ちょうどの境目は次のドット・次の刻みの境目は前のドット、と
 *    誤差に左右されずに決まる（どの境目からも 0.024 画素以上離れる）
 *  - ×8 未満（箱はただの物理画素の整数）: 境目は、画素の真ん中から 1/640 画素（横）・1/480 画素（縦）の刻みに現れる。この量は 1/1280 の奇数倍なので、
 *    どの刻みにもちょうどは重ならない（1/40 にしていたときは、全体の倍率で「寄せた先がちょうど境目」の列と行が 1 本ずつ出て、触った所のドットが
 *    1 画素ずれた＝シミュレーターの写しから測って分かった）。離れは最小で 1/1280 画素＝格子を出さない倍率なので、見える食い違いにはならない
 *  格子の線（firstPixel）と触った所のドット（dotOfPixel）も、同じ量を入れて数える
 */
export const PHONE_HAIR = 33 / 1280;
/** ［全体を見る］で寄る時間（ms） */
export const PHONE_FIT_MS = 180;

/** 絵の場所（画面の座標）と、全体の空き。fitDx＝全体の位置を横へ寄せる分（低でパネルを開いている間＝D-M3-4） */
export interface PhoneArea extends Rect {
  pad: number;
  fitDx?: number;
}

interface Pt {
  x: number;
  y: number;
}

const fin = (n: number): boolean => Number.isFinite(n);
const clampN = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const norm = (deg: number): number => ((deg % 360) + 360) % 360;

/** 0°・90°・180°・270° ちょうどか（ひねっている途中でない） */
export function isQuarter(deg: number): boolean {
  return norm(deg) % 90 === 0;
}
/** 縦と横を入れ替えた大きさで見る角度か（90°・270° に近い） */
export function sideways(deg: number): boolean {
  return Math.abs((norm(deg) % 180) - 90) < 45;
}
/** 回した絵の外接の箱の大きさ（絵の中身） */
export function boundSize(scale: number, deg: number): { w: number; h: number } {
  return sideways(deg) ? { w: PIC_H * scale, h: PIC_W * scale } : { w: PIC_W * scale, h: PIC_H * scale };
}
/** 絵の真ん中（画面の座標） */
export function viewCenter(v: View): Pt {
  const b = boundSize(v.scale, v.rotationDeg);
  return { x: v.x + b.w / 2, y: v.y + b.h / 2 };
}
/** 絵の真ん中・倍率・角度から View を作る */
export function viewFromCenter(c: Pt, scale: number, deg: number): View {
  const b = boundSize(scale, deg);
  return { scale, x: c.x - b.w / 2, y: c.y - b.h / 2, rotationDeg: deg };
}
function areaCenter(a: Rect): Pt {
  return { x: a.x + a.w / 2, y: a.y + a.h / 2 };
}

/** ★全体の倍率（§3-1）: 絵の中身が、絵の場所の内側に空き（pad）をあけて入る一番大きい倍率。回した形は外接の箱で数える */
export function phoneFitScale(area: PhoneArea, deg = 0): number {
  const side = sideways(deg);
  const bw = side ? PIC_H : PIC_W;
  const bh = side ? PIC_W : PIC_H;
  const s = Math.min((area.w - 2 * area.pad) / bw, (area.h - 2 * area.pad) / bh);
  // 絵の場所が無い（案内を出す大きさ）ときも、正の数を返す
  return clampN(fin(s) ? s : 1, 0.05, PHONE_ZOOM_MAX);
}

/** ★全体（開いたときの姿・§3-1）: 絵の場所の真ん中。位置は最後に物理画素へ丸める。fitDx があれば横へ寄せる（絵の半分までしか寄せない＝真ん中の点が絵の上） */
export function phoneFit(area: PhoneArea, deg: number, dpr: number): View {
  const rot = snapRotation(deg);
  const s = phoneFitScale(area, rot);
  const b = boundSize(s, rot);
  const dx = clampN(area.fitDx ?? 0, -b.w / 2, b.w / 2);
  return {
    scale: s,
    x: alignToDevice(area.x + (area.w - b.w) / 2 + dx, dpr),
    y: alignToDevice(area.y + (area.h - b.h) / 2, dpr),
    rotationDeg: rot,
  };
}

/** ★全体を見ているか（倍率と位置が全体と同じ・§3-4・§3-8）。ひねっている途中は全体ではない */
export function phoneIsFit(v: View, area: PhoneArea, dpr: number): boolean {
  if (!isQuarter(v.rotationDeg)) return false;
  const f = phoneFit(area, v.rotationDeg, dpr);
  return Math.abs(v.scale - f.scale) < f.scale * 0.001 && Math.abs(v.x - f.x) < 0.5 && Math.abs(v.y - f.y) < 0.5;
}

/** ★V241k (D-M3-38): 倍率の下限＝全体の倍率の半分。fitDeg＝全体を数える向き */
export function phoneMinScale(area: PhoneArea, fitDeg = 0): number {
  return phoneFitScale(area, fitDeg) * PHONE_ZOOM_MIN_FRAC;
}

/** ★倍率の範囲（§3-2）: 全体の半分〜×32（★V241k）。fitDeg＝下限の全体を数える向き（ひねっている途中は、指を置いたときの向き）。壊れた数は全体 */
export function phoneClampScale(s: number, area: PhoneArea, fitDeg = 0): number {
  const fit = phoneFitScale(area, fitDeg);
  if (!fin(s) || s <= 0) return fit;
  return clampN(s, phoneMinScale(area, fitDeg), PHONE_ZOOM_MAX);
}

/**
 * ★倍率の範囲とずらせる範囲を当てる（§3-2・§3-3）。
 *  - 倍率を全体の半分〜×32 に収める（絵の真ん中はそのまま・★V241k）
 *  - ★V241f: 全体の倍率でも全体の位置に固定しない（D-M3-22）
 *  - 絵の場所の真ん中の点を絵の座標に直して、0〜320・0〜240 に収める（回した形も同じ式）
 *  - 決まりを破っていなければ、受け取った値をそのまま返す（1 画素も動かさない）
 */
export function phoneClamp(v: View, area: PhoneArea, dpr: number, fitDeg = v.rotationDeg): View {
  if (!fin(v.scale) || !fin(v.x) || !fin(v.y) || !fin(v.rotationDeg) || v.scale <= 0) return phoneFit(area, 0, dpr);
  // ★V241k (D-M3-38): 下限は全体の半分（全体より小さいときも、ずらせる範囲は下の §3-3 のまま）
  const s = clampN(v.scale, phoneMinScale(area, fitDeg), PHONE_ZOOM_MAX);
  // ★V241f (REQ v0.7 §3-3・D-M3-22): 全体の倍率でも、全体の位置に固定しない（固定すると、角を見ていて縮めきった 1 こまで絵が真ん中へ飛んだ）。
  //  当てるのは、倍率の範囲と「絵の場所の真ん中の点が絵の上」だけ
  const pc = viewCenter(v);
  const c = areaCenter(area);
  const a = (v.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  // 絵の場所の真ん中 → 絵の座標（絵の真ん中からの、回す前の向きの距離）
  const dx = c.x - pc.x;
  const dy = c.y - pc.y;
  const ux = (dx * cos + dy * sin) / s;
  const uy = (-dx * sin + dy * cos) / s;
  // 端ちょうど（計算の誤差の内）は、絵の上と数える（当て直しても動かない）
  const E = 1e-7;
  const cx = ux < -PIC_W / 2 - E ? -PIC_W / 2 : ux > PIC_W / 2 + E ? PIC_W / 2 : ux;
  const cy = uy < -PIC_H / 2 - E ? -PIC_H / 2 : uy > PIC_H / 2 + E ? PIC_H / 2 : uy;
  if (cx === ux && cy === uy && s === v.scale) return v;
  if (cx === ux && cy === uy) return viewFromCenter(pc, s, v.rotationDeg);
  const npc = { x: c.x - (cx * s * cos - cy * s * sin), y: c.y - (cx * s * sin + cy * s * cos) };
  return viewFromCenter(npc, s, v.rotationDeg);
}

/** 2 本指（とホイール）の 1 こまの動き: 前の真ん中 cFrom が今の真ん中 cTo へ動き、指の間が ratio 倍になり、dDeg だけ回った */
export interface PhoneMove {
  ratio: number;
  cFrom: Pt;
  cTo: Pt;
  dDeg: number;
}

/** ★2 本指の 1 こま（§3-2）: 前の姿から続ける。広げる中心は指の真ん中・指ごと動かせば絵も付いてくる。比は 0.25〜4。毎回 phoneClamp を当てる */
export function phoneStep(prev: View, m: PhoneMove, area: PhoneArea, dpr: number, fitDeg = prev.rotationDeg): View {
  if (![m.cFrom.x, m.cFrom.y, m.cTo.x, m.cTo.y].every(fin)) return prev;
  const ratio = fin(m.ratio) && m.ratio > 0 ? clampN(m.ratio, PHONE_STEP_MIN, PHONE_STEP_MAX) : 1;
  const dDeg = fin(m.dDeg) ? m.dDeg : 0;
  const s = phoneClampScale(prev.scale * ratio, area, fitDeg);
  const k = s / prev.scale;
  const pc = viewCenter(prev);
  const a = (dDeg * Math.PI) / 180;
  const ox = (pc.x - m.cFrom.x) * k;
  const oy = (pc.y - m.cFrom.y) * k;
  const npc = { x: m.cTo.x + ox * Math.cos(a) - oy * Math.sin(a), y: m.cTo.y + ox * Math.sin(a) + oy * Math.cos(a) };
  return phoneClamp(viewFromCenter(npc, s, prev.rotationDeg + dDeg), area, dpr, fitDeg);
}

/**
 * ★指を離した（§3-2・§3-7）。倍率は寄せない。回転だけ 0°・90°・180°・270° に吸い付く（絵の真ん中はそのまま）。
 *  吸い付いたあと: 倍率が回した向きの全体より小さければ、回した向きの全体。全体を見ていて回したとき（startedFit）も、回した向きの全体。
 *  そうでなければ倍率はそのままで、ずらせる範囲を当てる
 */
export function phoneRelease(v: View, area: PhoneArea, dpr: number, startedFit = false, startDeg?: number): View {
  const rot = snapRotation(v.rotationDeg);
  if (startedFit) return phoneFit(area, rot, dpr);
  const w = viewFromCenter(viewCenter(v), v.scale, rot);
  if (!fin(w.scale)) return phoneFit(area, rot, dpr);
  // ★V241f (REQ v0.7 §3-3・§3-7): 吸い付いた向きが、指を置いたときの向きと同じなら、倍率も位置もそのまま（範囲だけ当てる＝全体の倍率でずらした絵も
  //  そのまま）。向きが変わったときだけ、倍率が回した向きの全体より小さければ全体（D-M3-24）
  //  指を置いたときの向きが分からない（startDeg を渡さない）ときは、向きが変わったときと同じに数える
  const turned = startDeg === undefined || !fin(startDeg) || norm(rot) !== norm(snapRotation(startDeg));
  if (turned && w.scale <= phoneFitScale(area, rot) * (1 + 1e-9)) return phoneFit(area, rot, dpr);
  return phoneClamp(w, area, dpr);
}

/** 全体を見ていて回したか（phoneRelease の startedFit を決める）。向きが替わり、倍率がほとんど変わっていない（指でひねると、指の間は
 *  少し開いたり閉じたりする＝±15% までは「回しただけ」と数える。それより広げた・狭めたなら、広げた絵として扱う）。向きが同じなら false */
export const PHONE_TURN_SLACK = 0.15;
export function phoneTurnedOnly(start: View, end: View): boolean {
  if (norm(snapRotation(end.rotationDeg)) === norm(snapRotation(start.rotationDeg))) return false;
  return Math.abs(end.scale / start.scale - 1) <= PHONE_TURN_SLACK;
}

/**
 * ★絵の場所が変わるとき（§3-8 の 2〜4）。kind＝"tools"（ツールを隠す／表示する）・"resize"（縦と横の切り替え・画面の大きさ）。
 *  - 全体を見ていた（前の絵の場所が無いときも）→ 新しい絵の場所の全体
 *  - 広げていた → "tools" は動かさない／"resize" は倍率そのままで、前の真ん中にあった絵の点を新しい真ん中へ
 *  - そのあと範囲を当てる（倍率が新しい下限＝全体の半分より小さければ、絵の場所の真ん中を軸に下限まで上げる・★V241k。全体と同じになれば全体）。
 *    破っていなければ 1 画素も動かさない
 */
export function phoneCarry(prev: PhoneArea | null, next: PhoneArea, v: View, kind: "tools" | "resize", dpr: number): View {
  const rot = snapRotation(v.rotationDeg);
  const cur: View = isQuarter(v.rotationDeg) ? v : viewFromCenter(viewCenter(v), v.scale, rot);
  if (!prev || !fin(cur.scale) || !fin(cur.x) || !fin(cur.y)) return phoneFit(next, rot, dpr);
  // ★V241f (REQ v0.7 §3-8・D-M3-22): 全体と数えるのは phoneIsFit（倍率と位置の両方）だけ。全体の倍率でずらしてある絵は、広げた絵と同じに運ぶ
  if (phoneIsFit(cur, prev, dpr)) return phoneFit(next, rot, dpr);
  let w = cur;
  if (kind === "resize") {
    const a = areaCenter(prev);
    const b = areaCenter(next);
    w = { ...cur, x: cur.x + (b.x - a.x), y: cur.y + (b.y - a.y) };
  }
  // ★V241k (D-M3-38): 上げるのは、新しい絵の場所の下限（全体の半分）より小さいときだけ。全体より小さくしてある絵も、下限の内なら広げた絵と同じに運ぶ
  const minN = phoneMinScale(next, rot);
  if (w.scale < minN) {
    const c = areaCenter(next);
    const pc = viewCenter(w);
    const k = minN / w.scale;
    w = viewFromCenter({ x: c.x + (pc.x - c.x) * k, y: c.y + (pc.y - c.y) * k }, minN, rot);
  }
  const r = phoneClamp(w, next, dpr);
  return phoneIsFit(r, next, dpr) ? phoneFit(next, rot, dpr) : r;
}

/** 2 本指の知らせ（input/router.ts の GestureUpdate と同じ形のうち、使うもの） */
export interface PinchUpdate {
  phase: "start" | "move" | "end" | "revert";
  center: Pt;
  scale: number;
  rotationDeg: number;
}

/** PhonePinch.feed の答え。view＝いまの姿・live＝指が触れている間か・turned＝離したときに回転が吸い付いた（そのときだけ 0.16s で寄る）・
 *  started＝いま始まった（画面は小窓と扇を閉じる）・reverted＝始める前の姿へ戻した */
export interface PinchResult {
  view: View;
  live: boolean;
  turned: boolean;
  started: boolean;
  reverted: boolean;
}

/**
 * ★2 本指（とホイール・キーボードの拡大縮小）の 1 回の操作（§3-2・§3-7）。画面を持たない。画面の側（MobileEditor.mbPhGesture）は
 *  振り分け層の知らせをそのまま渡し、返った姿を当てるだけ。
 *  - 始め（start）: 前の姿を覚える。指を置いたときの向き（倍率の下限の全体を数える向き）と、全体を見ていたかを覚える
 *  - 動き（move）: 1 こま前の知らせとの差で phoneStep（前の姿から続ける）。壊れた数は使わない
 *  - 終わり（end）: 最後の動きを当ててから phoneRelease（倍率は寄せない・回転だけ吸い付く）
 *  - 戻す（revert＝手のひら・3 本目）: 始める前の姿
 *  - 打ち切り（abort＝絵の場所が変わった）: いまの姿のまま。打ち切ったあとに届いた続きは使わない（次の start まで）
 */
export class PhonePinch {
  private last: { scale: number; cx: number; cy: number; rot: number; fitDeg: number; startedFit: boolean } | null = null;
  private base: View | null = null;

  /** 指が触れている間か */
  active(): boolean {
    return this.last !== null;
  }
  /** 打ち切る（いまの姿のまま） */
  abort(): void {
    this.last = null;
    this.base = null;
  }
  /** 打ち切って、始める前の姿をそのまま返す（範囲は当てない＝大きさが変わっている途中。当てるのは、そのあとの持ち越し）。途中でなければ null */
  takeBase(): View | null {
    const b = this.last ? this.base : null;
    this.abort();
    return b;
  }

  feed(v: View, g: PinchUpdate, area: PhoneArea, dpr: number): PinchResult | null {
    if (g.phase === "start") {
      this.base = { ...v };
      this.last = {
        scale: fin(g.scale) && g.scale > 0 ? g.scale : 1,
        cx: fin(g.center.x) ? g.center.x : 0,
        cy: fin(g.center.y) ? g.center.y : 0,
        rot: fin(g.rotationDeg) ? g.rotationDeg : 0,
        fitDeg: v.rotationDeg,
        startedFit: phoneIsFit(v, area, dpr),
      };
      return { view: v, live: true, turned: false, started: true, reverted: false };
    }
    const last = this.last;
    const base = this.base;
    if (g.phase === "revert") {
      this.abort();
      if (!last || !base) return null;
      return { view: phoneClamp(base, area, dpr), live: false, turned: false, started: false, reverted: true };
    }
    if (!last) return null;
    const stepped = phoneStep(v, { ratio: g.scale / last.scale, cFrom: { x: last.cx, y: last.cy }, cTo: g.center, dDeg: g.rotationDeg - last.rot }, area, dpr, last.fitDeg);
    if (fin(g.scale) && g.scale > 0) last.scale = g.scale;
    if (fin(g.center.x) && fin(g.center.y)) {
      last.cx = g.center.x;
      last.cy = g.center.y;
    }
    if (fin(g.rotationDeg)) last.rot = g.rotationDeg;
    if (g.phase === "move") return { view: stepped, live: true, turned: false, started: false, reverted: false };
    this.abort();
    const turned = !isQuarter(stepped.rotationDeg);
    const view = phoneRelease(stepped, area, dpr, last.startedFit && !!base && phoneTurnedOnly(base, stepped), last.fitDeg);
    return { view, live: false, turned, started: false, reverted: false };
  }
}

/** 絵の場所の真ん中に映っている絵の点（絵の真ん中からの、回す前の向きの距離）。phoneClamp と同じ式 */
export function picAtCenter(v: View, area: PhoneArea): Pt {
  const pc = viewCenter(v);
  const c = areaCenter(area);
  const a = (v.rotationDeg * Math.PI) / 180;
  const dx = c.x - pc.x;
  const dy = c.y - pc.y;
  return { x: (dx * Math.cos(a) + dy * Math.sin(a)) / v.scale, y: (-dx * Math.sin(a) + dy * Math.cos(a)) / v.scale };
}
/** picAtCenter の逆: 倍率 s・向き deg で、絵の点 u を絵の場所の真ん中に置いた姿 */
export function viewWithCenterAt(u: Pt, s: number, deg: number, area: PhoneArea): View {
  const c = areaCenter(area);
  const a = (deg * Math.PI) / 180;
  return viewFromCenter({ x: c.x - (u.x * s * Math.cos(a) - u.y * s * Math.sin(a)), y: c.y - (u.x * s * Math.sin(a) + u.y * s * Math.cos(a)) }, s, deg);
}

/** ［全体を見る］の寄り（§3-4）: t＝0〜1。倍率は比で（ease-out）。
 *  ★V241f (REQ v0.7 §3-4): 「絵の場所の真ん中に映っている絵の点」を、いまの点から行き先の点へまっすぐ動かす（絵の真ん中をまっすぐ動かすと、
 *  角を見ていて押したとき途中の姿が §3-3 の外に出て、引き戻されて角が真ん中に止まり、最後の数こまで飛んだ）。
 *  いまの点も行き先の点も絵の上なので、途中も絵の上にある。t が 1 なら行き先そのもの。向きは行き先の向き */
export function phoneTween(from: View, to: View, t: number, area: PhoneArea): View {
  if (!(t < 1)) return to;
  const u = Math.max(0, t);
  const e = 1 - (1 - u) * (1 - u);
  const s = from.scale * Math.pow(to.scale / from.scale, e);
  const a = picAtCenter({ ...from, rotationDeg: to.rotationDeg }, area);
  const b = picAtCenter(to, area);
  return viewWithCenterAt({ x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e }, s, to.rotationDeg, area);
}

/** 倍率の字（小数 1 けた・「×4.5」「×12」） */
export function zoomText(scale: number): string {
  return `×${Math.round(scale * 10) / 10}`;
}

// =====================================================================================
// 絵の箱（物理画素の整数）と、格子・触った所のドット・地図の枠（§3-5・§3-6）
// =====================================================================================

/** 物理画素で数えた絵の箱（絵の中身の外接の箱）。cols・rows＝画面の横と縦に並ぶドットの数（回した形は 240×320） */
export interface DeviceBox {
  x: number;
  y: number;
  w: number;
  h: number;
  cols: number;
  rows: number;
  dpr: number;
  /**
   * ★V242d (A-196): 画素とドットの数え方＝絵が、箱から数えたより左（x）・上（y）へ余分に寄って映る量（物理画素・0 以上 1 未満・画面の軸ごと）。
   *  無い（0）が今までの数え方（iPhone・iPad）。Android は androidLag（mobileEditor.ts が Android のときだけ入れる）
   */
  lag?: { x: number; y: number };
}

/**
 * ★V242d (A-196): Android の WebView の数え方。枠（.mb-pic）の中の canvas は、枠の左上から PIC_BORDER（線の外の透明 2＋線 2＝4 の CSS px）の所にある。
 *  Android の WebView は、この「枠の中の位置」を物理画素の整数へ切り捨てて描く（4×密度の端数ぶん、絵が左上へ寄って映る）。
 *  エミュレーターの写しで、密度 1.875・2・2.5・2.625・2.75・2.8125・2.9375・3.5 の端数 0・0.25・0.5・0.75 がどれもこの量と同じだった（V242d の報告 部A）。
 *  iPhone（WebKit）は寄らない＝使わない
 * ★V246g (A-199): 画面はもう使わない。Android のスマホの枠は余白と線を持たず（android.css）、canvas は枠の左上ちょうどに置くので端数が出ない。
 *  この 2 つの関数と DeviceBox.lag は、前の回の測りを確かめる検査（v242d_smoke）のために残す
 */
export function androidPicLag(dpr: number, inner: number = PIC_BORDER): number {
  const v = inner * dpr;
  const f = v - Math.floor(v + 1e-9);
  return f > 1e-9 && f < 1 - 1e-9 ? f : 0;
}

/**
 * ★V242d (A-196・レビュー): 画面の軸ごとの寄り。枠は rotate(deg) と scaleX(-1) で回るので、切り捨ては枠の中の軸の向きで起きる。
 *  画面の軸に、枠の x か y の軸が「正の向き」で重なるときだけ、その画面の軸に androidPicLag の量が乗る（負の向きでは寄らない）。
 *  密度 2.625 で 0°・90°・180°・270°・左右反転・90°＋左右反転の 6 通りを写して決めた（V242d の報告 部A）。90° 刻みでないときは寄りなし
 */
export function androidLag(dpr: number, deg: number, flip: boolean): { x: number; y: number } {
  const f = androidPicLag(dpr);
  if (!f || !isQuarter(deg)) return { x: 0, y: 0 };
  const r = norm(snapRotation(deg));
  const rad = (r * Math.PI) / 180;
  const c = Math.round(Math.cos(rad));
  const s = Math.round(Math.sin(rad));
  // 枠の x 軸（左右反転なら向きが逆）と y 軸が、画面のどこへ行くか（CSS の rotate＝y が下・時計回り）
  const ex = { x: (flip ? -1 : 1) * c, y: (flip ? -1 : 1) * s };
  const ey = { x: -s, y: c };
  return { x: ex.x === 1 || ey.x === 1 ? f : 0, y: ex.y === 1 || ey.y === 1 ? f : 0 };
}

/** ★絵の箱（§3-6）: 幅と高さも物理画素の整数（1 以上）。×8 以上は、長い辺を 16 の倍数・短い辺を 12 の倍数にして、絵の真ん中に合わせて置く
 *  （PHONE_BOX_STEP の注）。×8 未満は、左上と右下をそれぞれ物理画素へ丸める。ひねっている途中は null */
export function phoneBox(v: View, dpr: number): DeviceBox | null {
  if (!isQuarter(v.rotationDeg)) return null;
  const b = boundSize(v.scale, v.rotationDeg);
  const side = sideways(v.rotationDeg);
  let x = Math.round(v.x * dpr);
  let y = Math.round(v.y * dpr);
  let w = Math.max(1, Math.round((v.x + b.w) * dpr) - x);
  let h = Math.max(1, Math.round((v.y + b.h) * dpr) - y);
  if (v.scale >= PHONE_GRID_MIN - 1e-9) {
    const n = Math.max(1, Math.round((PIC_W * v.scale * dpr) / PHONE_BOX_STEP));
    const long = PHONE_BOX_STEP * n;
    const short = (PHONE_BOX_STEP * PIC_H * n) / PIC_W;
    w = side ? short : long;
    h = side ? long : short;
    x = Math.round((v.x + b.w / 2) * dpr - w / 2);
    y = Math.round((v.y + b.h / 2) * dpr - h / 2);
  }
  return {
    x,
    y,
    w,
    h,
    cols: side ? PIC_H : PIC_W,
    rows: side ? PIC_W : PIC_H,
    dpr,
  };
}

/** 箱を CSS の px の矩形にする */
export function boxRect(b: DeviceBox): Rect {
  return { x: b.x / b.dpr, y: b.y / b.dpr, w: b.w / b.dpr, h: b.h / b.dpr };
}

/** ★k 番目のドットを映している最初の画素（箱の端からの画素の数）。境目が画素の真ん中なら、その画素は次のドット（§3-6） */
export function firstPixel(k: number, len: number, dots: number, lag = 0): number {
  // ★V242d (A-196): lag＝絵が余分に寄って映る量（Android）。無い（0）ときは今までの式のまま
  if (lag) return Math.ceil((k * len) / dots - 0.5 - PHONE_HAIR - lag);
  // k×len÷dots − 0.5 − PHONE_HAIR の切り上げ
  return Math.ceil((k * len) / dots - 0.5 - PHONE_HAIR);
}

/** ★画素（箱の端から i 番目）が映しているドット（最近傍・境目が真ん中なら次のドット） */
export function dotOfPixel(i: number, len: number, dots: number, lag = 0): number {
  // ★V242d (A-196): lag は firstPixel と同じ。無い（0）ときは今までの式のまま
  if (lag) return clampN(Math.floor(((i + 0.5 + PHONE_HAIR + lag) * dots) / len), 0, dots - 1);
  // (i + 0.5 + PHONE_HAIR) × dots ÷ len の切り捨て
  return clampN(Math.floor(((i + 0.5 + PHONE_HAIR) * dots) / len), 0, dots - 1);
}

/** ★格子の線の画素（§3-6）: 境目 1〜dots−1 を 1 本ずつ決める（足していかない）。start＝箱の端・limit＝描く面の画素の数。外側の縁には引かない */
export function gridLines(start: number, len: number, dots: number, limit: number, lag = 0): number[] {
  const out: number[] = [];
  let last = -Infinity;
  // 見えている線だけ
  const k0 = Math.max(1, Math.floor(((0 - start) * dots) / len) - 1);
  const k1 = Math.min(dots - 1, Math.ceil(((limit - start) * dots) / len) + 1);
  for (let k = k0; k <= k1; k++) {
    const p = start + firstPixel(k, len, dots, lag);
    if (p < 0 || p >= limit || p === last) continue;
    // 箱の最初の画素（外側の縁）には引かない
    if (p <= start || p >= start + len) continue;
    out.push(p);
    last = p;
  }
  return out;
}

/** 画面の 1 つの軸の位置（物理画素・小数）→ その軸のドットの座標（小数・ドット n が [n, n+1)）。箱の外はまっすぐ延ばす */
export function dotAt(pos: number, start: number, len: number, dots: number, lag = 0): number {
  const rel = pos - start;
  // ★V242d (A-196): lag があるときの箱の外（無いときは次の行の今までの式）
  if (lag && (!(rel >= 0) || rel >= len)) return ((rel + lag) * dots) / len;
  if (!(rel >= 0) || rel >= len) return (rel * dots) / len;
  const i = Math.floor(rel);
  const d = dotOfPixel(i, len, dots, lag);
  const a = Math.max(0, firstPixel(d, len, dots, lag));
  const b = Math.min(len, firstPixel(d + 1, len, dots, lag));
  const frac = b > a ? (rel - a) / (b - a) : 0.5;
  // ドットの中（端ちょうどにしない＝回した形・左右反転で入れ替えても同じドット）
  return d + clampN(frac, 1e-9, 1 - 1e-9);
}

/** 画面のドットの座標（U＝右へ・V＝下へ）と絵の画素の座標の入れ替え（回転と左右反転） */
function toPicture(u: number, v: number, deg: number, flip: boolean): Pt {
  const r = norm(snapRotation(deg));
  let x: number;
  let y: number;
  if (r === 0) [x, y] = [u, v];
  else if (r === 90) [x, y] = [v, PIC_H - u];
  else if (r === 180) [x, y] = [PIC_W - u, PIC_H - v];
  else [x, y] = [PIC_W - v, u];
  return { x: flip ? PIC_W - x : x, y };
}
function fromPicture(px: number, py: number, deg: number, flip: boolean): Pt {
  const x = flip ? PIC_W - px : px;
  const r = norm(snapRotation(deg));
  if (r === 0) return { x, y: py };
  if (r === 90) return { x: PIC_H - py, y: x };
  if (r === 180) return { x: PIC_W - x, y: PIC_H - py };
  return { x: py, y: PIC_W - x };
}

/** ★画面の点（CSS の px）→ 絵の画素の座標（小数）。触った画素に映っているドットになる（右下の端でも・§3-6） */
export function boxToPixel(x: number, y: number, b: DeviceBox, deg: number, flip: boolean): Pt {
  const u = dotAt(x * b.dpr, b.x, b.w, b.cols, b.lag?.x ?? 0);
  const v = dotAt(y * b.dpr, b.y, b.h, b.rows, b.lag?.y ?? 0);
  return toPicture(u, v, deg, flip);
}

/** ★絵の画素の座標 → 画面の点（CSS の px・箱からまっすぐ数える） */
export function boxToScreen(px: number, py: number, b: DeviceBox, deg: number, flip: boolean): Pt {
  const p = fromPicture(px, py, deg, flip);
  const lx = b.lag?.x ?? 0;
  const ly = b.lag?.y ?? 0;
  return { x: (b.x - lx + (p.x * b.w) / b.cols) / b.dpr, y: (b.y - ly + (p.y * b.h) / b.rows) / b.dpr };
}

/** ★地図を出すか（§3-5）: 絵の中身に縁の線 2 を足した箱が、絵の場所からはみ出している間だけ */
export function phoneMapNeeded(box: Rect, area: Rect): boolean {
  const L = PHONE_LINE;
  return box.x - L < area.x - 0.5 || box.y - L < area.y - 0.5 || box.x + box.w + L > area.x + area.w + 0.5 || box.y + box.h + L > area.y + area.h + 0.5;
}

/** 地図の寸法（§3-5）: 100×76・線 2・中の絵 96×72・枠の最小 8 */
export const PHONE_MAP = { w: 100, h: 76, line: 2, picW: 96, picH: 72, frameMin: 8 } as const;

/** 地図の中の絵の矩形（地図の内側＝線の内の座標）。回した形は 54×72 を真ん中に */
export function mapPicture(deg: number): Rect {
  const M = PHONE_MAP;
  if (!sideways(deg)) return { x: 0, y: 0, w: M.picW, h: M.picH };
  const w = (M.picH * PIC_H) / PIC_W;
  return { x: (M.picW - w) / 2, y: 0, w, h: M.picH };
}

/**
 * ★地図の青い枠（§3-5）: 絵の中身（縁を含めない）に対して、見えている範囲の割合。四辺とも同じ決まりで端に当たる。最小 8×8（絵の中に収める）。
 *  返すのは地図の内側の座標（mapPicture と同じ座標）
 */
export function mapFrame(box: Rect, area: Rect, deg: number): Rect {
  const p = mapPicture(deg);
  const f = (a: number, b0: number, bl: number): number => clampN((a - b0) / bl, 0, 1);
  const x0 = f(area.x, box.x, box.w);
  const x1 = f(area.x + area.w, box.x, box.w);
  const y0 = f(area.y, box.y, box.h);
  const y1 = f(area.y + area.h, box.y, box.h);
  const min = PHONE_MAP.frameMin;
  const w = Math.min(p.w, Math.max(min, (x1 - x0) * p.w));
  const h = Math.min(p.h, Math.max(min, (y1 - y0) * p.h));
  const x = clampN(((x0 + x1) / 2) * p.w - w / 2, 0, p.w - w);
  const y = clampN(((y0 + y1) / 2) * p.h - h / 2, 0, p.h - h);
  return { x: p.x + x, y: p.y + y, w, h };
}
