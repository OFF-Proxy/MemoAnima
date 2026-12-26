// V236 (部C・A-161 の②・REQ_mobile_ui_v1.md §7 の「音声」): 描く画面の「その他」の［音声］から開く音声のシート。
//
// ★部品は今あるものだけ（確認の箱 openDialog・区切りのボタン mb-seg・つまみ input.mb-range・名前の欄の島 askName）。モックは無い。
// ★決まりは audioModel.ts（画面を持たない）: 曲は作業コピー（本物の core/bgmWork.ts）を［適用］でコアの口 applyBgmTrack へ・［やめる］は捨てるだけ。
//  効果音はコアの口をすぐ呼ぶ（取り消せる）。
// ★読める形式と門番は PC の直の道と同じ（mp3・wav・ogg／読む前に 64MiB／読んだあと 16MiB を超えたら確認）。動画と m4a は受けない。
//  このあと端末で音にできるか（デコード）を確かめ、できなければ付けない（PC はここで付けてしまうが、モバイルは鳴らせない曲を作品に入れない）。
// ★試し再生は、消音のスイッチに関係なく鳴らす（ios/audioSession.ts）。シートを閉じる・裏に回るときは止める。
// ★波形は曲を 1 本で出す（拡大しない）。鳴らす区間の外を暗くし、始まりと終わりのつまみを指で動かす。色は mobile.css の変数だけ。
// ★記録に名前・パス・中身を書かない（W-10）。
import "../io.css";
import { t } from "../../i18n";
import { mt } from "../i18n";
import { h, btn, txt, icon } from "../ui/dom";
import { openDialog, toast } from "../ui/dialogs";
import { askName } from "../ui/nameDialog";
import { io, dropTooBig } from "../library/ioSheets";
import { ioLock } from "../../mobile/io/ioLock";
import { IoRefusal } from "../../mobile/ioPort";
import { bgmPlaybackRate, decodeAudio, ensureAudioRunning, getAudioCtx } from "../../editor/audio";
import { FPS_TABLE, type SeTrack } from "../../editor/model";
import { playbackSession, onAudioReset, resetSharedAudio } from "../ios/audioSession";
import { AudioSheetModel, audioGate, type AudioCore, type AudioPicked } from "./audioModel";

/** シートが描く画面に頼むこと（コアの口＋音を鳴らす・止める・効果音の組み直しの知らせ） */
export interface AudioSheetHost extends AudioCore {
  /** 効果音を 1 回鳴らす（試聴） */
  fireSe(se: SeTrack): void;
  /** 鳴っている効果音を止める */
  stopSe(): void;
  /** 効果音が変わったとき（取り消し・やり直しを含む）に呼んでもらう口。閉じたら null */
  setSeRefresh(f: (() => void) | null): void;
  log(line: string): void;
}

/** 区切りのボタン（設定の画面と同じ見た目） */
function seg<T extends string>(name: string, items: { label: string; value: T }[], get: () => T, set: (v: T) => void): HTMLElement {
  const el = h("div", "mb-seg mb-io-seg");
  el.setAttribute("role", "radiogroup");
  el.ariaLabel = name;
  const draw = () =>
    el.replaceChildren(
      ...items.map((it) => {
        const on = it.value === get();
        const b = btn(`mb-seg-item${on ? " mb-on" : ""}`, it.label, () => {
          if (on) return;
          set(it.value);
          draw();
        }, txt("", it.label));
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", on ? "true" : "false");
        return b;
      })
    );
  draw();
  return el;
}

/** つまみ（数字つき）。動かしている間は live・離したら commit */
function slider(label: string, value: number, live: (v: number) => void, commit?: () => void, down?: () => void): HTMLElement {
  const input = document.createElement("input");
  input.type = "range";
  input.min = "0";
  input.max = "100";
  input.value = String(value);
  input.className = "mb-range";
  input.ariaLabel = label;
  const num = txt("mb-range-num mb-num", `${input.value}%`);
  input.addEventListener("pointerdown", () => down?.());
  input.addEventListener("input", () => {
    num.textContent = `${input.value}%`;
    live(Number(input.value));
  });
  input.addEventListener("change", () => commit?.());
  return h("div", "mb-au-range", input, num);
}

/** ★音のファイルを 1 つ選んで読む（門番 → 読む → 16MiB の確認 → 端末で音にできるか）。やめた・断ったら null */
export async function pickAudio(log: (line: string) => void): Promise<{ picked: AudioPicked; buffer: AudioBuffer } | null> {
  const release = ioLock.acquire("import");
  if (!release) {
    toast(mt("mb.io.busy.msg"));
    return null;
  }
  const port = io();
  let picked: AudioPicked | null = null;
  let tags: string[] = [];
  try {
    let got;
    try {
      got = await port.pick("audio", false);
    } finally {
      resetSharedAudio("picker"); // ★V245v (A-267): 選ぶ画面から戻った（このあとの［試す］は新しい AudioContext で鳴る）
    }
    const items = dropTooBig(got);
    tags = items.map((i) => i.tag);
    const it = items[0];
    if (!it) return null;
    const sn = await port.sniff(it.tag);
    const g = audioGate(sn.kind, sn.size);
    if (!g.ok) {
      log(`[V236] audio refused ${g.why}`);
      toast(g.why === "tooLarge" ? t("ed.audio.tooLarge.toast", { mb: g.mb }) : mt("mb.audio.unsupported.toast"));
      return null;
    }
    const bytes = await port.readAll(it.tag, sn.size);
    if (g.warn) {
      const r = await openDialog<boolean>({
        title: t("ed.audio.panel.label"),
        titleIcon: "warn",
        body: [t("ed.audio.largeWarn.msg", { mb: g.mb })],
        buttons: [
          { label: t("common.yes.btn"), value: true, kind: "go" },
          { label: t("common.no.btn"), value: false },
        ],
        dismiss: false,
      });
      if (!r.value) return null;
    }
    picked = { bytes, mime: g.mime, name: it.name };
  } catch (e) {
    log(`[V236] audio pick refused ${e instanceof IoRefusal ? e.code : "error"}`);
    toast(mt("mb.io.failed.msg"));
    return null;
  } finally {
    for (const tag of tags) await port.discard(tag).catch(() => undefined);
    release();
  }
  try {
    const buffer = await decodeAudio(picked.bytes);
    log(`[V236] audio read ok mime=${picked.mime}`);
    return { picked, buffer };
  } catch {
    log(`[V236] audio decode failed mime=${picked.mime}`);
    toast(t("ed.audio.decodeFailed.toast"));
    return null;
  }
}

/** 色（mobile.css の変数）を読む。変数が無ければ、その要素の文字の色（色を TS に直に書かない） */
function cssVar(el: Element, name: string): string {
  const cs = getComputedStyle(el);
  return cs.getPropertyValue(name).trim() || cs.color;
}

/** ★音声のシート */
export async function openAudioSheet(host: AudioSheetHost): Promise<void> {
  const model = new AudioSheetModel(host);
  const w = model.w;
  let buffer: AudioBuffer | null = null;
  let node: AudioBufferSourceNode | null = null;
  let gain: GainNode | null = null;
  // ★V241k (D-M3-39・A-206): 鳴っている所（PC の音のパネルの再生ヘッドと同じ＝頭出しから終わりまで・止めると消える）。
  //  t0＝鳴らし始めた AudioContext の時刻・ts と te＝鳴らす区間（秒）・rate＝速さ
  let head: { ctx: AudioContext; t0: number; ts: number; te: number; rate: number } | null = null;
  let headRaf = 0;
  const headPos = (): number | null => (head ? Math.min(head.te, head.ts + Math.max(0, head.ctx.currentTime - head.t0) * head.rate) : null);
  let closed = false;

  const bgmBox = h("div", "mb-au-box");
  const seBox = h("div", "mb-au-box");

  // ---------------- 試し再生 ----------------
  const trialOn = () => node != null;
  const stopTrial = () => {
    const n = node;
    node = null;
    if (n) {
      n.onended = null;
      try {
        n.stop();
      } catch {
        /* もう止まっている */
      }
      n.disconnect();
    }
    gain?.disconnect();
    gain = null;
    head = null;
    cancelAnimationFrame(headRaf);
    drawWave(); // ★V241k: 線を消す
    playbackSession(false);
    paintTrial();
  };
  const startTrial = async () => {
    stopTrial();
    const buf = buffer;
    if (!buf) return;
    playbackSession(true);
    let ctx = getAudioCtx();
    try {
      ctx = await ensureAudioRunning(ctx);
    } catch {
      /* 鳴らせない環境は、そのまま（無音） */
    }
    if (closed || buffer !== buf) {
      playbackSession(false);
      return;
    }
    const { ts, te } = model.trim(buf.duration);
    if (!(te > ts)) {
      playbackSession(false);
      return;
    }
    const n = ctx.createBufferSource();
    n.buffer = buf;
    n.playbackRate.value = bgmPlaybackRate(host.speedIndex(), w.baseSpeedIndex);
    const g = ctx.createGain();
    g.gain.value = w.muted ? 0 : w.volume;
    n.connect(g);
    g.connect(ctx.destination);
    n.onended = () => {
      if (node === n) stopTrial();
    };
    node = n;
    gain = g;
    n.start(0, ts, te - ts);
    // ★V241k (D-M3-39): 鳴っている所の線を、止まるまで毎こま描く
    head = { ctx, t0: ctx.currentTime, ts, te, rate: n.playbackRate.value };
    const tick = () => {
      if (node !== n || closed) return;
      drawWave();
      headRaf = requestAnimationFrame(tick);
    };
    headRaf = requestAnimationFrame(tick);
    paintTrial();
  };
  let trialBtn: HTMLElement | null = null;
  const paintTrial = () => {
    if (!trialBtn) return;
    const on = trialOn();
    const label = on ? t("ed.audio.trial.stop.btn") : t("ed.audio.trial.play.btn");
    trialBtn.replaceChildren(icon(on ? "pause" : "play", 18), txt("", label));
    trialBtn.ariaLabel = label;
  };

  // ★V241k (A-212 の E-5): 効果音の［聞く］は、鳴り終わったら口を戻す（シートを閉じるまで "playback" のままにすると、ほかのアプリの音楽が止まったままになる）。
  //  長さは効果音を読んで数える（読めなければ 3 秒）。曲を試しに鳴らしている間は戻さない（止めたときに戻る）
  let listenTimer: number | null = null;
  let listenGen = 0;
  const listenEnd = (se: SeTrack) => {
    const gen = ++listenGen;
    const done = (sec: number) => {
      if (gen !== listenGen) return;
      if (listenTimer != null) window.clearTimeout(listenTimer);
      listenTimer = window.setTimeout(() => {
        listenTimer = null;
        if (gen === listenGen && !closed && !trialOn()) playbackSession(false);
      }, Math.max(0, sec) * 1000 + 300);
    };
    void decodeAudio(se.data).then((b) => done(b.duration), () => done(3));
  };
  // ★V241k (A-212): 共有の AudioContext を作り直す前に、試しの曲と効果音を止める
  const unReset = onAudioReset(() => {
    stopTrial();
    host.stopSe();
  });

  // ---------------- 波形 ----------------
  let wave: HTMLCanvasElement | null = null;
  let peaks: Float32Array | null = null;
  const buildPeaks = (cols: number) => {
    if (!buffer) return;
    const ch = buffer.getChannelData(0);
    const out = new Float32Array(cols * 2);
    const per = ch.length / cols;
    for (let x = 0; x < cols; x++) {
      const s0 = Math.floor(x * per);
      const s1 = Math.max(s0 + 1, Math.floor((x + 1) * per));
      const step = Math.max(1, Math.floor((s1 - s0) / 64));
      let mn = 1;
      let mx = -1;
      for (let s = s0; s < s1 && s < ch.length; s += step) {
        const v = ch[s];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      out[x * 2] = mn;
      out[x * 2 + 1] = mx;
    }
    peaks = out;
  };
  const drawWave = () => {
    const cv = wave;
    if (!cv || !buffer) return;
    const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
    const cssW = Math.max(1, Math.round(cv.clientWidth));
    const cssH = Math.max(1, Math.round(cv.clientHeight));
    if (cv.width !== cssW * dpr || cv.height !== cssH * dpr || !peaks) {
      cv.width = cssW * dpr;
      cv.height = cssH * dpr;
      buildPeaks(cv.width);
    }
    const cx = cv.getContext("2d");
    if (!cx || !peaks) return;
    const W = cv.width;
    const H = cv.height;
    const dur = buffer.duration;
    const { ts, te } = model.trim(dur);
    const xOf = (sec: number) => (dur > 0 ? (sec / dur) * W : 0);
    cx.clearRect(0, 0, W, H);
    cx.strokeStyle = cssVar(cv, "--blue");
    cx.lineWidth = 1;
    cx.beginPath();
    const mid = H / 2;
    const amp = H / 2 - 2 * dpr;
    for (let x = 0; x < W; x++) {
      cx.moveTo(x + 0.5, mid - peaks[x * 2 + 1] * amp);
      cx.lineTo(x + 0.5, mid - peaks[x * 2] * amp + 1);
    }
    cx.stroke();
    // 鳴らす区間の外を暗く
    cx.fillStyle = cssVar(cv, "--ink");
    cx.globalAlpha = 0.28;
    cx.fillRect(0, 0, xOf(ts), H);
    cx.fillRect(xOf(te), 0, W - xOf(te), H);
    cx.globalAlpha = 1;
    // つまみ（始まり＝橙・終わり＝赤）
    const knob = (sec: number, color: string) => {
      const x = Math.max(dpr, Math.min(W - dpr, xOf(sec)));
      cx.fillStyle = color;
      cx.fillRect(x - dpr, 0, 2 * dpr, H);
      cx.fillRect(x - 6 * dpr, 0, 12 * dpr, 10 * dpr);
      cx.fillRect(x - 6 * dpr, H - 10 * dpr, 12 * dpr, 10 * dpr);
    };
    knob(ts, cssVar(cv, "--orange"));
    knob(te, cssVar(cv, "--red"));
    // ★V241k (D-M3-39): 鳴っている所（PC と同じ色・太さ 2）
    const pos = headPos();
    if (pos != null) {
      const x = Math.max(dpr, Math.min(W - dpr, xOf(pos)));
      cx.fillStyle = cssVar(cv, "--playhead");
      cx.fillRect(x - dpr, 0, 2 * dpr, H);
    }
  };
  let startIn: HTMLInputElement | null = null;
  let endIn: HTMLInputElement | null = null;
  const syncTrim = () => {
    const tx = model.trimTexts();
    if (startIn) startIn.value = tx.start;
    if (endIn) endIn.value = tx.end;
    drawWave();
  };
  const bindWave = (cv: HTMLCanvasElement) => {
    let which: "start" | "end" | null = null;
    let pid: number | null = null;
    const secAt = (e: PointerEvent) => {
      const r = cv.getBoundingClientRect();
      const f = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
      return f * (buffer?.duration ?? 0);
    };
    cv.addEventListener("pointerdown", (e) => {
      if (!buffer || pid != null) return;
      const sec = secAt(e);
      const { ts, te } = model.trim(buffer.duration);
      // 近い方のつまみを動かす（波形のどこを押してもよい）
      which = Math.abs(sec - ts) <= Math.abs(sec - te) ? "start" : "end";
      pid = e.pointerId;
      try {
        cv.setPointerCapture(e.pointerId);
      } catch {
        /* 捕まえられなくても続ける */
      }
      e.preventDefault();
    });
    cv.addEventListener("pointermove", (e) => {
      if (!buffer || pid !== e.pointerId || !which) return;
      const sec = secAt(e);
      if (which === "start") model.dragStart(Math.min(sec, Math.max(0, buffer.duration - 0.05)));
      else model.dragEnd(sec);
      syncTrim();
    });
    const up = (e: PointerEvent) => {
      if (pid !== e.pointerId) return;
      pid = null;
      which = null;
      if (trialOn()) void startTrial(); // 区間を変えたら、新しい区間で鳴らし直す
    };
    cv.addEventListener("pointerup", up);
    cv.addEventListener("pointercancel", up);
  };

  // ---------------- 曲（BGM） ----------------
  const loadBgm = async () => {
    stopTrial();
    const r = await pickAudio(host.log);
    if (!r || closed) return;
    model.loadBgm(r.picked);
    buffer = r.buffer;
    peaks = null;
    renderBgm();
  };
  const statusText = (): string => {
    const baseFps = FPS_TABLE[w.baseSpeedIndex] ?? FPS_TABLE[host.speedIndex()] ?? 8;
    if (!model.hasSound()) return t("ed.audio.status.none.label");
    if (w.source === "kwz") return t("ed.audio.status.kwz.label", { fps: baseFps });
    return w.name ? t("ed.audio.status.replacedName.label", { name: w.name, fps: baseFps }) : t("ed.audio.status.replaced.label", { fps: baseFps });
  };
  const numField = (label: string, set: (text: string) => void): HTMLInputElement => {
    const el = document.createElement("input");
    el.type = "number";
    el.inputMode = "decimal";
    el.min = "0";
    el.step = "0.001";
    el.className = "mb-io-num mb-au-num mb-num";
    el.ariaLabel = label;
    el.addEventListener("change", () => {
      set(el.value);
      syncTrim();
      if (trialOn()) void startTrial();
    });
    return el;
  };
  function renderBgm(): void {
    wave = null;
    trialBtn = null;
    startIn = endIn = null;
    const head = h("div", "mb-au-head", txt("mb-io-label", "BGM"), txt("mb-io-hint mb-au-status", statusText()));
    if (!model.hasSound()) {
      stopTrial();
      bgmBox.replaceChildren(head, btn("mb-dlg-btn mb-plain mb-au-btn", mt("mb.audio.load.btn"), () => void loadBgm(), icon("import", 18), txt("", mt("mb.audio.load.btn"))));
      return;
    }
    const cv = document.createElement("canvas");
    cv.className = "mb-au-wave";
    cv.setAttribute("role", "img");
    cv.ariaLabel = `${t("ed.audio.trimStart.label")} / ${t("ed.audio.trimEnd.label")}`;
    wave = cv;
    bindWave(cv);
    startIn = numField(t("ed.audio.trimStart.label"), (s) => model.trimStartText(s));
    endIn = numField(t("ed.audio.trimEnd.label"), (s) => {
      if (model.trimEndText(s)) toast(t("ed.audio.trimEndInvalid.toast"));
    });
    endIn.placeholder = t("ed.audio.trimEnd.placeholder");
    trialBtn = btn("mb-dlg-btn mb-plain mb-au-btn", t("ed.audio.trial.play.btn"), () => {
      if (trialOn()) stopTrial();
      else void startTrial();
    });
    const sec = () => txt("mb-au-unit", t("ed.audio.trim.sec.label"));
    bgmBox.replaceChildren(
      head,
      cv,
      h("div", "mb-au-line", txt("mb-au-cap", t("ed.audio.trimStart.label")), startIn, sec(), txt("mb-au-cap", t("ed.audio.trimEnd.label")), endIn, sec()),
      h(
        "div",
        "mb-au-line",
        txt("mb-au-cap", t("ed.audio.volume.label")),
        slider(t("ed.audio.volume.label"), model.volumePct(), (v) => {
          model.setVolumePct(v);
          if (gain) gain.gain.value = w.muted ? 0 : w.volume;
        })
      ),
      h(
        "div",
        "mb-io-row",
        txt("mb-io-label", t("ed.audio.mute.label")),
        seg(t("ed.audio.mute.label"), [{ label: mt("mb.io.on.btn"), value: "on" }, { label: mt("mb.io.off.btn"), value: "off" }], () => (w.muted ? "on" : "off"), (v) => {
          model.setMuted(v === "on");
          if (gain) gain.gain.value = w.muted ? 0 : w.volume;
        })
      ),
      h(
        "div",
        "mb-io-row",
        txt("mb-io-label", t("export.syncMode.label")),
        seg(t("export.syncMode.label"), [{ label: t("export.syncMode.audioToAnim.btn"), value: "audioToAnim" }, { label: t("export.syncMode.animToAudio.btn"), value: "animToAudio" }], () => w.syncMode, (v) => model.setSyncMode(v))
      ),
      h(
        "div",
        "mb-au-line",
        trialBtn,
        btn("mb-dlg-btn mb-plain mb-au-btn", t("ed.audio.replace.btn"), () => void loadBgm(), icon("import", 18), txt("", t("ed.audio.replace.btn"))),
        btn("mb-dlg-btn mb-plain mb-au-btn", t("ed.audio.delete.btn"), () => {
          stopTrial();
          model.deleteBgm();
          buffer = null;
          peaks = null;
          renderBgm();
        }, icon("trash", 18), txt("", t("ed.audio.delete.btn")))
      )
    );
    paintTrial();
    syncTrim();
    // 箱が画面に入ってから幅が決まる＝次の描画でもう一度
    requestAnimationFrame(() => drawWave());
  }

  // ---------------- 効果音（SE） ----------------
  const addSe = async () => {
    const r = await pickAudio(host.log);
    if (!r || closed) return;
    model.seAdd(r.picked);
  };
  function renderSe(): void {
    const sel = host.selectedFrames();
    const target = sel.length > 1 ? t("ed.audio.se.targetRange.hint", { from: sel[0] + 1, to: sel[sel.length - 1] + 1, count: sel.length }) : t("ed.audio.se.target.hint", { frame: host.frameIndex() + 1 });
    const rows = host.seTracks().map((se) => {
      const placed = model.sePlacedAll(se.id);
      const name = btn("mb-au-se-name", `${t("ed.audio.se.rename.msg")}: ${se.name}`, () => {
        void askName({ title: mt("mb.layer.rename.btn"), label: t("ed.audio.se.rename.msg"), value: se.name, okLabel: mt("mb.rename.ok.btn") }).then((v) => {
          if (!closed && host.seTracks().includes(se)) model.seRename(se.id, v);
        });
      }, icon("audio", 18), txt("mb-au-se-nm", se.name));
      const placeLabel = placed ? t("ed.audio.se.placeActive.btn") : t("ed.audio.se.place.btn");
      return h(
        "div",
        "mb-au-se-row",
        name,
        slider(t("ed.audio.se.volume.title"), Math.round(se.volume * 100), (v) => model.seVolumeInput(se, v), () => model.seVolumeCommit(se), () => model.seVolumeDown(se)),
        h(
          "div",
          "mb-au-line",
          btn(`mb-dlg-btn mb-plain mb-au-btn${se.muted ? " mb-on" : ""}`, t("ed.audio.se.mute.title"), () => model.seToggleMute(se.id), icon("sound-off", 18), txt("", t("ed.audio.se.mute.title"))),
          btn("mb-dlg-btn mb-plain mb-au-btn", t("ed.audio.se.listen.title"), () => {
            playbackSession(true);
            host.fireSe(se);
            listenEnd(se);
          }, icon("listen", 18), txt("", t("ed.audio.se.listen.title"))),
          btn(`mb-dlg-btn mb-plain mb-au-btn${placed ? " mb-on" : ""}`, placeLabel, () => model.seTogglePlace(se.id), icon("pin", 18), txt("", placeLabel)),
          btn("mb-dlg-btn mb-plain mb-au-btn", t("ed.audio.se.delete.title"), () => model.seDelete(se.id), icon("trash", 18), txt("", t("ed.audio.delete.btn")))
        )
      );
    });
    for (const r of rows) {
      const m = r.querySelector(".mb-au-btn.mb-on");
      m?.setAttribute("aria-pressed", "true");
    }
    seBox.replaceChildren(
      h("div", "mb-au-head", txt("mb-io-label", t("ed.audio.se.head.label")), txt("mb-io-hint mb-au-status", target)),
      ...rows,
      btn("mb-dlg-btn mb-plain mb-au-btn", mt("mb.audio.se.add.btn"), () => void addSe(), icon("add", 18), txt("", mt("mb.audio.se.add.btn")))
    );
  }

  // 裏に回ったら音を止める
  const onHide = () => {
    if (document.visibilityState !== "visible") {
      stopTrial();
      host.stopSe();
    }
  };
  document.addEventListener("visibilitychange", onHide);
  host.setSeRefresh(() => {
    if (!closed) renderSe();
  });
  renderBgm();
  renderSe();
  // 今の曲の波形（デコードは待たせずに・できたら描く）
  if (w.bytes) {
    const bytes = w.bytes;
    void decodeAudio(bytes).then(
      (b) => {
        if (closed || w.bytes !== bytes) return;
        buffer = b;
        peaks = null;
        drawWave();
      },
      () => {
        if (!closed) toast(t("ed.audio.waveDecodeFailed.toast"));
      }
    );
  }
  const r = await openDialog<"apply" | "cancel">({
    title: t("ed.audio.panel.label"),
    titleIcon: "audio",
    cls: "mb-io-sheet mb-au-sheet",
    body: [bgmBox, seBox],
    buttons: [
      { label: t("ed.audio.apply.btn"), value: "apply", kind: "go", iconId: "check" },
      { label: t("common.cancel.btn"), value: "cancel" },
    ],
  });
  closed = true;
  unReset();
  if (listenTimer != null) window.clearTimeout(listenTimer);
  stopTrial();
  host.stopSe();
  playbackSession(false);
  host.setSeRefresh(null);
  document.removeEventListener("visibilitychange", onHide);
  if (r.value === "apply") {
    model.apply();
    host.log("[V236] audio applied");
  }
}
