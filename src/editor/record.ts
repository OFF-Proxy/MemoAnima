// V244s: マイクで録るブラウザの部品（要件 docs/REQ_recording_v1.md §2-5）。画面（［録音］ボタン・数え・音の大きさの帯）は次の回。
//
// 決まりは core/recordWav.ts（純関数・Node で検査）。ここは「マイクを開く・AudioWorklet で ctx のコマ番号つきに集める・止める」だけ。
//
// ■ 守ること
//  ・録るのは再生と同じ共有の AudioContext（audio.ts の ensureAudioRunning が返したもの）＝時計が 1 つ。ctx が閉じられたら録るのをやめて知らせる。
//  ・マイクの側の処理（エコー消し・雑音の抑え・自動の音量）は切る（遅れと音が変わるため）。左のチャンネルだけを取る。
//  ・Worklet は、集めたまとまりを ctx のコマ番号（currentFrame）つきで渡す。ここで 24kHz・16bit に直してから持つ（TimelineRecorder）。
//  ・マイクの音はスピーカーへつながない（Worklet に出力は無い・destination へは何もつなげない）。
//  ・止める・やめる・失敗・ctx が閉じた・マイクが抜けた、のどれでも、マイクのトラックを必ず止める（OS の録音中の印が消える）。
//  ・通信しない。録った音はこの端末の中にだけある。確かめのための呼び口は作らない（検査は vite の開発サーバーから直にこのファイルを読む）。
import { ensureAudioRunning, getAudioCtx } from "./audio";
import { TimelineRecorder, defaultLatencySec, measureLatencyFrom, type LatencyResult, type Recording } from "./core/recordWav";

/** マイクが使えない環境（mediaDevices・AudioWorklet が無い）で投げる例外の名前。classifyMicError が "unsupported" にする */
export const MIC_UNSUPPORTED = "MicUnsupportedError";

function unsupported(msg: string): Error {
  const e = new Error(msg);
  e.name = MIC_UNSUPPORTED;
  return e;
}

/** Worklet の字。まとまり（最大 2048 標本）を ctx のコマ番号つきで渡す。コマ番号が飛んだら、それまでを渡して新しく始める */
const WORKLET_CODE = `
class MemoAnimaRec extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap = 2048;
    this.buf = new Float32Array(this.cap);
    this.n = 0;
    this.f = 0;
    this.peak = 0;
    this.port.onmessage = (e) => {
      if (e.data === "flush") { this.flush(); this.port.postMessage({ end: true }); }
    };
  }
  flush() {
    if (this.n > 0) {
      const d = this.buf.slice(0, this.n);
      this.port.postMessage({ f: this.f, d, p: this.peak }, [d.buffer]);
      this.n = 0;
      this.peak = 0;
    }
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    if (this.n > 0 && currentFrame !== this.f + this.n) this.flush();
    if (this.n === 0) this.f = currentFrame;
    this.buf.set(ch, this.n);
    for (let i = 0; i < ch.length; i++) { const v = ch[i] < 0 ? -ch[i] : ch[i]; if (v > this.peak) this.peak = v; }
    this.n += ch.length;
    if (this.n + 128 > this.cap) this.flush();
    return true;
  }
}
registerProcessor("memoanima-rec", MemoAnimaRec);
`;

/** ctx ごとに Worklet の登録は 1 回 */
const moduleReady = new WeakMap<AudioContext, Promise<void>>();
function addWorklet(ctx: AudioContext): Promise<void> {
  let p = moduleReady.get(ctx);
  if (!p) {
    const url = URL.createObjectURL(new Blob([WORKLET_CODE], { type: "text/javascript" }));
    p = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    p.catch(() => moduleReady.delete(ctx)); // 失敗は覚えない
    moduleReady.set(ctx, p);
  }
  return p;
}

/** 録るのが終わった理由（自分で止めた・やめた以外） */
export type MicEnd = "ctx" | "device" | "limit" | "error";

export interface MicOptions {
  /** 24kHz の標本の数の上限（既定は WAV 64MiB ぶん）。越えたら録らず、onEnd("limit") を呼ぶ */
  maxOut?: number;
  /** 音の大きさ（直近の山・0〜1）を受け取る */
  onLevel?: (peak: number) => void;
  /** 自分で止めた・やめた以外の理由で録れなくなった（集めた分は stop() で受け取れる） */
  onEnd?: (why: MicEnd) => void;
}

export interface MicSession {
  /** 録っている共有の AudioContext（ensureAudioRunning が返したもの） */
  readonly ctx: AudioContext;
  /** 今の音の大きさ（直近の山・0〜1） */
  peak(): number;
  /** OS が言う遅れの合計（秒）。測っていないときの既定の遅れ（出す側の baseLatency＋outputLatency＋マイクの latency） */
  reportedLatencySec(): number;
  /** 止めて、集めた音を返す。マイクは必ず閉じる。2 回目からは同じ答え */
  stop(): Promise<Recording>;
  /** やめる（集めた音は捨てる）。マイクは必ず閉じる */
  cancel(): void;
  /** まだマイクを開いているか */
  readonly open: boolean;
}

/**
 * マイクを開いて、集め始める。失敗（断られた・マイクが無い・使えない・この環境では録れない）は投げる（classifyMicError で振り分ける）。
 * 投げたときは、マイクを開いていても閉じてから投げる。
 */
export async function openMic(opts: MicOptions = {}): Promise<MicSession> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) throw unsupported("mediaDevices が無い");
  if (typeof AudioWorkletNode === "undefined") throw unsupported("AudioWorklet が無い");
  const ctx = await ensureAudioRunning(getAudioCtx());
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  let closed = false;
  let node: AudioWorkletNode | null = null;
  let src: MediaStreamAudioSourceNode | null = null;
  const releaseMic = () => {
    // マイクのトラックを止める（OS の録音中の印が消える）。何度呼んでも同じ
    for (const t of stream.getTracks()) {
      try {
        t.stop();
      } catch {
        /* 済み */
      }
    }
    try {
      src?.disconnect();
    } catch {
      /* 済み */
    }
    try {
      if (node) node.port.onmessage = null;
      node?.disconnect();
    } catch {
      /* 済み */
    }
  };
  try {
    await addWorklet(ctx);
    const rec = new TimelineRecorder(ctx.sampleRate, opts.maxOut);
    // 入力は 2 チャンネルのまま受け（discrete）、左（0 番）だけを読む。出力は無い＝どこへもつながない
    node = new AudioWorkletNode(ctx, "memoanima-rec", { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: "explicit", channelInterpretation: "discrete" });
    src = ctx.createMediaStreamSource(stream);
    src.connect(node);
    let lastPeak = 0;
    let ended = false;
    let result: Recording | null = null;
    let flushDone: (() => void) | null = null;
    const endOnce = (why: MicEnd) => {
      if (ended) return;
      ended = true;
      try {
        opts.onEnd?.(why);
      } catch {
        /* 画面側の例外で録音を壊さない */
      }
    };
    node.port.onmessage = (e: MessageEvent) => {
      const m = e.data as { f?: number; d?: Float32Array; p?: number; end?: boolean };
      if (m.end) {
        flushDone?.();
        return;
      }
      if (typeof m.f === "number" && m.d) {
        rec.push(m.f, m.d);
        if (typeof m.p === "number") {
          lastPeak = m.p;
          try {
            opts.onLevel?.(m.p);
          } catch {
            /* noop */
          }
        }
        if (rec.isTruncated) autoEnd("limit");
      }
    };
    // ctx が作り直された（古い ctx が閉じられた）・マイクが抜けた・Worklet が実行で失敗した・上限に当たった → 集めた分は残して知らせ、マイクは閉じる（open も false になる）
    const onState = () => {
      if ((ctx.state as string) === "closed") autoEnd("ctx");
    };
    ctx.addEventListener("statechange", onState);
    const track = stream.getAudioTracks()[0];
    const settings = track?.getSettings?.() ?? {};
    const onTrackEnded = () => autoEnd("device");
    // Worklet の process が投げた（開いたあとに起きる失敗は、開くときの try/catch では拾えない）
    node.addEventListener("processorerror", () => autoEnd("error"));
    track?.addEventListener("ended", onTrackEnded);
    const closeAll = () => {
      closed = true;
      ctx.removeEventListener("statechange", onState);
      track?.removeEventListener("ended", onTrackEnded);
      releaseMic();
    };
    /** 自分で止めた・やめた以外の理由の終わり: 知らせて、マイクを閉じる（集めた分は stop() で受け取れる） */
    const autoEnd = (why: MicEnd) => {
      if (closed) return;
      endOnce(why);
      closeAll();
    };
    const session: MicSession = {
      ctx,
      peak: () => lastPeak,
      reportedLatencySec: () => defaultLatencySec({ baseLatency: ctx.baseLatency, outputLatency: ctx.outputLatency, micLatency: (settings as { latency?: unknown }).latency }),
      get open() {
        return !closed;
      },
      async stop() {
        if (result) return result;
        try {
          if (!closed && node) {
            // Worklet に残りを出させる（来なければ 300ms で諦める）
            await new Promise<void>((resolve) => {
              const t = setTimeout(resolve, 300);
              flushDone = () => {
                clearTimeout(t);
                resolve();
              };
              try {
                node!.port.postMessage("flush");
              } catch {
                clearTimeout(t);
                resolve();
              }
            });
          }
        } finally {
          closeAll();
        }
        result = rec.finish();
        return result;
      },
      cancel() {
        if (!closed) closeAll();
        if (!result) result = rec.finish();
      },
    };
    return session;
  } catch (e) {
    closed = true;
    releaseMic();
    throw e;
  }
}

/** 遅れを測る: クリックを 10 回鳴らして、同じ共有の ctx の時計でマイクに録り、1 つずつの遅れとまとめを返す（V244r の a4_latency.js と同じ手順）。
 *  マイクが使えない・断られたときは投げる。スピーカーが鳴る（イヤホンではマイクが拾えず ok=false になる）。 */
export async function measureLatency(opts: { onProgress?: (done: number, total: number) => void } = {}): Promise<LatencyResult & { reportedSec: number }> {
  const sess = await openMic({ maxOut: 24000 * 30 });
  const ctx = sess.ctx;
  try {
    // openMic は 24kHz に直して持つ。山の位置は 24kHz でも 42µs の細かさ＝遅れの測りには足りる（標本の位置で ±0.04ms）
    const sr = ctx.sampleRate;
    const click = ctx.createBuffer(1, Math.max(2, Math.round(sr * 0.006)), sr);
    const cd = click.getChannelData(0);
    for (let i = 0; i < cd.length; i++) cd[i] = (i % 2 ? 1 : -1) * Math.exp(-i / (cd.length * 0.3));
    const gain = ctx.createGain();
    gain.gain.value = 0.5;
    gain.connect(ctx.destination);
    await new Promise((r) => setTimeout(r, 500));
    const t0 = ctx.currentTime + 0.5;
    const times: number[] = [];
    for (let k = 0; k < 10; k++) {
      const s = ctx.createBufferSource();
      s.buffer = click;
      s.connect(gain);
      s.start(t0 + k * 0.8);
      times.push(t0 + k * 0.8);
    }
    const total = 10;
    for (let k = 0; k < total; k++) {
      await new Promise((r) => setTimeout(r, 900));
      opts.onProgress?.(k + 1, total);
    }
    await new Promise((r) => setTimeout(r, 400));
    const rec = await sess.stop();
    // 24kHz の標本を、遅れの測りの形（ctx の秒・標本の位置）へ
    const samples = Float32Array.from(rec.pcm, (v) => v / 32768);
    const f0 = (rec.f0 ?? 0) * (24000 / ctx.sampleRate);
    const res = measureLatencyFrom(samples, 24000, f0, times);
    return { ...res, reportedSec: sess.reportedLatencySec() };
  } finally {
    sess.cancel();
  }
}
