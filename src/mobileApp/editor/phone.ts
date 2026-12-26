// V241d (M-3・要件 docs/REQ_mobile_m3_phone.md v0.6 §2・§4・§5): スマホ（狭＝縦・低＝横）の**位置の決まり**。
//
// ★画面を持たない（DOM を読まない）。scripts/v241d_smoke.ts [G] が端末ごとの数を要件書の表と比べる。
//  安全域は端末から読んだ値を受け取る（読むのは view/screen.ts の 1 か所）。
// ★V241・V241b・V242 の形（下の帯と下からのシートが主役の狭・左右の列の低・詰め方の段）は、この版で置き換えた（要件 §12）。
//  - 狭: 上の段（高さ 44）・絵の場所（幅いっぱい）・下のまとまり（コマの段とツールの箱＝高さ 160）
//  - 低: 上と下のツールバー（高さ 40）・絵の場所はそのあいだで左右いっぱい
// ★絵の倍率と位置の決まりは view/phoneView.ts（自由な倍率・真ん中の点が絵の上）。ここは絵の場所（PhoneArea）を渡すだけ。
import { PIC_BORDER, PIC_W, PIC_H, type Rect } from "../view/zoom";
import { PHONE_FIT_PAD, PHONE_FIT_PAD_TIGHT, PHONE_MAP, phoneFitScale, type PhoneArea } from "../view/phoneView";

/** 安全域（CSS の px） */
export interface Safe {
  top: number;
  bottom: number;
  left: number;
  right: number;
}
export const NO_SAFE: Safe = { top: 0, bottom: 0, left: 0, right: 0 };

/** カメラ（切り欠き）のある側。横にした iPhone は左右に同じ安全域を返すので、端末の向きから決める（view/screen.ts の cameraSide） */
export type CameraSide = "left" | "right" | null;

/** 押せるものの一辺・［全体を見る］の見た目の高さ・地図と札の、絵の場所の端からの空き */
export const PH_BTN = 44;
export const PH_ZOOM_H = 32;
export const PH_HUD_GAP = 8;

/** 全体の絵の箱（縁 4 を含む）。絵の場所の真ん中 */
function fitPic(area: PhoneArea): Rect {
  const s = phoneFitScale(area, 0);
  const w = PIC_W * s + 2 * PIC_BORDER;
  const h = PIC_H * s + 2 * PIC_BORDER;
  return { x: area.x + (area.w - w) / 2, y: area.y + (area.h - h) / 2, w, h };
}

// =====================================================================================
// 狭（スマホ縦）— 要件 §4。数は iPhone 15（393×852・上の安全域 59・下 34）の表と同じになる
// =====================================================================================

export const NARROW = {
  /** 上の段: 上の安全域の下に高さ 44・左右 4 */
  topH: 44,
  topSide: 4,
  /** 下のまとまり: 高さ 160＋下の安全域。コマの段＝上から 2・高さ 48・左右 4／ツールの箱＝その下 4・高さ 106・左右 8 */
  bottomH: 160,
  rowTop: 2,
  rowH: 48,
  rowSide: 4,
  boxGap: 4,
  boxH: 106,
  boxSide: 8,
  /** 「コマ 6 / 12」の札: 絵の場所の左 8・上 8・高さ 28 */
  chipSide: 8,
  chipTop: 8,
  chipH: 28,
  /** ［全体を見る］と地図: 絵の場所の左右 8・下 8 */
  hudSide: 8,
  /** シート: 上端は全体の絵の箱（縁 4 を含む）の下 12・下端は画面の下の端。広げたときの上端は上の段の下 8。高さの下限 220 */
  sheetGap: 12,
  sheetFullGap: 8,
  sheetMinH: 220,
  /** お知らせ: 上の段の下 10・左右 16 */
  toastGap: 10,
  toastSide: 16,
  /** 色と太さの小窓: 幅 336・ツールの箱の上 8 */
  popW: 336,
  popGap: 8,
  /** 入らない大きさ（案内）: 幅 320 未満か、絵の場所の高さが 120 に足りない */
  minW: 320,
  minAreaH: 120,
} as const;

export interface NarrowGeometry {
  /** 上の段（地は画面の上の端から・部品は topY から topBottom） */
  topY: number;
  topBottom: number;
  /** 上の段の札の左端（44×44）: 戻る・ツールを隠す・保存・その他。レイヤーと透かすは戻るの右に続く */
  backX: number;
  hideX: number;
  saveX: number;
  /** ★V245g (D-M3-45): ［その他］はツールの箱の 2 段目の右端（左端の x と上端の y） */
  moreX: number;
  moreY: number;
  /** 絵の場所（ツールを出しているとき・隠したとき） */
  area: PhoneArea;
  areaHidden: PhoneArea;
  /** 全体の倍率と、全体の絵の箱（縁 4 を含む） */
  fit: number;
  pic: Rect;
  /** 下のまとまり（下の安全域を含む）・コマの段・ツールの箱 */
  bottom: Rect;
  row: Rect;
  box: Rect;
  /** 「コマ 6 / 12」の札の左上 */
  chip: { x: number; y: number };
  /** シート（ふつうの形と広げた形。下端は画面の下の端） */
  sheet: Rect;
  sheetFull: Rect;
  /** 色と太さの小窓（幅と、下端の y） */
  pop: { x: number; w: number; bottom: number };
  /** 隠したときに残る丸い［ツールを表示］（隠すボタンと同じ場所） */
  show: Rect;
  /** お知らせの上端 */
  toastTop: number;
}

/** ★狭の絵の場所（§3-1）: 上の段の下から下のまとまりの上まで・幅いっぱい。隠したら上の安全域の下から下の安全域の上まで */
export function narrowArea(w: number, h: number, safe: Safe, toolsHidden: boolean): PhoneArea {
  const N = NARROW;
  if (toolsHidden) return { x: 0, y: safe.top, w, h: Math.max(0, h - safe.top - safe.bottom), pad: PHONE_FIT_PAD };
  const top = safe.top + N.topH;
  const bottom = h - safe.bottom - N.bottomH;
  return { x: 0, y: top, w, h: Math.max(0, bottom - top), pad: PHONE_FIT_PAD };
}

/** ★狭の部品の位置（要件 §4 の表） */
export function narrowGeometry(w: number, h: number, safe: Safe): NarrowGeometry {
  const N = NARROW;
  const topY = safe.top;
  const topBottom = topY + N.topH;
  const area = narrowArea(w, h, safe, false);
  const pic = fitPic(area);
  const bottomY = area.y + area.h;
  const bottom: Rect = { x: 0, y: bottomY, w, h: h - bottomY };
  const row: Rect = { x: N.rowSide, y: bottomY + N.rowTop, w: w - 2 * N.rowSide, h: N.rowH };
  const box: Rect = { x: N.boxSide, y: row.y + N.rowH + N.boxGap, w: w - 2 * N.boxSide, h: N.boxH };
  const fullTop = topBottom + N.sheetFullGap;
  // シートの上端は全体の絵の箱の下 12。高さが下限に足りない端末では、絵に重ねて下限まで上げる（上の段の下 8 より上には出さない）
  const sheetTop = Math.max(fullTop, Math.min(pic.y + pic.h + N.sheetGap, h - N.sheetMinH));
  const popW = Math.min(N.popW, w - 2 * N.popGap);
  const saveX = w - N.topSide - PH_BTN;
  const hideX = saveX - PH_BTN;
  // ツールの箱は線 2・余白 3・1 段目 48・2 段目 48（中の札は 44 を真ん中に）
  const moreX = box.x + box.w - 5 - PH_BTN;
  const moreY = box.y + 5 + 48 + 2;
  return {
    topY,
    topBottom,
    backX: N.topSide,
    hideX,
    saveX,
    moreX,
    moreY,
    area,
    areaHidden: narrowArea(w, h, safe, true),
    fit: phoneFitScale(area, 0),
    pic,
    bottom,
    row,
    box,
    chip: { x: N.chipSide, y: area.y + N.chipTop },
    sheet: { x: 0, y: sheetTop, w, h: h - sheetTop },
    sheetFull: { x: 0, y: fullTop, w, h: h - fullTop },
    pop: { x: (w - popW) / 2, w: popW, bottom: box.y - N.popGap },
    // ★V245g: 上の段の札は、段の高さ 44 の内側（線 2 を引いた 42）の真ん中に置かれて 1 上へ出る（安全域の下 −1）。丸い［表示］も同じ高さにする（前は 1 下にずれていた）
    show: { x: hideX, y: topY - 1, w: PH_BTN, h: PH_BTN },
    toastTop: topBottom + N.toastGap,
  };
}

/** 狭の置き方が入る大きさか（入らなければ案内・§2） */
export function narrowFits(w: number, h: number, safe: Safe = NO_SAFE): boolean {
  return w >= NARROW.minW && narrowArea(w, h, safe, false).h >= NARROW.minAreaH;
}

/**
 * ★シートの握りを引いて離したとき（要件 §4-4）。dy＝離した所−押した所（下が正）。
 *  ふつうの形: 上へ 40 以上で広げる・下へ 40 以上で閉じる。広げた形: 下へ 40 以上でふつうの形（120 以上なら閉じる）。ほかはそのまま
 */
export type SheetMode = "half" | "full";
export const SHEET_PULL = 40;
export const SHEET_PULL_CLOSE = 120;
/**
 * ★V245j (D-M3-48): ツールの並び（横に送れる入れ物）の端の薄さ。続きが隠れている側だけを薄くする（入りきる幅ではどちらも薄くしない）。
 * sl＝今送っている量・sw＝並び全体の幅（scrollWidth）・cw＝見えている幅（clientWidth）。1px までの食い違いは端とみなす
 */
export const PH_FADE_W = 20;
export function phFades(sl: number, sw: number, cw: number): { left: boolean; right: boolean } {
  const max = sw - cw;
  if (max <= 1) return { left: false, right: false };
  return { left: sl > 1, right: sl < max - 1 };
}
/**
 * 選んでいるツール（並びの中の左端 elL・右端 elR）を、薄くした所にかからない所まで送るときの、送る量。
 * 端まで送れるなら端まで（そこは薄くしない）。薄くする側の端は PH_FADE_W だけ余白を取る。入りきる幅では 0
 */
export function phRevealScroll(sl: number, sw: number, cw: number, elL: number, elR: number): number {
  const max = Math.max(0, sw - cw);
  if (max <= 1) return 0;
  let v = Math.min(max, Math.max(0, sl));
  for (let i = 0; i < 3; i++) {
    const leftFade = v > 1 ? PH_FADE_W : 0;
    const rightFade = v < max - 1 ? PH_FADE_W : 0;
    if (elL < v + leftFade) v = Math.max(0, elL - PH_FADE_W);
    else if (elR > v + cw - rightFade) v = Math.min(max, elR + PH_FADE_W - cw);
    else break;
    if (v <= PH_FADE_W) v = 0; // 左の端の近くは端まで送る（左に隠れた物が無ければ薄くしない）
    if (v >= max - PH_FADE_W) v = max;
  }
  return Math.round(v);
}

export function sheetRelease(mode: SheetMode, dy: number): SheetMode | "close" {
  if (mode === "half") {
    if (dy <= -SHEET_PULL) return "full";
    if (dy >= SHEET_PULL) return "close";
    return "half";
  }
  if (dy >= SHEET_PULL_CLOSE) return "close";
  if (dy >= SHEET_PULL) return "half";
  return "full";
}

// =====================================================================================
// 低（スマホ横）— 要件 §5。数は iPhone 15 の横（852×393・左右の安全域 59・下 21）の表と同じになる
// =====================================================================================

export const LOW = {
  /** ツールバー: 高さ 40（下は＋下の安全域）。部品は左右 26 から（画面の角の丸みに掛けない） */
  barH: 40,
  side: 26,
  /** ボタンは見た目 44×38（当たりは絵の場所の側へ広げて 44×44） */
  btnH: 38,
  /** 上のツールバー: 部品の間 2・かたまりの間 9・「6 / 12」の幅 48・レイヤーの札の幅（ボードの「線画 3/4」で 100.5） */
  gap: 2,
  sep: 9,
  countW: 48,
  layerW: 100.5,
  /** コマの帯のコマ（見た目 40×31・間 4）。2 つ見えなくなる幅では、数の字を出さない */
  frameW: 40,
  frameGap: 4,
  /** 下のツールバー: ツール 8 つ（352）。4 つのかたまりを等しい間で（間の下限 8・足りなければツールの並びを横に送る） */
  toolsW: 8 * PH_BTN,
  clusterMinGap: 8,
  /** パネル: 幅 240・利き手の側の端から 8・上下はツールバーから 8 */
  panelW: 240,
  edge: 8,
  /** ［全体を見る］と地図: 絵の場所の左右 26・下 8 */
  hudSide: 26,
  /** 色の小窓（5 列）・太さの小窓の幅。下端は下のツールバーの上 8・画面の端から 8 あける */
  colorPopW: 248,
  sizePopW: 188,
  popGap: 8,
  /** お知らせ: 上のツールバーの下 8 の真ん中（隠しているときは上 8） */
  toastGap: 8,
  /** 入らない大きさ（案内）: 幅 480 未満か、ツールバーを出した絵の場所の高さが 100 に足りない */
  minW: 480,
  minAreaH: 100,
  /** カメラのある高さ（画面の真ん中の上下 64）。ここに掛かる札と地図は、カメラの側なら安全域の内へ寄せる */
  cameraHalf: 64,
} as const;

export interface LowOptions {
  /** 利き手が左（［ツールを隠す］が左端・パネルが左） */
  handLeft?: boolean;
  /** カメラのある側 */
  camera?: CameraSide;
  /** 上のツールバーのレイヤーの札の幅（画面が測った値。渡さなければボードの 100.5） */
  layerW?: number;
}

export interface LowGeometry {
  /** 上と下のツールバー（下は下の安全域を含む） */
  top: Rect;
  bottom: Rect;
  /** 絵の場所（ツールバーを出しているとき・隠したとき） */
  area: PhoneArea;
  areaHidden: PhoneArea;
  fit: number;
  fitHidden: number;
  /** 全体の絵の箱（縁 4 を含む） */
  pic: Rect;
  /** 上のツールバーの部品の左端（count が null＝幅が足りないので数の字を出さない） */
  topX: { back: number; layer: number; onion: number; play: number; count: number | null; film: number; filmW: number; add: number; save: number };
  /** 下のツールバーの部品の左端（tools はツールの並びの入れ物・toolsW がその幅） */
  bottomX: { undo: number; redo: number; tools: number; toolsW: number; color: number; size: number; more: number; hide: number };
  /** ★V241k (D-M3-41・A-208): 下のツールバーの部品を下げる量（ツールバーの見えている高さ＝40＋下の安全域の真ん中に置く＝安全域の半分）。
   *  絵の場所と下のツールバーの上端は変えない。下の安全域が 0 の端末は 0（今のまま） */
  bottomShift: number;
  /** パネル（ツールバーを出しているとき・隠している間に自動で開いたとき） */
  panel: Rect;
  panelHidden: Rect;
  /** パネルを開いている間の全体の位置を横へ寄せる分（D-M3-4。寄せ先に入らなければ 0） */
  fitDxPanel: number;
  fitDxPanelHidden: number;
  /** ［全体を見る］の左端と上端・地図の矩形（隠しても同じ高さ） */
  zoom: { x: number; y: number };
  map: Rect;
  /** 隠したときに残る丸い［ツールを表示］（当たり 44×39） */
  show: Rect;
  /** 小窓の下端の y */
  popBottom: number;
  /** お知らせの上端（出しているとき・隠しているとき） */
  toastTop: number;
  toastTopHidden: number;
}

/** ★低の絵の場所（§3-1）: 上のツールバーの下から下のツールバーの上まで・幅いっぱい（カメラの横も含む）。隠したら画面の上の端から下の安全域の上まで（空きは 3） */
export function lowArea(w: number, h: number, safe: Safe, toolsHidden: boolean): PhoneArea {
  const L = LOW;
  if (toolsHidden) return { x: 0, y: 0, w, h: Math.max(0, h - safe.bottom), pad: PHONE_FIT_PAD_TIGHT };
  return { x: 0, y: L.barH, w, h: Math.max(0, h - safe.bottom - 2 * L.barH), pad: PHONE_FIT_PAD };
}

/** カメラの側に来た部品（y0〜y1）が、カメラの高さに掛かるか */
export function underCamera(y0: number, y1: number, h: number): boolean {
  return y0 < h / 2 + LOW.cameraHalf && y1 > h / 2 - LOW.cameraHalf;
}

/** ★低の部品の位置（要件 §5 の表） */
export function lowGeometry(w: number, h: number, safe: Safe, opts: LowOptions = {}): LowGeometry {
  const L = LOW;
  const handLeft = !!opts.handLeft;
  const camera = opts.camera ?? null;
  const area = lowArea(w, h, safe, false);
  const areaHidden = lowArea(w, h, safe, true);
  const barTop = area.y + area.h;
  const top: Rect = { x: 0, y: 0, w, h: L.barH };
  const bottom: Rect = { x: 0, y: barTop, w, h: h - barTop };
  // 上のツールバー: 戻る・レイヤー・透かす｜再生・数・コマの帯・コマを足す｜保存
  const layerW = opts.layerW ?? L.layerW;
  const back = L.side;
  const layer = back + PH_BTN + L.gap;
  const onion = layer + layerW + L.gap;
  const play = onion + PH_BTN + L.sep;
  const save = w - L.side - PH_BTN;
  const add = save - L.sep - PH_BTN;
  const filmEnd = add - L.gap;
  // 数の字を出すとコマが 2 つ見えなくなる幅では、数の字を出さない
  const withCount = filmEnd - (play + PH_BTN + L.countW) >= 2 * L.frameW + L.frameGap;
  const film = play + PH_BTN + (withCount ? L.countW : 0);
  // 下のツールバー: 取り消し・やり直し｜ツール 8 つ｜色・太さ｜ツールを隠す（利き手が左なら隠すが左端）
  const inner = w - 2 * L.side;
  const fixed = 2 * PH_BTN + 2 * PH_BTN + 2 * PH_BTN; // 取り消し・やり直し／色・太さ／その他・ツールを隠す
  const toolsW = Math.max(PH_BTN, Math.min(L.toolsW, inner - fixed - 3 * L.clusterMinGap));
  const g = Math.max(L.clusterMinGap, (inner - fixed - toolsW) / 3);
  let x = L.side;
  let hide: number;
  let more: number;
  if (handLeft) {
    hide = x;
    more = x + PH_BTN;
    x += 2 * PH_BTN + g;
  } else {
    hide = w - L.side - PH_BTN;
    more = hide - PH_BTN;
  }
  const undo = x;
  const redo = undo + PH_BTN;
  const tools = redo + PH_BTN + g;
  const color = tools + toolsW + g;
  const size = color + PH_BTN;
  // パネル: 利き手の側の端から 8（その側にカメラがあるときは安全域の内から 8）
  const pSide: "left" | "right" = handLeft ? "left" : "right";
  const pInset = L.edge + (camera === pSide ? (pSide === "left" ? safe.left : safe.right) : 0);
  const panelX = pSide === "left" ? pInset : w - pInset - L.panelW;
  const panel: Rect = { x: panelX, y: L.barH + L.edge, w: L.panelW, h: Math.max(0, barTop - L.edge - (L.barH + L.edge)) };
  const panelHidden: Rect = { x: panelX, y: L.edge, w: L.panelW, h: Math.max(0, h - safe.bottom - 2 * L.edge) };
  // D-M3-4: 全体を見ているときにパネルを開いたら、絵をパネルの無い側の真ん中へ（入らなければ寄せない）
  const fit = phoneFitScale(area, 0);
  const fitHidden = phoneFitScale(areaHidden, 0);
  const freeX0 = pSide === "left" ? panel.x + panel.w + L.edge : 0;
  const freeX1 = pSide === "left" ? w : panel.x - L.edge;
  const dxFor = (s: number, pad: number): number => (freeX1 - freeX0 >= PIC_W * s + 2 * pad ? (freeX0 + freeX1) / 2 - w / 2 : 0);
  const fitDxPanel = dxFor(fit, area.pad);
  const fitDxPanelHidden = dxFor(fitHidden, areaHidden.pad);
  // ［全体を見る］と地図: 絵の場所の左下と右下（ツールバーを出したときの絵の場所の下 8＝隠しても同じ高さ）。カメラの下に入るなら安全域の内へ
  const hudBottom = barTop - PH_HUD_GAP;
  const zoomY = hudBottom - PH_ZOOM_H;
  const mapY = hudBottom - PHONE_MAP.h;
  const inset = (side: "left" | "right", y0: number, y1: number): number => {
    const s = side === "left" ? safe.left : safe.right;
    return camera === side && underCamera(y0, y1, h) ? Math.max(L.hudSide, s + L.edge) : L.hudSide;
  };
  return {
    top,
    bottom,
    area,
    areaHidden,
    fit,
    fitHidden,
    pic: fitPic(area),
    topX: { back, layer, onion, play, count: withCount ? play + PH_BTN : null, film, filmW: Math.max(0, filmEnd - film), add, save },
    bottomX: { undo, redo, tools, toolsW, color, size, more, hide },
    panel,
    panelHidden,
    fitDxPanel,
    fitDxPanelHidden,
    zoom: { x: inset("left", zoomY, hudBottom), y: zoomY },
    map: { x: w - inset("right", mapY, hudBottom) - PHONE_MAP.w, y: mapY, w: PHONE_MAP.w, h: PHONE_MAP.h },
    bottomShift: safe.bottom / 2,
    // ★V241k (D-M3-41): ［ツールを表示］も、下のツールバーの部品と同じ高さ（見えている高さの真ん中）
    show: { x: hide, y: barTop + (L.barH - L.btnH) / 2 + safe.bottom / 2 + 1, w: PH_BTN, h: L.btnH }, // ★V245g: ［ツールを隠す］と同じ高さ（前は 1 上にずれていた）
    popBottom: barTop - L.popGap,
    toastTop: L.barH + L.toastGap,
    toastTopHidden: L.toastGap,
  };
}

/** 低の置き方が入る大きさか（入らなければ案内・§2）。絵は自由な倍率なので、低い画面では全体が小さくなるだけ */
export function lowFits(w: number, h: number, safe: Safe = NO_SAFE): boolean {
  return w >= LOW.minW && lowArea(w, h, safe, false).h >= LOW.minAreaH;
}

/** 小窓や扇を、押した札の真ん中に合わせて、画面の左右 edge の内に置く（左端を返す） */
export function popLeftIn(anchorCenterX: number, popW: number, screenW: number, edge = LOW.popGap): number {
  return Math.max(edge, Math.min(screenW - edge - popW, anchorCenterX - popW / 2));
}
