// V221 (M-2b-2・要件 docs/REQ_mobile_m2_editor.md §5-2・§5-6・決-2・決-4・UI docs/REQ_mobile_ui_v1.md §4・§5): モバイルの**描く画面**。
// ★V222 (M-2b-3a・§5-3・UI §5-11): 横（広）に縦（中）の置き方を足した。部品は 1 組だけ作り、置き方が替わったら入れ物を移す（mbArrange）。
//  置き方の決まり（案内・「表示」の置き場・開いていたものの対応・キーボード）は arrange.ts、倍率と位置の持ち越しは view/zoom.ts の carryView。
//  画面の大きさを読むのは mbScreen の 1 か所。レイヤーの行の長押しからの並べ替えは layerRows.ts（PC と同じ順でコアの口を呼ぶ）。
//
// ★`EditorCore` を受け継ぐ（決-2）。コアの頭の一覧のフック 52 を**全部** `override` 付きで上書きする（何もしないものも「何もしない」と書く）。
//  一覧と突き合わせる網は scripts/v221_smoke.ts の [H]（一覧に足されたら・上書きを 1 つ消したら赤）。
// ★V213 の網: 同じ名前のメソッドはフックの上書きだけ・コアのフィールドを宣言し直さない（`useDefineForClassFields` が true なので、
//  宣言し直すと受け継いだ値が黙って消える）。このクラスのフィールドとメソッドは `mb` で始め、コアの名前と重ねない。
//  振り分け層の sink はクラスとは別のオブジェクト（`pickColor`・`undo`・`redo` をクラスに置かない＝`pickColor` はコアのスポイトの口を上書きしてしまう）。
// ★`pointerType` はここで読まない（読むのは振り分け層の 1 か所＝V220 の網）。
// ★絵の画素は 320×240 だけを持つ（拡大した大きさの canvas を作らない＝×32 でも重くしない）。倍率と回転は CSS の transform。
//  重ねる層は 2 つ: 絵と同じ 320×240 の層（変形・文字・選択の色・図形の下書き＝PC の #ed-overlay と同じ役）と、
//  画面の解像度の層（選択の点線・変形の取っ手・四隅・ピクセル格子・ホバーの輪・予測の線。大きさは画面＝見えている範囲）。
// ★色は CSS の変数だけ。例外は要件書が値を決めたもの: ピクセル格子 `rgba(128, 128, 128, 0.28)`（UI §4-1）と、作品の絵の上の下書きの色
//  （PC と同じ値＝配色で変えない。PC の V158 C-2 の判断）。v221 [U] が名指しで数える。
import { galleryAvailable, postFromEditor } from "../gallery/galleryScreen";
import { EditorCore, PEN_SIZES, type CoreCallbacks, type Tool, type XformHitSizes, type BackgroundMark } from "../../editor/core/editorCore";
import { W, H, FPS_TABLE, UGO_COLORS, UGO3D_BLUE, ancestorLocked, clipBaseMap, effectiveLayerStates, type LayerDef, type LayerFolder, type PenTexture } from "../../editor/model";
import { customToneKey } from "../../editor/customTone";
import { customChipColor } from "../../editor/kindShared";
import { compositeFrame, presentToCanvas } from "../../editor/render";
import { selectionOutline, type SelOutline } from "../../editor/selOutline";
import { frameHasAsleep, wakeFrame, sleepFrame } from "../../editor/sleep";
import { downscaleArea } from "../../editor/downscale";
import { TONE_TILES } from "../../editor/raster";
import { FONTS } from "../../editor/fonts";
import { formatSize } from "../../editor/core/formatBytes";
import type { PerfOp } from "../../perf";
import { t } from "../../i18n";
import { handSwapped, showToolsCorner, type Hand } from "./arrange";
import { inputSettingsFrom, type MobileSettings } from "../settings/model";
import { KeyboardHandler, MOBILE_COMMANDS, type KeyEventLike } from "../input/keyboard";
import { WheelGesture } from "../view/wheel";
import { screenSize, setScreenOverride, realScreenWidth, safeInsets, cameraSide, type SafeInsets } from "../view/screen";
import { installPencilTap, pencilTapDo, pencilTapAttached } from "../ios/pencilTap";
import { playbackSession, onAudioReset, nowPlaying, watchPlayback } from "../ios/audioSession";
import type { CommandId, Preset } from "../../keymap";
import { primaryMod } from "../../platform";
import { dialogOpen } from "../ui/dialogs";
import { mt, type MbKey } from "../i18n";
import type { MobileIconId } from "../../mobile/icons";
import { InputRouter, defaultInputSettings, type InputSettings, type RouterSink, type RouterView, type GestureUpdate, type HitKind } from "../input/router";
import type { StrokeSample } from "../../editor/core/editorCore";
import { categoryOf, liveScale, clampToEdges, viewGeo, settleGeo, carryViewGeo, type View, type ViewCtx, type ViewGeo, type Category, PIC_BORDER } from "../view/zoom";
import { narrowGeometry, narrowArea, lowGeometry, lowArea, sheetRelease, popLeftIn, phFades, phRevealScroll, LOW, NARROW, PH_ZOOM_H, PH_HUD_GAP, type NarrowGeometry, type LowGeometry, type SheetMode } from "./phone";
import { phoneFit, phoneIsFit, phoneClamp, phoneRelease, phoneCarry, PhonePinch, phoneTween, phoneBox, boxRect, boxToPixel, boxToScreen, gridLines, phoneMapNeeded, mapPicture, mapFrame, zoomText, sideways, viewCenter, viewFromCenter, PHONE_HAIR, PHONE_GRID_MIN, PHONE_FIT_MS, PHONE_MAP, type PhoneArea, type DeviceBox } from "../view/phoneView";
import { PH_GROUPS, phCurrent, phRemember, phTap, fanPlace, fanHit, FAN, type PhMember } from "./phoneTools";
import { h, btn, disabledBtn, icon, txt, bindAct, actOf } from "../ui/dom";
import { narrowStep } from "./narrow";
import { shapeOf, isTall, isPhone, carryOpen, viewInMoreAt, mediumGeometry, popLeft, keyboardOnly, isGroupTool, wideTier, textStripPlace, TEXT_STRIP_HIGH_TOP, GROUP_TOOLS, GROUP_FIRST, type Shape, type OpenState, type PanelId, type Box } from "./arrange";
import { ISLAND, openIsland, closeIsland, openPanelOver, hideTools, showTools, carryOpenIsland, RangeMode, inRange, type IslandOpen, type HiddenMemo, type RangeOps } from "./timeline";
import { shownColors, parseHexInput, hexLabel } from "./colorMath";
import { ColorPicker } from "./colorPicker";
import { askAddFrames, askWobble } from "./timelineDialogs";
import { askName } from "../ui/nameDialog";
import { pasteRange } from "../../editor/layerClip";
import { layerDisplayRows, type LayerListRow, type RowDropHit } from "../../editor/layerTree";
import { RowDrag, rowIndent, gapRowAt } from "./layerRows";
import { layerMarks, folderLock, layerColorAt, selectedLayerIds, soleOutsider, type RowMarks } from "./layerOps";
import { TapManager, bindHold, bindScroll, bindTrack, scrollBoxOf } from "../ui/tap";
import type { ScrollBox } from "../ui/press";
import { toast as showToast } from "../ui/dialogs";
import { setGlobalRouteHook, cancelGlobalTap } from "../ui/globalInput";
import { editorCloseTarget, type EditorClose } from "../android/backRules";
import { holdBackground, type InertNode } from "../ui/modalInert";

/** ★ピクセル格子の色（UI §4-1 が値を決めた・PC の updateGridOverlay と同じ） */
const GRID_RGBA = "rgba(128, 128, 128, 0.28)";
/** ★作品の絵の上の下書きの色（PC と同じ値・配色で変えない＝PC の V158 C-2） */
const SKETCH = { shape: "rgba(240,122,26,.9)", selRect: "rgba(44,38,33,.9)", text: "rgba(240,122,26,.75)", corner: "rgba(44,38,33,.85)", paper: "#ffffff", ink: "#000000", handle: "#f07a1a", textClear: "#888888" };
/** 選択の「色を付ける」の色（作品の絵の上の下書き・PC の SEL_MASK_RGBA の役） */
const SEL_MASK = [31, 162, 255, 90] as const;
/** ★V222: 縦の色のパネルで、よく使う色の空きを点線の枠で見せる数（1 行＝7） */
const FAV_SLOTS = 7;
/** ★V252a: クリッピング中の行を右へずらす分（PC の renderLayers と同じ 12） */
const CLIP_INDENT = 12;
/** ★V252a: 狭の半分のシートでレイヤーの一覧が 3 行見える高さ（安全域を除く） */
const LAYER_SHEET_H = 324;
/** 選択の点線の 1 回（PC と同じ 4・4 の破線を動かす） */
const ANTS_MS = 120;
/** 当たりの一辺（UI §3-7・親§3-3）: 画面の上で 44pt 以上 */
export const HIT_PT = 44;

/** ★V221b (■3): コアが出すお知らせと確認のうち、7 言語のどれかにキーの表記（Ctrl+Z・Enter・Esc）が入る 10 キー → モバイルの辞書の文。
 *  ほかのキーは PC の文のまま（coreText の既定の中身）。差し込み語の名前は PC と同じ（{hex}・{n}・{m}） */
export const MB_CORE_TEXT_SWAP: Readonly<Record<string, MbKey>> = {
  "ed.xform.guard.toast": "mb.core.xformGuard.toast",
  "ed.img.place.xformBusy.toast": "mb.core.imgXformBusy.toast",
  "ed.img.place.done.toast": "mb.core.imgPlaced.toast",
  "ed.color.usedHistory.toast": "mb.core.colorUsedHistory.toast",
  "ed.color.delete.msg": "mb.core.colorDelete.msg",
  "ed.color.deleted.toast": "mb.core.colorDeleted.toast",
  "ed.color.tidy.keptOnly.toast": "mb.core.tidyKeptOnly.toast",
  "ed.color.tidy.confirm.msg": "mb.core.tidyConfirm.msg",
  "ed.color.tidy.confirmKeep.msg": "mb.core.tidyConfirmKeep.msg",
  "ed.color.tidy.done.toast": "mb.core.tidyDone.toast",
};

/** ★V221b (■3): コアの文の口の中身（MobileEditor.coreText がこれを呼ぶ・検査も同じ関数を通す）。表にあるキーはモバイルの文・ほかは PC の文 */
export function mbCoreText(key: string, vars: Record<string, unknown> | undefined, pc: (key: string, vars?: Record<string, unknown>) => string): string {
  const mk = MB_CORE_TEXT_SWAP[key];
  return mk ? mt(mk, vars) : pc(key, vars);
}

/** ★V242 (B-7): キーボードの分だけ頁そのものが低くなったか（Android）。layoutH＝最後に決めた画面の高さ・nowH＝いまの画面の高さ。
 *  iOS はキーボードが出ても頁の高さが変わらない（見えている範囲だけが低くなる）ので false */
export function keyboardShrunkPage(layoutH: number, nowH: number): boolean {
  return layoutH - nowH > 80;
}

/**
 * ★V241b (A-185): 一度だけ動かす飾りの印（mb-anim-*）は、動き終えたら外す。残しておくと、描いている間の決まり
 *  （.mb-drawing .mb-anim-page { animation: none } ほか）が線を引き終えるたびに外れて、同じ動きがもう一度走る
 *  （コマを替えたあと、ペンを離すたびに絵が縦に縮んで戻る＝めくるの動き）。中の要素の動きの終わり（泡立ち）では外さない
 */
export function mbDropWhenDone(el: HTMLElement, cls: string): void {
  const done = (e: AnimationEvent): void => {
    if (e.target !== el) return;
    el.removeEventListener("animationend", done);
    el.removeEventListener("animationcancel", done);
    el.classList.remove(cls);
  };
  el.addEventListener("animationend", done);
  el.addEventListener("animationcancel", done);
}

/** ★V222 (■6): 確かめ画面の印のビルドだけが使う、描く画面が読む大きさの差し替え（印の無いビルドでは mbScreen が読まない＝
 *  `__MOBILE_DEVCHECK__` が false なら読む所ごと消え、この変数と下の関数も出力に残らない＝v222 [S]） */
const devOn = (): boolean => typeof __MOBILE_DEVCHECK__ !== "undefined" && __MOBILE_DEVCHECK__;
/** ★V222 (■6): 確かめ画面の印のビルドだけが呼ぶ。描く画面が読む大きさと根の大きさを替えて、区分の切り替えを起こす（null で戻す） */
export function mbDevSetScreen(w: number | null, hh: number | null, safe: SafeInsets | null = null): void {
  if (!devOn()) return;
  const devSize = w && hh ? { w, h: hh } : null;
  setScreenOverride(devSize, safe); // ★V225 (L-1): 大きさを読む 1 か所（view/screen.ts）を差し替える＝ライブラリと設定にも効く
  const root = document.querySelector(".mb-ed") as HTMLElement | null;
  if (root) {
    root.style.right = devSize ? "auto" : "";
    root.style.bottom = devSize ? "auto" : "";
    root.style.width = devSize ? `${devSize.w}px` : "";
    root.style.height = devSize ? `${devSize.h}px` : "";
  }
  window.dispatchEvent(new Event("resize"));
}

/** 左の列のツール（UI §5-2: 上から ペン・ブラシ・消しゴム・塗り・図形・文字・スポイト／移動・範囲選択・変形・歪み） */
const TOOLS: { id: Tool; labelKey: string; icon: MobileIconId; format: "panel" | "strip" | null }[] = [
  { id: "pen", labelKey: "ed.tool.pen.label", icon: "pen", format: "panel" },
  { id: "brush", labelKey: "ed.tool.brush.label", icon: "brush", format: "panel" },
  { id: "eraser", labelKey: "ed.tool.eraser.label", icon: "eraser", format: "panel" },
  { id: "fill", labelKey: "ed.tool.fill.label", icon: "fill", format: "strip" },
  { id: "shape", labelKey: "ed.tool.shape.label", icon: "shape", format: "strip" },
  { id: "text", labelKey: "ed.tool.text.label", icon: "text", format: "strip" },
  { id: "eyedrop", labelKey: "ed.tool.eyedrop.label", icon: "eyedrop", format: null },
  { id: "move", labelKey: "ed.tool.move.label", icon: "move", format: "strip" },
  { id: "select", labelKey: "ed.tool.select.label", icon: "select", format: "strip" },
  { id: "transform", labelKey: "ed.tool.transform.label", icon: "transform", format: "strip" },
  { id: "warp", labelKey: "ed.tool.warp.label", icon: "warp", format: "strip" },
];

const PEN_TEX: { key: PenTexture; labelKey: string; icon: MobileIconId }[] = [
  { key: "solid", labelKey: "ed.pen.tex.solid.title", icon: "tex-solid" },
  { key: "spray", labelKey: "ed.pen.tex.spray.title", icon: "tex-spray" },
  { key: "sand", labelKey: "ed.pen.tex.sand.title", icon: "tex-sand" },
];

/** 画面の外（作品のセッション・時計・保存の段取り）へ知らせる口 */
export interface EditorHost {
  /** 編集の印（コアの workEdited）→ セッションと時計の noteEdit */
  edited(): void;
  /** 描いている印（飾りの動きを止める・時計の書かない間） */
  drawingChanged(on: boolean): void;
  /** 線を引き終えた（時計の strokeEnded） */
  strokeEnded(): void;
  /** 保存・別名で保存・戻る（段取りは画面の側＝workScreen.ts） */
  save(): void;
  saveAs(): void;
  back(): void;
  /** ペンを使う端末と分かった（モバイルだけの設定に書く・お知らせは 1 回） */
  penDeviceDetected(): void;
  /** ログに 1 行（作品名・パス・作品の中身を書かない） */
  log(line: string): void;
  /** 保存中か（保存の札を回す・戻るは何もしない） */
  saving(): boolean;
  /** ★V225 (A-1): その他の［設定］（開く前の関所と段取りは画面の側＝workScreen.ts） */
  settings(): void;
  /** ★V253a (A-285): ［書き出し］（先に保存してから書き出しのシート。段取りは画面の側＝workScreen.ts） */
  exportWork(): void;
}

export interface MobileEditorOptions {
  /** 指で描くの値（null＝決めていない＝ペンを受けたら既定でオフ）・ペンを受けた印（モバイルだけの設定） */
  fingerDraw: boolean | null;
  penDevice: boolean;
  /** 4 本指のタップが使えるか（使えないときのお知らせの文） */
  fourFingerTap: boolean;
  /** ★V225 (S-1): 読んだ設定（入力・コマを変えるときの動き・利き手）。無ければ既定（今までの動き） */
  settings?: MobileSettings;
}

/** 開いた画面の状態（検査と確かめ画面が読む） */
export interface MobileEditorStats {
  repaints: number;
  overlayPaints: number;
}

/** ★V246f (部B・A-223): トーンの見本の 1 ドットの大きさ（物理の画素の整数 k）と、canvas の大きさ（物理の画素 px・CSS の px）。画面を持たない */
export function toneDotGeometry(dpr: number, dots: number): { k: number; px: number; css: number } {
  const d = dpr > 0 && Number.isFinite(dpr) ? dpr : 1;
  const k = Math.max(1, Math.round(d));
  const px = dots * k;
  return { k, px, css: px / d };
}
/** 見本の canvas と描き直しの手（密度が変わったら全部を描き直す） */
const toneRepaint = new WeakMap<HTMLCanvasElement, () => void>();
let toneDpr = 0;
if (typeof window !== "undefined") {
  window.addEventListener("resize", () => {
    if (toneDpr === 0 || window.devicePixelRatio === toneDpr) return;
    for (const cv of Array.from(document.querySelectorAll<HTMLCanvasElement>(".mb-tone canvas"))) toneRepaint.get(cv)?.();
  });
}

export class MobileEditor extends EditorCore<CoreCallbacks, null> {
  // ---------------- このクラスだけのもの（名前は mb で始める＝コアと重ねない） ----------------
  private mbHost: EditorHost | null = null;
  private mbRoot: HTMLElement | null = null;
  private mbEl: Record<string, HTMLElement> = {};
  private mbArt: HTMLCanvasElement | null = null;
  private mbOvPix: HTMLCanvasElement | null = null;
  private mbOvUi: HTMLCanvasElement | null = null;
  private mbRouter: InputRouter | null = null;
  private mbTap: TapManager | null = null;
  private mbInput: InputSettings = defaultInputSettings();
  private mbView: View | null = null;
  private mbBase: View | null = null;
  private mbLive = false;
  private mbCat: Category = "wide";
  /** ★V222: 部品の置き方（案内を出している間は、案内に入る前の置き方のまま）・いまの絵の倍率と位置を決めた画面・前に読んだ大きさ */
  private mbShape: Shape = "wide";
  private mbArranged = false;
  private mbViewCtx: ViewCtx | null = null;
  private mbLastSize: { w: number; h: number } | null = null;
  /** ★V242 (B-7): キーボードで低くなった頁（Android）に合わせて、狭のシートを置き直している間 */
  private mbKbSheet = false;
  /** 大きさが変わって振り分け層を止めている間（その間に終わったジェスチャーは寄せずに戻す） */
  private mbResizing = false;
  /** ★V222: まとめたボタンの最後に使ったもの（初めは範囲選択）・横で閉じて覚えたパネル（縦に戻ったら開く） */
  private mbGroupLast: Tool = GROUP_FIRST;
  private mbPanelMemo: PanelId | null = null;
  /** ★V222 (E-14): レイヤーの行を長押しから動かしている途中 */
  private mbRowDrag: RowDrag | null = null;
  private mbRowHover: { folder: string | null; timer: ReturnType<typeof setTimeout> | null } = { folder: null, timer: null };
  private mbFlip = false;
  private mbGrid = true;
  private mbMini = false;
  private mbToolsHidden = false;
  private mbPanel: PanelId | null = null;
  private mbPanelBeforeHide: PanelId | null = null;
  private mbStrip: Tool | null = null;
  private mbMore = false;
  private mbFrameBar: number | null = null;
  private mbDrawing = false;
  private mbBusy = false;
  private mbRaf = 0;
  private mbAntsTimer: ReturnType<typeof setTimeout> | null = null;
  private mbAntsPhase = 0;
  private mbSelSrc: Uint8Array | null = null;
  private mbSelOutline: SelOutline | null = null;
  private mbHover: { x: number; y: number; style: "ring" | "cross" } | null = null;
  private mbPredicted: readonly StrokeSample[] | null = null;
  private mbZoomBadgeTimer: ReturnType<typeof setTimeout> | null = null;
  private mbUndoBadgeTimer: ReturnType<typeof setTimeout> | null = null;
  private mbEatPointer = new Set<number>();
  private mbFrameDrag: { from: number; to: number } | null = null;
  /** ★V241k (A-212): 共有の AudioContext を作り直す前に止める手の登録を外す口 */
  private mbAudioReset: (() => void) | null = null;
  /** ★V245v (A-267): 再生の音の見張りを付けたか */
  private mbAudioWatched = false;
  private mbOpts: MobileEditorOptions = { fingerDraw: null, penDevice: false, fourFingerTap: true };
  private mbSize: { proj: number; real: number } | null = null;
  private mbSavePrep: string | null = null;
  private mbListeners: (() => void)[] = [];
  /** ★V223 (F-1): 画面の側で送る入れ物（下の帯のコマの帯・パネル・広げたタイムラインのフィルム）。入れ物ごとに 1 つ（惰性を止めるときの名札） */
  private mbScrollBoxes = new WeakMap<HTMLElement, ScrollBox>();
  /** ★V223 (F-4): コマの並び（下の帯のコマの帯と、広げたタイムラインのフィルム）。見えているコマだけサムネを描き、見えなくなったら canvas を手放す */
  private mbFilms: { el: HTMLElement; big: boolean; obs: IntersectionObserver | null; visible: Set<number> }[] = [];
  /** ★V223 (F-4): 広げたタイムラインの島が開いているか・縦で島の後ろに覚えたパネル・ツールを隠したときに覚えた島 */
  private mbIsland = false;
  private mbIslandMemo: PanelId | null = null;
  private mbHiddenMemo: HiddenMemo | null = null;
  private mbHiddenShape: Shape = "wide";
  /** ★V223 (F-6): ［範囲］の札 */
  private mbRange = new RangeMode();
  /** ★V223 (F-8): 色の四角を動かしている間（その間はパネルを組み直さない）・前に選んだ色相 */
  private mbColorDragging = false;
  private mbPickHue = 0;
  /** ★V223: レイヤーのメニューを出しているレイヤー（範囲が変わったら貼り付けの札の字を直す） */
  private mbLayerMenuId: string | null = null;
  /** ★V252a (A-282): レイヤーの［選択］の形（複数を選ぶ）と、行を押したときの ⌘／Ctrl／Shift */
  private mbSelecting = false;
  private mbTapMods = { ctrlOrMeta: false, shift: false, primary: false };
  private mbFloatCv = new WeakMap<object, HTMLCanvasElement>();
  private mbNarrow = false;
  private mbXformPeek = false;
  /** 範囲選択の「色を付ける」（PC は画面の側のフィールド＝モバイルも画面の側に持つ・設定へはコアの cb で知らせる） */
  private mbSelMaskShow = false;
  /** ★V225 (K・T): ハードウェアキーボードの受け手・Space を押している間・設定の画面が上に出ている間・トラックパッドとホイール */
  private mbKeys: KeyboardHandler | null = null;
  private mbKeyPreset: Preset | null = null;
  private mbSpacePan = false;
  private mbModal = false;
  private mbWheel: WheelGesture | null = null;
  /** ★V225 (P・C17): ペンのダブルタップ（前に持っていたツール・消しゴムへ切り替える前のツール・口の片付け） */
  private mbPrevTool: Tool | null = null;
  private mbBeforeEraser: Tool | null = null;
  private mbToolNow: Tool | null = null;
  private mbPencilOff: (() => void) | null = null;
  /** ★V225 (S-1・UI §3-6・§5-15): 設定「コマを変えるときの動き」「利き手」 */
  private mbFlipOn = true;
  private mbHand: Hand = "right";
  /** ★V241 (M-3): 狭（スマホ縦）のシートの形（ふつう・上へ広げた）・握りを引いている途中・いまの倍率と位置を決めたときの安全域 */
  private mbSheetMode: SheetMode = "half";
  private mbSheetPull: { y0: number; top0: number; dy: number } | null = null;
  private mbCtxSafe: SafeInsets = { top: 0, bottom: 0, left: 0, right: 0 };
  /** ★V241d (M-3・REQ_mobile_m3_phone.md v0.6 §3〜§5): スマホの置き方（狭・低）。
   *  - 開いている小窓（色・太さ）・開いている扇・まとまりごとの最後に使ったもの
   *  - いまの倍率と位置を決めた絵の場所（§3-8 の持ち越しの「前の絵の場所」）
   *  - 2 本指の 1 こま前の姿（前の姿から続ける＝§3-2）と、指を置いたときの向き・全体を見ていたか
   *  - ［全体を見る］の寄りの途中・キーボードで下のツールバーを出していない間（低） */
  private mbPop: "color" | "size" | null = null;
  private mbFan: { group: number; pts: { x: number; y: number }[]; sel: number } | null = null;
  private mbPhLast: number[] = [];
  private mbPhArea: PhoneArea | null = null;
  private mbPinch = new PhonePinch();
  private mbTween: { raf: number } | null = null;
  private mbMapCv: HTMLCanvasElement | null = null;
  private mbMapShown = false;
  /** 検査と確かめ画面の数（C12: 何もしていない 1 分間に描き直しが 0 回） */
  readonly mbStats: MobileEditorStats = { repaints: 0, overlayPaints: 0 };

  // =====================================================================================
  // 開く・閉じる（コアの openWork*・closeWork* を PC と同じ順で呼ぶ）
  // =====================================================================================

  /** ★開く。PC の mount と同じ順: openWorkStart → openWorkReset → openWorkPlayAndFloat → openWorkSelection → openWorkPointer →
   *  （画面を組む・refreshAll）→ openWorkNotice → openWorkClean → openWorkSweepSoon */
  mbOpen(root: HTMLElement, project: EditorCore["project"], cb: CoreCallbacks, host: EditorHost, opts: MobileEditorOptions): void {
    this.mbHost = host;
    this.mbOpts = opts;
    this.mbInput = opts.settings ? inputSettingsFrom(opts.settings) : { ...defaultInputSettings(), fingerDraw: opts.fingerDraw };
    this.mbFlipOn = opts.settings ? opts.settings.flipPage : true;
    this.mbHand = opts.settings ? opts.settings.hand : "right";
    this.openWorkStart(project);
    this.openWorkReset(project, cb);
    this.openWorkPlayAndFloat();
    this.mbFlip = false;
    this.mbGrid = true; // ピクセル格子は開き直すとオン（PC と同じく保存しない）
    this.mbToolsHidden = false;
    this.mbPanel = null;
    this.mbStrip = null;
    this.mbMore = false;
    this.mbPanelMemo = null;
    this.mbIsland = false;
    this.mbIslandMemo = null;
    this.mbHiddenMemo = null;
    this.mbRange = new RangeMode();
    this.mbColorDragging = false;
    this.mbLayerMenuId = null;
    this.mbSelecting = false;
    this.mbTapMods = { ctrlOrMeta: false, shift: false, primary: false };
    this.mbGroupLast = GROUP_FIRST;
    this.mbSheetMode = "half";
    this.mbSheetPull = null;
    this.mbPop = null;
    this.mbFan = null;
    this.mbPhLast = [];
    this.mbPhArea = null;
    this.mbPinch.abort();
    this.mbStopTween();
    this.mbMapShown = false;
    this.mbPrevTool = null;
    this.mbBeforeEraser = null;
    this.mbToolNow = null;
    this.mbArranged = false;
    this.mbView = null;
    this.mbViewCtx = null;
    this.mbLastSize = null;
    this.mbKbSheet = false;
    this.openWorkSelection();
    this.mbBuild(root);
    this.openWorkPointer();
    this.bindHistory();
    this.mbLayout();
    this.refreshAll();
    this.historyChanged();
    this.updateToolButtons(); // 開いたときの道具・太さ・色の印
    this.openWorkNotice();
    this.openWorkClean();
    this.openWorkSweepSoon();
    this.mbRaf = requestAnimationFrame(this.mbTick);
  }

  /** ★閉じる。PC の unmount と同じ順: closeWorkStart → closeWorkSleep → closeWorkPending（選択の帯を隠す前）→ closeWorkWarp → closeWorkEnd。
   *  描いている途中なら、先に振り分け層で確定する（interrupt） */
  mbClose(): void {
    if (!this.mounted) return;
    this.mbRouter?.interrupt();
    this.mbTap?.cancelAll();
    this.mbEatPointer.clear();
    this.mbStopTween();
    setGlobalRouteHook(null);
    // ★V241k: 作り直す前に止める手を外す・眠ったコマの絵を描く順番を捨てる
    this.mbAudioReset?.();
    this.mbAudioReset = null;
    this.mbWakeQ = [];
    if (this.mbWakeLater != null) window.clearTimeout(this.mbWakeLater);
    this.mbWakeLater = null;
    this.closeWorkStart();
    this.closeWorkSleep();
    this.closeWorkPending();
    this.mbStopAnts();
    this.mbCloseEverything();
    this.mbRowDragEnd(true);
    this.closeWorkWarp();
    for (const off of this.mbListeners.splice(0)) off();
    cancelAnimationFrame(this.mbRaf);
    this.mbFilmDisconnect();
    this.mbRoot?.replaceChildren();
    this.mbRoot?.removeAttribute("data-own-input");
    if (this.mbRoot) this.mbRoot.inert = false;
    this.mbRoot?.classList.remove("mb-ed", "mb-tools-hidden", "mb-drawing", "mb-busy", "mb-muted", "mb-waiting", "mb-shape-wide", "mb-shape-medium", "mb-shape-narrow", "mb-shape-low", "mb-phone-shape", "mb-sheet-open", "mb-sheet-full", "mb-view-in-more", "mb-tier-1", "mb-tier-2", "mb-tier-3", "mb-island-open", "mb-kb-low", "mb-cam-left", "mb-cam-right");
    document.documentElement.classList.remove("mb-medium", "mb-phone", "mb-phone-low"); // ★V241b (レビューの指摘 2): 低の印も外す（ライブラリのお知らせの上端を戻す）
    document.documentElement.style.removeProperty("--mb-toast-top");
    this.mbRoot = null;
    this.mbEl = {};
    this.mbArt = this.mbOvPix = this.mbOvUi = null;
    this.mbRouter = null;
    this.mbTap = null;
    this.mbWheel?.drop();
    this.mbWheel = null;
    this.mbKeys = null;
    this.mbPencilOff?.();
    this.mbPencilOff = null;
    this.mbSpacePan = false;
    this.mbModal = false;
    this.closeWorkEnd();
  }

  // ---------------- 外（workScreen）から使う口 ----------------

  /** ★V225 (S-3): 設定を当てる（設定の画面で変えた・戻った）。入力の設定はその場で振り分け層に効く（次の接触から）。
   *  描き味の「筆圧で太さ」は設定に保存しない（ツールの設定のスイッチのまま） */
  mbApplySettings(s: MobileSettings): void {
    this.mbInput = { ...inputSettingsFrom(s), pressure: this.mbInput.pressure };
    this.mbFlipOn = s.flipPage;
    if (this.mbHand !== s.hand) {
      this.mbHand = s.hand;
      if (this.mbRoot && this.mbArranged) {
        this.mbArrange();
        this.mbPlace();
      }
    }
  }
  /** ★V225 (P・C17): ペンのダブルタップ（OS の設定の字を受けて、決まり〔ios/pencilTap.ts〕のとおりに） */
  private mbPencilTap(action: string): void {
    if (!this.mounted || !this.mbRoot) return;
    const d = pencilTapDo(action, {
      tool: this.tool,
      prevTool: this.mbPrevTool,
      beforeEraser: this.mbBeforeEraser,
      drawing: this.mbDrawing,
      blocked: this.mbModal || this.mbNarrow || this.mbBusy || dialogOpen(),
    });
    this.mbHost?.log(`[V225] pencil-tap action=${/^[a-zA-Z]{1,24}$/.test(action) ? action : "bad"} do=${d ? d.kind : "none"}`);
    if (!d) return;
    if (d.kind === "colorPanel") {
      if (this.mbPanel !== "color") this.mbOpenPanel("color");
      return;
    }
    this.runCoreCommand(`tool.${d.tool}`);
  }
  /** 確かめ画面の印のビルド: いまのツール（キーボードの記録に添える） */
  mbDevTool(): string {
    return this.tool;
  }
  /** 確かめ画面の印のビルド: 再生・太さ・倍率と位置・手のひら（キーボードとホイールの記録に添える） */
  mbDevKeyState(): string {
    const v = this.mbView;
    return `playing=${this.playing ? 1 : 0} size=${this.penSize} zoom=${v ? v.scale : 0} at=${v ? `${Math.round(v.x)},${Math.round(v.y)}` : ""} rot=${v ? v.rotationDeg : 0} hidden=${this.mbToolsHidden ? 1 : 0}`;
  }
  /** 確かめ画面の印のビルド: ネイティブの受け口が付いているか */
  mbPencilAttached(): boolean {
    return pencilTapAttached();
  }

  /** ★V225 (K): キーボードの割り当て（PC のプリセット。設定の画面で替えたときも同じ入口） */
  mbSetKeyPreset(p: Preset): void {
    this.mbKeyPreset = p;
    this.mbKeys?.setPreset(p);
  }
  /** ★V225 (S-3・K): 設定の画面が上に出ている間（キーボードのコマンドを効かせない・押しっぱなしの状態は畳む） */
  mbSetModal(on: boolean): void {
    this.mbModal = on;
    // 下の描く画面は、読み上げとフォーカスの行き先から外す（見た目は設定の画面が全面を覆う）
    if (this.mbRoot) this.mbRoot.inert = on;
    if (on) {
      this.mbKeys?.reset();
      this.mbWheel?.end();
    }
  }
  /** ★V225 (K): コアが受けないコマンド（表は input/keyboard.ts の MOBILE_COMMANDS。名前はその表の do） */
  private mbRunCommand(id: CommandId): void {
    if (this.runCoreCommand(id)) {
      this.mbSyncPhTools(); // ★V241d: キーボードで透かすを切り替えたときも、スマホの透かすの印を合わせる
      // 手のひらに持ち替えた（H）: 画面のツールの列はどれも選ばれていない形になる（updateToolButtons が印を外す）
      return;
    }
    switch (MOBILE_COMMANDS[id] ?? null) {
      case "save":
        this.mbHost?.save();
        break;
      case "saveAs":
        this.mbHost?.saveAs();
        break;
      case "settings":
        this.mbHost?.settings();
        break;
      case "export":
        this.mbHost?.exportWork();
        break;
      case "wobble":
        void this.mbWobbleAsk();
        break;
      case "loop":
        this.toggleLoop();
        if (this.mbIsland) this.mbRenderIslandHead();
        break;
      case "zoomIn":
        this.mbZoomStep(+1);
        break;
      case "zoomOut":
        this.mbZoomStep(-1);
        break;
      case "rotate":
        this.mbRotateStep();
        break;
      case "flip":
        this.mbFlip = !this.mbFlip;
        this.mbApplyView(false);
        if (this.mbPanel === "view") this.mbRenderPanel();
        break;
      case "peek":
        if (this.xformActive) this.mbPeek(true);
        break;
      case "eraserHold":
        // ★V232 (A-145): PC の runCommand と同じコアの口（離すのは keyboard.ts の eraserHoldRelease）
        this.eraserHoldStart(this.mbKeys?.pendingKey() ?? null);
        break;
      case "mini":
        this.mbMini = !this.mbMini;
        if (this.mbPanel === "view") this.mbRenderPanel();
        break;
      case "focus":
        this.mbToggleTools();
        break;
    }
  }
  /** ★V225 (K): 倍率を 1 段（寄る刻み＝1 ÷ dpr）。見える範囲の真ん中を中心に・fit より下げない・×32 まで（寄せ方は指を離したときと同じ道） */
  private mbZoomStep(dir: 1 | -1): void {
    const v = this.mbView;
    if (!v || this.mbNarrow || this.mbLive) return;
    const dpr = this.mbDpr();
    const vis = this.mbGeo()?.vis ?? null;
    if (!vis) return;
    const center = { x: vis.x + vis.w / 2, y: vis.y + vis.h / 2 };
    // ★V241d (§3-9): スマホは自由な倍率なので、1 段は 1.25 倍（絵の場所の真ん中を中心に・範囲は 2 本指と同じ決まり・寄せない）
    const target = this.mbPh() ? v.scale * (dir > 0 ? 1.25 : 0.8) : v.scale + dir / dpr;
    this.mbGesture({ phase: "start", center, pan: { dx: 0, dy: 0 }, scale: 1, rotationDeg: 0 });
    this.mbGesture({ phase: "end", center, pan: { dx: 0, dy: 0 }, scale: target / v.scale, rotationDeg: 0 });
  }
  /** ★V225 (K): 表示を 90° 回す（PC の回転のボタンと同じ 4 方向。見える範囲の真ん中を軸に） */
  private mbRotateStep(): void {
    const v = this.mbView;
    if (!v || this.mbNarrow || this.mbLive) return;
    const vis = this.mbGeo()?.vis ?? null;
    if (!vis) return;
    const center = this.mbCenter(v);
    this.mbGesture({ phase: "start", center, pan: { dx: 0, dy: 0 }, scale: 1, rotationDeg: 0 });
    this.mbGesture({ phase: "end", center, pan: { dx: 0, dy: 0 }, scale: 1, rotationDeg: 90 });
  }
  /** ★V225 (K): Esc の、画面の側の分（PC の onKeyDown の Esc の頭: 帯を畳む・行やコマを運んでいる途中をやめる）。受けたら true */
  private mbEscapeUi(): boolean {
    if (this.mbRowDrag) {
      this.mbRowDragEnd(true);
      return true;
    }
    if (this.mbFrameDrag) {
      this.mbFrameDrop(true);
      return true;
    }
    if (this.mbTransientOpen()) {
      this.mbCloseTransient();
      this.mbSyncGroup();
      return true;
    }
    // ★V252a: レイヤーの［選択］の形を終える（変形の途中は、まず変形の Esc）
    if (this.mbSelecting && !this.xformActive && !this.cornerActive) {
      this.mbEndSelect();
      return true;
    }
    return false;
  }
  /** キーの出来事を受け手の形へ（入力欄の中か・ボタンにフォーカスがあるか） */
  private mbKeyLike(e: KeyboardEvent): KeyEventLike {
    const el = e.target as HTMLElement | null;
    const tag = el && typeof el.tagName === "string" ? el.tagName : "";
    return {
      key: e.key,
      code: e.code,
      repeat: e.repeat,
      shiftKey: e.shiftKey,
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      isComposing: e.isComposing,
      keyCode: e.keyCode,
      textEntry: tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || el?.isContentEditable === true,
      onButton: !!el?.closest?.("button, a"),
      preventDefault: () => e.preventDefault(),
    };
  }

  /** ★V225 (N): 配色を替えた。変数から色を読んで描いている所（ツールの設定のトーンの見本・レイヤーの絵の縁など）を描き直す。
   *  絵（作品の色）は配色を読まないので描き直さない（U-10） */
  mbThemeChanged(): void {
    if (!this.mbRoot) return;
    if (this.mbPanel) this.mbRenderPanel();
    if (this.mbStrip) this.mbRestrip();
    this.mbPaintUi();
  }
  /** ★V225 (S-3): 設定を開く前の関所（変形の途中なら開かない＝コアの xformGuard と同じ知らせ。文字の下書きは確定する） */
  mbSettingsBlocked(): boolean {
    return this.xformGuard();
  }

  /** パネル・帯・メニューを閉じる（保存の画面や確認を出す前）。
   *  ★V222 (E-4): 縦では一時的に開くもの（帯・一覧・その他・コマの帯）だけを閉じる（縦のパネルは保存しても開いたまま） */
  mbCloseAll(): void {
    this.mbCloseOverlays();
  }
  /** ★V226 (B-1): Android の戻るボタンで 1 つ閉じる（順の決まりは android/backRules.ts の editorCloseTarget）。
   *  今ある閉じ方をそのまま呼ぶ（Esc・同じボタン・⌄ と同じ道。縦のパネルと島は外を押しても閉じない決まり〔E-4〕のまま＝戻るボタンは閉じる操作）。
   *  描いている途中・変形の途中・重い処理の間は何もしない（"busy"）。閉じるものが無ければ "none"（＝画面の［戻る］の道へ） */
  mbBackClose(): EditorClose {
    const target = editorCloseTarget({
      touching: this.mbDrawing || this.mbLive || this.mbRowDrag !== null || this.mbFrameDrag !== null,
      transforming: this.xformActive || this.cornerActive,
      heavy: this.busyKind !== "" || this.mbHost?.saving() === true,
      transient: this.mbTransientOpen(),
      selecting: this.mbSelecting,
      panel: this.mbPanel !== null,
      island: this.mbIsland,
    });
    if (target === "busy" || target === "none") return target;
    if (target === "transient") {
      this.mbCloseTransient();
      this.mbSyncGroup();
    } else if (target === "select") this.mbEndSelect();
    else if (target === "panel") this.mbClosePanel();
    else this.mbToggleIsland();
    return "closed";
  }
  /** 振り分け層（裏に回る・閉じる・替えるで interrupt） */
  mbInterrupt(): void {
    this.mbRouter?.interrupt();
    this.mbTap?.cancelAll();
    this.mbEatPointer.clear();
  }

  /** ★V234 (A-169): 裏に回るとき。手のひらの取り消しを待っている線を確定してから（振り分け層の finishForBackground）、mbInterrupt と同じ */
  async mbFinishForBackground(): Promise<void> {
    await this.mbRouter?.finishForBackground();
    this.mbInterrupt();
  }
  /** コアの「別の操作を始めた」（1 ドット動かすのまとめと全レイヤーの束を確定） */
  mbOtherOperation(): void {
    this.otherOperationStarted();
  }
  mbDrawingNow(): boolean {
    return this.mbDrawing;
  }
  mbAutosaveBlocked(): boolean {
    return this.autosaveBlocked();
  }
  mbAutosaveMark(): { hist0: number } {
    return this.autosaveMark();
  }
  mbChangedSince(m: { hist0: number }): boolean {
    return this.autosaveChangedSince(m);
  }
  /** ★V221b: 裏に回る便の印と「捨てる」（コアの backgroundMark・backgroundChangedSince） */
  mbBackgroundMark(): BackgroundMark {
    return this.backgroundMark();
  }
  mbBackgroundChangedSince(m: BackgroundMark): boolean {
    return this.backgroundChangedSince(m);
  }
  mbMounted(): boolean {
    return this.mounted;
  }
  mbSaveBlocked(): boolean {
    return this.saveBlocked();
  }
  mbLeaveBlocked(): boolean {
    return this.leaveBlocked();
  }
  /** 写す前の見積り（コアの prepareSnapshot＝眠らせて見積もる。断ったらコアが知らせ済み） */
  async mbPrepareSnapshot(): Promise<boolean> {
    return (await this.prepareSnapshot()) !== null;
  }
  mbFrameIndex(): number {
    return this.frameIndex;
  }
  /** ★V253a (A-285): 書き出しのシートを出す前に再生を止める（音声のシートと同じ: ⏸ した位置も捨てる） */
  mbStopPlayback(): void {
    if (this.playing) this.stopPlayback();
    this.playPaused = null;
    this.playEnded = null;
  }
  /** ★V253a: 書き出しがコマを起こして読む間は、裏の片づけ（眠り）を止める（コアの holdSweep／releaseSweep・必ず対で） */
  mbHoldSweep(): Promise<void> | null {
    return this.holdSweep();
  }
  mbReleaseSweep(): void {
    this.releaseSweep();
  }
  /** 広でない大きさ（決-20）の案内が出ているか */
  mbIsNarrow(): boolean {
    return this.mbNarrow;
  }
  /** 確かめ画面の印のビルドだけが読む: 部品の位置（重ねた比べ・■6）。区分・倍率・主な部品の矩形（pt） */
  mbDebugLayout(): string {
    const r = (k: string) => {
      const e = this.mbEl[k];
      if (!e) return `${k}=-`;
      const b = e.getBoundingClientRect();
      return `${k}=${Math.round(b.left)},${Math.round(b.top)},${Math.round(b.width)},${Math.round(b.height)}`;
    };
    const v = this.mbView;
    const q = (sel: string) => {
      const e = this.mbRoot?.querySelector(sel);
      if (!e) return `${sel}=-`;
      const b = e.getBoundingClientRect();
      return `${sel}=${Math.round(b.left)},${Math.round(b.top)},${Math.round(b.width)},${Math.round(b.height)}`;
    };
    return [q(".mb-left .mb-tool"), q(".mb-col-sep"), q(".mb-size"), q(".mb-col-head"), q(".mb-bar .mb-bb"), q(".mb-toolrow .mb-tool"), q(".mb-top .mb-bb"), `cat=${this.mbCat}`, `shape=${this.mbShape}`, `narrow=${this.mbNarrow}`, `frame=${this.frameIndex}`, `hist=${this.history.mutations}`, `sel=${this.selMask ? 1 : 0}`, `xform=${this.xformActive ? 1 : 0}`, `float=${this.floatBuf ? `${this.floatBuf.ox + this.xform.tx},${this.floatBuf.oy + this.xform.ty}` : "-"}`, `text=${this.textDraft ? `${this.textDraft.x},${this.textDraft.y}` : "-"}`, `open=${this.mbPanel ?? "-"}/${this.mbStrip ?? "-"}/${this.mbPanelMemo ?? "-"}`, `island=${this.mbIsland ? 1 : 0}/${this.mbIslandMemo ?? "-"}`, `range=${this.mbRange.on ? 1 : 0}/${this.rangeSel ? `${this.rangeSel.a}-${this.rangeSel.b}` : "-"}`, `tier=${wideTier(this.mbScreen().h) ?? "-"}`, r("island"), r("tlHead"), r("tlFilm"), q(".mb-island .mb-fr"), `hidden=${this.mbToolsHidden ? 1 : 0}`, v ? `view=${v.scale},${v.x},${v.y},${v.rotationDeg}` : "view=-", r("back"), r("left"), r("file"), r("sizes"), r("panels"), r("bar"), r("pic"), r("panel"), r("strip"), r("menu"), r("top"), r("toolrow"), r("groupWrap"), r("list"), r("save"), r("play"), r("hide"), r("zoomBadge"), r("frameBar"), r("phTop"), r("phBottom"), r("phTools"), r("phZoom"), r("phMap"), r("phShow"), r("phPop"), `sheet=${this.mbPanel ? this.mbSheetMode : "-"}`, `pop=${this.mbPop ?? "-"}`, `fan=${this.mbFan ? this.mbFan.group : "-"}`, `view=${this.mbView ? [this.mbView.scale, this.mbView.x, this.mbView.y, this.mbView.rotationDeg].map((n) => Math.round(n * 1000) / 1000).join("/") : "-"}`, `cam=${cameraSide() ?? "-"}`, `safe=${Object.values(safeInsets()).join(",")}`].join(" ");
  }

  /** ★V223 (■6): 確かめ画面の印のビルドだけが読む: 本物のタッチのあとの様子（コマ・履歴の数・入れ物の送り・すべらせた行・コマの帯・色の数。作品の中身は書かない） */
  mbDebugTouch(): string {
    const E = this.mbEl;
    return [`frame=${this.frameIndex}`, `frames=${this.project.frames.length}`, `hist=${this.history.mutations}`, `film=${Math.round(E.film?.scrollLeft ?? -1)}`, `tl=${Math.round(E.tlFilm?.scrollLeft ?? -1)}/${Math.round((E.tlFilm?.scrollWidth ?? 0) - (E.tlFilm?.clientWidth ?? 0))}`, `panel=${Math.round(E.panel?.scrollTop ?? -1)}`, `swiped=${this.mbRoot?.querySelectorAll(".mb-lrow.mb-swiped").length ?? 0}`, `framebar=${this.mbFrameBar ?? "-"}`, `layers=${this.project.layerDefs.map((l) => l.id.slice(-3)).join("")}`, `colors=${this.project.colorTable.length}`, `color=${this.colorHex || "clear"}`, `favs=${this.favoriteColors.length}`, `open=${this.mbPanel ?? "-"}/${this.mbStrip ?? "-"}`, `sleep=${this.sleepOn ? 1 : 0}/${this.project.frames.filter((f) => frameHasAsleep(f)).length}/${this.project.frames[this.frameIndex] && frameHasAsleep(this.project.frames[this.frameIndex]) ? 1 : 0}`, `kb=${this.mbLastSize?.h ?? "-"}/${this.mbScreen().h}/${Math.round(window.visualViewport?.height ?? -1)}/${(document.activeElement as HTMLElement | null)?.className?.toString().split(" ")[0] || document.activeElement?.tagName || "-"}/${this.mbEl.panel?.style.transform || "-"}`, `thumbs=${this.mbFilms.map((v) => `${v.visible.size}:${v.el.querySelectorAll("canvas").length}`).join(",")}`].join(" ");
  }

  /** 確かめ画面の印のビルドだけが呼ぶ: 倍率と回転を決めて置く（■6 の拡大の写し）。寄る決まり（settle）を通す＝止まったときと同じ */
  mbDevZoom(scale: number, rotationDeg: number, at?: { x: number; y: number }): void {
    // ★V241d: スマホは自由な倍率のまま置く（寄せない）。at＝絵の中身の左上（画面の座標）を決めて置く（格子を写しから測るとき）。範囲の決まりは当てる
    const area = this.mbArea();
    if (area) {
      const dpr = this.mbDpr();
      this.mbStopTween();
      const c = { x: area.x + area.w / 2, y: area.y + area.h / 2 };
      const v0: View = at ? { scale, x: at.x, y: at.y, rotationDeg } : viewFromCenter(c, scale, rotationDeg);
      this.mbView = phoneRelease(phoneClamp(v0, area, dpr), area, dpr);
      this.mbApplyView(false);
      return;
    }
    const geo = this.mbGeo();
    if (!geo) return;
    const o = geo.open;
    const c = this.mbCenter(o);
    const live: View = { scale, rotationDeg, x: 0, y: 0 };
    const lc = this.mbCenter(live);
    live.x = c.x - lc.x;
    live.y = c.y - lc.y;
    this.mbView = settleGeo(live, c, geo);
    this.mbApplyView(false);
    this.mbShowZoomBadge(false);
  }


  /** ★V241d (部E): 確かめ画面の印のビルドだけが呼ぶ。スマホの格子を写しから測るための姿を順に置く（i＝0 から・−1 で全体へ戻して絵を描き直す）。
   *  倍率は 5 つ（×8 ちょうど・幅が物理画素で奇数＝境目が画素の真ん中に来る・幅の小数が 0.5・×20 の半端・×31.7）× 場所は 3 つ（絵の左上・真ん中・右下）。
   *  絵の代わりに 1 ドットの市松を見せる（見せるだけ＝作品は変えない。次に絵を描き直すと元に戻る）。返すのは記録に書く 1 行（倍率と絵の箱） */
  mbDevGrid(i: number): string {
    const area = this.mbArea();
    if (!area || !this.mbArt) return "grid: not phone";
    if (i < 0) {
      this.mbGrid = true;
      this.mbView = phoneFit(area, 0, this.mbDpr());
      this.mbApplyView(false);
      this.renderCanvas();
      return "grid: reset";
    }
    const dpr = this.mbDpr();
    const unit = W * dpr;
    // i が 100 以上: 補間（中間の色）が入っていないかを見る姿。格子を切って、全体・×4.3・×8.6・×17.4（絵の真ん中）
    const blend = i >= 100;
    if (blend) this.mbGrid = false;
    const scales = blend ? [phoneFit(area, 0, dpr).scale, 4.3, 8.6, 17.4] : [8, (unit * 8 + 1) / unit, (Math.round(unit * 12.3) + 0.5) / unit, 20.013, 31.7];
    const s = blend ? scales[(i - 100) % scales.length] : scales[Math.floor(i / 3) % scales.length];
    const where = blend ? "c" : ["tl", "c", "br"][i % 3];
    const cx = area.x + area.w / 2;
    const cy = area.y + area.h / 2;
    const off = 0.3 / dpr;
    const at = where === "tl" ? { x: cx - 3.5 * s + off, y: cy - 3.5 * s + off } : where === "c" ? { x: cx - (W * s) / 2 + off, y: cy - (H * s) / 2 + off } : { x: cx - W * s + 3.5 * s + off, y: cy - H * s + 3.5 * s + off };
    if (blend && i % 4 === 0) {
      // 全体は、全体の姿そのもの（位置を物理画素へ丸めた姿）
      this.mbView = phoneFit(area, 0, dpr);
      this.mbApplyView(false);
    } else this.mbDevZoom(s, 0, at);
    const ctx = this.mbArt.getContext("2d");
    if (ctx) {
      const img = ctx.createImageData(W, H);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const v = (x + y) % 2 ? 255 : 0;
          const o = (y * W + x) * 4;
          img.data[o] = img.data[o + 1] = img.data[o + 2] = v;
          img.data[o + 3] = 255;
        }
      ctx.putImageData(img, 0, 0);
    }
    const b = this.mbBoxNow();
    return `grid i=${i} s=${s} at=${where} dpr=${dpr} box=${b ? [b.x, b.y, b.w, b.h].join(",") : "-"} area=${[area.x, area.y, area.w, area.h].join(",")} gridOn=${this.mbGrid ? 1 : 0}${b?.lag ? ` lag=${b.lag.x} lagY=${b.lag.y}` : ""}`;
  }

  /** 確かめ画面の印のビルドだけが呼ぶ: 言語を替えたあとに画面を組み直す（7 言語の数え・■6） */
  mbDevRebuild(): void {
    const root = this.mbRoot;
    if (!root) return;
    for (const off of this.mbListeners.splice(0)) off();
    cancelAnimationFrame(this.mbRaf);
    this.mbFilmDisconnect();
    this.mbBuild(root);
    this.mbLayout();
    this.refreshAll();
    this.historyChanged();
    this.updateToolButtons();
    this.mbRaf = requestAnimationFrame(this.mbTick);
  }

  /** 確かめ画面の印のビルドだけが呼ぶ: 状態ごとに、文字が切れた・はみ出した要素と横スクロールを数える（7 言語の数え・■6）。
   *  数えるのは「中身が箱より 1px を超えて広い／高い」要素（札の名前が札の外へ出るのを許した .mb-tool-name は、島の余白〔6〕の中なら数えない） */
  mbDevOverflow(): { state: string; n: number; items: string[] }[] {
    const out: { state: string; n: number; items: string[] }[] = [];
    const count = (state: string) => {
      const items: string[] = [];
      const scan = (rootEl: Element | null) => {
        if (!rootEl) return;
        rootEl.querySelectorAll("*").forEach((el) => {
          const e = el as HTMLElement;
          if (!e.offsetParent && getComputedStyle(e).position !== "fixed") return;
          if (e instanceof HTMLCanvasElement || e.tagName === "svg" || e.closest("svg")) return;
          let ow = e.scrollWidth - e.clientWidth;
          let oh = e.scrollHeight - e.clientHeight;
          if (ow <= 1 && oh <= 1) return;
          // ★V223: 当たりを広げる ::before（札の外へ出る・字は切れていない）の分は数えない
          const hit = getComputedStyle(e, "::before");
          if (hit.content !== "none" && hit.position === "absolute") {
            ow -= Math.max(0, -(parseFloat(hit.right) || 0));
            oh -= Math.max(0, -(parseFloat(hit.bottom) || 0));
            if (ow <= 1 && oh <= 1) return;
          }
          // ★V223: 色相の縦棒のつまみ（幅 34）は棒（幅 28）より広い＝ボードのとおり。字ではないので数えない
          //  縦の色のパネルの列（mb-ccol・mb-ccols）は、そのつまみ（右へ 3）と色の値の欄の当たり（下へ 5）の分だけ超える。中の字は 1 つずつ数えている
          if (e.classList.contains("mb-cp") || e.classList.contains("mb-cp-huebox")) return;
          if ((e.classList.contains("mb-ccol") || e.classList.contains("mb-ccols")) && ow <= 3 && oh <= 5) return;
          // ★V223: コマの並びは横に送るもの（コマが多ければ必ず幅を超える）。横の超えは数えない
          if (e.classList.contains("mb-film")) return;
          if (e.classList.contains("mb-panel") || e.classList.contains("mb-strip") || e.classList.contains("mb-list") || e.classList.contains("mb-film") || e.classList.contains("mb-albums") || e.classList.contains("mb-dialog")) {
            if (ow > 1) {
              // 縦に流れるのは許す（パネルの中だけ縦に送る）。はみ出した子も 1 つ書く（直す所を探すため）
              const right = e.getBoundingClientRect().right - 12;
              const kid = [...e.querySelectorAll("*")].find((k) => k.getBoundingClientRect().right > right + 1) as HTMLElement | undefined;
              items.push(`${e.className.split(" ")[0]}:w+${ow}<${kid ? `${kid.tagName.toLowerCase()}.${String(kid.className).split(" ")[0]}` : "?"}`);
            }
            return;
          }
          if (e.classList.contains("mb-tool-name")) {
            const r = e.getBoundingClientRect();
            const col = e.closest(".mb-col, .mb-toolrow, .mb-file, .mb-gcards")?.getBoundingClientRect();
            if (col && r.left >= col.left + 3 && r.right <= col.right - 3) return;
          }
          if (e.clientWidth === 0 && e.clientHeight === 0) return;
          items.push(`${e.tagName.toLowerCase()}.${String(e.className).split(" ")[0]}:${(e.textContent ?? "").slice(0, 16)}:w+${ow},h+${oh}`);
        });
      };
      scan(this.mbRoot);
      scan(document.getElementById("mb-layer"));
      const hs = document.documentElement.scrollWidth - realScreenWidth();
      if (hs > 1) items.push(`hscroll+${hs}`);
      out.push({ state, n: items.length, items });
    };
    count("01");
    const phone = isPhone(this.mbShape); // ★V241b: 低も狭と同じ形（パネルにその他・太さの島・帯はツールのパネルの中）
    for (const p of (phone ? ["color", "layer", "toolset", "view", "more"] : ["color", "layer", "toolset", "view"]) as PanelId[]) {
      this.mbOpenPanel(p);
      count(`panel:${p}`);
      this.mbCloseEverything();
    }
    // ★V241d: スマホの色と太さの小窓
    if (phone) {
      for (const k of ["color", "size"] as const) {
        this.mbTogglePop(k);
        count(`pop:${k}`);
        this.mbCloseEverything();
      }
    }
    const tool0 = this.tool;
    // ★V222: 変形の帯（縦は一覧）も数える（中身は変形していなくても組める）
    for (const tl of ["fill", "shape", "select", "warp", "move", "text", "transform"] as Tool[]) {
      this.runCoreCommand(`tool.${tl}`);
      this.mbOpenStrip(tl);
      count(`${phone ? "sheet" : this.mbShape === "medium" && isGroupTool(tl) ? "list" : "strip"}:${tl}`);
      this.mbCloseEverything();
    }
    this.runCoreCommand(`tool.${tool0}`);
    if (!phone) {
      this.mbToggleMore();
      count("menu");
      this.mbCloseEverything();
    }
    // ★V223 (■6): 広げたタイムライン（ふつう・［範囲］オンで範囲あり）・フルカラーの色のパネル・横の詰め方の段 1〜3
    const island0 = this.mbIsland;
    const memo0 = this.mbIslandMemo;
    if (!island0) this.mbSetIsland(true);
    count("island");
    this.mbRange.toggle(this.mbRangeOps());
    this.rangeSel = { a: 0, b: Math.min(2, this.project.frames.length - 1) };
    this.mbRenderIslandHead();
    this.updateFilmSelection();
    count("island:range");
    this.mbRange.toggle(this.mbRangeOps());
    this.mbRenderIslandHead();
    this.updateFilmSelection();
    if (!island0) this.mbSetIsland(false);
    this.mbIslandMemo = memo0;
    const mode0 = this.project.colorMode;
    this.project.colorMode = "fullcolor"; // 数えの間だけ（作品には残さない）
    this.mbOpenPanel("color");
    count("panel:color:full");
    this.project.colorMode = mode0;
    this.mbCloseEverything();
    if (this.mbShape === "wide") {
      for (const n of [1, 2, 3]) {
        for (const k of [1, 2, 3]) this.mbRoot?.classList.toggle(`mb-tier-${k}`, k === n);
        count(`tier:${n}`);
      }
      this.mbArrange();
    }
    this.mbEl.narrow.hidden = false;
    count("narrow");
    this.mbEl.narrow.hidden = !this.mbNarrow;
    return out;
  }

  /** ★V223 (■6): 確かめ画面の印のビルドだけが呼ぶ: 小窓と名前の欄の島を出す（7 言語の数え。閉じるのは呼ぶ側） */
  mbDevAsk(kind: "addFrames" | "wobble" | "rename"): void {
    if (kind === "addFrames") void this.mbAddFramesAsk();
    else if (kind === "wobble") void this.mbWobbleAsk();
    else void askName({ title: mt("mb.layer.rename.btn"), label: t("ed.layer.name.msg"), value: this.project.layerDefs[0]?.name ?? "", okLabel: mt("mb.rename.ok.btn") });
  }

  /** 重い処理の最中か（busyStarted〜busyEnded） */
  mbIsBusy(): boolean {
    return this.mbBusy;
  }

  // =====================================================================================
  // 画面を組む
  // =====================================================================================

  private mbBuild(root: HTMLElement): void {
    this.mbRoot = root;
    root.replaceChildren();
    root.classList.add("mb-ed");
    root.setAttribute("data-own-input", ""); // 描く画面の中の出来事は自分で振り分け層に通す（ui/globalInput.ts は見ない）
    const E = this.mbEl;
    // 絵の地（斜線）と絵
    E.stage = h("div", "mb-stage");
    E.pic = h("div", "mb-pic");
    this.mbArt = document.createElement("canvas");
    this.mbArt.className = "mb-art";
    this.mbArt.width = W;
    this.mbArt.height = H;
    this.mbOvPix = document.createElement("canvas");
    this.mbOvPix.className = "mb-ovpix";
    this.mbOvPix.width = W;
    this.mbOvPix.height = H;
    E.pic.append(this.mbArt, this.mbOvPix);
    this.mbOvUi = document.createElement("canvas");
    this.mbOvUi.className = "mb-ovui";
    E.stage.append(E.pic, this.mbOvUi);
    root.append(E.stage);

    // 戻る
    E.back = btn("mb-back mb-ui mb-round", mt("mb.back.btn"), () => this.mbHost?.back(), icon("chev-left", 24));
    // 左の列（ツール 11）
    E.left = h("div", "mb-col mb-left mb-ui");
    E.leftSep = h("div", "mb-col-sep");
    TOOLS.forEach((d, i) => {
      if (i === 7) E.left.append(E.leftSep);
      const name = t(d.labelKey);
      const b = btn(`mb-tool${d.format ? " mb-has-format" : ""}`, name, () => this.mbToolTap(d.id), icon(d.icon, 22), txt("mb-tool-name", name));
      b.dataset.tool = d.id;
      E.left.append(b);
    });
    // ★V222 (UI §5-11): 縦の上の段（元に戻す・やり直し｜「太さ」と太さ 6 つ）とツールの段（ペン〜スポイト｜まとめたボタン｜色〜表示）。
    //  部品は横と同じもの（mbArrange が入れ物を移す）。まとめたボタンと一覧は縦だけ
    E.top = h("div", "mb-top mb-ui");
    E.topSep = h("span", "mb-row-sep");
    E.toolrow = h("div", "mb-toolrow mb-ui");
    E.rowSep1 = h("span", "mb-row-sep");
    E.rowSep2 = h("span", "mb-row-sep");
    E.group = btn("mb-tool mb-has-format mb-group", "", () => this.mbGroupTap());
    E.groupWrap = h("div", "mb-group-wrap", E.group);
    E.list = h("div", "mb-list mb-ui");
    // 右の列①（保存・書き出し・その他）
    E.file = h("div", "mb-col mb-right mb-file mb-ui");
    E.save = btn("mb-tool mb-save", t("common.save.btn"), () => this.mbHost?.save(), icon("save", 22), txt("mb-tool-name mb-save-name", t("common.save.btn")));
    E.export = btn("mb-tool", t("ed.export.btn"), () => this.mbHost?.exportWork(), icon("export", 22), txt("mb-tool-name", t("ed.export.btn")));
    E.moreBtn = btn("mb-tool", mt("mb.more.btn"), () => this.mbToggleMore(), icon("more", 22), txt("mb-tool-name", mt("mb.more.btn")));
    E.file.append(E.save, E.export, E.moreBtn);
    // 右の列②（太さ）
    E.sizeHead = txt("mb-col-head", mt("mb.size.head.label"));
    E.sizes = h("div", "mb-col mb-right mb-sizes mb-ui", E.sizeHead);
    PEN_SIZES.forEach((n, i) => {
      const dot = h("span", "mb-size-dot");
      const d = [4, 6, 8, 11, 15, 20][i];
      dot.style.width = dot.style.height = `${d}px`;
      // 読み上げ「ペンの太さ 3ドット」＝PC の 2 つのキーを組み合わせる（UI §5-3）
      const name = mt("mb.pen.size.label", { name: t("ed.pen.size.label"), size: t("ed.pen.sizePick.title", { n }) });
      const b = btn("mb-size", name, () => {
        this.runCoreCommand(`pen.size${i + 1}`);
        this.refreshSizePicker();
        if (this.mbPop === "size") this.mbCloseTransient(); // ★V241d (D-M3-3・§4-3): スマホの太さの小窓は、選ぶと閉じる
      }, dot, txt("mb-size-num mb-num", String(n)));
      b.dataset.size = String(n);
      E.sizes.append(b);
    });
    // 右の列③（色・レイヤー・ツールの設定・表示）
    E.panels = h("div", "mb-col mb-right mb-panels mb-ui");
    E.colorDot = h("span", "mb-color-dot");
    E.pColor = btn("mb-tool", mt("mb.color.btn"), () => this.mbTogglePanel("color"), E.colorDot, txt("mb-tool-name", mt("mb.color.btn")));
    E.pLayer = btn("mb-tool", t("ed.layer.head.label"), () => this.mbTogglePanel("layer"), icon("layers", 22), txt("mb-tool-name", t("ed.layer.head.label")));
    E.pTool = btn("mb-tool", mt("mb.tools.settings.label"), () => this.mbTogglePanel("toolset"), icon("tool-options", 22), txt("mb-tool-name", mt("mb.tools.settings.label")));
    E.pView = btn("mb-tool", mt("mb.view.btn"), () => this.mbTogglePanel("view"), icon("display", 22), txt("mb-tool-name", mt("mb.view.btn")));
    E.panels.append(E.pColor, E.pLayer, E.pTool, E.pView);
    // 下の帯
    E.bar = this.mbBuildBar();
    // 浮かぶもの（パネル・帯・メニュー・コマの帯・倍率の札・取り消しの表示・案内）
    E.panel = h("div", "mb-panel mb-ui");
    E.strip = h("div", "mb-strip mb-ui");
    E.menu = h("div", "mb-menu mb-ui");
    E.frameBar = h("div", "mb-framebar mb-ui");
    E.zoomBadge = h("div", "mb-zoombadge");
    E.undoBadge = h("div", "mb-undobadge");
    E.narrow = h("div", "mb-narrow mb-ui", h("div", "mb-narrow-box", icon("warn", 28), txt("mb-narrow-title", mt("mb.narrow.head.title")), txt("mb-narrow-msg", mt("mb.narrow.msg"))));
    // ★V223 (F-4): 広げたタイムラインの島（頭は状態が変わるたびに組み直す・フィルムは 1 つを持ち続ける）
    E.tlHead = h("div", "mb-tl-head");
    E.tlFilm = h("div", "mb-film mb-tl-film");
    E.island = h("div", "mb-island mb-ui", E.tlHead, h("div", "mb-tl-filmbox", h("div", "mb-tl-holes"), E.tlFilm, h("div", "mb-tl-holes")));
    // ★V241d (M-3・REQ_mobile_m3_phone.md v0.6 §4・§5): スマホ（狭＝縦・低＝横）の入れ物と、スマホだけの部品。
    //  部品（戻る・透かす・保存・その他・隠す・取り消し・やり直し・コマの帯・コマを足す・再生・太さの 6 つ）は広・中と同じもの（mbArrange が入れ物を移す）。
    //  狭: 上の段（戻る・レイヤー・透かす……隠す・保存・その他）／下のまとまり＝コマの段とツールの箱
    //  低: 上のツールバー（戻る・レイヤー・透かす｜再生・数・コマの帯・コマを足す｜保存・その他）／下のツールバー（取り消し・やり直し｜ツール 8 つ｜色・太さ｜隠す）
    E.phTop = h("div", "mb-phtop mb-ui");
    E.phBottom = h("div", "mb-phbottom mb-ui");
    E.phRow = h("div", "mb-phrow");
    E.phBox = h("div", "mb-phbox");
    E.phBoxRow1 = h("div", "mb-phbox-row");
    E.phBoxRow2 = h("div", "mb-phbox-row");
    E.phTools = h("div", "mb-phtools");
    E.phTools.addEventListener("scroll", () => this.mbPhFade(), { passive: true }); // ★V245j (D-M3-48): 指で送っている間も薄い側を数え直す
    E.phFavs = h("div", "mb-phfavs");
    E.phC1 = h("div", "mb-phcluster");
    E.phC2 = h("div", "mb-phcluster");
    E.phC3 = h("div", "mb-phcluster");
    E.phSpace = h("span", "mb-phspace");
    E.phSepA = h("span", "mb-phsep");
    E.phSepB = h("span", "mb-phsep");
    E.phSepC = h("span", "mb-phsep mb-phsep-line");
    // レイヤーの札（いまのレイヤーの小さな絵・名前・「3/4」）
    const layerCv = document.createElement("canvas");
    layerCv.className = "mb-phlayer-pic";
    layerCv.width = 72;
    layerCv.height = 54;
    E.phLayerPic = layerCv;
    E.phLayerName = txt("mb-phlayer-name", "");
    E.phLayerNum = txt("mb-phlayer-num mb-num", "");
    E.phLayer = btn("mb-phlayer", t("ed.layer.head.label"), () => this.mbTogglePanel("layer"), layerCv, E.phLayerName, E.phLayerNum);
    // 色（いまの色の丸）・太さ（いまの太さの点）・色をもっと出す
    E.phColorDot = h("span", "mb-color-dot");
    E.phColor = btn("mb-phb mb-phcolor", mt("mb.color.btn"), () => this.mbTogglePop("color"), E.phColorDot);
    E.phSizeDot = h("span", "mb-size-dot");
    // ★V241k (D-M3-42): 太さのボタンは点と数（ペンの太さ）
    E.phSizeNum = txt("mb-size-num mb-num", "");
    E.phSize = btn("mb-phb mb-phsize", mt("mb.size.head.label"), () => this.mbTogglePop("size"), h("span", "mb-phdotbox", E.phSizeDot, E.phSizeNum));
    E.phFavMore = btn("mb-phb mb-phfavmore", mt("mb.ph.color.more.btn"), () => this.mbTogglePop("color"), icon("add", 22));
    // ツールの並び（8 つ・横に送れる）。▾ のあるものは、押したまま上へ 8 以上か長押しで扇（決まりは phoneTools.ts・ui/press.ts）
    const toolsBox = this.mbBoxOf(E.phTools, "x");
    PH_GROUPS.forEach((g, gi) => {
      const b = btn(`mb-phb mb-phtool${g.members.length > 1 ? " mb-phmore" : ""}`, "", () => this.mbPhToolTap(gi));
      b.dataset.group = g.key;
      if (g.members.length > 1) {
        b.setAttribute("aria-haspopup", "true");
        bindHold(b, {
          flickUp: FAN.flickUp,
          hold: () => this.mbFanOpen(gi, b),
          drag: (x, y) => this.mbFanMove(x, y),
          drop: (x, y, cancelled) => this.mbFanDrop(x, y, cancelled),
        });
      }
      bindScroll(b, toolsBox, "x");
      E.phTools.append(b);
    });
    bindScroll(E.phFavs, this.mbBoxOf(E.phFavs, "x"), "x");
    // 「コマ 6 / 12」の札（狭・触っても何も起きない）・［全体を見る］・全体の地図・小窓・扇・丸い［ツールを表示］
    E.phChip = h("div", "mb-phchip mb-num");
    E.phZoomNum = txt("mb-zoom-num mb-num", "");
    E.phZoom = btn("mb-phzoom mb-ui", mt("mb.ph.fit.btn"), () => this.mbFitTween(), E.phZoomNum, txt("mb-zoom-label", mt("mb.ph.fit.btn")));
    this.mbMapCv = document.createElement("canvas");
    this.mbMapCv.className = "mb-phmap-cv";
    this.mbMapCv.width = PHONE_MAP.picW * 2;
    this.mbMapCv.height = PHONE_MAP.picH * 2;
    E.phMapPic = h("div", "mb-phmap-pic", this.mbMapCv);
    E.phMapView = h("span", "mb-phmap-view");
    E.phMap = h("div", "mb-phmap", E.phMapPic, E.phMapView);
    E.phMap.setAttribute("aria-hidden", "true");
    E.phPop = h("div", "mb-phpop mb-ui");
    E.phFan = h("div", "mb-phfan");
    E.phFan.setAttribute("aria-hidden", "true");
    E.phShow = btn("mb-phshow mb-ui mb-round", mt("mb.tools.show.btn"), () => this.mbToggleTools(), icon("tools-show", 22));
    // ★V241k (D-M3-43・A-210): 範囲を浮かせている間（変形の途中）と、液状化の「四隅」の途中は、絵の場所の下の端の真ん中に［やめる］［確定］
    //  （手続きはパネルのものと同じ）。途中でないときは出さない
    E.phDecide = h(
      "div",
      "mb-phdecide mb-ui",
      btn("mb-wide", t("ed.common.cancelMark.btn"), () => this.mbDecide(false), txt("", t("ed.common.cancelMark.btn"))),
      btn("mb-wide mb-go", t("ed.common.commit.btn"), () => this.mbDecide(true), icon("check", 20), txt("", t("ed.common.commit.btn")))
    );
    for (const k of ["panel", "strip", "menu", "frameBar", "narrow", "list", "island", "phZoom", "phMap", "phPop", "phFan", "phShow", "phChip", "phDecide"]) E[k].hidden = true;
    // ★V241k (D-M3-40・A-207): 絵の上に出したままの部品（コマの札・地図・［全体を見る］・［ツールを表示］）は、シートとパネル（E.panel）より前＝下に置く
    //  （重なる所は隠れて押せない）。シートとパネルより後ろ＝上に出るのは、開いた人がすぐ閉じる一覧（帯・まとめたボタンの一覧・メニュー・コマのメニュー・
    //  小さな一覧・扇）と、1 秒ほどで消える札（倍率・取り消し）と、入らないときの案内だけ。確認の箱とお知らせは別の層（#mb-layer）
    root.append(E.back, E.left, E.file, E.sizes, E.panels, E.top, E.toolrow, E.phTop, E.phBottom, E.bar, E.phChip, E.phMap, E.phZoom, E.phShow, E.phDecide, E.island, E.panel, E.strip, E.list, E.menu, E.frameBar, E.phPop, E.phFan, E.zoomBadge, E.undoBadge, E.narrow);
    this.mbFilmDisconnect();
    this.mbFilms = [
      { el: E.film, big: false, obs: null, visible: new Set() },
      { el: E.tlFilm, big: true, obs: null, visible: new Set() },
    ];
    if (this.mbIsland) E.island.hidden = false;
    this.mbArranged = false;
    this.mbSyncGroup();
    this.mbBindInput(root);
    requestAnimationFrame(() => this.mbFitLabels());
  }

  /** 札の名前が札（56）に入らない言語では、字を小さくして入れる（7.5px まで・はみ出さない＝C9） */
  private mbFitLabels(): void {
    this.mbRoot?.querySelectorAll<HTMLElement>(".mb-tool-name").forEach((el) => {
      const box = el.parentElement;
      if (!box) return;
      el.style.fontSize = "";
      el.style.letterSpacing = "";
      let size = 10;
      while (el.scrollWidth > box.clientWidth - 2 && size > 7.5) {
        size -= 0.5;
        el.style.fontSize = `${size}px`;
        el.style.letterSpacing = "-0.02em";
      }
    });
  }

  private mbBuildBar(): HTMLElement {
    const E = this.mbEl;
    const bar = h("div", "mb-bar mb-ui");
    // ★V241: 札の名前（mb-bb-name）は狭の下の帯でだけ見せる（広と中では CSS で出さない＝見た目は今のまま）
    E.undo = btn("mb-bb", t("keys.cmd.editUndo.label"), () => this.runCoreCommand("edit.undo"), icon("undo", 22), txt("mb-bb-name mb-tool-name", t("keys.cmd.editUndo.label")));
    E.redo = btn("mb-bb", t("keys.cmd.editRedo.label"), () => this.runCoreCommand("edit.redo"), icon("redo", 22), txt("mb-bb-name mb-tool-name", t("keys.cmd.editRedo.label")));
    E.play = btn("mb-bb mb-play", t("ed.tl.play.title"), () => this.runCoreCommand("play.toggle"), icon("play", 22));
    E.onion = btn("mb-bb mb-onion", mt("mb.onion.btn"), () => {
      this.setOnionLevel(this.onionLevel > 0 ? 0 : Math.max(1, this.mbOnionPrev));
      this.mbSyncPhTools();
    }, icon("onion", 22), txt("mb-bb-text", mt("mb.onion.btn")));
    E.prev = btn("mb-bb", t("ed.tl.prev.title"), () => this.runCoreCommand("frame.prev"), icon("prev", 22));
    E.film = h("div", "mb-film");
    E.next = btn("mb-bb", t("ed.tl.next.title"), () => this.runCoreCommand("frame.next"), icon("next", 22));
    E.add = btn("mb-bb", t("keys.cmd.frameAdd.label"), () => this.runCoreCommand("frame.add"), icon("add", 22));
    E.count = h("span", "mb-count mb-num");
    E.copyPrev = btn("mb-bb mb-copyprev", t("ed.tool.copyprev.label"), () => this.runCoreCommand("edit.copyPrev"), icon("copyprev", 22), txt("mb-bb-text", t("ed.tool.copyprev.label")));
    E.expand = btn("mb-bb mb-expand", mt("mb.timeline.expand.title"), () => this.mbToggleIsland(), icon("chev-up", 22));
    E.hide = btn("mb-bb mb-hide", mt("mb.tools.hide.btn"), () => this.mbToggleTools(), icon("focus", 22));
    E.barSep = h("span", "mb-bar-sep");
    bar.append(E.undo, E.redo, E.barSep, E.play, E.onion, E.prev, E.film, E.next, E.add, E.count, E.copyPrev, E.expand, E.hide);
    return bar;
  }

  /** ★V222: 置き方に合わせて部品を入れ物へ移す（横＝左の列・右の列・下の帯／縦＝上の段・ファイルの島・ツールの段・下の帯）。
   *  押せる・押せない・選んでいる印・読み上げの名前は部品が持つので、置き方で食い違わない */
  private mbArrange(): void {
    const E = this.mbEl;
    const root = this.mbRoot;
    if (!root || !E.left) return;
    const tool = (id: Tool) => E.left.querySelector(`[data-tool="${id}"]`) ?? E.toolrow.querySelector(`[data-tool="${id}"]`);
    const toolBtns = TOOLS.map((d) => tool(d.id) as HTMLElement);
    const sizes = [...root.querySelectorAll(".mb-size")] as HTMLElement[];
    const medium = this.mbShape === "medium";
    const narrow = this.mbShape === "narrow";
    const low = this.mbShape === "low";
    const scr = this.mbScreen();
    const inMore = viewInMoreAt(this.mbShape, scr.w, scr.h);
    // ★V223 (F-9・UI §5-13): 横の高さが足りないときの詰め方の段（決まりは arrange.ts の wideTier）
    const tier = medium || narrow || low ? 0 : (wideTier(scr.h) ?? 0);
    for (const n of [1, 2, 3]) root.classList.toggle(`mb-tier-${n}`, tier === n);
    root.classList.toggle("mb-shape-wide", !medium && !narrow && !low);
    root.classList.toggle("mb-shape-low", low);
    document.documentElement.classList.toggle("mb-phone-low", low);
    root.classList.toggle("mb-shape-medium", medium);
    root.classList.toggle("mb-shape-narrow", narrow);
    document.documentElement.classList.toggle("mb-phone", narrow);
    root.classList.toggle("mb-phone-shape", narrow || low);
    root.classList.toggle("mb-view-in-more", inMore);
    // ★V225 (UI §5-15): 利き手が左なら、広の左右のかたまりをそっくり入れ替える（置き方は CSS の mb-hand-left・決まりは arrange.ts の wideParts）
    root.classList.toggle("mb-hand-left", handSwapped(this.mbShape, this.mbHand));
    document.documentElement.classList.toggle("mb-medium", medium);
    this.mbSyncHideBtn();
    if (narrow || low) {
      // ★V241d (REQ v0.6 §4・§5): スマホの置き方。使わない札（ツールの 11・色〜表示の 4・書き出し・前のコマ・次のコマ・複写・⌃）は見えない入れ物に置いておく
      this.mbClosePopFan();
      E.left.replaceChildren(...toolBtns);
      E.panels.replaceChildren(E.pColor, E.pLayer, E.pTool, E.pView);
      E.file.replaceChildren(E.export);
      E.sizes.replaceChildren(E.sizeHead, ...sizes);
      E.top.replaceChildren();
      E.toolrow.replaceChildren();
      E.bar.replaceChildren(E.prev, E.next, E.copyPrev, E.expand, E.barSep);
      if (narrow) {
        E.phTop.replaceChildren(E.back, E.phLayer, E.onion, E.phSpace, E.hide, E.save);
        E.phRow.replaceChildren(E.undo, E.redo, E.film, E.add, E.play);
        E.phBoxRow1.replaceChildren(E.phTools, E.phSepC, E.phColor, E.phSize);
        E.phBoxRow2.replaceChildren(E.phFavs, E.phFavMore, E.moreBtn); // ★V245g (D-M3-45): ［その他］は2段目の右端
        E.phBox.replaceChildren(E.phBoxRow1, E.phBoxRow2);
        E.phBottom.replaceChildren(E.phRow, E.phBox);
      } else {
        E.phTop.replaceChildren(E.back, E.phLayer, E.onion, E.phSepA, E.play, E.count, E.film, E.add, E.phSepB, E.save);
        E.phC1.replaceChildren(E.undo, E.redo);
        E.phC2.replaceChildren(E.phColor, E.phSize);
        // ［ツールを隠す］は右端（利き手が左なら左端＝arrange.ts の showToolsCorner と同じ側）
        const handLeft = this.mbHand === "left";
        // ★V245g (D-M3-45): ［その他］と［ツールを隠す］は 1 つのかたまり（右手＝その他・隠す／左手＝隠す・その他）
        E.phC3.replaceChildren(...(handLeft ? [E.hide, E.moreBtn] : [E.moreBtn, E.hide]));
        E.phBottom.replaceChildren(...(handLeft ? [E.phC3] : []), E.phC1, E.phTools, E.phC2, ...(handLeft ? [] : [E.phC3]));
      }
      this.mbSyncPhTools();
      this.mbSyncPhLayer();
      this.mbSyncPhFavs();
      this.mbSyncPhChip();
      if (this.mbIsland) this.mbRenderIslandHead(); // 島の頭の［閉じる］はスマホだけ
      this.mbArranged = true;
      return;
    }
    if (E.back.parentElement !== root) root.insertBefore(E.back, E.left);
    E.phTop.replaceChildren();
    E.phBottom.replaceChildren();
    if (this.mbIsland) this.mbRenderIslandHead();
    E.file.replaceChildren(E.save, E.export, E.moreBtn);
    if (medium) {
      E.top.replaceChildren(E.undo, E.redo, E.topSep, E.sizeHead, ...sizes);
      E.toolrow.replaceChildren(...toolBtns.slice(0, 7), E.rowSep1, E.groupWrap, E.rowSep2, E.pColor, E.pLayer, E.pTool, ...(inMore ? [] : [E.pView]));
      E.left.replaceChildren(...toolBtns.slice(7));
      E.panels.replaceChildren(...(inMore ? [E.pView] : []));
      E.sizes.replaceChildren();
      E.bar.replaceChildren(E.play, E.onion, E.prev, E.film, E.next, E.add, E.count, E.expand, E.hide);
    } else {
      E.left.replaceChildren(...toolBtns.slice(0, 7), E.leftSep, ...toolBtns.slice(7));
      E.sizes.replaceChildren(E.sizeHead, ...sizes);
      E.panels.replaceChildren(E.pColor, E.pLayer, E.pTool, ...(inMore ? [] : [E.pView]));
      E.top.replaceChildren();
      E.toolrow.replaceChildren();
      E.bar.replaceChildren(E.undo, E.redo, E.barSep, E.play, E.onion, E.prev, E.film, E.next, E.add, E.count, E.copyPrev, E.expand, E.hide);
    }
    this.mbArranged = true;
  }

  /** ★V222: 縦の部品の位置（ツールの段の上・上の段とツールの段の横の真ん中・パネルの上）。横では書いた位置を消す */
  private mbPlace(): void {
    const E = this.mbEl;
    if (!E.toolrow) return;
    const { w, h: hh } = this.mbScreen();
    // ★V241d (REQ v0.6 §4・§5): スマホの位置（数は phone.ts の narrowGeometry・lowGeometry）。広と中では、スマホで書いた位置を消す
    const ng = this.mbNarrowGeo();
    const lg = this.mbLowGeo();
    const root = this.mbRoot;
    if (!ng && !lg) {
      for (const el of [E.phTop, E.phBottom, E.phChip, E.phShow]) el.style.cssText = "";
      E.phChip.hidden = E.phShow.hidden = true;
      E.panel.style.left = E.panel.style.width = E.panel.style.paddingBottom = "";
      E.panel.style.removeProperty("--mb-pad-b");
      E.island.style.left = E.island.style.width = "";
      root?.classList.remove("mb-kb-low");
      document.documentElement.style.removeProperty("--mb-toast-top");
    } else {
      const safe = safeInsets();
      const show = ng ? ng.show : lg!.show;
      E.phTop.style.height = `${ng ? ng.topBottom : lg!.top.h}px`;
      E.phTop.style.paddingTop = ng ? `${ng.topY}px` : "";
      const bottom = ng ? ng.bottom : lg!.bottom;
      E.phBottom.style.top = `${bottom.y}px`;
      E.phBottom.style.height = `${bottom.h}px`;
      // ★V241k (D-M3-41・A-208): 低は、部品をツールバーの見えている高さ（40＋下の安全域）の真ん中に（安全域の半分を上へ回す）
      const shift = lg ? lg.bottomShift : 0;
      E.phBottom.style.paddingTop = lg ? `${shift}px` : "";
      E.phBottom.style.paddingBottom = `${safe.bottom - shift}px`;
      E.phShow.style.left = `${show.x}px`;
      E.phShow.style.top = `${show.y}px`;
      E.phShow.style.width = `${show.w}px`;
      E.phShow.style.height = `${show.h}px`;
      E.phShow.hidden = !this.mbToolsHidden;
      E.phChip.hidden = !ng || this.mbToolsHidden;
      if (ng) {
        E.phChip.style.left = `${ng.chip.x}px`;
        E.phChip.style.top = `${ng.chip.y}px`;
      }
      const toastTop = ng ? ng.toastTop : this.mbToolsHidden ? lg!.toastTopHidden : lg!.toastTop;
      document.documentElement.style.setProperty("--mb-toast-top", `${toastTop}px`);
      for (const el of [E.toolrow, E.top]) el.style.left = el.style.top = "";
      E.bar.style.height = E.bar.style.paddingBottom = "";
      this.mbPlaceIsland();
      this.mbPlacePop();
      this.mbSyncHud();
      this.mbPhReveal();
      return;
    }
    const g = this.mbShape === "medium" ? mediumGeometry(w, hh, this.mbDpr()) : null;
    if (!g) {
      for (const el of [E.toolrow, E.top, E.panel]) el.style.left = el.style.top = "";
      this.mbPlaceIsland();
      this.mbPositionPop();
      return;
    }
    E.toolrow.style.top = `${g.toolRowTop}px`;
    E.toolrow.style.left = `${Math.round(((w - E.toolrow.offsetWidth) / 2) * 2) / 2}px`;
    // 上の段は、戻る（右端 66）とファイルの島（左端＝幅−212）の間の真ん中
    E.top.style.left = `${Math.round(((66 + w - 212) / 2 - E.top.offsetWidth / 2) * 2) / 2}px`;
    E.panel.style.top = `${g.panelTop}px`;
    this.mbPlaceIsland();
    this.mbPositionPop();
  }

  /** ★V222: まとめたボタンの札（最後に使ったものの印と名前・◢・読み上げ「範囲選択（移動・範囲選択・変形・歪み）」） */
  private mbSyncGroup(): void {
    const b = this.mbEl.group;
    if (!b) return;
    const d = TOOLS.find((x) => x.id === this.mbGroupLast)!;
    const name = t(d.labelKey);
    b.replaceChildren(icon(d.icon, 22), txt("mb-tool-name", name));
    b.ariaLabel = mt("mb.group.title", { name });
    b.classList.toggle("mb-on", isGroupTool(this.tool));
    b.classList.toggle("mb-open", this.mbStrip !== null && isGroupTool(this.mbStrip) && this.mbShape === "medium");
  }

  /** 透かすを切ってから戻したときの段（PC の段の値は表示のパネルで選ぶ） */
  private mbOnionPrev = 1;

  // =====================================================================================
  // 入力（振り分け層をつなぐ・V220 の報告 §13 の 8）
  // =====================================================================================

  private mbBindInput(root: HTMLElement): void {
    const self = this;
    const sink: RouterSink = {
      strokeBegin: (s) => this.strokeBegin(s),
      strokeMove: (s) => this.strokeMove(s),
      strokeEnd: (s) => {
        const r = this.strokeEnd(s);
        this.mbHost?.strokeEnded();
        return r;
      },
      strokeCancel: () => this.strokeCancel(),
      modifiersChanged: (m) => this.modifiersChanged(m),
      // 取り消しは列で後から走る（V220 §13 の 8）: handleUndo() → 次の undoRedoShown で解ける Promise
      undo: () => this.mbUndoAwait(),
      redo: () => {
        this.handleRedo();
      },
      pickColor: (pt) => this.pickColorAt(pt),
    };
    const view: RouterView = {
      uiCancel: (id) => {
        this.mbTap?.cancel(id);
        cancelGlobalTap(id);
      },
      gesture: (g) => this.mbGesture(g),
      toggleTools: () => this.mbToggleTools(),
      drawingChanged: (on) => {
        if (on) this.mbTap?.stopInertia(); // ★V223 (F-1): 描き始めたら、送りの惰性を止める
        if (on) this.mbWheel?.end(); // ★V225（第三者レビューの指摘 6）: 描き始めたら、ホイールの寄りを先に済ませる（線の途中で絵が寄らない）
        this.mbDrawing = on;
        this.mbRoot?.classList.toggle("mb-drawing", on);
        this.mbHost?.drawingChanged(on);
      },
      penDeviceDetected: () => this.mbHost?.penDeviceDetected(),
      undoBadge: (k) => this.mbShowUndoBadge(k),
      hover: (pt, style) => {
        this.mbHover = pt ? { ...pt, style } : null;
        this.mbPaintUi();
      },
      predicted: (s) => {
        this.mbPredicted = s;
        this.mbPaintUi();
      },
    };
    this.mbRouter = new InputRouter(
      {
        hitTest: (x, y) => this.mbHitTest(x, y),
        toPixel: (x, y) => this.mbToPixel(x, y),
        state: () => ({ background: false, switching: false, busy: this.mbBusy, tool: this.tool, pan: this.tool === "hand" || this.mbSpacePan }), // 確認・案内は画面を覆う ui（描かない）。busy は重い処理だけ（確認のボタンも振り分け層を通るので、確認を busy にすると押せない）
        settings: () => this.mbInput,
      },
      sink,
      view,
      { penDevice: this.mbOpts.penDevice }
    );
    this.mbTap = new TapManager(
      () => this.otherOperationStarted(),
      () => this.mbBusy
    );
    const onPointer = (e: PointerEvent) => {
      if (!self.mbRouter) return;
      // 外を押すと閉じる（パネル・帯・メニュー・コマの帯）。閉じるための 1 回は描かない（UI §5-5）
      if (e.type === "pointerdown") {
        // ★V241d (§3-4): ［全体を見る］の寄りの途中に絵の場所へ触れたら、そこで止まって指に従う
        if (self.mbTween && self.mbHitRaw(e.clientX, e.clientY) === "canvas") self.mbStopTween();
        self.mbEatPointer.delete(e.pointerId); // 前の接触の印が残っていても（離した知らせが来なかった）持ち越さない
        if (self.mbOverlayOpen() && self.mbHitRaw(e.clientX, e.clientY) === "canvas") {
          self.mbCloseOverlays();
          self.mbEatPointer.add(e.pointerId);
        }
      }
      self.mbEatNowId = self.mbEatPointer.has(e.pointerId);
      const routed = self.mbRouter.handle(e);
      self.mbEatNowId = false;
      if (e.type === "pointerup" || e.type === "pointercancel") self.mbEatPointer.delete(e.pointerId);
      if (routed !== "ui") {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.type === "pointerdown") self.mbTap?.down(e);
      else if (e.type === "pointermove") self.mbTap?.move(e);
      else if (e.type === "pointerup") self.mbTap?.up(e);
      else if (e.type === "pointercancel") self.mbTap?.cancel(e.pointerId);
    };
    for (const ty of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) this.mbOn(root, ty, onPointer as EventListener, true);
    // 層（確認とお知らせ）の接触も、この振り分け層を通す（手のひらで確認のボタンを押さない）
    setGlobalRouteHook((e) => (this.mbRouter ? this.mbRouter.handle(e) : "ui"));
    this.mbOn(root, "click", ((e: MouseEvent) => this.mbTap?.click(e)) as EventListener, true);
    // OS の標準の動き（長押しのメニュー・文字の選択・二度押しの拡大）を描く画面に出さない（文字の欄を除く）
    this.mbOn(root, "contextmenu", (e) => e.preventDefault(), true);
    this.mbOn(root, "touchstart", ((e: TouchEvent) => {
      const tg = e.target as HTMLElement | null;
      if (tg && (tg.tagName === "INPUT" || tg.tagName === "TEXTAREA")) return;
      if (e.touches.length > 1 || tg?.closest(".mb-stage")) e.preventDefault();
    }) as EventListener, false, { passive: false });
    this.mbOn(window, "resize", () => this.mbLayout(), false);
    if (window.visualViewport) this.mbOn(window.visualViewport, "resize", () => this.mbKeyboardFit(), false);
    // ハードウェアキーボードの修飾キー（§5-5 の 12）
    const mods = (e: KeyboardEvent) => this.mbRouter?.keyboardModifiers({ shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey });
    // ★V225 (K・C16): ハードウェアキーボード（PC のプリセットのキー・決まったキー・Space・矢印）。段取りは input/keyboard.ts
    this.mbKeys = new KeyboardHandler({
      mounted: () => this.mounted && !!this.mbRoot,
      blocked: () => this.mbModal || this.mbNarrow || dialogOpen(),
      pointerDown: () => this.mbDrawing,
      tool: () => this.tool,
      settleEraseAll: () => this.settleEraseAll(),
      endArrowSession: () => this.endArrowSession(),
      escapeUi: () => this.mbEscapeUi(),
      escapeKey: () => this.escapeKey(),
      backspaceKey: (r) => this.backspaceKey(r),
      enterKey: (p) => this.enterKey(p),
      nudgeArrow: (dx, dy) => this.nudgeArrow(dx, dy),
      run: (id) => this.mbRunCommand(id),
      togglePlayback: () => this.togglePlayback(),
      spaceHeld: (on) => {
        this.mbSpacePan = on;
      },
      peek: (on) => this.mbPeek(on),
      eraserHoldRelease: (code) => {
        const k = this.eraserHoldKey();
        if (k !== undefined && (code === null || k === null || k === code)) this.eraserHoldEnd();
      },
      peeking: () => this.mbXformPeek,
      pointerSessionEnd: () => this.mbInterrupt(),
      now: () => performance.now(),
    });
    if (this.mbKeyPreset) this.mbKeys.setPreset(this.mbKeyPreset);
    this.mbPencilOff?.();
    this.mbPencilOff = installPencilTap((a) => this.mbPencilTap(a));
    this.mbOn(window, "keydown", ((e: KeyboardEvent) => {
      mods(e);
      this.mbKeys?.down(this.mbKeyLike(e));
    }) as EventListener, false);
    this.mbOn(window, "keyup", ((e: KeyboardEvent) => {
      mods(e);
      this.mbKeys?.up(this.mbKeyLike(e));
    }) as EventListener, false);
    this.mbOn(window, "blur", () => this.mbKeys?.blur(), false);
    this.mbOn(window, "pointerdown", () => this.mbKeys?.pointerDown(), true);
    // ★V225 (T・C16): トラックパッドとマウスのホイール（ピンチ・2 本指のスクロール・Ctrl〔⌘〕＋スクロール）。決まりは view/wheel.ts
    this.mbWheel = new WheelGesture({
      zoomed: () => {
        // ★V241f (REQ v0.7 §3-3・§3-9・D-M3-22): スマホは、全体の倍率でも 2 本指のスクロールで絵をずらせる（範囲は phoneClamp が当てる）
        const area = this.mbArea();
        if (area) return !!this.mbView;
        const fit = this.mbGeo()?.fit ?? null;
        return !!this.mbView && fit !== null && this.mbView.scale > fit;
      },
      primary: (e) => primaryMod(e),
      gesture: (g) => this.mbGesture(g),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    });
    const onCanvas = (e: { clientX: number; clientY: number; target: EventTarget | null }) => !(e.target as Element | null)?.closest?.(".mb-ui") && !this.mbModal && !this.mbNarrow && !this.mbBusy && !dialogOpen();
    this.mbOn(root, "wheel", ((e: WheelEvent) => {
      if (!onCanvas(e)) return; // パネルや帯の上は、その入れ物の送りのまま
      if (this.mbDrawing) {
        e.preventDefault();
        return;
      }
      if (this.mbWheel?.wheel(e)) e.preventDefault();
    }) as EventListener, false, { passive: false });
    type GestureEv = Event & { scale: number; clientX: number; clientY: number };
    this.mbOn(root, "gesturestart", ((e: GestureEv) => {
      e.preventDefault();
      if (onCanvas(e) && !this.mbDrawing && !this.mbLive) this.mbWheel?.nativeStart(e.clientX, e.clientY, this.mbRouter?.hasFingerContact() ?? false); // ★V245l・★V245m (A-156): 指が触れている間の gesture は絵の倍率に使わない（接触は振り分け層が持つ）
    }) as EventListener, false, { passive: false });
    this.mbOn(root, "gesturechange", ((e: GestureEv) => {
      e.preventDefault();
      this.mbWheel?.nativeChange(e.scale);
    }) as EventListener, false, { passive: false });
    this.mbOn(root, "gestureend", ((e: GestureEv) => {
      e.preventDefault();
      this.mbWheel?.nativeEnd();
    }) as EventListener, false, { passive: false });
  }

  /** ★V223 (F-1): 入れ物の送りの口（同じ入れ物には同じ口を返す） */
  private mbBoxOf(el: HTMLElement, axis: "x" | "y"): ScrollBox {
    let b = this.mbScrollBoxes.get(el);
    if (!b) {
      b = scrollBoxOf(el, axis);
      this.mbScrollBoxes.set(el, b);
    }
    return b;
  }

  private mbOn(target: EventTarget, type: string, fn: EventListener, capture: boolean, extra: AddEventListenerOptions = {}): void {
    target.addEventListener(type, fn, { capture, ...extra });
    this.mbListeners.push(() => target.removeEventListener(type, fn, { capture }));
  }

  /** rAF: 振り分け層の時計（控えの 150ms・長押し）。出来事の timeStamp と同じ時計 */
  private mbTick = (now: number) => {
    if (!this.mbRouter) return;
    this.mbRouter.tick(now);
    this.mbRaf = requestAnimationFrame(this.mbTick);
  };

  /** 当たり（画面の部品の上か・絵の場所か）。外を押して閉じた 1 回は ui（描かない） */
  private mbHitTest(x: number, y: number): HitKind {
    return this.mbHitRaw(x, y);
  }
  private mbHitRaw(x: number, y: number): HitKind {
    const el = document.elementFromPoint(x, y);
    if (!el) return "canvas";
    if (el.closest(".mb-ui")) return "ui";
    if (this.mbEatNow()) return "ui";
    return "canvas";
  }
  /** いま振り分け層へ渡している出来事が、外を押して閉じた 1 回の接触か（その接触だけを ui にする＝ほかの接触は描ける） */
  private mbEatNowId = false;
  private mbEatNow(): boolean {
    return this.mbEatNowId;
  }

  /** 取り消しを 1 回（コアの列で後から走る）。終わるまで待てる Promise（振り分け層の手のひらの取り消し） */
  private mbUndoWaiters: (() => void)[] = [];
  private mbUndoAwait(): Promise<void> {
    return new Promise((resolve) => {
      this.mbUndoWaiters.push(resolve);
      this.handleUndo();
    });
  }

  // =====================================================================================
  // 絵の表示（倍率は view/zoom.ts・物理画素に揃える）
  // =====================================================================================

  private mbDpr(): number {
    return window.devicePixelRatio || 1;
  }

  /** ★V222: 描く画面が画面の大きさを読む 1 か所。★V225 (L-1): 読むのは view/screen.ts の screenSize（ライブラリ・設定と同じ口。
   *  確かめ画面の印のビルドだけ、差し替えた大きさを返す） */
  private mbScreen(): { w: number; h: number } {
    return screenSize();
  }

  /** ★V241d: 狭の部品の位置（狭でなければ null） */
  private mbNarrowGeo(): NarrowGeometry | null {
    if (this.mbShape !== "narrow") return null;
    const { w, h: hh } = this.mbScreen();
    return narrowGeometry(w, hh, safeInsets());
  }
  /** ★V241d: 低の部品の位置（低でなければ null）。利き手とカメラの側を入れる */
  private mbLowGeo(): LowGeometry | null {
    if (this.mbShape !== "low") return null;
    const { w, h: hh } = this.mbScreen();
    return lowGeometry(w, hh, safeInsets(), { handLeft: this.mbHand === "left", camera: cameraSide(), layerW: this.mbEl.phLayer?.offsetWidth || undefined });
  }
  /** ★V241b: 狭か低か（スマホの置き方） */
  private mbPh(): boolean {
    return isPhone(this.mbShape);
  }
  /** ★V241d (REQ v0.6 §3-1): スマホの絵の場所（狭・低でなければ null）。低でパネルを開いている間は、全体の位置を横へ寄せる分（D-M3-4）を持つ */
  private mbAreaAt(shape: Shape, w: number, hh: number, safe: SafeInsets, toolsHidden: boolean): PhoneArea | null {
    if (shape === "narrow") return narrowArea(w, hh, safe, toolsHidden);
    if (shape !== "low") return null;
    const a = lowArea(w, hh, safe, toolsHidden);
    if (this.mbPanel === null) return a;
    const lg = lowGeometry(w, hh, safe, { handLeft: this.mbHand === "left", camera: cameraSide() });
    return { ...a, fitDx: toolsHidden ? lg.fitDxPanelHidden : lg.fitDxPanel };
  }
  private mbArea(): PhoneArea | null {
    const { w, h: hh } = this.mbScreen();
    return this.mbAreaAt(this.mbShape, w, hh, safeInsets(), this.mbToolsHidden);
  }
  /** ★V241: 倍率と位置を決める画面の数（fit・開いたときの位置・見える範囲）。広と中は view/zoom.ts の viewGeo（今までと同じ数）。
   *  ★V241d: スマホは絵の場所から作る（fit＝全体の倍率・開いたときの位置＝全体・見える範囲＝絵の場所）。スマホの倍率と位置の決まりそのものは
   *  view/phoneView.ts（この数は、置き方をまたぐ持ち越しと、暗い札・島の置き場が読むだけ） */
  private mbGeoAt(ctx: ViewCtx, safe: SafeInsets, toolsHidden: boolean): ViewGeo | null {
    if (ctx.cat === "low" || ctx.cat === "narrow") {
      const a = this.mbAreaAt(ctx.cat, ctx.w, ctx.h, safe, toolsHidden);
      if (!a) return null;
      const open = phoneFit(a, 0, ctx.dpr);
      return { fit: open.scale, open, vis: { x: a.x, y: a.y, w: a.w, h: a.h }, dpr: ctx.dpr };
    }
    return viewGeo(ctx.cat, ctx.w, ctx.h, ctx.dpr, toolsHidden);
  }
  private mbGeo(): ViewGeo | null {
    const { w, h: hh } = this.mbScreen();
    return this.mbGeoAt({ cat: this.mbShape, w, h: hh, dpr: this.mbDpr() }, safeInsets(), this.mbToolsHidden);
  }

  /** いま文字の欄にフォーカスがあるか（ソフトウェアキーボード＝E-3） */
  private mbTextFocused(): boolean {
    const a = document.activeElement as HTMLInputElement | null;
    if (!a) return false;
    if (a.tagName === "TEXTAREA") return true;
    return a.tagName === "INPUT" && !["range", "color", "checkbox", "button"].includes(a.type);
  }

  /**
   * 区分と倍率を決め直す（開いたとき・画面の大きさが変わったとき）。
   * ★V222 (E-2・E-3・UI §4-3):
   *  - 文字の欄にフォーカスがあって高さだけが変わった（キーボード）なら、区分も倍率も決め直さない（寄せるだけ）
   *  - 大きさが変わったら、描いている線をそこまでで確定し、押したことにする途中の接触を取り消す（mbInterrupt＝§5-5 の 14 と同じ）
   *  - 案内（狭・低・744 未満の中）に入るときは、帯・一覧・その他・コマの帯を閉じる。パネルは閉じずに覚え（案内の下で開いたまま）、
   *    案内が出ている間は倍率と位置を動かさない。案内が消えたら、案内に入る前の置き方の倍率と位置から持ち越す
   *  - 置き方（横・縦）が替わったら、開いていたものを新しい置き方の形で開き直し（arrange.ts の carryOpen）、部品を置き直す
   *  - 倍率と位置は carryView（区分が変わらない大きさの変化も同じ関数を通す）。作品の状態（コマ・選択・浮いた絵・変形・四隅・文字の下書き・履歴）には触らない
   */
  private mbLayout(): void {
    if (!this.mbRoot) return;
    const { w, h: hh } = this.mbScreen();
    const size = { w, h: hh };
    if (keyboardOnly(this.mbLastSize, size, this.mbTextFocused())) {
      this.mbKeyboardFit();
      return;
    }
    const resized = !!this.mbLastSize && (this.mbLastSize.w !== w || this.mbLastSize.h !== hh);
    this.mbLastSize = size;
    const dpr = this.mbDpr();
    this.mbCat = categoryOf(w, hh);
    if (resized) {
      this.mbWheel?.drop(); // ★V225（第三者レビューの指摘 6）: 大きさが変わったら、ホイールの途中の動きは捨てる（古い置き方で寄せない）
      // ★V222（第三者レビューの指摘 2）: ピンチの途中に大きさが変わったら、ジェスチャーを始める前の倍率と位置へ戻す（古い置き方で寄せない）
      this.mbResizing = true;
      this.mbInterrupt();
      this.mbResizing = false;
    }
    // 案内（決-20・E-2・決まりは narrow.ts）: 作品は開いたまま、描きかけは確定する
    const safeNow = safeInsets();
    const step = narrowStep(this.mbNarrow, w, hh, safeNow);
    if (step.changed) {
      this.mbNarrow = step.narrow;
      this.mbEl.narrow.hidden = !step.narrow;
      if (step.interrupt) {
        this.mbInterrupt();
        this.mbCloseTransient();
        this.mbRowDragEnd(true);
      }
    }
    const shape = shapeOf(w, hh, safeNow);
    if (shape) {
      if (shape !== this.mbShape || !this.mbArranged) {
        const prev = this.mbShape;
        const wasArranged = this.mbArranged;
        const next = carryOpenIsland(prev, shape, this.mbIslandState());
        // ★V241 (REQ §2): 狭のツールのシートは、広と中では、いまのツールの帯（帯のあるツール）かツールの設定のパネル（ペン・ブラシ・消しゴム）
        if (isPhone(prev) && !isPhone(shape) && next.panel === "toolset" && TOOLS.find((d) => d.id === this.tool)?.format === "strip") {
          // ★V241b (D-5): 中へ戻るときは、狭・低で覚えていたパネルも開く（中は帯とパネルを両方開ける）
          next.panel = next.toolsetMemo ?? null;
          next.strip = this.tool;
        }
        this.mbShape = shape;
        // ★V241d（独立レビューの指摘・高 1）: 置き方を替える途中のパネルの開け閉めでは、絵を動かさない・前の絵の場所（mbPhArea）を書き換えない。
        //  書き換えると、このあとの持ち越し（§3-8 の 3＝真ん中に見ていた絵の点）が「前と後が同じ絵の場所」になって効かなくなる
        this.mbPhHold = true;
        try {
          this.mbArrange();
          if (wasArranged && prev !== shape) this.mbApplyOpen(next);
        } finally {
          this.mbPhHold = false;
        }
      } else this.mbArrange();
      const ctx: ViewCtx = { cat: shape, w, h: hh, dpr };
      // ★V241: 倍率と位置を決める画面の数は mbGeoAt（広と中は view/zoom.ts の viewGeo＝今までと同じ数・狭は phone.ts）
      const safe = safeNow;
      const geo = this.mbGeoAt(ctx, safe, this.mbToolsHidden);
      const area = this.mbAreaAt(shape, w, hh, safe, this.mbToolsHidden);
      this.mbStopTween(); // ★V241d (§3-8 の 1): ［全体を見る］の寄りを打ち切る（2 本指とホイールは上の resized の所で打ち切った）
      this.mbPinch.abort();
      if (area) {
        // ホイールの途中で大きさが変わったとき（drop は終わりを知らせない）も、触れている印を残さない
        this.mbLive = false;
        this.mbBase = null;
      }
      if (area) {
        // ★V241d (REQ v0.6 §3-8): スマホの置き方。全体は全体へ・広げていたら倍率そのままで、前の絵の場所の真ん中にあった絵の点を新しい真ん中へ
        if (!this.mbView || !this.mbViewCtx) this.mbView = phoneFit(area, 0, dpr);
        else {
          // 広・中から来たときは、前の見える範囲を「前の絵の場所」にする（全体の倍率より小さければ全体＝広・中の fit は自由な全体より小さい）
          const pg = this.mbPhArea ? null : this.mbGeoAt(this.mbViewCtx, this.mbCtxSafe, this.mbToolsHidden);
          const prev: PhoneArea | null = this.mbPhArea ?? (pg ? { ...pg.vis, pad: area.pad } : null);
          this.mbView = pg && this.mbView.scale <= pg.fit ? phoneFit(area, this.mbView.rotationDeg, dpr) : phoneCarry(prev, area, this.mbView, "resize", dpr);
        }
        this.mbPhArea = area;
      } else if (geo) {
        if (!this.mbView || !this.mbViewCtx) this.mbView = geo.open;
        else {
          const carried = carryViewGeo(this.mbGeoAt(this.mbViewCtx, this.mbCtxSafe, this.mbToolsHidden), geo, this.mbView);
          // ★V241d: スマホの置き方（自由な倍率）から広・中へ来たときは、物理画素の整数倍へ寄せる（広・中の決まり）
          this.mbView = this.mbPhArea ? settleGeo(carried, { x: geo.vis.x + geo.vis.w / 2, y: geo.vis.y + geo.vis.h / 2 }, geo) : carried;
        }
        this.mbPhArea = null;
      }
      this.mbViewCtx = ctx;
      this.mbCtxSafe = safe;
      this.mbPlace();
      this.mbFitLabels();
    }
    if (this.mbOvUi) {
      this.mbOvUi.width = Math.round(w * dpr);
      this.mbOvUi.height = Math.round(hh * dpr);
      this.mbOvUi.style.width = `${w}px`;
      this.mbOvUi.style.height = `${hh}px`;
    }
    this.mbApplyView(false);
    if (this.mbEl.zoomBadge?.classList.contains("mb-show")) this.mbShowZoomBadge(false);
  }

  /** ★V241d (REQ v0.6 §3-6): スマホの置き方の絵の箱（物理画素の整数）。広・中と、ひねっている途中は null */
  private mbBoxNow(v: View | null = this.mbView): DeviceBox | null {
    return v && this.mbPh() ? phoneBox(v, this.mbDpr()) : null;
  }

  /** 絵の要素へ倍率と位置を当てる（animate＝寄る 0.16s） */
  private mbApplyView(animate: boolean): void {
    const v = this.mbView;
    const pic = this.mbEl.pic;
    if (!v || !pic) return;
    if (this.mbPh()) {
      this.mbApplyPhoneView(v, pic, animate);
      return;
    }
    this.mbPicLayout(pic, null);
    const s = v.scale;
    const rot = ((v.rotationDeg % 360) + 360) % 360;
    const rotated = Math.abs((rot % 180) - 90) < 45;
    const bw = (rotated ? H : W) * s;
    const bh = (rotated ? W : H) * s;
    const cx = v.x + bw / 2;
    const cy = v.y + bh / 2;
    pic.style.width = `${W * s}px`;
    pic.style.height = `${H * s}px`;
    pic.classList.toggle("mb-settling", animate && !this.mbReducedMotion());
    pic.style.transform = `translate(${cx - (W * s) / 2 - PIC_BORDER}px, ${cy - (H * s) / 2 - PIC_BORDER}px) rotate(${v.rotationDeg}deg)${this.mbFlip ? " scaleX(-1)" : ""}`;
    // ★V241k (D-M3-36): めくるの軸（translate で動かす前の箱の真ん中）から、見えている絵の真ん中までの縦の距離
    pic.style.setProperty("--mb-page-cy", `${mbPageCy(cy, PIC_BORDER + (H * s) / 2)}px`);
    this.mbSyncHud();
    this.mbPaintUi();
  }

  /**
   * ★V241d (REQ v0.6 §3-6): スマホの置き方の絵の置き方。絵の箱（物理画素の整数）に、320×240 の canvas を**拡大の行列**で合わせる。
   *  - 幅と高さを CSS の長さで書くと、WebKit は 1/64 px に切り捨てる（3 倍の画面では、物理画素の整数の幅が 1/3 px の半端になり、
   *    絵が 0.02 画素ほど小さく映って、右下へ行くほどドットの境目が格子と 1 画素ずれた＝シミュレーターの写しから測って分かった）。
   *    行列（transform）の数は切り捨てられないので、canvas は 320×240 のまま置いて scale で合わせる。枠（縁の線）の箱だけ長さで書く
   *  - 回転と左右反転は、枠の左上を軸にして、絵の真ん中が箱の真ん中に来るように位置を計算する（軸を真ん中にすると、切り捨てた幅の半分が軸に入る）
   *  - 境目が画素の真ん中に来たときのために、絵を少しだけ左上へ寄せる（PHONE_HAIR・格子の線と同じ量）
   *  ひねっている途中（箱が無い）は、丸めない値で同じ置き方
   */
  private mbApplyPhoneView(v: View, pic: HTMLElement, animate: boolean): void {
    const box = this.mbBoxNow(v);
    const dpr = this.mbDpr();
    const side = sideways(v.rotationDeg);
    const r = box ? boxRect(box) : { x: v.x, y: v.y, w: (side ? H : W) * v.scale, h: (side ? W : H) * v.scale };
    const ew = side ? r.h : r.w;
    const eh = side ? r.w : r.h;
    // ★V246g (A-199): Android の WebView は、回した枠の中の canvas の位置（余白 2＋線 2）を画素に切り捨てて描く。
    //  Android のスマホの枠は余白と線を持たず、線は影で描く（android.css の ★V246g の節）＝canvas は枠の左上ちょうど（寄りの数え方は要らない）
    const android = document.documentElement.classList.contains("mb-android");
    const LINE = android ? 0 : 2; // 縁の線（枠の箱の左上から絵の中身まで）
    const OUT = android ? 0 : PIC_BORDER - LINE; // 線の外の透明（margin）
    const a = (v.rotationDeg * Math.PI) / 180;
    const lx = (LINE + ew / 2) * (this.mbFlip ? -1 : 1);
    const ly = LINE + eh / 2;
    const px = r.x + r.w / 2 - (lx * Math.cos(a) - ly * Math.sin(a)) - (box ? PHONE_HAIR / dpr : 0);
    const py = r.y + r.h / 2 - (lx * Math.sin(a) + ly * Math.cos(a)) - (box ? PHONE_HAIR / dpr : 0);
    pic.style.width = `${ew}px`;
    pic.style.height = `${eh}px`;
    pic.classList.toggle("mb-settling", animate && !this.mbReducedMotion());
    this.mbPicLayout(pic, { sx: ew / W, sy: eh / H });
    // 枠の箱は、線の外の透明 2（margin）の内に置かれる＝位置から引く
    pic.style.transform = `translate(${px - OUT}px, ${py - OUT}px) rotate(${v.rotationDeg}deg)${this.mbFlip ? " scaleX(-1)" : ""}`;
    // ★V241k (D-M3-36): めくるの軸（枠の左上＝線の外の透明 2 の内）から、見えている絵の真ん中までの縦の距離
    pic.style.setProperty("--mb-page-cy", `${mbPageCy(r.y + r.h / 2 - (box ? PHONE_HAIR / dpr : 0), OUT)}px`);
    this.mbSyncHud();
    this.mbPlaceDecide(); // ★V241k (D-M3-43): ［全体を見る］と地図が動いたら置き直す
    this.mbPaintUi();
  }
  /** 絵の canvas の置き方を切り替える: スマホ＝320×240 のまま拡大の行列で合わせる（軸は左上）／広と中＝今までどおり枠いっぱい（書いた値を消す） */
  private mbPicLayout(pic: HTMLElement, scale: { sx: number; sy: number } | null): void {
    pic.style.transformOrigin = scale ? "0 0" : "";
    for (const cv of [this.mbArt, this.mbOvPix]) {
      if (!cv) continue;
      cv.style.width = scale ? `${W}px` : "";
      cv.style.height = scale ? `${H}px` : "";
      cv.style.transformOrigin = scale ? "0 0" : "";
      cv.style.transform = scale ? `scale(${scale.sx}, ${scale.sy})` : "";
    }
  }

  /** 画面の座標 → 絵の画素の座標（小数・画素 n が [n, n+1)） */
  private mbToPixel(x: number, y: number): { x: number; y: number } {
    const v = this.mbView;
    if (!v) return { x: -1, y: -1 };
    // ★V241d (§3-6): スマホは絵の箱から数える（触った画素に映っているドット。右下の端でも）。キーボードで絵ごと上へずらしている分は引く
    const box = this.mbBoxNow(v);
    if (box) return boxToPixel(x, y - this.mbStageShift(), box, v.rotationDeg, this.mbFlip);
    const c = this.mbCenter(v);
    const a = (-v.rotationDeg * Math.PI) / 180;
    let dx = x - c.x;
    const dy = y - c.y;
    const rx = dx * Math.cos(a) - dy * Math.sin(a);
    const ry = dx * Math.sin(a) + dy * Math.cos(a);
    dx = this.mbFlip ? -rx : rx;
    return { x: dx / v.scale + W / 2, y: ry / v.scale + H / 2 };
  }

  /** 絵の画素の座標 → 画面の座標 */
  private mbToScreen(px: number, py: number, v = this.mbView): { x: number; y: number } {
    if (!v) return { x: 0, y: 0 };
    const box = this.mbBoxNow(v);
    if (box) return boxToScreen(px, py, box, v.rotationDeg, this.mbFlip);
    const c = this.mbCenter(v);
    let dx = (px - W / 2) * v.scale;
    const dy = (py - H / 2) * v.scale;
    if (this.mbFlip) dx = -dx;
    const a = (v.rotationDeg * Math.PI) / 180;
    return { x: c.x + dx * Math.cos(a) - dy * Math.sin(a), y: c.y + dx * Math.sin(a) + dy * Math.cos(a) };
  }

  private mbCenter(v: View): { x: number; y: number } {
    const rot = ((v.rotationDeg % 360) + 360) % 360;
    const rotated = Math.abs((rot % 180) - 90) < 45;
    return { x: v.x + ((rotated ? H : W) * v.scale) / 2, y: v.y + ((rotated ? W : H) * v.scale) / 2 };
  }

  /** ジェスチャー（2 本指で動かす・ピンチ・ひねる＝同時。離すと寄る 0.16s） */
  private mbGesture(g: GestureUpdate): void {
    if (!this.mbView || this.mbNarrow) return;
    if (this.mbPh()) {
      this.mbPhGesture(g);
      return;
    }
    const geo = this.mbGeo();
    if (!geo) return;
    const fit = geo.fit;
    if (g.phase === "start") {
      this.mbKeys?.notePanned(); // ★V225 (K): Space を押している間に絵を動かしたら、すぐ離しても再生にしない
      this.mbBase = { ...this.mbView };
      this.mbLive = true;
      // ★V222 (E-5): 縦のまとめたボタンの一覧は、2 本指で触れたら閉じる
      if (this.mbShape === "medium" && this.mbStrip && isGroupTool(this.mbStrip)) this.mbCloseTransient();
      return;
    }
    const base = this.mbBase ?? this.mbView;
    if (g.phase === "revert" || this.mbResizing) {
      this.mbView = base;
      this.mbBase = null;
      this.mbLive = false;
      this.mbApplyView(true);
      return;
    }
    // 始めの中心の下の絵の点が、いまの中心に付いてくる
    const s = liveScale(base.scale * g.scale, fit);
    const k = s / base.scale;
    const c0 = { x: g.center.x - g.pan.dx, y: g.center.y - g.pan.dy };
    const bc = this.mbCenter(base);
    const a = (g.rotationDeg * Math.PI) / 180;
    const ox = (bc.x - c0.x) * k;
    const oy = (bc.y - c0.y) * k;
    const ncx = g.center.x + ox * Math.cos(a) - oy * Math.sin(a);
    const ncy = g.center.y + ox * Math.sin(a) + oy * Math.cos(a);
    const rotDeg = base.rotationDeg + g.rotationDeg;
    const live: View = { scale: s, rotationDeg: rotDeg, x: 0, y: 0 };
    const lc = this.mbCenter({ ...live, x: 0, y: 0 });
    live.x = ncx - lc.x;
    live.y = ncy - lc.y;
    this.mbView = live;
    this.mbShowZoomBadge(true);
    if (g.phase === "move") {
      this.mbApplyView(false);
      return;
    }
    // end: 寄る・吸い付く
    this.mbLive = false;
    this.mbBase = null;
    this.mbView = settleGeo(live, g.center, geo);
    this.mbApplyView(true);
    this.mbShowZoomBadge(false);
  }

  /**
   * ★V241d (REQ v0.6 §3-2・§3-3・§3-7): スマホの置き方の 2 本指（とホイール・キーボードの拡大縮小）。決まりは view/phoneView.ts。
   *  - 1 こまごとに、前の姿から続ける（広げる中心は指の真ん中・指ごと動かせば絵も付いてくる）。倍率と位置の範囲は毎回当てる（触れている間も外へ出ない）
   *  - 指を離しても倍率は寄せない。回転だけ 0°・90°・180°・270° に吸い付く
   *  - 手のひら・3 本目（revert）と、大きさが変わった・絵の場所が変わった（打ち切り）は、始める前の姿か、いまの姿のまま
   */
  private mbPhGesture(g: GestureUpdate): void {
    const v = this.mbView;
    const area = this.mbArea();
    if (!v || !area) return;
    // 大きさが変わっている途中に届いた終わりは、始める前の姿へそのまま戻す（古い置き方と新しい大きさの混ざった絵の場所で範囲を当てない。
    //  範囲は、このあとの持ち越し〔mbLayout の phoneCarry〕が新しい絵の場所で当てる）
    if (this.mbResizing && g.phase !== "start") {
      const base = this.mbPinch.takeBase();
      if (base) this.mbView = base;
      this.mbLive = false;
      return;
    }
    const r = this.mbPinch.feed(v, g, area, this.mbDpr());
    if (!r) return;
    if (r.started) {
      this.mbKeys?.notePanned();
      this.mbStopTween();
      // 小窓（色・太さ）と扇は、2 本指で触れたら閉じる（一時的に開くもの）
      if (this.mbPop !== null || this.mbFan !== null) this.mbCloseTransient();
    }
    this.mbLive = r.live;
    this.mbView = r.view;
    this.mbApplyView(r.turned || r.reverted);
  }

  /** ★V241d (§3-4): ［全体を見る］。0.18 秒で全体へ寄る（「動きを減らす」の設定では一瞬）。向き（回転と左右反転）は変えない。
   *  寄っている途中に絵の場所へ触れたら、そこで止まる（mbStopTween＝入力の頭で呼ぶ） */
  private mbFitTween(): void {
    const v = this.mbView;
    const area = this.mbArea();
    if (!v || !area || this.mbLive) return;
    this.mbStopTween();
    this.mbWheel?.drop();
    const dpr = this.mbDpr();
    const to = phoneFit(area, v.rotationDeg, dpr);
    if (this.mbReducedMotion()) {
      this.mbView = to;
      this.mbApplyView(false);
      return;
    }
    const from = { ...v, rotationDeg: to.rotationDeg };
    const t0 = performance.now();
    const tw = { raf: 0 };
    const tick = (now: number): void => {
      if (this.mbTween !== tw) return;
      const t = (now - t0) / PHONE_FIT_MS;
      const a = this.mbArea();
      if (!a) {
        this.mbTween = null;
        return;
      }
      this.mbView = t >= 1 ? to : phoneClamp(phoneTween(from, to, t, a), a, dpr);
      this.mbApplyView(false);
      if (t >= 1) this.mbTween = null;
      else tw.raf = requestAnimationFrame(tick);
    };
    this.mbTween = tw;
    tw.raf = requestAnimationFrame(tick);
  }
  /** ［全体を見る］の寄りを、いまの姿で止める */
  private mbStopTween(): void {
    if (!this.mbTween) return;
    cancelAnimationFrame(this.mbTween.raf);
    this.mbTween = null;
  }

  /** ★V241d (§3-8): スマホの置き方で、絵の場所が変わった（ツールを隠す／表示する・低のパネルの開け閉め）。
   *  進んでいる 2 本指・寄り・ホイールを打ち切り、決まり（phoneCarry）で持ち越す。animate＝全体から全体へ動くときだけ寄る */
  private mbPhAreaChanged(animate: boolean): void {
    const next = this.mbArea();
    if (!next || !this.mbView) return;
    this.mbStopTween();
    this.mbWheel?.drop();
    this.mbLive = false;
    this.mbBase = null;
    this.mbPinch.abort();
    const dpr = this.mbDpr();
    const before = this.mbView;
    this.mbView = phoneCarry(this.mbPhArea, next, before, "tools", dpr);
    this.mbPhArea = next;
    const moved = before.x !== this.mbView.x || before.y !== this.mbView.y || before.scale !== this.mbView.scale;
    this.mbApplyView(animate && moved);
  }

  /** 倍率の札（拡大縮小している間と、離してから 1.3 秒） */
  private mbShowZoomBadge(live: boolean): void {
    const el = this.mbEl.zoomBadge;
    const v = this.mbView;
    if (!el || !v) return;
    // ★V241 (UI §5-12): 狭は、拡大している間ずっと出る札（押すと fit）と全体の地図（mbSyncHud）。暗い札は出さない
    if (this.mbPh()) {
      el.classList.remove("mb-show");
      this.mbSyncHud();
      return;
    }
    const fit = this.mbGeo()?.fit ?? null;
    el.replaceChildren(txt("mb-zoom-num mb-num", `×${Math.round(v.scale * 10) / 10}`));
    if (!live) el.append(txt("mb-zoom-label", v.scale === fit ? mt("mb.zoom.fit.label") : mt("mb.zoom.dotExact.label")));
    el.classList.add("mb-show");
    // 見える範囲の下の中央（下から 16・札の高さ 40）
    const vis = this.mbGeo()?.vis ?? null;
    if (vis) {
      el.style.left = `${vis.x + vis.w / 2}px`;
      // ★V223 (F-4): 島が開いていれば島の上 16（見える範囲の計算と fit・端の決まりは変えない＝島は絵の上に浮かぶだけ）
      const it = this.mbIslandTop();
      el.style.top = `${Math.min(vis.y + vis.h - 16 - 40, it === null ? Infinity : it - ISLAND.badgeClear - 40)}px`;
    }
    if (this.mbZoomBadgeTimer) clearTimeout(this.mbZoomBadgeTimer);
    this.mbZoomBadgeTimer = live ? null : setTimeout(() => el.classList.remove("mb-show"), 1300);
  }

  private mbReducedMotion(): boolean {
    return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  /** 表示のパネル: 回転を 0° に戻す・大きさを戻す・左右反転 */
  private mbResetRotation(): void {
    if (!this.mbView) return;
    // ★V241d (§3-7): スマホは、吸い付いたあとと同じ決まり（絵の真ん中を軸に 0° へ・倍率が全体より小さければ全体・全体を見ていたら全体）
    const area = this.mbArea();
    if (area) {
      const dpr = this.mbDpr();
      this.mbStopTween();
      const wasFit = phoneIsFit(this.mbView, area, dpr);
      this.mbView = wasFit ? phoneFit(area, 0, dpr) : phoneRelease(viewFromCenter(viewCenter(this.mbView), this.mbView.scale, 0), area, dpr, false, this.mbView.rotationDeg);
      this.mbApplyView(true);
      return;
    }
    const c = this.mbCenter(this.mbView);
    const v: View = { ...this.mbView, rotationDeg: 0 };
    const nc = this.mbCenter(v);
    v.x += c.x - nc.x;
    v.y += c.y - nc.y;
    const vis = this.mbGeo()?.vis;
    if (!vis) return;
    this.mbView = clampToEdges(v, vis, this.mbDpr());
    this.mbApplyView(true);
  }
  private mbResetZoom(): void {
    // ★V241d (§3-7): スマホの「大きさを戻す」は［全体を見る］と同じ動き（向きは変えない）
    if (this.mbPh()) {
      this.mbFitTween();
      return;
    }
    const geo = this.mbGeo();
    if (!geo || !this.mbView) return;
    const o = geo.open;
    this.mbView = { ...o, rotationDeg: this.mbView.rotationDeg };
    const vis = geo.vis;
    if (this.mbView.rotationDeg % 180 !== 0) this.mbView = clampToEdges(this.mbView, vis, this.mbDpr());
    this.mbApplyView(true);
  }

  /** ツールを隠す・表示する（絵の倍率と位置は変えない＝見える範囲だけ変わる） */
  private mbToggleTools(): void {
    // ★V241d (REQ v0.6 §3-8): スマホは、絵の場所が変わる決まり 1 つで持ち越す（全体は全体へ・広げた絵は動かさない）。
    //  途中のパネルの開け閉めでは絵を動かさず（mbPhHold）、最後に 1 回だけ決める
    this.mbPhHold = true;
    try {
      this.mbToggleToolsInner();
    } finally {
      this.mbPhHold = false;
    }
    if (this.mbPh()) {
      this.mbPlace();
      this.mbPhAreaChanged(true);
    }
  }
  private mbPhHold = false;
  private mbToggleToolsInner(): void {
    this.mbToolsHidden = !this.mbToolsHidden;
    if (this.mbToolsHidden) {
      // ★V223 (F-4): 島も閉じて覚える（表示に戻すと開く＝パネルと同じ。決まりは timeline.ts の hideTools・showTools）
      this.mbHiddenMemo = hideTools(this.mbIslandState()).memo;
      this.mbHiddenShape = this.mbShape;
      this.mbPanelBeforeHide = this.mbPanel;
      this.mbCloseEverything();
      this.mbSetIsland(false);
      this.mbIslandMemo = null;
    } else {
      let back = this.mbHiddenMemo ? showTools(this.mbIslandState(), this.mbHiddenMemo) : null;
      this.mbHiddenMemo = null;
      // 隠している間に区分が替わっていたら、覚えた島とパネルを新しい区分の形にする（縦の覚えを横へ持ち込まない）
      if (back?.island && this.mbHiddenShape !== this.mbShape) back = carryOpenIsland(this.mbHiddenShape, this.mbShape, back);
      // ★V241: 隠している間に区分が替わっていたら、覚えたパネルも新しい区分の形にする（狭のその他のシートは狭の外へ持ち出さない・
      //  狭のツールのシートは、帯のあるツールならその帯）
      let stripBack: Tool | null = null;
      if (this.mbPanelBeforeHide && this.mbHiddenShape !== this.mbShape) {
        const c = carryOpen(this.mbHiddenShape, this.mbShape, { panel: this.mbPanelBeforeHide, strip: null, more: false, frameBar: false, panelMemo: null });
        this.mbPanelBeforeHide = c.panel;
        if (isPhone(this.mbHiddenShape) && !isPhone(this.mbShape) && c.panel === "toolset" && TOOLS.find((d) => d.id === this.tool)?.format === "strip") {
          this.mbPanelBeforeHide = null;
          stripBack = this.tool;
        }
      }
      if (this.mbPanelBeforeHide) {
        this.mbOpenPanel(this.mbPanelBeforeHide);
        this.mbPanelBeforeHide = null;
      }
      if (stripBack) this.mbOpenStrip(stripBack);
      if (back?.island) {
        this.mbIslandMemo = back.islandMemo;
        this.mbSetIsland(true);
        if (back.panel && !this.mbPanel) this.mbShowPanel(back.panel);
      }
    }
    this.mbRoot?.classList.toggle("mb-tools-hidden", this.mbToolsHidden);
    this.mbSyncHideBtn();
    this.mbSyncHud();
    // ★V241 (REQ §3-3): 狭は［ツールを表示］が右上に残るので、文も「右上のボタン」（広と中の文は変えない）
    // ★V241c (A-186): 文はボタンが実際に残る角を言う（showToolsCorner＝利き手が左の低は左下）
    const corner = showToolsCorner(this.mbShape, this.mbHand);
    const four = this.mbOpts.fourFingerTap;
    if (this.mbToolsHidden)
      showToast(
        corner === "top-right"
          ? four ? mt("mb.tools.hidden.phone.toast") : mt("mb.tools.hiddenNoTap.phone.toast")
          : corner === "bottom-left"
            ? four ? mt("mb.tools.hidden.left.toast") : mt("mb.tools.hiddenNoTap.left.toast")
            : four ? mt("mb.tools.hidden.toast") : mt("mb.tools.hiddenNoTap.toast"),
      );
  }

  /** キーボードが出たら、文字の帯と浮かんでいる文字が隠れないように（L6）。
   *  ★V222: 縦でも同じ（帯は下端をキーボードの上 8 へ・浮かんでいる文字が隠れるなら絵ごと上へずらす）。キーボードが出たかは、
   *  最後に決めた画面の高さ（mbLastSize）と見えている高さで見る（キーボードでは区分を決め直さない＝E-3） */
  /** ソフトウェアキーボードが出ているか（最後に決めた画面の高さと見えている高さ） */
  private mbKeyboardUp(): boolean {
    const vv = window.visualViewport;
    if (!vv) return false;
    return (this.mbLastSize?.h ?? this.mbScreen().h) - vv.height > 80;
  }

  private mbKeyboardFit(): void {
    const vv = window.visualViewport;
    const stage = this.mbEl.stage;
    if (!vv || !stage) return;
    const layoutH = this.mbLastSize?.h ?? this.mbScreen().h;
    const kb = layoutH - vv.height > 80;
    // ★V241d (REQ v0.6 §5-4): 低は、キーボードが出ている間は下のツールバーを出さない（上のツールバーは残す）。閉じたら戻す。絵の倍率と位置は変えない
    this.mbRoot?.classList.toggle("mb-kb-low", kb && this.mbShape === "low");
    // ★V223 (F-8): 縦の色の値の欄にフォーカスがあってキーボードが出たら、パネルを、欄がキーボードの上 8 に来るまで上へ寄せる
    //  （絵に重なってよい・フォーカスが外れたら戻す）
    const panel = this.mbEl.panel;
    let sheetTop: number | null = null;
    let sheetSides: { left: number; right: number } | null = null;
    if (panel) {
      // ★V223: フォーカスのある欄そのものを見る（覚えてある cpHex は、パネルを組み直すと別の要素になる）
      const act = document.activeElement;
      // ★V241: 狭のシートは、中の文字の欄（文字のツールの欄・変形の数・色の値）のどれでも同じに寄せる
      const inSheet = this.mbPh() && (act instanceof HTMLInputElement || act instanceof HTMLTextAreaElement) && panel.contains(act);
      const hexIn = inSheet ? (act as HTMLElement) : act instanceof HTMLInputElement && act.classList.contains("mb-hexin") && panel.contains(act) ? act : null;
      // ★V242 (B-7): Android は、キーボードの分だけ頁そのものが低くなる（MainActivity.kt が画面を内側に置く＝いまの画面の高さが、最後に決めた
      //  高さより低い）。下の帯は頁の下に付いたまま上がるので、狭のシートは持ち上げる代わりに、低くなった頁でのシートの場所
      //  （高さの下限 220・上の段の下 8 より上には出ない＝phone.ts の narrowGeometry）へ置き、フォーカスのある欄を見える所へ送る。
      //  持ち上げるだけだと、シートが下の帯との間の 58 に潰れて、欄も設定も見えなかった。キーボードを畳んだら元の場所へ（mbPlaceIsland）。
      //  iOS は頁の高さが変わらないので、今までどおり持ち上げる
      const shrunk = kb && keyboardShrunkPage(layoutH, this.mbScreen().h);
      // ★V241d (REQ v0.6 §4-7・§5-4): スマホで、シート（パネル）の中の欄にフォーカスがあってキーボードが出たら、シートを上の段の下 8 まで広げた
      //  場所に置き、欄をシートの頭のすぐ下へ送る＝欄と、そのすぐ下の［やめる］［決定］が、キーボード（とその上の帯）より上に見える。
      //  持ち上げる量を見えている高さから数える形だと、キーボードの上の帯の分が入らない端末で欄が隠れた（シミュレーターの写し）
      const fieldToTop = (): void => {
        const head = panel.querySelector(":scope > .mb-panel-head") as HTMLElement | null;
        // ★V241e: 頭を出していないとき（低でキーボードが出ている間の文字のパネル＝low.css）は、パネルの上端から数える
        const hb = head?.getBoundingClientRect() ?? null;
        const under = (hb && hb.height > 0 ? hb.bottom : panel.getBoundingClientRect().top) + 8;
        panel.scrollTop += (act as HTMLElement).getBoundingClientRect().top - under;
      };
      if (inSheet && kb && this.mbShape === "narrow") {
        const { w, h: hNow } = this.mbScreen();
        const ng = narrowGeometry(w, shrunk ? hNow : layoutH, safeInsets());
        // ★V241e (REQ v0.6 §8・A-192): iPhone の縦も、字を打ち始めると頁の高さが縮むことがある。そのとき「低くなった頁でのシートの場所」
        //  （下の端から数える）へ置くと、iPhone では頁の下の端がキーボードの下なので、欄と［確定］がキーボードに隠れた（シミュレーター）。
        //  低くなった頁での場所へ置くのは、頁そのものがキーボードの上に収まる Android だけ（V242 の決まりのまま）。
        //  iPhone は、頁が低くなっても、ならなくても、上の段の下 8 まで広げた場所に置く（上から数える＝キーボードの高さの数に頼らない）
        const top = shrunk && document.documentElement.classList.contains("mb-android") ? ng.sheet.y : ng.sheetFull.y;
        panel.style.transform = "";
        panel.style.top = `${top}px`;
        this.mbKbSheet = true;
        fieldToTop();
        sheetTop = top;
      } else if (inSheet && kb && this.mbShape === "low") {
        // 低（横）: 残った高さ（Android のスマホの横で 110 前後）に、パネルを上 8〜下 8 で置き、欄を見える所へ送る。
        //  パネルは横に寄っているので、浮かんでいる文字は、パネルに横で重なるときだけ上へずらす（重ならなければ絵は動かさない）
        // ★V241d (REQ v0.6 §5-4): iPhone の横も頁が低くなる（393 → 236）。上のツールバーの下 8〜下 8 に置く（下のツールバーは出さない）
        panel.style.transform = "";
        panel.style.top = `${LOW.barH + LOW.edge}px`;
        panel.style.bottom = `${shrunk ? LOW.edge : Math.max(LOW.edge, layoutH - vv.height + LOW.edge)}px`;
        this.mbKbSheet = true;
        fieldToTop();
        const pr = panel.getBoundingClientRect();
        sheetTop = pr.top;
        sheetSides = { left: pr.left, right: pr.right };
      } else {
        if (this.mbKbSheet) {
          this.mbKbSheet = false;
          this.mbPlaceIsland();
        }
        let up = 0;
        if (kb && hexIn) {
          panel.style.transform = "";
          // ★キーボードが出ると、iOS は見えている範囲を下へ送る（vv.offsetTop）。このあと送りを 0 に戻す（下の scrollTo）ので、
          //  欄の位置は送りの分を足して数える（足さないと「隠れていない」と数えて、戻したあと欄がキーボードの下に残る）
          up = Math.max(0, hexIn.getBoundingClientRect().bottom + vv.offsetTop + 8 - vv.height);
        }
        panel.style.transform = up ? `translateY(${-up}px)` : "";
        // ★V241: 狭のシートを持ち上げたら、浮かんでいる文字がシートの下に隠れないように、シートの上端を「帯の上端」として下の計算に渡す
        if (inSheet && kb) sheetTop = panel.getBoundingClientRect().top;
      }
    }
    let shift = 0;
    if (kb && this.textDraft) {
      const p = this.mbToScreen(this.textDraft.x, this.textDraft.y + this.textDraft.size * 1.4);
      const limit = vv.height - 16;
      if (p.y > limit) shift = limit - p.y;
    }
    let popTop = Infinity;
    let popL = 0;
    let popR = 0;
    for (const el of [this.mbEl.strip, this.mbEl.list]) {
      if (!el || el.hidden) continue;
      if (kb) {
        const top = Math.max(8, vv.height - el.offsetHeight - 8);
        el.style.top = `${top}px`;
        el.style.bottom = "auto";
        const r = el.getBoundingClientRect();
        popTop = top;
        popL = r.left;
        popR = r.right;
      } else {
        el.style.top = el.dataset.top ?? "";
        el.style.bottom = el.dataset.bottom ?? "";
      }
    }
    if (sheetTop !== null) {
      popTop = sheetTop;
      popL = sheetSides ? sheetSides.left : 0;
      popR = sheetSides ? sheetSides.right : this.mbScreen().w;
    }
    if (kb && this.textDraft) {
      // 浮かんでいる文字が、キーボードの上の帯に重なるなら、帯の上まで絵ごと上へずらす
      const a = this.mbToScreen(this.textDraft.x, this.textDraft.y + this.textDraft.size * 1.4);
      const b = this.mbToScreen(this.textDraft.x + this.textDraft.size * Math.max(1, this.textDraft.text.length), this.textDraft.y);
      const overlap = Math.max(a.x, b.x) > popL && Math.min(a.x, b.x) < popR;
      const limit = overlap ? Math.min(vv.height - 16, popTop - 8) : vv.height - 16;
      shift = a.y > limit ? limit - a.y : 0;
    }
    stage.style.transform = shift ? `translateY(${shift}px)` : "";
    window.scrollTo(0, 0);
  }

  // =====================================================================================
  // 重ねる層
  // =====================================================================================

  /** 画面の解像度の層（選択の点線・変形の取っ手・四隅・格子・ホバー・予測の線） */
  private mbPaintUi(): void {
    const cv = this.mbOvUi;
    const v = this.mbView;
    if (!cv || !v) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    this.mbStats.overlayPaints++;
    const dpr = this.mbDpr();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const P = (x: number, y: number) => this.mbToScreen(x, y);
    // ピクセル格子（×8 から・物理 1 画素・回っている途中は出さない）
    // ★V241d (REQ v0.6 §3-6): スマホは触れている間も出す・線は「そのドットを映している最初の画素」に 1 本ずつ（絵の箱から数える）
    const gbox = this.mbBoxNow(v);
    if (gbox) {
      if (this.mbGrid && v.scale >= PHONE_GRID_MIN - 1e-9) this.mbPaintPhoneGrid(ctx, gbox);
    } else if (this.mbGrid && v.scale >= 8 && v.rotationDeg % 90 === 0 && !this.mbLive) this.mbPaintGrid(ctx, v, dpr);
    const lw = 1 / dpr;
    // 選択の点線
    const outline = this.mbSelOutlineNow();
    if (outline) {
      const path = new Path2D();
      const { pts, loops } = outline.o;
      for (let k = 0; k + 1 < loops.length; k++) {
        const s = loops[k];
        const e = loops[k + 1];
        if (e - s < 2) continue;
        const p0 = P(pts[2 * s] + outline.dx, pts[2 * s + 1] + outline.dy);
        path.moveTo(p0.x, p0.y);
        for (let q = s + 1; q < e; q++) {
          const p = P(pts[2 * q] + outline.dx, pts[2 * q + 1] + outline.dy);
          path.lineTo(p.x, p.y);
        }
        path.closePath();
      }
      ctx.lineWidth = 1;
      ctx.strokeStyle = SKETCH.paper;
      ctx.stroke(path);
      ctx.strokeStyle = SKETCH.ink;
      ctx.setLineDash([4, 4]);
      ctx.lineDashOffset = -this.mbAntsPhase;
      ctx.stroke(path);
      ctx.setLineDash([]);
    }
    // 囲んでいる途中の線（自由選択・囲い塗り）
    const trail = this.lassoPts.length > 1 ? this.lassoPts : this.enclosePts.length > 1 ? this.enclosePts : null;
    if (trail) {
      ctx.beginPath();
      const p0 = P(trail[0].x, trail[0].y);
      ctx.moveTo(p0.x, p0.y);
      for (const q of trail.slice(1)) {
        const p = P(q.x, q.y);
        ctx.lineTo(p.x, p.y);
      }
      ctx.strokeStyle = SKETCH.paper;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.strokeStyle = SKETCH.ink;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    // 変形の枠と取っ手
    if (this.xformActive && this.floatBuf) {
      const f = this.floatBuf;
      const tr = this.xform;
      const cx = f.ox + f.w / 2 + tr.tx;
      const cy = f.oy + f.h / 2 + tr.ty;
      const hw = Math.abs((f.w / 2) * tr.sx);
      const hh = Math.abs((f.h / 2) * tr.sy);
      const corner = (sx: number, sy: number) => {
        const ca = Math.cos(tr.angle);
        const sa = Math.sin(tr.angle);
        return P(cx + sx * hw * ca - sy * hh * sa, cy + sx * hw * sa + sy * hh * ca);
      };
      const q = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
      ctx.strokeStyle = SKETCH.handle;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      q.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.stroke();
      const hs = this.xformHandleWorld();
      const knob = this.clampedHandle(hs[4].x, hs[4].y) ?? hs[4];
      const k1 = P(hs[5].x, hs[5].y);
      const k2 = P(knob.x, knob.y);
      ctx.beginPath();
      ctx.moveTo(k1.x, k1.y);
      ctx.lineTo(k2.x, k2.y);
      ctx.stroke();
      for (let i = 0; i < hs.length; i++) {
        const cl = this.clampedHandle(hs[i].x, hs[i].y);
        const p = P((cl ?? hs[i]).x, (cl ?? hs[i]).y);
        this.mbSquare(ctx, p.x, p.y, cl ? SKETCH.handle : SKETCH.paper, SKETCH.handle);
      }
    }
    // 四隅
    if (this.cornerActive && this.cornerPts.length === 4) {
      ctx.strokeStyle = SKETCH.corner;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      this.cornerPts.forEach((c, i) => {
        const p = P(c.x, c.y);
        if (i) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
      });
      ctx.closePath();
      ctx.stroke();
      for (const c of this.cornerHandles()) {
        const p = P(c.x, c.y);
        this.mbSquare(ctx, p.x, p.y, SKETCH.paper, SKETCH.corner);
      }
    }
    // ホバーの輪（太さ）
    if (this.mbHover) {
      const p = P(this.mbHover.x + 0.5, this.mbHover.y + 0.5);
      const r = Math.max(2, (this.penSize / 2) * v.scale);
      ctx.strokeStyle = SKETCH.corner;
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (this.mbHover.style === "ring") ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      else {
        ctx.moveTo(p.x - 8, p.y);
        ctx.lineTo(p.x + 8, p.y);
        ctx.moveTo(p.x, p.y - 8);
        ctx.lineTo(p.x, p.y + 8);
      }
      ctx.stroke();
    }
    // 予測の仮の線（確定の線には使わない）
    if (this.mbPredicted && this.mbPredicted.length > 1) {
      ctx.strokeStyle = SKETCH.corner;
      ctx.lineWidth = Math.max(1, this.penSize * v.scale * 0.5);
      ctx.beginPath();
      this.mbPredicted.forEach((s, i) => {
        const p = P(s.x, s.y);
        if (i) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
      });
      ctx.stroke();
    }
    void lw;
  }

  private mbSquare(ctx: CanvasRenderingContext2D, x: number, y: number, fill: string, stroke: string): void {
    const r = 6;
    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.5;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    ctx.strokeRect(x - r, y - r, r * 2, r * 2);
  }

  /** ピクセル格子（各ドットの左端と上端の 1 物理画素・境目の 1〜319 列・1〜239 行・外側の縁には引かない） */
  private mbPaintGrid(ctx: CanvasRenderingContext2D, v: View, dpr: number): void {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = GRID_RGBA;
    const cw = ctx.canvas.width;
    const ch = ctx.canvas.height;
    const a = this.mbToScreen(0, 0, v);
    const b = this.mbToScreen(W, H, v);
    const x0 = Math.min(a.x, b.x) * dpr;
    const x1 = Math.max(a.x, b.x) * dpr;
    const y0 = Math.min(a.y, b.y) * dpr;
    const y1 = Math.max(a.y, b.y) * dpr;
    const step = v.scale * dpr;
    const cols = Math.round((x1 - x0) / step);
    const rows = Math.round((y1 - y0) / step);
    const top = Math.max(0, Math.round(y0));
    const bot = Math.min(ch, Math.round(y1));
    const lef = Math.max(0, Math.round(x0));
    const rig = Math.min(cw, Math.round(x1));
    for (let i = 1; i < cols; i++) {
      const x = Math.round(x0 + i * step);
      if (x >= 0 && x < cw) ctx.fillRect(x, top, 1, bot - top);
    }
    for (let j = 1; j < rows; j++) {
      const y = Math.round(y0 + j * step);
      if (y >= 0 && y < ch) ctx.fillRect(lef, y, rig - lef, 1);
    }
    ctx.restore();
  }

  /** ★V241d (§3-6): スマホの格子。縦の線・横の線とも、境目ごとに「そのドットを映している最初の画素」（view/phoneView.ts の gridLines）。
   *  重ねる層はキーボードで絵ごとずれない（絵の地の中）ので、箱の位置のまま描く */
  private mbPaintPhoneGrid(ctx: CanvasRenderingContext2D, b: DeviceBox): void {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = GRID_RGBA;
    const cw = ctx.canvas.width;
    const ch = ctx.canvas.height;
    const top = Math.max(0, b.y);
    const bot = Math.min(ch, b.y + b.h);
    const lef = Math.max(0, b.x);
    const rig = Math.min(cw, b.x + b.w);
    if (bot > top && rig > lef) {
      for (const x of gridLines(b.x, b.w, b.cols, cw, b.lag?.x ?? 0)) ctx.fillRect(x, top, 1, bot - top);
      for (const y of gridLines(b.y, b.h, b.rows, ch, b.lag?.y ?? 0)) ctx.fillRect(lef, y, rig - lef, 1);
    }
    ctx.restore();
  }

  /** 選択の境目（作り直すのはマスクの実体が替わったときだけ） */
  private mbSelOutlineNow(): { o: SelOutline; dx: number; dy: number } | null {
    if (!this.selMask || this.xformActive) return null;
    if (this.tool === "select" && this.shapeStart) return null;
    if (this.dragMode === "selmove") return null;
    const drag = this.selMaskDrag;
    const src = drag ? drag.base : this.selMask;
    if (src !== this.mbSelSrc || !this.mbSelOutline) {
      this.mbSelSrc = src;
      this.mbSelOutline = selectionOutline(src, W, H);
    }
    if (this.mbSelOutline.edges === 0) return null;
    return { o: this.mbSelOutline, dx: drag ? drag.dx : 0, dy: drag ? drag.dy : 0 };
  }

  /** 点線を動かす（選択があるときだけ＝C12: 選択が無いとき、何もしていない間は描き直さない） */
  private mbSyncAnts(): void {
    const want = !!this.selMask && !this.xformActive && !this.mbReducedMotion();
    if (want && !this.mbAntsTimer) {
      const tick = () => {
        this.mbAntsTimer = null;
        if (!this.selMask || this.xformActive || !this.mbRoot) return;
        this.mbAntsPhase = (this.mbAntsPhase + 1) % 8;
        this.mbPaintUi();
        this.mbAntsTimer = setTimeout(tick, ANTS_MS);
      };
      this.mbAntsTimer = setTimeout(tick, ANTS_MS);
    } else if (!want) this.mbStopAnts();
  }
  private mbStopAnts(): void {
    if (this.mbAntsTimer) clearTimeout(this.mbAntsTimer);
    this.mbAntsTimer = null;
  }

  /** 絵と同じ 320×240 の層（選択の色・変形の絵・文字の下書き） */
  private mbOvCtx(): CanvasRenderingContext2D | null {
    return this.mbOvPix?.getContext("2d") ?? null;
  }

  private mbFloatCanvas(f: { w: number; h: number; data: ArrayLike<number> }): HTMLCanvasElement {
    const hit = this.mbFloatCv.get(f);
    if (hit) return hit;
    const cv = document.createElement("canvas");
    cv.width = f.w;
    cv.height = f.h;
    const ctx = cv.getContext("2d")!;
    const img = ctx.createImageData(f.w, f.h);
    const lut = this.project.colorTable;
    for (let i = 0; i < f.w * f.h; i++) {
      const v = f.data[i];
      if (v === 0) continue;
      const hex = lut[v] ?? SKETCH.textClear;
      img.data[i * 4] = parseInt(hex.slice(1, 3), 16);
      img.data[i * 4 + 1] = parseInt(hex.slice(3, 5), 16);
      img.data[i * 4 + 2] = parseInt(hex.slice(5, 7), 16);
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    this.mbFloatCv.set(f, cv);
    return cv;
  }

  // =====================================================================================
  // パネル・帯・メニュー（開くのは 1 つだけ）
  // =====================================================================================

  /** 外を押すと閉じるものが開いているか。★V222 (E-4): 縦のパネルは数えない（開いたまま描ける） */
  private mbOverlayOpen(): boolean {
    return (this.mbShape === "wide" && this.mbPanel !== null) || this.mbTransientOpen();
  }
  /** 一時的に開くもの（帯・縦の一覧・その他のメニュー・コマを長押しの帯） */
  private mbTransientOpen(): boolean {
    return this.mbStrip !== null || this.mbMore || this.mbFrameBar !== null || this.mbPop !== null || this.mbFan !== null;
  }

  /** 閉じる。横は開いているもの全部（開くのは 1 つ）。★V222 (E-4): 縦は一時的に開くものだけ（パネルは閉じない） */
  private mbCloseOverlays(): void {
    if (isTall(this.mbShape)) this.mbCloseTransient();
    else this.mbCloseEverything();
  }
  /** 一時的に開くものを閉じる */
  private mbCloseTransient(): void {
    const E = this.mbEl;
    this.mbStrip = null;
    this.mbMore = false;
    this.mbFrameBar = null;
    for (const k of ["strip", "list", "menu", "frameBar"]) if (E[k]) E[k].hidden = true;
    this.mbClosePopFan();
    this.mbMarkOpen();
  }
  /** パネルを閉じる（同じボタン・頭の［×］） */
  private mbClosePanel(): void {
    const before = this.mbPanel;
    this.mbRowDragEnd(true);
    if (this.mbEl.panel) this.mbTap?.stopInertia(this.mbBoxOf(this.mbEl.panel, "y"));
    this.mbPanel = null;
    if (this.mbEl.panel) this.mbEl.panel.hidden = true;
    this.mbSheetMode = "half";
    this.mbSheetPull = null;
    // ★V241b (D-5・レビューの指摘 1): 狭・低でシートを閉じたら、広・中から持ってきた覚えも忘れる（閉じたものを区分の切り替えで開き直さない）
    if (this.mbPh() && before !== null) this.mbPanelMemo = null;
    this.mbMarkOpen();
    if (before !== null) this.mbLowRecenter();
    this.mbSyncHud();
  }
  /** パネルも一時的に開くものも閉じる（ツールを隠す・閉じる・数え） */
  private mbCloseEverything(): void {
    this.mbClosePanel();
    this.mbCloseTransient();
  }

  /** ★V222 (E-3): いま開いているもの（置き方が替わったときの対応の入力） */
  private mbOpenState(): OpenState {
    return { panel: this.mbPanel, strip: this.mbStrip, more: this.mbMore, frameBar: this.mbFrameBar !== null, panelMemo: this.mbPanelMemo };
  }
  /** ★V222 (E-3): 対応のあとの開いているものを、新しい置き方の形で開き直す */
  /** ★V223 (F-4): 開いているものに、島と、縦で島の後ろに覚えたパネルを足したもの */
  private mbIslandState(): IslandOpen {
    return { ...this.mbOpenState(), island: this.mbIsland, islandMemo: this.mbIslandMemo };
  }
  private mbApplyOpen(st: IslandOpen): void {
    this.mbCloseEverything();
    this.mbPanelMemo = st.panelMemo;
    this.mbIslandMemo = st.islandMemo; // 島は開いたまま（置き場は mbPlace が新しい区分の形にする）
    if (st.strip) this.mbOpenStrip(st.strip);
    if (st.panel) this.mbShowPanel(st.panel);
    this.mbSyncGroup();
  }

  private mbMarkOpen(): void {
    const E = this.mbEl;
    E.pColor?.classList.toggle("mb-on", this.mbPanel === "color");
    E.pLayer?.classList.toggle("mb-on", this.mbPanel === "layer");
    E.pTool?.classList.toggle("mb-on", this.mbPanel === "toolset");
    E.pView?.classList.toggle("mb-on", this.mbPanel === "view");
    // ★V241 (REQ §3-1): スマホは、その他のシート（と、そこから開いた表示・タイムライン）が開いている間［その他］が黄
    const phone = this.mbPh();
    E.moreBtn?.classList.toggle("mb-on", this.mbMore || (phone && (this.mbPanel === "more" || this.mbPanel === "view")));
    // ★V241d: レイヤーの札・色（小窓か色のシート）・太さ（小窓）の開いている印
    E.phLayer?.classList.toggle("mb-on", phone && this.mbPanel === "layer");
    E.phLayer?.setAttribute("aria-expanded", phone && this.mbPanel === "layer" ? "true" : "false");
    E.phColor?.classList.toggle("mb-on", this.mbPop === "color" || (phone && this.mbPanel === "color"));
    E.phColor?.setAttribute("aria-expanded", this.mbPop === "color" ? "true" : "false");
    E.phSize?.classList.toggle("mb-on", this.mbPop === "size");
    E.phSize?.setAttribute("aria-expanded", this.mbPop === "size" ? "true" : "false");
    const sheet = this.mbShape === "narrow";
    this.mbRoot?.classList.toggle("mb-sheet-open", sheet && this.mbPanel !== null);
    this.mbRoot?.classList.toggle("mb-sheet-full", sheet && this.mbPanel !== null && this.mbSheetMode === "full");
    E.pColor?.setAttribute("aria-expanded", this.mbPanel === "color" ? "true" : "false");
    E.pLayer?.setAttribute("aria-expanded", this.mbPanel === "layer" ? "true" : "false");
    this.mbSyncPhTools();
    this.mbSyncGroup();
  }

  private mbTogglePanel(p: PanelId): void {
    if (this.mbPanel === p) {
      this.mbDismissPanel();
      return;
    }
    this.mbOpenPanel(p);
  }

  /** パネルを開く。横は開いているものを全部閉じてから（開くのは 1 つ・横で開いたら覚えたパネルは忘れる）。
   *  ★V222 (E-4): 縦はパネルだけを入れ替える（帯と一覧は開いたまま） */
  private mbOpenPanel(p: PanelId): void {
    // ★V223 (F-4): 縦で島が開いているときにパネルを開くと、島は閉じる（覚えない＝timeline.ts の openPanelOver）
    if (this.mbIsland && !openPanelOver(this.mbShape, this.mbIslandState(), p).island) {
      this.mbIslandMemo = null;
      this.mbSetIsland(false);
    }
    if (this.mbPh()) {
      // ★V241b: 低のパネルも同じ（同時に 1 つ・別の札で中身が替わる・太さの島は閉じる）
      // ★V241 (REQ §3-1・§3-2): 狭のシートは同時に 1 つ。別の札を押すと中身だけが替わる（広げた形はそのまま）。太さの島は閉じる
      const mode = this.mbPanel !== null ? this.mbSheetMode : "half";
      this.mbClosePanel();
      this.mbCloseTransient();
      this.mbSheetMode = mode;
      this.mbPanelMemo = null; // ★V241b (D-5): シートを開き直したら、広・中から持ってきた覚えは忘れる（広で別のパネルを開いたときと同じ）
    } else if (this.mbShape === "medium") this.mbClosePanel();
    else {
      this.mbCloseEverything();
      this.mbPanelMemo = null;
    }
    this.mbShowPanel(p);
  }
  private mbShowPanel(p: PanelId): void {
    const before = this.mbPanel;
    this.mbPanel = p;
    this.mbRenderPanel();
    this.mbEl.panel.hidden = false;
    // ★V241d: 別の中身に替えて開いたときは、頭から見せる（前の中身を送った位置を持ち越さない）
    if (before !== p && this.mbPh()) this.mbEl.panel.scrollTop = 0;
    this.mbPlaceIsland(); // 横で島が開いていれば、パネルの下端は島の上 12
    this.mbAnimate(this.mbEl.panel, this.mbShape === "narrow" ? "mb-anim-slide" : "mb-anim-pop");
    this.mbMarkOpen();
    if (before === null) this.mbLowRecenter();
    this.mbSyncHud();
  }

  /** ★V241d (D-M3-4・REQ v0.6 §5-2): 低でパネルを開け閉めしたとき、全体を見ていれば、絵をパネルの無い側の真ん中へ 0.16s で寄せる
   *  （閉じたら戻す）。広げているときは動かさない（パネルが絵に重なる）。決まりは絵の場所が変わるときと同じ 1 つ（mbPhAreaChanged） */
  private mbLowRecenter(): void {
    if (this.mbShape !== "low" || this.mbPhHold || this.mbLive || !this.mbView) return;
    this.mbPhAreaChanged(true);
  }

  /** ［隠す］の札（印だけ）。読み上げは「ツールを隠す」「ツールを表示」。★V241d: スマホは、隠している間は丸い［ツールを表示］（phShow）が替わりに出る */
  private mbSyncHideBtn(): void {
    const E = this.mbEl;
    if (!E.hide) return;
    E.hide.replaceChildren(icon(this.mbToolsHidden ? "tools-show" : "focus", 22));
    E.hide.ariaLabel = this.mbToolsHidden ? mt("mb.tools.show.btn") : mt("mb.tools.hide.btn");
    E.hide.classList.toggle("mb-on", this.mbToolsHidden);
    if (E.phShow) E.phShow.hidden = !(this.mbPh() && this.mbToolsHidden);
    // ★V241d: スマホで隠している間は、隠れた上の段と下のまとまり（下のツールバー）を読み上げとキーボードからも外す
    //  （外さないと、同じ名前「ツールを表示」の押せるものが 2 つになる）
    const off = this.mbPh() && this.mbToolsHidden;
    if (E.phTop) E.phTop.inert = off;
    if (E.phBottom) E.phBottom.inert = off;
  }

  private mbAnimate(el: HTMLElement, cls: string): void {
    if (this.mbDrawing || this.mbReducedMotion()) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    mbDropWhenDone(el, cls);
  }

  /** パネルの頭（題・［×］） */
  private mbPanelHead(title: string, ...extra: HTMLElement[]): HTMLElement {
    // ★V241f (REQ v0.7 §5-2): 低のパネルの頭の題は、7 言語で全部読める（「…」にしない・2 行にしない）。置いたあとで字を詰める
    if (this.mbShape === "low") requestAnimationFrame(() => this.mbFitLowTitles());
    return h("div", "mb-panel-head", txt("mb-panel-title", title), ...extra, btn("mb-sq mb-close", t("common.close.btn"), () => this.mbDismissPanel(), icon("close", 20)));
  }

  // ---------------- ★V241 (M-3・REQ_mobile_m3_phone.md §3): 狭（スマホ縦）の下からのシート・太さの島・下の帯・倍率の札 ----------------

  /** シートの形にする（狭だけ）: 頭に握り（引くと広がる・閉じる）を足し、中のどこからでも縦に送れるようにする。
   *  シートの入れ物はパネルと同じ要素（中身を替えるだけ）なので、パネルを組み直す道（レイヤーのメニューなど）の最後で呼ぶ */
  private mbSheetDress(): void {
    const el = this.mbEl.panel;
    if (!el || this.mbShape !== "narrow") return;
    if (!el.querySelector(":scope > .mb-grip")) {
      const grip = h("div", "mb-grip", h("span", "mb-grip-bar"));
      bindTrack(grip, {
        start: (_x, y) => {
          this.mbSheetPull = { y0: y, top0: el.getBoundingClientRect().top, dy: 0 };
        },
        move: (_x, y) => {
          const p = this.mbSheetPull;
          const g = this.mbNarrowGeo();
          if (!p || !g) return;
          p.dy = y - p.y0;
          el.style.top = `${Math.max(g.sheetFull.y, Math.min(this.mbScreen().h - 60, p.top0 + p.dy))}px`;
        },
        end: (cancelled) => {
          const p = this.mbSheetPull;
          this.mbSheetPull = null;
          if (!p) return;
          const next = cancelled ? this.mbSheetMode : sheetRelease(this.mbSheetMode, p.dy);
          if (next === "close") {
            this.mbDismissPanel();
            return;
          }
          this.mbSheetMode = next;
          this.mbPlaceIsland();
          this.mbMarkOpen();
        },
      });
      el.prepend(grip);
    }
    const box = this.mbBoxOf(el, "y");
    for (const k of [...el.children]) if (!k.classList.contains("mb-grip")) bindScroll(k, box, "y");
  }

  // ---------------- ★V241d (M-3・REQ v0.6 §4-1〜§4-3・§5): スマホのツールの並び・扇・色と太さの小窓 ----------------

  /** ツールの並びの 8 つ（絵＝そのまとまりで最後に使ったもの・選んでいるものは黄・読み上げ）と、色の丸・太さの点 */
  private mbSyncPhTools(): void {
    const E = this.mbEl;
    if (!E.phTools) return;
    const cur = phCurrent(this.tool, this.shapeKind, this.shapeFill);
    this.mbPhLast = phRemember(this.mbPhLast, cur);
    const name = (m: PhMember): string => ("pc" in m.label ? t(m.label.pc) : mt(m.label.mb as MbKey));
    [...E.phTools.children].forEach((el, gi) => {
      const b = el as HTMLElement;
      const g = PH_GROUPS[gi];
      const m = g.members[this.mbPhLast[gi] ?? 0] ?? g.members[0];
      const on = cur !== null && cur.group === gi;
      if (b.dataset.member !== m.id) {
        b.dataset.member = m.id;
        b.replaceChildren(icon(m.icon, 22), ...(g.members.length > 1 ? [h("span", "mb-phmark")] : []));
      }
      b.classList.toggle("mb-on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
      // 読み上げ: ▾ のあるものは、まとまりの説明（「ペン（押したまま上へはじくとブラシ）」）。いま違う種類なら、その名前を頭に付ける
      b.ariaLabel = g.aria ? (m === g.members[0] ? mt(g.aria as MbKey) : `${name(m)} · ${mt(g.aria as MbKey)}`) : name(m);
    });
    this.mbPhReveal();
    const i = Math.max(0, PEN_SIZES.indexOf(this.penSize as (typeof PEN_SIZES)[number]));
    const dd = [4, 6, 8, 11, 15, 20][i] ?? 8;
    E.phSizeDot.style.width = E.phSizeDot.style.height = `${dd}px`;
    E.phSizeNum.textContent = String(this.penSize);
    E.phColorDot.style.setProperty("--sw", this.colorHex || "transparent");
    E.phColorDot.classList.toggle("mb-clear", !this.colorHex);
    // 透かす（オンは黄・スマホだけの印。段数と向きは「表示」）
    const ph = this.mbPh();
    E.onion?.classList.toggle("mb-lit", ph && this.onionLevel > 0);
    if (ph) E.onion?.setAttribute("aria-pressed", this.onionLevel > 0 ? "true" : "false");
    else E.onion?.removeAttribute("aria-pressed");
  }

  private mbPhRevealKey = "";
  /**
   * ★V245g (D-M3-47)・★V245j (D-M3-48): ツールの並びが入りきらないとき、
   * (1) 続きが隠れている側だけを薄くする（右に続きがあれば右・左にあれば左・両方なら両方・入りきる幅ではどちらも無し。縦と横とも。指で送っている間も scroll で数え直す＝mbPhFade）
   * (2) 選んでいるツールが見えない所（薄くした所にかかる所も）にあれば、薄くした所にかからない所まで並びを送る（選びなおしか置き方が変わったときだけ・指で送っている途中には送り直さない）
   */
  private mbPhReveal(): void {
    const box = this.mbEl.phTools;
    if (!box || !this.mbPh()) return;
    const over = box.scrollWidth > box.clientWidth + 1;
    this.mbPhFade();
    const cur = phCurrent(this.tool, this.shapeKind, this.shapeFill);
    const sc = this.mbScreen();
    const key = `${cur ? cur.group : "-"}|${sc.w}x${sc.h}|${this.mbShape}|${box.clientWidth}`;
    if (key === this.mbPhRevealKey) return;
    this.mbPhRevealKey = key;
    if (!over || !cur) return;
    const el = box.children[cur.group] as HTMLElement | undefined;
    if (!el) return;
    const br = box.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    const elL = er.left - br.left + box.scrollLeft;
    const elR = er.right - br.left + box.scrollLeft;
    box.scrollLeft = phRevealScroll(box.scrollLeft, box.scrollWidth, box.clientWidth, elL, elR);
    this.mbPhFade();
  }

  /** ★V245j (D-M3-48): ツールの並びの薄い側の印（mb-fade-l・mb-fade-r）を今の送り量から付け直す */
  private mbPhFade(): void {
    const box = this.mbEl.phTools;
    if (!box) return;
    const f = this.mbPh() ? phFades(box.scrollLeft, box.scrollWidth, box.clientWidth) : { left: false, right: false };
    box.classList.toggle("mb-fade-l", f.left);
    box.classList.toggle("mb-fade-r", f.right);
  }

  /** ★V252a: 横に送る操作の段の、続きが隠れている側だけを薄くする（phone.css の .mb-fade-l／-r） */
  private mbBarFade(box: HTMLElement): void {
    const f = phFades(box.scrollLeft, box.scrollWidth, box.clientWidth);
    box.classList.toggle("mb-fade-l", f.left);
    box.classList.toggle("mb-fade-r", f.right);
  }

  /** ツールの並びの札をタップ（§4-1）: ほかのまとまりなら最後に使ったものへ持ち替える・選んでいるものなら設定のシート（スポイトは何もしない） */
  private mbPhToolTap(gi: number): void {
    const r = phTap(gi, this.mbPhLast, phCurrent(this.tool, this.shapeKind, this.shapeFill));
    if (r.kind === "none") {
      this.mbCloseTransient();
      return;
    }
    if (r.kind === "settings") {
      this.mbCloseTransient();
      this.mbTogglePanel("toolset");
      return;
    }
    this.mbPhPick(r.member);
  }

  /** まとまりの中の 1 つに持ち替える（コアへは今の口だけ＝図形の種類と塗り・tool.*） */
  private mbPhPick(m: PhMember): void {
    this.mbCloseTransient();
    // ★V241k (D-M3-44): ［このコマの絵を消す］＝「その他」の同じ名前のものと同じ手続き。消したあともツールは消しゴム
    if (m.action === "clearFrame") {
      if (this.tool !== m.tool) this.runCoreCommand(`tool.${m.tool}`);
      this.runCoreCommand("edit.clearFrame");
      return;
    }
    if (m.shape) {
      if (this.shapeKind !== m.shape.kind) this.setShapeKind(m.shape.kind);
      this.shapeFill = m.shape.fill;
    }
    if (this.tool !== m.tool) this.runCoreCommand(`tool.${m.tool}`);
    else {
      this.mbSyncPhTools();
      if (this.mbPanel === "toolset") this.mbRenderPanel();
    }
  }

  /** 扇を開く（押したまま上へ 8 以上か長押し＝ui/press.ts）。位置は phoneTools.ts の fanPlace（画面の左右にはみ出さない角度） */
  private mbFanOpen(gi: number, anchor: HTMLElement): void {
    const E = this.mbEl;
    const g = PH_GROUPS[gi];
    if (!E.phFan || !g || g.members.length < 2 || this.mbBusy) return;
    this.mbCloseTransient();
    this.mbTap?.stopInertia(this.mbBoxOf(E.phTools, "x"));
    const r = anchor.getBoundingClientRect();
    const pts = fanPlace(r.left + r.width / 2, r.top + r.height / 2, g.members.length, this.mbScreen().w);
    this.mbFan = { group: gi, pts, sel: -1 };
    const cur = phCurrent(this.tool, this.shapeKind, this.shapeFill);
    E.phFan.replaceChildren(
      ...g.members.map((m, i) => {
        const it = h("span", `mb-phfan-item${cur && cur.group === gi && cur.member === i ? " mb-cur" : ""}`, icon(m.icon, 22));
        it.style.left = `${pts[i].x - FAN.item / 2}px`;
        it.style.top = `${pts[i].y - FAN.item / 2}px`;
        return it;
      }),
      h("span", "mb-phfan-name")
    );
    E.phFan.hidden = false;
    anchor.classList.add("mb-open");
    this.mbFanShow();
  }
  /** 扇の「指の下の種類」（黄）と、その名前（扇の上） */
  private mbFanShow(): void {
    const E = this.mbEl;
    const f = this.mbFan;
    if (!f || !E.phFan) return;
    const g = PH_GROUPS[f.group];
    const items = [...E.phFan.querySelectorAll(".mb-phfan-item")] as HTMLElement[];
    items.forEach((it, i) => it.classList.toggle("mb-on", i === f.sel));
    const nameEl = E.phFan.querySelector(".mb-phfan-name") as HTMLElement | null;
    if (!nameEl) return;
    const m = f.sel >= 0 ? g.members[f.sel] : null;
    nameEl.textContent = m ? ("pc" in m.label ? t(m.label.pc) : mt(m.label.mb as MbKey)) : "";
    nameEl.hidden = !m;
    const top = Math.min(...f.pts.map((q) => q.y)) - FAN.item / 2 - 8 - 28;
    const { w } = this.mbScreen();
    const cx = (Math.min(...f.pts.map((q) => q.x)) + Math.max(...f.pts.map((q) => q.x))) / 2;
    nameEl.style.top = `${Math.max(4, top)}px`;
    nameEl.style.left = `${Math.max(8, Math.min(w - 8 - nameEl.offsetWidth, cx - nameEl.offsetWidth / 2))}px`;
  }
  private mbFanMove(x: number, y: number): void {
    const f = this.mbFan;
    if (!f) return;
    const sel = fanHit(x, y, f.pts);
    if (sel === f.sel) return;
    f.sel = sel;
    this.mbFanShow();
  }
  /** 扇の上で離した: 指の下の種類に決まる。元のボタンの上・どの種類でもない所・取り上げられたときは、何も変えない */
  private mbFanDrop(x: number, y: number, cancelled: boolean): void {
    const f = this.mbFan;
    if (!f) return;
    const sel = cancelled ? -1 : fanHit(x, y, f.pts);
    const m = sel >= 0 ? PH_GROUPS[f.group].members[sel] : null;
    this.mbClosePopFan();
    this.mbMarkOpen();
    if (m) this.mbPhPick(m);
  }

  /** 小窓（色・太さ）と扇を閉じる。太さの 6 つは見えない入れ物へ戻す（部品は 1 組） */
  private mbClosePopFan(): void {
    const E = this.mbEl;
    this.mbPop = null;
    this.mbFan = null;
    if (E.phPop) {
      if (E.sizes && this.mbPh()) {
        const sizes = [...E.phPop.querySelectorAll(".mb-size")];
        if (sizes.length) E.sizes.append(...sizes);
      }
      E.phPop.hidden = true;
      E.phPop.replaceChildren();
    }
    if (E.phFan) {
      E.phFan.hidden = true;
      E.phFan.replaceChildren();
    }
    E.phTools?.querySelectorAll(".mb-open").forEach((b) => b.classList.remove("mb-open"));
  }

  /** ［色］［太さ］（§4-2・§4-3）: 小窓を開く／閉じる。同時に開くのは 1 つ。一時的に開くもの＝外をタップで閉じて、その 1 回は描かない */
  private mbTogglePop(kind: "color" | "size"): void {
    const was = this.mbPop;
    this.mbCloseTransient();
    if (was === kind) return;
    this.mbPop = kind;
    this.mbRenderPop();
    this.mbEl.phPop.hidden = false;
    this.mbPlacePop();
    this.mbAnimate(this.mbEl.phPop, "mb-anim-pop");
    this.mbMarkOpen();
  }

  /** 色の丸（タップで持ち替える）。選んでいる色は二重の輪 */
  private mbSwatchBtn(hex: string, after: () => void): HTMLElement {
    const on = this.colorHex === hex;
    const b = btn(`mb-swatch${hex === "" ? " mb-clear" : ""}${on ? " mb-on" : ""}`, hex === "" ? t("ed.color.transparent.title") : hex, () => {
      this.selectColor(hex);
      after();
    });
    if (hex) b.style.setProperty("--sw", hex);
    b.setAttribute("aria-pressed", on ? "true" : "false");
    return b;
  }

  /** 小窓に出す色（§4-2）: この作品の色（パレットのときは 6 色と透明）とよく使う色。フルカラーのときは、透明・いまの色・よく使う色（新しい順） */
  private mbPhColors(): string[] {
    const out: string[] = [];
    const add = (hex: string): void => {
      if (!out.includes(hex)) out.push(hex);
    };
    if (this.project.colorMode === "fullcolor") {
      add("");
      if (this.colorHex) add(this.colorHex);
      for (const hex of [...this.favoriteColors].reverse()) add(hex);
    } else {
      for (const hex of shownColors(this.project.colorTable)) add(hex);
      add("");
      for (const hex of [...this.favoriteColors].reverse()) add(hex);
    }
    return out;
  }

  /** 2 段目のよく使う色の並び（狭・§4-2）: パレットのときはこの作品の 6 色と透明・フルカラーのときは透明・いまの色・よく使う色（新しい順） */
  private mbSyncPhFavs(): void {
    const el = this.mbEl.phFavs;
    if (!el || this.mbShape !== "narrow") return;
    const full = this.project.colorMode === "fullcolor";
    const cols = full ? this.mbPhColors() : [...shownColors(this.project.colorTable), ""];
    const left = el.scrollLeft;
    el.replaceChildren(...cols.map((hex) => this.mbSwatchBtn(hex, () => {})));
    el.scrollLeft = left;
  }

  private mbRenderPop(): void {
    const E = this.mbEl;
    const el = E.phPop;
    if (!el || !this.mbPop) return;
    el.classList.toggle("mb-phpop-color", this.mbPop === "color");
    el.classList.toggle("mb-phpop-size", this.mbPop === "size");
    if (this.mbPop === "color") {
      // 頭に「色」と［つくる］（色のシート＝フルカラーのスイッチ・色の四角・よく使う色・紙の色）。その下に色（狭 7 列・低 5 列）。選ぶと閉じる
      const make = btn("mb-chip mb-phmake", mt("mb.ph.color.make.title"), () => {
        this.mbCloseTransient();
        this.mbOpenPanel("color");
      }, icon("add", 16), txt("", mt("mb.ph.color.make.btn")));
      const grid = h("div", "mb-swatches mb-phpop-grid");
      for (const hex of this.mbPhColors()) grid.append(this.mbSwatchBtn(hex, () => this.mbCloseTransient()));
      el.replaceChildren(h("div", "mb-phpop-head", txt("mb-phpop-title", mt("mb.color.btn")), make), grid);
      return;
    }
    // 太さ: 6 つ（選ぶと閉じる）と、描き味の 2 つ（スイッチでは閉じない）
    const sizes = [...(this.mbRoot?.querySelectorAll(".mb-size") ?? [])] as HTMLElement[];
    const feel = (label: string, on: boolean, act: () => void): HTMLElement => {
      const sw = h("span", `mb-switch${on ? " mb-on" : ""}`, h("span", "mb-knob"));
      const row = btn("mb-switch-row", label, () => {
        act();
        this.mbRenderPop();
        if (this.mbPanel === "toolset") this.mbRenderPanel();
      }, txt("mb-switch-label", label), sw);
      row.setAttribute("role", "switch");
      row.setAttribute("aria-checked", on ? "true" : "false");
      return row;
    };
    el.replaceChildren(
      h("div", "mb-phpop-sizes", ...sizes),
      feel(t("ed.feel.pressure.label"), this.pressureEnabled, () => {
        this.pressureEnabled = !this.pressureEnabled;
        this.mbInput = { ...this.mbInput, pressure: this.pressureEnabled };
      }),
      feel(t("ed.feel.stabilizer.label"), this.stabilizer, () => (this.stabilizer = !this.stabilizer))
    );
  }

  /** 小窓の位置。狭: 幅 336（画面の左右の真ん中）・ツールの箱の上 8。低: 色 248・太さ 188 を、それぞれのボタンの真上（画面からはみ出すなら 8 あけて内へ）・下のツールバーの上 8 */
  private mbPlacePop(): void {
    const E = this.mbEl;
    const el = E.phPop;
    if (!el || !this.mbPop) return;
    const { w, h: hh } = this.mbScreen();
    const ng = this.mbNarrowGeo();
    const lg = this.mbLowGeo();
    if (ng) {
      el.style.left = `${ng.pop.x}px`;
      el.style.width = `${ng.pop.w}px`;
      el.style.bottom = `${hh - ng.pop.bottom}px`;
      el.style.maxHeight = `${Math.max(120, ng.pop.bottom - ng.topBottom - 8)}px`;
    } else if (lg) {
      const pw = this.mbPop === "color" ? LOW.colorPopW : LOW.sizePopW;
      const anchor = (this.mbPop === "color" ? E.phColor : E.phSize).getBoundingClientRect();
      el.style.width = `${pw}px`;
      el.style.left = `${popLeftIn(anchor.left + anchor.width / 2, pw, w)}px`;
      el.style.bottom = `${hh - lg.popBottom}px`;
      el.style.maxHeight = `${Math.max(100, lg.popBottom - lg.top.h - 8)}px`;
    }
  }

  /** 上の段／上のツールバーのレイヤーの札（いまのレイヤーの小さな絵・名前・「3/4」） */
  /** ★V252a: レイヤーの札の右上の数（［選択］の形の間だけ＝パネルを閉じていても、複数を選んでいると分かる） */
  private mbSyncSelBadge(): void {
    const n = this.mbSelecting ? Math.max(1, selectedLayerIds(this.project, this.selectedNodeIds).length) : 0;
    for (const b of [this.mbEl.phLayer, this.mbEl.pLayer]) {
      if (!b) continue;
      let badge = b.querySelector<HTMLElement>(":scope > .mb-selbadge");
      if (!n) {
        badge?.remove();
        continue;
      }
      if (!badge) {
        badge = txt("mb-selbadge mb-num", "");
        b.append(badge);
      }
      badge.textContent = String(n);
      badge.title = mt("mb.layer.selected.label", { n });
    }
  }

  /** ★V252a: 狭の半分のシートの上端。レイヤーのパネルは一覧が 3 行見える高さを下限にする（絵に少し重なる） */
  private mbSheetHalfY(g: NarrowGeometry): number {
    if (this.mbPanel !== "layer") return g.sheet.y;
    return Math.max(g.sheetFull.y, Math.min(g.sheet.y, this.mbScreen().h - LAYER_SHEET_H - safeInsets().bottom));
  }

  private mbSyncPhLayer(): void {
    const E = this.mbEl;
    this.mbSyncSelBadge();
    if (!E.phLayer || !this.mbPh()) return;
    const defs = this.project.layerDefs;
    const i = defs.findIndex((l) => l.id === this.activeLayerId);
    const cur = i >= 0 ? defs[i] : null;
    E.phLayerName.textContent = cur?.name ?? "";
    E.phLayerNum.textContent = cur ? `${i + 1}/${defs.length}` : "";
    E.phLayer.ariaLabel = cur ? `${t("ed.layer.head.label")} (${cur.name} ${i + 1}/${defs.length})` : t("ed.layer.head.label");
    const cv = E.phLayerPic as HTMLCanvasElement;
    const ctx = cv.getContext("2d");
    ctx?.clearRect(0, 0, cv.width, cv.height);
    if (cur) this.mbPaintLayerThumb(cv, cur.id);
  }

  /** 「コマ 6 / 12」の札（狭）と「6 / 12」（低・広・中） */
  private mbSyncPhChip(): void {
    const E = this.mbEl;
    const n = this.frameIndex + 1;
    const total = this.project.frames.length;
    if (E.count) E.count.textContent = `${n} / ${total}`;
    if (E.phChip) E.phChip.textContent = t("ed.view.badge.label", { frame: n, total });
  }

  /** ★V241d (REQ v0.6 §3-4・§3-5): ［全体を見る］（全体でないときだけ・絵の場所の左下）と全体の地図（絵の一部が絵の場所からはみ出している間だけ・右下）。
   *  指が触れている間も出したまま（枠は絵に付いて動く）。ツールを隠している間も出す。位置は phone.ts・決まりは view/phoneView.ts */
  private mbSyncHud(): void {
    const E = this.mbEl;
    if (!E.phZoom || !E.phMap) return;
    const v = this.mbView;
    const area = this.mbArea();
    if (!v || !area || this.mbNarrow) {
      E.phZoom.hidden = E.phMap.hidden = true;
      this.mbMapShown = false;
      return;
    }
    const dpr = this.mbDpr();
    const { w } = this.mbScreen();
    const lg = this.mbLowGeo();
    const atFit = phoneIsFit(v, area, dpr);
    const hud = this.mbHudPlace(area, lg);
    E.phZoom.hidden = atFit;
    if (!atFit) {
      const label = zoomText(v.scale);
      if (E.phZoomNum.textContent !== label) {
        E.phZoomNum.textContent = label;
        E.phZoom.ariaLabel = mt("mb.ph.fit.title", { zoom: label });
      }
      // 見た目の高さ 32・当たりは上下へ 6 ずつ（CSS）。低は、ツールバーを出したときの絵の場所の下 8（隠しても同じ高さ）
      E.phZoom.style.left = `${hud.zoomX}px`;
      E.phZoom.style.top = `${hud.bottom - PH_ZOOM_H}px`;
      if (!hud.room) E.phZoom.hidden = true;
    }
    const box = phoneBox(v, dpr);
    const b = boundSizeOf(v);
    const rect = box ? boxRect(box) : { x: v.x, y: v.y, w: b.w, h: b.h };
    const show = phoneMapNeeded(rect, area) && hud.room;
    E.phMap.hidden = !show;
    if (!show) {
      this.mbMapShown = false;
      return;
    }
    const M = PHONE_MAP;
    E.phMap.style.left = `${hud.mapX}px`;
    E.phMap.style.top = `${hud.bottom - M.h}px`;
    void w;
    // 中の絵（回しているとき・左右反転のときは同じ向き）と、見えている範囲の青い枠
    const mp = mapPicture(v.rotationDeg);
    const side = sideways(v.rotationDeg);
    const ps = E.phMapPic.style;
    ps.left = `${mp.x}px`;
    ps.top = `${mp.y}px`;
    ps.width = `${mp.w}px`;
    ps.height = `${mp.h}px`;
    const cv = this.mbMapCv;
    if (cv) {
      const cw = side ? mp.h : mp.w;
      const chh = side ? mp.w : mp.h;
      cv.style.width = `${cw}px`;
      cv.style.height = `${chh}px`;
      cv.style.left = `${(mp.w - cw) / 2}px`;
      cv.style.top = `${(mp.h - chh) / 2}px`;
      cv.style.transform = `rotate(${Math.round(v.rotationDeg / 90) * 90}deg)${this.mbFlip ? " scaleX(-1)" : ""}`;
    }
    const fr = mapFrame(rect, area, v.rotationDeg);
    const fs = E.phMapView.style;
    fs.left = `${fr.x}px`;
    fs.top = `${fr.y}px`;
    fs.width = `${fr.w}px`;
    fs.height = `${fr.h}px`;
    if (!this.mbMapShown) {
      this.mbMapShown = true;
      this.mbPaintMap();
    }
  }

  /**
   * ★V241d（独立レビューの指摘・中 1）: ［全体を見る］と地図の置き場。ふつうは絵の場所の左下と右下（狭は左右 8・下 8／低は phone.ts の数）。
   *  開いているシート・パネル・広げたタイムラインの島に重ならないように寄せる:
   *   - 狭: シートか島が開いていれば、その上端の上 8（広げたシートで場所が無ければ出さない＝room が false）
   *   - 低: パネルが札か地図に重なる側なら、パネルの内側の端から 8。島が開いていれば、その上端の上 8
   */
  private mbHudPlace(area: PhoneArea, lg: LowGeometry | null): { zoomX: number; mapX: number; bottom: number; room: boolean } {
    const E = this.mbEl;
    const M = PHONE_MAP;
    let zoomX = lg ? lg.zoom.x : area.x + NARROW.hudSide;
    let mapX = lg ? lg.map.x : area.x + area.w - NARROW.hudSide - M.w;
    let bottom = lg ? lg.zoom.y + PH_ZOOM_H : area.y + area.h - PH_HUD_GAP;
    const islandTop = this.mbIslandTop();
    if (islandTop !== null) bottom = Math.min(bottom, islandTop - PH_HUD_GAP);
    if (this.mbPanel !== null && E.panel && !E.panel.hidden) {
      // 位置は決まりの数から読む（開くときの動き〔下から出る〕の途中の矩形を読むと、シートの上端が実際より下に出る）
      const ng = this.mbNarrowGeo();
      if (ng) bottom = Math.min(bottom, (this.mbSheetMode === "full" ? ng.sheetFull.y : this.mbSheetHalfY(ng)) - PH_HUD_GAP);
      else if (lg) {
        const r = this.mbToolsHidden ? lg.panelHidden : lg.panel;
        if (r.x < area.x + area.w / 2) zoomX = Math.max(zoomX, r.x + r.w + PH_HUD_GAP);
        else mapX = Math.min(mapX, r.x - PH_HUD_GAP - M.w);
      }
    }
    // 上の段のすぐ下（札と開発の札の所）まで上がるなら、出さない
    const room = bottom - M.h >= area.y + 44;
    return { zoomX, mapX, bottom, room };
  }

  /** 地図の中の絵（いまのコマの小さな写し）。描き直すのは、線を描き終えたとき・コマが替わったとき・取り消し／やり直しのとき（描いている途中は前のまま）。
   *  眠っているコマは起こさない（白のまま） */
  private mbPaintMap(): void {
    const cv = this.mbMapCv;
    if (!cv || !this.mbMapShown) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    // ★V241k (D-M3-35): 眠っていれば白のままにして印を立てる（窓を起こし終えたら mbRepaintNow が描き直す）
    if (this.mbNowAsleep()) {
      ctx.clearRect(0, 0, cv.width, cv.height);
      return;
    }
    const comp = compositeFrame(this.project, this.frameIndex);
    this.mbThumbTo(cv, ctx, new Uint8ClampedArray(comp.buffer, comp.byteOffset, W * H * 4));
  }

  /** 狭のその他のシート（REQ §3-1）: 名前と数・4 つの札（書き出し・表示・タイムライン・複写）・前のコマ／次のコマ・行 */
  private mbMoreSheet(el: HTMLElement): void {
    el.append(this.mbPanelHead(mt("mb.more.btn")));
    // ★V241d: 倍率は出さない（スマホは自由な倍率＝「ドット等倍」ではない。いまの倍率は［全体を見る］の札）
    const sub = [mt("mb.more.frames.label", { count: this.project.frames.length }), mt("mb.more.frameAt.label", { n: this.frameIndex + 1 }), "320×240"].filter(Boolean).join(" · ");
    const size = this.mbSize ? `${mt("mb.more.size.label")} ${formatSize(this.mbSize.real)}` : "";
    el.append(h("div", "mb-menu-head mb-more-head", txt("mb-menu-title", this.mbTitle()), txt("mb-menu-sub mb-num", sub), size ? txt("mb-menu-size", size) : null));
    const card = (label: string, ic: MobileIconId, act: (() => void) | null, name = label) =>
      act ? btn("mb-gcard", name, act, icon(ic, 22), txt("mb-tool-name", label)) : disabledBtn("mb-gcard", name, icon(ic, 22), txt("mb-tool-name", label));
    el.append(
      h(
        "div",
        "mb-gcards mb-mcards",
        card(t("ed.export.btn"), "export", () => {
          this.mbClosePanel();
          this.mbHost?.exportWork();
        }),
        card(mt("mb.view.btn"), "display", () => this.mbOpenPanel("view")),
        card(t("ed.tl.head.label"), "chev-up", () => this.mbToggleIsland(), mt("mb.timeline.expand.title")),
        card(t("ed.tool.copyprev.label"), "copyprev", () => this.runCoreCommand("edit.copyPrev"))
      )
    );
    el.append(
      h(
        "div",
        "mb-btnrow",
        btn("mb-wide", t("ed.tl.prev.title"), () => this.runCoreCommand("frame.prev"), icon("chev-left", 20), txt("", t("ed.tl.prev.title"))),
        btn("mb-wide", t("ed.tl.next.title"), () => this.runCoreCommand("frame.next"), txt("", t("ed.tl.next.title")), icon("chev-right", 20))
      )
    );
    // 行: 押すとシートを閉じてから動く（確認の箱や別のシートが上に出る）
    const row = (label: string, ic: MobileIconId, act: (() => void) | null, warn = false) =>
      act
        ? btn(`mb-mrow${warn ? " mb-warn-text" : ""}`, label, () => {
            this.mbClosePanel();
            act();
          }, icon(ic, 20), txt("mb-row-label", label))
        : disabledBtn("mb-mrow", label, icon(ic, 20), txt("mb-row-label", label));
    el.append(
      h(
        "div",
        "mb-mrows",
        row(t("ed.saveAs.btn"), "save", () => this.mbHost?.saveAs()),
        row(mt("mb.more.image.btn"), "camera", () => this.mbImportImage()),
        row(t("ed.tool.audio.label"), "audio", () => void this.mbOpenAudio()),
        row(mt("mb.more.clearFrame.btn"), "clear", () => this.runCoreCommand("edit.clearFrame"), true),
        row(t("lib.settings.title"), "gear", () => this.mbHost?.settings()),
        row(mt("mb.more.post.btn"), "post", galleryAvailable() ? () => void postFromEditor() : null)
      )
    );
  }

  /** その他の［画像を取り込む］（広・中のメニューと狭のシートで同じ道） */
  private mbImportImage(): void {
    void import("./imageSheet").then((m) =>
      m.imageImportFlow({
        placeConvertedImage: (src, tr) => this.placeConvertedImage(src, tr),
        placeConvertedFrames: (src, tr) => this.placeConvertedFrames(src, tr),
        log: (l) => this.cb.appendLog?.(l),
        busy: (fn) => this.runHeavy("image.frames", t("ed.heavy.imageFrames.msg"), fn),
      })
    );
  }

  /** 切り替え（選んでいるものは黄） */
  private mbSeg(items: { label: string; on: boolean; act: () => void }[]): HTMLElement {
    const seg = h("div", "mb-seg");
    for (const it of items) seg.append(btn(`mb-seg-item${it.on ? " mb-on" : ""}`, it.label, () => {
      it.act();
      this.mbRerender();
    }, txt("", it.label)));
    return seg;
  }

  /** スイッチの行（行の全体が当たり） */
  private mbSwitch(label: string, on: boolean, act: () => void): HTMLElement {
    const sw = h("span", `mb-switch${on ? " mb-on" : ""}`, h("span", "mb-knob"));
    const row = btn("mb-switch-row", label, () => {
      act();
      this.mbRerender();
    }, txt("mb-switch-label", label), sw);
    row.setAttribute("role", "switch");
    row.setAttribute("aria-checked", on ? "true" : "false");
    return row;
  }

  /** つまみ（数字つき）。動かしている間は live、離したら commit */
  private mbSlider(label: string, min: number, max: number, value: number, live: (v: number) => void, commit?: (v: number) => void): HTMLElement {
    const input = document.createElement("input");
    input.type = "range";
    input.min = String(min);
    input.max = String(max);
    input.value = String(value);
    input.className = "mb-range";
    input.ariaLabel = label;
    // ★V231 (A-158): 横の数字は、つまみが実際にいる値（範囲の外の値で開いても、つまみと数字が食い違わない）
    const num = txt("mb-range-num mb-num", input.value);
    input.addEventListener("input", () => {
      num.textContent = input.value;
      live(Number(input.value));
    });
    input.addEventListener("change", () => commit?.(Number(input.value)));
    return h("label", "mb-range-row", txt("mb-range-label", label), input, num);
  }

  /** 開いているパネル・帯・メニューを今の状態で組み直す */
  private mbRerender(): void {
    if (this.mbPanel) this.mbRenderPanel();
    if (this.mbStrip) this.mbRestrip();
    if (this.mbMore) this.mbRenderMore();
    this.mbSyncPhTools(); // ★V241d: 図形の種類・塗りを設定のシートで替えたら、ツールの並びの絵も替える
  }

  /** ★V241f (REQ v0.7 §5-2): 低のパネルの頭の題が入らなければ、字を 1 ずつ小さくする（16 → 12 まで）。それでも入らなければそのまま（報告に書く）。
   *  題の幅は low.css（数を出さない・頭のボタンの見た目を 36 に）で広げてあるので、ふつうは 16 のまま入る */
  mbFitLowTitles(): void {
    if (this.mbShape !== "low") return;
    this.mbRoot?.querySelectorAll<HTMLElement>(".mb-panel .mb-panel-title").forEach((el) => {
      el.style.fontSize = "";
      for (let px = 15; px >= 12 && el.scrollWidth > el.clientWidth + 0.5; px--) el.style.fontSize = `${px}px`;
    });
  }

  private mbRenderPanel(): void {
    const el = this.mbEl.panel;
    if (!el || !this.mbPanel) return;
    const top0 = el.scrollTop; // 組み直す前に読む（空にすると 0 に縮む）
    const bar0 = el.querySelector<HTMLElement>(".mb-lbar:not(.mb-lbar-sel) > .mb-lscroll")?.scrollLeft ?? 0; // ★V252a: 横に送った操作の段の位置
    el.replaceChildren();
    el.classList.remove("mb-lpanel", "mb-lsel", "mb-rowdrag");
    this.mbLayerMenuId = null;
    el.classList.toggle("mb-panel-wide", this.mbPanel === "color");
    if (this.mbPanel === "color") this.mbColorPanel(el);
    else if (this.mbPanel === "layer") this.mbLayerPanel(el);
    else if (this.mbPanel === "toolset") this.mbToolsetPanel(el);
    else if (this.mbPanel === "more") this.mbMoreSheet(el);
    else this.mbViewPanel(el);
    this.mbSheetDress();
    if (this.mbPh()) el.scrollTop = top0; // 組み直しても、送った位置はそのまま
    const scroll = el.querySelector<HTMLElement>(".mb-lbar > .mb-lscroll");
    if (scroll) {
      // ★V252a: 段を組み直しても、送った位置はそのまま（選ぶ形の段は頭から）。薄い側は、横に送れるときだけ
      if (!scroll.parentElement!.classList.contains("mb-lbar-sel")) scroll.scrollLeft = bar0;
      scroll.addEventListener("scroll", () => this.mbBarFade(scroll), { passive: true });
      this.mbBarFade(scroll);
      requestAnimationFrame(() => this.mbBarFade(scroll)); // 開いた直後は幅がまだ決まっていない
    }
    // ★V222 (■2(2)): 縦のツールの設定と表示は 2 列（印 .mb-split の前と後）。入らない分はパネルの中で縦に送る
    if (this.mbShape === "medium" && (this.mbPanel === "toolset" || this.mbPanel === "view")) this.mbTwoCols(el);
  }

  private mbTwoCols(el: HTMLElement): void {
    const kids = [...el.children].slice(1) as HTMLElement[];
    const at = kids.findIndex((k) => k.classList.contains("mb-split"));
    if (at <= 0) return;
    el.append(h("div", "mb-ccols", h("div", "mb-ccol", ...kids.slice(0, at)), h("div", "mb-ccol", ...kids.slice(at))));
  }

  /** 色のパネル。横は 1 列（切り替え・色見本かフルカラーの色の四角・よく使う色・紙の色）。
   *  ★V222 (E-15・UI §5-11): 縦は 2 列＝左に「この作品の色」・「よく使う色」・「紙の色」、右にフルカラーの色の選び。
   *  ★V223 (F-8・U-9): フルカラーの色の選びは canvas の色の四角と色相の縦棒（colorPicker.ts・色は計算で作る）。OS の色の入力はやめた。
   *   縦の右の列は、上に「フルカラー」のスイッチの行・オンのときその下に色の四角と色相・色の値の行（いまの色の見本と #RRGGBB の欄）。
   *   色見本（この作品の色）は、空き番号と同じ色の重なりを出さない（PC と同じ・数も出した数）。パレットのときだけ出す */
  private mbColorPanel(el: HTMLElement): void {
    const full = this.project.colorMode === "fullcolor";
    const medium = this.mbShape === "medium";
    // ★V241 (REQ §3-1): 狭の色のシートは 1 列。上から「フルカラー」のスイッチ・この作品の色（パレットのとき）・色の四角と色相と色の値
    //  （フルカラーのとき）・よく使う色・紙の色。部品は縦（中）と同じもの
    const phone = this.mbPh();
    el.append(this.mbPanelHead(mt("mb.color.btn")));
    const work: HTMLElement[] = [];
    if (!full) {
      const cols = shownColors(this.project.colorTable);
      const head = h("div", "mb-sub", txt("", mt("mb.color.workColors.label")), txt("mb-num mb-soft", String(cols.length)));
      const grid = h("div", "mb-swatches");
      const clear = btn(`mb-swatch mb-clear${this.colorHex === "" ? " mb-on" : ""}`, t("ed.color.transparent.title"), () => {
        this.selectColor("");
        this.mbRerender();
      });
      grid.append(clear);
      for (const hex of cols) {
        const b = btn(`mb-swatch${this.colorHex === hex ? " mb-on" : ""}`, hex, () => {
          this.selectColor(hex);
          this.mbRerender();
        });
        b.style.setProperty("--sw", hex);
        bindHold(b, { hold: () => void this.deletePaletteColor(hex).then(() => this.mbRerender()) });
        grid.append(b);
      }
      // ★V252a (A-282): 使っていない色を消す（1 色・まとめて）。見本の長押しでも 1 色を消せる（PC の右クリック）。
      //  使っているかの調べと確認はコア（deletePaletteColor・tidyPaletteColors）
      const del =
        this.colorHex && cols.includes(this.colorHex)
          ? btn("mb-wide mb-cdel", mt("mb.color.delete.btn"), () => void this.deletePaletteColor(this.colorHex).then(() => this.mbRerender()), icon("trash", 18), txt("", mt("mb.color.delete.btn")))
          : disabledBtn("mb-wide mb-cdel", mt("mb.color.delete.btn"), icon("trash", 18), txt("", mt("mb.color.delete.btn")));
      const tidy = btn("mb-wide mb-ctidy", t("ed.color.tidy.btn"), () => void this.tidyPaletteColors().then(() => this.mbRerender()), icon("clear", 18), txt("", t("ed.color.tidy.btn")));
      work.push(head, grid, h("div", "mb-btnrow mb-cwork", del, tidy));
    }
    // フルカラーの色の選び（色の四角と色相）。横は幅 320 のパネルで四角 252×150・間 10・縦棒 28。縦は右の列の幅から縦棒 30 と間 12 を引いた幅×176
    // ★V241b: 低はパネルの幅（240・左右の余白 10）から縦棒 30 と間 12 を引いた幅（画面の幅から決めるとパネルからはみ出す）
    let picker: HTMLElement | null = null;
    let hexRow: HTMLElement | null = null;
    if (full) {
      const colW = (this.mbScreen().w - 2 * 16 - 2 * 15 - 24) / 2;
      const cp = new ColorPicker({
        svW: phone ? Math.max(120, Math.floor((this.mbShape === "low" ? LOW.panelW - 2 * 10 : this.mbScreen().w - 2 * 14) - 30 - 12)) : medium ? Math.max(120, Math.floor(colW - 30 - 12)) : 252,
        svH: medium ? 176 : 150,
        hueW: medium || phone ? 30 : 28,
        gap: medium || phone ? 12 : 10,
        svLabel: mt("mb.color.sv.title"),
        hueLabel: mt("mb.color.hue.title"),
        hex: this.colorHex,
        hue: this.mbPickHue,
        onStart: () => {
          this.mbColorDragging = true;
        },
        // 動かすたびに描く色が替わる（選んだだけでは色の表は増えない＝PC と同じ・足すのは描いたとき）
        onPick: (hex) => {
          this.mbPickHue = cp.hueNow();
          this.selectColor(hex);
        },
        // 離したら、パネルを組み直す（よく使う色の札の字ほか）
        onEnd: () => {
          this.mbColorDragging = false;
          this.mbPickHue = cp.hueNow();
          if (this.mbPanel === "color") this.mbRenderPanel();
        },
      });
      this.mbPickHue = cp.hueNow();
      cp.el.classList.toggle("mb-cp-medium", medium || phone);
      picker = cp.el;
      if (medium || phone) {
        const dot = h("span", `mb-cp-now${this.colorHex ? "" : " mb-clear"}`);
        dot.style.setProperty("--sw", this.colorHex || "transparent");
        const input = document.createElement("input");
        input.className = "mb-hexin mb-num";
        input.type = "text";
        input.value = this.colorHex ? hexLabel(this.colorHex) : "";
        input.maxLength = 7;
        input.ariaLabel = mt("mb.color.hex.label");
        input.setAttribute("autocomplete", "off");
        input.setAttribute("autocapitalize", "characters");
        input.setAttribute("spellcheck", "false");
        input.setAttribute("enterkeyhint", "done");
        // ★V225（追い書き a）: 英数のキーボードを先に出す（打つのは 0〜9・A〜F・# だけ。かなが先に出て得をする場面が無い）。
        //  入力の種類は url（iOS も Android も英字の並びを出す・自動の直しと予測を切る）。type は text のまま（値の読み方は変えない）
        input.setAttribute("inputmode", "url");
        input.setAttribute("autocorrect", "off");
        input.lang = "en";
        // 決めるのは改行か欄を離れたとき。読めない値なら前の値に戻す
        const commit = () => {
          if (!input.isConnected) return; // 組み直しで欄が消えたときの blur では決めない（組み直しの中に入れ子で入らない）
          const hex = parseHexInput(input.value);
          if (hex && hex !== this.colorHex) {
            this.selectColor(hex);
            return; // 色のパネルが組み直る
          }
          input.value = this.colorHex ? hexLabel(this.colorHex) : "";
        };
        input.addEventListener("keydown", (e) => {
          if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          input.blur();
        });
        // ★V223: キーボードが出きるまで少しかかる（visualViewport の resize が来ない端末でも寄せられるように、少しあとにも見る）
        input.addEventListener("focus", () => {
          for (const ms of [0, 350, 700]) setTimeout(() => this.mbKeyboardFit(), ms);
        });
        input.addEventListener("blur", () => {
          commit();
          setTimeout(() => this.mbKeyboardFit(), 0);
        });
        this.mbEl.cpDot = dot;
        this.mbEl.cpHex = input;
        hexRow = h("label", "mb-cp-hexrow", dot, input);
      }
    }
    // よく使う色。★V222 (E-8): 札は PC と同じく、いまの色が登録してなければ「いまの色を登録」（＋）、登録してあれば「登録を外す」（−）。
    //  透明のときは押せない（読み上げの名前は付ける）
    const favNow = this.favoriteHexNow();
    const registered = favNow !== null && this.favoriteColors.includes(favNow);
    const favLabel = registered ? mt("mb.color.favRemove.btn") : mt("mb.color.favAdd.btn");
    const favMark = registered ? txt("mb-chip-mark", "−") : icon("add", 16);
    const favChip =
      favNow === null
        ? disabledBtn("mb-chip", favLabel, favMark, txt("", favLabel))
        : btn("mb-chip", favLabel, () => {
            this.toggleFavoriteColor();
            this.mbRerender();
          }, favMark, txt("", favLabel));
    const favHead = h("div", "mb-sub", txt("", t("ed.color.fav.head.label")), favChip);
    const favs = h("div", "mb-swatches");
    for (const hex of this.favoriteColors) {
      const b = btn(`mb-swatch${this.colorHex === hex ? " mb-on" : ""}`, hex, () => {
        this.selectColor(hex);
        this.mbRerender();
      });
      b.style.setProperty("--sw", hex);
      bindHold(b, {
        hold: () => {
          // 長押しで「登録を外す」（PC の「− 登録を外す」）
          this.selectColor(hex);
          this.toggleFavoriteColor();
          this.mbRerender();
        },
      });
      favs.append(b);
    }
    // 縦は空きを点線の枠で見せる（よく使う色の上限まで・ボードの形）
    if (medium || phone) for (let i = this.favoriteColors.length; i < FAV_SLOTS; i++) favs.append(h("span", "mb-swatch mb-swatch-empty"));
    // 紙の色
    const paperIdx = this.project.frames[this.frameIndex]?.paper ?? 0;
    const paperHex = this.project.colorTable[paperIdx] ?? "";
    const pd = h("span", `mb-swatch mb-swatch-sm${paperIdx === 0 ? " mb-clear" : ""}`);
    pd.style.setProperty("--sw", paperHex || "transparent");
    const paper = btn("mb-row", t("ed.color.paper.label"), () => {
      if (this.colorHex) this.setPaper(this.colorHex);
      this.mbRerender();
    }, txt("mb-row-label", t("ed.color.paper.label")), pd, icon("chev-right", 18));
    // ★V252a (A-282): PC と同じ 6 色の紙と透明の紙
    const paperPal = h("div", "mb-swatches mb-paperpal");
    for (const hex of [UGO_COLORS.white, UGO_COLORS.black, UGO_COLORS.red, UGO3D_BLUE, UGO_COLORS.yellow, UGO_COLORS.green]) {
      const b = btn(`mb-swatch${paperIdx !== 0 && paperHex.toLowerCase() === hex ? " mb-on" : ""}`, t("ed.color.paper.swatch.title", { hex }), () => {
        this.setPaper(hex);
        this.mbRerender();
      });
      b.style.setProperty("--sw", hex);
      paperPal.append(b);
    }
    paperPal.append(
      btn(`mb-swatch mb-clear${paperIdx === 0 ? " mb-on" : ""}`, t("ed.color.paper.transparent.title"), () => {
        this.setPaper("");
        this.mbRerender();
      })
    );
    const paperBox = h("div", "mb-paper", paper, paperPal);
    if (medium || phone) {
      // 右の列の上: 「フルカラー」のスイッチの行（高さ 32・押すと PC と同じ toggleFullcolor）
      const sw = h("span", `mb-switch${full ? " mb-on" : ""}`, h("span", "mb-knob"));
      const fullRow = btn("mb-switch-row mb-cp-switch", t("ed.color.fullcolor.label"), () => void this.toggleFullcolor().then(() => this.mbRerender()), txt("mb-switch-label", t("ed.color.fullcolor.label")), sw);
      fullRow.setAttribute("role", "switch");
      fullRow.setAttribute("aria-checked", full ? "true" : "false");
      if (phone) el.append(fullRow, ...work, ...(picker ? [picker] : []), ...(hexRow ? [hexRow] : []), favHead, favs, paperBox);
      else el.append(h("div", "mb-ccols", h("div", "mb-ccol", ...work, favHead, favs, paperBox), h("div", "mb-ccol mb-cp-col", fullRow, ...(picker ? [picker] : []), ...(hexRow ? [hexRow] : []))));
      return;
    }
    const seg = this.mbSeg([
      { label: mt("mb.color.palette.btn"), on: !full, act: () => full && void this.toggleFullcolor().then(() => this.mbRerender()) },
      { label: t("ed.color.fullcolor.label"), on: full, act: () => !full && void this.toggleFullcolor().then(() => this.mbRerender()) },
    ]);
    el.append(seg, ...work, ...(picker ? [picker] : []), favHead, favs, paperBox);
  }

  /** レイヤーのパネル。★V222 (UI §5-5・E-14): 行の並びは PC と同じ layerDisplayRows（フォルダの行＝開閉の印・フォルダの絵・中の行は 18 下げる）。
   *  いまの行をもう一度押すとメニュー（フォルダならフォルダのメニュー）。行を長押しから動かすと並べ替えとフォルダへの出し入れ（layerRows.ts）。
   *  レイヤーの行を長押しの前に左へすべらせると統合と削除（今のまま） */
  private mbLayerPanel(el: HTMLElement): void {
    const defs = this.project.layerDefs;
    const selecting = this.mbSelecting;
    // ★V252a (A-282): 頭の［選択］＝複数を選ぶ形。押すと行の頭に丸い印が出て、下の操作が替わる
    const sel = btn("mb-chip mb-lselect", mt("mb.layer.select.btn"), () => (this.mbSelecting ? this.mbEndSelect() : this.mbStartSelect()), txt("", mt("mb.layer.select.btn")));
    sel.setAttribute("aria-pressed", selecting ? "true" : "false");
    el.classList.add("mb-lpanel");
    el.classList.toggle("mb-lsel", selecting);
    el.classList.toggle("mb-rowdrag", this.mbRowDrag !== null);
    el.append(
      this.mbPanelHead(
        t("ed.layer.head.label"),
        txt("mb-num mb-soft", String(defs.length)),
        sel,
        btn("mb-sq", mt("mb.layer.add.btn"), () => {
          this.addLayer();
          // ★V252a: 選ぶ形で足したら、丸は足したレイヤーへ
          if (this.mbSelecting) this.mbSelectOnly(this.activeLayerId);
          this.mbRerender();
        }, icon("add", 20)),
        btn("mb-sq", mt("mb.layer.folder.btn"), () => {
          this.addFolder();
          this.mbRerender();
        }, icon("folder", 20))
      )
    );
    const list = h("div", "mb-layers");
    const rows = layerDisplayRows(this.project);
    const order = rows.map((r) => r.id);
    const plan = this.mbRowDrag?.plan ?? null;
    const clipBases = clipBaseMap(this.project);
    const states = effectiveLayerStates(this.project);
    rows.forEach((r, idx) => {
      const marks = r.kind === "layer" ? this.mbLayerMarks(r.id, clipBases, states) : null;
      const row = r.kind === "folder" ? this.mbFolderRow(r, order) : this.mbLayerRow(r, order, marks);
      if (!row) return;
      row.dataset.idx = String(idx);
      // ★V227 (R-1): フォルダの中の行は、行の箱ごと右へずらす（箱の左端が親より下がる・右端は揃う）。中の余白と並びはどの段も同じ
      row.style.paddingLeft = "8px";
      row.style.marginLeft = `${rowIndent(r.depth)}px`;
      // ★V252a: クリッピング中の行は PC と同じくもう 12 右へずらす
      if (marks?.clip) row.style.marginLeft = `${rowIndent(r.depth) + CLIP_INDENT}px`;
      if (this.mbRowDrag && this.mbRowDrag.ids.includes(r.id)) row.classList.add("mb-dragging");
      if (plan?.view.kind === "into" && plan.view.rowIdx === idx) row.classList.add("mb-drop-into");
      if (plan?.view.kind === "line" && plan.view.gap === idx) row.classList.add("mb-drop-above");
      list.append(row);
    });
    if (plan?.view.kind === "line" && plan.view.gap >= rows.length) list.classList.add("mb-drop-end");
    // ★V227 (R-3): 行の左の空いた所（ずらした分）を押したら、その行を押したのと同じ（落とす所は縦の位置だけで決まる＝mbRowDragMove）
    let down: { x: number; y: number } | null = null;
    // ★V252a: ハードウェアキーボードの ⌘／Ctrl／Shift を押しながらのタップを、行の押しに渡す（PC と同じ選び方。capture なので下の控えより先に動く）
    list.addEventListener("pointerdown", (e) => (this.mbTapMods = { ctrlOrMeta: e.ctrlKey || e.metaKey, shift: e.shiftKey, primary: primaryMod(e) }), { capture: true, passive: true });
    list.addEventListener("pointerdown", (e) => (down = { x: e.clientX, y: e.clientY }), { passive: true });
    bindAct(list, () => {
      if (!down) return;
      const els = [...list.querySelectorAll(":scope > .mb-lrow")] as HTMLElement[];
      const i = gapRowAt(els.map((e) => ({ idx: Number(e.dataset.idx), left: e.getBoundingClientRect().left, top: e.getBoundingClientRect().top, bottom: e.getBoundingClientRect().bottom })), down.x, down.y);
      const body = i === null ? null : els.find((e) => Number(e.dataset.idx) === i)?.querySelector(".mb-lbody");
      if (body) actOf(body)?.act();
    });
    el.append(list);
    // ★V252a: 不透明度と操作の段は 1 つの入れ物（縦の iPad は右の列・ほかは入れ物を透かして段が下に残る）
    const side = h("div", "mb-lside");
    el.append(side);
    if (selecting) {
      side.append(this.mbSelectBar());
      return;
    }
    const folder = this.selectedFolderId ? this.folderById(this.selectedFolderId) ?? null : null;
    const cur = defs.find((l) => l.id === this.activeLayerId) ?? null;
    if (folder) {
      // ★V252a: フォルダを選んでいるときは、フォルダの不透明度（前は描く先のレイヤーの不透明度が出ていた）
      let before: number | null = null;
      side.append(
        this.mbSlider(mt("mb.layer.opacity.label"), 0, 100, Math.round((folder.opacity ?? 1) * 100), (v) => {
          if (before === null) before = folder.opacity;
          this.setFolderOpacityLive(folder, v);
        }, () => {
          this.commitFolderOpacity(folder, before);
          before = null;
          this.mbRerender();
        })
      );
    } else if (cur) {
      side.append(
        // ★V231 (A-158): レイヤーは 10〜100（PC と同じ）・コアへは 0〜100 の値をそのまま渡す（コアの setLayerOpacityLive が 100 で割る）
        // ★V252a: 離したら commitLayerOpacity（PC の A-146 と同じ。コマの帯の絵が古いままにならない）
        this.mbSlider(mt("mb.layer.opacity.label"), 10, 100, Math.round((cur.opacity ?? 1) * 100), (v) => this.setLayerOpacityLive(cur, v), () => {
          this.commitLayerOpacity();
          this.mbRerender();
        })
      );
    }
    side.append(this.mbLayerActions(cur, folder));
  }

  /** 行の印（クリッピング・ロック・全コマ共通・レイヤーカラー）の入力を作る */
  private mbLayerMarks(id: string, clipBases: ReadonlyMap<string, string | null>, states: ReadonlyMap<string, { visible: boolean }>): RowMarks | null {
    const ld = this.project.layerDefs.find((l) => l.id === id);
    return ld ? layerMarks(this.project, this.frameIndex, ld, clipBases, states) : null;
  }

  /** ★V252a: 行の名前の下の小さな印の並び（オフのものは出さない）。薄いのは、土台が無い／隠れているクリッピングと、親のフォルダから効くロック */
  private mbMarksOf(marks: RowMarks | null, drawing: boolean): { el: HTMLElement | null; words: string[] } {
    const words: string[] = [];
    const kids: HTMLElement[] = [];
    const add = (word: string, faded: boolean, child: Node | HTMLElement) => {
      words.push(word);
      kids.push(h("span", `mb-lmark${faded ? " mb-faded" : ""}`, child));
    };
    if (drawing) add(mt("mb.layer.drawing.title"), false, icon("pen", 14));
    if (marks?.clip) add(marks.clip === "nobase" ? mt("mb.layer.noBase.title") : mt("mb.layer.clip.btn"), marks.clip === "nobase", icon("clip", 14));
    if (marks?.lock) add(marks.lock === "parent" ? mt("mb.layer.lockFolder.title") : mt("mb.layer.lock.btn"), marks.lock === "parent", icon("lock", 14));
    if (marks?.shared) add(mt("mb.layer.shared.btn"), false, icon("pin", 14));
    if (marks?.color) {
      const dot = h("span", "mb-ldot");
      dot.style.setProperty("--sw", marks.color);
      add(mt("mb.layer.colorShort.btn"), false, dot);
    }
    return { el: kids.length ? h("span", "mb-lmarks", ...kids) : null, words };
  }

  /** ★V252a: 選ぶ形の丸い印（押すと入る／外れる） */
  private mbCheckBtn(id: string, name: string, kind: "layer" | "folder", order: string[]): HTMLElement {
    const on = this.selectedNodeIds.has(id);
    const b = btn(`mb-eye mb-lcheck${on ? " mb-on" : ""}`, mt("mb.layer.check.title", { name }), () => this.mbRowTap(id, kind, order), h("span", "mb-lcircle", on ? icon("check", 14) : null));
    b.setAttribute("aria-pressed", on ? "true" : "false");
    return b;
  }

  /** ★V252a (A-282): 行を押したときの選び方。選ぶ形の間は、入る／外れる（PC の Ctrl＋クリック）。Shift を押していれば範囲。
   *  選ぶ形でないときは今まで通り（いまの行をもう一度押すとメニュー）。ハードウェアキーボードの ⌘／Ctrl／Shift は PC と同じ */
  private mbRowTap(id: string, kind: "layer" | "folder", order: string[]): void {
    const mods = this.mbTapMods;
    this.mbTapMods = { ctrlOrMeta: false, shift: false, primary: false };
    if (this.mbSelecting) {
      this.selectLayerRow(id, kind, mods.shift ? { ctrlOrMeta: false, shift: true, primary: true } : { ctrlOrMeta: true, shift: false, primary: true }, order);
      this.mbNormalizeSelection(order);
    } else if (mods.ctrlOrMeta || mods.shift) {
      this.selectLayerRow(id, kind, mods, order);
      if (selectedLayerIds(this.project, this.selectedNodeIds).length > 1) {
        this.mbSelecting = true;
        this.selectedFolderId = null;
      }
    } else if (kind === "layer" && this.activeLayerId === id && !this.selectedFolderId) {
      this.mbLayerMenu(id);
      return;
    } else if (kind === "folder" && this.selectedFolderId === id) {
      this.mbFolderMenu(id);
      return;
    } else this.selectLayerRow(id, kind, { ctrlOrMeta: false, shift: false, primary: false }, order);
    this.mbSyncPhLayer();
    this.mbRerender();
  }

  /** 選びが 0 になったら、いまのレイヤー 1 枚に戻す。丸の付いた 1 枚が描く先でなければ、描く先をそこへ移す
   *  （コアの移動・変形は、選びが 1 枚だけのとき描く先を対象にする） */
  private mbNormalizeSelection(order: string[]): void {
    this.pruneSelection();
    const lone = soleOutsider(this.project, this.selectedNodeIds, this.activeLayerId);
    if (lone) this.selectLayerRow(lone, "layer", { ctrlOrMeta: false, shift: false, primary: false }, order);
  }

  /** 1 つだけを選んだ形にする（描く先もそのレイヤー） */
  private mbSelectOnly(id: string): void {
    this.selectLayerRow(id, "layer", { ctrlOrMeta: false, shift: false, primary: false }, layerDisplayRows(this.project).map((r) => r.id));
  }

  /** 選ぶ形に入る（いまの選び＝いまのレイヤーかフォルダに丸が付いた形から） */
  private mbStartSelect(): void {
    this.mbSelecting = true;
    this.selectedFolderId = null;
    this.pruneSelection();
    // レイヤーを足した・取り消した後は、選びが描く先を含まないまま残ることがある。そのときは描く先だけから始める
    if (!this.selectedNodeIds.has(this.activeLayerId)) this.mbSelectOnly(this.activeLayerId);
    this.mbSyncPhLayer();
    this.mbRerender();
  }

  /** 選ぶ形を終える（いまのレイヤー 1 枚に戻す） */
  private mbEndSelect(): void {
    if (!this.mbSelecting) return;
    this.mbSelecting = false;
    this.selectedFolderId = null;
    this.mbSelectOnly(this.activeLayerId);
    this.mbSyncPhLayer();
    this.mbRerender();
  }

  /** パネルを利用者が閉じる（×・下に引く・札をもう一度）。レイヤーのパネルの選ぶ形は、ここで終える */
  private mbDismissPanel(): void {
    if (this.mbPanel === "layer") this.mbEndSelect();
    this.mbClosePanel();
  }

  /** ★V252a: 選ぶ形の下の段（{n} 枚を選択中・動かす・変形・ゆらゆら・選択をやめる） */
  private mbSelectBar(): HTMLElement {
    const n = Math.max(1, selectedLayerIds(this.project, this.selectedNodeIds).length);
    const go = (label: string, ic: MobileIconId, act: () => void) => btn("mb-op mb-lop", label, act, icon(ic, 18), txt("", label));
    const ready = () => this.mbNormalizeSelection(layerDisplayRows(this.project).map((r) => r.id)); // 丸が 1 つなら、それを描く先に
    const run = (cmd: string) => {
      // 選びはそのまま・シートを閉じて絵が見える形にする
      ready();
      this.mbClosePanel();
      this.runCoreCommand(cmd);
    };
    const acts = h(
      "div",
      "mb-lops",
      go(mt("mb.layer.move.btn"), "move", () => run("tool.move")),
      go(t("ed.tool.transform.label"), "transform", () => run("tool.transform")),
      go(mt("mb.timeline.wobble.btn"), "wobble", () => {
        ready();
        void this.mbWobbleAsk();
      }),
      go(mt("mb.layer.selectEnd.btn"), "close", () => this.mbEndSelect())
    );
    return h("div", "mb-lbar mb-lbar-sel", h("div", "mb-lscroll", txt("mb-lcount", mt("mb.layer.selected.label", { n })), acts));
  }

  /** 貼り付け・重ね貼りの札の字（2 コマ以上の範囲を選んでいれば PC と同じ「→ コマ a〜b」） */
  private mbPasteLabels(): { paste: string; over: string } {
    const range = pasteRange(this.rangeSel, this.project.frames.length);
    return range
      ? { paste: t("ed.layerclip.pasteToFrames.btn", { from: range.a + 1, to: range.b + 1 }), over: t("ed.layerclip.pasteOverToFrames.btn", { from: range.a + 1, to: range.b + 1 }) }
      : { paste: t("ed.layerclip.paste.btn"), over: t("ed.layerclip.pasteOver.btn") };
  }

  /** ★V252a (A-282): 一覧の下の、選んでいるレイヤー（フォルダ）への操作。どれもコアの今の口を呼ぶだけ。
   *  使えないものは薄くする（押すとコアが理由を知らせる。aria-disabled は押しを通さないので使わない） */
  private mbLayerActions(cur: LayerDef | null, folder: LayerFolder | null): HTMLElement {
    const run = (act: () => unknown) => void Promise.resolve(act()).then(() => this.mbRerender());
    const op = (cls: string, label: string, ic: MobileIconId, act: () => unknown, off = false) =>
      btn(`mb-op mb-lop ${cls}${off ? " mb-off" : ""}`, label, () => run(act), icon(ic, 18), txt("", label));
    const tog = (cls: string, label: string, ic: MobileIconId, on: boolean, act: () => unknown) => {
      const b = op(`mb-ltog ${cls}${on ? " mb-on" : ""}`, label, ic, act);
      b.setAttribute("aria-pressed", on ? "true" : "false");
      return b;
    };
    const toggles: HTMLElement[] = [];
    if (folder) toggles.push(tog("mb-llock", mt("mb.layer.lock.btn"), "lock", folder.locked === true || ancestorLocked(this.project, folder.parent), () => this.toggleFolderLock(folder.id)));
    else if (cur) {
      toggles.push(
        tog("mb-lclip", mt("mb.layer.clip.btn"), "clip", cur.clip === true, () => this.toggleLayerClipping(cur.id)),
        tog("mb-llock", mt("mb.layer.lock.btn"), "lock", cur.locked === true || ancestorLocked(this.project, cur.parent), () => this.toggleLayerLock(cur.id)),
        tog("mb-lshared", mt("mb.layer.shared.btn"), "pin", cur.shared === true, () => this.toggleLayerShared(cur.id)),
        tog("mb-ltint", mt("mb.layer.colorShort.btn"), "display", layerColorAt(this.project, this.frameIndex, cur) !== null, () => this.mbLayerColor(cur.id))
      );
    }
    const clip = this.layerClip;
    const names = this.mbPasteLabels();
    const copies = [
      op("mb-lcopy", mt("mb.layer.copy.btn"), "copyprev", () => this.copyLayerFrame()),
      op("mb-lcut", mt("mb.layer.cut.btn"), "cut-to-layer", () => this.cutLayerFrame()), // V251a (A-281): 順の指定は無し＝コピーの隣
      op("mb-lpaste", names.paste, "import", () => this.pasteLayerFrame(), !clip),
      op("mb-lpasteover", names.over, "merge-down", () => this.pasteLayerOverFrame(), !clip),
      op("mb-lpastenew", mt("mb.layer.pasteNew.btn"), "add", () => this.pasteLayerToNew(), !clip),
      op("mb-lpasteall", t("ed.layerclip.pasteAll.btn"), "layers", () => this.pasteLayerAllFrames(), !clip),
    ];
    const index = cur ? this.project.layerDefs.findIndex((l) => l.id === cur.id) : -1;
    const last = folder
      ? [op("mb-ldelete mb-warn", t("ed.layer.folderDelete.title"), "trash", () => this.deleteFolder(folder.id))]
      : [
          op("mb-lmerge", mt("mb.layer.mergeDown.btn"), "merge-down", () => this.mergeLayerDown(), index <= 0),
          op("mb-ldelete mb-warn", mt("mb.layer.remove.btn"), "trash", () => this.deleteLayer(), this.project.layerDefs.length <= 1),
        ];
    return h("div", "mb-lbar", h("div", "mb-lscroll", h("div", "mb-lops mb-ltogs", ...toggles), h("div", "mb-lops", ...copies, ...last)));
  }

  /** レイヤーの行（目・サムネ・名前と印・［⋯］。左へすべらせると統合と削除） */
  private mbLayerRow(r: LayerListRow, order: string[], marks: RowMarks | null): HTMLElement | null {
    const ld = this.project.layerDefs.find((l) => l.id === r.id);
    if (!ld) return null;
    const selecting = this.mbSelecting;
    const active = ld.id === this.activeLayerId && (selecting || !this.selectedFolderId);
    const row = h("div", `mb-lrow${active ? " mb-active" : ""}${(selecting || !active) && this.selectedNodeIds.has(ld.id) ? " mb-sel" : ""}`);
    const eye = btn("mb-eye", mt("mb.layer.visible.title"), () => {
      this.toggleLayerVisible(ld);
      this.mbRerender();
    }, icon(ld.visible ? "eye" : "eye-off", 20));
    const thumb = document.createElement("canvas");
    thumb.className = "mb-lthumb";
    thumb.dataset.lid = ld.id; // ★V241k (D-M3-35): 窓を起こし終えたあとに描き直す的
    thumb.width = 104;
    thumb.height = 82;
    this.mbPaintLayerThumb(thumb, ld.id);
    const { el: marksEl, words } = this.mbMarksOf(marks, selecting && active);
    const name = h("span", "mb-lnamecol", txt("mb-lname", ld.name), marksEl);
    const body = btn("mb-lbody", words.length ? mt("mb.layer.rowNote.title", { name: ld.name, marks: words.join(mt("mb.layer.markSep.label")) }) : ld.name, () => this.mbRowTap(ld.id, "layer", order), thumb, name);
    bindHold(body, {
      swipe: (dx) => {
        if (selecting) return;
        if (dx < 0) row.classList.add("mb-swiped");
        else row.classList.remove("mb-swiped");
      },
      ...this.mbRowHold(ld.id, "layer"),
    });
    const acts = h(
      "div",
      "mb-lacts",
      btn("mb-lact", mt("mb.layer.merge.btn"), () => {
        this.selectLayerRow(ld.id, "layer", { ctrlOrMeta: false, shift: false, primary: false }, order);
        void this.mergeLayerDown().then(() => this.mbRerender());
      }, txt("", mt("mb.layer.merge.btn"))),
      btn("mb-lact mb-warn", mt("mb.layer.remove.btn"), () => {
        this.selectLayerRow(ld.id, "layer", { ctrlOrMeta: false, shift: false, primary: false }, order);
        void this.deleteLayer().then(() => this.mbRerender());
      }, txt("", mt("mb.layer.remove.btn")))
    );
    if (selecting) row.append(this.mbCheckBtn(ld.id, ld.name, "layer", order), eye, body);
    else row.append(eye, body, this.mbRowMore(ld.id, "layer", ld.name, order), acts);
    bindScroll(row, this.mbBoxOf(this.mbEl.panel, "y"), "y"); // ★V223 (F-1): 行のどこからでもパネルを送れる
    return row;
  }

  /** ★V252a: 行の右の端の［⋯］（その行を選んで、そのメニューを開く） */
  private mbRowMore(id: string, kind: "layer" | "folder", name: string, order: string[]): HTMLElement {
    return btn("mb-eye mb-lmore", mt("mb.layer.menu.title", { name }), () => {
      // 選んでいるフォルダをもう一度選ぶと「フォルダを選んでいない」に切り替わるので、選び直さない
      if (!(kind === "folder" && this.selectedFolderId === id)) this.selectLayerRow(id, kind, { ctrlOrMeta: false, shift: false, primary: false }, order);
      this.mbSyncPhLayer();
      if (kind === "folder") this.mbFolderMenu(id);
      else this.mbLayerMenu(id);
    }, icon("more", 20));
  }

  /** ★V222 (UI §5-5): フォルダの行（目・開閉の印・フォルダの絵・名前と印・［⋯］）。いまのフォルダの行をもう一度押すとフォルダのメニュー */
  private mbFolderRow(r: LayerListRow, order: string[]): HTMLElement | null {
    const f = this.folderById(r.id);
    if (!f) return null;
    const selecting = this.mbSelecting;
    const active = !selecting && this.selectedFolderId === f.id;
    const row = h("div", `mb-lrow mb-frow${active ? " mb-active" : ""}${!active && this.selectedNodeIds.has(f.id) ? " mb-sel" : ""}`);
    const eye = btn("mb-eye", mt("mb.layer.visible.title"), () => {
      this.toggleFolderVisible(f);
      this.mbRerender();
    }, icon(f.visible ? "eye" : "eye-off", 20));
    const fold = btn("mb-eye mb-fold", t("ed.layer.folderCollapse.title"), () => {
      this.toggleFolderCollapsed(f);
      this.mbRerender();
    }, icon(f.collapsed ? "chev-right" : "chev-down", 20));
    fold.setAttribute("aria-expanded", f.collapsed ? "false" : "true");
    const lock = folderLock(this.project, f);
    const { el: marksEl, words } = this.mbMarksOf(lock ? { clip: null, lock, shared: false, color: null } : null, false);
    const body = btn("mb-lbody", words.length ? mt("mb.layer.rowNote.title", { name: f.name, marks: words.join(mt("mb.layer.markSep.label")) }) : f.name, () => this.mbRowTap(f.id, "folder", order), icon("folder", 24), h("span", "mb-lnamecol", txt("mb-lname", f.name), marksEl));
    bindHold(body, this.mbRowHold(f.id, "folder"));
    if (selecting) row.append(this.mbCheckBtn(f.id, f.name, "folder", order), eye, fold, body);
    else row.append(eye, fold, body, this.mbRowMore(f.id, "folder", f.name, order));
    bindScroll(row, this.mbBoxOf(this.mbEl.panel, "y"), "y");
    return row;
  }

  /** ★V222 (UI §5-5): フォルダのメニュー（名前を変える・ロック・不透明度・フォルダを削除） */
  private mbFolderMenu(fid: string): void {
    const el = this.mbEl.panel;
    const f = this.folderById(fid);
    if (!f) return;
    el.replaceChildren(this.mbPanelHead(f.name));
    queueMicrotask(() => this.mbSheetDress());
    const item = (label: string, ic: MobileIconId, act: () => unknown, warn = false) =>
      btn(`mb-row${warn ? " mb-warn-text" : ""}`, label, () => {
        void Promise.resolve(act()).then(() => this.mbRerender());
      }, icon(ic, 20), txt("mb-row-label", label));
    let opBefore: number | null = null;
    el.append(
      // ★V223 (F-2): 名前の欄の島で聞く（iOS の WebView は頁の prompt を出さない）。中身はコアの renameFolder（PC と同じ・履歴もコアのまま）
      item(mt("mb.layer.rename.btn"), "text", async () => {
        const v = await askName({ title: mt("mb.layer.rename.btn"), label: t("ed.layer.folderName.msg"), value: f.name, okLabel: mt("mb.rename.ok.btn") });
        if (v !== null && this.folderById(f.id) === f) this.renameFolder(f, v);
      }),
      item(mt("mb.layer.lock.btn"), "lock", () => this.toggleFolderLock(f.id)),
      this.mbSlider(mt("mb.layer.opacity.label"), 0, 100, Math.round((f.opacity ?? 1) * 100), (v) => {
        if (opBefore === null) opBefore = f.opacity;
        this.setFolderOpacityLive(f, v);
      }, () => {
        this.commitFolderOpacity(f, opBefore);
        opBefore = null;
      }),
      item(t("ed.layer.folderDelete.title"), "trash", () => this.deleteFolder(f.id), true)
    );
  }

  // ---------------- ★V222 (E-14): 行を長押しから動かす ----------------

  /** 行の長押し・動かす・離す（コアの口は layerRows.ts の順で呼ぶ） */
  private mbRowHold(id: string, kind: "layer" | "folder"): { hold: () => void; drag: (x: number, y: number) => void; drop: (x: number, y: number, cancelled: boolean) => void } {
    return {
      // ★V222（第三者レビューの記録 4）: 掴む（選びを替える）のは長押しのあと動かしたとき（PC と同じく動いてから）。動かさずに離したら何も変えない
      hold: () => undefined,
      drag: (x, y) => {
        if (!this.mbRowDrag) {
          this.mbRowDrag = RowDrag.begin(this.mbRowOps(), id, kind);
          this.mbRenderPanel();
        }
        this.mbRowDragMove(x, y);
      },
      drop: (_x, _y, cancelled) => this.mbRowDragEnd(cancelled),
    };
  }

  private mbRowOps() {
    return {
      project: () => this.project,
      selected: () => this.selectedNodeIds,
      grab: (id: string, kind: "layer" | "folder") => this.grabRowForDrag(id, kind),
      move: (ids: string[], target: Parameters<EditorCore["performTreeMove"]>[1]) => this.performTreeMove(ids, target),
    };
  }

  /** 指の下の行と位置 → 行き先（上半分／下半分・行の間・最後の行より下）。パネルの端に近づくと中を送る。閉じたフォルダの上で 1 秒止めたら開く */
  private mbRowDragMove(x: number, y: number): void {
    const d = this.mbRowDrag;
    const panel = this.mbEl.panel;
    if (!d || !panel || panel.hidden) return;
    const pr = panel.getBoundingClientRect();
    if (y < pr.top + 40) panel.scrollTop -= 12;
    else if (y > pr.bottom - 40) panel.scrollTop += 12;
    const rows = layerDisplayRows(this.project);
    const els = [...panel.querySelectorAll(".mb-layers > .mb-lrow")] as HTMLElement[];
    let hit: RowDropHit | null = null;
    // ★V222（第三者レビューの指摘 3）: パネルの外（上下も）で離したら落とさない（PC の hitTestRowDrag と同じ）。端の送りはそのまま
    if (x >= pr.left - 12 && x <= pr.right + 12 && y >= pr.top && y <= pr.bottom) {
      hit = { kind: "end" };
      for (const e of els) {
        const r = e.getBoundingClientRect();
        const idx = Number(e.dataset.idx);
        if (y < r.top) {
          hit = { kind: "gap", index: idx };
          break;
        }
        if (y < r.bottom) {
          hit = { kind: "row", index: idx, half: y < r.top + r.height / 2 ? "upper" : "lower" };
          break;
        }
      }
    }
    const before = JSON.stringify(d.plan?.view ?? null);
    d.over(this.mbRowOps(), rows, hit);
    const hoverRow = hit && hit.kind === "row" ? rows[hit.index] : null;
    this.mbRowHoverFolder(hoverRow && hoverRow.kind === "folder" && this.folderById(hoverRow.id)?.collapsed ? hoverRow.id : null);
    // 行き先の見せ方が変わったときだけ組み直す（動かすたびにサムネを描き直さない）
    if (JSON.stringify(d.plan?.view ?? null) !== before) this.mbRenderPanel();
  }

  private mbRowHoverFolder(fid: string | null): void {
    const hv = this.mbRowHover;
    if (hv.folder === fid) return;
    if (hv.timer) clearTimeout(hv.timer);
    hv.timer = null;
    hv.folder = fid;
    if (fid)
      hv.timer = setTimeout(() => {
        hv.timer = null;
        if (this.mbRowDrag) this.openFolderForDrop(fid);
      }, 1000);
  }

  /** 離した（取り上げられた・パネルを閉じた・案内に入ったときは cancelled＝動かさない） */
  private mbRowDragEnd(cancelled: boolean): void {
    const d = this.mbRowDrag;
    this.mbRowHoverFolder(null);
    if (!d) return;
    this.mbRowDrag = null;
    if (d.drop(this.mbRowOps(), cancelled) || this.mbPanel === "layer") this.mbRerender();
  }

  /** いまのレイヤーの行をもう一度押す → そのレイヤーのメニュー（名前・ロック・レイヤーカラー・クリッピング・コピーと貼り付け） */
  private mbLayerMenu(id: string): void {
    const el = this.mbEl.panel;
    const ld = this.project.layerDefs.find((l) => l.id === id);
    if (!ld) return;
    el.replaceChildren(this.mbPanelHead(ld.name));
    this.mbLayerMenuId = id;
    queueMicrotask(() => this.mbSheetDress());
    // ★V223 (F-6): 2 コマ以上の範囲を選んでいれば、貼り付けの札の字を PC と同じ「貼り付け → コマ a〜b」にする（中身はコアのまま）
    const names = this.mbPasteLabels();
    const item = (label: string, ic: MobileIconId, act: () => unknown) =>
      btn("mb-row", label, () => {
        void Promise.resolve(act()).then(() => this.mbRerender());
      }, icon(ic, 20), txt("mb-row-label", label));
    el.append(
      // ★V223 (F-2): 名前の欄の島で聞く。中身はコアの renameLayer（PC と同じ）
      item(mt("mb.layer.rename.btn"), "text", async () => {
        const v = await askName({ title: mt("mb.layer.rename.btn"), label: t("ed.layer.name.msg"), value: ld.name, okLabel: mt("mb.rename.ok.btn") });
        if (v !== null && this.project.layerDefs.includes(ld)) this.renameLayer(ld, v);
      }),
      item(mt("mb.layer.lock.btn"), "lock", () => this.toggleLayerLock(ld.id)),
      item(mt("mb.layer.color.btn"), "display", () => this.mbLayerColor(ld.id)),
      item(mt("mb.layer.clip.btn"), "clip", () => this.toggleLayerClipping(ld.id)),
      item(t("ed.layerclip.copy.btn"), "copyprev", () => this.copyLayerFrame()),
      item(t("ed.layerclip.cut.btn"), "cut-to-layer", () => this.cutLayerFrame()), // V251a (A-281)
      item(names.paste, "import", () => this.pasteLayerFrame()),
      item(names.over, "merge-down", () => this.pasteLayerOverFrame()),
      item(t("ed.layerclip.pasteNew.btn"), "add", () => this.pasteLayerToNew()),
      item(t("ed.layerclip.pasteAll.btn"), "layers", () => this.pasteLayerAllFrames())
    );
  }

  private async mbLayerColor(id: string): Promise<void> {
    // PC のレイヤーカラーと同じ口（付け先を選ぶのはコアの手続き＝V157 D-2）
    await this.chooseLayerColorScope(id);
  }

  private mbPaintLayerThumb(cv: HTMLCanvasElement, id: string): void {
    const f = this.project.frames[this.frameIndex];
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    // ★V252a: 下は作品の紙の色（画面の地の色だと、ダークで黒い線が見えない。紙が透明なら editor.css の地のまま）
    cv.style.background = (f?.paper && this.project.colorTable[f.paper]) || "";
    // ★V241k (D-M3-35): 眠っていれば白のままにして印を立てる（前のコマの絵を残さない・窓を起こし終えたら描き直す）
    if (this.mbNowAsleep()) {
      ctx.clearRect(0, 0, cv.width, cv.height);
      return;
    }
    const b = f?.layers[id];
    if (!b) return;
    const img = new ImageData(W, H);
    const lut = this.project.colorTable;
    for (let i = 0; i < W * H; i++) {
      const v = b[i];
      if (!v) continue;
      const hex = lut[v] ?? SKETCH.textClear;
      img.data[i * 4] = parseInt(hex.slice(1, 3), 16);
      img.data[i * 4 + 1] = parseInt(hex.slice(3, 5), 16);
      img.data[i * 4 + 2] = parseInt(hex.slice(5, 7), 16);
      img.data[i * 4 + 3] = 255;
    }
    // ★V223: 縮めるのは画素の計算で（downscaleArea＝PC のサムネと同じ面積平均）。前は使い回しの canvas に置いてから drawImage で
    //  縮めていたが、シミュレーターの WebKit では続けて描いたときに「次に描いた絵」が前の canvas に出た（mbThumbTo の注釈）
    this.mbThumbTo(cv, ctx, img.data);
  }

  /** ★V223: 320×240 の RGBA を、サムネの canvas の大きさへ縮めてそのまま置く（canvas から canvas へ写さない）。
   *  前の作り（使い回しの canvas へ putImageData → drawImage で縮める）は、iPadOS 27 のシミュレーターの WebKit で、
   *  続けて何枚も描くと 1 つ前の canvas に次の絵が赤と青の入れ替わった色で出て、最後の canvas が白のままになった
   *  （コマの並びを組み直した直後・レイヤーの行）。画素を計算して putImageData するだけなら、写す元を共有しない */
  private mbThumbTo(cv: HTMLCanvasElement, ctx: CanvasRenderingContext2D, rgba: Uint8ClampedArray): void {
    if (cv.width <= 0 || cv.height <= 0) return;
    const out = downscaleArea(rgba, W, H, cv.width, cv.height);
    ctx.putImageData(new ImageData(new Uint8ClampedArray(out), cv.width, cv.height), 0, 0);
  }

  private mbToolsetPanel(el: HTMLElement): void {
    const tl = this.tool;
    const toolName = t(TOOLS.find((d) => d.id === tl)?.labelKey ?? "ed.tool.pen.label");
    // ★V241 (REQ §3-1): 狭のツールのシート＝11 の札・「{ツールの名前}の設定」・ツールの設定とツールの帯の中身を 1 列に。
    //  「描き味」はペン・ブラシ・消しゴムだけ（線を太らせる・細らせるも同じ所）
    const phone = this.mbPh();
    if (phone) {
      // ★V241d (REQ v0.6 §4-4・D-M3-17): 「{ツール}の設定」。11 の札は無い（ツールの並びで持ち替える）。まとまりの種類は、扇を開かなくても
      //  ここで選べる（読み上げ・キーボード＝§4-1 の最後）: ペン▾＝ペン・ブラシ／範囲選択▾＝範囲選択・変形・歪み（図形の種類と塗りは下の設定にある）
      el.append(this.mbPanelHead(mt("mb.tools.settingsOf.label", { name: toolName })));
      const cur = phCurrent(tl, this.shapeKind, this.shapeFill);
      const grp = cur ? PH_GROUPS[cur.group] : null;
      if (grp && grp.members.length > 1 && grp.key !== "shape") {
        const seg = h("div", "mb-seg mb-phkind");
        grp.members.forEach((m, i) => {
          const name = "pc" in m.label ? t(m.label.pc) : mt(m.label.mb as MbKey);
          const kb = btn(`mb-seg-item${cur!.member === i ? " mb-on" : ""}`, name, () => {
            if (this.tool !== m.tool) this.runCoreCommand(`tool.${m.tool}`);
            // 持ち替えで変形が終わるとシートが閉じることがある（updateXformBadge）。開いたままにする
            if (this.mbPanel !== "toolset") this.mbOpenPanel("toolset");
          }, txt("", name));
          kb.setAttribute("aria-pressed", cur!.member === i ? "true" : "false");
          seg.append(kb);
        });
        el.append(seg);
      }
      if (TOOLS.find((d) => d.id === tl)?.format === "strip") {
        this.mbRenderStrip(el, tl);
        return;
      }
      if (tl === "eyedrop") return; // スポイトは設定が無い
    } else el.append(this.mbPanelHead(mt("mb.tools.settings.label"), txt("mb-soft", toolName)));
    if (tl === "pen") {
      el.append(txt("mb-sub", t("ed.pen.kind.label")));
      const row = h("div", "mb-texrow");
      for (const d of PEN_TEX) {
        const on = !this.penToneId && this.texture === d.key;
        row.append(btn(`mb-tex${on ? " mb-on" : ""}`, t(d.labelKey), () => {
          this.pickPenTexture(d.key);
          this.mbRerender();
        }, icon(d.icon, 26), txt("", t(d.labelKey))));
      }
      el.append(row);
      // ★V252a (A-282): 登録したマイ柄（PC のペンの種類の一覧と同じ）
      if (this.customTones.length) el.append(...this.mbCustomTones("pen"));
    } else if (tl === "brush" || tl === "eraser") {
      if (tl === "eraser") el.append(this.mbSwitch(t("ed.eraser.allLayers.label"), this.eraseAllOn(), () => this.setEraseAllLayers(!this.eraseAllOn())));
      el.append(txt("mb-sub", tl === "brush" ? t("ed.tone.head.brush.label") : t("ed.tone.head.eraser.label")));
      el.append(this.mbToneGrid(tl === "brush" ? "brush" : "eraser", tl === "brush" ? this.brushToneId : this.eraserToneId));
      el.append(...this.mbCustomTones(tl === "brush" ? "brush" : "eraser"));
    }
    el.append(txt("mb-sub mb-split", mt("mb.feel.head.label")));
    el.append(this.mbSwitch(t("ed.feel.pressure.label"), this.pressureEnabled, () => {
      this.pressureEnabled = !this.pressureEnabled;
      this.mbInput = { ...this.mbInput, pressure: this.pressureEnabled };
    }));
    el.append(this.mbSwitch(t("ed.feel.stabilizer.label"), this.stabilizer, () => (this.stabilizer = !this.stabilizer)));
    el.append(txt("mb-sub", mt("mb.line.head.label")));
    el.append(
      h(
        "div",
        "mb-btnrow",
        btn("mb-wide", mt("mb.line.thicken.btn"), () => this.runCoreCommand("edit.thicken"), icon("line-thicken", 20), txt("", mt("mb.line.thicken.btn"))),
        btn("mb-wide", mt("mb.line.thin.btn"), () => this.runCoreCommand("edit.thin"), icon("line-thin", 20), txt("", mt("mb.line.thin.btn")))
      )
    );
  }

  private mbToneGrid(mode: "brush" | "fill" | "eraser", cur: string): HTMLElement {
    const grid = h("div", "mb-tones");
    for (const tone of TONE_TILES) {
      const b = btn(`mb-tone${tone.id === cur ? " mb-on" : ""}`, t(tone.nameKey), () => {
        this.setToneIdFor(mode, tone.id);
        this.mbRerender();
      });
      const cv = document.createElement("canvas");
      // ★V246f (部B・A-223): PC の見本（kindShared.ts の paintDotPreview）と同じ決まり＝1 ドットは物理の画素の整数 k＝max(1, round(密度))・
      //  canvas の中は物理の画素・CSS の大きさは物理の画素 ÷ 密度（等倍に貼る＝伸ばさない）。密度が変わったら描き直す。密度 2・3 では今までと同じ画素
      const paint = () => this.mbPaintToneDots(cv, tone.tile);
      paint();
      toneRepaint.set(cv, paint);
      b.append(cv);
      grid.append(b);
    }
    return grid;
  }

  /** ★V252a (A-282): マイ柄の段（見本・いまの柄を消す・コマでずらす・登録した色で塗る）。
   *  見本は長押しで消す（PC の右クリック）・消す前の確認はコアの deleteCustomTone が出す */
  private mbCustomTones(mode: "pen" | "brush" | "fill" | "eraser"): HTMLElement[] {
    const out: HTMLElement[] = [];
    const curKey = mode === "pen" ? this.penToneId : mode === "brush" ? this.brushToneId : mode === "fill" ? this.fillToneId : this.eraserToneId;
    const list = this.customTones;
    let selected: number | null = null;
    out.push(txt("mb-sub mb-split", t("ed.tone.custom.head.label")));
    if (list.length) {
      const grid = h("div", "mb-tones mb-customs");
      list.forEach((ct, n) => {
        const key = customToneKey(ct.id);
        const on = key === curKey;
        if (on) selected = ct.id;
        const b = btn(`mb-tone mb-custom${on ? " mb-on" : ""}`, `${t("ed.tone.custom.head.label")} ${n + 1}`, () => {
          if (mode === "pen") this.penToneId = key;
          else this.setToneIdFor(mode, key);
          this.mbRerender();
        });
        b.setAttribute("aria-pressed", on ? "true" : "false");
        const cv = document.createElement("canvas");
        const paint = () => this.mbPaintCustomDots(cv, ct);
        paint();
        toneRepaint.set(cv, paint);
        b.append(cv);
        bindHold(b, { hold: () => void this.deleteCustomTone(ct.id).then(() => this.mbRerender()) });
        grid.append(b);
      });
      out.push(grid);
    } else out.push(txt("mb-hint", t("ed.tone.custom.empty.hint", { btn: t("ed.sel.registerTone.btn") })));
    if (selected !== null) {
      const id: number = selected;
      out.push(btn("mb-wide mb-full mb-customdel", mt("mb.tone.deleteCustom.btn"), () => void this.deleteCustomTone(id).then(() => this.mbRerender()), icon("trash", 18), txt("", mt("mb.tone.deleteCustom.btn"))));
    }
    // 「コマでずらす」は PC と同じく、ペンはマイ柄があるときだけ・「登録した色で塗る」は消しゴムには出さない
    if (mode !== "pen" || list.length) out.push(this.mbSwitch(t("ed.tone.ditherShift.label"), this.ditherFrameShift, () => this.toggleDitherFrameShift()));
    if (list.length && mode !== "eraser") out.push(this.mbSwitch(t("ed.tone.custom.colorMode.label"), this.customToneColor, () => this.toggleCustomToneColor()));
    return out;
  }

  /** ★V252a: マイ柄の見本 1 つを描く。32×32 ドット・大きさの決まりはトーンの見本と同じ（★V246f の toneDotGeometry） */
  private mbPaintCustomDots(cv: HTMLCanvasElement, ct: Parameters<typeof customChipColor>[0]): void {
    const { k, px, css } = toneDotGeometry(window.devicePixelRatio, 32);
    cv.width = px;
    cv.height = px;
    cv.style.width = cv.style.height = `${css}px`;
    toneDpr = window.devicePixelRatio;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    for (let y = 0; y < 32; y++)
      for (let x = 0; x < 32; x++) {
        ctx.fillStyle = customChipColor(ct, x, y);
        ctx.fillRect(x * k, y * k, k, k);
      }
  }

  /** ★V246f (部B): トーンの見本 1 つを描く。24×24 ドット・1 ドットは物理の画素の整数 k（k＝max(1, round(密度))）・CSS の大きさ＝物理の画素 ÷ 密度 */
  private mbPaintToneDots(cv: HTMLCanvasElement, tile: ArrayLike<number> | null | undefined): void {
    const { k, px, css } = toneDotGeometry(window.devicePixelRatio, 24);
    cv.width = px;
    cv.height = px;
    cv.style.width = cv.style.height = `${css}px`;
    toneDpr = window.devicePixelRatio;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = this.mbInk();
    const side = tile ? Math.round(Math.sqrt(tile.length)) : 1;
    for (let y = 0; y < 24; y++)
      for (let x = 0; x < 24; x++) {
        const on = !tile || tile[(y % side) * side + (x % side)];
        if (on) ctx.fillRect(x * k, y * k, k, k);
      }
  }

  /** 画面の文字の色（CSS の変数 --ink を読む＝色を直書きしない） */
  private mbInk(): string {
    return getComputedStyle(document.documentElement).getPropertyValue("--ink").trim() || "currentColor";
  }

  private mbViewPanel(el: HTMLElement): void {
    // ★V241 (REQ §3-1): 狭の表示は、その他のシートから開く（頭に［‹ その他］・ミニプレビューは出さない）
    const phone = this.mbPh();
    el.append(phone ? this.mbPanelHead(mt("mb.view.btn"), btn("mb-chip mb-sheet-back", mt("mb.more.btn"), () => this.mbOpenPanel("more"), icon("chev-left", 16), txt("", mt("mb.more.btn")))) : this.mbPanelHead(mt("mb.view.btn")));
    el.append(txt("mb-sub", mt("mb.onion.head.label")));
    el.append(
      this.mbSeg([0, 1, 2, 3].map((lv) => ({ label: lv === 0 ? t("ed.onion.off.btn") : String(lv), on: this.onionLevel === lv, act: () => this.setOnionLevel(lv) })))
    );
    el.append(
      this.mbSeg([
        { label: t("ed.onion.dirPrev.btn"), on: this.onionDir === "prev", act: () => this.setOnionDir("prev") },
        { label: t("ed.onion.dirBoth.btn"), on: this.onionDir === "both", act: () => this.setOnionDir("both") },
        { label: t("ed.onion.dirNext.btn"), on: this.onionDir === "next", act: () => this.setOnionDir("next") },
      ])
    );
    const grid = this.mbSwitch(t("ed.feel.grid.label"), this.mbGrid, () => {
      this.mbGrid = !this.mbGrid;
      this.mbPaintUi();
    });
    grid.classList.add("mb-split");
    el.append(grid);
    el.append(this.mbSwitch(mt("mb.view.flip.label"), this.mbFlip, () => {
      this.mbFlip = !this.mbFlip;
      this.mbApplyView(false);
    }));
    if (!phone)
      el.append(this.mbSwitch(mt("mb.view.mini.label"), this.mbMini, () => {
        this.mbMini = !this.mbMini;
        this.renderCanvas();
      }));
    el.append(
      btn("mb-wide mb-full", mt("mb.view.resetRotation.btn"), () => this.mbResetRotation(), icon("restore", 20), txt("", mt("mb.view.resetRotation.btn"))),
      btn("mb-wide mb-full", mt("mb.view.resetZoom.btn"), () => this.mbResetZoom(), icon("zoom", 20), txt("", mt("mb.view.resetZoom.btn")))
    );
    if (this.mbMini && !phone) {
      const mini = document.createElement("canvas");
      mini.className = "mb-mini";
      mini.width = W;
      mini.height = H;
      // ★V241k (D-M3-35): 眠っていれば白のまま（窓を起こし終えたら mbRepaintNow が描く）
      if (!this.mbNowAsleep()) presentToCanvas(compositeFrame(this.project, this.frameIndex), mini);
      el.append(mini);
    }
  }

  // ---------------- ツールの帯（左の列から） ----------------

  /** ツールの札を押した（横は左の列・縦はツールの段）。選んでいるツールをもう一度押したとき（U-13）: ペン・ブラシ・消しゴムは
   *  ツールの設定のパネル、ほかは帯（開いていれば閉じる）。持ち替えたときは、横は開いているものを閉じ、縦は帯と一覧だけを閉じる（E-4） */
  private mbToolTap(id: Tool): void {
    if (this.tool === id) {
      const d = TOOLS.find((x) => x.id === id)!;
      if (d.format === "panel") this.mbTogglePanel("toolset");
      else if (d.format === "strip") {
        if (this.mbStrip === id) this.mbCloseTransient();
        else this.mbOpenStrip(id);
      }
      return;
    }
    this.mbCloseOverlays();
    this.runCoreCommand(`tool.${id}`);
  }

  /** ★V222 (E-5・UI §5-11): まとめたボタン。ほかのツールのときは最後に使ったものに持ち替える。4 つのどれかのときは一覧を開く（もう一度で閉じる） */
  private mbGroupTap(): void {
    if (!isGroupTool(this.tool)) {
      this.mbCloseTransient();
      this.runCoreCommand(`tool.${this.mbGroupLast}`);
      return;
    }
    if (this.mbStrip !== null && isGroupTool(this.mbStrip)) this.mbCloseTransient();
    else this.mbOpenStrip(this.tool);
  }

  /** 縦の一覧の札を押した: 持ち替えて、一覧は開いたまま */
  private mbGroupPick(id: Tool): void {
    if (this.tool !== id) this.runCoreCommand(`tool.${id}`);
    if (this.mbShape !== "medium") return;
    // ★V222（第三者レビューの指摘 1）: 持ち替えで変形が終わると updateXformBadge が一覧を閉じることがある。開き直して、見えない一覧を残さない
    this.mbOpenStrip(id);
  }

  /** 帯を開く（横は左の列の帯・縦はまとめたボタンの 4 つなら一覧、塗り・図形・文字なら帯） */
  private mbOpenStrip(id: Tool): void {
    // ★V241 (REQ §3-1): 狭には帯が無い（帯の中身はツールのシートの中）。帯を開く道は、ツールのシートを開く
    if (this.mbShape === "narrow" || this.mbShape === "low") {
      if (this.mbPanel !== "toolset") this.mbOpenPanel("toolset");
      return;
    }
    if (this.mbShape === "medium") this.mbCloseTransient();
    else this.mbCloseOverlays();
    this.mbStrip = id;
    const el = this.mbPopEl();
    this.mbRenderStrip();
    el.hidden = false;
    this.mbPositionPop();
    this.mbAnimate(el, "mb-anim-pop");
    this.mbSyncGroup();
  }

  /** いまの帯の要素（縦のまとめたボタンの 4 つは一覧） */
  private mbPopEl(): HTMLElement {
    return this.mbShape === "medium" && this.mbStrip !== null && isGroupTool(this.mbStrip) ? this.mbEl.list : this.mbEl.strip;
  }

  /** 帯と一覧の位置。横: 上端は押したツールの札の高さ・下の帯（下 84）に当たるなら上へ。
   *  ★V222 (E-4・E-5): 縦: 下端はツールの段の上 10、横は押した札（一覧はまとめたボタン）の真ん中に合わせて左右 16 の内。上端は上 72 より上に出さない（中を縦に送る） */
  private mbPositionPop(): void {
    const id = this.mbStrip;
    if (!id) return;
    const el = this.mbPopEl();
    const { w, h: hh } = this.mbScreen();
    if (this.mbShape === "medium") {
      const g = mediumGeometry(w, hh, this.mbDpr());
      if (!g) return;
      const anchor = (isGroupTool(id) ? this.mbEl.group : this.mbEl.toolrow.querySelector(`[data-tool="${id}"]`)) as HTMLElement | null;
      const r = anchor?.getBoundingClientRect();
      const cx = r ? r.left + r.width / 2 : w / 2;
      const left = popLeft(cx, el.offsetWidth, w);
      el.style.left = `${left}px`;
      el.style.top = "auto";
      el.style.bottom = `${hh - g.popBottom}px`;
      el.style.maxHeight = `${g.popBottom - g.popTopLimit}px`;
      // ★V223 (F-10): 文字の帯が、浮かんでいる文字に重なるときは上へ寄せる（上端を上 80。決まりは arrange.ts の textStripPlace）
      if (id === "text") {
        const low: Box = { left, right: left + el.offsetWidth, top: g.popBottom - el.offsetHeight, bottom: g.popBottom };
        if (textStripPlace(low, this.mbTextDraftBox()) === "high") {
          el.style.top = `${TEXT_STRIP_HIGH_TOP}px`;
          el.style.bottom = "auto";
          el.style.maxHeight = `${g.popBottom - TEXT_STRIP_HIGH_TOP}px`;
        }
      }
    } else {
      const b = this.mbEl.left.querySelector(`[data-tool="${id}"]`) as HTMLElement | null;
      const top0 = b ? b.getBoundingClientRect().top : 83;
      el.style.left = el.style.bottom = el.style.maxHeight = "";
      // ★V223 (F-4): 島が開いていれば、帯の下の限りは島の上 12
      const it = this.mbIslandTop();
      const lower = it === null ? hh - 84 : it - ISLAND.clear;
      el.style.maxHeight = it === null ? "" : `${Math.max(120, lower - 8)}px`;
      const limit = lower - el.offsetHeight;
      const top = Math.max(8, Math.min(top0, limit));
      el.style.top = `${top}px`;
    }
    el.dataset.top = el.style.top;
    el.dataset.bottom = el.style.bottom;
  }

  /** ★V223 (F-10): 浮かんでいる文字（文字の下書き）の画面の上の矩形（無ければ null） */
  private mbTextDraftBox(): Box | null {
    const d = this.textDraft;
    if (!d) return null;
    const mask = this.textDraftMask();
    const org = this.textDraftOrigin(d);
    const w0 = mask ? mask.w : 2;
    const h0 = mask ? mask.h : Math.max(2, Math.ceil(d.size * 1.35));
    const ox = mask ? org.x : d.x;
    const oy = mask ? org.y : d.y;
    const ps = [this.mbToScreen(ox, oy), this.mbToScreen(ox + w0, oy), this.mbToScreen(ox, oy + h0), this.mbToScreen(ox + w0, oy + h0)];
    const sh = this.mbStageShift();
    return { left: Math.min(...ps.map((q) => q.x)), right: Math.max(...ps.map((q) => q.x)), top: Math.min(...ps.map((q) => q.y)) + sh, bottom: Math.max(...ps.map((q) => q.y)) + sh };
  }
  /** キーボードで絵ごと上へずらしている分（mbKeyboardFit） */
  private mbStageShift(): number {
    const m = /translateY\((-?[\d.]+)px\)/.exec(this.mbEl.stage?.style.transform ?? "");
    return m ? Number(m[1]) : 0;
  }

  /** ★V241b (A-184): 帯（と縦の一覧）の中身を組み直したら、毎回位置を決め直す（中身が増えて背が高くなると、開いたときの位置のままでは
   *  下の限りを越えて見切れる）。キーボードが出ていれば、キーボードの上に置き直す */
  private mbRestrip(): void {
    this.mbRenderStrip();
    this.mbPositionPop();
    if (this.mbKeyboardUp()) this.mbKeyboardFit();
  }

  /** ★V241: into と tool を渡すと、帯の中身（頭なし）をその要素の続きに足す（狭のツールのシート） */
  private mbRenderStrip(into?: HTMLElement, tool?: Tool): void {
    const id = tool ?? this.mbStrip;
    if (!id || !this.mbEl.strip) return;
    const el = into ?? this.mbPopEl();
    if (!into) el.replaceChildren();
    // ★V222 (E-5): 縦の一覧＝頭にいまの名前と［×］・4 つの札（60 高）・その下にいまのツールの帯の中身（横の帯と同じ部品）
    const asList = !into && el === this.mbEl.list;
    if (asList) {
      const d = TOOLS.find((x) => x.id === id)!;
      el.append(h("div", "mb-panel-head", txt("mb-panel-title", t(d.labelKey)), btn("mb-sq mb-close", t("common.close.btn"), () => this.mbCloseTransient(), icon("close", 20))));
      const cards = h("div", "mb-gcards");
      for (const gid of GROUP_TOOLS) {
        const g = TOOLS.find((x) => x.id === gid)!;
        const b = btn(`mb-gcard${gid === this.tool ? " mb-on" : ""}`, t(g.labelKey), () => this.mbGroupPick(gid), icon(g.icon, 22), txt("mb-tool-name", t(g.labelKey)));
        b.dataset.tool = gid;
        cards.append(b);
      }
      el.append(cards);
    } else if (!into) el.classList.toggle("mb-strip-wide", id === "warp");
    const head = (key: string): Node => (asList || into ? document.createDocumentFragment() : h("div", "mb-panel-head", txt("mb-panel-title", t(key))));
    /** ★V222 (E-5): 縦の一覧は、範囲選択の［コピー］［切り取り］［貼り付け］［削除］［選択を解除］で閉じる */
    const closeList = () => {
      if (asList) this.mbCloseTransient();
    };
    const nudge = () =>
      h(
        "div",
        "mb-nudge",
        txt("mb-sub", mt("mb.nudge.head.label")),
        h(
          "div",
          "mb-nudge-row",
          this.mbNudgeBtn(mt("mb.nudge.left.btn"), "chev-left", -1, 0),
          this.mbNudgeBtn(mt("mb.nudge.up.btn"), "chev-up", 0, -1),
          this.mbNudgeBtn(mt("mb.nudge.down.btn"), "chev-down", 0, 1),
          this.mbNudgeBtn(mt("mb.nudge.right.btn"), "chev-right", 1, 0)
        )
      );
    if (id === "fill") {
      el.append(head("ed.fill.head.label"));
      el.append(this.mbSeg([
        { label: t("ed.fill.bucket.btn"), on: this.fillMode === "bucket", act: () => this.setFillMode("bucket") },
        { label: t("ed.fill.enclose.btn"), on: this.fillMode === "enclose", act: () => this.setFillMode("enclose") },
      ]));
      el.append(txt("mb-sub", t("ed.fill.ref.label")));
      el.append(this.mbSeg([
        { label: t("ed.fill.refSelf.btn"), on: !this.fillRefAll, act: () => this.setFillRefAll(false) },
        { label: t("ed.fill.refAll.btn"), on: this.fillRefAll, act: () => this.setFillRefAll(true) },
      ]));
      el.append(txt("mb-sub", t("ed.tone.head.fill.label")), this.mbToneGrid("fill", this.fillToneId));
      el.append(...this.mbCustomTones("fill"));
    } else if (id === "shape") {
      el.append(head("ed.shape.head.label"));
      el.append(this.mbSeg([
        { label: t("ed.shape.line.btn"), on: this.shapeKind === "line", act: () => this.setShapeKind("line") },
        { label: t("ed.shape.rect.btn"), on: this.shapeKind === "rect", act: () => this.setShapeKind("rect") },
        { label: t("ed.shape.ellipse.btn"), on: this.shapeKind === "ellipse", act: () => this.setShapeKind("ellipse") },
      ]));
      el.append(this.mbSwitch(t("ed.shape.fill.label"), this.shapeFill, () => (this.shapeFill = !this.shapeFill)));
    } else if (id === "select") {
      el.append(head("ed.sel.head.label"));
      el.append(this.mbSeg([
        { label: t("ed.sel.rect.btn"), on: this.selectKind === "rect", act: () => this.setSelectKind("rect") },
        { label: t("ed.sel.lasso.btn"), on: this.selectKind === "lasso", act: () => this.setSelectKind("lasso") },
        { label: t("ed.sel.auto.btn"), on: this.selectKind === "auto", act: () => this.setSelectKind("auto") },
      ]));
      if (this.selectKind === "auto") {
        el.append(txt("mb-sub", t("ed.sel.ref.label")));
        el.append(this.mbSeg([
          { label: t("ed.sel.refSel.btn"), on: !this.selectRefAll, act: () => this.setSelectRefAll(false) },
          { label: t("ed.sel.refAll.btn"), on: this.selectRefAll, act: () => this.setSelectRefAll(true) },
        ]));
        el.append(txt("mb-sub", t("ed.sel.scope.label")));
        el.append(this.mbSeg([
          { label: t("ed.sel.scopeConn.btn"), on: !this.selectAutoGlobal, act: () => (this.selectAutoGlobal = false) },
          { label: t("ed.sel.scopeGlobal.btn"), on: this.selectAutoGlobal, act: () => (this.selectAutoGlobal = true) },
        ]));
      }
      el.append(txt("mb-sub", mt("mb.sel.on.label")));
      const op = (label: string, cmd: string) => btn("mb-op", label, () => {
        this.runCoreCommand(cmd);
        closeList();
        this.mbRerender();
      }, txt("", label));
      el.append(h("div", "mb-ops", op(t("ed.sel.copy.btn"), "edit.copy"), op(t("ed.sel.cut.btn"), "edit.cut"), op(t("ed.sel.paste.btn"), "edit.paste"), op(t("ed.sel.delete.btn"), "edit.deleteSelection")));
      const sop = (key: string, name: string, ic: MobileIconId) => btn("mb-sq", t(key), () => {
        this.selOp(name);
        this.mbRerender();
      }, icon(ic, 20));
      el.append(
        h(
          "div",
          "mb-ops2",
          sop("ed.sel.invert.title", "invert", "restore"),
          sop("ed.sel.expand.title", "expand", "line-thicken"),
          sop("ed.sel.contract.title", "contract", "line-thin"),
          sop("ed.sel.copyToLayer.title", "copy-layer", "layers"),
          sop("ed.sel.cutToLayer.title", "cut-layer", "merge-down"),
          sop("ed.sel.toTransform.title", "transform", "transform"),
          btn("mb-sq", t("ed.sel.registerTone.btn"), () => void this.registerCustomTone(), icon("heart", 20))
        )
      );
      el.append(this.mbSwitch(t("ed.sel.maskShow.label"), this.mbSelMaskShow, () => {
        this.mbSelMaskShow = !this.mbSelMaskShow;
        this.cb.onSelMaskShowChange?.(this.mbSelMaskShow);
        this.redrawOverlay();
      }));
      el.append(nudge());
      el.append(btn("mb-wide mb-full", mt("mb.sel.deselect.btn"), () => {
        this.deselect();
        closeList();
        this.mbRerender();
      }, txt("", mt("mb.sel.deselect.btn"))));
    } else if (id === "transform") {
      el.append(head("ed.tool.transform.label"));
      el.append(h("div", "mb-ops", btn("mb-op", t("ed.xform.flipH.btn"), () => this.toggleXformFlip("h"), txt("", t("ed.xform.flipH.btn"))), btn("mb-op", t("ed.xform.flipV.btn"), () => this.toggleXformFlip("v"), txt("", t("ed.xform.flipV.btn")))));
      const num = (label: string, value: string, set: (v: string) => void) => {
        const input = document.createElement("input");
        input.type = "text";
        input.inputMode = "decimal";
        input.className = "mb-numin mb-num";
        input.value = value;
        input.ariaLabel = label;
        input.addEventListener("change", () => set(input.value));
        return h("label", "mb-numrow", txt("", label), input);
      };
      const tr = this.xform;
      el.append(
        h(
          "div",
          "mb-nums",
          num(t("ed.xform.angle.label"), String(Math.round((tr.angle * 180) / Math.PI)), (v) => this.setXformAngleInput(v)),
          num(t("ed.xform.scaleW.label"), String(Math.round(tr.sx * 100)), (v) => this.setXformScaleInput("x", v)),
          num(t("ed.xform.scaleH.label"), String(Math.round(tr.sy * 100)), (v) => this.setXformScaleInput("y", v))
        )
      );
      // ★V252a: 回すときの 15° の吸い付き（PC のチェックと同じコアの値）
      el.append(this.mbSwitch(mt("mb.xform.snap15.label"), this.snap15, () => (this.snap15 = !this.snap15)));
      const peek = btn("mb-wide", t("ed.xform.peek.btn"), () => undefined, txt("", t("ed.xform.peek.btn")));
      bindHold(peek, {});
      peek.addEventListener("pointerdown", () => this.mbPeek(true));
      peek.addEventListener("pointerup", () => this.mbPeek(false));
      peek.addEventListener("pointercancel", () => this.mbPeek(false));
      el.append(peek, nudge());
      el.append(txt("mb-hint", mt("mb.xform.decide.hint")));
      el.append(
        h(
          "div",
          "mb-btnrow",
          btn("mb-wide", t("ed.common.cancelMark.btn"), () => {
            this.cancelTransformAndReturn();
            this.mbCloseOverlays();
          }, txt("", t("ed.common.cancelMark.btn"))),
          btn("mb-wide mb-go", t("ed.common.commit.btn"), () => {
            void this.commitTransform().then(() => this.mbCloseOverlays());
          }, icon("check", 20), txt("", t("ed.common.commit.btn")))
        )
      );
    } else if (id === "warp") {
      el.append(head("ed.tool.warp.label"));
      el.append(this.mbSeg([
        { label: t("ed.warp.push.btn"), on: this.warpMode === "push", act: () => this.selectWarpMode("push") },
        { label: t("ed.warp.bulge.btn"), on: this.warpMode === "bulge", act: () => this.selectWarpMode("bulge") },
        { label: t("ed.warp.pinch.btn"), on: this.warpMode === "pinch", act: () => this.selectWarpMode("pinch") },
        { label: t("ed.warp.corner.btn"), on: this.warpMode === "corner", act: () => this.selectWarpMode("corner") },
      ]));
      const hint = this.warpMode === "push" ? mt("mb.warp.push.msg") : this.warpMode === "bulge" ? mt("mb.warp.bulge.msg") : this.warpMode === "pinch" ? mt("mb.warp.pinch.msg") : mt("mb.warp.corner.msg");
      el.append(txt("mb-hint", hint));
      if (this.warpMode === "corner") {
        el.append(
          h(
            "div",
            "mb-btnrow",
            btn("mb-wide", t("ed.common.cancelMark.btn"), () => this.cancelCornerWarp(), txt("", t("ed.common.cancelMark.btn"))),
            btn("mb-wide mb-go", t("ed.common.commit.btn"), () => void this.commitCornerWarp(), icon("check", 20), txt("", t("ed.common.commit.btn")))
          )
        );
      } else {
        el.append(this.mbSlider(t("ed.warp.radius.label"), 8, 80, this.warpRadius, (v) => (this.warpRadius = v)));
        el.append(this.mbSlider(t("ed.warp.strength.label"), 0, 100, this.warpStrength, (v) => (this.warpStrength = v)));
      }
    } else if (id === "move") {
      el.append(head("ed.tool.move.label"), txt("mb-hint", mt("mb.move.hint.msg")), nudge());
    } else if (id === "text") {
      el.append(head("ed.text.head.label"));
      const input = document.createElement("textarea");
      input.className = "mb-textin";
      input.rows = 2;
      input.placeholder = mt("mb.text.input.placeholder");
      input.value = this.textDraft?.text ?? "";
      input.addEventListener("input", () => this.setTextDraftText(input.value));
      this.mbEl.textIn = input;
      const fonts = document.createElement("select");
      fonts.className = "mb-select";
      fonts.ariaLabel = t("ed.text.font.label");
      for (const f of FONTS) {
        const o = document.createElement("option");
        o.value = f.key;
        o.textContent = t(f.labelKey);
        o.selected = f.key === this.textFamily;
        fonts.append(o);
      }
      fonts.addEventListener("change", () => {
        this.setTextFamily(fonts.value as typeof this.textFamily, "options");
        this.mbRerender();
      });
      const def = FONTS.find((f) => f.key === this.textFamily)!;
      const sizes = document.createElement("select");
      sizes.className = "mb-select mb-num";
      sizes.ariaLabel = t("ed.text.size.label");
      for (const s of def.sizes) {
        const o = document.createElement("option");
        o.value = String(s);
        o.textContent = String(s);
        o.selected = s === this.textSize;
        sizes.append(o);
      }
      sizes.addEventListener("change", () => this.setTextSize(Number(sizes.value)));
      // ★V241d (REQ v0.6 §4-7・§5-4): スマホは［やめる］［決定］を欄のすぐ下に置く（キーボードが出ている間も、欄と一緒に見える）
      const textBtns = h(
        "div",
        "mb-btnrow mb-text-btns",
        btn("mb-wide", t("ed.common.cancelMark.btn"), () => {
          this.cancelTextDraft();
          this.mbRerender();
        }, txt("", t("ed.common.cancelMark.btn"))),
        btn("mb-wide mb-go", t("ed.common.commit.btn"), () => {
          this.commitTextDraft();
          this.mbRerender();
        }, icon("check", 20), txt("", t("ed.common.commit.btn")))
      );
      const phoneText = !!into && this.mbPh();
      el.append(input, ...(phoneText ? [textBtns] : []), txt("mb-sub", t("ed.text.font.label")), fonts, txt("mb-sub", t("ed.text.size.label")), sizes);
      if (def.hasBold) el.append(this.mbSwitch(t("ed.text.bold.label"), this.textBold, () => this.toggleTextBold()));
      el.append(this.mbSeg([
        { label: t("ed.text.dirH.btn"), on: !this.textVertical, act: () => this.setTextVertical(false) },
        { label: t("ed.text.dirV.btn"), on: this.textVertical, act: () => this.setTextVertical(true) },
      ]));
      if (!phoneText) {
        textBtns.classList.remove("mb-text-btns");
        el.append(textBtns);
      }
    }
  }

  /** 下を見る（押している間だけ、変形の絵を薄くする＝PC と同じ 0.18。見せ方だけで作品に触らない） */
  private mbPeek(on: boolean): void {
    if (this.mbXformPeek === on) return;
    this.mbXformPeek = on;
    this.redrawOverlay();
  }

  /** 1 ドット動かす（押し続けると続けて動く＝PC の矢印キー） */
  private mbNudgeBtn(label: string, ic: MobileIconId, dx: number, dy: number): HTMLElement {
    const b = btn("mb-sq", label, () => {
      this.nudgeArrow(dx, dy);
      this.redrawOverlay();
    }, icon(ic, 20));
    let rep: ReturnType<typeof setInterval> | null = null;
    bindHold(b, {
      hold: () => {
        rep = setInterval(() => this.nudgeArrow(dx, dy), 90);
      },
      drop: () => {
        if (rep) clearInterval(rep);
        rep = null;
      },
    });
    return b;
  }

  // ---------------- その他のメニュー ----------------

  private mbToggleMore(): void {
    // ★V241 (REQ §3-1): 狭の［その他］はシート（開いたまま描ける）。その他から開いた表示のときも、同じ札で閉じる
    if (this.mbPh()) {
      if (this.mbPanel === "more" || this.mbPanel === "view") this.mbClosePanel();
      else this.mbOpenPanel("more");
      return;
    }
    if (this.mbMore) {
      this.mbCloseOverlays();
      return;
    }
    this.mbCloseOverlays();
    this.mbMore = true;
    this.mbRenderMore();
    this.mbEl.menu.hidden = false;
    this.mbAnimate(this.mbEl.menu, "mb-anim-pop");
    this.mbMarkOpen();
  }

  private mbRenderMore(): void {
    const el = this.mbEl.menu;
    el.replaceChildren();
    const v = this.mbView;
    // 頭: 「12コマ · 320×240 · ×3 ドット等倍」（ボードの形・■5）
    const zoomPart = v ? `×${Math.round(v.scale * 10) / 10} ${mt("mb.zoom.dotExact.label")}` : "";
    const sub = [mt("mb.more.frames.label", { count: this.project.frames.length }), "320×240", zoomPart].filter(Boolean).join(" · ");
    const size = this.mbSize ? `${mt("mb.more.size.label")} ${formatSize(this.mbSize.real)}` : "";
    el.append(h("div", "mb-menu-head", txt("mb-menu-title", this.mbTitle()), txt("mb-menu-sub mb-num", sub), size ? txt("mb-menu-size", size) : null));
    const row = (label: string, ic: MobileIconId, act: (() => void) | null, warn = false) =>
      act ? btn(`mb-mrow${warn ? " mb-warn-text" : ""}`, label, () => {
        this.mbCloseOverlays();
        act();
      }, icon(ic, 20), txt("mb-row-label", label)) : disabledBtn("mb-mrow", label, icon(ic, 20), txt("mb-row-label", label));
    el.append(
      row(mt("mb.more.post.btn"), "post", galleryAvailable() ? () => void postFromEditor() : null),
      row(t("ed.saveAs.btn"), "save", () => this.mbHost?.saveAs()),
      // ★V231 (部C・C-4): 画像（写真から・ファイルから → PC と同じ変換 → コアの配置の口）
      row(mt("mb.more.image.btn"), "camera", () => this.mbImportImage()),
      // ★V236 (部C・A-161 の②): 音声のシート（曲は作業コピー → ［適用］でコアの口 applyBgmTrack・効果音はコアの口をすぐ呼ぶ）
      row(t("ed.tool.audio.label"), "audio", () => void this.mbOpenAudio()),
      row(mt("mb.more.clearFrame.btn"), "clear", () => this.runCoreCommand("edit.clearFrame"), true),
      row(t("lib.settings.title"), "gear", () => this.mbHost?.settings())
    );
    // ★V222 (E-2・UI §5-11 の最後): 幅が足りない縦（mini の 744 など）では「表示」をここへ移す
    if (viewInMoreAt(this.mbShape, this.mbScreen().w, this.mbScreen().h)) el.append(row(mt("mb.view.btn"), "display", () => this.mbOpenPanel("view")));
  }

  /** ★V236 (部C): 音声のシートを開く。重い処理の最中は開かない・再生は止める（PC の openAudioPanel の頭と同じ: ⏸ した位置も捨てる） */
  private mbAudioOpen = false;
  private async mbOpenAudio(): Promise<void> {
    if (this.mbAudioOpen || this.mbBusy) return;
    if (this.playing) this.stopPlayback();
    this.playPaused = null;
    this.playEnded = null;
    this.mbAudioOpen = true;
    try {
      const m = await import("./audioSheet");
      await m.openAudioSheet({
        bgm: () => this.project.audio?.bgm ?? null,
        seTracks: () => this.project.audio?.se ?? [],
        speedIndex: () => this.project.speedIndex,
        frameIndex: () => this.frameIndex,
        selectedFrames: () => this.selectedFrameIndices(),
        sePlacedAt: (i, id) => !!this.project.frames[i]?.se?.includes(id),
        applyBgmTrack: (bgm) => this.applyBgmTrack(bgm),
        addSeTrack: (p) => this.addSeTrack(p),
        deleteSeTrack: (id) => this.deleteSeTrack(id),
        toggleSeMute: (id) => this.toggleSeMute(id),
        renameSeTrack: (id, name) => this.renameSeTrack(id, name),
        toggleSePlacement: (id, frames) => this.toggleSePlacement(id, frames),
        pushSeVolumeHistory: (id, from, to) => this.pushSeVolumeHistory(id, from, to),
        markDirty: () => {
          this.dirty = true;
        },
        fireSe: (se) => void this.audioPreview.fireSe(se),
        stopSe: () => this.audioPreview.stopSe(),
        setSeRefresh: (f) => {
          this.seSectionRefresh = f;
        },
        log: (l) => this.cb.appendLog?.(l),
      });
    } finally {
      this.seSectionRefresh = null;
      this.mbAudioOpen = false;
    }
  }

  /** 左上の名前（画面の側が入れる） */
  mbTitleText = "";
  private mbTitle(): string {
    return this.mbTitleText;
  }

  // ---------------- コマの並び（下の帯のコマの帯と、広げたタイムラインのフィルム） ----------------

  private mbFilmDisconnect(): void {
    for (const v of this.mbFilms) {
      v.obs?.disconnect();
      v.obs = null;
      v.visible.clear();
    }
  }

  /** ★V223 (F-6): 範囲の決まり（timeline.ts の RangeMode）へ渡すコアの口 */
  private mbRangeOps(): RangeOps {
    return {
      frameIndex: () => this.frameIndex,
      range: () => this.rangeSel,
      anchor: () => this.rangeAnchor,
      setAnchor: (i) => {
        this.rangeAnchor = i;
      },
      clearRange: () => {
        this.rangeSel = null;
      },
      clickFrame: (i, shift) => this.clickFrame(i, shift),
      gotoFrame: (i) => this.gotoFrame(i),
    };
  }

  /** コマの並びを組み直す（下の帯と、開いていれば島のフィルム）。
   *  ★V223 (F-4): サムネは見えているコマだけ描き、見えなくなったら canvas を手放す（PC の V192 と同じ考え）。
   *  ★V223 (F-1): コマは `touch-action: none`。コマの上で指を動かしたら、並びを画面の側で送る（bindScroll） */
  private mbRebuildFilm(): void {
    if (!this.mbEl.film) return;
    // コアが範囲を解いたあと（並べ替え・足す・消す・はりつけ・ゆらゆらと、その取り消し・やり直し）: ［範囲］がオンなら、いまのコマを新しい起点に
    this.mbRange.coreChanged(this.mbRangeOps());
    for (const v of this.mbFilms) this.mbBuildFilm(v);
    this.mbSyncPhChip();
    if (this.mbPh()) {
      this.mbPaintMap();
      this.mbSyncPhLayer();
    }
    this.mbScrollFilm();
    if (this.mbIsland) this.mbRenderIslandHead();
  }

  private mbBuildFilm(v: { el: HTMLElement; big: boolean; obs: IntersectionObserver | null; visible: Set<number> }): void {
    const film = v.el;
    v.obs?.disconnect();
    v.obs = null;
    v.visible.clear();
    this.mbTap?.stopInertia(this.mbBoxOf(film, "x"));
    film.replaceChildren();
    // 島が閉じている間は、島のフィルムを組まない（canvas を持たない）
    if (v.big && !this.mbIsland) return;
    v.obs = new IntersectionObserver((ents) => {
      for (const en of ents) {
        const fr = en.target as HTMLElement;
        const i = Number(fr.dataset.idx);
        if (en.isIntersecting) {
          v.visible.add(i);
          if (!fr.querySelector("canvas")) {
            const cv = document.createElement("canvas");
            cv.width = v.big ? 124 : 92;
            cv.height = v.big ? 96 : 72;
            fr.prepend(cv);
          }
          this.paintFilmThumb(i);
        } else {
          v.visible.delete(i);
          // 見えなくなったら canvas を手放す。★V241k (D-M3-35): 眠っているコマも、戻ってきたときに起こして描き直せるので手放す
          const cv = fr.querySelector("canvas");
          if (cv) {
            cv.width = cv.height = 0;
            cv.remove();
          }
        }
      }
    }, { root: film, rootMargin: "0px 120px" });
    const n = this.project.frames.length;
    const box = this.mbBoxOf(film, "x");
    for (let i = 0; i < n; i++) {
      const fr = h("div", `mb-fr${v.big ? " mb-fr-big" : ""}${i === this.frameIndex ? " mb-on" : ""}${inRange(this.rangeSel, i) ? " mb-range" : ""}`);
      fr.dataset.idx = String(i);
      fr.append(txt("mb-fr-num mb-num", String(i + 1)));
      this.mbFrameMark(fr, i);
      bindAct(fr, () => {
        if (this.mbFrameDrag) return;
        // ［範囲］がオンなら起点からそのコマまで・オフならふつうに移る（範囲は解ける）
        this.mbRange.tapFrame(this.mbRangeOps(), i);
        this.updateFilmSelection(); // コアがコマを移さなかったとき（変形の途中）も、青の縁を今の範囲に合わせる
      });
      fr.ariaLabel = t("ed.view.badge.label", { frame: i + 1, total: n });
      fr.setAttribute("role", "button");
      bindHold(fr, {
        hold: () => this.mbOpenFrameBar(i, film),
        drag: (x) => this.mbFrameDragMove(film, i, x),
        drop: (_x, _y, cancelled) => this.mbFrameDrop(cancelled),
      });
      bindScroll(fr, box, "x");
      film.append(fr);
      v.obs.observe(fr);
    }
    // 島のフィルムの最後: 点線の［＋］（PC の「最後にコマをついか」）
    if (v.big) film.append(btn("mb-fr-add", t("ed.tl.addLast.title"), () => void this.addFrame(false, true), icon("add", 22)));
  }

  /** ★V223 (F-4): コマの色の目印（そのコマに付けたレイヤーカラーの最初の色の小さな帯・PC の filmColorMark と同じ決まり。色は作品の値） */
  private mbFrameMark(fr: HTMLElement, i: number): void {
    fr.querySelector(".mb-fr-mark")?.remove();
    const fcs = this.project.frames[i]?.layerColors;
    const first = fcs ? Object.values(fcs)[0] : undefined;
    if (!first) return;
    const bar = h("i", "mb-fr-mark");
    bar.style.setProperty("--sw", first);
    fr.append(bar);
  }

  /** いまのコマが見える所まで送る（下の帯と、開いていれば島のフィルム） */
  private mbScrollFilm(): void {
    for (const v of this.mbFilms) {
      if (v.big && !this.mbIsland) continue;
      const cur = v.el.querySelector(`.mb-fr[data-idx="${this.frameIndex}"]`) as HTMLElement | null;
      if (!cur) continue;
      // 並びの中だけを送る（scrollIntoView は外の入れ物まで送ることがある）
      const a = cur.offsetLeft - v.el.offsetLeft;
      const pad = 6;
      const to = a - pad < v.el.scrollLeft ? a - pad : a + cur.offsetWidth + pad > v.el.scrollLeft + v.el.clientWidth ? a + cur.offsetWidth + pad - v.el.clientWidth : null;
      if (to === null) continue;
      this.mbTap?.stopInertia(this.mbBoxOf(v.el, "x")); // はじいた直後でも、惰性に書き戻させない
      v.el.scrollLeft = to;
    }
  }

  /** コマを長押しして離す → 小さな帯（複製・コピー・はりつけ・複写・さくじょ）。押したコマの上に出す
   *  ★V223 (F-4): 押したコマが選んでいる範囲の中なら、範囲を残したままそのコマへ移る（外なら今のまま）。［範囲］がオンでも範囲を広げない */
  private mbOpenFrameBar(i: number, film: HTMLElement = this.mbEl.film): void {
    // ★V226（独立レビューの指摘・高）: 再生中にいまのコマを長押しすると、コマを移さないので再生が続き、帯の［さくじょ］が進んだコマに当たっていた。
    //  帯を出す前に再生を止める（帯の操作は、押したコマ〔か、それを含む範囲〕に当たる）
    if (this.playing) this.stopPlayback();
    this.mbCloseOverlays();
    this.mbRange.holdFrame(this.mbRangeOps(), i);
    this.mbFrameBar = i;
    const el = this.mbEl.frameBar;
    el.replaceChildren();
    const it = (label: string, cmd: string, warn = false) =>
      btn(`mb-fb${warn ? " mb-warn" : ""}`, label, () => {
        this.mbCloseOverlays();
        this.runCoreCommand(cmd);
      }, txt("", label));
    el.append(
      it(t("ed.tl.dupFrame.btn"), "frame.duplicate"),
      it(t("ed.tl.copyFrames.btn"), "frame.copyPage"),
      it(t("ed.tl.pasteFrames.btn"), "frame.pastePage"),
      it(t("ed.tool.copyprev.label"), "edit.copyPrev"),
      it(t("ed.tl.delFrame.btn"), "frame.delete", true)
    );
    el.hidden = false;
    const fr = film.querySelector(`.mb-fr[data-idx="${i}"]`) as HTMLElement | null;
    const r = fr?.getBoundingClientRect();
    const { w, h: hh } = this.mbScreen();
    if (r) el.style.left = `${Math.max(8, Math.min(w - el.offsetWidth - 8, r.left + r.width / 2 - el.offsetWidth / 2))}px`;
    // 島のコマなら、そのコマの上。下の帯のコマで島が開いていれば、島の上
    const it0 = this.mbIslandTop();
    const ng = this.mbNarrowGeo(); // ★V241d: 狭のコマの帯は下のまとまりのコマの段。帯はその上 8（絵の場所の下の端）
    const lg = this.mbLowGeo(); // ★V241d: 低のコマの帯は上のツールバーの中。帯はその下 8
    el.style.top = "";
    if (lg && film !== this.mbEl.tlFilm) {
      el.style.top = `${lg.top.h + 8}px`;
      el.style.bottom = "auto";
    } else el.style.bottom = film === this.mbEl.tlFilm && r ? `${hh - r.top + 8}px` : it0 !== null ? `${hh - it0 + 8}px` : ng ? `${hh - ng.bottom.y + 8}px` : "";
    this.mbAnimate(el, "mb-anim-pop");
  }

  /** 長押しから運ぶ（並べ替え・取り消しの列には「コマ並べ替え」で 1 つ＝コアの reorderFrame） */
  private mbFrameDragMove(film: HTMLElement, from: number, x: number): void {
    if (this.mbFrameBar !== null) {
      this.mbEl.frameBar.hidden = true;
      this.mbFrameBar = null;
    }
    const frs = [...film.querySelectorAll(".mb-fr")] as HTMLElement[];
    let to = from;
    for (const fr of frs) {
      const r = fr.getBoundingClientRect();
      if (x >= r.left && x < r.right) to = Number(fr.dataset.idx);
    }
    const fr0 = film.getBoundingClientRect();
    if (x < fr0.left + 24) film.scrollLeft -= 12;
    else if (x > fr0.right - 24) film.scrollLeft += 12;
    this.mbFrameDrag = { from, to };
    this.mbRoot?.querySelectorAll(".mb-fr.mb-drop").forEach((e) => e.classList.remove("mb-drop"));
    frs.forEach((f) => f.classList.toggle("mb-drop", Number(f.dataset.idx) === to && to !== from));
  }

  private mbFrameDrop(cancelled: boolean): void {
    const d = this.mbFrameDrag;
    this.mbFrameDrag = null;
    this.mbRoot?.querySelectorAll(".mb-fr.mb-drop").forEach((e) => e.classList.remove("mb-drop"));
    if (!d || cancelled || d.from === d.to) return;
    void this.reorderFrame(d.from, d.to);
  }

  // ---------------- ★V223 (F-4〜F-7): 広げたタイムライン ----------------

  /** 島の上端（画面の上からの y）。閉じていれば null */
  private mbIslandTop(): number | null {
    const el = this.mbEl.island;
    if (!this.mbIsland || !el || el.hidden) return null;
    const g = this.mbNarrowGeo();
    if (g) return this.mbScreen().h - safeInsets().bottom - 8 - el.offsetHeight; // ★V241d: 狭の島はシートの場所（下の安全域の上 8）
    const lg = this.mbLowGeo();
    if (lg) return lg.bottom.y - 8 - el.offsetHeight; // ★V241d: 低の島は下のツールバーの上 8
    return this.mbScreen().h - ISLAND.bottom - el.offsetHeight;
  }

  /** 下の帯の ⌃⌄ */
  private mbToggleIsland(): void {
    const st = this.mbIslandState();
    if (this.mbIsland) {
      // 閉じる: 縦は覚えていたパネルを開く（決まりは timeline.ts の closeIsland）
      const next = closeIsland(this.mbShape, st);
      this.mbIslandMemo = null;
      this.mbSetIsland(false);
      if (next.panel && next.panel !== this.mbPanel) this.mbShowPanel(next.panel);
      return;
    }
    // 開く: 縦は開いていたパネルを閉じて覚える（決まりは timeline.ts の openIsland）
    const next = openIsland(this.mbShape, st);
    if (this.mbPanel && !next.panel) this.mbClosePanel();
    this.mbIslandMemo = next.islandMemo;
    this.mbSetIsland(true);
  }

  /** 島を出す・しまう（覚えたパネルは呼ぶ側が扱う）。しまうと［範囲］はオフになるが、選んだ範囲は残る（F-6） */
  private mbSetIsland(on: boolean): void {
    const E = this.mbEl;
    if (!E.island) return;
    const was = this.mbIsland;
    // コマを長押しの帯は、島の出し入れで置き場が変わるので閉じる
    if (this.mbFrameBar !== null) {
      this.mbFrameBar = null;
      E.frameBar.hidden = true;
    }
    this.mbIsland = on;
    E.island.hidden = !on;
    this.mbRoot?.classList.toggle("mb-island-open", on);
    if (!on) {
      if (was) this.mbRange.islandClosed();
      this.mbBuildFilm(this.mbFilms[1]); // canvas を手放す
    } else {
      this.mbRenderIslandHead();
      this.mbPlaceIsland();
      this.mbBuildFilm(this.mbFilms[1]);
      this.mbPlaceIsland();
      this.mbScrollFilm();
      if (!was) this.mbAnimate(E.island, "mb-anim-slide");
    }
    this.mbSyncIsland();
    this.mbPlaceIsland();
    this.mbPositionPop();
    if (E.zoomBadge?.classList.contains("mb-show")) this.mbShowZoomBadge(false);
  }

  /** 下の帯の ⌃ の札（開いている間は黄で ⌄・読み上げは PC の「タイムラインを畳む」） */
  private mbSyncIsland(): void {
    const b = this.mbEl.expand;
    if (!b) return;
    b.replaceChildren(icon(this.mbIsland ? "chev-down" : "chev-up", 22));
    b.ariaLabel = this.mbIsland ? t("ed.panel.foldTl.title") : mt("mb.timeline.expand.title");
    b.classList.toggle("mb-on", this.mbIsland);
    b.setAttribute("aria-expanded", this.mbIsland ? "true" : "false");
  }

  /** 島と、島に合わせるもの（横のパネルの下端＝島の上 12）の位置 */
  private mbPlaceIsland(): void {
    const E = this.mbEl;
    if (!E.island || !E.panel) return;
    // ★V241d (REQ v0.6 §4-4・D-M3-18): 狭のシート（パネルと同じ要素）は、上端＝全体の絵の箱の下 12（広げたら上の段の下 8）・下端＝画面の下の端
    //  （中身は下の安全域の上まで）。下のまとまりに重なる。広げたタイムラインの島はシートの場所（左右 8・下の安全域の上 8・入りきらなければ中を送る）
    const g = this.mbNarrowGeo();
    // ★V241d (REQ v0.6 §5-2): 低のパネルは幅 240・利き手の側の端から 8・上下はツールバーから 8（隠している間に自動で開いたものは、上 8 から
    //  下の安全域の上 8 まで）。島は左右 26・下のツールバーの上 8
    const lg = this.mbLowGeo();
    const safe = safeInsets();
    if (this.mbKbSheet) return; // キーボードの間は mbKeyboardFit が置いている
    if (lg) {
      const { w, h: hh } = this.mbScreen();
      const r = this.mbToolsHidden ? lg.panelHidden : lg.panel;
      E.panel.style.left = `${r.x}px`;
      E.panel.style.width = `${r.w}px`;
      E.panel.style.top = `${r.y}px`;
      E.panel.style.bottom = `${hh - r.y - r.h}px`;
      E.panel.style.maxHeight = "none";
      E.panel.style.paddingBottom = "";
      E.panel.style.removeProperty("--mb-pad-b");
      E.island.style.left = `${LOW.side}px`;
      E.island.style.width = `${w - 2 * LOW.side}px`;
      E.island.style.bottom = `${hh - lg.bottom.y + 8}px`;
      E.island.style.maxHeight = `${Math.max(120, lg.area.h - 16)}px`;
      return;
    }
    E.island.style.bottom = g ? `${safe.bottom + 8}px` : "";
    E.island.style.maxHeight = g ? `${g.sheetFull.h - safe.bottom - 16}px` : "";
    if (g) {
      const r = this.mbSheetMode === "full" ? g.sheetFull : g.sheet;
      // 低（横）で書いた左端と幅を消す（消さないと、横を通ったあとの縦のシートが画面の外＝右へ出る）。島も同じ
      E.panel.style.left = E.panel.style.width = "";
      E.island.style.left = E.island.style.width = "";
      // ★V252a: レイヤーのパネルの半分は、一覧が 3 行見える高さを下限にする（mbSheetHalfY）
      if (!this.mbSheetPull) E.panel.style.top = `${this.mbSheetMode === "full" ? r.y : this.mbSheetHalfY(g)}px`;
      E.panel.style.bottom = "0px";
      E.panel.style.maxHeight = "none";
      E.panel.style.paddingBottom = `${safe.bottom + 12}px`;
      // ★V252a: レイヤーの操作の段は安全域の上の余白の分も下に残す（下に一覧がのぞかないように）
      E.panel.style.setProperty("--mb-pad-b", `${safe.bottom + 12}px`);
      return;
    }
    const top = this.mbIslandTop();
    const { h: hh } = this.mbScreen();
    if (this.mbShape === "wide" && top !== null) {
      // パネルは高さを縮めて中を送る
      E.panel.style.bottom = `${hh - top + ISLAND.clear}px`;
      E.panel.style.maxHeight = `${Math.max(120, top - ISLAND.clear - 16)}px`;
    } else {
      E.panel.style.bottom = "";
      E.panel.style.maxHeight = "";
    }
  }

  /** 島の頭（F-5）。1 段目＝題と 7 つの札・2 段目＝［範囲］・先頭・末尾・ループ（左）と速さ（右端）。1 段目が入らなければ札の前で折り返す */
  private mbRenderIslandHead(): void {
    const head = this.mbEl.tlHead;
    if (!head) return;
    const tb = (label: string, act: () => void, cls = "", ...kids: (Node | string)[]) => btn(`mb-tl-btn ${cls}`, label, act, ...(kids.length ? kids : [txt("", label)]));
    const hasClip = MobileEditor.frameClip !== null;
    const paste = hasClip ? tb(t("ed.tl.pasteFrames.btn"), () => void this.pasteFrames()) : disabledBtn("mb-tl-btn", t("ed.tl.pasteFrames.btn"), txt("", t("ed.tl.pasteFrames.btn")));
    const row1 = h(
      "div",
      "mb-tl-row",
      txt("mb-tl-title", t("ed.tl.head.label")),
      tb(t("ed.tl.addFrame.btn"), () => void this.addFrame(false)),
      tb(t("ed.tl.addFrames.btn"), () => void this.mbAddFramesAsk()),
      tb(t("ed.tl.dupFrame.btn"), () => void this.addFrame(true)),
      tb(t("ed.tl.delFrame.btn"), () => void this.deleteFrame(), "mb-warn"),
      tb(t("ed.tl.copyFrames.btn"), () => void this.copySelectedFrames()),
      paste,
      tb(mt("mb.timeline.wobble.btn"), () => void this.mbWobbleAsk(), "", icon("wobble", 20), txt("", mt("mb.timeline.wobble.btn")))
    );
    // ★V241: 狭は下の帯に ⌃⌄ が無いので、島の頭の右に［閉じる］（題の右・読み上げは PC の「タイムラインを畳む」）
    if (this.mbShape === "narrow" || this.mbShape === "low") (row1.firstChild as HTMLElement).after(btn("mb-sq mb-close mb-tl-close", t("ed.panel.foldTl.title"), () => this.mbToggleIsland(), icon("chev-down", 20)));
    const range = tb(mt("mb.timeline.range.btn"), () => {
      this.mbRange.toggle(this.mbRangeOps());
      this.updateFilmSelection();
      this.syncPasteRangeLabel();
      this.mbRenderIslandHead();
    }, this.mbRange.on ? "mb-on" : "");
    range.setAttribute("aria-pressed", this.mbRange.on ? "true" : "false");
    const loop = tb(t("ed.tl.loop.title"), () => {
      this.toggleLoop();
      this.mbRenderIslandHead();
    }, `mb-tl-sq${this.project.loop ? " mb-on" : ""}`, icon("loop", 20));
    loop.setAttribute("aria-pressed", this.project.loop ? "true" : "false");
    const speed = document.createElement("select");
    speed.className = "mb-select mb-tl-speed mb-num";
    speed.ariaLabel = t("ed.tl.speed.label");
    FPS_TABLE.forEach((f, i) => {
      const o = document.createElement("option");
      o.value = String(i);
      o.textContent = t("ed.tl.speedOption.label", { n: i, fps: f });
      o.selected = i === this.project.speedIndex;
      speed.append(o);
    });
    speed.addEventListener("change", () => this.setSpeedIndex(Number(speed.value)));
    const row2 = h(
      "div",
      "mb-tl-row",
      range,
      tb(t("ed.tl.first.title"), () => this.gotoFrame(0), "mb-tl-sq", icon("skip-first", 20)),
      tb(t("ed.tl.last.title"), () => this.gotoFrame(this.project.frames.length - 1), "mb-tl-sq", icon("skip-last", 20)),
      loop,
      h("label", "mb-tl-speedbox", txt("mb-tl-speedlabel", t("ed.tl.speed.label")), speed)
    );
    head.replaceChildren(row1, row2);
  }

  /** ［＋ まとめて］: 先に変形の途中を止める（PC と同じ xformGuard）→ 小窓 → コアの addFrames */
  private async mbAddFramesAsk(): Promise<void> {
    if (this.xformGuard()) return;
    // ★V232 (A-151 の 2): 小窓の前に再生を止める（PC の onAddFramesClick と同じ。起点は止めたときのコマ）
    if (this.playing) this.stopPlayback();
    const r = await askAddFrames();
    if (!r || !this.mounted) return;
    await this.addFrames(r.count, r.duplicate);
  }

  /** ［ゆらゆら］: 先に変形の途中を止める → 小窓（見本つき）→ コアの applyWobble */
  private async mbWobbleAsk(): Promise<void> {
    if (this.xformGuard()) return;
    if (!this.project.frames[this.frameIndex]) return;
    // ★V232 (A-151 の 2): 小窓の前に再生を止める（PC の onWobbleClick と同じ。見本と起点は止めたときのコマ）
    if (this.playing) this.stopPlayback();
    const opt = await askWobble({
      project: this.project,
      frameIndex: this.frameIndex,
      mask: this.selMask ?? null,
      targets: this.wobbleTargets(),
      seed: (kind, strength) => this.wobbleSeed(kind, strength),
    });
    if (!opt || !this.mounted) return;
    await this.applyWobble(opt);
  }

  /** めくる（傾きだけ・絵に filter を掛けない・再生中と視差効果を減らすでは出さない・描いている間は出さない） */
  private mbFlipPage(): void {
    if (!this.mbFlipOn) return; // ★V225: 設定「コマを変えるときの動き」
    if (this.playing || this.mbDrawing || this.mbReducedMotion()) return;
    const el = this.mbEl.pic;
    if (!el) return;
    el.classList.remove("mb-anim-page");
    void el.offsetWidth;
    el.classList.add("mb-anim-page");
    mbDropWhenDone(el, "mb-anim-page");
  }

  private mbShowUndoBadge(kind: "undo" | "redo"): void {
    const el = this.mbEl.undoBadge;
    if (!el) return;
    el.replaceChildren(icon(kind === "undo" ? "undo" : "redo", 18), txt("", kind === "undo" ? t("keys.cmd.editUndo.label") : t("keys.cmd.editRedo.label")));
    el.classList.add("mb-show");
    if (this.mbUndoBadgeTimer) clearTimeout(this.mbUndoBadgeTimer);
    this.mbUndoBadgeTimer = setTimeout(() => el.classList.remove("mb-show"), 1000);
  }

  // =====================================================================================
  // ★フック（コアの頭の一覧 51・全部を上書きする。何もしないものも「何もしない」と書く）
  // =====================================================================================

  /** 絵を描き直す（中身はコアの renderWork＝眠ったコマを起こす・1px の仮・オニオン）。1px の仮が打たれている間に見せる */
  protected override renderCanvas(): void {
    if (!this.mbArt) return;
    this.mbStats.repaints++;
    this.renderWork((composite) => {
      if (this.mbArt) presentToCanvas(composite, this.mbArt);
      this.mbArt?.classList.toggle("mb-paper-clear", this.project.frames[this.frameIndex]?.paper === 0);
      // ★V241k (D-M3-35・A-172): 窓（いまのコマと前後）が起きて描けた → 眠っていて白のままにした小さな絵を描き直す
      if (this.mbNowBlank) this.mbRepaintNow();
    });
  }
  /** ★V241k (D-M3-35): いまのコマを描く小さな絵（地図・レイヤーの札・レイヤーの行・iPad の見本）のどれかを、いまのコマが眠っていて白のままにしたか */
  private mbNowBlank = false;
  /** ★V241k: いまのコマが眠っているか（小さな絵を描けない）。眠っていれば白のままにした印を立てる */
  private mbNowAsleep(): boolean {
    const f = this.project.frames[this.frameIndex];
    const asleep = !f || (this.sleepOn && frameHasAsleep(f));
    if (asleep) this.mbNowBlank = true;
    return asleep;
  }
  /** ★V241k (D-M3-35): 窓を起こし終えたあと（コアが renderCanvas をもう一度呼んだとき）に、白のままにした小さな絵を描き直す */
  private mbRepaintNow(): void {
    this.mbNowBlank = false;
    if (this.mbPh()) {
      this.mbPaintMap();
      this.mbSyncPhLayer();
    }
    for (const cv of this.mbRoot?.querySelectorAll<HTMLCanvasElement>("canvas.mb-lthumb[data-lid]") ?? []) this.mbPaintLayerThumb(cv, cv.dataset.lid ?? "");
    const mini = this.mbRoot?.querySelector<HTMLCanvasElement>("canvas.mb-mini");
    if (mini && !this.mbNowAsleep()) presentToCanvas(compositeFrame(this.project, this.frameIndex), mini);
    // 見えている帯の絵のうち、窓の中のもの（いまコアが起こしたコマ）も描き直す
    for (const v of this.mbFilms) for (const i of v.visible) if (this.inSleepWindow(i)) this.paintFilmThumb(i);
  }
  protected override paintFilmThumb(i: number): void {
    // ★V241d (§3-5): いまのコマの絵が変わった（線を描き終えた・取り消し／やり直し・コマが替わった）→ 地図の絵とレイヤーの札の絵も描き直す
    if (i === this.frameIndex && this.mbPh()) {
      this.mbPaintMap();
      this.mbSyncPhLayer();
    }
    const targets: HTMLCanvasElement[] = [];
    for (const v of this.mbFilms) {
      if (!v.visible.has(i)) continue;
      const cv = v.el.querySelector(`.mb-fr[data-idx="${i}"] canvas`) as HTMLCanvasElement | null;
      if (cv) targets.push(cv);
    }
    if (!targets.length) return;
    const f = this.project.frames[i];
    // ★V241k (D-M3-35・A-172): 眠っているコマは、読みで起こして描き、窓の外ならすぐ眠らせ直す（PC の paintFilmThumbAwake と同じ形）。
    //  起こすのは 1 コマずつ順に（mbPumpThumbs）。それまでは空にしておく
    if (!f || (this.sleepOn && frameHasAsleep(f))) {
      // ★V223: 描かないときも、作ったばかりの canvas を空にしておく（シミュレーターの WebKit で、手放した別のコマの絵が
      //  赤と青が入れ替わった色で残って見えた＝描いていない canvas に前の中身が出た）
      for (const fr of targets) fr.getContext("2d")?.clearRect(0, 0, fr.width, fr.height);
      if (f) this.mbQueueThumbWake(i);
      return;
    }
    const comp = compositeFrame(this.project, i);
    const rgba = new Uint8ClampedArray(comp.buffer, comp.byteOffset, W * H * 4);
    for (const fr of targets) {
      const ctx = fr.getContext("2d");
      if (ctx) this.mbThumbTo(fr, ctx, rgba);
    }
  }
  /** ★V241k (D-M3-35): 眠っているコマの帯の絵を描くために起こす順番（コマの番号）と、起こしている途中か */
  private mbWakeQ: number[] = [];
  private mbWaking = false;
  private mbWakeLater: number | null = null;
  private mbQueueThumbWake(i: number): void {
    if (!this.mbWakeQ.includes(i)) this.mbWakeQ.push(i);
    void this.mbPumpThumbs();
  }
  /** 見えている帯の絵か（島の帯も） */
  private mbThumbVisible(i: number): boolean {
    return this.mbFilms.some((v) => v.visible.has(i));
  }
  /** ★V241k (D-M3-35): 眠っているコマを 1 コマずつ読みで起こして帯の絵を描き、窓の外なら（片づけを止めていなければ）すぐ眠らせ直す。
   *  再生中・描いている間・コマを運んでいる間は後回し（終わってから描く）。待つ間に見えなくなったものは飛ばす */
  private async mbPumpThumbs(): Promise<void> {
    if (this.mbWaking) return;
    this.mbWaking = true;
    try {
      while (this.mounted && this.mbWakeQ.length) {
        if (this.playing || this.mbDrawing || this.mbFrameDrag) {
          if (this.mbWakeLater == null)
            this.mbWakeLater = window.setTimeout(() => {
              this.mbWakeLater = null;
              void this.mbPumpThumbs();
            }, 300);
          return;
        }
        const i = this.mbWakeQ.shift()!;
        const f = this.project.frames[i];
        if (!f || !this.mbThumbVisible(i)) continue;
        if (!(this.sleepOn && frameHasAsleep(f))) {
          this.paintFilmThumb(i);
          continue;
        }
        await wakeFrame(this.project, f, "read");
        if (!this.mounted || this.project.frames[i] !== f) continue; // 間にコマが動いた
        if (this.mbThumbVisible(i) && !frameHasAsleep(f)) this.paintFilmThumb(i);
        // ★V216b と同じ: 片づけを止めている間は眠らせ直さない
        if (!this.inSleepWindow(i) && !this.sweepHeld()) await sleepFrame(this.project, f, this.sharedLayerIds(), true);
      }
    } finally {
      this.mbWaking = false;
    }
  }
  protected override rebuildFilm(): void {
    if (this.mbPanel === "more") this.mbRenderPanel(); // ★V241: コマの数が変わったら、狭のその他のシートの頭も直す
    this.mbRebuildFilm();
  }
  /** ★V232 (A-146): 他のコマの見た目も変わった（レイヤーの表示・不透明度・並べ替えほか）→ 見えているコマの絵を全部描き直す（PC と同じコアの口）。
   *  見えていないコマは見えたときに今の状態で描かれる。眠っているコマは今までどおり起こさない（白のまま・起きたときに描く） */
  protected override repaintFilmLayers(): void {
    const seen = new Set<number>();
    for (const v of this.mbFilms) for (const i of v.visible) seen.add(i);
    for (const i of seen) this.paintFilmThumb(i);
  }
  protected override rebuildLayers(): void {
    super.rebuildLayers(); // V214: 組み直す前に選択の手入れ（コアの既定）
    this.mbSyncPhLayer(); // ★V241d: スマホのレイヤーの札（名前・「3/4」・小さな絵）
    if (this.mbPanel === "layer") this.mbRenderPanel();
  }
  protected override rebuildPalette(): void {
    this.mbEl.colorDot?.style.setProperty("--sw", this.colorHex || "transparent");
    this.mbEl.colorDot?.classList.toggle("mb-clear", !this.colorHex);
    // ★V241d: スマホの色の丸・2 段目のよく使う色の並び・開いている色の小窓
    this.mbSyncPhTools();
    if (!this.mbColorDragging) {
      this.mbSyncPhFavs();
      if (this.mbPop === "color") this.mbRenderPop();
    }
    // ★V223 (F-8): 色の四角・色相を動かしている間は組み直さない（触っている canvas を捨てない）。色の値といまの色の見本だけを直す
    if (this.mbColorDragging) {
      const E = this.mbEl;
      if (E.cpHex?.isConnected) (E.cpHex as HTMLInputElement).value = this.colorHex ? hexLabel(this.colorHex) : "";
      if (E.cpDot?.isConnected) {
        E.cpDot.style.setProperty("--sw", this.colorHex || "transparent");
        E.cpDot.classList.toggle("mb-clear", !this.colorHex);
      }
      return;
    }
    if (this.mbPanel === "color") this.mbRenderPanel();
  }
  protected override rebuildFavPalette(): void {
    if (!this.mbColorDragging) {
      this.mbSyncPhFavs();
      if (this.mbPop === "color") this.mbRenderPop();
    }
    if (this.mbPanel === "color" && !this.mbColorDragging) this.mbRenderPanel();
  }
  /** ★V241: 狭のツールのシートに、そのツールの帯の中身が出ているか */
  private mbSheetStrip(id: Tool): boolean {
    return this.mbPh() && this.mbPanel === "toolset" && this.tool === id;
  }
  protected override rebuildTexPicker(): void {
    if (this.mbPanel === "toolset") this.mbRenderPanel();
  }
  protected override buildToolOptions(): void {
    this.mbRerender();
    // ★V245y: 画像の配置と貼り付けは、変形を始めても updateXformBadge() を呼ばない＝絵の上の［確定］［やめる］が、向きを変えるまで出なかった
    if (this.xformActive) this.mbPlaceDecide();
  }
  protected override updateToolButtons(): void {
    this.mbRoot?.querySelectorAll(".mb-left .mb-tool, .mb-toolrow .mb-tool[data-tool]").forEach((b) => b.classList.toggle("mb-on", (b as HTMLElement).dataset.tool === this.tool));
    if (isGroupTool(this.tool)) this.mbGroupLast = this.tool;
    this.mbSyncGroup();
    this.mbSyncPhTools();
    this.refreshSizePicker();
    this.rebuildPalette();
  }
  protected override afterFormatChange(): void {
    this.mbRerender();
  }
  protected override toolChanging(_t: Tool): void {
    // 何もしない（PC は形式のストリップと太さの表示。モバイルは toolChanged でまとめて見せる）
  }
  protected override toolChanged(): void {
    // ★V225 (P): 前に持っていたツールを覚える（ペンのダブルタップの「前のツールへ」「消しゴムへ切り替え」）
    if (this.mbToolNow !== null && this.mbToolNow !== this.tool) {
      this.mbPrevTool = this.mbToolNow;
      if (this.tool === "eraser") this.mbBeforeEraser = this.mbToolNow;
    }
    this.mbToolNow = this.tool;
    this.updateToolButtons();
    const on = (this.mbPh() ? this.mbEl.phTools?.querySelector(".mb-phtool.mb-on") : this.mbShape === "medium" ? this.mbEl.toolrow?.querySelector(".mb-tool.mb-on") : this.mbEl.left?.querySelector(".mb-tool.mb-on")) as HTMLElement | null;
    if (on) this.mbAnimate(on, "mb-anim-pop");
    if (this.mbPh() && this.mbPanel === "toolset") this.mbRenderPanel(); // 狭のツールのシートは、持ち替えたツールの設定に替える
    // 変形・歪みの四隅・文字は帯を開いて決める（決めるときは下のボタンで）
    if (this.tool === "transform" && this.xformActive) this.mbOpenStrip("transform");
  }
  protected override paintUiOverlay(): void {
    this.mbPaintUi();
  }
  protected override paintSelectionUi(): void {
    this.mbSyncAnts();
    this.mbPaintUi();
  }
  /** 不変条件 #8: 選択が変わる道はここを通る。最後に refreshSelectionLauncher() と paintSelectionUi() を呼ぶ（PC と同じ） */
  protected override redrawOverlay(): void {
    const ctx = this.mbOvCtx();
    if (ctx) {
      ctx.clearRect(0, 0, W, H);
      if (this.selMask && !this.xformActive && this.mbSelMaskShow) {
        const img = ctx.createImageData(W, H);
        // 選んだドットに半透明の単色（PC の SEL_MASK_RGBA と同じ役。作品の絵の上の下書き＝配色で変えない）
        for (let i = 0; i < W * H; i++) {
          if (!this.selMask[i]) continue;
          img.data[i * 4] = SEL_MASK[0];
          img.data[i * 4 + 1] = SEL_MASK[1];
          img.data[i * 4 + 2] = SEL_MASK[2];
          img.data[i * 4 + 3] = SEL_MASK[3];
        }
        ctx.putImageData(img, 0, 0);
      }
      if (this.xformActive && this.floatBuf) {
        const f = this.floatBuf;
        const tr = this.xform;
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        if (this.mbXformPeek) ctx.globalAlpha = 0.18;
        ctx.translate(f.ox + f.w / 2 + tr.tx, f.oy + f.h / 2 + tr.ty);
        ctx.rotate(tr.angle);
        ctx.scale(tr.sx * (tr.flipH ? -1 : 1), tr.sy * (tr.flipV ? -1 : 1));
        for (const L of this.xformLayers) ctx.drawImage(this.mbFloatCanvas(L.float), -L.float.w / 2, -L.float.h / 2);
        ctx.restore();
      }
      if (this.textDraft) this.mbDrawTextDraft(ctx);
    }
    // ★V223 (F-10): 縦の文字の帯は、浮かんでいる文字が動いたら置き場を決め直す（キーボードが出ている間は mbKeyboardFit のまま）
    if (this.mbShape === "medium" && this.mbStrip === "text" && !this.mbKeyboardUp()) this.mbPositionPop();
    this.refreshSelectionLauncher();
    this.paintSelectionUi();
  }
  protected override clearOverlay(): void {
    this.mbOvCtx()?.clearRect(0, 0, W, H);
  }
  protected override previewShape(a: { x: number; y: number }, b: { x: number; y: number }): void {
    const ctx = this.mbOvCtx();
    if (!ctx) return;
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = SKETCH.shape;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (this.shapeKind === "line") {
      ctx.moveTo(a.x + 0.5, a.y + 0.5);
      ctx.lineTo(b.x + 0.5, b.y + 0.5);
    } else if (this.shapeKind === "rect") ctx.rect(Math.min(a.x, b.x) + 0.5, Math.min(a.y, b.y) + 0.5, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    else ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  protected override previewSelectRect(a: { x: number; y: number }, b: { x: number; y: number }): void {
    const ctx = this.mbOvCtx();
    if (!ctx) return;
    ctx.clearRect(0, 0, W, H);
    ctx.setLineDash([2, 2]);
    ctx.strokeStyle = SKETCH.selRect;
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.min(a.x, b.x) + 0.5, Math.min(a.y, b.y) + 0.5, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    ctx.setLineDash([]);
    this.mbPaintUi();
  }
  protected override redrawSelMovePreview(): void {
    const ctx = this.mbOvCtx();
    if (!ctx) return;
    ctx.clearRect(0, 0, W, H);
    if (!this.floatBuf) return;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.mbFloatCanvas(this.floatBuf), this.floatBuf.ox + this.xform.tx, this.floatBuf.oy + this.xform.ty);
    this.mbPaintUi();
  }
  /** 範囲選択の帯（「選んだところを」のボタン）。帯が開いていれば組み直す */
  protected override refreshSelectionLauncher(): void {
    if (this.mbStrip === "select") this.mbRestrip();
  }
  protected override updateFilmSeMarks(): void {
    // 何もしない（効果音の印は音声を入れる M-4 まで出さない）
  }
  protected override updateFilmSelection(): void {
    const film = this.mbEl.film;
    if (!film) return;
    const before = Number(film.dataset.cur ?? "-1");
    // ★V223 (F-6): いまのコマは黄・範囲のコマは青の縁（両方のフィルム）
    for (const v of this.mbFilms)
      v.el.querySelectorAll(".mb-fr").forEach((e) => {
        const i = Number((e as HTMLElement).dataset.idx);
        e.classList.toggle("mb-on", i === this.frameIndex);
        e.classList.toggle("mb-range", inRange(this.rangeSel, i));
      });
    if (this.mbEl.count) this.mbEl.count.textContent = `${this.frameIndex + 1} / ${this.project.frames.length}`;
    film.dataset.cur = String(this.frameIndex);
    this.syncPasteRangeLabel(); // 範囲が変わったら、レイヤーのメニューの貼り付けの札も（PC と同じ）
    if (before !== this.frameIndex) {
      // ★V241d（独立レビューの指摘・高 2・§3-5）: コマが替わったら、スマホの「コマ 6 / 12」の札・地図の絵・レイヤーの札の絵も今のコマに
      //  （コマを移す・再生で進むときは、コアは絵と選択だけを直す＝コマの小さな絵の口は呼ばれない）
      this.mbSyncPhChip();
      if (this.mbPh()) {
        this.mbPaintMap();
        this.mbSyncPhLayer();
      }
      this.mbScrollFilm();
      if (before >= 0) this.mbFlipPage();
      if (this.mbPanel === "layer" || this.mbPanel === "more") this.mbRenderPanel(); // ★V241: 狭のその他のシートの「何コマ目」も直す
    }
  }
  protected override updateFilmColorMark(i: number): void {
    // ★V223 (F-4): 1 コマだけ、色の目印を今の色に直す（両方のフィルム）
    for (const v of this.mbFilms) {
      const fr = v.el.querySelector(`.mb-fr[data-idx="${i}"]`) as HTMLElement | null;
      if (fr) this.mbFrameMark(fr, i);
    }
  }
  protected override updateAudioToolButton(): void {
    // 何もしない（音声は M-4）
  }
  protected override updateXformBadge(): void {
    this.undoRedoShown();
    if (this.xformActive || this.cornerActive) {
      if (this.tool === "transform" && this.mbStrip !== "transform") this.mbOpenStrip("transform");
    } else if (this.mbStrip === "transform") this.mbCloseOverlays();
    if (this.mbStrip === "warp") this.mbRestrip();
    else if (this.mbSheetStrip("warp")) this.mbRenderPanel();
    this.mbPlaceDecide(); // ★V241k (D-M3-43)
  }
  /** ★V241k (D-M3-43): 絵の上の［確定］［やめる］。パネルの［確定］［やめる］と同じ手続き（変形＝commitTransform・cancelTransformAndReturn／四隅＝commitCornerWarp・cancelCornerWarp） */
  private mbDecide(commit: boolean): void {
    if (this.cornerActive) {
      if (commit) void this.commitCornerWarp();
      else this.cancelCornerWarp();
      return;
    }
    if (!this.xformActive) return;
    if (commit) void this.commitTransform().then(() => this.mbCloseOverlays());
    else {
      this.cancelTransformAndReturn();
      this.mbCloseOverlays();
    }
  }
  /** ★V241k (D-M3-43): ［確定］［やめる］の置き場。スマホ（狭・低）だけ。絵の場所の下の端の真ん中（［全体を見る］と地図と同じ下の線）。
   *  見えている［全体を見る］か地図に横で重なるなら、その上 8 へ上げる。開いているシート・パネル・島は避ける（mbHudPlace と同じ）。場所が無ければ出さない */
  private mbPlaceDecide(): void {
    const E = this.mbEl;
    const el = E.phDecide;
    if (!el) return;
    const area = this.mbArea();
    const on = !!area && this.mbPh() && !this.mbNarrow && (this.xformActive || this.cornerActive);
    if (!on || !area) {
      el.hidden = true;
      return;
    }
    const hud = this.mbHudPlace(area, this.mbLowGeo());
    el.hidden = !hud.room;
    if (el.hidden) return;
    const w = el.offsetWidth;
    const hh = el.offsetHeight;
    const x = area.x + area.w / 2 - w / 2;
    let bottom = hud.bottom;
    const over = (o: HTMLElement | undefined, ox: number, ow: number, oh: number): number => (o && !o.hidden && ox < x + w && ox + ow > x ? oh : 0);
    const lift = Math.max(over(E.phZoom, hud.zoomX, E.phZoom?.offsetWidth ?? 0, PH_ZOOM_H), over(E.phMap, hud.mapX, PHONE_MAP.w, PHONE_MAP.h));
    if (lift > 0) bottom -= lift + PH_HUD_GAP;
    el.style.left = `${x}px`;
    el.style.top = `${bottom - hh}px`;
    if (bottom - hh < area.y + 8) el.hidden = true;
  }
  protected override muteFloatingOverlays(on: boolean): void {
    // 変形の間は、パネルと太さを薄くする（ツールの帯は決めるボタンがあるので薄くしない）
    this.mbRoot?.classList.toggle("mb-muted", on);
  }
  protected override xformCursorReset(): void {
    // 何もしない（カーソルが無い）
  }
  protected override xformDragCursor(_cursor: string): void {
    // 何もしない（カーソルが無い）
  }
  protected override xformDragEnded(_pt: { x: number; y: number }): void {
    // 何もしない（カーソルが無い）
  }
  protected override updateLayerClipButtons(): void {
    if (this.mbPanel === "layer") this.mbRenderPanel();
  }
  protected override updatePasteButton(): void {
    if (this.mbStrip === "select") this.mbRestrip();
    else if (this.mbSheetStrip("select")) this.mbRenderPanel();
    // ★V223 (F-5): 島の［はりつけ］は、写したコマが無ければ押せない
    if (this.mbIsland) this.mbRenderIslandHead();
  }
  protected override syncPasteRangeLabel(): void {
    // ★V223 (F-6): レイヤーのメニューを出していれば、貼り付けの札の字を今の範囲で直す
    if (this.mbPanel !== "layer" || this.mbEl.panel.hidden) return;
    if (this.mbLayerMenuId) this.mbLayerMenu(this.mbLayerMenuId);
    else this.mbRenderPanel();
  }
  protected override revealLayerClip(): void {
    if (this.mbPanel === "layer") this.mbRenderPanel();
  }
  /** 文字の帯の入力欄にフォーカスする（キーボードが出ても隠れない＝L6） */
  protected override focusTextInput(): void {
    if (this.mbPh()) {
      // ★V241: 狭の文字の欄はツールのシートの中。シートが開いていて欄があれば、組み直さない（打っている欄を捨てない）
      if (this.mbPanel !== "toolset") this.mbOpenPanel("toolset");
      else if (!this.mbEl.textIn?.isConnected) this.mbRenderPanel();
    } else if (this.mbStrip !== "text") this.mbOpenStrip("text");
    const el = this.mbEl.textIn as HTMLTextAreaElement | undefined;
    if (!el) return;
    el.value = this.textDraft?.text ?? "";
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }
  protected override flushInputLogSoon(): void {
    // 何もしない（入力の診断ログは PC だけ）
  }
  protected override pointerDownChanged(_down: boolean): void {
    // 何もしない（描いている印は振り分け層の drawingChanged で受ける）
  }
  protected override pointerReleased(): void {
    // 何もしない（ポインタの捕捉を持たない。振り分け層がその接触の残りを捨てる）
  }
  protected override repaintCursor(): void {
    if (this.mbHover) this.mbPaintUi();
  }
  protected override refreshSizePicker(): void {
    const n = this.penSize;
    this.mbRoot?.querySelectorAll(".mb-size").forEach((b) => b.classList.toggle("mb-on", Number((b as HTMLElement).dataset.size) === n));
    this.mbSyncPhTools();
  }
  protected override undoRedoShown(): void {
    const on = this.xformActive || this.cornerActive;
    this.mbEl.undo?.setAttribute("aria-disabled", on ? "false" : this.history.canUndo ? "false" : "true");
    this.mbEl.redo?.setAttribute("aria-disabled", on ? "true" : this.history.canRedo ? "false" : "true");
    // 振り分け層の手のひらの取り消し・2 本指のタップの取り消しが、終わるのを待っている
    for (const r of this.mbUndoWaiters.splice(0)) r();
  }
  protected override showWaitBadge(on: boolean): void {
    this.mbRoot?.classList.toggle("mb-waiting", on);
  }
  protected override busyStarted(): void {
    // 重い処理の間は、描く口とボタンに接触を回さない（§5-7）
    this.mbBusy = true;
    this.mbRouter?.interrupt();
    this.mbRoot?.classList.add("mb-busy");
  }
  protected override busyClosing(): void {
    // 何もしない（進み具合の箱は heavyBox が閉じる）
  }
  protected override busyEnded(): void {
    this.mbBusy = false;
    this.mbRoot?.classList.remove("mb-busy");
  }
  protected override playStateShown(playing: boolean): void {
    // ★V231 (Q-2): 音のある作品を再生している間だけ、消音のスイッチに関係なく鳴らす（止めたら戻す）
    const a = this.project?.audio;
    const sound = playing && !!a && (!!a.bgm || a.se.length > 0);
    playbackSession(sound);
    // ★V245v (A-267): 音の用意の記録と、曲が読めない・音の時計が進まないときの手当て（音の用意より前に 1 回だけ付ける）
    if (playing && !this.mbAudioWatched) {
      this.mbAudioWatched = true;
      watchPlayback(this.audioPreview, {
        log: (l) => this.cb.appendLog?.(l),
        notice: (k) => showToast(mt(k === "bgm" ? "mb.audio.bgmFailed.msg" : "mb.audio.silent.msg")),
        alive: () => this.mounted && this.playing,
        retry: () => void this.startPlayback(),
      });
    }
    // ★V241k (A-212 の E-4): 島と操作パネルには作品の名前と「メモアニマ」（そこから止めると再生も止まる）・止めたら消す
    nowPlaying(sound ? this.mbTitle() : null, () => {
      if (this.playing) this.stopPlayback();
    });
    // ★V241k (A-212): 共有の AudioContext を作り直す前に、描く画面の再生を止める（1 回だけ登録）
    this.mbAudioReset ??= onAudioReset(() => {
      if (this.mounted && this.playing) this.stopPlayback();
    });
    const b = this.mbEl.play;
    if (!b) return;
    b.replaceChildren(icon(playing ? "pause" : "play", 22));
    b.ariaLabel = playing ? mt("mb.play.stop.title") : t("ed.tl.play.title");
  }
  protected override paintSizeMeter(proj: number, real: number, _t0: number): void {
    // その他のメニューの頭の大きさ（段と知らせはコア）
    this.mbSize = { proj, real };
    if (this.mbMore) this.mbRenderMore();
  }
  protected override savePrepShow(stage: "begin" | "moved" | "pass" | "end" | "save", prog: { n: number; total: number } | null): void {
    // 保存の札の「保存の準備…」と数字
    this.mbSavePrep = stage === "end" || stage === "save" || !prog ? null : `${prog.n}/${prog.total}`;
    this.mbSyncSaveBtn();
  }
  protected override heavyYield(): Promise<void> {
    // 1 拍譲って描かせる（「◯◯しています」の箱を先に見せる）
    return new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  }
  protected override heavyBox<T>(_op: PerfOp, msg: string, fn: () => Promise<T>, delayMs: number): Promise<T> {
    // 「◯◯しています」の箱（UI §6-12 の形）。短く終わるものは出さない
    const layer = this.mbRoot;
    let box: HTMLElement | null = null;
    const timer = setTimeout(() => {
      if (!layer) return;
      box = h("div", "mb-scrim mb-ui", h("div", "mb-dialog mb-busybox", txt("mb-dialog-title", msg), h("div", "mb-progress", h("span", "mb-progress-bar"))));
      layer.append(box);
      release = holdBackground(box as unknown as InertNode); // ★V227 (X-1): 「◯◯しています」の間も後ろは inert
    }, delayMs);
    let release: () => void = () => undefined;
    return fn().finally(() => {
      clearTimeout(timer);
      box?.remove();
      release();
    });
  }
  /** 編集の印（dirty = true のたび）→ セッションと時計の noteEdit */
  protected override workEdited(): void {
    this.mbHost?.edited();
  }
  /** ★V221b (■3): コアが出すお知らせと確認の文。キーの表記が入る 10 キーだけモバイルの文に替え、ほかはコアの既定（PC の文） */
  protected override coreText(key: string, vars?: Record<string, unknown>): string {
    return mbCoreText(key, vars, (k, v) => super.coreText(k, v));
  }
  /** 変形の取っ手・回転の輪・四隅を掴む当たり（キャンバスのドット）。画面の上で一辺が 44pt（半径 22pt）以上になる値を、いまの倍率から返す
   *  （判定の順と決まりは変えない＝コアの xformHitTest のまま） */
  protected override xformHitSizes(): XformHitSizes {
    return mbHitSizesFor(this.mbView?.scale ?? 3);
  }

  // ---------------- 小さな見せ方 ----------------

  private mbDrawTextDraft(ctx: CanvasRenderingContext2D): void {
    const d = this.textDraft;
    if (!d) return;
    const mask = this.textDraftMask();
    const org = this.textDraftOrigin(d);
    ctx.save();
    ctx.strokeStyle = SKETCH.text;
    ctx.lineWidth = 1;
    if (!mask) {
      const hh = Math.max(2, Math.ceil(d.size * 1.35));
      ctx.beginPath();
      ctx.moveTo(d.x + 0.5, d.y);
      ctx.lineTo(d.x + 0.5, d.y + hh);
      ctx.stroke();
      ctx.restore();
      return;
    }
    const cv = document.createElement("canvas");
    cv.width = mask.w;
    cv.height = mask.h;
    const c2 = cv.getContext("2d")!;
    const img = c2.createImageData(mask.w, mask.h);
    const hex = this.colorHex || SKETCH.textClear;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    for (let i = 0; i < mask.w * mask.h; i++) {
      if (!mask.data[i]) continue;
      img.data[i * 4] = r;
      img.data[i * 4 + 1] = g;
      img.data[i * 4 + 2] = b;
      img.data[i * 4 + 3] = 255;
    }
    c2.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(cv, org.x, org.y);
    ctx.strokeRect(org.x - 0.5, org.y - 0.5, mask.w + 1, mask.h + 1);
    ctx.restore();
  }

  /** 保存の札（保存中は回る印と「保存中」・準備の数字） */
  mbSyncSaveBtn(): void {
    const b = this.mbEl.save;
    if (!b) return;
    const saving = this.mbHost?.saving() ?? false;
    b.classList.toggle("mb-saving", saving);
    const name = b.querySelector(".mb-save-name");
    if (name) name.textContent = saving ? (this.mbSavePrep ? `${mt("mb.save.saving.label")} ${this.mbSavePrep}` : mt("mb.save.saving.label")) : t("common.save.btn");
  }

  /** 速さの表示（その他のメニュー） */
  mbFps(): number {
    return FPS_TABLE[this.project.speedIndex] ?? 8;
  }
}

/** ★当たりの大きさ（v221 [H] が倍率ごとに 44pt を下回らないかを見る）。コアの値はキャンバスのドット: hit＝取っ手の半径・ring＝回転の輪の幅・
 *  corner＝四隅の半径。画面の上で一辺 44pt（半径 22pt）＝ドットでは 22 ÷ 倍率。PC の値（6・12・8）より小さくはしない */
export function mbHitSizesFor(scale: number): XformHitSizes {
  const r = HIT_PT / 2 / Math.max(0.01, scale);
  return { hit: Math.max(6, r), ring: Math.max(12, r * 2), corner: Math.max(8, r) };
}

/**
 * ★V241k (D-M3-36・A-203): めくるの動きの軸（枠の transform-origin の画面の縦の位置）から、見えている絵の真ん中までの縦の距離。
 *  editor.css の .mb-anim-page が、縮んだ量をこの距離で打ち消す。centerY＝見えている絵の真ん中・pivotY＝軸
 */
export function mbPageCy(centerY: number, pivotY: number): number {
  const d = centerY - pivotY;
  return Number.isFinite(d) ? Math.round(d * 1000) / 1000 : 0;
}

/** 回した絵の外接の箱の大きさ（絵の中身・view/phoneView.ts の boundSize と同じ） */
function boundSizeOf(v: View): { w: number; h: number } {
  const side = sideways(v.rotationDeg);
  return side ? { w: H * v.scale, h: W * v.scale } : { w: W * v.scale, h: H * v.scale };
}
