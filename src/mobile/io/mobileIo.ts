// V231 (M-4・iOS の側): 出し入れの口を 1 つだけ作る所（画面と確かめ画面が同じ口を使う）。iOS では、音つきの MP4 の音を
// ネイティブ（AVFoundation）の AAC-LC にする口を mp4Encode.ts に入れる（作者の決定 Q-1＝B・OS の版で分けない）。Android は入れない。
// ★`@tauri-apps/api` は読まない（invoke を受け取る形・ioPort.ts と同じ）。どこにも送らない（IO17）。
import { makeIoPort, type IoPort } from "../ioPort";
import type { InvokeLike } from "../port";
import { setNativeAac } from "./mp4Encode";

let io: IoPort | null = null;

/** Android か iOS か（ユーザーエージェントで。Tauri のモバイルは 2 つだけ） */
export function ioPlatform(ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent): "android" | "ios" {
  return /android/i.test(ua) ? "android" : "ios";
}

/** ★出し入れの口（1 つだけ）。iOS ならネイティブの AAC を mp4Encode に入れる */
export function mobileIo(invoke: InvokeLike, platform = ioPlatform()): IoPort {
  if (io) return io;
  const p = makeIoPort(invoke, platform);
  io = p;
  if (platform === "ios") setNativeAac({ available: (r, c) => p.aacAvailable(r, c), encode: (pcm, r, c) => p.aacEncode(pcm, r, c) });
  return p;
}
