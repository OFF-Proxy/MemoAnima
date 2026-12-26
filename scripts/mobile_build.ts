// V211 (M-1b・要件 docs/REQ_mobile_m1_base.md §6-1): モバイルのビルドと、配るファイルの走査（依存なし・Node だけ）。
// 下見の spike/tools/build-mobile.mjs（V184c）を製品の形に移したもの。V212（M-1c）で `android-init`・`android` を足した。
//
//   npx tsx scripts/mobile_build.ts ios-init                       … `tauri ios init`（src-tauri/gen/apple を作る・XcodeGen を PATH に）
//   npx tsx scripts/mobile_build.ts ios <ビルド番号> [--devcheck] [--sim]
//        … iOS のビルド（--sim はシミュレーター向けの .app・無ければ TestFlight 用の .ipa）→ Info.plist の値 → この回のビルドか → 走査
//        --devcheck は確かめ画面（開発用）の印を立てる（Rust の feature `mobile-devcheck` と、画面の __MOBILE_DEVCHECK__ を両方）
//   npx tsx scripts/mobile_build.ts scan <file|folder> [--devcheck|--no-devcheck]
//        … 走査だけ（.ipa・.app のフォルダ）。--no-devcheck は「確かめ画面の目印が 0 件」も見る（--devcheck は「目印に当たる」＝陽性の対照）
//   npx tsx scripts/mobile_build.ts scan --selftest                … 走査が効いていることの自己点検（既知の陽性と陰性）
//   npx tsx scripts/mobile_build.ts android-init                   … `tauri android init`（src-tauri/gen/android を作る）→ アイコンを入れる
//   npx tsx scripts/mobile_build.ts android <versionCode> [--devcheck] [--debug]
//        … Android の APK（x86_64＋aarch64）→ release は試験の鍵（ホームの下の .memoanima-test-keys・使い捨て）で署名 → apksigner verify →
//          Manifest の値 → .so の記号 → 走査（APK のファイル全体・項目の名前と中身・dist-mobile）。できた APK はホームの下の MemoAnima-apk に
//   npx tsx scripts/mobile_build.ts android-check <apk> <versionCode> [--devcheck] [--debug] … できた APK を確かめ直す
//   ★Android: JAVA_HOME・ANDROID_HOME・NDK_HOME は台本が見つけて子のプロセスにだけ渡す。remap と Tauri のリンクの指定は CARGO_ENCODED_RUSTFLAGS
//    で一緒に（RUSTFLAGS は消す）。Windows では jniLibs のシンボリックリンクに開発者モードが要る
//
// ★作者のパスを焼き付けない: `--remap-path-prefix=<ホーム>=~` を **CARGO_ENCODED_RUSTFLAGS** で渡す（RUSTFLAGS は消す）。Tauri の CLI は
//  xcodebuild を環境変数を消して走らせ、Xcode の中の cargo には `CARGO_*`・`RUST_*`・`TAURI*` などだけを渡す＝RUSTFLAGS は届かない（V184c）。
// ★ビルド番号（CFBundleVersion）は `--config` の bundle.iOS.bundleVersion で入れて、できたものの中で確かめる（`--build-number` は 4 つ組に
//  なるので使わない）。TestFlight は同じ番号を受け付けない＝上げるたびに 1 つ上げる。
// ★App Store 用の書き出しは、記号表（Symbols/）に Swift・Objective-C のソースの絶対パスを入れる → ExportOptions.plist の uploadSymbols＝NO。
// ★`tauri ios init` のアイコンはひな形 → src-tauri/icons/ios のメモアニマの絵で Assets.xcassets を上書きする（PC のアイコンは触らない）。
// ★走査: 全部展開して、ホームの絶対パス 3 形（大小を問わない）とユーザー名（大小を区別）を、UTF-16 の形・入れ子の zip も含めて探す。
//  探す字はこのファイルに書かない（実行時に導出）・見つかった字そのものは出さない（make_release.ts・mac_build.ts と同じ判断）。
// ★確かめ画面の目印は Rust の側（印の中だけの命令の名前）。画面のファイル（dist-mobile/）は実行ファイルの中で縮めて入る（Tauri の既定の
//  compression）ので、画面の字では見えない。
// ★チームの ID は APPLE_DEVELOPMENT_TEAM（無ければキーチェーンの開発用の証明書から導出）。画面にもファイルにも出さない。
import { spawnSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, inflateRawSync } from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

/** 期待する値（tauri.conf.json・tauri.ios.conf.json と同じ。ずれたら止まる） */
export const IOS_EXPECT = {
  bundleId: "com.arcana.memoanima",
  minimumOs: "18.2",
};

/** 確かめ画面の目印（Rust の命令の名前・印の中だけ） */
export const DEVCHECK_MARKERS = ["mobile_dev_open_test_library", "mobile_dev_fault"];
/** 確かめ画面の目印（画面の側＝dist-mobile の JS） */
export const DEVCHECK_JS_MARKERS = ["mobile_dev_open_test_library", "startDevcheck"];

type Needle = { label: string; n: string; exact: boolean };

/** 探すもの。ホームは 3 つの書き方（\ / \\）で大小を問わない＋ユーザー名は大小を区別 */
export function needles(home = os.homedir(), user = os.userInfo().username): Needle[] {
  const list: Needle[] = [];
  const add = (label: string, s: string, exact: boolean) => {
    const n = exact ? s : s.toLowerCase();
    if (s && s.length >= 3 && !list.some((x) => x.n === n)) list.push({ label, n, exact });
  };
  add("ホームの絶対パス（\\ 区切り）", home.replace(/\//g, "\\"), false);
  add("ホームの絶対パス（/ 区切り）", home.replace(/\\/g, "/"), false);
  add("ホームの絶対パス（\\\\ 区切り）", home.replace(/[\\/]/g, "\\\\"), false);
  // JSON の書き方（/ を \/ にする）でも探す（第三者レビュー L4）
  add("ホームの絶対パス（JSON の \\/ 区切り）", home.replace(/[\\/]/g, "\\/"), false);
  add("ビルドした人のユーザー名（大小を区別）", user, true);
  return list;
}

/** zip（.ipa・.apk）の全部の項目（store と deflate）。V212: フォルダの項目も中身を空で返す（名前を走査するため＝F4） */
export function* zipEntries(buf: Buffer): Generator<{ name: string; data: Buffer }> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("zip の終わりの印が無い");
  const n = buf.readUInt16LE(eocd + 10);
  let cd = buf.readUInt32LE(eocd + 16);
  if (n === 0xffff || cd === 0xffffffff) throw new Error("zip64 は未対応");
  for (let k = 0; k < n; k++) {
    if (buf.readUInt32LE(cd) !== 0x02014b50) throw new Error("中央ディレクトリが壊れている");
    const method = buf.readUInt16LE(cd + 10);
    const csize = buf.readUInt32LE(cd + 20);
    const nameLen = buf.readUInt16LE(cd + 28);
    const extraLen = buf.readUInt16LE(cd + 30);
    const commentLen = buf.readUInt16LE(cd + 32);
    const lho = buf.readUInt32LE(cd + 42);
    const name = buf.toString("utf8", cd + 46, cd + 46 + nameLen);
    cd += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) {
      yield { name, data: Buffer.alloc(0) };
      continue;
    }
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(start, start + csize);
    let data: Buffer;
    if (method === 0) data = raw;
    else if (method === 8) data = inflateRawSync(raw);
    else throw new Error(`圧縮の方式 ${method} は未対応（項目 ${k + 1}）`);
    yield { name, data };
  }
}

export interface Hit {
  label: string;
  where: string;
}

/** 画面の字（dist-mobile）に入っている、公開の X のアカウント（設定の「権利に関するお問い合わせ」・7 言語の辞書）。ユーザー名と同じ綴りに
 *  なるので、ユーザー名を探すときだけ、この形（@<名前>_Proxy）を先に外す。名前はここに書かない（実行時に導出）。ほかの所の名前は今までどおり当たる */
export const PUBLIC_HANDLE = (user: string) => `@${user}_Proxy`;

/** V212 (F5): 中の zip をここまでの深さで展開する（.ipa・.apk の項目＝1 段目。それより深い zip は「見ていない」として赤） */
export const ZIP_MAX_DEPTH = 4;
/** 「見ていない」の印（hits に入る＝走査は通らない） */
export const UNSCANNED = "見ていない（";

/** V212 (F4): 項目の名前を調べる（名前にだけユーザー名やホームのパスがあっても当たる）。中身の展開はしない */
export function scanName(where: string, name: string, list: Needle[], hits: Hit[], allow: string[] = []): void {
  scanBytes(`${where}（項目の名前）`, Buffer.from(name, "utf8"), list, hits, ZIP_MAX_DEPTH + 1, allow, false);
}

/** 1 つのバイト列を調べる（中の zip も展開して）。allow は、探す前に外す公開の字（ユーザー名の針だけに効く）。
 *  V212: 中の zip の項目の名前も見る（F4）・深さを超えた zip と展開できなかった zip は「見ていない」として hits に足す（F5・黙って通さない）。
 *  nested=false は中を開かない（ファイル全体のバイト・項目の名前を見るとき） */
export function scanBytes(where: string, data: Buffer, list: Needle[], hits: Hit[], depth = 0, allow: string[] = [], nested = true): void {
  let raw = data.toString("latin1");
  const rawAll = raw;
  for (const a of allow) raw = raw.split(Buffer.from(a, "utf8").toString("latin1")).join("");
  const lower = rawAll.toLowerCase();
  for (const { label, n, exact } of list) {
    const hay = exact ? raw : lower;
    // ★針は UTF-8 のバイト列にしてから比べる（日本語などのホーム・ユーザー名でも当たる）。UTF-16 は LE と BE の両方（第三者レビュー L4）
    const u8 = Buffer.from(n, "utf8").toString("latin1");
    const le = Buffer.from(n, "utf16le");
    const be = Buffer.from(le).swap16();
    if (hay.includes(u8)) hits.push({ label, where });
    else if (hay.includes(le.toString("latin1")) || hay.includes(be.toString("latin1"))) hits.push({ label: `${label}（UTF-16）`, where });
  }
  if (nested && data.length > 4 && data.readUInt32LE(0) === 0x04034b50) {
    if (depth >= ZIP_MAX_DEPTH) {
      hits.push({ label: `${UNSCANNED}深さ ${ZIP_MAX_DEPTH} を超えた zip）`, where });
      return;
    }
    try {
      // 先に全部の項目を取り出す（途中で壊れていたら、どこまで見たかに関わらず「見ていない」）
      const entries = [...zipEntries(data)];
      for (const e of entries) {
        scanName(`${where} > ${e.name}`, e.name, list, hits, allow);
        scanBytes(`${where} > ${e.name}`, e.data, list, hits, depth + 1, allow);
      }
    } catch {
      // 中の zip として読めない（壊れている・zip64・知らない圧縮）。生のバイトは上で調べたが、中は見ていない＝赤
      hits.push({ label: `${UNSCANNED}展開できなかった zip）`, where });
    }
  }
}

/** V212: 配るファイル（.ipa・.apk・.aab）を調べる。項目の名前（F4）と中身（中の zip も・F5）と、ファイル全体のバイト（APK の v2・v3 の
 *  署名は zip の項目の外にある）。走査（scanTarget）と自己点検が同じこの道を通る */
export function scanArchive(label: string, buf: Buffer, list: Needle[], hits: Hit[], allow: string[] = []): { entries: number; bytes: number } {
  let entries = 0;
  let bytes = 0;
  for (const e of zipEntries(buf)) {
    entries++;
    bytes += e.data.length;
    scanName(e.name, e.name, list, hits, allow);
    scanBytes(e.name, e.data, list, hits, 0, allow);
  }
  scanBytes(`${label}（ファイル全体）`, buf, list, hits, 0, allow, false);
  return { entries, bytes };
}

/** 調べる中身（.ipa は展開・フォルダは全部のファイル） */
function* contents(target: string): Generator<{ name: string; data: Buffer }> {
  const st = statSync(target);
  if (st.isDirectory()) {
    const walk = function* (d: string): Generator<{ name: string; data: Buffer }> {
      for (const n of readdirSync(d)) {
        const p = path.join(d, n);
        const s = statSync(p);
        if (s.isDirectory()) yield* walk(p);
        else if (s.isFile()) yield { name: path.relative(target, p).split(path.sep).join("/"), data: readFileSync(p) };
      }
    };
    yield* walk(target);
  } else {
    yield* zipEntries(readFileSync(target));
  }
}

/** 走査。devcheck: true＝目印に当たること（陽性の対照）・false＝目印が 0 件・null＝見ない */
export function scanTarget(target: string, devcheck: boolean | null, markerList: string[] = DEVCHECK_MARKERS, allow: string[] = []): boolean {
  const list = needles();
  const markers: Needle[] = markerList.map((m) => ({ label: `確かめ画面の目印（${m}）`, n: m, exact: true }));
  const hits: Hit[] = [];
  const markerHits: Hit[] = [];
  let entries = 0;
  let bytes = 0;
  const st = statSync(target);
  if (st.isFile()) {
    // V212: .ipa・.apk・.aab は項目の名前・中身・ファイル全体を見る（scanArchive・自己点検と同じ道）
    const buf = readFileSync(target);
    ({ entries, bytes } = scanArchive(path.basename(target), buf, list, hits, allow));
    if (devcheck !== null) for (const e of zipEntries(buf)) scanBytes(e.name, e.data, markers, markerHits);
  } else {
    for (const e of contents(target)) {
      entries++;
      bytes += e.data.length;
      scanName(e.name, e.name, list, hits, allow);
      scanBytes(e.name, e.data, list, hits, 0, allow);
      if (devcheck !== null) scanBytes(e.name, e.data, markers, markerHits);
    }
  }
  const sha = st.isFile() ? createHash("sha256").update(readFileSync(target)).digest("hex") : "（フォルダ）";
  console.log(`走査: ${path.basename(target)} / ${st.isFile() ? `${st.size} バイト` : "フォルダ"} / SHA-256 ${sha}`);
  console.log(`  項目 ${entries} 個（展開して ${bytes} バイト）× 探すもの ${list.length} 種（＋UTF-16 の形）`);
  let ok = true;
  if (hits.length) {
    console.log(`  ✗ 見つかった: ${hits.length} 件（文字列は出さない）`);
    for (const x of hits.slice(0, 40)) console.log(`    - ${x.label} … ${x.where}`);
    ok = false;
  } else console.log("  ○ 0 件（ホームの絶対パス 3 形・ユーザー名・項目の名前・ファイル全体・見ていない zip なし）");
  if (devcheck === true) {
    const all = markerList.every((m) => markerHits.some((x) => x.label.includes(m)));
    console.log(`  確かめ画面の目印（陽性の対照・印あり）: ${all ? "○ 当たった" : "✗ 当たらない"}`);
    ok &&= all;
  } else if (devcheck === false) {
    console.log(`  確かめ画面の目印（印なし）: ${markerHits.length === 0 ? "○ 0 件" : `✗ ${markerHits.length} 件`}`);
    ok &&= markerHits.length === 0;
  }
  return ok;
}

/** 自己点検用の zip を作る */
export function makeZip(files: [string, Buffer, 0 | 8][], gap: Buffer = Buffer.alloc(0)): Buffer {
  const locals: Buffer[] = [];
  const cds: Buffer[] = [];
  let off = 0;
  for (const [name, content, method] of files) {
    const nb = Buffer.from(name);
    const body = method === 8 ? deflateRawSync(content) : content;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(content.length, 22);
    lh.writeUInt16LE(nb.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(content.length, 24);
    ch.writeUInt16LE(nb.length, 28);
    ch.writeUInt32LE(off, 42);
    locals.push(lh, nb, body);
    cds.push(ch, nb);
    off += lh.length + nb.length + body.length;
  }
  const cd = Buffer.concat(cds);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(files.length, 8);
  e.writeUInt16LE(files.length, 10);
  e.writeUInt32LE(cd.length, 12);
  e.writeUInt32LE(off + gap.length, 16);
  // gap: 項目と中央ディレクトリの間に置くバイト（APK の署名の塊の位置。自己点検だけが使う）
  return Buffer.concat([...locals, gap, cd, e]);
}

/** 既知の陽性と陰性で、走査が効いていることを示す */
export function selftest(home = os.homedir(), user = os.userInfo().username): boolean {
  const list = needles(home, user);
  const pad = Buffer.alloc(5000, 0x41);
  const scan = (zip: Buffer) => {
    const hits: Hit[] = [];
    scanArchive("x.zip", zip, list, hits);
    return hits;
  };
  let ok = true;
  const say = (what: string, pass: boolean) => {
    console.log(`  ${what}: ${pass ? "○" : "✗"}`);
    ok &&= pass;
  };
  for (const { label, n, exact } of list) {
    const planted = Buffer.concat([pad, Buffer.from(`panic at ${exact ? n : n.toUpperCase()}\\src\\x.rs`, "latin1"), pad]);
    say(`既知の陽性（${label}・deflate）`, scan(makeZip([["Payload/x.app/x", planted, 8], ["a.txt", pad, 0]])).some((x) => x.label === label));
  }
  const first = list[0];
  say(`既知の陽性（UTF-16・${first.label}）`, scan(makeZip([["x.bin", Buffer.concat([pad, Buffer.from(first.n, "utf16le"), pad]), 8]])).some((x) => x.label === `${first.label}（UTF-16）`));
  const nested = makeZip([["inner.zip", makeZip([["y.so", Buffer.concat([pad, Buffer.from(first.n, "latin1")]), 8]]), 0]]);
  say(`既知の陽性（入れ子の zip・${first.label}）`, scan(nested).some((x) => x.label === first.label));
  // V212 (F4): 項目の名前にだけユーザー名・ホームのパスがある（中身は無関係）
  const userNeedle = list.find((x) => x.exact)!;
  say("既知の陽性（項目の名前にだけユーザー名・F4）", scan(makeZip([[`Payload/${user}.app/x`, pad, 8]])).some((x) => x.label === userNeedle.label && x.where.includes("項目の名前")));
  const slash = list.find((x) => x.label.includes("/ 区切り"))!;
  say("既知の陽性（入れ子の zip の項目の名前にだけホームのパス・F4）", scan(makeZip([["inner.zip", makeZip([[`${home.replace(/\\/g, "/")}/y.so`, pad, 8]]), 0]])).some((x) => x.label === slash.label && x.where.includes("項目の名前")));
  // V212 (F5): 3 段の deflate の zip に包んだホームのパス（V211b の再現）は当たる・深さを超えた zip と展開できない zip は「見ていない」で赤
  const wrap = (inner: Buffer, depth: number): Buffer => (depth === 0 ? inner : wrap(makeZip([[`l${depth}.zip`, inner, 8]]), depth - 1));
  const leaf = makeZip([["y.so", Buffer.concat([pad, Buffer.from(first.n, "latin1")]), 8]]);
  say("既知の陽性（3 段の deflate の zip の中のホームのパス・F5）", scan(wrap(leaf, 2)).some((x) => x.label === first.label));
  const deep = scan(wrap(leaf, ZIP_MAX_DEPTH + 1));
  say(`既知の陽性（深さ ${ZIP_MAX_DEPTH} を超えた zip は「見ていない」・F5）`, deep.some((x) => x.label.startsWith(UNSCANNED)));
  const broken = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64, 0x7a)]);
  say("既知の陽性（展開できない中の zip は「見ていない」・F5）", scan(makeZip([["bad.zip", broken, 0]])).some((x) => x.label.startsWith(UNSCANNED)));
  // V212: zip の項目の外（APK の v2・v3 の署名の塊の位置＝項目と中央ディレクトリの間）のホームのパスは、ファイル全体のバイトで当たる
  say("既知の陽性（項目の外のバイト＝APK の署名の塊の位置）", scan(makeZip([["a.txt", pad, 0]], Buffer.concat([pad, Buffer.from(first.n, "latin1"), pad]))).some((x) => x.label === first.label && x.where.includes("ファイル全体")));
  say(`既知の陽性（UTF-16 BE・${first.label}）`, scan(makeZip([["x.bin", Buffer.concat([pad, Buffer.from(first.n, "utf16le").swap16(), pad]), 8]])).some((x) => x.label === `${first.label}（UTF-16）`));
  {
    // 日本語のホームとユーザー名（UTF-8 で入る）でも当たる
    const jl = needles("/Users/ユーザー", "ユーザー");
    const hits: Hit[] = [];
    for (const e of zipEntries(makeZip([["x", Buffer.concat([pad, Buffer.from("at /Users/ユーザー/src", "utf8")]), 8]]))) scanBytes(e.name, e.data, jl, hits);
    say("既知の陽性（日本語のホーム・UTF-8）", hits.length >= 2);
  }
  {
    // 公開の X のアカウントの形は、画面の字の走査で外す（陰性）。同じファイルのほかの所の名前は当たる（陽性）
    const al = [PUBLIC_HANDLE(user)];
    const h1: Hit[] = [];
    scanBytes("a.js", Buffer.from(`お問い合わせ → X ${PUBLIC_HANDLE(user)}`, "utf8"), list, h1, 0, al);
    const h2: Hit[] = [];
    scanBytes("a.js", Buffer.from(`X ${PUBLIC_HANDLE(user)} / build by ${user}`, "utf8"), list, h2, 0, al);
    say("陰性（公開の X のアカウントの形だけ）・陽性（同じ字の中のほかの所）", h1.length === 0 && h2.some((x) => x.label.includes("ユーザー名")));
  }
  say("陰性（remap のあとの形 ~/src/x.rs だけ）", scan(makeZip([["x.so", pad, 8], ["a.txt", Buffer.from("~/src/x.rs"), 0]])).length === 0);
  if (user.toLowerCase() !== user) {
    say("陰性（ユーザー名を小文字にした形＝識別子の綴り）", scan(makeZip([["Info.plist", Buffer.from(`com.${user.toLowerCase()}.memoanima`), 8]])).length === 0);
  } else console.log("  陰性（ユーザー名を小文字にした形）: ユーザー名が全部小文字なので試さない");
  // 確かめ画面の目印（陽性と陰性）
  const mk: Needle[] = DEVCHECK_MARKERS.map((m) => ({ label: m, n: m, exact: true }));
  const mh = (b: Buffer) => {
    const hits: Hit[] = [];
    for (const e of zipEntries(b)) scanBytes(e.name, e.data, mk, hits);
    return hits.length;
  };
  say("目印の陽性", mh(makeZip([["x", Buffer.from(DEVCHECK_MARKERS.join(" ")), 8]])) === DEVCHECK_MARKERS.length);
  say("目印の陰性", mh(makeZip([["x", Buffer.from("mobile_save_new mobile_resume"), 8]])) === 0);
  console.log(ok ? "自己点検: ○" : "自己点検: ✗");
  return ok;
}

// ---------------- iOS ----------------

/** チームの ID（APPLE_DEVELOPMENT_TEAM か、キーチェーンの開発用の証明書の OU）。出さない */
function teamId(): string {
  if (process.env.APPLE_DEVELOPMENT_TEAM) return process.env.APPLE_DEVELOPMENT_TEAM;
  const pem = spawnSync("security", ["find-certificate", "-a", "-c", "Apple Development", "-p"], { encoding: "utf8" }).stdout ?? "";
  const first = pem.split("-----END CERTIFICATE-----")[0] + "-----END CERTIFICATE-----\n";
  const subj = spawnSync("openssl", ["x509", "-noout", "-subject", "-nameopt", "multiline"], { input: first, encoding: "utf8" }).stdout ?? "";
  const m = /organizationalUnitName\s*=\s*([A-Z0-9]{10})/.exec(subj);
  if (!m) {
    console.error("チームの ID が分からない（APPLE_DEVELOPMENT_TEAM を渡す）");
    process.exit(1);
  }
  return m[1];
}

/** 子の出力からチームの ID とホームを伏せて流す */
function runMasked(cmd: string, a: string[], env: NodeJS.ProcessEnv, team: string): number {
  const r = spawnSync(cmd, a, { cwd: root, env, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  const mask = (s: string) => s.split(team).join("<TEAM>").split(os.homedir()).join("~");
  process.stdout.write(mask(r.stdout ?? "").split("\n").slice(-60).join("\n"));
  process.stderr.write(mask(r.stderr ?? "").split("\n").slice(-60).join("\n"));
  return r.status ?? 1;
}

/** ★V245q (部B): 印のビルドだけ使う。spawnSync は待っている間 Node の信号の受け手が動かない（SIGINT は exit の出来事も来ない）ので、
 *  非同期で子を走らせ、SIGINT・SIGTERM・SIGHUP が来たら onSignal（＝Info.ios.plist を元の字に戻す）を呼んでから子を止めて終わる */
export const PIP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
export function runMaskedAsync(cmd: string, a: string[], env: NodeJS.ProcessEnv, team: string, onSignal: () => void): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd, a, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (err += d.toString("utf8")));
    const handlers = PIP_SIGNALS.map((sig) => {
      const h = () => {
        onSignal();
        child.kill("SIGTERM");
        console.error(`\n${sig} を受けた: Info.ios.plist を元の字に戻して終わる`);
        process.exit(128 + (sig === "SIGINT" ? 2 : sig === "SIGTERM" ? 15 : 1));
      };
      process.on(sig, h);
      return [sig, h] as const;
    });
    child.on("close", (code) => {
      for (const [sig, h] of handlers) process.off(sig, h);
      const mask = (x: string) => x.split(team).join("<TEAM>").split(os.homedir()).join("~");
      process.stdout.write(mask(out).split("\n").slice(-60).join("\n"));
      process.stderr.write(mask(err).split("\n").slice(-60).join("\n"));
      resolve(code ?? 1);
    });
  });
}

function newest(dir: string, re: RegExp, wantDir: boolean): string | null {
  if (!existsSync(dir)) return null;
  let best: { p: string; t: number } | null = null;
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = path.join(d, n);
      const st = statSync(p);
      if (re.test(n) && st.isDirectory() === wantDir && (!best || st.mtimeMs > best.t)) best = { p, t: st.mtimeMs };
      if (st.isDirectory() && !(wantDir && re.test(n))) walk(p);
    }
  };
  walk(dir);
  return (best as { p: string } | null)?.p ?? null;
}

/** Info.plist（.ipa の中か .app のフォルダ）を JSON で読む（macOS の plutil） */
function infoPlist(target: string): Record<string, unknown> | null {
  let data: Buffer | null = null;
  if (statSync(target).isDirectory()) data = readFileSync(path.join(target, "Info.plist"));
  else for (const e of zipEntries(readFileSync(target))) if (/^Payload\/[^/]+\.app\/Info\.plist$/.test(e.name)) data = e.data;
  if (!data) return null;
  const r = spawnSync("plutil", ["-convert", "json", "-o", "-", "-"], { input: data });
  return r.status === 0 ? JSON.parse(r.stdout.toString("utf8")) : null;
}

/** Info.plist の値を確かめる（Bundle ID・版・ビルド番号・最低の OS・ファイル App・暗号・1 つの窓） */
export function checkInfo(info: Record<string, unknown>, buildNumber: string, version: string, bundleId: string = IOS_EXPECT.bundleId): string[] {
  const bad: string[] = [];
  const want = (k: string, v: unknown) => {
    if (JSON.stringify(info[k]) !== JSON.stringify(v)) bad.push(`${k} が ${JSON.stringify(info[k])}（期待 ${JSON.stringify(v)}）`);
  };
  want("CFBundleIdentifier", bundleId);
  want("CFBundleShortVersionString", version);
  want("CFBundleVersion", buildNumber);
  want("MinimumOSVersion", IOS_EXPECT.minimumOs);
  want("UIFileSharingEnabled", true);
  want("LSSupportsOpeningDocumentsInPlace", true);
  want("ITSAppUsesNonExemptEncryption", false);
  // 1 つの窓（決-7）: シーンを使う形なら 2 つ目の窓を開けない印・使わない形なら 2 つ目の窓は開けない（既定）
  const scene = info.UIApplicationSceneManifest as Record<string, unknown> | undefined;
  if (scene && scene.UIApplicationSupportsMultipleScenes !== false) bad.push("UIApplicationSupportsMultipleScenes が false でない");
  // ★V221 (指示書 ■3 の D-6): iPad のステータスバーはずっと隠す（UI §4-1）
  want("UIStatusBarHidden~ipad", true);
  // ★V222 (M-2b-3a・決-19 を外した・指示書 ■3 の E-7): 他のアプリと並べられる形（M-1 の断りに戻す）。iPad の向きは縦横の 4 つ全部（順は問わない）
  if ("UIRequiresFullScreen" in info) bad.push("UIRequiresFullScreen がある（他のアプリと並べられなくなる）");
  const ori = info["UISupportedInterfaceOrientations~ipad"];
  const oriOk = Array.isArray(ori) && ori.length === IPAD_ORIENTATIONS.length && new Set(ori).size === ori.length && IPAD_ORIENTATIONS.every((o) => ori.includes(o));
  if (!oriOk) bad.push(`UISupportedInterfaceOrientations~ipad が ${JSON.stringify(ori)}（期待は縦横の 4 つ: ${IPAD_ORIENTATIONS.join("・")}）`);
  return bad;
}

/** ★V222 (E-7): iPad の向き（縦横の 4 つ。Info.ios.plist に 4 つを書く＝混ぜるたびに必ず 4 つになる） */
export const IPAD_ORIENTATIONS = ["UIInterfaceOrientationPortrait", "UIInterfaceOrientationPortraitUpsideDown", "UIInterfaceOrientationLandscapeLeft", "UIInterfaceOrientationLandscapeRight"];

/** ★V225 (P・C17): gen/apple（コミットしない・作り直される）へ当てる iOS のネイティブのファイル（src-tauri/ios-extra/）。
 *  Sources へ写し、Xcode のプロジェクトに入っていなければ XcodeGen で作り直して入れる（project.yml の Sources の中は全部入る）。
 *  入れられなければ止める（ペンのダブルタップの受け口が無いビルドを、あるつもりで配らない） */
/** ★V231 (M-4): 出し入れの iOS のネイティブ（MAIo.m）と、写真に足す許可の説明の 7 言語（<言語>.lproj/InfoPlist.strings） */
export const IOS_EXTRA_LANGS = ["ja", "en", "es", "pt-BR", "ko", "zh-Hans", "zh-Hant"];
export const IOS_EXTRA_FILES = ["MAPencilTap.m", "MAIo.m", "MAGallery.m", ...IOS_EXTRA_LANGS.map((l) => `${l}.lproj/InfoPlist.strings`), "MAStore.swift"];
export function iosExtraNeedsRegen(pbxproj: string, files: readonly string[] = IOS_EXTRA_FILES): boolean {
  return files.some((f) => !pbxproj.includes(f));
}
/** ★V245 (M-5): 偽のギャラリーへ origin を替える道（MA_GALLERY_DEV）は、確かめ画面の印のビルドのときだけ MAGallery.m の頭に定義を足して当てる。
 *  配る版（印なし）は定義が無い＝その道も偽の行き先の字も入らない（v245_smoke [X]） */
export const GALLERY_DEV_DEFINE = "#define MA_GALLERY_DEV 1\n";
/** ★V245z (A-269): 確かめ画面の印のビルドの MAStore.swift は、MA:STORE の印の間を下の字に入れ替えて当てる。
 *  本物の Product.purchase() と AppStore.sync() の行は残らない。StoreKit の門（available）は、差し込んだ試しの部品が
 *  testReady で買う道と同期の道を渡すまで閉じたまま＝部品が無い・まだ、の間は StoreKit を 1 回も呼ばない。配る版（印なし）は元の字のまま */
export const STORE_DEV_MARK = "testReady:sync:";
export const STORE_DEV_BLOCKS: Record<string, string> = {
  GATE: `    private static var testBuy: ((String, String, @escaping (String, String?) -> Void) -> Void)?
    private static var testSync: ((@escaping (Bool) -> Void) -> Void)?
    @objc static var available: Bool { testBuy != nil }
    @objc(${STORE_DEV_MARK}) static func testReady(_ buy: @escaping (String, String, @escaping (String, String?) -> Void) -> Void, sync: @escaping (@escaping (Bool) -> Void) -> Void) {
        main { testBuy = buy; testSync = sync }
    }
`,
  PURCHASE: `        guard let buy = testBuy else { main { done("not_available", nil) }; return }
        buy(product, token) { word, id in main { done(word, id) } }
`,
  SYNC: `        guard let run = testSync else { main { done(false) }; return }
        run { ok in main { done(ok) } }
`,
};
export function storeDevSource(src: string): string {
  let out = src;
  for (const [name, body] of Object.entries(STORE_DEV_BLOCKS)) {
    const re = new RegExp(`( *// MA:STORE-${name}-BEGIN\\n)[\\s\\S]*?( *// MA:STORE-${name}-END\\n)`, "g");
    if ((out.match(re) ?? []).length !== 1) throw new Error(`MAStore.swift の MA:STORE-${name} の印が 1 組でない（試しの形に入れ替えられない＝止める）`);
    out = out.replace(re, (_m, a: string, b: string) => a + body + b);
  }
  return out;
}
/** ★V245p (A-214): ピクチャーインピクチャーの試しのネイティブ（確かめ画面の印のビルドのときだけ当てる・配る版には入れない＝IOS_EXTRA_FILES に入れない）。
 *  印なしのビルドで gen/apple に前の試しのファイルが残っていたら、消して Xcode のプロジェクトも作り直す（project.yml は Sources の中を全部入れるため） */
export const IOS_PIP_PROBE_FILE = "MAPipProbe.m";
/** ★V245p: 印のビルドだけ、Info.plist に UIBackgroundModes の audio を足す（Tauri は src-tauri/Info.ios.plist を混ぜる＝ビルドの間だけ足して必ず戻す） */
export const IOS_PIP_BGMODES_XML = "  <key>UIBackgroundModes</key>\n  <array>\n    <string>audio</string>\n  </array>\n";
/** ★V245q (部C): 作者の実機で小さな窓を試すための 2 つの道。**確かめ画面の印のビルド（--devcheck）のときだけ**読む（印なしでは環境変数があっても効かない）。
 *  MA_PIP_TEST_ID=1 … 識別子と名前を替える（TestFlight のメモアニマを上書きしない・作品の置き場も別）。作業用の別の写し（git worktree）でだけ走る
 *  MA_PIP_NO_BGMODES=1 … UIBackgroundModes（audio）を足さない（あり／無しを同じ識別子で入れ替えて試す） */
export const PIP_TEST_BUNDLE_ID = "com.arcana.memoanima.v245test";
export const PIP_TEST_NAME = "MA\u8a66\u3057";
export function pipTestOptions(env: NodeJS.ProcessEnv, devcheck: boolean): { testId: boolean; noBg: boolean } {
  return { testId: devcheck && env.MA_PIP_TEST_ID === "1", noBg: devcheck && env.MA_PIP_NO_BGMODES === "1" };
}
/** ★V245q (部B): Info.ios.plist に UIBackgroundModes が残っているか（印なしのビルドが始める前に見る） */
export function pipLeftover(infoIosPlist: string): boolean {
  return infoIosPlist.includes("UIBackgroundModes");
}
/** ★V244u (録音の下見): iPhone で「マイクを開く」試しをするための道。**確かめ画面の印のビルド（--devcheck）で、作業用の別の写し（git worktree）のときだけ**読む。
 *  MA_REC_TEST_MIC=1 … 識別子 com.arcana.memoanima.v244utest・名前「MA録音試し」に替え、Info.ios.plist にマイクを使う理由の文（REC_MIC_MARK を含む）を
 *  ビルドの間だけ足す（終わったら・途中で止まっても戻す）。UIBackgroundModes は足さない（配る版と同じ形で試す）。
 *  印なし（配る版）は、この環境変数があっても・Info.ios.plist にこの文が残っていても・できた .ipa／.app にこの文があっても断る（pipTraceProblems） */
export const REC_TEST_BUNDLE_ID = "com.arcana.memoanima.v244utest";
export const REC_TEST_NAME = "MA\u9332\u97f3\u8a66\u3057";
export const REC_MIC_MARK = "MA-REC-TEST(V244u)"; // ASCII だけ（バイナリの plist は日本語を UTF-16 で持つので、字の探し方が変わらないように）
export const IOS_REC_MIC_XML = `  <key>NSMicrophoneUsageDescription</key>\n  <string>${REC_MIC_MARK}: test build only</string>\n`;
export function recTestOptions(env: NodeJS.ProcessEnv, devcheck: boolean): { mic: boolean; refused: boolean } {
  const on = env.MA_REC_TEST_MIC === "1";
  return { mic: devcheck && on, refused: !devcheck && on };
}
/** Info.ios.plist にマイクの試しの文が残っているか（印なしのビルドが始める前に見る） */
export function recLeftover(infoIosPlist: string): boolean {
  return infoIosPlist.includes(REC_MIC_MARK);
}
/** ★V245q (部B): 印なしで作った .ipa／.app に試しの物が入っていないことを見る（Info.plist の UIBackgroundModes・実行ファイルの MAPipProbe と [V245p native]）。問題の文を返す */
export function pipTraceProblems(target: string): string[] {
  const bad: string[] = [];
  const info = infoPlist(target);
  if (info && "UIBackgroundModes" in info) bad.push("Info.plist に UIBackgroundModes がある（配る版に入れない）");
  if (info && typeof info.NSMicrophoneUsageDescription === "string" && info.NSMicrophoneUsageDescription.includes(REC_MIC_MARK)) bad.push("Info.plist にマイクの試しの文がある（配る版に入れない）");
  const needles = [Buffer.from("MAPipProbe"), Buffer.from("[V245p native]"), Buffer.from(REC_MIC_MARK), Buffer.from(STORE_DEV_MARK)];
  const entries = contents(target);
  for (const e of entries) for (const n of needles) if (e.data.includes(n)) bad.push(`${e.name} に「${n.toString()}」の字がある（試しのネイティブが入っている）`);
  return bad;
}
let pipProbe = false;
let galleryDevDefine = false; // ★V245: buildIos が確かめ画面の印のときだけ立てる（引数にすると V225 [Q] の見る字 iosApplyExtra(gen, team) が変わる）
function iosApplyExtra(gen: string, team: string): string {
  const srcDir = path.join(root, "src-tauri", "ios-extra");
  const dstDir = path.join(gen, "Sources", "animemo");
  if (!existsSync(dstDir)) {
    console.error("gen/apple の Sources/animemo が無い（ひな形が変わった？ ios-extra を当てられない）");
    process.exit(1);
  }
  let copied = 0;
  // ★V245p: 試しのネイティブ。印のビルドだけ当てる・印なしなら前の試しの残りを消す（プロジェクトに入っていたら作り直す）
  const probeDst = path.join(dstDir, IOS_PIP_PROBE_FILE);
  let probeGone = false;
  if (pipProbe) {
    const src = readFileSync(path.join(srcDir, IOS_PIP_PROBE_FILE));
    if (!existsSync(probeDst) || !readFileSync(probeDst).equals(src)) {
      writeFileSync(probeDst, src);
      copied++;
    }
  } else if (existsSync(probeDst)) {
    rmSync(probeDst);
    probeGone = true;
  }
  for (const f of IOS_EXTRA_FILES) {
    let src = readFileSync(path.join(srcDir, f));
    if (f === "MAGallery.m" && galleryDevDefine) src = Buffer.concat([Buffer.from(GALLERY_DEV_DEFINE), src]);
    if (f === "MAStore.swift" && galleryDevDefine) src = Buffer.from(storeDevSource(src.toString("utf8"))); // ★V245z (A-269)
    const dst = path.join(dstDir, f);
    mkdirSync(path.dirname(dst), { recursive: true }); // ★V231: <言語>.lproj
    if (!existsSync(dst) || !readFileSync(dst).equals(src)) {
      writeFileSync(dst, src);
      copied++;
    }
  }
  const pbx = path.join(gen, "animemo.xcodeproj", "project.pbxproj");
  let regen = false;
  const pbxHasProbe = existsSync(pbx) && readFileSync(pbx, "utf8").includes(IOS_PIP_PROBE_FILE);
  if (!existsSync(pbx) || iosExtraNeedsRegen(readFileSync(pbx, "utf8")) || (pipProbe && !pbxHasProbe) || (!pipProbe && (probeGone || pbxHasProbe))) {
    regen = true;
    // XcodeGen は PATH から。無ければ、Mac の作業用ユーザーの置き場（ホームの下の tools/xcodegen/bin＝HANDOFF §2-1）を見る
    const local = path.join(os.homedir(), "tools", "xcodegen", "bin", "xcodegen");
    const onPath = spawnSync("xcodegen", ["--version"], { encoding: "utf8" }).status === 0;
    const r = spawnSync(onPath ? "xcodegen" : local, ["generate"], { cwd: gen, encoding: "utf8" });
    if (r.status !== 0) {
      const mask = (s: string) => s.split(team).join("<TEAM>").split(os.homedir()).join("~");
      console.error(mask(`${r.stdout ?? ""}${r.stderr ?? ""}`).split("\n").slice(-12).join("\n"));
      console.error("XcodeGen でプロジェクトを作り直せない（XcodeGen を PATH に・ios-extra を当てられない）");
      process.exit(1);
    }
  }
  if (iosExtraNeedsRegen(readFileSync(pbx, "utf8"))) {
    console.error("ios-extra のファイルが Xcode のプロジェクトに入っていない（当てられない＝止める）");
    process.exit(1);
  }
  if (readFileSync(pbx, "utf8").includes(IOS_PIP_PROBE_FILE) !== pipProbe) {
    console.error(`試しのネイティブ（${IOS_PIP_PROBE_FILE}）が Xcode のプロジェクトに${pipProbe ? "入っていない" : "残っている（配る版に入れない＝止める）"}`);
    process.exit(1);
  }
  return `写した ${copied}・プロジェクト ${regen ? "作り直した" : "そのまま"}`;
}

/** ★V245q (部C): 作業用の別の写しの gen/apple の識別子と名前を、試し用に替えて XcodeGen で作り直す（作者の作品の入った TestFlight のメモアニマと並べて入れる） */
function iosApplyTestId(gen: string, team: string, id: string = PIP_TEST_BUNDLE_ID, name: string = PIP_TEST_NAME): void {
  const yml = path.join(gen, "project.yml");
  let y = readFileSync(yml, "utf8");
  y = y.replace(/PRODUCT_BUNDLE_IDENTIFIER: .*/, `PRODUCT_BUNDLE_IDENTIFIER: ${id}`).replace(/PRODUCT_NAME: .*/, "PRODUCT_NAME: MAtest");
  writeFileSync(yml, y);
  const ip = path.join(gen, "animemo_iOS", "Info.plist");
  let x = readFileSync(ip, "utf8");
  if (x.includes("CFBundleDisplayName")) x = x.replace(/(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${name}$2`); // ★V244u: 前の試しの名前が残っていても替える
  else x = x.replace(/<key>CFBundleName<\/key>/, `<key>CFBundleDisplayName</key>\n\t<string>${name}</string>\n\t<key>CFBundleName</key>`);
  writeFileSync(ip, x);
  const local = path.join(os.homedir(), "tools", "xcodegen", "bin", "xcodegen");
  const onPath = spawnSync("xcodegen", ["--version"], { encoding: "utf8" }).status === 0;
  const r = spawnSync(onPath ? "xcodegen" : local, ["generate"], { cwd: gen, encoding: "utf8" });
  if (r.status !== 0) {
    console.error(`XcodeGen で試し用の識別子のプロジェクトを作れない: ${(r.stderr ?? "").split(team).join("<TEAM>").slice(-300)}`);
    process.exit(1);
  }
  console.log(`試し用の識別子 ${id}・名前「${name}」に替えた（作業用の別の写しの gen/apple）`);
}

async function buildIos(buildNumber: string, devcheck: boolean, sim: boolean): Promise<void> {
  galleryDevDefine = devcheck;
  pipProbe = devcheck;
  const opt = pipTestOptions(process.env, devcheck);
  const rec = recTestOptions(process.env, devcheck);
  // ★V244u: マイクの試しの印は確かめ画面の印のビルドだけ（印なしでは環境変数があっても断る）。小さな窓の試しの識別子とは同時に使わない
  if (rec.refused) {
    console.error("MA_REC_TEST_MIC は確かめ画面の印のビルド（--devcheck）だけ（配る版にマイクの試しを入れない）");
    process.exit(1);
  }
  if (rec.mic && (opt.testId || opt.noBg)) {
    console.error("MA_REC_TEST_MIC と MA_PIP_TEST_ID・MA_PIP_NO_BGMODES は同時に使わない（試しの識別子が 2 つになる）");
    process.exit(1);
  }
  // ★V245q (部B): 印なし（配る版）は、Info.ios.plist に UIBackgroundModes が残っていたら始める前に止める（前の印のビルドが途中で止まった残り）
  if (!devcheck) {
    const left = readFileSync(path.join(root, "src-tauri", "Info.ios.plist"), "utf8");
    if (pipLeftover(left)) {
      console.error("src-tauri/Info.ios.plist に UIBackgroundModes が残っている（前の確かめ用ビルドが途中で止まった残り）＝配る版に入るので始めない");
      console.error("  戻し方: git checkout -- src-tauri/Info.ios.plist");
      process.exit(1);
    }
    if (recLeftover(left)) {
      console.error("src-tauri/Info.ios.plist にマイクの試しの文が残っている（前の確かめ用ビルドが途中で止まった残り）＝配る版に入るので始めない");
      console.error("  戻し方: git checkout -- src-tauri/Info.ios.plist");
      process.exit(1);
    }
  }
  const testIdent = rec.mic ? { id: REC_TEST_BUNDLE_ID, name: REC_TEST_NAME } : opt.testId ? { id: PIP_TEST_BUNDLE_ID, name: PIP_TEST_NAME } : null;
  const team = teamId();
  const gen = path.join(root, "src-tauri", "gen", "apple");
  if (!existsSync(gen)) {
    console.error("src-tauri/gen/apple が無い（先に ios-init）");
    process.exit(1);
  }
  if (testIdent) {
    // 識別子を替えるのは作業用の別の写し（git worktree＝.git がファイル）だけ。本物の作業場の gen/apple を汚さない
    if (sim || !statSync(path.join(root, ".git")).isFile()) {
      console.error(`${rec.mic ? "MA_REC_TEST_MIC" : "MA_PIP_TEST_ID"} は実機向け（--sim なし）で、作業用の別の写し（git worktree）でだけ使える（本物の作業場の gen/apple を汚さない）`);
      process.exit(1);
    }
    iosApplyTestId(gen, team, testIdent.id, testIdent.name);
  }
  if (!sim) {
    const exportOptions = path.join(gen, "ExportOptions.plist");
    if (spawnSync("plutil", ["-replace", "uploadSymbols", "-bool", "NO", exportOptions]).status !== 0) {
      console.error("ExportOptions.plist に uploadSymbols=NO を入れられない");
      process.exit(1);
    }
  }
  const iconSrc = path.join(root, "src-tauri", "icons", "ios");
  const iconDst = path.join(gen, "Assets.xcassets", "AppIcon.appiconset");
  const icons = readdirSync(iconSrc).filter((n) => n.endsWith(".png"));
  for (const n of icons) copyFileSync(path.join(iconSrc, n), path.join(iconDst, n));
  console.log(`アイコン: src-tauri/icons/ios の ${icons.length} 枚を Assets.xcassets に入れた`);
  console.log(`ios-extra（ペンのダブルタップの受け口・出し入れのネイティブ・写真の許可の説明）: ${iosApplyExtra(gen, team)}`);
  const env: NodeJS.ProcessEnv = { ...process.env, APPLE_DEVELOPMENT_TEAM: team, CARGO_ENCODED_RUSTFLAGS: `--remap-path-prefix=${os.homedir()}=~` };
  delete env.RUSTFLAGS;
  env.TAURI_MA_BUILD_NUMBER = buildNumber; // ★V245w: 記録の起動の行に書くビルドの番号
  if (devcheck) env.MEMOANIMA_MOBILE_DEVCHECK = "1";
  else delete env.MEMOANIMA_MOBILE_DEVCHECK;
  const config = JSON.stringify(testIdent ? { identifier: testIdent.id, productName: testIdent.name, bundle: { iOS: { bundleVersion: buildNumber } } } : { bundle: { iOS: { bundleVersion: buildNumber } } });
  const a = ["tauri", "ios", "build", "--ci", "--config", config];
  if (sim) a.push("--target", "aarch64-sim");
  else a.push("--export-method", testIdent ? "debugging" : "app-store-connect"); // 試しの識別子は開発用の署名（端末に入れる）
  if (devcheck) a.push("--features", "mobile-devcheck");
  console.log(`== npx tauri ios build（${sim ? "シミュレーター" : "TestFlight 用"}・ビルド番号 ${buildNumber}・確かめ画面の印 ${devcheck ? "あり" : "なし"}・remap は CARGO_ENCODED_RUSTFLAGS）==`);
  const started = Date.now();
  // ★V245p: 印のビルドの間だけ Info.ios.plist に UIBackgroundModes を足す（終わったら・途中で止まっても必ず元の字に戻す）
  const infoPlistPath = path.join(root, "src-tauri", "Info.ios.plist");
  const infoOrig = readFileSync(infoPlistPath, "utf8");
  const restoreInfo = () => writeFileSync(infoPlistPath, infoOrig);
  // ★V244u: マイクの試しのときは UIBackgroundModes を足さず、マイクの文を足す（配る版と同じ形で試す）
  const infoAdd = (devcheck && !opt.noBg && !rec.mic ? IOS_PIP_BGMODES_XML : "") + (rec.mic ? IOS_REC_MIC_XML : "");
  if (infoAdd) {
    const at = infoOrig.lastIndexOf("</dict>");
    if (at < 0 || infoOrig.includes("UIBackgroundModes") || infoOrig.includes("NSMicrophoneUsageDescription")) {
      console.error("Info.ios.plist に試しの鍵を足せない（</dict> が無い・または元からある）");
      process.exit(1);
    }
    process.on("exit", restoreInfo);
    writeFileSync(infoPlistPath, infoOrig.slice(0, at) + infoAdd + infoOrig.slice(at));
  }
  const status = devcheck ? await runMaskedAsync("npx", a, env, team, restoreInfo) : runMasked("npx", a, env, team); // ★V245q: 印のビルドは信号でも戻せる形で走らせる
  if (infoAdd) restoreInfo();
  if (status !== 0) {
    console.error(`ビルドが失敗しました（終了コード ${status}）`);
    process.exit(1);
  }
  const out = sim ? newest(path.join(gen, "build"), /\.app$/, true) : newest(path.join(gen, "build"), /\.ipa$/, false);
  if (!out || statSync(sim ? path.join(out, "Info.plist") : out).mtimeMs < started) {
    console.error(out ? "できたものが古い（この回のビルドで作られていない）" : "できたものが見つからない");
    process.exit(1);
  }
  console.log(`できたもの: ${path.relative(root, out)}`);
  const version = JSON.parse(readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8")).version as string;
  const info = infoPlist(out);
  if (!info) {
    console.error("Info.plist が読めない");
    process.exit(3);
  }
  const bad = checkInfo(info, buildNumber, version, testIdent ? testIdent.id : IOS_EXPECT.bundleId);
  console.log(`  Bundle ID ${String(info.CFBundleIdentifier)}・版 ${String(info.CFBundleShortVersionString)}・ビルド番号 ${String(info.CFBundleVersion)}・最低の iOS ${String(info.MinimumOSVersion)}・UIDeviceFamily ${JSON.stringify(info.UIDeviceFamily)}`);
  if (bad.length) {
    for (const b of bad) console.error(`  ✗ ${b}`);
    process.exit(3);
  }
  // ★V245z (A-269): 印のビルドに試しの形の StoreKit の門が入っていなければ止める（本物のストアへ行けるビルドで試さない）
  if (devcheck && !contents(out).some((e) => e.data.includes(Buffer.from(STORE_DEV_MARK)))) {
    console.error("  ✗ 確かめ画面の印のビルドに StoreKit の試しの門（MAStore の testReady）が入っていない＝このビルドは起動しない");
    process.exit(3);
  }
  if (!devcheck) {
    const trace = pipTraceProblems(out);
    for (const t of trace) console.error(`  ✗ ${t}`);
    if (trace.length) process.exit(3);
    console.log("  試しの物（UIBackgroundModes・MAPipProbe・[V245p native]）: ○ 入っていない");
  }
  if (!scanTarget(out, devcheck)) process.exit(2);
  // ★画面のファイル（dist-mobile）は実行ファイルの中で縮めて入るので、組み立てる前の形で同じ走査をする（ホームのパス・確かめ画面の目印＝
  //  第三者レビュー M3。印なしのビルドに画面の側の確かめ画面が入っていないことも見る）
  console.log("画面のファイル（dist-mobile・実行ファイルの中で縮めて入る）:");
  if (!scanTarget(path.join(root, "dist-mobile"), devcheck, DEVCHECK_JS_MARKERS, [PUBLIC_HANDLE(os.userInfo().username)])) process.exit(2);
}

function iosInit(): void {
  const team = teamId();
  const env: NodeJS.ProcessEnv = { ...process.env, APPLE_DEVELOPMENT_TEAM: team };
  console.log("== npx tauri ios init --ci（XcodeGen を PATH に置いてから）==");
  process.exit(runMasked("npx", ["tauri", "ios", "init", "--ci"], env, team));
}

// ---------------- Android（V212・M-1c） ----------------

/** 期待する値（tauri.conf.json・tauri.android.conf.json と同じ。ずれたら止まる）。版は tauri.conf.json から・versionCode は引数から */
export const ANDROID_EXPECT = {
  packageName: "com.arcana.memoanima",
  minSdk: 29,
  /** 対象の API の下限（ひな形〔CLI 2.12.4〕は 37。36 以上ならよい＝要件 §6-1） */
  targetSdkAtLeast: 36,
  /** 1 つの作業（決-7）: android:launchMode の値（standard=0・singleTop=1・singleTask=2・singleInstance=3） */
  launchMode: 2,
  /** V224 (A-3): MainActivity の android:configChanges に入っていなければならない印（ひな形の 8 つ）。値は Android の ActivityInfo の CONFIG_* の数
   *  （aapt2 の xmltree は 16 進の数で出す）。★density・fontScale は入れない（入っていたら赤）＝android-extra.json の注 */
  configChanges: { orientation: 0x80, keyboardHidden: 0x20, keyboard: 0x10, screenSize: 0x400, locale: 0x4, smallestScreenSize: 0x800, screenLayout: 0x100, uiMode: 0x200 } as Record<string, number>,
  configChangesAbsent: { density: 0x1000, fontScale: 0x40000000 } as Record<string, number>,
};

/** V224 (A-3): gen/android に当てるもの（src-tauri/android-extra/android-extra.json） */
export function androidExtra(): { mainActivityConfigChangesAdd: string[] } {
  return JSON.parse(readFileSync(path.join(root, "src-tauri", "android-extra", "android-extra.json"), "utf8"));
}

/** ★V224 (A-3): AndroidManifest.xml の MainActivity の android:configChanges に、足りない値を足した字を返す（今ある値は残す・並びも保つ）。
 *  純関数（検査が見本で叩く）。MainActivity の activity が 1 つでない・configChanges が無いときは null（当てない＝断る） */
export function patchConfigChanges(manifest: string, add: string[]): string | null {
  const acts = [...manifest.matchAll(/<activity\b[^>]*>/g)].filter((m) => /android:name="\.MainActivity"/.test(m[0]));
  if (acts.length !== 1) return null;
  const tag = acts[0][0];
  const cc = /android:configChanges="([^"]*)"/.exec(tag);
  if (!cc) return null;
  const have = cc[1].split("|").filter(Boolean);
  const next = [...have, ...add.filter((x) => !have.includes(x))];
  if (next.length === have.length) return manifest;
  const tag2 = tag.replace(cc[0], `android:configChanges="${next.join("|")}"`);
  const at = acts[0].index ?? 0;
  return manifest.slice(0, at) + tag2 + manifest.slice(at + tag.length);
}

/** ★V224 (A-4): ひな形（tauri android init・CLI 2.12.4）の MainActivity.kt の中身（空白と改行を詰めた形）。これのときだけ置き換える */
export const TEMPLATE_MAIN_ACTIVITY = "package com.arcana.memoanima import android.os.Bundle import androidx.activity.enableEdgeToEdge class MainActivity : TauriActivity() { override fun onCreate(savedInstanceState: Bundle?) { enableEdgeToEdge() super.onCreate(savedInstanceState) } }";

/** ★V242b (A-191): 前の回の android-extra の MainActivity.kt の中身（squash した形）の SHA-256。字そのものは 1 万字を超えるので指紋で持つ
 *  （同じ中身かどうかは字と同じ強さで分かる）。V226 の途中の 2 つ・V229 E・V229 F〜V237〜B7（76238a2）・V242。
 *  ★MainActivity.kt を変えた回は、変える前の字の指紋をここに足す（v242b_smoke [B] が git の履歴の字を全部ここと突き合わせる） */
export const PREVIOUS_MAIN_ACTIVITY_SHA256: readonly string[] = [
  "424c718166ef9e1ef2076c3478d602778321f68e63438df320df573115414107", // V226（ad3651e4）
  "20dcd9506ed0904d2011d5460bee964c93e896a9acf6f28f8ea27984f362fd34", // V226（1705939b）
  "f141981ef096dbdd3ff068da6de5916efe5b0481facc10aef6cb2a111f3dc3a0", // V229 E（090487f0）
  "cd380c8edf66115511d798cf786ba873ce68318fb4d89acd1134ded3ec0ea852", // V229 F・V237・B7（d8985e12・88839ebe・76238a2）
  "e7cca71adc79e3c77de88182e12078431d670d32981f5a0627f271ad955caabe", // V242（537f0583）
  "d10c5ba75d8027bc8af43e2521173c2e23bc937593554b8a743b1490067d199d", // V246 の途中（2464ed18・onDestroy を足す前）
  "f65f5063d2cd01b5c25009e4c823261df4ad35be757439ec011d5c26ec8d968d", // V246・V246b（9428a2f7〜0c33e0e5・ギャラリーのファイルを選ぶ欄を足す前）
  "7346e8742daf05f2121439267a0b8ad4fc26dd2e41e84a8b27cb35537fd2c732", // V246c の途中（78631321・選んだ URI の絞りを足す前）
  "3958ad5adb62d84c742bdc8b127d4d304404f4bd31876a337311f31cd449e566", // V246f の途中（af8bee64・openExternal に @Keep を足す前）
  "89f404450b84173146f81b440e613568da4b0d7cc9bda5870947b93747c2de2c", // V246e まで（規約・プライバシーポリシー・外部送信を開く openExternal を足す前）
  "f56ca8f31ab3a7ebefc57f9cd8c5bf00ae1eb94ac82e77b26fd2ee26b42b7b8e", // V246d まで（c9c9be89・V246e の注釈の言い換えと選ぶ欄の守りを足す前）
  "ba541c08a4df5d33f79a4a52616f28fdef5b26405dcfb44df4f2bf74ea716d16", // V246f・V249a まで（e544aeb7〜9491f413・ギャラリーを開くまで WebView の通信を止めるのを足す前）
  "03b8c3f057c5071bb8cc259216740e7b094c8ee11c0fc7a2b2b831c175e97687", // V246g（d32b841d・通信を開ける待ちに上限を足す前）
  "99c04ebcd06575f070a377a634a9078c0ef1620681d77a1c7a8fd294b4a0875f", // V246g（86a3a949・開いたあとも下調べを止める前）
];

/** squash した字の SHA-256 */
export function squashedSha256(s: string): string {
  return createHash("sha256").update(squash(s), "utf8").digest("hex");
}

/** ★V226 (T-1): 前の回（V224）の android-extra の MainActivity.kt の中身（空白と改行を詰めた形）。今ある gen/android がこれなら置き換えてよい */
export const PREVIOUS_MAIN_ACTIVITIES: readonly string[] = [
  "package com.arcana.memoanima import android.os.Bundle import androidx.activity.OnBackPressedCallback import androidx.activity.enableEdgeToEdge class MainActivity : TauriActivity() { override fun onCreate(savedInstanceState: Bundle?) { enableEdgeToEdge() onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) { override fun handleOnBackPressed() { moveTaskToBack(true) } }) super.onCreate(savedInstanceState) } }",
  // ★V229: V226 の中身（帯と端まで描く・最後の受け手）
  "package com.arcana.memoanima import android.graphics.Color import android.os.Bundle import android.util.DisplayMetrics import android.view.View import android.webkit.WebView import androidx.activity.OnBackPressedCallback import androidx.activity.enableEdgeToEdge import androidx.core.graphics.Insets import androidx.core.view.ViewCompat import androidx.core.view.WindowCompat import androidx.core.view.WindowInsetsCompat import androidx.core.view.WindowInsetsControllerCompat class MainActivity : TauriActivity() { companion object { /** タブレットとして扱う、端末の一番短い辺（dp） */ const val TABLET_MIN_DP = 600 } override fun onCreate(savedInstanceState: Bundle?) { enableEdgeToEdge() onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) { override fun handleOnBackPressed() { backFromFallback() } }) super.onCreate(savedInstanceState) window.decorView.setBackgroundColor(Color.BLACK) val content = findViewById<View>(android.R.id.content) ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets -> val bars = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime() val i = insets.getInsets(bars) v.setPadding(i.left, i.top, i.right, i.bottom) WindowInsetsCompat.Builder(insets).setInsets(bars, Insets.NONE).build() } applyBars() } private var web: WebView? = null override fun onWebViewCreate(webView: WebView) { web = webView } /** 最後の受け手。Activity が作り直されたあと（密度・文字の大きさ・ナビゲーションの形を変えたあと）は、Tauri の受け口（AppPlugin）が * 新しい Activity に付かないので、戻るボタンはいつもここに来る。画面が受け手を置いていれば渡し（開いているものを先に閉じる順は画面の側）、 * 置いていなければ（古い WebView の画面・起動の途中）今までどおり Activity を閉じずに裏へ回す */ private fun backFromFallback() { val w = web if (w == null) { moveTaskToBack(true) return } w.evaluateJavascript(\"(function(){try{if(typeof window.__mbAndroidBack==='function'){window.__mbAndroidBack();return 1}}catch(e){}return 0})()\") { r -> if (r != \"1\") moveTaskToBack(true) } } /** 端末の一番短い辺（dp）。窓ではなく画面そのものの大きさ */ private fun deviceSmallestDp(): Float { val m = DisplayMetrics() @Suppress(\"DEPRECATION\") windowManager.defaultDisplay.getRealMetrics(m) return minOf(m.widthPixels, m.heightPixels) / m.density } /** タブレットなら時計と電池の帯を隠す。ナビゲーションの帯には触らない（statusBars だけ） */ private fun applyBars() { val c = WindowCompat.getInsetsController(window, window.decorView) c.isAppearanceLightStatusBars = false c.isAppearanceLightNavigationBars = false if (deviceSmallestDp() >= TABLET_MIN_DP) { c.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE c.hide(WindowInsetsCompat.Type.statusBars()) } else { c.show(WindowInsetsCompat.Type.statusBars()) } } override fun onWindowFocusChanged(hasFocus: Boolean) { super.onWindowFocusChanged(hasFocus) if (hasFocus) applyBars() } override fun onResume() { super.onResume() applyBars() } }",
];

/** 空白と改行を詰める（比べる用） */
export function squash(s: string): string {
  return s.replace(/\/\/.*$/gm, "").replace(/\s+/g, " ").trim();
}

/** ★V224 (A-4): MainActivity.kt を android-extra のものにする。ひな形のまま（か、前の回に当てた中身）→ 置き換える・もう同じ → 何もしない・ほか → null（当てない＝止める） */
export function patchMainActivity(current: string, ours: string): string | null {
  if (current === ours) return current;
  if (squash(current) === squash(ours)) return ours; // ★V237: 説明（コメント）だけ違う＝同じ中身 → 今の字へ（説明を直しただけで組み立てが止まらない）
  if (squash(current) === TEMPLATE_MAIN_ACTIVITY) return ours;
  if (PREVIOUS_MAIN_ACTIVITIES.includes(squash(current))) return ours; // ★V226: 前の回に当てた中身 → 今の中身へ
  if (PREVIOUS_MAIN_ACTIVITY_SHA256.includes(squashedSha256(current))) return ours; // ★V242b (A-191): V226 の途中〜B7〜V242 の中身 → 今の中身へ
  return null;
}

/** ★V229 (M-4・REQ_mobile_m4_io.md §4-5): 書き出しの一時の場所だけを指す FileProvider の置き場の表（res/xml/memoanima_io_paths.xml） */
export const IO_PATHS_XML = `<?xml version="1.0" encoding="utf-8"?>
<!-- V229 (M-4): 書き出しの一時の場所（cacheDir/memoanima-io/out）だけ。scripts/mobile_build.ts が当てる -->
<paths>
  <cache-path name="io_out" path="memoanima-io/out/" />
</paths>
`;
/** ★V229: 受け取る種類（D-M4-2・T-6 で決める。.memoanima は application/octet-stream で来る見込み） */
export const IO_RECEIVE_MIMES = ["application/octet-stream", "application/zip", "application/x-zip-compressed", "application/gzip", "application/x-gzip"];
/** ★V229: マニフェストに足す印（2 回当てない） */
export const IO_MANIFEST_MARK = "<!-- V229 io -->";

/** ★V229 (M-4): AndroidManifest.xml に、受け取りの intent-filter（VIEW・SEND・SEND_MULTIPLE）と、書き出しの一時の場所だけを指す
 *  FileProvider（公開しない）を足した字を返す。純関数（検査が見本で叩く）。もう足してあれば同じ字・MainActivity が 1 つでなければ null */
export function patchIoManifest(manifest: string): string | null {
  if (manifest.includes(IO_MANIFEST_MARK)) return manifest;
  const acts = [...manifest.matchAll(/<activity\b[^>]*android:name="\.MainActivity"[^>]*>/g)];
  if (acts.length !== 1) return null;
  const close = manifest.indexOf("</activity>", acts[0].index ?? 0);
  const appClose = manifest.lastIndexOf("</application>");
  if (close < 0 || appClose < 0 || appClose < close) return null;
  const types = IO_RECEIVE_MIMES.map((m) => `                <data android:mimeType="${m}" />`).join("\n");
  const filters = [
    `            ${IO_MANIFEST_MARK}`,
    ...["android.intent.action.VIEW", "android.intent.action.SEND", "android.intent.action.SEND_MULTIPLE"].map(
      (a) => `            <intent-filter>\n                <action android:name="${a}" />\n                <category android:name="android.intent.category.DEFAULT" />\n${a.endsWith("VIEW") ? '                <category android:name="android.intent.category.BROWSABLE" />\n                <data android:scheme="content" />\n' : ""}${types}\n            </intent-filter>`
    ),
  ].join("\n");
  const provider = [
    `        ${IO_MANIFEST_MARK}`,
    `        <provider`,
    `          android:name=".MemoAnimaIoProvider"`,
    `          android:authorities="\${applicationId}.memoanimaio"`,
    `          android:exported="false"`,
    `          android:grantUriPermissions="true">`,
    `          <meta-data`,
    `            android:name="android.support.FILE_PROVIDER_PATHS"`,
    `            android:resource="@xml/memoanima_io_paths" />`,
    `        </provider>`,
  ].join("\n");
  const withProvider = manifest.slice(0, appClose) + provider + "\n    " + manifest.slice(appClose);
  return withProvider.slice(0, close) + filters + "\n        " + withProvider.slice(close);
}

// ---------------- ★V246c (D-M1-9): クラウドのバックアップに入れない ----------------
/** 端末から端末への引っ越し・Google のクラウドのバックアップの両方で、アプリの置き場を全部外す規則（Android 12〜の dataExtractionRules）。
 *  作品・設定・オートセーブ・WebView の Cookie（ギャラリーのログイン）が Google のクラウドへ行かない。API 30 以下は android:allowBackup="false" が両方を外す */
export const BACKUP_RULES_NAME = "ma_backup_rules";
const BACKUP_DOMAINS = ["root", "file", "database", "sharedpref", "external", "device_root", "device_file", "device_database", "device_sharedpref"] as const;
export const BACKUP_RULES_XML = `<?xml version="1.0" encoding="utf-8"?>
<!-- V246c (D-M1-9): クラウドのバックアップにも、端末から端末への引っ越しにも、アプリの置き場を入れない。scripts/mobile_build.ts が当てる -->
<data-extraction-rules>
    <cloud-backup>
${BACKUP_DOMAINS.map((d) => `        <exclude domain="${d}" />`).join("\n")}
    </cloud-backup>
    <device-transfer>
${BACKUP_DOMAINS.map((d) => `        <exclude domain="${d}" />`).join("\n")}
    </device-transfer>
</data-extraction-rules>
`;
/** AndroidManifest.xml の <application> に android:allowBackup="false" と android:dataExtractionRules を当てた字を返す（純関数・2 回当てても同じ字・前にあった allowBackup・dataExtractionRules・fullBackupContent は外してから）。
 *  <application> が 1 つでなければ null */
export function patchBackupManifest(manifest: string): string | null {
  const tags = [...manifest.matchAll(/<application\b[^>]*>/g)];
  if (tags.length !== 1) return null;
  const old = tags[0][0];
  const cleaned = old.replace(/\s+android:(?:allowBackup|dataExtractionRules|fullBackupContent)="[^"]*"/g, "");
  const next = cleaned.replace(/<application\b/, `<application\n        android:allowBackup="false"\n        android:dataExtractionRules="@xml/${BACKUP_RULES_NAME}"`);
  return manifest.replace(old, next);
}

/** ★V246f (部F の 5): WebView の診断のデータ（利用者が OS の設定で許していると Google へ送られる）を止める Manifest の印 */
export const METRICS_OPT_OUT_NAME = "android.webkit.WebView.MetricsOptOut";
/** AndroidManifest.xml の <application> の中に `<meta-data android:name="android.webkit.WebView.MetricsOptOut" android:value="true"/>` を 1 つだけ置いた字を返す（純関数・2 回当てても同じ・<application> が 1 つでなければ null） */
export function patchMetricsOptOut(manifest: string): string | null {
  if ([...manifest.matchAll(/<application\b[^>]*>/g)].length !== 1 || !/<\/application>/.test(manifest)) return null;
  const cleaned = manifest.replace(/\n?[ \t]*<meta-data\b[^>]*android:name="android\.webkit\.WebView\.MetricsOptOut"[^>]*\/>/g, "");
  return cleaned.replace(/<\/application>/, `    <meta-data android:name="${METRICS_OPT_OUT_NAME}" android:value="true" />\n    </application>`);
}

// ---------------- ★V246 (M-5): アプリの中のギャラリー（Android）----------------
/** MAGallery.kt（android-extra）の行き先の行と印の行（確かめ画面の印のビルドだけ書き換える。配る版はこの字のまま） */
export const GALLERY_KT_ORIGIN_LINE = 'private const val ORIGIN = "https://gallery.memoanima.com"';
export const GALLERY_KT_MARK_LINE = 'private const val DEV_MARK = ""';
/** ★V246h: 「下調べを止める機能が無い」ふりの切り替えの行（確かめ画面の印のビルドだけ書き換える。配る版は空のまま） */
export const GALLERY_KT_NOPROXY_LINE = 'private const val DEV_NO_PROXY = ""';
export const GALLERY_DEV_NOPROXY = "ma-no-proxy";
/** 本物のギャラリーの origin（約束 src/gallery/contract.json の origin と同じ。v246_smoke が見る）。確かめ画面の印のビルドはここへ向けない */
export const GALLERY_REAL_ORIGIN = "https://gallery.memoanima.com";
/** 確かめ画面の印のビルドだけが持つ印（配る版の dex・項目の名前・Manifest に入ってはいけない） */
export const GALLERY_DEV_MARK = "ma-gallery-dev";
export const GALLERY_DEV_NSC_NAME = "ma_gallery_dev_nsc";
export const GALLERY_DEV_ROOT_NAME = "ma_gallery_dev_root";
/** Manifest と Gradle に足す印（2 回当てない・外すときの目印） */
export const GALLERY_MANIFEST_OPEN = "<!-- V246 gallery -->";
export const GALLERY_MANIFEST_CLOSE = "<!-- /V246 gallery -->";
export const GALLERY_BROWSER_DEP = 'implementation("androidx.browser:browser:1.8.0")';
/** 確かめ画面の印のビルドが向けられる偽のギャラリーの origin の決め方（環境変数 MA_GALLERY_ORIGIN・無ければつながらない行き先）。https の origin だけ */
export function galleryDevOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const o = (env.MA_GALLERY_ORIGIN ?? "").trim();
  if (!o) return "https://localhost:1";
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(o)) {
    console.error("MA_GALLERY_ORIGIN は https://ホスト名[:ポート] の形だけ");
    process.exit(1);
  }
  // ★V246b: 確かめ画面の印のビルドを本物のギャラリー（約束の origin）へ向けられない（試しが本物へ頼みを出さないための止め）
  // （独立のレビュー FIX-2）文字列の一致だけだと、ポート番号つき（:443）・末尾の点つきで通り抜けるので、URL にして host で比べる
  const hostOf = (x: string): string => new URL(x).hostname.toLowerCase().replace(/\.+$/, "");
  if (hostOf(o) === hostOf(GALLERY_REAL_ORIGIN)) {
    console.error("MA_GALLERY_ORIGIN に本物のギャラリーの origin は使えない（確かめ画面の印のビルドは偽のギャラリーだけへ向ける）");
    process.exit(1);
  }
  return o;
}
/** ★V246d: ギャラリーの入口を閉じた版の印（Google Play のクローズドテストに最初に上げる描くだけの版）。環境変数 MA_NO_GALLERY=1 のときだけ。
 *  印があると MAGallery.kt の中身・ログインの戻りの intent-filter・Custom Tabs の依存を、できた物に入れない（何もしない MAGalleryStub.kt を MAGallery.kt として当てる）。
 *  確かめ画面の印のビルド（--devcheck）とは一緒にしない（偽のギャラリーへ向ける道がギャラリーの中身だから） */
export function noGalleryOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MA_NO_GALLERY === "1";
}
/** 印の値が 1 以外（空・0・true など）で付いていたら止める（読み違えて印なしで配る版を作らない） */
export function noGalleryEnvProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env.MA_NO_GALLERY;
  if (v === undefined || v === "1") return null;
  return `MA_NO_GALLERY は 1 だけ（「${v}」は受け付けない。付けない・1 のどちらか）`;
}
/** ギャラリーの Custom Tabs の依存の行を外した字（純関数） */
export function removeGalleryGradle(gradle: string): string {
  return gradle.replace(new RegExp(`\\n?[ \\t]*${GALLERY_BROWSER_DEP.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[ \\t]*`, "g"), "");
}
/** MAGallery.kt を gen/android へ当てる字にする（純関数）。dev が null＝配る版の字のまま・あれば行き先の行と印の行だけ書き換える。行が 1 つずつ無ければ null */
export function galleryKotlin(src: string, devOrigin: string | null): string | null {
  const count = (needle: string) => src.split(needle).length - 1;
  if (count(GALLERY_KT_ORIGIN_LINE) !== 1 || count(GALLERY_KT_MARK_LINE) !== 1 || count(GALLERY_KT_NOPROXY_LINE) !== 1) return null;
  if (devOrigin === null) return src;
  return src.replace(GALLERY_KT_ORIGIN_LINE, `private const val ORIGIN = "${devOrigin}"`).replace(GALLERY_KT_MARK_LINE, `private const val DEV_MARK = "${GALLERY_DEV_MARK}"`).replace(GALLERY_KT_NOPROXY_LINE, `private const val DEV_NO_PROXY = "${GALLERY_DEV_NOPROXY}"`);
}
/** AndroidManifest.xml に、ギャラリーのログインの戻り（com.arcana.memoanima:/auth）を受ける intent-filter を足した字を返す（純関数）。
 *  dev のときだけ <application> に networkSecurityConfig（偽のギャラリーの根の証明書を信じる設定）も足す。前に足したものは外してから足し直す。MainActivity が 1 つでなければ null */
export function patchGalleryManifest(manifest: string, dev: boolean, none = false): string | null {
  let m = manifest.replace(new RegExp(`\\n?[ \\t]*${GALLERY_MANIFEST_OPEN}[\\s\\S]*?${GALLERY_MANIFEST_CLOSE}[ \\t]*`, "g"), "");
  m = m.replace(new RegExp(`\\s+android:networkSecurityConfig="@xml/${GALLERY_DEV_NSC_NAME}"`, "g"), "");
  const acts = [...m.matchAll(/<activity\b[^>]*android:name="\.MainActivity"[^>]*>/g)];
  if (acts.length !== 1) return null;
  const close = m.indexOf("</activity>", acts[0].index ?? 0);
  if (close < 0) return null;
  if (none) return m; // ★V246d: ギャラリーの入口を閉じた版は、ログインの戻りの intent-filter も信頼の設定も足さない（前に足した物は上で外した）
  const filter = [
    `            ${GALLERY_MANIFEST_OPEN}`,
    "            <intent-filter>",
    '                <action android:name="android.intent.action.VIEW" />',
    '                <category android:name="android.intent.category.DEFAULT" />',
    '                <category android:name="android.intent.category.BROWSABLE" />',
    '                <data android:scheme="com.arcana.memoanima" />',
    "            </intent-filter>",
    `            ${GALLERY_MANIFEST_CLOSE}`,
  ].join("\n");
  m = m.slice(0, close) + filter + "\n        " + m.slice(close);
  if (dev) {
    if (!/<application\b/.test(m)) return null;
    m = m.replace(/<application\b/, `<application\n        android:networkSecurityConfig="@xml/${GALLERY_DEV_NSC_NAME}"`);
  }
  return m;
}
/** app/build.gradle.kts に Custom Tabs（androidx.browser）を足した字（純関数）。もう入っていれば同じ字・足す所（androidx.webkit の行）が無ければ null */
export function patchGalleryGradle(gradle: string): string | null {
  if (gradle.includes(GALLERY_BROWSER_DEP)) return gradle;
  const m = /^([ \t]*)implementation\("androidx\.webkit:webkit:[^"]+"\)[ \t]*$/m.exec(gradle);
  if (!m) return null;
  return gradle.replace(m[0], `${m[0]}\n${m[1]}${GALLERY_BROWSER_DEP}`);
}
export const GALLERY_DEV_NSC_XML = `<?xml version="1.0" encoding="utf-8"?>
<!-- V246: 確かめ画面の印のビルドだけ。偽のギャラリーの根の証明書を信じる（配る版には入らない） -->
<network-security-config>
  <base-config cleartextTrafficPermitted="false">
    <trust-anchors>
      <certificates src="system" />
      <certificates src="@raw/${GALLERY_DEV_ROOT_NAME}" />
    </trust-anchors>
  </base-config>
</network-security-config>
`;
/** できた APK・AAB の項目から、ギャラリーの足しの問題を拾う（純関数）。配る版: 偽の行き先の印・信じる根の証明書・その設定が無く、本物の origin が dex にある。印のビルド: 印が dex にある */
export function galleryApkProblems(entries: { name: string; data: Buffer }[], dev: boolean): string[] {
  const bad: string[] = [];
  const dex = entries.filter((e) => /(^|\/)classes\d*\.dex$/.test(e.name));
  const has = (needle: string) => dex.some((e) => e.data.includes(Buffer.from(needle, "utf8")));
  if (dex.length === 0) bad.push("classes.dex が無い（ギャラリーの足しを見られない）");
  if (!has("[V246 gallery]")) bad.push("MAGallery が入っていない（dex に [V246 gallery] が無い）");
  if (!has("https://gallery.memoanima.com") && !dev) bad.push("本物のギャラリーの origin が dex に無い");
  const names = entries.map((e) => e.name).join("\n");
  const devNames = [GALLERY_DEV_ROOT_NAME, GALLERY_DEV_NSC_NAME].filter((n) => names.includes(n));
  // ★V246b: 配る版の APK は res の道の名前が縮むことがあるので、項目の名前だけでは見落とす。resources.arsc と AndroidManifest.xml の中身
  //  （文字列の表は UTF-8 と UTF-16LE のどちらもある）にも、偽の設定の名前と networkSecurityConfig の属性があってはならない
  const inner = entries.filter((e) => e.name === "resources.arsc" || e.name === "AndroidManifest.xml" || /(^|\/)base\/(resources\.pb|manifest\/AndroidManifest\.xml)$/.test(e.name));
  const hasInner = (needle: string) => inner.some((e) => e.data.includes(Buffer.from(needle, "utf8")) || e.data.includes(Buffer.from(needle, "utf16le")));
  const innerHits = [GALLERY_DEV_ROOT_NAME, GALLERY_DEV_NSC_NAME, "networkSecurityConfig"].filter((n) => hasInner(n));
  if (dev) {
    if (!has(GALLERY_DEV_MARK)) bad.push("確かめ画面の印のビルドなのに、偽のギャラリーの印が dex に無い");
  } else {
    if (has(GALLERY_DEV_MARK)) bad.push(`配る版の dex に確かめ画面の印（${GALLERY_DEV_MARK}）がある（偽のギャラリーへ向ける道が入っている）`);
    if (has(GALLERY_DEV_NOPROXY)) bad.push(`配る版の dex に「止める機能が無い」ふりの切り替え（${GALLERY_DEV_NOPROXY}）がある`);
    if (devNames.length) bad.push(`配る版に偽のギャラリーの根の証明書・信頼の設定がある（${devNames.join("・")}）`);
    if (innerHits.length) bad.push(`配る版の resources.arsc・AndroidManifest.xml の中に偽のギャラリーの設定の名前がある（${innerHits.join("・")}）`);
    if (has("localhost:")) bad.push("配る版の dex に localhost: がある（偽の行き先）");
  }
  return bad;
}

/** ★V246d: ギャラリーの入口を閉じた版（MA_NO_GALLERY=1）の APK・AAB の項目から問題を拾う（純関数）。
 *  dex に本物の MAGallery（記録の印 `[V246 gallery]`・内側のクラス `MAGallery$`・Custom Tabs `androidx/browser/customtabs/CustomTabsIntent`・偽の行き先の印）が無く、
 *  何もしない部品（`Lcom/arcana/memoanima/MAGallery;`）はある。偽の設定の名前・根の証明書の項目も無い。
 *  ★設定のプライバシーポリシーの URL（gallery.memoanima.com）は画面のファイル（dist-mobile）にあって dex には無い。URL の字だけでは赤にしない（dex の origin の字は本物の MAGallery の印として見る） */
/** ★V246f (部D): 入口を閉じた版にも入ってよい、OS のブラウザで開く 3 つの URL（規約・プライバシーポリシー・外部送信。通信ではなくブラウザを開くだけ） */
export const EXTERNAL_PAGE_URLS = ["https://gallery.memoanima.com/terms", "https://gallery.memoanima.com/privacy", "https://gallery.memoanima.com/gaibusoushin"];
export function noGalleryApkProblems(entries: { name: string; data: Buffer }[]): string[] {
  const bad: string[] = [];
  const dex = entries.filter((e) => /(^|\/)classes\d*\.dex$/.test(e.name));
  // この 3 つの URL だけは数えない（ほかの「https://gallery.memoanima.com」は今までどおり問題）
  //（dex の文字列は NUL で終わる＝URL の続き（terms/../dl/… など）を許さないよう、NUL つきの完全一致だけを外す）
  const stripAllowed = (b: Buffer): string => EXTERNAL_PAGE_URLS.reduce((s, u) => s.split(u + "\0").join(""), b.toString("latin1"));
  const has = (needle: string) => dex.some((e) => (needle === GALLERY_REAL_ORIGIN ? stripAllowed(e.data).includes(needle) : e.data.includes(Buffer.from(needle, "utf8"))));
  if (dex.length === 0) bad.push("classes.dex が無い（入口を閉じた版を見られない）");
  for (const n of ["[V246 gallery]", "MAGallery$", "androidx/browser/customtabs/CustomTabsIntent", "https://gallery.memoanima.com", GALLERY_DEV_MARK, GALLERY_DEV_NOPROXY]) {
    if (has(n)) bad.push(`入口を閉じた版の dex にギャラリーの部品の字がある（${n}）`);
  }
  if (dex.length > 0 && !has("Lcom/arcana/memoanima/MAGallery;")) bad.push("何もしない MAGallery の部品が dex に無い（MainActivity が呼ぶ名前が足りない）");
  const names = entries.map((e) => e.name).join("\n");
  const devNames = [GALLERY_DEV_ROOT_NAME, GALLERY_DEV_NSC_NAME].filter((n) => names.includes(n));
  if (devNames.length) bad.push(`偽のギャラリーの根の証明書・信頼の設定がある（${devNames.join("・")}）`);
  // ★V246d（独立のレビュー F3）: 印なしの走査（galleryApkProblems）と同じ見張りも足す＝res の道の名前が縮んでも、resources.arsc・AndroidManifest.xml の中身（UTF-8・UTF-16LE）に偽の設定の名前・networkSecurityConfig が無いこと・dex に偽の行き先（localhost:）が無いこと
  const inner = entries.filter((e) => e.name === "resources.arsc" || e.name === "AndroidManifest.xml" || /(^|\/)base\/(resources\.pb|manifest\/AndroidManifest\.xml)$/.test(e.name));
  const hasInner = (needle: string) => inner.some((e) => e.data.includes(Buffer.from(needle, "utf8")) || e.data.includes(Buffer.from(needle, "utf16le")));
  const innerHits = [GALLERY_DEV_ROOT_NAME, GALLERY_DEV_NSC_NAME, "networkSecurityConfig"].filter((n) => hasInner(n));
  if (innerHits.length) bad.push(`入口を閉じた版の resources.arsc・AndroidManifest.xml の中に偽のギャラリーの設定の名前がある（${innerHits.join("・")}）`);
  if (has("localhost:")) bad.push("入口を閉じた版の dex に localhost: がある（偽の行き先）");
  return bad;
}
/** ★V246f（独立のレビュー）: Rust（JNI）からだけ呼ぶ MainActivity の口。Kotlin の側に呼ぶ所が無いので、@Keep が無いと release（R8）で消え、
 *  呼んだ所でアプリごと落ちる（V229 の ioShare・V246f の openExternal） */
export const JNI_CALLED_METHODS = ["ioShare", "ioSave", "ioPick", "openExternal"];
/** できた APK・AAB の dex に、JNI から呼ぶ口の名前と、OS のブラウザで開く 3 つの URL が残っているか（純関数）。dex の文字列は「長さ・字・NUL」で、丸ごと一致だけを数える */
export function jniDexProblems(entries: { name: string; data: Buffer }[]): string[] {
  const dex = entries.filter((e) => /(^|\/)classes\d*\.dex$/.test(e.name));
  if (dex.length === 0) return ["classes.dex が無い（JNI から呼ぶ口を見られない）"];
  const has = (s: string) => dex.some((e) => e.data.includes(Buffer.concat([Buffer.from([s.length]), Buffer.from(s, "utf8"), Buffer.from([0])])));
  return [
    ...JNI_CALLED_METHODS.filter((n) => !has(n)).map((n) => `JNI から呼ぶ口 ${n} が dex に無い（R8 で消えた＝@Keep が要る）`),
    ...EXTERNAL_PAGE_URLS.filter((u) => !has(u)).map((u) => `OS のブラウザで開く URL が dex に無い（${u}）`),
  ];
}
/** ★V246d: aapt2 の xmltree に、ログインの戻りの intent-filter（`android:scheme` が com.arcana.memoanima）があるか（純関数）。入口を閉じた版には無いこと */
export function xmlHasAuthScheme(xmltree: string): boolean {
  return /android:scheme\([^)]*\)="com\.arcana\.memoanima"/.test(xmltree);
}

// ---------------- ★V249a: アプリ内課金（Google Play Billing）----------------
/** ★V249a: 課金ありの版の印。環境変数 MA_IAP=1 のときだけ（既定は課金なし＝今まで出していた物と同じ・Play Billing の部品も許しも入らない） */
export function iapOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MA_IAP === "1";
}
/** 値が 1 以外・入口を閉じた版（MA_NO_GALLERY）と一緒は止める（課金はギャラリーの中の橋） */
export function iapEnvProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env.MA_IAP;
  if (v === undefined) return null;
  if (v !== "1") return `MA_IAP は 1 だけ（「${v}」は受け付けない。付けない・1 のどちらか）`;
  if (env.MA_NO_GALLERY !== undefined) return "MA_IAP と MA_NO_GALLERY は一緒にしない（課金はギャラリーの中の橋。入口を閉じた版には入れない）";
  return null;
}
/** 課金の形: none＝課金なし・play＝本物の Play Billing・fake＝偽の店（確かめ画面の印のビルド。本物の部品は 1 つも入らない） */
export type IapForm = "none" | "play" | "fake";
export function iapForm(iap: boolean, devcheck: boolean): IapForm {
  return !iap ? "none" : devcheck ? "fake" : "play";
}
/** android-extra の課金の字（gen/android は作り直さない限り残るので、要らない物は必ず消す） */
export const IAP_KT_FILES = ["MAIap.kt", "MAIapCore.kt", "MAIapNone.kt", "MAStorePlay.kt", "MAStoreFake.kt"];
export function iapKtWanted(noGallery: boolean, form: IapForm): string[] {
  if (noGallery) return []; // 何もしない MAGallery（MAGalleryStub.kt）は課金の口を呼ばない
  if (form === "none") return ["MAIapNone.kt"];
  return ["MAIapCore.kt", "MAIap.kt", form === "play" ? "MAStorePlay.kt" : "MAStoreFake.kt"];
}
/** ★V249a: Play Billing Library の版（2026-12-25 に公式の文書で確かめた最新の安定版。新しいアプリと更新は 8 以上が要る） */
export const IAP_BILLING_VERSION = "9.2.1";
export const IAP_BILLING_DEP = `implementation("com.android.billingclient:billing:${IAP_BILLING_VERSION}")`;
/** Play Billing の依存の行を足す・外す（純関数）。on なのに webkit の行が無ければ null */
export function patchIapGradle(gradle: string, on: boolean): string | null {
  const stripped = gradle.replace(/\n?[ \t]*implementation\("com\.android\.billingclient:billing[^"]*"\)[ \t]*/g, "");
  if (!on) return stripped;
  const m = /([ \t]*)implementation\("androidx\.webkit:webkit:[^"]*"\)/.exec(stripped);
  if (!m) return null;
  return stripped.replace(m[0], `${m[0]}\n${m[1]}${IAP_BILLING_DEP}`);
}
export const IAP_PERMISSION = "com.android.vending.BILLING";
export const IAP_PROXY_ACTIVITY = "com.android.billingclient.api.ProxyBillingActivity";
/** dex の字（R8 でも残る）: 本物の部品がつなぐ先の名前・部品の置き場・こちらの課金の記録・偽の店の端末の姿のファイル名 */
export const IAP_DEX_PLAY = ["InAppBillingService", "com/android/billingclient"];
export const IAP_DEX_OURS = "[V249 iap]";
export const IAP_DEX_FAKE = "ma-fake-play";
/** できた APK・AAB の課金の足しの問題（純関数）。取り違え（課金なしのつもりで入っている・本物と偽物が入れ替わっている）を止める */
export function iapApkProblems(entries: { name: string; data: Buffer }[], xmltree: string, permissions: readonly string[], form: IapForm): string[] {
  const dex = entries.filter((e) => /(^|\/)classes\d*\.dex$/.test(e.name));
  if (dex.length === 0) return ["classes.dex が無い（課金の足しを見られない）"];
  const has = (needle: string) => dex.some((e) => e.data.includes(Buffer.from(needle, "utf8")));
  const real = [
    ...(permissions.includes(IAP_PERMISSION) ? [`許し ${IAP_PERMISSION}`] : []),
    ...(xmltree.includes(IAP_PROXY_ACTIVITY) ? ["Manifest の ProxyBillingActivity"] : []),
    ...IAP_DEX_PLAY.filter(has).map((n) => `dex の ${n}`),
  ];
  const bad: string[] = [];
  if (form === "none") {
    if (real.length) bad.push(`課金なしの版に Play Billing の部品がある（${real.join("・")}）`);
    if (has(IAP_DEX_OURS)) bad.push("課金なしの版の dex に課金の字（[V249 iap]）がある");
    if (has(IAP_DEX_FAKE)) bad.push("課金なしの版の dex に偽の店（ma-fake-play）がある");
  } else if (form === "play") {
    if (!permissions.includes(IAP_PERMISSION)) bad.push(`課金ありの版に許し ${IAP_PERMISSION} が無い`);
    if (!xmltree.includes(IAP_PROXY_ACTIVITY)) bad.push("課金ありの版の Manifest に ProxyBillingActivity が無い");
    if (!has(IAP_DEX_PLAY[0])) bad.push(`課金ありの版の dex に Play Billing の部品が無い（${IAP_DEX_PLAY[0]}）`);
    if (!has(IAP_DEX_OURS)) bad.push("課金ありの版の dex に課金の字（[V249 iap]）が無い");
    if (has(IAP_DEX_FAKE)) bad.push("配る版の dex に偽の店（ma-fake-play）がある");
  } else {
    if (real.length) bad.push(`確かめ画面の印のビルドに本物の Play Billing の部品がある（${real.join("・")}）`);
    if (!has(IAP_DEX_FAKE)) bad.push("確かめ画面の印のビルドなのに偽の店（ma-fake-play）が dex に無い");
    if (!has(IAP_DEX_OURS)) bad.push("確かめ画面の印のビルドの dex に課金の字（[V249 iap]）が無い");
  }
  return bad;
}

/** ★V224 (A-3): gen/android の MainActivity に android-extra の configChanges を当てる（当たっていれば何もしない）。当てられなければ止める */
export function androidApplyExtra(gen = path.join(root, "src-tauri", "gen", "android"), galleryDev: { origin: string; rootPem: string | null } | null = null): "applied" | "already" {
  const ktPath = path.join(gen, "app", "src", "main", "java", "com", "arcana", "memoanima", "MainActivity.kt");
  const kt = readFileSync(ktPath, "utf8");
  const ktNext = patchMainActivity(kt, readFileSync(path.join(root, "src-tauri", "android-extra", "MainActivity.kt"), "utf8"));
  if (ktNext === null) {
    console.error("gen/android の MainActivity.kt がひな形の形でない（android-extra の MainActivity.kt を当てられない）");
    process.exit(1);
  }
  if (ktNext !== kt) writeFileSync(ktPath, ktNext);
  const f = path.join(gen, "app", "src", "main", "AndroidManifest.xml");
  const before = readFileSync(f, "utf8");
  const after0 = patchConfigChanges(before, androidExtra().mainActivityConfigChangesAdd);
  // ★V229: 受け取りの intent-filter と、書き出しの一時の場所だけを指す FileProvider
  const after = after0 === null ? null : patchIoManifest(after0);
  const xml = path.join(gen, "app", "src", "main", "res", "xml", "memoanima_io_paths.xml");
  if (!existsSync(xml) || readFileSync(xml, "utf8") !== IO_PATHS_XML) {
    mkdirSync(path.dirname(xml), { recursive: true });
    writeFileSync(xml, IO_PATHS_XML);
  }
  if (after === null) {
    console.error("gen/android の AndroidManifest.xml に MainActivity の configChanges が見つからない（ひな形が変わった？ android-extra を当てられない）");
    process.exit(1);
  }
  // ★V246 (M-5): アプリの中のギャラリー（MAGallery.kt・ログインの戻りの intent-filter・Custom Tabs の依存）。確かめ画面の印のビルドだけ、
  //  偽のギャラリーの origin・根の証明書・信頼の設定を足す。配る版は前に足した偽の物を必ず外す（gen/android は作り直さない限り残るため）
  const noGallery = noGalleryOn();
  const galleryAfter = patchGalleryManifest(after, galleryDev !== null && !noGallery, noGallery);
  if (galleryAfter === null) {
    console.error("gen/android の AndroidManifest.xml に MainActivity が 1 つだけ見つからない（ギャラリーのログインの戻りを足せない）");
    process.exit(1);
  }
  // ★V246c (D-M1-9): クラウドのバックアップに入れない（allowBackup="false"＋dataExtractionRules）。確かめ画面の印のビルドも配る版も同じ
  const backupAfter0 = patchBackupManifest(galleryAfter);
  // ★V246f (部F の 5): WebView の診断のデータを止める（利用者が OS の設定で許していても Google へ送らない）
  const backupAfter = backupAfter0 === null ? null : patchMetricsOptOut(backupAfter0);
  if (backupAfter === null) {
    console.error("gen/android の AndroidManifest.xml に <application> が 1 つだけ見つからない（クラウドのバックアップを外せない）");
    process.exit(1);
  }
  let changed = false;
  const backupXml = path.join(gen, "app", "src", "main", "res", "xml", `${BACKUP_RULES_NAME}.xml`);
  if (!existsSync(backupXml) || readFileSync(backupXml, "utf8") !== BACKUP_RULES_XML) {
    mkdirSync(path.dirname(backupXml), { recursive: true });
    writeFileSync(backupXml, BACKUP_RULES_XML);
    changed = true;
  }
  const galleryKtSrc = noGallery
    ? readFileSync(path.join(root, "src-tauri", "android-extra", "MAGalleryStub.kt"), "utf8") // ★V246d: 入口を閉じた版は何もしない部品
    : galleryKotlin(readFileSync(path.join(root, "src-tauri", "android-extra", "MAGallery.kt"), "utf8"), galleryDev ? galleryDev.origin : null);
  if (galleryKtSrc === null) {
    console.error("android-extra の MAGallery.kt の行き先の行・印の行が決めた形でない");
    process.exit(1);
  }
  const galleryKtPath = path.join(path.dirname(ktPath), "MAGallery.kt");
  if (!existsSync(galleryKtPath) || readFileSync(galleryKtPath, "utf8") !== galleryKtSrc) {
    writeFileSync(galleryKtPath, galleryKtSrc);
    changed = true;
  }
  // ★V249a: 課金の字（形ごとに 1 組。要らない物は消す）と Play Billing の依存（本物の形だけ）
  const iap = noGallery ? "none" : iapForm(iapOn(), galleryDev !== null);
  const wanted = iapKtWanted(noGallery, iap);
  for (const name of IAP_KT_FILES) {
    const dst = path.join(path.dirname(ktPath), name);
    if (!wanted.includes(name)) {
      if (existsSync(dst)) {
        rmSync(dst);
        changed = true;
      }
      continue;
    }
    const src = readFileSync(path.join(root, "src-tauri", "android-extra", name), "utf8");
    if (!existsSync(dst) || readFileSync(dst, "utf8") !== src) {
      writeFileSync(dst, src);
      changed = true;
    }
  }
  const gradlePath = path.join(gen, "app", "build.gradle.kts");
  const gradleBefore = readFileSync(gradlePath, "utf8");
  const galleryGradle = noGallery ? removeGalleryGradle(gradleBefore) : patchGalleryGradle(gradleBefore);
  const gradleAfter = galleryGradle === null ? null : patchIapGradle(galleryGradle, iap === "play");
  if (gradleAfter === null) {
    console.error("gen/android の app/build.gradle.kts に androidx.webkit の行が無い（Custom Tabs の依存を足せない）");
    process.exit(1);
  }
  if (gradleAfter !== gradleBefore) {
    writeFileSync(gradlePath, gradleAfter);
    changed = true;
  }
  const resDir = path.join(gen, "app", "src", "main", "res");
  const nscPath = path.join(resDir, "xml", `${GALLERY_DEV_NSC_NAME}.xml`);
  const rootPath = path.join(resDir, "raw", `${GALLERY_DEV_ROOT_NAME}.pem`);
  if (galleryDev && !noGallery) {
    mkdirSync(path.dirname(nscPath), { recursive: true });
    if (!existsSync(nscPath) || readFileSync(nscPath, "utf8") !== GALLERY_DEV_NSC_XML) {
      writeFileSync(nscPath, GALLERY_DEV_NSC_XML);
      changed = true;
    }
    mkdirSync(path.dirname(rootPath), { recursive: true });
    const pem = galleryDev.rootPem && existsSync(galleryDev.rootPem) ? readFileSync(galleryDev.rootPem, "utf8") : null;
    if (pem !== null && (!existsSync(rootPath) || readFileSync(rootPath, "utf8") !== pem)) {
      writeFileSync(rootPath, pem);
      changed = true;
    }
    // 根の証明書が無い印のビルドでも、設定が @raw を指すので空の証明書を置く（組み立てが止まらないように・何も信じない）
    if (pem === null && !existsSync(rootPath)) {
      writeFileSync(rootPath, "");
      changed = true;
    }
  } else {
    for (const x of [nscPath, rootPath]) {
      if (existsSync(x)) {
        rmSync(x);
        changed = true;
      }
    }
  }
  if (backupAfter === before && ktNext === kt && !changed) return "already";
  if (backupAfter !== before) writeFileSync(f, backupAfter);
  return "applied";
}

/** ★V244t (A-232): 録音の許し（RECORD_AUDIO・MODIFY_AUDIO_SETTINGS）を **試しのビルドだけ**に足す道。
 *  MA_REC_TEST_PERMS=1 … 確かめ画面の印のビルド（android --devcheck）で、作業用の別の写し（git worktree）のときだけ読む。
 *  識別子 com.arcana.memoanima.v244ttest・名前「MA録音試し(A)」に替え（作者の端末の「メモアニマ」と並べて入れられる）、Manifest に 2 つの許しを足す。
 *  印なし（配る版）・android-aab は、この環境変数があっても・gen/android にこの足しが残っていても・できた APK／AAB に録音の許しがあっても断る。
 *  製品に録音の許しを入れるのはモバイルの画面の回で、その回にこの見張りを外す。 */
export const REC_ANDROID_PERMS = ["android.permission.RECORD_AUDIO", "android.permission.MODIFY_AUDIO_SETTINGS"] as const;
export const REC_ANDROID_MARK = "MA-REC-TEST(V244t)";
export const REC_ANDROID_TEST_ID = "com.arcana.memoanima.v244ttest";
export const REC_ANDROID_TEST_NAME = "MA\u9332\u97f3\u8a66\u3057(A)";
export function recAndroidOptions(env: NodeJS.ProcessEnv, devcheck: boolean): { perms: boolean; refused: boolean } {
  const on = env.MA_REC_TEST_PERMS === "1";
  return { perms: devcheck && on, refused: !devcheck && on };
}
/** Manifest に試しの許しを足した字（純関数）。もう足してあれば同じ字・manifest の開きタグが無ければ null */
export function patchRecPermsManifest(manifest: string): string | null {
  if (manifest.includes(REC_ANDROID_MARK)) return manifest;
  const m = /<manifest\b[^>]*>/.exec(manifest);
  if (!m) return null;
  const lines = [`    <!-- ${REC_ANDROID_MARK} -->`, ...REC_ANDROID_PERMS.map((p) => `    <uses-permission android:name="${p}" />`)].join("\n");
  const at = (m.index ?? 0) + m[0].length;
  return `${manifest.slice(0, at)}\n${lines}${manifest.slice(at)}`;
}
/** gen/android の Manifest・build.gradle.kts・strings.xml に試しの足しが残っているか（印なしのビルドが始める前に見る）。問題の文を返す */
export function recAndroidLeftover(manifest: string, gradle: string, strings: string): string[] {
  const bad: string[] = [];
  if (manifest.includes(REC_ANDROID_MARK)) bad.push("AndroidManifest.xml に録音の許しの試しの足しが残っている");
  for (const p of REC_ANDROID_PERMS) if (manifest.includes(p)) bad.push(`AndroidManifest.xml に ${p} がある`);
  if (gradle.includes(REC_ANDROID_TEST_ID)) bad.push("build.gradle.kts の applicationId が試しの識別子のまま");
  if (strings.includes(REC_ANDROID_TEST_NAME)) bad.push("strings.xml の app_name が試しの名前のまま");
  return bad;
}
/** 試しの識別子と名前に替えた build.gradle.kts と strings.xml の字（純関数）。当たらなければ null */
export function applyRecAndroidTestId(gradle: string, strings: string): { gradle: string; strings: string } | null {
  const g = gradle.replace(/applicationId = "[^"]*"/, `applicationId = "${REC_ANDROID_TEST_ID}"`);
  const s = strings.replace(/(<string name="app_name">)[^<]*(<\/string>)/, `$1"${REC_ANDROID_TEST_NAME}"$2`);
  if (g === gradle && !gradle.includes(REC_ANDROID_TEST_ID)) return null;
  if (!/<string name="app_name">/.test(strings)) return null;
  return { gradle: g, strings: s };
}
/** できた APK／AAB の Manifest の許しが決まりどおりか。allowed=false（配る版）は 2 つとも無いこと・true（試し）は 2 つとも有ること */
export function recPermProblems(permissions: readonly string[], allowed: boolean): string[] {
  const bad: string[] = [];
  for (const p of REC_ANDROID_PERMS) {
    const has = permissions.includes(p);
    if (!allowed && has) bad.push(`Manifest に ${p} がある（録音の許しは試しのビルドだけ。製品に入れるのはモバイルの画面の回＝配る版に入れない）`);
    if (allowed && !has) bad.push(`Manifest に ${p} が無い（試しのビルドなのに足されていない）`);
  }
  return bad;
}
/** 作業用の別の写し（git worktree＝.git がファイル）か */
function isWorktree(): boolean {
  try {
    return statSync(path.join(root, ".git")).isFile();
  } catch {
    return false;
  }
}
/** 試しの許しと試しの識別子を gen/android に当てる（作業用の別の写しだけ）。印なしのビルドは残りを見て止める */
function androidRecPrepare(gen: string, perms: boolean): void {
  const mf = path.join(gen, "app", "src", "main", "AndroidManifest.xml");
  const gr = path.join(gen, "app", "build.gradle.kts");
  const st = path.join(gen, "app", "src", "main", "res", "values", "strings.xml");
  if (!perms) {
    const left = recAndroidLeftover(readFileSync(mf, "utf8"), readFileSync(gr, "utf8"), readFileSync(st, "utf8"));
    if (left.length) {
      for (const l of left) console.error(`  ✗ ${l}`);
      console.error("前の確かめ用ビルド（MA_REC_TEST_PERMS）が残した足し＝配る版に入るので始めない。この写し（作業用の別の写し）の src-tauri/gen/android を作り直す（android-init）");
      process.exit(1);
    }
    return;
  }
  if (!isWorktree()) {
    console.error("MA_REC_TEST_PERMS は作業用の別の写し（git worktree）でだけ使える（本物の作業場の gen/android を汚さない）");
    process.exit(1);
  }
  const ids = applyRecAndroidTestId(readFileSync(gr, "utf8"), readFileSync(st, "utf8"));
  const mfNext = patchRecPermsManifest(readFileSync(mf, "utf8"));
  if (!ids || mfNext === null) {
    console.error("gen/android が想定の形でない（試しの識別子と許しを当てられない）");
    process.exit(1);
  }
  writeFileSync(gr, ids.gradle);
  writeFileSync(st, ids.strings);
  writeFileSync(mf, mfNext);
  console.log(`試し用の識別子 ${REC_ANDROID_TEST_ID}・名前「${REC_ANDROID_TEST_NAME}」・録音の許し 2 つ（作業用の別の写しの gen/android）`);
}

/** ★Tauri の CLI（cargo-mobile2 0.22.5）が CARGO_TARGET_<triple>_RUSTFLAGS で渡す Android のリンクの指定（CLI 2.12.4 の実行ファイルの中の字で
 *  確かめた）。CARGO_ENCODED_RUSTFLAGS はそれより優先されるので、一緒に入れないと落ちる（M-0 §13-3 の ⚠） */
export const ANDROID_LINK_ARGS = ["-Clink-arg=-landroid", "-Clink-arg=-llog", "-Clink-arg=-lOpenSLES"];

/** Android のビルドに渡す CARGO_ENCODED_RUSTFLAGS（区切りは 0x1f）。ホームは \ と / の両方の形で ~ に置き換える＋リンクの指定 */
export function androidRustflags(home = os.homedir()): string {
  const forms = [...new Set([home, home.replace(/\\/g, "/")])];
  return [...forms.map((h) => `--remap-path-prefix=${h}=~`), ...ANDROID_LINK_ARGS].join("\x1f");
}

/** 版の番号で比べて一番新しいフォルダ（NDK・Build-Tools） */
function newestVersionDir(dir: string): string | null {
  if (!existsSync(dir)) return null;
  const key = (n: string) => n.split(/[.-]/).map((x) => Number(x) || 0);
  const names = readdirSync(dir).filter((n) => /^\d/.test(n) && statSync(path.join(dir, n)).isDirectory());
  names.sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    for (let i = 0; i < Math.max(ka.length, kb.length); i++) if ((ka[i] ?? 0) !== (kb[i] ?? 0)) return (ka[i] ?? 0) - (kb[i] ?? 0);
    return 0;
  });
  return names.length ? path.join(dir, names[names.length - 1]) : null;
}

interface AndroidTools {
  java: string;
  sdk: string;
  ndk: string;
  buildTools: string;
  env: NodeJS.ProcessEnv;
}

/** ★JAVA_HOME・ANDROID_HOME・NDK_HOME を見つけて、**子のプロセスにだけ**渡す（Windows の環境変数とレジストリは書かない）。
 *  Android Studio の jbr・%LOCALAPPDATA%\Android\Sdk・その下の ndk の一番新しい版を、環境変数（ProgramFiles・LOCALAPPDATA・HOME）から組む。
 *  パスはこのファイルに書かない。見つからなければ止める（作者に聞く） */
export function androidTools(): AndroidTools {
  const e = process.env;
  const exe = process.platform === "win32" ? ".exe" : "";
  const ok = (p: string | undefined, probe: string): p is string => !!p && existsSync(path.join(p, probe));
  const javaCands = [e.JAVA_HOME, e.ProgramFiles && path.join(e.ProgramFiles, "Android", "Android Studio", "jbr"), process.platform === "darwin" ? "/Applications/Android Studio.app/Contents/jbr/Contents/Home" : undefined];
  const sdkCands = [e.ANDROID_HOME, e.ANDROID_SDK_ROOT, e.LOCALAPPDATA && path.join(e.LOCALAPPDATA, "Android", "Sdk"), e.HOME && path.join(e.HOME, process.platform === "darwin" ? "Library/Android/sdk" : "Android/Sdk")];
  const java = javaCands.find((p) => ok(p || undefined, path.join("bin", `java${exe}`))) || undefined;
  const sdk = sdkCands.find((p) => ok(p || undefined, "platform-tools")) || undefined;
  const ndk = ok(e.NDK_HOME, "source.properties") ? e.NDK_HOME : sdk ? newestVersionDir(path.join(sdk, "ndk")) ?? undefined : undefined;
  const buildTools = sdk ? newestVersionDir(path.join(sdk, "build-tools")) ?? undefined : undefined;
  if (!java || !sdk || !ndk || !buildTools) {
    const missing = [!java && "Android Studio の jbr（JAVA_HOME）", !sdk && "Android SDK（ANDROID_HOME）", !ndk && "NDK（NDK_HOME）", !buildTools && "Build-Tools"].filter(Boolean);
    console.error(`見つからない: ${missing.join("・")}（Android Studio で入れたか、作者に聞く）`);
    process.exit(1);
  }
  // ★V242b（レビュー F1）: アップロード鍵のパスワードは、どの道具の子にも既定では渡さない（署名の子にだけ、その場で足す）
  const env: NodeJS.ProcessEnv = { ...e, JAVA_HOME: java, ANDROID_HOME: sdk, NDK_HOME: ndk };
  delete env.MEMOANIMA_UPLOAD_KEY_PASS;
  // 子の PATH の先頭に jbr の bin（Gradle と keytool が同じ Java を使う）
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  env[pathKey] = [path.join(java, "bin"), env[pathKey] ?? ""].join(path.delimiter);
  return { java, sdk, ndk, buildTools, env };
}

/** 道具の版を出す（パスは出さない＝NDK と Build-Tools は版の番号だけ） */
function describeTools(t: AndroidTools): void {
  const jv = spawnSync(path.join(t.java, "bin", "java"), ["-version"], { encoding: "utf8" });
  console.log(`  Java: ${(jv.stderr || jv.stdout || "").split("\n")[0].trim()}`);
  console.log(`  NDK: ${path.basename(t.ndk)}・Build-Tools: ${path.basename(t.buildTools)}`);
}

/** 子の出力からホームを伏せて流す（最後の 60 行）。Windows の npx は .cmd なので shell を通す（引数に空白を含めない） */
function runAndroid(cmd: string, a: string[], env: NodeJS.ProcessEnv, cwd = root): number {
  const r = spawnSync(cmd, a, { cwd, env, encoding: "utf8", maxBuffer: 512 * 1024 * 1024, shell: process.platform === "win32" });
  const h = os.homedir();
  // \ ・ / ・ \\（JSON や Rust の Debug の形）の 3 つの書き方を伏せる
  const mask = (s: string) => [h, h.replace(/\\/g, "/"), h.replace(/\\/g, "\\\\")].reduce((acc, f) => acc.split(f).join("~"), s);
  process.stdout.write(mask(r.stdout ?? "").split("\n").slice(-60).join("\n"));
  process.stderr.write(mask(r.stderr ?? "").split("\n").slice(-60).join("\n"));
  return r.status ?? 1;
}

/** ★`tauri android init` のあとで台本が直す所（gen/android はコミットしないので、毎回ここで同じものにする）。
 *  アイコン（src-tauri/icons/android のメモアニマの絵で、ひな形の Tauri のロゴを上書き）。それ以外のひな形の値は変えない
 *  （targetSdk 37・launchMode singleTask・allowBackup は V246c から "false"＝クラウドのバックアップに入れない） */
export function androidPostInit(gen = path.join(root, "src-tauri", "gen", "android")): string[] {
  const res = path.join(gen, "app", "src", "main", "res");
  const src = path.join(root, "src-tauri", "icons", "android");
  const done: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = path.join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else {
        const rel = path.relative(src, p);
        const to = path.join(res, rel);
        mkdirSync(path.dirname(to), { recursive: true });
        copyFileSync(p, to);
        done.push(rel.split(path.sep).join("/"));
      }
    }
  };
  walk(src);
  return done;
}

/** ひな形の値を読む（app/build.gradle.kts の targetSdk・compileSdk・minSdk と AndroidManifest.xml の launchMode・allowBackup・権限）。★V246c: allowBackup は組み立てが当てた "false" */
export function androidTemplateFacts(gen = path.join(root, "src-tauri", "gen", "android")): Record<string, string | null> {
  const gradle = readFileSync(path.join(gen, "app", "build.gradle.kts"), "utf8");
  const manifest = readFileSync(path.join(gen, "app", "src", "main", "AndroidManifest.xml"), "utf8");
  const g = (re: RegExp) => re.exec(gradle)?.[1] ?? null;
  const m = (re: RegExp) => re.exec(manifest)?.[1] ?? null;
  return {
    compileSdk: g(/compileSdk\s*=\s*(\d+)/),
    targetSdk: g(/targetSdk\s*=\s*(\d+)/),
    minSdk: g(/minSdk\s*=\s*(\d+)/),
    launchMode: m(/android:launchMode="([^"]+)"/),
    allowBackup: m(/android:allowBackup="([^"]+)"/),
    permissions: [...manifest.matchAll(/<uses-permission[^>]*android:name="([^"]+)"/g)].map((x) => x[1]).join(",") || null,
  };
}

function androidInit(): void {
  const t = androidTools();
  describeTools(t);
  console.log("== npx tauri android init --ci --skip-targets-install（JAVA_HOME・ANDROID_HOME・NDK_HOME は子のプロセスにだけ）==");
  const st = runAndroid("npx", ["tauri", "android", "init", "--ci", "--skip-targets-install"], t.env);
  if (st !== 0) process.exit(st);
  const icons = androidPostInit();
  console.log(`\nアイコン: src-tauri/icons/android の ${icons.length} 個を res/ に入れた`);
  console.log(`android-extra（configChanges・MainActivity）: ${androidApplyExtra()}`);
  console.log(`ひな形: ${JSON.stringify(androidTemplateFacts())}`);
}

/** APK の Manifest（aapt2 dump badging と xmltree）から読んだ値 */
export interface ApkManifest {
  packageName: string | null;
  versionCode: string | null;
  versionName: string | null;
  minSdk: number | null;
  targetSdk: number | null;
  launchMode: number | null;
  permissions: string[];
  allowBackup: string | null;
  /** ★V246f: WebView の診断のデータを止める印（MetricsOptOut）があるか */
  metricsOptOut?: boolean;
  /** ★V246c: <application> の android:dataExtractionRules（参照の値・無ければ null） */
  dataExtractionRules: string | null;
  nativeCode: string[];
  /** V224 (A-3): MainActivity の android:configChanges の数（読めなければ null） */
  configChanges: number | null;
}

/** aapt2 の出力を読む（純関数・検査が見本で叩く） */
export function parseApkManifest(badging: string, xmltree: string): ApkManifest {
  const pk = /^package: name='([^']*)' versionCode='([^']*)' versionName='([^']*)'/m.exec(badging);
  const num = (re: RegExp) => {
    const m = re.exec(badging);
    return m ? Number(m[1]) : null;
  };
  // launchMode は最初の activity のもの（Tauri のひな形は MainActivity の 1 つだけ）
  const act = xmltree.indexOf("E: activity");
  // 属性の頭は aapt2 の版で `android:` か名前空間の URL（36.0.0 は URL）
  const ns = "A: (?:android|http://schemas\\.android\\.com/apk/res/android):";
  const lm = act >= 0 ? new RegExp(`${ns}launchMode\\([^)]*\\)=(\\d+)`).exec(xmltree.slice(act)) : null;
  // aapt2 の版で真偽の値は `=false`・`=true` か `=(type 0x12)0x0`／`0xffffffff` で出る（36.0.0 は false・true）
  const ab = new RegExp(`${ns}allowBackup\\([^)]*\\)=(?:\\(type 0x12\\))?(false|true|0x\\w+)`).exec(xmltree);
  // 参照の値は APK では `@0x7f130006`・AAB（proto）では `@xml/ma_backup_rules` で出る
  const der = new RegExp(`${ns}dataExtractionRules\\([^)]*\\)=(?:\\(type 0x1\\))?(@\\S+)`).exec(xmltree);
  const cc = act >= 0 ? new RegExp(`${ns}configChanges\\([^)]*\\)=(?:\\(type 0x11\\))?0x([0-9a-fA-F]+)`).exec(xmltree.slice(act)) : null;
  return {
    packageName: pk?.[1] ?? null,
    versionCode: pk?.[2] ?? null,
    versionName: pk?.[3] ?? null,
    minSdk: num(/^(?:sdkVersion|minSdkVersion):'(\d+)'/m),
    targetSdk: num(/^targetSdkVersion:'(\d+)'/m),
    launchMode: lm ? Number(lm[1]) : null,
    permissions: [...badging.matchAll(/^uses-permission: name='([^']+)'/gm)].map((m) => m[1]),
    allowBackup: ab ? (ab[1] === "false" || /^0x0+$/.test(ab[1]) ? "false" : "true") : null,
    // ★V246f: meta-data の名前のあとに value が true（aapt2 は true か 0xffffffff）
    metricsOptOut: /android\.webkit\.WebView\.MetricsOptOut"[\s\S]{0,300}?value\([^)]*\)=(?:\(type 0x12\))?(true|0xffffffff|0x1)\b/.test(xmltree),
    dataExtractionRules: der ? der[1] : null,
    nativeCode: (/^native-code: (.*)$/m.exec(badging)?.[1] ?? "").split(/\s+/).map((x) => x.replace(/'/g, "")).filter(Boolean),
    configChanges: cc ? parseInt(cc[1], 16) : null,
  };
}

/** ★V246c（独立のレビュー FIX-3）: 参照（`@0x7f130006`）を、`aapt2 dump resources` の `resource 0x7f130006 xml/ma_backup_rules` の行で名前（`@xml/ma_backup_rules`）にする（純関数）。
 *  もう名前の形（`@xml/…`）ならそのまま・読めなければそのまま返す（確かめが「指す先が違う」で止める） */
export function resolveResourceRef(raw: string | null, resourcesDump: string): string | null {
  if (raw === null) return null;
  const m = /^@0x([0-9a-fA-F]+)$/.exec(raw);
  if (!m) return raw;
  const line = new RegExp(`^\\s*resource 0x${m[1]} (\\S+)\\s*$`, "im").exec(resourcesDump);
  return line ? `@${line[1]}` : raw;
}

/** Manifest の値を確かめる（package・版・versionCode・最小と対象の API・1 つの作業・x86_64 と arm64 が入っているか） */
export function checkApkManifest(m: ApkManifest, versionCode: string, version: string, minSdk = ANDROID_EXPECT.minSdk, pkg: string = ANDROID_EXPECT.packageName): string[] {
  const bad: string[] = [];
  if (m.packageName !== pkg) bad.push(`package が ${m.packageName}（期待 ${pkg}）`);
  if (m.versionName !== version) bad.push(`versionName が ${m.versionName}（期待 ${version}）`);
  if (m.versionCode !== versionCode) bad.push(`versionCode が ${m.versionCode}（期待 ${versionCode}）`);
  if (m.minSdk !== minSdk) bad.push(`minSdk が ${m.minSdk}（期待 ${minSdk}）`);
  if (m.targetSdk === null || m.targetSdk < ANDROID_EXPECT.targetSdkAtLeast) bad.push(`targetSdk が ${m.targetSdk}（期待 ${ANDROID_EXPECT.targetSdkAtLeast} 以上）`);
  if (m.launchMode !== ANDROID_EXPECT.launchMode) bad.push(`launchMode が ${m.launchMode}（期待 ${ANDROID_EXPECT.launchMode}＝singleTask）`);
  // ★V246c (D-M1-9): クラウドのバックアップに入れない（allowBackup が false で dataExtractionRules がある）
  if (m.allowBackup !== "false") bad.push(`allowBackup が ${m.allowBackup}（期待 false＝クラウドのバックアップに入れない・D-M1-9）`);
  if (m.dataExtractionRules === null) bad.push("dataExtractionRules が無い（Android 12 以上のクラウドのバックアップと引っ越しの規則・D-M1-9）");
  else if (m.dataExtractionRules !== `@xml/${BACKUP_RULES_NAME}`) bad.push(`dataExtractionRules が ${m.dataExtractionRules}（期待 @xml/${BACKUP_RULES_NAME}＝全部の置き場を外す規則・名前に直せなければ指す先が違うか読めない）`);
  if (m.metricsOptOut !== true) bad.push("WebView の診断のデータを止める印（android.webkit.WebView.MetricsOptOut＝true）が Manifest に無い（部F の 5）");
  if (!m.nativeCode.includes("x86_64")) bad.push(`native-code に x86_64 が無い（${m.nativeCode.join(" ")}）`);
  if (!m.nativeCode.includes("arm64-v8a")) bad.push(`native-code に arm64-v8a が無い（${m.nativeCode.join(" ")}）`);
  // V224 (A-3): ひな形の 8 つが残っている・画面の密度と文字の大きさは入れない（入れると WebView が組み直さず、ANR が出た）
  for (const [k, v] of Object.entries(ANDROID_EXPECT.configChanges)) {
    if (m.configChanges === null || (m.configChanges & v) !== v) bad.push(`configChanges に ${k} が無い（${m.configChanges === null ? "読めない" : `0x${m.configChanges.toString(16)}`}）`);
  }
  for (const [k, v] of Object.entries(ANDROID_EXPECT.configChangesAbsent)) {
    if (m.configChanges !== null && (m.configChanges & v) !== 0) bad.push(`configChanges に ${k} が入っている（0x${m.configChanges.toString(16)}・入れない＝android-extra.json の注）`);
  }
  return bad;
}

/** 試験の鍵の置き場（リポジトリの外・ホームの下）。使い捨て＝Google Play に出す鍵ではない */
function testKeyDir(): string {
  return path.join(os.homedir(), ".memoanima-test-keys");
}

/** 試験の鍵のパスワード（環境変数 MEMOANIMA_TEST_KEY_PASS か、鍵の隣のファイル）。出さない */
function testKeyPass(): string {
  if (process.env.MEMOANIMA_TEST_KEY_PASS) return process.env.MEMOANIMA_TEST_KEY_PASS;
  const f = path.join(testKeyDir(), "memoanima-test.pass");
  return existsSync(f) ? readFileSync(f, "utf8").trim() : "";
}

/** 試験の鍵を作る（無ければ）。名義は CN=MemoAnima Test。パスワードは乱数で、鍵の隣のファイルにだけ置く（環境変数で keytool に渡す） */
function ensureTestKey(t: AndroidTools): string {
  const dir = testKeyDir();
  const ks = path.join(dir, "memoanima-test.jks");
  if (existsSync(ks)) return ks;
  mkdirSync(dir, { recursive: true });
  const pass = testKeyPass() || randomBytes(24).toString("base64url");
  if (!process.env.MEMOANIMA_TEST_KEY_PASS) writeFileSync(path.join(dir, "memoanima-test.pass"), pass, { mode: 0o600 });
  const env = { ...t.env, MEMOANIMA_TEST_KEY_PASS: pass };
  const r = spawnSync(
    path.join(t.java, "bin", "keytool"),
    ["-genkeypair", "-keystore", ks, "-alias", "memoanima-test", "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000", "-dname", "CN=MemoAnima Test", "-storepass:env", "MEMOANIMA_TEST_KEY_PASS", "-keypass:env", "MEMOANIMA_TEST_KEY_PASS"],
    { env, encoding: "utf8" }
  );
  if (r.status !== 0) {
    console.error("試験の鍵を作れなかった");
    process.exit(1);
  }
  console.log("試験の鍵を作った（ホームの下の .memoanima-test-keys・名義 CN=MemoAnima Test・パスワードは出さない）");
  return ks;
}

/** Build-Tools の道具（Windows は apksigner だけ .bat・ほかは .exe） */
function buildTool(t: AndroidTools, n: string): string {
  return path.join(t.buildTools, process.platform === "win32" ? (n === "apksigner" ? `${n}.bat` : `${n}.exe`) : n);
}

function buildAndroid(versionCode: string, devcheck: boolean, debug: boolean): void {
  // ★V246d: ギャラリーの入口を閉じた版の印。確かめ画面の印のビルドとは一緒にしない・値が 1 以外なら止める
  const ngp = noGalleryEnvProblem();
  if (ngp) {
    console.error(ngp);
    process.exit(1);
  }
  if (noGalleryOn()) console.log("★★ MA_NO_GALLERY=1: ギャラリーの入口を閉じた版を作る（できた物の名前に -nogallery が付く）。普通の版を作るなら環境変数を外す");
  // ★V249a: 課金ありの版の印（値は 1 だけ・入口を閉じた版とは一緒にしない）
  const iapProblem = iapEnvProblem();
  if (iapProblem) {
    console.error(iapProblem);
    process.exit(1);
  }
  if (iapOn()) console.log(`★★ MA_IAP=1: 課金ありの版を作る（${devcheck ? "確かめ画面の印のビルドは偽の店。本物の Play Billing は入らない" : `Play Billing ${IAP_BILLING_VERSION}`}・できた物の名前に -iap が付く）`);
  if (noGalleryOn() && devcheck) {
    console.error("MA_NO_GALLERY は確かめ画面の印のビルド（--devcheck）と一緒にしない（偽のギャラリーへ向ける道はギャラリーの中身にある）");
    process.exit(1);
  }
  // ★V244t: 録音の許しの試しは確かめ画面の印のビルドだけ（印なしでは環境変数があっても断る）
  const rec = recAndroidOptions(process.env, devcheck);
  if (rec.refused) {
    console.error("MA_REC_TEST_PERMS は確かめ画面の印のビルド（--devcheck）だけ（配る版に録音の許しを入れない）");
    process.exit(1);
  }
  if (rec.perms && !isWorktree()) {
    console.error("MA_REC_TEST_PERMS は作業用の別の写し（git worktree）でだけ使える（本物の作業場の gen/android を汚さない）");
    process.exit(1);
  }
  const t = androidTools();
  describeTools(t);
  const gen = path.join(root, "src-tauri", "gen", "android");
  if (!existsSync(gen)) {
    console.error("src-tauri/gen/android が無い（先に android-init）");
    process.exit(1);
  }
  const icons = androidPostInit(gen);
  console.log(`アイコン: src-tauri/icons/android の ${icons.length} 個を res/ に入れた`);
  // ★V224 (A-3): 今ある gen/android にも当てる（当たっていなければ当てる・当てられなければ止める）
  // ★V246: 確かめ画面の印のビルドだけ、ギャラリーの行き先を偽のギャラリーへ向けられる（MA_GALLERY_ORIGIN・根の証明書は MA_GALLERY_ROOT）。配る版には入れない（前の物も外す）
  const galleryDev = devcheck ? { origin: galleryDevOrigin(), rootPem: process.env.MA_GALLERY_ROOT ?? null } : null;
  console.log(`android-extra（configChanges・MainActivity・ギャラリー${galleryDev ? "・確かめ画面の印: 偽のギャラリーへ向ける" : ""}）: ${androidApplyExtra(gen, galleryDev)}`);
  androidRecPrepare(gen, rec.perms); // ★V244t: 印なしは残りを見て止める・印ありは試しの識別子と許しを当てる
  const env: NodeJS.ProcessEnv = { ...t.env, CARGO_ENCODED_RUSTFLAGS: androidRustflags(), TAURI_MA_BUILD_NUMBER: versionCode };
  delete env.RUSTFLAGS;
  if (devcheck) env.MEMOANIMA_MOBILE_DEVCHECK = "1";
  else delete env.MEMOANIMA_MOBILE_DEVCHECK;
  // versionCode は設定のファイルで渡す（shell を通すので JSON を引数に書かない）。ファイルは使い捨て
  const cfgDir = mkdtempSync(path.join(os.tmpdir(), "memoanima-android-"));
  const cfg = path.join(cfgDir, "versioncode.json");
  writeFileSync(cfg, JSON.stringify({ bundle: { android: { versionCode: Number(versionCode) } } }));
  // エミュレーター（x86_64）と配る形（arm64）を 1 つの APK に入れる
  const a = ["tauri", "android", "build", "--ci", "--apk", "--config", cfg, "--target", "x86_64", "--target", "aarch64"];
  if (debug) a.push("--debug");
  if (devcheck) a.push("--features", "mobile-devcheck");
  console.log(`== npx tauri android build（${debug ? "debug" : "release"}・versionCode ${versionCode}・x86_64＋aarch64・確かめ画面の印 ${devcheck ? "あり" : "なし"}・remap とリンクの指定は CARGO_ENCODED_RUSTFLAGS）==`);
  const started = Date.now();
  const status = runAndroid("npx", a, env);
  rmSync(cfgDir, { recursive: true, force: true });
  if (status !== 0) {
    console.error(`ビルドが失敗しました（終了コード ${status}）`);
    process.exit(1);
  }
  const built = newest(path.join(gen, "app", "build", "outputs", "apk"), /\.apk$/, false);
  if (!built || statSync(built).mtimeMs < started) {
    console.error(built ? "できたものが古い（この回のビルドで作られていない）" : "できたものが見つからない");
    process.exit(1);
  }
  const version = JSON.parse(readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8")).version as string;
  const dest = path.join(os.homedir(), "MemoAnima-apk");
  mkdirSync(dest, { recursive: true });
  // ★V246d（独立のレビュー F2）: ギャラリーの入口を閉じた版は名前で区別できるようにする（環境変数の残りで普通の版が黙って閉じた版にならないように）
  const out = path.join(dest, `MemoAnima-${version}-vc${versionCode}${noGalleryOn() ? "-nogallery" : ""}${iapOn() ? "-iap" : ""}${devcheck ? "-devcheck" : ""}${rec.perms ? "-rectest" : ""}${debug ? "-debug" : ""}.apk`);
  if (debug) copyFileSync(built, out);
  else {
    // release: リポジトリの外の試験の鍵で署名（パスワードは環境変数で apksigner に渡す・出さない）
    const ks = ensureTestKey(t);
    const senv = { ...t.env, MEMOANIMA_TEST_KEY_PASS: testKeyPass() };
    const aligned = `${out}.aligned`;
    // ★V242b (A-4): .so を 16KB の境目に揃える（-P 16・Build-Tools 35 から）。確かめは checkApk の zipalign -c -P 16
    requireBuildTools16k(t);
    if (spawnSync(buildTool(t, "zipalign"), [...ZIPALIGN_16K, "-f", "4", built, aligned], { encoding: "utf8" }).status !== 0) {
      console.error("zipalign が失敗した");
      process.exit(1);
    }
    const sg = spawnSync(buildTool(t, "apksigner"), ["sign", "--ks", ks, "--ks-key-alias", "memoanima-test", "--ks-pass", "env:MEMOANIMA_TEST_KEY_PASS", "--key-pass", "env:MEMOANIMA_TEST_KEY_PASS", "--out", out, aligned], { env: senv, encoding: "utf8", shell: process.platform === "win32" });
    rmSync(aligned, { force: true });
    if (sg.status !== 0) {
      console.error("apksigner sign が失敗した");
      process.exit(1);
    }
  }
  console.log(`できたもの: ~/${path.relative(os.homedir(), out).split(path.sep).join("/")}`);
  checkApk(t, out, versionCode, devcheck, debug, rec.perms, noGalleryOn(), iapOn());
}

/** できた APK を確かめる（署名・Manifest・.so の記号・走査）。`android-check` からも呼ぶ */
function checkApk(t: AndroidTools, out: string, versionCode: string, devcheck: boolean, debug: boolean, recPerms = false, noGallery = false, iap = false): void {
  const version = JSON.parse(readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8")).version as string;
  // 署名の確かめ（release だけ・名義は出す＝本名を入れていないこと）
  if (!debug) {
    const v = spawnSync(buildTool(t, "apksigner"), ["verify", "--verbose", "--print-certs", out], { env: t.env, encoding: "utf8", shell: process.platform === "win32" });
    const lines = (v.stdout ?? "").split("\n").map((l) => l.trim()).filter((l) => /^Verified using|certificate DN|^Number of signers/.test(l));
    for (const l of lines) console.log(`  ${l}`);
    if (v.status !== 0 || !lines.some((l) => /certificate DN: CN=MemoAnima Test$/.test(l))) {
      console.error("  ✗ apksigner verify が通らない・名義が CN=MemoAnima Test でない");
      process.exit(3);
    }
    // ★V242b (A-4): 中の .so が 16KB の境目に揃っている（署名のあとの形で）
    requireBuildTools16k(t);
    const za = spawnSync(buildTool(t, "zipalign"), ["-c", ...ZIPALIGN_16K, "4", out], { encoding: "utf8" });
    console.log(`  zipalign -c -P 16: ${za.status === 0 ? "○" : "✗"}`);
    if (za.status !== 0) {
      console.error("  ✗ APK の中の .so が 16KB の境目に揃っていない（zipalign -c -P 16）");
      process.exit(3);
    }
  }
  // Manifest
  const badging = spawnSync(buildTool(t, "aapt2"), ["dump", "badging", out], { encoding: "utf8", maxBuffer: 64 << 20 }).stdout ?? "";
  const xml = spawnSync(buildTool(t, "aapt2"), ["dump", "xmltree", "--file", "AndroidManifest.xml", out], { encoding: "utf8", maxBuffer: 64 << 20 }).stdout ?? "";
  const mf = parseApkManifest(badging, xml);
  // ★V246c: dataExtractionRules の指す先を名前にする（APK は参照の番号で出る）
  mf.dataExtractionRules = resolveResourceRef(mf.dataExtractionRules, spawnSync(buildTool(t, "aapt2"), ["dump", "resources", out], { encoding: "utf8", maxBuffer: 256 << 20 }).stdout ?? "");
  console.log(`  Manifest: ${JSON.stringify(mf)}`);
  const minSdk = JSON.parse(readFileSync(path.join(root, "src-tauri", "tauri.android.conf.json"), "utf8")).bundle.android.minSdkVersion as number;
  const bad = [...checkApkManifest(mf, versionCode, version, minSdk, recPerms ? REC_ANDROID_TEST_ID : ANDROID_EXPECT.packageName), ...recPermProblems(mf.permissions, recPerms)];
  if (bad.length) {
    for (const b of bad) console.error(`  ✗ ${b}`);
    process.exit(3);
  }
  // .so の未定義の記号（API 30 からの bionic の関数が残っていないか＝最小の API 29 の端末で読み込めるか）と、リンクの指定（NEEDED）
  checkSo(t, out, minSdk);
  // ★V246 (A13): 配る版にギャラリーの偽の行き先・根の証明書の足しが無いこと（印のビルドには印があること）
  const galleryBad = noGallery
    ? [...noGalleryApkProblems([...zipEntries(readFileSync(out))]), ...(xmlHasAuthScheme(xml) ? ["入口を閉じた版の Manifest にログインの戻りの intent-filter（scheme com.arcana.memoanima）がある"] : [])]
    : galleryApkProblems([...zipEntries(readFileSync(out))], devcheck);
  console.log(`  ギャラリーの${noGallery ? "入口を閉じた版（MA_NO_GALLERY）" : devcheck ? "足し（確かめ画面の印あり）" : "足し（配る版）"}: ${galleryBad.length ? "✗" : "○"}`);
  if (galleryBad.length) {
    for (const b of galleryBad) console.error(`  ✗ ${b}`);
    process.exit(3);
  }
  // ★V249a: 課金の形の取り違えを止める（課金なし・本物・偽の店）
  const form = noGallery ? "none" : iapForm(iap, devcheck);
  const iapBad = iapApkProblems([...zipEntries(readFileSync(out))], xml, mf.permissions, form);
  console.log(`  課金の足し（${form === "none" ? "課金なし" : form === "play" ? "Play Billing" : "偽の店"}）: ${iapBad.length ? "✗" : "○"}`);
  if (iapBad.length) {
    for (const b of iapBad) console.error(`  ✗ ${b}`);
    process.exit(3);
  }
  const jniBad = jniDexProblems([...zipEntries(readFileSync(out))]);
  console.log(`  JNI から呼ぶ口と開くページの URL（dex）: ${jniBad.length ? "✗" : "○"}`);
  if (jniBad.length) {
    for (const b of jniBad) console.error(`  ✗ ${b}`);
    process.exit(3);
  }
  if (!scanTarget(out, debug ? null : devcheck)) process.exit(2);
  console.log("画面のファイル（dist-mobile・APK の中で縮めて入る）:");
  if (!scanTarget(path.join(root, "dist-mobile"), devcheck, DEVCHECK_JS_MARKERS, [PUBLIC_HANDLE(os.userInfo().username)])) process.exit(2);
}

/** bionic で API 30 から入った関数（最小の API が 29 なら .so の未定義の記号に残してはいけない） */
export const BIONIC_API30 = ["renameat2"];

/** llvm-readelf --dyn-syms の出力から未定義の記号を拾う（純関数） */
export function undefinedSymbols(dynSyms: string): string[] {
  const out: string[] = [];
  for (const l of dynSyms.split("\n")) {
    const m = /\sUND\s+(\S+)\s*$/.exec(l);
    if (m) out.push(m[1].replace(/@.*$/, ""));
  }
  return out;
}

/** ★V242b (A-3 ③): 16KB のページ（Google Play・Android 15 以上を対象にするネイティブのコードを持つアプリ） */
export const PAGE_16K = 0x4000;
/** ★V242b (A-4): zipalign の 16KB の指定（.so の項目を 16KB の境目に置く・Build-Tools 35 から） */
export const ZIPALIGN_16K = ["-P", "16"];
/** ★V242b: 16KB の zipalign が使える Build-Tools の版の下限 */
export const BUILD_TOOLS_16K_MAJOR = 35;
/** ★V242b: 16KB の .so を見る ABI（Play が 16KB を求める 64 ビットの 2 つ＝この台本が組む 2 つ） */
export const ABIS_16K = ["arm64-v8a", "x86_64"];

/** ★V242b: Build-Tools の版の名前（36.0.0 など）が 16KB の zipalign に足りるか（純関数） */
export function buildToolsSupports16k(version: string): boolean {
  return (Number(version.split(/[.-]/)[0]) || 0) >= BUILD_TOOLS_16K_MAJOR;
}

function requireBuildTools16k(t: AndroidTools): void {
  if (!buildToolsSupports16k(path.basename(t.buildTools))) {
    console.error(`Build-Tools ${path.basename(t.buildTools)} は zipalign -P 16 を持たない（${BUILD_TOOLS_16K_MAJOR} 以上を Android Studio で入れる）`);
    process.exit(1);
  }
}

/** ★V242b (A-3 ③): `llvm-readelf -l --wide` の出力から、LOAD の段の Align（最後の欄）を拾う（純関数・検査が見本で叩く） */
export function loadAlignments(programHeaders: string): number[] {
  const out: number[] = [];
  for (const l of programHeaders.split("\n")) {
    const m = /^\s*LOAD\s.*\s(0x[0-9a-fA-F]+)\s*$/.exec(l);
    if (m) out.push(parseInt(m[1], 16));
  }
  return out;
}

/** ★V242b (A-3 ③): LOAD の段が 1 つ以上あり、どれも 16KB 以上に揃っているか（純関数） */
export function pageAligned16k(aligns: readonly number[]): boolean {
  return aligns.length > 0 && aligns.every((a) => a >= PAGE_16K);
}

/** APK（lib/<abi>/）と AAB（base/lib/<abi>/）の中の libanimemo_lib.so の項目の名前から ABI を返す（違えば null） */
export function soAbi(entryName: string): string | null {
  return /^(?:base\/)?lib\/([^/]+)\/libanimemo_lib\.so$/.exec(entryName)?.[1] ?? null;
}

function checkSo(t: AndroidTools, apk: string, minSdk: number): void {
  const prebuilt = path.join(t.ndk, "toolchains", "llvm", "prebuilt");
  const host = existsSync(prebuilt) ? readdirSync(prebuilt)[0] : "";
  const readelf = path.join(prebuilt, host, "bin", `llvm-readelf${process.platform === "win32" ? ".exe" : ""}`);
  const tmp = mkdtempSync(path.join(os.tmpdir(), "memoanima-so-"));
  try {
    const seen: string[] = [];
    for (const e of zipEntries(readFileSync(apk))) {
      const abi = soAbi(e.name);
      if (!abi) continue;
      seen.push(abi);
      const f = path.join(tmp, `${abi}.so`);
      writeFileSync(f, e.data);
      const und = undefinedSymbols(spawnSync(readelf, ["--dyn-syms", "--wide", f], { encoding: "utf8", maxBuffer: 256 << 20 }).stdout ?? "");
      const needed = [...(spawnSync(readelf, ["-d", f], { encoding: "utf8" }).stdout ?? "").matchAll(/\(NEEDED\)\s+Shared library: \[([^\]]+)\]/g)].map((x) => x[1]);
      const late = BIONIC_API30.filter((s) => und.includes(s));
      // ★V242b (A-3 ③): LOAD の段の揃え（16KB のページ）
      const aligns = loadAlignments(spawnSync(readelf, ["-l", "--wide", f], { encoding: "utf8", maxBuffer: 64 << 20 }).stdout ?? "");
      const al16 = pageAligned16k(aligns);
      console.log(`  ${abi}: 未定義の記号 ${und.length} 個・API 30 からの関数 ${late.length ? late.join(",") : "なし"}・NEEDED ${needed.join(",")}・LOAD の揃え ${aligns.map((a) => `0x${a.toString(16)}`).join(",") || "読めない"}（16KB ${al16 ? "○" : "✗"}）`);
      if (und.length === 0) {
        console.error("  ✗ 未定義の記号が 1 つも読めない（llvm-readelf が動いていない）");
        process.exit(3);
      }
      if (minSdk < 30 && late.length) {
        console.error(`  ✗ 最小の API が ${minSdk} なのに、API 30 からの関数（${late.join(",")}）を未定義の記号に持つ（API 29 の端末で読み込めない）`);
        process.exit(3);
      }
      if (ABIS_16K.includes(abi) && !al16) {
        console.error(`  ✗ ${abi} の .so の LOAD の段が 16KB（0x${PAGE_16K.toString(16)}）に揃っていない（Google Play に上げられない）`);
        process.exit(3);
      }
    }
    if (seen.length === 0) {
      console.error("  ✗ APK・AAB に libanimemo_lib.so が無い");
      process.exit(3);
    }
    const missing = ABIS_16K.filter((a) => !seen.includes(a));
    if (missing.length) {
      console.error(`  ✗ libanimemo_lib.so が ${missing.join("・")} に無い`);
      process.exit(3);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------- Google Play の AAB（V242b） ----------------
//   npx tsx scripts/mobile_build.ts android-upload-key            … アップロード鍵を作る（作者が 1 回だけ・上書きしない）
//   npx tsx scripts/mobile_build.ts android-aab <versionCode>      … release の AAB を組み、アップロード鍵で署名して確かめる（印なしだけ）
//   npx tsx scripts/mobile_build.ts android-aab-check <aab> <versionCode> … できた AAB を確かめ直す
//   ★鍵の場所は環境変数 MEMOANIMA_UPLOAD_KEYSTORE か既定（ホームの下の .memoanima-upload-keys/memoanima-upload.p12）。リポジトリの中は断る。
//    パスワードは環境変数 MEMOANIMA_UPLOAD_KEY_PASS か、端末のときだけ画面の問い（打った字を出さない）。子のプロセス（keytool・jarsigner）
//    にだけ環境変数で渡し、引数・ファイル・ログには出さない。ビルド（Gradle・cargo）には渡さない。

/** ★V242b: アップロード鍵の決まり（名義は要件 §0 の 21「アルカナ (arcana)」を英字の形で・本名を入れない） */
export const UPLOAD_KEY = {
  dname: "CN=arcana, O=MemoAnima",
  alias: "memoanima-upload",
  dirName: ".memoanima-upload-keys",
  fileName: "memoanima-upload.p12",
  keysize: "4096",
  validityDays: "10000",
  envKeystore: "MEMOANIMA_UPLOAD_KEYSTORE",
  envAlias: "MEMOANIMA_UPLOAD_KEY_ALIAS",
  envPass: "MEMOANIMA_UPLOAD_KEY_PASS",
  /** 控えた証明書の SHA-256 の指紋（任意・あれば AAB の署名と突き合わせる＝同じ名義の別の鍵を止める） */
  envCertSha256: "MEMOANIMA_UPLOAD_CERT_SHA256",
} as const;

/** ★V242b: 鍵の入れ物の場所（環境変数か既定）。純関数 */
export function uploadKeystorePath(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const v = env[UPLOAD_KEY.envKeystore];
  return path.resolve(v && v.trim() ? v : path.join(home, UPLOAD_KEY.dirName, UPLOAD_KEY.fileName));
}

/** ★V242b: 鍵の別名（環境変数か既定）。純関数 */
export function uploadKeyAlias(env: NodeJS.ProcessEnv = process.env): string {
  const v = env[UPLOAD_KEY.envAlias];
  return v && v.trim() ? v.trim() : UPLOAD_KEY.alias;
}

/** ★V242b: p がリポジトリ（repo）の中か（大小を問わない Windows・リンクは辿れる所まで辿る）。純関数に近い（実在すれば realpath） */
export function insideRepo(p: string, repo = root): boolean {
  const real = (x: string) => {
    let cur = path.resolve(x);
    const rest: string[] = [];
    // 実在する一番深い親まで realpath（まだ無いファイルでも、親がリポジトリへのリンクなら中と分かる）
    for (;;) {
      try {
        return path.join(realpathSync.native(cur), ...rest.reverse());
      } catch {
        const up = path.dirname(cur);
        if (up === cur) return path.resolve(x);
        rest.push(path.basename(cur));
        cur = up;
      }
    }
  };
  const norm = (x: string) => (process.platform === "win32" ? x.toLowerCase() : x);
  for (const [a, b] of [
    [path.resolve(p), path.resolve(repo)],
    [real(p), real(repo)],
  ]) {
    const rel = path.relative(norm(b), norm(a));
    if (relInside(rel)) return true;
  }
  return false;
}

/** ★V242b（レビュー S1）: path.relative の答えが「中」か。`..keys` のように .. で始まる名前は中（.. そのもの・../ だけが外） */
export function relInside(rel: string): boolean {
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !rel.startsWith("../") && !path.isAbsolute(rel));
}

/** ★V242b（レビュー S2）: Windows のネットワークの書き方（\\server\share・\\localhost\C$）。管理共有を通るとリポジトリの中を外と見誤るので、
 *  鍵の場所には使わない（\\?\C:\・\\.\C:\ のローカルの長い書き方は許す）。純関数 */
export function isUncPath(p: string): boolean {
  return /^[\\/]{2}(?![?.][\\/][A-Za-z]:)/.test(p);
}

/** ★V242b (A-3 ①): 署名した人の名義の確かめ（純関数）。名義は UPLOAD_KEY.dname と同じ・ユーザー名を含まない */
export function checkSignerOwner(owner: string | null, user = os.userInfo().username): string[] {
  const bad: string[] = [];
  if (owner === null) bad.push("署名した人の名義が読めない");
  else {
    if (owner !== UPLOAD_KEY.dname) bad.push(`署名した人の名義が「${owner}」（期待「${UPLOAD_KEY.dname}」。試しの鍵や別の鍵で署名した AAB は上げない）`);
    if (user.length >= 3 && owner.toLowerCase().includes(user.toLowerCase())) bad.push("署名した人の名義にユーザー名が入っている");
  }
  return bad;
}

/** ★V242b: `keytool -printcert -jarfile` の出力から、署名した人（Signer #n）ごとの名義と SHA-256 の指紋を拾う（純関数） */
export function parsePrintcert(out: string): { owner: string | null; sha256: string | null }[] {
  const signers = out.split(/^Signer #\d+:/m).slice(1);
  return signers.map((s) => ({
    owner: /^\s*Owner:\s*(.+?)\s*$/m.exec(s)?.[1] ?? null,
    sha256: /^\s*SHA256:\s*([0-9A-F:]+)\s*$/im.exec(s)?.[1] ?? null,
  }));
}

/** ★V242b（レビュー F3）: `jarsigner -verify` の出力の問題（純関数）。自分で署名した鍵の「証明書の鎖」の警告だけは許す（Play のアップロード鍵は
 *  自分で署名したもの）。署名の無い項目・壊れた項目・期限切れの警告は止める（-strict は鎖の警告でも落ちるので使わない） */
export function jarVerifyProblems(status: number | null, out: string): string[] {
  const bad: string[] = [];
  if (status !== 0) bad.push(`jarsigner -verify の終了コード ${status}`);
  if (!/^jar verified\.\s*$/m.test(out)) bad.push("jarsigner -verify が jar verified を出さない");
  if (/unsigned entries|not signed|has expired|is not yet valid|not covered by the signature|invalid|tampered|modified/i.test(out.replace(/This jar contains entries whose certificate chain is invalid\. Reason: PKIX path building failed[^\n]*/g, ""))) bad.push("jarsigner -verify が警告を出した（署名の無い項目・期限・壊れた項目）");
  return bad;
}

/** ★V242b（レビュー R1）: aapt2 の xmltree で application に android:debuggable が真（純関数） */
export function xmlDebuggable(xmltree: string): boolean {
  return /:debuggable\([^)]*\)=(?:\(type 0x12\))?0x(?!0+\b)[0-9a-fA-F]+/.test(xmltree);
}

/** ★V242b（レビュー R3）: 控えた指紋との突き合わせ（純関数）。控えが無ければ見ない＝空。区切りと大小は問わない */
export function certMatches(expected: string | undefined, actual: string | null): boolean {
  if (!expected || !expected.trim()) return true;
  const n = (x: string) => x.replace(/[^0-9a-f]/gi, "").toUpperCase();
  return actual !== null && n(expected) === n(actual);
}

/** ★V242b: zip の項目の名前から、jar の署名（META-INF の .SF・.RSA・.DSA・.EC）があるか（純関数） */
export function hasJarSignature(entryNames: readonly string[]): boolean {
  return entryNames.some((n) => /^META-INF\/[^/]+\.(?:SF|RSA|DSA|EC)$/i.test(n));
}

/** ★V242b: android-aab が受け付けない印（確かめ画面の印・debug を Google Play に出さない） */
export const AAB_REFUSED_FLAGS = ["--devcheck", "--debug"];

/** 端末のときだけ、打った字を出さずにパスワードを聞く */
function askHidden(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let buf = "";
    const done = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      process.stderr.write("\n");
    };
    const onData = (chunk: string) => {
      for (const c of chunk) {
        if (c === "\r" || c === "\n") {
          done();
          resolve(buf);
          return;
        }
        if (c === "\u0003") {
          done();
          console.error("やめました");
          process.exit(130);
        }
        if (c === "\u007f" || c === "\b") buf = buf.slice(0, -1);
        else buf += c;
      }
    };
    stdin.on("data", onData);
  });
}

/** ★V242b: アップロード鍵のパスワード（環境変数か、端末のときだけ画面の問い）。端末でなければ、何を足すかだけ言って止まる（値は出さない） */
async function uploadKeyPass(confirm = false): Promise<string> {
  const v = process.env[UPLOAD_KEY.envPass];
  // ★V242b（レビュー F1）: 読んだら、この台本の環境から消す（env を指定しない子＝java -version・aapt2・readelf などに流さない）
  delete process.env[UPLOAD_KEY.envPass];
  if (v) return v;
  if (!process.stdin.isTTY) {
    console.error(`アップロード鍵のパスワードが無い: 環境変数 ${UPLOAD_KEY.envPass} に入れて走らせるか、端末から走らせて画面で打つ`);
    process.exit(1);
  }
  const p = await askHidden("アップロード鍵のパスワード（打った字は出ません）: ");
  if (!p) {
    console.error("パスワードが空です");
    process.exit(1);
  }
  if (confirm && (await askHidden("もう一度（確かめ）: ")) !== p) {
    console.error("2 回のパスワードが違います（何も作っていません）");
    process.exit(1);
  }
  if (confirm && p.length < 6) {
    console.error("パスワードは 6 文字以上（keytool の決まり）");
    process.exit(1);
  }
  return p;
}

/** ★V242b: jbr の道具の出力を英語にする（日本語の Windows では「jar が検証されました」「所有者:」になり、読めない） */
export const JBR_EN = ["-J-Duser.language=en", "-J-Duser.country=US"];

/** jbr の道具（keytool・jarsigner） */
function jbrTool(t: AndroidTools, n: "keytool" | "jarsigner"): string {
  return path.join(t.java, "bin", `${n}${process.platform === "win32" ? ".exe" : ""}`);
}

/** ★V242b: 子のプロセスへ渡す環境（ビルドの子＝パスワードを外す・署名の子＝パスワードだけ足す） */
export function envWithoutUploadPass(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const e = { ...env };
  delete e[UPLOAD_KEY.envPass];
  return e;
}

/** 実在すれば realpath（無ければそのまま） */
function realOrSelf(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
}

/** 鍵の場所を決める（リポジトリの中なら止める） */
function uploadKeystoreOrStop(): string {
  const raw = process.env[UPLOAD_KEY.envKeystore] ?? "";
  const ks = uploadKeystorePath();
  if (isUncPath(raw) || isUncPath(ks) || isUncPath(realOrSelf(ks))) {
    console.error(`アップロード鍵の場所がネットワークの書き方（\\\\…）になっている（${UPLOAD_KEY.envKeystore}）。この PC のドライブの場所を渡す`);
    process.exit(1);
  }
  if (insideRepo(ks)) {
    console.error(`アップロード鍵の場所がリポジトリの中を指している（${UPLOAD_KEY.envKeystore}）。リポジトリの外に置く`);
    process.exit(1);
  }
  return ks;
}

/** ★V242b (A-2): アップロード鍵を作る（作者が 1 回だけ）。もうあれば何もしない（上書きしない）。
 *  パスワードは環境変数か、この台本が隠した問いで 2 回聞く（レビュー F2: keytool に聞かせると、出力を受ける形では打った字が見えることがある）。
 *  keytool には作るときも指紋を出すときも :env で渡す */
async function androidUploadKey(): Promise<void> {
  const t = androidTools();
  const ks = uploadKeystoreOrStop();
  const shown = ks.startsWith(os.homedir()) ? `~${ks.slice(os.homedir().length).split(path.sep).join("/")}` : "（環境変数で渡した場所）";
  if (existsSync(ks)) {
    console.error(`アップロード鍵はもうある（${shown}）。上書きしないので何もしません`);
    process.exit(1);
  }
  const alias = uploadKeyAlias();
  const pass = await uploadKeyPass(true);
  mkdirSync(path.dirname(ks), { recursive: true });
  const kenv = { ...t.env, [UPLOAD_KEY.envPass]: pass };
  const a = [...JBR_EN, "-genkeypair", "-keystore", ks, "-storetype", "PKCS12", "-alias", alias, "-keyalg", "RSA", "-keysize", UPLOAD_KEY.keysize, "-validity", UPLOAD_KEY.validityDays, "-dname", UPLOAD_KEY.dname, "-storepass:env", UPLOAD_KEY.envPass, "-keypass:env", UPLOAD_KEY.envPass];
  const r = spawnSync(jbrTool(t, "keytool"), a, { env: kenv, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  if (r.status !== 0 || !existsSync(ks)) {
    console.error("アップロード鍵を作れなかった");
    process.exit(1);
  }
  // 証明書の SHA-256 の指紋（秘密ではない）
  const l = spawnSync(jbrTool(t, "keytool"), [...JBR_EN, "-list", "-v", "-keystore", ks, "-storetype", "PKCS12", "-alias", alias, "-storepass:env", UPLOAD_KEY.envPass], { env: kenv, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  const fp = /SHA256:\s*([0-9A-F:]+)/i.exec(l.stdout ?? "")?.[1] ?? "（読めなかった）";
  console.log(`アップロード鍵を作った: ${shown}（名義 ${UPLOAD_KEY.dname}・RSA ${UPLOAD_KEY.keysize}・${UPLOAD_KEY.validityDays} 日・別名 ${alias}）`);
  console.log(`  証明書の SHA-256 の指紋: ${fp}`);
  console.log(`  ★この指紋を控えてください。android-aab を走らせるときに ${UPLOAD_KEY.envCertSha256} に入れると、別の鍵で署名した AAB を止めます`);
  console.log("  ★鍵のファイルとパスワードを、別の所（パスワードの管理の道具・外の記録の媒体など）に控えてください。無くすと同じ鍵で上げられません");
  console.log("  ★鍵のファイルをリポジトリ・クラウドの共有・チャットに置かないでください");
}

/** ★V242b (A-3 ②): AAB の base（manifest は proto の形）を、Build-Tools の aapt2 が読める「proto の形の APK」に包み直す（純関数）。
 *  aapt2 は resources.pb がある zip を proto の形として読む＝dump badging・xmltree が APK と同じ形で出る（parseApkManifest をそのまま使える）。
 *  bundletool は Gradle のキャッシュに部品の jar（実行の入口が無い）しか無く、新しく取りに行かないので使わない */
export function aabProtoApk(entries: Iterable<{ name: string; data: Buffer }>): Buffer {
  const files: [string, Buffer, 0 | 8][] = [];
  for (const e of entries) {
    if (!e.name.startsWith("base/") || e.name.endsWith("/")) continue;
    const n = e.name.slice("base/".length);
    if (n === "manifest/AndroidManifest.xml") files.push(["AndroidManifest.xml", e.data, 8]);
    else if (n === "resources.pb" || n.startsWith("res/")) files.push([n, e.data, 8]);
  }
  if (!files.some(([n]) => n === "AndroidManifest.xml") || !files.some(([n]) => n === "resources.pb")) throw new Error("AAB の base に manifest か resources.pb が無い");
  return makeZip(files);
}

/** ★V242b: AAB の項目の名前から、libanimemo_lib.so が入っている ABI（純関数） */
export function aabNativeCode(entryNames: readonly string[]): string[] {
  return [...new Set(entryNames.map(soAbi).filter((x): x is string => !!x))];
}

/** ★V242b (A-1): release の AAB を組み、アップロード鍵で署名して確かめる（印なしだけ） */
async function buildAab(versionCode: string): Promise<void> {
  if (noGalleryOn()) console.log("★★ MA_NO_GALLERY=1: ギャラリーの入口を閉じた版を作る（できた物の名前に -nogallery が付く）。普通の版を作るなら環境変数を外す");
  const ngp = noGalleryEnvProblem();
  if (ngp) {
    console.error(ngp);
    process.exit(1);
  }
  const iapProblem = iapEnvProblem(); // ★V249a
  if (iapProblem) {
    console.error(iapProblem);
    process.exit(1);
  }
  if (iapOn()) console.log(`★★ MA_IAP=1: 課金ありの版を作る（Play Billing ${IAP_BILLING_VERSION}・できた物の名前に -iap が付く）`);
  // ★V242d (C-1): 鍵の場所とパスワードの確かめは、Android の道具を探すより前（道具の無い機械でも、鍵の場所の間違いとパスワードの無いことはすぐ分かる）
  const ks = uploadKeystoreOrStop();
  if (!existsSync(ks)) {
    console.error(`アップロード鍵が無い（先に \`npx tsx scripts/mobile_build.ts android-upload-key\`・または ${UPLOAD_KEY.envKeystore} で場所を渡す）`);
    process.exit(1);
  }
  const pass = await uploadKeyPass();
  const t = androidTools();
  describeTools(t);
  const gen = path.join(root, "src-tauri", "gen", "android");
  if (!existsSync(gen)) {
    console.error("src-tauri/gen/android が無い（先に android-init）");
    process.exit(1);
  }
  androidRecPrepare(gen, false); // ★V244t: 録音の許しの試しの足しが残っていたら始めない（配る版に入る）
  const icons = androidPostInit(gen);
  console.log(`アイコン: src-tauri/icons/android の ${icons.length} 個を res/ に入れた`);
  console.log(`android-extra（configChanges・MainActivity）: ${androidApplyExtra(gen)}`);
  // ビルドの子にはパスワードを渡さない・確かめ画面の印を必ず外す
  const env: NodeJS.ProcessEnv = { ...envWithoutUploadPass(t.env), CARGO_ENCODED_RUSTFLAGS: androidRustflags(), TAURI_MA_BUILD_NUMBER: versionCode };
  delete env.RUSTFLAGS;
  delete env.MEMOANIMA_MOBILE_DEVCHECK;
  delete env.TAURI_CONFIG; // ★V242b（レビュー R3）: 外から build.features で確かめ画面の印を入れさせない
  const cfgDir = mkdtempSync(path.join(os.tmpdir(), "memoanima-android-"));
  const cfg = path.join(cfgDir, "versioncode.json");
  writeFileSync(cfg, JSON.stringify({ bundle: { android: { versionCode: Number(versionCode) } } }));
  const a = ["tauri", "android", "build", "--ci", "--aab", "--config", cfg, "--target", "x86_64", "--target", "aarch64"];
  console.log(`== npx tauri android build --aab（release・versionCode ${versionCode}・x86_64＋aarch64・確かめ画面の印 なし・remap とリンクの指定は CARGO_ENCODED_RUSTFLAGS）==`);
  const started = Date.now();
  const status = runAndroid("npx", a, env);
  rmSync(cfgDir, { recursive: true, force: true });
  if (status !== 0) {
    console.error(`ビルドが失敗しました（終了コード ${status}）`);
    process.exit(1);
  }
  const built = newest(path.join(gen, "app", "build", "outputs", "bundle"), /\.aab$/, false);
  if (!built || statSync(built).mtimeMs < started) {
    console.error(built ? "できた AAB が古い（この回のビルドで作られていない）" : "できた AAB が見つからない");
    process.exit(1);
  }
  // Gradle が出した AAB に署名が無いこと（あれば、どこかの鍵で署名されている＝止める）
  if (hasJarSignature([...zipEntries(readFileSync(built))].map((e) => e.name))) {
    console.error("Gradle が出した AAB にもう署名がある（署名の設定がどこかにある＝止める）");
    process.exit(1);
  }
  const version = JSON.parse(readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8")).version as string;
  const dest = path.join(os.homedir(), "MemoAnima-aab");
  mkdirSync(dest, { recursive: true });
  const out = path.join(dest, `MemoAnima-${version}-vc${versionCode}${noGalleryOn() ? "-nogallery" : ""}${iapOn() ? "-iap" : ""}.aab`);
  rmSync(out, { force: true });
  const senv = { ...envWithoutUploadPass(t.env), [UPLOAD_KEY.envPass]: pass };
  const sg = spawnSync(
    jbrTool(t, "jarsigner"),
    ["-keystore", ks, "-storetype", "PKCS12", "-storepass:env", UPLOAD_KEY.envPass, "-keypass:env", UPLOAD_KEY.envPass, "-sigalg", "SHA256withRSA", "-digestalg", "SHA-256", "-signedjar", out, built, uploadKeyAlias()],
    { env: senv, encoding: "utf8" }
  );
  if (sg.status !== 0 || !existsSync(out)) {
    // jarsigner の出力にはパスワードは出ない（:env で渡す）。ホームだけ伏せて最後の数行
    const h = os.homedir();
    console.error(`${sg.stdout ?? ""}${sg.stderr ?? ""}`.split(h).join("~").split("\n").slice(-6).join("\n"));
    console.error("jarsigner で署名できなかった（パスワード・別名・鍵の場所を確かめる）");
    rmSync(out, { force: true });
    process.exit(1);
  }
  console.log(`できたもの: ~/${path.relative(os.homedir(), out).split(path.sep).join("/")}`);
  checkAab(t, out, versionCode, noGalleryOn(), iapOn());
}

/** ★V242b (A-3): できた AAB を確かめる（署名と名義・Manifest・.so の記号と 16KB・走査）。`android-aab-check` からも呼ぶ */
function checkAab(t: AndroidTools, aab: string, versionCode: string, noGallery = false, iap = false): void {
  const version = JSON.parse(readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8")).version as string;
  const env = envWithoutUploadPass(t.env);
  const buf = readFileSync(aab);
  const names = [...zipEntries(buf)].map((e) => e.name);
  console.log(`AAB: ${buf.length} バイト・SHA-256 ${createHash("sha256").update(buf).digest("hex")}・項目 ${names.length} 個`);
  // ① 署名
  const v = spawnSync(jbrTool(t, "jarsigner"), [...JBR_EN, "-verify", aab], { env, encoding: "utf8" });
  const vbad = jarVerifyProblems(v.status, `${v.stdout ?? ""}${v.stderr ?? ""}`);
  console.log(`  jarsigner -verify: ${vbad.length === 0 ? "○ jar verified（警告は自分で署名した鍵の鎖だけ）" : "✗"}`);
  const pc = spawnSync(jbrTool(t, "keytool"), [...JBR_EN, "-printcert", "-jarfile", aab], { env, encoding: "utf8" });
  const signers = parsePrintcert(pc.stdout ?? "");
  for (const s of signers) console.log(`  署名した人: ${s.owner ?? "（読めない）"}・証明書の SHA-256 の指紋 ${s.sha256 ?? "（読めない）"}`);
  const expectFp = process.env[UPLOAD_KEY.envCertSha256];
  const sbad = [
    ...vbad,
    ...(signers.length === 1 ? [] : [`署名した人が ${signers.length} 人（1 人であること）`]),
    ...checkSignerOwner(signers[0]?.owner ?? null),
    ...(certMatches(expectFp, signers[0]?.sha256 ?? null) ? [] : [`証明書の指紋が ${UPLOAD_KEY.envCertSha256} と違う（別の鍵で署名した）`]),
  ];
  console.log(`  控えた指紋との突き合わせ: ${expectFp ? (certMatches(expectFp, signers[0]?.sha256 ?? null) ? "○" : "✗") : `見ない（${UPLOAD_KEY.envCertSha256} が無い）`}`);
  if (sbad.length) {
    for (const b of sbad) console.error(`  ✗ ${b}`);
    process.exit(3);
  }
  // ② Manifest（AAB の base を proto の形の APK に包み直し、Build-Tools の aapt2 で読む）
  const tmp = mkdtempSync(path.join(os.tmpdir(), "memoanima-aab-"));
  let mf: ApkManifest;
  let dumpOk = false;
  let debuggable = true;
  let authScheme = false;
  let xmltreeText = "";
  try {
    const proto = path.join(tmp, "base-proto.apk");
    writeFileSync(proto, aabProtoApk(zipEntries(buf)));
    const bd = spawnSync(buildTool(t, "aapt2"), ["dump", "badging", proto], { encoding: "utf8", maxBuffer: 64 << 20 });
    const xt = spawnSync(buildTool(t, "aapt2"), ["dump", "xmltree", "--file", "AndroidManifest.xml", proto], { encoding: "utf8", maxBuffer: 64 << 20 });
    dumpOk = bd.status === 0 && xt.status === 0;
    mf = { ...parseApkManifest(bd.stdout ?? "", xt.stdout ?? ""), nativeCode: aabNativeCode(names) };
    debuggable = xmlDebuggable(xt.stdout ?? "");
    authScheme = xmlHasAuthScheme(xt.stdout ?? "");
    xmltreeText = xt.stdout ?? "";
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`  Manifest（aapt2 ${path.basename(t.buildTools)}・proto の形）: ${JSON.stringify(mf)}`);
  const minSdk = JSON.parse(readFileSync(path.join(root, "src-tauri", "tauri.android.conf.json"), "utf8")).bundle.android.minSdkVersion as number;
  const bad = [...checkApkManifest(mf, versionCode, version, minSdk), ...recPermProblems(mf.permissions, false)]; // ★V244t: 録音の許しのある AAB は断る
  if (!dumpOk) bad.push("aapt2 dump（proto の形）が失敗した");
  if (debuggable) bad.push("android:debuggable が真（debug の AAB は上げない）");
  if (bad.length) {
    for (const b of bad) console.error(`  ✗ ${b}`);
    process.exit(3);
  }
  // ③ .so の記号と 16KB
  checkSo(t, aab, minSdk);
  // ★V246 (A13): 配る版（AAB）にギャラリーの偽の行き先・根の証明書の足しが無いこと
  const galleryBadAab = noGallery
    ? [...noGalleryApkProblems([...zipEntries(readFileSync(aab))]), ...(authScheme ? ["入口を閉じた版の Manifest にログインの戻りの intent-filter（scheme com.arcana.memoanima）がある"] : [])]
    : galleryApkProblems([...zipEntries(readFileSync(aab))], false);
  console.log(`  ギャラリーの${noGallery ? "入口を閉じた版（MA_NO_GALLERY）" : "足し（配る版）"}: ${galleryBadAab.length ? "✗" : "○"}`);
  if (galleryBadAab.length) {
    for (const b of galleryBadAab) console.error(`  ✗ ${b}`);
    process.exit(3);
  }
  const formAab = noGallery ? "none" : iapForm(iap, false);
  const iapBadAab = iapApkProblems([...zipEntries(readFileSync(aab))], xmltreeText, mf.permissions, formAab); // ★V249a
  console.log(`  課金の足し（${formAab === "none" ? "課金なし" : "Play Billing"}）: ${iapBadAab.length ? "✗" : "○"}`);
  if (iapBadAab.length) {
    for (const b of iapBadAab) console.error(`  ✗ ${b}`);
    process.exit(3);
  }
  const jniBadAab = jniDexProblems([...zipEntries(readFileSync(aab))]);
  console.log(`  JNI から呼ぶ口と開くページの URL（dex）: ${jniBadAab.length ? "✗" : "○"}`);
  if (jniBadAab.length) {
    for (const b of jniBadAab) console.error(`  ✗ ${b}`);
    process.exit(3);
  }
  // ④ 走査（確かめ画面の目印は 0 件であること）
  if (!scanTarget(aab, false)) process.exit(2);
  console.log("画面のファイル（いまの dist-mobile・AAB の中で縮めて入る。android-aab-check を単独で走らせたときは、その AAB を組んだときの物とは限らない）:");
  if (!scanTarget(path.join(root, "dist-mobile"), false, DEVCHECK_JS_MARKERS, [PUBLIC_HANDLE(os.userInfo().username)])) process.exit(2);
  console.log("AAB の確かめ: ○");
}

async function main(): Promise<void> {
  const [cmd, arg] = args;
  const flag = (f: string) => args.includes(f);
  if (cmd === "ios-init") return iosInit();
  if (cmd === "ios") {
    if (!/^[1-9]\d{0,8}$/.test(arg ?? "")) {
      console.log("usage: npx tsx scripts/mobile_build.ts ios <ビルド番号> [--devcheck] [--sim]（番号は 1 以上の整数・上げるたびに 1 つ上げる）");
      process.exit(1);
    }
    return buildIos(arg, flag("--devcheck"), flag("--sim"));
  }
  if (cmd === "android-init") return androidInit();
  if (cmd === "android") {
    if (!/^[1-9]\d{0,8}$/.test(arg ?? "")) {
      console.log("usage: npx tsx scripts/mobile_build.ts android <versionCode> [--devcheck] [--debug]（1 以上の整数・上げるたびに 1 つ上げる）");
      process.exit(1);
    }
    return buildAndroid(arg, flag("--devcheck"), flag("--debug"));
  }
  if (cmd === "android-check" && arg && /^[1-9]\d{0,8}$/.test(args[2] ?? "")) {
    // できた APK を確かめ直す（ビルドし直さずに）: android-check <apk> <versionCode> [--devcheck] [--debug]
    const t = androidTools();
    return checkApk(t, path.resolve(arg), args[2], flag("--devcheck"), flag("--debug"), flag("--rec-perms"), flag("--no-gallery"), flag("--iap"));
  }
  // ★V242b: Google Play の AAB（release だけ・確かめ画面の印も debug も受け付けない）
  if (cmd === "android-upload-key") return await androidUploadKey();
  if (cmd === "android-aab") {
    const refused = AAB_REFUSED_FLAGS.filter(flag);
    if (refused.length) {
      console.error(`android-aab は ${refused.join("・")} を受け付けない（Google Play に上げるのは release の印なしだけ）`);
      process.exit(1);
    }
    if (process.env.MA_REC_TEST_PERMS !== undefined) {
      console.error("android-aab は MA_REC_TEST_PERMS を受け付けない（録音の許しの試しは確かめ画面の印のビルドだけ。Google Play に上げる AAB に録音の許しを入れない）");
      process.exit(1);
    }
    if (!/^[1-9]\d{0,8}$/.test(arg ?? "") || args.length !== 2) {
      console.log("usage: npx tsx scripts/mobile_build.ts android-aab <versionCode>（Google Play の versionCode・上げるたびに 1 つ上げる・最初は 1）");
      process.exit(1);
    }
    return buildAab(arg);
  }
  if (cmd === "android-aab-check" && arg && /^[1-9]\d{0,8}$/.test(args[2] ?? "")) {
    const t = androidTools();
    return checkAab(t, path.resolve(arg), args[2], flag("--no-gallery"), flag("--iap"));
  }
  if (cmd === "scan" && arg === "--selftest") process.exit(selftest() ? 0 : 1);
  if (cmd === "scan" && arg) {
    const t = path.resolve(arg);
    // .ipa と .app は Rust の目印・画面のフォルダ（dist-mobile）は画面の目印
    const front = statSync(t).isDirectory() && !t.endsWith(".app");
    // ★V244u: 配る版のつもりで走らせたときは、試しの物（UIBackgroundModes・マイクの試しの文・試しのネイティブ）が入っていないことも見る（.ipa・.app だけ）
    if (flag("--no-devcheck") && !front) {
      const trace = pipTraceProblems(t);
      for (const x of trace) console.error(`  ✗ ${x}`);
      if (trace.length) process.exit(3);
    }
    process.exit(scanTarget(t, flag("--devcheck") ? true : flag("--no-devcheck") ? false : null, front ? DEVCHECK_JS_MARKERS : DEVCHECK_MARKERS, front ? [PUBLIC_HANDLE(os.userInfo().username)] : []) ? 0 : 2);
  }
  console.log("usage: ios-init | ios <ビルド番号> [--devcheck] [--sim] | android-init | android <versionCode> [--devcheck] [--debug] | android-upload-key | android-aab <versionCode> | android-aab-check <aab> <versionCode> | scan <file|folder> [--devcheck|--no-devcheck] | scan --selftest");
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`止まりました: ${e instanceof Error ? e.message.split(os.homedir()).join("~") : "?"}`);
    process.exit(1);
  });
}
