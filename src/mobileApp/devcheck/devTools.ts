// V225 (M-2c・指示書 ■2 の B-5): 確かめ画面の印のビルドだけの道具（7 言語の数え・描き直しの数・倍率と大きさを替える口・
// 本物のタッチの記録・合成のキーとホイール）。仮の一覧（devlist/devList.ts・V221〜V224）から移した。
//
// ★印の無いビルドには入らない（確かめ画面〔devcheck/screen.ts〕だけが読み込み、ライブラリへは口〔editorOpened〕で渡す）。
// ★開発用（日本語の直書き・見た目は問わない）。i18n の検査 5 は devcheck/ を名指しで外している。
// ★記録には作品名・パス・作品の中身を書かない（W-10）。
import type { WorkScreen } from "../editor/workScreen";
import { mbDevSetScreen } from "../editor/mobileEditor";
import { currentScreen, libraryDebug, libraryDev } from "../library/libraryScreen";
import { setScreenOverride } from "../view/screen";
import { hitLines, measureHits } from "./hitSize";
import { keepLive } from "../ui/modalInert";
import { setTapObserver } from "../ui/tap";

/** ★V227 (X-1): 開発用の札は、箱が出ている間も押せるまま（箱の写しと当たりを数えるため） */
function devAppend(el: HTMLElement): void {
  keepLive(el);
  el.classList.add("mb-devtool");
  document.body.append(el);
  devSwitch();
}

/** ★V245y: 開発用の札が実機の確かめで画面の部品に重なるので、左の端の小さい［札］でまとめて隠す／出す（選んだ方は次の起動も同じ）。
 *  隠している間も札の中身は動いている（記録は続く） */
function devSwitch(): void {
  if (document.getElementById("v245y-devswitch")) return;
  const root = document.documentElement;
  const st = document.createElement("style");
  st.textContent = "html.mb-devtool-off .mb-devtool{display:none !important}";
  document.head.append(st);
  const b = document.createElement("button");
  b.id = "v245y-devswitch";
  b.ariaLabel = "v245y-devswitch";
  b.textContent = "札";
  b.setAttribute("data-own-input", "");
  b.setAttribute("style", "position:fixed;left:0;top:47%;z-index:10000;width:18px;height:30px;padding:0;margin:0;font:10px monospace;opacity:.35");
  const set = (off: boolean) => {
    root.classList.toggle("mb-devtool-off", off);
    b.style.opacity = off ? ".2" : ".6";
    localStorage.setItem("mb-devtool-off", off ? "1" : "0");
  };
  b.addEventListener("click", () => set(!root.classList.contains("mb-devtool-off")));
  keepLive(b);
  document.body.append(b);
  set(localStorage.getItem("mb-devtool-off") === "1");
}

export interface DevToolsDeps {
  log(line: string): void;
}
let deps: DevToolsDeps = { log: () => undefined };

/** 描く画面を開いたときに付ける（確かめ画面がライブラリの editorOpened に渡す） */
export function attachDevTools(sc: WorkScreen, d: DevToolsDeps): void {
  deps = d;
  devRepaintMeter(sc);
}

/** ライブラリの今を記録へ（部品の矩形・倍率・描き直しの数） */
export function logLibrary(d: DevToolsDeps): void {
  const parts = libraryDebug().split(" ");
  for (let i = 0; i < parts.length; i += 3) d.log(`[V225 dev] library ${parts.slice(i, i + 3).join(" ")}`);
}

/** ライブラリに付ける小さな開発用のボタン（7 言語の数え・端末の大きさの表）。確かめ画面がライブラリを開いたあとに呼ぶ */
export function attachLibraryDev(d: DevToolsDeps): void {
  (window as unknown as { __mbHits?: (min?: number) => string[] }).__mbHits = (min) => devHits(d, min);
  // ★V226 (T-3): 倍率の表を外（CDP・debug のビルド）から読む口（今の部品の矩形と倍率・はみ出しの数え）。値は数だけ（名前を返さない）
  (window as unknown as { __mbDev?: unknown }).__mbDev = {
    lib: () => libraryDebug(),
    ed: () => {
      const sc = currentScreen();
      return sc ? `win=${window.innerWidth}x${window.innerHeight} dpr=${window.devicePixelRatio} ${sc.editor.mbDebugLayout()}` : "none";
    },
    overflow: (sel: string) => countOverflow(sel).length,
  };
  document.getElementById("v225-libdev")?.remove();
  const box = document.createElement("div");
  box.id = "v225-libdev";
  // ★V241e: スマホの縦では、上は時計と電池の帯（押せない）なので下に置く。横と iPad は今までどおり上
  const placeBox = () => box.setAttribute("style", `position:fixed;left:60px;${window.innerWidth < 600 && window.innerHeight > window.innerWidth ? "bottom:calc(env(safe-area-inset-bottom, 0px) + 2px)" : "top:0"};right:0;display:flex;flex-wrap:wrap;gap:2px;z-index:60;opacity:.5`);
  placeBox();
  const g = window as unknown as { __mbLibDevPlace?: () => void };
  if (g.__mbLibDevPlace) window.removeEventListener("resize", g.__mbLibDevPlace);
  g.__mbLibDevPlace = placeBox;
  window.addEventListener("resize", placeBox);
  const add = (name: string, act: () => void) => {
    const b = document.createElement("button");
    b.textContent = name;
    b.ariaLabel = `v225-${name}`;
    b.setAttribute("data-own-input", "");
    b.setAttribute("style", "font:9px monospace;padding:2px;margin:0");
    b.addEventListener("click", act);
    box.append(b);
  };
  // ★V226 (H-1): 押せるものの当たりを数える（今の画面に見えているもの全部・48dp に足りないものを記録へ）
  // ★V227 (H-5): iOS は 44・Android は 48（UI §3-7）
  add("hits", () => devHits(d, document.documentElement.classList.contains("mb-android") ? 48 : 44));
  // ★V241e: ライブラリの今を記録へ（部品の矩形・名前の入り方・操作の出し入れ・全画面）／表示言語を 1 つ先へ（写しのため）
  add("lib", () => d.log(`[V241e dev] lib ${libraryDebug()}`.slice(0, 900)));
  add("lang", () => void devNextLang(d));
  add("liblangs", () => void devLibrarySweep(d));
  add("libsizes", () => void devLibrarySizes(d));
  add("topsweep", () => void devTopSweep(d));
  add("notehit", () => devNoteHit(d));
  // ★V241g (D-M3-30): 作品の札を長押しして運ぶ（本物の出来事の道＝globalInput → bindHold → dragStart・dragMove・dragEnd）。
  //  シミュレーターの指は長押しのまま止めておけないので、確かめ画面の印のビルドだけ、出来事を組んで流す。
  //  drag＝運び始めて 8 秒止める（写しのため）→ やめる（pointercancel＝何もしない）／dragmv＝落とし先の一覧の別のアルバムへ運んで離す（移る）／
  //  dragout＝運び始めた所で離す（一覧の外＝何もしない）
  add("drag", () => void devDrag(d, "hold"));
  add("dragmv", () => void devDrag(d, "move"));
  add("dragout", () => void devDrag(d, "out"));
  // ★V241j (A-1): 出来事の列を記録する（本物の指＝XCUITest の長押しと運ぶ）。押すたびに入／切。記録は種類・時刻・座標だけ（名前は書かない）
  add("evrec", () => devEvRec(d));
  // ★V245f (A-156・部D): 描く画面の指の記録。1 回の接触（全部の指が離れるまで）ごとに 1 行＝指の数・最初の指から最後の指まで・最後の指から全部離れるまで・指ごとの動いた量・
  //  見えている倍率と位置が変わったか。作品名・パスは書かない。押すたびに入／切
  add("fing", () => devFingers(d));
  // ★V241j (A-2 の試し): 直し①〜③を印のビルドで入／切して試す（製品の直しを選ぶため・押すたびに入／切）
  add("fx1", () => devFx(d, 1));
  add("fx2", () => devFx(d, 2));
  add("fx3", () => devFx(d, 3));
  add("fx4", () => devFx(d, 4));
  add("fx5", () => devFx(d, 5));
  // ★V245f (部A の④): ギャラリーの受け取りの問いに答えない切り替え（押すたびに入／切）
  let noans = false;
  add("noans", () => {
    noans = !noans;
    void import("../gallery/galleryScreen").then((m) => m.galleryNoAnswer(noans));
    d.log(`[V245f dev] noans ${noans ? "on" : "off"}`);
  });
  devAppend(box);
}

/** ★V241g: 作品の札（選んでいるもの・無ければ最初）を長押しして運ぶ出来事を流す。記録は指と一覧の矩形と重なり（名前は書かない） */
async function devDrag(d: DevToolsDeps, mode: "hold" | "move" | "out"): Promise<void> {
  const card = (document.querySelector(".mb-lib-card.mb-on") ?? document.querySelector(".mb-lib-card")) as HTMLElement | null;
  if (!card) {
    d.log("[V241g dev] drag no-card");
    return;
  }
  const r = card.getBoundingClientRect();
  const x = Math.round(r.left + r.width / 2);
  const y = Math.round(r.top + r.height / 2);
  const id = 4242;
  const fire = (type: string, px: number, py: number, at: Element = document.elementFromPoint(px, py) ?? card) =>
    at.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", isPrimary: true, clientX: px, clientY: py, button: 0, buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1, bubbles: true, cancelable: true, composed: true }));
  const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));
  fire("pointerdown", x, y, card);
  await wait(750);
  for (let i = 1; i <= 4; i++) {
    fire("pointermove", x + i, y - i * 3);
    await wait(40);
  }
  await wait(300);
  const pop = document.querySelector(".mb-lib-pop:not([hidden])") as HTMLElement | null;
  const pr = pop?.getBoundingClientRect();
  const fx = x + 4;
  const fy = y - 12;
  const over = pr ? fx >= pr.left - 28 && fx <= pr.right + 28 && fy >= pr.top - 28 && fy <= pr.bottom + 28 : false;
  d.log(`[V241g dev] drag finger=${fx},${fy} win=${window.innerWidth}x${window.innerHeight} pop=${pr ? `${Math.round(pr.left)},${Math.round(pr.top)},${Math.round(pr.width)}x${Math.round(pr.height)}` : "none"} nearFinger=${over ? 1 : 0}`);
  if (mode === "hold") {
    await wait(8000);
    fire("pointercancel", fx, fy);
  } else if (mode === "out") {
    await wait(2500);
    fire("pointerup", fx, fy);
  } else {
    const target = pop ? ([...pop.querySelectorAll(".mb-lib-album")] as HTMLElement[]).find((a) => !a.classList.contains("mb-on")) ?? null : null;
    if (!target) {
      d.log("[V241g dev] drag no-target");
      fire("pointercancel", fx, fy);
      return;
    }
    const tr = target.getBoundingClientRect();
    const tx = Math.round(tr.left + tr.width / 2);
    const ty = Math.round(tr.top + tr.height / 2);
    for (let i = 1; i <= 8; i++) {
      fire("pointermove", Math.round(fx + ((tx - fx) * i) / 8), Math.round(fy + ((ty - fy) * i) / 8));
      await wait(40);
    }
    await wait(2500);
    fire("pointerup", tx, ty);
  }
  doneTag("v241g-drag-done", mode);
}

/** ★V241j (A-2 の試し): ① 札で dragstart を止める・札の画像を引きずれない ② 運ぶ間は受け身でない touchmove で止める ③ 札を touch-action: none */
const fxOn: Record<number, (() => void) | null> = { 1: null, 2: null, 3: null, 4: null, 5: null };
function devFx(d: DevToolsDeps, n: 1 | 2 | 3 | 4 | 5): void {
  const cur = fxOn[n];
  if (cur) {
    cur();
    fxOn[n] = null;
    d.log(`[V241j fx] ${n} off`);
    doneTag("v241j-fx", Object.entries(fxOn).filter(([, v]) => v).map(([k]) => k).join("") || "-");
    return;
  }
  const css = (text: string) => {
    const st = document.createElement("style");
    st.textContent = text;
    document.head.append(st);
    return () => st.remove();
  };
  if (n === 1) {
    const off = css(".mb-lib-card, .mb-lib-card img { -webkit-user-drag: none !important; }");
    const ds = (e: Event) => {
      if (e.target instanceof Element && e.target.closest(".mb-lib-card")) e.preventDefault();
    };
    document.addEventListener("dragstart", ds, true);
    fxOn[1] = () => {
      off();
      document.removeEventListener("dragstart", ds, true);
    };
  } else if (n === 2) {
    const tm = (e: TouchEvent) => {
      if (document.querySelector(".mb-dragging") && e.cancelable) e.preventDefault();
    };
    document.addEventListener("touchmove", tm, { capture: true, passive: false });
    fxOn[2] = () => document.removeEventListener("touchmove", tm, { capture: true });
  } else if (n === 3) {
    fxOn[3] = css(".mb-lib .mb-lib-card { touch-action: none !important; }");
  } else if (n === 5) {
    // 試し: 札を押してから 300ms で JS を 500ms 止める（長押しの時計が遅れた形＝知らせが消える形を起こす）
    const pd = (e: Event) => {
      if (!(e.target instanceof Element && e.target.closest(".mb-lib-card"))) return;
      setTimeout(() => {
        const t = performance.now();
        while (performance.now() - t < 500) {
          /* 止める */
        }
      }, 300);
    };
    document.addEventListener("pointerdown", pd, true);
    fxOn[5] = () => document.removeEventListener("pointerdown", pd, true);
  } else {
    // ④の試し（指示書の①〜④の外）: 運んでいる間（.mb-dragging）は一覧を送れない形にする
    const off = css(".mb-lib.mb-dragging .mb-lib-grid { overflow-y: hidden !important; }");
    fxOn[4] = off;
  }
  d.log(`[V241j fx] ${n} on`);
  doneTag("v241j-fx", Object.entries(fxOn).filter(([, v]) => v).map(([k]) => k).join("") || "-");
}

/** ★V245f (A-156・部D): 描く画面の指の記録（1 回の接触ごとに 1 行）。受け身の受け手（何も止めない＝記録が振る舞いを変えない） */
let fingRec: (() => void) | null = null;
function devFingers(d: DevToolsDeps): void {
  if (fingRec) {
    fingRec();
    fingRec = null;
    d.log("[V245f fing] rec off");
    return;
  }
  interface C { id: number; down: number; up: number; x0: number; y0: number; mv: number; kind: string }
  // ★V245l (部A): 絵の動きの時刻つきの記録。ジェスチャーの呼び（g:start／move／end／revert）・絵の場所の変化（A）・倍率と位置の変化（V）を、指の出来事（d／u）と並べる
  type EdLike = { mbView?: { scale: number; x: number; y: number; rotationDeg: number } | null; mbGesture?: (g: { phase: string }) => void; mbPhAreaChanged?: (a: boolean) => void };
  const evs: Array<[number, string]> = [];
  const edNow = () => (currentScreen()?.editor as unknown as EdLike | undefined);
  const unwrap: Array<() => void> = [];
  const note = (s: string) => {
    evs.push([Math.round(performance.now()), s]);
    if (evs.length > 400) evs.splice(0, evs.length - 400);
  };
  {
    const ed = edNow();
    if (ed) {
      if (typeof ed.mbGesture === "function") {
        const o = ed.mbGesture;
        ed.mbGesture = function (this: unknown, g: { phase: string }) {
          // 振り分け層が見ている指の動き（moved＝始めからの最大の距離）・位置と始めの位置の差・役を、start のときだけ添える
          let extra = "";
          if (g.phase === "start") {
            const rt = (ed as unknown as { mbRouter?: { contacts?: Map<number, { moved: number; x: number; y: number; x0: number; y0: number; role: string; kind: string }> } }).mbRouter;
            const cs = rt?.contacts ? [...rt.contacts.values()] : [];
            extra = `(${cs.map((c) => `${c.role}/${c.kind}/m${Math.round(c.moved)}/d${Math.round(Math.hypot(c.x - c.x0, c.y - c.y0))}`).join(",")})`;
          }
          note(`g:${g.phase}${extra}`);
          return o.call(this, g);
        };
        unwrap.push(() => (ed.mbGesture = o));
      }
      if (typeof ed.mbPhAreaChanged === "function") {
        const o = ed.mbPhAreaChanged;
        ed.mbPhAreaChanged = function (this: unknown, a: boolean) {
          note("A");
          return o.call(this, a);
        };
        unwrap.push(() => (ed.mbPhAreaChanged = o));
      }
    }
  }
  let lastV = "";
  let rafId = 0;
  const poll = () => {
    const v = edNow()?.mbView;
    const k = v ? `${v.scale.toFixed(3)},${Math.round(v.x)},${Math.round(v.y)},${Math.round(v.rotationDeg)}` : "-";
    if (k !== lastV) {
      if (lastV) note(`V:${k}`);
      lastV = k;
    }
    rafId = requestAnimationFrame(poll);
  };
  rafId = requestAnimationFrame(poll);
  let cur: C[] = [];
  let live = 0;
  let layout0 = "";
  let layoutUp: string | null = null;
  let tPrev = 0;
  const lay = () => {
    const sc = currentScreen();
    return sc ? sc.editor.mbDebugLayout() : "none";
  };
  const onP = (e: PointerEvent) => {
    const now = Math.round(performance.now());
    if (e.type === "pointerdown") {
      if (live === 0) {
        cur = [];
        layoutUp = null;
        layout0 = lay();
      }
      live++;
      note("d");
      cur.push({ id: e.pointerId, down: now, up: -1, x0: e.clientX, y0: e.clientY, mv: 0, kind: "" });
    } else if (e.type === "pointermove") {
      const c = cur.find((q) => q.id === e.pointerId);
      if (c) c.mv = Math.max(c.mv, Math.round(Math.hypot(e.clientX - c.x0, e.clientY - c.y0)));
    } else if (e.type === "pointerup" || e.type === "pointercancel") {
      const c = cur.find((q) => q.id === e.pointerId);
      if (c && c.up < 0) note("u");
      // ★V245l (部A): 最初の指が離れる直前の姿（まだ指が触れている間に絵が動いたか／離したあとの配置の替わりかを分ける）
      if (c && c.up < 0 && layoutUp === null) layoutUp = lay();
      if (c && c.up < 0) {
        c.up = now;
        live = Math.max(0, live - 1);
        if (e.type === "pointercancel") c.kind = "cancel";
      }
      if (live === 0 && cur.length) {
        const done = cur;
        const first = Math.min(...done.map((q) => q.down));
        const lastDown = Math.max(...done.map((q) => q.down));
        const lastUp = Math.max(...done.map((q) => q.up));
        const snapL0 = layout0;
        const snapUp = layoutUp;
        setTimeout(() => {
          const l1 = lay();
          const changed = l1 !== snapL0 ? 1 : 0;
          // ★V245l (部A): viewChanged は「何かが変わった」だけで、4 本指のツールの隠す／出す・2 本指の戻すと拡大・移動が見分けられなかった。倍率と位置（view=）・ツールの隠れ（hidden=）・履歴（hist=）・コマ（frame=）を別の列に
          const pick = (l: string, k: string) => (l.match(new RegExp(`(?:^| )${k}=([^ ]*)`, "g")) ?? []).join("|");
          const diff = (k: string) => (pick(l1, k) !== pick(snapL0, k) ? 1 : 0);
          // zoomHeld＝指が触れている間（最初の指が離れる直前まで）に倍率・位置が替わった・zoomAfter＝そのあと（離したあとの配置の替わり）に替わった
          const lu = snapUp ?? l1;
          const zoomHeld = pick(lu, "view") !== pick(snapL0, "view") ? 1 : 0;
          const zoomAfter = pick(l1, "view") !== pick(lu, "view") ? 1 : 0;
          const evStr = evs.filter(([t]) => t >= first - 30 && t <= lastUp + 340).map(([t, n]) => `${n}@${t - first}`).join(" ");
          d.log(`[V245f fing] n=${done.length} span=${lastDown - first} tail=${lastUp - lastDown} hold=${lastUp - first} gap=${first - tPrev} mv=${done.map((q) => q.mv).join(",")} cancel=${done.filter((q) => q.kind === "cancel").length} viewChanged=${changed} zoom=${diff("view")} zoomHeld=${zoomHeld} zoomAfter=${zoomAfter} tools=${diff("hidden")} hist=${diff("hist")} frame=${diff("frame")}`);
          // 長い列は 1 行に収まらない（ログの 1 行の長さに切られる）ので、別の行に分ける
          for (let i = 0; i < evStr.length; i += 120) d.log(`[V245f fing ev] ${evStr.slice(i, i + 120)}`);
        }, 350);
        tPrev = lastUp;
      }
    }
  };
  const types = ["pointerdown", "pointermove", "pointerup", "pointercancel"];
  for (const t of types) document.addEventListener(t, onP as EventListener, { capture: true, passive: true });
  fingRec = () => {
    for (const t of types) document.removeEventListener(t, onP as EventListener, { capture: true });
    cancelAnimationFrame(rafId);
    for (const u of unwrap) u();
  };
  d.log("[V245f fing] rec on");
}

/** ★V241j (A-1): 出来事の列の記録。pointer・touch・dragstart・contextmenu・一覧の scroll と、tap.ts の決め（setTapObserver）を時刻つきでためて、
 *  指が全部離れて 1.5 秒たったら [V241j ev] の行で記録へ出す（同じ種類の続く move は 1 つにまとめて回数を付ける）。
 *  touchmove は受け身の受け手（何も止めない＝記録が振る舞いを変えない） */
let evRec: { off: () => void } | null = null;
function devEvRec(d: DevToolsDeps): void {
  if (evRec) {
    evRec.off();
    evRec = null;
    d.log("[V241j ev] rec off");
    return;
  }
  let buf: { t: number; s: string; n: number }[] = [];
  let t0 = 0;
  let flushT: ReturnType<typeof setTimeout> | null = null;
  let fingers = 0;
  const flush = () => {
    flushT = null;
    if (!buf.length) return;
    const parts = buf.map((b) => `${b.t}:${b.s}${b.n > 1 ? `x${b.n}` : ""}`);
    buf = [];
    let line = "";
    for (const p of parts) {
      if (line.length + p.length > 160) {
        d.log(`[V241j ev] ${line}`);
        line = "";
      }
      line += (line ? " " : "") + p;
    }
    if (line) d.log(`[V241j ev] ${line}`);
    d.log(`[V241j ev] end dragging=${document.querySelector(".mb-dragging") ? 1 : 0} ghost=${document.querySelector(".mb-lib-ghost") ? 1 : 0} pop=${document.querySelector(".mb-lib-pop:not([hidden])") ? 1 : 0}`);
    doneTag("v241j-ev-done", "1");
  };
  const push = (s: string, merge: boolean) => {
    const now = performance.now();
    if (!buf.length) t0 = now;
    const t = Math.round(now - t0);
    const last = buf[buf.length - 1];
    if (merge && last && last.s.split("@")[0] === s.split("@")[0]) {
      last.n++;
      last.s = s; // 最後の座標
    } else buf.push({ t, s, n: 1 });
    if (flushT) clearTimeout(flushT);
    flushT = setTimeout(flush, fingers > 0 ? 4000 : 1500);
  };
  const xy = (x: number, y: number) => `@${Math.round(x)},${Math.round(y)}`;
  const kindOf = (e: Event) => {
    const el = e.target instanceof Element ? e.target : null;
    return el?.closest(".mb-lib-card") ? (el.tagName === "IMG" ? "img" : "card") : el?.closest(".mb-lib-album") ? "album" : el ? el.tagName.toLowerCase() : "-";
  };
  // 押した的が DOM から外れたか（外れた要素に届く出来事は document まで来ない）を 100ms ごとに見る
  let watchEl: Element | null = null;
  let watchT: ReturnType<typeof setInterval> | null = null;
  const watch = (el: Element | null) => {
    if (watchT) clearInterval(watchT);
    watchEl = el;
    if (!el) return;
    let was = el.isConnected;
    watchT = setInterval(() => {
      if (!watchEl) return;
      const now = watchEl.isConnected;
      if (now !== was) {
        let top: Element = watchEl;
        while (top.parentElement) top = top.parentElement;
        const card = watchEl.closest(".mb-lib-card");
        push(`target.${now ? "attached" : "detached"} top=${top.tagName.toLowerCase()}.${(top.className || "").toString().split(" ").slice(0, 2).join(".")} card=${card ? (card.isConnected ? "in" : "out") : "-"} grid=${document.querySelector(".mb-lib-grid")?.isConnected ? 1 : 0} heldInDom=${document.querySelector(".mb-lib-card.mb-held") ? 1 : 0}`, false);
      }
      was = now;
    }, 100);
    setTimeout(() => watchT && clearInterval(watchT), 8000);
  };
  const onP = (e: PointerEvent) => {
    if (e.type === "pointerdown") watch(e.target instanceof Element ? e.target : null);
    const nm = e.type.replace("pointer", "p");
    push(`${nm}[${kindOf(e)}]${xy(e.clientX, e.clientY)}`, e.type === "pointermove");
  };
  const onT = (e: TouchEvent) => {
    if (e.type === "touchstart") fingers = e.touches.length;
    if (e.type === "touchend" || e.type === "touchcancel") fingers = e.touches.length;
    const c = e.changedTouches[0];
    const nm = e.type.replace("touch", "t");
    push(`${nm}[${kindOf(e)}]${c ? xy(c.clientX, c.clientY) : ""}${e.cancelable ? "" : "!c"}`, e.type === "touchmove");
    if (fingers === 0 && flushT) {
      clearTimeout(flushT);
      flushT = setTimeout(flush, 1500);
    }
  };
  const onO = (e: Event) => {
    const m = e as MouseEvent;
    push(`${e.type}[${kindOf(e)}]${typeof m.clientX === "number" ? xy(m.clientX, m.clientY) : ""}`, false);
  };
  const onS = (e: Event) => {
    const el = e.target as HTMLElement;
    if (!(el instanceof HTMLElement)) return;
    const nm = el.classList.contains("mb-lib-grid") ? "grid" : el.classList.contains("mb-lib-albumrows") ? "rows" : el.className.split(" ")[0] || el.tagName.toLowerCase();
    push(`scroll[${nm}]=${Math.round(el.scrollTop)}`, true);
  };
  const types: [string, EventListener][] = [
    ...["pointerdown", "pointermove", "pointerup", "pointercancel"].map((t) => [t, onP as EventListener] as [string, EventListener]),
    ...["touchstart", "touchmove", "touchend", "touchcancel"].map((t) => [t, onT as EventListener] as [string, EventListener]),
    ...["dragstart", "dragend", "contextmenu", "selectstart", "lostpointercapture", "gotpointercapture", "pointerleave", "click", "gesturestart", "mousedown", "mouseup"].map((t) => [t, onO] as [string, EventListener]),
    ["scroll", onS],
  ];
  for (const [t, fn] of types) document.addEventListener(t, fn, { capture: true, passive: true });
  const onW = (e: Event) => push(`win.${e.type}`, false);
  for (const t of ["pointerup", "pointercancel", "touchend", "touchcancel", "blur", "pagehide"]) window.addEventListener(t, onW, { capture: true, passive: true });
  const onV = () => push(`vis=${document.visibilityState}`, false);
  document.addEventListener("visibilitychange", onV);
  setTapObserver((what, x, y) => {
    push(`*${what}${xy(x, y)}`, false);
    if (what === "held")
      setTimeout(() => {
        const g = document.querySelector(".mb-lib-grid");
        push(`heldCards=${document.querySelectorAll(".mb-lib-card.mb-held").length} inGrid=${g?.querySelectorAll(".mb-lib-card.mb-held").length ?? -1} grids=${document.querySelectorAll(".mb-lib-grid").length} dragging=${document.querySelector(".mb-dragging") ? 1 : 0}`, false);
      }, 0);
  });
  evRec = {
    off: () => {
      for (const [t, fn] of types) document.removeEventListener(t, fn, { capture: true });
      for (const t of ["pointerup", "pointercancel", "touchend", "touchcancel", "blur", "pagehide"]) window.removeEventListener(t, onW, { capture: true });
      document.removeEventListener("visibilitychange", onV);
      setTapObserver(null);
      if (flushT) clearTimeout(flushT);
      flush();
    },
  };
  const c0 = document.querySelector(".mb-lib-card");
  const g0 = document.querySelector(".mb-lib-grid");
  d.log(`[V241j ev] rec on card.ta=${c0 ? getComputedStyle(c0).touchAction : "-"} img.drag=${c0?.querySelector("img") ? getComputedStyle(c0.querySelector("img")!).getPropertyValue("-webkit-user-drag") : "-"} grid.ta=${g0 ? getComputedStyle(g0).touchAction : "-"} root=${document.querySelector(".mb-lib")?.className ?? "-"}`);
}

/** ★V226 (H-1): 今の画面の押せるものの当たりを数えて記録へ（種類と大きさだけ・名前は書かない）。外（CDP）からも呼べるように口を置く */
export function devHits(d: DevToolsDeps, min = 48): string[] {
  // 開発用のボタン（画面の上と下に重なる小さい箱）は、数える間だけ隠す（印なしのビルドには無い）
  const dev = [...document.querySelectorAll('[id^="v221-"], [id^="v222-"], [id^="v225-"], [id^="v226-"]')] as HTMLElement[];
  const shown = dev.map((e) => e.style.display);
  dev.forEach((e) => (e.style.display = "none"));
  const lines = hitLines(measureHits(document.body, min));
  dev.forEach((e, i) => (e.style.display = shown[i]));
  for (const l of lines) d.log(`[V226 dev] hits ${l}`.slice(0, 180));
  doneTag("v226-hits-done", lines[0]);
  return lines;
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 40)));
/** 部品が動き終わるまで（screens.css の 0.32 秒） */
const settled = () => new Promise((r) => setTimeout(r, 420));

/** 文字が切れた・はみ出した要素を数える（送れる入れ物は外す） */
function countOverflow(sel: string): string[] {
  const items: string[] = [];
  const SCROLLERS = ["mb-set-navbox", "mb-lib-albumrows", "mb-lib-grid", "mb-set-body", "mb-lib-pop", "mb-lib-shelfbody"];
  document.querySelectorAll(sel).forEach((el) => {
    const e = el as HTMLElement;
    if (e.tagName === "svg" || e.closest("svg") || e.tagName === "INPUT" || e.tagName === "CANVAS") return;
    const st = getComputedStyle(e);
    if (st.overflowY === "auto" || st.overflowY === "scroll" || st.overflowX === "auto" || SCROLLERS.some((c) => e.classList.contains(c))) return;
    if (st.textOverflow === "ellipsis" && (e.classList.contains("mb-lib-name") || e.parentElement?.classList.contains("mb-lib-cardname") || e.classList.contains("mb-lib-albumname"))) return; // 作品とアルバムの名前は … で切る（利用者の字）
    if (e.classList.contains("mb-lib-chips")) return; // 2 段の形の札は、入るだけ出す
    const ow = e.scrollWidth - e.clientWidth;
    if (ow > 1 && e.clientWidth > 0) items.push(`${String(e.className).split(" ")[0] || `${String(e.parentElement?.className ?? "").split(" ")[0]}>${e.tagName.toLowerCase()}`}:w+${ow}`);
  });
  return items;
}

/** ★V227 (Y-5): 検索欄の文（placeholder）が欄に入り切るか（入れ物の数えは INPUT を外すので、ここで字の幅を測る） */
function searchCut(): string[] {
  const el = document.querySelector(".mb-lib-search") as HTMLInputElement | null;
  if (!el || !el.placeholder || el.clientWidth === 0) return [];
  const st = getComputedStyle(el);
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return [];
  ctx.font = `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`;
  const room = el.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight);
  const need = Math.ceil(ctx.measureText(el.placeholder).width);
  d0?.log(`[V227 dev] search room=${Math.floor(room)} need=${need}`);
  return need > room ? [`mb-lib-search:cut+${need - Math.floor(room)}`] : [];
}
let d0: DevToolsDeps | null = null;

function doneTag(name: string, text: string): void {
  document.getElementById(name)?.remove();
  const done = document.createElement("div");
  done.id = name;
  done.ariaLabel = `${name} ${text}`;
  done.textContent = text;
  done.setAttribute("style", "position:fixed;left:200px;top:2px;font:10px monospace;z-index:60;opacity:.6;pointer-events:none");
  devAppend(done);
}

/** ★V241e: 表示言語を 1 つ先へ進めて、ライブラリを組み直す（記録に、言語と名前の入り方） */
async function devNextLang(d: DevToolsDeps): Promise<void> {
  const { LANGS, setLang, getLang } = await import("../../i18n");
  const i = LANGS.indexOf(getLang());
  const next = LANGS[(i + 1) % LANGS.length];
  setLang(next);
  libraryDev().rebuild();
  await settled();
  d.log(`[V241e dev] lang ${next} over=${countOverflow(".mb-lib *").length} ${libraryDebug()}`.slice(0, 900));
}

/** 7 言語の数え（ライブラリ: 出した形・たたんだ形・浮かぶもの 3 つ／設定: ライブラリから開いた区分の全部） */
async function devLibrarySweep(d: DevToolsDeps): Promise<void> {
  const { LANGS, setLang, getLang } = await import("../../i18n");
  const { sectionsFor, sectionEnabled } = await import("../settings/model");
  const lib = libraryDev();
  d0 = d;
  const lang0 = getLang();
  const lines: string[] = [];
  for (const l of LANGS) {
    setLang(l);
    const res: [string, string[]][] = [];
    lib.rebuild();
    for (const f of [false, true]) {
      lib.fold(f);
      await settled();
      res.push([f ? "folded" : "open", [...countOverflow(".mb-lib *"), ...searchCut()]]);
      for (const p of f ? (["albums", "sort"] as const) : (["move", "more", "sort"] as const)) {
        lib.pop(p);
        await nextFrame();
        res.push([`${f ? "folded-" : ""}pop-${p}`, countOverflow(".mb-lib-pop, .mb-lib-pop *")]);
        lib.pop(null);
      }
    }
    lib.fold(false);
    const st = lib.settings();
    await nextFrame();
    for (const sec of sectionsFor("library")) {
      if (!sectionEnabled(sec)) continue;
      st?.show(sec);
      await nextFrame();
      res.push([`set-${sec}`, countOverflow("#mb-screens *")]);
    }
    lib.closeSettings();
    await nextFrame();
    const total = res.reduce((a, r) => a + r[1].length, 0);
    lines.push(`${l}:${total}`);
    d.log(`[V225 dev] liblangs ${l} total=${total} states=${res.length}`);
    for (const [state, items] of res) for (const it of items) d.log(`[V225 dev] liblangs ${l} ${state} ${it}`.slice(0, 180));
  }
  setLang(lang0);
  lib.rebuild();
  doneTag("v225-liblangs-done", lines.join(" "));
}

/** ★V245c (部D): ギャラリーの枠のお知らせの［開く］（.mb-gal-noteact）の当たりを測る。本物のお知らせは 6 秒で消え、出すにはログインが要るので、
 *  同じクラスの行を作って（本物の CSS がそのまま掛かる）measureHits で測る。記録は種類と大きさだけ（W-10） */
function devNoteHit(d: DevToolsDeps): void {
  const frame = document.createElement("div");
  frame.className = "mb-gal";
  frame.style.inset = "120px 0 auto 0"; // 画面の上の端に張り付くと、外へ出る当たりが測れない（画面の外は押せない）
  const note = document.createElement("div");
  note.className = "mb-gal-note";
  const text = document.createElement("span");
  text.className = "mb-gal-notetext";
  text.textContent = "note";
  const act = document.createElement("button");
  act.className = "mb-gal-noteact";
  act.setAttribute("data-act", "x");
  act.textContent = "open";
  note.append(text, act);
  frame.append(note);
  devAppend(frame);
  const all = measureHits(frame, 9999);
  const ok = measureHits(frame, 44);
  const row = all.small[0];
  d.log(`[V245c dev] notehit measured=${all.measured} covered=${all.covered.length} hit=${row ? `${row.w}x${row.h}` : "-"} visual=${row ? `${row.vw}x${row.vh}` : "-"} small44=${ok.small.length}`);
  frame.remove();
}

/** ★V245c (REQ v0.18 §7-1): スマホの上の帯・横の右の列の［ギャラリー］の入り方を、7 言語 × 端末の大きさ × カメラの側（左・右・無し）で数える（確かめ画面の印のビルドだけ）。
 *  1 つの記録: `形|言語@幅x高さ/カメラ:段|1段目 cw/sw|2段目 cw/sw|3段目 cw/sw|ギャラリー=n(名前の幅)|一覧の上端`。形＝gal（ギャラリーが使える 3 段）／nogal（使えない 2 段＝window.webkit の口を一時的に隠す）。
 *  はみ出し＝scrollWidth − clientWidth（0 なら入っている）。縦は V245b と同じ答えになることだけ見るので 2 つの大きさだけ */
async function devTopSweep(d: DevToolsDeps): Promise<void> {
  const { LANGS, setLang, getLang } = await import("../../i18n");
  const lib = libraryDev();
  d0 = d;
  const lang0 = getLang();
  type Safe = { top: number; bottom: number; left: number; right: number };
  const LAND: Safe = { top: 0, bottom: 21, left: 59, right: 59 };
  // [幅, 高さ, 安全域, カメラの側]
  const SIZES: [number, number, Safe, "left" | "right" | null][] = [
    [375, 667, { top: 20, bottom: 0, left: 0, right: 0 }, null],
    [393, 852, { top: 59, bottom: 34, left: 0, right: 0 }, null],
    [667, 375, { top: 0, bottom: 0, left: 0, right: 0 }, null],
    ...(["left", "right"] as const).flatMap((c) => [
      [844, 390, { ...LAND, left: 47, right: 47 }, c],
      [852, 393, LAND, c],
      [932, 430, LAND, c],
      [956, 440, { ...LAND, left: 62, right: 62 }, c],
    ] as [number, number, Safe, "left" | "right" | null][]),
  ];
  // ギャラリーが使えない形を作る（galleryScreen.ts の確かめ画面の印だけの切り替え）
  const { galleryProbeOff } = await import("../gallery/galleryScreen");
  const hideGallery = (on: boolean): boolean => {
    galleryProbeOff(on);
    return true;
  };
  const out: string[] = [];
  const ov = (e: HTMLElement | null) => (e ? `${e.clientWidth}/${e.scrollWidth}` : "-");
  for (const form of ["gal", "nogal"] as const) {
    if (form === "nogal" && !hideGallery(true)) {
      out.push("nogal:cannot-hide-webkit");
      break;
    }
    for (const l of LANGS) {
      setLang(l);
      lib.rebuild();
      for (const [w, h, safe, cam] of SIZES) {
        if (form === "nogal" && w < h) continue;
        setScreenOverride({ w, h }, safe, cam);
        const r = lib.root();
        if (r) Object.assign(r.style, { right: "auto", bottom: "auto", width: `${w}px`, height: `${h}px` });
        window.dispatchEvent(new Event("resize"));
        await settled();
        const el = document.querySelector<HTMLElement>(".mb-lib");
        const q = (sel: string) => el?.querySelector<HTMLElement>(sel) ?? null;
        const vis = (sel: string) => q(`${sel}:not([hidden])`);
        const row1 = vis(".mb-plib-row1") ?? q(".mb-lib-top");
        const row2 = vis(".mb-plib-row2");
        const bar = vis(".mb-plib-albumbar");
        const gal = q(".mb-lib-gal");
        const galN = gal && gal.offsetWidth > 0 ? `${gal.classList.contains("mb-gal-mark") ? "m" : "n"}${Math.round(gal.getBoundingClientRect().width)}` : "-";
        const shelf = q(".mb-lib-shelf");
        const grid = q(".mb-lib-grid");
        const gridTop = shelf && grid ? Math.round(grid.getBoundingClientRect().top - shelf.getBoundingClientRect().top) : -1;
        out.push(`${form}|${l}@${w}x${h}/${cam ?? "none"}:${el?.dataset.topname ?? "-"}|r1=${ov(row1)}|r2=${ov(row2)}|r3=${ov(bar)}|g=${galN}|top=${gridTop}`);
      }
    }
    if (form === "nogal") hideGallery(false);
  }
  setScreenOverride(null);
  const r = lib.root();
  if (r) Object.assign(r.style, { right: "", bottom: "", width: "", height: "" });
  setLang(lang0);
  lib.rebuild();
  window.dispatchEvent(new Event("resize"));
  for (const o of out) d.log(`[V245c dev] top ${o}`);
  doneTag("v245c-topsweep-done", out.length + " rows");
}

/** 端末の大きさの表（■4 の表）: 大きさを差し替えて、倍率・段・部品の矩形を記録へ */
async function devLibrarySizes(d: DevToolsDeps): Promise<void> {
  const lib = libraryDev();
  d0 = d;
  const SIZES: [string, number, number][] = [
    ["pro11", 1194, 834], ["pro11p", 834, 1194], ["air11", 1180, 820], ["air11p", 820, 1180], ["gen9", 1080, 810], ["gen9p", 810, 1080],
    ["mini", 1133, 744], ["minip", 744, 1133], ["pro13", 1366, 1024], ["pro13p", 1024, 1366],
  ];
  const out: string[] = [];
  for (const [name, w, hh] of SIZES) {
    for (const f of [false, true]) {
      setScreenOverride({ w, h: hh });
      const r = lib.root();
      if (r) Object.assign(r.style, { right: "auto", bottom: "auto", width: `${w}px`, height: `${hh}px` });
      lib.fold(f);
      window.dispatchEvent(new Event("resize"));
      await settled();
      const over = [...countOverflow(".mb-lib *"), ...searchCut()];
      const dbg = libraryDebug().split(" ").filter((p) => /^(shape|folded|tight|scale|rows|albums|preview|ops|shelf)=/.test(p)).join(" ");
      d.log(`[V225 dev] libsizes ${name} ${dbg} over=${over.length}`.slice(0, 240));
      for (const it of over) d.log(`[V225 dev] libsizes ${name} f=${f ? 1 : 0} ${it}`.slice(0, 160));
      out.push(`${name}${f ? "f" : ""}:${over.length}`);
    }
  }
  setScreenOverride(null);
  const r = lib.root();
  if (r) Object.assign(r.style, { right: "", bottom: "", width: "", height: "" });
  lib.fold(false);
  window.dispatchEvent(new Event("resize"));
  doneTag("v225-libsizes-done", out.join(" "));
}

/** 確かめ画面の印のビルドだけ: 7 言語の数え（■6・C9）。言語ごとに画面を組み直し、主な状態と確認（初めての保存・戻るときの確認・
 *  起動したときの提案）で、文字が切れた・はみ出した要素と横スクロールを数えてログへ（v221-langs の札で終わりを知らせる） */
async function devLangSweep(sc: WorkScreen): Promise<void> {
  const { LANGS, setLang, getLang, t: tt } = await import("../../i18n");
  const { askSaveTarget, askLeave } = await import("../ui/saveDialog");
  const lang0 = getLang();
  const lines: string[] = [];
  const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
  const countLayer = (state: string, sel = "#mb-layer *") => {
    const items: string[] = [];
    document.querySelectorAll(sel).forEach((el) => {
      const e = el as HTMLElement;
      if (e.tagName === "svg" || e.closest("svg")) return;
      const ow = e.scrollWidth - e.clientWidth;
      if (ow > 1 && e.clientWidth > 0 && !e.classList.contains("mb-albums") && !e.classList.contains("mb-set-navbox")) {
        const right = e.getBoundingClientRect().right;
        const kid = [...e.querySelectorAll("*")].find((k) => k.getBoundingClientRect().right > right + 1) as HTMLElement | undefined;
        items.push(`${String(e.className).split(" ")[0]}:w+${ow}<${kid ? `${kid.tagName.toLowerCase()}.${String(kid.className).split(" ")[0]}` : "?"}`);
      }
    });
    return { state, n: items.length, items };
  };
  const cancel = () => {
    const bs = [...document.querySelectorAll("#mb-layer .mb-dlg-btn")] as HTMLElement[];
    const b = bs.find((x) => !x.classList.contains("mb-go") && !x.classList.contains("mb-warn")) ?? bs[bs.length - 1];
    b?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
  };
  for (const l of LANGS) {
    setLang(l);
    sc.editor.mbDevRebuild();
    await frame();
    const res = sc.editor.mbDevOverflow();
    void askSaveTarget({ mode: "first", name: tt("lib.newNote.name.label", { stamp: "20261108-1200" }), album: "A", albums: ["A", "B"], fromLeave: true, msgKey: null, createAlbum: async () => null, taken: () => false });
    await frame();
    res.push(countLayer("save-first"));
    cancel();
    await frame();
    void askLeave();
    await frame();
    res.push(countLayer("leave"));
    cancel();
    await frame();
    // ★V223 (■6): 名前を変える島・まとめて足す・ゆらゆらの小窓
    for (const k of ["rename", "addFrames", "wobble"] as const) {
      sc.editor.mbDevAsk(k);
      await frame();
      res.push(countLayer(k));
      cancel();
      await frame();
    }
    // ★V225 (■6): 設定の画面（描く画面から開いた 4 区分）。言語ごとに開き直して、区分ごとに数える
    sc.openSettings();
    await frame();
    for (const sec of ["display", "feel", "gesture", "confirm"] as const) {
      sc.settingsHandle()?.show(sec);
      await frame();
      res.push(countLayer(`set-${sec}`, "#mb-screens *"));
    }
    sc.closeSettings();
    await frame();
    const total = res.reduce((a, r) => a + r.n, 0);
    lines.push(`${l}:${total}`);
    deps.log(`[V221 dev] langs ${l} total=${total}`);
    for (const r of res) for (const it of r.items) deps.log(`[V221 dev] langs ${l} ${r.state} ${it}`.slice(0, 180));
  }
  setLang(lang0);
  sc.editor.mbDevRebuild();
  const done = document.createElement("div");
  done.ariaLabel = `v221-langs-done ${lines.join(" ")}`;
  done.textContent = lines.join(" ");
  done.setAttribute("style", "position:fixed;left:4px;top:2px;font:10px monospace;z-index:60;opacity:.6");
  devAppend(done);
}

/** 確かめ画面の印のビルドだけ: 描き直しの数（絵・重ねる層）。UI テストが読む（aria-label） */
function devRepaintMeter(sc: WorkScreen): void {
  const el = document.createElement("div");
  el.id = "v221-repaints";
  el.setAttribute("style", "position:fixed;right:4px;top:2px;font:10px monospace;opacity:.6;pointer-events:none;z-index:60");
  devAppend(el);
  // 倍率の写し（■6）: ×8・×12.5・×32・90°・元へ（小さな開発用のボタン・印のビルドだけ）
  const zb = document.createElement("div");
  zb.id = "v221-devbar"; // ★V226: 当たりを数える間は隠す（下の帯の上に重なる）
  zb.className = "mb-ui"; // 描く画面の振り分け層が ui として通す（描かない）
  // ★V222: 下の帯のホームバーの空き（下 20）に置く（縦のファイルの島と重ねない）
  // ★V241b (D-6・V241 の★14): iPhone では下の安全域（ホームの帯）に重なって押せなかった＝下の安全域の上に置く（iPad は 0 なので今のまま）
  zb.setAttribute("style", "position:fixed;left:calc(120px + env(safe-area-inset-left, 0px));bottom:calc(1px + env(safe-area-inset-bottom, 0px));display:flex;gap:2px;z-index:60;opacity:.5");
  // ★V241d: スマホの大きさでは、下のツールの並び（縦）・下のツールバー（横）に重なって押し間違えるので、絵の場所の上の端に折り返して置く
  if (window.innerWidth < 600 || window.innerHeight < 500)
    zb.setAttribute("style", `position:fixed;left:calc(4px + env(safe-area-inset-left, 0px));right:calc(4px + env(safe-area-inset-right, 0px));top:${window.innerHeight < 500 ? "58px" : "calc(env(safe-area-inset-top, 0px) + 48px)"};display:flex;flex-wrap:wrap;gap:2px;z-index:60;opacity:.5`);
  const lb = document.createElement("button");
  lb.textContent = "langs";
  lb.ariaLabel = "v221-langs";
  lb.setAttribute("style", "font:9px monospace;padding:2px;margin:0");
  lb.addEventListener("click", () => void devLangSweep(sc));
  zb.append(lb);
  // 言語を切り替える（es の写し・■6）
  for (const lang of ["ja", "es"] as const) {
    const b = document.createElement("button");
    b.textContent = lang;
    b.ariaLabel = `v221-lang-${lang}`;
    b.setAttribute("style", "font:9px monospace;padding:2px;margin:0");
    b.addEventListener("click", () =>
      void import("../../i18n").then(({ setLang }) => {
        setLang(lang);
        sc.editor.mbDevRebuild();
      })
    );
    zb.append(b);
  }
  for (const [lab, sc, rot] of [["z8", 8, 0], ["z12", 12.5, 0], ["z32", 32, 0], ["r90", 3, 90], ["z0", 3, 0]] as const) {
    const b = document.createElement("button");
    b.textContent = lab;
    b.ariaLabel = `v221-${lab}`;
    b.setAttribute("style", "font:9px monospace;padding:2px;margin:0");
    b.addEventListener("click", () => sc && sc > 0 && currentScreen()?.editor.mbDevZoom(sc, rot));
    zb.append(b);
  }
  // ★V241d (部E): スマホの格子を写しから測るための姿（倍率と位置を順に替える・絵の代わりに市松を出す）・当たりの数え（縦でも押せる所に）・
  //  開発用の札を 90 秒隠す（写しに写り込まないように）
  let gcase = 0;
  let bcase = 0;
  for (const [lab, act] of [
    ["g", () => deps.log(`[V241d dev] ${sc.editor.mbDevGrid(gcase++)}`)],
    ["b", () => deps.log(`[V241d dev] ${sc.editor.mbDevGrid(100 + bcase++)}`)],
    ["g0", () => {
      gcase = 0;
      bcase = 0;
      deps.log(`[V241d dev] ${sc.editor.mbDevGrid(-1)}`);
    }],
    // ★V242d (A-196 のレビュー): 札［b］の市松を描き直さずに、絵の回転（0・90・180・270）と左右反転を順に替える＝Android の寄りの向きを回した形でも測る
    ["rot", () => {
      const ed = sc.editor as unknown as { mbView: { scale: number; x: number; y: number; rotationDeg: number } | null; mbFlip: boolean; mbApplyView: (a: boolean) => void; mbBoxNow: () => { x: number; y: number; w: number; h: number; cols: number; rows: number; dpr: number; lag?: { x: number; y: number } } | null; mbArea: () => { x: number; y: number; w: number; h: number } | null };
      if (!ed.mbView) return;
      const steps: [number, boolean][] = [[90, false], [180, false], [270, false], [0, true], [90, true], [180, true], [270, true], [0, false]];
      const now = steps.findIndex(([r, f]) => r === ((ed.mbView!.rotationDeg % 360) + 360) % 360 && f === ed.mbFlip);
      const [rot, flip] = steps[(now + 1) % steps.length];
      ed.mbView = { ...ed.mbView, rotationDeg: rot };
      ed.mbFlip = flip;
      ed.mbApplyView(false);
      const b = ed.mbBoxNow();
      const a = ed.mbArea();
      deps.log(`[V241d dev] grid i=rot s=${ed.mbView.scale} at=c dpr=${window.devicePixelRatio} box=${b ? [b.x, b.y, b.w, b.h].join(",") : "-"} area=${a ? [a.x, a.y, a.w, a.h].join(",") : "-"} gridOn=0 cols=${b?.cols} rows=${b?.rows} rot=${rot} flip=${flip ? 1 : 0}${b?.lag ? ` lag=${b.lag.x} lagY=${b.lag.y}` : ""}`);
    }],
    ["hits", () => (document.querySelector('[aria-label="v225-hits"]') as HTMLElement | null)?.click()],
    ["clean", () => {
      const els = [...document.querySelectorAll<HTMLElement>("#v221-devbar, #v221-repaints, [aria-label^='v225-'], [aria-label^='v226-']")].map((e) => (e.parentElement && e.id === "" ? e.parentElement : e));
      for (const e of els) e.style.visibility = "hidden";
      setTimeout(() => els.forEach((e) => (e.style.visibility = "")), 90000);
    }],
  ] as const) {
    const b = document.createElement("button");
    b.textContent = lab;
    b.ariaLabel = `v241d-${lab}`;
    b.setAttribute("style", "font:9px monospace;padding:2px;margin:0");
    b.addEventListener("click", act);
    zb.append(b);
  }
  // ★V241f (部E): 角から縮めきる列の記録（絵を置くたびの姿を控え、止めたら 1 こまの動きの最大を記録へ）・絵の左上の角を画面の真ん中に置く（×4）・
  //  2 本指のスクロールを右へ 60（合成のホイール）・低のパネルの頭の題の幅（7 言語 × レイヤー・その他・色・{ツール}の設定）
  {
    const ed = sc.editor as unknown as { tool: string; mbView: { scale: number; x: number; y: number; rotationDeg: number } | null; mbApplyView: (...a: unknown[]) => unknown; mbArea: () => { x: number; y: number; w: number; h: number } | null; mbOpenPanel: (p: string) => void; mbClosePanel: () => void; mbShape: string; mbFitLowTitles: () => void; runCoreCommand: (c: string) => void; mbDevRebuild: () => void; mbDevKeyState: () => string };
    let rec: { scale: number; x: number; y: number }[] | null = null;
    const orig = ed.mbApplyView.bind(ed);
    ed.mbApplyView = (...a: unknown[]) => {
      if (rec && ed.mbView) rec.push({ scale: ed.mbView.scale, x: ed.mbView.x, y: ed.mbView.y });
      return orig(...a);
    };
    const add2 = (lab: string, act: () => void) => {
      const b = document.createElement("button");
      b.textContent = lab;
      b.ariaLabel = `v241f-${lab}`;
      b.setAttribute("style", "font:9px monospace;padding:2px;margin:0");
      b.addEventListener("click", act);
      zb.append(b);
    };
    add2("rec", () => {
      if (!rec) {
        rec = [];
        deps.log("[V241f dev] rec start");
        return;
      }
      const r = rec;
      rec = null;
      const ctr = (v: { scale: number; x: number; y: number }) => ({ x: v.x + 160 * v.scale, y: v.y + 120 * v.scale });
      const moves = r.slice(1).map((v, i) => Math.hypot(ctr(v).x - ctr(r[i]).x, ctr(v).y - ctr(r[i]).y));
      const max = moves.length ? Math.max(...moves) : 0;
      const last = r[r.length - 1];
      deps.log(`[V241f dev] rec frames=${r.length} max=${max.toFixed(1)} at=${moves.indexOf(max) + 1} end=${last ? `${last.scale.toFixed(4)},${last.x.toFixed(1)},${last.y.toFixed(1)}` : "-"} ${sc.editor.mbDevKeyState()}`.slice(0, 400));
      deps.log(`[V241f dev] rec moves ${moves.map((m) => m.toFixed(0)).join(",")}`.slice(0, 900));
    });
    // ★V241g (部D): まとめて足すの小窓を出す（欄は手でタップしてキーボードを出す＝iOS はタップのときだけキーボードを出す）
    add2("addf", () => sc.editor.mbDevAsk("addFrames"));
    add2("corner", () => {
      sc.editor.mbDevZoom(4, 0, { x: window.innerWidth / 2, y: window.innerHeight / 2 });
      deps.log(`[V241f dev] corner ${sc.editor.mbDevKeyState()}`);
    });
    // 2 本指で縮めきる（トラックパッドのピンチ＝合成の Ctrl＋ホイール。2 本指と同じ決まり＝PhonePinch を通る）。軸は絵の場所の真ん中。記録しながら
    add2("shrink", () => {
      void (async () => {
        const cv = document.querySelector(".mb-stage") as HTMLElement | null;
        const a = ed.mbArea();
        if (!cv || !a) return;
        rec = [];
        for (let i = 0; i < 90; i++) {
          cv.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, clientX: a.x + a.w / 2, clientY: a.y + a.h / 2, deltaY: 3 }));
          await new Promise((r) => requestAnimationFrame(() => r(null)));
        }
        await new Promise((r) => setTimeout(r, 800));
        (document.querySelector('[aria-label="v241f-rec"]') as HTMLElement | null)?.click();
      })();
    });
    add2("fit", () => {
      (ed as unknown as { mbFitTween: () => void }).mbFitTween();
      setTimeout(() => deps.log(`[V241f dev] fit ${sc.editor.mbDevKeyState()}`), 500);
    });
    add2("pan", () => {
      const cv = document.querySelector(".mb-stage") as HTMLElement | null;
      const a = ed.mbArea();
      if (!cv || !a) return;
      const before = ed.mbView ? { ...ed.mbView } : null;
      for (let i = 0; i < 6; i++) cv.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: a.x + a.w / 2, clientY: a.y + a.h / 2, deltaX: -10, deltaY: 0 }));
      setTimeout(() => deps.log(`[V241f dev] pan before=${before ? `${before.scale.toFixed(4)},${before.x.toFixed(1)},${before.y.toFixed(1)}` : "-"} after=${ed.mbView ? `${ed.mbView.scale.toFixed(4)},${ed.mbView.x.toFixed(1)},${ed.mbView.y.toFixed(1)}` : "-"} ${sc.editor.mbDevKeyState()}`.slice(0, 400)), 700);
    });
    // 表示言語を 1 つ先へ進めて組み直し、レイヤーのパネルを開く（写しのため）
    add2("lang", () => {
      void (async () => {
        const { LANGS, setLang, getLang } = await import("../../i18n");
        const next = LANGS[(LANGS.indexOf(getLang()) + 1) % LANGS.length];
        setLang(next);
        ed.mbDevRebuild();
        await new Promise((r) => setTimeout(r, 60));
        ed.mbOpenPanel("layer");
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const t = document.querySelector<HTMLElement>(".mb-panel .mb-panel-title");
        deps.log(`[V241f dev] lang ${next} layer=${t ? `${t.scrollWidth}/${t.clientWidth}/${getComputedStyle(t).fontSize}` : "-"}`);
      })();
    });
    add2("titles", () => {
      void (async () => {
        const { LANGS, setLang, getLang } = await import("../../i18n");
        const { PH_GROUPS } = await import("../editor/phoneTools");
        const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 40))));
        const lang0 = getLang();
        const tool0 = ed.tool;
        const tools = [...new Set(PH_GROUPS.flatMap((g) => g.members.map((m) => m.tool)))];
        let cut = 0;
        let n = 0;
        for (const l of LANGS) {
          setLang(l);
          ed.mbDevRebuild();
          await frame();
          const rows: string[] = [];
          const measure = async (name: string) => {
            await frame();
            const t = document.querySelector<HTMLElement>(".mb-panel .mb-panel-title");
            if (!t) return;
            n++;
            const over = t.scrollWidth > t.clientWidth + 0.5;
            if (over) cut++;
            rows.push(`${name}=${t.scrollWidth}/${t.clientWidth}/${getComputedStyle(t).fontSize}${over ? "!" : ""}`);
          };
          for (const p of ["layer", "more", "color", "view"]) {
            ed.mbOpenPanel(p);
            await measure(p);
            ed.mbClosePanel();
          }
          for (const tool of tools) {
            ed.runCoreCommand(`tool.${tool}`);
            ed.mbOpenPanel("toolset");
            await measure(tool);
            ed.mbClosePanel();
          }
          deps.log(`[V241f dev] titles ${l} shape=${ed.mbShape} ${rows.join(" ")}`.slice(0, 900));
        }
        setLang(lang0);
        ed.mbDevRebuild();
        ed.runCoreCommand(`tool.${tool0}`);
        deps.log(`[V241f dev] titles done n=${n} cut=${cut}`);
      })();
    });
  }
  // ★V241k (A-3): めくるの動きを測る姿（全体・×8 で絵の左上寄りを真ん中に・全体の半分でずらす）と、コマを替えて絵の枠の矩形を 1 こまずつ控える［pg］
  {
    const ed = sc.editor as unknown as { mbView: { scale: number; x: number; y: number; rotationDeg: number } | null; mbApplyView: (a: boolean) => void; mbArea: () => { x: number; y: number; w: number; h: number; pad: number } | null; mbDpr: () => number; mbEl: { pic?: HTMLElement }; runCoreCommand: (c: string) => void; frameIndex: number; project: { frames: unknown[] }; mbStopTween: () => void };
    const add3 = (lab: string, act: () => void) => {
      const b = document.createElement("button");
      b.textContent = lab;
      b.ariaLabel = `v241k-${lab}`;
      b.setAttribute("style", "font:9px monospace;padding:2px;margin:0");
      b.addEventListener("click", act);
      zb.append(b);
    };
    const put = (which: "fit" | "z8" | "half") => {
      void import("../view/phoneView").then((PV) => {
        const a = ed.mbArea();
        if (!a || !ed.mbView) return;
        const dpr = ed.mbDpr();
        ed.mbStopTween();
        const c = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
        ed.mbView =
          which === "fit"
            ? PV.phoneFit(a, 0, dpr)
            : which === "z8"
              ? PV.phoneClamp(PV.viewWithCenterAt({ x: 60 - 160, y: 50 - 120 }, 8, 0, a), a, dpr)
              : PV.phoneClamp(PV.viewFromCenter({ x: c.x + 30, y: c.y - 40 }, PV.phoneFitScale(a, 0) * PV.PHONE_ZOOM_MIN_FRAC, 0), a, dpr);
        ed.mbApplyView(false);
        deps.log(`[V241k dev] put ${which} ${sc.editor.mbDevKeyState()}`.slice(0, 400));
      });
    };
    add3("kfit", () => put("fit"));
    add3("k8", () => put("z8"));
    add3("kh", () => put("half"));
    add3("pg", () => {
      const pic = ed.mbEl.pic;
      if (!pic) return;
      const dpr = window.devicePixelRatio;
      const r0 = pic.getBoundingClientRect();
      const rows: string[] = [];
      let n = 0;
      const tick = () => {
        const r = pic.getBoundingClientRect();
        const cy = (r.top + r.bottom) / 2 - (r0.top + r0.bottom) / 2;
        rows.push(`${((r.top - r0.top) * dpr).toFixed(1)}/${((r.bottom - r0.bottom) * dpr).toFixed(1)}/${(cy * dpr).toFixed(2)}`);
        if (++n < 16) requestAnimationFrame(tick);
        else deps.log(`[V241k pg] dpr=${dpr} anim=${pic.classList.contains("mb-anim-page") ? 1 : 0} top/bottom/center ${rows.join(" ")}`.slice(0, 900));
      };
      ed.runCoreCommand(ed.frameIndex + 1 < ed.project.frames.length ? "frame.next" : "frame.prev");
      requestAnimationFrame(tick);
    });
    // ★V241k (E-6): 口（navigator.audioSession）の有無・type・state と、共有の AudioContext の state・currentTime が進むか・作り直した回数
    add3("aud", () => {
      void Promise.all([import("../ios/audioSession"), import("../../editor/audio"), import("./audProbe")]).then(([AS, AU, AP]) => {
        const ctx = AU.getAudioCtx();
        const t0 = ctx.currentTime;
        setTimeout(() => {
          const ms = (navigator as { mediaSession?: { playbackState?: string; metadata?: { title?: string } | null } }).mediaSession;
          deps.log(AP.audLine("button", (ctx.currentTime - t0).toFixed(2))); // ★V245v
          deps.log(`[V241k aud] session=${AS.audioSessionState()} ctx=${ctx.state} t=${t0.toFixed(2)}→${ctx.currentTime.toFixed(2)} reset=${AS.audioResetLog.n}/${AS.audioResetLog.last} media=${ms ? `${ms.playbackState}/${ms.metadata?.title ?? "-"}` : "none"} vis=${document.visibilityState}`);
        }, 500);
      });
    });
    // ★V245v (部B の (オ)・(カ)・部A の 4): 閉じ始めた直後・あとから作り直して鳴らせるか・わざとメモリを埋める
    // 下の帯は右へはみ出すので、この 5 つは左端の上に別の入れ物で置く
    const va = document.createElement("div");
    va.setAttribute("style", "position:fixed;left:0;top:640px;z-index:9999;display:flex;flex-direction:column;gap:6px;align-items:flex-start");
    va.className = "mb-ui";
    devAppend(va);
    const add4 = (lab: string, act: () => void) => {
      const b = document.createElement("button");
      b.textContent = lab;
      b.ariaLabel = `v245v-${lab}`;
      b.setAttribute("style", "font:13px monospace;padding:6px;margin:0");
      b.addEventListener("click", act);
      va.append(b);
    };
    add4("audo", () => void import("./audProbe").then((AP) => AP.audTestClosing(deps.log)));
    add4("audk", () => void import("./audProbe").then((AP) => AP.audTestResumeLater(deps.log)));
    for (const k of ["js", "gpu", "off"] as const)
      add4(`hog-${k}`, () => void import("./audProbe").then((AP) => {
        const s = AP.audHog(k, deps.log);
        const b = va.querySelector<HTMLElement>('[aria-label="v245v-hog-off"]');
        if (b) b.textContent = `hog-off(${s})`;
      }));
    // ★V241k (部G・調べるだけ): ピクチャーインピクチャーの試し。pip1＝絵の canvas の captureStream を video に流す／pip2＝試しの絵を MP4（音つき）にして video で流す／
    //  bg＝裏にいる間にタイマーと requestAnimationFrame が動くか（裏に回る前に押す・戻ったら記録）
    const pipVideo = (): HTMLVideoElement => {
      document.getElementById("v241k-pip")?.remove();
      const v = document.createElement("video");
      v.id = "v241k-pip";
      v.muted = false;
      v.playsInline = true;
      v.controls = true;
      v.setAttribute("style", "position:fixed;left:8px;bottom:120px;width:160px;height:120px;z-index:80;background:#000");
      devAppend(v);
      return v;
    };
    const tryPip = async (v: HTMLVideoElement, tag: string) => {
      const wv = v as HTMLVideoElement & { webkitSupportsPresentationMode?: (m: string) => boolean; webkitSetPresentationMode?: (m: string) => void; webkitPresentationMode?: string };
      const rows = [`enabled=${(document as { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled ?? "-"}`, `webkitSupports=${wv.webkitSupportsPresentationMode?.("picture-in-picture") ?? "-"}`];
      try {
        await v.play();
        rows.push("play=ok");
      } catch (e) {
        rows.push(`play=${(e as Error).name}`);
      }
      try {
        await (v as HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> }).requestPictureInPicture?.();
        rows.push("requestPiP=ok");
      } catch (e) {
        rows.push(`requestPiP=${(e as Error).name}`);
      }
      try {
        wv.webkitSetPresentationMode?.("picture-in-picture");
        rows.push(`webkitSet=${wv.webkitPresentationMode ?? "-"}`);
      } catch (e) {
        rows.push(`webkitSet=${(e as Error).name}`);
      }
      setTimeout(() => deps.log(`[V241k pip] ${tag} ${rows.join(" ")} mode=${wv.webkitPresentationMode ?? "-"}`), 800);
      v.addEventListener("enterpictureinpicture", () => deps.log(`[V241k pip] ${tag} enter`));
      v.addEventListener("leavepictureinpicture", () => deps.log(`[V241k pip] ${tag} leave`));
      v.addEventListener("webkitpresentationmodechanged", () => deps.log(`[V241k pip] ${tag} mode→${wv.webkitPresentationMode}`));
    };
    add3("pip1", () => {
      const art = document.querySelector(".mb-art") as (HTMLCanvasElement & { captureStream?: (fps: number) => MediaStream }) | null;
      const v = pipVideo();
      try {
        const st = art?.captureStream?.(12);
        if (!st) return deps.log("[V241k pip] pip1 captureStream=none");
        v.srcObject = st;
        void tryPip(v, "pip1");
      } catch (e) {
        deps.log(`[V241k pip] pip1 captureStream=${(e as Error).name}`);
      }
    });
    add3("pip2", () => {
      void (async () => {
        const [{ runMobileExport }, { sampleSource, sampleAudio }, { probeMp4Caps }] = await Promise.all([import("../../mobile/io/exportMobile"), import("./ioCheck"), import("../../mobile/io/mp4Encode")]);
        const caps = await probeMp4Caps(undefined, { fresh: true });
        let buf = new Uint8Array(1 << 20);
        let len = 0;
        const out = {
          tag: "mem",
          async write(pos: number, b: Uint8Array) {
            if (pos + b.length > buf.length) {
              const nb = new Uint8Array(Math.max(buf.length * 2, pos + b.length));
              nb.set(buf.subarray(0, len));
              buf = nb;
            }
            buf.set(b, pos);
            len = Math.max(len, pos + b.length);
          },
          async finish() {
            return len;
          },
          async abort() {},
        };
        const t0 = performance.now();
        const frames = 48;
        try {
          await runMobileExport({ kind: "mp4", src: sampleSource(frames, 12), scale: 2, whiteBg: true, audio: caps.aac ? sampleAudio(frames / 12) : null, cancel: { cancelled: false } }, async () => out);
        } catch (e) {
          return deps.log(`[V241k pip] pip2 export=${(e as { code?: string }).code ?? (e as Error).message}`);
        }
        const ms = performance.now() - t0;
        deps.log(`[V241k pip] pip2 mp4 ${len} B ${ms.toFixed(0)} ms aac=${caps.aac ? 1 : 0}（${frames} コマ×2・5,000 コマの見積り ${((ms / frames) * 5000 / 1000).toFixed(0)} 秒・${((len / frames) * 5000 / 1048576).toFixed(0)} MiB）`);
        const v = pipVideo();
        v.src = URL.createObjectURL(new Blob([buf.subarray(0, len)], { type: "video/mp4" }));
        v.loop = true;
        void tryPip(v, "pip2");
      })();
    });
    // ★V245p (A-214・測るだけ): ピクチャーインピクチャーの試しの続き（V241k では書き出しを待ったあとで「押した中」が切れた）。
    //  pp48／pp500／pp5000（音つき）・ppNA（音なし 48）＝先に MP4 を作って video に入れておく（準備・作る時間と画面が止まった最長を記録）→
    //  ppGo1＝押した中で play() と requestPictureInPicture()／ppGo2＝押した中で webkitSetPresentationMode／ppFs＝全画面（webkitEnterFullscreen）で再生
    //  → ホームへ出る／ppCap＝canvas の captureStream をもう一度／ppInfo＝いまの姿を記録（部A の設定・audioSession・video の状態）
    //  札は専用の帯（画面の中ほど・大きめ）に出す（iPad では下の札の列が画面の端で切れて押せないため）
    const ppBar = document.createElement("div");
    ppBar.id = "v245p-bar";
    ppBar.setAttribute("style", "position:fixed;left:0;right:0;top:34%;z-index:90;display:flex;flex-wrap:wrap;gap:6px;padding:6px;background:rgba(255,255,255,.85)");
    devAppend(ppBar);
    const addP = (lab: string, act: () => void) => {
      const b = document.createElement("button");
      b.textContent = lab;
      b.ariaLabel = `v245p-${lab}`;
      b.setAttribute("style", "font:15px monospace;padding:8px 10px;margin:0");
      b.addEventListener("click", act);
      ppBar.append(b);
    };
    const ppLog = (m: string) => deps.log(`[V245p] ${m}`);
    const ppVideo = (): (HTMLVideoElement & { webkitSupportsPresentationMode?: (m: string) => boolean; webkitSetPresentationMode?: (m: string) => void; webkitPresentationMode?: string; webkitEnterFullscreen?: () => void }) | null =>
      document.getElementById("v245p-pip") as never;
    const ppMake = (): NonNullable<ReturnType<typeof ppVideo>> => {
      document.getElementById("v245p-pip")?.remove();
      const v = document.createElement("video") as NonNullable<ReturnType<typeof ppVideo>>;
      v.id = "v245p-pip";
      v.playsInline = true;
      v.controls = true;
      v.loop = true;
      v.setAttribute("style", "position:fixed;left:8px;bottom:120px;width:200px;height:150px;z-index:80;background:#000");
      let seeks = 0;
      v.addEventListener("seeking", () => ppLog(`seeking #${++seeks} t=${v.currentTime.toFixed(3)}`));
      v.addEventListener("enterpictureinpicture", () => ppLog("enterpictureinpicture"));
      v.addEventListener("leavepictureinpicture", () => ppLog("leavepictureinpicture"));
      v.addEventListener("webkitpresentationmodechanged", () => ppLog(`mode→${v.webkitPresentationMode}`));
      v.addEventListener("pause", () => ppLog(`pause t=${v.currentTime.toFixed(2)} vis=${document.visibilityState}`));
      v.addEventListener("play", () => ppLog(`play vis=${document.visibilityState}`));
      devAppend(v);
      return v;
    };
    const ppPrep = (frames: number, withAudio: boolean, tag: string) => {
      void (async () => {
        const [{ runMobileExport }, { sampleSource, sampleAudio }, { probeMp4Caps }, AS] = await Promise.all([import("../../mobile/io/exportMobile"), import("./ioCheck"), import("../../mobile/io/mp4Encode"), import("../ios/audioSession")]);
        const caps = await probeMp4Caps(undefined, { fresh: true });
        let buf = new Uint8Array(1 << 20);
        let len = 0;
        const out = {
          tag: "mem",
          async write(pos: number, b: Uint8Array) {
            if (pos + b.length > buf.length) {
              const nb = new Uint8Array(Math.max(buf.length * 2, pos + b.length));
              nb.set(buf.subarray(0, len));
              buf = nb;
            }
            buf.set(b, pos);
            len = Math.max(len, pos + b.length);
          },
          async finish() {
            return len;
          },
          async abort() {},
        };
        // 作っている間に画面が止まらないか: requestAnimationFrame の間隔の最長
        let maxGap = 0;
        let last = performance.now();
        let run = true;
        const tick = () => {
          const n = performance.now();
          maxGap = Math.max(maxGap, n - last);
          last = n;
          if (run) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        const fps = 12;
        const t0 = performance.now();
        try {
          await runMobileExport({ kind: "mp4", src: sampleSource(frames, fps), scale: 2, whiteBg: true, audio: withAudio && caps.aac ? sampleAudio(frames / fps) : null, cancel: { cancelled: false } }, async () => out);
        } catch (e) {
          run = false;
          return ppLog(`${tag} export=${(e as { code?: string }).code ?? (e as Error).message}`);
        }
        run = false;
        const ms = performance.now() - t0;
        ppLog(`${tag} 準備 mp4 ${len} B ${ms.toFixed(0)} ms（${frames} コマ・音${withAudio && caps.aac ? "あり" : "なし"}）画面が止まった最長 ${maxGap.toFixed(0)} ms`);
        AS.playbackSession(withAudio);
        const v = ppMake();
        v.src = URL.createObjectURL(new Blob([buf.subarray(0, len)], { type: "video/mp4" }));
        v.load();
        v.addEventListener("loadedmetadata", () => ppLog(`${tag} 読めた ${v.videoWidth}×${v.videoHeight} ${v.duration.toFixed(2)} s`), { once: true });
      })();
    };
    // ★V245e (部E): requestAnimationFrame の間隔を測り続ける（ライブラリで再生を始めて窓用の MP4 を作っている間のつっかえを数にする・確かめ画面の印のビルドだけ）。
    //  もう一度押すと止める。100ms 以上の間が空いたらその場で 1 行・1 秒ごとにその間の最長を 1 行。時刻は Date.now（端末のログと並べる）
    let rafRun = false;
    addP("rafmon", () => {
      if (rafRun) {
        rafRun = false;
        return ppLog("[V245e raf] stop");
      }
      rafRun = true;
      ppLog(`[V245e raf] start t=${Date.now()}`);
      let last = performance.now();
      let winMax = 0;
      let winAt = last;
      let allMax = 0;
      const tick = () => {
        const n = performance.now();
        const gap = n - last;
        last = n;
        winMax = Math.max(winMax, gap);
        allMax = Math.max(allMax, gap);
        if (gap >= 100) ppLog(`[V245e raf] GAP ${gap.toFixed(0)} ms t=${Date.now()}`);
        if (n - winAt >= 1000) {
          ppLog(`[V245e raf] win max=${winMax.toFixed(0)} ms all=${allMax.toFixed(0)} ms t=${Date.now()}`);
          winMax = 0;
          winAt = n;
        }
        if (rafRun) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    // ★V245e (部E・V245r 部F): ホームへ出ただけで自動で窓になるか（確かめ画面の印のビルドだけ・製品には入れない）。先に pp48 で <video> を用意してから押す。
    //  af1＝見えない <video>（opacity 0・1px）を流す／af2＝af1 に autopictureinpicture／af3＝見える大きさ（200×150）に autopictureinpicture／af4＝見える大きさで印なし。
    //  押したら play()。そのあとホームへ出る → 窓が出たかは目で・enterpictureinpicture・webkitpresentationmodechanged・visibilitychange を記録に残す。
    const afGo = (tag: string, hidden: boolean, auto: boolean) => {
      const v = ppVideo();
      if (!v) return ppLog(`${tag} video なし（先に pp48）`);
      v.setAttribute("style", hidden ? "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;z-index:80" : "position:fixed;left:8px;bottom:120px;width:200px;height:150px;z-index:80;background:#000");
      if (auto) {
        v.setAttribute("autopictureinpicture", "");
        (v as unknown as { autoPictureInPicture?: boolean }).autoPictureInPicture = true;
      } else {
        v.removeAttribute("autopictureinpicture");
        (v as unknown as { autoPictureInPicture?: boolean }).autoPictureInPicture = false;
      }
      v.muted = false;
      if (!(v as unknown as { _afVis?: boolean })._afVis) {
        (v as unknown as { _afVis?: boolean })._afVis = true;
        document.addEventListener("visibilitychange", () => ppLog(`${tag} visibilitychange=${document.visibilityState} mode=${v.webkitPresentationMode ?? "-"} paused=${v.paused}`));
      }
      void v.play().then(
        () => ppLog(`${tag} play=ok hidden=${hidden} auto=${auto} mode=${v.webkitPresentationMode ?? "-"}`),
        (e: Error) => ppLog(`${tag} play=${e.name}`)
      );
    };
    addP("af1", () => afGo("af1", true, false));
    addP("af2", () => afGo("af2", true, true));
    addP("af3", () => afGo("af3", false, true));
    addP("af4", () => afGo("af4", false, false));
    addP("pp48", () => ppPrep(48, true, "pp48"));
    addP("pp500", () => ppPrep(500, true, "pp500"));
    addP("pp5000", () => ppPrep(5000, true, "pp5000"));
    addP("ppNA", () => ppPrep(48, false, "ppNA"));
    addP("ppGo1", () => {
      const v = ppVideo();
      if (!v) return ppLog("go1 video なし（先に準備）");
      const rows: string[] = [];
      // ★押した中で同期に呼ぶ（await で挟まない）
      const p1 = v.play().then(() => rows.push("play=ok"), (e: Error) => rows.push(`play=${e.name}`));
      const p2 = (v as unknown as { requestPictureInPicture?: () => Promise<unknown> }).requestPictureInPicture?.().then(() => rows.push("requestPiP=ok"), (e: Error) => rows.push(`requestPiP=${e.name}`));
      void Promise.all([p1, p2]).then(() => setTimeout(() => ppLog(`go1 ${rows.join(" ")} mode=${v.webkitPresentationMode ?? "-"} pipEl=${(document as { pictureInPictureElement?: unknown }).pictureInPictureElement ? 1 : 0}`), 800));
    });
    addP("ppGo2", () => {
      const v = ppVideo();
      if (!v) return ppLog("go2 video なし（先に準備）");
      const rows: string[] = [`supports=${v.webkitSupportsPresentationMode?.("picture-in-picture") ?? "-"}`];
      void v.play().then(() => rows.push("play=ok"), (e: Error) => rows.push(`play=${e.name}`));
      try {
        v.webkitSetPresentationMode?.("picture-in-picture");
        rows.push("set=called");
      } catch (e) {
        rows.push(`set=${(e as Error).name}`);
      }
      setTimeout(() => ppLog(`go2 ${rows.join(" ")} mode=${v.webkitPresentationMode ?? "-"}`), 800);
    });
    addP("ppFs", () => {
      const v = ppVideo();
      if (!v) return ppLog("fs video なし（先に準備）");
      void v.play().catch((e: Error) => ppLog(`fs play=${e.name}`));
      try {
        v.webkitEnterFullscreen?.();
        ppLog("fs webkitEnterFullscreen called");
      } catch (e) {
        ppLog(`fs ${(e as Error).name}`);
      }
      setTimeout(() => ppLog(`fs mode=${v.webkitPresentationMode ?? "-"} fullscreen=${(v as unknown as { webkitDisplayingFullscreen?: boolean }).webkitDisplayingFullscreen ? 1 : 0}`), 1000);
    });
    addP("ppCap", () => {
      const art = document.querySelector(".mb-art") as (HTMLCanvasElement & { captureStream?: (fps: number) => MediaStream }) | null;
      const v = ppMake();
      const rows: string[] = [`supports=${v.webkitSupportsPresentationMode?.("picture-in-picture") ?? "-"}`];
      try {
        const st = art?.captureStream?.(12);
        if (!st) return ppLog("cap captureStream=none");
        v.srcObject = st;
      } catch (e) {
        return ppLog(`cap captureStream=${(e as Error).name}`);
      }
      // 押した中で呼ぶ（play → requestPictureInPicture を同期に）
      const p1 = v.play().then(() => rows.push("play=ok"), (e: Error) => rows.push(`play=${e.name}`));
      const p2 = (v as unknown as { requestPictureInPicture?: () => Promise<unknown> }).requestPictureInPicture?.().then(() => rows.push("requestPiP=ok"), (e: Error) => rows.push(`requestPiP=${e.name}`));
      void Promise.all([p1, p2]).then(() => setTimeout(() => ppLog(`cap ${rows.join(" ")} mode=${v.webkitPresentationMode ?? "-"}`), 800));
    });
    addP("ppInfo", () => {
      const v = ppVideo();
      const as = (navigator as { audioSession?: { type?: string; state?: string } }).audioSession;
      ppLog(`info probe=${JSON.stringify((window as { __maPipProbe?: unknown }).__maPipProbe ?? null)} audioSession=${as ? `${as.type}/${as.state}` : "none"} pipEnabled=${(document as { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled ?? "-"} vis=${document.visibilityState}` +
        (v ? ` video t=${v.currentTime.toFixed(2)} paused=${v.paused ? 1 : 0} mode=${v.webkitPresentationMode ?? "-"} size=${v.videoWidth}×${v.videoHeight} supports=${v.webkitSupportsPresentationMode?.("picture-in-picture") ?? "-"}` : " video=なし"));
    });
    add3("bg", () => {
      let ticks = 0;
      let raf = 0;
      const iv = window.setInterval(() => ticks++, 100);
      const loop = () => {
        raf++;
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
      let hidAt = 0;
      let t0 = 0;
      let r0 = 0;
      const onVis = () => {
        if (document.visibilityState === "hidden") {
          hidAt = performance.now();
          t0 = ticks;
          r0 = raf;
        } else if (hidAt) {
          deps.log(`[V241k bg] hidden ${((performance.now() - hidAt) / 1000).toFixed(1)} s: timer ${ticks - t0}・raf ${raf - r0}（PiP=${document.getElementById("v241k-pip") ? 1 : 0}）`);
          document.removeEventListener("visibilitychange", onVis);
          clearInterval(iv);
        }
      };
      document.addEventListener("visibilitychange", onVis);
      deps.log("[V241k bg] armed");
    });
  }
  // ★V222 (■6): 部品の矩形を記録へ書く（UI テストが名前で探すと止まるので、記録から読む）と、描く画面が読む大きさを替える（区分の切り替え・案内）
  const lay = document.createElement("button");
  lay.textContent = "lay";
  lay.ariaLabel = "v222-lay";
  lay.setAttribute("style", "font:9px monospace;padding:2px;margin:0");
  lay.addEventListener("click", () => {
    // 記録の 1 行は短く切られるので、部品ごとに分けて書く
    const parts = `win=${window.innerWidth}x${window.innerHeight} ${sc.editor.mbDebugLayout()}`.split(" ");
    for (let i = 0; i < parts.length; i += 3) deps.log(`[V222 dev] layout ${parts.slice(i, i + 3).join(" ")}`);
  });
  zb.append(lay);
  for (const [lab, w, hh] of [["s743", 743, 1133], ["s790", 790, 834], ["s560", 560, 800], ["s1000", 1000, 480], ["k810", 1080, 810], ["k744", 1133, 744], ["k730", 1194, 730], ["k720", 1194, 720], ["s0", 0, 0]] as const) {
    const b = document.createElement("button");
    b.textContent = lab;
    b.ariaLabel = `v222-${lab}`;
    b.setAttribute("style", "font:9px monospace;padding:2px;margin:0");
    b.addEventListener("click", () => mbDevSetScreen(w || null, hh || null));
    zb.append(b);
  }
  // ★V225 (■6・C16): キーボードとホイールのつなぎを WebKit の中で見る（★合成の出来事＝本物のキーではない。本物のキーボードとトラックパッドは
  //  協力者の iPad で見る）。1 つずつ送って、そのあとのツール・再生・倍率を記録へ
  const synth = document.createElement("button");
  synth.textContent = "keys";
  synth.ariaLabel = "v225-keys";
  synth.setAttribute("style", "font:9px monospace;padding:2px;margin:0");
  synth.addEventListener("click", () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const key = (type: string, code: string, k: string, o: KeyboardEventInit = {}) => window.dispatchEvent(new KeyboardEvent(type, { code, key: k, bubbles: true, cancelable: true, ...o }));
    const tap = async (code: string, k: string, o: KeyboardEventInit = {}, hold = 30) => {
      key("keydown", code, k, o);
      await wait(hold);
      key("keyup", code, k, o);
      await wait(120);
      deps.log(`[V225 dev] synth ${code}${o.metaKey ? "+meta" : ""}${o.shiftKey ? "+shift" : ""} tool=${sc.editor.mbDevTool()} ${sc.editor.mbDevKeyState()} settings=${sc.settingsShown() ? 1 : 0}`);
    };
    void (async () => {
      await tap("KeyB", "b");
      await tap("KeyE", "e");
      await tap("KeyH", "h");
      await tap("KeyP", "p");
      await tap("BracketRight", "]");
      await tap("BracketLeft", "[");
      await tap("Space", " ");
      await tap("Space", " ");
      await tap("Space", " ", {}, 400);
      await tap("Equal", "=", { metaKey: true });
      await wait(300);
      await tap("Minus", "-", { metaKey: true });
      await wait(300);
      await tap("Comma", ",", { metaKey: true });
      await tap("KeyB", "b");
      await tap("Escape", "Escape");
      await tap("KeyB", "b");
      // ホイール: ⌘（Ctrl）＋スクロールで拡大 → 0.22 秒で寄る → 2 本指のスクロールで動かす → 寄る
      const cv = document.querySelector(".mb-stage") as HTMLElement;
      const wheel = (o: WheelEventInit) => cv.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: 600, clientY: 380, ...o }));
      for (let i = 0; i < 6; i++) wheel({ ctrlKey: true, deltaY: -10 });
      deps.log(`[V225 dev] synth wheel-zoom live ${sc.editor.mbDevKeyState()}`);
      await wait(500);
      deps.log(`[V225 dev] synth wheel-zoom settled ${sc.editor.mbDevKeyState()}`);
      for (let i = 0; i < 4; i++) wheel({ deltaX: 20, deltaY: 30 });
      await wait(500);
      deps.log(`[V225 dev] synth wheel-pan settled ${sc.editor.mbDevKeyState()}`);
      for (let i = 0; i < 12; i++) wheel({ ctrlKey: true, deltaY: 30 });
      await wait(500);
      deps.log(`[V225 dev] synth wheel-out settled ${sc.editor.mbDevKeyState()}`);
      for (let i = 0; i < 4; i++) wheel({ deltaX: 20, deltaY: 30 });
      await wait(500);
      deps.log(`[V225 dev] synth wheel-pan-at-fit ${sc.editor.mbDevKeyState()}`);
      const done = document.createElement("div");
      done.ariaLabel = "v225-keys-done";
      done.setAttribute("style", "position:fixed;left:4px;top:14px;font:10px monospace;z-index:60;opacity:.6");
      done.textContent = "keys-done";
      devAppend(done);
    })();
  });
  zb.append(synth);
  devAppend(zb);
  // ★V223 (■6): 本物のタッチの記録（1 回の接触ごとに、出来事の数と列・取り上げられたか・入れ物の送りを記録へ 1 行。作品の中身は書かない）
  const ptr = new Map<number, { seq: string; n: Record<string, number>; x0: number; y0: number }>();
  const onPtr = (e: PointerEvent) => {
    const k = e.type === "pointerdown" ? "d" : e.type === "pointermove" ? "m" : e.type === "pointerup" ? "u" : "c";
    let r = ptr.get(e.pointerId);
    if (k === "d" || !r) {
      r = { seq: "", n: { d: 0, m: 0, u: 0, c: 0 }, x0: Math.round(e.clientX), y0: Math.round(e.clientY) };
      ptr.set(e.pointerId, r);
    }
    r.n[k]++;
    if (r.seq.length < 40 && !(k === "m" && r.seq.endsWith("mmm"))) r.seq += k;
    if (k !== "u" && k !== "c") return;
    ptr.delete(e.pointerId);
    const line = `ptr down=${r.x0},${r.y0} end=${Math.round(e.clientX)},${Math.round(e.clientY)} d=${r.n.d} m=${r.n.m} u=${r.n.u} cancel=${r.n.c} seq=${r.seq}`;
    setTimeout(() => {
      if (currentScreen() !== sc) return;
      deps.log(`[V223 dev] ${line}`);
      deps.log(`[V223 dev] after ${sc.editor.mbDebugTouch()}`);
    }, 900);
  };
  for (const ty of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) window.addEventListener(ty, onPtr as EventListener, true);
  // ★V225 (■6・C16): ハードウェアキーボードの記録（どの code で来たか・修飾キー。打った字そのものは決まった英数字と記号だけ）と、
  //  ペンのダブルタップの受け口が付いているか
  const onKey = (e: KeyboardEvent) => {
    if (e.type !== "keydown") return;
    // 入力欄（名前の欄など）に打っている間は書かない（打った字＝作品名が記録に残る＝W-10）
    const tg = e.target as HTMLElement | null;
    if (tg && (tg.tagName === "INPUT" || tg.tagName === "TEXTAREA" || tg.isContentEditable)) return;
    const safe = (x: string) => (/^[A-Za-z0-9]{1,20}$/.test(x) ? x : x.length === 1 ? `U${x.charCodeAt(0).toString(16)}` : "other");
    deps.log(`[V225 dev] key code=${safe(e.code)} key=${safe(e.key)} c=${e.ctrlKey ? 1 : 0} m=${e.metaKey ? 1 : 0} s=${e.shiftKey ? 1 : 0} a=${e.altKey ? 1 : 0} rep=${e.repeat ? 1 : 0} tool=${sc.editor.mbDevTool()}`);
  };
  window.addEventListener("keydown", onKey, true);
  deps.log(`[V225 dev] pencil-attached=${sc.editor.mbPencilAttached() ? 1 : 0}`);
  const tick = () => {
    if (currentScreen() !== sc) {
      window.removeEventListener("keydown", onKey, true);
      el.remove();
      zb.remove();
      for (const ty of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) window.removeEventListener(ty, onPtr as EventListener, true);
      return;
    }
    const st = sc.editor.mbStats;
    el.textContent = `r${st.repaints} o${st.overlayPaints}`;
    el.ariaLabel = `v221-repaints ${st.repaints} ${st.overlayPaints} win=${window.innerWidth}x${window.innerHeight} dpr=${window.devicePixelRatio} ${sc.editor.mbDebugLayout()}`;
    setTimeout(tick, 500);
  };
  tick();
}
