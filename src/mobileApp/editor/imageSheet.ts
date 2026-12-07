// V231 (部C・C-4・REQ_mobile_m4_io.md §2・REQ_image_import_crop.md・REQ_image_import_guard.md): 描く画面の「その他」の［画像］。
// 写真から（権限の要らない形）・ファイルから → PC と同じ取り込みの部品（imageConvert.ts の convertToProject）→ コアの配置の口
// （1 枚＝placeConvertedImage〔浮かせて変形で置く〕・2 枚以上＝placeConvertedFrames〔今のコマの後ろに連番のコマ〕）。
// ★部品は今ある確認の箱（openDialog）と区切りのボタン。モードとおさめ方・紙の色を透明にするを選び、1 枚目の見本を出す。
// ★門番は PC と同じ（64MiB を超える画像は読まない・長辺 4096 に縮めてから変換）。読めない画像は飛ばして知らせる。
// ★記録に名前・パス・中身を書かない（W-10）。
import { ioLock } from "../../mobile/io/ioLock";
import "../io.css";
import { t } from "../../i18n";
import { mt } from "../i18n";
import { h, btn, txt } from "../ui/dom";
import { openDialog, toast } from "../ui/dialogs";
import { io, dropTooBig } from "../library/ioSheets";
import { IoRefusal, type InItem } from "../../mobile/ioPort";
import { convertToProject, frameToRgba, DEFAULT_CONVERT, type ConvertOptions, type SourceImage } from "../../editor/imageConvert";
import type { Project } from "../../editor/model";

/** PC と同じ門番（REQ_image_import_guard §6） */
export const IMAGE_MAX_BYTES = 64 * 1024 * 1024;
const IMAGE_KINDS = new Set(["png", "jpeg", "heic"]);

export interface ImagePlaceTarget {
  placeConvertedImage(src: Project, transparentPaper: boolean): void;
  placeConvertedFrames(src: Project, transparentPaper: boolean): Promise<unknown> | unknown;
  log(line: string): void;
}

async function decode(bytes: Uint8Array): Promise<SourceImage> {
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart]));
  const scale = Math.min(1, 4096 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const hh = Math.max(1, Math.round(bmp.height * scale));
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = hh;
  const cx = cv.getContext("2d")!;
  cx.drawImage(bmp, 0, 0, w, hh);
  bmp.close();
  return { w, h: hh, data: cx.getImageData(0, 0, w, hh).data };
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
  }
  if (!items.length) {
    release();
    return;
  }
  const images: SourceImage[] = [];
  let bad = 0;
  try {
    for (const it of items) {
      try {
        const sn = await port.sniff(it.tag);
        if (!IMAGE_KINDS.has(sn.kind)) {
          bad++;
          continue;
        }
        if (sn.size > IMAGE_MAX_BYTES) {
          toast(t("img.tooLarge.toast", { mb: String(Math.ceil(sn.size / 1024 / 1024)), max: String(IMAGE_MAX_BYTES / 1024 / 1024), name: it.name }));
          continue;
        }
        images.push(await decode(await port.readAll(it.tag, sn.size)));
      } catch {
        bad++;
      }
    }
  } finally {
    for (const it of items) await port.discard(it.tag).catch(() => undefined);
    release();
  }
  target.log(`[V231] image read ok=${images.length} bad=${bad}`);
  if (bad) toast(mt("mb.io.skippedBefore.msg", { n: bad }));
  if (!images.length) return;
  const o: ConvertOptions = { ...DEFAULT_CONVERT };
  let transparent = true;
  const cv = document.createElement("canvas");
  cv.width = 320;
  cv.height = 240;
  cv.className = "mb-io-preview";
  const paint = () => {
    const p = convertToProject([images[0]], o);
    const rgba = frameToRgba(p, 0);
    cv.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(rgba), 320, 240), 0, 0);
  };
  const re = (f: () => void) => () => {
    f();
    paint();
  };
  paint();
  const many = images.length > 1;
  const r = await openDialog<"place" | "cancel">({
    title: t("img.dialog.title"),
    titleIcon: "camera",
    cls: "mb-io-sheet",
    body: [
      cv,
      h("div", "mb-io-row", txt("mb-io-label", t("img.mode.label")), seg(t("img.mode.label"), [{ label: t("img.mode.color.btn"), value: "color" }, { label: t("img.mode.tone.btn"), value: "tone" }, { label: t("img.mode.lineart.btn"), value: "lineart" }], () => o.mode, (v) => re(() => (o.mode = v))())),
      h("div", "mb-io-row", txt("mb-io-label", t("img.fit.label")), seg(t("img.fit.label"), [{ label: t("img.fit.cover.btn"), value: "cover" }, { label: t("img.fit.contain.btn"), value: "contain" }], () => o.fit, (v) => re(() => (o.fit = v))())),
      h("div", "mb-io-row", txt("mb-io-label", mt("mb.io.image.transparent.label")), seg(mt("mb.io.image.transparent.label"), [{ label: mt("mb.io.on.btn"), value: "on" }, { label: mt("mb.io.off.btn"), value: "off" }], () => (transparent ? "on" : "off"), (v) => (transparent = v === "on"))),
      many ? txt("mb-io-hint", t("img.dialog.frames.hint", { n: images.length })) : null,
    ].filter((x): x is HTMLElement => !!x),
    buttons: [
      { label: many ? t("img.placeFrames.btn") : t("img.place.btn"), value: "place", kind: "go", iconId: "camera" },
      { label: t("export.close.cancel.btn"), value: "cancel" },
    ],
    dismiss: "cancel",
  });
  if (r.value !== "place") return;
  try {
    const p = convertToProject(images, o);
    if (many) await target.placeConvertedFrames(p, transparent);
    else target.placeConvertedImage(p, transparent);
  } catch (e) {
    target.log(`[V231] image place failed ${(e as Error)?.name ?? "error"}`);
    toast(t("img.placeFail.toast", { err: (e as Error)?.message ?? "" }));
  }
}
