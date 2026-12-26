// V245r (A-214・REQ_mobile_pip_v1.md v0.3): ライブラリの［小さな窓］（ピクチャーインピクチャー）の画面の側。
//  決まりは pipRules.ts（画面を持たない）。ここは <video>・MP4 の用意・窓の出来事・ライブラリの再生とのつなぎだけ。
// ★作者の決め（12-17 8:35）: 窓のための準備は見せない。再生を始めたら見えない所でMP4を作っておき、［小さな窓］は 1 回押すだけで、いま流れている所から窓に移る。
// ★押した中で（await を挟まずに）currentTime を合わせて窓を出す（V245p P-1: 作り終えるのを待ってから呼ぶと断られる）。
// ★作る間は 1 コマごとに手を離す（YieldGate）。src/mobile/io/（ゲートが見張る消える道）は変えない＝渡す側の FrameSource を包むだけ。
// ★この道は確かめ用の試しの道を呼ばない。
import { projectSource } from "../../editor/frameSource";
import { runMobileExport, MobileExportError, type OutFile } from "../../mobile/io/exportMobile";
import { pipHold, pipNowPlaying } from "../ios/audioSession";
import { platformOs } from "../../platform";
import { mt } from "../i18n";
import { toast } from "../ui/dialogs";
import type { LibraryPreview } from "./preview";
import { songModeWanted } from "./preview";
import { audioState, exportMix } from "./pipMix";
import { PIP_INIT, YieldGate, yieldingSource, pipButtonDim, pipCanShow, pipFrameOf, pipStep, pipTimeOf, type PipCaps, type PipEffect, type PipEvent, type PipShape, type PipState } from "./pipRules";

type PipVideo = HTMLVideoElement & {
  webkitSupportsPresentationMode?: (m: string) => boolean;
  webkitSetPresentationMode?: (m: string) => void;
  webkitPresentationMode?: string;
  requestPictureInPicture?: () => Promise<unknown>;
};

/** 窓の口の有無（<video> を作らずに document と HTMLVideoElement の prototype で見る） */
export function pipCapsOf(): PipCaps {
  const proto = (typeof HTMLVideoElement === "undefined" ? undefined : HTMLVideoElement.prototype) as Partial<PipVideo> | undefined;
  const standard = typeof proto?.requestPictureInPicture === "function" && (document as { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled !== false;
  const webkit = typeof proto?.webkitSetPresentationMode === "function" && typeof proto?.webkitSupportsPresentationMode === "function";
  return { standard, webkit };
}

/** 作ったMP4を書く先（メモリ）。ネイティブの一時ファイルは使わない（窓のためだけの物をライブラリの外へ置かない） */
class MemSink implements OutFile {
  readonly tag = "pip";
  private parts: { at: number; bytes: Uint8Array }[] = [];
  private size = 0;
  async write(position: number, bytes: Uint8Array): Promise<void> {
    this.parts.push({ at: position, bytes: bytes.slice() });
    this.size = Math.max(this.size, position + bytes.length);
  }
  async finish(): Promise<number> {
    return this.size;
  }
  async abort(): Promise<void> {
    this.parts = [];
  }
  blob(): Blob {
    const out = new Uint8Array(this.size);
    for (const p of this.parts) out.set(p.bytes, p.at);
    return new Blob([out], { type: "video/mp4" });
  }
}

const afterPaintReal = (): Promise<void> => new Promise((res) => requestAnimationFrame(() => setTimeout(res, 0)));

export interface PipDeps {
  preview: LibraryPreview;
  /** 再生の場所（<video> と［ここで見る］の札を置く） */
  stage: () => HTMLElement | null;
  /** 選んでいる作品の鍵（アルバム＋名前）。選んでいなければ null */
  workKey: () => string | null;
  /** 読めて開ける作品か（読めなかった・新しすぎるは false） */
  openable: () => boolean;
  /** ファイルの印（ライブラリの印） */
  stamp: () => string;
  /** 作品の名前（島に出す） */
  title: () => string;
  /** 見た目を直す（ボタンの薄さ・札） */
  changed: () => void;
  log: (l: string) => void;
}

export class PipController {
  private st: PipState = PIP_INIT;
  private video: PipVideo | null = null;
  private url: string | null = null;
  private note: HTMLElement | null = null;
  private caps: PipCaps = { standard: false, webkit: false };
  private cancel = { cancelled: false };
  /** 窓を出したときの作品と形（窓の間に別の作品を選んでも、戻すコマはこの作品のもの） */
  private pipProject: unknown = null;
  private pipShape: PipShape | null = null;
  private buildGen = 0;
  /** 記録（確かめ画面の印のビルドが読む）。製品の道はこれを読まない */
  readonly stats = { builds: 0, lastBuildMs: 0, lastBytes: 0, yields: 0, maxHeldMs: 0, opens: 0, lastPath: "-" };

  constructor(private d: PipDeps) {
    this.caps = pipCapsOf();
  }

  /** ボタンを出すか */
  show(): boolean {
    return pipCanShow(platformOs(), this.caps, { selected: this.d.workKey() !== null, openable: this.d.openable() });
  }
  dim(): boolean {
    return pipButtonDim(this.st);
  }
  active(): boolean {
    return this.st.phase === "pip";
  }
  phase(): string {
    return this.st.phase;
  }

  // ---- ライブラリからの知らせ ----
  select(): void {
    this.send({ t: "select", key: this.d.workKey(), stamp: this.d.stamp() });
  }
  playStarted(): void {
    const key = this.d.workKey();
    if (!key || !this.show()) return;
    this.send({ t: "playStart", key, stamp: this.d.stamp() });
  }
  fileChanged(): void {
    const key = this.d.workKey();
    if (!key) return;
    this.send({ t: "fileChanged", key, stamp: this.d.stamp() });
    if (this.d.preview.isPlaying()) this.playStarted();
  }
  /** ほかの再生（ライブラリの▶・描く画面の再生・音声のシート）が始まった */
  otherPlay(): void {
    this.send({ t: "otherPlay" });
  }

  /** ［小さな窓］を押した（★押した中で呼ばれる＝ここから await を挟まずに窓を出す） */
  press(): void {
    this.send({ t: "press" });
  }

  private send(e: PipEvent): void {
    const r = pipStep(this.st, e);
    this.st = r.state;
    for (const fx of r.effects) this.apply(fx);
    this.d.changed();
  }

  private apply(fx: PipEffect): void {
    switch (fx) {
      case "build":
        void this.build();
        break;
      case "cancel":
        this.cancel.cancelled = true;
        this.buildGen++;
        break;
      case "scrap":
        this.scrap();
        break;
      case "toastPreparing":
        toast(mt("mb.lib.pip.preparing.msg"));
        break;
      case "toastFailed":
        toast(mt("mb.lib.pip.failed.msg"));
        break;
      case "open":
        this.open();
        break;
      case "pausePip":
        this.video?.pause();
        break;
      case "resumeFromPip":
        this.leave(true);
        break;
      case "stopAtPip":
        this.leave(false);
        break;
    }
  }

  // ---- 作る ----
  private async build(): Promise<void> {
    const pp = this.d.preview.project();
    if (!pp) {
      this.send({ t: "built", ok: false });
      return;
    }
    const gen = ++this.buildGen;
    this.cancel = { cancelled: false };
    const cancel = this.cancel;
    const t0 = performance.now();
    try {
      const sink = new MemSink();
      const n = pp.frames.length;
      const gate = new YieldGate(performance.now());
      const base = yieldingSource(projectSource(pp), gate, () => performance.now(), afterPaintReal);
      await afterPaintReal();
      const sync = pp.audio?.bgm?.syncMode ?? "audioToAnim";
      const audio = audioState(pp) === "on" ? await exportMix(pp, 0, n - 1, sync) : null;
      await runMobileExport({ kind: "mp4", src: base, scale: 2, whiteBg: true, loopCount: 1, audio, cancel, lockHeld: true }, async () => sink);
      if (gen !== this.buildGen || cancel.cancelled) return;
      this.attach(sink.blob());
      this.stats.builds++;
      this.stats.lastBuildMs = Math.round(performance.now() - t0);
      this.stats.lastBytes = sink.blob().size;
      this.stats.yields = gate.yields;
      this.stats.maxHeldMs = Math.round(gate.maxHeld);
      this.d.log(`[V245r pip] built frames=${n} ms=${this.stats.lastBuildMs} bytes=${this.stats.lastBytes} yields=${gate.yields} maxHeld=${this.stats.maxHeldMs}`);
      this.send({ t: "built", ok: true });
    } catch (e) {
      if (gen !== this.buildGen) return;
      this.d.log(`[V245r pip] build failed ${e instanceof MobileExportError ? e.code : "error"}`);
      this.send({ t: "built", ok: false });
    }
  }

  private attach(blob: Blob): void {
    this.dropVideo();
    this.url = URL.createObjectURL(blob);
    const v = document.createElement("video") as PipVideo;
    v.className = "mb-pip-video";
    v.playsInline = true;
    v.preload = "auto";
    v.setAttribute("playsinline", "");
    v.setAttribute("aria-hidden", "true");
    v.tabIndex = -1;
    v.src = this.url;
    v.addEventListener("webkitpresentationmodechanged", () => this.modeChanged());
    v.addEventListener("leavepictureinpicture", () => this.modeChanged());
    v.addEventListener("pause", () => {
      if (this.st.phase === "pip") pipHold(false);
    });
    v.addEventListener("play", () => {
      if (this.st.phase === "pip" && !v.muted) pipHold(true);
    });
    this.video = v;
    // 頁の一番うしろ（画面の部品の下）に置く。ライブラリを隠しても・描く画面を開いても、<video> は DOM に残る（窓が続く）
    document.body.append(v);
  }

  private dropVideo(): void {
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute("src");
      this.video.load();
      this.video.remove();
      this.video = null;
    }
    if (this.url) {
      URL.revokeObjectURL(this.url);
      this.url = null;
    }
  }

  private scrap(): void {
    if (this.st.phase === "pip") return;
    this.dropVideo();
  }

  // ---- 窓を出す ----
  private shape(): PipShape | null {
    const pp = this.d.preview.project();
    if (!pp) return null;
    return { fps: this.d.preview.fps(), n: pp.frames.length, loop: !!pp.loop, song: songModeWanted(pp) && !this.d.preview.isMuted() };
  }

  private open(): void {
    const v = this.video;
    const sh = this.shape();
    if (!v || !sh) {
      this.send({ t: "opened", ok: false });
      return;
    }
    // いま流れている所から（止めていれば、いまのコマから）
    const head = this.d.preview.headTime();
    v.currentTime = pipTimeOf(head, sh, Number.isFinite(v.duration) ? v.duration : undefined);
    v.loop = !!this.d.preview.loop();
    const quiet = this.d.preview.isMuted() || !this.d.preview.hasSound();
    v.muted = this.d.preview.isMuted();
    let called = false;
    let path = "-";
    // iPad は標準の口・iPhone は webkit の口（V245p P-1・P-2）。押した中で同期に呼ぶ
    const p = v.play();
    void p?.catch(() => undefined);
    try {
      if (this.caps.standard && typeof v.requestPictureInPicture === "function") {
        called = true;
        path = "standard";
        void v.requestPictureInPicture().then(
          () => this.entered(quiet, path),
          () => this.fallbackWebkit(v, quiet)
        );
      } else {
        this.fallbackWebkit(v, quiet);
        return;
      }
    } catch {
      /* 次の口へ */
    }
    if (!called) this.fallbackWebkit(v, quiet);
  }

  private fallbackWebkit(v: PipVideo, quiet: boolean): void {
    try {
      if (typeof v.webkitSetPresentationMode === "function" && v.webkitSupportsPresentationMode?.("picture-in-picture")) {
        v.webkitSetPresentationMode("picture-in-picture");
        // 出来事（webkitpresentationmodechanged）を待つ。800ms たっても変わらなければ失敗
        setTimeout(() => {
          if (this.st.phase === "ready") {
            if (v.webkitPresentationMode === "picture-in-picture") this.entered(quiet, "webkit");
            else this.send({ t: "opened", ok: false });
          }
        }, 800);
        return;
      }
    } catch {
      /* 失敗 */
    }
    this.send({ t: "opened", ok: false });
  }

  /** 窓が出た: ライブラリの再生を止めてから、窓の持ち分を立てて名前を出す（順を逆にしない） */
  private entered(quiet: boolean, path: string): void {
    if (this.st.phase !== "ready") return;
    this.stats.opens++;
    this.stats.lastPath = path;
    this.pipProject = this.d.preview.project();
    this.pipShape = this.shape();
    this.d.preview.stop(true);
    if (!quiet) pipHold(true);
    pipNowPlaying(this.d.title(), () => this.video?.pause());
    this.send({ t: "opened", ok: true });
    this.showNote(true);
  }

  private inPip(): boolean {
    const v = this.video;
    if (!v) return false;
    return v.webkitPresentationMode === "picture-in-picture" || (document as { pictureInPictureElement?: unknown }).pictureInPictureElement === v;
  }

  private modeChanged(): void {
    if (this.st.phase === "ready" && this.inPip()) {
      this.entered(this.d.preview.isMuted() || !this.d.preview.hasSound(), "event");
      return;
    }
    if (this.st.phase !== "pip" || this.inPip()) return;
    // 窓が閉じた。アプリに戻す（inline に戻る）か、×（止まって閉じる）か
    // ×は pause の出来事が少し遅れて来ることがある＝少し待ってから決める
    setTimeout(() => {
      if (this.st.phase !== "pip" || this.inPip()) return;
      const v = this.video;
      this.send({ t: "closed", how: v && !v.paused ? "back" : "x" });
    }, 150);
  }

  /** ［ここで見る］ */
  returnHere(): void {
    const v = this.video;
    if (this.st.phase !== "pip" || !v) return;
    try {
      if (v.webkitPresentationMode === "picture-in-picture") v.webkitSetPresentationMode?.("inline");
      else void (document as { exitPictureInPicture?: () => Promise<void> }).exitPictureInPicture?.();
    } catch {
      /* 閉じられなければ出来事を待つ */
    }
    // 出来事が来ないときの保険
    setTimeout(() => {
      if (this.st.phase === "pip" && !this.inPip()) this.send({ t: "closed", how: "back" });
    }, 600);
  }

  /** 窓を閉じた後: 窓の時刻からコマを決めて、ライブラリの再生をそこから続ける（back）／その所で止める（x） */
  private leave(resume: boolean): void {
    const v = this.video;
    const sh = this.pipShape;
    const was = v ? !v.paused : false;
    pipHold(false);
    pipNowPlaying(null);
    this.showNote(false);
    v?.pause();
    // 窓の間に別の作品を選んでいたら、再生の場所は触らない
    if (v && sh && this.d.preview.project() === this.pipProject) {
      this.d.preview.seek(pipFrameOf(v.currentTime, sh));
      if (resume && was) this.d.preview.toggle();
    }
    this.pipProject = null;
    this.pipShape = null;
  }

  private showNote(on: boolean): void {
    const stage = this.d.stage();
    if (!on) {
      this.note?.remove();
      this.note = null;
      return;
    }
    if (!stage || this.note) return;
    const msg = document.createElement("span");
    msg.className = "mb-pip-msg";
    msg.textContent = mt("mb.lib.pip.note.msg");
    const back = document.createElement("button");
    back.type = "button";
    back.className = "mb-pip-back";
    back.textContent = mt("mb.lib.pip.back.btn");
    for (const ev of ["pointerdown", "pointerup", "click"]) back.addEventListener(ev, (e) => e.stopPropagation());
    back.addEventListener("click", () => this.returnHere());
    const note = document.createElement("div");
    note.className = "mb-pip-note";
    note.append(msg, back);
    for (const ev of ["pointerdown", "pointerup", "click"]) note.addEventListener(ev, (e) => e.stopPropagation());
    stage.append(note);
    this.note = note;
  }

  /** 札の置き直し（ライブラリの画面が作り直されても、窓が出ている間は［ここで見る］の札を出す） */
  syncNote(): void {
    if (this.st.phase === "pip") {
      if (!this.note?.isConnected) {
        this.note = null;
        this.showNote(true);
      }
    } else if (this.note) this.showNote(false);
  }

  /** ライブラリを離れる・作品を替えて窓も無い: 全部手放す（窓が出ている間は呼ばない） */
  dispose(): void {
    if (this.st.phase === "pip") return;
    this.cancel.cancelled = true;
    this.buildGen++;
    this.dropVideo();
    this.st = PIP_INIT;
  }
}
