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

/** ★V227 (X-1): 開発用の札は、箱が出ている間も押せるまま（箱の写しと当たりを数えるため） */
function devAppend(el: HTMLElement): void {
  keepLive(el);
  document.body.append(el);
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
  const placeBox = () => box.setAttribute("style", `position:fixed;left:60px;${window.innerWidth < 600 && window.innerHeight > window.innerWidth ? "bottom:calc(env(safe-area-inset-bottom, 0px) + 2px)" : "top:0"};display:flex;gap:2px;z-index:60;opacity:.5`);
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
  // ★V241g (D-M3-30): 作品の札を長押しして運ぶ（本物の出来事の道＝globalInput → bindHold → dragStart・dragMove・dragEnd）。
  //  シミュレーターの指は長押しのまま止めておけないので、確かめ画面の印のビルドだけ、出来事を組んで流す。
  //  drag＝運び始めて 8 秒止める（写しのため）→ やめる（pointercancel＝何もしない）／dragmv＝落とし先の一覧の別のアルバムへ運んで離す（移る）／
  //  dragout＝運び始めた所で離す（一覧の外＝何もしない）
  add("drag", () => void devDrag(d, "hold"));
  add("dragmv", () => void devDrag(d, "move"));
  add("dragout", () => void devDrag(d, "out"));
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
