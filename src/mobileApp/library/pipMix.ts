// V245r (A-214): 小さな窓の MP4 を作るときの音のミックスと「音があるか」。
//  ★ioSheets.ts（ゲートが見張る消える道）の exportMix・audioState の一時的な写し（元は PC の editor.ts の buildExportAudioSource）。
//    ioSheets.ts を変えない（許す一覧に足さない）ために写した。次の Windows の回で共通へ移す。
import { renderExportMix } from "../../editor/audio";
import { FPS_TABLE, type Project } from "../../editor/model";

export async function exportMix(p: Project, a: number, b: number, syncMode: "audioToAnim" | "animToAudio") {
  const au = p.audio;
  if (!au || (!au.bgm && au.se.length === 0)) return null;
  const fps = FPS_TABLE[p.speedIndex] || 8;
  return renderExportMix({
    bgm: au.bgm,
    se: au.se,
    frameSe: p.frames.slice(a, b + 1).map((f) => (f.se && f.se.length > 0 ? [...f.se] : undefined)),
    fps,
    speedIndex: p.speedIndex,
    syncMode,
    rangeStartSec: a / fps,
    preRangeSe: p.frames.slice(0, a).map((f) => (f.se && f.se.length > 0 ? [...f.se] : undefined)),
  });
}
export function audioState(p: Project): "none" | "muted" | "on" {
  const au = p.audio;
  if (!au) return "none";
  const placed = p.frames.some((f) => f.se && f.se.length > 0);
  if (!au.bgm && !placed) return "none";
  const audibleSe = p.frames.some((f) => f.se?.some((id) => au.se.some((s) => s.id === id && !s.muted)));
  return (au.bgm && !au.bgm.muted) || audibleSe ? "on" : "muted";
}
