// V244s: 録る部品の決まり（純関数・DOMを読まない・Nodeで回せる）。要件 docs/REQ_recording_v1.md §2-1・§2-2・§2-5。
//
// マイクから来た音（AudioWorklet が ctx のコマ番号つきで渡すまとまり）を、24kHz・16bit・モノラルの WAV にして、
//  ・曲（アニメを流しながら録る）: 遅れを差し引いて、作品の時刻に置く
//  ・効果音（止めたまま録る）: 頭の無音を切る
// にする。画面（［録音］ボタンなど）は次の回。ブラウザの部品（マイクを開く・Worklet・止める）は src/editor/record.ts。
//
// ■ 決まり
//  ・24kHz へ直す計算は、少しずつ直してもまとめて直しても**同じ答え**（Resampler24k・窓つき sinc の多相フィルタ）。
//    出力の i 番目は、入力の絶対位置 i×(元のレート/24000) を中心にした同じ核で作る＝区切り方に依らない。
//  ・まとまりが飛んだ（とぎれた）所は無音で埋めて、その数を返す。前と重なった所は捨てる。
//  ・上限は取り込みの門番と同じ 64MiB（WAV の大きさ）。越える分は録らず、truncated を返す。
//  ・浮動から 16bit への丸めは audio.ts の audioBufferToWav と同じ式（負は ×32768・正は ×32767・0 へ切り捨て）。
import { pcmS16ToWav } from "../audio";
import type { BgmTrack } from "../model";

/** 録った音の持ち方（Hz）。声・歌には十分で、20 分で約 55MiB（48kHz のままだと約 110MiB） */
export const REC_RATE = 24000;
/** WAV 1 本の上限（取り込みの門番 AUDIO_IMPORT_MAX_BYTES と同じ 64MiB・頭の 44 バイトを含む） */
export const REC_MAX_WAV_BYTES = 64 * 1024 * 1024;
/** 上限の標本の数（16bit・モノラル） */
export const REC_MAX_SAMPLES = Math.floor((REC_MAX_WAV_BYTES - 44) / 2);

/** 浮動 → 16bit（audio.ts の audioBufferToWav と同じ丸め） */
export function floatToS16(src: ArrayLike<number>): Int16Array {
  const out = new Int16Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const v = Math.max(-1, Math.min(1, src[i]));
    out[i] = (v < 0 ? v * 32768 : v * 32767) | 0;
  }
  return out;
}

// ---------------------------------------------------------------- 24kHz へ直す

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** 第 1 種変形ベッセル関数 I0（級数） */
function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 60; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < sum * 1e-17) break;
  }
  return sum;
}

/** 核の設計: 通過帯の端 10kHz・阻止帯の端 14kHz（元のレートが低いときは詰める）・阻止 70dB の Kaiser 窓つき sinc */
const KERNEL_ATTEN_DB = 70;
const KERNEL_BETA = 0.1102 * (KERNEL_ATTEN_DB - 8.7);

/**
 * 任意のレート（整数・8000〜192000Hz）→ 24kHz の、区切り方に依らない変換。
 *   push(まとまり) で出せる分だけ返し、finish() で残りを返す（最後に 1 回）。入力が 24kHz のときは何もせず同じ値を返す。
 *   出力の数は、入力の総数 N から ceil(N × 24000 / 元のレート) と決まる（区切り方に依らない）。
 */
export class Resampler24k {
  readonly inRate: number;
  /** 元のレート ÷ 24000 ＝ a ÷ b（既約） */
  private readonly a: number;
  private readonly b: number;
  /** 核の半分の長さ（片側の点の数）。核は 2L 点 */
  private readonly L: number;
  private readonly T: number;
  /** 位相ごとの核（b 本 × T 点・各本は和が 1） */
  private readonly kernel: Float64Array;
  private hist: Float64Array;
  /** hist[0] の入力の絶対位置 */
  private hbase: number;
  private total = 0;
  private k = 0;
  private done = false;

  constructor(inRate: number) {
    if (!Number.isInteger(inRate) || inRate < 8000 || inRate > 192000) throw new RangeError("Resampler24k: レートは 8000〜192000 の整数");
    this.inRate = inRate;
    const g = gcd(inRate, REC_RATE);
    this.a = inRate / g;
    this.b = REC_RATE / g;
    // 切れ目（通過 → 阻止）の真ん中 fc と幅 Δ。24kHz 以上の入力は 12kHz ± 2kHz（10kHz まで通し、14kHz 以上は 70dB 落とす）
    const fc = Math.min(12000, 0.47 * inRate);
    const delta = Math.min(4000, 0.1 * inRate);
    const dw = (2 * Math.PI * delta) / inRate;
    const N = Math.ceil((KERNEL_ATTEN_DB - 7.95) / (2.285 * dw)) + 1;
    this.L = Math.ceil(N / 2) + 1;
    this.T = 2 * this.L;
    const { L, T, b } = this;
    const kernel = new Float64Array(b * T);
    const i0b = besselI0(KERNEL_BETA);
    const wc = (2 * fc) / inRate;
    for (let ph = 0; ph < b; ph++) {
      let sum = 0;
      for (let i = 0; i < T; i++) {
        const d = i - L + 1 - ph / b; // 出力の中心から i 番目の入力までの距離（入力の標本の単位）
        const r = d / L;
        const w = Math.abs(r) < 1 ? besselI0(KERNEL_BETA * Math.sqrt(1 - r * r)) / i0b : 0;
        const x = Math.PI * wc * d;
        const s = Math.abs(d) < 1e-12 ? wc : Math.sin(x) / (Math.PI * d);
        const h = s * w;
        kernel[ph * T + i] = h;
        sum += h;
      }
      for (let i = 0; i < T; i++) kernel[ph * T + i] /= sum; // 各位相の直流の利得を 1 に
    }
    this.kernel = kernel;
    // 入力の位置 0 より前は 0（左の端の外）
    this.hist = new Float64Array(this.L);
    this.hbase = -this.L;
  }

  /** 次に作る出力の核が最初に使う入力の絶対位置 */
  private lowNeeded(): number {
    const q = Math.floor((this.k * this.a) / this.b);
    return q - this.L + 1;
  }

  /** まとまりを足して、作れた出力を返す */
  push(x: ArrayLike<number>): Float32Array {
    if (this.done) throw new Error("Resampler24k: finish のあとに push した");
    if (this.inRate === REC_RATE) {
      this.total += x.length;
      return Float32Array.from(x as ArrayLike<number>);
    }
    const keepLo = Math.max(this.hbase, this.lowNeeded());
    const drop = keepLo - this.hbase;
    const nh = new Float64Array(this.hist.length - drop + x.length);
    nh.set(this.hist.subarray(drop), 0);
    const off = this.hist.length - drop;
    for (let i = 0; i < x.length; i++) nh[off + i] = x[i];
    this.hist = nh;
    this.hbase = keepLo;
    this.total += x.length;
    return this.run(false, Number.POSITIVE_INFINITY);
  }

  /** 残りを返す（入力の終わりの先は 0 とみなす）。1 回だけ */
  finish(): Float32Array {
    if (this.done) return new Float32Array(0);
    this.done = true;
    if (this.inRate === REC_RATE) return new Float32Array(0);
    const totalOut = Math.ceil((this.total * this.b) / this.a);
    const keepLo = Math.max(this.hbase, this.lowNeeded());
    const drop = keepLo - this.hbase;
    const nh = new Float64Array(this.hist.length - drop + this.L + 2);
    nh.set(this.hist.subarray(drop), 0);
    this.hist = nh;
    this.hbase = keepLo;
    return this.run(true, totalOut);
  }

  private run(final: boolean, totalOut: number): Float32Array {
    const { a, b, L, T, kernel } = this;
    const hist = this.hist;
    const avail = this.hbase + hist.length; // 絶対位置の「持っている範囲の終わり」
    // 作れる出力の数の上限（final のときは総数から決まる正確な数・そうでないときは持っている入力から見積もった上限）
    const cap = Number.isFinite(totalOut) ? Math.max(0, totalOut - this.k) : Math.max(0, Math.ceil(((avail - this.hbase + L) * b) / a) + 2);
    const out = new Float32Array(cap);
    let n = 0;
    let k = this.k;
    while (n < out.length) {
      const ka = k * a;
      const q = Math.floor(ka / b);
      const ph = ka - q * b;
      if (!final && q + L > this.total - 1) break; // この出力の核が使う入力が、まだ全部来ていない
      if (final && k >= totalOut) break;
      const lo = q - L + 1 - this.hbase;
      const ko = ph * T;
      let acc = 0;
      for (let i = 0; i < T; i++) {
        const j = lo + i;
        if (j >= 0 && j < hist.length) acc += hist[j] * kernel[ko + i];
      }
      out[n++] = acc;
      k++;
    }
    this.k = k;
    return n === out.length ? out : out.slice(0, n);
  }
}

/** まとめて 24kHz へ（Resampler24k を 1 回で通す） */
export function resampleTo24k(x: ArrayLike<number>, inRate: number): Float32Array {
  const r = new Resampler24k(inRate);
  const a = r.push(x);
  const b = r.finish();
  const out = new Float32Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

// ---------------------------------------------------------------- 集める（ctx のコマ番号つきのまとまりを並べる）

/** 集めた録音（24kHz・16bit・モノラル） */
export interface Recording {
  /** マイクの側（共有の AudioContext）のサンプルレート */
  ctxRate: number;
  /** 集めた最初の標本の ctx のコマ番号（currentFrame）。何も集まらなければ null */
  f0: number | null;
  /** 24kHz・16bit。とぎれた所は無音で埋めてある */
  pcm: Int16Array;
  /** とぎれた標本の数（ctx のレートの数・飛んだ所の合計） */
  gapSamples: number;
  /** とぎれた所（24kHz の位置と長さ） */
  gaps: { at: number; len: number }[];
  /** 上限を越えて、そこから先を録らなかった */
  truncated: boolean;
}

/**
 * 集める人。まとまり（ctx のコマ番号 frame と標本）を順に push する。
 *  ・frame が「前の終わり」より先 → その間を無音で埋めて、とぎれとして数える
 *  ・frame が前と重なる → 重なった所は捨てる
 *  ・24kHz に直してから持つ（Resampler24k）。上限 maxOut（24kHz の標本の数）を越えたら、それ以上は持たない
 */
export class TimelineRecorder {
  private rs: Resampler24k;
  private chunks: Int16Array[] = [];
  private outCount = 0;
  private f0: number | null = null;
  private expected = 0;
  private gapSamples = 0;
  private gaps: { at: number; len: number }[] = [];
  private truncated = false;
  private finished = false;

  constructor(
    readonly ctxRate: number,
    readonly maxOut: number = REC_MAX_SAMPLES,
  ) {
    this.rs = new Resampler24k(ctxRate);
  }

  /** 持っている 24kHz の標本の数（上限の見張りに使う） */
  get count(): number {
    return this.outCount;
  }
  get isTruncated(): boolean {
    return this.truncated;
  }

  private take(f: Float32Array): void {
    if (f.length === 0) return;
    const room = this.maxOut - this.outCount;
    if (room <= 0) {
      this.truncated = true;
      return;
    }
    const use = f.length > room ? f.subarray(0, room) : f;
    if (use.length < f.length) this.truncated = true;
    this.chunks.push(floatToS16(use));
    this.outCount += use.length;
  }

  push(frame: number, d: ArrayLike<number>): void {
    if (this.finished) throw new Error("TimelineRecorder: finish のあとに push した");
    if (d.length === 0) return;
    if (this.f0 === null) {
      this.f0 = frame;
      this.expected = frame;
    }
    let data: ArrayLike<number> = d;
    if (frame > this.expected) {
      // とぎれ: 飛んだ分を無音で埋める（大きな飛びでも一度に確保しない）
      const gap = frame - this.expected;
      const at = Math.round(((this.expected - (this.f0 ?? 0)) * REC_RATE) / this.ctxRate);
      let left = gap;
      while (left > 0) {
        const n = Math.min(left, 1 << 15);
        this.take(this.rs.push(new Float32Array(n)));
        left -= n;
      }
      this.gapSamples += gap;
      this.gaps.push({ at, len: Math.round((gap * REC_RATE) / this.ctxRate) });
      this.expected = frame;
    } else if (frame < this.expected) {
      const skip = this.expected - frame;
      if (skip >= d.length) return;
      data = d instanceof Float32Array || d instanceof Float64Array ? d.subarray(skip) : (Array.prototype.slice.call(d, skip) as number[]);
    }
    this.take(this.rs.push(data));
    this.expected += data.length;
  }

  finish(): Recording {
    if (!this.finished) {
      this.finished = true;
      this.take(this.rs.finish());
    }
    const pcm = new Int16Array(this.outCount);
    let o = 0;
    for (const c of this.chunks) {
      pcm.set(c, o);
      o += c.length;
    }
    return { ctxRate: this.ctxRate, f0: this.f0, pcm, gapSamples: this.gapSamples, gaps: this.gaps.slice(), truncated: this.truncated };
  }
}

// ---------------------------------------------------------------- 置く

/** 曲の置き方（要件 §2-5 の 4）: 作品の時刻 τ の音は、ctx の時刻「origin＋（τ−lead）＋遅れ」に録れた音 */
export interface BgmPlaceParams {
  /** 始めのコマの時刻に当たる ctx の時刻（秒・再生で曲を予約するときと同じ意味） */
  originSec: number;
  /** 始めのコマより前の長さ（秒・作品の頭からの無音） */
  leadSec: number;
  /** 鳴らしてから録れるまでの遅れ（秒）。録った音をこの分だけ前へずらす */
  latencySec: number;
  /** 作品の長さ（秒）。あれば、その長さに揃える（足りなければ無音・長ければ切る） */
  totalSec?: number;
}

export interface Placed {
  /** 24kHz・16bit・モノラル（曲は作品の頭から始まる＝前の無音を含む） */
  pcm: Int16Array;
  /** 先頭の無音（始めのコマより前）の標本の数 */
  leadSamples: number;
  /** 録音の何番目の標本が「始めのコマ」に当たるか（負＝録り始めがそれより遅かった） */
  shiftSamples: number;
  /** 置いた範囲に入るとぎれの標本の数（24kHz） */
  gapSamples: number;
  /** 上限（64MiB）で切った */
  truncated: boolean;
}

export function placeBgm(rec: Recording, p: BgmPlaceParams): Placed {
  const lead = Math.max(0, Math.round(p.leadSec * REC_RATE));
  const f0 = rec.f0 ?? 0;
  // 始めのコマの時刻（origin）に遅れを足した ctx の時刻に当たる、録音の中の位置
  const s0 = Math.round((p.originSec + p.latencySec) * REC_RATE - (f0 * REC_RATE) / rec.ctxRate);
  const bodyFromRec = Math.max(0, rec.pcm.length - s0);
  let bodyLen = rec.f0 === null ? 0 : bodyFromRec;
  if (p.totalSec !== undefined) bodyLen = Math.max(0, Math.round(p.totalSec * REC_RATE) - lead);
  let truncated = false;
  if (lead + bodyLen > REC_MAX_SAMPLES) {
    bodyLen = Math.max(0, REC_MAX_SAMPLES - lead);
    truncated = true;
  }
  const pcm = new Int16Array(Math.min(lead + bodyLen, REC_MAX_SAMPLES));
  // 本体: pcm[lead + i] = rec.pcm[s0 + i]（録音の外は 0）
  for (let i = 0; i < bodyLen && lead + i < pcm.length; i++) {
    const j = s0 + i;
    if (j >= 0 && j < rec.pcm.length) pcm[lead + i] = rec.pcm[j];
  }
  let gapSamples = 0;
  for (const g of rec.gaps) {
    const lo = Math.max(g.at, s0);
    const hi = Math.min(g.at + g.len, s0 + bodyLen);
    if (hi > lo) gapSamples += hi - lo;
  }
  return { pcm, leadSamples: lead, shiftSamples: s0, gapSamples, truncated: truncated || rec.truncated };
}

/** 効果音の置き方（要件 §2-2 の 2）: 録り始めから止めるまで。頭の無音（声が出るまで）は切って、声の手前を 20ms 前後残す */
export interface SePlaceOptions {
  /** 声の手前に残す長さ（秒・既定 0.02） */
  preRollSec?: number;
}
export interface SePlaced {
  pcm: Int16Array;
  /** 頭から切った標本の数 */
  trimmedSamples: number;
  /** 声（しきい値を越える音）が見つからなかった（切らずに全部返す） */
  silent: boolean;
  truncated: boolean;
}

/** 窓（5ms）ごとの山の列 */
function windowPeaks(pcm: Int16Array, win: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < pcm.length; i += win) {
    let m = 0;
    const e = Math.min(pcm.length, i + win);
    for (let j = i; j < e; j++) {
      const v = Math.abs(pcm[j]);
      if (v > m) m = v;
    }
    out.push(m / 32768);
  }
  return out;
}

export function placeSe(rec: Recording, o: SePlaceOptions = {}): SePlaced {
  const pre = Math.max(0, Math.round((o.preRollSec ?? 0.02) * REC_RATE));
  const win = Math.round(REC_RATE * 0.005);
  const peaks = windowPeaks(rec.pcm, win);
  // 雑音の底: 最初の 0.5 秒の窓の山の、下から 25% の値。しきい値は底の 5 倍と −36dBFS（約 0.016）の大きい方。
  // ただし 0.05（約 −26dBFS）を上限にする（頭から声が出ていて底が高く見えても、声を「無い」としない）
  const head = peaks.slice(0, 100).sort((x, y) => x - y);
  const floor = head.length ? head[Math.floor((head.length - 1) * 0.25)] : 0;
  const thr = Math.min(0.05, Math.max(0.016, floor * 5));
  const w = peaks.findIndex((v) => v > thr);
  const truncated = rec.truncated;
  if (w < 0) return { pcm: rec.pcm.slice(), trimmedSamples: 0, silent: true, truncated };
  const start = Math.max(0, w * win - pre);
  return { pcm: rec.pcm.slice(start), trimmedSamples: start, silent: false, truncated };
}

/** 録音（24kHz・16bit・モノラル）→ WAV のバイト列 */
export function recordingToWav(pcm: Int16Array): Uint8Array {
  return pcmS16ToWav(pcm, REC_RATE, 1);
}

// ---------------------------------------------------------------- 遅れを測る

/** 測った 1 回分の結果 */
export interface LatencyResult {
  /** 1 つずつの遅れ（ms）。拾えなかったクリックは null */
  delaysMs: (number | null)[];
  /** 拾えた数 */
  count: number;
  /** 中央の値（ms）。測れないときは null */
  medianMs: number | null;
  /** ばらつき（標準偏差・ms）。拾えた数が 2 未満なら null */
  sdMs: number | null;
  /** 測れたと言ってよいか（拾えた数が足りて、ばらつきが小さい） */
  ok: boolean;
  /** ok でないときの理由 */
  reason?: "few" | "scatter" | "empty";
}

/** 測れたと言う条件: 拾えた数が 6 以上（10 回のうち）・標準偏差が 10ms 以下（下見の 1 台で 0.2ms・イヤホンや雑音の拾いは桁が違う） */
export const LATENCY_MIN_COUNT = 6;
export const LATENCY_MAX_SD_MS = 10;

/**
 * クリックを鳴らした時刻の列（ctx の秒）と、録れた音（ctx のレートの浮動・最初の標本の ctx のコマ番号 f0）から、1 つずつの遅れとまとめを返す。
 * 山の位置＝鳴らした時刻から 0.4 秒の窓の中で一番大きい値の位置（V244r の a4_latency.js と同じ）。拾えた条件は「雑音の 8 倍かつ 0.003 より大きい」。
 */
export function measureLatencyFrom(samples: ArrayLike<number>, ctxRate: number, f0: number, clickTimesSec: number[]): LatencyResult {
  const n = samples.length;
  if (n === 0 || clickTimesSec.length === 0) return { delaysMs: clickTimesSec.map(() => null), count: 0, medianMs: null, sdMs: null, ok: false, reason: "empty" };
  const nn = Math.min(n, Math.round(ctxRate * 0.3));
  let s2 = 0;
  for (let i = 0; i < nn; i++) s2 += samples[i] * samples[i];
  const noise = Math.sqrt(s2 / Math.max(1, nn));
  const thr = Math.max(noise * 8, 0.003);
  const w = Math.round(ctxRate * 0.4);
  const delays: (number | null)[] = [];
  for (const t of clickTimesSec) {
    const a = Math.round(t * ctxRate) - f0;
    let best = 0;
    let bi = -1;
    for (let i = Math.max(0, a); i < Math.min(n, a + w); i++) {
      const v = Math.abs(samples[i]);
      if (v > best) {
        best = v;
        bi = i;
      }
    }
    delays.push(best > thr && bi >= 0 ? ((bi - a) / ctxRate) * 1000 : null);
  }
  const got = delays.filter((d): d is number => d !== null);
  if (got.length === 0) return { delaysMs: delays, count: 0, medianMs: null, sdMs: null, ok: false, reason: "empty" };
  const sorted = got.slice().sort((x, y) => x - y);
  const median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  let sd: number | null = null;
  if (got.length >= 2) {
    const m = got.reduce((s, v) => s + v, 0) / got.length;
    sd = Math.sqrt(got.reduce((s, v) => s + (v - m) ** 2, 0) / got.length);
  }
  const count = got.length;
  if (count < LATENCY_MIN_COUNT) return { delaysMs: delays, count, medianMs: median, sdMs: sd, ok: false, reason: "few" };
  if (sd === null || sd > LATENCY_MAX_SD_MS) return { delaysMs: delays, count, medianMs: median, sdMs: sd, ok: false, reason: "scatter" };
  return { delaysMs: delays, count, medianMs: median, sdMs: sd, ok: true };
}

/** 測っていないときの既定の遅れ（秒）: OS が言う遅れの合計（出す側の baseLatency＋outputLatency＋マイクの latency）。数でない・負・おかしく大きい値は 0 とみなす */
export function defaultLatencySec(reported: { baseLatency?: unknown; outputLatency?: unknown; micLatency?: unknown }): number {
  const ok = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 5 ? v : 0);
  return ok(reported.baseLatency) + ok(reported.outputLatency) + ok(reported.micLatency);
}

// ---------------------------------------------------------------- 失敗の振り分け

/** マイクが開けなかった理由（案内の 1 行を決めるための分類） */
export type MicProblem = "denied" | "nomic" | "unavailable" | "unsupported" | "other";

/** 例外の名前から振り分ける。口が無い（mediaDevices や AudioWorklet が無い）ときは record.ts が name="MicUnsupportedError" の例外を投げる */
export function classifyMicError(e: unknown): MicProblem {
  const name = typeof e === "object" && e !== null && "name" in e ? String((e as { name: unknown }).name) : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return "denied";
    case "NotFoundError":
    case "OverconstrainedError":
      return "nomic";
    case "NotReadableError":
    case "AbortError":
      return "unavailable";
    case "MicUnsupportedError":
      return "unsupported";
    default:
      return "other";
  }
}

// ---------------------------------------------------------------- 録った音から曲と効果音を組む

/** 録った音の曲（source "mic"・mime "audio/wav"）。baseSpeedIndex は録ったときの速さ。ほかは曲を新しく付けたときの既定（音量 1・ミュートなし・トリムなし・音をアニメに合わせる）。キーの並びは bgmWorkTrack と同じ */
export function micBgmTrack(wav: Uint8Array, speedIndex: number, keep?: { volume?: number; muted?: boolean; syncMode?: BgmTrack["syncMode"]; pitch?: number }): BgmTrack {
  const t: BgmTrack = {
    source: "mic",
    mime: "audio/wav",
    data: wav,
    muted: keep?.muted ?? false,
    volume: keep?.volume ?? 1,
    trimStartMs: 0,
    trimEndMs: null,
    syncMode: keep?.syncMode ?? "audioToAnim",
    baseSpeedIndex: speedIndex,
    name: undefined,
  };
  if (keep?.pitch !== undefined && keep.pitch !== 0) t.pitch = keep.pitch;
  return t;
}

/** 録った音の効果音（コアの addSeTrack(picked, "mic") に渡す形） */
export function micSePick(wav: Uint8Array, name: string): { bytes: Uint8Array; mime: string; name: string } {
  return { bytes: wav, mime: "audio/wav", name };
}

/** 名前を「録音1」から順に付ける（いま無い一番小さい番号）。base は言語ごとの語（画面の回で辞書から渡す） */
export function nextRecordingName(base: string, existing: readonly string[]): string {
  const used = new Set(existing);
  for (let n = 1; ; n++) {
    const name = `${base}${n}`;
    if (!used.has(name)) return name;
  }
}
