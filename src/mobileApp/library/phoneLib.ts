// V241e (M-3・要件 docs/REQ_mobile_m3_phone.md v0.6 §6・§7): スマホ（狭・低）のライブラリと全画面の**決まり**（画面を持たない・DOM を読まない）。
//
// ★狭（縦）: 上の帯 44・再生は幅いっぱい（4:3・下に線 2）・再生の操作 48・題の段 46・作品の操作 44・アルバムの段 44・一覧は 3 列で下の端まで。
// ★低（横）: 再生は左の端から（絵は高さいっぱい・カメラの側は安全域の内・反対側なら端から 6）。操作は絵に重ねる。右に一覧（1 段目・2 段目・3 列）。
// ★全画面: 黒い地・絵は高さいっぱい・［×］と題・大きい再生・帯。縦では、横の全画面を時計回りに 90° 回して出す（D-M3-16）。
// ★操作を絵に重ねる画面の出し入れ（D-M3-13）は ovStep（状態と出来事と時刻を受けて、次の状態を返す）。時計は呼ぶ側が持つ。
// ★iPad（広・中）の置き方は rules.ts の wideLayout・mediumLayout のまま（ここは通らない）。
// ★scripts/v241e_smoke.ts が、ここの関数を本物のまま読んで検査する。

export interface PRect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface PSafe {
  top: number;
  bottom: number;
  left?: number;
  right?: number;
}
export type PCamera = "left" | "right" | null;

/** 寸法（要件 §6・§7 の表） */
export const PLIB = {
  /** 狭 */
  topBar: 44,
  topPadL: 12,
  topPadR: 6,
  picLine: 2,
  transportGap: 4,
  transportH: 48,
  transportEdge: 8,
  titleGap: 2,
  titleH: 46,
  titlePadL: 12,
  titlePadR: 4,
  actionsGap: 2,
  actionsH: 44,
  actionsEdge: 12,
  albumGap: 12,
  albumH: 44,
  gridGap: 4,
  gridEdge: 8,
  /** 一覧に残す高さの下限（これに足りなければ、絵を低くして真ん中に置く）・絵の高さの下限（足りなければ案内） */
  gridMin: 96,
  picMinH: 90,
  columns: 3,
  /** 低 */
  farEdge: 6,
  listLine: 2,
  listPadL: 10,
  listPadR: 14,
  listPadT: 8,
  listRow: 44,
  listGridGap: 4,
  /** 右の一覧の中身に残す幅の下限（3 列の札と 1 段目のボタンが入る幅） */
  listInnerMin: 216,
  headEdge: 8,
  headTop: 8,
  headH: 44,
  barH: 52,
  barBottom: 6,
  bigPlay: 64,
  /** ⋯ の小さな一覧 */
  menuW: 212,
  menuRow: 44,
  /** 全画面 */
  fullBarW: 600,
  fullBarBottom: 8,
  fullClose: 44,
  fullEdge: 8,
  /** ★V241g (D-M3-31): 画面の角の丸み（iPhone 15 でおよそ 55・16 Pro Max でおよそ 62。大きいほうで決める）と、
   *  カメラが右の横で左上の角に寄るものの左（上 8 のまま丸み 62 に掛からない: ［×］〔丸 44〕は 16・題の札〔角 8〕は 26） */
  cornerR: 62,
  cornerCloseX: 16,
  cornerTitleX: 26,
  /** ★V241g (D-M3-30): 運ぶときの落とし先の一覧と、運び始めた指のあいだ（指の下に掛けない）・画面と安全域からの空き */
  dropFinger: 28,
  dropEdge: 8,
  /** 指の上に置くときは、運んでいる作品の札（指の上に浮かぶ・高さおよそ 36）のぶんも空ける */
  dropGhost: 28,
  /** 画面が狭いとき、一覧を縮めてよい幅の下限 */
  dropMinW: 240,
} as const;

export interface PhoneLibLayout {
  kind: "narrow" | "low";
  phone: true;
  /** rules.ts の置き方と同じ名前の値（画面の今ある所が読む）: アルバムは列にしない・操作は 2 段の数え・倍率は絵の幅÷320 */
  folded: true;
  opsRows: 2;
  albums: null;
  scale: number;
  spacing: { tight: true; topBar: number; top: number; bottom: number };
  columns: 3;
  camera: PCamera;
  safe: { top: number; bottom: number; left: number; right: number };
  /** 上の帯（狭だけ。低は一覧の 1 段目に入る） */
  top: PRect | null;
  /** 再生の地（狭＝絵の段・低＝左の黒い地） */
  stage: PRect;
  /** 絵（4:3） */
  pic: PRect;
  /** 狭: 再生の操作・題の段・作品の操作 */
  transport: PRect | null;
  title: PRect | null;
  actions: PRect | null;
  /** 低: 絵に重ねる 題と作品のボタンの段・再生の帯・大きい再生のボタン */
  head: PRect | null;
  bar: PRect | null;
  bigPlay: PRect | null;
  /** 一覧の箱（狭＝アルバムの段から下・低＝右の一覧）と、その中の段 */
  shelf: PRect;
  row1: PRect | null;
  /** ★V245c: 低でギャラリーが使えるとき、2 段目（［ギャラリー］……［設定］）。それ以外は null */
  row2?: PRect | null;
  albumBar: PRect;
  grid: PRect;
}

const r = (x: number, y: number, w: number, h: number): PRect => ({ x, y, w, h });
const safeOf = (s: PSafe) => ({ top: Math.max(0, s.top || 0), bottom: Math.max(0, s.bottom || 0), left: Math.max(0, s.left ?? 0), right: Math.max(0, s.right ?? 0) });

/** 狭（スマホ縦）のライブラリの置き方。入らなければ null（案内） */
export function phoneNarrowLayout(w: number, h: number, safe: PSafe): PhoneLibLayout | null {
  const P = PLIB;
  const s = safeOf(safe);
  if (!(w >= 320) || !(h > 0)) return null;
  const topY = s.top;
  const picY = topY + P.topBar;
  // 絵の下に要る高さ（線・操作・題・作品の操作・アルバムの段・一覧の下限・下の安全域）
  const under = P.picLine + P.transportGap + P.transportH + P.titleGap + P.titleH + P.actionsGap + P.actionsH + P.albumGap + P.albumH + P.gridGap + P.gridMin + s.bottom;
  const fullH = Math.round((w * 3) / 4);
  const picH = Math.min(fullH, Math.floor(h - picY - under));
  if (picH < P.picMinH) return null;
  const picW = picH === fullH ? w : Math.round((picH * 4) / 3);
  const stage = r(0, picY, w, picH + P.picLine);
  const pic = r(Math.round((w - picW) / 2), picY, picW, picH);
  const transport = r(P.transportEdge, stage.y + stage.h + P.transportGap, w - 2 * P.transportEdge, P.transportH);
  const title = r(P.titlePadL, transport.y + transport.h + P.titleGap, w - P.titlePadL - P.titlePadR, P.titleH);
  const actions = r(P.actionsEdge, title.y + title.h + P.actionsGap, w - 2 * P.actionsEdge, P.actionsH);
  const albumBar = r(0, actions.y + actions.h + P.albumGap, w, P.albumH);
  const gridY = albumBar.y + albumBar.h + P.gridGap;
  const grid = r(P.gridEdge, gridY, w - 2 * P.gridEdge, h - gridY);
  return {
    kind: "narrow",
    phone: true,
    folded: true,
    opsRows: 2,
    albums: null,
    scale: picW / 320,
    spacing: { tight: true, topBar: P.topBar, top: picY, bottom: s.bottom },
    columns: 3,
    camera: null,
    safe: s,
    top: r(0, 0, w, picY),
    stage,
    pic,
    transport,
    title,
    actions,
    head: null,
    bar: null,
    bigPlay: null,
    shelf: r(0, albumBar.y, w, h - albumBar.y),
    row1: null,
    albumBar,
    grid,
  };
}

/** 低（スマホ横）のライブラリの置き方。camera＝カメラ（切り欠き）の側（view/screen.ts の cameraSide）。入らなければ null（案内） */
export function phoneLowLayout(w: number, h: number, safe: PSafe, camera: PCamera, gallery: boolean = false): PhoneLibLayout | null {
  const P = PLIB;
  const s = safeOf(safe);
  if (!(w >= 480) || !(h >= 180)) return null;
  // 絵の左: カメラが左なら左の安全域の内・そうでなければ端から 6（左の安全域があればその内）
  const picX = camera === "left" ? Math.max(s.left, P.farEdge) : Math.max(P.farEdge, camera === null ? s.left : 0);
  // 一覧の中身の右: カメラが右なら右の安全域の内
  const padR = Math.max(P.listPadR, camera === "right" || camera === null ? s.right : 0);
  const listNeed = P.listLine + P.listPadL + P.listInnerMin + padR;
  let picH = h;
  let picW = Math.round((h * 4) / 3);
  if (picX + picW + listNeed > w) {
    picW = Math.floor(w - picX - listNeed);
    picH = Math.round((picW * 3) / 4);
  }
  if (picH < P.picMinH) return null;
  const pic = r(picX, Math.round((h - picH) / 2), picW, picH);
  const listX = picX + picW;
  const stage = r(0, 0, listX, h);
  // ★V241g (D-M3-31): カメラが右のときは、左上の角に寄る題の札を角の丸みに掛けない（右の端はそのまま）
  const headX = camera === "right" ? Math.max(picX + P.headEdge, P.cornerTitleX) : picX + P.headEdge;
  const head = r(headX, pic.y + P.headTop, picX + picW - P.headEdge - headX, P.headH);
  const barBottom = Math.max(s.bottom + P.barBottom, (h - picH) / 2 + P.barBottom);
  const bar = r(picX + P.headEdge, h - barBottom - P.barH, picW - 2 * P.headEdge, P.barH);
  const bigPlay = r(Math.round(picX + picW / 2 - P.bigPlay / 2), Math.round(h / 2 - P.bigPlay / 2), P.bigPlay, P.bigPlay);
  const innerX = listX + P.listLine + P.listPadL;
  const innerW = w - padR - innerX;
  const row1 = r(innerX, P.listPadT, innerW, P.listRow);
  // ★V245c (REQ v0.18 §7-1): ギャラリーが使える形は 3 段（1 段目 新規メモ・取り込む／2 段目 ギャラリー……設定／3 段目 検索・アルバム・並び順）。使えない形は今の 2 段のまま
  const row2 = gallery ? r(innerX, row1.y + row1.h, innerW, P.listRow) : null;
  const albumBar = r(innerX, (row2 ?? row1).y + (row2 ?? row1).h, innerW, P.listRow);
  const gridY = albumBar.y + albumBar.h + P.listGridGap;
  const grid = r(innerX, gridY, innerW, h - gridY);
  return {
    kind: "low",
    phone: true,
    folded: true,
    opsRows: 2,
    albums: null,
    scale: picW / 320,
    spacing: { tight: true, topBar: 0, top: 0, bottom: s.bottom },
    columns: 3,
    camera,
    safe: s,
    top: null,
    stage,
    pic,
    transport: null,
    title: null,
    actions: null,
    head,
    bar,
    bigPlay,
    shelf: r(listX, 0, w - listX, h),
    row1,
    ...(row2 ? { row2 } : {}),
    albumBar,
    grid,
  };
}

// =====================================================================================
// 全画面
// =====================================================================================

export interface PhoneFullLayout {
  /** 縦では、横の全画面を時計回りに 90° 回して出す（D-M3-16）。回した形の中の座標は、下の矩形（幅 W・高さ H の枠の中） */
  rotated: boolean;
  /** 枠（回す前の幅と高さ）。回さないときは画面と同じ */
  W: number;
  H: number;
  pic: PRect;
  close: PRect;
  /** 題（地つき）の左上と、使ってよい幅の上限 */
  title: { x: number; y: number; maxW: number };
  bigPlay: PRect;
  bar: PRect;
}

/** 全画面の置き方。w・h＝画面。rotated＝縦（狭）のとき。camera＝横のときのカメラの側（回した形では、カメラはいつも枠の左） */
export function phoneFullLayout(w: number, h: number, safe: PSafe, camera: PCamera, rotated: boolean): PhoneFullLayout {
  const P = PLIB;
  const s0 = safeOf(safe);
  // 回した形: 枠の左＝画面の上（カメラ）・枠の右＝画面の下（ホームの線）・枠の上＝画面の右・枠の下＝画面の左
  const W = rotated ? h : w;
  const H = rotated ? w : h;
  const s = rotated ? { left: s0.top, right: s0.bottom, top: s0.right, bottom: s0.left } : s0;
  const cam: PCamera = rotated ? "left" : camera;
  const scale = Math.min(H / 240, W / 320);
  const picW = Math.round(320 * scale);
  const picH = Math.round(240 * scale);
  const pic = r(Math.round((W - picW) / 2), Math.round((H - picH) / 2), picW, picH);
  const padL = Math.max(P.fullEdge, cam === "left" || cam === null ? s.left + P.fullEdge : P.fullEdge);
  const padR = Math.max(P.fullEdge, cam === "right" || cam === null ? s.right + P.fullEdge : P.fullEdge);
  // ★V241g (D-M3-31): カメラが右の横では、左上の［×］を角の丸みに掛けない（回した形・カメラが左は今のまま）
  const closeX = !rotated && cam === "right" ? Math.max(padL, P.cornerCloseX) : padL;
  const close = r(closeX, Math.max(P.fullEdge, s.top + P.fullEdge), P.fullClose, P.fullClose);
  const titleX = close.x + close.w + 10;
  const barW = Math.max(240, Math.min(P.fullBarW, W - padL - padR));
  const barBottom = s.bottom + P.fullBarBottom;
  // ★V241h (D-M3-31・要件 v0.9): 横の帯は枠の真ん中（＝絵の真ん中）。帯の端がカメラの側の空き（padL・padR）に入るときだけ、
  //  入らない所までずらす（今の iPhone では動かない・幅の狭い画面で動く）。回した形は今のまま（枠の真ん中）
  const mid = Math.round((W - barW) / 2);
  const barX = rotated ? mid : Math.min(Math.max(mid, padL), W - padR - barW);
  const bar = r(barX, H - barBottom - P.barH, barW, P.barH);
  return {
    rotated,
    W,
    H,
    pic,
    close,
    title: { x: titleX, y: close.y, maxW: Math.max(80, Math.min(300, W - padR - titleX)) },
    bigPlay: r(Math.round(W / 2 - P.bigPlay / 2), Math.round(H / 2 - P.bigPlay / 2), P.bigPlay, P.bigPlay),
    bar,
  };
}

/** 回した全画面の枠（幅 W・高さ H）を、画面（幅 H・高さ W）に時計回りに 90° 回して置くための行列（左上が原点）。
 *  枠の点 (x, y) は、画面の (H − y, x) に映る */
export function rotatedMatrix(H: number): string {
  return `matrix(0, 1, -1, 0, ${H}, 0)`;
}
/** 画面の点を、回した枠の中の点に直す（つまみを指で引く・当たりの検査） */
export function toRotated(sx: number, sy: number, H: number): { x: number; y: number } {
  return { x: sy, y: H - sx };
}
export function fromRotated(x: number, y: number, H: number): { x: number; y: number } {
  return { x: H - y, y: x };
}

/** つまみ: 指の位置（画面の座標）と、つまみの箱（画面の座標の getBoundingClientRect）から 0〜1。回した形では、枠の横は画面の縦 */
export function seekRatio(sx: number, sy: number, box: { left: number; top: number; width: number; height: number }, pad: number, rotated: boolean): number {
  const at = rotated ? sy - box.top : sx - box.left;
  const len = rotated ? box.height : box.width;
  const v = (at - pad) / Math.max(1, len - pad * 2);
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

// =====================================================================================
// 操作を絵に重ねる画面の出し入れ（D-M3-13）
// =====================================================================================

export const OV_HIDE_MS = 3000;

export interface OvState {
  /** 操作が出ているか */
  shown: boolean;
  /** 隠す時刻（数えていなければ null） */
  hideAt: number | null;
}
export interface OvCtx {
  /** 再生中か */
  playing: boolean;
  /** つまみを持っているか */
  holding: boolean;
  /** ⋯の小さな一覧が開いているか */
  menu: boolean;
}
/**
 * 出来事:
 *  "tap"＝絵をタップ（出す／隠す）・"poke"＝操作に触れた・作品を選んだ・全画面を切り替えた（出して、数え直す）・
 *  "sync"＝再生／停止・つまみ・一覧の開け閉めが変わった（今の決まりに合わせる）・"tick"＝時計
 */
export type OvEvent = "tap" | "poke" | "sync" | "tick";

export const OV_START: OvState = { shown: true, hideAt: null };

/**
 * 次の状態。決まり:
 *  - 絵をタップで出す／隠す。
 *  - 再生中は、触らずに 3 秒で隠れる。つまみを持っている間・⋯の一覧が開いている間は隠れない（数えない）。
 *    持つのをやめた・一覧を閉じたら、そこから 3 秒を数え直す。
 *  - 止まっている間は自分では隠れない（再生が止まったら出す）。
 */
export function ovStep(s: OvState, ev: OvEvent, c: OvCtx, now: number, prev?: OvCtx): OvState {
  let shown = s.shown;
  let hideAt = s.hideAt;
  let restart = false;
  if (ev === "tap") {
    shown = !shown;
    restart = true;
  } else if (ev === "poke") {
    shown = true;
    restart = true;
  } else if (ev === "sync") {
    // 再生が止まった → 出す。（再生を始めた・持つのをやめた・一覧を閉じたときは、数えていなかったので、下でそこから 3 秒を数え始める）
    if (prev && prev.playing && !c.playing) shown = true;
  } else if (ev === "tick") {
    if (hideAt !== null && now >= hideAt && c.playing && !c.holding && !c.menu) {
      shown = false;
      hideAt = null;
    }
  }
  const counting = shown && c.playing && !c.holding && !c.menu;
  if (!counting) hideAt = null;
  else if (restart || hideAt === null) hideAt = now + OV_HIDE_MS;
  return { shown, hideAt };
}

// =====================================================================================
// 名前の入り方（要件 §6: 7 言語とも 1 段。入らなければ先にアプリの名前を外し、それでも入らなければ短い名前。印だけには戻さない）
// =====================================================================================

export interface TopWidths {
  /** アプリの印（左の端からの空きを含めない幅）・アプリの名前の絵の幅（無い置き方では 0） */
  mark: number;
  appName: number;
  /** ［＋ 新規メモ］の幅（ふつうの名前・短い名前）・［取り込む］・設定 */
  newFull: number;
  newShort: number;
  imp: number;
  gear: number;
  /** ★V245 (E-2): ［ギャラリー］の幅（名前を出した形・印だけの形）。無いとき（ギャラリーを出さない）は 0 または省く。
   *  名前を出すのが先で、短い名前にしても入らない幅でだけ印だけ（galMark）にする */
  gal?: number;
  galMark?: number;
  /** ★V245b (部A): 札の左右の余白を詰めた（11→8）ときの幅。［新規メモ］は短い名前の幅。あれば、短い名前でも入らないとき、印だけにする前にこれを試す */
  tight?: { newShort: number; imp: number; gal: number; galMark: number };
  /** ★V245c: 印だけの段を使わない（横の［ギャラリー］は印だけにしない） */
  noMark?: boolean;
  /** 部品のあいだ */
  gap: number;
}
export type TopNameStep = "full" | "noAppName" | "short" | "tight" | "galMark";

/** その形で段に要る幅。並びは「（印）（名前）・伸びる空き・新規メモ・取り込む・設定」（低は「新規メモ・取り込む・伸びる空き・設定」）で、
 *  伸びる空き（幅 0 まで縮む）も 1 つの部品として、隣との間を取る */
export function topNeed(w: TopWidths, step: TopNameStep): number {
  const mark = w.mark > 0;
  const name = step === "full" && w.appName > 0;
  const parts = (mark ? 1 : 0) + (name ? 1 : 0) + 4;
  // ★V245: ［ギャラリー］があれば、その幅と、隣との間がもう 1 つ。★V245b: 余白を詰めた段（tight・galMark）は詰めた幅で数える
  const T = (step === "tight" || step === "galMark") && w.tight ? w.tight : null;
  const gal = step === "galMark" ? (T ? T.galMark : (w.galMark ?? 0)) : step === "tight" ? (T ? T.gal : (w.gal ?? 0)) : (w.gal ?? 0);
  const galGap = gal > 0 ? w.gap : 0;
  const newW = step === "short" || step === "tight" || step === "galMark" ? (T ? T.newShort : w.newShort) : w.newFull;
  const impW = T ? T.imp : w.imp;
  return (mark ? w.mark : 0) + (name ? w.appName : 0) + newW + impW + w.gear + gal + galGap + w.gap * (parts - 1);
}

/** 1 段に入る形を選ぶ。avail＝段の内側の幅 */
export function topNameStep(avail: number, w: TopWidths): TopNameStep {
  if (topNeed(w, "full") <= avail) return "full";
  // アプリの名前の無い置き方（低の 1 段目）では、外すものが無いので短い名前へ
  if (w.appName > 0 && topNeed(w, "noAppName") <= avail) return "noAppName";
  // ★V245 (E-2): 短い名前でも入らない幅でだけ、［ギャラリー］を印だけに（印だけにしてよいのは設定・検索・並び順・⋯ と、この幅）
  if (topNeed(w, "short") > avail) {
    // ★V245b (部A): 印だけにする前に、札の左右の余白を詰めて（11→8）名前を残せるか。★V245c: ギャラリーが無くても、tight を渡されたら使う（横の 1 段目をはみ出させない）
    if (w.tight && topNeed(w, "tight") <= avail) return "tight";
    if ((w.gal ?? 0) > 0 && !w.noMark) return "galMark";
  }
  return "short";
}

// =====================================================================================
// ⋯の小さな一覧・アルバムの小さな一覧
// =====================================================================================

/** 小さな一覧の位置: ボタンの下 4・右端をボタンに揃える。画面の内（左右 8・下 8）に収める。下に入らなければボタンの上 */
export function menuPlace(anchor: { left: number; top: number; right: number; bottom: number }, menuH: number, w: number, h: number, align: "right" | "left" = "right", menuW: number = PLIB.menuW): { left: number; top: number } {
  let left = align === "right" ? anchor.right - menuW : anchor.left;
  left = Math.max(8, Math.min(w - menuW - 8, left));
  let top = anchor.bottom + 4;
  if (top + menuH > h - 8) top = Math.max(8, anchor.top - 4 - menuH);
  return { left, top };
}

/**
 * ★V241g (D-M3-30): 長押しして運ぶときの落とし先の一覧（アルバムの一覧）の置き場。
 *  画面と安全域の内（空き 8）・運び始めた指（fx, fy）の下に掛けない（指から 28 あける。指の上に置くときは、指の上に浮かぶ作品の札のぶん 28 も）。
 *  指の上・下・左・右の 4 つの空きのうち、一覧が多く見えるところ（同じなら 上 → 左 → 右 → 下 の順）に置く。
 *  入りきらなければ maxH（一覧はその高さで送れる＝今の dragMove が端で送る）。幅が入らない向きは選ばない
 *  （画面の内に一覧の幅が入らないときは、入る幅〔width・下限 240〕まで縮める＝幅 320 の縦）。
 *  どの向きにも入らない（画面がとても小さい）ときだけ null（置かない＝今の形）。
 */
export function dropPlace(w: number, h: number, safe: PSafe, fx: number, fy: number, listW0: number, listH: number, minH: number = PLIB.menuRow * 2): { left: number; top: number; maxH: number; width: number; side: "above" | "below" | "left" | "right" } | null {
  const P = PLIB;
  const s = safeOf(safe);
  const L = s.left + P.dropEdge;
  const R = w - s.right - P.dropEdge;
  const T = s.top + P.dropEdge;
  const B = h - s.bottom - P.dropEdge;
  if (!(R - L >= 1) || !(B - T >= 1) || !(listW0 > 0) || !(listH > 0)) return null;
  // 一覧の幅（308）が画面の内に入らない狭い画面（幅 320 の縦）は、入る幅まで縮める（下限 PLIB.dropMinW）
  const listW = Math.max(Math.min(listW0, Math.floor(R - L)), Math.min(listW0, P.dropMinW));
  const g = P.dropFinger;
  // 向きごとの空き（x0〜x1・y0〜y1）。整数の画素に内側へ丸める（丸めで指や安全域に掛からないように）
  const box = (x0: number, x1: number, y0: number, y1: number) => ({ x0: Math.ceil(x0), x1: Math.floor(x1), y0: Math.ceil(y0), y1: Math.floor(y1) });
  const areas = {
    above: box(L, R, T, Math.min(B, fy - g - P.dropGhost)),
    left: box(L, Math.min(R, fx - g), T, B),
    right: box(Math.max(L, fx + g), R, T, B),
    below: box(L, R, Math.max(T, fy + g), B),
  } as const;
  let best: { side: keyof typeof areas; vis: number } | null = null;
  for (const side of ["above", "left", "right", "below"] as const) {
    const a = areas[side];
    if (a.x1 - a.x0 < listW) continue;
    const room = a.y1 - a.y0;
    if (room < Math.min(minH, listH)) continue;
    const vis = Math.min(listH, room);
    if (!best || vis > best.vis) best = { side, vis };
  }
  if (!best) return null;
  const a = areas[best.side];
  const hh = Math.floor(best.vis);
  const w0 = Math.ceil(listW);
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  let left: number;
  let top: number;
  if (best.side === "above" || best.side === "below") {
    left = clamp(Math.round(fx - listW / 2), a.x0, a.x1 - w0);
    top = best.side === "above" ? a.y1 - hh : a.y0;
  } else {
    left = best.side === "left" ? a.x1 - w0 : a.x0;
    top = clamp(Math.round(fy - hh / 2), a.y0, a.y1 - hh);
  }
  return { left, top, maxH: hh, width: w0, side: best.side };
}

/** ★V241g (D-M3-31): 角の丸み（半径 cornerR・画面の左上）の内に、箱（左上 x, y・自分の角の丸み br＝丸いボタンなら半分の幅）が収まっているか。
 *  はみ出しの長さ（0 なら収まっている）を返す */
export function cornerOverflow(x: number, y: number, br: number, cornerR: number): number {
  // 箱の左上の角の丸みの中心と半径 br の円が、画面の角の丸みの円（中心 cornerR, cornerR）の内にあるか。箱がその角の正方形の外なら 0
  const cx = x + br;
  const cy = y + br;
  if (cx >= cornerR || cy >= cornerR) return 0;
  const d = Math.hypot(cornerR - cx, cornerR - cy) + br;
  return Math.max(0, d - cornerR);
}

/** アルバムのボタンをタップ・長押ししたときにすること（D-M3-19）: 選ぶ・小さな一覧を開く・何もしない */
export function albumTap(selected: string, album: string, how: "tap" | "hold", searching: boolean): "select" | "menu" | "select-menu" {
  if (searching || selected !== album) return how === "hold" ? "select-menu" : "select";
  return "menu";
}

/** アルバムの小さな一覧の行: 名前を変える・削除（作品が入っていないときだけ押せる） */
export function albumMenuRows(count: number): { rename: true; deleteEnabled: boolean } {
  return { rename: true, deleteEnabled: count === 0 };
}

/** 「12コマ · アルバム」 */
export function subLine(frames: string, album: string): string {
  return frames ? `${frames} · ${album}` : album;
}
