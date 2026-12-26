// V231 (部C・M-4・REQ_mobile_m4_io.md §6 の 7・UI §6-3・§6-9・§10): 出し入れの画面（取り込む・選ぶ箱・受け取り・書き出しのシート・
// 全部書き出す）。部品は今ある確認の箱（ui/dialogs.ts の openDialog）と、設定の画面と同じ区切りのボタン（mb-seg）。
//
// ★共通の口（src/mobile/ioPort.ts・io/exportMobile.ts・io/mp4Encode.ts）を呼ぶだけ。作品を開く・消す・動かす道は呼ぶ側（libraryScreen.ts）。
// ★JS が Rust へ渡すのは、名札とライブラリの作品の名前だけ（パスを持たない＝IO25）。どこにも送らない（IO17）。
// ★記録に作品名・パス・中身を書かない（W-10）。種類・数・断りの値だけ。
// ★同時に 1 つ（ioLock）。2 つ目は「ほかの出し入れが終わるまで」を出して始めない（§3-3 の 4）。
import { resetSharedAudio } from "../ios/audioSession";
import { invoke } from "@tauri-apps/api/core";
import "../io.css";
import { t } from "../../i18n";
import { mt } from "../i18n";
import { h, btn, txt } from "../ui/dom";
import { openDialog, toast } from "../ui/dialogs";
import { mobileIo, ioPlatform } from "../../mobile/io/mobileIo";
import { exportAllName, IoRefusal, type InItem, type IoPort, type Sniffed, type Anchor } from "../../mobile/ioPort";
import { ioLock } from "../../mobile/io/ioLock";
import { runMobileExport, MobileExportError, type MobileExportKind } from "../../mobile/io/exportMobile";
import { probeMp4Caps } from "../../mobile/io/mp4Encode";
import { estimateExport, formatDuration, type ExportFormat } from "../../editor/exportCore";
import { formatSize } from "../../editor/core/formatBytes";
import { projectSource, withRange } from "../../editor/frameSource";
import { frameToImageBlob } from "../../editor/render";
import { renderExportMix } from "../../editor/audio";
import { wakeFrame } from "../../editor/sleep";
import { loggedIo } from "../settings/diag";
import { FPS_TABLE, type Project } from "../../editor/model";

let ioCache: IoPort | null = null;
/** 出し入れの口（1 つだけ） */
export function io(): IoPort {
  if (!ioCache) ioCache = loggedIo(mobileIo(invoke)); // ★V245w: 始めと結果を記録に
  return ioCache;
}

/** 区切りのボタン（設定の画面と同じ見た目・押せない値は aria-disabled） */
function seg<T extends string | number>(name: string, items: { label: string; value: T; off?: boolean }[], get: () => T, set: (v: T) => void): HTMLElement {
  const el = h("div", "mb-seg mb-io-seg");
  el.setAttribute("role", "radiogroup");
  el.ariaLabel = name;
  const draw = () => {
    el.replaceChildren(
      ...items.map((it) => {
        const on = it.value === get();
        const b = btn(`mb-seg-item${on ? " mb-on" : ""}${it.off ? " mb-dim" : ""}`, it.label, () => {
          if (it.off || it.value === get()) return;
          set(it.value);
          draw();
        }, txt("", it.label));
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", on ? "true" : "false");
        if (it.off) b.setAttribute("aria-disabled", "true");
        return b;
      })
    );
  };
  draw();
  (el as HTMLElement & { mbRedraw?: () => void }).mbRedraw = draw;
  return el;
}
const row = (label: string, control: HTMLElement | null, hint?: HTMLElement | null) => h("div", "mb-io-row", txt("mb-io-label", label), control, hint ?? null);

/** 断りの値 → 画面の文 */
function refusalText(e: unknown): string {
  const code = e instanceof MobileExportError || e instanceof IoRefusal ? e.code : "";
  if (code === "busy") return mt("mb.io.busy.msg");
  if (code === "tooBig" || code === "too-large") return mt("mb.io.tooBig.msg");
  if (code === "noH264") return mt("mb.io.noH264.msg");
  if (code === "noAac") return mt("mb.io.noAac.msg");
  if (code === "no-space") return mt("mb.io.noSpace.msg");
  if (code === "unsupported-kind") return mt("mb.io.unsupported.msg");
  if (code === "zip-unsafe" || code === "zip-broken") return mt("mb.io.zipBad.msg");
  if (code === "cancelled") return t("export.cancelled.toast");
  return mt("mb.io.failed.msg");
}

/** 進み具合の箱（［やめる］つき）。update で文を替え、done で閉じる */
function progressBox(title: string, onCancel: () => void): { update: (s: string) => void; done: () => void } {
  const line = txt("mb-dialog-body mb-io-progress mb-num", "…");
  let closeFn: ((v: "cancel" | "done") => void) | null = null;
  let finished = false;
  void openDialog<"cancel" | "done">({
    title,
    titleIcon: "export",
    body: [line],
    buttons: [{ label: t("export.close.cancel.btn"), value: "cancel" }],
    onReady: (close) => {
      closeFn = close;
      if (finished) close("done");
    },
  }).then((r) => {
    if (r.value === "cancel") onCancel();
  });
  return {
    update: (s) => void (line.textContent = s),
    done: () => {
      finished = true;
      closeFn?.("done");
    },
  };
}

/** 渡す（共有・Android は保存も）。押したボタンの位置から吹き出しで（iPad） */
async function handOver(tag: string, title: string): Promise<void> {
  let anchor: Anchor | undefined;
  const android = ioPlatform() === "android";
  const r = await openDialog<"share" | "save" | "close">({
    title,
    titleIcon: "export",
    body: [mt("mb.io.handOver.msg")],
    buttons: [
      { label: mt("mb.io.share.btn"), value: "share", kind: "go", iconId: "post" },
      ...(android ? [{ label: mt("mb.io.save.btn"), value: "save" as const, iconId: "save" as const }] : []),
      { label: t("export.close.btn"), value: "close" },
    ],
    dismiss: "close",
    onReady: (_close, box) => {
      const b = box.querySelector(".mb-dlg-btn.mb-go");
      b?.addEventListener("pointerdown", () => {
        const rc = b.getBoundingClientRect();
        anchor = { x: rc.left, y: rc.top, w: rc.width, h: rc.height };
      });
    },
  });
  if (r.value === "close") return;
  let res;
  try {
    res = r.value === "share" ? await io().share(tag, anchor) : await io().saveAs(tag);
  } finally {
    resetSharedAudio("picker"); // ★V245v (A-267): 共有・保存の画面から戻った
  }
  if (res === "failed") toast(mt("mb.io.failed.msg"));
  else if (res === "saved") toast(mt("mb.io.saved.msg"));
}

// =====================================================================================
// 取り込む（C-1）・受け取り
// =====================================================================================

export interface ImportCtx {
  /** 今のアルバム */
  album(): string;
  /** 一覧を取り直す（写した作品を選ぶ） */
  refresh(prefer?: { album: string; name: string } | null): Promise<void>;
  /** ［すぐ編集で開く］＝今の作品を開く道 */
  openWork(album: string, name: string, size: number): Promise<void>;
  log(line: string): void;
}

const WORK_KINDS = new Set(["workPv6", "workPv5"]);
const NOTE_KINDS = new Set(["kwz", "ppm"]);

/** ★V237 (A-181): 取り込めずに受け取りの印へ戻した物がある（次に前に出たとき、もう一度選ぶ箱を出す＝libraryScreen.ts）。
 *  ★V238 (A-181): 立てるのは、取り込み（importTo）に失敗した物を戻したときだけ。見分けられなかった物・途中で終わった物も印には戻すが
 *  （捨てない）、前に出たときには出し直さない（その箱には［閉じる］しか無く、利用者が止められないまま出続けるため）。
 *  それらが出るのは、次の起動・新しい受け取りの知らせ・取り込みに失敗した物を出し直すとき */
let requeued = false;
export function requeuePending(): boolean {
  return requeued;
}
/** ★V238: 受け取りの印に戻せなかった名札（戻す命令が断られた）。次の受け取りの頭でもう一度戻す。
 *  戻せないままだと、同じ画面には 2 回渡らないので、アプリを開き直すまで出ない。
 *  値＝取り込みに失敗した物か（まだ戻せないとき、出し直しの印を立て直すのは、取り込みに失敗した物が残っているときだけ） */
const requeueRetry = new Map<string, boolean>();

/** ★選ぶ箱（取り込み・受け取りで同じ）。1 件の作品なら［今のアルバムに取り込む］［すぐ編集で開く］［やめる］、それ以外は［取り込む］［やめる］。
 *  ★V232: held＝呼ぶ側がもう持っている鍵（OS の選ぶ画面を待つ間から持つ）。無ければここで取る。どちらでも終わりに放す。
 *  ★V237 (A-181): received＝受け取った物（共有・このアプリで開く）。終わりに、取り込めた物・［やめる］を選んだ物・取り込めない形式の物は
 *  捨てる。それ以外（取り込みに失敗した・見分けられなかった・途中で終わった）は受け取りの印に戻す（次の受け取りでもう一度出る）。
 *  選ぶ道の物（received でない）は今までどおり全部捨てる（元のファイルは選んだ場所に残っている） */
export async function chooseAndImport(ctx: ImportCtx, items: InItem[], held?: () => void, received = false): Promise<void> {
  if (!items.length) {
    held?.();
    return;
  }
  const release = held ?? ioLock.acquire("import");
  if (!release) {
    toast(mt("mb.io.busy.msg"));
    return;
  }
  const port = io();
  const sniffed: Sniffed[] = [];
  /** 行き先が決まった物（取り込めた・［やめる］・取り込めない形式）＝捨てる */
  const done = new Set<string>();
  /** ★V238: 取り込み（importTo）に失敗した物＝戻したら、次に前に出たときにもう一度出す */
  const failedTags = new Set<string>();
  try {
    for (const it of items) {
      try {
        sniffed.push(await port.sniff(it.tag));
      } catch (e) {
        ctx.log(`[V231] io sniff refused ${e instanceof IoRefusal ? e.code : "error"}`);
      }
    }
    const ok = sniffed.filter((s) => WORK_KINDS.has(s.kind) || NOTE_KINDS.has(s.kind) || s.kind === "zip");
    const bad = items.length - ok.length;
    // 見分けて取り込めない形式だった物は、もう一度出しても同じ＝捨てる（見分けられなかった物は戻す）
    for (const s of sniffed) if (!ok.includes(s)) done.add(s.tag);
    if (!ok.length) {
      await openDialog({ title: mt("mb.io.import.title"), titleIcon: "import", body: [mt("mb.io.unsupported.msg")], buttons: [{ label: t("export.close.btn"), value: 0 }], dismiss: 0 });
      return;
    }
    const single = ok.length === 1 && WORK_KINDS.has(ok[0].kind);
    const album = ctx.album();
    const msg = single ? t("lib.drop.one.msg", { fname: ok[0].name || mt("mb.io.fallback.name") }) : t("lib.drop.many.msg", { count: ok.length });
    const r = await openDialog<"import" | "edit" | "cancel">({
      title: mt("mb.io.import.title"),
      titleIcon: "import",
      body: [msg, ...(bad > 0 ? [mt("mb.io.skippedBefore.msg", { n: bad })] : [])],
      buttons: [
        { label: t("lib.drop.import.btn"), value: "import", kind: "go", iconId: "import" },
        ...(single ? [{ label: t("lib.drop.edit.btn"), value: "edit" as const, iconId: "pen" as const }] : []),
        { label: t("export.close.cancel.btn"), value: "cancel" },
      ],
      dismiss: "cancel",
      vertical: single,
    });
    if (r.value === "cancel") {
      for (const it of items) done.add(it.tag);
      return;
    }
    let placed = 0;
    let skipped = bad;
    let failed = 0;
    let first: { album: string; name: string; size: number } | null = null;
    for (const s of ok) {
      try {
        const o = await port.importTo(s.tag, album, mt("mb.io.fallback.name"));
        done.add(s.tag);
        placed += o.placed.length;
        skipped += o.skipped;
        if (!first && o.placed[0]) first = { album: o.placed[0].album, name: o.placed[0].name, size: s.size };
      } catch (e) {
        failed++;
        failedTags.add(s.tag);
        ctx.log(`[V231] io import refused ${e instanceof IoRefusal ? e.code : "error"}`);
        if (ok.length === 1) toast(refusalText(e));
      }
    }
    ctx.log(`[V231] io import placed=${placed} skipped=${skipped} failed=${failed}`);
    await ctx.refresh(first ? { album: first.album, name: first.name } : null);
    if (placed > 0) toast(failed || skipped ? `${t("lib.drop.importedMany.toast", { n: placed })}${skipped ? ` / ${mt("mb.io.skipped.msg", { n: skipped })}` : ""}${failed ? ` / ${mt("mb.io.failedN.msg", { n: failed })}` : ""}` : t("lib.drop.importedMany.toast", { n: placed }));
    if (r.value === "edit" && first) {
      release();
      await ctx.openWork(first.album, first.name, first.size);
    }
  } finally {
    release();
    for (const it of items) {
      if (received && !done.has(it.tag)) {
        const back = await port.requeue(it.tag).then(
          () => true,
          () => false,
        );
        if (!back) requeueRetry.set(it.tag, failedTags.has(it.tag));
        if (failedTags.has(it.tag)) requeued = true;
      } else await port.discard(it.tag).catch(() => undefined);
    }
  }
}

/** ［取り込む］: OS のファイルの選択 → 選ぶ箱 */
export async function importFlow(ctx: ImportCtx): Promise<void> {
  // ★V232: OS の選ぶ画面を待つ間も鍵を持つ（待っている間にほかの出し入れが始まらない）。鍵は選ぶ箱が終わりに放す
  const release = ioLock.acquire("import");
  if (!release) {
    toast(mt("mb.io.busy.msg"));
    return;
  }
  let items: InItem[] = [];
  try {
    items = dropTooBig(await io().pick("works", true));
  } catch (e) {
    release();
    ctx.log(`[V231] io pick refused ${e instanceof IoRefusal ? e.code : "error"}`);
    toast(refusalText(e));
    return;
  } finally {
    resetSharedAudio("picker"); // ★V245v (A-267): 選ぶ画面から戻った
  }
  await chooseAndImport(ctx, items, release);
}

/** ★V236 (A-179 の⑥): 名札の無い印の種類（大きさで見分ける・Rust の ios_io.rs の SKIP_SLOW と同じ値）。1＝待っても読めなかった写真 */
export const SKIP_SLOW = 1;

/** ★V234 (A-168 の 1): 選ぶ道で大きすぎて飛ばした物は、名札の無い印（tag が空）で来る。外して「{n}件は大きすぎるので飛ばしました」を出す
 *  （黙って落とさない）。受け取りの道には来ない（Rust が入れない）。
 *  ★V236 (A-179 の⑥): 待っても読めなかった写真（1 枚 60 秒の上限）の印も同じ形で来る＝「{n}枚は読み込めなかったので飛ばしました」。
 *  2 つが重なったら 1 つの知らせにつなげる */
export function dropTooBig(items: InItem[]): InItem[] {
  const marks = items.filter((i) => !i.tag);
  const slow = marks.filter((i) => i.size === SKIP_SLOW).length;
  const big = marks.length - slow;
  const lines = [big > 0 ? mt("mb.io.tooBigSkipped.msg", { n: big }) : "", slow > 0 ? mt("mb.io.slowSkipped.msg", { n: slow }) : ""].filter(Boolean);
  if (lines.length) toast(lines.join(" / "));
  return items.filter((i) => !!i.tag);
}

/** ★V234 (A-174): 受け取ったものを取り込む。先に出し入れの鍵を取ってから引き取る（引き取りの往復の間にほかの出し入れが始まると、
 *  1 回しか返らない受け取りを取りこぼす）。鍵が取れなければ引き取らずに "busy"（呼ぶ側が印を立てて、あとでもう一度）。
 *  鍵は選ぶ箱に渡す（物が無ければ選ぶ箱がすぐ放す） */
export async function receiveAndImport(ctx: ImportCtx): Promise<"busy" | "done"> {
  const release = ioLock.acquire("import");
  if (!release) return "busy";
  requeued = false;
  // ★V238: 前に戻せなかった名札を、引き取る前にもう一度戻す（戻せたら、すぐ下の引き取りで出る）。まだ戻せなければ、次に前に出たときにもう一度
  for (const tag of [...requeueRetry.keys()]) {
    const back = await io()
      .requeue(tag)
      .then(
        () => true,
        () => false,
      );
    if (back) requeueRetry.delete(tag);
  }
  if ([...requeueRetry.values()].some(Boolean)) requeued = true;
  const items = await takeReceived();
  await chooseAndImport(ctx, items, release, true);
  return "done";
}

/** 受け取ったもの（共有・このアプリで開く）。同じ画面には 1 回だけ返る（Rust の印・★V237: 取り込めなかった物は requeue で戻す） */
export async function takeReceived(): Promise<InItem[]> {
  try {
    return await io().received();
  } catch {
    return [];
  }
}

// =====================================================================================
// 書き出し（C-2）
// =====================================================================================

type SheetKind = MobileExportKind | "memoanima";

/** ★V231: PC の editor.ts の buildExportAudioSource の一時的な写し（作品と範囲から最終ミックス。音が無ければ null）。次の Windows の回で共通へ移す */
async function exportMix(p: Project, a: number, b: number, syncMode: "audioToAnim" | "animToAudio") {
  const au = p.audio;
  if (!au || (!au.bgm && au.se.length === 0)) return null;
  const fps = FPS_TABLE[p.speedIndex] || 8;
  return renderExportMix({
    bgm: au.bgm,
    se: au.se,
    frameSe: p.frames.slice(a, b + 1).map((f) => (f.se && f.se.length > 0 ? [...f.se] : undefined)),
    fps,
    speedIndex: p.speedIndex,
    syncMode,
    rangeStartSec: a / fps,
    preRangeSe: p.frames.slice(0, a).map((f) => (f.se && f.se.length > 0 ? [...f.se] : undefined)),
  });
}
function audioState(p: Project): "none" | "muted" | "on" {
  const au = p.audio;
  if (!au) return "none";
  const placed = p.frames.some((f) => f.se && f.se.length > 0);
  if (!au.bgm && !placed) return "none";
  const audibleSe = p.frames.some((f) => f.se?.some((id) => au.se.some((s) => s.id === id && !s.muted)));
  return (au.bgm && !au.bgm.muted) || audibleSe ? "on" : "muted";
}

export interface ExportCtx {
  /** 作品（読んだもの） */
  project: Project;
  album: string;
  name: string;
  /** 1 コマの画像にするコマ（いま見ているコマ） */
  frame: number;
  log(line: string): void;
}

/** ★書き出しのシート → 書き出す → 進み具合と［やめる］→ 渡す */
export async function exportSheet(ctx: ExportCtx): Promise<void> {
  if (ioLock.busy) {
    toast(mt("mb.io.busy.msg"));
    return;
  }
  const p = ctx.project;
  const n = p.frames.length;
  const caps = await probeMp4Caps();
  const st = { kind: (caps.scales.length ? "mp4" : "gif") as SheetKind, scale: 4, all: true, a: 1, b: n, loops: 1, whiteBg: true, transparent: false, sync: (p.audio?.bgm?.syncMode ?? "audioToAnim") as "audioToAnim" | "animToAudio" };
  const aud = audioState(p);
  const est = txt("mb-io-estimate mb-num", "");
  const warn = txt("mb-io-warn", "");
  const audioHint = txt("mb-io-hint", "");
  const scales = () => (st.kind === "mp4" ? [1, 2, 4, 8].map((s) => ({ label: `×${s}`, value: s, off: !caps.scales.includes(s as 1) })) : [1, 2, 4, 8].map((s) => ({ label: `×${s}`, value: s })));
  const scaleBox = h("div", "mb-io-slot");
  const rangeA = numInput(1, n, st.a, (v) => ((st.a = v), refresh()));
  const rangeB = numInput(1, n, st.b, (v) => ((st.b = v), refresh()));
  const loopIn = numInput(1, 10, 1, (v) => ((st.loops = v), refresh()));
  const rangeRow = row(t("export.range.label"), h("div", "mb-io-inline", seg(t("export.range.label"), [{ label: t("export.range.all.label"), value: "all" }, { label: t("export.range.part.label"), value: "part" }], () => (st.all ? "all" : "part"), (v) => ((st.all = v === "all"), refresh())), rangeA, txt("", t("export.range.separator.label")), rangeB));
  const loopRow = row(t("export.loopCount.label"), loopIn, txt("mb-io-hint", t("export.loopCount.hint")));
  const syncRow = row(t("export.syncMode.label"), seg(t("export.syncMode.label"), [{ label: t("export.syncMode.audioToAnim.btn"), value: "audioToAnim" }, { label: t("export.syncMode.animToAudio.btn"), value: "animToAudio" }], () => st.sync, (v) => ((st.sync = v), refresh())));
  const whiteRow = row(t("export.whiteBg.label"), seg(t("export.whiteBg.label"), [{ label: mt("mb.io.on.btn"), value: "on" }, { label: mt("mb.io.off.btn"), value: "off" }], () => (st.whiteBg ? "on" : "off"), (v) => ((st.whiteBg = v === "on"), refresh())), txt("mb-io-hint", t("export.whiteBg.hint")));
  const transRow = row(t("export.image.transparent.label"), seg(t("export.image.transparent.label"), [{ label: mt("mb.io.on.btn"), value: "on" }, { label: mt("mb.io.off.btn"), value: "off" }], () => (st.transparent ? "on" : "off"), (v) => ((st.transparent = v === "on"), refresh())));
  const kinds: { label: string; value: SheetKind; off?: boolean }[] = [
    { label: "MP4", value: "mp4", off: !caps.scales.length },
    { label: "GIF", value: "gif" },
    { label: "APNG", value: "apng" },
    { label: mt("mb.io.kind.pngzip.btn"), value: "pngzip" },
    { label: mt("mb.io.kind.png1.btn"), value: "png1" },
    { label: mt("mb.io.kind.jpeg1.btn"), value: "jpeg1" },
    { label: mt("mb.io.kind.work.btn"), value: "memoanima" },
  ];
  const kindSeg = seg(t("export.format.label"), kinds, () => st.kind, (v) => ((st.kind = v), refresh()));
  function refresh(): void {
    const k = st.kind;
    if (k === "mp4" && !caps.scales.includes(st.scale as 1)) st.scale = caps.scales[caps.scales.length - 1] ?? 1;
    scaleBox.replaceChildren(row(t("export.scale.label"), seg(t("export.scale.label"), scales(), () => st.scale, (v) => ((st.scale = v), refresh()))));
    const anim = k === "mp4" || k === "gif" || k === "apng" || k === "pngzip";
    scaleBox.hidden = k === "memoanima";
    rangeRow.hidden = !anim;
    loopRow.hidden = k !== "mp4";
    syncRow.hidden = !(k === "mp4" && aud === "on" && !!p.audio?.bgm);
    whiteRow.hidden = !(anim);
    transRow.hidden = k !== "png1";
    (rangeA as HTMLInputElement).disabled = (rangeB as HTMLInputElement).disabled = st.all;
    audioHint.hidden = !anim;
    audioHint.textContent = k !== "mp4" ? t("export.audio.formatSilent.hint") : aud === "none" ? t("export.audio.none.hint") : aud === "muted" ? t("export.audio.muted.hint") : !caps.aac ? mt("mb.io.noAac.msg") : t("export.audio.withAudio.hint");
    const lo = st.all ? 0 : Math.min(st.a, st.b) - 1;
    const hi = st.all ? n - 1 : Math.max(st.a, st.b) - 1;
    const frames = hi - lo + 1;
    warn.textContent = "";
    if (k === "memoanima") est.textContent = mt("mb.io.kind.work.msg");
    else if (k === "png1" || k === "jpeg1") est.textContent = `${320 * st.scale}×${240 * st.scale} / ${mt("mb.io.frameN.msg", { n: ctx.frame + 1 })}`;
    else {
      const e = estimateExport({ format: k as ExportFormat, scale: st.scale, frames: frames * (k === "mp4" ? st.loops : 1) });
      est.textContent = [t("export.estimate.spec.msg", { w: e.w, h: e.h, scale: st.scale, frames, format: k.toUpperCase() }), t("export.estimate.time.msg", { time: formatDuration(e.seconds) }), e.memBytes ? t("export.estimate.memory.msg", { size: formatSize(e.memBytes) }) : ""].filter(Boolean).join(" / ");
      if (e.memBytes > 768 * 1024 * 1024) warn.textContent = mt("mb.io.tooBig.msg");
      else if (e.risky) warn.textContent = `${t("export.estimate.confirm.head.msg")}${e.reasons.includes("memory") ? t("export.estimate.riskMemory.msg") : ""}${e.reasons.includes("time") ? t("export.estimate.riskTime.msg") : ""}`;
    }
  }
  refresh();
  const r = await openDialog<"go" | "cancel">({
    title: t("export.dialog.title"),
    titleIcon: "export",
    cls: "mb-io-sheet",
    body: [
      txt("mb-io-sub mb-num", t("export.dialog.summary.hint", { count: n, fps: FPS_TABLE[p.speedIndex] || 8 })),
      row(t("export.format.label"), kindSeg),
      scaleBox,
      rangeRow,
      syncRow,
      loopRow,
      whiteRow,
      transRow,
      audioHint,
      est,
      warn,
    ],
    buttons: [
      { label: t("export.run.btn"), value: "go", kind: "go", iconId: "export" },
      { label: t("export.close.cancel.btn"), value: "cancel" },
    ],
    dismiss: "cancel",
  });
  if (r.value !== "go") return;
  await runExport(ctx, st);
}

function numInput(min: number, max: number, value: number, set: (v: number) => void): HTMLElement {
  const el = document.createElement("input");
  el.type = "number";
  el.inputMode = "numeric";
  el.min = String(min);
  el.max = String(max);
  el.value = String(value);
  el.className = "mb-io-num mb-num";
  el.addEventListener("change", () => {
    const v = Math.max(min, Math.min(max, Math.round(Number(el.value) || min)));
    el.value = String(v);
    set(v);
  });
  return el;
}

async function runExport(ctx: ExportCtx, st: { kind: SheetKind; scale: number; all: boolean; a: number; b: number; loops: number; whiteBg: boolean; transparent: boolean; sync: "audioToAnim" | "animToAudio" }): Promise<void> {
  const p = ctx.project;
  const port = io();
  const cancel = { cancelled: false };
  // ★V232: 鍵は音のミックスから書き終えるまで 1 つで持つ（前はミックスの間に鍵が無く、ほかの出し入れと重なれた）。渡す箱の前に放す
  const release = ioLock.acquire("export");
  if (!release) {
    toast(mt("mb.io.busy.msg"));
    return;
  }
  const box = progressBox(t("export.dialog.title"), () => (cancel.cancelled = true));
  try {
    let tag: string;
    if (st.kind === "memoanima") {
      tag = await port.outWork(ctx.album, ctx.name);
      if (cancel.cancelled) throw new MobileExportError("cancelled");
    } else {
      const n = p.frames.length;
      const lo = st.all ? 0 : Math.min(st.a, st.b) - 1;
      const hi = st.all ? n - 1 : Math.max(st.a, st.b) - 1;
      const base = projectSource(p);
      const src = st.all ? base : withRange(base, lo, hi);
      let audio = null;
      if (st.kind === "mp4" && audioState(p) === "on") {
        box.update(t("export.progress.audioMix.hint"));
        audio = await exportMix(p, lo, hi, st.sync);
      }
      const r = await runMobileExport(
        {
          kind: st.kind,
          src,
          scale: st.scale,
          whiteBg: st.whiteBg,
          loopCount: st.loops,
          audio,
          cancel,
          lockHeld: true,
          onProgress: (done, total) => box.update(`${done} / ${total}`),
          // ★大きい作品は控えのまま開く（起きているのは頭のコマだけ）＝描く前にそのコマを起こす（PC と同じ）
          image: async () => {
            const fr = p.frames[ctx.frame];
            if (fr) await wakeFrame(p, fr, "read");
            return frameToImageBlob(p, ctx.frame, { scale: st.scale, type: st.kind === "jpeg1" ? "image/jpeg" : "image/png", transparent: st.transparent });
          },
        },
        (ext) => port.beginOut(ext, ctx.name.replace(/\.(memoanima|animemo)$/i, ""))
      );
      tag = r.tag;
    }
    box.done();
    release();
    ctx.log(`[V231] io export ${st.kind} x${st.scale} ok`);
    await handOver(tag, t("export.dialog.title"));
  } catch (e) {
    release();
    box.done();
    ctx.log(`[V231] io export ${st.kind} refused ${e instanceof MobileExportError || e instanceof IoRefusal ? e.code : "error"}`);
    if (!(e instanceof MobileExportError && e.code === "cancelled")) {
      await openDialog({ title: t("export.dialog.title"), titleIcon: "warn", body: [refusalText(e)], buttons: [{ label: t("export.close.btn"), value: 0 }], dismiss: 0 });
    } else toast(t("export.cancelled.toast"));
  }
}

// =====================================================================================
// 全部書き出す（C-3）
// =====================================================================================

export async function exportAllFlow(log: (line: string) => void): Promise<void> {
  const release = ioLock.acquire("exportAll");
  if (!release) {
    toast(mt("mb.io.busy.msg"));
    return;
  }
  const port = io();
  let job: string | null = null;
  let stop = false;
  const box = progressBox(mt("mb.set.exportAll.btn"), () => {
    stop = true;
    if (job) void port.exportAllCancel(job).catch(() => undefined);
  });
  try {
    job = await port.exportAllBegin(exportAllName(mt("mb.io.exportAll.name")));
    // 答えが返る前に［やめる］を押していた＝ここで取り消す
    if (stop) await port.exportAllCancel(job).catch(() => undefined);
    for (;;) {
      const s = await port.exportAllStatus(job);
      box.update(mt("mb.io.exportAll.progress.msg", { done: s.done, total: s.total, size: formatSize(s.bytes) }));
      if (s.state === "running") {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      box.done();
      log(`[V231] io exportAll ${s.state} done=${s.done} skipped=${s.skipped}`);
      if (s.state === "done" && s.tag && !stop) {
        if (s.skipped) toast(mt("mb.io.exportAll.skipped.msg", { n: s.skipped }));
        release();
        await handOver(s.tag, mt("mb.set.exportAll.btn"));
      } else if (s.state === "cancelled" || stop) toast(t("export.cancelled.toast"));
      else await openDialog({ title: mt("mb.set.exportAll.btn"), titleIcon: "warn", body: [s.refusal === "no-space" ? mt("mb.io.noSpace.msg") : mt("mb.io.failed.msg")], buttons: [{ label: t("export.close.btn"), value: 0 }], dismiss: 0 });
      return;
    }
  } catch (e) {
    box.done();
    log(`[V231] io exportAll refused ${e instanceof IoRefusal ? e.code : "error"}`);
    await openDialog({ title: mt("mb.set.exportAll.btn"), titleIcon: "warn", body: [refusalText(e)], buttons: [{ label: t("export.close.btn"), value: 0 }], dismiss: 0 });
  } finally {
    release();
  }
}
