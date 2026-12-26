// V245r (A-214・REQ_mobile_pip_v1.md v0.3 §2・§4): ライブラリの［小さな窓］の決まり（画面を持たない純関数）。
//  出す条件・段（作っていない → 作っている → 用意ができた → 窓）・窓の時刻とコマの行き来・作る間に手を離す決まり。
//  DOM・navigator・window を読まない。pip.ts（画面の側）がこれを呼ぶ。

import type { PlatformOs } from "../../platform";
import type { FrameSource } from "../../editor/frameSource";

/** 窓の口の有無（iPad は標準の requestPictureInPicture・iPhone は webkitSetPresentationMode） */
export interface PipCaps {
  standard: boolean;
  webkit: boolean;
}

/** ★出す条件（部B-1）: iOS で、<video> に窓の口があり、作品が選ばれていて開ける形のときだけ。Android・PC には出さない */
export function pipCanShow(os: PlatformOs | string, caps: PipCaps, work: { selected: boolean; openable: boolean }): boolean {
  if (os !== "ios") return false;
  if (!caps.standard && !caps.webkit) return false;
  return work.selected && work.openable;
}

// ---------------- 窓の時刻とコマ ----------------

export interface PipShape {
  fps: number;
  n: number;
  loop: boolean;
  /** 曲の長さで流す形（映像は曲の終わりまで繰り返す） */
  song: boolean;
}

/** いまの再生の時刻（秒）から窓の時刻へ。2 周目以降（曲の長さの形）はそのまま。最後のコマの終わりは超えない */
export function pipTimeOf(headSec: number, shape: PipShape, durationSec?: number): number {
  const t = Math.max(0, headSec);
  const one = shape.n / shape.fps;
  // コマの真ん中に置く（境目に置くと前のコマが出ることがある）
  const mid = 0.5 / shape.fps;
  let u = t + mid;
  if (!shape.song) u = shape.loop ? (u % one) : Math.min(u, one - 1e-3);
  if (durationSec != null && durationSec > 0) u = Math.min(u, Math.max(0, durationSec - 1e-3));
  return Math.max(0, u);
}

/** 窓の時刻から、再生の場所のコマへ */
export function pipFrameOf(timeSec: number, shape: PipShape): number {
  const f = Math.floor(Math.max(0, timeSec) * shape.fps + 1e-6);
  if (shape.n <= 0) return 0;
  return shape.song || shape.loop ? f % shape.n : Math.min(f, shape.n - 1);
}

// ---------------- 作る間に手を離す決まり ----------------

/** 前に手を離してから 8ms 以上たっていたら、次の描き直しのあとまで待つ。続けて持つ時間の上限は 8ms 近辺（1 コマが長いときはそのコマの分だけ） */
export const YIELD_AFTER_MS = 8;
export class YieldGate {
  private last: number;
  /** 手を離した回数 */
  yields = 0;
  /** 続けて持った時間の最長（ms） */
  maxHeld = 0;
  constructor(now: number) {
    this.last = now;
  }
  /** 次の 1 コマの前に呼ぶ: 手を離すべきなら true */
  due(now: number): boolean {
    const held = now - this.last;
    if (held > this.maxHeld) this.maxHeld = held;
    return held >= YIELD_AFTER_MS;
  }
  /** 手を離し終えた（次の描き直しのあと） */
  released(now: number): void {
    this.last = now;
    this.yields++;
  }
}

/** 1 コマごとに手を離す FrameSource の包み（前に離してから 8ms 以上たっていたら、次の描き直しのあとまで待つ） */
export function yieldingSource(src: FrameSource, gate: YieldGate, now: () => number, afterPaint: () => Promise<void>): FrameSource {
  return {
    count: src.count,
    fps: src.fps,
    loop: src.loop,
    async getFrameRgba(i: number) {
      const r = await src.getFrameRgba(i);
      if (gate.due(now())) {
        await afterPaint();
        gate.released(now());
      }
      return r;
    },
  };
}

// ---------------- 段 ----------------

export type PipPhase = "idle" | "building" | "ready" | "pip";
export interface PipState {
  phase: PipPhase;
  /** 作品の鍵（アルバム＋名前）。選んでいなければ null */
  key: string | null;
  /** ファイルが変わった印（ライブラリの印）。変わったら捨てる */
  stamp: string;
  /** 窓が出ている間にファイルが変わった／別の作品を選んだ: 窓を閉じたら捨てる */
  staleAfterPip: boolean;
}
export const PIP_INIT: PipState = { phase: "idle", key: null, stamp: "", staleAfterPip: false };

export type PipEvent =
  | { t: "select"; key: string | null; stamp: string }
  | { t: "playStart"; key: string; stamp: string }
  | { t: "fileChanged"; key: string; stamp: string }
  | { t: "built"; ok: boolean }
  | { t: "press" }
  | { t: "opened"; ok: boolean }
  | { t: "closed"; how: "back" | "x" }
  | { t: "otherPlay" };

export type PipEffect = "build" | "cancel" | "scrap" | "toastPreparing" | "open" | "toastFailed" | "resumeFromPip" | "stopAtPip" | "pausePip";

export function pipStep(s: PipState, e: PipEvent): { state: PipState; effects: PipEffect[] } {
  const fx: PipEffect[] = [];
  const keep = (state: PipState) => ({ state, effects: fx });
  switch (e.t) {
    case "select": {
      if (s.phase === "pip") {
        // 窓で流している間は捨てない（窓を閉じてから）。窓の作品とは別の作品を選んだ印だけ残す
        return keep({ ...s, staleAfterPip: s.staleAfterPip || e.key !== s.key });
      }
      if (e.key === s.key && e.stamp === s.stamp) return keep(s);
      if (s.phase === "building") fx.push("cancel");
      if (s.phase !== "idle") fx.push("scrap");
      return keep({ phase: "idle", key: e.key, stamp: e.stamp, staleAfterPip: false });
    }
    case "playStart": {
      if (s.phase === "pip") return keep(s);
      if (s.key !== e.key || s.stamp !== e.stamp) {
        if (s.phase === "building") fx.push("cancel");
        if (s.phase !== "idle") fx.push("scrap");
        fx.push("build");
        return keep({ phase: "building", key: e.key, stamp: e.stamp, staleAfterPip: false });
      }
      if (s.phase === "idle") {
        fx.push("build");
        return keep({ ...s, phase: "building" });
      }
      return keep(s); // 作っている・できている: 何もしない
    }
    case "fileChanged": {
      if (e.key !== s.key) return keep(s);
      if (s.phase === "pip") return keep({ ...s, stamp: e.stamp, staleAfterPip: true });
      if (s.phase === "building") fx.push("cancel");
      if (s.phase !== "idle") fx.push("scrap");
      return keep({ ...s, phase: "idle", stamp: e.stamp });
    }
    case "built": {
      if (s.phase !== "building") return keep(s); // 取り消したあとの終わり
      return keep({ ...s, phase: e.ok ? "ready" : "idle" });
    }
    case "press": {
      if (s.key === null) return keep(s);
      if (s.phase === "idle") {
        // 選んだだけで再生していない作品: 押されたらここから作り始める（お知らせは「用意しています」）
        fx.push("build", "toastPreparing");
        return keep({ ...s, phase: "building" });
      }
      if (s.phase === "building") {
        fx.push("toastPreparing");
        return keep(s);
      }
      if (s.phase === "ready") {
        fx.push("open");
        return keep(s);
      }
      return keep(s);
    }
    case "opened": {
      if (s.phase !== "ready") return keep(s);
      if (!e.ok) {
        fx.push("toastFailed");
        return keep(s);
      }
      return keep({ ...s, phase: "pip" });
    }
    case "closed": {
      if (s.phase !== "pip") return keep(s);
      fx.push(e.how === "back" ? "resumeFromPip" : "stopAtPip");
      if (s.staleAfterPip) fx.push("scrap");
      return keep(s.staleAfterPip ? { ...s, phase: "idle", staleAfterPip: false } : { ...s, phase: "ready" });
    }
    case "otherPlay": {
      if (s.phase === "pip") fx.push("pausePip");
      return keep(s);
    }
  }
}

/** ボタンの薄さ: 作っている間（と、まだ作っていない間）は薄く。押せないわけではない（お知らせが出る） */
export function pipButtonDim(s: PipState): boolean {
  return s.phase === "idle" || s.phase === "building";
}
