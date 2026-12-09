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
import { getAudioCtx } from "../../editor/audio";
import { t } from "../../i18n";

type AudioSessionLike = { type: string; state?: string; addEventListener?: (t: string, fn: () => void) => void };

export function audioSessionOf(nav: unknown = typeof navigator === "undefined" ? undefined : navigator): AudioSessionLike | null {
  const s = (nav as { audioSession?: AudioSessionLike } | undefined)?.audioSession;
  return s && typeof s === "object" && "type" in s ? s : null;
}

/** 音のある再生を始めた（true）・止めた（false） */
export function playbackSession(on: boolean, nav?: unknown): void {
  const s = audioSessionOf(nav);
  if (!s) return;
  installAudioRecovery(s);
  if (on) everPlayed = true;
  const want = on ? "playback" : "auto";
  try {
    if (s.type !== want) s.type = want;
  } catch {
    /* 設定できない環境は何もしない */
  }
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
export function resetSharedAudio(why: string, close: () => void = () => void getAudioCtx().close().catch(() => {})): boolean {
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
