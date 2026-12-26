// メモアニマ（MemoAnima）フロントエンド エントリ（M3）
// 画面: ライブラリ（3カラム閲覧） ⇄ エディタ（ドット等倍）
// M0レガシーのフォルダ閲覧はM3で撤去（REQ v1.7 D-22）。

import { invoke } from "@tauri-apps/api/core";
import { listen, emitTo } from "@tauri-apps/api/event"; // ★V230 (A-148): 開いている間に届いたファイルの知らせ／★V244b: 別ウィンドウとのやりとり
import { open as openNativeDialog, save as saveNativeDialog } from "@tauri-apps/plugin-dialog";
// U-1: 更新履歴を既定ブラウザで開く（tauri-plugin-opener は M0 から導入済み・権限もある）
import { openUrl } from "@tauri-apps/plugin-opener";
// U-1: 型だけ。**実体は使うときに遅延 import する**（`runUpdateCheck`）
import type { Update } from "@tauri-apps/plugin-updater";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { runGuide, GuideStep } from "./guide";
import { LibraryScreen, LibraryView, readProjectRaw, samePath } from "./library"; // V169 (B-2): .memoanima を読む唯一の道
import { Editor, EditorSaveContext, sanitizeMiniDock, type SaveTargetStatus, type WorkFileRef } from "./editor/editor";
import { KIND_WIN_LABEL, KP_STATE, KP_ACT, KP_GEOM, KP_CLOSED } from "./editor/kindShared"; // ★V244b (A-226)
// V199 (A-106): オートセーブの復元の知らせの名前（保存先が分かればファイルの名前）
import { autosaveNoticeTitle, baseFromSavedPath } from "./editor/workTitle";
// V201 (P-3): オートセーブの封筒（生のバイト列）を分ける（保存とオートセーブの共通の部品）
import { readAutosaveEnvelope } from "./editor/saveCore";
import { sanitizeCursor } from "./editor/cursor";
import { newProject, UGO_COLORS, W, H, type Project } from "./editor/model";
import { importFlipnote } from "./editor/kwzImport";
import { projectFromBytes } from "./editor/serialize";
import { errText, tooLargeBytes } from "./ui/errText"; // V170 (G-2): 画像の門番の TOO_LARGE を人の文へ
// V171: 線画アイコン（絵文字は OS で絵が変わる）。ラベル先頭は呼び出し側が id を指定・文中は {icon:xxx} を tHtml/iconizeText で
import { iconHtml, iconLabelHtml, setIconLabel, iconizeText, tHtml, applyIcons, type IconId } from "./icons";
// V158 (C-3): 配色（明るい／夜の紙）。`<html>` の data-theme を付け替えるだけ
import { applyTheme, sanitizeTheme } from "./ui/theme";
// V159 (G-1/G-3): 性能ログと「長い処理の共通入口」。**ログには操作名と数値しか書かない**
import { setPerfSink, startLongTaskWatch, flush as perfFlush, perfNow, perfDone } from "./perf";
import { busyActive, nativeDialogOpen, trackNativeDialog, runWithBusy, setBusyImpl, withBusyHidden, yieldToPaint } from "./ui/busy";
// ★V230 (A-148・独立レビューの指摘 4): OS のファイルの窓は数えて開く（窓の間に外から開いたファイルを乗せない）
const open = trackNativeDialog(openNativeDialog);
const save = trackNativeDialog(saveNativeDialog);
import { frameToPngBlob, frameToImageBlob } from "./editor/render";
import {
  DEFAULT_CONVERT,
  convertToProject,
  frameToRgba,
  CROP_ZOOM_MAX,
  CROP_ZOOM_STEPS,
  canvasPlacement,
  createCropPreview,
  type ConvertOptions,
  type SourceImage,
} from "./editor/imageConvert";
import { createSlider, type SliderHandle } from "./ui/slider";
import {
  FrameSource,
  ExportFormat,
  ExportAudioSource,
  FORMAT_INFO,
  runExport,
  withRange,
  EXPORT_SCALES,
  type ExportScale,
  sanitizeExportScale,
  scaleNote,
  gifX8Warning,
  exportPhaseLabel,
  collectGifPalette,
  estimateExport,
  createEtaEstimator,
  formatDuration,
  formatBytes,
} from "./editor/exporter";
import { mimeFromExt, setAudioLogSink, type AudioPick } from "./editor/audio";
// V173 (A-65): クラウド経由で末尾に付く `.gz` の扱い（純関数・Node からも叩ける＝`v173_smoke` [S-10]）
import { importBaseName, importLogSafe, isProjectLikeName, logSafeFileLabel } from "./gzname";
// V200 (A-100): アルバムの 3DS 作品をまとめて .memoanima に（決まりと段取り＝純関数・Node からも叩ける＝`v200_smoke`）
import {
  NOTE_READ_MAX_BYTES,
  batchCandidates,
  convertNote,
  failReason,
  noteBaseName,
  planBatch,
  planCounts,
  runBatch,
  type BatchResult,
  type PlanRow,
} from "./kwzBatch";
// M12-1a: i18n（自前・依存なし）。設計は docs/REQ_M12_i18n_master.md §3
import { t, setLang, getLang, sanitizeLang, detectLang, applyI18n, HIDDEN_LANGS, type Lang } from "./i18n";
// M12-1c-2: アプリが自動で付ける名前は defaults.ts が唯一の出どころ（literal の二重持ちを解消）
import {
  defaultAlbumName,
  imageProjectTitle,
  newAlbumName,
  untitledTitle,
} from "./i18n/defaults";
// M11-10: ショートカット（コマンド定義・プリセット・キーの引き当て）
import {
  BUILTIN_PRESETS,
  COMMANDS,
  COMMAND_GROUPS,
  MAX_USER_PRESETS,
  TOOL_GROUP,
  activePreset,
  bindingCaveat,
  bindingFromEvent,
  bindingFromPointer,
  commandLabel,
  defaultKeysSettings,
  findConflict,
  keyLabel,
  buildLookup,
  eventKey,
  newPresetId,
  nextPresetName,
  presetName,
  reservedReason,
  sanitizeKeysSettings,
  sharedToolMates,
  // V167 (K-1/K-2): 同じ修飾キーの取り合い（字面が違っても取り合う）
  modifierClash,
  modifierClashMates,
  modifierClashPartners,
  modLabel,
  // V165 (D-4): 単体タップ（条件としきい値は keymap.ts の1か所）
  // V181: 候補の判定は `tapModOf`（Mac の ⌘ の単押しは Control のタップ・実行側と同じ関数）。以前の `isTapMod` はその中
  tapModOf,
  // V183 (A-82): 押したときに候補を立てるかは `tapCandidateOf`（実行側の ModTapWatcher と同じ関数）
  tapCandidateOf,
  tapEventKey,
  isLoneAltKey, // V169 (A): Alt 単独の既定動作を止める判定（純関数）
  isHoldOnlyCommand,
  ModTapWatcher,
  MOD_TAP_MS,
  type CommandId,
  type KeyBinding,
  type KeysSettings,
  type Preset,
  type TapMod,
} from "./keymap";
// V181 (A-25): Mac では ⌘ を Ctrl として扱う（判定と修飾キーの読みは platform.ts の 1 か所）
// V175: isMacPlatform は更新のあと Mac でだけ開き直すため（presentUpdate）
import { isMacPlatform, primaryMod, unfoldedMeta } from "./platform";
// V193 (A-95): Discord のプレイ状況（フロントが渡せるのは「オンか」と「固定の 1 文」だけ）
import { discordPresenceArgs, discordPresenceEnabled } from "./discordPresence";
// V198 (A-104): ギャラリーへの入口（URL は galleryEntry.ts の定数 1 か所・設定の読み書きもあちら）
import {
  GALLERY_URL,
  GALLERY_POST_URL,
  galleryGuideShown,
  toggleGalleryGuide,
  hideGalleryAfterExport,
  mergeEditorHiddenConfirms,
  scrubUrls,
} from "./galleryEntry";

/** M7-2b: ディスプレイ設定（settings.json に永続化・起動時復元） */
type DisplaySettings = {
  mode?: "windowed" | "fullscreen" | "borderless";
  /** ウィンドウモード時のサイズ。"max"=画面に合わせる（最大化） */
  size?: [number, number] | "max";
};

type Settings = {
  libraryDir?: string;
  lastAlbum?: string;
  /** M7-2: 初回ガイド完了フラグ */
  guideDone?: boolean;
  /** M7-2b: ディスプレイ設定 */
  display?: DisplaySettings;
  /** M10-1c: 文字ツールの書体・サイズ・太さ（プロジェクトではなくアプリ設定側に置く。
   *  要件定義書 §7 のとおり PROJECT_VERSION は上げない） */
  text?: { family?: string; size?: number; bold?: boolean };
  /** M10-20: サムネ棚の並び順（省略・不正値は "manual"＝従来） */
  shelfSort?: "manual" | "name" | "date";
  /** M11-10: ショートカットの割り当て（追加のみ・壊れていても既定で起動する） */
  keys?: KeysSettings;
  /** M11-13 の旧キー。M11-16 で `hudHidden` に統合され、**読み捨て**（値があっても無視・今後書かない）。
   *  型に残しているのは「知らないキーとして落とさない」ためだけ */
  miniHidden?: boolean;
  /** M11-16: HUD（ミニ・バッジ・倍率）をまとめて隠しているか。**true 以外はすべて既定（表示）**へ倒す */
  hudHidden?: boolean;
  /** M11-17: エディタのパネル寸法（左ツール列幅・右パネル幅・タイムライン高さ・px）。
   *  追加のみ・項目ごとに不正値/範囲外は既定へ（`sanitizeLayout`）。PROJECT_VERSION には無関係 */
  layout?: { toolsW?: number; sideW?: number; tlH?: number };
  /** M11-18: ミニプレビューの置き場（"timeline"=収納・既定／"float"）。それ以外は既定へ。
   *  M11-21: "off"=表示しない（合成もしない・大画面切替も無し） */
  miniDock?: "timeline" | "float" | "off";
  /** M11-18: 個別の畳み状態（true 以外は開いている）。キャンバス集中は保存しない */
  collapsed?: { tools?: boolean; side?: boolean; tl?: boolean };
  /** V158 (L-1): 右パネルの**段ごと**の畳み（道具段／レイヤー段）。追加のみ・両方 true は既定へ。
   *  上下の比率そのものは `layout.sideTop`（他のスプリッターと同じ場所） */
  sideFold?: { top?: boolean; bot?: boolean };
  /** V158 (C-3): 配色。無い・不正値は "light"（＝これまでの明るい配色）。**追加のみ** */
  theme?: "light" | "dark";
  /** M11-22: アニメ書き出し（MP4/GIF/APNG/PNG連番）の倍率（1|2|4|8）。無い・不正・3 などは既定 ×4（`sanitizeExportScale`） */
  exportScale?: number;
  /** M11-22: 「🖼 画像で保存」の倍率。アニメとは別に記憶（同じ正規化・既定 ×4） */
  imageSaveScale?: number;
  /** M12-1a: UI の表示言語。無い・不正値は OS の言語から判定（既定 en）。
   *  **追加のみ**・`PROJECT_VERSION` には無関係（作品ファイルは1バイトも変わらない） */
  lang?: Lang;
  /** M12-C: 編集中のカーソル。**追加のみ**・不正値は既定へ（`sanitizeCursor`）。
   *  `style: "cross"` にすると v1.2.0 と見分けがつかない状態に戻せる（既存ユーザーの逃げ場） */
  cursor?: { style?: "dot" | "cross" | "arrow"; ring?: boolean; cell?: boolean };
  /** U-1: 起動時に更新を確認するか。**未設定＝オン**（`!== false` で見る）＝
   *  v1.3.0 から上がってきた人も既定オン。**オフでも他の機能は一切制限しない**
   *  （`COLLAB_PROTOCOL` §1-b 条件1 の義務）。追加のみ・`PROJECT_VERSION` には無関係 */
  updateCheck?: boolean;
  /** M13-2a (A-2): 範囲選択の色付け表示。V208 (A-119): **未設定＝オフ**（`=== true` で見る・作者の決定 2026-10-24）。追加のみ */
  selMask?: boolean;
  /** M13-2a (A-4): コマを消すときに確認を出すか。**未設定＝オン**（＝従来どおり）。追加のみ。
   *  効くのはコマの削除だけ（レイヤー・フォルダ・ライブラリの削除の確認には無関係） */
  frameDeleteConfirm?: boolean;
  /** M14 (S-3): 右パネルの「種類/トーン」一覧を開いているか。**未設定＝閉**（`=== true` で見る）。追加のみ */
  toneOpen?: boolean;
  /** ★V244b (A-226・REQ_pc_next §9-1): トーンとペンの種類の一覧の形。mode＝"closed" | "dock"（右の列の横に並べる）| "window"（別ウィンドウ）・
   *  last＝最後に使った形（見出しのボタンはこれで開く・初めは "dock"）・win＝別ウィンドウの場所と大きさ（外の枠の左上と中の大きさ・物理の画素）。
   *  V244 の形（open・x・y＝浮いたパネル）も読む（open が true なら "dock"・x と y は捨てる）。読むのは editor の readKindPanelSetting（壊れた値は閉）。**未設定＝閉**。追加のみ */
  kindPanel?: { mode?: string; last?: string; win?: { x: number; y: number; w: number; h: number }; open?: boolean; x?: number; y?: number };
  /** ★V243 (A-139): 描き味（手ブレ補正・筆圧で太さ・ピクセル格子）。無い＝オン（今までの既定）。モバイルの設定の表と分け合える名前 */
  stabilizer?: boolean;
  pressure?: boolean;
  pixelGrid?: boolean;
  /** M16 (D-1): トーンを「コマでずらす」か。**未設定＝オフ**（`=== true` で見る）。追加のみ */
  ditherFrameShift?: boolean;
  /** M17: マイ柄（カスタムトーン）。色は RGB で持つ（索引ではない）＝どの作品でも同じ色。上限12・追加のみ。
   *  復元は editor の sanitizeCustomTones（壊れた要素だけ捨てる）。**プロジェクトの保存形式には無関係** */
  customTones?: { id: number; w: number; h: number; colors: string[] }[];
  /** M17: マイ柄を「登録した色で塗る」か。**未設定＝オン**（`!== false` で見る）。追加のみ */
  customToneColor?: boolean;
  /** V164 (U-1): オニオンの段数（0〜3）と向き。**未設定＝0 と "both"**（＝v1.6.0 と同じ絵）。
   *  作品ではなく**人の好み**なので設定側に置く（作品ファイルは1バイトも変わらない）。追加のみ・
   *  復元は editor の `restoreOnion`（範囲外・不正値は既定へ倒す） */
  onionLevel?: number;
  onionDir?: "prev" | "both" | "next";
  /** V164 (U-3): よく使う色の棚（"#RRGGBB" の配列・登録順・上限48）。**未設定＝空**。
   *  復元は editor の `sanitizeFavoriteColors`（壊れた要素だけ捨てる＝`customTones` と同じ作法）。
   *  **プロジェクトの保存形式には無関係** */
  favoriteColors?: string[];
  /** V151 (E-8): 「次回から表示しない」にした確認の id（"clearFrame" | "layerDelete" | "folderDelete"）。
   *  未設定＝[]（全部出す）。⚙ の「確認ダイアログ」節でいつでも戻せる。追加のみ。
   *  V198 (A-104 E-2): 書き出しのあとのギャラリーの案内の「次回から表示しない」も同じ一覧に "galleryAfterExport" で入る
   *  （戻すのは ⚙ の「ギャラリーの案内を表示する」＝S-1）。エディタは自分の 3 つしか知らないので、
   *  エディタからの書き戻しは `mergeEditorHiddenConfirms` を通す（そのまま代入すると galleryAfterExport が消える） */
  hiddenConfirms?: string[];
  /** V198 (A-104 S-1): 書き出しのあとのギャラリーの案内を出すか。**未設定＝オン**（`!== false` で見る・`galleryGuideShown`）。
   *  オフでもライブラリの「ギャラリー」ボタン（E-1）はそのまま使える。追加のみ・`PROJECT_VERSION` には無関係 */
  galleryGuide?: boolean;
  /** U-1: 「起動時に更新を確認します（⚙ でオフにできます）」の初回案内を出したか。
   *  `guideDone` とは別にしている——既存利用者は `guideDone: true` を持っているので、
   *  それを流用すると**更新確認のことを一度も知らされないまま**になる */
  updateNoticeShown?: boolean;
  /** V193 (A-95): Discord にプレイ状況を表示するか。**未設定＝オン**（`!== false` で見る・`discordPresenceEnabled`）。
   *  **オフでも他の機能は一切制限しない**（`COLLAB_PROTOCOL` §1-b 例外 2 の義務）。追加のみ・`PROJECT_VERSION` には無関係 */
  discordPresence?: boolean;
  /** V193 の旧キー（初回の知らせを出したか）。V193b で知らせそのものを外した（作者決定 2026-10-04：本体で案内しない・
   *  Discord 側でもオフにできる）ので**読み捨て**（値があっても無視・今後書かない）。V193 は未出荷＝配った設定には無いが、
   *  開発ビルドで試した設定に残っていても壊れない。型に残しているのは「知らないキーとして落とさない」ためだけ（`miniHidden` と同じ） */
  discordNoticeShown?: boolean;
  /** V163 の旧キー（「旧形式（v1.5系）で保存する」を選んだ保存先 `"アルバム/ファイル名"` の一覧）。
   *  ★V197 (A-103・作者決定 2026-10-07): 旧形式で保存する道をなくしたので**読み捨て**（値があっても無視・
   *  今後書き換えない・エラーにも知らせにもしない）。保存はいつも PV6。消さずに素通しにしているのは、
   *  v1.9.5 へ戻したときにその版の記憶がそのまま効くようにするため（設定は丸ごと書き戻すので、
   *  触らなければ値は残る）。型に残しているのは「知らないキーとして落とさない」ためだけ（`discordNoticeShown` と同じ） */
  legacyTargets?: unknown;
};

/** M7-2b: クレジット（後で差し替えやすいよう**この定数1箇所**に集約）。
 *  ★本名不使用（厳守・M7-2b改訂）: 配布物のどこにも本名を入れない。作者表記は「アルカナ (arcana)」のみ
 *
 *  M12-4: **日英併記**にした（REQ_M12_4 §1・作者決定）。ここは唯一 t() を通していない画面文言で、
 *  英語 UI でも日本語のまま出ていた（M12-2 §9-e で見つかった「英語版で日本語が残る唯一の面」）。
 *  **辞書には移さない**——名義とリンクの塊で、5言語に割ると保守が重くなるため。
 *  6行→8行に増えるが、設定ダイアログは元から縦スクロールするので縦は許容（横は要確認）。
 *  V152b で翻訳協力の2行を足して**10行**（同じ理由で縦は許容・横は実画面で確認済み）。
 *  検査5（ハードコード日本語）はこの定数を除外済み。**除外の仕組みを広げないこと**。 */
const CREDITS: string[] = [
  "企画・ディレクション・絵: アルカナ (arcana)（X: @Arcana_Proxy）",
  "開発: アルカナ (arcana)",
  "Planning, direction, art and development: arcana (X: @Arcana_Proxy)",
  // A-15 (V152b): 訳文を載せる版から翻訳協力を明記する（RELEASE_GATE_v1_5）。
  // 表記は**本人希望**（「masumiso」または「鱒味噌」）に基づく併記。勝手に変えないこと
  //（出典: docs/i18n/TRANSLATE_REQUEST_zh.md / docs/BACKLOG_v1_3_1.md A-15）
  "中国語翻訳協力: masumiso（鱒味噌）",
  "Chinese translation support: masumiso",
  "素材や作品はこちら / More work → BOOTH: https://shitamatsuge-com.booth.pm/",
  "使用OSS / Open source used: flipnote.js / ffmpeg.wasm / gif.js / UPNG.js / fflate / Tauri / PixiJS ほか",
  "本体は GNU GPL v3 以降で公開 / Released under the GNU GPL v3 or later:",
  "https://github.com/OFF-Proxy/MemoAnima",
  "（ライセンス詳細は同梱の LICENSES.txt を参照 / See the bundled LICENSES.txt for details）",
];

/**
 * M12-1a: **翻訳しない名前**（master §5「作品名・アルバム名・ファイル名はユーザーのデータ」）。
 * これらは画面に出ると同時に**ディスク上のフォルダ名・ファイル名になる**。
 *
 * M12-1c-2: 実体は `src/i18n/defaults.ts` に集約した。
 *
 * M12-D: **module 直下の別名（`const DEFAULT_ALBUM = defaultAlbumName()` 等）は全部消した。**
 * トップレベルで評価すると **module 読み込み時の言語で値が固まる**（`applyI18n` より前に走る）ので、
 * 既定名を UI 言語で付ける仕組みが無効になる。使うところで**その都度呼ぶ**こと。
 * `scripts/m1201_i18n_check.ts` の**検査8**が、この形の再発を止める。
 */
// M12-1c-1: グループの識別子は keymap.ts の TOOL_GROUP（"tools"）へ移した。
// 以前はここに `const TOOL_GROUP_ID = "道具"` があり、**表示名と同じ文字列**で比較していた
const IMG_DEFAULT_TITLE_EDITOR = "画像";

/** app_info の結果（設定メニューのバージョン表示に使い回す） */
let appInfoCache: { name: string; version: string; milestone: string } | null = null;

const $ = <T extends HTMLElement = HTMLElement>(sel: string) =>
  document.querySelector(sel) as T;

let settings: Settings = {};
const library = new LibraryScreen();
const editor = new Editor();
let editorOpen = false;
/** M11-10: ショートカットの割り当て（settings.keys を正規化したもの） */
let keys: KeysSettings = defaultKeysSettings();

/** V153: **ホーム画面（ライブラリ）で効くショートカットの引き当て表。**
 *  エディタ側は `editor.applyKeyPreset()` が自前で持っているので、ここはホーム専用の写し。
 *  いまホームで拾うのは `app.settings`（設定を開く）だけ——**⚙ が画面外に出ても設定へ行ける**ようにする
 *  のがこの回の目的なので、入口を増やすのは1つで足りる。増やすときはこの表を引くだけで済む。 */
let homeLookup = new Map<string, CommandId[]>();

/** M11-10: いま有効な割り当てをエディタへ渡す（起動時・プリセット切替・変更のたび） */
function applyKeys() {
  editor.applyKeyPreset(activePreset(keys));
  homeLookup = buildLookup(activePreset(keys)); // V153: ホーム側も同じプリセットから作り直す
}

/** M11-10: 割り当てを settings.json へ保存する（失敗しても操作は続行できる） */
function saveKeys() {
  settings.keys = keys;
  invoke("save_settings", { settings }).catch(() => {});
}

// ---------------- M12-E: 編集中の誤リロード対策（F5 / Ctrl+R） ----------------

/** M12-E: 「再読み込み」のキーか。**F5 / Ctrl+R / Ctrl+Shift+R / Ctrl+F5** の4つ。
 *
 *  `e.key` ではなく **`e.code`** で見る。キーボード配列が変わっても位置で決まるし、
 *  アプリの割り当て（`keymap.ts` の `eventKey`）も `e.code` で揃っている。
 *  修飾なしの `R` は LEFTY プリセットのブラシなので、`KeyR` は **Ctrl/⌘ を必須**にする。 */
function isReloadKey(e: KeyboardEvent): boolean {
  if (e.code === "F5") return true; // F5 と Ctrl+F5（Ctrl の有無を問わない）
  return (e.ctrlKey || e.metaKey) && e.code === "KeyR"; // Ctrl+R と Ctrl+Shift+R
}

/** M12-E: 確認を出している間に連打されても、ダイアログを二重に開かないための錠 */
let reloadGuardBusy = false;
/** M12-E: 「危ない操作の直前」オートセーブを最後に走らせた時刻（間引き用） */
let lastGuardAutosaveAt = 0;
/** M12-E: 背面に回るたびに書かないための最小間隔。ウィンドウの出入りは連続で来る */
const GUARD_AUTOSAVE_MIN_INTERVAL = 3000;

/** M12-E: **編集中に F5 を押しても、いきなり消えないようにする**。
 *
 *  これまで F5 はアプリ側で一切受けておらず、WebView の素の再読み込みがそのまま通っていた。
 *  オートセーブは15秒間隔なので、**最大15秒ぶんが黙って失われる**状態だった。
 *
 *  約束事（`docs/REQ_M12_E_reload_guard.md` §3）:
 *   - **ホーム画面では素通し**する（固まったときの逃げ道を残す）
 *   - **未保存の変更が無ければ素通し**する（余計なダイアログを出さない）
 *   - 未保存があるときだけ止めて、**確認より先にオートセーブを1回**走らせる。
 *     こうしておくと、ダイアログを出している間に落ちても、その時点までは残る
 *   - `confirmLeave()` は**使わない**。あれは「破棄」を選ぶと `invalidateAutosave()` が走って
 *     **オートセーブを消す**。再読み込み後に「復元しますか？」を出したいので消してはいけない
 *     （設定メニューの「終了」が同じ理由で `confirmLeave` を通していない・M11-6 P-1-5）
 *
 *  張る場所は **`window` の capture 段階**で、既存の `keydownHandler`（bubble・`editor.ts:715`）
 *  とは**別の口**。既存のキー処理の順序には触れない。`keymap.ts` の割り当て対象にもしない
 *  （これは割り当て可能なコマンドではなく**事故防止のガード**）。 */
const reloadGuardHandler = (e: KeyboardEvent) => {
  if (!isReloadKey(e)) return;
  if (!editorOpen) return; // ホームは従来どおり再読み込みされる
  // `editor.dirty` はライブラリへ戻っても false に戻らないので、`editorOpen` と必ず組で見る
  if (!editor.dirty) return; // 失うものが無いなら止めない
  // ここから先は**同期のうちに**既定動作を止める（この後の await 中に再読み込みされないように）
  e.preventDefault();
  e.stopPropagation();
  if (reloadGuardBusy) return;
  reloadGuardBusy = true;
  void (async () => {
    try {
      // ★確認より前に1回。ユーザーが「やめる」を選んでも取りこぼさない
      lastGuardAutosaveAt = Date.now();
      await editor.autosaveNow();
      const ok = await confirmDialog(t("ed.reload.dirty.msg"), {
        yes: t("ed.reload.doReload.btn"),
        no: t("ed.reload.stay.btn"),
      });
      if (ok) location.reload();
    } finally {
      reloadGuardBusy = false;
    }
  })();
};

/** M12-E: **アプリが背面に回ったとき**にもオートセーブを1回。
 *
 *  出入りは連続で来る（`library.ts` の指紋チェックが 400ms の最小間隔を置いているのと同じ事情）ので、
 *  前回から `GUARD_AUTOSAVE_MIN_INTERVAL` 経っていなければ見送る。
 *  `visibilitychange` は既に2箇所で使われているが、どちらも `stopImmediatePropagation()` を
 *  呼ばないので、3つ目を足しても既存の動作は変わらない。 */
const hiddenAutosaveHandler = () => {
  if (document.visibilityState !== "hidden") return;
  if (!editorOpen || !editor.dirty) return;
  const now = Date.now();
  if (now - lastGuardAutosaveAt < GUARD_AUTOSAVE_MIN_INTERVAL) return;
  lastGuardAutosaveAt = now;
  void editor.autosaveNow();
};

/** V153: **ホーム画面のショートカット**（いまは「設定を開く」＝ `app.settings` だけ）。
 *
 *  この回の不具合は「トップバーが収まらず ⚙ が画面外へ出ると、設定に**一切**たどり着けない」
 *  というものだった。CSS と `minWidth` で押し出しは止めたが、**入口が1つしかない状態そのもの**を
 *  残すと同じ形の詰みがまた起きる。だからキーからも開けるようにする。
 *
 *  判定の順番はどれも「効かせない」側に倒してある:
 *    - エディタ中は無視（`editor.ts` の既存のキー処理に任せる。あちらは自前の引き当て表を持つ）
 *    - モーダルが出ているときは無視（設定の上に設定を重ねない・確認ダイアログの操作を奪わない）
 *    - 入力欄にフォーカスがあるときは無視（検索バーで Ctrl+, を打っても開かない）
 *  引き当ては `keymap.ts` の表をそのまま使うので、**利用者が割り当てを変えればそれで開く**。 */
const homeKeyHandler = (e: KeyboardEvent) => {
  if (homeKeyBlocked(e)) return;
  homeModTap.down(e.key, { repeat: e.repeat, blocked: false, mods: e }); // V165 (D-4)・V183 (A-82): フラグも渡す
  const ids = homeLookup.get(eventKey(e));
  if (!ids || !ids.includes("app.settings")) return;
  e.preventDefault();
  void openSettingsMenu();
};

/** V153 の門番を1か所に（keydown と、V165 で足した keyup の両方が使う） */
function homeKeyBlocked(e: KeyboardEvent): boolean {
  if (editorOpen) return true;
  if (document.querySelector(".modal-back")) return true;
  // IME の変換中は横取りしない（`library.ts` の既存のキー処理と同じ門番に揃える）
  if (e.isComposing || e.keyCode === 229) return true;
  const el = e.target as HTMLElement | null;
  return !!(
    el &&
    (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)
  );
}

/** V165 (D-4・独立レビューの指摘⑤): ホーム画面でも**単体タップ**を拾う。
 *
 *  設定画面では `app.settings` にタップを割り当てられるのに、ホームでは keydown しか
 *  見ていなかったので**登録できるのに効かない**面ができていた（⚙ が画面外に出たときの
 *  逃げ道という `app.settings` の存在理由からして、効かないほうが困る）。
 *  条件としきい値は編集画面とまったく同じ実体（`ModTapWatcher`）を使う。 */
const homeModTap = new ModTapWatcher();
const homeKeyUpHandler = (e: KeyboardEvent) => {
  const key = homeModTap.up(e.key);
  if (!key || homeKeyBlocked(e)) return;
  const ids = homeLookup.get(tapEventKey(key));
  if (!ids || !ids.includes("app.settings")) return;
  e.preventDefault();
  void openSettingsMenu();
};
const homeModTapCancel = () => homeModTap.cancel();

/** V169 (A): Alt 単独の keydown/keyup の既定動作を止める（登録は起動時・window の capture・両方）。
 *  判定は `isLoneAltKey`（keymap.ts の純関数＝smoke が Node で叩く）。`stopPropagation` はしない。 */
function loneAltGuard(e: KeyboardEvent): void {
  if (isLoneAltKey(e.key)) e.preventDefault();
}

// 開発用: ブラウザ検証からエディタ内部状態へアクセスするためのフック（本番ビルドでは無効）
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__animemo = { editor, library };
  void import("./editor/exporter").then((m) => {
    ((window as unknown as Record<string, unknown>).__animemo as Record<string, unknown>).exporter = m;
  });
  void import("./editor/audio").then((m) => {
    ((window as unknown as Record<string, unknown>).__animemo as Record<string, unknown>).audio = m;
  });
  // M8-1/2: 実機検証用（ネイティブのファイル選択を経ずに調整モーダルを開く）
  ((window as unknown as Record<string, unknown>).__animemo as Record<string, unknown>).imageImport =
    (paths: string[]) => openImageImportFlow(paths);
  ((window as unknown as Record<string, unknown>).__animemo as Record<string, unknown>).imageImportEditor =
    (path: string | string[]) => openImageImportFlowForEditor(path); // V151: 複数も受ける（連番モードの検証用）
  // M10-14: ドロップ経路の実機検証用（onDragDropEvent と同じ handleDroppedPaths を通す）
  ((window as unknown as Record<string, unknown>).__animemo as Record<string, unknown>).dropFiles =
    (paths: string[]) => handleDroppedPaths(paths);
  // M11-11: 1コマ画像書き出しの検証用（ネイティブの保存ダイアログを経ずに Blob だけ作る）
  ((window as unknown as Record<string, unknown>).__animemo as Record<string, unknown>).imageBlob =
    frameToImageBlob;
  // V165 (D-3/D-4): ショートカット設定の検証用。**この画面はライブラリ設定済みの
  // ⚙ からしか開けず**、dev（Tauri 無し）では到達できないので、ここから直接開けるようにする
  //（`imageImport` と同じ DEV 限定フック。本番ビルドでは丸ごと消える）
  ((window as unknown as Record<string, unknown>).__animemo as Record<string, unknown>).openKeys =
    () => openKeymapSettings();
}

// ---------------- モーダル / トースト ----------------

/** V198 (A-104 E-2): トーストの中に置けるボタン。押すとそのトーストは閉じる */
type ToastAction = { label: string; run: () => void };
/** V198: ふつうのトーストが出ている時間（今までと同じ） */
const TOAST_MS = 3200;
/** V198 (E-2): ボタンを置いたトーストが出ている時間。読んでから押しに行ける長さ。
 *  マウスが乗っている間・ボタンにフォーカスがある間は消さず、離れてから TOAST_MS で消える */
const TOAST_ACT_MS = 8000;
/** V198 (E-2): 出た直後はボタンを押しても動かない時間。トーストは前触れなく画面の下に出るので、
 *  その場所にあった物（タイムラインのコマ等）を押すつもりの 1 押しでブラウザやフォルダを開かない */
const TOAST_ACT_ARM_MS = 400;
/** V198 (E-2): いま出ているボタン付きトーストを閉じる口（ダイアログを開くとき＝modal() が呼ぶ） */
const actToastClosers = new Set<() => void>();
function closeActToasts() {
  for (const close of [...actToastClosers]) close();
}

/** `extra` を渡したときだけ、1 行目（今までの文）の下に 1 行とボタンを足す（V198 E-2）。
 *  渡さなければ**今までと同じ**（同じ DOM・同じ 3.2 秒・クリックは素通し）。新しい種類の窓は作らない */
function toast(msg: string, extra?: { text: string; actions: ToastAction[] }) {
  const host = $("#toast-host");
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = iconizeText(msg); // V171: 文の先頭の {icon:warn} 等を線画に（それ以外は escape）
  host.appendChild(el);
  setTimeout(() => el.classList.add("show"), 10);
  let closed = false;
  const hide = () => {
    if (closed) return;
    closed = true;
    el.classList.remove("show");
    setTimeout(() => el.remove(), 300);
  };
  let timer = setTimeout(hide, extra ? TOAST_ACT_MS : TOAST_MS);
  if (!extra) return;
  // ---- V198 (E-2): 1 行目は今までの文のまま（1 行・はみ出しは …）。その下に案内の 1 行とボタン ----
  const shownAt = performance.now();
  // 閉じ方は 4 つ: 時間・ボタン・**外か本文を押す**（何もせずに閉じる＝描き始めれば消える）・ダイアログを開く（modal()）。
  // どれで閉じても、外を見張る口と閉じる口の登録を外す
  const onDownAnywhere = (e: PointerEvent) => {
    const target = e.target as Element | null;
    if (target && el.contains(target) && target.closest("button")) return; // ボタンは click で動かす
    hideAct();
  };
  // modal() を通らずに `.modal-back` を自分で足すダイアログ（エディタの音声・ゆらゆら・まとめて追加・画像の
  // 読み込みの進捗）も、出た時点で閉じる。足す先は body の直下か #modal-root の直下だけ（子孫までは見ない）
  const onBackAdded = new MutationObserver((recs) => {
    for (const r of recs)
      for (const n of r.addedNodes)
        if (n instanceof HTMLElement && n.classList.contains("modal-back")) return hideAct();
  });
  const hideAct = () => {
    clearTimeout(timer);
    window.removeEventListener("pointerdown", onDownAnywhere, true);
    onBackAdded.disconnect();
    actToastClosers.delete(hideAct);
    hide();
  };
  window.addEventListener("pointerdown", onDownAnywhere, true);
  onBackAdded.observe(document.body, { childList: true });
  const modalRoot = document.getElementById("modal-root");
  if (modalRoot) onBackAdded.observe(modalRoot, { childList: true });
  actToastClosers.add(hideAct);
  clearTimeout(timer); // 時間で閉じるときも登録を外す（hide ではなく hideAct で閉じる）
  timer = setTimeout(hideAct, TOAST_ACT_MS);
  el.classList.add("toast-act");
  const head = document.createElement("div");
  head.className = "toast-head";
  head.innerHTML = el.innerHTML;
  el.innerHTML = "";
  const more = document.createElement("div");
  more.className = "toast-more";
  more.textContent = extra.text;
  const acts = document.createElement("div");
  acts.className = "toast-acts";
  const buttons: HTMLButtonElement[] = [];
  for (const a of extra.actions) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "minibtn";
    b.textContent = a.label;
    // 「出た直後の 1 押し」は**押し始めた時刻**で見る（click は離したときに来るので、出た直後に押し始めて
    // 0.4 秒を過ぎてから離すと抜ける）。キーで押した click（pointerdown が無い）はその時刻で見る
    let downAt = -1;
    b.addEventListener("pointerdown", () => {
      downAt = performance.now();
    });
    // マウスで押してもフォーカスを移さない（無視した押しのあとにボタンにフォーカスが残ると、時間で消えなくなり、
    // エディタの Enter〔再生〕がこのボタンへ行ってしまう）。キーボードの Tab では今までどおり入れる
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => {
      if (closed) return;
      const pressedAt = downAt >= 0 ? downAt : performance.now();
      downAt = -1;
      if (pressedAt - shownAt < TOAST_ACT_ARM_MS) return; // 出た直後の 1 押しは別の物を押すつもりだった
      // 押したらすぐ閉じる。消えるまでの 0.3 秒にキーで押し直されないよう、先に使えなくしてフォーカスを外す
      for (const x of buttons) x.disabled = true;
      b.blur();
      hideAct();
      a.run();
    });
    buttons.push(b);
    acts.appendChild(b);
  }
  el.append(head, more, acts);
  // マウスが乗っている間・フォーカスがある間は消さない（離れたら TOAST_MS で消える）
  let hovered = false;
  let focused = false;
  const hold = () => clearTimeout(timer);
  const release = () => {
    if (hovered || focused || closed) return;
    clearTimeout(timer);
    timer = setTimeout(hideAct, TOAST_MS);
  };
  el.addEventListener("pointerenter", () => {
    hovered = true;
    hold();
  });
  el.addEventListener("pointerleave", () => {
    hovered = false;
    release();
  });
  el.addEventListener("focusin", () => {
    focused = true;
    hold();
  });
  el.addEventListener("focusout", () => {
    focused = false;
    release();
  });
}

/** V198 (E-1・E-2): ギャラリーを既定のブラウザで開く。開けなくても画面には何も出さない（ログに理由を 1 行・URL は書かない） */
function openGalleryUrl(url: string) {
  void openUrl(url).catch((e) => logError("gallery", `open browser failed: ${scrubUrls(errText(e))}`));
}

/** ★V230 (A-150): 書き出したファイル（動画・画像）を OS のファイラーで選んだ状態で開く。開いてよいかは Rust が決める
 *  （この起動のあいだに export_write が作って書けた置き場だけ）。開けなければログに 1 行（パスは書かない）・画面には何も出さない */
function revealExported(path: string) {
  invoke("reveal_exported_file", { path }).catch((e) =>
    logError("gallery", `reveal failed: ${importLogSafe(scrubUrls(errText(e)), [path])}`)
  );
}

/** V198 (A-104 E-2): 書き出し（と 1 コマの画像の保存）の完了のトースト。
 *  案内を出すとき（S-1 がオン・「次回から表示しない」を押していない）だけ、1 行とボタンを足す。
 *  出さないときは今までどおりの 1 行。★V230 (A-150): 「保存先を開く」は書き出したファイル（`path`）を開く・案内を出すときはいつも出す */
function exportDoneToast(msg: string, path: string) {
  if (!galleryGuideShown(settings)) {
    toast(msg);
    return;
  }
  const actions: ToastAction[] = [
    { label: t("export.gallery.post.btn"), run: () => openGalleryUrl(GALLERY_POST_URL) },
    { label: t("export.gallery.reveal.btn"), run: () => revealExported(path) },
  ];
  actions.push({
    label: t("common.dontShowAgain.label"),
    run: () => {
      hideGalleryAfterExport(settings);
      invoke("save_settings", { settings }).catch(() => {});
    },
  });
  toast(msg, { text: t("export.gallery.msg"), actions });
}

/** M11-10: `build` の第2引数 `onClose` に後始末を登録できる（window に張ったリスナー等）。
 *  **どの閉じ方でも必ず呼ばれる**（ボタン・背景タップ・Escape）。既存の呼び出しは第2引数を
 *  使わないだけなので影響しない — window リスナーを張る画面が「閉じても外れない」事故を防ぐため */
function modal(
  build: (close: (v: any) => void, onClose: (fn: () => void) => void) => HTMLElement
): Promise<any> {
  // V198 (A-104 E-2): ボタン付きのトーストはダイアログより上（#toast-host は z-index 200）にいるので、
  // ダイアログを開くときに閉じる（ダイアログの下の方を押したつもりでトーストのボタンを押さない）
  closeActToasts();
  return new Promise((resolve) => {
    const root = $("#modal-root");
    const back = document.createElement("div");
    back.className = "modal-back";
    let cleanup: (() => void) | null = null;
    const close = (v: any) => {
      const fn = cleanup;
      cleanup = null;
      try {
        fn?.();
      } catch {
        /* 後始末の失敗で閉じられなくならないように */
      }
      back.remove();
      resolve(v);
    };
    const box = build(close, (fn) => {
      cleanup = fn;
    });
    box.classList.add("modal-box");
    back.appendChild(box);
    // M10-11: 背景タップで閉じる判定は **pointerdown**。mousedown だと Windows のペンで
    // パネルが即座に閉じる（ペンは長押し右クリック判定のため、マウス互換イベントを
    // ペンを離す瞬間まで遅延発行する。タップ→pointerdown でパネルが開く→離した瞬間に
    // 遅延 mousedown が背景へ届いて閉じてしまう）。pointer イベントは遅延しない。
    back.addEventListener("pointerdown", (e) => {
      if (e.target === back) close(null);
    });
    root.appendChild(back);
  });
}

// ---------------- M7-1 R-A: グローバル例外ハンドラ＋ローカルログ ----------------

/** エラーをローカルログへ（app_config_dir/logs/memoanima.log・送信機能なし）。失敗は握りつぶす */
function logError(kind: string, detail: string) {
  const line = `[${new Date().toISOString()}] [${kind}] ${detail}`;
  invoke("append_log", { text: line }).catch(() => {});
}

/** V172: エラー**ではない**出来事を同じログへ 1 行（行の形は logError と同じ・意味で使い分ける）。
 *  「β の Mac 版で latest.json に自分の platform が無い」のような**仕様どおりの空振り**に使う。
 *  `scripts/v172_smoke.ts` の検査5 が「その分岐に logError が無い」ことを見張っている */
function log(kind: string, detail: string) {
  const line = `[${new Date().toISOString()}] [${kind}] ${detail}`;
  invoke("append_log", { text: line }).catch(() => {});
}

let errorDialogOpen = false;

/** 未捕捉エラーのダイアログ（白画面のまま死なない・詳細コピー可） */
function showErrorDialog(detail: string) {
  if (errorDialogOpen) return; // 連鎖エラーで多重表示しない
  if (!document.getElementById("modal-root")) return; // DOM構築前はログのみ
  errorDialogOpen = true;
  void modal((close) => {
    const box = document.createElement("div");
    // M12-1a: 既存の HTML テンプレートはそのままに、日本語だけ ${t(...)} に置き換える
    // （textContent へ移すと DOM 構造が変わり「見た目が1ドットも変わらない」の検証が難しくなるため）
    box.innerHTML = `
      <p class="modal-msg"><b>${tHtml("err.unexpected.label")}</b><br>
      ${t("err.unexpected.msg")}</p>
      <pre class="err-detail"></pre>
      <div class="modal-actions">
        <button class="btn" id="err-copy">${iconLabelHtml("clipboard", t("err.copyDetail.btn"))}</button>
        <span style="flex:1"></span>
        <button class="btn primary" id="err-close">${t("common.close.btn")}</button>
      </div>`;
    (box.querySelector(".err-detail") as HTMLElement).textContent = detail;
    (box.querySelector("#err-copy") as HTMLElement).addEventListener("click", () => {
      navigator.clipboard?.writeText(detail).then(
        () => toast(t("common.copied.toast")),
        () => toast(t("common.copyFailed.toast"))
      );
    });
    (box.querySelector("#err-close") as HTMLElement).addEventListener("click", () => {
      errorDialogOpen = false;
      close(null);
    });
    return box;
  }).then(() => {
    errorDialogOpen = false;
  });
}

window.addEventListener("error", (e) => {
  const detail = `${e.message}\n  at ${e.filename}:${e.lineno}:${e.colno}\n${(e.error as Error | undefined)?.stack ?? ""}`;
  logError("error", detail);
  showErrorDialog(detail);
});
window.addEventListener("unhandledrejection", (e) => {
  const r = e.reason as unknown;
  const detail =
    r instanceof Error ? `${r.message}\n${r.stack ?? ""}` : String(r);
  logError("unhandledrejection", detail);
  showErrorDialog(detail);
});

/** M11-23: `labels` で ボタン文言を差し替えられる（既定は はい/いいえ＝従来の呼び出しは1文字も変わらない）。
 *  改行を含むメッセージは `white-space: pre-line` で行ごとに表示する（CSS ファイルは触らない） */
function confirmDialog(msg: string, labels?: { yes: string; no: string }): Promise<boolean> {
  return modal((close) => {
    const box = document.createElement("div");
    box.innerHTML = `<p class="modal-msg"></p>
      <div class="modal-actions">
        <button class="btn primary" data-v="1"></button>
        <button class="btn" data-v="0"></button>
      </div>`;
    (box.querySelector('[data-v="1"]') as HTMLElement).textContent = labels?.yes ?? t("common.yes.btn");
    (box.querySelector('[data-v="0"]') as HTMLElement).textContent = labels?.no ?? t("common.no.btn");
    const msgEl = box.querySelector(".modal-msg") as HTMLElement;
    if (msg.includes("\n")) msgEl.style.whiteSpace = "pre-line";
    msgEl.innerHTML = iconizeText(msg); // V171: 文中の {icon:xxx} を線画に（それ以外は escape＝XSS の網）
    box.querySelectorAll("button").forEach((b) =>
      b.addEventListener("click", () => close(b.dataset.v === "1"))
    );
    return box;
  }).then((v) => !!v);
}

/** V157 (D-2): 選択肢を並べて1つ選ばせる（`confirmDialog` の「はい/いいえ」では足りない場面用）。
 *
 *  レイヤーカラーの適用先（全コマ／選択中のコマだけ）のように、**押す前にどちらに効くか**を
 *  読ませたいときに使う。戻り値は選ばれた添字（`null` = やめる）。
 *  ボタンの並びは渡された順（先頭が primary）。 */
function chooseDialog(msg: string, options: string[]): Promise<number | null> {
  return modal((close) => {
    const box = document.createElement("div");
    box.innerHTML = `<p class="modal-msg"></p><div class="modal-actions modal-choose"></div>`;
    const msgEl = box.querySelector(".modal-msg") as HTMLElement;
    if (msg.includes("\n")) msgEl.style.whiteSpace = "pre-line";
    msgEl.innerHTML = iconizeText(msg); // V171: 文中の {icon:xxx} を線画に（それ以外は escape＝XSS の網）
    const acts = box.querySelector(".modal-actions") as HTMLElement;
    options.forEach((label, i) => {
      const b = document.createElement("button");
      b.className = "btn" + (i === 0 ? " primary" : "");
      b.textContent = label;
      b.addEventListener("click", () => close(i));
      acts.appendChild(b);
    });
    const cancel = document.createElement("button");
    cancel.className = "btn";
    cancel.textContent = t("common.cancel.btn");
    cancel.addEventListener("click", () => close(null));
    acts.appendChild(cancel);
    return box;
  }).then((v) => (typeof v === "number" ? v : null));
}

/** V154 (W-3): 読んで閉じるだけの知らせ（ボタン1つ）。confirmDialog と同じ骨格だが
 *  **選ばせない**＝「はい/いいえ」を出すと、押した結果で何かが変わると誤解させる
 *  （16bit 昇格はもう済んでいて、取り消せない）。 */
function noticeDialog(msg: string): Promise<void> {
  return modal((close) => {
    const box = document.createElement("div");
    box.innerHTML = `<p class="modal-msg"></p>
      <div class="modal-actions">
        <button class="btn primary" data-v="1"></button>
      </div>`;
    (box.querySelector('[data-v="1"]') as HTMLElement).textContent = t("common.close.btn");
    const msgEl = box.querySelector(".modal-msg") as HTMLElement;
    if (msg.includes("\n")) msgEl.style.whiteSpace = "pre-line";
    msgEl.innerHTML = iconizeText(msg); // V171: 文中の {icon:xxx} を線画に（それ以外は escape＝XSS の網）
    box.querySelector("button")?.addEventListener("click", () => close(true));
    return box;
  }).then(() => undefined);
}

/** V154b (W-8): 「◯◯中です」を画面中央に出す。**戻り値を呼ぶと畳む**。
 *
 *  取り込みの進捗（`openImportProgressModal`）と同じ骨格を使う——新しい仕組みは作らない。
 *  違うのは3点だけ:
 *   - **数字を出さない**（％も回数も）。動かない数字は、かえって固まって見える（要件 W-8）
 *   - **中断ボタンを置かない**（保存を途中でやめさせない。やめられるほうが危ない）
 *   - バーは**行ったり来たりするだけ**（進み具合ではなく「動いている」ことを見せる）
 *
 *  `.modal-back` ができるので、この間はエディタのショートカットも止まる
 *  （`editor.dialogOpen()` が見る）。 */
/** V155 (L-2): W-8 の中央表示の**文言だけ**を差し替える。
 *  箱・帯・経過秒の仕組みには手を入れない（要件「新しい仕組みは作らない」）。
 *  読み込みは「あと何コマか」が分からないので、％ではなく**読めた数**を出す
 *  ——動く数字であれば「固まっていない」ことは伝わる。 */
function setBusyMsg(text: string): void {
  const el = document.querySelector(".busy-box .busy-msg");
  if (el) el.textContent = text;
}

function busyOverlay(msg: string): () => void {
  let closeFn: ((v: unknown) => void) | null = null;
  let closed = false;
  void modal((close, onClose) => {
    closeFn = close;
    if (closed) {
      // 出す前に終わっていた（一瞬で終わる保存）。作らずに畳む
      setTimeout(() => close(null), 0);
    }
    const box = document.createElement("div");
    box.className = "busy-box";
    box.innerHTML = `<p class="modal-msg"><b class="busy-msg"></b></p>
      <div class="bar indet"><i></i></div>
      <p class="hintline busy-hint"></p>`;
    (box.querySelector(".busy-msg") as HTMLElement).textContent = msg;
    const hint = box.querySelector(".busy-hint") as HTMLElement;
    hint.textContent = t("ed.busy.hint");
    // 独立レビュー（優先度 中）: 900コマ級で数十秒待たされると、「少しお待ちください」だけでは
    // **重いのか壊れたのか**が分からない。10秒を超えたら**経過を秒で出す**。
    // 「％が動かないと固まって見える」（要件 W-8）の逆で、**経過は必ず動く**ので生きている証拠になる。
    // 動きを減らす設定（prefers-reduced-motion）で帯が静止する人にも、これが効く
    const started = Date.now();
    const tick = window.setInterval(() => {
      const sec = Math.round((Date.now() - started) / 1000);
      if (sec >= 10) hint.textContent = t("ed.busy.long.hint", { sec });
    }, 1000);
    onClose(() => clearInterval(tick));
    // 背面クリックで閉じない（取り込みの進捗と同じ作法）
    setTimeout(() => {
      const back = box.parentElement;
      back?.addEventListener(
        "pointerdown",
        (e) => {
          if (e.target === back) e.stopImmediatePropagation();
        },
        { capture: true }
      );
    }, 0);
    return box;
  });
  return () => {
    closed = true;
    closeFn?.(null);
  };
}

/** V151 (E-8): 「☐ 次回から表示しない」チェックつき確認（confirmDialog と同じ骨格＋1行）。
 *  戻り値 skip はチェック状態そのもの。**覚えるかどうかの判断は呼び出し側**（editor の
 *  confirmWithSkip が「はい のときだけ」覚える＝いいえ＋チェックで消える事故を防ぐ）。
 *  背面クリックで閉じたときは ok:false（confirm と同じく「いいえ」扱い。skip はチェック状態のまま
 *  返るが、ok:false なので呼び出し側は覚えない＝実害なし・V151 レビューで文言を実装に合わせた） */
function confirmSkippableDialog(msg: string): Promise<{ ok: boolean; skip: boolean }> {
  let skip = false;
  return modal((close) => {
    const box = document.createElement("div");
    box.innerHTML = `<p class="modal-msg"></p>
      <label class="confirm-skip"><input type="checkbox" id="cs-skip"> <span></span></label>
      <div class="modal-actions">
        <button class="btn primary" data-v="1"></button>
        <button class="btn" data-v="0"></button>
      </div>`;
    (box.querySelector('[data-v="1"]') as HTMLElement).textContent = t("common.yes.btn");
    (box.querySelector('[data-v="0"]') as HTMLElement).textContent = t("common.no.btn");
    (box.querySelector(".confirm-skip span") as HTMLElement).textContent = t("common.dontShowAgain.label");
    const msgEl = box.querySelector(".modal-msg") as HTMLElement;
    if (msg.includes("\n")) msgEl.style.whiteSpace = "pre-line";
    msgEl.innerHTML = iconizeText(msg); // V171: 文中の {icon:xxx} を線画に（それ以外は escape＝XSS の網）
    (box.querySelector("#cs-skip") as HTMLInputElement).addEventListener("change", (e) => {
      skip = (e.target as HTMLInputElement).checked;
    });
    box.querySelectorAll(".modal-actions button").forEach((b) =>
      b.addEventListener("click", () => close((b as HTMLElement).dataset.v === "1"))
    );
    return box;
  }).then((v) => ({ ok: !!v, skip }));
}

function promptDialog(msg: string, def: string): Promise<string | null> {
  return modal((close) => {
    const box = document.createElement("div");
    box.innerHTML = `<p class="modal-msg"></p>
      <input class="modal-input" type="text" />
      <div class="modal-actions">
        <button class="btn primary" data-v="ok">OK</button>
        <button class="btn" data-v="cancel">${t("common.cancel.btn")}</button>
      </div>`;
    (box.querySelector(".modal-msg") as HTMLElement).textContent = msg;
    const input = box.querySelector(".modal-input") as HTMLInputElement;
    input.value = def;
    setTimeout(() => {
      input.focus();
      input.select();
    }, 30);
    const ok = () => close(input.value.trim() || null);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") ok();
      if (e.key === "Escape") close(null);
    });
    (box.querySelector('[data-v="ok"]') as HTMLElement).addEventListener("click", ok);
    (box.querySelector('[data-v="cancel"]') as HTMLElement).addEventListener(
      "click",
      () => close(null)
    );
    return box;
  });
}

// ---------------- M6-1: エクスポート ----------------

/** Blob をユーザー選択パスへチャンク分割で書き出す（大容量対応） */
async function saveBlobToPath(path: string, blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const CHUNK = 4 * 1024 * 1024;
  if (bytes.length === 0) {
    await invoke("export_write", { path, data: [], first: true });
    return;
  }
  for (let off = 0; off < bytes.length; off += CHUNK) {
    await invoke("export_write", {
      path,
      data: Array.from(bytes.subarray(off, off + CHUNK)),
      first: off === 0,
    });
  }
}

/** M10-7: 音声だけ抜き出す対象（動画＋AAC）。mp3/wav/ogg は従来経路のまま */
const EXTRACT_EXTS = ["m4a", "mp4", "mov", "webm", "mkv"];
/** M10-7: 抽出にかける入力の上限。**読み込む前に** Rust 側の metadata で判定する
 *  （読んでから捨てる形だと 1.1GB のファイルでアプリごと落ちた。572MB は成功） */
const EXTRACT_MAX_MB = 512;

/** V172 (G-1): 音声（mp3/wav/ogg）の上限。**読む前**の門番（`read_file_raw` の maxBytes）。
 *  従来 `sizeGuard` が読んだ後に見ていた 64MB と同じ境界（`len/1024/1024 > 64`）。 */
const AUDIO_IMPORT_MAX_BYTES = 64 * 1024 * 1024;

/** M6-2: 音声ファイル（mp3/wav/ogg）を選ぶ。**ダイアログだけ**——読むのは `readAudioFile`。
 *  M10-7: 動画（mp4/mov/webm/mkv）と m4a も選べる（読む側が同梱 ffmpeg で音声だけを MP3 192kbps に抽出する）。
 *
 *  ★V172（件 1）で「選ぶ」と「読む」を分けた理由: 以前は 1 つの関数で読み終わってから返し、呼び出し元は
 *   **返ってから** `beginBusy` していた＝読んでいる間は「読み込み中」の**外**。Mac（JavaScriptCore）は
 *   JSON 配列の受け取りが遅く、数 MB でも「固まった」に見えた。いまは呼び出し元がダイアログを閉じた直後から
 *   入口を閉じ、`readAudioFile` → デコードを 1 本の「読み込み中」（`runWithBusy("audio.load")`）で覆う。 */
async function pickAudioFile(): Promise<AudioPick | null> {
  const sel = await open({
    multiple: false,
    title: t("ed.audio.pick.title"),
    filters: [
      { name: t("ed.audio.pick.audioFilter.label"), extensions: ["mp3", "wav", "ogg", "m4a"] },
      { name: t("ed.audio.pick.videoFilter.label"), extensions: ["mp4", "mov", "webm", "mkv"] },
    ],
  });
  if (!sel || typeof sel !== "string") return null;
  const name = sel.split(/[\\/]/).pop() ?? "audio";
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  return { path: sel, name, ext };
}

/** V172: 選んだ音声を読む（**生バイト**・読む前の門番）。
 *  呼び出し元（editor.ts の BGM 読み込み／SE 追加）は `runWithBusy("audio.load")` の中から呼ぶが、
 *  ここ自身も読みを `runWithBusy("audio.read")` で包む＝単独で呼んでも「読み込み中」が出る（入れ子でも箱は 1 枚）。
 *  遅延は既定の 450ms（`BUSY_DELAY_MS`・短い読み込みではチラつかせない）。
 *
 *  A-60 の音声ぶん: `read_file_bytes`（`number[]` の JSON 配列）をやめた。理由は V169 と同じ
 *  （128MiB 超でレンダラが致命停止する・catch もログも効かない）＋ Mac では JSON 配列の受け取りが遅い。
 *  **16MB の確認は読んだ後のまま**（文言・条件は不変）。箱の裏で聞かないよう `withBusyHidden` で聞く。 */
async function readAudioFile(
  pick: AudioPick
): Promise<{ bytes: Uint8Array; mime: string; name: string } | null> {
  const { path: sel, name, ext } = pick;

  /** 埋め込みサイズのガード（.animemo 肥大・デコード/転送のメモリ対策）。
   *  抽出経路も同じガードを通す（192kbps なら 64MB ≒ 46分で実質かからないが経路は統一）。
   *  V172: mp3/wav/ogg の 64MB は読む前の門番（`AUDIO_IMPORT_MAX_BYTES`）に吸収されたので、
   *  ここの `> 64` に当たるのは抽出経路だけ。しきい値・文言・戻り値は従来と同一 */
  const sizeGuard = async (len: number): Promise<boolean> => {
    const mb = len / 1024 / 1024;
    if (mb > 64) {
      toast(t("ed.audio.tooLarge.toast", { mb: mb.toFixed(0) }));
      return false;
    }
    if (mb > 16) {
      // M12-1a: 元は2つのリテラルを + で連結していた。辞書では1キーにまとめる（訳文を分断しないため）
      // V172: 「読み込み中」の箱の裏で聞かない（聞いている間だけ箱を消し、答えたら戻す）
      return await withBusyHidden(() =>
        confirmDialog(t("ed.audio.largeWarn.msg", { mb: mb.toFixed(0) }))
      );
    }
    return true;
  };
  const toBytes = (raw: ArrayBuffer | Uint8Array | number[]): Uint8Array =>
    raw instanceof Uint8Array
      ? raw
      : raw instanceof ArrayBuffer
        ? new Uint8Array(raw)
        : new Uint8Array(raw as number[]);

  // ---- M10-7: 動画 / m4a → 音声だけ抽出 ----
  if (EXTRACT_EXTS.includes(ext)) {
    let src: Uint8Array;
    try {
      // 生バイナリで受ける（Vec<u8> の JSON 配列では数百MBの動画は扱えない）。
      // サイズ判定は Rust 側で**読み込む前に**行う（読んでから捨てると 1GB 級で落ちる）
      src = await runWithBusy("audio.read", t("ed.busy.audio.label"), async () =>
        toBytes(
          await invoke<ArrayBuffer | Uint8Array | number[]>("read_file_raw", {
            path: sel,
            maxBytes: EXTRACT_MAX_MB * 1024 * 1024,
          })
        )
      );
    } catch (e) {
      const m = /TOO_LARGE:(\d+)/.exec(String(e));
      if (m) {
        const mb = Number(m[1]) / 1024 / 1024;
        toast(
          t("ed.audio.videoTooLarge.toast", { mb: mb.toFixed(0), max: EXTRACT_MAX_MB })
        );
        return null;
      }
      logError("audio", t("err.log.videoRead.msg", { err: e }));
      toast(t("ed.audio.readFailed.toast", { err: errText(e) }));
      return null;
    }
    toast(t("ed.audio.extracting.toast"));
    let mp3: Uint8Array | null = null;
    try {
      // V172: 抽出（数十秒かかることがある）も同じ箱の中
      mp3 = await runWithBusy("audio.read", t("ed.busy.audio.label"), async () => {
        const { extractAudioToMp3 } = await import("./editor/exporter");
        return await extractAudioToMp3(src, ext);
      });
    } catch (e) {
      // 例外は上へ投げない（呼び出し元は null=キャンセルとして扱う）
      logError("audio", t("err.log.audioExtract.msg", { err: e }));
      mp3 = null;
    }
    if (!mp3) {
      toast(t("ed.audio.extractFailed.toast"));
      return null;
    }
    if (!(await sizeGuard(mp3.byteLength))) return null;
    return {
      bytes: mp3,
      mime: "audio/mpeg",
      name: name.replace(/\.[^.]+$/, "") + ".mp3",
    };
  }

  // ---- 既存経路（mp3 / wav / ogg）----
  // 判定の順序は従来どおり（mimeFromExt → 読む → 16MB の確認）。64MB だけ読む前の門番へ
  const mime = mimeFromExt(sel);
  if (!mime) {
    toast(t("ed.audio.unsupported.toast"));
    return null;
  }
  let bytes: Uint8Array;
  try {
    bytes = await runWithBusy("audio.read", t("ed.busy.audio.label"), async () =>
      toBytes(
        await invoke<ArrayBuffer | Uint8Array | number[]>("read_file_raw", {
          path: sel,
          maxBytes: AUDIO_IMPORT_MAX_BYTES,
        })
      )
    );
  } catch (e) {
    const m = /TOO_LARGE:(\d+)/.exec(String(e));
    if (m) {
      // 従来 sizeGuard が読んだ後に出していた文と同じ（{mb} は実サイズ）
      const mb = Number(m[1]) / 1024 / 1024;
      toast(t("ed.audio.tooLarge.toast", { mb: mb.toFixed(0) }));
      return null;
    }
    // 以前（read_file_bytes）は例外が呼び出し元へ抜けて未捕捉の網に落ちていた。同じ文で断る（err に作品名は入らない）
    logError("audio", `audio read failed: ${errText(e)}`);
    toast(t("ed.audio.readFailed.toast", { err: errText(e) }));
    return null;
  }
  if (!(await sizeGuard(bytes.byteLength))) return null;
  return { bytes, mime, name };
}

/** エクスポートダイアログ（形式・倍率・範囲 → 進捗＋キャンセル → 保存）。
 *  M5-1: audioSrc=ExportAudioSource（範囲・モード確定後に最終ミックスをレンダして受け取る）。
 *  M6-4 P-6: MP4＋音声ありのとき「書き出す長さ」を選択（onSyncModeChange で呼び出し元へ書き戻し） */
function openExportDialog(
  source: FrameSource,
  baseName: string,
  defaultRange?: { a: number; b: number } | null,
  audioSrc?: ExportAudioSource | null,
  onSyncModeChange?: (m: "audioToAnim" | "animToAudio") => void
) {
  let running = false;
  return modal((close) => {
    const box = document.createElement("div");
    const fmtButtons = (Object.keys(FORMAT_INFO) as ExportFormat[])
      .map(
        (f) =>
          `<button type="button" class="lv${f === "mp4" ? " on" : ""}" data-f="${f}">${t(FORMAT_INFO[f].labelKey)}</button>`
      )
      .join("");
    // M11-22: 倍率は [×1 ×2 ×4 ×8]（×3 廃止・×8 解禁）。既定は前回選んだ値（settings.exportScale）・
    // 無ければ ×4。×4 に「おすすめ」バッジ。選択中の寸法＋用途は #ex-scale-note に常時表示
    const scale0: ExportScale = sanitizeExportScale(settings.exportScale);
    const scaleButtons = EXPORT_SCALES.map(
      (n) =>
        `<button type="button" class="lv${n === scale0 ? " on" : ""}" data-n="${n}">×${n}${
          n === 4 ? `<span class="rec">${t("export.scale.recommended.label")}</span>` : ""
        }</button>`
    ).join("");
    // M12-1a: HTML の骨格はそのまま・日本語だけ ${t(...)} へ（DOM を変えない）
    box.innerHTML = `
      <p class="modal-msg"><b>${iconHtml("export")} ${t("export.dialog.title")}</b>　${t("export.dialog.summary.hint", { count: source.count, fps: source.fps })}</p>
      <div class="modal-field"><span>${t("export.format.label")}</span><div class="oni" id="ex-fmt" style="flex:1;flex-wrap:wrap">${fmtButtons}</div></div>
      <p class="modal-path" id="ex-note"></p>
      <div class="modal-field"><span>${t("export.scale.label")}</span><div class="oni" id="ex-scale" style="flex:1">${scaleButtons}</div></div>
      <p class="modal-path" id="ex-scale-note"></p>
      <div class="modal-field"><span>${t("export.background.label")}</span>
        <div class="sw2" id="ex-whitebg"></div>
        <span style="font-weight:700;font-size:12px">${t("export.whiteBg.label")}</span>
      </div>
      <p class="modal-path" id="ex-whitebg-hint">${t("export.whiteBg.hint")}</p>
      <div class="modal-field"><span>${t("export.range.label")}</span>
        <label style="font-weight:700;font-size:12px"><input type="radio" name="ex-range" value="all" checked> ${t("export.range.all.label")}</label>
        <label style="font-weight:700;font-size:12px"><input type="radio" name="ex-range" value="part"> ${t("export.range.part.label")}</label>
        <input id="ex-a" type="number" min="1" max="${source.count}" value="${(defaultRange?.a ?? 0) + 1}" style="width:70px" disabled>
        ${t("export.range.separator.label")}
        <input id="ex-b" type="number" min="1" max="${source.count}" value="${(defaultRange?.b ?? source.count - 1) + 1}" style="width:70px" disabled>
      </div>
      <div id="ex-len-wrap" hidden>
        <div class="modal-field"><span>${t("export.syncMode.label")}</span>
          <div class="oni" style="flex:1;flex-wrap:wrap">
            <button type="button" class="lv" data-l="audioToAnim">${t("export.syncMode.audioToAnim.btn")}</button>
            <button type="button" class="lv" data-l="animToAudio">${t("export.syncMode.animToAudio.btn")}</button>
          </div>
        </div>
        <p class="modal-path" id="ex-len-note"></p>
      </div>
      <div class="modal-field" id="ex-loop-wrap" hidden><span>${t("export.loopCount.label")}</span>
        <input id="ex-loop" type="number" min="1" max="10" value="1" style="width:70px">
        <span class="modal-path" style="margin:0;flex:1">${t("export.loopCount.hint")}</span>
      </div>
      <div id="ex-progress" hidden>
        <div class="bar"><i id="ex-bar" style="width:0%"></i></div>
        <p class="modal-path" id="ex-phase"></p>
      </div>
      <div class="modal-actions">
        <button class="btn primary" id="ex-go">${t("export.run.btn")}</button>
        <button class="btn" id="ex-close">${t("export.close.btn")}</button>
      </div>`;
    // M12-1b-2（R-2 案1）: 属性へ訳文を埋めると、訳に " が入ったとき属性が割れる。
    // テンプレートには入れず、組んだあとにプロパティで入れる（DOM の形も表示も同じ）
    (box.querySelector("#ex-whitebg-hint") as HTMLElement).title = t("export.whiteBg.title");
    // 実行中は背面クリックで閉じない（modal共通ハンドラより先に capture で止める）
    // M10-17: modal() の閉じ判定は M10-11 で pointerdown 化済み — 止める側もそれに追従
    setTimeout(() => {
      const back = box.parentElement;
      back?.addEventListener(
        "pointerdown",
        (e) => {
          if (running && e.target === back) e.stopImmediatePropagation();
        },
        { capture: true }
      );
    }, 0);

    let format: ExportFormat = "mp4";
    let scale: ExportScale = scale0;
    // M11-22: 選択中倍率の寸法＋用途（GIF×8 は容量注意を添える）。倍率・形式のどちらを変えても更新。
    // 注意だけを赤くしたいので、本文は textContent・注意は <span class="warn"> を足す（innerHTML は使わない）
    const scaleNoteEl = box.querySelector("#ex-scale-note") as HTMLElement;
    const updateScaleNote = () => {
      const s = scaleNote(scale);
      // M11-24: 但し書き（拡大はドット等倍・なましなし）は常時表示から title へ
      scaleNoteEl.textContent = t("export.scale.note.hint", { px: s.px, use: s.use });
      scaleNoteEl.title = s.dots;
      if (format === "gif" && scale === 8) {
        const warn = document.createElement("span");
        warn.className = "warn";
        warn.innerHTML = "　" + iconizeText(gifX8Warning()); // V171: 先頭の {icon:warn} を線画に（それ以外は escape）
        scaleNoteEl.appendChild(warn);
      }
    };
    // M10-13: 「背景を白にする」。デフォルトは形式ごと（mp4/gif=ON・apng/pngzip=OFF）。
    // 形式を切り替えたら**その形式のデフォルトへリセット**する（APNG に切り替えたのに
    // 白が乗ったままで透過が失われる事故の防止。直前の操作より予測可能性を優先）
    const WHITEBG_DEFAULT: Record<ExportFormat, boolean> = {
      mp4: true,
      gif: true,
      apng: false,
      pngzip: false,
    };
    let whiteBg = WHITEBG_DEFAULT[format];
    const whiteBgEl = box.querySelector("#ex-whitebg") as HTMLElement;
    const syncWhiteBgUI = () => whiteBgEl.classList.toggle("on", whiteBg);
    whiteBgEl.addEventListener("click", () => {
      if (running) return;
      whiteBg = !whiteBg;
      syncWhiteBgUI();
    });
    syncWhiteBgUI();
    const noteEl = box.querySelector("#ex-note") as HTMLElement;
    const hasAudio = !!audioSrc && audioSrc.has && !audioSrc.allMuted;
    // P-6: 「書き出す長さ」（旧・調整パネルの長さ合わせ）。初期値は BGM の syncMode
    let syncMode: "audioToAnim" | "animToAudio" = audioSrc?.syncMode ?? "audioToAnim";
    const lenWrap = box.querySelector("#ex-len-wrap") as HTMLElement;
    const lenNote = box.querySelector("#ex-len-note") as HTMLElement;
    // M16 (X-1): ループ回数は MP4 のときだけ（音声の有無に関わらず・映像だけのループも可）
    const loopWrap = box.querySelector("#ex-loop-wrap") as HTMLElement;
    const loopInput = box.querySelector("#ex-loop") as HTMLInputElement;
    const updateLenUI = () => {
      lenWrap.hidden = !(format === "mp4" && hasAudio);
      loopWrap.hidden = format !== "mp4";
      box.querySelectorAll("[data-l]").forEach((b) =>
        b.classList.toggle("on", (b as HTMLElement).dataset.l === syncMode)
      );
      lenNote.textContent =
        syncMode === "animToAudio"
          ? t("export.syncMode.animToAudio.hint")
          : t("export.syncMode.audioToAnim.hint");
    };
    box.querySelectorAll("[data-l]").forEach((b) =>
      b.addEventListener("click", () => {
        if (running) return;
        syncMode = (b as HTMLElement).dataset.l as "audioToAnim" | "animToAudio";
        onSyncModeChange?.(syncMode); // 次回も記憶（エディタ側で dirty）
        updateLenUI();
      })
    );
    const updateNote = () => {
      if (format === "mp4") {
        noteEl.textContent = hasAudio
          ? t("export.audio.withAudio.hint")
          : audioSrc?.has && audioSrc.allMuted
            ? t("export.audio.muted.hint")
            : t("export.audio.none.hint");
      } else {
        noteEl.textContent =
          FORMAT_INFO[format].note ?? (hasAudio ? t("export.audio.formatSilent.hint") : "");
      }
      updateLenUI();
    };
    updateNote();
    updateScaleNote();
    box.querySelectorAll("#ex-fmt .lv").forEach((b) =>
      b.addEventListener("click", () => {
        if (running) return;
        format = (b as HTMLElement).dataset.f as ExportFormat;
        box.querySelectorAll("#ex-fmt .lv").forEach((x) => x.classList.remove("on"));
        b.classList.add("on");
        whiteBg = WHITEBG_DEFAULT[format]; // M10-13: 形式のデフォルトへリセット
        syncWhiteBgUI();
        updateNote();
        updateScaleNote(); // GIF×8 の注意は形式切替でも出し入れ
      })
    );
    box.querySelectorAll("#ex-scale .lv").forEach((b) =>
      b.addEventListener("click", () => {
        if (running) return;
        scale = sanitizeExportScale(Number((b as HTMLElement).dataset.n));
        box.querySelectorAll("#ex-scale .lv").forEach((x) => x.classList.remove("on"));
        b.classList.add("on");
        updateScaleNote();
        // M11-22: 変えた瞬間に記憶（shelfSort / miniDock と同じ流儀）
        settings.exportScale = scale;
        invoke("save_settings", { settings }).catch(() => {});
      })
    );
    const aIn = box.querySelector("#ex-a") as HTMLInputElement;
    const bIn = box.querySelector("#ex-b") as HTMLInputElement;
    box.querySelectorAll('input[name="ex-range"]').forEach((r) =>
      r.addEventListener("change", () => {
        const part =
          (box.querySelector('input[name="ex-range"]:checked') as HTMLInputElement)
            .value === "part";
        aIn.disabled = !part;
        bIn.disabled = !part;
      })
    );
    if (defaultRange) {
      (box.querySelector('input[name="ex-range"][value="part"]') as HTMLInputElement).checked = true;
      aIn.disabled = false;
      bIn.disabled = false;
    }

    const cancel = { cancelled: false };
    const closeBtn = box.querySelector("#ex-close") as HTMLButtonElement;
    closeBtn.addEventListener("click", () => {
      if (running) {
        cancel.cancelled = true;
        closeBtn.disabled = true;
        closeBtn.textContent = t("export.close.aborting.btn");
      } else {
        close(null);
      }
    });

    (box.querySelector("#ex-go") as HTMLButtonElement).addEventListener("click", async () => {
      if (running) return;
      running = true;
      // V154 (W-5): ここから先はエンコードが走る＝オートセーブを止める。
      // ダイアログを開いただけでは止めない（設定を見ているだけの間は普段どおり保存する）
      editor.setExporting(true);
      const goBtn = box.querySelector("#ex-go") as HTMLButtonElement;
      goBtn.disabled = true;
      closeBtn.textContent = t("export.close.cancel.btn");
      const progress = box.querySelector("#ex-progress") as HTMLElement;
      progress.hidden = false;
      const bar = box.querySelector("#ex-bar") as HTMLElement;
      const phaseEl = box.querySelector("#ex-phase") as HTMLElement;
      try {
        const part =
          (box.querySelector('input[name="ex-range"]:checked') as HTMLInputElement)
            .value === "part";
        let src = source;
        let rangeSel: { a: number; b: number } | null = null;
        if (part) {
          const a = Math.max(1, Math.min(source.count, Number(aIn.value) || 1)) - 1;
          const b = Math.max(1, Math.min(source.count, Number(bIn.value) || source.count)) - 1;
          src = withRange(source, a, b);
          rangeSel = { a, b };
        }
        // M5-1: MP4 かつ音声ありなら最終ミックス（BGM＋SE）を1本レンダして mux へ渡す
        // （M11-23: **見積もりより前**に作る。「曲の長さで書き出す」は映像を曲の尺までループさせるので、
        //   実際にエンコードされるコマ数は exportAudio.durationSec×fps ＝ ミックスを作らないと分からない）
        let exportAudio = null;
        if (format === "mp4" && hasAudio && audioSrc) {
          phaseEl.textContent = t("export.progress.audioMix.hint");
          progress.hidden = false;
          try {
            exportAudio = await audioSrc.build(rangeSel, syncMode);
          } catch (err) {
            toast(t("err.export.audioMix.toast", { err }));
            exportAudio = null;
          }
        }
        // M11-23: 実行直前の見積もり（コマ数・倍率・形式・GIF は実使用色数）。**危険域のときだけ**確認を出す。
        // 見積もりの色数は書き出しと同じ `collectGifPalette`（>256色＝null は従来の NeuQuant 経路）
        // V168（独立レビューの指摘・中）: この走査は眠ったコマを起こして戻すので、大きい作品では数秒かかる。
        // 固まった印象にしないよう、数えている間はその旨を出す（書き出し本体では同じ段階の文言を再利用）
        if (format === "gif") {
          phaseEl.textContent = exportPhaseLabel("countColors");
          progress.hidden = false;
        }
        const gifPal = format === "gif" ? await collectGifPalette(src, whiteBg) : null; // V168 (E-1): async
        // M16 (X-1): MP4 のループ回数（1〜10）。見積もりも書き出しも同じ値を使う（過小見積り防止）
        const loops =
          format === "mp4" ? Math.max(1, Math.min(10, Math.floor(Number(loopInput.value) || 1))) : 1;
        // 「曲の長さで書き出す」= 映像を -stream_loop で曲の尺まで回すので、x264 が実際に処理するコマ数はこれ。
        // M16 (X-1): ループ時は N 周ぶん（映像 N 周・animToAudio は尺も N 倍）＝実エンコード量に一致させる
        const encodedFrames =
          (exportAudio && exportAudio.syncMode === "animToAudio"
            ? Math.max(src.count, Math.ceil(exportAudio.durationSec * src.fps))
            : src.count) * loops;
        const est = estimateExport({
          format,
          scale,
          frames: src.count,
          encodedFrames,
          gifColors: format === "gif" ? (gifPal ? gifPal.length / 3 : null) : null,
        });
        if (est.risky) {
          // 代替案は「1段下の倍率」。ただし**そこも危険域なら「確実です」とは言わない**
          // （例: 200コマ・246色を ×8 → ×4 に下げても 64 秒で危険域のまま）
          const altScale = scale > 1 ? ((scale / 2) as ExportScale) : null;
          const altEst = altScale
            ? estimateExport({
                format,
                scale: altScale,
                frames: src.count,
                encodedFrames,
                gifColors: est.gifColors,
              })
            : null;
          const alt = !altScale
            ? t("export.estimate.alt.split.msg")
            : !altEst!.risky
              ? t("export.estimate.alt.safe.msg", { scale: altScale, w: altEst!.w, h: altEst!.h })
              : t("export.estimate.alt.stillRisky.msg", { scale: altScale, w: altEst!.w, h: altEst!.h });
          // M11-24: 仕組みの説明（メモリを多く使うため／コマを全部ためてから…）は落とし、
          // 「何が起きるか」と判断に要る数字だけにする（UI_TEXT_guide 5）
          const lines = [
            t("export.estimate.confirm.head.msg"),
            t("export.estimate.spec.msg", { w: est.w, h: est.h, scale, frames: est.frames, format: t(FORMAT_INFO[format].labelKey) }),
            est.encodedFrames > est.frames
              ? t("export.estimate.loopedFrames.msg", { frames: est.encodedFrames })
              : "",
            est.memBytes > 0 ? t("export.estimate.memory.msg", { size: formatBytes(est.memBytes) }) : "",
            t("export.estimate.time.msg", { time: formatDuration(est.seconds) }),
            est.reasons.includes("memory")
              ? t("export.estimate.riskMemory.msg")
              : t("export.estimate.riskTime.msg"),
            alt,
            t("export.estimate.confirm.msg"),
          ].filter((s) => s);
          const go = await confirmDialog(lines.join("\n"), { yes: t("export.estimate.confirm.yes.btn"), no: t("export.estimate.confirm.no.btn") });
          if (!go) {
            // 「やめる」= 何も起きない。押す前の状態へ戻すだけ（書き出しは始めない）
            running = false;
            editor.setExporting(false); // V154 (W-5)
            goBtn.disabled = false;
            closeBtn.disabled = false;
            closeBtn.textContent = t("export.close.btn");
            progress.hidden = true;
            phaseEl.textContent = "";
            bar.style.width = "0%";
            return;
          }
        }
        // M11-23: 残り時間の目安（実測の外挿・事前見積もりを下限に使う）
        const eta = createEtaEstimator(est.seconds);
        const blob = await runExport(src, {
          format,
          scale,
          cancel,
          audio: exportAudio,
          whiteBg,
          // M16 (X-1): MP4 のみ・1〜10。既定1（=従来と同一入力）。見積もりと同じ loops を使う
          loopCount: loops,
          // V168（独立レビューの指摘・中）: GIF は見積りで数えたパレットをそのまま渡す（全コマの再走査を省く）
          gifPalette: format === "gif" ? gifPal : undefined,
          onProgress: (done, total, phase) => {
            bar.style.width = `${Math.round((done / Math.max(1, total)) * 100)}%`;
            // M11-23: 残り時間は「出せるようになってから」だけ添える（短い書き出しでは最後まで出ない）
            const rest = eta.update(done, total, phase, performance.now());
            phaseEl.textContent =
              `${exportPhaseLabel(phase)}… ${Math.min(done, total).toFixed(0)} / ${total}` +
              (rest ? t("export.progress.eta.hint", { rest }) : "");
          },
        });
        if (!blob || cancel.cancelled) {
          toast(t("export.cancelled.toast"));
          close(null);
          return;
        }
        const info = FORMAT_INFO[format];
        const path = await save({
          title: t("export.save.dialog.title"),
          defaultPath: `${baseName}.${info.ext}`,
          filters: [{ name: t(info.labelKey), extensions: [info.ext] }],
        });
        if (!path || typeof path !== "string") {
          toast(t("export.noSavePath.toast"));
          close(null);
          return;
        }
        phaseEl.textContent = t("export.progress.writeFile.hint");
        await saveBlobToPath(path, blob);
        exportDoneToast(t("export.done.toast", { path }), path); // V198 (E-2): 案内の 1 行はこの中だけ・★V230 (A-150): 開くのは書き出したファイル
        close(true);
      } catch (e) {
        toast(t("err.export.failed.toast", { err: errText(e) }));
        running = false;
        editor.setExporting(false); // V154 (W-5)
        goBtn.disabled = false;
        closeBtn.disabled = false;
        closeBtn.textContent = t("export.close.btn");
        progress.hidden = true;
      }
    });
    return box;
  })
    // V154 (W-5): どの閉じ方（完了・中止・背景クリック・失敗）でも必ず解除する。
    // ここを漏らすとオートセーブが二度と走らない＝**この回で直している事故より重い**
    .finally(() => editor.setExporting(false));
}

/** M11-11: いま見ているコマ1枚を画像で保存する。
 *  **アニメの書き出し（openExportDialog）とは別のダイアログ**にしている。あちらは
 *  範囲・音声・長さ合わせ・進捗という「動画/連番のための UI」で構成されていて、
 *  1枚書き出しには要らないものばかり。同じ箱に入れると半分を隠すことになり分かりにくい。 */
function openImageExportDialog(p: Project, frameIndex: number, baseName: string) {
  return modal((close) => {
    const box = document.createElement("div");
    // M11-22: 既定は前回選んだ値（settings.imageSaveScale・アニメ書き出しとは別に記憶）・無ければ ×4。×4 に「おすすめ」
    const scale0: ExportScale = sanitizeExportScale(settings.imageSaveScale);
    const scaleButtons = EXPORT_SCALES.map(
      (n) =>
        `<button type="button" class="lv${n === scale0 ? " on" : ""}" data-n="${n}">×${n}${
          n === 4 ? `<span class="rec">${t("export.scale.recommended.label")}</span>` : ""
        }</button>`
    ).join("");
    box.innerHTML = `
      <p class="modal-msg"><b>${iconHtml("image")} ${t("export.image.dialog.title")}</b>　${t("export.image.dialog.msg", { n: frameIndex + 1 })}</p>
      <div class="modal-field"><span>${t("export.image.format.label")}</span>
        <div class="oni" id="ie-fmt" style="flex:1">
          <button type="button" class="lv on" data-f="png">PNG</button>
          <button type="button" class="lv" data-f="jpeg">JPEG</button>
        </div>
      </div>
      <div class="modal-field"><span>${t("export.image.scale.label")}</span><div class="oni" id="ie-scale" style="flex:1">${scaleButtons}</div></div>
      <div class="modal-field" id="ie-tr-row"><span>${t("export.image.background.label")}</span>
        <div class="sw2" id="ie-transparent"></div>
        <span style="font-weight:700;font-size:12px">${t("export.image.transparent.label")}</span>
      </div>
      <p class="modal-path" id="ie-note"></p>
      <div class="modal-actions">
        <button class="btn primary" id="ie-go">${t("export.image.save.btn")}</button>
        <button class="btn" id="ie-close">${t("export.image.close.btn")}</button>
      </div>`;
    let format: "png" | "jpeg" = "png";
    let scale: ExportScale = scale0;
    let transparent = false;
    const noteEl = box.querySelector("#ie-note") as HTMLElement;
    const trRow = box.querySelector("#ie-tr-row") as HTMLElement;
    const trEl = box.querySelector("#ie-transparent") as HTMLElement;
    const goBtn = box.querySelector("#ie-go") as HTMLButtonElement;
    const sync = () => {
      box
        .querySelectorAll("#ie-fmt .lv")
        .forEach((b) => b.classList.toggle("on", (b as HTMLElement).dataset.f === format));
      box
        .querySelectorAll("#ie-scale .lv")
        .forEach((b) => b.classList.toggle("on", Number((b as HTMLElement).dataset.n) === scale));
      trEl.classList.toggle("on", transparent && format === "png");
      trRow.hidden = format !== "png"; // JPEG は透過を持てないので行ごと隠す
      // M11-22: 寸法＋用途の一言（アニメ書き出しと同じ scaleNote）。
      // M11-24: 但し書きは title へ。透過の説明も一言に詰める
      const sn = scaleNote(scale);
      noteEl.title = sn.dots;
      noteEl.textContent =
        t("export.image.size.hint", { px: sn.px, use: sn.use }) +
        (format === "png"
          ? transparent
            ? t("export.image.transparentOn.hint")
            : t("export.image.transparentOff.hint")
          : t("export.image.jpegNoAlpha.hint"));
    };
    box.querySelectorAll("#ie-fmt .lv").forEach((b) =>
      b.addEventListener("click", () => {
        format = (b as HTMLElement).dataset.f as "png" | "jpeg";
        sync();
      })
    );
    box.querySelectorAll("#ie-scale .lv").forEach((b) =>
      b.addEventListener("click", () => {
        scale = sanitizeExportScale(Number((b as HTMLElement).dataset.n));
        sync();
        // M11-22: 変えた瞬間に記憶（アニメ書き出しとは別キー）
        settings.imageSaveScale = scale;
        invoke("save_settings", { settings }).catch(() => {});
      })
    );
    trEl.addEventListener("click", () => {
      transparent = !transparent;
      sync();
    });
    (box.querySelector("#ie-close") as HTMLElement).addEventListener("click", () => close(null));
    goBtn.addEventListener("click", async () => {
      goBtn.disabled = true;
      try {
        const ext = format === "png" ? "png" : "jpg";
        // 既定のファイル名は「作品名_p03」＝あとから見てどのコマか分かる形
        const defName = `${baseName}_p${String(frameIndex + 1).padStart(3, "0")}.${ext}`;
        const path = await save({
          title: t("export.image.savePicker.title"),
          defaultPath: defName,
          filters: [{ name: format === "png" ? t("export.image.filter.png.label") : t("export.image.filter.jpeg.label"), extensions: [ext] }],
        });
        if (!path || typeof path !== "string") {
          toast(t("export.image.canceled.toast"));
          goBtn.disabled = false;
          return;
        }
        noteEl.textContent = t("export.image.rendering.hint");
        const blob = await frameToImageBlob(p, frameIndex, {
          scale,
          type: format === "png" ? "image/png" : "image/jpeg",
          transparent,
        });
        if (!blob) throw new Error(t("err.image.render.msg"));
        await saveBlobToPath(path, blob);
        exportDoneToast(t("export.image.saved.toast", { path }), path); // V198 (E-2): アニメの書き出しと同じ 1 行
        close(true);
      } catch (e) {
        toast(t("err.image.save.toast", { err: errText(e) }));
        goBtn.disabled = false;
        sync();
      }
    });
    sync();
    return box;
  });
}

// ---------------- 画面切替 ----------------

/** ★V230 (A-147): 描く画面を開いたときの「その作品のファイル」（editor.workFile）。保存すると新しい物に替わる＝戻るときに見比べて、保存したかを知る */
let workFileAtMount: WorkFileRef | null = null;

function showLibrary() {
  // ★V230 (A-147): 描く画面の間に保存したファイル（初めての保存・別名で保存・ドロップで開いた作品の保存も同じ）。保存していなければ null
  let savedPath: string | null = null;
  if (editorOpen) {
    const wf = editor.workFile;
    if (wf && wf !== workFileAtMount) savedPath = wf.path;
    editor.unmount();
    editorOpen = false;
  }
  $("#screen-editor").hidden = true;
  $("#screen-library").hidden = false;
  // ★V230 (A-147): 一覧を取り直したあと、保存した作品（無ければ大きさか更新時刻の変わった、選んでいる作品）を選び直す
  void library.refreshAfterEdit(savedPath);
}

/** M11-3: 移動先アルバムのピッカー（「📁 移動」用）。保存先ピッカーの簡易版で、
 *  ドラッグが使えない/使いにくい場面の代替導線。null=キャンセル */
async function pickAlbum(
  albums: string[],
  current: string,
  title: string
): Promise<string | null> {
  // 今いるアルバムは選んでも何も起きないので候補から外す（押しても無反応、を作らない）
  const list = albums.filter((a) => a !== current);
  if (list.length === 0) {
    toast(t("lib.moveTo.noAlbums.toast"));
    return null;
  }
  return modal((close) => {
    const box = document.createElement("div");
    box.innerHTML = `
      <p class="modal-msg"><b>${iconHtml("folder")} ${t("lib.moveTo.dialog.title")}</b><br><span id="pa-title"></span></p>
      <div class="modal-field"><span>${t("common.album.label")}</span>
        <select id="pa-album">${list.map(() => `<option></option>`).join("")}</select>
      </div>
      <div class="modal-actions">
        <button class="btn primary" id="pa-ok">${t("lib.moveTo.ok.btn")}</button>
        <button class="btn" id="pa-cancel">${t("common.cancel.btn")}</button>
      </div>`;
    (box.querySelector("#pa-title") as HTMLElement).textContent = title;
    const sel = box.querySelector("#pa-album") as HTMLSelectElement;
    // option の textContent は（保存先ピッカーと同じく）エスケープのため後から代入
    Array.from(sel.options).forEach((o, i) => {
      o.textContent = list[i];
      o.value = list[i];
    });
    sel.value = list[0];
    (box.querySelector("#pa-ok") as HTMLElement).addEventListener("click", () =>
      close(sel.value)
    );
    (box.querySelector("#pa-cancel") as HTMLElement).addEventListener("click", () => close(null));
    return box;
  });
}

/** F-4: 保存先ピッカー（既存アルバム一覧＋新規フォルダ作成＋ファイル名＋保存先パス表示）
 *
 *  M12-D: 第1引数は **「このアルバムに入れたい」or null（＝おまかせ）**。
 *  以前は `defaultAlbum === DEFAULT_ALBUM` という**文字列比較**で「呼び出し側が既定でよいと
 *  言っているのか」を判定していた。既定名が UI 言語で変わるようになると、この比較は
 *  **訳文どうしの比較**になって壊れる（保存済みのアルバム名と今の言語の既定名は一致しない）。
 *  引数を null 許容にして、**意図を型で表す**ようにした＝訳文を比較する経路がゼロになる。 */
async function pickSaveTarget(
  album: string | null,
  defaultName: string
): Promise<{ album: string; baseName: string } | null> {
  let albums: string[] = [];
  try {
    albums = await invoke<string[]>("list_albums", { libRoot: settings.libraryDir });
  } catch {
    /* Tauri外（dev）では空 */
  }
  // おまかせ（null）のときだけ「前回の保存先」を優先する。指定があればそれを尊重する
  const def =
    album === null && settings.lastAlbum && albums.includes(settings.lastAlbum)
      ? settings.lastAlbum
      : (album ?? defaultAlbumName());
  if (!albums.includes(def)) albums.unshift(def);
  // ★V216b (A-126 §2-1 の 6): 名前の既定は、そのアルバムで空いている名前（在る・控えだけなら `名前 (2)`〜。決めるのは Rust）
  let suggested = await freeProjectName(def, defaultName);
  return modal((close) => {
    const box = document.createElement("div");
    box.innerHTML = `
      <p class="modal-msg"><b>${iconHtml("save")} ${t("common.saveTarget.dialog.title")}</b></p>
      <div class="modal-field"><span>${t("common.album.label")}</span>
        <select id="ps-album">${albums
          .map((a) => `<option${a === def ? " selected" : ""}></option>`)
          .join("")}</select>
        <button class="minibtn" id="ps-newalbum" type="button">${t("common.saveTarget.newFolder.btn")}</button>
      </div>
      <div class="modal-field"><span>${t("common.saveTarget.fileName.label")}</span><input id="ps-name" type="text" /></div>
      <p class="modal-path" id="ps-path"></p>
      <div class="modal-actions">
        <button class="btn primary" id="ps-ok">${t("common.save.btn")}</button>
        <button class="btn" id="ps-cancel">${t("common.cancel.btn")}</button>
      </div>`;
    const sel = box.querySelector("#ps-album") as HTMLSelectElement;
    // option の textContent はエスケープのため後から代入
    Array.from(sel.options).forEach((o, i) => {
      o.textContent = albums[i];
      o.value = albums[i];
    });
    const nameInput = box.querySelector("#ps-name") as HTMLInputElement;
    nameInput.value = suggested;
    // ★V197 (A-103): 「以前のバージョン（v1.5系）でも開ける形式で保存する」のチェックと注記はなくした。
    //  保存はいつも PV6（editor の runBackgroundSave）。旧形式の作品を**開く**のは今までどおり
    const pathEl = box.querySelector("#ps-path") as HTMLElement;
    const updatePath = () => {
      const nm = (nameInput.value.trim() || defaultName).replace(/\.(memoanima|animemo)$/i, "");
      pathEl.textContent = t("common.saveTarget.path.hint", { dir: settings.libraryDir ?? "", album: sel.value, name: nm });
    };
    sel.addEventListener("change", updatePath);
    // V216b: アルバムを替えたら、名前を書き換えていないときだけ、そのアルバムで空いている名前に案を替える
    sel.addEventListener("change", () => {
      const album = sel.value;
      const before = suggested;
      void freeProjectName(album, defaultName).then((n) => {
        if (sel.value !== album || nameInput.value !== before) return;
        suggested = n;
        nameInput.value = n;
        updatePath();
      });
    });
    nameInput.addEventListener("input", updatePath);
    updatePath();
    (box.querySelector("#ps-newalbum") as HTMLElement).addEventListener("click", async () => {
      const name = await promptDialog(t("common.saveTarget.newFolder.msg"), newAlbumName());
      if (!name) return;
      try {
        const created = await invoke<string>("create_album", {
          libRoot: settings.libraryDir,
          name,
        });
        const o = document.createElement("option");
        o.value = created;
        o.textContent = created;
        sel.appendChild(o);
        sel.value = created;
        updatePath();
      } catch (e) {
        toast(errText(e)); // V155 (A-33)
      }
    });
    (box.querySelector("#ps-ok") as HTMLElement).addEventListener("click", () => {
      const baseName = (nameInput.value.trim() || defaultName).replace(/\.(memoanima|animemo)$/i, "");
      close({ album: sel.value, baseName });
    });
    (box.querySelector("#ps-cancel") as HTMLElement).addEventListener("click", () =>
      close(null)
    );
    return box;
  });
}

/** V216b (A-126): そのアルバムで空いている名前の案（Rust の free_project_name）。聞けなければ渡した名前のまま */
async function freeProjectName(album: string, name: string): Promise<string> {
  try {
    const r = await invoke<string | null>("free_project_name", { libRoot: settings.libraryDir ?? "", album, name });
    return typeof r === "string" && r !== "" ? r : name; // 答えが文字列でなければ渡した名前のまま（"null" を名前に出さない）
  } catch {
    return name;
  }
}

/** V216b (A-126 §2-1 の 8): その作品のファイルの大きさと更新時刻（Rust の work_file_stamp・ライブラリの中の .memoanima だけ）。
 *  分からなければ null（オートセーブの印を書かない＝戻すと「無い」＝確かめが出る安全側） */
async function readWorkFileStamp(path: string): Promise<{ size: number; mtimeUs: number } | null> {
  try {
    const r = await invoke<{ size: number; mtime_us: number } | null>("work_file_stamp", {
      libRoot: settings.libraryDir ?? "",
      path,
    });
    return r && typeof r.size === "number" && typeof r.mtime_us === "number" ? { size: r.size, mtimeUs: r.mtime_us } : null;
  } catch {
    return null;
  }
}

// ---------------- M8-1: 📷 画像を取り込む（さつえいGUI） ----------------

/** V170: 画像取り込みの上限（**読み込む前に** Rust 側の metadata で判定する）。
 *  JSON 配列（read_file_bytes）をやめた理由は V169 と同じ（128MiB 超でレンダラが致命停止する・catch もログも効かない）。
 *  512MiB（.memoanima の `IMPORT_MAX_BYTES`）より小さいのは、画像は**デコード後の RGBA がさらに大きい**ため
 *  （長辺 4096 に縮めるのは createImageBitmap の**あと**＝A-61）。数字は作者決定（REQ_image_import_guard §6）。
 *  ⚠ 断りの文（`img.tooLarge.toast`）の上限の数字はこの定数から作る——文に直書きしない（`ed.audio.tooLarge.toast` の轍を踏まない） */
const IMAGE_IMPORT_MAX_BYTES = 64 * 1024 * 1024;

/** 画像ファイル→RGBA（canvasデコード・長辺4096超は事前縮小=メモリ保護） */
async function decodeImageFile(path: string): Promise<SourceImage> {
  // V170 (G-1): 生バイト＋読む前の門番。超えていれば `TOO_LARGE:<実サイズ>` が投げられ、呼び出し元が1枚ずつ拾う
  const raw = await invoke<ArrayBuffer | Uint8Array | number[]>("read_file_raw", {
    path,
    maxBytes: IMAGE_IMPORT_MAX_BYTES,
  });
  const bytes =
    raw instanceof Uint8Array
      ? raw
      : raw instanceof ArrayBuffer
        ? new Uint8Array(raw)
        : new Uint8Array(raw as number[]);
  const blob = new Blob([bytes]);
  const bmp = await createImageBitmap(blob);
  const MAXSIDE = 4096;
  const scale = Math.min(1, MAXSIDE / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext("2d")!;
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const data = ctx.getImageData(0, 0, w, h).data;
  return { w, h, data };
}

/** V170 (G-2): 画像が1枚読めなかったときのトーストの文。**文を作る所はここ1つ**（2つの呼び出し元が同じ文を出す）。
 *  門番に当たった（`TOO_LARGE:<bytes>`＝読む前に弾かれた）なら「大きすぎる・上限・どうする・どのファイル」、
 *  それ以外（壊れた画像・無いファイル・createImageBitmap の失敗）は**従来どおり** `img.decodeFail.toast`。
 *  上限の数字は `IMAGE_IMPORT_MAX_BYTES` から作る（別の数字を手で書かない）。約 X MB は**切り上げ**
 *  （四捨五入だと 64MiB+1B が「64MB…64MB以下」になって意味が通らない）。ファイル名は**最後**（数字が省略記号に飲まれない）。 */
function imageImportErrorText(name: string, e: unknown): string {
  const tooLarge = tooLargeBytes(errText(e));
  if (tooLarge !== null)
    return t("img.tooLarge.toast", {
      mb: String(Math.ceil(tooLarge / 1024 / 1024)),
      max: String(IMAGE_IMPORT_MAX_BYTES / 1024 / 1024),
      name,
    });
  return t("img.decodeFail.toast", { name, err: errText(e) });
}

/** ライブラリ経路（新規メモとして取り込む）。
 *  M8-2b でライブラリ画面の📷ボタンを撤去したため **UIからは到達しない**（写真機能はエディタ専用）。
 *  モーダル共用部ごと残置＝ボタン1行の再追加で復活できる（指示書 M8-2b の方針）。
 *  現状の到達経路は DEV 限定フック `__animemo.imageImport` のみ（本番ビルドでは削除される）。 */
async function openImageImportFlow(paths?: string[]) {
  if (!settings.libraryDir) {
    toast(t("img.libraryDir.toast"));
    return;
  }
  let sel: string[] | string | null = paths ?? null;
  if (!sel) {
    sel = await open({
      multiple: true,
      title: t("img.pick.title"),
      filters: [{ name: t("img.pick.filter.label"), extensions: ["png", "jpg", "jpeg"] }],
    });
  }
  if (!sel) return;
  const files = Array.isArray(sel) ? sel : [sel];
  if (!files.length) return;
  const images: SourceImage[] = [];
  for (const f of files) {
    try {
      images.push(await decodeImageFile(f));
    } catch (e) {
      toast(imageImportErrorText(f.split(/[\\/]/).pop() ?? f, e)); // V170 (G-2): 文を作る所は1つ
    }
  }
  if (!images.length) return;
  const defaultTitle = stripExt(files[0].split(/[\\/]/).pop() ?? imageProjectTitle());
  await openImageImportDialog(images, defaultTitle);
}

/** V151 (M8-3): 連番一括で50枚を超えたら確認を出すしきい値（REQ_M8_3 U-4・設定化しない） */
const BATCH_IMPORT_CONFIRM_AT = 50;

/** M8-2 → V151 (M8-3): エディタ📷入口。1枚 = 調整 → 現在ページへ浮動配置（従来と完全に同じ経路）／
 *  複数枚 = 共通設定で一括変換 → 今のコマの後ろへ 1枚=1コマで挿入（`placeConvertedFrames`） */
async function openImageImportFlowForEditor(path?: string | string[]) {
  let sel: string | string[] | null = path ?? null;
  if (!sel) {
    // V151 (M8-3): 複数選択を受け付ける。1枚だけ選んだときの下流は従来と完全に同じ（最重要回帰）
    sel = await open({
      multiple: true,
      title: t("img.pickEditor.title"),
      filters: [{ name: t("img.pick.filter.label"), extensions: ["png", "jpg", "jpeg"] }],
    });
  }
  if (!sel) return;
  const files = (Array.isArray(sel) ? sel : [sel]).filter((f) => typeof f === "string" && f);
  if (!files.length) return;
  const base = (p: string) => p.split(/[\\/]/).pop() ?? p;
  // V151 (M8-3 U-1): ファイル名の自然順（img2 < img10）。連番素材が目的なのでダイアログの返却順に頼らない
  files.sort((a, b) => base(a).localeCompare(base(b), undefined, { numeric: true }));
  // V151 (M8-3 U-4): 50枚超は時間がかかる旨の確認（書き出しの見積もり確認と同じ考え方）
  if (files.length > BATCH_IMPORT_CONFIRM_AT) {
    const ok = await confirmDialog(t("img.manyConfirm.msg", { n: files.length }));
    if (!ok) return;
  }
  // V151 (M8-3 U-5): 50枚超のときだけ読み込みの進捗を出す（imp.progress.* 流用・数字は素の n/total）
  let prog: { back: HTMLElement; label: HTMLElement } | null = null;
  if (files.length > BATCH_IMPORT_CONFIRM_AT) {
    const back = document.createElement("div");
    back.className = "modal-back";
    back.innerHTML = `<div class="modal-box"><p class="modal-msg"><b>${iconHtml("import")} ${t("imp.progress.label")}</b></p><p class="modal-path" id="bi-prog"></p></div>`;
    document.body.appendChild(back);
    prog = { back, label: back.querySelector("#bi-prog") as HTMLElement };
  }
  // 読めないファイルはそのファイルだけ飛ばし、残りは取り込む（全部を巻き戻さない）
  const images: SourceImage[] = [];
  try {
    for (let i = 0; i < files.length; i++) {
      if (prog) prog.label.textContent = `${i + 1} / ${files.length}`;
      try {
        images.push(await decodeImageFile(files[i]));
      } catch (e) {
        // V170 (G-2): 文を作る所は1つ。門番に当たった1枚（TOO_LARGE）もここで拾う＝その1枚だけ飛ばして残りは続く
        toast(imageImportErrorText(base(files[i]), e));
      }
    }
  } finally {
    prog?.back.remove();
  }
  if (!images.length) return;
  const info = editor.placementInfo();
  const title = stripExt(base(files[0]) ?? IMG_DEFAULT_TITLE_EDITOR);
  if (images.length === 1) {
    // 従来と完全に同じ経路（調整モーダル → このページに配置 → 浮動 → 変形 → Enter）
    await openImageImportDialog([images[0]], title, {
      layerName: info.layerName,
      frameNo: info.frameNo,
      onPlace: (proj, transparentPaper) => editor.placeConvertedImage(proj, transparentPaper),
    });
    return;
  }
  // V151 (M8-3): 連番モード — 設定は全枚一括・確定で今のコマの後ろへ Nコマ挿入（変形は通さない）
  await openImageImportDialog(images, title, {
    layerName: info.layerName,
    frameNo: info.frameNo,
    onPlace: (proj, transparentPaper) => editor.placeConvertedImage(proj, transparentPaper),
    // V166: 漏斗を通すので非同期になった。★独立レビューの指摘（中）: `void` で投げっぱなしにすると
    //  配置中の例外が下の try/catch に捕まらない（利用者に何も出ない）。Promise を返して待たせる
    onPlaceFrames: (proj, transparentPaper) => editor.placeConvertedFrames(proj, transparentPaper),
  });
}

/** M8-2: エディタから開いたときの文脈（「このページに配置」モード） */
interface EditorImportCtx {
  layerName: string;
  frameNo: number;
  onPlace: (proj: ReturnType<typeof convertToProject>, transparentPaper: boolean) => void;
  /** V151 (M8-3): 2枚以上のとき＝連番モード。全コマを今のコマの後ろへ挿入する（変形は通さない） */
  onPlaceFrames?: (
    proj: ReturnType<typeof convertToProject>,
    transparentPaper: boolean
  ) => Promise<void> | void;
}

/** 調整モーダル（リアルタイムプレビュー＋モードタブ3つ・ライブラリ/エディタ共用）。
 *  ライブラリ: F-4ピッカー → 新規メモ保存 ／ エディタ(editorCtx): 現在ページへ浮動配置 */
function openImageImportDialog(
  images: SourceImage[],
  defaultTitle: string,
  editorCtx?: EditorImportCtx
) {
  // V179: 倍率・位置（o.zoom / o.center）は持たずに始める＝出発点。**覚えない**（settings に書かない・開くたびに出発点から）
  const o: ConvertOptions = { ...DEFAULT_CONVERT, title: defaultTitle };
  let page = 0;
  let busy = false;
  let transparentPaper = true; // M8-2: 紙色を透過（既定ON）
  return modal((close, onClose) => {
    const box = document.createElement("div");
    box.classList.add("imgimp-box");
    const inkSwatches = Object.values(UGO_COLORS);
    const paperSwatches = ["#ffffff", "#fbefd6", "#9aa4b2", "#141414"];
    const fpsChoices = [1, 2, 4, 6, 8, 12];
    const headNote = editorCtx
      ? images.length > 1
        ? // V151 (M8-3 U-2): 連番モードの枚数ヒントは新キー（「{n}枚 → {n}コマ」・UI 用語「コマ」に合わせる）
          t("img.dialog.frames.hint", { n: images.length })
        : t("img.dialog.target.hint", { layer: escapeHtml(editorCtx.layerName), frame: editorCtx.frameNo })
      : t("img.dialog.pages.hint", { n: images.length }) +
        (images.length > 1 ? t("img.dialog.pagesAnime.hint") : "");
    // M11-24: 「複数ページのアニメ背景は、ライブラリ画面の📷を…」の案内を削除した。
    // M8-2b でライブラリの📷ボタン自体を撤去しており、**存在しない導線を案内していた**
    box.innerHTML = `
      <p class="modal-msg"><b>${iconHtml("camera")} ${t("img.dialog.title")}</b>　${headNote}</p>
      <div class="imgimp">
        <div class="imgimp-left">
          <canvas id="ii-cv" width="${W}" height="${H}"></canvas>
          <p class="ii-hint">${iconHtml("hand")} <span id="ii-drag-hint"></span></p>
          <div class="imgimp-pager" id="ii-pager" ${images.length > 1 ? "" : "hidden"}>
            <button class="minibtn" id="ii-prev" type="button">${iconHtml("prev")}</button>
            <span id="ii-pageno">1 / ${images.length}</span>
            <button class="minibtn" id="ii-next" type="button">${iconHtml("next")}</button>
          </div>
        </div>
        <div class="imgimp-right">
          <div class="modal-field"><span>${t("img.mode.label")}</span><div class="oni" id="ii-mode" style="flex:1">
            <button type="button" class="lv on" data-m="color">${t("img.mode.color.btn")}</button>
            <button type="button" class="lv" data-m="tone">${t("img.mode.tone.btn")}</button>
            <button type="button" class="lv" data-m="lineart">${t("img.mode.lineart.btn")}</button>
          </div></div>
          <div id="ii-sec-color">
            <div class="modal-field"><span>${t("img.palette.label")}</span><div class="oni" id="ii-pal" style="flex:1">
              <button type="button" class="lv on" data-p="auto">${t("img.palette.auto.btn")}</button>
              <button type="button" class="lv" data-p="ugo">${t("img.palette.ugo.btn")}</button>
              <button type="button" class="lv" data-p="retro">${t("img.palette.retro.btn")}</button>
            </div></div>
            <div class="modal-field" id="ii-colors-row"><span>${t("img.colors.label")} <b id="ii-colors-v">${o.colors}</b></span><div class="ii-sl" id="ii-colors"></div></div>
            <div class="modal-field"><span>${t("img.dither.label")}</span><div class="oni" id="ii-dither" style="flex:1">
              <button type="button" class="lv on" data-d="fs">${t("img.dither.fs.btn")}</button>
              <button type="button" class="lv" data-d="ordered">${t("img.dither.ordered.btn")}</button>
              <button type="button" class="lv" data-d="none">${t("img.dither.none.btn")}</button>
            </div></div>
          </div>
          <div id="ii-sec-tone" hidden>
            <div class="modal-field"><span>${t("img.threshold.label")} <b id="ii-thr-v">${o.threshold}</b></span><div class="ii-sl" id="ii-thr"></div></div>
            <div class="modal-field"><span>${t("img.ditherAmt.label")} <b id="ii-amt-v">${o.ditherAmt}</b></span><div class="ii-sl" id="ii-amt"></div></div>
          </div>
          <div id="ii-sec-line" hidden>
            <div class="modal-field"><span>${t("img.edge.label")} <b id="ii-edge-v">${o.edge}</b></span><div class="ii-sl" id="ii-edge"></div></div>
          </div>
          <div id="ii-inkrow" hidden>
            <div class="modal-field"><span>${t("img.ink.label")}</span><div class="ii-swatches" id="ii-ink">
              ${inkSwatches.map((c) => `<button type="button" class="ii-sw${c === o.ink ? " on" : ""}" data-c="${c}" style="background:${c}"></button>`).join("")}
              <input type="color" id="ii-ink-custom" value="${o.ink}">
            </div></div>
            <div class="modal-field"><span>${t("img.invert.label")}</span><button type="button" class="lv" id="ii-invert">${iconLabelHtml("invert", t("img.invert.btn"))}</button></div>
          </div>
          <div class="modal-field"><span>${t("img.brightness.label")} <b id="ii-br-v">0</b></span><div class="ii-sl" id="ii-br"></div></div>
          <div class="modal-field"><span>${t("img.contrast.label")} <b id="ii-ct-v">0</b></span><div class="ii-sl" id="ii-ct"></div></div>
          <div class="modal-field"><span>${t("img.fit.label")}</span><div class="oni" id="ii-fit" style="flex:1">
            <button type="button" class="lv on" data-f="cover">${t("img.fit.cover.btn")}</button>
            <button type="button" class="lv" data-f="contain">${t("img.fit.contain.btn")}</button>
          </div></div>
          <div class="modal-field"><span>${t("img.zoom.label")} <b id="ii-zoom-v">×1</b></span><div class="ii-sl" id="ii-zoom"></div><button type="button" class="minibtn" id="ii-zoom-reset">${t("img.zoomReset.btn")}</button></div>
          <div class="modal-field"><span>${t("img.paper.label")}</span><div class="ii-swatches" id="ii-paper">
            ${paperSwatches.map((c) => `<button type="button" class="ii-sw${c === o.paper ? " on" : ""}" data-c="${c}" style="background:${c}"></button>`).join("")}
            <input type="color" id="ii-paper-custom" value="${o.paper}">
          </div></div>
          <div class="modal-field" ${
            // V151: fps はライブラリ×複数枚（=新規メモの速度）のときだけ意味を持つ。エディタ連番は既存コマ列に
            // 挿入するだけなので出さない（hidden の実効性は styles.css の [hidden] 一括規則が保証・v1.5.0 まで
            // .modal-field の display:flex に負けて表示され続ける実表示バグだった）
            images.length > 1 && !editorCtx ? "" : "hidden"
          }><span>${t("img.fps.label")}</span><div class="oni" id="ii-fps" style="flex:1">
            ${fpsChoices.map((f) => `<button type="button" class="lv${f === o.fps ? " on" : ""}" data-fps="${f}">${f}fps</button>`).join("")}
          </div></div>
          ${editorCtx ? `<div class="modal-field"><span>${t("img.transparent.label")}</span><button type="button" class="lv on" id="ii-transparent">${t("img.transparent.on.btn")}</button></div>` : ""}
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn primary" id="ii-ok">${
          // V151 レビュー指摘: 連番モードは「このページに配置」ではなく後ろへNコマ挿入なので、ボタンも正直に言う
          editorCtx
            ? images.length > 1
              ? t("img.placeFrames.btn")
              : t("img.place.btn")
            : t("img.import.btn")
        }</button>
        <button class="btn" id="ii-cancel">${t("common.cancel.btn")}</button>
      </div>`;

    const q = <T extends HTMLElement = HTMLElement>(s: string) =>
      box.querySelector(s) as T;
    // M12-1b-2（R-2 案1）: 属性へ訳文を埋めない。組んだあとにプロパティで入れる
    for (const sel of ["#ii-ink-custom", "#ii-paper-custom"]) {
      const el = box.querySelector(sel) as HTMLElement | null;
      if (el) el.title = t("img.customColor.title");
    }
    {
      const el = box.querySelector("#ii-transparent") as HTMLElement | null;
      if (el) el.title = t("img.transparent.title");
    }
    q("#ii-zoom-reset").title = t("img.zoomReset.title");
    const cv = q<HTMLCanvasElement>("#ii-cv");
    const cctx = cv.getContext("2d")!;

    // ---- リアルタイムプレビュー（100ms debounce） ----
    // V151 レビュー指摘: 全枚変換のプレビューは N が大きいとスライダー1目盛りごとに数秒固まる
    // （medianCut が N×76,800 画素を実体化する）。9枚以上は**表示中ページだけ**変換して応答を保つ。
    // その場合パレットは近似（確定時は従来どおり全ページ共通で量子化）——ヘッダの「{n}枚 → {n}コマ」の
    // とおり設定は全枚共通なので、プレビューの役目（設定の当たりを付ける）には足りる。
    const PREVIEW_EXACT_MAX = 8;
    // V179 (A-73): 取り込む範囲の操作（ドラッグ・倍率・ホイール・位置を戻す・2 択）。中身は imageConvert.ts の
    // DOM に触らない部品（v179_smoke が本物を動かす）。createCropPreview 1 つで、操作を作り・プレビューに受け口を付け
    // （ホイールは passive: false）・スライダーの口を作る。★触っている間は変換しない関所 `crop.gate` を、
    // 設定を変えたとき（schedule）・開いた直後とページ送り（render）も必ず通す。
    // 変換済みの絵を描く処理（下の convert）は関所の中からしか呼ばれない（名前を付けて外に置かない）。
    // 位置と倍率は o.zoom / o.center に持つ＝全ページ共通（連番は全コマ同じ構図・決-3）
    const { ctl: crop, slider: zoomSliderIo } = createCropPreview(o, {
      image: () => images[curPage()],
      drawRaw: () => drawRaw(),
      convert: () => {
        const exact = images.length <= PREVIEW_EXACT_MAX;
        const proj = exact
          ? convertToProject(images, o)
          : convertToProject([images[Math.min(page, images.length - 1)]], o);
        const rgba = frameToRgba(proj, exact ? Math.min(page, proj.frames.length - 1) : 0);
        cctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), W, H), 0, 0);
        q("#ii-pageno").textContent = `${page + 1} / ${images.length}`;
      },
      sync: () => syncCropUi(),
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (h) => window.clearTimeout(h as number),
    }, cv, "ii-grabbing", window);
    const render = () => crop.gate.now();
    const schedule = (ms?: number) => crop.gate.schedule(ms);

    // ---- V179 (A-73): 素の縮小画（ドラッグ中・倍率を変えている最中に毎回描く） ----
    // 量子化もディザもしない＝drawImage 1 回。置き場所は変換と同じ canvasPlacement（離したときの絵と同じ所に来る）。
    // 元画像は 8 倍まで拡大しても足りる大きさに縮めて、表示中のページの 1 枚だけ持つ（ページを替えたら作り直す）
    let rawSrc: { page: number; cv: HTMLCanvasElement } | null = null;
    const dropRaw = () => {
      if (!rawSrc) return;
      rawSrc.cv.width = rawSrc.cv.height = 0; // 大きい画像の控えを手放す
      rawSrc = null;
    };
    const curPage = () => Math.min(page, images.length - 1);
    const rawFor = (pi: number): HTMLCanvasElement => {
      if (rawSrc && rawSrc.page === pi) return rawSrc.cv;
      dropRaw();
      const img = images[pi];
      const full = document.createElement("canvas");
      full.width = img.w;
      full.height = img.h;
      const px =
        img.data instanceof Uint8ClampedArray
          ? img.data
          : new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.byteLength);
      full.getContext("2d")!.putImageData(new ImageData(px, img.w, img.h), 0, 0);
      const k = Math.min(1, Math.max(W / img.w, H / img.h) * CROP_ZOOM_MAX);
      const sw = Math.max(1, Math.round(img.w * k));
      const sh = Math.max(1, Math.round(img.h * k));
      let src = full;
      if (sw < img.w || sh < img.h) {
        src = document.createElement("canvas");
        src.width = sw;
        src.height = sh;
        const sctx = src.getContext("2d")!;
        sctx.imageSmoothingQuality = "high";
        sctx.drawImage(full, 0, 0, sw, sh);
        full.width = full.height = 0;
      }
      rawSrc = { page: pi, cv: src };
      return src;
    };
    const drawRaw = () => {
      const img = images[curPage()];
      const P = canvasPlacement(img.w, img.h, o.fit, o.zoom, o.center);
      cctx.fillStyle = o.paper; // 全体を入れるの余白と、元が透明な所＝紙（変換後と同じ・V251a A-277）
      cctx.fillRect(0, 0, W, H);
      cctx.imageSmoothingEnabled = P.dw <= img.w; // 拡大は最近傍（取り込んだ結果と同じにじまない見え方）
      cctx.imageSmoothingQuality = "high";
      cctx.drawImage(rawFor(curPage()), P.dx0, P.dy0, P.dw, P.dh);
    };
    /** 倍率の表示・スライダーの位置・カーソル（動かせるときだけ grab）・案内の 1 行を、いまの状態に合わせる */
    const syncCropUi = () => {
      q("#ii-zoom-v").textContent = `×${CROP_ZOOM_STEPS[crop.zoomIndex()]}`;
      zoomSl.set(crop.zoomIndex());
      const P = crop.placement();
      const movable = P.movableX || P.movableY;
      cv.classList.toggle("ii-movable", movable);
      q("#ii-drag-hint").textContent = movable ? t("img.drag.hint") : t("img.dragZoom.hint");
    };

    // ---- モードタブ・セクション表示 ----
    const syncSections = () => {
      q("#ii-sec-color").hidden = o.mode !== "color";
      q("#ii-sec-tone").hidden = o.mode !== "tone";
      q("#ii-sec-line").hidden = o.mode !== "lineart";
      q("#ii-inkrow").hidden = o.mode === "color";
      q("#ii-colors-row").hidden = o.palette !== "auto";
    };
    const bindGroup = (sel: string, attr: string, fn: (v: string) => void) => {
      q(sel)
        .querySelectorAll<HTMLButtonElement>(".lv")
        .forEach((b) =>
          b.addEventListener("click", () => {
            q(sel).querySelectorAll(".lv").forEach((x) => x.classList.remove("on"));
            b.classList.add("on");
            fn(b.dataset[attr]!);
            syncSections();
            schedule();
          })
        );
    };
    bindGroup("#ii-mode", "m", (v) => (o.mode = v as ConvertOptions["mode"]));
    bindGroup("#ii-pal", "p", (v) => (o.palette = v as ConvertOptions["palette"]));
    bindGroup("#ii-dither", "d", (v) => (o.dither = v as ConvertOptions["dither"]));
    // V179: 2 択を切り替えたら倍率と位置は出発点へ（「画面いっぱい」での位置を「全体」へ持ち越すと意味が変わる）
    bindGroup("#ii-fit", "f", (v) => crop.setFit(v as ConvertOptions["fit"]));
    bindGroup("#ii-fps", "fps", (v) => (o.fps = Number(v)));

    // ---- スライダー（共通部品） ----
    const addSlider = (
      host: string,
      valEl: string,
      min: number,
      max: number,
      value: number,
      fn: (v: number) => void
    ) => {
      const s = createSlider({
        min,
        max,
        value,
        onInput: (v) => {
          q(valEl).textContent = String(v);
          fn(v);
          schedule();
        },
      });
      s.root.style.flex = "1";
      q(host).appendChild(s.root);
    };
    addSlider("#ii-colors", "#ii-colors-v", 8, 64, o.colors, (v) => (o.colors = v));
    addSlider("#ii-thr", "#ii-thr-v", 0, 100, o.threshold, (v) => (o.threshold = v));
    addSlider("#ii-amt", "#ii-amt-v", 0, 100, o.ditherAmt, (v) => (o.ditherAmt = v));
    addSlider("#ii-edge", "#ii-edge-v", 0, 100, o.edge, (v) => (o.edge = v));
    addSlider("#ii-br", "#ii-br-v", -100, 100, o.brightness, (v) => (o.brightness = v));
    addSlider("#ii-ct", "#ii-ct-v", -100, 100, o.contrast, (v) => (o.contrast = v));

    // ---- V179 (A-73): 倍率（スライダーが本線＝液タブ・ペンにはホイールが無い）・ドラッグ・ホイール ----
    // つまみを掴んでいる間は変換しない（離した時点で変換済みの絵へ）。値が変わらずに離しても窓の pointerup で解く
    const zoomSl: SliderHandle = createSlider({
      min: 0,
      max: CROP_ZOOM_STEPS.length - 1,
      value: 0,
      step: 1,
      ...zoomSliderIo,
    });
    zoomSl.root.style.flex = "1";
    q("#ii-zoom").appendChild(zoomSl.root);
    q("#ii-zoom-reset").addEventListener("click", () => {
      if (crop.reset()) schedule(); // もう出発点なら何もしない
    });
    onClose(() => {
      crop.gate.close();
      dropRaw();
    });

    // ---- 色スウォッチ（インク/紙） ----
    const bindSwatches = (host: string, custom: string, fn: (c: string) => void) => {
      q(host)
        .querySelectorAll<HTMLButtonElement>(".ii-sw")
        .forEach((b) =>
          b.addEventListener("click", () => {
            q(host).querySelectorAll(".ii-sw").forEach((x) => x.classList.remove("on"));
            b.classList.add("on");
            fn(b.dataset.c!);
            schedule();
          })
        );
      q<HTMLInputElement>(custom).addEventListener("input", (e) => {
        q(host).querySelectorAll(".ii-sw").forEach((x) => x.classList.remove("on"));
        fn((e.target as HTMLInputElement).value);
        schedule();
      });
    };
    bindSwatches("#ii-ink", "#ii-ink-custom", (c) => (o.ink = c));
    bindSwatches("#ii-paper", "#ii-paper-custom", (c) => (o.paper = c));

    q("#ii-invert").addEventListener("click", () => {
      o.invert = !o.invert;
      q("#ii-invert").classList.toggle("on", o.invert);
      schedule();
    });

    // M8-2: 紙色を透過（エディタ文脈のみ・配置時に適用。プレビューは紙色表示のまま）
    if (editorCtx) {
      q("#ii-transparent").addEventListener("click", () => {
        transparentPaper = !transparentPaper;
        q("#ii-transparent").classList.toggle("on", transparentPaper);
        q("#ii-transparent").textContent = transparentPaper
          ? t("img.transparent.on.btn")
          : t("img.transparent.off.btn");
      });
    }

    // ---- ページ送り ----
    // V179: 倍率・位置は全ページ共通のまま（連番は全コマ同じ構図）。動かせるかはページの大きさで変わり得るので表示だけ合わせる
    q("#ii-prev").addEventListener("click", () => {
      page = (page - 1 + images.length) % images.length;
      crop.pageChanged(); // 表示をそのページに合わせて変換（触っている間なら離すまで持ち越す）
    });
    q("#ii-next").addEventListener("click", () => {
      page = (page + 1) % images.length;
      crop.pageChanged();
    });

    // ---- 取り込む → エディタ: 現在ページへ浮動配置 ／ ライブラリ: F-4ピッカー → 新規メモ ----
    q("#ii-ok").addEventListener("click", async () => {
      if (busy) return;
      if (editorCtx) {
        busy = true;
        try {
          if (images.length > 1 && editorCtx.onPlaceFrames) {
            // V151 (M8-3): 連番モード — 全枚を1回で変換（共通パレット）し、Nコマ挿入へ。
            // レビュー指摘: 変換は同期で N 枚ぶん走る（55枚で数秒）ので、先にボタンを無効化して
            // 取り込み中の文言を出し、1フレーム譲って描画させてから重い処理に入る（無言の凍結を避ける）
            const okBtn = q<HTMLButtonElement>("#ii-ok");
            okBtn.disabled = true;
            setIconLabel(okBtn, "import", t("imp.progress.label")); // V171
            await new Promise((r) => setTimeout(r, 30));
            const proj = convertToProject(images, o);
            close(true);
            await editorCtx.onPlaceFrames(proj, transparentPaper);
          } else {
            const proj = convertToProject([images[0]], o);
            close(true);
            editorCtx.onPlace(proj, transparentPaper);
          }
        } catch (e) {
          toast(t("img.placeFail.toast", { err: errText(e) }));
          busy = false;
          const okBtn = q<HTMLButtonElement>("#ii-ok");
          okBtn.disabled = false;
          okBtn.textContent = images.length > 1 ? t("img.placeFrames.btn") : t("img.place.btn");
        }
        return;
      }
      // M12-D: おまかせ。
      // ★V197 (A-103): この経路（DEV 限定の画像取り込み・`__animemo.imageImport` からだけ届く）も
      //  **PV6 で書く**（編集画面の保存と同じ書き手）。前は PV5（projectToBytes）で書いていた——
      //  製品のコードから PV5 の書き手を呼ぶ所を 0 本にする（v197_smoke [B-4][B-6]）
      const target = await pickSaveTarget(null, o.title || defaultTitle);
      if (!target) return;
      busy = true;
      (q("#ii-ok") as HTMLButtonElement).disabled = true;
      try {
        const proj = convertToProject(images, { ...o, title: target.baseName });
        const { encodePV6 } = await import("./editor/pv6");
        const enc = await encodePV6(proj); // opts なし＝中断しない（null は返らない）
        if (!enc) throw new Error("encodePV6 returned null without abort opts");
        const bytes = enc.bytes;
        // サムネ（1ページ目・320×240 PNG）
        const tcv = document.createElement("canvas");
        tcv.width = W;
        tcv.height = H;
        tcv
          .getContext("2d")!
          .putImageData(new ImageData(new Uint8ClampedArray(frameToRgba(proj, 0)), W, H), 0, 0);
        const thumbBlob = await new Promise<Blob | null>((r) => tcv.toBlob(r, "image/png"));
        const thumb = thumbBlob ? new Uint8Array(await thumbBlob.arrayBuffer()) : new Uint8Array();
        // M10-23: number[] JSON をやめ raw ボディで送る（保存系3経路の統一）
        await invoke<string>(
          "save_project_raw",
          packRawSave(
            { libRoot: settings.libraryDir, album: target.album, name: target.baseName },
            [bytes, thumb]
          )
        );
        settings.lastAlbum = target.album;
        invoke("save_settings", { settings }).catch(() => {});
        toast(t("img.importDone.toast", { album: target.album, name: target.baseName }));
        close(true);
        library.refresh();
      } catch (e) {
        toast(t("img.importFail.toast", { err: errText(e) }));
        busy = false;
        (q("#ii-ok") as HTMLButtonElement).disabled = false;
      }
    });
    q("#ii-cancel").addEventListener("click", () => close(null));

    syncSections();
    syncCropUi();
    render();
    return box;
  });
}

/** M10-23: 保存系 IPC の raw ボディ封筒を組む。number[] JSON（1バイト→数文字）を
 *  IPC に通すと 300ページ級で invoke だけで約0.7秒メインスレッドを塞ぐ実測だったため、
 *  Tauri v2 の raw ボディ（invoke に Uint8Array を渡す）で送る。
 *  形式: [u32 metaLen LE][meta JSON utf8]（[u32 partLen LE][part] × n）。
 *  封じ込め・原子的置換・サニタイズは Rust 側の既存実装をそのまま使う（解析後に委譲）。 */
function packRawSave(meta: Record<string, unknown>, parts: Uint8Array[]): Uint8Array {
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  // u32 長接頭辞の折り返し（≥4GiB で setUint32 が下位32bitに丸まる）を決定的に遮断
  //（現実の .memoanima では到達しない理論値ガード — レビュー指摘）
  for (const p of [metaBytes, ...parts]) {
    if (p.length > 0xffffffff) throw new Error(t("err.save.tooLarge.msg"));
  }
  let total = 4 + metaBytes.length;
  for (const p of parts) total += 4 + p.length;
  const body = new Uint8Array(total);
  const dv = new DataView(body.buffer);
  let o = 0;
  dv.setUint32(o, metaBytes.length, true);
  o += 4;
  body.set(metaBytes, o);
  o += metaBytes.length;
  for (const p of parts) {
    dv.setUint32(o, p.length, true);
    o += 4;
    body.set(p, o);
    o += p.length;
  }
  return body;
}

function showEditor(
  project: ReturnType<typeof newProject>,
  ctx: EditorSaveContext | null,
  // V199 (A-106): fileName＝保存先は無いが名前の分かるファイル（ドロップ→「編集」）。左上・既定の名前に使う
  // V216b (A-126): workFile＝その作品のファイル（ライブラリで開いた .memoanima・その項目つきのオートセーブ）
  opts: { askSaveTarget?: boolean; fileName?: string; workFile?: WorkFileRef | null } = {}
) {
  // M11-6: 二重 mount を構造的に不可能にする。ウィンドウへのドロップ →「編集」は
  // showLibrary() を通らずにここへ来るため、mount() が二重に走り、
  // autosaveTimer（15秒間隔）と ResizeObserver が二重化していた。
  // ※ 未保存の確認は呼び出し側の責任（キャンセルされたら開かないため。
  //   editor.confirmLeave() を通すこと）
  if (editorOpen) {
    editor.unmount();
    editorOpen = false;
  }
  library.suspend();
  $("#screen-library").hidden = true;
  $("#screen-editor").hidden = false;
  editorOpen = true;
  // M10-1c: 文字ツールの書体・サイズ・太さを settings.json から復元（不正値は既定へ）
  editor.restoreTextSettings(settings.text);
  // M11-16: HUD の隠す/出す（hudHidden）も同じ流儀で復元（true 以外は表示）。旧 miniHidden は読まない
  editor.restoreHudHidden(settings.hudHidden);
  // M11-17: パネル寸法（スプリッター）も同じ流儀で復元（項目ごとに不正値・範囲外は既定へ）
  editor.restoreLayout(settings.layout);
  // M11-18: ミニの置き場（"float" 以外は収納）・個別の畳み（true 以外は開く）。集中は復元しない
  editor.restoreMiniDock(settings.miniDock);
  editor.restoreCollapsed(settings.collapsed);
  // V158 (C-3): 配色は**設定を読み終えた直後**に当てる（起動時の一瞬だけ明るい、を作らない）
  applyTheme(sanitizeTheme(settings.theme));
  editor.restoreSideFold(settings.sideFold); // V158 (L-1): 右パネルの段ごとの畳み
  // M12-C: カーソル（点/十字/矢印・輪・ドット枠）。無い・不正値は既定（点＋輪 ON・枠 OFF）
  editor.restoreCursor(settings.cursor);
  // M13-2a: 選択範囲の色付け（V208 A-119: true のときだけオン）／コマ削除の確認（false 以外はオン＝従来どおり）
  editor.restoreSelMaskShow(settings.selMask);
  editor.restoreFrameDeleteConfirm(settings.frameDeleteConfirm);
  // M14 (S-3): トーン一覧の折りたたみ（true 以外は閉＝既定）
  editor.restoreToneOpen(settings.toneOpen);
  editor.restoreKindPanel(settings.kindPanel); // ★V244 (A-222)／★V244b (A-226): 形（閉じる・並べる・別ウィンドウ）と別ウィンドウの場所
  // ★V243 (A-139): 描き味（false のときだけ切る＝無い・壊れた値は今までの既定の全部オン）
  editor.restoreFeel(settings.stabilizer, settings.pressure, settings.pixelGrid);
  // M16 (D-1): トーンのコマ間シフト（true 以外はオフ＝既定）
  editor.restoreDitherFrameShift(settings.ditherFrameShift);
  // M17: マイ柄（壊れた要素だけ捨てる）／「登録した色で塗る」（false 以外はオン＝既定）
  editor.restoreCustomTones(settings.customTones);
  editor.restoreCustomToneColor(settings.customToneColor);
  // V164 (U-1/U-3): オニオンの段数と向き（未設定・壊れた値は 0/"both"＝v1.6.0 と同じ絵）／
  // よく使う色の棚（壊れた要素だけ捨てる）
  editor.restoreOnion(settings.onionLevel, settings.onionDir);
  editor.restoreFavoriteColors(settings.favoriteColors);
  // V151 (E-8): 非表示にした確認（知らない id は捨てる・未設定は []＝全部出す）
  editor.restoreHiddenConfirms(settings.hiddenConfirms);
  editor.mount(
    project,
    ctx,
    {
      onExit: () => showLibrary(),
      onSaved: () => {
        /* ライブラリへ戻ったときに refresh される */
      },
      // M8-2: 📷 このページに配置
      importImage: () => void openImageImportFlowForEditor(),
      // M10-1c: 文字設定は変えた瞬間に保存する（display と同じ流儀）
      onTextSettingsChange: (t) => {
        settings.text = t;
        invoke("save_settings", { settings }).catch(() => {});
      },
      // M11-16: HUD の隠す/出すも変えた瞬間に保存する（同じ流儀）。旧 miniHidden は書かない
      onHudHiddenChange: (hidden) => {
        settings.hudHidden = hidden;
        invoke("save_settings", { settings }).catch(() => {});
      },
      // M11-17: スプリッターの確定・既定復帰の瞬間に保存する（ドラッグ中は呼ばれない）
      onLayoutChange: (layout) => {
        settings.layout = layout;
        invoke("save_settings", { settings }).catch(() => {});
      },
      // M11-18: 個別の畳み状態も同じ流儀（つまみ・畳むボタンの瞬間だけ。集中トグルは保存しない）
      onCollapsedChange: (collapsed) => {
        settings.collapsed = collapsed;
        invoke("save_settings", { settings }).catch(() => {});
      },
      // V158 (L-1): 右パネルの段ごとの畳みも同じ流儀
      onSideFoldChange: (fold) => {
        settings.sideFold = fold;
        invoke("save_settings", { settings }).catch(() => {});
      },
      // M13-2a: 選択範囲の色付け表示も同じ流儀（トグルを押した瞬間に保存）
      onSelMaskShowChange: (show) => {
        settings.selMask = show;
        invoke("save_settings", { settings }).catch(() => {});
      },
      // V151 (E-8): 「次回から表示しない」チェックつき確認＋非表示一覧の保存（同じ流儀）
      confirmSkippable: confirmSkippableDialog,
      onHiddenConfirmsChange: (ids) => {
        // V198: エディタが渡すのは自分の 3 つだけ。ギャラリーの案内の「次回から表示しない」を落とさない
        settings.hiddenConfirms = mergeEditorHiddenConfirms(settings.hiddenConfirms, ids);
        invoke("save_settings", { settings }).catch(() => {});
      },
      // M14 (S-3): トーン一覧の開閉も同じ流儀（ヘッダを押した瞬間に保存）
      onToneOpenChange: (open) => {
        settings.toneOpen = open;
        invoke("save_settings", { settings }).catch(() => {});
      },
      // ★V244 (A-222): 別のパネルの開閉と場所も同じ流儀（押した・離した瞬間に保存）
      // ★V244b (A-226): 形・最後に使った形・別ウィンドウの場所（動かしたあとは editor が 400ms まとめてから呼ぶ）
      onKindPanelChange: (v) => {
        settings.kindPanel = v;
        invoke("save_settings", { settings }).catch(() => {});
      },
      // ★V244b (A-226・§9-1 の 4〜7): 別ウィンドウ。作る・閉じる・題・フォーカスは Rust（kindwin.rs）・中身の写しはイベントで送る
      kindWindow: {
        open: (title, geom) =>
          invoke<boolean>("kind_window_open", { title, geom })
            .then((ok) => ok === true)
            .catch(() => false),
        close: () => void invoke("kind_window_close").catch(() => {}),
        title: (title) => void invoke("kind_window_title", { title }).catch(() => {}),
        send: (snap) => void emitTo(KIND_WIN_LABEL, KP_STATE, snap).catch(() => {}),
        focusMain: () => void invoke("kind_window_focus_main").catch(() => {}),
      },
      // ★V243 (A-139): 描き味のチップも同じ流儀（押した瞬間に保存）
      onFeelChange: (f) => {
        settings.stabilizer = f.stabilizer;
        settings.pressure = f.pressure;
        settings.pixelGrid = f.pixelGrid;
        invoke("save_settings", { settings }).catch(() => {});
      },
      // M16 (D-1): 「コマでずらす」トグルも同じ流儀（押した瞬間に保存）
      onDitherFrameShiftChange: (on) => {
        settings.ditherFrameShift = on;
        invoke("save_settings", { settings }).catch(() => {});
      },
      // M17: マイ柄の登録・削除／「登録した色で塗る」も同じ流儀（変えた瞬間に保存・履歴外）
      onCustomTonesChange: (list) => {
        settings.customTones = list;
        invoke("save_settings", { settings }).catch(() => {});
      },
      onCustomToneColorChange: (on) => {
        settings.customToneColor = on;
        invoke("save_settings", { settings }).catch(() => {});
      },
      // V164 (U-1): オニオンの段数と向きも同じ流儀（押した瞬間に保存・履歴には積まない）
      onOnionChange: (level, dir) => {
        settings.onionLevel = level;
        settings.onionDir = dir;
        invoke("save_settings", { settings }).catch(() => {});
      },
      // V164 (U-3): よく使う色の棚も同じ流儀（マイ柄と同じ・作品をまたいで残る）
      onFavoriteColorsChange: (list) => {
        settings.favoriteColors = list;
        invoke("save_settings", { settings }).catch(() => {});
      },
      // V163: V161-B の Rust 側 gzip（gz_begin/gz_chunk/gz_abort/save_project_gz）は撤去。
      // PV6 は Worker が完成品を返すので、下の saveProject（1回の raw ボディ）だけで足りる
      saveProject: async (c, data, thumb, guard) => {
        const libRoot = c.libRoot || settings.libraryDir!;
        c.libRoot = libRoot;
        // M10-23: number[] JSON をやめ raw ボディで送る（保存処理そのものは Rust 側の
        // 既存 pclib::save_project がそのまま担う）
        // ★V216b (A-126): その作品のファイルと［置き換える］を渡す（比べて決めるのは Rust の save_project_checked）
        const path = await invoke<string>(
          "save_project_raw",
          packRawSave(
            {
              libRoot,
              album: c.album,
              name: c.baseName,
              workFile: guard?.workFile ?? null,
              replace: guard?.replace === true,
            },
            [data, thumb]
          )
        );
        // 最後に使ったアルバムを記憶（次回ピッカーの既定に）
        settings.lastAlbum = c.album;
        // V197 (A-103): 保存先ごとの形式の記憶（V163 の legacyTargets）はやめた。保存はいつも PV6
        invoke("save_settings", { settings }).catch(() => {});
        return path;
      },
      pickSaveTarget,
      // V216b (A-126): 書く前の空きの判定と、その作品のファイルの大きさ・更新時刻（どちらも読むだけ）
      saveTargetStatus: (c, workFile) =>
        invoke<SaveTargetStatus>("save_target_status", {
          libRoot: c.libRoot || settings.libraryDir || "",
          album: c.album,
          name: c.baseName,
          workFile,
        }),
      workFileStamp: (path) => readWorkFileStamp(path),
      autosave: async (data, meta) => {
        // M10-23: raw ボディ（AMAS1 の組み立て・原子的置換は Rust 側の既存実装のまま）
        await invoke("save_autosave_raw", packRawSave(meta, [data]));
      },
      clearAutosave: async () => {
        await invoke("clear_autosave");
      },
      // ★V230 (A-150): 書き出しのあとの「保存先を開く」は書き出したファイル（作品を渡さない）
      openExport: (source, baseName, defaultRange, audio, onSyncModeChange) =>
        void openExportDialog(source, baseName, defaultRange, audio, onSyncModeChange),
      // M11-11: 1コマだけの画像書き出し（アニメの書き出しとは別ダイアログ）
      openImageExport: (proj, frameIndex, baseName) => void openImageExportDialog(proj, frameIndex, baseName),
      pickAudioFile,
      readAudioFile, // V172: ダイアログと読みを分けた（読みは呼び出し元の「読み込み中」の中）
      confirm: confirmDialog,
      choose: chooseDialog, // V157 (D-2): レイヤーカラーの適用先を選ばせる
      notice: noticeDialog, // V154 (W-3)
      prompt: promptDialog,
      toast,
      busy: busyOverlay, // V154b (W-8)
      // V154 (W-6): 保存したファイルを読み戻す（確定の前に中身を確かめるため）。
      // 読めなければ null を返す＝**検査を省くだけ**で、保存は失敗にしない
      //（`readProjectRaw` は 512MB を超えるものを Rust 側で弾く。そのときも null）
      readSavedFile: async (path: string) => {
        try {
          return await readProjectRaw(path);
        } catch {
          return null;
        }
      },
      // M10-21: 入力診断ログ（editor がフラグ時のみ呼ぶ。ローカルの memoanima.log へ）
      appendLog: (text: string) =>
        invoke("append_log", { text: `[${new Date().toISOString()}]\n${text}` }).catch(() => {}),
    },
    opts
  );
  workFileAtMount = editor.workFile; // ★V230 (A-147)
}

// ---------------- エディタ入口 ----------------

function stripExt(name: string): string {
  return name.replace(/\.[^.]+$/, "");
}

async function openEditorWithNote(item: LibraryView) {
  // V155 (L-2): .kwz/.ppm の解析も作品によっては待たされる。同じ中央表示に乗せる
  //（従来の「読み込み中…」トーストは 3.2 秒で消えてしまい、待つ側の助けにならない）
  // V159 (G-3): ここも共通入口を通す（自前のタイマーは持たない）
  try {
    await runWithBusy("open.note", t("ed.busy.loading.label"), async () => {
      const bytes = await invoke<number[]>("read_file_bytes", { path: item.path });
      const { project } = await importFlipnote(new Uint8Array(bytes).buffer, item.name);
      showEditor(project, {
        libRoot: settings.libraryDir!,
        album: item.album,
        baseName: stripExt(item.name),
      });
    });
  } catch (e) {
    // V154b: 帯に1か所だけ（下の openEditorWithProject と同じ）
    // V173b: パスを渡す＝ログの伏せ字が効く（.kwz はファイル名が残り、フォルダは消える）
    library.showLoadError(errText(e), [item.path]);
  }
}

async function openEditorWithProject(item: LibraryView) {
  // V155 (L-2) → V159 (G-3): 大きい作品は読み込みに何十秒もかかる（再現データで約10秒＋IPC）。
  // **何も出さないと固まって見える**ので中央表示に乗せる。
  // V159: 自前でタイマーを持たず、**共通入口 `runWithBusy` を通す**（遅延・後片付け・計測はあちらに1つ）。
  // 中の `showEditor`（フィルムの組み立て等）も**表示を出したまま**通るのが要点——
  // ここを try の外に出すと、読み終わってから画面が出るまでがまた空白になる
  try {
    await runWithBusy("open.project", t("ed.busy.loading.label"), async () => {
      // V169 (B-1): 生バイトで読む。JSON 配列（read_file_bytes）は 128MiB 超でレンダラが致命停止し、
      // ここの catch にも、当時の失敗ログ（V173b で `[open]` の 1 行へ畳んだ）にも届かなかった
      //（項目21・画面が真っ白）。
      // 512MiB 超は読む前に Rust が弾き（TOO_LARGE）、その断りは showLoadError が人の文にする
      // ★V216b (A-126): その作品のファイル＝開いた .memoanima（.animemo は持たない＝保存すると隣の .memoanima へ書くので確かめる）。
      //  大きさと更新時刻は読む前に控える（読んでいる間に変わっても、控えた時点のもの＝戻すと違えば「無い」の安全側）
      const isMemo = /\.memoanima$/i.test(item.name);
      const stamp = isMemo ? await readWorkFileStamp(item.path) : null;
      const bytes = await readProjectRaw(item.path);
      const project = await projectFromBytes(bytes, {
        // 1コマごとに書き換えると描き直しが増えるので、32コマに1回だけ
        onFrame: (n) => {
          if (n % 32 === 0) setBusyMsg(t("ed.busy.loading.frames.label", { n }));
        },
      });
      showEditor(
        project,
        {
          libRoot: settings.libraryDir!,
          album: item.album,
          baseName: stripExt(item.name),
          // V197 (A-103): 旧形式（PV1〜PV5）の作品も開いて保存すると PV6 になる（設定の legacyTargets は読まない）
        },
        { workFile: isMemo ? { path: item.path, size: stamp?.size ?? null, mtimeUs: stamp?.mtimeUs ?? null } : null }
      );
    });
  } catch (e) {
    // V154b (W-10): 開けなかったことをログに残す。**大きさ（バイト数）と理由だけ**——
    // 作品名もパスも書かない。「開けません」と言われた人から送ってもらったとき、
    // 「大きすぎた」のか「本当に壊れていた」のかがこの1行で分かる。
    // ★V173b: ここは `append_log` を直に呼び、理由を `String(e)` で**素のまま**書いていた
    //  ＝伏せ字（`importLogSafe`）の外にある唯一の「開く」経路で、しかも下の `showLoadError` と
    //  **同じ失敗で 2 行**出ていた。大きさは `showLoadError` に渡して**1 行に畳む**
    // V154b: **帯（プレビューの meta）に1か所だけ出す。**
    // 以前は同じ文言を帯とトーストの両方に出していて、しかもトーストは 3.2 秒で消える。
    // 残るほうへ寄せる（開けなかったのだからライブラリ画面のままで、帯は必ず見える）。
    // `Error: ` は付けない——「読み込みエラー: Error: …」だと「エラー」が2回続いて、
    // 肝心の「ファイルは壊れていません」が埋もれる
    // V173b: パスを渡す＝ログの伏せ字が効く（.memoanima は名前＝作品名なので名前ごと伏せる）。
    // 第4引数はログにだけ添える手掛かり（画面には出ない）
    library.showLoadError(errText(e), [item.path], false, `size=${item.size}`);
  }
}

function newNote(album: string) {
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(
    d.getDate()
  ).padStart(2, "0")}-${String(d.getHours()).padStart(2, "0")}${String(
    d.getMinutes()
  ).padStart(2, "0")}`;
  const project = newProject(t("lib.newNote.name.label", { stamp }));
  // F-4: 新規メモは初回保存時に必ず保存先ピッカーを出す（既定=開いていたアルバム）
  showEditor(
    project,
    {
      libRoot: settings.libraryDir!,
      album,
      baseName: `memo-${stamp}`,
    },
    { askSaveTarget: true }
  );
}

/** F-3: 起動時にオートセーブがあれば復元を提案する */
async function checkAutosave() {
  // V201 (P-3): オートセーブは生のバイト列の封筒で受け取る（数の配列にしない＝大きい作品のオートセーブで起動のたびに落ちない）。
  //  空の本体＝オートセーブが無い。分けるのは共通の部品の readAutosaveEnvelope（作品のバイト列は写さずにビューのまま）
  let payload: { meta: any; data: Uint8Array; path: string } | null = null;
  try {
    payload = readAutosaveEnvelope(await invoke<ArrayBuffer>("load_autosave"));
  } catch {
    return;
  }
  if (!payload) return;
  // ★V199 (A-106): 保存先が分かっていれば**ファイルの名前**（作品の中の題名は作ったときのままのことがある）
  const title = autosaveNoticeTitle(payload.meta, untitledTitle());
  // 3値: "restore" / "discard" / null（背面クリック等）。
  // null では絶対に消さない（誤クリックで唯一の復元データを失わない — 独立レビューの指摘#5）
  const choice = await modal((close) => {
    const box = document.createElement("div");
    // M12-1a: 文中に作品名が入る箇所は、{title} に**空の span** を差して DOM をそのまま保ち、
    // 中身は下の textContent で入れる（ユーザーのデータを HTML に混ぜない）
    box.innerHTML = `
      <p class="modal-msg"><b>${iconHtml("help")} ${t("lib.autosave.restore.label")}</b><br>
      ${t("lib.autosave.restore.msg", { title: `<span id="as-title"></span>` })}<br>
      <span class="modal-path"></span></p>
      <div class="modal-actions">
        <button class="btn primary" data-v="restore">${t("lib.autosave.restore.btn")}</button>
        <button class="btn" data-v="discard">${t("lib.autosave.discard.btn")}</button>
        <button class="btn" data-v="">${t("lib.autosave.later.btn")}</button>
      </div>`;
    (box.querySelector("#as-title") as HTMLElement).textContent = title;
    (box.querySelector(".modal-path") as HTMLElement).textContent =
      t("lib.autosave.path.hint", { path: payload!.path });
    box.querySelectorAll("button").forEach((b) =>
      b.addEventListener("click", () => close(b.dataset.v || null))
    );
    return box;
  });
  if (choice === "discard") {
    const sure = await confirmDialog(t("lib.autosave.discardConfirm.msg"));
    if (sure) await invoke("clear_autosave").catch(() => {});
    return;
  }
  if (choice !== "restore") return; // 「あとで」/背面クリック → 何もしない（次回起動時に再提示）
  try {
    const project = await projectFromBytes(payload.data);
    const meta = payload.meta ?? {};
    // ライブラリフォルダが当時と違う場合は保存先を信用せず、ピッカーを必ず出す
    // （別ライブラリの同名ファイルへの上書きを防ぐ — 独立レビューの指摘#2）
    const libMatches = !meta.libRoot || meta.libRoot === settings.libraryDir;
    const ctx =
      meta.album && meta.baseName && libMatches
        ? {
            libRoot: settings.libraryDir!,
            album: String(meta.album),
            baseName: String(meta.baseName),
          }
        : null;
    showEditor(project, ctx, {
      askSaveTarget: ctx == null ? true : (meta.askSaveTarget ?? false),
      // V199 (A-106): 保存先の無いファイル（ドロップで開いた作品）を戻すときは、そのファイルの名前（知らせに出した名前と同じ）
      fileName: ctx == null && typeof meta.fileBase === "string" && meta.fileBase ? meta.fileBase : undefined,
      // ★V216b (A-126 §2-1 の 8): その作品のファイルは、項目が有り・ライブラリが当時と同じ・ファイルが在り・大きさと更新時刻が同じときだけ
      workFile: await restoredWorkFile(meta),
    });
    editor.dirty = true; // 復元直後から未保存扱い（オートセーブ継続）
  } catch (e) {
    toast(t("err.autosaveRestore.toast", { err: errText(e) }));
  }
}

/** ★V216b (A-126 §2-1 の 8): オートセーブの印から、その作品のファイルを戻す。項目が無い（前の版のオートセーブ）・ライブラリが当時と
 *  違う（libRoot が無いのも違う扱い）・ファイルが無い・大きさか更新時刻が違う（「あとで」の間に作品の移動などで同じパスに別の作品が来た）
 *  なら null＝保存すると確かめが出る（安全側） */
async function restoredWorkFile(
  meta: Record<string, unknown>,
  stampOf: (path: string) => Promise<{ size: number; mtimeUs: number } | null> = readWorkFileStamp,
  libraryDir: string | null | undefined = settings.libraryDir
): Promise<WorkFileRef | null> {
  const w = meta.workFile as { path?: unknown; size?: unknown; mtimeUs?: unknown } | null | undefined;
  if (!w || typeof w !== "object") return null;
  if (typeof w.path !== "string" || typeof w.size !== "number" || typeof w.mtimeUs !== "number") return null;
  if (!meta.libRoot || !libraryDir || meta.libRoot !== libraryDir) return null;
  const now = await stampOf(w.path);
  if (!now || now.size !== w.size || now.mtimeUs !== w.mtimeUs) return null;
  return { path: w.path, size: w.size, mtimeUs: w.mtimeUs };
}

// ---------------- M7-2b: ディスプレイ設定・設定メニュー ----------------

/** 表示モード/サイズを適用（破損値は既定へ＝M7-1の回復方針）。
 *  M7-2d: 失敗は無言にしない——notify 時はエラートーストを出し false を返す
 *  （呼び出し元がUIモード表示を実状態へ戻す）。drag-region 等のDOM切替は**API成功後のみ** */
async function applyDisplaySettings(d?: DisplaySettings, notify = false): Promise<boolean> {
  const mode =
    d?.mode === "fullscreen" || d?.mode === "borderless" ? d.mode : "windowed";
  const size: [number, number] | "max" | null =
    d?.size === "max"
      ? "max"
      : Array.isArray(d?.size) &&
          d.size.length === 2 &&
          d.size.every((n) => typeof n === "number" && n >= 640 && n <= 8192)
        ? [d.size[0], d.size[1]]
        : null;
  try {
    const win = getCurrentWindow();
    if (mode === "fullscreen") {
      await win.setDecorations(true);
      await win.setFullscreen(true);
    } else if (mode === "borderless") {
      await win.setFullscreen(false);
      await win.setDecorations(false);
      await win.maximize();
    } else {
      await win.setFullscreen(false);
      await win.setDecorations(true);
      if (size === "max") {
        await win.maximize();
      } else if (size) {
        await win.unmaximize();
        await win.setSize(new LogicalSize(size[0], size[1]));
      }
    }
    // ボーダーレス中は枠が無くドラッグ移動できないため、ヘッダーを掴めるようにする
    // （ボタン類は子要素なのでクリックはそのまま効く）。
    // V153 訂正: 以前ここに「⚙ も常に開ける＝詰みなし」と書いてあったが**それは誤り**だった。
    // 幅が足りないと ⚙ はトップバーから押し出されて押せなくなる（実際に利用者が詰んだ）。
    // いまは S-1/S-2（styles.css）と `minWidth`（tauri.conf.json）で押し出しを止め、
    // さらに `app.settings`（既定 Ctrl+,）で**キーからも開ける**ようにしてある。
    // M7-2d: 権限が整った今は「API成功後のみ」切り替えるのが正（無言のUI先行を廃止）
    document.querySelectorAll(".topbar, .edbar").forEach((el) => {
      if (mode === "borderless") el.setAttribute("data-tauri-drag-region", "");
      else el.removeAttribute("data-tauri-drag-region");
    });
    return true;
  } catch (e) {
    logError("display", t("err.display.apply.toast", { err: errText(e) }));
    if (notify) toast(t("err.display.apply.toast", { err: errText(e) }));
    return false;
  }
}

// ---------------- U-1: アプリ内アップデート ----------------
//
// `docs/COLLAB_PROTOCOL.md` §1-b（v2）は「通信は利用者が明示的に操作したときだけ」を不変条件にし、
// **唯一の例外として「更新の有無の確認」だけ**を起動時の自動通信として認めている。
// その代わりに義務が付いている: **⚙ でオフにでき、オフにしても他の機能を一切制限しない**こと。
// ここの実装はその義務側を守るために、次を守っている。
//
//   - オフのときは `check()` を**一度も呼ばない**（＝通信そのものが起きない。握りつぶすのではない）
//   - 見つからない / 通信できない → **何も出さない**（警告もトーストも出さない・静かに終わる）
//   - **勝手にダウンロードしない**。聞いてから落とす
//   - 「あとで」は**その起動では二度と聞かない**。記憶は**メモリだけ**（設定に持たせない＝次の起動では聞く）
//   - 適用すると **Windows ではアプリが終了する**。事前に伝え、未保存があれば先に保存を促す
//   - 配信元から来た文字列（変更点・版数）は **`textContent` でしか入れない**（`innerHTML` にしない）。
//     ダウンロードした本体は minisign で検証されるが、**feed の JSON 自体は署名の対象外**なので、
//     「表示に使う文字列は信用しない」を実装側で守る

/** 更新履歴のページ（既定ブラウザで開く。アプリ内にページを作らない・REQ §6-1）。
 *  GitHub の Releases にしているのは、**GPL の対応ソースと同じ場所**で、版とソースが1画面で辿れるため */
const RELEASE_NOTES_URL = "https://github.com/OFF-Proxy/MemoAnima/releases";

/** 「あとで」を押した＝**この起動では二度と聞かない**（REQ §6-1・記憶はメモリで十分） */
let updateDeclinedThisRun = false;
/** 起動時の自動確認と ⚙ の「いま確認する」が重ならないようにする（二重に通信しない） */
let updateCheckRunning = false;
/** 起動時の確認は**起動処理の早い段階で投げて**おき、結果は最後に受け取る。
 *  こうしないと「起動処理の途中でモーダルを待っている間、確認が始まってすらいない」ことになる
 *  （実測で判明: `checkAutosave()` は復元ダイアログの答えを待つので、そこで止まっていた）。 */
let updateCheckPromise: Promise<Update | null> | null = null;
/** 出せる状態になるまで待つ上限と間隔。起動直後は復元ダイアログ等が出ていることがあるので、
 *  1回見て塞がっていたら諦める、では**ほぼ毎回出せなくなる**。逆に無限に待つと
 *  「編集中は出さない（次の起動へ回す）」が守れないので、上限を置いて諦める */
const UPDATE_QUIET_WAIT_MS = 60_000;
const UPDATE_QUIET_POLL_MS = 2_000;

/** 起動時に確認するか。**未設定＝オン**にしているので、v1.3.0 から上がってきた人も既定オン */
function updateCheckEnabled(): boolean {
  return settings.updateCheck !== false;
}

/**
 * 自動の確認結果を「いま出してよいか」。
 * REQ §6-1 は「**編集中・変形中・書き出し中は出さない**（次の起動へ回す）」。
 *
 * この回は **`src/editor/` を1行も触らない**ので、editor 側の private フラグ
 * （`xformActive` / `cornerActive`）は見に行けない。代わりに
 * 「**エディタが開いている / モーダルが1枚でも出ている**」で判定する＝**要件より厳しい側**に倒す:
 *   - 変形中・四隅変形中は、必ずエディタが開いている
 *   - 書き出し中は、必ず書き出しモーダルが出ている（`openExportDialog` は `modal()`）
 *   - ついでにダイアログの重なりも防げる
 *
 * 結果として「**エディタを開いている間は更新を提案しない**」になる。
 * ＝ 更新の適用（アプリが終了する）が**未保存の作品を巻き込む経路そのものが無い**。
 */
function updatePromptBlocked(): boolean {
  if (editorOpen) return true;
  const root = document.querySelector("#modal-root");
  return !!root && root.childElementCount > 0;
}

/**
 * 更新の有無を確認する。**投げない**——通信できない / feed が無い / 署名を検証できない、
 * どれも「静かに終わる」（REQ §6-1）。戻り値は見つかった更新、または null（最新・確認できない）。
 * `mode` が変えるのは**結果の出し方だけ**（"startup" は黙る・"manual" は必ず知らせる）。
 */
async function runUpdateCheck(mode: "startup" | "manual"): Promise<Update | null> {
  try {
    // 遅延 import。オフの人のバンドル評価にも乗せない＋プラグインが無い環境でも起動を壊さない
    const { check } = await import("@tauri-apps/plugin-updater");
    return await check();
  } catch (e) {
    // V172 (G-3): β 方針で latest.json に Mac の platform が無い（`RELEASE_BETA_mac_plan.md` §0）。
    // これは**仕様どおりの空振り**で、エラーではない。起動時はログ 1 行だけ（`logError` にしない）、
    // 手動は「この版では自動更新に対応していません」と言う。
    // Windows の正当な失敗（通信できない・feed が無い・署名が合わない）は下の従来どおり。
    // 独立レビューの指摘（中）: 語だけで分岐すると、万一 Windows 向け feed から windows の項目が消えても
    // 「Mac テスト版」扱いで飲み込む。無かった platform が `darwin-…` のときだけ静かにする
    const msg = String(e);
    if (msg.includes("None of the fallback platforms") && msg.includes("darwin-")) {
      log("update", `no platform entry in feed (${mode})`);
      if (mode === "manual") toast(t("set.update.noPlatform.toast"));
      return null;
    }
    // ログはローカルへ追記するだけ（送信機能は無い）。起動時は**画面に何も出さない**
    logError("update", `check failed (${mode}): ${e}`);
    if (mode === "manual") toast(t("set.update.failed.toast"));
    return null;
  }
}

/** 見つかった更新を提示して、同意されたら適用する（［今すぐ更新する］［あとで］［更新履歴を見る］） */
async function presentUpdate(up: Update): Promise<void> {
  await modal((close) => {
    const box = document.createElement("div");
    // 見出しは付けない（`projectDropDialog` と同じ形）。
    // **訳文も配信元の文字列も属性へ埋めない**（検査6／信用しない文字列の扱い）
    box.innerHTML = `
      <p class="modal-msg" id="up-line1"></p>
      <p class="hintline" id="up-line2"></p>
      <p class="modal-path" id="up-notes"></p>
      <div id="up-progress" hidden>
        <div class="bar"><i id="up-bar" style="width:0%"></i></div>
        <p class="modal-path" id="up-phase"></p>
      </div>
      <div class="modal-actions">
        <button class="btn primary" id="up-now"></button>
        <button class="btn" id="up-later"></button>
        <button class="btn" id="up-notes-btn"></button>
      </div>`;
    // 版数は**配信元から来た文字列**。`t()` で埋めたあと textContent でしか入れない
    const lines = t("set.update.found.msg", { cur: up.currentVersion, next: up.version }).split("\n");
    (box.querySelector("#up-line1") as HTMLElement).textContent = lines[0] ?? "";
    (box.querySelector("#up-line2") as HTMLElement).textContent = lines.slice(1).join(" ");
    const notesEl = box.querySelector("#up-notes") as HTMLElement;
    notesEl.textContent = (up.body ?? "").trim();
    notesEl.hidden = !notesEl.textContent;
    const nowBtn = box.querySelector("#up-now") as HTMLButtonElement;
    const laterBtn = box.querySelector("#up-later") as HTMLButtonElement;
    const notesBtn = box.querySelector("#up-notes-btn") as HTMLButtonElement;
    nowBtn.textContent = t("set.update.now.btn");
    laterBtn.textContent = t("set.update.later.btn");
    notesBtn.textContent = t("set.update.notes.btn");
    const prog = box.querySelector("#up-progress") as HTMLElement;
    const bar = box.querySelector("#up-bar") as HTMLElement;
    const phase = box.querySelector("#up-phase") as HTMLElement;

    laterBtn.addEventListener("click", () => {
      updateDeclinedThisRun = true; // この起動ではもう聞かない
      close(null);
    });
    // 履歴を見ても**選択は残す**（見てから決められるように、ここでは閉じない）
    notesBtn.addEventListener("click", () => {
      void openUrl(RELEASE_NOTES_URL).catch((e) => logError("update", `open notes failed: ${e}`));
    });
    nowBtn.addEventListener("click", async () => {
      // 念のための最後の砦。ここへ来るときエディタは閉じている（`updatePromptBlocked`）が、
      // 「更新＝アプリが終了する」なので、万一開いていて未保存なら必ず確かめる
      if (editorOpen) await editor.waitForSave(); // V161 (A): 飛行中の保存も必ず待つ
      if (editorOpen && editor.dirty && !(await confirmDialog(t("set.quit.dirty.msg")))) return;
      nowBtn.disabled = true;
      laterBtn.disabled = true;
      prog.hidden = false;
      // ★V216b (A-130): ダウンロードを始めたら背景を押しても閉じない（取り込みの進み具合の窓と同じ形＝modal 共通の
      //  pointerdown より先に capture で止める。modal() は変えない・Esc は前から閉じない）
      const back = box.parentElement;
      back?.addEventListener(
        "pointerdown",
        (e) => {
          if (e.target === back) e.stopImmediatePropagation();
        },
        { capture: true }
      );
      let total = 0;
      let got = 0;
      try {
        // ★V230 (A-148): Windows のインストーラーは起動のときの引数のまま開き直す＝起動のときに開いたファイルを、もう一度開かないための印
        if (!isMacPlatform()) await invoke("prepare_update_relaunch").catch(() => {});
        await up.downloadAndInstall((ev) => {
          if (ev.event === "Started") total = ev.data.contentLength ?? 0;
          else if (ev.event === "Progress") got += ev.data.chunkLength;
          else if (ev.event === "Finished") got = total;
          // 進捗の文字は数字だけ＝訳語を足さずに済む（％が出ない場合は空のまま）
          const pct = total > 0 ? Math.min(100, Math.round((got / total) * 100)) : 0;
          bar.style.width = `${pct}%`;
          phase.textContent = total > 0 ? `${pct}%` : "";
        });
        // ここへ戻ってこないのが正常（Windows はインストーラ起動時にアプリを終了させる）
        // V175 (REQ §10-2): Mac は .app を置き換えるだけで、閉じも開き直しもしない（Tauri の作法）。
        // そのままだと 100% のまま押せない窓が残るので、Mac のときだけ開き直す（窓の文は前から「アプリが一度閉じます」）。
        // 開き直せなくても更新は済んでいる＝ログに 1 行と窓を閉じるだけ（次の起動で新しい版。失敗のトーストは出さない）
        if (isMacPlatform()) {
          // ★V216b (A-130): 開き直す前に、エディタが開いていれば保存を待ち、未保存なら確かめる（ダウンロードの間に描いた分）。
          //  キャンセルなら開き直さない＝窓を閉じて「次に起動したときから新しい版」と知らせる
          if (editorOpen) await editor.waitForSave();
          if (editorOpen && editor.dirty && !(await confirmDialog(t("set.quit.dirty.msg")))) {
            close(null);
            toast(t("set.update.restartLater.toast"));
            return;
          }
          try {
            await invoke("restart_after_update");
          } catch (e) {
            logError("update", `restart failed: ${e}`);
            close(null);
          }
        }
      } catch (e) {
        if (!isMacPlatform()) await invoke("cancel_update_relaunch").catch(() => {}); // ★V230 (A-148): 印を残さない
        logError("update", `install failed: ${e}`);
        toast(t("set.update.failed.toast"));
        close(null);
      }
    });
    return box;
  });
}

/** 起動処理の**早い段階**で確認を投げる。`await` しない＝ここから先の起動処理は普通に進む。
 *  オフの人はここで何もしない＝**通信そのものが起きない**（握りつぶすのではない） */
function beginStartupUpdateCheck(): void {
  if (!updateCheckEnabled() || updateCheckRunning) return;
  updateCheckRunning = true;
  updateCheckPromise = runUpdateCheck("startup").finally(() => {
    updateCheckRunning = false;
  });
}

/**
 * 起動時の自動確認の**結果を出す**ほう。**`await` しない**で呼ぶこと。
 * 通信は `beginStartupUpdateCheck()` がとっくに始めているので、ここは待ち合わせるだけ。
 */
async function finishStartupUpdateCheck(): Promise<void> {
  const p = updateCheckPromise;
  if (!p) return;
  const up = await p;
  if (!up) return; // 最新・通信できない → **何も出さない**
  // 起動直後はオートセーブの復元ダイアログ等が出ていることがある。1回見て諦めると
  // ほぼ毎回出せなくなるので、静かになるまで**上限つきで**待つ。
  // 上限を過ぎても塞がっていたら（＝編集を始めている）**次の起動へ回す**（REQ §6-1）
  for (let waited = 0; updatePromptBlocked(); waited += UPDATE_QUIET_POLL_MS) {
    if (waited >= UPDATE_QUIET_WAIT_MS || updateDeclinedThisRun) return;
    await new Promise((r) => setTimeout(r, UPDATE_QUIET_POLL_MS));
  }
  if (updateDeclinedThisRun) return;
  await presentUpdate(up);
}

/** 初回だけ「起動時に更新を確認します（⚙ でオフにできます）」と伝える（REQ §6-3）。
 *  文言は ⚙ のトグルと**同じ2つのキー**を使う＝あとで ⚙ を開いたとき同じ文が見つかる */
async function updateNoticeOnce(): Promise<void> {
  if (settings.updateNoticeShown) return;
  settings.updateNoticeShown = true;
  invoke("save_settings", { settings }).catch(() => {});
  await modal((close) => {
    const box = document.createElement("div");
    box.innerHTML = `
      <p class="modal-msg"><b></b></p>
      <p class="hintline"></p>
      <div class="modal-actions"><button class="btn primary">OK</button></div>`;
    setIconLabel(box.querySelector("b") as HTMLElement, "update", t("set.update.check.label")); // V171: 🔄 → update
    (box.querySelector(".hintline") as HTMLElement).innerHTML = tHtml("set.update.check.hint"); // V171: 文中の {icon:gear}
    (box.querySelector("button") as HTMLElement).addEventListener("click", () => close(null));
    return box;
  });
}

/** V193 (A-95): Discord の表示を設定に合わせる（起動時・⚙ の切り替え・言語の切り替え）。
 *  **待たない・失敗は握りつぶす**——Rust 側はチャンネルに積むだけで、接続は専用のスレッドが持つ。
 *  渡すのは discordPresenceArgs の 2 つだけ（作品の情報を渡す口が無い・v193_smoke [S-1]） */
function syncDiscordPresence(): void {
  invoke("discord_presence_set", discordPresenceArgs(settings)).catch(() => {});
}

/** M7-2b: ⚙ 設定メニュー（エクスプローラー直結を廃止し、ここから各設定へ） */
async function openSettingsMenu() {
  await modal((close, onClose) => {
    const box = document.createElement("div");
    box.className = "settings-menu";
    const curMode = settings.display?.mode ?? "windowed";
    const curSize =
      settings.display?.size === "max"
        ? "max"
        : Array.isArray(settings.display?.size)
          ? settings.display!.size.join("x")
          : "1280x800";
    const ver = appInfoCache?.version ?? "?";
    // M11-24: プレビュー小窓は3ボタンの説明を並べ立てない（既定の一言だけ・詳細は各ボタンの title へ）
    box.innerHTML = `
      <p class="modal-msg"><b>${iconHtml("gear")} ${t("set.dialog.label")}</b></p>
      <div class="set-sec">
        <b>${iconHtml("language")} ${t("set.lang.label")}</b>
        <div class="oni" style="flex:1" id="set-lang">
          <button type="button" class="lv" data-lang="ja"></button>
          <button type="button" class="lv" data-lang="en"></button>
          <button type="button" class="lv" data-lang="es"></button>
          <button type="button" class="lv" data-lang="pt-BR"></button>
          <button type="button" class="lv" data-lang="ko"></button>
          <button type="button" class="lv" data-lang="zh-Hans"></button>
          <button type="button" class="lv" data-lang="zh-Hant"></button>
        </div>
        <p class="hintline">${t("set.lang.hint")}</p>
      </div>
      <div class="set-sec">
        <b>${iconHtml("log")} ${t("set.log.label")}</b>
        <button class="minibtn" id="set-log-open">${t("set.log.open.btn")}</button>
        <p class="hintline">${t("set.log.hint")}</p>
      </div>
      <div class="set-sec">
        <b>${iconHtml("folder")} ${t("set.libdir.label")}</b>
        <p class="modal-path" id="set-dir-path"></p>
        <button class="minibtn" id="set-dir">${t("set.libdir.btn")}</button>
        <!-- V154（穴⑥）: 上書き保存のたびに1つ前を控えとして残す＝**同じ作品の分だけ場所を使う**。
             黙って倍にすると「なぜか容量が減る」になるので、置き場所のすぐ下で一言だけ言う -->
        <p class="hintline">${t("set.libdir.backup.hint")}</p>
      </div>
      <!-- U-1: 起動時の更新確認。**畳まれた下ではなく上のほう**に置く——初回案内が
           「⚙ でオフにできます」と言うので、スクロールしないと見つからない位置だと嘘になる -->
      <div class="set-sec">
        <b>${iconHtml("update")} ${t("set.update.check.label")}</b>
        <div class="modal-field">
          <div class="sw2" id="set-update-sw"></div>
          <button class="minibtn" id="set-update-now">${t("set.update.checkNow.btn")}</button>
        </div>
        <p class="hintline">${tHtml("set.update.check.hint")}</p>
      </div>
      <!-- V193 (A-95): Discord のプレイ状況。更新確認のすぐ下＝**上のほう**に置く（V193b で初回の知らせを外した＝
           利用者がこの切り替えを知るのは ⚙ と README だけなので、スクロールしないと見つからない位置にしない） -->
      <div class="set-sec">
        <b>${iconHtml("play")} ${t("set.discord.label")}</b>
        <div class="modal-field"><div class="sw2" id="set-discord-sw"></div></div>
        <p class="hintline">${tHtml("set.discord.hint")}</p>
      </div>
      <div class="set-sec">
        <b>${iconHtml("display")} ${t("set.display.label")}</b>
        <div class="modal-field"><span>${t("set.display.mode.label")}</span>
          <div class="oni" style="flex:1" id="set-modes">
            <button type="button" class="lv" data-mode="windowed">${t("set.mode.windowed.btn")}</button>
            <button type="button" class="lv" data-mode="fullscreen">${t("set.mode.fullscreen.btn")}</button>
            <button type="button" class="lv" data-mode="borderless">${t("set.mode.borderless.btn")}</button>
          </div>
        </div>
        <div class="modal-field"><span>${t("set.display.size.label")}</span>
          <div class="oni" style="flex:1" id="set-sizes">
            <button type="button" class="lv" data-size="1280x800">1280×800</button>
            <button type="button" class="lv" data-size="1600x900">1600×900</button>
            <button type="button" class="lv" data-size="1920x1080">1920×1080</button>
            <button type="button" class="lv" data-size="max">${t("set.size.max.btn")}</button>
          </div>
        </div>
        <p class="hintline" id="set-size-hint">${t("set.size.hint")}</p>
      </div>
      <!-- V158 (C-3): 配色。🖥ディスプレイ設定の隣（2択・即時反映・再起動なし） -->
      <div class="set-sec">
        <b>${iconHtml("palette")} ${t("set.theme.label")}</b>
        <!-- 見出しが「配色」なので、行のラベルで同じ語を繰り返さない（表示言語の節と同じ作り） -->
        <div class="oni" id="set-theme">
          <button type="button" class="lv" data-theme="light">${t("set.theme.light.btn")}</button>
          <button type="button" class="lv" data-theme="dark">${t("set.theme.dark.btn")}</button>
        </div>
        <p class="hintline">${t("set.theme.hint")}</p>
      </div>
      <div class="set-sec">
        <b>${iconHtml("image")} ${t("set.minidock.label")}</b>
        <div class="modal-field"><span>${t("set.minidock.place.label")}</span>
          <div class="oni" style="flex:1" id="set-minidock">
            <button type="button" class="lv" data-dock="timeline">${t("set.minidock.timeline.btn")}</button>
            <button type="button" class="lv" data-dock="float">${t("set.minidock.float.btn")}</button>
            <button type="button" class="lv" data-dock="off">${t("set.minidock.off.btn")}</button>
          </div>
        </div>
        <!-- M11-24: 3ボタンの説明を並べ立てない。既定の一言だけ残し、詳細は各ボタンの title へ -->
        <p class="hintline">${t("set.minidock.hint")}</p>
      </div>
      <div class="set-sec">
        <b>${iconHtml("mouse")} ${t("set.cursor.label")}</b>
        <div class="modal-field"><span>${t("set.cursor.style.label")}</span>
          <div class="oni" style="flex:1" id="set-cursor-style">
            <button type="button" class="lv" data-cur="dot">${t("set.cursor.dot.btn")}</button>
            <button type="button" class="lv" data-cur="cross">${t("set.cursor.cross.btn")}</button>
            <button type="button" class="lv" data-cur="arrow">${t("set.cursor.arrow.btn")}</button>
          </div>
        </div>
        <div class="modal-field"><span>${t("set.cursor.guide.label")}</span>
          <div class="oni" style="flex:1" id="set-cursor-guide">
            <button type="button" class="lv" data-flag="ring">${t("set.cursor.ring.btn")}</button>
            <button type="button" class="lv" data-flag="cell">${t("set.cursor.cell.btn")}</button>
          </div>
        </div>
        <p class="hintline">${t("set.cursor.hint")}</p>
      </div>
      <!-- V151 (E-8): 「確認ダイアログ」節。オン=確認を出す。
           「次回から表示しない」で消した確認（消す/レイヤー削除/フォルダ削除）をここでいつでも戻せる。
           既存のコマ削除の確認（M13-2a A-4・settings.frameDeleteConfirm）は表示だけこの節へ統合（キーは既存のまま） -->
      <div class="set-sec">
        <b>${t("set.confirms.label")}</b>
        <div class="modal-field"><div class="sw2" id="set-conf-clearFrame"></div><span class="tog">${iconLabelHtml("clear", t("set.confirms.clearFrame.label"))}</span></div>
        <div class="modal-field"><div class="sw2" id="set-conf-layerDelete"></div><span class="tog">${t("set.confirms.layerDelete.label")}</span></div>
        <div class="modal-field"><div class="sw2" id="set-conf-folderDelete"></div><span class="tog">${t("set.confirms.folderDelete.label")}</span></div>
        <div class="modal-field"><div class="sw2" id="set-framedel-sw"></div><span class="tog">${iconLabelHtml("trash", t("set.frameDeleteConfirm.label"))}</span></div>
        <p class="hintline">${t("set.confirms.hint")}</p>
      </div>
      <!-- V198 (A-104 S-1): ギャラリーの案内（書き出しのあとの 1 行）。「確認ダイアログ」の**すぐ下**（Discord の節と同じ作り）。
           スイッチは 1 つ: 書き出しのあとの「次回から表示しない」を押すとオフに見え、オンに戻すとまた出る。
           ライブラリの「ギャラリー」ボタンはこの設定に関係なく出る -->
      <div class="set-sec">
        <b>${iconHtml("gallery")} ${t("set.galleryGuide.label")}</b>
        <div class="modal-field"><div class="sw2" id="set-gallery-sw"></div></div>
        <p class="hintline">${t("set.galleryGuide.hint")}</p>
      </div>
      <div class="set-sec">
        <b>${iconHtml("keyboard")} ${t("set.keys.label")}</b>
        <p class="modal-path" id="set-keys-cur"></p>
        <button class="minibtn" id="set-keys">${t("set.keys.btn")}</button>
      </div>
      <div class="set-sec">
        <button class="minibtn" id="set-guide">${iconLabelHtml("help", t("set.guide.btn"))}</button>
      </div>
      <div class="set-sec">
        <b>${t("set.about.label")}</b>
        <p class="modal-path">${t("set.about.version.label", { ver })}<br>${t("set.about.author.label")}&nbsp;&nbsp;X: @Arcana_Proxy</p>
        <div class="legal-note">
          <p>${t("set.legal.disclaimer.msg")}</p>
          <p>${t("set.legal.scope.msg")}</p>
          <p>${t("set.legal.trademark.msg")}</p>
          <p>${t("set.legal.privacy.msg")}</p>
          <p>${tHtml("set.legal.offline.msg")}</p>
          <p>${t("set.legal.license.msg")}</p>
          <p>${t("set.legal.contact.msg")}</p>
        </div>
        <p class="credits">${CREDITS.map((c) => escapeHtml(c)).join("<br>")}</p>
      </div>
      <div class="modal-actions">
        <button class="btn" id="set-quit">${iconLabelHtml("quit", t("set.quit.btn"))}</button>
        <span style="flex:1"></span>
        <button class="btn primary" id="set-close">${t("common.close.btn")}</button>
      </div>`;
    (box.querySelector("#set-dir-path") as HTMLElement).textContent =
      settings.libraryDir ?? t("set.libdir.unset.label");
    // M12-1b-2（R-2 案1）: ミニ収納の tooltip も属性ではなくプロパティで入れる
    for (const { dock, titleKey } of [
      { dock: "float", titleKey: "set.minidock.float.title" },
      { dock: "off", titleKey: "set.minidock.off.title" },
    ] as const) {
      const el = box.querySelector(`#set-minidock [data-dock="${dock}"]`) as HTMLElement | null;
      if (el) el.title = t(titleKey);
    }
    // M12-C: カーソルの2つのトグルも同じ作法（属性に埋めずプロパティで入れる）
    for (const { flag, titleKey } of [
      { flag: "ring", titleKey: "set.cursor.ring.title" },
      { flag: "cell", titleKey: "set.cursor.cell.title" },
    ] as const) {
      const el = box.querySelector(`#set-cursor-guide [data-flag="${flag}"]`) as HTMLElement | null;
      if (el) el.title = t(titleKey);
    }
    const syncButtons = () => {
      const mode = settings.display?.mode ?? "windowed";
      box.querySelectorAll("#set-modes .lv").forEach((b) =>
        b.classList.toggle("on", (b as HTMLElement).dataset.mode === mode)
      );
      const sizeKey =
        settings.display?.size === "max"
          ? "max"
          : Array.isArray(settings.display?.size)
            ? settings.display!.size.join("x")
            : "1280x800";
      const sizesEnabled = mode === "windowed";
      box.querySelectorAll("#set-sizes .lv").forEach((b) => {
        b.classList.toggle("on", sizesEnabled && (b as HTMLElement).dataset.size === sizeKey);
        (b as HTMLButtonElement).disabled = !sizesEnabled;
      });
      (box.querySelector("#set-size-hint") as HTMLElement).hidden = sizesEnabled;
    };
    void curMode;
    void curSize;
    syncButtons();
    // M7-2d: 適用に失敗したら設定を元へ戻してUI表示も実状態と同期（無言失敗の廃止）。
    // 保存は成功時のみ（効かないモードを永続化しない）
    const changeDisplay = async (next: DisplaySettings) => {
      const prev = settings.display;
      settings.display = next;
      const ok = await applyDisplaySettings(next, true);
      if (!ok) {
        settings.display = prev;
      } else {
        invoke("save_settings", { settings }).catch(() => {});
      }
      syncButtons();
    };
    box.querySelectorAll("#set-modes .lv").forEach((b) =>
      b.addEventListener("click", () => {
        const mode = (b as HTMLElement).dataset.mode as DisplaySettings["mode"];
        void changeDisplay({ ...(settings.display ?? {}), mode });
      })
    );
    box.querySelectorAll("#set-sizes .lv").forEach((b) =>
      b.addEventListener("click", () => {
        const key = (b as HTMLElement).dataset.size!;
        const size: DisplaySettings["size"] =
          key === "max" ? "max" : (key.split("x").map(Number) as [number, number]);
        void changeDisplay({ ...(settings.display ?? {}), mode: "windowed", size });
      })
    );
    // M11-18: ミニプレビューの置き場（収納／フロート）。押した瞬間に保存し、エディタが開いていれば即反映
    const syncMiniDock = () => {
      const dock = sanitizeMiniDock(settings.miniDock);
      box.querySelectorAll("#set-minidock .lv").forEach((b) =>
        b.classList.toggle("on", (b as HTMLElement).dataset.dock === dock)
      );
    };
    syncMiniDock();
    box.querySelectorAll("#set-minidock .lv").forEach((b) =>
      b.addEventListener("click", () => {
        settings.miniDock = sanitizeMiniDock((b as HTMLElement).dataset.dock);
        editor.restoreMiniDock(settings.miniDock);
        invoke("save_settings", { settings }).catch(() => {});
        syncMiniDock();
      })
    );
    // M12-C: カーソル。押した瞬間に保存し、エディタが開いていれば即反映（miniDock と同じ流儀）。
    // 輪とドット枠は独立した ON/OFF なので、3択の style とは別の行に分けている
    const syncCursor = () => {
      const cur = sanitizeCursor(settings.cursor);
      box.querySelectorAll("#set-cursor-style .lv").forEach((b) =>
        b.classList.toggle("on", (b as HTMLElement).dataset.cur === cur.style)
      );
      box.querySelectorAll("#set-cursor-guide .lv").forEach((b) => {
        const f = (b as HTMLElement).dataset.flag;
        b.classList.toggle("on", f === "ring" ? cur.ring : cur.cell);
      });
    };
    const saveCursor = (next: { style?: string; ring?: boolean; cell?: boolean }) => {
      settings.cursor = sanitizeCursor(next);
      editor.restoreCursor(settings.cursor);
      invoke("save_settings", { settings }).catch(() => {});
      syncCursor();
    };
    syncCursor();
    box.querySelectorAll("#set-cursor-style .lv").forEach((b) =>
      b.addEventListener("click", () => {
        const cur = sanitizeCursor(settings.cursor);
        saveCursor({ ...cur, style: (b as HTMLElement).dataset.cur });
      })
    );
    box.querySelectorAll("#set-cursor-guide .lv").forEach((b) =>
      b.addEventListener("click", () => {
        const cur = sanitizeCursor(settings.cursor);
        const f = (b as HTMLElement).dataset.flag;
        saveCursor(f === "ring" ? { ...cur, ring: !cur.ring } : { ...cur, cell: !cur.cell });
      })
    );
    // M12-2: 表示言語。押した瞬間に保存し、**再起動せずに**ホーム画面ごと作り直す。
    // 設定は ⚙（#lib-change-dir）＝**ホーム画面からしか開けない**ので、エディタの再描画は要らない。
    // M12-3: 辞書が5言語そろったので5つとも出す（M12-2 で「ja / en の2つだけ」にしていたのは、
    // 選べるのに英語が出る＝不具合に見えるのを避けるため。その理由はもう無い）。LANGS は元から5言語
    // 言語名は**その言語の自称**をそのまま出す。全ての言語で同じ並び・同じ文字にする
    //（間違って知らない言語にしてしまった人が、自分の言語を見つけて戻れる必要がある）。
    // 文字はテンプレートに埋めずプロパティで入れる（M12-1b-2 の R-2 案1 と同じ作法）
    // M12-3: 5言語。**1行のまま**にしている（`i18n-exempt` は行単位なので、折り返すと
    // 日本語 と 한국어 が載る行それぞれに目印が要る＝付け忘れの事故が起きる）
    // L-2: 6言語目に简体中文（部分辞書。訳が届いていないキーは英語で出る）。
    // 「简体中文」も漢字＝検査5 に当たるので、**この行から出さない**（上と同じ理由）
    // V152: 7言語目に繁體中文（台湾準拠）。**この1行のまま**保つこと（折り返すと検査5 が落ちる）
    const LANG_NAMES: Record<string, string> = { ja: "日本語", en: "English", es: "Español", "pt-BR": "Português (BR)", ko: "한국어", "zh-Hans": "简体中文", "zh-Hant": "繁體中文" }; // i18n-exempt: 言語名は自称のまま（REQ_M12_2 §2-b）
    // M18 (L-3): 翻訳が届くまで隠す言語（HIDDEN_LANGS・i18n/index.ts の定数1つ）は**一覧から外すだけ**。
    // テンプレートのボタンはそのまま残し、ここで DOM から取り除く（辞書・LANGS・フォールバック・検査は不変。
    // settings.lang に隠した言語が残っていても getLang() はそのまま＝一覧に押された表示が無いだけで動作は従来どおり）
    box.querySelectorAll("#set-lang .lv").forEach((b) => {
      const l = (b as HTMLElement).dataset.lang ?? "";
      if ((HIDDEN_LANGS as ReadonlySet<string>).has(l)) {
        b.remove();
        return;
      }
      (b as HTMLElement).textContent = LANG_NAMES[l] ?? l;
    });
    // V158 (C-3): 配色の切り替え。**押した瞬間に効く**（再起動しない）。
    // 画面を作り直す必要も無い——`<html>` の data-theme を替えると CSS 変数がまとめて入れ替わる
    const syncTheme = () => {
      const cur = sanitizeTheme(settings.theme);
      box.querySelectorAll("#set-theme .lv").forEach((b) =>
        b.classList.toggle("on", (b as HTMLElement).dataset.theme === cur)
      );
    };
    syncTheme();
    box.querySelectorAll("#set-theme .lv").forEach((b) =>
      b.addEventListener("click", () => {
        const v = sanitizeTheme((b as HTMLElement).dataset.theme);
        if (v === sanitizeTheme(settings.theme)) return;
        settings.theme = v;
        applyTheme(v);
        syncTheme();
        invoke("save_settings", { settings }).catch(() => {});
        // canvas に描いている UI（波形・変形の枠・トーンのスウォッチ）は
        // 覚えた色で描かれているので、開いていれば描き直させる
        editor.refreshThemeColors();
      })
    );
    const syncLang = () => {
      const cur = getLang();
      box.querySelectorAll("#set-lang .lv").forEach((b) =>
        b.classList.toggle("on", (b as HTMLElement).dataset.lang === cur)
      );
    };
    syncLang();
    box.querySelectorAll("#set-lang .lv").forEach((b) =>
      b.addEventListener("click", async () => {
        const l = sanitizeLang((b as HTMLElement).dataset.lang);
        if (!l || l === getLang()) return;
        setLang(l);
        settings.lang = l;
        invoke("save_settings", { settings }).catch(() => {});
        syncDiscordPresence(); // V193: Discord の 1 文も新しい言語で出し直す（オフなら何もしない）
        applyI18n(document); // index.html の静的 DOM（data-i18n / -title / -placeholder）
        applyIcons(document); // V171: applyI18n が textContent を書いたあとに data-icon の SVG を差し直す
        close(null);
        // ホームを作り直す（アルバム一覧・ヘッダ・空状態）。ライブラリ未設定なら空状態を出し直す
        if (settings.libraryDir) await library.mount(settings.libraryDir, libraryCallbacks);
        else showMissingLibraryState();
        void openSettingsMenu(); // 同じ場所を開き直す（スクロールは先頭でよい）
      })
    );
    // V154b (W-10): ログのフォルダを開く。**パスは Rust 側だけが知っている**
    //（画面に出すと利用者名が見えてしまう。開くだけならその必要が無い）
    (box.querySelector("#set-log-open") as HTMLElement).addEventListener("click", () => {
      invoke("open_log_folder").catch((e) => toast(t("set.log.failed.toast", { err: errText(e) })));
    });
    (box.querySelector("#set-dir") as HTMLElement).addEventListener("click", async () => {
      close(null);
      if (await chooseLibraryDir()) {
        await library.mount(settings.libraryDir!, libraryCallbacks);
        toast(t("lib.dirChanged.toast", { dir: settings.libraryDir }));
      }
    });
    // U-1: 起動時の更新確認のトグル（`#ex-whitebg` と同じ `.sw2` の作法）。
    // **オフにしても他の機能は一切制限しない**（`COLLAB_PROTOCOL` §1-b 条件1 の義務）ので、
    // ここでやることは「settings に覚える」だけ。オフのときは起動時に `check()` を呼ばない
    {
      const sw = box.querySelector("#set-update-sw") as HTMLElement;
      const syncSw = () => sw.classList.toggle("on", updateCheckEnabled());
      syncSw();
      sw.addEventListener("click", () => {
        settings.updateCheck = !updateCheckEnabled();
        syncSw();
        invoke("save_settings", { settings }).catch(() => {});
      });
      // オフの人でも自分で確認できる逃げ道。結果はトースト（z-index 200 ＝ ⚙ の上に出る）で、
      // 見つかったときだけ ⚙ を閉じて更新ダイアログへ進む
      const nowBtn = box.querySelector("#set-update-now") as HTMLButtonElement;
      nowBtn.addEventListener("click", async () => {
        if (updateCheckRunning) return;
        nowBtn.disabled = true;
        try {
          const up = await runUpdateCheck("manual");
          if (!up) {
            toast(t("set.update.latest.toast"));
            return;
          }
          close(null);
          await presentUpdate(up);
        } finally {
          nowBtn.disabled = false;
        }
      });
    }
    // V193 (A-95): Discord のプレイ状況のトグル（`#set-update-sw` と同じ `.sw2` の作法・既定オン）。
    // 押したその場で出す／消す（再起動なし）。**オフにしても他の機能は一切制限しない**（§1-b 例外 2 の義務）
    {
      const sw = box.querySelector("#set-discord-sw") as HTMLElement;
      const syncSw = () => sw.classList.toggle("on", discordPresenceEnabled(settings));
      syncSw();
      sw.addEventListener("click", () => {
        settings.discordPresence = !discordPresenceEnabled(settings);
        syncSw();
        invoke("save_settings", { settings }).catch(() => {});
        syncDiscordPresence();
      });
    }
    // M13-2a (A-4): コマ削除の確認トグル（`#set-update-sw` と同じ `.sw2` の作法・既定オン）。
    // エディタはライブラリ画面からしか開けないので、ここで settings に覚えるだけで次の mount から効く
    {
      const sw = box.querySelector("#set-framedel-sw") as HTMLElement;
      sw.title = t("set.frameDeleteConfirm.hint"); // V151: 節の統合でヒント行→title へ（キーは既存のまま）
      const on = () => settings.frameDeleteConfirm !== false;
      sw.classList.toggle("on", on());
      sw.addEventListener("click", () => {
        settings.frameDeleteConfirm = !on();
        sw.classList.toggle("on", on());
        invoke("save_settings", { settings }).catch(() => {});
      });
    }
    // V151 (E-8): 「次回から表示しない」にした3確認の戻し口。オン=確認を出す（hiddenConfirms に無い）。
    // 同じく settings に覚えるだけで次の mount（restoreHiddenConfirms）から効く
    for (const id of ["clearFrame", "layerDelete", "folderDelete"] as const) {
      const sw = box.querySelector(`#set-conf-${id}`) as HTMLElement;
      const hidden = () => (settings.hiddenConfirms ?? []).includes(id);
      sw.classList.toggle("on", !hidden());
      sw.addEventListener("click", () => {
        const cur = new Set(settings.hiddenConfirms ?? []);
        if (hidden()) cur.delete(id);
        else cur.add(id);
        settings.hiddenConfirms = [...cur];
        sw.classList.toggle("on", !hidden());
        invoke("save_settings", { settings }).catch(() => {});
      });
    }
    // V198 (A-104 S-1): ギャラリーの案内のスイッチ（`.sw2` の作法・既定オン）。見た目は「いま案内が出るか」。
    // オフ→オンで書き出しのあとの「次回から表示しない」も解く（要件 A-4）。E-1 のボタンには関係しない
    {
      const sw = box.querySelector("#set-gallery-sw") as HTMLElement;
      const syncSw = () => sw.classList.toggle("on", galleryGuideShown(settings));
      syncSw();
      sw.addEventListener("click", () => {
        toggleGalleryGuide(settings);
        syncSw();
        invoke("save_settings", { settings }).catch(() => {});
      });
    }
    (box.querySelector("#set-keys-cur") as HTMLElement).textContent =
      t("set.keys.current.label", { name: presetName(activePreset(keys)) });
    (box.querySelector("#set-keys") as HTMLElement).addEventListener("click", () => {
      close(null);
      void openKeymapSettings();
    });
    (box.querySelector("#set-guide") as HTMLElement).addEventListener("click", () => {
      close(null);
      void startGuideFlow(true);
    });
    (box.querySelector("#set-quit") as HTMLElement).addEventListener("click", async () => {
      // V161 (A): 飛行中の保存があれば待つ（要件: 閉じるは保存完了を待つ。中央表示はエディタ側が出す）
      if (editorOpen) await editor.waitForSave();
      if (editorOpen && editor.dirty) {
        const ok = await confirmDialog(
          t("set.quit.dirty.msg")
        );
        if (!ok) return;
      }
      close(null);
      try {
        await getCurrentWindow().close();
      } catch {
        window.close();
      }
    });
    (box.querySelector("#set-close") as HTMLElement).addEventListener("click", () =>
      close(null)
    );
    // Esc で閉じる（外クリックは modal() 既存挙動）
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    // M11-10: 閉じ方によらず必ず外す（ボタンや背景タップで閉じたときに残っていた）
    onClose(() => window.removeEventListener("keydown", onKey, true));
    return box;
  });
}

// ---------------- M11-10: ショートカットの設定画面 ----------------

/** いま選んでいるプリセット（組み込みは編集不可） */
function currentPreset(): Preset {
  return activePreset(keys);
}

/** 組み込みを選んでいる状態で編集しようとしたときの入口。編集できる状態になったら true。
 *
 *  ★V165 (D-3): **確認を挟まずに、その場で複製して編集を続けさせる。**
 *   以前はここで「『◯◯』は組み込みのため編集できません。複製して編集しますか？」を出していた。
 *   利用者は「このキーを変えたい」だけなのに、**やりたいことの前に意味の分からない一手間**が
 *   入る（意見シート#1「設定方法が難しくてあまり使えていない」の最有力候補）。
 *   複製は取り消せる（作った組み合わせは「削除」で消せる・組み込みは元のまま残る）ので、
 *   先に進めて**事後に知らせる**ほうが手数も迷いも少ない。
 *   ※ 複製そのものが失敗する場合（上限に達している）は `duplicateCurrentPreset` が理由を出す。 */
async function ensureEditablePreset(): Promise<boolean> {
  const cur = currentPreset();
  if (!cur.builtin) return true;
  const from = presetName(cur);
  if (!(await duplicateCurrentPreset())) return false;
  // 事後の知らせ: 何が起きたか・元は無事か・どう戻すかが1文で分かるように
  toast(t("keys.preset.autoCopied.toast", { from, to: presetName(currentPreset()) }));
  return true;
}

/** 今のプリセットを複製して、それを有効にする */
async function duplicateCurrentPreset(): Promise<boolean> {
  if (keys.presets.length >= MAX_USER_PRESETS) {
    await confirmDialog(
      t("keys.preset.max.msg", { max: MAX_USER_PRESETS })
    );
    return false;
  }
  const cur = currentPreset();
  const id = newPresetId(keys.presets);
  const name = nextPresetName([...BUILTIN_PRESETS, ...keys.presets]);
  keys.presets.push({ id, name, bindings: structuredClone(cur.bindings) });
  keys.activeId = id;
  applyKeys();
  saveKeys();
  return true;
}

/** 次に押されたキーの組み合わせを1つ受け取る（Escape で取消＝null）。
 *  戻り値の `cancel` を呼ぶと**待ちを打ち切ってリスナーを外す**（画面を閉じたときに必ず呼ぶこと。
 *  外し忘れると、閉じたあとの打鍵を capture で食べてしまう） */
function captureKey(): { promise: Promise<KeyBinding | null>; cancel: () => void } {
  let cancel = () => {};
  const promise = new Promise<KeyBinding | null>((resolve) => {
    const finish = (v: KeyBinding | null) => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKeyUp, true); // V165 (D-4)
      window.removeEventListener("blur", onBlur); // V165 (D-4)
      window.removeEventListener("pointerdown", onPointer, true);
      resolve(v);
    };
    // V165 (D-4): 立っている単体タップの候補（keydown の時刻）。keyup で使う
    let tapCand: { key: TapMod; at: number } | null = null;
    const onKey = (e: KeyboardEvent) => {
      // 修飾キー単体は待ち続ける（Ctrl だけ押した状態で確定させない）
      // ——★この行は**消さない**。ここで確定させると Ctrl が先に決まって
      //   Ctrl+○○ が一切割り当てられなくなる（V165 D-4 の設計の前提）。
      //   V165: 代わりに「**離したとき**の道」を下の onKeyUp に足した
      if (e.key === "Control" || e.key === "Shift" || e.key === "Alt" || e.key === "Meta") {
        // 単体タップの候補を立てる（Windows の Meta は割り当てられないので候補にしない）。
        // V181 (G-1): Mac の ⌘ の単押しは Control のタップとして取る（実行側と同じ `tapModOf`）。
        // 押しっぱなし（repeat）・2つ目の修飾キーは候補を壊す＝組み合わせとして扱う。
        // V183 (A-82): ほかの修飾キーが押されている間に押した修飾キーも候補にしない（イベントのフラグで見る）。
        //   判定は実行側（ModTapWatcher.down）と同じ `tapCandidateOf`＝取れる操作と発動する操作が食い違わない
        const tk = tapCandidateOf(e.key, { repeat: e.repeat, pending: tapCand !== null, mods: e });
        tapCand = tk ? { key: tk, at: performance.now() } : null;
        return;
      }
      tapCand = null; // 他のキーが来た＝組み合わせ（この直後 finish するので実質は保険）
      e.preventDefault();
      e.stopPropagation();
      finish(e.code === "Escape" ? null : bindingFromEvent(e));
    };
    // ★V165 (D-4): 修飾キーを**単独で押してすぐ離した**ら、そのタップを割り当てとして受ける。
    //  組み合わせ（Ctrl+S 等）は上の onKey が S の keydown で確定済み＝ここへは来ない。
    //  つまり両方の取り方が同じ画面で両立する（要件 D-4）
    const onKeyUp = (e: KeyboardEvent) => {
      const cand = tapCand;
      tapCand = null;
      const tk = tapModOf(e.key); // V181: Mac の ⌘ は Control（押したときと同じ畳み方）
      if (!cand || !tk || cand.key !== tk) return;
      if (performance.now() - cand.at > MOD_TAP_MS) return; // 長押しは受けない（実行側と同じ値）
      e.preventDefault();
      e.stopPropagation();
      finish({ code: "", tap: cand.key });
    };
    // M16 (K-4): 修飾キー＋クリックも取る。**素の左クリック（無修飾 button=0）は待ち続ける**
    //（描画と衝突するので割り当て不可＝そのクリックは素通しさせて「変更」を続けられる）。
    // Win（meta）＋クリックも登録不可なので待ち続ける。
    // V181 (G-1): Mac の ⌘＋クリックは Ctrl＋クリックとして取る（`primaryMod`・保存の形は ctrl: true）
    const onPointer = (e: PointerEvent) => {
      tapCand = null; // V165 (D-4): クリックが挟まったら単体タップではない
      const mods = primaryMod(e) || e.altKey || e.shiftKey;
      if (unfoldedMeta(e)) return; // Win は登録できない（Mac の ⌘ は Ctrl に畳んだのでここに来ない）
      if (e.button === 0 && !mods) return; // 素の左クリックは割り当て不可（待機継続）
      e.preventDefault();
      e.stopPropagation();
      finish(bindingFromPointer(e));
    };
    // V165（独立レビューの指摘⑥）: 割り当て待ちの最中にフォーカスが移ったら候補を捨てる
    //（Alt+Tab・リモートデスクトップ・スクリーンキーボードで、戻ってきた瞬間に
    //  「Alt のタップ」として拾ってしまうのを防ぐ。実行側の blur と同じ考え方）
    const onBlur = () => {
      tapCand = null;
    };
    cancel = () => finish(null);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKeyUp, true); // V165 (D-4)
    window.addEventListener("blur", onBlur); // V165 (D-4)
    window.addEventListener("pointerdown", onPointer, true);
  });
  return { promise, cancel };
}

async function openKeymapSettings() {
  await modal((close, onClose) => {
    const box = document.createElement("div");
    box.className = "settings-menu keymap-menu";
    box.innerHTML = `
      <p class="modal-msg"><b>${iconHtml("keyboard")} ${t("keys.dialog.title")}</b></p>
      <div class="set-sec">
        <div class="modal-field"><span>${t("keys.preset.label")}</span>
          <select id="km-preset" style="flex:1"></select>
        </div>
        <div class="km-ops">
          <button class="minibtn" id="km-dup">${t("keys.preset.duplicate.btn")}</button>
          <button class="minibtn" id="km-rename">${t("keys.preset.rename.btn")}</button>
          <button class="minibtn danger" id="km-del">${t("keys.preset.delete.btn")}</button>
        </div>
        <p class="hintline" id="km-note"></p>
        <!-- V165 (D-4): 単体タップは**知らなければ絶対に見つからない**操作なので、
             設定画面に1行だけ常設する（この回の趣旨＝見つかること） -->
        <p class="hintline" id="km-tapnote"></p>
      </div>
      <div class="km-list" id="km-list"></div>
      <div class="modal-actions">
        <span style="flex:1"></span>
        <button class="btn primary" id="km-close">${t("keys.dialog.close.btn")}</button>
      </div>`;
    const listEl = box.querySelector("#km-list") as HTMLElement;
    const selEl = box.querySelector("#km-preset") as HTMLSelectElement;
    const noteEl = box.querySelector("#km-note") as HTMLElement;
    let capturing = false;
    /** キー入力待ちを打ち切る関数（画面を閉じるときに必ず呼ぶ） */
    let cancelCapture: (() => void) | null = null;

    const render = () => {
      const cur = currentPreset();
      const all = [...BUILTIN_PRESETS, ...keys.presets];
      selEl.innerHTML = all
        .map(
          (p) =>
            `<option value="${escapeHtml(p.id)}"${p.id === cur.id ? " selected" : ""}>${escapeHtml(presetName(p))}${p.builtin ? t("keys.preset.builtinSuffix.label") : ""}</option>`
        )
        .join("");
      noteEl.textContent = cur.builtin
        ? t("keys.preset.builtin.hint")
        : t("keys.assign.hint");
      // V165 (D-4): 単体タップの案内（プリセットの種類によらず同じ）
      (box.querySelector("#km-tapnote") as HTMLElement).textContent = t("keys.tap.msg");
      (box.querySelector("#km-rename") as HTMLButtonElement).disabled = !!cur.builtin;
      (box.querySelector("#km-del") as HTMLButtonElement).disabled = !!cur.builtin;
      listEl.innerHTML = "";
      for (const group of COMMAND_GROUPS) {
        const h = document.createElement("div");
        h.className = "km-group";
        h.textContent = t(group.labelKey);
        listEl.appendChild(h);
        // M11-15: 「道具」グループには巡回の説明を常設する（作者指定）
        // M11-24: 1行に縮め、例と仕組みは title へ逃がす
        // M12-1c-1: 判定は**識別子** group.id（表示名 t(group.labelKey) とは別物）。
        // 以前は表示名と識別子が同じ日本語で、訳した瞬間に判定が壊れる形だった
        if (group.id === TOOL_GROUP) {
          const p = document.createElement("p");
          p.className = "hintline km-cycle-note";
          p.textContent = t("keys.toolCycle.hint");
          p.title =
            t("keys.toolCycle.title");
          listEl.appendChild(p);
        }
        for (const c of COMMANDS.filter((x) => x.group === group.id)) {
          const b = cur.bindings[c.id as CommandId];
          const row = document.createElement("div");
          row.className = "km-row";
          row.dataset.cmd = c.id;
          const label = keyLabel(b);
          // M11-15: 同じキーを共有している道具の行は、それと分かるように印を付ける
          const mates = sharedToolMates(cur, c.id as CommandId);
          const shared = mates.length > 0;
          if (shared) row.classList.add("km-shared");
          const mateNames = mates.map(commandLabel).join(t("keys.row.mates.separator.label"));
          // ★V167 (K-2): **すでに二重になっている設定**に印を出す。
          //  K-1 はこれから登録するものを断るだけなので、**いま二重の人は救われない**
          //  （作者の設定がまさにこれだった）。⚠ 黙って外さない——理由と直し方を出すだけ
          const clashes = modifierClashMates(cur, c.id as CommandId);
          const clashed = clashes.length > 0;
          if (clashed) row.classList.add("km-clash");
          const clashMod = clashed
            ? modifierClash(b as KeyBinding, cur.bindings[clashes[0]] as KeyBinding)
            : null;
          const clashNames = clashes.map(commandLabel).join(t("keys.row.mates.separator.label"));
          const note = (c as { noteKey?: string }).noteKey;
          row.innerHTML = `
            <span class="km-name">${escapeHtml(commandLabel(c.id))}${
              note ? `<em>${escapeHtml(t(note))}</em>` : ""
            }${shared ? `<em class="km-shared-note">${iconHtml("loop")} ${t("keys.row.sharedMates.label", { names: escapeHtml(mateNames) })}</em>` : ""}${
              clashed
                ? `<em class="km-clash-note">${iconHtml("warn")} ${escapeHtml(
                    t("keys.row.clash.msg", {
                      mod: clashMod ? modLabel(clashMod) : "",
                      names: clashNames,
                    })
                  )}</em>`
                : ""
            }</span>
            <span class="km-key${label ? "" : " none"}">${escapeHtml(label || t("keys.row.unassigned.label"))}${shared ? " " + iconHtml("loop") : ""}${clashed ? " " + iconHtml("warn") : ""}</span>
            <button class="minibtn km-set">${t("keys.row.set.btn")}</button>
            <button class="minibtn km-clr"${label ? "" : " disabled"}>${t("keys.row.clear.btn")}</button>`;
          listEl.appendChild(row);
        }
      }
    };

    const setBinding = async (cmd: CommandId, b: KeyBinding | null) => {
      // 予約キーは**プリセットに関係なく**断る（複製へ誘導する前に判定する。
      // でないと「複製しますか？→ はい →（複製された）→ でもそのキーは使えません」になる）
      if (b) {
        const reserved = reservedReason(b.code);
        if (reserved) {
          await confirmDialog(reserved);
          render();
          return;
        }
        // V165 (D-4・独立レビューの指摘④): 「押している間だけ」の操作は単体タップに割り当てられない
        //（離した瞬間に発動する仕組みなので、押しっぱなしの意味を持てない）。**複製の前に断る**
        if (b.tap && isHoldOnlyCommand(cmd)) {
          await confirmDialog(t("keys.tap.holdOnly.msg", { cmd: commandLabel(cmd) }));
          render();
          return;
        }
      }
      // ★V165（独立レビューの指摘②）: **衝突の確認は複製より先**。あとにすると、
      //  「置き換えますか？→ いいえ」で何も変えなかったのに**あなた用の組み合わせだけが残る**
      //  （「勝手に作られた」に見える）。組み込みと複製は中身が同じなので、
      //  衝突は複製前の実体で判定して構わない
      let conflict: CommandId | null = null;
      // V167（独立レビューの指摘・低）: 取り合いの相手は複数あり得るので、消す相手をここで覚える
      let clashAll: CommandId[] = [];
      if (b) {
        // M11-15: 道具どうしは衝突ではなく**共存**（同キー巡回）。findConflict は道具どうしなら null
        conflict = findConflict(currentPreset(), b, cmd);
        if (conflict) {
          // ★V167 (K-1): **同じ修飾キーの取り合い**は、字面が違うので従来の文言では
          //  「なぜ駄目か」が分からない（「Alt（タップ）」と「Alt＋クリック」は別の文字列）。
          //  取り合いのときだけ、**何が起きるか**を書いた文面に差し替える。
          //  流れ（置き換えますか？→はい で片方を消す）は従来のまま＝新しい断り方を作らない
          const other = currentPreset().bindings[conflict];
          const clash = other ? modifierClash(b, other as KeyBinding) : null;
          if (clash) {
            // ★独立レビューの指摘（低）: 取り合う相手は**1つとは限らない**。
            //  古い設定に `Alt（タップ）` と `Alt＋左クリック` と `Alt＋右クリック` が
            //  同居していると、1つ消しただけでは**直ったように見えて取り合いが残る**。
            //  取り合いのときは**相手を全部**挙げて、全部消す
            clashAll = modifierClashPartners(currentPreset(), b, cmd);
          }
          const msg = clash
            ? t("keys.conflict.modifier.msg", {
                mod: modLabel(clash),
                cmd: clashAll.map(commandLabel).join(t("keys.row.mates.separator.label")),
                otherKey: clashAll
                  .map((id) => keyLabel(currentPreset().bindings[id]))
                  .join(t("keys.row.mates.separator.label")),
                key: keyLabel(b),
              })
            : t("keys.conflict.replace.msg", { key: keyLabel(b), cmd: commandLabel(conflict) });
          const ok = await confirmDialog(msg);
          if (!ok) {
            render();
            return;
          }
        }
      }
      if (!(await ensureEditablePreset())) {
        render();
        return;
      }
      const cur = currentPreset(); // 複製後の実体を取り直す
      if (b) {
        // V167: 取り合いは**全部**消す（1つだけ消すと取り合いが残る）。それ以外は従来どおり1つ
        if (clashAll.length) for (const id of clashAll) delete cur.bindings[id];
        else if (conflict) delete cur.bindings[conflict];
        cur.bindings[cmd] = b;
        // 道具どうしで同キーになったときは、置き換えではなく巡回の案内を出す（共存済み）
        const mates = sharedToolMates(cur, cmd);
        if (mates.length) {
          const names = [cmd, ...mates]
            .sort(
              (x, y) =>
                COMMANDS.findIndex((c) => c.id === x) - COMMANDS.findIndex((c) => c.id === y)
            )
            .map(commandLabel)
            .join(t("keys.toolCycle.arrow.label"));
          toast(t("keys.toolCycle.toast", { key: keyLabel(b), names }));
        }
        // M11-15: Backspace など「条件つきで先に別の動作が走るキー」の案内
        const caveat = bindingCaveat(b.code);
        if (caveat) toast(caveat);
      } else {
        delete cur.bindings[cmd];
      }
      applyKeys();
      saveKeys();
      render();
    };

    listEl.addEventListener("click", (ev) => {
      const el = ev.target as HTMLElement;
      const row = el.closest(".km-row") as HTMLElement | null;
      if (!row) return;
      const cmd = row.dataset.cmd as CommandId;
      if (el.classList.contains("km-clr")) {
        void setBinding(cmd, null);
        return;
      }
      if (!el.classList.contains("km-set") || capturing) return;
      capturing = true;
      const keyEl = row.querySelector(".km-key") as HTMLElement;
      const prev = keyEl.textContent;
      keyEl.textContent = t("keys.capture.waiting.hint");
      keyEl.classList.add("waiting");
      const cap = captureKey();
      cancelCapture = cap.cancel;
      void cap.promise.then(async (b) => {
        cancelCapture = null;
        capturing = false;
        keyEl.classList.remove("waiting");
        if (!b) {
          keyEl.textContent = prev;
          return;
        }
        await setBinding(cmd, b);
      });
    });

    selEl.addEventListener("change", () => {
      keys.activeId = selEl.value;
      applyKeys();
      saveKeys();
      render();
    });
    (box.querySelector("#km-dup") as HTMLElement).addEventListener("click", () => {
      void duplicateCurrentPreset().then((ok) => {
        if (ok) render();
      });
    });
    (box.querySelector("#km-rename") as HTMLElement).addEventListener("click", () => {
      const cur = currentPreset();
      if (cur.builtin) return;
      void promptDialog(t("keys.preset.rename.label"), cur.name).then((v) => {
        if (!v) return;
        cur.name = v.slice(0, 40);
        saveKeys();
        render();
      });
    });
    (box.querySelector("#km-del") as HTMLElement).addEventListener("click", () => {
      const cur = currentPreset();
      if (cur.builtin) return;
      void confirmDialog(t("keys.preset.delete.msg", { name: cur.name })).then((ok) => {
        if (!ok) return;
        keys.presets = keys.presets.filter((p) => p.id !== cur.id);
        keys.activeId = "standard";
        applyKeys();
        saveKeys();
        render();
      });
    });
    (box.querySelector("#km-close") as HTMLElement).addEventListener("click", () => close(null));
    // 設定画面自体のキー操作は割り当ての対象外として常に効く（キー取得中は取得側が優先）
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !capturing) {
        e.stopPropagation();
        close(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    // **どの閉じ方でも**キー入力待ちと Escape 監視を必ず外す（閉じたあとの打鍵を食べないように）
    onClose(() => {
      cancelCapture?.();
      cancelCapture = null;
      capturing = false;
      window.removeEventListener("keydown", onKey, true);
    });
    render();
    return box;
  });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// ---------------- M7-2: 初回ガイド ----------------

/** ガイド本編（中立文言・M7-1準拠。対象が無い画面では文字のみで成立） */
function guideSteps(): GuideStep[] {
  return [
    {
      title: t("guide.welcome.label"),
      text: t("guide.welcome.msg"),
    },
    {
      title: t("guide.libDir.label"),
      text: t("guide.libDir.msg"),
      target: "#lib-change-dir",
    },
    {
      title: t("guide.import.label"),
      text: t("guide.import.msg"),
      target: "#lib-import",
    },
    {
      title: t("guide.edit.label"),
      text: t("guide.edit.msg"),
      target: "#shelf-grid",
    },
    {
      title: t("guide.export.label"),
      text: t("guide.export.msg"),
      target: "#stage-meta .chip.export",
    },
    // V151 (③): v1.4〜v1.5 系で増えた主要機能の紹介（target なし＝中央表示。既存5ステップの後ろに1節）
    // V198 (A-104 E-3): 先頭にギャラリーの 1 文（新しいステップは作らない）。別のキーにして改行でつなぐ＝
    // 既存の guide.recent.msg は 7 言語とも 1 文字も変えない（吹き出しの文は white-space: pre-line）。
    // 出るのは初回ガイド（guideDone が無い）と ⚙ からの見直しだけ＝今までと同じ（版を上げた人に出す仕組みは作らない）
    {
      title: t("guide.recent.label"),
      text: t("guide.recent.gallery.msg") + "\n" + t("guide.recent.msg"),
    },
  ];
}

let guideRunning = false;

/** ガイド再生（manual=設定メニューからの再表示）。完了/スキップで guideDone を保存 */
async function startGuideFlow(manual: boolean) {
  if (guideRunning) return;
  guideRunning = true;
  try {
    await runGuide(guideSteps());
  } finally {
    guideRunning = false;
  }
  if (!settings.guideDone) {
    settings.guideDone = true;
    invoke("save_settings", { settings }).catch(() => {});
  }
  void manual;
}

// ---------------- 起動 ----------------

async function chooseLibraryDir(): Promise<boolean> {
  // M10-6: ここが無防備だと、失敗が「ボタンが効かない」としか見えず詰む。
  // ダイアログの失敗と設定保存の失敗は別物なので、catch も分ける。
  let dir: string | string[] | null;
  try {
    dir = await open({
      directory: true,
      multiple: false,
      title: t("lib.chooseDir.label"),
    });
  } catch (e) {
    logError("library", t("err.log.chooseDir.msg", { err: e }));
    toast(t("err.library.chooseDir.toast", { err: errText(e) }));
    return false;
  }
  if (!dir || typeof dir !== "string") return false;
  settings.libraryDir = dir;
  try {
    await invoke("save_settings", { settings });
  } catch (e) {
    // 保存だけ失敗した場合、settings.libraryDir は**戻さない**。
    // 戻すとようこそ画面から先に進めなくなる（＝詰む）。
    // このセッションは動くが次回起動時に選び直しになる、と伝えるだけにする。
    logError("library", t("err.log.settingsSave.msg", { err: e }));
    toast(t("err.settings.save.toast", { err: errText(e) }));
  }
  return true;
}

async function firstRunGate(): Promise<void> {
  while (!settings.libraryDir) {
    await modal((close) => {
      const box = document.createElement("div");
      // M12-1a: 本文は2文が <br> で並ぶ。辞書では1キー（改行 \n）にして、ここで <br> に変える
      box.innerHTML = `
        <p class="modal-msg"><b>${t("lib.firstRun.label")}</b><br>
        ${t("lib.firstRun.msg").split("\n").join("<br>")}</p>
        <div class="modal-actions"><button class="btn primary">${iconLabelHtml("folder", t("lib.firstRun.chooseDir.btn"))}</button></div>`;
      (box.querySelector("button") as HTMLElement).addEventListener("click", async () => {
        if (await chooseLibraryDir()) close(true);
      });
      return box;
    });
  }
}

/** M10-14: ドロップされた .memoanima/.animemo の受け取り方を選ぶ（複数でもダイアログは1回） */
function projectDropDialog(paths: string[]): Promise<"import" | "edit" | null> {
  const fname = paths[0].split(/[\\/]/).pop() ?? paths[0];
  const msg =
    paths.length === 1
      ? t("lib.drop.one.msg", { fname })
      : t("lib.drop.many.msg", { count: paths.length });
  return modal((close) => {
    const box = document.createElement("div");
    box.innerHTML = `<p class="modal-msg"></p>
      <div class="modal-actions">
        <button class="btn primary" data-v="import">${iconLabelHtml("import", t("lib.drop.import.btn"))}</button>
        <button class="btn" data-v="edit">${iconLabelHtml("pen", t("lib.drop.edit.btn"))}</button>
        <button class="btn" data-v="cancel">${t("common.cancel.btn")}</button>
      </div>`;
    (box.querySelector(".modal-msg") as HTMLElement).textContent = msg;
    box.querySelectorAll("button").forEach((b) =>
      b.addEventListener("click", () =>
        close(b.dataset.v === "cancel" ? null : b.dataset.v)
      )
    );
    // 既定フォーカスは「取り込む」（Enter で最短経路）
    setTimeout(() => (box.querySelector(".primary") as HTMLButtonElement)?.focus(), 0);
    return box;
  });
}

/** M10-16: 取り込み中フラグ（多重実行ガード。実行中の追加ドロップはトーストで無視） */
let importRunning = false;

// M10-16 → V169 (B-2): `readProjectRaw` と `IMPORT_MAX_BYTES` は `library.ts` へ移した（定義は1つ・写しを作らない）。
// 取り込み（M10-16）・読み戻し（V154 W-6）・ドロップの即編集・開く（V169）の全部が同じ門番を通る

/** M10-16: 取り込み進捗モーダル。実行中は背景クリック（capture で先取り）でも
 *  Escape（modal() は元々 Esc を持たない）でも閉じない。閉じるのは finish() だけ。
 *  V200 (A-100): `labels` で見出し・印・止めるボタンの文字だけ差し替えられる（まとめ変換が同じ箱を使う。
 *  省略したときはドロップ取り込みの今までどおり＝1 文字も変わらない） */
function openImportProgressModal(
  total: number,
  labels?: { title: string; icon: IconId; cancel: string }
): {
  setStage: (fileIdx: number, name: string, stage: 0 | 1 | 2) => void;
  finish: () => void;
  cancelRequested: () => boolean;
} {
  const STAGE_LABEL = [t("imp.stage.read.label"), t("imp.stage.verify.label"), t("imp.stage.save.label")] as const;
  let closeFn: ((v: unknown) => void) | null = null;
  let cancel = false;
  void modal((close) => {
    closeFn = close;
    const box = document.createElement("div");
    box.innerHTML = `<p class="modal-msg"><b>${iconHtml(labels?.icon ?? "import")} ${labels?.title ?? t("imp.progress.label")}</b></p>
      <div class="bar"><i id="ip-bar" style="width:0%"></i></div>
      <p class="modal-path" id="ip-text"></p>
      <div class="modal-actions">
        <button class="btn" id="ip-cancel">${labels?.cancel ?? t("common.cancel.btn")}</button>
      </div>`;
    // 実行中は背面クリックで閉じない（modal 共通の pointerdown ハンドラより先に capture で止める）
    setTimeout(() => {
      const back = box.parentElement;
      back?.addEventListener(
        "pointerdown",
        (e) => {
          if (e.target === back) e.stopImmediatePropagation();
        },
        { capture: true }
      );
    }, 0);
    box.querySelector("#ip-cancel")!.addEventListener("click", () => {
      cancel = true;
      (box.querySelector("#ip-cancel") as HTMLButtonElement).disabled = true;
      // M12-1a: ローカル名 t は翻訳関数 t() と衝突するので txt に改名（挙動は同じ）
      const txt = box.querySelector("#ip-text") as HTMLElement | null;
      if (txt) txt.textContent = t("imp.cancelling.label");
    });
    return box;
  });
  return {
    setStage(fileIdx, name, stage) {
      if (cancel) return; // 「キャンセル中…」表示を維持
      const bar = document.querySelector("#ip-bar") as HTMLElement | null;
      // M12-1a: ローカル名 t は翻訳関数 t() と衝突するので txt に改名（挙動は同じ）
      const txt = document.querySelector("#ip-text") as HTMLElement | null;
      // 全体進捗 = (完了ファイル数×3 + 段階) / (総数×3)
      const pct = Math.round(((fileIdx * 3 + stage) / (total * 3)) * 100);
      if (bar) bar.style.width = `${pct}%`;
      if (txt) txt.textContent = t("imp.progress.hint", { index: fileIdx + 1, total, name, stage: STAGE_LABEL[stage] });
    },
    finish() {
      closeFn?.(null);
    },
    cancelRequested: () => cancel,
  };
}

/** M10-14: ドロップ取り込み。元ファイルを**そのまま**（再シリアライズせず）現在のアルバムへ。
 *  M10-16: バイト列を IPC に通さない — 読みは read_file_raw、保存は import_project_file
 *  （Rust 側で src_path から直接コピー）。IPC に乗るのはサムネPNGだけ。
 *  元ファイルは読むだけ（移動・削除・書き込みしない）。
 *  同名衝突は pclib 側が**上書き**のため、ここで「名前 (2)」方式に回避する。 */
async function importDroppedProjects(paths: string[]) {
  const libRoot = settings.libraryDir;
  if (!libRoot) {
    toast(t("err.library.noDir.toast"));
    return;
  }
  const album = library.currentAlbum || settings.lastAlbum || defaultAlbumName();
  // 衝突チェック用に、対象アルバムの既存プロジェクト名（拡張子抜き・小文字）を集める
  //（編集中は library.items が古い可能性があるので必ず取り直す）
  const used = new Set<string>();
  try {
    const items = await invoke<LibraryView[]>("scan_library", { libRoot });
    for (const it of items) {
      if (it.kind === "project" && it.album === album) used.add(stripExt(it.name).toLowerCase());
    }
  } catch {
    /* 索引が読めなくても取り込み自体は試みる（import_project_fileは原子的） */
  }
  importRunning = true;
  const prog = openImportProgressModal(paths.length);
  let okCount = 0;
  let cancelled = false;
  let lastPath: string | null = null;
  try {
    for (let i = 0; i < paths.length; i++) {
      // キャンセルは「現在のファイルの完了を待ってから」＝ループ先頭でのみ判定（ファイル単位で原子的）
      if (prog.cancelRequested()) {
        cancelled = true;
        break;
      }
      const p = paths[i];
      const fname = p.split(/[\\/]/).pop() ?? p;
      try {
        prog.setStage(i, fname, 0); // 読み込み中…
        const bytes = await readProjectRaw(p);
        prog.setStage(i, fname, 1); // 確認中…（パース検証＋サムネ描画）
        const project = await projectFromBytes(bytes);
        const blob = await frameToPngBlob(project, project.thumbFrame ?? 0);
        const thumb = blob ? new Uint8Array(await blob.arrayBuffer()) : new Uint8Array();
        // 「名前 (2)」方式（同時ドロップ内の衝突も used に積んで回避）
        // V173 (A-65): **先に `.gz` を外してから**拡張子を落とす。外し忘れると保存側が `.memoanima` を
        // 足して `foo.memoanima.gz.memoanima` になる（`save_project_impl` は「.memoanima で終わらなければ足す」）
        const base = importBaseName(fname) || untitledTitle();
        let name = base;
        for (let k = 2; used.has(name.toLowerCase()); k++) name = `${base} (${k})`;
        used.add(name.toLowerCase());
        prog.setStage(i, fname, 2); // 保存中…（Rust が src_path から直接コピー）
        lastPath = await invoke<string>("import_project_file", {
          libRoot,
          album,
          name,
          srcPath: p,
          thumbPng: Array.from(thumb),
        });
        okCount++;
        // ★V216b (A-126 §2-1 の 7): 知らせの名前は Rust が決めた名前（在る・控えだけなら `名前 (2)`〜に替わる）
        if (paths.length === 1)
          toast(t("lib.drop.imported.toast", { album, name: baseFromSavedPath(lastPath) ?? name }));
      } catch (e) {
        // V173 (A-66): ここは**束縛の無い `catch {`** で、「開けませんでした」だけを出していた
        //（理由も残らない＝こちらからは永久に見えない）。理由つきのトースト＋ログにする。
        // ★ログに**作品名（＝ファイル名）は書かない**。`.memoanima` の名前は作品名そのもの（W-10）
        logError("import", `drop: ${importLogSafe(errText(e), [p, fname])}`);
        toast(t("err.file.open.detail.toast", { err: errText(e) }));
      }
    }
  } finally {
    prog.finish();
    importRunning = false;
  }
  if (cancelled) toast(t("lib.drop.importedPartial.toast", { total: paths.length, ok: okCount }));
  else if (paths.length > 1 && okCount > 0) toast(t("lib.drop.importedMany.toast", { n: okCount }));
  if (okCount === 0) return;
  if (editorOpen) return; // 編集中は裏で取り込むだけ（画面を離れない。戻ったとき refresh される）
  await library.refresh();
  // 取り込んだ作品（最後の1件）を選択状態にしてプレビューを見せる
  const it =
    library.items.find((i) => i.path === lastPath) ??
    library.items.find((i) => i.kind === "project" && i.album === album && lastPath != null && lastPath.endsWith(i.name));
  if (it) {
    await library.select(it);
    document
      .querySelector<HTMLElement>(`#shelf-grid .thumb[data-path="${CSS.escape(it.path)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }
}

// ---------------- V200 (A-100・REQ-007): アルバムの 3DS 作品をまとめて .memoanima に ----------------

/** V200: まとめ変換の最中（多重実行・ドロップの取り込みを止める旗。importRunning と同じ使い方）。
 *  確認の画面を出す前から立てる（ボタンの二度押しで 2 本走らせない） */
let kwzBatchRunning = false;

/** V200: .kwz／.ppm を生バイトで読む。**読む前に**大きさの門番（`NOTE_READ_MAX_BYTES`・超えたら Rust が TOO_LARGE で断る）。
 *  手作業の道（openEditorWithNote の read_file_bytes）と同じバイト列。JSON 配列にしない（V169 の流儀） */
async function readNoteRaw(path: string): Promise<ArrayBuffer> {
  const raw = await invoke<ArrayBuffer | Uint8Array | number[]>("read_file_raw", {
    path,
    maxBytes: NOTE_READ_MAX_BYTES,
  });
  const u = raw instanceof Uint8Array ? raw : raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw as number[]);
  // flipnote.js にはちょうどの長さの ArrayBuffer を渡す（手作業の道の `new Uint8Array(bytes).buffer` と同じ形）
  return u.byteOffset === 0 && u.byteLength === u.buffer.byteLength
    ? (u.buffer as ArrayBuffer)
    : (u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer);
}

/** V200: サムネ（手作業の保存と同じ: そのとき書くサムネのコマを frameToPngBlob で） */
async function thumbPngOf(p: Project): Promise<Uint8Array> {
  const blob = await frameToPngBlob(p, p.thumbFrame ?? 0);
  return blob ? new Uint8Array(await blob.arrayBuffer()) : new Uint8Array();
}

/** V200: 終わったときの知らせ（要件の 3 つ「◯件作りました／◯件は同じ名前があったので飛ばしました／◯件は作れませんでした」）。
 *  中断したら先頭に 1 行。作れなかったものがあればログの案内を添える（理由はログにだけ書く） */
function kwzBatchResultText(r: BatchResult): string {
  const lines: string[] = [];
  if (r.cancelled) lines.push(t("lib.kwzBatch.cancelled.msg", { rest: r.rest }));
  lines.push(
    t("lib.kwzBatch.created.msg", { n: r.created }),
    t("lib.kwzBatch.skipped.msg", { n: r.skipped }),
    t("lib.kwzBatch.failed.msg", { n: r.failed })
  );
  if (r.failed > 0) lines.push("", t("ed.log.sendHint.msg"));
  return lines.join("\n");
}

/** V200 (A-100・REQ-007): ライブラリのアルバムの「このアルバムの 3DS 作品をまとめて .memoanima にする」。
 *
 *  手作業（ライブラリで .kwz を開いて Ctrl+S）と**同じもの**を、同じアルバムに 1 件ずつ作る（決まりと段取りは kwzBatch.ts）。
 *  - 編集画面は開かない。元の .kwz／.ppm は読むだけ（Rust の read_file_raw）
 *  - 同じ名前の .memoanima が在れば飛ばす（確認の前に数える・書くときも Rust が置き換えない）
 *  - 進み具合と中断は取り込み（ドロップ取り込み）と同じ箱。中断は 1 件の切れ目でだけ効く＝作りかけを残さない
 *  - 作れなかった理由はログへ（.kwz／.ppm のファイル名は残す・フォルダと作品名は落とす＝V173 と同じ作法）
 *  - 終わったら一覧を取り直す（新しいファイルが見える） */
async function convertAlbumNotes(album: string) {
  if (!album) return;
  if (kwzBatchRunning || importRunning) {
    toast(kwzBatchRunning ? t("lib.kwzBatch.busy.toast") : t("imp.busy.toast"));
    return;
  }
  const libRoot = settings.libraryDir;
  if (!libRoot) {
    toast(t("err.library.noDir.toast"));
    return;
  }
  kwzBatchRunning = true;
  let res: BatchResult | null = null;
  try {
    // 最新の一覧で数える（外で足された・消された .kwz を拾う。ドロップ取り込みと同じく取り直す）
    let rows: PlanRow<LibraryView>[];
    try {
      const items = await invoke<LibraryView[]>("scan_library", { libRoot });
      const cands = batchCandidates(items, album);
      if (cands.length === 0) {
        await noticeDialog(t("lib.kwzBatch.none.msg", { album }));
        return;
      }
      const taken = await invoke<boolean[]>("projects_taken", {
        libRoot,
        album,
        names: cands.map((c) => noteBaseName(c.name)),
      });
      rows = planBatch(cands, taken);
    } catch (e) {
      logError("import", `kwz-batch plan: ${importLogSafe(errText(e), [libRoot])}`);
      toast(t("lib.loadError.toast", { err: errText(e) }));
      return;
    }
    const n = planCounts(rows);
    if (n.convert === 0) {
      await noticeDialog(t("lib.kwzBatch.allSkipped.msg", { skip: n.skip }));
      return;
    }
    // 確認: 何件作るか・（あれば）何件飛ばすか＋案内の 1 行（作者の決定の文のまま・別のキー）。
    // 飛ばすのは「もう在る」と「この中で名前が重なる」の両方（レビュー指摘: 重なりはまだ在らないので、文はどちらも言う）
    const head =
      t("lib.kwzBatch.confirm.msg", { album, convert: n.convert }) +
      (n.skip > 0 ? "\n" + t("lib.kwzBatch.skip.msg", { skip: n.skip }) : "");
    if (!(await confirmDialog(head + "\n\n" + t("lib.kwzBatch.galleryNote.msg")))) return;
    const prog = openImportProgressModal(n.convert, {
      title: t("lib.kwzBatch.progress.msg"),
      icon: "project",
      cancel: t("imp.cancel.btn"),
    });
    try {
      res = await runBatch(rows, {
        read: (row) => readNoteRaw(row.item.path),
        convert: async (buf, row) => {
          const t0 = perfNow();
          try {
            return await convertNote(buf, row, { thumb: thumbPngOf });
          } finally {
            perfDone("note.convert", t0); // 決まった操作名と時間だけ（W-10）
          }
        },
        write: async (row, c) => {
          const r = await invoke<{ created: boolean; path: string; tmp_left: boolean }>(
            "create_project_raw",
            packRawSave({ libRoot, album, name: row.baseName }, [c.bytes, c.thumb])
          );
          // 作れたが一時ファイルの名前を消せなかった（中身は作ったファイルと同じ）。跡が残るので 1 行だけ（V173 の old name left と同じ考え方）
          if (r.tmp_left) logError("import", `kwz-batch: ${logSafeFileLabel(row.item.path) || "-"}: tmp left`);
          return r.created;
        },
        cancelled: prog.cancelRequested,
        progress: (i, _total, row, stage) => prog.setStage(i, row.item.name, stage),
        // W-10: .kwz／.ppm のファイル名は残す（3DS のハッシュ名で作品名ではない）。フォルダ・作品名・ライブラリの場所は落とす
        failed: (row, e) => {
          const label = logSafeFileLabel(row.item.path);
          logError(
            "import",
            `kwz-batch: ${label ? `${label}: ` : ""}${importLogSafe(failReason(e), [row.item.path, libRoot])}`
          );
        },
        yieldNow: yieldToPaint,
      });
    } finally {
      prog.finish();
    }
  } finally {
    kwzBatchRunning = false;
  }
  if (!res) return;
  // 新しいファイルが見えるように一覧を取り直す（アルバムとスクロールはそのまま＝refresh の決まり）
  await library.refresh();
  await noticeDialog(kwzBatchResultText(res));
}

/** ドロップ処理の本体（onDragDropEvent から呼ぶ。DEV検証フックも同じ経路を通す） */
async function handleDroppedPaths(paths: string[]) {
  // M10-16: 取り込み実行中の追加ドロップは無視（ダイアログも出さない・フラグ1本）
  // V200: まとめ変換の最中も同じ（同じアルバムへ書く 2 本目を走らせない）
  if (importRunning || kwzBatchRunning) {
    toast(kwzBatchRunning ? t("lib.kwzBatch.busy.toast") : t("imp.busy.toast"));
    return;
  }
  // M10-14: .kwz/.ppm は従来どおり即取り込み、.memoanima/.animemo は選択ダイアログへ
  const projPaths: string[] = [];
  const notePaths: string[] = [];
  const unknown: string[] = [];
  for (const p of paths) {
    const lower = p.toLowerCase();
    if (lower.endsWith(".kwz") || lower.endsWith(".ppm")) notePaths.push(p);
    else if (lower.endsWith(".memoanima") || lower.endsWith(".animemo")) projPaths.push(p);
    else unknown.push(p);
  }
  // V173 (A-65 案 4): 名前で分からないものは**中身で見る**（`probe_project_file` は先頭 2B と
  // 末尾 16B だけを読む。ファイル全体は読まない）。これまでは**黙って捨てて**いたので、
  // クラウド経由で `.gz` が付いた作品はドロップしても何も起きなかった。
  // ⚠ **`gzip` だけでは通さない**——ふつうの `.gz` / `.tar.gz` をドロップしただけで取り込みが
  //   始まるのは副作用が大きい（R-8）。`pv6`（中身が作品と確定）か、`gzip` かつ**作品らしい名前**のときだけ
  for (const p of unknown) {
    const fname = p.split(/[\\/]/).pop() ?? p;
    try {
      const pr = await invoke<{ gzip: boolean; pv6: boolean; size: number }>(
        "probe_project_file",
        { path: p }
      );
      if (pr.pv6 || (pr.gzip && isProjectLikeName(fname))) projPaths.push(p);
    } catch (e) {
      // フォルダのドロップなど（＝作品ではない）もここに来る。黙って捨てない（A-66）
      logError("import", `probe: ${importLogSafe(errText(e), [p, fname])}`);
    }
  }
  if (notePaths.length > 0) {
    // M11-6: この経路は `showLibrary()` を直に呼んでいて、**未保存の確認が無かった**
    //（編集中に .kwz を1つドロップすると、確認なしにライブラリへ戻って変更が消える）。
    // ⟵もどる／ドロップ→「編集」と同じ後始末を通す。キャンセルなら何もせずに戻る。
    // ※ .kwz/.ppm を含むときだけ聞く（.memoanima だけのドロップで二重に聞かないため）
    if (editorOpen) {
      const ok = await editor.confirmLeave(
        t("ed.leave.dropImport.msg")
      );
      if (!ok) return;
      showLibrary();
    }
    for (const p of notePaths) await library.openSingleFile(p);
  }
  if (projPaths.length === 0) return;
  const choice = await projectDropDialog(projPaths);
  if (choice === "import") {
    await importDroppedProjects(projPaths);
  } else if (choice === "edit") {
    // 従来挙動（M10-14 以前の即編集）。複数は先頭の1件のみ
    if (projPaths.length > 1) toast(t("lib.drop.onlyFirst.toast"));
    try {
      // M10-16: こちらも raw 読み（number[] JSON をやめる）
      // M11-6: 先に読む（開けないファイルのために未保存の確認をさせない）
      const project = await projectFromBytes(await readProjectRaw(projPaths[0]));
      // M11-6: 編集中なら ⟵もどる と同じ後始末を通す。キャンセルされたら**何もしない**
      //（ドロップされた作品は開かず、編集中の作品もそのまま）
      if (
        editorOpen &&
        !(await editor.confirmLeave(
          t("ed.leave.dropOpen.msg")
        ))
      ) {
        return;
      }
      // V199 (A-106): 左上・保存の既定の名前は、ドロップしたファイルの名前（拡張子なし）
      showEditor(project, null, { fileName: stripExt(projPaths[0].split(/[\\/]/).pop() ?? "") });
    } catch (e) {
      // V173 (A-66): トーストは従来どおり（理由つき）。**ログが無かった**ので足す
      logError("import", `drop open: ${importLogSafe(errText(e), projPaths)}`);
      toast(t("err.file.open.detail.toast", { err: errText(e) }));
    }
  }
}

/** M10-19: ペン長押し（Windows では右クリック扱い）で WebView2 の標準コンテキストメニュー
 *（「名前を付けて画像を保存」等）が出て描画の邪魔になるため、アプリ全体で抑止する。
 *  テキスト入力系だけは除外して右クリック貼り付けを残す。 */
function setupContextMenuBlock() {
  window.addEventListener("contextmenu", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, [contenteditable='true']")) return;
    e.preventDefault();
  });
}

/** M11-7 P-4: ドロップ購読の解除関数。ライブラリを選び直すと `setupFileDrop()` が
 *  もう一度呼ばれるため、保持していないと購読が積み上がり、**1回のドロップで
 *  取り込みが2回走る**（同じ操作を2回して壊れない＝守る③） */
let fileDropUnlisten: (() => void) | null = null;

async function setupFileDrop() {
  try {
    // 前の購読を必ず解除してから張り直す（二重登録の防止）
    fileDropUnlisten?.();
    fileDropUnlisten = null;
    fileDropUnlisten = await getCurrentWebview().onDragDropEvent(async (event) => {
      if (event.payload.type !== "drop") return;
      await handleDroppedPaths((event.payload as any).paths ?? []);
    });
  } catch {
    // ドロップ未対応環境では無視
  }
}

// ---------------- ★V230 (A-148): 作品のファイルから開く（ダブルクリック・2 つ目の起動・Finder） ----------------
// Rust が受けたパスを覚えている（take_opened_files）。ここでは受け取って待たせ、起動の手続きのあと・ダイアログや重い処理が終わってから、
// 短い間（0.5 秒）に続けて届いたものをまとめて 1 回、ドロップと同じ道（handleDroppedPaths）に乗せる。
// ライブラリの中の作品が 1 つだけなら、聞かずに描く画面で開く（ライブラリの［編集］と同じ）。記録は Rust が数と種類だけ
/** 起動の手続き（初めての起動の門・ライブラリ・初回ガイド・オートセーブの復元の提案）が済んで、道に乗せてよいか */
let openedReady = false;
/** 受け取って、まだ道に乗せていないパス（同じものは 1 回） */
const openedQueue: string[] = [];
let openedTimer: number | null = null;
let openedRunning = false;
/** 最後に届いた時刻（まとめる 0.5 秒は、起動の手続きが済んだとき・前の分を乗せ終えたときも、ここから数える＝独立レビューの指摘 1） */
let openedLastAt = 0;
/** まとめる間 */
const OPENED_GATHER_MS = 500;
/** 待たせている間に見直す間 */
const OPENED_RETRY_MS = 300;

/** Rust から受け取って並べる（受け取ったら Rust の側は空になる＝2 回乗せない） */
async function pullOpenedFiles(): Promise<void> {
  const raw = await invoke<unknown>("take_opened_files").catch(() => null);
  // 配列でない返事（命令が無い・壊れた返事）は「何も届いていない」（起動の道で例外を出さない）
  const got = Array.isArray(raw) ? raw.filter((p): p is string => typeof p === "string") : [];
  let added = false;
  for (const p of got) {
    if (!openedQueue.some((q) => samePath(q, p))) {
      openedQueue.push(p);
      added = true;
    }
  }
  if (added) {
    openedLastAt = Date.now();
    scheduleOpened(OPENED_GATHER_MS);
  }
}

function scheduleOpened(ms: number) {
  if (openedTimer != null) window.clearTimeout(openedTimer);
  openedTimer = window.setTimeout(() => {
    openedTimer = null;
    void drainOpened();
  }, ms);
}

/** 今は道に乗せない（ダイアログ・保存・書き出し・取り込み・重い処理の間）。終わってから 1 回だけ乗せる */
function openedBusy(): boolean {
  return (
    importRunning ||
    kwzBatchRunning ||
    busyActive() ||
    nativeDialogOpen() ||
    !!document.querySelector(".modal-back") ||
    (editorOpen && editor.isBusyForOpen())
  );
}

async function drainOpened(): Promise<void> {
  if (!openedReady || openedRunning || openedQueue.length === 0) return;
  // 最後に届いてから 0.5 秒たつまでは乗せない（続けて届くものを 1 回にまとめる）
  const gather = OPENED_GATHER_MS - (Date.now() - openedLastAt);
  if (gather > 0) {
    scheduleOpened(gather);
    return;
  }
  if (openedBusy()) {
    scheduleOpened(OPENED_RETRY_MS);
    return;
  }
  const paths = openedQueue.splice(0);
  openedRunning = true;
  try {
    await routeOpenedPaths(paths);
  } catch (e) {
    logError("import", `opened: ${importLogSafe(errText(e), paths)}`);
  } finally {
    openedRunning = false;
    if (openedQueue.length > 0) scheduleOpened(OPENED_RETRY_MS);
  }
}

/** 受けたファイルの道。ライブラリの中の作品が 1 つだけなら描く画面で開く・それ以外はドロップと同じ */
async function routeOpenedPaths(paths: string[]): Promise<void> {
  if (paths.length === 1 && settings.libraryDir) {
    const hit = await invoke<[string, string] | null>("opened_library_work", {
      libRoot: settings.libraryDir,
      path: paths[0],
    }).catch(() => null);
    if (hit) {
      const [album, name] = hit;
      // もう描く画面で開いている作品なら開き直さない（ウィンドウは Rust が前に出した）
      if (editorOpen && editor.workFile && samePath(editor.workFile.path, paths[0])) return;
      await library.refresh();
      const item = library.items.find((i) => i.kind === "project" && i.album === album && i.name === name);
      if (item) {
        if (editorOpen && !(await editor.confirmLeave(t("ed.leave.dropOpen.msg")))) return;
        await openEditorWithProject(item);
        return;
      }
    }
  }
  await handleDroppedPaths(paths);
}

/** 起動の手続きが済んだ（ライブラリが見つからなかったときは、選び直したあと） */
function openedStartupDone() {
  openedReady = true;
  void pullOpenedFiles().then(() => scheduleOpened(0));
}

window.addEventListener("DOMContentLoaded", async () => {
  // ★V230 (A-148): 開いている間に届いた知らせ（2 つ目の起動・Finder）。受け取って待たせる（乗せるのは準備ができてから）
  void listen("opened-files", () => void pullOpenedFiles()).catch(() => {});
  // ★V244b (A-226): トーンとペンの種類の別ウィンドウからの知らせ（選んだ・押したキー）と、Rust の知らせ（動かした・閉じた）。中身は editor が確かめる
  void listen(KP_ACT, (e) => editor.onKindAct(e.payload)).catch(() => {});
  void listen(KP_GEOM, (e) => editor.onKindGeom(e.payload)).catch(() => {});
  void listen(KP_CLOSED, () => editor.onKindWindowClosed()).catch(() => {});
  // M5-4: トーンパターン検証ページ（devフック ?tones）
  // 320×240等倍相当（1canvas画素=1CSSpx）のスウォッチを全柄ぶん並べ、3DS実機写真と見比べる
  if (import.meta.env.DEV && new URLSearchParams(location.search).has("tones")) {
    const { TONE_TILES, toneAt } = await import("./editor/raster");
    document.body.innerHTML = `<div style="padding:16px;background:#fbefd6">
      <h2 style="margin:0 0 4px">トーンパターン検証（等倍）</h2>
      <p style="margin:0 0 12px;font-size:12px">各スウォッチは 96×96 実画素（1画素=1px・320×240等倍と同スケール）。3DS写真と見比べる。</p>
      <div id="tones" style="display:flex;flex-wrap:wrap;gap:14px"></div></div>`;
    const host = document.getElementById("tones")!;
    // M12-1c-2: ループ変数は tone（`t` は翻訳関数）
    for (const tone of TONE_TILES) {
      const wrap = document.createElement("div");
      wrap.style.cssText = "text-align:center;font-size:11px;font-weight:700";
      const cv = document.createElement("canvas");
      cv.width = 96;
      cv.height = 96;
      cv.style.cssText = "width:96px;height:96px;border:1px solid #2c2621;background:#fff;display:block;margin:0 auto 4px";
      const ctx = cv.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, 96, 96);
      ctx.fillStyle = "#2c2621";
      for (let y = 0; y < 96; y++)
        for (let x = 0; x < 96; x++)
          if (!tone.tile || toneAt(tone.tile, x, y)) ctx.fillRect(x, y, 1, 1);
      wrap.appendChild(cv);
      wrap.appendChild(document.createTextNode(t(tone.nameKey)));
      host.appendChild(wrap);
    }
    return;
  }
  // M10-2a: 変位マップエンジンの検証ページ（devフック ?warp）
  // 受け入れ基準4〜7を機械的に判定する。とくに「色indexの閉包」は
  // 索引に補間が混ざっていないことの証明なので、ここが FAIL したら実装が壊れている。
  if (import.meta.env.DEV && new URLSearchParams(location.search).has("warp")) {
    const { WarpField, applyWarp, isConvexQuad } = await import("./editor/warp");
    const { W: WW, H: HH, PIXELS } = await import("./editor/model");
    const results: { name: string; pass: boolean; detail: string }[] = [];
    const add = (name: string, pass: boolean, detail: string) =>
      results.push({ name, pass, detail });

    // 決定的な入力（乱数は使わない＝再実行で同じ結果になるように）
    const mkSrc = () => {
      const b = new Uint8Array(PIXELS);
      for (let i = 0; i < PIXELS; i++) b[i] = (i * 7 + ((i / WW) | 0) * 13) % 251;
      return b;
    };
    const src = mkSrc();
    const dst = new Uint8Array(PIXELS);

    // M10-4 P-1-1: 色index閉包テスト**専用**の入力。値を3つだけに絞ることで、
    // 補間（平均）が起きた瞬間に集合外の値が現れるようにする。
    // mkSrc() は `% 251` なので 0..250 の全251値が出てしまい、平均もまた集合内に落ちる
    // ＝ 閉包テストが原理的に落ちない（補間を検出できない）。それを塞ぐための入力。
    // {1,2,3} のような密な小集合は平均が集合内に入りうるので使わない。
    const CLOSURE_VALUES = [0, 37, 211] as const; // 2値の平均は 19 / 124 / 106 で3つとも集合外
    const mkSparseSrc = () => {
      const b = new Uint8Array(PIXELS);
      for (let y = 0; y < HH; y++)
        for (let x = 0; x < WW; x++) b[y * WW + x] = CLOSURE_VALUES[(x + y) % 3];
      return b;
    };
    const sparse = mkSparseSrc();
    /** このテストが「補間を検出できる」ことの証明。わざと平均を取った出力には
     *  必ず集合外の値が現れる — これが 0 なら、テスト自体が壊れている */
    const countMutantOut = (b: Uint8Array, inSet: Set<number>) => {
      let n = 0;
      for (let i = 1; i < PIXELS; i++)
        if (!inSet.has(Math.round((b[i] + b[i - 1]) / 2))) n++;
      return n;
    };

    // ① 色indexの閉包: 出力の値集合 ⊆ 入力の値集合 ∪ {0}
    // 入力は**疎な3値**（M10-5 P-1）。密な入力だと平均も集合内に落ちて検出できない
    {
      const inSet = new Set<number>(sparse);
      inSet.add(0);
      const fields: { label: string; f: InstanceType<typeof WarpField> }[] = [];
      const liq = new WarpField();
      for (let k = 0; k < 40; k++)
        liq.addLiquify(40 + k * 5, 60 + ((k * 11) % 100), 6, -4, 30, 80);
      fields.push({ label: "液状化40回", f: liq });
      const big = new WarpField();
      for (let k = 0; k < 12; k++) big.addLiquify(160, 120, 25, 18, 90, 100);
      fields.push({ label: "大きく押し出し", f: big });
      let bad = 0;
      let sample = "";
      for (const { label, f } of fields) {
        applyWarp(sparse, dst, f, null);
        for (let i = 0; i < PIXELS; i++) {
          if (!inSet.has(dst[i])) {
            bad++;
            if (!sample) sample = `${label}: 値 ${dst[i]} @${i}`;
          }
        }
      }
      const mutantOut = countMutantOut(sparse, inSet);
      add(
        "① 色indexの閉包（補間が起きていない証明）",
        bad === 0 && mutantOut > 0,
        `入力に無い値 ${bad} 画素（液状化40回・大きく押し出し）／ 平均を取る参照実装なら ${mutantOut} 画素が集合外＝検出能力あり${
          sample ? ` (${sample})` : ""
        }`
      );
    }

    // ② 範囲外は 0（紙色や黒で埋まらない）
    // 注意: 320×240 では +200px ずらしても (320-200)×(240-200)=4,800 画素が範囲内に残る。
    // 「全画素0」を見るには W/H 以上ずらす必要がある。あわせて部分ずらしでも
    // 「範囲外→0・範囲内→正しくサンプル」が成り立つことを見る（こちらが §3.7-3 の本質）。
    {
      const full = new WarpField();
      full.dx.fill(WW);
      full.dy.fill(HH);
      applyWarp(src, dst, full, null);
      let nz = 0;
      for (let i = 0; i < PIXELS; i++) if (dst[i] !== 0) nz++;
      add(
        "② 範囲外は0（全画素が範囲外になるずらし）",
        nz === 0,
        nz === 0 ? "全画素0" : `0でない画素が ${nz}`
      );

      const part = new WarpField();
      part.dx.fill(200);
      part.dy.fill(200);
      applyWarp(src, dst, part, null);
      let badOob = 0;
      let badIn = 0;
      let inRange = 0;
      for (let y = 0; y < HH; y++)
        for (let x = 0; x < WW; x++) {
          const i = y * WW + x;
          const sx = x - 200;
          const sy = y - 200;
          if (sx < 0 || sx >= WW || sy < 0 || sy >= HH) {
            if (dst[i] !== 0) badOob++;
          } else {
            inRange++;
            if (dst[i] !== src[sy * WW + sx]) badIn++;
          }
        }
      add(
        "②' 部分ずらし（範囲外→0・範囲内→正しくサンプル）",
        badOob === 0 && badIn === 0,
        `範囲内 ${inRange} 画素 / 範囲外の誤り ${badOob} / 範囲内の誤り ${badIn}`
      );
    }

    // ③ マスク外不変
    {
      const mask = new Uint8Array(PIXELS);
      for (let y = 60; y < 180; y++) for (let x = 80; x < 240; x++) mask[y * WW + x] = 1;
      const f = new WarpField();
      f.setRegionWeight(mask, 3);
      for (let k = 0; k < 20; k++) f.addLiquify(160, 120, 20, 15, 60, 100);
      applyWarp(src, dst, f, mask);
      let bad = 0;
      for (let i = 0; i < PIXELS; i++) if (!mask[i] && dst[i] !== src[i]) bad++;
      add("③ マスク外不変", bad === 0, bad === 0 ? "マスク外は全画素一致" : `${bad} 画素が変化`);
    }

    // ④ 恒等（全0の場）
    {
      const f = new WarpField();
      applyWarp(src, dst, f, null);
      let bad = 0;
      for (let i = 0; i < PIXELS; i++) if (dst[i] !== src[i]) bad++;
      add("④ 恒等（全0の場）", bad === 0, bad === 0 ? "src と完全一致" : `${bad} 画素が不一致`);
      add("　 isIdentity()", f.isIdentity(), String(f.isIdentity()));
    }

    // ⑤ レイヤー間の一致（同じ場なら、どの src でもサンプル元座標が同じ）
    {
      const src2 = new Uint8Array(PIXELS);
      for (let i = 0; i < PIXELS; i++) src2[i] = (i % 3) + 1;
      const f = new WarpField();
      for (let k = 0; k < 15; k++) f.addLiquify(120 + k * 3, 90, 8, 5, 40, 70);
      const d1 = new Uint8Array(PIXELS);
      const d2 = new Uint8Array(PIXELS);
      applyWarp(src, d1, f, null);
      applyWarp(src2, d2, f, null);
      // 同じ場ならサンプル元座標は同じ → d1[i] が src のどこから来たかを逆算して照合
      let bad = 0;
      for (let y = 0; y < HH; y++)
        for (let x = 0; x < WW; x++) {
          const i = y * WW + x;
          const sx = Math.round(x - f.dx[i]);
          const sy = Math.round(y - f.dy[i]);
          const oob = sx < 0 || sx >= WW || sy < 0 || sy >= HH;
          const e1 = oob ? 0 : src[sy * WW + sx];
          const e2 = oob ? 0 : src2[sy * WW + sx];
          if (d1[i] !== e1 || d2[i] !== e2) bad++;
        }
      add("⑤ レイヤー間の一致", bad === 0, bad === 0 ? "2つのsrcで同一の写像" : `${bad} 画素が不一致`);
    }

    // ⑥ 魚眼の色index閉包（単発／連続10段階 × ふくらみ／へこみ）
    // 入力は**疎な3値**（M10-4 P-1-1）。密な入力だと平均も集合内に落ちて検出できない
    {
      const inSet = new Set<number>(sparse);
      inSet.add(0);
      let bad = 0;
      let sample = "";
      for (const [label, s, times] of [
        ["bulge単発", 80, 1],
        ["bulge×10", 80, 10],
        ["pinch単発", -80, 1],
        ["pinch×10", -80, 10],
      ] as [string, number, number][]) {
        const f = new WarpField();
        for (let k = 0; k < times; k++) f.addFisheye(160, 120, 60, s);
        applyWarp(sparse, dst, f, null);
        for (let i = 0; i < PIXELS; i++)
          if (!inSet.has(dst[i])) {
            bad++;
            if (!sample) sample = `${label}: 値 ${dst[i]}`;
          }
      }
      const mutantOut = countMutantOut(sparse, inSet);
      add(
        "⑥ 魚眼の色index閉包",
        bad === 0 && mutantOut > 0,
        `入力に無い値 ${bad} 画素（4パターン）／ 平均を取る参照実装なら ${mutantOut} 画素が集合外＝検出能力あり${
          sample ? ` (${sample})` : ""
        }`
      );
    }

    // ⑦ 円の外は動かない
    {
      const f = new WarpField();
      f.addFisheye(160, 120, 60, 80);
      applyWarp(src, dst, f, null);
      let movedOutside = 0;
      let diffOutside = 0;
      for (let y = 0; y < HH; y++)
        for (let x = 0; x < WW; x++) {
          const i = y * WW + x;
          if (Math.hypot(x - 160, y - 120) < 60) continue;
          if (f.dx[i] !== 0 || f.dy[i] !== 0) movedOutside++;
          if (dst[i] !== src[i]) diffOutside++;
        }
      add(
        "⑦ 円の外は動かない",
        movedOutside === 0 && diffOutside === 0,
        `変位のある画素 ${movedOutside} / srcと異なる画素 ${diffOutside}`
      );
    }

    // ⑧ 30回連続でも反転しない（行き過ぎ止め）
    {
      const f = new WarpField();
      for (let k = 0; k < 30; k++) f.addFisheye(160, 120, 60, 100);
      let over = 0;
      let maxOver = 0;
      for (let y = 0; y < HH; y++)
        for (let x = 0; x < WW; x++) {
          const i = y * WW + x;
          const ddx = x - 160;
          const ddy = y - 120;
          const r = Math.hypot(ddx, ddy);
          if (r < 0.5 || r >= 60) continue;
          const radial = (f.dx[i] * ddx) / r + (f.dy[i] * ddy) / r;
          if (radial > r + 1e-3) {
            over++;
            maxOver = Math.max(maxOver, radial - r);
          }
        }
      // 閉包の判定だけ**疎な3値**を使う（M10-5 P-1）。
      // 上の over は変位場 f だけを見ていて入力画像とは無関係なので、差し替えの影響を受けない
      applyWarp(sparse, dst, f, null);
      const inSet = new Set<number>(sparse);
      inSet.add(0);
      let bad = 0;
      for (let i = 0; i < PIXELS; i++) if (!inSet.has(dst[i])) bad++;
      const mutantOut = countMutantOut(sparse, inSet);
      add(
        "⑧ 30回連続でも反転しない",
        over === 0 && bad === 0 && mutantOut > 0,
        `径方向が r を超えた画素 ${over}（最大超過 ${maxOver.toFixed(3)}px）/ 閉包違反 ${bad}／ 参照実装なら ${mutantOut} 画素が集合外`
      );
    }

    // ⑨ ふくらみとへこみが逆向き（符号の関係だけを見る）
    {
      const fb = new WarpField();
      fb.addFisheye(160, 120, 60, 80);
      const fp = new WarpField();
      fp.addFisheye(160, 120, 60, -80);
      // 中心から r=30 の位置（右方向）
      const i = 120 * WW + 190;
      const radB = fb.dx[i];
      const radP = fp.dx[i];
      add(
        "⑨ ふくらみ／へこみが逆向き",
        radB > 0 && radP < 0,
        `r=30 の径方向変位 bulge=${radB.toFixed(2)} / pinch=${radP.toFixed(2)}`
      );
    }

    // ⑩ マスク外不変（魚眼版）＋ マスク内は実際に変化していること
    {
      const mask = new Uint8Array(PIXELS);
      for (let y = 60; y < 180; y++) for (let x = 80; x < 240; x++) mask[y * WW + x] = 1;
      const f = new WarpField();
      f.setRegionWeight(mask, 3);
      for (let k = 0; k < 10; k++) f.addFisheye(160, 120, 60, 80);
      applyWarp(src, dst, f, mask);
      let outBad = 0;
      let inChanged = 0;
      for (let i = 0; i < PIXELS; i++) {
        if (!mask[i]) {
          if (dst[i] !== src[i]) outBad++;
        } else if (dst[i] !== src[i]) inChanged++;
      }
      add(
        "⑩ マスク外不変（魚眼）",
        outBad === 0 && inChanged > 0,
        `マスク外の変化 ${outBad} / マスク内の変化 ${inChanged}`
      );
    }

    // ⑪ applyWarp 単体の実測時間（ms/レイヤー）
    {
      const f = new WarpField();
      for (let k = 0; k < 10; k++) f.addFisheye(160, 120, 60, 80);
      const bench = (m: Uint8Array | null) => {
        for (let k = 0; k < 3; k++) applyWarp(src, dst, f, m); // ウォームアップ
        const t0 = performance.now();
        const N = 30;
        for (let k = 0; k < N; k++) applyWarp(src, dst, f, m);
        return (performance.now() - t0) / N;
      };
      const mask = new Uint8Array(PIXELS);
      for (let y = 60; y < 180; y++) for (let x = 80; x < 240; x++) mask[y * WW + x] = 1;
      const noMask = bench(null);
      const withMask = bench(mask);
      add(
        "⑪ applyWarp 単体の実測",
        noMask <= 20,
        `マスクなし ${noMask.toFixed(2)} ms/レイヤー / マスクあり ${withMask.toFixed(2)} ms/レイヤー（判定: マスクなし ≤ 20ms）`
      );
      (window as unknown as Record<string, unknown>).__warpBench = {
        noMaskMs: +noMask.toFixed(3),
        withMaskMs: +withMask.toFixed(3),
      };
    }

    // ---- M10-2c: 射影変換（四隅変形）----
    const FULL_RECT = { x0: 0, y0: 0, x1: WW, y1: HH };
    /** 上辺を狭めた台形（左上→右上→右下→左下） */
    const TRAPEZOID = [
      { x: 80, y: 0 },
      { x: 240, y: 0 },
      { x: WW - 1, y: HH - 1 },
      { x: 0, y: HH - 1 },
    ];
    /** ねじれ気味の一般四角形（凸は保つ） */
    const GENERAL = [
      { x: 30, y: 20 },
      { x: 300, y: 60 },
      { x: 260, y: 230 },
      { x: 10, y: 190 },
    ];
    /** 縞模様の入力（一様塗りだと「変化なし」と「正しく動いた」が区別できない） */
    const striped = new Uint8Array(PIXELS);
    for (let y = 0; y < HH; y++)
      for (let x = 0; x < WW; x++)
        striped[y * WW + x] = (x % 8 < 4 ? 1 : 2) + (y % 10 < 5 ? 0 : 2);

    // ⑫ 恒等な四隅（四角形＝元矩形）で全画素一致
    // 浮動小数の誤差で 1px ずれると全画素がずれるので、写像の実装が正しいことの一番強いテスト
    {
      const f = new WarpField();
      const ok = f.setHomography(
        [
          { x: 0, y: 0 },
          { x: WW, y: 0 },
          { x: WW, y: HH },
          { x: 0, y: HH },
        ],
        FULL_RECT
      );
      applyWarp(src, dst, f, null);
      let bad = 0;
      for (let i = 0; i < PIXELS; i++) if (dst[i] !== src[i]) bad++;
      add(
        "⑫ 恒等な四隅で全画素一致",
        ok && bad === 0,
        ok ? (bad === 0 ? "差分0画素" : `差分 ${bad} 画素`) : "setHomography が false"
      );
    }

    // ⑬ 射影変換の色 index 閉包（§3.7-2）
    // 入力は**疎な3値**（M10-4 P-1-1）。密な入力だと平均も集合内に落ちて検出できない
    {
      const inSet = new Set<number>(sparse);
      inSet.add(0);
      let bad = 0;
      let sample = "";
      for (const [label, quad] of [
        ["台形", TRAPEZOID],
        ["一般四角形", GENERAL],
      ] as const) {
        const f = new WarpField();
        f.setHomography(quad, FULL_RECT);
        applyWarp(sparse, dst, f, null);
        for (let i = 0; i < PIXELS; i++)
          if (!inSet.has(dst[i])) {
            bad++;
            if (!sample) sample = `${label}: 値 ${dst[i]} @${i}`;
          }
      }
      const mutantOut = countMutantOut(sparse, inSet);
      add(
        "⑬ 射影変換の色index閉包（補間が起きていない証明）",
        bad === 0 && mutantOut > 0,
        `入力に無い値 ${bad} 画素（台形・一般四角形）／ 平均を取る参照実装なら ${mutantOut} 画素が集合外＝検出能力あり${
          sample ? ` (${sample})` : ""
        }`
      );
    }

    // ⑭ 四角形の外は透明（紙色や黒で埋まらない）（§3.7-3）
    {
      const f = new WarpField();
      f.setHomography(TRAPEZOID, FULL_RECT);
      applyWarp(src, dst, f, null);
      // 各辺からの符号付き距離で「明らかに外側」（2px 以上外）だけを判定対象にする。
      // 境界1画素は ±0.5 の丸めで内外どちらにも転びうるので数えない
      const sd = (x: number, y: number) => {
        let m = Infinity;
        for (let i = 0; i < 4; i++) {
          const a = TRAPEZOID[i];
          const b = TRAPEZOID[(i + 1) % 4];
          const ex = b.x - a.x;
          const ey = b.y - a.y;
          const len = Math.hypot(ex, ey) || 1;
          // 画面座標（y下向き）でこの並びは cross > 0 が内側
          m = Math.min(m, (ex * (y - a.y) - ey * (x - a.x)) / len);
        }
        return m; // 正=内側 / 負=外側
      };
      let outside = 0;
      let outNonZero = 0;
      let insideNonZero = 0;
      for (let y = 0; y < HH; y++)
        for (let x = 0; x < WW; x++) {
          const d = sd(x, y);
          const i = y * WW + x;
          if (d < -2) {
            outside++;
            if (dst[i] !== 0) outNonZero++;
          } else if (d > 2 && dst[i] !== 0) insideNonZero++;
        }
      add(
        "⑭ 四角形の外は透明（0）",
        outNonZero === 0 && outside > 0 && insideNonZero > 0,
        `外側 ${outside} 画素中 0でないもの ${outNonZero} / 内側で0でない画素 ${insideNonZero}`
      );
    }

    // ⑮ 非凸を弾き、場が1画素も変わらない
    {
      const f = new WarpField();
      f.setHomography(TRAPEZOID, FULL_RECT); // 何か入った状態から始める
      const bx = Float32Array.from(f.dx);
      const by = Float32Array.from(f.dy);
      // 右上と右下を入れ替えた並び＝自己交差
      const bowtie = [TRAPEZOID[0], TRAPEZOID[2], TRAPEZOID[1], TRAPEZOID[3]];
      const conv = isConvexQuad(bowtie);
      const ret = f.setHomography(bowtie, FULL_RECT);
      let diff = 0;
      for (let i = 0; i < PIXELS; i++)
        if (f.dx[i] !== bx[i] || f.dy[i] !== by[i]) diff++;
      add(
        "⑮ 非凸を弾く（場が1画素も変わらない）",
        conv === false && ret === false && diff === 0,
        `isConvexQuad=${conv} / setHomography=${ret} / 場の差分 ${diff} 画素`
      );
    }

    // ⑯ 直線が直線に写る（射影変換の定義）。逆写像で確認する。許容 0.5px
    // 台形だけだと水平線が水平線に写るので自明に通ってしまう。
    // 元の像が軸に平行にならない一般四角形も併せて見る
    {
      const cases: { label: string; quad: typeof TRAPEZOID; ys: number; xs: number[] }[] = [
        { label: "台形", quad: TRAPEZOID, ys: 120, xs: [60, 160, 260] },
        { label: "一般四角形", quad: GENERAL, ys: 120, xs: [60, 150, 240] },
      ];
      let worst = 0;
      const detail: string[] = [];
      for (const c of cases) {
        const f = new WarpField();
        f.setHomography(c.quad, FULL_RECT);
        const pts = c.xs.map((x) => {
          const i = c.ys * WW + x;
          return { u: x - f.dx[i], v: c.ys - f.dy[i] };
        });
        const [p1, p2, p3] = pts;
        const cross =
          (p2.u - p1.u) * (p3.v - p1.v) - (p2.v - p1.v) * (p3.u - p1.u);
        const base = Math.hypot(p2.u - p1.u, p2.v - p1.v) || 1;
        const dev = Math.abs(cross) / base; // p3 の直線 p1p2 からの距離（px）
        if (dev > worst) worst = dev;
        detail.push(
          `${c.label} ずれ ${dev.toFixed(4)}px [${pts
            .map((p) => `(${p.u.toFixed(1)},${p.v.toFixed(1)})`)
            .join(" ")}]`
        );
      }
      add("⑯ 直線が直線に写る（許容 0.5px）", worst <= 0.5, detail.join(" / "));
    }

    // ⑰ マスク外不変・マスク内は実際に変化（§3.7-4）。縞模様の入力で判定
    {
      const f = new WarpField();
      f.setHomography(TRAPEZOID, FULL_RECT);
      const mask = new Uint8Array(PIXELS);
      for (let y = 60; y < 180; y++) for (let x = 80; x < 240; x++) mask[y * WW + x] = 1;
      const out = new Uint8Array(PIXELS);
      applyWarp(striped, out, f, mask);
      let outBad = 0;
      let inChanged = 0;
      for (let i = 0; i < PIXELS; i++) {
        if (!mask[i]) {
          if (out[i] !== striped[i]) outBad++;
        } else if (out[i] !== striped[i]) inChanged++;
      }
      add(
        "⑰ マスク外不変（射影変換）",
        outBad === 0 && inChanged > 0,
        `マスク外の変化 ${outBad} / マスク内の変化 ${inChanged}`
      );
    }

    // ⑱ setHomography 単体の実測時間と、レイヤー10枚を想定した1フレーム分の合計
    {
      const f = new WarpField();
      for (let k = 0; k < 3; k++) f.setHomography(GENERAL, FULL_RECT); // ウォームアップ
      const N = 30;
      const t0 = performance.now();
      for (let k = 0; k < N; k++) f.setHomography(GENERAL, FULL_RECT);
      const setMs = (performance.now() - t0) / N;
      const bench = (window as unknown as Record<string, { noMaskMs: number }>)
        .__warpBench;
      const applyMs = bench?.noMaskMs ?? 0;
      const total10 = setMs + applyMs * 10;
      add(
        "⑱ setHomography の実測（レイヤー10枚の1フレーム合計）",
        total10 <= 16,
        `setHomography ${setMs.toFixed(2)} ms/回 ＋ applyWarp ${applyMs.toFixed(
          2
        )} ms×10 ＝ ${total10.toFixed(2)} ms（判定: ≤16ms=60fps）`
      );
      (window as unknown as Record<string, unknown>).__warpBench = {
        ...(bench ?? {}),
        setHomographyMs: +setMs.toFixed(3),
        total10LayersMs: +total10.toFixed(3),
      };
    }

    const allPass = results.every((r) => r.pass);
    document.body.innerHTML = `<div style="padding:16px;font:13px monospace;background:#fff">
      <h2 style="margin:0 0 10px">変位マップエンジン検証（?warp）</h2>
      <p style="font-size:16px;font-weight:700;color:${allPass ? "#0a7" : "#c00"}">
        ${allPass ? "ALL PASS" : "FAIL あり"}</p>
      <table style="border-collapse:collapse">${results
        .map(
          (r) =>
            `<tr><td style="padding:3px 10px;border-bottom:1px solid #eee;color:${
              r.pass ? "#0a7" : "#c00"
            };font-weight:700">${r.pass ? "PASS" : "FAIL"}</td>
             <td style="padding:3px 10px;border-bottom:1px solid #eee">${r.name}</td>
             <td style="padding:3px 10px;border-bottom:1px solid #eee;color:#666">${r.detail}</td></tr>`
        )
        .join("")}</table></div>`;
    (window as unknown as Record<string, unknown>).__warp = { allPass, results };
    return;
  }
  // M10-3: ゆらゆら差分の検証ページ（devフック ?wobble）
  // ①決定性 ②枚ごとに異なる ③色index閉包 ④原本不変 ⑤レイヤー間の一致
  // ⑥振幅の上限 ⑦弱でも動く ⑧実測時間
  if (import.meta.env.DEV && new URLSearchParams(location.search).has("wobble")) {
    const { WarpField, applyWarp } = await import("./editor/warp");
    const { W: WW, H: HH, PIXELS } = await import("./editor/model");
    const { WOBBLE_TABLE } = await import("./editor/editor");
    const results: { name: string; pass: boolean; detail: string }[] = [];
    const add = (name: string, pass: boolean, detail: string) =>
      results.push({ name, pass, detail });

    // ?warp と同じ決定的な入力（乱数は使わない）
    const mkSrc = () => {
      const b = new Uint8Array(PIXELS);
      for (let i = 0; i < PIXELS; i++) b[i] = (i * 7 + ((i / WW) | 0) * 13) % 251;
      return b;
    };
    const src = mkSrc();
    // M10-4 P-1-1: 色index閉包テスト**専用**の疎な入力。mkSrc() は `% 251` で
    // 0..250 の全251値が出るため、平均もまた集合内に落ちて閉包テストが原理的に落ちない。
    // 値を3つに絞ると、2値の平均（19 / 124 / 106）が3つとも集合外になり補間を検出できる
    const CLOSURE_VALUES = [0, 37, 211] as const;
    const sparse = (() => {
      const b = new Uint8Array(PIXELS);
      for (let y = 0; y < HH; y++)
        for (let x = 0; x < WW; x++) b[y * WW + x] = CLOSURE_VALUES[(x + y) % 3];
      return b;
    })();
    /** テストが「補間を検出できる」ことの証明。0 ならテスト自体が壊れている */
    const countMutantOut = (b: Uint8Array, inSet: Set<number>) => {
      let n = 0;
      for (let i = 1; i < PIXELS; i++)
        if (!inSet.has(Math.round((b[i] + b[i - 1]) / 2))) n++;
      return n;
    };
    const SEED = 0x12345678;
    /** 実際の生成と同じシード派生（editor.buildWobbleFrames と同じ式） */
    const seedsFor = (k: number) => {
      const s = (SEED + Math.imul(k + 1, 0x9e3779b9)) >>> 0;
      return [s, (s ^ 0x6d2b79f5) >>> 0] as const;
    };
    const ALL: { label: string; kind: "line" | "whole"; s: 0 | 1 | 2 }[] = [];
    for (const kind of ["line", "whole"] as const)
      for (const s of [0, 1, 2] as const)
        ALL.push({ label: `${kind === "line" ? "線" : "全体"}/${["弱", "中", "強"][s]}`, kind, s });

    // ① 決定性: 同じシード・波長・振幅で2回作って1要素の違いもないこと
    {
      const { L, A } = WOBBLE_TABLE.whole[1];
      const [sx, sy] = seedsFor(0);
      const f1 = new WarpField();
      const f2 = new WarpField();
      f1.setValueNoise(sx, sy, L, A);
      f2.setValueNoise(sx, sy, L, A);
      let bad = 0;
      for (let i = 0; i < PIXELS; i++)
        if (f1.dx[i] !== f2.dx[i] || f1.dy[i] !== f2.dy[i]) bad++;
      // dx と dy が別シードであることも確認（同じだと斜めにずれるだけになる）
      let same = 0;
      for (let i = 0; i < PIXELS; i++) if (f1.dx[i] === f1.dy[i]) same++;
      add(
        "① 決定性（同じシードで完全一致）",
        bad === 0 && same < PIXELS * 0.01,
        `2回の差 ${bad} 要素 / dx===dy の画素 ${same}（別シードの証明・全 ${PIXELS} 中）`
      );
    }

    // ② 枚ごとに異なる: k=0,1,2 を同じ src に当てて、どの2枚も 30% 以上違うこと
    {
      let worst = 1;
      let worstLabel = "";
      const detail: string[] = [];
      for (const c of ALL) {
        const { L, A } = WOBBLE_TABLE[c.kind][c.s];
        const outs: Uint8Array[] = [];
        for (let k = 0; k < 3; k++) {
          const [sx, sy] = seedsFor(k);
          const f = new WarpField();
          f.setValueNoise(sx, sy, L, A);
          const o = new Uint8Array(PIXELS);
          applyWarp(src, o, f, null);
          outs.push(o);
        }
        let mn = 1;
        for (let a = 0; a < 3; a++)
          for (let b = a + 1; b < 3; b++) {
            let d = 0;
            for (let i = 0; i < PIXELS; i++) if (outs[a][i] !== outs[b][i]) d++;
            mn = Math.min(mn, d / PIXELS);
          }
        detail.push(`${c.label} ${(mn * 100).toFixed(1)}%`);
        if (mn < worst) {
          worst = mn;
          worstLabel = c.label;
        }
      }
      add(
        "② 枚ごとに異なる（最小の組で30%以上）",
        worst >= 0.3,
        `最小 ${(worst * 100).toFixed(1)}% (${worstLabel}) — ${detail.join(" / ")}`
      );
    }

    // ③ 色index閉包: 元に無い index が現れないこと
    // 入力は**疎な3値**（M10-4 P-1-1）。密な入力だと平均も集合内に落ちて検出できない
    {
      const inSet = new Set<number>(sparse);
      inSet.add(0);
      let bad = 0;
      let sample = "";
      for (const c of ALL) {
        const { L, A } = WOBBLE_TABLE[c.kind][c.s];
        const [sx, sy] = seedsFor(1);
        const f = new WarpField();
        f.setValueNoise(sx, sy, L, A);
        const o = new Uint8Array(PIXELS);
        applyWarp(sparse, o, f, null);
        for (let i = 0; i < PIXELS; i++)
          if (!inSet.has(o[i])) {
            bad++;
            if (!sample) sample = `${c.label}: 値 ${o[i]} @${i}`;
          }
      }
      const mutantOut = countMutantOut(sparse, inSet);
      add(
        "③ 色index閉包（補間が起きていない証明）",
        bad === 0 && mutantOut > 0,
        `入力に無い値 ${bad} 画素（6設定）／ 平均を取る参照実装なら ${mutantOut} 画素が集合外＝検出能力あり${
          sample ? ` (${sample})` : ""
        }`
      );
    }

    // ④ 原本不変: 3レイヤー分 applyWarp したあと src が1画素も変わらないこと
    {
      const srcs = [mkSrc(), mkSrc(), mkSrc()];
      const keep = srcs.map((b) => Uint8Array.from(b));
      const { L, A } = WOBBLE_TABLE.whole[2];
      const [sx, sy] = seedsFor(0);
      const f = new WarpField();
      f.setValueNoise(sx, sy, L, A);
      let changedOut = 0;
      for (let n = 0; n < 3; n++) {
        const o = new Uint8Array(PIXELS);
        applyWarp(srcs[n], o, f, null);
        for (let i = 0; i < PIXELS; i++) if (o[i] !== srcs[n][i]) changedOut++;
      }
      let srcBad = 0;
      for (let n = 0; n < 3; n++)
        for (let i = 0; i < PIXELS; i++) if (srcs[n][i] !== keep[n][i]) srcBad++;
      add(
        "④ 原本不変（適用元が1画素も変わらない）",
        srcBad === 0 && changedOut > 0,
        `原本の変化 ${srcBad} 画素 / 出力の変化 ${changedOut} 画素`
      );
    }

    // ⑤ レイヤー間の一致（M10-4 P-1-2: ?warp ⑤ と同じ「逆算照合」の形に揃える）。
    // 同じ入力同士を比べても「同じ処理なら同じ結果」しか言えないので、
    // **中身の違う2枚**（密／疎）に同じ場を当て、サンプル元座標を逆算して照合する
    {
      const a = mkSrc();
      const b = sparse;
      const { L, A } = WOBBLE_TABLE.line[1];
      const [sx, sy] = seedsFor(2);
      const f = new WarpField();
      f.setValueNoise(sx, sy, L, A);
      const oa = new Uint8Array(PIXELS);
      const ob = new Uint8Array(PIXELS);
      applyWarp(a, oa, f, null);
      applyWarp(b, ob, f, null);
      let bad = 0;
      for (let y = 0; y < HH; y++)
        for (let x = 0; x < WW; x++) {
          const i = y * WW + x;
          const px = Math.round(x - f.dx[i]);
          const py = Math.round(y - f.dy[i]);
          const oob = px < 0 || px >= WW || py < 0 || py >= HH;
          const ea = oob ? 0 : a[py * WW + px];
          const eb = oob ? 0 : b[py * WW + px];
          if (oa[i] !== ea || ob[i] !== eb) bad++;
        }
      add(
        "⑤ レイヤー間の一致（サンプル元座標の逆算照合）",
        bad === 0,
        bad === 0 ? "中身の違う2枚とも同一の写像" : `${bad} 画素が不一致`
      );
    }

    // ⑥ 振幅の上限: 全画素で |dx| <= A かつ |dy| <= A（値ノイズが -1..1 に収まる証明）
    {
      let over = 0;
      let worst = 0;
      const detail: string[] = [];
      for (const c of ALL) {
        const { L, A } = WOBBLE_TABLE[c.kind][c.s];
        const [sx, sy] = seedsFor(0);
        const f = new WarpField();
        f.setValueNoise(sx, sy, L, A);
        let mx = 0;
        for (let i = 0; i < PIXELS; i++) {
          const ax = Math.abs(f.dx[i]);
          const ay = Math.abs(f.dy[i]);
          if (ax > mx) mx = ax;
          if (ay > mx) mx = ay;
          // 浮動小数の丸めぶんだけ許容
          if (ax > A + 1e-5 || ay > A + 1e-5) over++;
        }
        if (mx / A > worst) worst = mx / A;
        detail.push(`${c.label} 最大 ${mx.toFixed(3)}/${A}`);
      }
      add(
        "⑥ 振幅の上限を超えない",
        over === 0,
        `超過 ${over} 画素（最大到達率 ${(worst * 100).toFixed(1)}%）— ${detail.join(" / ")}`
      );
    }

    // ⑦ 弱でも動く: 「線がふるえる・弱」で round が 0 でない画素が 10% 以上
    {
      const { L, A } = WOBBLE_TABLE.line[0];
      const detail: string[] = [];
      let worst = 1;
      for (let k = 0; k < 3; k++) {
        const [sx, sy] = seedsFor(k);
        const f = new WarpField();
        f.setValueNoise(sx, sy, L, A);
        let moved = 0;
        for (let i = 0; i < PIXELS; i++)
          if (Math.round(f.dx[i]) !== 0 || Math.round(f.dy[i]) !== 0) moved++;
        const r = moved / PIXELS;
        if (r < worst) worst = r;
        detail.push(`${k + 1}枚目 ${(r * 100).toFixed(1)}%`);
      }
      add(
        `⑦ 弱でも動く（線/弱 L=${L} A=${A}・10%以上）`,
        worst >= 0.1,
        `最小 ${(worst * 100).toFixed(1)}% — ${detail.join(" / ")}`
      );
    }

    // ⑧ 実測時間（ウォームアップ3回を除いた30回平均）
    {
      const { L, A } = WOBBLE_TABLE.whole[1];
      const [sx, sy] = seedsFor(0);
      const f = new WarpField();
      const dst = new Uint8Array(PIXELS);
      const bench = (fn: () => void) => {
        for (let k = 0; k < 3; k++) fn();
        const N = 30;
        const t0 = performance.now();
        for (let k = 0; k < N; k++) fn();
        return (performance.now() - t0) / N;
      };
      const noiseMs = bench(() => f.setValueNoise(sx, sy, L, A));
      const applyMs = bench(() => applyWarp(src, dst, f, null));
      const oneFrameOneLayer = noiseMs + applyMs; // 1コマ1レイヤー
      const total = 3 * (noiseMs + applyMs * 3); // 3レイヤー × 3枚
      add(
        "⑧ 実測時間（3レイヤー×3枚の合計）",
        total <= 60,
        `setValueNoise ${noiseMs.toFixed(2)} ms ／ applyWarp ${applyMs.toFixed(
          2
        )} ms ／ 1コマ1レイヤー ${oneFrameOneLayer.toFixed(
          2
        )} ms ／ **3レイヤー×3枚 合計 ${total.toFixed(2)} ms**`
      );
      (window as unknown as Record<string, unknown>).__wobbleBench = {
        setValueNoiseMs: +noiseMs.toFixed(3),
        applyWarpMs: +applyMs.toFixed(3),
        oneFrameOneLayerMs: +oneFrameOneLayer.toFixed(3),
        total3x3Ms: +total.toFixed(3),
      };
    }

    const allPass = results.every((r) => r.pass);
    document.body.innerHTML = `<div style="padding:16px;font:13px monospace;background:#fff">
      <h2 style="margin:0 0 10px">ゆらゆら差分の検証（?wobble）</h2>
      <p style="font-size:16px;font-weight:700;color:${allPass ? "#0a7" : "#c00"}">
        ${allPass ? "ALL PASS" : "FAIL あり"}</p>
      <table style="border-collapse:collapse">${results
        .map(
          (r) =>
            `<tr><td style="padding:3px 10px;border-bottom:1px solid #eee;color:${
              r.pass ? "#0a7" : "#c00"
            };font-weight:700">${r.pass ? "PASS" : "FAIL"}</td>
             <td style="padding:3px 10px;border-bottom:1px solid #eee">${r.name}</td>
             <td style="padding:3px 10px;border-bottom:1px solid #eee;color:#666">${r.detail}</td></tr>`
        )
        .join("")}</table></div>`;
    (window as unknown as Record<string, unknown>).__wobble = { allPass, results };
    return;
  }
  // M10-11: 縦書き検証ページ（devフック ?vtext）
  // ① 横書きが M10-10 と1画素も変わらないこと（旧実装のコピーと突き合わせ）
  // ②〜⑧ 縦書きの積み方・回転・句読点位置・クリップ
  if (import.meta.env.DEV && new URLSearchParams(location.search).has("vtext")) {
    const R = await import("./editor/raster");
    const { FONTS, fontDef, ensureFontsLoaded } = await import("./editor/fonts");
    const { W: WW, H: HH } = await import("./editor/model");
    await ensureFontsLoaded();
    const results: { name: string; pass: boolean; detail: string }[] = [];
    const add = (name: string, pass: boolean, detail: string) =>
      results.push({ name, pass, detail });

    // ---- M10-10 時点の textToMask を完全複製（横書きの同値比較用）----
    const oldTextToMask = (
      text: string,
      px: number,
      opts: { family: any; bold: boolean }
    ): { w: number; h: number; data: Uint8Array } | null => {
      const def = fontDef(opts.family);
      const bold = def.hasBold && opts.bold;
      const oversample = def.kind === "outline" ? 3 : 1;
      const renderPx = px * oversample;
      const fontStr = `${bold ? "bold " : ""}${renderPx}px "${def.cssFamily}"`;
      const probe = document.createElement("canvas").getContext("2d")!;
      probe.font = fontStr;
      const m = probe.measureText(text);
      const w = Math.min(WW, Math.ceil(m.width / oversample) + 2);
      const h = Math.min(HH, Math.ceil(px * 1.35) + 2);
      if (w <= 2 || text.length === 0) return null;
      const canvas = document.createElement("canvas");
      canvas.width = w * oversample;
      canvas.height = h * oversample;
      const c2 = canvas.getContext("2d")!;
      c2.font = fontStr;
      c2.textBaseline = "top";
      c2.fillStyle = "#000";
      c2.fillText(text, oversample, oversample);
      const img = c2.getImageData(0, 0, canvas.width, canvas.height).data;
      const data = new Uint8Array(w * h);
      if (oversample === 1) {
        for (let i = 0; i < w * h; i++) data[i] = img[i * 4 + 3] > 128 ? 1 : 0;
        return { w, h, data };
      }
      const sw = canvas.width;
      const area = oversample * oversample;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let sum = 0;
          for (let oy = 0; oy < oversample; oy++)
            for (let ox = 0; ox < oversample; ox++)
              sum += img[((y * oversample + oy) * sw + x * oversample + ox) * 4 + 3];
          data[y * w + x] = sum / area >= 128 ? 1 : 0;
        }
      }
      return { w, h, data };
    };

    /** マスク内の指定行範囲のインク外接矩形 */
    const bbox = (
      msk: { w: number; h: number; data: Uint8Array },
      y0 = 0,
      y1 = msk.h
    ) => {
      let mnx = 1e9, mny = 1e9, mxx = -1, mxy = -1, n = 0;
      for (let y = Math.max(0, y0); y < Math.min(msk.h, y1); y++)
        for (let x = 0; x < msk.w; x++)
          if (msk.data[y * msk.w + x]) {
            n++;
            if (x < mnx) mnx = x;
            if (x > mxx) mxx = x;
            if (y < mny) mny = y;
            if (y > mxy) mxy = y;
          }
      return n === 0
        ? null
        : { x: mnx, y: mny, w: mxx - mnx + 1, h: mxy - mny + 1, n, cx: (mnx + mxx) / 2, cy: (mny + mxy) / 2 };
    };

    // ① 横書きが M10-10 と一致
    //    M11-12 でクランプ（Math.min(W/H, …)）を廃止したので、**旧実装が切っていた範囲の中で**
    //    1画素も変わらないことを確認する（切られていたケース数も数値で残す＝これが直った不具合）
    {
      const TEXTS = ["あいうえお", "スピード", "（テスト）", "ABC123", "こんにちは、世界。", "？！", "Aa1"];
      let cases = 0, diffCases = 0, diffPixels = 0, wasClipped = 0, sample = "";
      for (const f of FONTS) {
        for (const size of f.sizes) {
          for (const bold of [false, true]) {
            for (const t of TEXTS) {
              const o = oldTextToMask(t, size, { family: f.key, bold });
              const nw = R.textToMask(t, size, { family: f.key, bold });
              cases++;
              if (!o || !nw) {
                if (!!o !== !!nw) { diffCases++; if (!sample) sample = `${f.key}/${size}/${t}: null不一致`; }
                continue;
              }
              if (nw.w > o.w || nw.h > o.h) wasClipped++; // 旧実装がここで文字を捨てていた
              let d = 0;
              if (nw.w < o.w || nw.h < o.h) d = -1; // 新しい方が小さいのは異常
              else
                for (let y = 0; y < o.h; y++)
                  for (let x = 0; x < o.w; x++)
                    if (o.data[y * o.w + x] !== nw.data[y * nw.w + x]) d++;
              if (d !== 0) {
                diffCases++;
                diffPixels += Math.max(0, d);
                if (!sample) sample = `${f.key}/${size}/bold=${bold}/"${t}"`;
              }
            }
          }
        }
      }
      add(
        "① 横書きが M10-10 と1画素も変わらない（旧マスクの範囲内で比較）",
        diffCases === 0,
        `ケース ${cases} / 差のあったケース ${diffCases} / 差分画素 ${diffPixels}` +
          ` / 旧実装が切り落としていたケース ${wasClipped}${sample ? ` (${sample})` : ""}`
      );
    }

    const FAM = "maru" as const;
    const PX = 24;
    const V = (t: string, px = PX, family: any = FAM, bold = false) =>
      R.textToMask(t, px, { family, bold, vertical: true })!;

    // ② 縦に積まれる（1列・上から下）
    {
      const m = V("あいうえお");
      const cells: (ReturnType<typeof bbox>)[] = [];
      for (let k = 0; k < 5; k++) cells.push(bbox(m, 1 + k * PX, 1 + (k + 1) * PX));
      const allInk = cells.every((c) => c && c.n > 0);
      const descending = cells.every((c, i) => i === 0 || (c && cells[i - 1] && c!.cy > cells[i - 1]!.cy));
      add(
        "② 縦書き「あいうえお」が1列・上から下に5文字",
        m.w === PX + 2 && m.h === PX * 5 + 2 && allInk && descending,
        `w=${m.w}(期待${PX + 2}) h=${m.h}(期待${PX * 5 + 2}) / 各セルにインク=${allInk} / 中心が下がる=${descending}`
      );
    }

    /** 横書き単体の縦横比と、縦書きセルの縦横比を比べて回転を判定 */
    const rotated = (ch: string) => {
      const hm = R.textToMask(ch, PX, { family: FAM, bold: false });
      const hb = hm ? bbox(hm) : null;
      const vm = V(ch);
      const vb = bbox(vm, 1, 1 + PX);
      if (!hb || !vb) return null;
      const hr = hb.w / hb.h;
      const vr = vb.w / vb.h;
      return { hr: +hr.toFixed(3), vr: +vr.toFixed(3), isRotated: Math.abs(vr - 1 / hr) < Math.abs(vr - hr) };
    };

    // ③ 長音「ー」が回転
    {
      const r = rotated("ー");
      add("③ 「ー」が90°回転（縦棒になる）", !!r?.isRotated, r ? `横比=${r.hr} 縦比=${r.vr} → 回転=${r.isRotated}` : "測定不能");
    }
    // ④ 括弧が回転
    {
      const a = rotated("（"), b = rotated("」");
      add(
        "④ 括弧「（」「」」が回転",
        !!a?.isRotated && !!b?.isRotated,
        `（: 横比=${a?.hr} 縦比=${a?.vr} 回転=${a?.isRotated} ／ 」: 回転=${b?.isRotated}`
      );
    }
    // ⑤ 半角英数が回転・セル内に収まる
    {
      const m = V("ABC123");
      let inCell = true;
      const rots: boolean[] = [];
      for (const ch of ["A", "1"]) rots.push(!!rotated(ch)?.isRotated);
      for (let k = 0; k < 6; k++) {
        const b = bbox(m, 1 + k * PX, 1 + (k + 1) * PX);
        if (!b) { inCell = false; break; }
        if (b.x < 0 || b.x + b.w > m.w) inCell = false;
      }
      add(
        "⑤ 半角英数が回転し、各セル内に収まる",
        rots.every(Boolean) && inCell && m.h === PX * 6 + 2,
        `A・1 の回転=${JSON.stringify(rots)} / 全6セルが枠内=${inCell} / h=${m.h}`
      );
    }
    // ⑥ 句読点が右上寄り・回転しない
    {
      const m = V("こんにちは、世界。");
      const idx = [..."こんにちは、世界。"];
      const kutenCells = idx.map((c, i) => ({ c, i })).filter((o) => o.c === "、" || o.c === "。");
      const half = PX / 2;
      const res = kutenCells.map((o) => {
        const b = bbox(m, 1 + o.i * PX, 1 + (o.i + 1) * PX)!;
        const cellCx = 1 + half, cellCy = 1 + o.i * PX + half;
        return { c: o.c, right: b.cx > cellCx, top: b.cy < cellCy, cx: +b.cx.toFixed(1), cy: +b.cy.toFixed(1) };
      });
      const r = rotated("、");
      add(
        "⑥ 句読点が右上寄り・回転しない",
        res.every((o) => o.right && o.top) && r?.isRotated === false,
        `${res.map((o) => `${o.c}:右=${o.right} 上=${o.top}`).join(" / ")} ／ 「、」回転=${r?.isRotated}`
      );
    }
    // ⑦ ？！が回転しない
    {
      const q = rotated("？"), e = rotated("！");
      add(
        "⑦ 「？」「！」は回転しない",
        q?.isRotated === false && e?.isRotated === false,
        `？: 横比=${q?.hr} 縦比=${q?.vr} 回転=${q?.isRotated} ／ ！: 回転=${e?.isRotated}`
      );
    }
    // ⑧ M11-12: 240px を超える長文が**切られない**（旧実装は下端でクリップしていた）
    {
      let err = "";
      let m: { w: number; h: number; data: Uint8Array } | null = null;
      const N = 40;
      try {
        m = R.textToMask("あ".repeat(N), PX, { family: FAM, bold: false, vertical: true });
      } catch (e) {
        err = String(e);
      }
      add(
        "⑧ 240px を超える長文が切られない（M11-12 でクランプ廃止・例外なし）",
        !err && !!m && m.h === PX * N + 2 && m.w === PX + 2,
        err
          ? `例外: ${err}`
          : `h=${m?.h}（期待 ${PX * N + 2}・旧実装は ${HH} で切っていた）/ w=${m?.w}`
      );
    }

    // ---- M11-12: 改行と、はみ出しの保持 ----

    /** マスク a の y0 から h 行と、マスク b の y1 から h 行が同じか（幅は狭い方に合わせる） */
    const bandEq = (
      a: { w: number; h: number; data: Uint8Array },
      ay0: number,
      b: { w: number; h: number; data: Uint8Array },
      by0: number,
      h: number
    ) => {
      const w = Math.min(a.w, b.w);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
          if (a.data[(ay0 + y) * a.w + x] !== b.data[(by0 + y) * b.w + x]) return false;
      return true;
    };
    /** マスクの列 [x0, x0+w) を切り出す */
    const colBand = (m: { w: number; h: number; data: Uint8Array }, x0: number, w: number) => {
      const d = new Uint8Array(w * m.h);
      for (let y = 0; y < m.h; y++)
        for (let x = 0; x < w; x++) d[y * w + x] = m.data[y * m.w + x0 + x] ?? 0;
      return { w, h: m.h, data: d };
    };
    const LH = Math.ceil(PX * 1.35); // 行送り

    // ⑨ 横書きの改行: 行が下へ・各行は1行だけで作ったものと同じ
    {
      const two = R.textToMask("あ\nい", PX, { family: FAM, bold: false })!;
      const a1 = R.textToMask("あ", PX, { family: FAM, bold: false })!;
      const b1 = R.textToMask("い", PX, { family: FAM, bold: false })!;
      const okH = two.h === LH * 2 + 2;
      const row1 = bandEq(two, 1, a1, 1, LH);
      const row2 = bandEq(two, 1 + LH, b1, 1, LH);
      add(
        "⑨ 横書きの改行: 行が下へ進み、各行は1行だけのときと同じ",
        okH && row1 && row2,
        `h=${two.h}（期待 ${LH * 2 + 2}）/ 1行目一致=${row1} / 2行目一致=${row2}`
      );
    }
    // ⑩ 縦書きの改行: 列が**左へ**進む（1列目が一番右）
    {
      const two = R.textToMask("あ\nい", PX, { family: FAM, bold: false, vertical: true })!;
      const a1 = V("あ");
      const b1 = V("い");
      const okW = two.w === PX * 2 + 2 && two.h === PX + 2;
      // 右の列（x = 1+PX 〜）が1列目「あ」・左の列（x = 1 〜）が2列目「い」
      const right = colBand(two, 1 + PX, PX);
      const left = colBand(two, 0, PX + 1);
      const rightIsFirst = bandEq(right, 0, colBand(a1, 1, PX), 0, two.h);
      const leftIsSecond = bandEq(left, 0, b1, 0, two.h);
      add(
        "⑩ 縦書きの改行: 列が左へ進む（1列目が一番右）",
        okW && rightIsFirst && leftIsSecond,
        `w=${two.w}(期待${PX * 2 + 2}) h=${two.h}(期待${PX + 2}) / 右列=1列目 ${rightIsFirst} / 左列=2列目 ${leftIsSecond}`
      );
    }
    // ⑪ 空行も1行ぶんの高さを取る
    {
      const m = R.textToMask("あ\n\nあ", PX, { family: FAM, bold: false })!;
      const mid = bbox(m, 1 + LH, 1 + LH * 2);
      const bottom = bbox(m, 1 + LH * 2, 1 + LH * 3);
      add(
        "⑪ 空行も1行ぶんの高さを取る（3行ぶんの高さ・真ん中は空）",
        m.h === LH * 3 + 2 && mid === null && bottom !== null,
        `h=${m.h}（期待 ${LH * 3 + 2}）/ 2行目のインク=${mid ? mid.n : 0} / 3行目のインク=${bottom ? bottom.n : 0}`
      );
    }
    // ⑫ 320px を超える長文が切られない（はみ出しの保持）
    {
      const t = "あ".repeat(30); // 24px × 30 = 720px 相当
      const m = R.textToMask(t, PX, { family: FAM, bold: false })!;
      const last = bbox(m, 0, m.h);
      add(
        "⑫ キャンバス幅を超える横書きが切られない",
        m.w > WW && !!last && last.x + last.w > WW,
        `w=${m.w}（キャンバス ${WW}）/ インクの右端=${last ? last.x + last.w : -1}`
      );
    }

    const allPass = results.every((r) => r.pass);
    // 見た目の確認用に縦書きサンプルを 1画素=3px で描く
    const draw = (t: string) => {
      const m = R.textToMask(t, PX, { family: FAM, bold: false, vertical: true });
      if (!m) return "<span>（生成なし）</span>";
      const s = 3;
      const cv = document.createElement("canvas");
      cv.width = m.w * s;
      cv.height = m.h * s;
      const c = cv.getContext("2d")!;
      c.fillStyle = "#fff";
      c.fillRect(0, 0, cv.width, cv.height);
      c.fillStyle = "#111";
      for (let y = 0; y < m.h; y++)
        for (let x = 0; x < m.w; x++) if (m.data[y * m.w + x]) c.fillRect(x * s, y * s, s, s);
      return `<figure style="margin:0 14px 0 0;display:inline-block;vertical-align:top">
        <img src="${cv.toDataURL()}" style="image-rendering:pixelated;border:1px solid #ccc">
        <figcaption style="font:11px monospace;text-align:center">${t}</figcaption></figure>`;
    };
    document.body.innerHTML = `<div style="padding:16px;font:13px monospace;background:#fff">
      <h2 style="margin:0 0 10px">縦書き検証（?vtext）</h2>
      <p style="font-size:16px;font-weight:700;color:${allPass ? "#0a7" : "#c00"}">
        ${allPass ? "ALL PASS" : "FAIL あり"}</p>
      <table style="border-collapse:collapse;margin-bottom:16px">${results
        .map(
          (r) =>
            `<tr><td style="padding:3px 10px;border-bottom:1px solid #eee;color:${
              r.pass ? "#0a7" : "#c00"
            };font-weight:700">${r.pass ? "PASS" : "FAIL"}</td>
             <td style="padding:3px 10px;border-bottom:1px solid #eee">${r.name}</td>
             <td style="padding:3px 10px;border-bottom:1px solid #eee;color:#666">${r.detail}</td></tr>`
        )
        .join("")}</table>
      <div>${["あいうえお", "スピード", "（テスト）", "ABC123", "こんにちは、世界。", "？！"].map(draw).join("")}</div></div>`;
    (window as unknown as Record<string, unknown>).__vtext = { allPass, results };
    return;
  }
  // M10-1c: 文字マスク検証ページ（devフック ?textmask）
  // 5書体×各サイズを textToMask に通し、1画素=1px で並べる。
  // 参照ビットマップ（tools/fonts/verify_text_mask.ts の出力 JSON）を
  // ?textmask&ref=/path.json で渡すと、差分画素数を数値で出す。
  if (import.meta.env.DEV && new URLSearchParams(location.search).has("textmask")) {
    const R = await import("./editor/raster");
    const { FONTS, ensureFontsLoaded } = await import("./editor/fonts");
    const SAMPLE = "あいうえお アイウエオ 漢字 ABC 123";
    document.body.innerHTML = `<div style="padding:16px;background:#fff">
      <h2 style="margin:0 0 4px">文字マスク検証（1画素=1px 等倍）</h2>
      <p style="margin:0 0 12px;font-size:12px">見本: ${SAMPLE}　／　dot系=alpha&gt;128・outline系=3倍レンダ→3×3平均→&gt;=128</p>
      <div id="tm"></div></div>`;
    const host = document.getElementById("tm")!;
    await ensureFontsLoaded();
    // 参照 JSON（任意）。±1px の平行移動を許容して最小差分を求める
    const refUrl = new URLSearchParams(location.search).get("ref");
    let refs: Record<string, { w: number; h: number; bits: string }> | null = null;
    if (refUrl) {
      try {
        refs = (await (await fetch(refUrl)).json()).refs;
      } catch {
        /* 参照なしでも描画だけは出す */
      }
    }
    // 許容する平行移動量。Skia(参照生成) と DirectWrite(WebView2) で textBaseline="top" の
    // 原点解釈が違い、**そのズレは em サイズに比例する**（美咲で 8px→1px / 16px→2px / 24px→3px）。
    // 固定 ±1px だと大きいサイズで一致しなくなるので、サイズに比例させる。
    // 平行移動だけで diff=0 になること自体が「設計グリッドが無傷」であることの証拠。
    const shiftRange = (px: number) => Math.max(1, Math.round(px / 8) + 1);
    const bestDiff = (
      mask: { w: number; h: number; data: Uint8Array },
      ref: { w: number; h: number; bits: string },
      px: number
    ) => {
      const RANGE = shiftRange(px);
      let best = Infinity;
      let at = "";
      for (let dy = -RANGE; dy <= RANGE; dy++) {
        for (let dx = -RANGE; dx <= RANGE; dx++) {
          let d = 0;
          for (let y = 0; y < ref.h; y++) {
            for (let x = 0; x < ref.w; x++) {
              const sx = x + dx;
              const sy = y + dy;
              const v =
                sx >= 0 && sx < mask.w && sy >= 0 && sy < mask.h ? mask.data[sy * mask.w + sx] : 0;
              if (v !== Number(ref.bits[y * ref.w + x])) d++;
            }
          }
          if (d < best) {
            best = d;
            at = `dx=${dx},dy=${dy}`;
          }
        }
      }
      return { best, at };
    };
    const results: Record<string, unknown> = {};
    for (const f of FONTS) {
      for (const px of f.sizes) {
        const mask = R.textToMask(SAMPLE, px, { family: f.key, bold: false });
        const row = document.createElement("div");
        row.style.cssText = "margin:0 0 10px;font:11px monospace";
        let note = "";
        if (mask && refs && refs[`${f.key}@${px}`]) {
          const r = bestDiff(mask, refs[`${f.key}@${px}`], px);
          const chars = [...SAMPLE].filter((c) => c !== " ").length;
          note = `　diff=${r.best} (${r.at}) / 1文字あたり ${(r.best / chars).toFixed(2)} 画素`;
          results[`${f.key}@${px}`] = { diff: r.best, at: r.at, perChar: r.best / chars };
        }
        row.textContent = `${t(f.labelKey)} ${px}px${note}`;
        host.appendChild(row);
        if (mask) {
          const cv = document.createElement("canvas");
          cv.width = mask.w;
          cv.height = mask.h;
          cv.style.cssText = "display:block;border:1px solid #ccc;background:#fff;margin:2px 0 0";
          const c = cv.getContext("2d")!;
          c.fillStyle = "#000";
          for (let y = 0; y < mask.h; y++)
            for (let x = 0; x < mask.w; x++)
              if (mask.data[y * mask.w + x]) c.fillRect(x, y, 1, 1);
          host.appendChild(cv);
        }
      }
    }
    (window as unknown as Record<string, unknown>).__textmask = results;
    return;
  }
  if (import.meta.env.DEV && new URLSearchParams(location.search).has("editor")) {
    // 開発用: Tauriなしでエディタを確認する（?editor / ?editor&kwz=/xxx.kwz でインポート経路）
    const kwzUrl = new URLSearchParams(location.search).get("kwz");
    // V168: `&proj=<url>` で .memoanima（PV5/PV6）を開く。再現データ（1,098コマ×20L・PV6）を
    // Tauri 無しで開いて、保存の待ち・書き出しの1コマ起こしを検証するため（DEV 限定・本番では消える）。
    // **読むだけ**（Tauri が無いので保存は Rust に届かない＝ファイルには一切書かれない）
    const projUrl = new URLSearchParams(location.search).get("proj");
    if (kwzUrl) {
      const buf = await (await fetch(kwzUrl)).arrayBuffer();
      const { project } = await importFlipnote(buf, kwzUrl);
      showEditor(project, null);
    } else if (projUrl) {
      const { projectFromBytes } = await import("./editor/serialize");
      const bytes = new Uint8Array(await (await fetch(projUrl)).arrayBuffer());
      showEditor(await projectFromBytes(bytes), null);
    } else {
      showEditor(newProject("デザイン確認"), null);
    }
    // V165: `&tool=eraser` で道具を選んだ状態から始める。**道具ごとに違う面**（消しゴムの
    // 「かすり消し」など）を検証・撮影するのに、ヘッドレスでは押しに行けないため
    //（`&kwz=` と同じ DEV 限定の入口。本番ビルドではこの分岐ごと消える）。
    // **道具列のボタンを押す**＝利用者と同じ道を通す（Editor の私有メソッドには触らない）
    const tool = new URLSearchParams(location.search).get("tool");
    if (tool) {
      document
        .querySelector<HTMLElement>(`#ed-tools .tool[data-tool="${CSS.escape(tool)}"]`)
        ?.click();
    }
    return;
  }
  // M10-19: 本番のどの起動経路（初回ガイド・ライブラリ消失の空状態含む）でも必ず効くよう
  // 早期に設置（DEV 専用の ?warp 等の検証ページは対象外でよい）
  setupContextMenuBlock();
  try {
    const info = await invoke<{ name: string; version: string; milestone: string }>(
      "app_info"
    );
    appInfoCache = info;
    // V154b (W-10): **常時オンのログ**の1行目。何が起きたかを追うには、まず
    // 「どの版が、いつ起動したか」が要る（利用者名・作品名は書かない）
    invoke("append_log", {
      text: `[${new Date().toISOString()}] [app] start v${info.version}`,
    }).catch(() => {});
    // ヘッダーはバージョンのみ（非公式・非営利の表明は設定→バージョン情報と README.txt に集約）
    $("#app-meta").textContent = `v${info.version}`;
  } catch {
    /* noop */
  }
  try {
    settings = await invoke<Settings>("load_settings");
  } catch {
    settings = {};
  }
  // V159 (G-1/G-3): 性能ログの配線。**設定を読んだ直後・画面を組む前**に済ませる——
  // ライブラリ画面の重さも測りたいので、エディタを開くより先に生きている必要がある。
  //
  // 書くのは `perf.ts` が組み立てた行だけ（操作名＋数値）。ここでは時刻を頭に足して
  // 既存の `memoanima.log` へ流すだけ＝**新しいファイルは作らない**（W-10 の枠に相乗り）。
  setPerfSink((text) =>
    invoke("append_log", { text: `[${new Date().toISOString()}] ${text}` }).catch(() => {})
  );
  // V172 (G-2): 音の state（interrupted / closed …）も同じログへ。行の形は audio.ts の logState が決める
  // （state・visibility・秒数だけ＝作品名は書けない）
  setAudioLogSink((text) =>
    invoke("append_log", { text: `[${new Date().toISOString()}] ${text}` }).catch(() => {})
  );
  setBusyImpl(busyOverlay);
  startLongTaskWatch();
  // 閉じるときに溜まっている行を落とさない（最後の1秒ぶんが消えると、
  // 「重かった操作のあとアプリを閉じた」という一番知りたい場面が丸ごと欠ける）
  window.addEventListener("pagehide", () => perfFlush());
  // M12-1a: 表示言語を決めて静的 DOM へ流し込む（settings.lang → navigator.language → 既定 en）。
  // 切替 UI は M12-2。ここでは「読む・不正値を弾く・判定する」までを配線する
  setLang(detectLang(settings.lang));
  applyI18n(document);
  applyIcons(document); // V171: index.html の data-icon に線画を差す（applyI18n の後＝textContent で消えた子を作り直す）
  // U-1: 更新の確認を**ここで投げる**（await しない）。以降の起動処理と並行して走らせるため。
  // 起動処理の最後で投げると、途中のモーダル（オートセーブの復元など）を人が答えるまで
  // **確認が始まってすらいない**状態になる（実測で判明したので、投げる場所を前へ出した）。
  // オフの人はここで何もしない＝通信そのものが起きない
  beginStartupUpdateCheck();
  // V193 (A-95): Discord のプレイ状況。**待たない**（Rust はチャンネルに積むだけ・つなぐのは専用のスレッド）。
  // 言語が決まってから呼ぶ（details は UI の言語の 1 文）。オフの人は enabled: false を渡すだけ＝スレッドも立たない
  syncDiscordPresence();
  // 動的に書き換わるノード（data-i18n を振っていない）の初期値。どちらも起動時は hidden
  setIconLabel($("#ed-title"), "pen", t("ed.title.newNote.label")); // V171: ✏ → pen
  setIconLabel($("#import-label"), "import", t("imp.progress.label")); // V171: 📥 → import
  // M10-20: 並び順を設定から復元（項目なし・不正値は "manual"＝従来挙動）
  library.shelfSort =
    settings.shelfSort === "name" || settings.shelfSort === "date"
      ? settings.shelfSort
      : "manual";
  // M7-1 R-A: settings.json 破損回復（.broken 退避済み・既定値で起動）の案内
  if ((settings as Record<string, unknown>).__recovered) {
    delete (settings as Record<string, unknown>).__recovered;
    logError("recovery", t("err.settings.recovered.log.msg"));
    await modal((close) => {
      const box = document.createElement("div");
      box.innerHTML = `
        <p class="modal-msg"><b>${t("err.settings.recovered.label")}</b><br>
        ${t("err.settings.recovered.msg").split("\n").join("<br>")}</p>
        <div class="modal-actions"><button class="btn primary">OK</button></div>`;
      (box.querySelector("button") as HTMLElement).addEventListener("click", () => close(null));
      return box;
    });
  }
  // M11-10: ショートカットの割り当てを復元（壊れた項目だけ捨てて既定へ）
  keys = sanitizeKeysSettings(settings.keys);
  applyKeys();
  // M7-2b: ⚙ = 設定メニュー（エクスプローラー直結を廃止。フォルダ変更はメニュー内へ移設）
  $("#lib-change-dir").addEventListener("click", () => void openSettingsMenu());
  // V198 (A-104 E-1): 「ギャラリー」＝既定のブラウザでギャラリーを開くだけ（画面は変えない・設定に関係なく使える）
  $("#lib-gallery").addEventListener("click", () => openGalleryUrl(GALLERY_URL));
  // M12-E: 誤リロードのガードと、危ない操作の直前オートセーブ。**アプリの生存中ずっと**張る
  // （エディタの mount/unmount には紐づけない。中の判定は `editorOpen` で行う）。
  // keydown は **capture** ＝ 既存の bubble のハンドラとは別の口。順序は変えない。
  window.addEventListener("keydown", reloadGuardHandler, true);
  // V169 (A): Alt 単独の既定動作（Win32 の SC_KEYMENU＝メニュー操作モード）に入れない。
  // ページが処理済みにすれば WebView2 は DefWindowProc へ流さない。keydown で印が立ち keyup で発火するので**両方**止める。
  // altKey・keyup の配信・OS のキー状態は変わらない＝スポイト（M16 K-4）・タップ（V165 D-4）・Alt+F4 は無傷。
  // `repeat` も文字入力中も止める（Alt 単独は文字を作らない）。伝播は止めない（既存ハンドラの順序は不変）。
  // **アプリの生存中ずっと・1か所**（reloadGuardHandler と同じ流儀＝window の capture）。
  // 原因は V166 が「候補1と確定したら初めて止める」と待っていたもの（editor.ts の V166 (C)）——
  // 2026-09-04 の実機ログ `[V167 C] alt unbalanced down=1 up=2`（1回の押し離しで keyup が2回＝
  // 2回目の keydown がメニューモードを抜けるのに消費された）で確定した
  window.addEventListener("keydown", loneAltGuard, true);
  window.addEventListener("keyup", loneAltGuard, true);
  // V153: ホーム画面のショートカット（いまは「設定を開く」1つ）。**アプリの生存中ずっと**張り、
  // 中の判定で「ホームのときだけ」に絞る（reloadGuardHandler と同じ流儀）
  window.addEventListener("keydown", homeKeyHandler);
  // V165 (D-4): 単体タップは離したときに判定する。候補は blur とポインタ操作で捨てる
  window.addEventListener("keyup", homeKeyUpHandler);
  window.addEventListener("blur", homeModTapCancel);
  window.addEventListener("pointerdown", homeModTapCancel, true);
  document.addEventListener("visibilitychange", hiddenAutosaveHandler);
  // M7-2b: ディスプレイ設定の復元（破損値は既定へ）
  await applyDisplaySettings(settings.display);
  await firstRunGate();
  // M7-1 R-A: ライブラリフォルダ消失（USB抜き・改名）→ 設定は保持し、選び直しの空状態
  const dirOk = await invoke<boolean>("dir_exists", { path: settings.libraryDir! }).catch(
    () => true // チェック自体の失敗は従来経路に任せる
  );
  if (!dirOk) {
    showMissingLibraryState();
    return;
  }
  // M7-1 R-A: 索引破損 → .broken 退避＋ディスク再構築（取り込み済みファイルは無事）
  const indexRecovered = await invoke<boolean>("library_health", {
    libRoot: settings.libraryDir!,
  }).catch(() => false);
  if (indexRecovered) {
    logError(
      "recovery",
      t("err.libraryIndex.rebuilt.log.msg", { dir: settings.libraryDir })
    );
    toast(t("lib.indexRebuilt.toast"));
  }
  await library.mount(settings.libraryDir!, libraryCallbacks);
  library.bindTransport();
  await setupFileDrop();
  // M7-2: 初回ガイド（画面が揃ってから。完了/スキップで guideDone 保存・以後は出ない）
  if (!settings.guideDone) await startGuideFlow(false);
  await checkAutosave();
  openedStartupDone(); // ★V230 (A-148): 起動のときに受けたファイルは、ここから道に乗せる
  // U-1: 確認の**結果**を出す。通信は起動の早い段階から走っているので、ここは待ち合わせるだけ。
  // **await しない**＝この先どれだけ待たされても起動処理は完了している
  //（ネットワークが無い / 遅い環境で体感が変わらないこと・REQ §4 非機能要件）
  if (updateCheckEnabled()) await updateNoticeOnce(); // 初回だけ一言（オフの人には出さない）
  // V193b: Discord のプレイ状況の初回の知らせは**出さない**（作者決定 2026-10-04・本体で案内しない・Discord 側でもオフにできる）
  void finishStartupUpdateCheck();
});

/** M7-1 R-A: ライブラリフォルダが見つからないときの空状態（設定は消さない・選び直しで復帰） */
function showMissingLibraryState() {
  const shelf = $("#shelf-grid");
  const albums = $("#albums-list");
  const title = $("#shelf-title");
  if (title) title.textContent = t("lib.missing.heading.label");
  if (albums) albums.innerHTML = "";
  if (shelf) {
    shelf.innerHTML = "";
    const box = document.createElement("div");
    box.className = "lib-missing";
    box.innerHTML = `
      <p><b>${t("lib.missing.label")}</b></p>
      <p class="hintline">${escapeHtml(settings.libraryDir ?? "")}</p>
      <p class="hintline">${t("lib.missing.hint")}</p>
      <button class="btn primary" id="lib-missing-pick">${iconLabelHtml("folder", t("lib.missing.pick.btn"))}</button>`;
    shelf.appendChild(box);
    (box.querySelector("#lib-missing-pick") as HTMLElement).addEventListener("click", async () => {
      if (await chooseLibraryDir()) {
        await library.mount(settings.libraryDir!, libraryCallbacks);
        library.bindTransport();
        await setupFileDrop();
        // ★V230 (A-148・独立レビューの指摘 2): 起動の手続きと同じ順（初回ガイド → 復元の提案）を通してから、受けたファイルを乗せる
        if (!settings.guideDone) await startGuideFlow(false);
        await checkAutosave();
        toast(t("lib.dirChanged.toast", { dir: settings.libraryDir }));
        openedStartupDone(); // ★V230 (A-148): 選び直して開けるようになってから
      }
    });
  }
}

const libraryCallbacks = {
  openEditorWithNote,
  openEditorWithProject,
  newNote,
  // V200 (A-100): アルバムの「まとめて .memoanima にする」。走っているあいだ（確認の前の数えも）はフォルダ・1 件の取り込みを始めない
  convertAlbumNotes: (album: string) => void convertAlbumNotes(album),
  kwzBatchBusy: () => kwzBatchRunning,
  // ★V230 (A-150): ライブラリから書き出したときの「保存先を開く」も書き出したファイル（作品を渡さない）
  openExport: (source: FrameSource, baseName: string, audio?: ExportAudioSource | null) =>
    void openExportDialog(source, baseName, null, audio, undefined),
  confirm: confirmDialog,
  prompt: promptDialog,
  toast,
  // V154b (W-10): 節目のログ（復元の件数など）。エディタと同じ流し先
  appendLog: (text: string) =>
    invoke("append_log", { text: `[${new Date().toISOString()}] ${text}` }).catch(() => {}),
  // V173 (A-66): 取り込みの失敗のログ。**パスと作品名を落としてから**書く（W-10）。
  // `known` には分かっているパスを渡してもらう（完全一致で先に消す＝名前に空白があっても残らない）
  logError: (kind: string, detail: string, known?: string[]) =>
    logError(kind, importLogSafe(detail, known ?? [])),
  // V173 (A-66): 失敗の理由を見せる（閉じるだけのダイアログ）
  notice: noticeDialog,
  // M10-20: 並び順は変えた瞬間に保存（文字設定と同じ流儀）
  onShelfSortChange: (v: "manual" | "name" | "date") => {
    settings.shelfSort = v;
    invoke("save_settings", { settings }).catch(() => {});
  },
  // M11-3: 「📁 移動」の移動先ピッカー（保存先ピッカーと同じ modal() の流儀）
  pickAlbum,
};
