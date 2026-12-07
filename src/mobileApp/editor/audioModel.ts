// V236 (部C・A-161 の②・REQ_mobile_ui_v1.md §7 の「音声」): 音声のシートの決まり（画面を持たない）。
//
// ★曲（BGM）: 作業コピーは本物の src/editor/core/bgmWork.ts の純関数で持つ。［適用］でコアの口 applyBgmTrack(bgmWorkTrack(w))、
//  ［やめる］は作業コピーを捨てるだけ（作品は変わらない）＝V233 の報告 §2-3 の形。ここは口を呼ぶ順だけを持つ（決まりを書き足さない）。
// ★効果音（SE）: コアの口（addSeTrack・deleteSeTrack・toggleSeMute・renameSeTrack・toggleSePlacement・pushSeVolumeHistory）を呼ぶだけ。
//  すぐ作品に入り、取り消せる（PC と同じ）。
// ★PC の画面の中から写した所（次の Windows の作業でコアへ移す）:
//  ・seVolumeDown／seVolumeInput／seVolumeCommit ＝ src/editor/editor.ts の openAudioPanel → renderSeSection → mkRow の音量のつまみ
//    （onDown で前の値を控える・onInput で `se.volume = v / 100` と変更の印・onChange で違っていれば pushSeVolumeHistory）
//  ・audioGate ＝ src/main.ts の readAudioFile の直の道の門番（読む前に 64MiB・読んだあと 16MiB を超えたら確認）と
//    src/editor/audio.ts の mimeFromExt（mp3・wav・ogg）。モバイルは拡張子ではなく中身で見分けた種類（sniff）から mime を決める
// ★DOM・音の再生・`@tauri-apps/api` を読まない（scripts/v236_smoke.ts [C] が Node で回す）。
import {
  bgmDragTrimEnd,
  bgmDragTrimStart,
  bgmNormTrim,
  bgmTrimEndFromInput,
  bgmTrimStartFromInput,
  bgmWorkDelete,
  bgmWorkFrom,
  bgmWorkHasSound,
  bgmWorkReplace,
  bgmWorkTrack,
  type BgmWork,
} from "../../editor/core/bgmWork";
import type { BgmTrack, SeTrack } from "../../editor/model";

/** 読む前の門番（PC の AUDIO_IMPORT_MAX_BYTES と同じ 64MiB） */
export const AUDIO_MAX_BYTES = 64 * 1024 * 1024;
/** 読んだあと、これを超えたら PC と同じ確認（16MiB） */
export const AUDIO_WARN_BYTES = 16 * 1024 * 1024;

/** 読める形式（中身で見分けた種類 → mime）。動画と m4a は、PC では ffmpeg で音を抜く道なので、モバイルでは受けない */
export const AUDIO_MIME: Readonly<Record<string, string>> = { mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg" };

export type AudioGate = { ok: true; mime: string; warn: boolean; mb: string } | { ok: false; why: "unsupported" | "tooLarge"; mb: string };

/** ★門番: 種類（sniff の kind）と大きさから、読んでよいか。mb は知らせの文に入れる字（PC と同じ丸め） */
export function audioGate(kind: string, size: number): AudioGate {
  const mb = (size / 1024 / 1024).toFixed(0);
  const mime = AUDIO_MIME[kind];
  if (!mime) return { ok: false, why: "unsupported", mb };
  if (size > AUDIO_MAX_BYTES) return { ok: false, why: "tooLarge", mb };
  return { ok: true, mime, warn: size > AUDIO_WARN_BYTES, mb };
}

/** 選んだ音（読んだもの） */
export interface AudioPicked {
  bytes: Uint8Array;
  mime: string;
  name: string;
}

/** ★シートが呼ぶコアの口（描く画面＝EditorCore を受け継ぐクラスが、中の口へつなぐ） */
export interface AudioCore {
  /** 今の作品の曲（無ければ null） */
  bgm(): BgmTrack | null;
  /** 今の作品の効果音（生きた並び） */
  seTracks(): SeTrack[];
  speedIndex(): number;
  /** 今のコマ（0 から） */
  frameIndex(): number;
  /** 置く先のコマ（範囲を選んでいれば範囲・無ければ今のコマ 1 つ） */
  selectedFrames(): number[];
  /** そのコマに、その効果音が置いてあるか */
  sePlacedAt(frame: number, id: string): boolean;
  applyBgmTrack(bgm: BgmTrack | null): void;
  addSeTrack(picked: AudioPicked): void;
  deleteSeTrack(id: string): void;
  toggleSeMute(id: string): void;
  renameSeTrack(id: string, name: string): void;
  toggleSePlacement(id: string, frames: number[]): void;
  pushSeVolumeHistory(id: string, from: number, to: number): void;
  /** 変更の印（PC の `self.dirty = true`） */
  markDirty(): void;
}

/** ★音声のシートの手続き（曲は作業コピー・効果音はすぐ作品へ） */
export class AudioSheetModel {
  /** 曲の作業コピー（開いている間だけ） */
  readonly w: BgmWork;
  private applied = false;
  private seVolBefore = new Map<string, number>();

  constructor(private readonly core: AudioCore) {
    this.w = bgmWorkFrom(core.bgm(), core.speedIndex());
  }

  // ---------------- 曲（BGM） ----------------
  hasSound(): boolean {
    return bgmWorkHasSound(this.w);
  }
  /** ［読み込む］［差し替え］: 名前・mime・外から・トリムを外す・基準の速度は今の速度（ミュート・音量・長さ合わせは残す） */
  loadBgm(picked: AudioPicked): void {
    bgmWorkReplace(this.w, picked, this.core.speedIndex());
  }
  deleteBgm(): void {
    bgmWorkDelete(this.w);
  }
  setMuted(on: boolean): void {
    this.w.muted = on;
  }
  /** 音量（0〜100）。PC と同じ `v / 100` */
  setVolumePct(v: number): void {
    this.w.volume = Math.max(0, Math.min(100, Math.round(v))) / 100;
  }
  volumePct(): number {
    return Math.round(this.w.volume * 100);
  }
  setSyncMode(m: BgmTrack["syncMode"]): void {
    this.w.syncMode = m;
  }
  /** 始まりの欄（秒の字） */
  trimStartText(text: string): void {
    this.w.trimStartMs = bgmTrimStartFromInput(text);
  }
  /** 終わりの欄（秒の字）。始まり以下なら true（知らせて、最後までに戻す＝PC と同じ） */
  trimEndText(text: string): boolean {
    const r = bgmTrimEndFromInput(text, this.w.trimStartMs);
    this.w.trimEndMs = r.endMs;
    return r.invalid;
  }
  /** 波形の上の始まりのつまみを sec へ */
  dragStart(sec: number): void {
    bgmDragTrimStart(this.w, sec);
  }
  /** 波形の上の終わりのつまみを sec へ */
  dragEnd(sec: number): void {
    bgmDragTrimEnd(this.w, sec);
  }
  /** 鳴らす区間（秒） */
  trim(durSec: number): { ts: number; te: number } {
    return bgmNormTrim(this.w, durSec);
  }
  /** 欄に出す字（PC の syncInputs と同じ形） */
  trimTexts(): { start: string; end: string } {
    return { start: (this.w.trimStartMs / 1000).toFixed(3), end: this.w.trimEndMs != null ? (this.w.trimEndMs / 1000).toFixed(3) : "" };
  }
  /** ［適用］: 曲だけを作品へ（効果音は触らない）。1 回だけ */
  apply(): void {
    if (this.applied) return;
    this.applied = true;
    this.core.applyBgmTrack(bgmWorkTrack(this.w));
  }

  // ---------------- 効果音（SE） ----------------
  seAdd(picked: AudioPicked): void {
    this.core.addSeTrack(picked);
  }
  seDelete(id: string): void {
    this.core.deleteSeTrack(id);
  }
  seToggleMute(id: string): void {
    this.core.toggleSeMute(id);
  }
  /** 名前を変える（空・やめたときは何もしない＝PC の `if (v)`） */
  seRename(id: string, name: string | null): void {
    if (name) this.core.renameSeTrack(id, name);
  }
  /** 今のコマ（範囲を選んでいれば範囲）に置く／外す */
  seTogglePlace(id: string): void {
    this.core.toggleSePlacement(id, this.core.selectedFrames());
  }
  /** 置く先の全部に置いてあるか（ボタンの「配置中」） */
  sePlacedAll(id: string): boolean {
    const sel = this.core.selectedFrames();
    return sel.length > 0 && sel.every((i) => this.core.sePlacedAt(i, id));
  }
  /** 音量のつまみ: 触り始め（前の値を控える） */
  seVolumeDown(se: SeTrack): void {
    if (!this.seVolBefore.has(se.id)) this.seVolBefore.set(se.id, se.volume);
  }
  /** 音量のつまみ: 動かしている間（作品の値を直に書いて、変更の印） */
  seVolumeInput(se: SeTrack, pct: number): void {
    this.seVolumeDown(se);
    se.volume = Math.max(0, Math.min(100, Math.round(pct))) / 100;
    this.core.markDirty();
  }
  /** 音量のつまみ: 離した（違っていれば履歴に 1 つ） */
  seVolumeCommit(se: SeTrack): void {
    const before = this.seVolBefore.get(se.id);
    this.seVolBefore.delete(se.id);
    if (before != null && before !== se.volume) this.core.pushSeVolumeHistory(se.id, before, se.volume);
  }
}
