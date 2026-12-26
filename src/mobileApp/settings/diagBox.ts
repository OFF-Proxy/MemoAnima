// ★V245w (A-268): 設定の「このアプリについて」の［動作の記録］の箱。説明 → ［共有する］［ファイルに保存］（Android）［やめる］。
//  記録のファイルは Rust が一時の場所に作り、今ある共有と保存の口へ渡すだけ（アプリからは通信しない）。
import { t } from "../../i18n";
import { mt } from "../i18n";
import { openDialog, toast } from "../ui/dialogs";
import { ioLock } from "../../mobile/io/ioLock";
import type { Anchor } from "../../mobile/ioPort";
import { resetSharedAudio } from "../ios/audioSession";
import { diag, diagBoxEnv, exportName, exportLog } from "./diag";

export async function diagLogBox(): Promise<void> {
  let anchor: Anchor | undefined;
  const r = await openDialog<"share" | "save" | "cancel">({
    title: mt("mb.set.about.diag.title"),
    body: [mt("mb.set.diag.msg")],
    buttons: [
      { label: mt("mb.io.share.btn"), value: "share", kind: "go", iconId: "post" },
      ...(diagBoxEnv()?.android ? [{ label: mt("mb.io.save.btn"), value: "save" as const, iconId: "save" as const }] : []),
      { label: t("export.close.cancel.btn"), value: "cancel" },
    ],
    dismiss: "cancel",
    onReady: (_close, box) => {
      const b = box.querySelector(".mb-dlg-btn.mb-go");
      b?.addEventListener("pointerdown", () => {
        const rc = b.getBoundingClientRect();
        anchor = { x: rc.left, y: rc.top, w: rc.width, h: rc.height };
      });
    },
  });
  if (r.value === "cancel") return;
  const release = ioLock.acquire("export");
  if (!release) {
    toast(mt("mb.io.busy.msg"));
    return;
  }
  try {
    const tag = await exportLog(exportName(new Date()));
    const port = await diagBoxEnv()!.io();
    const res = r.value === "share" ? await port.share(tag, anchor) : await port.saveAs(tag);
    if (res === "failed") toast(mt("mb.io.failed.msg"));
    else if (res === "saved") toast(mt("mb.io.saved.msg"));
  } catch {
    diag("[io] log export refused");
    toast(mt("mb.io.failed.msg"));
  } finally {
    release();
    resetSharedAudio("picker"); // 共有・保存の画面から戻った
  }
}
