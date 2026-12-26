// M6-2 音声サブシステム → M5-1 で複数トラック（BGM+SE）対応に拡張
// - kwz由来PCM の WAV 化（.animemo 埋め込み用）
// - プレビュー再生（BGM=速度連動 playbackRate・SE=コマ発火。エディタ/ライブラリ共用）
// - MP4書き出し用の最終ミックス（OfflineAudioContext で1本にレンダリング）
//   ミックスの尺・SE時刻・rate の計算は純関数 computeMixPlan に分離（m5_smoke で機械検証）

import { FPS_TABLE, normPitch, type BgmTrack, type SeTrack } from "./model";
import { shiftPitch } from "./pitch";
import type { ExportAudio } from "./exporter";
import { t } from "../i18n";

/** Int16 PCM → WAV バイト列（44byteヘッダ＋PCM・16bit）。channels>1 はインターリーブ済みを渡す */
export function pcmS16ToWav(
  pcm: Int16Array,
  sampleRate: number,
  channels: number
): Uint8Array {
  const dataSize = pcm.length * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const v = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  v.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  v.setUint32(16, 16, true); // fmt チャンクサイズ
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * channels * 2, true); // byteRate
  v.setUint16(32, channels * 2, true); // blockAlign
  v.setUint16(34, 16, true); // bits
  writeStr(36, "data");
  v.setUint32(40, dataSize, true);
  new Int16Array(buf, 44).set(pcm);
  return new Uint8Array(buf);
}

/** M16 (X-1): 44バイトヘッダ WAV（pcmS16ToWav 由来）の PCM を n 回連結する。
 *  各周は同じ整数サンプル列＝**周ごとに頭から**の繰り返し。単純連結なので境界に無音も欠落も出ず、
 *  周ごとに丸め直さない＝丸め誤差の累積もない（総サンプル数＝1周ぶん×n で決定的）。n<=1 は同一参照を返す。 */
export function repeatWav(wav: Uint8Array, n: number): Uint8Array {
  if (n <= 1) return wav;
  const HDR = 44; // pcmS16ToWav は data チャンクを offset 36・PCM を 44 から書く（canonical）
  const pcm = wav.subarray(HDR);
  const dataSize = pcm.length * n;
  const out = new Uint8Array(HDR + dataSize);
  out.set(wav.subarray(0, HDR), 0);
  for (let k = 0; k < n; k++) out.set(pcm, HDR + k * pcm.length);
  const v = new DataView(out.buffer);
  v.setUint32(4, 36 + dataSize, true); // RIFF chunk size
  v.setUint32(40, dataSize, true); // data chunk size
  return out;
}

/** ★V216b (A-134・C-28): 44バイトヘッダ WAV（pcmS16ToWav 由来）の終わりに無音を足して `sec` 秒にする（短くはしない）。
 *  曲が主の回数つきの書き出しで、曲の 1 回ぶんを 1 回ぶんの映像（曲の長さ×fps を切り上げたコマ）の長さにそろえる */
export function padWavToSec(wav: Uint8Array, sec: number): Uint8Array {
  const HDR = 44;
  const v0 = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const ch = v0.getUint16(22, true);
  const rate = v0.getUint32(24, true);
  const block = ch * 2;
  const want = Math.round(sec * rate) * block;
  const pcmLen = wav.length - HDR;
  if (want <= pcmLen) return wav;
  const out = new Uint8Array(HDR + want); // 足したところは 0＝無音
  out.set(wav, 0);
  const v = new DataView(out.buffer);
  v.setUint32(4, 36 + want, true);
  v.setUint32(40, want, true);
  return out;
}

/** ★V216b (A-134・C-28): MP4 の回数つきの書き出しの並べ方（純関数・m5／v216b の検査が見る）。
 *  - 曲が主（`audio.songPrimary`＝「曲の長さ」で BGM がある）で回数 2 回以上: 1 回ぶんの映像は「曲の長さ×fps を切り上げたコマ」
 *    （その中でアニメを繰り返す）・曲の 1 回ぶんはその長さまで終わりに無音を足す＝1 回ぶんの絵と音の長さをそろえてから回数ぶん並べる
 *    （映像は全部のコマを渡すので `-stream_loop` を使わない＝syncMode は "audioToAnim" の引数の形）。曲の頭ごとにアニメも頭から
 *  - それ以外は今のまま（アニメの 1 周を回数ぶん・音は 1 回ぶんを回数ぶんつなぐ）。回数 1 は音も映像も今と同じ */
export function mp4LoopPlan(
  srcCount: number,
  fps: number,
  loops: number,
  audio: ExportAudio | null
): { total: number; cycle: number; frameOf: (i: number) => number; audio: ExportAudio | null } {
  const songLoop = loops > 1 && !!audio && audio.songPrimary === true;
  if (!songLoop) {
    const effAudio =
      audio && loops > 1
        ? { wav: repeatWav(audio.wav, loops), durationSec: audio.durationSec * loops, syncMode: audio.syncMode }
        : audio;
    return { total: srcCount * loops, cycle: srcCount, frameOf: (i) => i % srcCount, audio: effAudio };
  }
  const f = fps > 0 ? fps : 8;
  const cycle = Math.max(1, Math.ceil(audio!.durationSec * f - 1e-9));
  const cycleSec = cycle / f;
  return {
    total: cycle * loops,
    cycle,
    frameOf: (i) => (i % cycle) % srcCount,
    audio: {
      wav: repeatWav(padWavToSec(audio!.wav, cycleSec), loops),
      durationSec: cycleSec * loops,
      syncMode: "audioToAnim",
    },
  };
}

/** ファイル拡張子から mime（対応: mp3/wav/ogg） */
export function mimeFromExt(name: string): string | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  switch (ext) {
    case "mp3":
      return "audio/mpeg";
    case "wav":
      return "audio/wav";
    case "ogg":
      return "audio/ogg";
    default:
      return null;
  }
}

/** バイト列をデコードして AudioBuffer を得る（duration算出＆プレビュー用） */
export async function decodeAudio(bytes: Uint8Array): Promise<AudioBuffer> {
  const ctx = sharedCtx();
  // decodeAudioData はバッファを破壊し得るためコピーを渡す
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return await ctx.decodeAudioData(ab);
}

/** V244s: 音を読んで声の高さを変える。pitch が 0・無いなら decodeAudio と同じ（元の AudioBuffer をそのまま）。失敗（読めない・計算できない）は投げる。
 *  プレビュー（AudioPreview）と書き出し（renderExportMix）が通る道の部品（聞いた音と書き出した音を同じにする） */
export async function decodeAudioPitched(bytes: Uint8Array, pitch: number | undefined): Promise<AudioBuffer> {
  const buf = await decodeAudio(bytes);
  return normPitch(pitch) === undefined ? buf : await shiftPitch(buf, pitch);
}

/** V244s: 読んだ音の控え。引き方は「元のバイト列と高さの組」（トラックの実体だけでは引かない＝高さを変えたあとに古い音が鳴らない）。
 *  failed＝高さを変えられず元の音のままの控え（次に用意するときにもう一度試す） */
interface Decoded {
  data: Uint8Array;
  pitch: number;
  buf: AudioBuffer;
  failed: boolean;
}
const decodedFresh = (e: Decoded | null | undefined, data: Uint8Array, pitch: number | undefined): e is Decoded =>
  !!e && e.data === data && e.pitch === (normPitch(pitch) ?? 0);

/** V244s: 聞くための読み。高さを変えられなければ元の音のまま鳴らし（ログに 1 行・作品名もパスも書かない）、failed を立てる。
 *  読めない（デコード不可）は投げる＝呼ぶ側が「鳴らさない」にする（今までと同じ） */
async function decodeForPreview(data: Uint8Array, pitch: number | undefined): Promise<Decoded> {
  const p = normPitch(pitch) ?? 0;
  const plain = await decodeAudio(data);
  if (p === 0) return { data, pitch: 0, buf: plain, failed: false };
  try {
    return { data, pitch: p, buf: await shiftPitch(plain, p), failed: false };
  } catch (e) {
    logSink?.(`[audio] pitch failed (preview) ${e instanceof Error ? e.name : "error"}`);
    return { data, pitch: p, buf: plain, failed: true };
  }
}

// ---------------- V172 (G-2): 共有 AudioContext と、その復帰 ----------------
//
// 音はアプリ全体で **1 つの AudioContext** を共有する（エディタの再生・SE・ライブラリのプレビュー）。
// Mac（WKWebView）ではスリープ復帰などで state が標準外の **"interrupted"** に落ち、
// `=== "suspended"` の判定では拾えず resume されない＝以後ずっと無音・再起動まで戻らない（v1.7.0 の実機報告）。
// ここでは「running でなければ resume・resume できなければ作り直す」を **1 か所**（`ensureAudioRunning`）に寄せ、
// state の変化を **W-10 の枠でログに 1 行**残す（作品名・パスは書かない。書くのは state・visibility・秒数だけ）。

/** V172: 選んだ音声ファイル（ダイアログの結果）。読むのは別の関数（`main.ts readAudioFile`）。 */
export interface AudioPick {
  path: string;
  name: string;
  ext: string;
}

/** ログの流し先（`main.ts` が `append_log` へ橋渡しする）。無ければ書かない（Node のスモークでも安全）。 */
let logSink: ((line: string) => void) | null = null;
export function setAudioLogSink(fn: ((line: string) => void) | null): void {
  logSink = fn;
}

/** `resume()` がこれだけ待っても返ってこなければ「復帰できない」とみなして作り直す。
 *  WebKit の interrupted は `resume()` の Promise が**割り込みが終わるまで返ってこない**ことがあり、
 *  スリープ復帰では割り込みが終わらない（＝永遠に待つ）ため。 */
export const AUDIO_RESUME_TIMEOUT_MS = 1500;

/** 「スリープしていた」の目安: 1 秒おきの tick がこれ以上飛んでいたら、その間タイマーが止まっていた。 */
const SLEEP_GAP_SEC = 5;

let _ctx: AudioContext | null = null;
/** V245v: 共有 ctx の通し番号（作るたびに 1 増える。ログで作り直しを見分ける） */
let _serial = 0;
/** 1 秒おきの tick（前回からの経過で「スリープしていたか」を推定する） */
let tickTimer: ReturnType<typeof setInterval> | null = null;
let lastTick = 0;
/** 直近に見つけた大きな飛び（秒）とその時刻。statechange が tick より先に届いても、少し前の飛びを言えるように */
let recentGap: { sec: number; at: number } | null = null;

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function startTick(): void {
  if (tickTimer !== null) return;
  lastTick = nowMs();
  tickTimer = setInterval(() => {
    const now = nowMs();
    const gap = (now - lastTick) / 1000;
    if (gap > SLEEP_GAP_SEC) recentGap = { sec: gap, at: now };
    lastTick = now;
  }, 1000);
  // Node（スモーク）ではプロセスを生かし続けない。ブラウザの数値ハンドルには unref が無いので何もしない
  (tickTimer as unknown as { unref?: () => void }).unref?.();
}

/** いま「前回の tick から何秒」か。直近 30 秒以内に大きな飛びがあれば、そちらを言う（スリープ復帰の証拠）。 */
function gapSec(): number {
  const now = nowMs();
  const cur = (now - lastTick) / 1000;
  if (cur > SLEEP_GAP_SEC) return cur;
  if (recentGap && now - recentGap.at < 30_000) return recentGap.sec;
  return cur;
}

function visibility(): string {
  if (typeof document === "undefined") return "unknown";
  const v = document.visibilityState;
  return v === "visible" || v === "hidden" ? v : "unknown";
}

/** ログに書いてよい state の語（WebKit 標準外の interrupted を含む 4 値）。これ以外は "unknown" */
const KNOWN_STATES: ReadonlySet<string> = new Set(["running", "suspended", "interrupted", "closed"]);

/** W-10: 書くのは state（4 値のどれか）・visibility・秒数だけ。 */
function logState(state: string): void {
  if (!logSink) return;
  const s = KNOWN_STATES.has(state) ? state : "unknown";
  logSink(`[audio] ctx state=${s} vis=${visibility()} gap=${gapSec().toFixed(1)}`);
}

function sharedCtx(): AudioContext {
  // closed は二度と鳴らない（自分で閉じたか、環境に閉じられたか）。次に使う人には新しいものを渡す
  if (_ctx && (_ctx.state as string) === "closed") _ctx = null;
  if (!_ctx) {
    const ctx = new AudioContext();
    _ctx = ctx;
    _serial++;
    startTick();
    // ★購読は **ctx ごとに 1 回**（作った直後にだけ付ける）。捨てた ctx からの通知は書かない
    ctx.addEventListener("statechange", () => {
      if (ctx !== _ctx) return;
      logState(ctx.state as string);
    });
  }
  return _ctx;
}

/** 共有 AudioContext（波形パネルの試し再生などで使用） */
export function getAudioCtx(): AudioContext {
  return sharedCtx();
}

/** V245v (A-267): 共有 ctx の通し番号と state（無ければ作らない） */
export function audioCtxInfo(): { serial: number; state: string } {
  return { serial: _serial, state: _ctx ? (_ctx.state as string) : "none" };
}

/** V245v (A-267): 共有 ctx を今すぐ手放して閉じる。`close()` は state がすぐには "closed" にならないので、手放さないと
 *  閉じかけの ctx が次の人に渡り、予約した音が鳴らない。呼ぶのはモバイルの作り直しだけ（PC は呼ばない） */
export function releaseAudioCtx(): void {
  const c = _ctx;
  _ctx = null;
  try {
    void c?.close().catch(() => {});
  } catch {
    /* noop */
  }
}

/** V172 (G-2): 再生の前に必ずここを通す。**返ってきた ctx を使うこと**（作り直されていることがある）。
 *
 *  - running ならそのまま
 *  - それ以外（suspended・WebKit の interrupted）は `resume()` を試す
 *  - closed、`resume()` の失敗、`resume()` が `AUDIO_RESUME_TIMEOUT_MS` 返ってこない → 古い ctx を捨てて作り直す
 *    （`sharedCtx()` が次から新しいものを返す。古い ctx に繋いだノードは鳴らないが、止める側は try/catch 済み）
 *
 *  `resume()` が返ってきたのに running でない（自動再生の制限など）ときは、この ctx で続ける＝従来どおり無音で続行。
 *  await できない場所（SE の即時発火・試し再生）は `void ensureAudioRunning(ctx)` で投げっぱなしにしてよい。
 *  その 1 回は古い ctx で鳴らそうとするが、次の発火から新しい ctx に乗る。 */
export async function ensureAudioRunning(ctx: AudioContext): Promise<AudioContext> {
  const state = ctx.state as string;
  if (state === "running") return ctx;
  let reason: "closed" | "resume-failed" | "resume-timeout" | null = state === "closed" ? "closed" : null;
  if (!reason) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeout = new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), AUDIO_RESUME_TIMEOUT_MS);
      });
      const r = await Promise.race([ctx.resume().then(() => "ok" as const), timeout]);
      if (r === "timeout") reason = "resume-timeout";
    } catch {
      reason = "resume-failed";
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
  if (!reason) return ctx;
  // 作り直し。古いほうは閉じる（閉じ損ねても、`ctx !== _ctx` で購読は黙る）
  if (_ctx === ctx) _ctx = null;
  try {
    void ctx.close().catch(() => {});
  } catch {
    /* noop */
  }
  logSink?.(`[audio] ctx recreate reason=${reason}`);
  return sharedCtx();
}

/** テスト用: 共有 ctx と tick を捨てる。 */
export function _resetAudioForTest(): void {
  _ctx = null;
  if (tickTimer !== null) clearInterval(tickTimer);
  tickTimer = null;
  recentGap = null;
}

/** BGM の再生レート（速度連動・原作準拠のピッチ変化）。異常値は 1 に落とす */
export function bgmPlaybackRate(speedIndex: number, baseSpeedIndex: number): number {
  const cur = FPS_TABLE[speedIndex];
  const base = FPS_TABLE[baseSpeedIndex];
  if (!cur || !base || !isFinite(cur / base) || cur / base <= 0) return 1;
  return cur / base;
}

/** BGM のトリム正規化（プレビュー/書き出し共通規則。M6-2 踏襲） */
export function normalizeTrim(
  durSec: number,
  trimStartMs: number,
  trimEndMs: number | null
): { trimStartSec: number; trimEndSec: number; usableSec: number } {
  const trimStartSec = Math.max(0, Math.min(trimStartMs / 1000, Math.max(0, durSec - 0.05)));
  let trimEndSec = trimEndMs != null ? Math.min(trimEndMs / 1000, durSec) : durSec;
  if (trimEndSec <= trimStartSec) trimEndSec = durSec;
  return { trimStartSec, trimEndSec, usableSec: Math.max(0, trimEndSec - trimStartSec) };
}

/** M11-9: 発火中のSEノード1つ。一時停止で「どこまで鳴ったか」を出すため、
 *  素材（buf）・トラック（音量/ミュートを再開時に読む）・0秒地点（startedAt）を持つ */
interface SeNode {
  node: AudioBufferSourceNode;
  gain: GainNode;
  buf: AudioBuffer;
  track: SeTrack | null;
  /** ctx.currentTime 基準の「このSEの 0秒地点」。途中から鳴らした場合は offset を引いてある */
  startedAt: number;
  /** V172: このノードを繋いだ ctx。作り直しの後に `pauseSe` が別の ctx の時計で経過を測らないため */
  ctx: AudioContext;
  /** ★V209 (A-121): 鳴り始める時刻（予約した時刻・ctx の秒）。これより前に ⏸ したら「まだ鳴り始めていない」 */
  startAt: number;
  /** V209: 鳴り始めの位置（素材の秒） */
  offset0: number;
  /** V209: 切られる時刻（周のつなぎ目・終わり・曲の終わり・ctx の秒）。null は切らない */
  cutAt: number | null;
  /** V209: ⏸ で畳んだ続きを鳴らしたものか（まだ鳴り始めていないうちに ⏸ したら、捨てずに畳み直す） */
  cont: boolean;
}

/** ★V209 (A-121): 予約した BGM のノード 1 つ（集合で持つ＝次の周の頭出しも含めて全部取り消せる） */
interface BgmNode {
  node: AudioBufferSourceNode;
  gain: GainNode;
  /** 鳴り始める時刻（ctx の秒） */
  startAt: number;
}

/** ★V209 (A-121): 畳んだ SE の続き。remain は切られるまでの残り（秒・null は切らない） */
interface SePausedEntry {
  buf: AudioBuffer;
  track: SeTrack | null;
  offset: number;
  remain: number | null;
}

/**
 * .animemo プレビューの音声再生（エディタ／ライブラリで各1インスタンス）。
 * 完全なフレーム精度同期は不要（開始タイミングを合わせる程度・handoff §6）。
 */
export class AudioPreview {
  /** V244s: 曲の控え（今の高さの 1 本だけ。元のバイト列と高さの組で引く） */
  private bgmCache: Decoded | null = null;
  /** V245v (A-267): 直近の曲の用意の結果（控えから・読めた・読めなかった）と、読めなかったときの例外の名前。呼ぶ側が知らせと記録に使う */
  lastBgm: "cached" | "decoded" | "failed" = "decoded";
  lastBgmError = "";
  /** ★V209 (A-121): 予約した BGM（鳴っているものと、次の周の頭出し）。止める・⏸ で全部取り消す */
  private bgmNodes = new Set<BgmNode>();
  /** M5-1: SE の decode キャッシュ（トラック実体キー。invalidate でクリア）。
   *  V244s: 中身は「元のバイト列と高さの組」つきの控え＝高さを変えたら引けなくなる（1 つの SE につき持つのは今の高さの 1 本だけ） */
  private seCache = new Map<SeTrack, Decoded>();
  /** M11-1: 発火中のSEノード。SEは多重発火するので単一参照ではなく集合で持つ。
   *  playSeBuffer で登録し、onended（自然終了・stopSe 由来の両方）で登録解除する。
   *  これが無いと発火済みSEを止める手段が無く、一時停止しても最後まで鳴り切っていた */
  private seNodes = new Set<SeNode>();
  /** M11-1: SEの停止世代。decode 待ちの間に stopSe() が走ったらその発火は捨てる
   *  （BGM の seq と同じ考え方。SE専用にして BGM の start/stop とは干渉させない） */
  private seEpoch = 0;
  /** M11-9: 一時停止で畳んだSEの「続き」。resumeSe() で offset から鳴らし直す。
   *  stopSe()（＝完全な停止）では捨てる＝続きは残さない */
  private sePaused: SePausedEntry[] = [];

  /** トラック変更（差し替え/削除/適用）時に呼ぶ */
  invalidate() {
    this.stop();
    this.bgmCache = null;
    this.seCache.clear();
  }

  /**
   * ★V209 (A-121): ▶ の前の音の用意（V157 D-4 を SE にも広げた）。BGM か SE があるときは**それだけで** ensureAudioRunning を待ち
   * （BGM が無くても・SE だけでも）、BGM と鳴らす SE のデコードを待つ。2 回目からはキャッシュで待たない。
   * 返す ctx は running のときだけ（自動再生の制限などで running にならなければ null＝絵は performance.now() で進む）。
   * BGM がデコードできなければ bgm は null（BGM なしとして続ける）。
   * 鳴らし方（BGM はコマの時刻表どおりに予約・ループの頭出し・SE のつなぎ目）は `playClock.ts` の駆動部が決める（M6-3・A-1・M11-1 の規則もそこ）。
   */
  async preparePlay(track: BgmTrack | null | undefined, se: SeTrack[]): Promise<{ ctx: AudioContext | null; bgm: AudioBuffer | null }> {
    const wantBgm = !!track && !track.muted;
    if (!wantBgm && se.length === 0) return { ctx: null, bgm: null };
    let ctx: AudioContext | null = null;
    try {
      // V172 (G-2): running でなければ復帰（interrupted も）。作り直されたら返ってきた ctx を使う
      ctx = await ensureAudioRunning(sharedCtx());
    } catch {
      ctx = null;
    }
    const bgm = wantBgm && track ? await this.loadBgm(track) : null;
    if (se.length > 0) await this.prepareSe(se);
    return { ctx: ctx && (ctx.state as string) === "running" ? ctx : null, bgm };
  }

  /** V209: BGM のデコード（キャッシュはトラックの実体ごと）。デコードできなければ null */
  async loadBgm(track: BgmTrack): Promise<AudioBuffer | null> {
    const c = this.bgmCache;
    // V244s: 元のバイト列と高さが同じ控えだけ使う（高さを変えられず元の音のままの控えは、もう一度試す）
    if (decodedFresh(c, track.data, track.pitch) && !c.failed) {
      this.lastBgm = "cached";
      return c.buf;
    }
    try {
      // V244s: 読んでいる間に高さ（か素材）が変わっていたら、古い高さの音は返さず控えにも入れない。新しい高さで読み直す（続けて変わり続けるときは 3 回で諦めて今の読みを返す・控えない）
      let d = await decodeForPreview(track.data, track.pitch);
      for (let i = 0; i < 2 && !decodedFresh(d, track.data, track.pitch); i++) d = await decodeForPreview(track.data, track.pitch);
      if (decodedFresh(d, track.data, track.pitch)) this.bgmCache = d;
      this.lastBgm = "decoded";
      return d.buf;
    } catch (e) {
      this.lastBgm = "failed";
      this.lastBgmError = e instanceof Error || e instanceof DOMException ? e.name : "error";
      logSink?.(`[audio] bgm decode failed ${this.lastBgmError}`); // V245v: 書くのは例外の名前だけ
      return null; // デコード不可は BGM なし（プレビューは補助機能）
    }
  }

  /** V209: デコード済みの SE（無ければ undefined＝鳴らさない） */
  seBuffer(track: SeTrack): AudioBuffer | undefined {
    const e = this.seCache.get(track);
    return decodedFresh(e, track.data, track.pitch) ? e.buf : undefined; // V244s: 高さが変わっていたら引けない（prepareSe が作り直す）
  }

  /** ★V209 (A-121): BGM を when（ctx の秒）に、素材の offset 秒から予約する（トリムの終わりまで・stopAt があればそこで止める）。
   *  when が過ぎていたら、過ぎたぶん頭を飛ばして今から鳴らす（見えていない間から戻ったとき・予約が間に合わなかったとき） */
  scheduleBgm(
    ctx: AudioContext,
    plan: { buf: AudioBuffer; trimEnd: number; rate: number; volume: number },
    when: number,
    offset: number,
    stopAt: number | null
  ) {
    try {
      const now = ctx.currentTime;
      if (when < now) {
        offset += (now - when) * plan.rate;
        when = now;
      }
      if (!(offset < plan.trimEnd - 1e-6)) return;
      if (stopAt != null && stopAt <= when + 1e-4) return;
      const node = ctx.createBufferSource();
      node.buffer = plan.buf;
      node.playbackRate.value = plan.rate;
      const gain = ctx.createGain();
      gain.gain.value = Math.max(0, Math.min(1, plan.volume));
      node.connect(gain);
      gain.connect(ctx.destination);
      node.start(when, offset, Math.max(0, plan.trimEnd - offset));
      if (stopAt != null) node.stop(stopAt);
      const entry: BgmNode = { node, gain, startAt: when };
      node.onended = () => {
        this.bgmNodes.delete(entry);
        try {
          node.disconnect();
          gain.disconnect();
        } catch {
          /* noop */
        }
      };
      this.bgmNodes.add(entry);
    } catch {
      /* 自動再生制限などは無音で続行 */
    }
  }

  /** V209: まだ鳴り始めていない BGM のうち、when 以降に始まるものを取り消す（ループの切り替えで次の周の頭出しを入れ直す） */
  cancelBgmFrom(when: number) {
    for (const e of [...this.bgmNodes]) {
      if (e.startAt < when) continue;
      this.bgmNodes.delete(e);
      this.killNode(e.node, e.gain);
    }
  }

  /** V209: 予約した BGM の止める時刻を入れ直す（null は何もしない） */
  restopBgm(at: number | null) {
    if (at == null) return;
    for (const e of this.bgmNodes) {
      try {
        e.node.stop(Math.max(at, e.startAt));
      } catch {
        /* noop */
      }
    }
  }

  /** V209: 予約した BGM の音量を変える（音の窓の試し再生で、鳴らしながら音量を動かしたとき） */
  setBgmVolume(v: number) {
    for (const e of this.bgmNodes) e.gain.gain.value = Math.max(0, Math.min(1, v));
  }

  private killNode(node: AudioBufferSourceNode, gain: GainNode) {
    try {
      node.stop();
    } catch {
      /* noop */
    }
    try {
      node.disconnect();
      gain.disconnect();
    } catch {
      /* noop */
    }
  }

  stop() {
    this.stopBgm();
    // M11-1: 発火済みSEも一緒に止める（BGMだけ止めても効果音が鳴り切ってしまう症状の修正）
    // M11-9: 完全な停止なので「続き」も捨てる
    this.stopSe();
  }

  /** BGM だけ止める（SEには触れない）。★V209: 予約した次の周の頭出しも含めて**全部**取り消す（今までは鳴っているノード 1 つだけ） */
  stopBgm() {
    const all = [...this.bgmNodes];
    this.bgmNodes.clear();
    for (const e of all) this.killNode(e.node, e.gain);
  }

  /** M11-1: 鳴っているSEノードを止める（BGMにも「続き」にも触れない）。
   *  seEpoch を進めるので、decode 待ちだった発火もここで捨てられる */
  private killLiveSe() {
    this.seEpoch++;
    // stop() 由来の onended が集合を触るので、反復はコピーに対して行う
    const fired = [...this.seNodes];
    this.seNodes.clear();
    for (const e of fired) {
      try {
        e.node.stop();
      } catch {
        /* noop */
      }
      try {
        e.node.disconnect();
        e.gain.disconnect();
      } catch {
        /* noop */
      }
    }
    return fired;
  }

  /** M11-1: 発火中のSEを全部止める（BGMには触れない）。
   *  停止・コマ移動・SEの編集・パネルを閉じる・エディタを離れる、から呼ぶ。stop() からも呼ばれる。
   *  M11-9: **続きは捨てる**（一時停止したいときは pauseSe() を使う） */
  stopSe() {
    this.killLiveSe();
    this.sePaused = [];
  }

  /** M11-9: 一時停止。鳴っているSEを「どこまで鳴ったか」つきで畳む。
   *  resumeSe() を呼ぶまで音は止まったまま。stopSe() を挟むと続きは捨てられる */
  pauseSe() {
    const fired = this.killLiveSe();
    for (const e of fired) {
      // V172: 時計は**そのノードを繋いだ ctx** のもの（作り直しの後に別の ctx の時計で測らない）
      const now = e.ctx.currentTime;
      // ★V209 (A-121): 予約しただけでまだ鳴り始めていないもの（鳴り始めの時刻が今より後）。
      //  ⏸→▶ で続きから鳴らすもの（cont）は、元の続きの位置と切られるまでの残りのまま畳み直す（捨てない・短くしない）。
      //  コマの時刻に予約しただけのものは捨てる（▶ のあと、そのコマの時刻にまた予約される）
      if (e.startAt > now) {
        if (e.cont) this.sePaused.push({ buf: e.buf, track: e.track, offset: e.offset0, remain: e.cutAt == null ? null : e.cutAt - e.startAt });
        continue;
      }
      // 経過時間 = いまの時刻 - このノードの「0秒地点」。start(when, offset) で始めたものは
      // startedAt に offset を引いた値を入れてあるので、**繰り返しても累積しない**。
      const played = now - e.startedAt;
      if (!isFinite(played) || played < 0) continue;
      if (played >= e.buf.duration) continue; // 鳴り終わっている＝続きは無い
      // ★V209: 切られる時刻を過ぎていたら続きは無い・まだなら切られるまでの残りを持ち越す
      if (e.cutAt != null && e.cutAt <= now) continue;
      this.sePaused.push({ buf: e.buf, track: e.track, offset: played, remain: e.cutAt == null ? null : e.cutAt - now });
    }
  }

  /** M11-9: 一時停止したSEを続きから鳴らす。**続きから鳴らしたトラックの id** を返す
   *  （呼び出し側が「開始コマのSE」を二重に鳴らさないために使う）。
   *  音量・ミュートは**再開時点の**トラックの値を読む */
  resumeSe(when?: number, ctx?: AudioContext): string[] {
    const pending = this.sePaused;
    this.sePaused = [];
    const ids: string[] = [];
    for (const p of pending) {
      if (p.offset >= p.buf.duration) continue; // 長さを超えていたら鳴らさない
      if (p.track?.muted) continue; // 一時停止中にミュートされた
      if (p.remain != null && !(p.remain > 0)) continue; // ★V209: 切られる時刻を過ぎていた
      if (when == null || !ctx) this.playSeBuffer(p.buf, p.track, p.offset);
      // ★V209 (A-121): 新しい起点（when）から、切られるまでの残りで止める
      else this.scheduleSe(ctx, p.buf, p.track, when, p.offset, p.remain == null ? null : when + p.remain, true);
      if (p.track) ids.push(p.track.id);
    }
    return ids;
  }

  /** M11-9: 畳んである「続き」だけを捨てる（鳴っている音には触れない）。
   *  SEの編集（差し替え・削除・ミュート・配置換え）から呼ぶ＝消えた音源の続きが後から鳴らないように */
  discardPausedSe() {
    this.sePaused = [];
  }

  /** ★V209 (A-121): SE を when（ctx の秒）に、素材の offset 秒から予約する。cutAt があればそこで切る（周のつなぎ目・終わり・曲の終わり）。
   *  when が過ぎていたら、過ぎたぶん頭を飛ばして今から鳴らす（書き出しと同じ所が聞こえる）。切られる時刻か素材の終わりを過ぎていたら鳴らさない。
   *  SE は速度連動しない（playbackRate は既定の 1 のまま） */
  scheduleSe(ctx: AudioContext, buf: AudioBuffer, track: SeTrack | null, when: number, offset: number, cutAt: number | null, cont = false) {
    try {
      const now = ctx.currentTime;
      if (when < now) {
        offset += now - when;
        when = now;
      }
      if (cutAt != null && cutAt <= when + 1e-4) return;
      if (!(offset < buf.duration)) return;
      const node = ctx.createBufferSource();
      node.buffer = buf;
      const gain = ctx.createGain();
      gain.gain.value = Math.max(0, Math.min(1, track ? track.volume : 1));
      node.connect(gain);
      gain.connect(ctx.destination);
      const entry: SeNode = { node, gain, buf, track, startedAt: when - offset, ctx, startAt: when, offset0: offset, cutAt, cont };
      node.onended = () => {
        this.seNodes.delete(entry);
        try {
          node.disconnect();
          gain.disconnect();
        } catch {
          /* noop */
        }
      };
      node.start(when, offset);
      if (cutAt != null) node.stop(cutAt);
      this.seNodes.add(entry);
    } catch {
      /* noop */
    }
  }

  /** V209: まだ鳴り始めていない SE のうち、when 以降に始まるものを取り消す（ループの切り替えで次の周の頭の SE を入れ直す） */
  cancelSeFrom(when: number) {
    for (const e of [...this.seNodes]) {
      if (e.startAt < when) continue;
      this.seNodes.delete(e);
      this.killNode(e.node, e.gain);
    }
  }

  /** V209: 鳴っている（予約した）SE の切る時刻を入れ直す（null は切らない＝止めの予約は外せないので、そのとき触らない） */
  recutSe(cutAt: number | null) {
    if (cutAt == null) {
      // 切らない側へ（1 コマの作品で再生中にループを入れた）: 止めの予約は外せないので、切る予約のあるものを今の位置から切らずに鳴らし直す
      for (const e of [...this.seNodes]) {
        if (e.cutAt == null) continue;
        const now = e.ctx.currentTime;
        this.seNodes.delete(e);
        this.killNode(e.node, e.gain);
        if (e.startAt > now) this.scheduleSe(e.ctx, e.buf, e.track, e.startAt, e.offset0, null, e.cont);
        else this.scheduleSe(e.ctx, e.buf, e.track, now, now - e.startedAt, null, e.cont);
      }
      return;
    }
    for (const e of this.seNodes) {
      e.cutAt = cutAt;
      try {
        e.node.stop(Math.max(cutAt, e.startAt));
      } catch {
        /* noop */
      }
    }
  }

  /** M11-9: 一時停止（⏸）。BGM は止める（▶ で現在のコマ位置から鳴り直す＝従来どおり）。
   *  SE だけ「続き」を残す。再開側は start() のあとに resumeSe() を呼ぶ */
  pause() {
    this.stopBgm();
    this.pauseSe();
  }

  /** M5-1: SE の decode キャッシュを温める（再生開始時に呼ぶと初回発火が遅れない） */
  async prepareSe(tracks: SeTrack[]) {
    for (const t of tracks) {
      const have = this.seCache.get(t);
      if (decodedFresh(have, t.data, t.pitch) && !have.failed) continue;
      try {
        // V244s: 読んでいる間に高さが変わっていたら、古い高さの音は控えない（同じ道で 3 回まで読み直す）
        let d = await decodeForPreview(t.data, t.pitch);
        for (let i = 0; i < 2 && !decodedFresh(d, t.data, t.pitch); i++) d = await decodeForPreview(t.data, t.pitch);
        if (decodedFresh(d, t.data, t.pitch)) this.seCache.set(t, d);
      } catch {
        /* 壊れたSEは鳴らさないだけ（プレビューは補助機能） */
      }
    }
  }

  /** M5-1: SE を即時発火（使い捨てノード・多重可・volume/muted 反映）。
   *  未デコードなら非同期デコード後に発火（初回のみわずかに遅れ得る・以後キャッシュ） */
  fireSe(track: SeTrack) {
    if (track.muted) return;
    const cached = this.seCache.get(track);
    // V244s: 高さを変えられず元の音のままの控え（failed）は使わず、もう一度試す（prepareSe と同じ）
    if (decodedFresh(cached, track.data, track.pitch) && !cached.failed) {
      this.playSeBuffer(cached.buf, track);
      return;
    }
    const myEpoch = this.seEpoch;
    void decodeForPreview(track.data, track.pitch)
      .then((d) => {
        // V244s: 読んでいる間に高さ（か素材）が変わっていたら、古い高さの音は鳴らさず控えにも入れない。新しい高さで読み直す
        if (!decodedFresh(d, track.data, track.pitch)) {
          if (myEpoch === this.seEpoch) this.fireSe(track);
          return;
        }
        this.seCache.set(track, d);
        // M11-1: decode 待ちの間に停止（一時停止など）されていたら、もう鳴らさない
        if (myEpoch !== this.seEpoch) return;
        if (!track.muted) this.playSeBuffer(d.buf, track);
      })
      .catch(() => {});
  }

  /** SE を1回鳴らす。offset>0 なら途中から（M11-9 の一時停止からの再開）。
   *  SE は速度連動しない（playbackRate は既定の 1 のまま＝既存仕様） */
  private playSeBuffer(buf: AudioBuffer, track: SeTrack | null, offset = 0) {
    try {
      const ctx = sharedCtx();
      // V172 (G-2): 同期の場所なので投げっぱなし。作り直されたら次の発火から新しい ctx に乗る
      void ensureAudioRunning(ctx);
      const node = ctx.createBufferSource();
      node.buffer = buf;
      const gain = ctx.createGain();
      gain.gain.value = Math.max(0, Math.min(1, track ? track.volume : 1));
      node.connect(gain);
      gain.connect(ctx.destination);
      // M11-1: 停止できるよう集合で保持する（登録は start 成功後＝例外時に集合へ残さない）
      // M11-9: 一時停止で「どこまで鳴ったか」を出せるよう、素材と 0秒地点も持たせる。
      // startedAt から offset を引いておくので、一時停止と再開を繰り返しても経過が累積しない
      const at = ctx.currentTime;
      const entry: SeNode = {
        node,
        gain,
        buf,
        track,
        startedAt: at - offset,
        ctx,
        startAt: at,
        offset0: offset,
        cutAt: null,
        cont: offset > 0,
      };
      node.onended = () => {
        this.seNodes.delete(entry); // stopSe 由来の終了でも安全（delete は冪等）
        try {
          node.disconnect();
          gain.disconnect();
        } catch {
          /* noop */
        }
      };
      node.start(0, Math.max(0, Math.min(offset, buf.duration)));
      this.seNodes.add(entry);
    } catch {
      /* noop */
    }
  }
}

// ---------------- M5-1: MP4 書き出し用の最終ミックス ----------------

/** ミックス仕様（書き出し範囲適用済み。frameSe は範囲先頭起点） */
export interface ExportMixSpec {
  bgm: BgmTrack | null;
  se: SeTrack[];
  /** 書き出す各コマの SE id 群（undefined=なし）。長さ=書き出しコマ数 */
  frameSe: (string[] | undefined)[];
  fps: number;
  /** 現在の速度段階（BGM rate 算出用） */
  speedIndex: number;
  syncMode: "audioToAnim" | "animToAudio";
  /** M10-11: 書き出し範囲の先頭コマが**作品先頭から何秒か**（アニメ時間軸）。全範囲なら 0。
   *  これが無いと範囲書き出しで BGM が常に曲の頭から鳴る（SE は frameSe が
   *  範囲先頭起点なので元から正しい）。**必須**にして全呼び出し元で明示する。 */
  rangeStartSec: number;
  /** ★V216b (A-134・C-29): 範囲の頭より前のコマの SE id 群（作品の先頭から範囲の頭の手前まで・長さ＝範囲の頭のコマ番号）。
   *  曲が主でないとき、範囲の頭にまだ鳴っている SE を途中から鳴らすのに使う。全範囲なら空か無し */
  preRangeSe?: (string[] | undefined)[];
}

/** ミックスの実行計画（時刻・尺・rate）。レンダと独立の純関数＝m5_smoke で機械検証する */
export interface MixPlan {
  outDurSec: number;
  /** null=BGMなし（無い/ミュート/デコード不能） */
  bgm: {
    rate: number;
    trimStartSec: number;
    trimEndSec: number;
    usableSec: number;
    /** V209 (A-121): 常に偽（どちらの形も 1 回だけ。audioToAnim は以前はトリム区間を尺までループしていた） */
    loop: boolean;
    volume: number;
    /** M10-11: 音源のどこから鳴らし始めるか（バッファ時間・秒）。
     *  範囲書き出しで「全体を書き出して切り取ったもの」と同じ音にするための開始位置。 */
    offsetSec: number;
  } | null;
  /** SE発火イベント（seトラックid・出力時刻）。animToAudio でアニメが n 周する場合は毎周分。
   *  ★V216b (A-134・C-29): offsetSec＝SE のどこから鳴らすか（範囲の頭より前に鳴り始めた SE の続き）。0 のときは付けない */
  seEvents: { id: string; atSec: number; offsetSec?: number }[];
}

/**
 * ミックス計画を立てる（純関数）。bgmDurSec は BGM 音源のデコード済み全長（無ければ null）。
 * 尺の規則は M6-2 踏襲: audioToAnim=アニメ尺 / animToAudio=（トリム後の曲尺）/rate。
 */
export function computeMixPlan(
  spec: ExportMixSpec,
  bgmDurSec: number | null,
  decodedSeIds: Set<string>,
  /** V216b (A-134・C-29): SE の長さ（秒・デコードしたもの）。範囲の頭より前の SE がまだ鳴っているかを見る */
  seDurSec?: Map<string, number>
): MixPlan {
  const fps = spec.fps > 0 ? spec.fps : 8;
  const frameCount = spec.frameSe.length;
  // ★V216b (A-134・C-30): 1 周の長さの下限は 1 コマの長さ（前の 50ms の決まった下限は 24／30fps の 1 コマで映像と合わなかった）
  const animDurSec = Math.max(1 / fps, frameCount / fps);
  let bgm: MixPlan["bgm"] = null;
  if (spec.bgm && !spec.bgm.muted && bgmDurSec != null && bgmDurSec > 0) {
    const rate = bgmPlaybackRate(spec.speedIndex, spec.bgm.baseSpeedIndex);
    const { trimStartSec, trimEndSec, usableSec } = normalizeTrim(
      bgmDurSec,
      spec.bgm.trimStartMs,
      spec.bgm.trimEndMs
    );
    if (usableSec > 0) {
      // ★V209 (A-121・REQ_playback_clock §2 (5)): audioToAnim も BGM を**繰り返さない**（アプリ内の再生と同じ
      //  ＝1 周の中で 1 回だけ。曲が短ければ残りは無音）。欄は残して常に偽（今までは true でトリム区間をループしていた）
      const loop = false;
      // M10-11: 範囲書き出しの開始位置。
      // audioToAnim は範囲先頭までに進んだバッファ時間 (rangeStartSec * rate) をトリムの頭に足す
      // （V209: 繰り返さないので剰余しない。トリムの終わりを越えたらトリムの終わりに留める＝鳴らす長さ 0 の無音）。
      // animToAudio は曲がマスターで範囲はコマ側の都合なので、音は動かさない。
      // どちらも rangeStartSec = 0 なら offsetSec = trimStartSec ＝ 従来と完全一致。
      const offsetSec =
        spec.syncMode === "audioToAnim"
          ? Math.min(trimEndSec, trimStartSec + Math.max(0, spec.rangeStartSec) * rate)
          : trimStartSec;
      bgm = {
        rate,
        trimStartSec,
        trimEndSec,
        usableSec,
        loop,
        volume: Math.max(0, Math.min(1, spec.bgm.volume)),
        offsetSec,
      };
    }
  }
  // 出力尺: animToAudio かつ BGMあり → 曲（トリム後を rate 再生した実時間）。それ以外はアニメ尺
  const outDurSec =
    spec.syncMode === "animToAudio" && bgm
      ? Math.max(0.05, bgm.usableSec / bgm.rate)
      : animDurSec;
  // SEイベント: コマ時刻 = i/fps（範囲先頭起点）。animToAudio でアニメが繰り返す場合は毎周
  const seById = new Map(spec.se.map((s) => [s.id, s]));
  const loops = spec.syncMode === "animToAudio" ? Math.ceil(outDurSec / animDurSec) : 1;
  const seEvents: { id: string; atSec: number; offsetSec?: number }[] = [];
  // ★V216b (A-134・C-29): 曲が主でないとき（「アニメの長さ」・BGM が無いかミュートの「曲の長さ」）の範囲は、通しの音の切り出し
  //  ＝範囲の頭より前に鳴り始めて、まだ鳴っている SE を途中から鳴らす（曲が主のときの範囲は今のまま＝範囲のコマを曲の頭から繰り返す）
  const songPrimary = spec.syncMode === "animToAudio" && !!bgm;
  const pre = spec.preRangeSe ?? [];
  if (!songPrimary && pre.length > 0 && seDurSec) {
    for (let j = 0; j < pre.length; j++) {
      const ids = pre[j];
      if (!ids) continue;
      const startSec = (j - pre.length) / fps; // 範囲の頭から見た鳴り始め（負）
      for (const id of ids) {
        const t = seById.get(id);
        const dur = seDurSec.get(id);
        if (!t || t.muted || !decodedSeIds.has(id) || dur == null) continue;
        if (startSec + dur <= 1e-6) continue; // もう鳴り終わっている
        seEvents.push({ id, atSec: 0, offsetSec: -startSec });
      }
    }
  }
  for (let k = 0; k < loops; k++) {
    for (let i = 0; i < frameCount; i++) {
      const ids = spec.frameSe[i];
      if (!ids) continue;
      const at = k * animDurSec + i / fps;
      if (at >= outDurSec - 1e-6) continue;
      for (const id of ids) {
        const t = seById.get(id);
        if (!t || t.muted || !decodedSeIds.has(id)) continue;
        seEvents.push({ id, atSec: at });
      }
    }
  }
  return { outDurSec, bgm, seEvents };
}

const MIX_SAMPLE_RATE = 48000;
/** レンダ尺の上限（独立レビューの指摘#3: 長尺 animToAudio の Float32 レンダバッファ＋WAV の
 *  同時保持でメモリが膨らむため）。20分 ≒ 48000Hz×2ch×4byte×1200s ≒ 460MB が実用上限 */
export const MAX_MIX_DURATION_SEC = 1200;

/** AudioBuffer（レンダ結果）→ 16bit ステレオ WAV */
function audioBufferToWav(buf: AudioBuffer): Uint8Array {
  const ch = Math.min(2, buf.numberOfChannels) as 1 | 2;
  const n = buf.length;
  const out = new Int16Array(n * ch);
  for (let c = 0; c < ch; c++) {
    const src = buf.getChannelData(c);
    for (let i = 0; i < n; i++) {
      const v = Math.max(-1, Math.min(1, src[i]));
      out[i * ch + c] = (v < 0 ? v * 32768 : v * 32767) | 0;
    }
  }
  return pcmS16ToWav(out, buf.sampleRate, ch);
}

/** V244s: 書き出し用に声の高さを変える。変えられなければ新しい文で投げる（書き出しは止まる）。0・無いは元のまま（何も呼ばない） */
async function pitchedOrStop(buf: AudioBuffer, pitch: number | undefined): Promise<AudioBuffer> {
  if (normPitch(pitch) === undefined) return buf;
  try {
    return await shiftPitch(buf, pitch);
  } catch (e) {
    logSink?.(`[audio] pitch failed (export) ${e instanceof Error ? e.name : "error"}`);
    throw new Error(t("ed.audio.pitchFailed.msg"));
  }
}

/**
 * 最終ミックスを OfflineAudioContext で1本にレンダリングする（MP4書き出し用）。
 * 可聴トラックが何もなければ null（呼び出し側は従来の無音経路へ）。
 */
export async function renderExportMix(spec: ExportMixSpec): Promise<ExportAudio | null> {
  // デコード（壊れたトラックはスキップ＝隔離）
  let bgmBuf: AudioBuffer | null = null;
  if (spec.bgm && !spec.bgm.muted) {
    try {
      bgmBuf = await decodeAudio(spec.bgm.data);
    } catch {
      bgmBuf = null;
    }
    // V244s: 声の高さ。聞いた音と同じ関数（shiftPitch）を通す。変えられなければ**書き出しを止める**（黙って高さの無い音で書き出さない）
    if (bgmBuf) bgmBuf = await pitchedOrStop(bgmBuf, spec.bgm.pitch);
  }
  // 使う（配置があり非ミュートの）SEだけデコード（V216b: 範囲の頭より前の SE も＝続きを鳴らすか長さで決める）
  const usedIds = new Set<string>();
  for (const ids of spec.frameSe) for (const id of ids ?? []) usedIds.add(id);
  for (const ids of spec.preRangeSe ?? []) for (const id of ids ?? []) usedIds.add(id);
  const seBufs = new Map<string, AudioBuffer>();
  for (const t of spec.se) {
    if (t.muted || !usedIds.has(t.id)) continue;
    let raw: AudioBuffer | null = null;
    try {
      raw = await decodeAudio(t.data);
    } catch {
      /* 壊れたSEはスキップ */
    }
    if (raw) seBufs.set(t.id, await pitchedOrStop(raw, t.pitch)); // V244s: 高さが変えられなければ書き出しを止める
  }
  const plan = computeMixPlan(
    spec,
    bgmBuf ? bgmBuf.duration : null,
    new Set(seBufs.keys()),
    new Map([...seBufs].map(([id, b]) => [id, b.duration]))
  );
  if (!plan.bgm && plan.seEvents.length === 0) return null; // 全ミュート/音なし → 無音経路
  if (plan.outDurSec > MAX_MIX_DURATION_SEC) {
    throw new Error(
      t("ed.audio.mixTooLong.msg", {
        min: Math.round(plan.outDurSec / 60),
        max: MAX_MIX_DURATION_SEC / 60,
      })
    );
  }
  const ctx = new OfflineAudioContext(
    2,
    Math.max(1, Math.ceil(plan.outDurSec * MIX_SAMPLE_RATE)),
    MIX_SAMPLE_RATE
  );
  if (plan.bgm && bgmBuf) {
    const node = ctx.createBufferSource();
    node.buffer = bgmBuf;
    node.playbackRate.value = plan.bgm.rate;
    const gain = ctx.createGain();
    gain.gain.value = plan.bgm.volume;
    node.connect(gain);
    gain.connect(ctx.destination);
    // ★V209 (A-121): どちらの形も 1 回だけ（offset/duration はバッファ時間・レンダ長で自然に打ち切り）。
    //  M10-11: 範囲書き出しでは曲の頭ではなく「範囲先頭に対応する位置」（offsetSec）から鳴らす。
    //  長さは負にしない（負の duration で start が投げると合成ごと落ちて音の入っていない .mp4 になる）
    node.start(0, plan.bgm.offsetSec, Math.max(0, plan.bgm.trimEndSec - plan.bgm.offsetSec));
  }
  for (const ev of plan.seEvents) {
    const buf = seBufs.get(ev.id);
    const track = spec.se.find((s) => s.id === ev.id);
    if (!buf || !track) continue;
    const node = ctx.createBufferSource();
    node.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(1, track.volume));
    node.connect(gain);
    gain.connect(ctx.destination);
    // V216b (A-134・C-29): 範囲の頭より前に鳴り始めた SE は途中から（offsetSec が無ければ頭から＝今と同じ）
    if (ev.offsetSec) node.start(ev.atSec, ev.offsetSec);
    else node.start(ev.atSec);
  }
  const rendered = await ctx.startRendering();
  return {
    wav: audioBufferToWav(rendered),
    durationSec: plan.outDurSec,
    syncMode: spec.syncMode,
    // V216b (A-134・C-28): 曲が主（出力の長さが曲で決まる）＝回数つきの書き出しで 1 回ぶんを曲の長さにそろえる
    songPrimary: spec.syncMode === "animToAudio" && !!plan.bgm,
  };
}
