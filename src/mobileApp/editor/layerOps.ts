// ★V252a (A-282): モバイルのレイヤーのパネルの決まり（画面を持たない）。
//  行に出す印（クリッピング・ロック・全コマ共通・レイヤーカラー）と、［選択］の形の数え方・片寄せ。
//  中身の決まり（土台が見えているか・親のロック）は PC の renderLayers と同じ式。絵を変える手続きはコアの口だけで、ここには無い。
import { ancestorLocked, clipBaseMap, effectiveLayerStates, type LayerDef, type LayerFolder, type Project } from "../../editor/model";
import { folderLayerIndices } from "../../editor/layerTree";

/** クリッピング: 土台があって見えている＝"on"・土台が無いか隠れている＝"nobase"（印を薄くする） */
export type ClipMark = "on" | "nobase" | null;
/** ロック: 自分で掛けた＝"self"・親のフォルダから効いている＝"parent"（印を薄くする） */
export type LockMark = "self" | "parent" | null;

export interface RowMarks {
  clip: ClipMark;
  lock: LockMark;
  shared: boolean;
  /** いまのコマで効くレイヤーカラー（このコマだけの色 → レイヤーの色の順＝render.ts と同じ）。無ければ null */
  color: string | null;
}

/** フレームの色の上書きを読む（frames[i].layerColors?.[id] → ld.displayColor） */
export function layerColorAt(p: Project, frameIndex: number, ld: LayerDef): string | null {
  return p.frames[frameIndex]?.layerColors?.[ld.id] ?? ld.displayColor ?? null;
}

/** レイヤー 1 枚の印。clipBases・states は呼ぶ側で 1 回だけ作って渡す（行の数だけ作り直さない） */
export function layerMarks(
  p: Project,
  frameIndex: number,
  ld: LayerDef,
  clipBases: ReadonlyMap<string, string | null> = clipBaseMap(p),
  states: ReadonlyMap<string, { visible: boolean }> = effectiveLayerStates(p)
): RowMarks {
  const baseId = clipBases.get(ld.id);
  const clip: ClipMark = ld.clip === true ? (baseId && (states.get(baseId)?.visible ?? true) ? "on" : "nobase") : null;
  const lock: LockMark = ld.locked === true ? "self" : ancestorLocked(p, ld.parent) ? "parent" : null;
  return { clip, lock, shared: ld.shared === true, color: layerColorAt(p, frameIndex, ld) };
}

/** フォルダの印（ロックだけ） */
export function folderLock(p: Project, f: LayerFolder): LockMark {
  return f.locked === true ? "self" : ancestorLocked(p, f.parent) ? "parent" : null;
}

/** 選んでいる行が指すレイヤーの id（フォルダは中の全部へ広げる・重複は 1 回）。消えた id は数えない */
export function selectedLayerIds(p: Project, ids: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const id of ids) {
    if ((p.folders ?? []).some((f) => f.id === id)) {
      for (const i of folderLayerIndices(p, id)) {
        const ld = p.layerDefs[i];
        if (ld) out.add(ld.id);
      }
    } else if (p.layerDefs.some((l) => l.id === id)) out.add(id);
  }
  return [...out];
}

/** 選んでいるのがレイヤー 1 枚だけで、それが描く先でないとき、その id。
 *  （この形はコアの移動・変形が「描く先」を対象にする＝丸を付けた行と食い違うので、描く先を丸の行へ移す） */
export function soleOutsider(p: Project, ids: Iterable<string>, activeId: string): string | null {
  const known = [...new Set(ids)].filter((id) => p.layerDefs.some((l) => l.id === id) || (p.folders ?? []).some((f) => f.id === id));
  if (known.length !== 1) return null;
  const id = known[0];
  return id !== activeId && p.layerDefs.some((l) => l.id === id) ? id : null;
}
