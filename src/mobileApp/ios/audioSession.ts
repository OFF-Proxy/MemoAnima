// V231 (M-4・REQ_mobile_m4_io.md §6 の 5・作者の決定 Q-2＝鳴らす): 作品を再生して音を出すときは、消音（マナーモード）のスイッチに関係なく鳴らす
// （動画のアプリと同じ）。WKWebView の音はアプリの AVAudioSession を見ないので、iOS 17 からの頁の口 navigator.audioSession を使う。
// ★描いているだけ・開いただけでは "playback" にしない（他のアプリの音楽を止めない）。音のある再生を始めたときだけ "playback"、
//  止めたら "auto"（WebKit の既定＝頁の音は消音のスイッチに従い、他のアプリの音と混ざる形）に戻す。
// ★口が無い環境（Android・PC・古い iOS）では何もしない。
type AudioSessionLike = { type: string };

export function audioSessionOf(nav: unknown = typeof navigator === "undefined" ? undefined : navigator): AudioSessionLike | null {
  const s = (nav as { audioSession?: AudioSessionLike } | undefined)?.audioSession;
  return s && typeof s === "object" && "type" in s ? s : null;
}

/** 音のある再生を始めた（true）・止めた（false） */
export function playbackSession(on: boolean, nav?: unknown): void {
  const s = audioSessionOf(nav);
  if (!s) return;
  const want = on ? "playback" : "auto";
  try {
    if (s.type !== want) s.type = want;
  } catch {
    /* 設定できない環境は何もしない */
  }
}
