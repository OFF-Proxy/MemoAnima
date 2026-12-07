// V236 (A-179 の④): 出し入れの待ちの上限。利用者が操作しない待ち（写す・読む・音の符号化・全部書き出す の 1 回ずつの命令）にだけ置く。
// 越えたら断り "io"（画面は今ある「うまくいきませんでした」を出し、呼んだ側の finally が出し入れの鍵を放す）。
// ★利用者が操作する待ち（OS の選ぶ画面・共有シート・保存の画面）には置かない（いつまで開いていてもよい）。
// ★数はここだけ。画面・DOM・`@tauri-apps/api` を読まない。
//
// 値の理由:
//  step（60 秒）… 1 回の命令が 4MiB 以下の塊の読み書きか、印・一覧・片付けのような小さい仕事。ふつうは数十ミリ秒〜数秒で返る。
//    60 秒返らないのは、ネイティブの側が答えを返せなくなったとき。
//  heavy（10 分）… 1 回の命令で作品 1 つ（門番 512MiB まで）を写す・zip を開いて取り込む・音を丸ごと符号にする。
//    512MiB を毎秒 2MiB（とても遅い保存先）で写しても 256 秒。1 時間の音の AAC の符号化も数分。普通の時間では越えない。
export const IO_WAIT_MS = { step: 60_000, heavy: 600_000 } as const;
export type IoWait = { step: number; heavy: number };

/** 時計（検査が差し替える） */
export interface WaitTimers {
  set(f: () => void, ms: number): unknown;
  clear(id: unknown): void;
}
export const realTimers: WaitTimers = {
  set: (f, ms) => setTimeout(f, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/** p が ms のうちに決まらなければ late() の値で断る。決まったら時計を外す（あとから届いた答えは捨てる）。ms が 0 以下・無限なら上限なし */
export function withWait<T>(p: Promise<T>, ms: number, late: () => unknown, timers: WaitTimers = realTimers): Promise<T> {
  if (!(ms > 0) || !Number.isFinite(ms)) return p;
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const id = timers.set(() => {
      if (done) return;
      done = true;
      reject(late());
    }, ms);
    p.then(
      (v) => {
        if (done) return;
        done = true;
        timers.clear(id);
        resolve(v);
      },
      (e) => {
        if (done) return;
        done = true;
        timers.clear(id);
        reject(e);
      }
    );
  });
}
