// ★V245w (A-268): 利用者が自分で書き出して渡す「動作の記録」に残す行。画面を持たない（DOM を読まない）。
//  ★行に入れてよいのは、決まった語と数と版だけ。作品・アルバム・レイヤー・曲の名前、ファイルの名前、パス、打った字、
//   アカウントとログインの値は入れない。例外の文だけは中身が分からないので、errorLine が伏せてから残す。
//  ★アプリからは何も送らない（書き出して OS の共有・保存へ渡すのは、利用者がボタンを押したときだけ＝diagBox.ts）。
import type { IoPort } from "../../mobile/ioPort";

let sink: (line: string) => void = () => undefined;
export function setDiagSink(f: (line: string) => void): void {
  sink = f;
}
export function diag(line: string): void {
  sink(line);
}

let exporter: (name: string) => Promise<string> = () => Promise.reject(new Error("no-exporter"));
export function setDiagExporter(f: (name: string) => Promise<string>): void {
  exporter = f;
}
export function exportLog(name: string): Promise<string> {
  return exporter(name);
}

const WORD = /^[a-z0-9_-]{1,40}$/i;

// 箱（diagBox.ts）が使う出し入れの口と端末。app.ts が起動のときに渡す（設定の画面を読むだけで、書き出しの部品まで読まないように）
type BoxEnv = { io: () => Promise<IoPort>; android: boolean; /** ★V246f: Android だけ。規約・プライバシーポリシー・外部送信を OS のブラウザで開く */ open?: (which: "terms" | "privacy" | "external") => Promise<void> };
let boxEnv: BoxEnv | null = null;
export function setDiagBoxEnv(env: BoxEnv): void {
  boxEnv = env;
}
export function diagBoxEnv(): BoxEnv | null {
  return boxEnv;
}

/** 例外の文を伏せる: 引用符（全角・日本語のものも）の中 → URL → ファイルの名前の形 → パス → 英数字と記号でない字 → 120 字 */
export function cleanMessage(msg: string): string {
  return msg
    .replace(/[「『“‘][^」』”’]*[」』”’]?/g, "<q>") // ★V245x: 全角と日本語の引用符の中も伏せる（英数字だけの名前が残らないように）
    .replace(/(["'`])(?:(?!\1)[\s\S])*(\1|$)/g, "<q>")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, "<url>")
    .replace(/[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/g, "<email>") // ★V245x: メールの形
    .replace(/\b(token|key|secret|password|passwd|auth\w*|bearer|session|cookie|code)\s*[=:]\s*\S+/gi, "$1=<v>") // ★V245x: 値を渡す形（ログインの値）
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, "<id>") // ★V245x: 長い英数字（印・番号の形）
    .replace(/[^\s/\\]+\.(memoanima|animemo|kwz|ppm|mp3|wav|ogg|m4a|png|jpe?g|gif|mp4|zip|heic|webp|txt|json)\b/gi, "<file>")
    .replace(/[^\s]*[/\\][^\s]*/g, "<path>")
    .replace(/[^\x20-\x7e]+/g, "?")
    .slice(0, 120);
}

/** 捕まえていない例外・断り 1 件の行。場所は束ねたファイルの名前:行:列。文字列で断られたものは、決まった語の形のときだけ残す */
export function errorLine(kind: "error" | "rejection", reason: unknown, message: string, file: string, line: number, col: number): string {
  const e = reason as { name?: unknown; message?: unknown; stack?: unknown } | null | undefined;
  const isObj = !!e && typeof e === "object";
  const name = String((isObj && e!.name) || typeof reason).replace(/[^A-Za-z0-9_$]/g, "").slice(0, 40) || "unknown";
  const text = isObj ? String(e!.message ?? "") : typeof reason === "string" ? (WORD.test(reason) ? reason : `<str ${reason.length}>`) : message;
  let at = file ? `${file.split(/[?#]/)[0].split(/[/\\]/).filter(Boolean).pop() ?? ""}:${line}:${col}` : "";
  if (!at && isObj && typeof e!.stack === "string") at = /([A-Za-z0-9_.-]+\.(?:js|ts|html)):(\d+):(\d+)/.exec(e!.stack)?.slice(1).join(":") ?? "";
  return `[err] ${kind} ${name} @${at.replace(/[^A-Za-z0-9_.:-]/g, "?")} ${cleanMessage(text)}`;
}

/** 同じ行が続いたら 10 回で止め、違う行が来たとき（か flush）に回数だけ残す */
export const REPEAT_MAX = 10;
export function repeatGate(write: (line: string) => void): { push: (line: string) => void; flush: () => void } {
  let last = "";
  let n = 0;
  const flush = () => {
    if (n > REPEAT_MAX) write(`[err] repeated total=${n}`);
    n = 0;
    last = "";
  };
  return {
    push(line) {
      if (line !== last) {
        flush();
        last = line;
      }
      n++;
      if (n <= REPEAT_MAX) write(line);
    },
    flush,
  };
}

/** 起動の行（ビルドの番号・何回目の読み込みか・端末の語は Rust が後ろに足す） */
export function bootLine(a: { version: string; platform: string; n: number; w: number; h: number; dpr: number; lang: string; ua: string }): string {
  const android = a.platform === "android" ? / \((?:Linux; )?(Android [^;)]*)(?:; ([^;)]*?))?(?: Build\/[^;)]*)?(?:; wv)?\)/.exec(a.ua) : null;
  const dev = android ? ` os=${android[1]} model=${(android[2] ?? "?").replace(/[^A-Za-z0-9 ._+-]/g, "?")}` : "";
  return `[boot] app=${a.version} platform=${a.platform} n=${a.n} screen=${a.w}x${a.h}@${a.dpr} lang=${a.lang}${dev}`;
}

/** 書き出すファイルの名前（端末の時刻）。Rust は同じ形だけを受ける */
export function exportName(d: Date): string {
  const p = (x: number, k = 2) => String(x).padStart(k, "0");
  return `memoanima-log-${p(d.getFullYear(), 4)}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

const code = (e: unknown) => String((e as { code?: unknown })?.code ?? (e as Error)?.name ?? "error").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);

/** 出し入れの口に、始めと結果の行を足す包み（語と数だけ。名前・名札・パスは書かない）。断りはそのまま投げる */
export function loggedIo(port: IoPort): IoPort {
  const run = async <T>(what: string, f: () => Promise<T>, done: (r: T) => string): Promise<T> => {
    diag(`[io] ${what} start`);
    try {
      const r = await f();
      diag(`[io] ${what} end ${done(r)}`);
      return r;
    } catch (e) {
      diag(`[io] ${what} refused ${code(e)}`);
      throw e;
    }
  };
  // ★口は写さずに重ねる（`...port` だと、原型の側の口が落ちる）
  return Object.assign(Object.create(port) as IoPort, {
    beginOut: (ext, name) => run(`out ext=${ext.replace(/[^a-z0-9]/g, "")}`, () => port.beginOut(ext, name), () => "opened"),
    share: (tag, anchor) => run("share", () => port.share(tag, anchor), (r) => r),
    saveAs: (tag) => run("save", () => port.saveAs(tag), (r) => r),
    pick: (kind, multiple) => run(`pick kind=${kind}`, () => port.pick(kind, multiple), (r) => `n=${r.length}`),
    exportAllBegin: (name) => run("exportAll", () => port.exportAllBegin(name), () => "started"),
    received: async () => {
      const r = await port.received();
      if (r.length) diag(`[io] received n=${r.length}`);
      return r;
    },
  } satisfies Partial<IoPort>);
}
