//! 作品の同期の共通のコード（V247b・REQ_sync_p_v1 §2）。画面も OS も読まない。
//! ★製品に出さない: `lib.rs` の `#[cfg(feature = "sync-dev")] mod sync;` の内側だけ（検査用の実行ファイルは
//!   examples/v247b_sync.rs が同じファイルを読む）。起こす所（画面・ログイン・命令）は次の回。
// 呼ぶ側は次の回。それまで使われていない物がある
#![allow(dead_code)]

pub mod assemble;
pub mod check;
pub mod chunk;
pub mod engine;
pub mod ident;
pub mod names;
pub mod plan;
pub mod scan;
pub mod state;
pub mod transport;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod transport_pc;

#[cfg(test)]
mod memfake;
#[cfg(test)]
mod tests;
