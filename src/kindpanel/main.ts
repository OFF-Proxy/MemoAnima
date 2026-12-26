// ★V244b (A-226・REQ_pc_next §9-1 の 4〜7): トーンとペンの種類の別ウィンドウの頁。
//  - メモアニマの窓（main）が送る写し（KindSnap）を、並べた列と同じ形（.kindpanel・.kp-*・.tex.kp-list）で描くだけ。作品にも設定にも触らない
//  - 押したら main へ知らせる（KindAct）。選ぶ・切り替える手続きは main が右の列と同じ物を呼び、そのあと写しを送り直す
//  - キーは main へ渡す（Tab と、ボタンの上の Enter・Space だけはこの窓で使う）。main は受けたキーを自分の窓のキーとして流し、フォーカスを戻す
//  - 字・柄・アイコンは写しで受け取る（この頁は辞書と描く画面の部品を読まない＝束を小さく保つ）。見本の描き方だけは kindShared.ts の同じ関数
import { emitTo, listen } from "@tauri-apps/api/event";
import {
  paintDotPreview,
  customChipColor,
  toneBitAt,
  KP_STATE,
  KP_ACT,
  TONE_CHIP_PANEL_CSS,
  CUSTOM_CHIP_CSS,
  type KindAct,
  type KindSnap,
} from "../editor/kindShared";

const root = document.getElementById("kp-win") as HTMLElement;
const titleEl = root.querySelector(".kp-title") as HTMLElement;
const dockBtn = root.querySelector(".kp-dockback") as HTMLButtonElement;
const closeBtn = root.querySelector(".kp-close") as HTMLButtonElement;
const body = root.querySelector(".kp-body") as HTMLElement;
const list = root.querySelector(".kp-list") as HTMLElement;
const nameEl = root.querySelector(".kp-name") as HTMLElement;

let snap: KindSnap | null = null;
/** 描き直す見本（密度が変わったら全部） */
let paints: (() => void)[] = [];

function send(a: KindAct) {
  void emitTo("main", KP_ACT, a).catch(() => {});
}

function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function setLabel(el: HTMLElement, iconSvg: string, label: string) {
  // 右の列の setIconLabel と同じ形（<span class="btn-ic">svg</span>名前）。svg は main が src/icons から作った字
  el.innerHTML = `<span class="btn-ic">${iconSvg}</span>`;
  el.append(document.createTextNode(label));
}

function note(text: string) {
  const p = document.createElement("p");
  p.className = "tone-note";
  p.textContent = text;
  list.appendChild(p);
}

function ditherRow(s: KindSnap) {
  if (s.dither === null) return;
  const row = document.createElement("div");
  row.className = "tone-dither";
  row.title = s.texts.ditherTitle;
  const sw = document.createElement("div");
  sw.className = "sw2" + (s.dither ? " on" : "");
  const lab = document.createElement("span");
  lab.className = "tog";
  setLabel(lab, s.icons.dither, s.texts.dither);
  row.append(sw, lab);
  row.addEventListener("click", () => send({ a: "dither" }));
  list.appendChild(row);
}

function customSection(s: KindSnap) {
  const empty = s.customs.length === 0;
  const head = document.createElement("div");
  head.className = "tone-custom-head" + (empty ? " empty" : "");
  head.textContent = s.texts.customHead;
  list.appendChild(head);
  if (empty) {
    note(s.texts.customEmpty);
    return;
  }
  if (s.mode === "pen") ditherRow(s);
  if (s.customColor !== null) {
    const row = document.createElement("div");
    row.className = "tone-colormode";
    const sw = document.createElement("div");
    sw.className = "sw2" + (s.customColor ? " on" : "");
    const lab = document.createElement("span");
    lab.className = "tog";
    setLabel(lab, s.icons.palette, s.texts.customColor);
    row.append(sw, lab);
    row.addEventListener("click", () => send({ a: "customColor" }));
    list.appendChild(row);
  }
  const box = document.createElement("div");
  box.className = "tone-customs";
  list.appendChild(box);
  for (const c of s.customs) {
    const d = document.createElement("button");
    d.type = "button";
    d.className = "tone-btn custom" + (c.on ? " on" : "");
    d.title = c.title;
    d.setAttribute("aria-label", c.title);
    const cv = document.createElement("canvas");
    const paint = () => paintDotPreview(cv, CUSTOM_CHIP_CSS, (x, y) => customChipColor(c, x, y));
    paints.push(paint);
    paint();
    d.appendChild(cv);
    d.addEventListener("click", () => send({ a: "custom", key: c.key }));
    d.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      send({ a: "customDelete", id: c.id });
    });
    box.appendChild(d);
  }
}

function render() {
  const s = snap;
  if (!s) return;
  const de = document.documentElement;
  if (s.theme === "dark") de.setAttribute("data-theme", "dark");
  else de.removeAttribute("data-theme");
  de.lang = s.lang;
  document.title = s.title;
  root.setAttribute("aria-label", s.title);
  titleEl.textContent = s.title;
  dockBtn.textContent = s.texts.dock;
  dockBtn.title = s.texts.dockTitle;
  closeBtn.innerHTML = s.icons.close;
  closeBtn.title = s.texts.close;
  closeBtn.setAttribute("aria-label", s.texts.close);
  const top = body.scrollTop;
  paints = [];
  list.innerHTML = "";
  if (s.mode === "none") {
    list.classList.remove("tonegrid");
    const m = document.createElement("p");
    m.className = "kp-none";
    m.textContent = s.texts.noneMsg;
    list.appendChild(m);
  } else if (s.tones) {
    list.classList.add("tonegrid");
    if (s.mode === "eraser") note(s.texts.eraserHint);
    ditherRow(s);
    const ink = cssVar("--ink", "#2c2621");
    const paper = cssVar("--panel", "#ffffff");
    for (const tone of s.tones) {
      const d = document.createElement("button");
      d.type = "button";
      d.className = "tone-btn" + (tone.on ? " on" : "");
      d.title = tone.name;
      d.setAttribute("aria-label", tone.name);
      const cv = document.createElement("canvas");
      const bits = tone.bits;
      const paint = () => paintDotPreview(cv, TONE_CHIP_PANEL_CSS, (x, y) => (toneBitAt(bits, x, y) ? ink : paper));
      paints.push(paint);
      paint();
      d.appendChild(cv);
      d.addEventListener("click", () => send({ a: "tone", id: tone.id }));
      list.appendChild(d);
    }
    customSection(s);
  } else {
    list.classList.remove("tonegrid");
    for (const p of s.pens ?? []) {
      const d = document.createElement("button");
      d.type = "button";
      d.className = "tx" + (p.on ? " on" : "");
      d.title = p.name;
      d.setAttribute("aria-label", p.name);
      d.textContent = p.name;
      d.addEventListener("click", () => send({ a: "pen", key: p.key }));
      list.appendChild(d);
    }
    customSection(s);
  }
  body.scrollTop = top; // 選び直しで一覧を作り直しても、送った位置はそのまま
  showName(null);
}

function showName(hover: string | null) {
  nameEl.textContent = hover ?? snap?.selectedName ?? "";
}
const nameOf = (x: EventTarget | null) => {
  const b = x instanceof Element ? (x.closest(".kp-list button") as HTMLElement | null) : null;
  return b ? b.getAttribute("aria-label") || b.title : null;
};
root.addEventListener("pointerover", (e) => showName(nameOf(e.target)));
root.addEventListener("pointerleave", () => showName(null));
root.addEventListener("focusin", (e) => showName(nameOf(e.target)));

dockBtn.addEventListener("click", () => send({ a: "dock" }));
closeBtn.addEventListener("click", () => send({ a: "close" }));

// 右クリックの標準のメニュー（戻る・再読み込み・印刷…）は出さない（メモアニマの窓と同じ）
window.addEventListener("contextmenu", (e) => e.preventDefault());

// キー（§9-1 の 6）: Tab と、ボタンの上の Enter・Space はこの窓で使う（押す＝選ぶ）。ほかはメモアニマの窓へ渡す（ブラウザの既定の動き＝再読み込みなどもしない）
function ownKey(e: KeyboardEvent): boolean {
  if (e.key === "Tab") return true;
  const onButton = e.target instanceof Element && !!e.target.closest("button");
  return onButton && (e.key === "Enter" || e.key === " ") && !e.ctrlKey && !e.metaKey && !e.altKey;
}
for (const type of ["keydown", "keyup"] as const)
  window.addEventListener(
    type,
    (e) => {
      if (e.isComposing || ownKey(e)) return;
      e.preventDefault();
      send({ a: "key", type, key: e.key, code: e.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, repeat: e.repeat });
    },
    true
  );
// 密度が変わったら（別の倍率の画面へ動かした）見本を描き直す。1 ドット＝物理の画素の整数で描いているので
let dprMq: MediaQueryList | null = null;
function armDpr() {
  dprMq?.removeEventListener("change", onDpr);
  dprMq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  dprMq.addEventListener("change", onDpr);
}
function onDpr() {
  armDpr();
  for (const p of paints) p();
}
armDpr();
new ResizeObserver(() => {
  if (!dprMq?.matches) onDpr();
}).observe(document.documentElement);

void listen<unknown>(KP_STATE, (e) => {
  const v = e.payload as KindSnap | null;
  if (!v || v.v !== 1 || typeof v.title !== "string") return;
  snap = v;
  render();
})
  .then(() => send({ a: "ready" }))
  .catch(() => {});
