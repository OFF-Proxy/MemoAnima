// V231 (部C・C-4・REQ_mobile_m4_io.md §2・REQ_image_import_crop.md・REQ_image_import_guard.md): 描く画面の「その他」の［画像］。
// 写真から（権限の要らない形）・ファイルから → PC と同じ取り込みの部品（imageConvert.ts の convertToProject）→ コアの配置の口
// （1 枚＝placeConvertedImage〔浮かせて変形で置く〕・2 枚以上＝placeConvertedFrames〔今のコマの後ろに連番のコマ〕）。
// ★部品は今ある確認の箱（openDialog）と区切りのボタン。モードとおさめ方・紙の色を透明にするを選び、1 枚目の見本を出す。
// ★門番は PC と同じ（64MiB を超える画像は読まない・長辺 4096 に縮めてから変換）。読めない画像は飛ばして知らせる。
// ★記録に名前・パス・中身を書かない（W-10）。
// ★V245v (A-267): 読んだらすぐ縮めて、おさめ方ごとの画素だけを持つ（shrinkForConvert）。元の大きさの画素は持ち続けない。
import { ioLock } from "../../mobile/io/ioLock";
import "../io.css";
import { t } from "../../i18n";
import { mt } from "../i18n";
import { h, btn, txt } from "../ui/dom";
import { openDialog, toast } from "../ui/dialogs";
import { io, dropTooBig } from "../library/ioSheets";
import { IoRefusal, type InItem, type IoPort } from "../../mobile/ioPort";
import { convertToProject, frameToRgba, prepareCanvas, canvasPlacement, DEFAULT_CONVERT, createCropController, CROP_ZOOM_STEPS, type ConvertOptions, type SourceImage } from "../../editor/imageConvert";
import { W, H } from "../../editor/model";
import { resetSharedAudio } from "../ios/audioSession";
import type { Project } from "../../editor/model";

/** PC と同じ門番（REQ_image_import_guard §6） */
export const IMAGE_MAX_BYTES = 64 * 1024 * 1024;
const IMAGE_KINDS = new Set(["png", "jpeg", "heic"]);

/** ★V250a: 画素を持たずに一時の場所に残している画像 */
interface Later {
  tag: string;
  size: number;
}

export interface ImagePlaceTarget {
  placeConvertedImage(src: Project, transparentPaper: boolean): void;
  placeConvertedFrames(src: Project, transparentPaper: boolean): Promise<unknown> | unknown;
  log(line: string): void;
  /** ★V250a: 画像を読み直す間は触らせない（描く画面の「◯◯しています」）。ほかの重い操作の最中なら実行せず undefined */
  busy<T>(fn: () => Promise<T>): Promise<T | undefined>;
}

/** ★V245v: 変換の最初の段（おさめ方で 320×240 へ縮める）を先に済ませた画素。結果は元の画素から変換するのと 1 画素も変わらない
 *  （この箱で変えられるのはモード・おさめ方・透明だけ＝明るさ・コントラスト・倍率・位置は既定のまま）。
 *  「全体を入れる」は置いた所だけを切り出して持つ（余白まで持つと、余白が絵になる） */
export interface Shrunk {
  cover: SourceImage;
  contain: SourceImage;
  /** ★V245y: 取り込む範囲を指で調整するための縮めた元の絵（imageCrop.ts）。調整しなければ使わない */
  raw?: SourceImage;
}

export function shrinkForConvert(img: SourceImage): Shrunk {
  const cover = prepareCanvas(img, { ...DEFAULT_CONVERT, fit: "cover" });
  const full = prepareCanvas(img, { ...DEFAULT_CONVERT, fit: "contain" });
  const p = canvasPlacement(img.w, img.h, "contain");
  const data = new Uint8ClampedArray(p.dw * p.dh * 4);
  for (let y = 0; y < p.dh; y++) {
    const from = ((p.dy0 + y) * full.w + p.dx0) * 4;
    data.set(full.data.subarray(from, from + p.dw * 4), y * p.dw * 4);
  }
  return { cover, contain: { w: p.dw, h: p.dh, data } };
}

/** ★V250a: 調整した範囲で 320×240 に置いたときの「置いた所」だけの画素。これを元にすると（倍率と位置は既定で）変換の結果は 1 画素も変わらない
 *  （切り出した絵は、枠と同じか小さい幅か高さを持つので、もう一度置くと同じ大きさで真ん中に来る）。2 枚目から後ろの画像を置くときに使う */
export function placedCrop(img: SourceImage, o: ConvertOptions): SourceImage {
  const full = prepareCanvas(img, o);
  const p = canvasPlacement(img.w, img.h, o.fit, o.zoom, o.center);
  const x0 = Math.max(0, p.dx0);
  const y0 = Math.max(0, p.dy0);
  const w = Math.min(W, p.dx0 + p.dw) - x0;
  const hh = Math.min(H, p.dy0 + p.dh) - y0;
  const data = new Uint8ClampedArray(w * hh * 4);
  for (let y = 0; y < hh; y++) {
    const from = ((y0 + y) * full.w + x0) * 4;
    data.set(full.data.subarray(from, from + w * 4), y * w * 4);
  }
  return { w, h: hh, data };
}

// ─── ★V245y: 取り込む範囲を指で調整する（PC の V179 と同じ決まり＝createCropController）。1 本指で動かす・2 本指かつまみで倍率（×4 まで）・位置を戻す ───
const CROP_MOBILE_MAX = 4;
const STEPS = CROP_ZOOM_STEPS.filter((z) => z <= CROP_MOBILE_MAX);

/** 範囲を動かした（出発点でない）か */
function cropAdjusted(o: ConvertOptions): boolean {
  return (o.zoom ?? 1) > 1 || (!!o.center && (o.center.x !== 0.5 || o.center.y !== 0.5));
}

function canvasOf(img: SourceImage, w: number, hh: number): HTMLCanvasElement {
  const full = document.createElement("canvas");
  full.width = img.w;
  full.height = img.h;
  full.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.w, img.h), 0, 0);
  if (w === img.w && hh === img.h) return full;
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = hh;
  const cx = cv.getContext("2d")!;
  cx.imageSmoothingQuality = "high";
  cx.drawImage(full, 0, 0, w, hh);
  full.width = full.height = 0;
  return cv;
}

/** 調整のために持ち続ける元の絵: 枠（320×240）を覆う大きさの CROP_MOBILE_MAX 倍まで縮める（1 枚 5MB ほど）。
 *  ★V250a: 持ち続けるのは 1 枚目（見本）だけ。2 枚目から後ろは、範囲を調整したときに置くところで読み直す（下の placedSources） */
function cropSource(img: SourceImage): SourceImage {
  const k = Math.min(1, Math.max(W / img.w, H / img.h) * CROP_MOBILE_MAX);
  if (k >= 1) return img;
  const w = Math.max(1, Math.round(img.w * k));
  const hh = Math.max(1, Math.round(img.h * k));
  const cv = canvasOf(img, w, hh);
  const data = cv.getContext("2d")!.getImageData(0, 0, w, hh).data;
  cv.width = cv.height = 0;
  return { w, h: hh, data };
}

function cropBlock(o: ConvertOptions, img: SourceImage, cv: HTMLCanvasElement, convert: () => void): { el: HTMLElement; setFit: (fit: ConvertOptions["fit"]) => void; close: () => void } {
  const raw = canvasOf(img, img.w, img.h);
  const hint = txt("mb-io-hint", "");
  const num = txt("mb-range-num mb-num", "");
  const range = document.createElement("input");
  range.type = "range";
  range.min = "0";
  range.max = String(STEPS.length - 1);
  range.value = "0";
  range.className = "mb-range";
  range.ariaLabel = t("img.zoom.label");
  const sync = () => {
    const i = ctl.zoomIndex();
    range.value = String(i);
    num.textContent = `×${STEPS[i]}`;
    const p = ctl.placement();
    hint.textContent = p.movableX || p.movableY ? t("img.drag.hint") : t("img.dragZoom.hint");
  };
  const ctl = createCropController(o, {
    image: () => img,
    drawRaw() {
      const cx = cv.getContext("2d")!;
      const p = canvasPlacement(img.w, img.h, o.fit, o.zoom, o.center);
      cx.fillStyle = o.paper;
      cx.fillRect(0, 0, W, H);
      cx.imageSmoothingEnabled = p.dw <= img.w;
      cx.drawImage(raw, p.dx0, p.dy0, p.dw, p.dh);
    },
    convert,
    sync,
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (x) => window.clearTimeout(x as number),
  });
  const zoomTo = (i: number, anchor?: { x: number; y: number }) => ctl.zoomTo(Math.min(STEPS.length - 1, i), anchor);
  range.addEventListener("input", () => {
    ctl.gate.slideStart();
    zoomTo(Number(range.value));
  });
  range.addEventListener("change", () => ctl.gate.slideEnd());

  // プレビューの上の指: 1 本は動かす・2 本は真ん中を動かしながら間の長さの比で倍率の段を選ぶ
  cv.classList.add("mb-io-crop");
  const fingers = new Map<number, { x: number; y: number }>();
  let pinch: { dist: number; zoom: number } | null = null;
  const at = (e: PointerEvent) => {
    const r = cv.getBoundingClientRect();
    return { x: ((e.clientX - r.left - cv.clientLeft) * W) / cv.clientWidth, y: ((e.clientY - r.top - cv.clientTop) * H) / cv.clientHeight };
  };
  const mid = () => {
    const [a, b] = [...fingers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, dist: Math.hypot(a.x - b.x, a.y - b.y) };
  };
  cv.addEventListener("pointerdown", (e) => {
    if (fingers.size >= 2) return;
    e.preventDefault();
    try {
      cv.setPointerCapture(e.pointerId);
    } catch {
      // 捕まえられなくても続ける
    }
    fingers.set(e.pointerId, at(e));
    ctl.gate.dragStart(0);
    pinch = fingers.size === 2 ? { dist: Math.max(1, mid().dist), zoom: STEPS[ctl.zoomIndex()] } : null;
  });
  cv.addEventListener("pointermove", (e) => {
    const last = fingers.get(e.pointerId);
    if (!last) return;
    const p = at(e);
    if (fingers.size === 1) {
      fingers.set(e.pointerId, p);
      ctl.panBy(p.x - last.x, p.y - last.y);
      return;
    }
    const a = mid();
    fingers.set(e.pointerId, p);
    const b = mid();
    ctl.panBy(b.x - a.x, b.y - a.y);
    if (pinch) {
      const want = (pinch.zoom * b.dist) / pinch.dist;
      let i = 0;
      for (let k = 1; k < STEPS.length; k++) if (Math.abs(STEPS[k] - want) < Math.abs(STEPS[i] - want)) i = k;
      zoomTo(i, { x: b.x, y: b.y });
    }
  });
  const end = (e: PointerEvent) => {
    if (!fingers.delete(e.pointerId)) return;
    pinch = null;
    if (!fingers.size) ctl.gate.dragEnd(0);
  };
  for (const k of ["pointerup", "pointercancel", "lostpointercapture"] as const) cv.addEventListener(k, end);

  const reset = btn("mb-dlg-btn", t("img.zoomReset.btn"), () => {
    if (ctl.reset()) ctl.gate.now();
  }, txt("", t("img.zoomReset.btn")));
  sync();
  return {
    el: h("div", "mb-io-crop-box", h("div", "mb-io-crop-zoom", txt("mb-io-label", t("img.zoom.label")), range, num), h("div", "mb-io-crop-foot", hint, reset)),
    setFit(fit) {
      ctl.setFit(fit);
      ctl.gate.now();
    },
    close() {
      ctl.gate.close();
      raw.width = raw.height = 0;
    },
  };
}

/** 1 枚を読む。canvas は呼ぶ側の 1 つを使い回し、読み終わったら大きさを 0 にする。make は読んだ画素から持つ物を作る（元の画素はここだけで使う） */
async function decode<T>(bytes: Uint8Array, cv: HTMLCanvasElement, seen: (w: number, h: number) => void, make: (src: SourceImage) => T): Promise<T> {
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart]));
  try {
    seen(bmp.width, bmp.height);
    const scale = Math.min(1, 4096 / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const hh = Math.max(1, Math.round(bmp.height * scale));
    cv.width = w;
    cv.height = hh;
    const cx = cv.getContext("2d")!;
    cx.drawImage(bmp, 0, 0, w, hh);
    const src: SourceImage = { w, h: hh, data: cx.getImageData(0, 0, w, hh).data };
    return make(src);
  } finally {
    bmp.close();
    cv.width = 0;
    cv.height = 0;
  }
}

function seg<T extends string>(name: string, items: { label: string; value: T }[], get: () => T, set: (v: T) => void): HTMLElement {
  const el = h("div", "mb-seg mb-io-seg");
  el.setAttribute("role", "radiogroup");
  el.ariaLabel = name;
  const draw = () =>
    el.replaceChildren(
      ...items.map((it) => {
        const on = it.value === get();
        const b = btn(`mb-seg-item${on ? " mb-on" : ""}`, it.label, () => {
          if (on) return;
          set(it.value);
          draw();
        }, txt("", it.label));
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", on ? "true" : "false");
        return b;
      })
    );
  draw();
  return el;
}

/** ★［画像］: どこから → 選ぶ → 読む → 選ぶ箱（モード・おさめ方・透明）→ 置く */
export async function imageImportFlow(target: ImagePlaceTarget): Promise<void> {
  const where = await openDialog<"photo" | "image" | "cancel">({
    title: t("img.dialog.title"),
    titleIcon: "camera",
    body: [mt("mb.io.image.where.msg")],
    buttons: [
      { label: mt("mb.io.image.photo.btn"), value: "photo", kind: "go", iconId: "camera" },
      { label: mt("mb.io.image.file.btn"), value: "image", iconId: "folder-open" },
      { label: t("export.close.cancel.btn"), value: "cancel" },
    ],
    dismiss: "cancel",
    vertical: true,
  });
  if (where.value === "cancel") return;
  // ★V232: 選ぶ画面を待つ間から読み終えるまで、出し入れの鍵を持つ（ほかの出し入れと重ならない）。置く箱の前に放す
  const release = ioLock.acquire("import");
  if (!release) {
    toast(mt("mb.io.busy.msg"));
    return;
  }
  const port = io();
  let items: InItem[] = [];
  try {
    items = dropTooBig(await port.pick(where.value, true)); // ★V234 (A-168 の 1)
  } catch (e) {
    release();
    target.log(`[V231] image pick refused ${e instanceof IoRefusal ? e.code : "error"}`);
    toast(mt("mb.io.failed.msg"));
    return;
  } finally {
    resetSharedAudio("picker"); // ★V245v (A-267): 選ぶ画面から戻った（一度も鳴らしていなければ何もしない）
  }
  if (!items.length) {
    release();
    return;
  }
  const images: Shrunk[] = [];
  // ★V250a: 2 枚目から後ろは一時の場所に残し（画素は持たない）、範囲を調整して置くときに読み直す
  const later: Later[] = [];
  let bad = 0;
  const work = document.createElement("canvas");
  // ★V245w: 1 枚ごとに画素の大きさとバイト数と結果（名前は書かない）
  target.log(`[image] from=${where.value === "photo" ? "photo" : "file"} n=${items.length}`);
  const began = Date.now();
  let seq = 0;
  try {
    for (const it of items) {
      let size = "?";
      let bytes = 0;
      const line = (r: string) => target.log(`[image] item=${seq} px=${size} bytes=${bytes} ${r}`);
      seq++;
      try {
        const sn = await port.sniff(it.tag);
        if (!IMAGE_KINDS.has(sn.kind)) {
          bad++;
          line("ng=kind");
          continue;
        }
        bytes = sn.size;
        if (sn.size > IMAGE_MAX_BYTES) {
          line("ng=tooLarge");
          toast(t("img.tooLarge.toast", { mb: String(Math.ceil(sn.size / 1024 / 1024)), max: String(IMAGE_MAX_BYTES / 1024 / 1024), name: it.name }));
          continue;
        }
        const first = images.length === 0;
        images.push(await decode(await port.readAll(it.tag, sn.size), work, (w, h2) => (size = `${w}x${h2}`), (src) => (first ? { ...shrinkForConvert(src), raw: cropSource(src) } : shrinkForConvert(src))));
        if (!first) later.push({ tag: it.tag, size: sn.size });
        line("ok");
      } catch {
        bad++;
        line("ng=read");
      }
    }
  } finally {
    for (const it of items) if (!later.some((x) => x.tag === it.tag)) await port.discard(it.tag).catch(() => undefined);
    release();
  }
  try {
    await chooseAndPlace(target, port, images, later, bad, work, began);
  } finally {
    for (const x of later) await port.discard(x.tag).catch(() => undefined);
  }
}

/** ★V250a: 範囲を調整していないときは今までと同じ画素。調整したときは、1 枚目は持っている元の絵から、2 枚目から後ろは読み直して、置く所だけを作る */
async function placedSources(target: ImagePlaceTarget, port: IoPort, o: ConvertOptions, images: Shrunk[], later: Later[], cv: HTMLCanvasElement): Promise<{ list: SourceImage[]; o: ConvertOptions } | null> {
  if (!cropAdjusted(o)) return { list: images.map((s) => s[o.fit]), o };
  const rest = await target.busy(async () => {
    const out: SourceImage[] = [];
    for (const x of later) out.push(await decode(await port.readAll(x.tag, x.size), cv, () => undefined, (src) => placedCrop(cropSource(src), o)));
    return out;
  });
  if (!rest) return null;
  return { list: [placedCrop(images[0].raw!, o), ...rest], o: { ...o, zoom: undefined, center: undefined } };
}

/** 読み終えたあと: 箱を出して、置く */
async function chooseAndPlace(target: ImagePlaceTarget, port: IoPort, images: Shrunk[], later: Later[], bad: number, work: HTMLCanvasElement, began: number): Promise<void> {
  target.log(`[V231] image read ok=${images.length} bad=${bad}`);
  target.log(`[image] done ms=${Date.now() - began}`);
  if (bad) toast(mt("mb.io.skippedBefore.msg", { n: bad }));
  if (!images.length) return;
  const o: ConvertOptions = { ...DEFAULT_CONVERT };
  let transparent = true;
  const cv = document.createElement("canvas");
  cv.width = 320;
  cv.height = 240;
  cv.className = "mb-io-preview";
  // ★V245y: 範囲を動かしていなければ今までと同じ画素（縮めた cover／contain）。動かしたら 1 枚目の元の絵から切り取る
  const paint = () => {
    const first = images[0];
    const p = convertToProject([first.raw && cropAdjusted(o) ? first.raw : first[o.fit]], o);
    const rgba = frameToRgba(p, 0);
    cv.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(rgba), 320, 240), 0, 0);
  };
  const re = (f: () => void) => () => {
    f();
    paint();
  };
  paint();
  const many = images.length > 1;
  const crop = cropBlock(o, images[0].raw ?? images[0][o.fit], cv, paint);
  const r = await openDialog<"place" | "cancel">({
    title: t("img.dialog.title"),
    titleIcon: "camera",
    cls: "mb-io-sheet",
    body: [
      cv,
      crop.el,
      h("div", "mb-io-row", txt("mb-io-label", t("img.mode.label")), seg(t("img.mode.label"), [{ label: t("img.mode.color.btn"), value: "color" }, { label: t("img.mode.tone.btn"), value: "tone" }, { label: t("img.mode.lineart.btn"), value: "lineart" }], () => o.mode, (v) => re(() => (o.mode = v))())),
      h("div", "mb-io-row", txt("mb-io-label", t("img.fit.label")), seg(t("img.fit.label"), [{ label: t("img.fit.cover.btn"), value: "cover" }, { label: t("img.fit.contain.btn"), value: "contain" }], () => o.fit, (v) => crop.setFit(v))),
      h("div", "mb-io-row", txt("mb-io-label", mt("mb.io.image.transparent.label")), seg(mt("mb.io.image.transparent.label"), [{ label: mt("mb.io.on.btn"), value: "on" }, { label: mt("mb.io.off.btn"), value: "off" }], () => (transparent ? "on" : "off"), (v) => (transparent = v === "on"))),
      many ? txt("mb-io-hint", t("img.dialog.frames.hint", { n: images.length })) : null,
    ].filter((x): x is HTMLElement => !!x),
    buttons: [
      { label: many ? t("img.placeFrames.btn") : t("img.place.btn"), value: "place", kind: "go", iconId: "camera" },
      { label: t("export.close.cancel.btn"), value: "cancel" },
    ],
    dismiss: "cancel",
  });
  crop.close();
  resetSharedAudio("picker"); // ★V245v: 箱を閉じたあと
  if (r.value !== "place") return;
  try {
    const src = await placedSources(target, port, o, images, later, work);
    if (!src) {
      toast(mt("mb.io.busy.msg"));
      return;
    }
    const p = convertToProject(src.list, src.o);
    if (many) await target.placeConvertedFrames(p, transparent);
    else target.placeConvertedImage(p, transparent);
  } catch (e) {
    target.log(`[V231] image place failed ${(e as Error)?.name ?? "error"}`);
    toast(t("img.placeFail.toast", { err: (e as Error)?.message ?? "" }));
  }
}
