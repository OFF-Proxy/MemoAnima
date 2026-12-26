// V244s: 声の高さ（半音）を変える計算（要件 docs/REQ_recording_v1.md §2-3）。画面を持たない・通信しない。
//
// 部品は signalsmith-stretch 1.3.2（MIT・WASM／AudioWorklet）。作者が聞いて選んだ使い方（V244r）と同じ＝既定のまま・formant は使わない・
// `schedule({ active: true, input: 0, rate: 1, semitones, output: 0 })`。速さは変えない（長さは元と同じ）。
//
// ■ 決まり
//  ・0（と無い・範囲の外・整数でない値）は何もしない。元の AudioBuffer を**そのまま**返す（要件 §7「0は元の音とバイトで同じ」）。
//  ・計算は OfflineAudioContext の中（チャンネルの数とサンプルレートは元の音と同じ・長さも同じ）。同じ入力から同じ出力。
//    プレビュー（AudioPreview）と書き出し（renderExportMix）は、同じこの関数を通す＝聞いた音と書き出した音が同じ。
//  ・部品は動的な import（高さを変えるときだけ読む＝PC とモバイルの最初の束に入らず、別の小さな束になる。字は束ねずに生で読む＝下の loadStretch）。読めなかったら投げる
//    （失敗の扱いは呼ぶ側: 聞くのは元の音のまま・書き出しは止める）。失敗は覚えない（次の呼び出しでもう一度読む）。
//  ・時刻: 部品の遅れで音の始まりがずれたり頭が弱くなったりしたら、前に無音を足して計算し、あとで同じだけ切る（pitchLeadSec）。
import { normPitch } from "./model";

/** signalsmith-stretch が返す AudioNode（使う口だけ） */
interface StretchNode extends AudioNode {
  addBuffers(bufs: Float32Array[]): Promise<number>;
  schedule(o: { active?: boolean; input?: number; rate?: number; semitones?: number; output?: number }): Promise<unknown>;
}
type StretchFactory = (ctx: BaseAudioContext, o?: AudioWorkletNodeOptions) => Promise<StretchNode>;

let factoryP: Promise<StretchFactory> | null = null;

/** 部品を読む（成功したものだけ覚える）。読めなければ投げる。
 *
 *  ★束ねる道具に部品の字を触らせない（V244s の見つけ物）: 部品は AudioWorklet に渡す字を関数の `toString()` で作る。
 *  `import "signalsmith-stretch"`（束ねた字）だと、vite の esbuild がクラスの書き方を直すとき補助の関数（__publicField）を外に置くので、
 *  Worklet の中でその名前が無く、計算が始まらないまま止まる（dev でも build でも）。
 *  そこで、パッケージの字を**そのまま**（`signalsmith-stretch?raw`＝包みの名前で探すので、ソースを別の置き場へ写した木でも上の node_modules が見つかる）読み、
 *  Blob の URL にして、主の側はそれを module として読み（default が入口）、Worklet 側には同じ URL を読ませる
 *  （部品が用意している `moduleUrl` の口。Worklet 側は字の中の「AudioWorklet の側」の枝で自分を登録する）。
 *  パッケージの字は変えない（版は package.json で固定・SHA-256 は v244s_smoke が見張る）。 */
async function loadStretch(): Promise<StretchFactory> {
  if (!factoryP) {
    const p = (async () => {
      // 動的な import＝高さを変えるときだけ読まれる別の束（生の字の入れ物）
      const raw: string = (await import("signalsmith-stretch?raw")).default;
      const url = URL.createObjectURL(new Blob([raw], { type: "text/javascript" }));
      try {
        const mod = (await import(/* @vite-ignore */ url)) as { default?: StretchFactory & { moduleUrl?: string } };
        const f = mod.default;
        if (typeof f !== "function") throw new Error("signalsmith-stretch: 入口が関数でない");
        f.moduleUrl = url; // Worklet に読ませる（開いたままにする＝revoke しない・失敗のときだけ下で返す）
        return f as StretchFactory;
      } catch (e) {
        URL.revokeObjectURL(url);
        throw e;
      }
    })();
    factoryP = p;
    p.catch(() => {
      if (factoryP === p) factoryP = null; // 失敗は覚えない
    });
  }
  return factoryP;
}

/** 部品が動くか（この端末で OfflineAudioContext と AudioWorklet が使えるか）。使えなければ投げる前に false */
export function pitchSupported(): boolean {
  return typeof OfflineAudioContext !== "undefined" && typeof AudioWorkletNode !== "undefined";
}

/** 配列の山（絶対値の最大） */
function peakOf(a: Float32Array): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const v = a[i] < 0 ? -a[i] : a[i];
    if (v > m) m = v;
  }
  return m;
}

/**
 * buf の声の高さを semitones（半音・整数・−12〜+12）だけ変えた AudioBuffer を返す。長さ・サンプルレート・チャンネルの数は元と同じ。
 * semitones が 0・範囲の外・整数でない・数でないときは、変えずに buf をそのまま返す。
 * 失敗（部品が読めない・この端末で動かない・計算が途中で止まる・何度やっても無音で返る）は投げる。
 *
 * ★V244s の見つけ物（Android の WebView）: `schedule()` を待たずに書き出しを始めると、部品が受け取る前に書き出しが終わって
 *  **無音の AudioBuffer が返る**ことがあった（エミュレーター 108 回中 2 回・Windows・Chrome では 0 回）。部品の口は受け取ったら返事を返すので、
 *  `await` して受け取りを待ってから書き出す。それでも保険として、入力に音があるのに出力が無音のときは同じ手順をやり直す（最大 3 回）。
 */
export async function shiftPitch(buf: AudioBuffer, semitones: unknown): Promise<AudioBuffer> {
  const st = normPitch(semitones);
  if (st === undefined) return buf;
  if (!pitchSupported()) throw new Error("pitch: この環境では計算できない");
  const make = await loadStretch();
  const ch = buf.numberOfChannels;
  const len = buf.length;
  // 入力に音があるか（無音の入力は、出力が無音でも正しい）
  let inPeak = 0;
  for (let c = 0; c < ch; c++) inPeak = Math.max(inPeak, peakOf(buf.getChannelData(c)));
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctx = new OfflineAudioContext(ch, Math.max(1, len), buf.sampleRate);
    const node = await make(ctx, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [ch] });
    node.connect(ctx.destination);
    // 元の AudioBuffer を壊さないよう写して渡す（部品へ渡すと持ち主が替わることがある）
    const chans: Float32Array[] = [];
    for (let c = 0; c < ch; c++) chans.push(new Float32Array(buf.getChannelData(c)));
    await node.addBuffers(chans);
    await node.schedule({ active: true, input: 0, rate: 1, semitones: st, output: 0 });
    const out = await ctx.startRendering();
    if (inPeak < 1e-4) return out; // 入力がほぼ無音なら、無音で返ってよい
    let outPeak = 0;
    for (let c = 0; c < out.numberOfChannels; c++) outPeak = Math.max(outPeak, peakOf(out.getChannelData(c)));
    if (outPeak > 1e-6) return out;
  }
  throw new Error("pitch: 出力が無音のまま（3 回）");
}
