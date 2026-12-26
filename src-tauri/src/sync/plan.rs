//! V247b 部B-4: 作品ごとの手を決める純関数（REQ_sync_p_v1 §2-2・§5・§6-2・§6-3）。
//! ★手元を上書きしてよいのは、手元のハッシュが状態の「最後に同期した中身」と同じときだけ（違えば両方残すへ）。
//! ★サーバーの版が小さくなった（前の時点に戻した）ときは、手元が同じままでも上書きしない・ゴミ箱へ移さない（V257a 部E）。
use super::state::{Base, Remote};

#[derive(Debug, Clone, PartialEq)]
pub struct Local {
    pub album: String,
    pub title: String,
    pub sha: String,
    /// "pv6"・"pv5"・それ以外は同期しない
    pub format: String,
}

#[derive(Debug, Clone)]
pub struct Input {
    pub local: Option<Local>,
    pub base: Option<Base>,
    pub remote: Option<Remote>,
    pub trashed: bool,
    /// この作品のアルバム（手元→最後の同期→サーバーの順で見た名前）が同期しないアルバム
    pub excluded: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    Nothing,
    Excluded,
    Unsupported,
    /// 手元の中身を送る（新しい作品は base_rev 0）
    Upload { base_rev: u32 },
    /// 名前とアルバムだけ送る（中身は同じ塊）
    SendNames { base_rev: u32 },
    /// サーバーの今の版を受け取る（手元があれば上書き・無ければ新しく置く）
    Download,
    /// 手元とサーバーの中身を比べる（同じなら同期済み・違えば両方残す）
    Reconcile,
    /// サーバーで消された → 手元をゴミ箱へ
    ToTrash,
    /// サーバーで消されたが手元は直した → 手元を新しい作品として残す
    KeepAsNew,
    /// 手元で消した → サーバーの削除を頼む
    DeleteRemote { base_rev: u32 },
    /// ゴミ箱から戻した → サーバーの復元を頼む
    RestoreRemote,
    /// 両方で消えた（状態に印だけ残す）
    MarkTrashed,
    /// 状態から忘れる
    Forget,
    /// 版は同じだが `updated_at` が違う: 目録の塊の並びを比べてから、手を決め直す
    Recheck,
}

pub fn syncable(format: &str) -> bool {
    format == "pv6" || format == "pv5"
}

/// 覚えている `updated_at` より古い（サーバーが前の時点に戻った）。時刻の字は、時刻の順に並ぶ形（欄の無い状態は、見ない）
fn older(b: &Base, r: &Remote) -> bool {
    !b.updated_at.is_empty() && r.updated_at < b.updated_at
}

/// 覚えている `updated_at` と違う。消す・戻すでも変わるので、これだけでは中身が別と決めない（欄の無い状態は、見ない）
fn touched(b: &Base, r: &Remote) -> bool {
    !b.updated_at.is_empty() && r.updated_at != b.updated_at
}

fn renamed(l: &Local, b: &Base) -> bool {
    l.album != b.album || l.title != b.title
}

pub fn plan_one(i: &Input) -> Action {
    if i.local.as_ref().is_some_and(|l| !syncable(&l.format)) {
        return Action::Unsupported;
    }
    if i.excluded {
        return Action::Excluded;
    }
    let r_bad = i.remote.as_ref().is_some_and(|r| !r.deleted && !syncable(&r.format));
    if r_bad {
        return Action::Unsupported;
    }
    match (&i.local, &i.base, &i.remote) {
        (None, None, None) => Action::Nothing,
        (Some(_), None, None) | (Some(_), Some(_), None) => Action::Upload { base_rev: 0 },
        (Some(_), None, Some(_)) => Action::Reconcile,
        (Some(l), Some(b), Some(r)) => {
            // 「消された」が、覚えている時より前の時刻: 消したあとに戻した物を、サーバーが忘れた
            if r.rev < b.rev || (r.deleted && older(b, r)) {
                // サーバーが前の時点に戻った: 手元の方が新しいかもしれないので、比べて残す
                if r.deleted {
                    Action::KeepAsNew
                } else {
                    Action::Reconcile
                }
            } else if r.rev == b.rev && touched(b, r) {
                Action::Recheck
            } else if r.deleted {
                if i.trashed {
                    Action::RestoreRemote
                } else if l.sha == b.sha {
                    Action::ToTrash
                } else {
                    Action::KeepAsNew
                }
            } else if r.rev == b.rev {
                if l.sha != b.sha {
                    Action::Upload { base_rev: r.rev }
                } else if renamed(l, b) {
                    Action::SendNames { base_rev: r.rev }
                } else {
                    Action::Nothing
                }
            } else if l.sha == b.sha {
                Action::Download
            } else {
                Action::Reconcile
            }
        }
        (None, None, Some(r)) => {
            if r.deleted {
                Action::Nothing
            } else {
                Action::Download
            }
        }
        (None, Some(_), None) => Action::Forget,
        (None, Some(b), Some(r)) => {
            if r.deleted {
                if i.trashed {
                    Action::Nothing
                } else {
                    Action::MarkTrashed
                }
            } else if i.trashed || r.rev != b.rev {
                // ほかの端末で戻した・直した → 受け取る（消さない）
                Action::Download
            } else if touched(b, r) {
                // 同じ版で中身が別かもしれない作品は、消すと決める前に比べる
                Action::Recheck
            } else {
                Action::DeleteRemote { base_rev: r.rev }
            }
        }
    }
}
