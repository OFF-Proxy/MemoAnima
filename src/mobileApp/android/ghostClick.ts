// V242 (B-4 で見つけた): Android の WebView だけの、指を離したあとの「抜ける押し」を止める（app.ts が Android のときだけ動的 import する）。
//
// ★起きていたこと: 画面のボタンは指を離したときに動く（ui/tap.ts）。押したボタンが、同じ場所に別の部品を出すと（スマホ縦の「その他」の
//  ［タイムライン］→ 広げたタイムラインの島）、Android の WebView は、そのあとに出す互換のマウスの出来事（mousedown・mouseup・click）を
//  「いまその場所にある部品」へ届ける。そこが OS の選ぶ部品（select＝速さ）だと、押していないのに選ぶ小窓が開く
//  （エミュレーターで確かめた。戻るボタンの 1 回目がその小窓を閉じるのに使われ、島が閉じなかった）。iOS は押した部品へ届けるので起きない。
// ★直し: タッチで触れてから短い間（GHOST_MS）、同じ場所へ来た互換のマウスの出来事が、**触れたときの部品でない** OS の部品
//  （select・input・textarea）へ向いていたら止める。触れた部品そのもの（選ぶ部品を自分で押した）は止めない。画面のボタン（data-act）は
//  ui/tap.ts がポインタから来た click を元から受けないので、ここでは見ない。
// ★決まりは画面を持たない ghostBlocks（scripts/v242_smoke.ts [H] が動かす）。下の install は出来事をつなぐだけ。

/** 触れてから、抜ける押しを止める時間（互換のマウスの出来事は指を離してすぐ届く。長押しのあとでも、離してからを数える） */
export const GHOST_MS = 700;
/** 同じ場所とみなす距離（CSS の px） */
export const GHOST_SLOP = 24;
/** ★V242c: 離した知らせ（touchend）が来なかった接触で、欄のフォーカスを守るのをやめるまでの時間（触れた時刻から数える） */
export const GHOST_HOLD_MS = 3000;

export interface GhostTouch {
  /** 指を離した時刻（まだ離していなければ null）と、離した場所 */
  upAt: number | null;
  x: number;
  y: number;
  /** ★V242c: 触れた時刻（離した知らせが来ないまま残ったときに、ghostKeepsFocus を打ち切るため） */
  downAt?: number;
}

/**
 * 互換のマウスの出来事を止めるか。
 *  touch＝直前のタッチ（無ければ null）・now＝今の時刻・x, y＝出来事の場所・nativeControl＝的が OS の部品（select・input・textarea）か・
 *  sameAsTouched＝的が、触れたときの部品（か、その中・その外側）か
 */
export function ghostBlocks(touch: GhostTouch | null, now: number, x: number, y: number, nativeControl: boolean, sameAsTouched: boolean): boolean {
  if (!touch || touch.upAt === null) return false;
  if (!nativeControl || sameAsTouched) return false;
  if (now - touch.upAt > GHOST_MS || now < touch.upAt) return false;
  return Math.abs(x - touch.x) <= GHOST_SLOP && Math.abs(y - touch.y) <= GHOST_SLOP;
}

/**
 * ★V242c (部E・部D で見つけた): 指を離したあとの互換の mousedown が、**その接触の間にフォーカスが入った欄**からフォーカスを奪うのを止めるか。
 *  ライブラリの検索（虫めがね → 欄にフォーカス）で、押したボタンが同じ場所で欄の段に替わり、Android が届けた mousedown が欄の外
 *  （アプリの地）へ向いて欄が blur し、「空のまま外れたら閉じる」決まりで検索がすぐ閉じていた（エミュレーター・iOS は起きない）。
 *  touch・now・x・y は ghostBlocks と同じ・mousedown＝出来事が mousedown か・focusedSinceTouch＝今フォーカスのある欄（input・textarea・
 *  select）に、触れてからフォーカスが入ったか・targetInsideFocused＝的がその欄（か、その中）か
 */
export function ghostKeepsFocus(touch: GhostTouch | null, now: number, x: number, y: number, mousedown: boolean, focusedSinceTouch: boolean, targetInsideFocused: boolean): boolean {
  if (!mousedown || !focusedSinceTouch || targetInsideFocused) return false;
  if (!touch) return false;
  // ★互換の mousedown は、指を離した知らせ（touchend）より先に、触れたときの時刻で届くことがある（エミュレーターで見た）。
  //  離す前（upAt が null）と、離してから GHOST_MS の間を数える。出来事の時刻が離した時刻より前でもよい
  if (touch.upAt !== null && now - touch.upAt > GHOST_MS) return false;
  // 触れた部品が外されて touchend が届かず、upAt が null のまま残ったときは、触れてから GHOST_HOLD_MS で打ち切る（実マウスで欄の外を押せるように）
  if (touch.upAt === null && touch.downAt !== undefined && now - touch.downAt > GHOST_HOLD_MS) return false;
  return Math.abs(x - touch.x) <= GHOST_SLOP && Math.abs(y - touch.y) <= GHOST_SLOP;
}

/**
 * ★V242c (部D で見つけた): フォーカスのある欄を包む label（ライブラリの検索の丸い箱など）を押したとき、Android の WebView は mousedown で
 *  欄からフォーカスを外す（label は押せない物なので、フォーカスが頁へ移る）。検索の欄を押し直すと blur →「空のまま外れたら閉じる」で
 *  検索が閉じていた（iOS は押せない物を押してもフォーカスを外さない）。mousedown の的が、今フォーカスのある欄を包む label（か、その中）なら止める。
 *  mousedown＝出来事が mousedown か・inLabelOfFocused＝的が、今フォーカスのある欄（input・textarea）を包む label の中か
 */
export function labelKeepsFocus(mousedown: boolean, inLabelOfFocused: boolean): boolean {
  return mousedown && inLabelOfFocused;
}

/** OS の部品か（押すと OS の小窓やキーボードが出るもの） */
export function isNativeControl(el: Element | null): boolean {
  return !!el && /^(SELECT|INPUT|TEXTAREA)$/.test(el.tagName);
}

/** つなぐ（Android だけ）。返り値は片付け。
 *  ★触れた・離したは TouchEvent で見る（互換のマウスの出来事が出るのはタッチの接触だけ。接触の種類〔指・ペン〕で分けない＝
 *   種類を読むのは振り分け層の 1 か所のまま） */
export function installGhostClickGuard(win: Window = window): () => void {
  let touch: GhostTouch | null = null;
  let touched: Element | null = null;
  // ★V242c: この接触の間にフォーカスが入った欄（触れる前から入っていた欄は数えない＝自分で欄の外を押して閉じるのは今までどおり）
  let focusedInTouch: Element | null = null;
  const onStart = (e: TouchEvent) => {
    const t = e.changedTouches[0];
    if (!t) return;
    touched = e.target instanceof Element ? e.target : null;
    touch = { upAt: null, x: t.clientX, y: t.clientY, downAt: e.timeStamp };
    focusedInTouch = null;
  };
  const onFocus = (e: FocusEvent) => {
    if (touch && e.target instanceof Element && isNativeControl(e.target)) focusedInTouch = e.target;
  };
  const onEnd = (e: TouchEvent) => {
    const t = e.changedTouches[0];
    if (!t || !touch || e.touches.length > 0) return;
    touch = { upAt: e.timeStamp, x: t.clientX, y: t.clientY };
  };
  const onCancel = () => {
    touch = null;
  };
  const onMouse = (e: MouseEvent) => {
    const t = e.target instanceof Element ? e.target : null;
    const same = !!t && !!touched && (t === touched || t.contains(touched) || touched.contains(t));
    const active = win.document.activeElement;
    const focusedSince = !!focusedInTouch && active === focusedInTouch;
    const inside = !!t && !!active && (t === active || active.contains(t));
    // ★V242c: フォーカスのある欄を包む label を押した（欄そのものでない所）→ フォーカスを外さない
    const label = t?.closest("label") ?? null;
    if (labelKeepsFocus(e.type === "mousedown", !!label && !!active && isNativeControl(active) && active.tagName !== "SELECT" && label.contains(active) && !inside)) {
      e.preventDefault();
      return;
    }
    if (ghostKeepsFocus(touch, e.timeStamp, e.clientX, e.clientY, e.type === "mousedown", focusedSince, inside)) {
      // 止めるのは mousedown の既定の動き（フォーカスを移す）だけ。画面のボタン（data-act）はポインタで動くので、ここは影響しない。
      // 的が別の OS の部品なら、下の V242 の止め（ghostBlocks）も今までどおり通す
      e.preventDefault();
    }
    if (!ghostBlocks(touch, e.timeStamp, e.clientX, e.clientY, isNativeControl(t), same)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const T: [string, EventListener][] = [
    ["touchstart", onStart as EventListener],
    ["touchend", onEnd as EventListener],
    ["touchcancel", onCancel as EventListener],
    ["focusin", onFocus as EventListener],
  ];
  const M = ["mousedown", "mouseup", "click"];
  for (const [ty, fn] of T) win.addEventListener(ty, fn, { capture: true, passive: true });
  for (const ty of M) win.addEventListener(ty, onMouse as EventListener, true);
  return () => {
    for (const [ty, fn] of T) win.removeEventListener(ty, fn, true);
    for (const ty of M) win.removeEventListener(ty, onMouse as EventListener, true);
  };
}
