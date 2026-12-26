// ★V233 (A-161 の①): 曲（BGM）の作業コピーの決まり。画面・DOM・音の再生を読まない純関数。
//
// 音のパネル（PC は src/editor/editor.ts の openAudioPanel・次にモバイルの音声のシート）は、開いたときに作業コピーを作り、
// 差し替える・消す・トリムを直すをここで行い、［適用］で bgmWorkTrack(w) を作ってコアの applyBgmTrack に渡す。
// やめたら作業コピーを捨てるだけ（作品は変わらない）。字の動きは V232 までの openAudioPanel の中と同じ（決-12）。
//
// ■ 呼ぶ順（PC の音のパネル）
//   開く: w = bgmWorkFrom(project.audio?.bgm ?? null, project.speedIndex)
//   ファイルを選んだ: bgmWorkReplace(w, picked, project.speedIndex)（基準の速度は今の速度・トリムを外す）
//   消す: bgmWorkDelete(w)
//   トリム: 欄は bgmTrimStartFromInput／bgmTrimEndFromInput、波形の取っ手は bgmDragTrimStart／bgmDragTrimEnd、
//     波形を動かす頭出しは bgmSeekTrimStart。鳴らす区間と線は bgmNormTrim(w, 曲の長さ)
//   ［適用］: core.applyBgmTrack(bgmWorkTrack(w))
//
// ★作業コピーは**その場で書き換える**（パネルの中の手続きが同じ 1 つの w を持ち回る＝前と同じ形）。
import { normPitch, type BgmTrack } from "../model";

/** 曲の作業コピー（パネルを開いている間だけ。やめたら捨てる） */
export interface BgmWork {
  /** 曲のバイト列（無い・消したなら null） */
  bytes: Uint8Array | null;
  mime: string;
  /** 表示用のファイル名（外から付けた曲だけ・任意） */
  name: string | undefined;
  source: BgmTrack["source"];
  muted: boolean;
  /** 0..1 */
  volume: number;
  trimStartMs: number;
  /** null＝曲の最後まで */
  trimEndMs: number | null;
  syncMode: BgmTrack["syncMode"];
  /** 付けた時点の速度の段（速度連動の基準） */
  baseSpeedIndex: number;
  /** V244s: 声の高さ（半音・整数・−12〜+12・0＝高さ無し）。ファイルで差し替えても残す（音量と同じ扱い） */
  pitch: number;
  /** 消すを押した（［適用］で曲を外す） */
  deleted: boolean;
}

/** 開いたとき: 今の作品の曲から作業コピーを作る（曲が無ければ空の作業コピー＝基準の速度は今の速度） */
export function bgmWorkFrom(orig: BgmTrack | null, speedIndex: number): BgmWork {
  return {
    bytes: orig?.data ?? null,
    mime: orig?.mime ?? "audio/wav",
    name: orig?.name as string | undefined,
    source: (orig?.source ?? "external") as BgmTrack["source"],
    muted: orig?.muted ?? false,
    volume: orig?.volume ?? 1,
    trimStartMs: orig?.trimStartMs ?? 0,
    trimEndMs: (orig?.trimEndMs ?? null) as number | null,
    syncMode: (orig?.syncMode ?? "audioToAnim") as BgmTrack["syncMode"],
    baseSpeedIndex: orig?.baseSpeedIndex ?? speedIndex,
    pitch: normPitch(orig?.pitch) ?? 0,
    deleted: false,
  };
}

/** ファイルを選んで差し替えた: 名前・mime・外から付けた曲・トリムを外す・基準の速度は今の速度（M5-1: 付けた時点の速度が連動の基準）。
 *  ミュート・音量・長さ合わせ・声の高さ（V244s）はそのまま */
export function bgmWorkReplace(w: BgmWork, picked: { bytes: Uint8Array; mime: string; name: string }, speedIndex: number): void {
  w.bytes = picked.bytes;
  w.mime = picked.mime;
  w.name = picked.name;
  w.source = "external";
  w.deleted = false;
  w.trimStartMs = 0;
  w.trimEndMs = null;
  w.baseSpeedIndex = speedIndex;
}

/** V244s: 声の高さを入れる（半音）。−12〜+12 の整数で 0 でないものだけ通す（ほかは 0＝高さ無し）。入れた値（0 を含む）を返す */
export function bgmWorkSetPitch(w: BgmWork, semitones: unknown): number {
  w.pitch = normPitch(semitones) ?? 0;
  return w.pitch;
}

/** 消すを押した（［適用］で曲を外す） */
export function bgmWorkDelete(w: BgmWork): void {
  w.deleted = true;
  w.bytes = null;
}

/** 作業コピーに鳴らす曲があるか（消していない・バイト列がある） */
export function bgmWorkHasSound(w: BgmWork): boolean {
  return !(w.deleted || !w.bytes);
}

/** 鳴らす区間（秒）。durSec＝曲の長さ（読めていなければ 0）。始まりは曲の終わりの 0.05 秒前まで・終わりが始まり以下なら曲の最後まで */
export function bgmNormTrim(w: Pick<BgmWork, "trimStartMs" | "trimEndMs">, durSec: number): { ts: number; te: number } {
  const dur = durSec;
  const ts = Math.max(0, Math.min(w.trimStartMs / 1000, Math.max(0, dur - 0.05)));
  let te = w.trimEndMs != null ? Math.min(w.trimEndMs / 1000, dur) : dur;
  if (te <= ts) te = dur;
  return { ts, te };
}

/** 始まりの欄（秒の字）→ ms。読めなければ 0・負なら 0（終わりは見ない＝前と同じ） */
export function bgmTrimStartFromInput(text: string): number {
  return Math.max(0, Math.round(Number(text) * 1000) || 0);
}

/** 終わりの欄（秒の字）→ ms。空なら null（曲の最後まで）。始まり以下なら invalid（知らせて null） */
export function bgmTrimEndFromInput(text: string, trimStartMs: number): { endMs: number | null; invalid: boolean } {
  const v = text.trim();
  const endMs = v === "" ? null : Math.max(0, Math.round(Number(v) * 1000) || 0);
  if (endMs != null && endMs <= trimStartMs) return { endMs: null, invalid: true };
  return { endMs, invalid: false };
}

/** 波形の始まりの取っ手を sec（秒）へ: 終わりが始まり以下になったら終わりを外す */
export function bgmDragTrimStart(w: BgmWork, sec: number): void {
  w.trimStartMs = Math.max(0, Math.round(sec * 1000));
  if (w.trimEndMs != null && w.trimEndMs <= w.trimStartMs) w.trimEndMs = null;
}

/** 波形の終わりの取っ手を sec（秒）へ: 始まりより後のときだけ動く */
export function bgmDragTrimEnd(w: BgmWork, sec: number): void {
  const ms = Math.round(sec * 1000);
  w.trimEndMs = ms > w.trimStartMs ? ms : w.trimEndMs;
}

/** 波形を左右に動かす頭出し（R-3）: 始まりを dSec 秒だけ戻す（0〜曲の長さに収める）。動いた量（ms）を返す */
export function bgmSeekTrimStart(w: BgmWork, dSec: number, durSec: number): number {
  const before = w.trimStartMs;
  const durMs = durSec * 1000;
  w.trimStartMs = Math.round(Math.max(0, Math.min(durMs, before - dSec * 1000)));
  return w.trimStartMs - before;
}

/** ［適用］: 作業コピーから作品に書き戻す曲を組む（消した・無いなら null）。キーの並びは保存のバイトに効く＝変えない */
export function bgmWorkTrack(w: BgmWork): BgmTrack | null {
  if (w.deleted || !w.bytes) return null;
  const track: BgmTrack = {
    source: w.source,
    mime: w.mime,
    data: w.bytes,
    muted: w.muted,
    volume: w.volume,
    trimStartMs: w.trimStartMs,
    trimEndMs: w.trimEndMs,
    syncMode: w.syncMode,
    baseSpeedIndex: w.baseSpeedIndex,
    name: w.name,
  };
  // V244s: 声の高さは 0 でないときだけ、今のキーの並びの最後に（0・無いは鍵を持たない）
  const pitch = normPitch(w.pitch);
  if (pitch !== undefined) track.pitch = pitch;
  return track;
}
