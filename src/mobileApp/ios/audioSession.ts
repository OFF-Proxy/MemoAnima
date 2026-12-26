// V231 (M-4・REQ_mobile_m4_io.md §6 の 5・作者の決定 Q-2＝鳴らす): 作品を再生して音を出すときは、消音（マナーモード）のスイッチに関係なく鳴らす
// （動画のアプリと同じ）。WKWebView の音はアプリの AVAudioSession を見ないので、iOS 17 からの頁の口 navigator.audioSession を使う。
// ★描いているだけ・開いただけでは "playback" にしない（他のアプリの音楽を止めない）。音のある再生を始めたときだけ "playback"、
//  止めたら "auto"（WebKit の既定＝頁の音は消音のスイッチに従い、他のアプリの音と混ざる形）に戻す。
// ★口が無い環境（Android・PC・古い iOS）では何もしない。
// ★V241k (A-212・作者の声 12-09 20:54〜21:18): 裏にいる間にほかのアプリが音を使うと、WKWebView の共有の AudioContext が、戻ったあと止まったまま、
//  または「動いている」のに鳴らない形で残り、再起動まで鳴らなかった（WebKit の不具合 217606・243727・291892 と同じ形）。
//  共有の AudioContext は src/editor/audio.ts の 1 つで、ensureAudioRunning は running なら何もしない＝作り直す道が無い。
//  そこで iOS（口がある環境）だけ、アプリが前に戻ったときと、口の state が interrupted から戻ったときに、鳴らしている所を止めてから
//  共有の AudioContext を閉じる（閉じたものは audio.ts の sharedCtx が次に使うときに作り直す＝次に押した中で新しいものが resume される）。
//  audio.ts は変えない。
// ★V245v (A-267): 作り直しは releaseAudioCtx（閉じかけの ctx を次の人に渡さない）。ファイルや写真を選ぶ画面・共有の画面から戻ったときも作り直す。
//  音のある再生のたびに 2 行を記録し、曲が読めない・音の時計が進まないときは知らせる（watchPlayback）。記録に名前・パスを書かない。
import { audioCtxInfo, releaseAudioCtx, setAudioLogSink, type AudioPreview } from "../../editor/audio";
import { t } from "../../i18n";

type AudioSessionLike = { type: string; state?: string; addEventListener?: (t: string, fn: () => void) => void };

export function audioSessionOf(nav: unknown = typeof navigator === "undefined" ? undefined : navigator): AudioSessionLike | null {
  const s = (nav as { audioSession?: AudioSessionLike } | undefined)?.audioSession;
  return s && typeof s === "object" && "type" in s ? s : null;
}

// ★V245r (A-214・部A): 小さな窓（ピクチャーインピクチャー）の持ち分。口の値は「今までの 1 つの値（playbackSession）」か「窓の持ち分（pipHold）」の
//  どちらかが立っていれば "playback"、両方とも下りていれば "auto"。ほかの再生の stop() が playbackSession(false) を呼んでも、窓で流している間は消えない
//  （消音のスイッチを入れていると窓の音が消えた＝V245q の★3 の候補）。今の呼び出しの字と振る舞いは変えない（窓が持っていないときは前と同じ）。
let baseOn = false;
let pipOn = false;

function applySession(s: AudioSessionLike): void {
  const want = baseOn || pipOn ? "playback" : "auto";
  try {
    if (s.type !== want) s.type = want;
  } catch {
    /* 設定できない環境は何もしない */
  }
}

const playListeners = new Set<() => void>();
/** ★V245r: 音のある再生が始まった（playbackSession(true)）ときに呼ばれる。小さな窓が、ほかの再生（描く画面・音声のシート）が始まったら止まるために使う */
export function onPlaybackStart(fn: () => void): () => void {
  playListeners.add(fn);
  return () => playListeners.delete(fn);
}

/** 音のある再生を始めた（true）・止めた（false） */
export function playbackSession(on: boolean, nav?: unknown): void {
  if (on) for (const fn of [...playListeners]) fn();
  const s = audioSessionOf(nav);
  if (!s) return;
  installAudioRecovery(s);
  if (on) everPlayed = true;
  baseOn = on;
  applySession(s);
}

/** ★V245r: 窓の持ち分（窓が音を出している間 true。窓の中で止めたら false・流したら true・閉じたら false） */
export function pipHold(on: boolean, nav?: unknown): void {
  pipOn = on;
  const s = audioSessionOf(nav);
  if (!s) return;
  installAudioRecovery(s);
  if (on) everPlayed = true;
  applySession(s);
}
/** 検査と確かめ画面: 今の持ち分 */
export function sessionHolds(): { base: boolean; pip: boolean } {
  return { base: baseOn, pip: pipOn };
}

// ---------------- ★V241k (A-212): 前に戻ったとき・中断から戻ったときに作り直す ----------------

/** 鳴らしている所を止める手（ライブラリの再生・描く画面の再生・音声のシートの［試す］と［聞く］）。作り直す前に全部呼ぶ */
const stoppers = new Set<() => void>();
/** 止める手を登録する（返す関数で外す）。iOS でなくても登録してよい（呼ばれないだけ） */
export function onAudioReset(fn: () => void): () => void {
  stoppers.add(fn);
  return () => stoppers.delete(fn);
}
let installed = false;
let everPlayed = false;
let lastState: string | undefined;
/** 作り直した回数と理由（確かめ画面の印のビルドが読む） */
export const audioResetLog: { n: number; last: string } = { n: 0, last: "-" };

/** 鳴らしている所を止めてから、共有の AudioContext を閉じる。一度も鳴らしていなければ何もしない（AudioContext を作らない） */
export function resetSharedAudio(why: string, close: () => void = releaseAudioCtx): boolean {
  if (!everPlayed) return false;
  for (const fn of [...stoppers]) {
    try {
      fn();
    } catch {
      /* 止める手の失敗で作り直しを止めない */
    }
  }
  try {
    close();
  } catch {
    /* もう閉じている */
  }
  audioResetLog.n++;
  audioResetLog.last = why;
  diagLog?.(`[audio] ctx reset reason=${why} n=${audioResetLog.n} serial=#${audioCtxInfo().serial}`);
  return true;
}

/** 口がある環境（iOS）で 1 回だけ付ける。前に戻ったとき（visibilitychange で visible）と、口の state が interrupted から戻ったとき */
function installAudioRecovery(s: AudioSessionLike): void {
  if (installed) return;
  installed = true;
  lastState = s.state;
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") resetSharedAudio("visible");
    });
  }
  try {
    s.addEventListener?.("statechange", () => {
      const was = lastState;
      lastState = s.state;
      if (was === "interrupted" && s.state !== "interrupted") resetSharedAudio("interrupted");
    });
  } catch {
    /* 口に出来事が無い環境 */
  }
}

/** 確かめ画面の印のビルドだけが読む: 口の有無と type・state */
export function audioSessionState(nav?: unknown): string {
  const s = audioSessionOf(nav);
  return s ? `type=${s.type} state=${s.state ?? "-"}` : "none";
}

// ---------------- ★V241k (A-212 の E-4): 島（Dynamic Island）と操作パネルの表示 ----------------

/**
 * 再生している間の島と操作パネル。消音でも鳴らす（口を "playback"）と、WebKit は頁を再生中として扱い、島に「localhost」と出していた。
 *  名前を渡すと、島と操作パネルに作品の名前とアプリの名前（app.name.label）を出し、そこから止めると stop を呼ぶ（作品の再生も止まる）。null で消す。
 *  navigator.mediaSession が無い環境（PC・Android の古い WebView）は何もしない
 */
export function nowPlaying(title: string | null, stop?: () => void, nav: unknown = typeof navigator === "undefined" ? undefined : navigator): void {
  // ★V245r: 窓が名前を出している間は、ほかの再生の nowPlaying（消すのも含む）で島を書き換えない。窓が下ろしたら、覚えておいた今までの形に戻す
  baseTitle = title;
  baseStop = stop;
  if (pipTitle !== null) return;
  writeNowPlaying(title, stop, nav);
}

let baseTitle: string | null = null;
let baseStop: (() => void) | undefined;
let pipTitle: string | null = null;

/** ★V245r: 窓が名前を出す（title）・下ろす（null＝今までの形に戻す）。stop は島から止められたときの手（窓を止める） */
export function pipNowPlaying(title: string | null, stop?: () => void, nav: unknown = typeof navigator === "undefined" ? undefined : navigator): void {
  pipTitle = title;
  if (title !== null) writeNowPlaying(title, stop, nav);
  else writeNowPlaying(baseTitle, baseStop, nav);
}

function writeNowPlaying(title: string | null, stop: (() => void) | undefined, nav: unknown): void {
  const ms = (nav as { mediaSession?: { metadata: unknown; playbackState: string; setActionHandler?: (a: string, fn: (() => void) | null) => void } } | undefined)?.mediaSession;
  if (!ms) return;
  try {
    const Meta = (globalThis as { MediaMetadata?: new (init: { title: string; artist: string }) => unknown }).MediaMetadata;
    if (title !== null && Meta) {
      ms.metadata = new Meta({ title, artist: t("app.name.label") });
      ms.playbackState = "playing";
      for (const a of ["pause", "stop"]) ms.setActionHandler?.(a, () => stop?.());
    } else {
      ms.metadata = null;
      ms.playbackState = "none";
      for (const a of ["pause", "stop", "play"]) ms.setActionHandler?.(a, null);
    }
  } catch {
    /* 設定できない環境は何もしない */
  }
}

// ---------------- ★V245v (A-267): 再生ごとの記録と、音が出ないときの手当て ----------------

/** 記録の流し先（最初の再生で呼ぶ側が渡す） */
let diagLog: ((line: string) => void) | null = null;
/** 鳴らし始めてから、音の時計が進んだかを見るまで */
export const PLAY_CHECK_MS = 500;
/** 読めないと知らせた曲（大きさと中身の和。同じ曲で繰り返さない） */
const noticed = new Set<string>();

export interface PlaybackWatch {
  log(line: string): void;
  notice(kind: "bgm" | "silent"): void;
  /** まだ同じ再生を続けているか */
  alive(): boolean;
  /** 利用者が再生を押したのと同じ口（作り直しで止まったあとに呼ぶ） */
  retry(): void;
}

function songKey(data: Uint8Array): string {
  let h = 0;
  const step = Math.max(1, Math.floor(data.length / 4096));
  for (let i = 0; i < data.length; i += step) h = (h * 31 + data[i]) >>> 0;
  return `${data.length}:${h}`;
}

/** 再生の音の用意（preparePlay）を見張る。1 つの AudioPreview に 1 回だけ付ける。
 *  用意が済んだら 1 行・鳴らし始めて 0.5 秒あとに 1 行。曲が読めなければ 1 回知らせる。
 *  音の時計が進んでいなければ、共有の AudioContext を作り直して 1 回だけ鳴らし直し、それでも進まなければ知らせる。 */
export function watchPlayback(preview: AudioPreview, w: PlaybackWatch): void {
  const orig = preview.preparePlay.bind(preview);
  let gen = 0;
  let retrying = false;
  let retryTag = 0;
  preview.preparePlay = async (track, se) => {
    const my = ++gen;
    const retried = retrying;
    retrying = false;
    diagLog = w.log;
    setAudioLogSink(w.log);
    const r = await orig(track, se);
    const wantBgm = !!track && !track.muted;
    if (my !== gen || (!wantBgm && se.length === 0)) return r;
    const bgm = !wantBgm ? "none" : preview.lastBgm === "failed" ? `failed(${preview.lastBgmError})` : preview.lastBgm;
    const c = audioCtxInfo();
    w.log(`[audio] play ctx=#${c.serial}/${c.state} ${audioSessionState()} bgm=${bgm} se=${se.length}`);
    if (wantBgm && track && !r.bgm) {
      const key = songKey(track.data);
      if (!noticed.has(key)) {
        noticed.add(key);
        w.notice("bgm");
      }
      if (se.length === 0) return r; // 鳴らす物が無い＝時計は見ない
    }
    const ctx = r.ctx;
    const t0 = ctx ? ctx.currentTime : 0;
    setTimeout(() => {
      if (my !== gen || !w.alive()) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      const moved = !!ctx && ctx.currentTime > t0;
      w.log(`[audio] play +${PLAY_CHECK_MS}ms clock=${moved ? "moving" : "stopped"}`);
      if (moved) return;
      if (retried) w.notice("silent");
      else if (resetSharedAudio("stalled")) {
        retrying = true;
        const tag = ++retryTag;
        w.retry();
        // ★V245x: 鳴らし直しの頼みが preparePlay に着かなかったとき（止めた・別の画面になったなど）、印が次の再生へ持ち越されて、最初の止まりで作り直さず知らせてしまわないように
        setTimeout(() => {
          if (tag === retryTag) retrying = false;
        }, 2000);
      }
    }, PLAY_CHECK_MS);
    return r;
  };
}
