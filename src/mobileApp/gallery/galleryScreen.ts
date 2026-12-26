// V245 (M-5・要件 docs/REQ_mobile_m5_gallery.md §3〜§6): アプリの中のギャラリーの画面側（枠・ネイティブとの口・受け取り・続きを描く・投稿）。
//
// ★ギャラリーそのものは別の WKWebView（ios-extra/MAGallery.m）。ここは枠のボタン（HTML・今の部品）と、置く四角を渡すこと、
//  ネイティブからの事象（`window.__mbGallery`）を受けること、受け取った作品をライブラリへ入れる（出し入れの口＝ioPort）こと。
// ★Tauri の命令は足さない（ネイティブの口は Tauri の頁に付けた WebKit の口 `mbGallery`＝Rust を通らない）。長い印・入る札はここに来ない。
// ★JS が持つのは名札（16 桁）とライブラリの作品の名前だけ。パスを持たない。記録に作品名・道・印を書かない（W-10）。
import { mt } from "../i18n";
import { h, btn, txt, icon } from "../ui/dom";
import { toast } from "../ui/dialogs";
import { screensHost } from "../settings/settingsScreen";
import { safeInsets, screenSize } from "../view/screen";
import { ioLock } from "../../mobile/io/ioLock";
import { IoRefusal, type IoPort } from "../../mobile/ioPort";
import type { MobilePort } from "../../mobile/port";
import type { WorkScreen } from "../editor/workScreen";
import { registerBack } from "../android/backButton";
import { galleryBackStep } from "../android/backRules";
import { GALLERY_ALBUM, continueKey, galleryRect, isPpmName, isWorkId, pruneContinue, postPath, type ContinueMap } from "./rules";

/** 続きの控えの設定のキー（足すだけ・要件 §5-3） */
export const CONTINUE_KEY = "galleryContinue";

export interface GalleryHost {
  io(): IoPort;
  port: MobilePort;
  /** 設定を書く（ライブラリが包んだポートの settingsMerge＝書く順は包みが守る。ここからは port.settingsMerge を直に呼ばない） */
  saveSettings(values: Record<string, unknown>): Promise<unknown>;
  settings: Record<string, unknown>;
  log(line: string): void;
  /** 今開いている描く画面（無ければ null） */
  editor(): WorkScreen | null;
  /** 取り込んだ作品を選んだ形でライブラリを読み直す */
  refresh(sel: { album: string; name: string } | null): Promise<void>;
  /** 描く画面が開いていれば、［戻る］の道（保存の確認つき）で閉じる。閉じられたら true */
  leaveEditor(): Promise<boolean>;
  /** 描く画面で開く（開く前に聞くの流れ） */
  openWork(album: string, name: string): Promise<void>;
}

type Back = "library" | "editor";
interface NativeState {
  back: boolean;
  forward: boolean;
  loading: boolean;
  path: string;
  shown: boolean;
  loaded: boolean;
}

type Mh = { postMessage(m: unknown): Promise<string> };
/** ★V245c: 確かめ画面の印のビルドだけ、ギャラリーが使えない形（Android・ギャラリーの無いビルド）を作って測るための切り替え。印なしの出力では中身ごと消える（__MOBILE_DEVCHECK__ が偽） */
let probeOff = false;
export function galleryProbeOff(off: boolean): void {
  if (__MOBILE_DEVCHECK__) probeOff = off;
}
/** ★V245f: 確かめ画面の印のビルドだけ、受け取りの取り込み（receive）の答えを返さない切り替え（ネイティブの 60 秒の待ちと receiveDrop を見る）。印なしの出力では消える */
let noAnswer = false;
export function galleryNoAnswer(on: boolean): void {
  if (__MOBILE_DEVCHECK__) noAnswer = on;
}
/**
 * ★V246: Android の口。WebViewCompat.addWebMessageListener が Tauri の頁に付ける `window.mbGallery`（postMessage は文字列だけ・答えは onmessage に来る）を、
 * iOS の WithReply と同じ「送ると答えの JSON が返る」形に包む。答えは送った番号（id）で結ぶ。口は Tauri の頁の origin だけに付く（MAGallery.kt の attach）
 */
interface AndroidPort {
  postMessage(s: string): void;
  onmessage: ((ev: { data: string }) => void) | null;
}
const androidWaiting = new Map<string, (answer: string) => void>();
let androidSeq = 0;
let androidMh: Mh | null = null;
function androidHandler(p: AndroidPort): Mh {
  if (androidMh) return androidMh;
  p.onmessage = (ev) => {
    try {
      const id = (JSON.parse(ev.data) as { id?: unknown }).id;
      if (typeof id !== "string") return;
      const r = androidWaiting.get(id);
      if (r) {
        androidWaiting.delete(id);
        r(ev.data);
      }
    } catch {
      /* 形の違う知らせは捨てる */
    }
  };
  androidMh = {
    postMessage: (m: unknown) =>
      new Promise<string>((res, rej) => {
        const id = `g${++androidSeq}`;
        androidWaiting.set(id, res);
        try {
          p.postMessage(JSON.stringify({ ...(m as object), id }));
        } catch (e) {
          androidWaiting.delete(id);
          rej(e);
        }
      }),
  };
  return androidMh;
}
function handler(): Mh | null {
  if (__MOBILE_DEVCHECK__ && probeOff) return null;
  const w = window as unknown as { webkit?: { messageHandlers?: { mbGallery?: Mh } }; mbGallery?: AndroidPort };
  const ios = w.webkit?.messageHandlers?.mbGallery;
  if (ios) return ios;
  const a = w.mbGallery;
  if (a && typeof a.postMessage === "function") return androidHandler(a);
  return null;
}

/** ネイティブのギャラリーの口があるか（iOS と Android〔V246〕。PC は使わない） */
export function galleryAvailable(): boolean {
  return handler() !== null;
}

async function send(op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const mh = handler();
  if (!mh) return { ok: false };
  try {
    const r = await mh.postMessage({ op, ...args });
    return (typeof r === "string" ? JSON.parse(r) : r) as Record<string, unknown>;
  } catch {
    return { ok: false };
  }
}

let host: GalleryHost | null = null;
let frame: HTMLElement | null = null;
let area: HTMLElement | null = null;
let failBox: HTMLElement | null = null;
let backLabel: HTMLElement | null = null;
let noteEl: HTMLElement | null = null;
let noteTimer: ReturnType<typeof setTimeout> | null = null;
const NOTE_H = 40;
const B: Record<string, HTMLElement> = {};
let from: Back = "library";
let state: NativeState = { back: false, forward: false, loading: false, path: "", shown: false, loaded: false };
let open = false;
let failed = false;
let lastPostKey: string | null = null;
let resizeBound = false;

export function galleryInit(h0: GalleryHost): void {
  host = h0;
  (window as unknown as { __mbGallery?: (e: Record<string, unknown>) => void }).__mbGallery = (e) => void onEvent(e);
}

export function galleryShown(): boolean {
  return open;
}

// ─── 続きの控え ───────────────────────────────────────────
export function continueMap(): ContinueMap {
  return pruneContinue(host?.settings[CONTINUE_KEY], Date.now());
}
async function saveContinue(m0: ContinueMap): Promise<void> {
  if (!host) return;
  const m = pruneContinue(m0, Date.now()); // ★V245d (M6): 書く前にも 180 日と 200 件を守る（足したあとに 201 件にしない）
  host.settings[CONTINUE_KEY] = m;
  await host.saveSettings({ [CONTINUE_KEY]: m }).catch(() => undefined);
}
/**
 * 続きの控えの鍵＝ローカルの作品の番号（PV6 の workId）と、アルバム・作品名の指紋の組（rules.ts の continueKey）。名前そのものを設定に書かない。
 * 同じ作品から取り込んだ 2 つのコピーは別の鍵になる。名前を変えた・移したコピーは鍵が変わり、親を付けない。
 * 番号が読めない作品（PV5 以前）は控えを作らず、控えも引かない。
 */
async function workKey(album: string, name: string): Promise<string | null> {
  if (!host) return null;
  try {
    const id = (await host.port.workPeek(album, name)).workId;
    return continueKey(id, album, name);
  } catch {
    return null;
  }
}

// ─── 枠 ─────────────────────────────────────────────────
function barBottom(): number {
  return safeInsets().top + 48 + (noteEl && !noteEl.classList.contains("mb-none") ? NOTE_H : 0);
}
function rect(): { x: number; y: number; w: number; h: number } {
  const s = screenSize();
  const si = safeInsets();
  return galleryRect(s, barBottom(), { l: si.left, r: si.right, b: si.bottom });
}

function build(): void {
  if (frame && frame.isConnected) return;
  backLabel = txt("", "");
  const mk = (cls: string, label: string, ic: Parameters<typeof icon>[0], act: () => void) => {
    const b = btn(`mb-gal-btn ${cls}`, label, act, icon(ic, 22));
    return (B[cls] = b);
  };
  const back = btn("mb-gal-exit", "", () => close(), icon("chev-left", 18), backLabel);
  const bar = h(
    "div",
    "mb-gal-bar",
    back,
    h("span", "mb-gal-spacer"),
    mk("mb-gal-prev", mt("mb.gal.back.label"), "prev", () => void send("back")),
    mk("mb-gal-next", mt("mb.gal.forward.label"), "next", () => void send("forward")),
    mk("mb-gal-reload", mt("mb.gal.reload.label"), "restore", () => void (state.loading ? send("stop") : send("reload"))),
    mk("mb-gal-share", mt("mb.gal.share.label"), "export", () => {
      const r = B["mb-gal-share"].getBoundingClientRect();
      void send("share", { x: r.left, y: r.top, w: r.width, h: r.height });
    })
  );
  noteEl = h("div", "mb-gal-note mb-none");
  area = h("div", "mb-gal-area");
  failBox = h(
    "div",
    "mb-gal-fail mb-none",
    txt("mb-gal-failmsg", mt("mb.gal.openFailed.msg")),
    btn("mb-gal-retry", mt("mb.gal.retry.btn"), () => void retry(), txt("", mt("mb.gal.retry.btn")))
  );
  area.append(failBox);
  frame = h("div", "mb-gal mb-ui", bar, noteEl, area); // ★V245e: 描く画面が開いている間の接触は振り分け層を通る。mb-ui が無いと帯の指が描く接触として取られ、ボタンに届かない
  frame.setAttribute("role", "region");
  frame.ariaLabel = mt("mb.lib.tab.gallery.btn");
  screensHost().append(frame);
  if (!resizeBound) {
    resizeBound = true;
    window.addEventListener("resize", place);
    window.addEventListener("orientationchange", () => setTimeout(place, 250));
  }
}

function place(): void {
  if (!open || !frame) return;
  frame.style.setProperty("--mb-gal-top", `${safeInsets().top}px`);
  frame.style.setProperty("--mb-gal-bar-bottom", `${barBottom()}px`);
  if (!failed) void send("rect", rect());
}

function syncButtons(): void {
  const dis = (el: HTMLElement | undefined, off: boolean) => {
    if (!el) return;
    el.classList.toggle("mb-dim", off);
    if (off) el.setAttribute("aria-disabled", "true");
    else el.removeAttribute("aria-disabled");
  };
  dis(B["mb-gal-prev"], !state.back);
  dis(B["mb-gal-next"], !state.forward);
  const rl = B["mb-gal-reload"];
  if (rl) {
    rl.ariaLabel = state.loading ? mt("mb.gal.stop.label") : mt("mb.gal.reload.label");
    rl.replaceChildren(icon(state.loading ? "close" : "restore", 22));
  }
}

/** ギャラリーを出す。path は開く道（投稿は /post?app=1…）。初めて出すときだけネイティブの WebView を作る（起動しただけでは作らない＝A1） */
export async function openGallery(opts: { from: Back; path?: string }): Promise<void> {
  if (!host || !galleryAvailable()) return;
  build();
  from = opts.from;
  backLabel!.textContent = from === "editor" ? mt("mb.gal.back.editor.btn") : mt("mb.gal.back.library.btn");
  frame!.hidden = false;
  open = true;
  if (!unBack) {
    unBack = registerBack(() => {
      galleryBack();
      return true; // ギャラリーが出ている間は、戻るボタンはいつもギャラリーが受ける
    });
  }
  failed = false;
  failBox!.classList.add("mb-none");
  frame!.style.setProperty("--mb-gal-top", `${safeInsets().top}px`);
  frame!.style.setProperty("--mb-gal-bar-bottom", `${barBottom()}px`);
  const args: Record<string, unknown> = { ...rect() };
  if (opts.path) args.path = opts.path;
  await send("show", args);
  syncButtons();
}

/**
 * ★V246: Android の戻るボタン。ギャラリーが出ているとき、ギャラリーの中で戻れれば戻る（"back"）→ 戻れなければギャラリーを隠す（"close"）。出ていなければ "none"。
 * 順の決まりは android/backRules.ts の galleryBackStep（ここは今の姿を渡して、決まった 1 つをする）
 */
function galleryBack(): "back" | "close" | "none" {
  const step = galleryBackStep({ shown: open, canGoBack: state.back });
  if (step === "back") void send("back");
  else if (step === "close") close();
  return step;
}

/** ★V246: ギャラリーが出ている間だけ置く戻るボタンの手（いちばん新しい手が先に呼ばれる＝描く画面・ライブラリの手より先に受ける）。Android だけ（iOS は何もしない） */
let unBack: (() => void) | null = null;

/** 隠す（消さない＝戻ると同じページ） */
export function close(): void {
  unBack?.();
  unBack = null;
  if (!open) return;
  open = false;
  if (frame) frame.hidden = true;
  void send("hide");
}

async function retry(): Promise<void> {
  failed = false;
  failBox?.classList.add("mb-none");
  await send("show", rect());
  await send("reload");
}

/** ギャラリーはネイティブの WebView が Tauri の頁の上に載るので、お知らせは枠の帯の下の行に出す（出ていなければ今のお知らせ） */
function note(msg: string, action?: { label: string; run: () => void }): void {
  if (!open || !noteEl) return void toast(msg);
  noteEl.replaceChildren(txt("mb-gal-notetext", msg));
  if (action) {
    noteEl.append(btn("mb-gal-noteact", action.label, () => {
      hideNote();
      action.run();
    }, txt("", action.label)));
  }
  noteEl.classList.remove("mb-none");
  place();
  if (noteTimer) clearTimeout(noteTimer);
  noteTimer = setTimeout(hideNote, 6000);
}
function hideNote(): void {
  if (!noteEl || noteEl.classList.contains("mb-none")) return;
  noteEl.classList.add("mb-none");
  place();
}

// ─── ネイティブからの事象 ─────────────────────────────────
async function onEvent(e: Record<string, unknown>): Promise<void> {
  // ★V245f: 確かめ画面の印のビルドだけ、数えるだけの記録（作品名・パスは書かない）。印なしの出力では中身ごと消える
  if (__MOBILE_DEVCHECK__ && (e.type === "postDone" || e.type === "receiveDrop" || e.type === "receiveAsk" || e.type === "receiveEnd")) {
    host?.log(`[V245f gallery] ${String(e.type)} hasContinue=${lastPostKey ? 1 : 0}`);
  }
  switch (e.type) {
    case "state":
      state = { back: !!e.back, forward: !!e.forward, loading: !!e.loading, path: String(e.path ?? ""), shown: !!e.shown, loaded: !!e.loaded };
      syncButtons();
      break;
    case "loadFailed":
      // 最初の読み込みに失敗: 四角に 1 行と［もう一度］（ネイティブの WebView は隠す）。描く・保存・書き出しは変わらない
      if (!open) break;
      failed = true;
      failBox?.classList.remove("mb-none");
      await send("hide");
      host?.log("[V245] gallery load failed");
      break;
    case "loaded":
      if (failed) {
        failed = false;
        failBox?.classList.add("mb-none");
      }
      break;
    case "login": {
      const r = String(e.result);
      if (r === "offline") note(mt("mb.gal.login.offline.msg"));
      else if (r === "unavailable") note(mt("mb.gal.login.unavailable.msg"));
      else if (r === "failed") note(mt("mb.gal.login.failed.msg"));
      break;
    }
    case "receiveAsk": {
      // 出し入れの鍵を取る（取れなければ busy を返させる）。鍵は受け取りの終わり（receiveEnd）まで持つ
      const got = acquire();
      if (got) lockReq = e.req;
      await send("receiveGo", { req: e.req, ok: got });
      break;
    }
    case "receiveDrop":
      // ネイティブが 60 秒待っても答えが来なかった受け取り: 一時の名札を捨てる（済んでいれば何も起きない）
      if (typeof e.tag === "string" && host) void host.io().discard(e.tag).catch(() => undefined);
      break;
    case "receiveEnd":
      if (e.req === lockReq) {
        lockReq = null;
        release?.();
      }
      break;
    case "receive":
      if (__MOBILE_DEVCHECK__ && noAnswer) break; // ★V245f: 取り込みの答えを返さない（ネイティブの 60 秒の待ちと receiveDrop を見る）
      await onReceive(e);
      break;
    case "postDone": {
      // ★V245i: 印は先に空にする。保存を待つ間に次の投稿の印が書き換わっても、遅れて終わる保存がそれを消さない・同じ postDone が重なっても 2 回保存しない
      const completedKey = lastPostKey;
      lastPostKey = null;
      if (completedKey) {
        const m = continueMap();
        delete m[completedKey];
        await saveContinue(m);
      }
      break;
    }
    default:
      break;
  }
}

let release: (() => void) | null = null;
let lockReq: unknown = null;
function acquire(): boolean {
  if (release) return false;
  const r = ioLock.acquire("import");
  if (!r) return false;
  release = () => {
    r();
    release = null;
  };
  return true;
}

async function done(req: unknown, r: { ok: true; name: string } | { ok: false; error: string }): Promise<void> {
  // ★V245d (M2): 鍵を放すのは、その受け取り自身のときだけ（ネイティブが先に打ち切って次の受け取りが鍵を取っていたら、遅れて来た終わりで放さない）
  if (lockReq === req) {
    lockReq = null;
    release?.();
  }
  await send("receiveDone", { req, ...r });
}
/** その受け取りがまだ生きているか（ネイティブが 60 秒で打ち切ると receiveEnd で鍵が外れる）。打ち切られたあとは作品を開く・控えを書くことをしない */
const alive = (req: unknown) => lockReq === req;

async function onReceive(e: Record<string, unknown>): Promise<void> {
  const h0 = host;
  const tag = String(e.tag ?? "");
  const req = e.req;
  if (!h0) return void (await done(req, { ok: false, error: "failed" }));
  const io = h0.io();
  const discard = () => io.discard(tag).catch(() => undefined);
  try {
    const sn = await io.sniff(tag);
    if (sn.kind !== "workPv6" && sn.kind !== "workPv5" && sn.kind !== "kwz" && sn.kind !== "ppm") {
      // 作品でない物（画像・ログインの画面など）はライブラリに何も足さない
      await discard();
      return void (await done(req, { ok: false, error: "unsupported_format" }));
    }
    // アルバム「ギャラリーから」が無ければ作る（あれば断られるので無視）
    await h0.port.createAlbum(GALLERY_ALBUM).catch(() => undefined);
    const out = await io.importTo(tag, GALLERY_ALBUM, String(e.name ?? "gallery"));
    const placed = out.placed[0];
    if (!placed) {
      await discard();
      return void (await done(req, { ok: false, error: "unsupported_format" }));
    }
    const intent = e.intent === "continue" ? "continue" : "download";
    const workId = String(e.workId ?? "");
    await h0.refresh({ album: placed.album, name: placed.name }).catch(() => undefined);
    if (intent === "continue") {
      // 描く画面が開いていて保存していない変更があれば、今の［戻る］の道で聞く（やめたら cancelled・取り込んだ作品は残る）
      if (!(await h0.leaveEditor())) return void (await done(req, { ok: false, error: "cancelled" }));
      // ★V245d (M2): 確認の間にネイティブが打ち切っていたら、取り込んだ作品はライブラリに残すだけ（開かない・控えも書かない）
      if (!alive(req)) return void (await done(req, { ok: false, error: "failed" }));
      const k = isWorkId(workId) ? await workKey(placed.album, placed.name) : null;
      // ★V245d (F1): 待つたびに（番号を読んだあと・設定を書き始める前・書いたあと）打ち切られていないかを見直す。打ち切られたあとは控えを書かず作品も開かない
      if (!alive(req)) return void (await done(req, { ok: false, error: "failed" }));
      if (k) {
        const m = continueMap();
        m[k] = { work: workId, at: Date.now() };
        await saveContinue(m);
      }
      if (!alive(req)) return void (await done(req, { ok: false, error: "failed" }));
      await done(req, { ok: true, name: placed.name });
      close();
      void h0.openWork(placed.album, placed.name);
      return;
    }
    await done(req, { ok: true, name: placed.name });
    toastReceived(placed.album, placed.name);
  } catch (err) {
    await discard();
    const code = err instanceof IoRefusal ? err.code : "";
    await done(req, { ok: false, error: code === "too-large" ? "too_large" : code === "unsupported-kind" ? "unsupported_format" : "failed" });
    h0.log(`[V245] receive failed ${code || "error"}`);
  }
}

function toastReceived(album: string, name: string): void {
  // 「ライブラリに入れました」と［開く］
  note(mt("mb.gal.received.msg"), {
    label: mt("mb.gal.open.btn"),
    run: () => {
      close();
      void host?.openWork(album, name);
    },
  });
}

// ─── 投稿（要件 §6）──────────────────────────────────────
/** 描く画面の「その他」の［ギャラリーに投稿］。保存していない変更があれば先に保存（失敗したら投稿しない） */
export async function postFromEditor(): Promise<void> {
  const sc = host?.editor();
  if (!host || !sc || !galleryAvailable()) return;
  if (sc.session.dirty || !sc.session.target) {
    const ok = await sc.save("overwrite", false);
    if (!ok) {
      toast(mt("mb.gal.post.failed.msg"));
      return;
    }
  }
  const tg = sc.session.target;
  if (tg) await postWork({ album: tg.album, name: tg.name }, "editor");
}

/** 保存済みの作品を「渡す予定」にして、投稿画面を開く。続きの控えがあれば parent を付ける */
export async function postWork(ref: { album: string; name: string }, fromWhere: Back): Promise<boolean> {
  if (!host || !galleryAvailable()) return false;
  // ★V246f (部E): .ppm は渡す予定を作らず・ギャラリーも開かない（開いて保存し直せば .memoanima になる）
  if (isPpmName(ref.name)) {
    toast(mt("mb.gal.post.ppm.msg"));
    return false;
  }
  const io = host.io();
  let tag: string;
  try {
    tag = await io.outWork(ref.album, ref.name);
  } catch (e) {
    host.log(`[V245] post outWork failed ${e instanceof IoRefusal ? e.code : "error"}`);
    toast(mt("mb.gal.post.failed.msg"));
    return false;
  }
  const key = await workKey(ref.album, ref.name);
  // ★V245l: 鍵に名前の指紋が入っているので、複製・改名・移した作品は鍵が合わず親が付かない
  const ent = key ? continueMap()[key] : undefined;
  const parent = ent ? ent.work : null;
  const r = await send("plan", { tag, name: ref.name, parent });
  if (!r.ok) {
    toast(mt("mb.gal.post.failed.msg"));
    return false;
  }
  lastPostKey = key; // 続きの元が無い作品は null（postDone で消す物が無い）
  await openGallery({ from: fromWhere, path: postPath(parent) });
  return true;
}
