// M12-1a: i18n の機械チェック（引数不要:  npx tsx scripts/m1201_i18n_check.ts）
//
// 設計は docs/REQ_M12_i18n_master.md §3-f。この回（M12-1a）で有効にするのは 3/4/5 で、
// 1（キー集合の一致）と 2（プレースホルダの一致）は **枠だけ作って M12-2 で有効化**する
// （いまは en.ts が空なので、比較しても全キーが「未訳」になるだけで意味がない）。
//
//   1. キー集合の一致（5言語）        … 枠のみ・en が空でないときだけ実行
//   2. プレースホルダ {..} の一致      … 枠のみ（同上）
//   3. 文字数の上限 × 言語別係数        … **ja で有効**。超過は警告一覧。`.modal` 系だけエラー
//   4. 未使用キーの検出                 … **有効**（削除はしない・一覧のみ）
//   5. ハードコード残りの検出           … **有効**（対象は index.html と src/main.ts のみ）
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
// L-2: 言語コードは `LANGS` が正。**型だけ**取る（値を import すると辞書を読み込むので、
// esbuild が消せる `import type` にしてある）。綴りを間違えた言語はここで気づける
import type { Lang } from "../src/i18n";
import { editorSourceFiles } from "./editorSource";

const REPO = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const read = (p: string) => readFileSync(`${REPO}/${p}`, "utf8");

let pass = 0;
let fail = 0;
const warnings: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else {
    fail++;
    console.log(`NG ${name}${detail ? ` ${detail}` : ""}`);
  }
}

// ---------------- 対象ファイル ----------------
const mainSrc = read("src/main.ts");
const htmlSrc = read("index.html");
// ★V213 (M-2a): editor.ts の描く処理はコア（src/editor/core/editorCore.ts）へ移った。editor.ts とコアを**ファイルごと**に
//  同じ扱いで舐める（editorSource.ts の一覧。コアが無い前の木では editor.ts だけ＝前と同じ数）
const EDITOR_FILES: readonly (readonly [string, string])[] = editorSourceFiles(REPO).map(({ file, text }) => [file, text] as const); // M12-1b から検査対象
const jaSrc = read("src/i18n/ja.ts");

/** キー化を終えたファイル。**ここに足すと検査4・5・6・7 の対象になる**。
 *  M12-1c-2 で残り全部を足した＝**フロントの日本語はこの一覧と main.ts / editor.ts / index.html に閉じている**。
 *  新しくファイルを作って画面に文字を出すときは、ここへ足すこと（足さないと検査が沈黙する）。 */
const KEYED_FILES: readonly (readonly [string, string])[] = [
  // M12-1c-1
  ["src/library.ts", read("src/library.ts")],
  ["src/guide.ts", read("src/guide.ts")],
  ["src/keymap.ts", read("src/keymap.ts")],
  // M12-1c-2
  ["src/i18n/defaults.ts", read("src/i18n/defaults.ts")],
  ["src/editor/raster.ts", read("src/editor/raster.ts")],
  ["src/editor/exporter.ts", read("src/editor/exporter.ts")],
  ["src/editor/audio.ts", read("src/editor/audio.ts")],
  ["src/editor/model.ts", read("src/editor/model.ts")],
  ["src/editor/serialize.ts", read("src/editor/serialize.ts")],
  ["src/editor/kwzImport.ts", read("src/editor/kwzImport.ts")],
  ["src/editor/frameClip.ts", read("src/editor/frameClip.ts")],
  ["src/editor/wobble.ts", read("src/editor/wobble.ts")],
  ["src/editor/imageConvert.ts", read("src/editor/imageConvert.ts")],
  ["src/editor/layerTree.ts", read("src/editor/layerTree.ts")],
  ["src/editor/warp.ts", read("src/editor/warp.ts")],
  ["src/editor/render.ts", read("src/editor/render.ts")],
  ["src/editor/history.ts", read("src/editor/history.ts")],
  ["src/editor/fonts.ts", read("src/editor/fonts.ts")],
  ["src/ui/slider.ts", read("src/ui/slider.ts")],
  // M12-C: 新しく作ったファイルは**ここへ足さないと検査が沈黙する**（M12-1b-2 で踏んだ穴）。
  // 中身は純関数だけで画面文言は持たないが、後から足されたときに気づけるように載せておく
  ["src/editor/cursor.ts", read("src/editor/cursor.ts")],
  // M17: マイ柄（純関数・画面文言なし）。cursor.ts と同じ理由で載せる（検査5・9 の被覆を欠かさない）
  ["src/editor/customTone.ts", read("src/editor/customTone.ts")],
  // V191 (A-89): 1px の線（純関数・画面文言なし）。cursor.ts / customTone.ts と同じ理由で載せる
  ["src/editor/line1px.ts", read("src/editor/line1px.ts")],
  // V208 (A-119): 範囲選択の境目の線（純関数・画面文言なし）。cursor.ts / line1px.ts と同じ理由で載せる
  ["src/editor/selOutline.ts", read("src/editor/selOutline.ts")],
  // V192 (A-93): 縮め方・広げ方（downscale.ts は純関数・scaledView.ts は表示の共通の出口。どちらも画面文言なし）。同じ理由で載せる
  ["src/editor/downscale.ts", read("src/editor/downscale.ts")],
  ["src/editor/scaledView.ts", read("src/editor/scaledView.ts")],
  // V193 (A-95): Discord のプレイ状況（純関数・details のキーを `*Key: "…"` で持つ＝検査4 がここで拾う）
  ["src/discordPresence.ts", read("src/discordPresence.ts")],
  // V195 (A-96・A-98・A-99): ▶ の始めるコマ・拡大の余白・色の帯から消す前の調べ（どれも純関数・画面文言なし）。同じ理由で載せる
  ["src/editor/playStart.ts", read("src/editor/playStart.ts")],
  ["src/editor/stagePan.ts", read("src/editor/stagePan.ts")],
  ["src/editor/colorUsage.ts", read("src/editor/colorUsage.ts")],
  // V209 (A-121): 再生の時計（経過時間 → コマの純関数と小さな駆動部・画面文言なし）。playStart.ts と同じ理由で載せる
  ["src/editor/playClock.ts", read("src/editor/playClock.ts")],
  // V198 (A-104): ギャラリーへの入口の決まり（URL の定数・設定の読み書き。純関数・画面文言なし）。同じ理由で載せる
  ["src/galleryEntry.ts", read("src/galleryEntry.ts")],
  // V199 (A-105・A-106): レイヤーのコピー・貼り付けの決まり／作品の名前の決まり（どちらも純関数・画面文言なし）。同じ理由で載せる
  ["src/editor/layerClip.ts", read("src/editor/layerClip.ts")],
  ["src/editor/workTitle.ts", read("src/editor/workTitle.ts")],
  // V200 (A-100): アルバムの 3DS 作品をまとめて .memoanima にする決まりと段取り（純関数・画面文言なし）。同じ理由で載せる
  ["src/kwzBatch.ts", read("src/kwzBatch.ts")],
  // V201 (M-1a): 保存とオートセーブの共通の部品（画面文言なし・ログの決まった英字だけ）。同じ理由で載せる
  ["src/editor/saveCore.ts", read("src/editor/saveCore.ts")],
  // V202 (M-1a): モバイルだけの保存の仕組みの部品と薄い口（画面文言なし・断りは決まった英字の値だけ）。同じ理由で載せる（検査 5・9 が見る）
  ["src/mobile/names.ts", read("src/mobile/names.ts")],
  ["src/mobile/port.ts", read("src/mobile/port.ts")],
  ["src/mobile/session.ts", read("src/mobile/session.ts")],
  ["src/mobile/tauriPort.ts", read("src/mobile/tauriPort.ts")],
  // ★V220 (M-2b-1b): この回の新しいモバイルのファイル（設定とログの口は port.ts に足した・置き場の表・アイコンの器と束・振り分け層・倍率・
  //  開発用のアイコンの頁）。画面文言は持たない（日本語は注釈だけ）。検査 4・5・6・7・9 の全部を掛ける
  ["src/mobile/commandPlaces.ts", read("src/mobile/commandPlaces.ts")],
  ["src/mobile/icons/index.ts", read("src/mobile/icons/index.ts")],
  ["src/mobile/icons/_bundle.ts", read("src/mobile/icons/_bundle.ts")],
  ["src/mobileApp/input/router.ts", read("src/mobileApp/input/router.ts")],
  ["src/mobileApp/view/zoom.ts", read("src/mobileApp/view/zoom.ts")],
  ["src/mobileApp/devpages/icons.ts", read("src/mobileApp/devpages/icons.ts")],
];

/** ★V220 (M-2b-1b): モバイルの残りの全部（`src/mobile/`・`src/mobileApp/` の .ts で、上の一覧に無いもの＝`androidPort.ts`〔V212 で漏れていた〕と
 *  `src/mobileApp/` の今のファイル〔確かめ画面・起動・作品の操作〕）。**検査 4・6・7・9 だけ**を掛ける（検査 5＝日本語の直書きは掛けない:
 *  今の `src/mobileApp/` の日本語は確かめ画面と起動の文で、辞書へ移すのは画面の回＝M-2b-2）。フォルダを歩いて集める＝新しいファイルを
 *  足し忘れても沈黙しない（検査 5 を掛けたい新しいファイルは、上の KEYED_FILES に名指しで足す） */
const MOBILE_REST: readonly (readonly [string, string])[] = (() => {
  const keyed = new Set(KEYED_FILES.map(([n]) => n));
  const out: [string, string][] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(`${REPO}/${dir}`, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (/\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name) && !keyed.has(rel)) out.push([rel, read(rel)]);
    }
  };
  walk("src/mobile");
  walk("src/mobileApp");
  return out;
})();
check("V220: モバイルの残り（検査 4・6・7・9 の対象）に androidPort.ts と src/mobileApp/ の確かめ画面が入っている", MOBILE_REST.some(([n]) => n === "src/mobile/androidPort.ts") && MOBILE_REST.some(([n]) => n === "src/mobileApp/devcheck/screen.ts"), MOBILE_REST.map(([n]) => n).join(" "));

/** 検査4・6・7 が舐めるソース一式（main / editor ＋ キー化済みファイル） */
const SCANNED: readonly (readonly [string, string])[] = [
  ["src/main.ts", mainSrc],
  ...EDITOR_FILES,
  ...KEYED_FILES,
  ...MOBILE_REST, // ★V220
];

/** ja.ts の "キー": "値" を読む（辞書は素直な1行1エントリで書く決まり） */
function parseDict(src: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of src.matchAll(/^\s*"([^"]+)":\s*("(?:[^"\\]|\\.)*"),?\s*$/gm)) {
    m.set(r[1], JSON.parse(r[2]) as string);
  }
  return m;
}
const ja = parseDict(jaSrc);
check("ja.ts が読める（1行1エントリ）", ja.size > 100, `${ja.size} キー`);

// M12-3: 5言語ぶん読む。検査1・2（キー集合／プレースホルダ）と検査3（言語別の字数）で使う。
// ブロックの外に出しておく（下の検査3 から見えるように）
// L-2: `zh-Hans` を6言語目として足した。**足すのはこの1行だけ**で、検査2・3・9 の対象になる
// V152: `zh-Hant`（台湾準拠）が7言語目。同じく1行で全検査に載る
const TRANSLATIONS: readonly (readonly [Lang, string])[] = [
  ["en", "src/i18n/en.ts"],
  ["es", "src/i18n/es.ts"],
  ["pt-BR", "src/i18n/pt-BR.ts"],
  ["ko", "src/i18n/ko.ts"],
  ["zh-Hans", "src/i18n/zh-Hans.ts"],
  ["zh-Hant", "src/i18n/zh-Hant.ts"],
];

/**
 * L-2: **移行中の言語**（訳が届いている途中）。
 *
 * 部分辞書は `src/i18n/index.ts` の設計どおり（未訳キーは en → ja へ落ちる）なので、
 * **検査1（キー集合の一致）だけを「未訳の件数を警告に出す」へ替える**。
 * ほかは緩めない:
 *   - **検査2（差し込み語）・検査3（字数）・検査9（禁止語）は移行中でも通常どおり**。
 *     訳された行は、訳された時点で正しくあるべき
 *   - **ja に無い余分なキーは移行中でも fail**（それは事故＝対照表のキー列が書き換わっている）
 *
 * 訳が全部埋まったらここから外す。**外し忘れを防ぐため、未訳0件になったら警告を出す**。
 */
// V152: 簡・繁とも全907キー揃ったので**空**（＝移行中の言語なし）。仕組みは次の言語のために残す
const IN_PROGRESS: ReadonlySet<Lang> = new Set<Lang>([]);
const DICTS_BY_LANG = new Map<string, Map<string, string>>(
  TRANSLATIONS.map(([lang, path]) => [lang, parseDict(read(path))])
);
const en = DICTS_BY_LANG.get("en")!;

// ---------------- 1・2: 各言語と ja の突き合わせ（M12-2 で en・M12-3 で5言語） ----------------
{
  const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort().join(",");
  const missingLangs: string[] = [];
  const badPh: string[] = [];
  for (const [lang] of TRANSLATIONS) {
    const d = DICTS_BY_LANG.get(lang)!;
    const inProgress = IN_PROGRESS.has(lang);
    // 移行中の言語は**空でも skip しない**（未訳の件数を出すのがこの回の目的）
    if (d.size === 0 && !inProgress) {
      console.log(`… 検査1・2 は ${lang}.ts が空のため skip`);
      continue;
    }
    const missing = [...ja.keys()].filter((k) => !d.has(k) && !k.endsWith("_one"));
    const extra = [...d.keys()].filter((k) => !ja.has(k));
    if (inProgress) {
      warnings.push(`検査1: ${lang} は移行中 — 未訳 ${missing.length} 件 / 訳済み ${d.size} / 全 ${ja.size} キー`);
      // 外し忘れ防止。**余分なキーは移行中でも下の fail に載せる**（それは事故）
      if (missing.length === 0)
        warnings.push(`検査1: ${lang} は全キー埋まっています。IN_PROGRESS から外してください`);
      if (extra.length) missingLangs.push(`${lang}(余分${extra.length})`);
    } else if (missing.length || extra.length) {
      missingLangs.push(`${lang}(不足${missing.length}/余分${extra.length})`);
    }
    const bad = [...d.entries()].filter(([k, v]) => ja.has(k) && ph(v) !== ph(ja.get(k)!));
    if (bad.length) badPh.push(`${lang}: ${bad.map(([k]) => k).join(" ")}`);
  }
  check(
    `検査1: 全言語のキー集合が ja と一致（${TRANSLATIONS.map(([l]) => (IN_PROGRESS.has(l) ? `${l}=移行中` : l)).join(" / ")}）`,
    missingLangs.length === 0,
    missingLangs.join(" ")
  );
  check("検査2: 全言語のプレースホルダの集合が ja と一致", badPh.length === 0, badPh.join(" / "));
}

// ---------------- 3: 文字数の上限（ja）＝ベースライン方式（M12-1b） ----------------
// 上限は docs/UI_TEXT_guide.md の決まり4 のまま**緩めない**。
// 緩めると「不要な文字が多い・ツールとしてのかっこ悪さ」への歯止め（M11-24 で作者から出た指摘）が
// 実装に引きずられて意味を失う。代わりに:
//   - キー化で辞書へ移した**既存の文言**の超過は「既知の例外」として下の OVER_BASELINE に固定する
//     （＝直す候補であって許可ではない。M12-2 の訳文で見直す）
//   - **ベースラインに無いキーが超過したらエラー**。＝これから足す文言は指針を守らないと落ちる
const LIMIT: Record<string, number> = { btn: 12, label: 16, hint: 30, title: 60, msg: 120, toast: 60, placeholder: 16 };

/** 個別の上限（短くできない性質のもの）。ベースラインと違い「この長さは妥当」という意味 */
const LIMIT_OVERRIDE: Record<string, number> = {
  // M12-R2: 46 → 36 へ**締めた**。旧値は誤記「（描画310×230）」を含んだ長さだった。
  // メモアニマは 320×240 の全ドットに描ける（`model.ts` W=320/H=240・`raster.ts` の境界は
  // すべて 0≤x<W / 0≤y<H で、内側に寄せる処理は無い）。310×230 は 3DS 実機の再生事情の
  // 調査メモ（`docs/ugomemo3d_research.md:12`）が要件書経由で紛れ込んだもの
  "ed.spec.label": 36, // エディタ上部の仕様1行（320×240 …）。ja の実測ちょうど＝これ以上は増やさない
  // v1.3.1-L: 163 → 176。「第三者の作品」を「3DS の作品ファイル（.kwz / .ppm）」へ限定し、
  // 「お手元の PC にあるファイルだけ」を畳み込んだ結果。**ja の実測ちょうど＝これ以上増やさない**
  //（`ed.spec.label` と同じ流儀。増やしたくなった回に、増やす理由とセットで上限を動かす）
  "set.legal.scope.msg": 176, // 法務文（非営利・非公式の説明）
  "set.legal.license.msg": 135, // 法務文（GPL の入手先）
  // V193 (A-95): ⚙ の項目名は**作者決定の文言そのまま**（指示書 §0「Discord にプレイ状況を表示する」・REQ_discord_rpc 決-2）。
  // ja の実測ちょうど＝これ以上増やさない（`ed.spec.label` と同じ流儀）
  "set.discord.label": 19,
  // V198 (A-104 S-1): ⚙ の説明は**要件の文そのまま**（REQ_gallery_entry_v1.md §6 S-1・作者承認 2026-10-07・指示書 §4）。
  // 2 文（何を出すか／E-1 のボタンは関係ない）で、どちらを落としても「オフにしたらギャラリーへ行けなくなる」と読める。
  // ja の実測ちょうど＝これ以上増やさない（`set.discord.label` と同じ流儀）。ほかの言語はこの値×係数に収めた
  "set.galleryGuide.hint": 48,
  // V199 (A-105・REQ_layer_copy_v1.md §2-3): 貼り付けボタンの「貼り付け → コマ 3〜8」は**要件の例の形そのまま**。
  // 字数はプレースホルダ名込み（{from}{to}）で 21 字・画面では「貼り付け → コマ 3〜8」の 13 字前後
  //（今の「貼り付け → {layerShort}」＝ ja 21 字・既知の超過と同じ長さ）。ja の実測ちょうど＝これ以上は増やさない。
  // ほかの言語はこの値×係数に収めた（ko 22／23・zh 20／21）
  "ed.layerclip.pasteToFrames.btn": 21,
  // V203 (A-109・REQ_layer_overlay_paste.md §2-2): 重ね貼りのボタンは隣の「貼り付け」と同じ形（要件の文そのまま）。
  // 「重ね貼り → {layerShort}」19 字・「重ね貼り → コマ {from}〜{to}」21 字（プレースホルダ名込み・ja の実測ちょうど＝これ以上は増やさない）。
  // ほかの言語はこの値×係数に収めた（ko 20／23・zh 19／20）
  "ed.layerclip.pasteOverTo.btn": 19,
  "ed.layerclip.pasteOverToFrames.btn": 21,
  // ★V230 (A-145・REQ_release_v2_0_1.md §5): 押している間だけ消しゴムの説明（設定の行の小さい字）は**要件の文そのまま**
  //（何をどこで設定するかの 2 つを落とすと使えない）。ja の実測ちょうど＝これ以上は増やさない。ほかの言語はこの値×係数に収めた
  "keys.cmd.toolEraserHold.hint": 48,
};

/**
 * 既知の超過（＝キー化した時点で既に画面に出ていた文言）。
 * **増やすときは「既存の日本語を辞書へ移した」場合だけ**。新しく書いた文言は入れないこと。
 */
/**
 * M12-2: en の既知超過（＝字数の目安は超えるが、**英語の実画面で収まっていることを確かめた**もの）。
 *
 * 作った順番が大事: 先にベースラインを作ると「入っているから良し」になって、見ないまま通ってしまう。
 * ここは **23（エディタ）＋28（ホーム）＋11（補足）カットを ja/en で撮り、
 * 「辞書の文字がはみ出す」件数が 0 件**であることを確認したあとに固定した。
 *
 * 増やすときも同じ順番で（実画面 → 収まらないものは訳を短く → 残りだけここへ）。
 */
/**
 * M12-3: es / pt-BR / ko の既知超過。**es → pt-BR → ko の順に実画面を見てから**登録した
 * （es が最長＝中央値 ja の 2.1 倍・英語より2割長い。そこで収まれば下2つはほぼ通る）。
 *
 * en と同じ順番を踏んでいる: 23（エディタ）＋28（ホーム）カットを3言語で撮り直し、
 * さらに **M12-2 で「OS のファイル選択のせいで測れない」と書いた面**（エディタ📷／ライブラリ📷／
 * ドロップ受け取り／取り込み進捗モーダル／SD 取り込みのフッタ／ライブラリ消失の空状態）を
 * DEV フックと MutationObserver で開いて測り直した。**どの言語でもはみ出し 0 件**。
 * それを確かめたあとで、字数の目安だけを超えているものをここへ載せている。
 */
const OVER_BASELINE_ES = new Set<string>([
  // --- ホーム・取り込み（3 件） ---
  "imp.cancelling.label", // 37字 / 上限 33
  "lib.missing.hint", // 67字 / 上限 63
  "lib.import.progress.label", // 42字 / 上限 33
  // --- ショートカット設定（10 件） ---
  "keys.assign.hint", // 76字 / 上限 63
  "keys.preset.builtin.hint", // 88字 / 上限 63
  "keys.row.sharedMates.label", // 58字 / 上限 33
  "keys.toolCycle.hint", // 75字 / 上限 63
  "keys.toolCycle.title", // 146字 / 上限 126
  "keys.cmd.editThicken.hint", // 100字 / 上限 63
  "keys.cmd.editThin.hint", // 100字 / 上限 63
  "keys.cmd.layerPasteAll.label", // 39字 / 上限 33
  "keys.cmd.viewMiniToggle.hint", // 149字 / 上限 63
  "keys.cmd.viewFocusToggle.hint", // 145字 / 上限 63
  // --- 書き出し（3 件） ---
  "export.image.jpegNoAlpha.hint", // 74字 / 上限 63
  "export.whiteBg.hint", // 71字 / 上限 63
  "export.phase.encoderInit.label", // 46字 / 上限 33
  // --- 設定・法的表記（1 件） ---
  "set.legal.scope.msg", // 408字 / 上限 369
  // --- エディタ（12 件） ---
  "ed.audio.load.btn", // 29字 / 上限 25
  "ed.audio.se.add.btn", // 29字 / 上限 25
  "ed.audio.status.kwz.label", // 39字 / 上限 33
  "ed.audio.status.replacedName.label", // 37字 / 上限 33
  "ed.audio.wave.info.label", // 65字 / 上限 33
  "ed.xform.badge.label", // 44字 / 上限 33
  "ed.xform.head.label", // 39字 / 上限 33
  "ed.sel.auto.hint", // 75字 / 上限 63
  "ed.sel.drag.hint", // 71字 / 上限 63
  "ed.warp.bulgeHint.hint", // 66字 / 上限 63
  "ed.warp.cornerHint.hint", // 65字 / 上限 63
  "ed.warp.pushHint.hint", // 84字 / 上限 63
]);

const OVER_BASELINE_PT = new Set<string>([
  // --- ホーム・取り込み（3 件） ---
  "imp.cancelling.label", // 34字 / 上限 32
  "lib.missing.hint", // 64字 / 上限 60
  "lib.import.progress.label", // 41字 / 上限 32
  // --- ショートカット設定（10 件） ---
  "keys.assign.hint", // 84字 / 上限 60
  "keys.preset.builtin.hint", // 92字 / 上限 60
  "keys.row.sharedMates.label", // 59字 / 上限 32
  "keys.toolCycle.hint", // 73字 / 上限 60
  "keys.toolCycle.title", // 140字 / 上限 120
  "keys.cmd.editThicken.hint", // 89字 / 上限 60
  "keys.cmd.editThin.hint", // 89字 / 上限 60
  "keys.cmd.layerPasteAll.label", // 36字 / 上限 32
  "keys.cmd.viewMiniToggle.hint", // 138字 / 上限 60
  "keys.cmd.viewFocusToggle.hint", // 131字 / 上限 60
  // --- 書き出し（3 件） ---
  "export.image.jpegNoAlpha.hint", // 66字 / 上限 60
  "export.whiteBg.hint", // 87字 / 上限 60
  "export.phase.encoderInit.label", // 42字 / 上限 32
  // --- 設定・法的表記（1 件） ---
  "set.legal.scope.msg", // 398字 / 上限 352
  // --- エディタ（9 件） ---
  "ed.audio.status.kwz.label", // 35字 / 上限 32
  "ed.audio.status.replacedName.label", // 37字 / 上限 32
  "ed.audio.wave.info.label", // 61字 / 上限 32
  "ed.xform.badge.label", // 44字 / 上限 32
  "ed.sel.auto.hint", // 72字 / 上限 60
  "ed.sel.drag.hint", // 67字 / 上限 60
  "ed.warp.bulgeHint.hint", // 69字 / 上限 60
  "ed.warp.pinchHint.hint", // 63字 / 上限 60
  "ed.warp.pushHint.hint", // 70字 / 上限 60
]);

const OVER_BASELINE_KO = new Set<string>([
  // --- ホーム・取り込み（9 件） ---
  "common.saveTarget.path.hint", // 37字 / 上限 33
  "guide.welcome.label", // 18字 / 上限 17
  "imp.cancelling.label", // 19字 / 上限 17
  "imp.progress.hint", // 38字 / 上限 33
  "lib.firstRun.label", // 18字 / 上限 17
  "lib.import.btn", // 19字 / 上限 13
  "lib.missing.hint", // 34字 / 上限 33
  "lib.import.progress.label", // 33字 / 上限 17
  "lib.openFile.filter.label", // 21字 / 上限 17
  // --- ショートカット設定（9 件） ---
  "keys.assign.hint", // 38字 / 上限 33
  "keys.preset.builtin.hint", // 43字 / 上限 33
  "keys.row.sharedMates.label", // 29字 / 上限 17
  "keys.toolCycle.title", // 67字 / 上限 66
  "keys.cmd.editThicken.hint", // 43字 / 上限 33
  "keys.cmd.editThin.hint", // 43字 / 上限 33
  "keys.cmd.layerPasteAll.label", // 19字 / 上限 17
  "keys.cmd.viewMiniToggle.hint", // 60字 / 上限 33
  "keys.cmd.viewFocusToggle.hint", // 61字 / 上限 33
  // --- 書き出し（1 件） ---
  "export.whiteBg.hint", // 36字 / 上限 33
  // --- 画像取り込み（1 件） ---
  "img.dialog.target.hint", // 34字 / 上限 33
  // --- 設定・法的表記（2 件） ---
  "set.legal.license.msg", // 160字 / 上限 148
  "set.legal.scope.msg", // 213字 / 上限 193
  // --- エディタ（14 件） ---
  "ed.audio.se.add.btn", // 17字 / 上限 13
  "ed.audio.status.kwz.label", // 28字 / 上限 17
  "ed.audio.status.replaced.label", // 21字 / 上限 17
  "ed.audio.status.replacedName.label", // 29字 / 上限 17
  "ed.audio.wave.info.label", // 50字 / 上限 17
  "ed.view.badge.label", // 21字 / 上限 17
  "ed.view.zoominfo.label", // 27字 / 上限 17
  "ed.xform.badge.label", // 25字 / 上限 17
  "ed.feel.head.label", // 19字 / 上限 17
  "ed.layerclip.pasteTo.btn", // 21字 / 上限 13
  "ed.sel.drag.hint", // 34字 / 上限 33
  "ed.text.draftingHint.title", // 68字 / 上限 66
  "ed.warp.pushHint.hint", // 36字 / 上限 33
]);

const OVER_BASELINE_EN = new Set<string>([
  // --- ホーム・取り込み（7 件） ---
  "imp.cancelling.label", // 33字 / 上限 28
  "lib.chooseDir.label", // 32字 / 上限 28
  "lib.drop.import.btn", // 24字 / 上限 21
  "lib.import.btn", // 24字 / 上限 21
  "lib.missing.hint", // 57字 / 上限 54
  "lib.missing.label", // 29字 / 上限 28
  "lib.import.progress.label", // 40字 / 上限 28
  // --- ショートカット設定（11 件） ---
  "keys.assign.hint", // 69字 / 上限 54
  "keys.preset.builtin.hint", // 76字 / 上限 54
  "keys.row.sharedMates.label", // 45字 / 上限 28
  "keys.toolCycle.title", // 121字 / 上限 108
  "keys.cmd.editThicken.hint", // 96字 / 上限 54
  "keys.cmd.editThin.hint", // 96字 / 上限 54
  "keys.cmd.layerPaste.label", // 29字 / 上限 28
  "keys.cmd.layerPasteAll.label", // 31字 / 上限 28
  "keys.cmd.viewMiniToggle.hint", // 131字 / 上限 54
  "keys.cmd.viewFocusToggle.label", // 33字 / 上限 28
  "keys.cmd.viewFocusToggle.hint", // 145字 / 上限 54
  // --- 書き出し（4 件） ---
  "export.image.jpegNoAlpha.hint", // 62字 / 上限 54
  "export.image.transparent.label", // 33字 / 上限 28
  "export.whiteBg.hint", // 73字 / 上限 54
  "export.phase.encoderInit.label", // 37字 / 上限 28
  // --- 画像取り込み（3 件） ---
  "img.dialog.target.hint", // 56字 / 上限 54
  "img.fit.contain.btn", // 28字 / 上限 21
  "img.transparent.on.btn", // 22字 / 上限 21
  // --- 設定（3 件） ---
  "set.keys.btn", // 24字 / 上限 21
  "set.legal.license.msg", // 257字 / 上限 243
  "set.legal.scope.msg", // 357字 / 上限 316
  // --- 音声パネル（6 件） ---
  "ed.audio.load.btn", // 26字 / 上限 21
  "ed.audio.se.add.btn", // 26字 / 上限 21
  "ed.audio.status.kwz.label", // 47字 / 上限 28
  "ed.audio.status.replaced.label", // 35字 / 上限 28
  "ed.audio.status.replacedName.label", // 44字 / 上限 28
  "ed.audio.wave.info.label", // 62字 / 上限 28
  // --- エディタ（3 件） ---
  "ed.view.zoominfo.label", // 33字 / 上限 28
  // --- 変形（2 件） ---
  "ed.xform.badge.label", // 41字 / 上限 28
  "ed.xform.head.label", // 36字 / 上限 28
  // --- 範囲選択（2 件） ---
  "ed.sel.auto.hint", // 72字 / 上限 54
  "ed.sel.drag.hint", // 73字 / 上限 54
  // --- 歪み（4 件） ---
  "ed.warp.bulgeHint.hint", // 58字 / 上限 54
  "ed.warp.cornerHint.hint", // 56字 / 上限 54
  "ed.warp.pinchHint.hint", // 61字 / 上限 54
  "ed.warp.pushHint.hint", // 78字 / 上限 54
]);

/**
 * L-2: `zh-Hans` の既知超過。V152 で全907キーのドラフト訳が載ったので中身が入った。
 *
 * ほかの言語と同じ順番を踏むこと: **実画面を先に見る → 収まらないものは訳を短くする →
 * それでも残ったものだけをここへ載せる**。先にここへ入れると「入っているから良し」になり、
 * はみ出したまま通ってしまう（M12-2 の反省）。V152 でもこの順番で踏んだ:
 * DEV フックで各画面を開いて実測 → はみ出し 0 件を確認 → 字数の目安だけ超えているものを登録。
 * **訳を詰めたのは `ed.audio.se.targetRange.hint` の1件だけ**（唯一どの言語にも前例が無い超過）。
 */
const OVER_BASELINE_ZH = new Set<string>([
  // --- ホーム・取り込み・保存先（7 件） ---
  // ※ V152b（ますみそさんの A分類を反映）で3件増え1件減った。`lib.openFile.filter.label` は
  //    新しい訳「3DS作品（.kwz/.ppm）」が 16字＝上限ちょうどに収まったので**外した**
  // ※ V152b で訳が差し替わったキーは**実画面で測り直した**（字数も px も新しい訳の実測値）
  "common.saveTarget.path.hint", // 34字 / 上限 30（実測 433px・2行・ja 427px とほぼ同じ。中身はほぼ利用者のパス）
  "lib.chooseDir.label", // 18字 / 上限 16（V152b・OS のフォルダ選択ダイアログの表題＝DOM に出ない。ja/en に前例）
  "lib.import.btn", // 16字 / 上限 12（実測 197px・ja 201px より短い）
  "lib.import.progress.label", // 30字 / 上限 16（V152b 再実測 220px・ja 229px より短い）
  "imp.cancelling.label", // 19字 / 上限 16（V152b・実測 294px 枠に1行・ja 26字より短い。ja/en/es/pt-BR/ko に前例）
  "imp.progress.hint", // 38字 / 上限 30（V152b 再実測 294px・ja と同幅）
  "img.dialog.target.hint", // 34字 / 上限 30（ja 36字より短い）
  // --- 設定・ショートカット（2 件） ---
  // ※ `set.about.author.label` は V152 のレビューで「作者: arcana」（他4言語と同じラテン表記）に直したので
  //    12字＝上限内になり、ここから外した
  "keys.row.sharedMates.label", // 22字 / 上限 16（ja 26字より短い）
  "keys.cmd.viewFocusToggle.hint", // 36字 / 上限 30（ja 53字より大幅に短い・折り返して表示）
  // --- エディタ（5 件） ---
  "ed.sel.drag.hint", // 31字 / 上限 30（V152b・範囲選択パネルの説明。実測 227px 枠に2行・切れ0。en/es/pt-BR/ko に前例）
  "ed.feel.head.label", // 21字 / 上限 16（実測 223px < 親 247px）
  "ed.view.badge.label", // 21字 / 上限 16（キャンバス上のバッジ・実測 71px）
  "ed.view.zoominfo.label", // 28字 / 上限 16（同上・実測 215px）
  // --- エディタ: 変形・レイヤー（3 件） ---
  "ed.xform.badge.label", // 24字 / 上限 16（ja 27字より短い）
  "ed.layer.dragGhostMulti.label", // 22字 / 上限 16（V152b 再実測 119px・ja 99px。浮遊ゴーストなので枠に縛られない。
  //                                   ※値に半角スペースの二重打ちがあり字数を2つ押し上げている＝次便で訳者に正規化を依頼）
  "ed.layerclip.pasteTo.btn", // 19字 / 上限 12（ja 21字より短い）
  // --- エディタ: 音声（6 件） ---
  "ed.audio.load.btn", // 15字 / 上限 12
  "ed.audio.se.add.btn", // 13字 / 上限 12
  "ed.audio.status.kwz.label", // 32字 / 上限 16（音声パネル見出し・実測はみ出し0）
  "ed.audio.status.replaced.label", // 20字 / 上限 16（同じ見出し枠・上より短い）
  "ed.audio.status.replacedName.label", // 28字 / 上限 16（同上）
  "ed.audio.wave.info.label", // 42字 / 上限 16（波形 canvas に fillText・実測 180px / 幅 1434px）
]);

/**
 * V152: `zh-Hant`（台湾準拠）の既知超過。`OVER_BASELINE_ZH` と同じ手順・同じ基準で作る。
 * 簡体字と1件ずれることがある（繁体字のほうが画数の多い字を使うが**字数は同じか少し多い**程度）。
 */
const OVER_BASELINE_ZH_HANT = new Set<string>([
  // 元は簡体字と同じ22件だった。**V152b（ますみそさんの A分類・簡体字だけ差し替え）以後は簡23件と食い違う**:
  //   簡だけ: lib.chooseDir.label / imp.cancelling.label / ed.sel.drag.hint ／ 繁だけ: keys.cmd.viewMiniToggle.hint
  // 繁体字の訳はこの回で1文字も変わっていないので、以下は V152 の実測のまま（再測定不要）
  "common.saveTarget.path.hint", // 35字 / 上限 30
  "lib.import.btn", // 18字 / 上限 12
  "lib.import.progress.label", // 29字 / 上限 16
  "lib.openFile.filter.label", // 18字 / 上限 16（OS のダイアログのフィルタ名）
  "imp.progress.hint", // 38字 / 上限 30
  "img.dialog.target.hint", // 34字 / 上限 30
  "keys.row.sharedMates.label", // 22字 / 上限 16
  "keys.cmd.viewFocusToggle.hint", // 36字 / 上限 30
  "ed.feel.head.label", // 21字 / 上限 16
  "ed.view.badge.label", // 21字 / 上限 16
  "ed.view.zoominfo.label", // 28字 / 上限 16
  "ed.xform.badge.label", // 24字 / 上限 16
  "ed.layer.dragGhostMulti.label", // 18字 / 上限 16
  "ed.layerclip.pasteTo.btn", // 19字 / 上限 12
  "ed.audio.load.btn", // 15字 / 上限 12
  "ed.audio.se.add.btn", // 13字 / 上限 12
  "ed.audio.status.kwz.label", // 32字 / 上限 16
  "ed.audio.status.replaced.label", // 20字 / 上限 16
  "ed.audio.status.replacedName.label", // 28字 / 上限 16
  "ed.audio.wave.info.label", // 42字 / 上限 16
  // 繁体字だけの1件（ko にも同じキーの前例あり）
  "keys.cmd.viewMiniToggle.hint", // 31字 / 上限 30（ja 47字・簡体字 29字。キーボード設定の説明・折り返して表示）
]);

const OVER_BASELINE = new Set<string>([
  // --- M12-1a（index.html / main.ts）17 件 ---
  "common.saveTarget.path.hint",
  "lib.chooseDir.label",
  "lib.import.btn",
  "lib.missing.hint",
  "lib.missing.label",
  "imp.cancelling.label",
  "imp.progress.hint",
  "ed.xform.badge.label",
  "img.dialog.target.hint",
  "set.about.author.label",
  "set.about.version.label",
  "set.keys.current.label",
  "keys.assign.hint",
  "keys.preset.builtin.hint",
  "keys.row.sharedMates.label",
  // --- M12-1b-1（editor.ts から辞書へ移した既存の日本語）8 件 ---
  // どれも**画面に出ていた文言をそのまま移しただけ**（新しく書いた文言はここに入れない）。
  // 短くする提案は M12-2（訳文）で見直す
  "ed.audio.load.btn", // 🎵 BGMを読み込む（音声・動画）
  "ed.audio.se.add.btn", // ＋ SEを追加（音声・動画）
  "ed.feel.head.label", // 描き味（PC拡張・OFFで3DS準拠）
  "ed.text.draftingHint.hint", // 確定するまで何度でも直せます…
  "ed.text.draftingHint.title", // 確定は Ctrl+Enter か ✔／取り消しは Esc。…
  "ed.warp.cornerHint.hint", // 四隅をドラッグして台形にできます。…
  "ed.warp.pushHint.hint", // ドラッグした向きに絵が引っ張られます。…
  // --- M12-1b-2（editor.ts の残り。**変数を含む文**なので長さは差し込み後の見た目に近い）6 件 ---
  // どれも eeab0d7 の画面にそのまま出ていた文言。`{…}` はプレースホルダで、
  // 文字数はプレースホルダ名込みで数えている（実際の表示はもう少し長い/短い）
  "ed.audio.wave.info.label", // 音源 {src}s / アニメ {anim}s（{count}コマ・{fps}fps）
  "ed.layer.dragGhostMulti.label", // {name} ほか{count}件
  "ed.view.badge.label", // コマ {frame} / {total}
  "ed.view.zoominfo.label", // 🔍 320×240 を {zoom}.0倍表示（ドット等倍）
  "ed.wobble.targetActiveNamed.label", // 選択中のレイヤーだけ（{name}）
  "ed.layerclip.pasteTo.btn", // 📋 貼り付け → {layerShort}
  // 音声パネルの状態行。eeab0d7 では「差し替え(名)」＋「・速度連動の基準: Nfps」の**連結**で出していた。
  // 連結をやめて完全文にしたので1キーが長くなった（画面に出ている文字列は1文字も変わっていない）
  "ed.audio.status.kwz.label", // 元の音（3DS作品由来）・速度連動の基準: {fps}fps
  "ed.audio.status.replaced.label", // 差し替え・速度連動の基準: {fps}fps
  "ed.audio.status.replacedName.label", // 差し替え（{name}）・速度連動の基準: {fps}fps
  // --- M12-1c-1（keymap.ts / library.ts から辞書へ移した既存の日本語）7 件 ---
  // どれも f7c5f73 の画面にそのまま出ていた文言。ショートカット設定の note は
  // 「どの条件で効くか」を書いた注記なので短くしにくい（M12-2 の訳文で見直す）
  "keys.cmd.editThicken.hint", // 選んでいるレイヤーのこのコマ。選択範囲があれば範囲内だけ。既定では未割り当て
  "keys.cmd.editThin.hint", // 同上
  "keys.cmd.viewMiniToggle.hint", // 小窓・コマ番号・倍率をまとめて。既定では未割り当て。…
  "keys.cmd.viewFocusToggle.label", // キャンバスに集中（パネルをまとめて畳む／戻す）
  "keys.cmd.viewFocusToggle.hint", // 既定では未割り当て。キャンバス右上の ⛶ ボタンでも…
  "lib.import.progress.label", // 📥 取り込み中… {album}（スキップ {skipped}）
  "lib.openFile.filter.label", // 3DS作品 (.kwz/.ppm) ＝ ファイルダイアログのフィルタ名
  // --- M12-1c-2（exporter.ts から辞書へ移した既存の日本語）1 件 ---
  "export.phase.encoderInit.label", // エンコーダ準備中（初回は時間がかかります）＝進捗フェーズの表示名
]);

{
  const over: { key: string; len: number; lim: number }[] = [];
  for (const [k, v] of ja) {
    const kind = k.split(".").pop()!;
    const lim = LIMIT_OVERRIDE[k] ?? LIMIT[kind];
    if (!lim) continue;
    // V171: 文中の `{icon:xxx}`（線画アイコンの差し込み）は画面では 1 文字ぶんの絵＝1 字として数える
    const len = [...v.replace(/\{icon:[a-z0-9-]+\}/g, "◇")].length;
    if (len > lim) over.push({ key: k, len, lim });
  }
  const known = over.filter((o) => OVER_BASELINE.has(o.key));
  const fresh = over.filter((o) => !OVER_BASELINE.has(o.key));
  warnings.push(...known.map((o) => `文字数超過（既知・直す候補）: ${o.key} ${o.len}字（上限 ${o.lim}）`));
  for (const o of fresh) console.log(`NG 文字数超過（ベースライン外）: ${o.key} ${o.len}字（上限 ${o.lim}）`);
  check(
    "検査3: ベースライン外の文字数超過が無い（新しい文言は UI_TEXT_guide の上限を守る）",
    fresh.length === 0,
    `既知 ${known.length} 件 / 新規超過 ${fresh.length} 件 / 全 ${ja.size} キー`
  );
  // ベースラインに載せたのに実際は超過していないキー（＝直った or 消えた）は掃除の合図
  const stale = [...OVER_BASELINE].filter((k) => !over.some((o) => o.key === k));
  warnings.push(...stale.map((k) => `ベースラインの残骸（もう超過していない）: ${k}`));

  // ---- M12-2: en も同じ流儀で見る（言語別の係数・master §4） ----
  // ラテン文字は1字が細いので、日本語と同じ字数上限では厳しすぎる。係数は **en ×1.8**
  //（es / pt-BR ×1.7 ／ ko ×1.1 は M12-3 で足す）。上限は切り捨て。
  //
  // **ベースラインは「英語の実画面を見て、壊れていないことを確かめたあと」に作った**。
  // 先に作ると「入っているから良し」になり、見ないまま通ってしまう。
  // M12-2 では 23（エディタ）＋28（ホーム）＋11（補足）カットを ja/en で撮り、
  // 「辞書の文字がはみ出す」件数が **0 件**であることを確認したうえで、ここに固定している。
  // M12-3: 係数は **852キーの ja 比を実測して改訂**した（GLOSSARY 決まり6）。
  // 旧値（es / pt-BR ×1.7）は勘の数字で、実測は es 2.09 / pt-BR 2.00 だった。
  // en 1.82 と ko 1.00 は元の 1.8 / 1.1 とほぼ一致したので据え置き。
  // L-2: `zh-Hans` は **暫定 1.0**（＝ ja と同じ上限）。中国語は日本語より短くなることが多いので
  // 締める側に倒してある。**訳が揃った時点で ja 比を実測して確定する**（決まり6 と同じ手順）
  // → V152 で全907キーが揃ったので実測した: **合計字数比 簡 0.774 / 繁 0.783**（ja 13,163字 に対し
  //   簡 10,190字・繁 10,301字。ja より長いキーは 簡 59件・繁 63件）。**係数は 1.0 のまま据え置く**——
  //   実測比より緩い係数にすると、いま実画面で確認済みの 22/23件より多くの文言が「上限内」に化けて
  //   検査が効かなくなる。1.0 は実測（0.78）より厳しい側なので安全側。
  // V152: `zh-Hant` も **1.0**（同上。簡体字と同じ尺で見る＝繁体字だけ緩めない）
  const LANG_FACTOR: Record<string, number> = {
    en: 1.8,
    es: 2.1,
    "pt-BR": 2.0,
    ko: 1.1,
    "zh-Hans": 1.0,
    "zh-Hant": 1.0,
  };
  const BASELINES: Record<string, Set<string>> = {
    en: OVER_BASELINE_EN,
    es: OVER_BASELINE_ES,
    "pt-BR": OVER_BASELINE_PT,
    ko: OVER_BASELINE_KO,
    "zh-Hans": OVER_BASELINE_ZH,
    "zh-Hant": OVER_BASELINE_ZH_HANT,
  };
  for (const [lang] of TRANSLATIONS) {
    const d = DICTS_BY_LANG.get(lang)!;
    // 移行中の言語は空でも回す（0キーなら素通りするが、**検査そのものは最初から効かせておく**。
    // 訳が1行届いた瞬間から字数を見るため）
    if (d.size === 0 && !IN_PROGRESS.has(lang)) continue;
    const factor = LANG_FACTOR[lang];
    const baseline = BASELINES[lang];
    const over: { key: string; len: number; lim: number }[] = [];
    for (const [k, v] of d) {
      const kind = k.split(".").pop()!;
      const base = LIMIT_OVERRIDE[k] ?? LIMIT[kind];
      if (!base) continue;
      const lim = Math.floor(base * factor);
      // V171: 文中の `{icon:xxx}`（線画アイコンの差し込み）は画面では 1 文字ぶんの絵＝1 字として数える（上限は見た目の幅の話）
      const len = [...v.replace(/\{icon:[a-z0-9-]+\}/g, "◇")].length;
      if (len > lim) over.push({ key: k, len, lim });
    }
    const known = over.filter((o) => baseline.has(o.key));
    const fresh = over.filter((o) => !baseline.has(o.key));
    warnings.push(
      ...known.map((o) => `${lang} 文字数超過（既知・実画面では収まる）: ${o.key} ${o.len}字（上限 ${o.lim}）`)
    );
    for (const o of fresh) console.log(`NG ${lang} 文字数超過（ベースライン外）: ${o.key} ${o.len}字（上限 ${o.lim}）`);
    check(
      `検査3-${lang}: ベースライン外の文字数超過が無い（上限＝ja の上限×${factor}）`,
      fresh.length === 0,
      `既知 ${known.length} 件 / 新規超過 ${fresh.length} 件 / 全 ${d.size} キー`
    );
    const stale = [...baseline].filter((k) => !over.some((o) => o.key === k));
    warnings.push(...stale.map((k) => `${lang} ベースラインの残骸（もう超過していない）: ${k}`));
  }
}

// ---------------- 3-b: 値が空のキーが無い（ja は「正」なので空を許さない） ----------------
// M12-1b: lookup() は空文字を**有効な訳**として扱うようにした（「この言語では出さない」を表現できる）。
// その代わり、うっかりの空欄は source 側で落とす。
{
  const empty = [...ja.entries()].filter(([, v]) => v === "");
  check("検査3-b: ja に空の値が無い", empty.length === 0, empty.map(([k]) => k).join(" "));
}

// ---------------- 4: 未使用キー ----------------
{
  const used = new Set<string>();
  // M12-1b-2（R-2）: **AST で集める**。正規表現だと**コメントの中の文字列まで拾ってしまう**
  //（この検査の説明コメント自身が `Key: "…"` を含んでいて、`…` を参照キーとして誤検出した）。
  // 拾う形は2つだけ（★V221b で (c) を足して 3 つ）:
  //   (a) `t("キー")`      … 直書き
  //   (b) `*Key: "キー"`   … **動的キーの規約**。`t(tx.labelKey)` のように変数で引くキーは
  //       呼び出し側からは見えないので、**`*Key: "…"` という名前のプロパティ**で持つ
  //       （例 `labelKey: "ed.pen.tex.solid.title"`）。こうしておけば辞書に無ければ
  //       「参照キーの欠落」で落ち、未使用キーの誤警告も出ない。
  //   **この形から外れた動的キーは検査から見えない**（規約を外れたら検査も守れない）
  for (const [name, src] of SCANNED) {

    const sf = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const visit = (node: ts.Node) => {
      // (a) t("キー", …)
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "t" &&
        node.arguments.length > 0 &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        used.add((node.arguments[0] as ts.StringLiteral).text);
      }
      // (c) ★V221b (■3): `this.coreText("キー", …)`＝コアの文の口（既定の中身は t(key, vars)。PC は上書きしない）
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
        node.expression.name.text === "coreText" &&
        node.arguments.length > 0 &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        used.add((node.arguments[0] as ts.StringLiteral).text);
      }
      // (b) 名前が Key で終わるプロパティ = 動的キー
      if (
        ts.isPropertyAssignment(node) &&
        (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
        /Key$/.test(node.name.text) &&
        ts.isStringLiteral(node.initializer)
      ) {
        used.add(node.initializer.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  for (const m of htmlSrc.matchAll(/data-i18n(?:-title|-placeholder)?="([^"]+)"/g)) used.add(m[1]);
  used.add("app.title"); // applyI18n が document.title に使う
  const unused = [...ja.keys()].filter((k) => !used.has(k));
  // ★V221: `mb.` で始まるキーはモバイルだけの辞書（src/mobileApp/i18n/）にある＝下の V221 の節が、その辞書と突き合わせる
  const missing = [...used].filter((k) => !ja.has(k) && !k.startsWith("mb."));
  warnings.push(...unused.map((k) => `未使用キー: ${k}`));
  check("検査4: 参照しているキーがすべて辞書にある", missing.length === 0, missing.join(" "));
  check("検査4: 未使用キーを数えた（一覧は警告へ）", true, `未使用 ${unused.length} / 使用 ${used.size}`);
}

// ---------------- 5: ハードコード残りの検出（この回の完了判定） ----------------
const JP = /[぀-ヿ㐀-鿿ｦ-ﾟ]/;

/** 許可リスト（増やすときは**理由をここに書く**）
 *
 *  **M12-D で既定名の9種を外した**（`未分類` / `新しいアルバム` / `合作` / `無題` / `レイヤー` /
 *  `フォルダ` / `背景` / `画像取り込み` / `カスタム`）。作者決定「新しく作られるものの既定名は
 *  作った時点の UI 言語で付ける」に従い `src/i18n/defaults.ts` が `t("defaults.…")` を引くようになり、
 *  ソースに literal が残らなくなったため。**M12-1c-1 で外した "道具" と同じ筋**で、
 *  「許可リストから外せた＝設計が正しくなった」という関係になっている。
 *
 *  残っているのは CREDITS 配列（作者名・URL・OSS 名。master §5 で翻訳しない）と、
 *  下の1件だけ。
 */
const ALLOW_LITERALS = [
  // M8-2: エディタ内の画像取り込みが作る作品の既定題名。`imageProjectTitle()` とは**別の短い名前**で、
  // main.ts のこの1箇所にしか無い（defaults.ts へ寄せるほどの共有が無い）。保存名になるので訳さない
  "画像",
];

/**
 * M12-1c-2: **そのファイルの中だけ**で許す literal。
 * 全体の `ALLOW_LITERALS` に入れると他のファイルでも素通りしてしまうものを、
 * 「ここは画面に出ない」と分かっている場所に限って通す。
 */
const ALLOW_BY_FILE: Record<string, string[]> = {
  // トーンの `group` は**画面に出ない内部のグループ識別子**（大/小のペアを束ねるだけ）。
  // ピッカーが出すのは `nameKey` 側だけ（editor.ts の `d.title = t(tone.nameKey)`）で、
  // group を読むのは配布物外の MCP（`mcp/tools.ts` の list_tones）だけ。
  // P-0「トーンの定義（タイル・並び・id）は不変。触るのは name だけ」に従い**値を変えていない**。
  // ASCII 識別子へ寄せるのは M12-2 以降の候補（変えると MCP の出力が変わるので単独の回で）。
  "src/editor/raster.ts": [
    "ベタ", "整列ドット", "横線", "縦線", "市松", "ベタ抜き", "斜め格子",
    "ドット疎", "網点", "斜め網掛け", "格子", "クロスドット",
    "斜め線", "波線", "レンガ", "水玉", "ディザ", "ざらざら", // V244 (A-220)
    // 文字ツールの禁則処理に使う**約物の文字クラス**。表示文字列ではなくデータ
    "ー〜～…‥―（）()「」『』【】［］[]｛｝{}〈〉《》−-＝=＿_",
  ],
};

/** import.meta.env.DEV のブロック（製品ビルドから丸ごと消える検証ページ）と CREDITS 配列の行範囲 */
function skipRanges(src: string): [number, number][] {
  const lines = src.split("\n");
  const rs: [number, number][] = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^const CREDITS/.test(lines[i])) {
      let j = i;
      while (j < lines.length && !/^\];/.test(lines[j])) j++;
      rs.push([i + 1, j + 1]);
      i = j;
      continue;
    }
    if (!/import\.meta\.env\.DEV/.test(lines[i])) continue;
    let depth = 0, started = false, j = i;
    for (; j < lines.length; j++) {
      for (const ch of lines[j]) {
        if (ch === "{") { depth++; started = true; }
        else if (ch === "}") depth--;
      }
      if (started && depth <= 0) break;
    }
    rs.push([i + 1, j + 1]);
    i = j;
  }
  return rs;
}

/**
 * TS の**コンパイラの scanner** で日本語文字列を拾う（M12-1b）。
 * 自前の字句解析は正規表現リテラル（`editor.ts:3918` の `/"/g`）で同期を失い、
 * それ以降のコードを文字列と誤認する＝**検出漏れの温床**だったので AST に置き換えた。
 */
/**
 * M12-2: **その行だけ**日本語のハードコードを見逃す目印。
 *
 *   const LANG_NAMES = { ja: "日本語", en: "English" }; // i18n-exempt: 理由
 *
 * 表示言語のボタンは**翻訳してはいけない**（知らない言語にしてしまった人が自分の言語を
 * 見つけて戻れる必要がある。`REQ_M12_2 §2-b`）。かといって無条件の除外リストに入れると、
 * 将来うっかり書いた日本語まで通ってしまう。**行単位**にして、目印の無い行は今までどおり落とす。
 */
function exemptLines(src: string): Set<number> {
  const out = new Set<number>();
  src.split("\n").forEach((line, i) => {
    if (/\/\/\s*i18n-exempt:/.test(line)) out.add(i + 1);
  });
  return out;
}

/** 文字列リテラルを AST で拾う。**コメントは対象外**（`ts` の走査はコメントをノードにしない）。
 *  v1.3.1-L: 検査9 から再利用できるよう、当てる正規表現を引数にした（既定は日本語＝検査5 の従来動作）。
 *  `internal`（`console.*` や履歴ラベル）は**呼び出し側が使うかどうかを決める**。
 *  検査9 では使わない——`console.log("うごメモ…")` も直すべきなので。 */
function jaLiterals(
  file: string,
  src: string,
  re: RegExp = JP
): { line: number; text: string; internal: boolean }[] {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: { line: number; text: string; internal: boolean }[] = [];
  /**
   * A-12: **`g` 付きの正規表現を `test()` に渡してはいけない。**
   * `test()` は `lastIndex` を持ち越すので、マッチした**次の文字列で false を返す**
   * （＝1件おきに取りこぼす）。検査9 が渡す `BANNED` が `/gi` なので実際に踏んだ。
   *
   *   BANNED.test("Flipnote Studio") → true  （lastIndex = 8）
   *   BANNED.test("Flipnote")        → false ★ index 8 から探すため。長さ8で見つからない
   *
   * 呼び出し側の書き方に依存しないよう、**ここで `g` を落とした複製に差し替える**
   * （`re` そのものを書き換えると呼び出し側の状態を壊すので、複製を作る）。
   */
  const probe = re.global ? new RegExp(re.source, re.flags.replace("g", "")) : re;
  /** 画面に出ない「内部識別子」か（履歴ラベル＝History.label は描画されない） */
  const INTERNAL_FIRST_ARG = new Set([
    "pushStructure",
    "bufferChangeEntry",
    "multiBufferChangeEntry",
    "pushBufferHistory",
    "pushSelectionHistory",
    "replaceSelection",
  ]);
  const isInternal = (node: ts.Node): boolean => {
    let n: ts.Node = node;
    // 連結・テンプレート・括弧・三項は登る（代入 = は登らない）
    while (
      n.parent &&
      (ts.isTemplateExpression(n.parent) ||
        ts.isTemplateSpan(n.parent) ||
        ts.isParenthesizedExpression(n.parent) ||
        ts.isConditionalExpression(n.parent) ||
        (ts.isBinaryExpression(n.parent) && n.parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken))
    )
      n = n.parent;
    const p = n.parent;
    if (!p) return false;
    if (ts.isPropertyAssignment(p) && p.name.getText(sf) === "label" && ts.isObjectLiteralExpression(p.parent)) {
      const props = p.parent.properties.map((x) => x.name?.getText(sf));
      return props.includes("undo") && props.includes("redo"); // 履歴エントリの label
    }
    if (ts.isCallExpression(p)) {
      const full = p.expression.getText(sf);
      // M12-1c-1: console.* は**開発者向けのログ**で画面には出ない（library.ts の "[M11-4] …" 等）。
      // 引数の位置を問わず内部扱いにする
      if (/^console\./.test(full)) return true;
      const callee = full.split(".").pop() ?? "";
      return INTERNAL_FIRST_ARG.has(callee) && p.arguments.indexOf(n as ts.Expression) === 0;
    }
    return false;
  };
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      // テンプレート内の HTML コメントは画面に出ない
      const text = node.text.replace(/<!--[\s\S]*?-->/g, "");
      if (probe.test(text)) {
        out.push({
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          text: node.text.trim(),
          internal: isInternal(node),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

{
  const skip = skipRanges(mainSrc);
  const hits = jaLiterals("src/main.ts", mainSrc)
    .filter((h) => !skip.some(([a, b]) => h.line >= a && h.line <= b))
    .filter((h) => !h.internal)
    .filter((h) => !ALLOW_LITERALS.includes(h.text))
    .filter((h) => !exemptLines(mainSrc).has(h.line)); // M12-2: `// i18n-exempt:` の行だけ
  for (const h of hits) console.log(`  ハードコード src/main.ts:${h.line}  ${JSON.stringify(h.text.slice(0, 80))}`);
  check("検査5: src/main.ts に日本語のハードコードが無い（DEV検証ページ・CREDITS・名前定数を除く）", hits.length === 0, `${hits.length} 件`);

  // M12-1b: editor.ts。履歴ラベル（画面に出ない内部識別子）と名前になる語は除く。
  // M12-1b-2: キー化が終わったので **fail 判定**（0 件でなければ落ちる）。
  // 以後 editor.ts に日本語を直書きすると、このゲートが止める
  // ★V213: editor.ts とコアの両方（ファイルごとに拾って合わせて数える＝検査の数は 1 つのまま）
  const edHits = EDITOR_FILES.flatMap(([name, editorSrc]) =>
    jaLiterals(name, editorSrc)
      .filter((h) => !h.internal)
      .filter((h) => !ALLOW_LITERALS.includes(h.text))
      .filter((h) => !exemptLines(editorSrc).has(h.line))
      .map((h) => ({ ...h, name }))
  );
  for (const h of edHits) console.log(`  ハードコード ${h.name}:${h.line}  ${JSON.stringify(h.text.slice(0, 80))}`);
  check(
    "検査5: src/editor/editor.ts に日本語のハードコードが無い（履歴ラベル・名前定数を除く）",
    edHits.length === 0,
    `${edHits.length} 件`
  );

  // M12-1c-1: ホーム画面まわりの3ファイルも **fail 判定**で対象に加えた。
  // 以後この3ファイルに日本語を直書きすると落ちる（M12-1c-2 でさらに対象を増やす）
  for (const [name, src] of KEYED_FILES) {
    const perFile = ALLOW_BY_FILE[name] ?? [];
    const hs = jaLiterals(name, src)
      .filter((h) => !h.internal)
      .filter((h) => !ALLOW_LITERALS.includes(h.text))
      .filter((h) => !perFile.includes(h.text))
      .filter((h) => !exemptLines(src).has(h.line));
    for (const h of hs) console.log(`  ハードコード ${name}:${h.line}  ${JSON.stringify(h.text.slice(0, 80))}`);
    check(`検査5: ${name} に日本語のハードコードが無い`, hs.length === 0, `${hs.length} 件`);
  }

  // index.html: コメントを除いたテキストノードと属性値
  const noComment = htmlSrc.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
  const htmlHits: string[] = [];
  for (const m of noComment.matchAll(/\s([a-zA-Z-]+)="([^"]*)"/g)) if (JP.test(m[2])) htmlHits.push(`${m[1]}="${m[2]}"`);
  for (const m of noComment.matchAll(/>([^<]+)</g)) if (JP.test(m[1])) htmlHits.push(`text:${m[1].trim()}`);
  for (const h of htmlHits) console.log(`  ハードコード index.html  ${h.slice(0, 80)}`);
  check("検査5: index.html に日本語のハードコードが無い", htmlHits.length === 0, `${htmlHits.length} 件`);
}

// ---------------- 8: module 直下で t() を評価していない（M12-D） ----------------
// `export const X = t("…")` のように**トップレベルで訳文を取ると、module 読み込み時の言語で固まる**。
// 言語が決まるのは `applyI18n` / `setLang` のあとなので、その定数はずっと初期言語のままになる。
//   - 既定名（defaults.ts）を定数にしていたら「作った時の UI 言語で付ける」が丸ごと効かなくなる
//   - 実際 M12-1c-2 では `const DEFAULT_ALBUM = defaultAlbumName()` を main.ts に置いてしまい、
//     M12-D で消した。**同型の事故を機械的に止める**のがこの検査
// 見るのは「module 直下の文」だけ。関数の中・クラスのメソッド・コールバックの中は**呼び出し時に
// 評価される**ので対象外（そこが正しい使い方）。
{
  /** i18n の訳を取る関数（別名 import も拾う） */
  const TRANSLATORS = new Set(["t", "tr"]);
  /** defaults.ts の既定名も同じ理由でトップレベル評価してはいけない */
  const DEFAULT_GETTERS = /^(defaultAlbumName|newAlbumName|collabAlbumName|untitledTitle|layerBaseName|folderBaseName|imageLayerName|imageProjectTitle|customPresetBaseName)$/;
  const bad: string[] = [];
  for (const [name, src] of SCANNED) {
    const sf = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    /** その式の中に t(...) / 既定名ゲッターの**呼び出し**があるか（関数の中身には入らない） */
    const callsTranslator = (node: ts.Node): boolean => {
      let found = false;
      const walk = (n: ts.Node) => {
        if (found) return;
        // 関数・クラスの内側は「呼び出し時に評価される」ので追わない
        if (
          ts.isFunctionDeclaration(n) ||
          ts.isFunctionExpression(n) ||
          ts.isArrowFunction(n) ||
          ts.isMethodDeclaration(n) ||
          ts.isClassDeclaration(n) ||
          ts.isClassExpression(n) ||
          ts.isGetAccessorDeclaration(n)
        )
          return;
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
          const fn = n.expression.text;
          if (TRANSLATORS.has(fn) || DEFAULT_GETTERS.test(fn)) {
            found = true;
            return;
          }
        }
        ts.forEachChild(n, walk);
      };
      ts.forEachChild(node, walk);
      return found;
    };
    for (const st of sf.statements) {
      // 対象は module 直下の「変数宣言」と「式文」だけ（import/型/関数宣言は評価されない）
      const target =
        ts.isVariableStatement(st) || ts.isExpressionStatement(st) ? st : null;
      if (!target) continue;
      if (!callsTranslator(target)) continue;
      const line = sf.getLineAndCharacterOfPosition(target.getStart(sf)).line + 1;
      bad.push(`${name}:${line} ${target.getText(sf).split("\n")[0].slice(0, 70)}`);
    }
  }
  for (const b of bad) console.log(`  module 直下で訳を取っている ${b}`);
  check(
    "検査8: module 直下で t() / 既定名を評価していない（読み込み時の言語で固まる）",
    bad.length === 0,
    `${bad.length} 件`
  );
}

// ---------------- 6: 属性へ ${...} を埋めていない（R-2 案1 のガード・M12-1b-2） ----------------
// 訳文に `"` が入ると属性が割れて DOM が壊れる。いまの日本語に `"` が無いので動いているだけ＝
// **M12-2 で訳文を入れた瞬間に踏む**ので、テンプレートの段階で禁じる。
// 属性は「DOM を組んだあとに el.title = t(...) とプロパティで入れる」（案1）。
// 見るのは「**訳文が**属性値へ入る」形だけ。データ（色・数値・キー名）を属性へ差すのは従来どおり安全
// （`value="${hex}"` など。訳者が触らないので `"` が混ざらない）。
{
  const ATTRS = ["title", "placeholder", "alt", "aria-label"];
  const bad: string[] = [];
  for (const [name, src] of SCANNED) {

    const sf = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const visit = (node: ts.Node) => {
      if (ts.isTemplateSpan(node)) {
        const lit = node.parent.head === undefined ? null : null; // 型のため（未使用）
        void lit;
        // 直前の文字列断片（head か 前の span の literal）の末尾が `attr="` で終わっていれば属性値の中
        const tpl = node.parent as ts.TemplateExpression;
        const idx = tpl.templateSpans.indexOf(node);
        const prevText = idx === 0 ? tpl.head.text : tpl.templateSpans[idx - 1].literal.text;
        const tail = prevText.slice(-60);
        const attr = ATTRS.find((a) => new RegExp(`\\b${a}\\s*=\\s*"[^"]*$`).test(tail));
        if (attr && /\bt\(/.test(node.expression.getText(sf))) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          bad.push(`${name}:${line} ${attr}="\${…t(…)…}"`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  for (const b of bad) console.log(`  属性へ訳文を埋め込み ${b}`);
  check(
    "検査6: 訳文を属性へ埋め込んでいない（訳文の \" で属性が割れる・R-2 案1 のガード）",
    bad.length === 0,
    `${bad.length} 件`
  );
}

// ---------------- 7: 呼び出しの引数と値のプレースホルダが一致する（M12-1b-2） ----------------
// M12-1b-2 のスクショ比較で 2 件見つけた:
//   - 値が `コマ {frame} / {total}` なのに呼び出しは `{ n, total }` → 画面に **{frame} がそのまま出た**
//   - 値が `… {zoom}.0倍表示` で呼び出しも `${z}.0` → **2.0.0倍表示**
// どちらも型では防げず、スモークにも出ない（画面を撮って初めて見える）。ここで静的に落とす。
// 見るのは `t("キー", { … })` の**その場に書いたオブジェクト**だけ（変数を渡す形は skip）。
{
  const bad: string[] = [];
  for (const [name, src] of SCANNED) {

    const sf = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "t" &&
        node.arguments.length >= 2 &&
        ts.isStringLiteral(node.arguments[0]) &&
        ts.isObjectLiteralExpression(node.arguments[1])
      ) {
        const key = (node.arguments[0] as ts.StringLiteral).text;
        const value = ja.get(key);
        if (value !== undefined) {
          const want = new Set([...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
          const got = new Set<string>();
          let spread = false;
          for (const p of (node.arguments[1] as ts.ObjectLiteralExpression).properties) {
            if (ts.isSpreadAssignment(p)) spread = true;
            else if (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) got.add(p.name.text);
          }
          if (!spread) {
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            const missing = [...want].filter((w) => !got.has(w));
            const extra = [...got].filter((g) => !want.has(g));
            if (missing.length) bad.push(`${name}:${line} ${key} 値の {${missing.join("},{")}} に渡す値が無い`);
            if (extra.length) bad.push(`${name}:${line} ${key} 渡した ${extra.join(",")} が値に無い`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  for (const b of bad) console.log(`  プレースホルダ不一致 ${b}`);
  check("検査7: t(キー, {…}) の引数と値の {…} が一致する", bad.length === 0, `${bad.length} 件`);
}

// ---------------- 追加: 辞書の値に HTML タグを入れない ----------------
// V152: **ja だけでなく全辞書**を見る。訳文は外部（対照表 CSV）から機械で流し込まれ、値は
// `innerHTML` のテンプレートへ差し込まれる箇所がある＝ja が綺麗でも訳文にタグが混ざれば同じ穴。
// 「レビュー版 CSV を再 import するだけ」の回で気づけるように、ここを言語横断にしておく。
{
  const withTag: string[] = [];
  for (const [lang, dict] of [["ja", ja] as const, ...DICTS_BY_LANG.entries()]) {
    for (const [k, v] of dict) if (/<[a-zA-Z/!]/.test(v)) withTag.push(`${lang}:${k}`);
  }
  check("辞書の値に HTML タグが無い（全言語・テンプレートへ差し込むため）", withTag.length === 0, withTag.join(" "));
}

// ---------------- 追加: キー命名の規約 ----------------
{
  const KINDS = new Set(["btn", "label", "hint", "title", "msg", "toast", "placeholder"]);
  const bad = [...ja.keys()].filter((k) => {
    const parts = k.split(".");
    return parts.length < 2 || !KINDS.has(parts[parts.length - 1]);
  });
  warnings.push(...bad.map((k) => `用途語が無いキー: ${k}`));
  check("キーが「画面.部品.用途」の形（用途語で終わる）", bad.length === 0, bad.slice(0, 8).join(" "));
}

// ---------------- 9: 禁止ブランド語（v1.3.1-L / BACKLOG A-9） ----------------
// 「うごメモ / Flipnote を日本語でも英語でも全言語で使わない」は絶対規則なのに、
// **機械の検査が1つも無かった**（852キー × 5言語を人手のレビューだけで守っていた）。
//
// 対象は「製品に乗るもの＋配布物」。`docs/**` は走査しない（作者決定・REQ §3）。
// **`3DS` / `Nintendo 3DS` は禁止語ではない**（GLOSSARY 決まり1 で許容された用法）。入れないこと。
{
  /** 大文字小文字を区別しない。`Flipnote Studio` は `Flipnote` で拾える */
  const BANNED = /うごメモ|うごくメモ帳|Flipnote|フリップノート/gi;
  /**
   * 禁止語を字面に含むが、**任天堂の製品名ではない**識別子。当てる前に取り除く。
   *
   * v1.3.1-L で検査を作ったとき、この4つが実際にヒットした。**どれも消してはいけない**:
   *  - `flipnote.js` … 第三者の npm パッケージ名（`import { parse } from "flipnote.js"`）。
   *    OSS クレジットにも載る。消すとビルドが壊れ、ライセンス表示の義務も果たせなくなる
   *  - `import_flipnotes` / `scan_flipnote_folder` … Tauri コマンド名（Rust と共有する識別子）。
   *    変えるとアプリの挙動が変わる
   *  - `FlipnoteAudioTrack` … flipnote.js が公開している型名
   *
   * 「製品名として書いてしまった」ものだけを捕まえたいので、識別子は先に落とす。
   * **画面に出る文言でこれらを使うことは無い**（使うとしたら OSS クレジットで、そこは正当）。
   */
  const SAFE_TOKENS = /flipnote\.js|import_flipnotes|scan_flipnote_folder|FlipnoteAudioTrack/gi;
  const hit = (s: string): string[] => [...new Set((s.replace(SAFE_TOKENS, "").match(BANNED) ?? []).map((x) => x))];

  // HK1 (A-12 の恒久カナリア): `g` 付き正規表現を test() に渡す事故（lastIndex の持ち越しで
  // **マッチした次の文字列を見逃す**）が再発したら、ここで2連続の後者を取りこぼして赤くなる。
  // A-12 の修正（jaLiterals 内の probe 複製・08d5ee8）が生きていることを毎回確かめる
  {
    const canary = jaLiterals(
      "hk1-canary.ts",
      'const a = "Flipnote Studio desu"; const b = "Flipnote desu";',
      BANNED
    );
    check("検査9-0: 禁止語2連続を両方拾う（A-12 の再発防止カナリア）", canary.length === 2, `${canary.length} 件`);
  }

  const bad: string[] = [];
  const cut = (s: string) => (s.length > 70 ? s.slice(0, 68) + "…" : s);

  // 9-a: 全言語の辞書の値。**ディレクトリにある辞書を全部**見る（DICTS_BY_LANG は
  //      TRANSLATIONS ＋ ja から作られるので、6言語目を足せば自動で対象になる）
  //      例外は**キー名の完全一致で1キーだけ**。訳文の中身は言語ごとに違うので、
  //      行スコープの `// i18n-exempt:` 方式は使えない
  const DICT_EXEMPT_KEYS = new Set(["set.legal.trademark.msg"]);
  for (const [lang, dict] of [["ja", ja] as const, ...DICTS_BY_LANG.entries()]) {
    for (const [key, value] of dict) {
      if (DICT_EXEMPT_KEYS.has(key)) continue;
      const w = hit(value);
      if (w.length) bad.push(`  src/i18n/${lang}.ts  ${key}  [${w.join(" ")}]  ${cut(value)}`);
    }
  }

  // 9-b: ソース一式の**文字列リテラル**（AST）。コメントは対象外＝
  //      `src/editor/model.ts` 等の「うごメモ準拠」「うごメモ6色」は仕様の記録なので残す。
  //      `internal` の除外はしない（`console.*` に入っていても直すべき）
  for (const [name, src] of SCANNED) {
    for (const h of jaLiterals(name, src, BANNED)) {
      const w = hit(h.text);
      if (w.length) bad.push(`  ${name}:${h.line}  [${w.join(" ")}]  ${cut(h.text)}`);
    }
  }

  // 9-c: index.html。コメントを除いたうえで、テキストと属性値をまとめて見る
  {
    const noComment = htmlSrc.replace(/<!--[\s\S]*?-->/g, "");
    noComment.split("\n").forEach((line, i) => {
      const w = hit(line);
      if (w.length) bad.push(`  index.html:${i + 1}  [${w.join(" ")}]  ${cut(line.trim())}`);
    });
  }

  // 9-d: 配布物。行単位の素直な一致でよい。
  //      例外は**商標帰属表示の行だけ**。行番号ではなく**許可正規表現＋想定件数**で持つ
  //      （行番号だと README を1行足すたびにずれる）
  // 許可パターンは「**禁止語が載っている行そのもの**」に当たる必要がある。
  // README*.txt の帰属表示は3行に折り返されていて、「商標または登録商標です」は
  // **次の行**にある（禁止語が載るのは名称を並べた1行目）。ここを取り違えると
  // 帰属表示を違反として弾いてしまうので、名称を並べた行の特徴で許可する。
  const DIST: readonly (readonly [string, RegExp, number])[] = [
    // 「「ニンテンドー3DS」「うごくメモ帳」「Flipnote Studio」その他の名称は、」
    ["release-assets/README.txt", /その他の名称は|商標または登録商標/, 1],
    // `"Nintendo 3DS", "Flipnote Studio" and other such names are trademarks or`
    ["release-assets/README_en.txt", /other such names are trademarks|trademarks or registered trademarks/, 1],
    // V190b: Mac 版の説明書（zip には入らないが、.dmg と並べて BOOTH / Release で配る）。
    // 「はありません。「ニンテンドー3DS」「うごくメモ帳」「Flipnote Studio」」＝「商標または登録商標」は次の行
    ["release-assets/README_mac.txt", /「うごくメモ帳」「Flipnote Studio」|商標または登録商標/, 1],
    // README.md は英語ブロックと日本語ブロックで各1行（どちらも1行に収まっている）
    ["README.md", /trademarks or registered trademarks|商標または登録商標/, 2],
    // HK1 (A-23): BOOST 支援者メッセージ。zip にも公開リポにも入らないが**支援者へ届く配布文書**。
    // 帰属表示は無いので許可0行（当たらない正規表現・想定0）
    ["release-assets/boost/めっせーじ.txt", /(?!)/, 0],
  ];
  for (const [file, allow, expect] of DIST) {
    let allowed = 0;
    read(file)
      .split("\n")
      .forEach((line, i) => {
        const w = hit(line);
        if (!w.length) return;
        if (allow.test(line)) {
          allowed++;
          return;
        }
        bad.push(`  ${file}:${i + 1}  [${w.join(" ")}]  ${cut(line.trim())}`);
      });
    // 帰属表示は**消してはいけない**。許可パターンが消えたら気づけるようにする
    // （HK1: 想定0のファイル＝帰属表示を持たない boost 文面には出さない）
    if (expect > 0 && allowed === 0) {
      warnings.push(`検査9: ${file} の商標帰属表示が見つからない（消していないか確認）`);
    } else if (allowed !== expect) {
      warnings.push(`検査9: ${file} の商標帰属表示が ${allowed} 行（想定 ${expect} 行）`);
    }
  }

  for (const b of bad) console.log(`  禁止ブランド語 ${b.trim()}`);
  check(
    "検査9: 禁止ブランド語（うごメモ / Flipnote 系）が製品と配布物に無い（商標帰属表示を除く）",
    bad.length === 0,
    `${bad.length} 件`
  );
}

// ---------------- ★V221 (M-2b-2・指示書 ■2(2)): モバイルだけの辞書と src/mobileApp/ の全部 ----------------
// - モバイルの辞書（src/mobileApp/i18n/ の 7 つ）に検査 1・2・3・9（7 言語のキーの揃い・差し込み語・字数・禁止語）
// - src/mobileApp/ の**全部**の .ts に検査 4・5（使うキーが辞書にある・日本語の直書きが無い）。V220 までは歩いて集めた分に検査 5 が
//   掛からなかった＝向きを逆にして、名指しの開発用だけを外す
{
  const MB_LANGS: readonly (readonly [string, string])[] = [
    ["ja", "src/mobileApp/i18n/ja.ts"],
    ["en", "src/mobileApp/i18n/en.ts"],
    ["es", "src/mobileApp/i18n/es.ts"],
    ["pt-BR", "src/mobileApp/i18n/pt-BR.ts"],
    ["ko", "src/mobileApp/i18n/ko.ts"],
    ["zh-Hans", "src/mobileApp/i18n/zh-Hans.ts"],
    ["zh-Hant", "src/mobileApp/i18n/zh-Hant.ts"],
  ];
  const mb = new Map(MB_LANGS.map(([l, f]) => [l, parseDict(read(f))] as const));
  const mbJa = mb.get("ja")!;
  check("V221: モバイルの辞書（ja）が読める（1 行 1 項目）", mbJa.size > 50, `${mbJa.size} キー`);
  check("V221: モバイルの辞書のキーは全部 mb. で始まる", [...mbJa.keys()].every((k) => k.startsWith("mb.")), [...mbJa.keys()].filter((k) => !k.startsWith("mb.")).join(" "));
  // 検査 1・2
  const ph = (v: string) => [...v.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort().join(",");
  const keyBad: string[] = [];
  const phBad: string[] = [];
  for (const [lang] of MB_LANGS) {
    const d = mb.get(lang)!;
    const miss = [...mbJa.keys()].filter((k) => !d.has(k));
    const extra = [...d.keys()].filter((k) => !mbJa.has(k));
    if (miss.length || extra.length) keyBad.push(`${lang}(不足${miss.length}/余分${extra.length})`);
    for (const [k, v] of d) if (mbJa.has(k) && ph(v) !== ph(mbJa.get(k)!)) phBad.push(`${lang}:${k}`);
    for (const [k, v] of d) if (!v.trim()) phBad.push(`${lang}:${k}(空)`);
  }
  check("V221 検査1: モバイルの辞書の 7 言語のキーが ja と一致", keyBad.length === 0, keyBad.join(" "));
  check("V221 検査2: モバイルの辞書の差し込み語が ja と一致（空の値も無い）", phBad.length === 0, phBad.join(" "));
  // 検査 3（字数）: PC と同じ上限と言語の係数。■5 の文そのまま（作者が読む前の下書き）で上限を超える長い文は、名指しの上限で持つ
  const MB_LIMIT: Record<string, number> = { btn: 12, label: 16, hint: 30, title: 60, msg: 120, toast: 60, placeholder: 16 };
  const MB_FACTOR: Record<string, number> = { ja: 1, en: 1.8, es: 2.1, "pt-BR": 2.0, ko: 1.1, "zh-Hans": 1.0, "zh-Hant": 1.0 };
  /** 指示書 ■5 の文そのまま（ja の実測ちょうど・これ以上増やさない） */
  const MB_LIMIT_OVERRIDE: Record<string, number> = {
    // （名指しの上限は無い＝どの文も PC と同じ上限の中。足すときは ja の実測ちょうどで・理由を書く）
  };
  const over: string[] = [];
  for (const [lang] of MB_LANGS) {
    for (const [k, v] of mb.get(lang)!) {
      const kind = k.split(".").pop()!;
      const base = MB_LIMIT_OVERRIDE[k] ?? MB_LIMIT[kind];
      if (!base) continue;
      const lim = Math.floor(base * MB_FACTOR[lang]);
      const len = [...v].length;
      if (len > lim) over.push(`${lang}:${k} ${len}>${lim}`);
    }
  }
  check("V221 検査3: モバイルの辞書の字数（PC と同じ上限×言語の係数・■5 の長い文は名指しの上限）", over.length === 0, over.join(" "));
  // 検査 9（禁止語）
  const BANNED_MB = /うごメモ|うごくメモ帳|Flipnote|フリップノート/i;
  const banned: string[] = [];
  for (const [lang] of MB_LANGS) for (const [k, v] of mb.get(lang)!) if (BANNED_MB.test(v)) banned.push(`${lang}:${k}`);
  check("V221 検査9: モバイルの辞書に禁止ブランド語が無い", banned.length === 0, banned.join(" "));

  // src/mobileApp/ の全部の .ts
  const files: [string, string][] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(`${REPO}/${dir}`, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (/\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name)) files.push([rel, read(rel)]);
    }
  };
  walk("src/mobileApp");
  // 検査 4: mt("…") は モバイルの辞書・t("…") は PC の辞書・名前が Key で終わるプロパティの "mb.…" はモバイルの辞書
  const usedMb = new Set<string>();
  const usedPc = new Set<string>();
  for (const [name, src] of files) {
    const sf = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.arguments.length > 0 && ts.isStringLiteral(node.arguments[0])) {
        const k = (node.arguments[0] as ts.StringLiteral).text;
        if (node.expression.text === "mt") usedMb.add(k);
        if (node.expression.text === "t") usedPc.add(k);
      }
      if (ts.isStringLiteral(node) && /^mb\.[a-zA-Z0-9.]+$/.test(node.text)) usedMb.add(node.text);
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  const missMb = [...usedMb].filter((k) => !mbJa.has(k));
  const missPc = [...usedPc].filter((k) => !ja.has(k));
  check("V221 検査4: src/mobileApp/ が mt() で引くキー（と mb. の字のキー）がモバイルの辞書にある", missMb.length === 0, missMb.join(" "));
  check("V221 検査4: src/mobileApp/ が t() で引くキーが PC の辞書にある", missPc.length === 0, missPc.join(" "));
  const unusedMb = [...mbJa.keys()].filter((k) => !usedMb.has(k));
  warnings.push(...unusedMb.map((k) => `V221 未使用のモバイルのキー: ${k}`));
  // 検査 5: 日本語の直書き。名指しで外すのは: モバイルの辞書・entry.ts の固定の文（1 か所・i18n-exempt の行）・確かめ画面・仮の一覧・
  //  開発用の頁・workOps.ts の時間の札（開発用）だけ
  const MB_EXEMPT_DIRS = ["src/mobileApp/i18n/", "src/mobileApp/devcheck/", "src/mobileApp/devlist/", "src/mobileApp/devpages/"];
  /** workOps.ts の時間の札（確かめ画面に出す開発用の名前） */
  const WORKOPS_LABELS = ["写す（PV6）", "読む（Rust→JS）", "組み立て", "読む（オートセーブ）", "書く（新しく保存・Rust）", "書く（上書き・Rust）", "読む（確かめ・Rust）", "オートセーブを書く（Rust）"];
  /** ★V225: 設定の画面の言語の名前（その言語の字で出す・訳さない＝PC の設定の画面の言語の名前と同じ扱い。ハングルは検査が拾わない） */
  const SETTINGS_LANG_NAMES = ["日本語", "简体中文", "繁體中文"];
  /** ★V245q: ギャラリーから取り込んだ作品を入れるアルバムの名前。フォルダの名前として 7 言語で同じ字に決めている（REQ_mobile_m5_gallery §5-1）ので辞書に入れない。
   *  外すのはこの 1 つの字だけ（gallery/rules.ts の中）。ほかの直書きを足すと赤になる */
  const GALLERY_ALBUM_FIXED = ["ギャラリーから"];
  const hard: string[] = [];
  for (const [name, src] of files) {
    if (MB_EXEMPT_DIRS.some((d) => name.startsWith(d))) continue;
    const ex = exemptLines(src);
    for (const hh of jaLiterals(name, src)) {
      if (hh.internal) continue;
      if (name === "src/mobileApp/entry.ts" && ex.has(hh.line)) continue;
      if (name === "src/mobileApp/workOps.ts" && WORKOPS_LABELS.includes(hh.text)) continue;
      if (name === "src/mobileApp/gallery/rules.ts" && GALLERY_ALBUM_FIXED.includes(hh.text)) continue;
      if (name === "src/mobileApp/settings/settingsScreen.ts" && SETTINGS_LANG_NAMES.includes(hh.text)) continue;
      hard.push(`${name}:${hh.line} ${JSON.stringify(hh.text.slice(0, 60))}`);
    }
  }
  for (const x of hard) console.log(`  ハードコード ${x}`);
  check("V221 検査5: src/mobileApp/ の全部に日本語の直書きが無い（名指しの開発用・辞書・entry.ts の固定の文 1 か所・workOps.ts の時間の札を除く）", hard.length === 0, `${hard.length} 件`);
  const entryExempt = [...exemptLines(read("src/mobileApp/entry.ts"))].length;
  check("V221 検査5: entry.ts の固定の文（i18n-exempt）はちょうど 1 か所", entryExempt === 1, String(entryExempt));
}

console.log(`\n--- 警告 ${warnings.length} 件（この回では直さない・報告書に載せる）---`);
for (const w of warnings) console.log(`  ${w}`);
console.log(`\nm1201 i18n check: pass=${pass} fail=${fail} warn=${warnings.length}`);
// V221b (■4): すぐ process.exit すると、別の検査が spawnSync で回して pass= を読むとき、重い中で出力の最後（pipe に書き残した分）が
//  切れて赤になる（クラウドで 12 回中 3 回）。終わりの印だけ立て、出力を書き切ってから自然に終わる（開いたままのタイマーや口は無い）
process.exitCode = fail === 0 ? 0 : 1;
