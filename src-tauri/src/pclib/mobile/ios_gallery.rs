//! V245 (M-5・要件 docs/REQ_mobile_m5_gallery.md §6・部B/C): アプリの中のギャラリーの iOS のネイティブ（`ios-extra/MAGallery.m`）が呼ぶ Rust の口。
//!
//! ★ここにあるのは 1 つだけ: 投稿用に「渡す予定」にした作品（`outWork` が作った書き出しの名札）の、終えたファイルの場所。
//!  ネイティブはそれを 4MiB ずつ読んでギャラリーの投稿画面へ渡す（`handover`）。名札は形を確かめ、書き出しの一時の場所の中だけを見る
//!  （リンクは断る＝iotmp::out_finished）。パスは JS にもギャラリーのページにも返らない（返るのはネイティブの中だけ）。
//! ★ギャラリーから受け取った作品は、これまでの出し入れの道（`ma_rs_io_take`＝iotmp::in_put_file・門番・名札）をそのまま使う（新しい書き方を作らない）。
//! ★記録に名前・パス・名札を書かない（W-10）。

/// 名札の形を確かめて、終えたファイルのパスを返す。名札が不正・無ければ None
pub fn out_path(io: &super::iotmp::IoDirs, tag: &str) -> Option<String> {
    super::iotmp::out_finished(io, tag).ok().map(|(p, _)| p.to_string_lossy().into_owned())
}

#[cfg(target_os = "ios")]
pub mod native {
    use std::ffi::{c_char, CStr, CString};

    /// ★ネイティブ → Rust: 名札の終えたファイルの場所（ma_rs_io_free で放す）。無ければ NULL
    #[no_mangle]
    pub extern "C" fn ma_rs_gallery_out_path(tag: *const c_char) -> *mut c_char {
        if tag.is_null() {
            return std::ptr::null_mut();
        }
        // SAFETY: ネイティブは NUL で終わる UTF-8 を渡す（呼び出しの間だけ生きている）
        let t = unsafe { CStr::from_ptr(tag) }.to_string_lossy().into_owned();
        let Some(io) = super::super::ios_io::io() else { return std::ptr::null_mut() };
        match super::out_path(io, &t).and_then(|p| CString::new(p).ok()) {
            Some(c) => c.into_raw(),
            None => std::ptr::null_mut(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::iotmp::{self, IoDirs};

    #[test]
    fn out_path_finds_finished_and_refuses_bad_tags() {
        let d = std::env::temp_dir().join(format!("v245-out-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let io = IoDirs::under(&d);
        let tag = iotmp::out_begin(&io, "memoanima").unwrap();
        iotmp::out_write(&io, &tag, 0, b"hello").unwrap();
        iotmp::out_finish(&io, &tag, "作品").unwrap();
        let p = super::out_path(&io, &tag).unwrap();
        assert!(p.ends_with(".memoanima"), "{p}");
        assert_eq!(std::fs::read(&p).unwrap(), b"hello");
        // 不正な名札・無い名札は None（パスを組み立てない）
        assert!(super::out_path(&io, "../x").is_none());
        assert!(super::out_path(&io, "").is_none());
        assert!(super::out_path(&io, "0000000000000000").is_none());
        let _ = std::fs::remove_dir_all(&d);
    }
}
