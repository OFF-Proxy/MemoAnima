//! ★V244b (A-226・REQ_pc_next §9-1): トーンとペンの種類の一覧を出す別ウィンドウ（デスクトップだけ）。
//!
//! - 窓は 1 つ（名前 `kindpanel`・capabilities/kindpanel.json と同じ字）。中身は `kindpanel.html`（メモアニマの窓の写しを描くだけ）
//! - **メモアニマの窓（main）と同じ設定の WebView で作る**: main の窓の設定（tauri.conf.json ＋ tauri.windows.conf.json）を写して名前と大きさだけ替える。
//!   WebView2 は、ブラウザの引数が違う WebView に同じデータの置き場を使わせない（A-229 の引数を足したので、JS の `new WebviewWindow` では作れない）
//! - main に持たれた窓（Windows＝owner: main より上・main を最小化すると隠れる・main と一緒に消える）。タスクバーに出さない・最小化と最大化のボタンは無い
//! - 場所と大きさ（外の枠の左上・中の大きさ・物理の画素）は main の画面が設定に覚える。動かした・大きさを変えたら `kp:geom`、閉じたら `kp:closed` を main へ
//! - 命令はどれも async（Windows で同期の命令から窓を作ると止まる＝Tauri の決まり）

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder, WindowEvent};

pub const LABEL: &str = "kindpanel";
const PAGE: &str = "kindpanel.html";
/// 大きさ（論理の px）: 既定 300×520・最小 240×300（§9-1 の 5）
const DEF_W: f64 = 300.0;
const DEF_H: f64 = 520.0;
const MIN_W: f64 = 240.0;
const MIN_H: f64 = 300.0;
/// 既定の場所: メモアニマの窓の右上の内側（右から 24・上から 64。論理の px）
const INSET_R: f64 = 24.0;
const INSET_T: f64 = 64.0;
/// 覚えた場所が使えるか: 窓の上の帯（高さ 32）が、どこかの画面の作業領域に 64×24 以上重なる（題の帯を掴んで動かせる）
const GRAB_H: i64 = 32;
const NEED_W: i64 = 64;
const NEED_H: i64 = 24;

/// 物理の画素の四角（窓の外の枠の左上と、中の大きさ）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Geom {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

/// 画面の作業領域（物理の画素）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

fn overlap(a0: i64, a1: i64, b0: i64, b1: i64) -> i64 {
    (a1.min(b1) - a0.max(b0)).max(0)
}

/// 覚えた場所の上の帯が、どこかの画面に掴める広さで入っているか（純関数・試験あり）
pub fn fits(g: &Geom, areas: &[Area]) -> bool {
    if g.w == 0 || g.h == 0 {
        return false;
    }
    let (x0, y0) = (g.x as i64, g.y as i64);
    let (x1, y1) = (x0 + g.w as i64, y0 + GRAB_H);
    let need_w = NEED_W.min(g.w as i64);
    areas.iter().any(|a| {
        let (ax0, ay0) = (a.x as i64, a.y as i64);
        let (ax1, ay1) = (ax0 + a.w as i64, ay0 + a.h as i64);
        overlap(x0, x1, ax0, ax1) >= need_w && overlap(y0, y1, ay0, ay1) >= NEED_H
    })
}

/// 既定の場所と大きさ: メモアニマの窓（外の枠・物理の画素）の右上の内側。高さは main の窓に収まるだけ（最小の高さより小さくはしない）
pub fn default_geom(main: &Geom, scale: f64) -> Geom {
    let s = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let w = (DEF_W * s).round() as i64;
    let room = main.h as i64 - ((INSET_T + INSET_R) * s).round() as i64;
    let h = ((DEF_H * s).round() as i64).min(room).max((MIN_H * s).round() as i64);
    let x = main.x as i64 + main.w as i64 - w - (INSET_R * s).round() as i64;
    let y = main.y as i64 + (INSET_T * s).round() as i64;
    Geom { x: x.max(main.x as i64) as i32, y: y as i32, w: w as u32, h: h as u32 }
}

/// 覚えた場所が使えればそれ、使えなければ既定の場所
pub fn place(saved: Option<Geom>, areas: &[Area], main: &Geom, scale: f64) -> Geom {
    match saved {
        Some(g) if fits(&g, areas) => g,
        _ => default_geom(main, scale),
    }
}

fn geom_of(w: &tauri::WebviewWindow) -> Option<Geom> {
    let p = w.outer_position().ok()?;
    let s = w.inner_size().ok()?;
    // 最小化している窓の座標（Windows の -32000）は覚えない
    if p.x <= -30000 || p.y <= -30000 || s.width == 0 || s.height == 0 {
        return None;
    }
    Some(Geom { x: p.x, y: p.y, w: s.width, h: s.height })
}

/// 別ウィンドウを開く（もうあれば題を書き直して見せるだけ）。作れたら true。フォーカスはメモアニマの窓に残す
#[tauri::command]
pub async fn kind_window_open(app: AppHandle, title: String, geom: Option<Geom>) -> Result<bool, String> {
    let main = app.get_webview_window("main").ok_or("no main window")?;
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.set_title(&title);
        let _ = w.show();
        return Ok(true);
    }
    // main の窓の設定を写す（ブラウザの引数・データの置き場・拡張・スクロールバーの形＝WebView2 の環境の設定が main と同じになる）
    let mut conf = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned()
        .unwrap_or_default();
    conf.label = LABEL.into();
    conf.url = WebviewUrl::App(PAGE.into());
    conf.title = title;
    conf.width = DEF_W;
    conf.height = DEF_H;
    conf.min_width = Some(MIN_W);
    conf.min_height = Some(MIN_H);
    conf.max_width = None;
    conf.max_height = None;
    conf.center = false;
    conf.x = None;
    conf.y = None;
    conf.fullscreen = false;
    conf.maximized = false;
    conf.resizable = true;
    conf.maximizable = false;
    conf.minimizable = false;
    conf.skip_taskbar = true;
    conf.visible = false; // 場所と大きさを決めてから見せる
    conf.focus = false;
    conf.parent = None; // 下の parent(&main) で持たせる
    conf.create = false;
    let win = WebviewWindowBuilder::from_config(&app, &conf)
        .map_err(|e| e.to_string())?
        .parent(&main)
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())?;
    // 場所と大きさ（物理の画素）
    let main_geom = geom_of(&main).unwrap_or(Geom { x: 0, y: 0, w: 1280, h: 800 });
    let scale = main.scale_factor().unwrap_or(1.0);
    let areas: Vec<Area> = main
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            let r = m.work_area();
            Area { x: r.position.x, y: r.position.y, w: r.size.width, h: r.size.height }
        })
        .collect();
    let g = place(geom, &areas, &main_geom, scale);
    let _ = win.set_position(PhysicalPosition::new(g.x, g.y));
    let _ = win.set_size(PhysicalSize::new(g.w, g.h));
    // 動かした・大きさを変えた・閉じたを main へ
    let app2 = app.clone();
    let w2 = win.clone();
    win.on_window_event(move |e| match e {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            if let Some(g) = geom_of(&w2) {
                let _ = app2.emit_to("main", "kp:geom", g);
            }
        }
        WindowEvent::Destroyed => {
            let _ = app2.emit_to("main", "kp:closed", ());
        }
        _ => {}
    });
    let _ = win.show();
    let _ = main.set_focus(); // §9-1 の 6: 開いたあともキーはメモアニマに効く
    Ok(true)
}

/// 別ウィンドウを閉じる（無ければ何もしない）
#[tauri::command]
pub async fn kind_window_close(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(LABEL) {
        w.destroy().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 別ウィンドウの題を書き直す
#[tauri::command]
pub async fn kind_window_title(app: AppHandle, title: String) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(LABEL) {
        w.set_title(&title).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// メモアニマの窓へフォーカスを戻す（別ウィンドウで選んだ・キーを押したあと）
#[tauri::command]
pub async fn kind_window_focus_main(app: AppHandle) -> Result<(), String> {
    if let Some(m) = app.get_webview_window("main") {
        m.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// メモアニマの窓が消えたら別ウィンドウも消す（Windows は owner が消すが、ほかの OS で残ってアプリが終わらない形を作らない）
pub fn on_main_destroyed(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.destroy();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE: [Area; 1] = [Area { x: 0, y: 0, w: 1920, h: 1040 }];
    const TWO: [Area; 2] = [Area { x: 0, y: 0, w: 1920, h: 1040 }, Area { x: 1920, y: -200, w: 2560, h: 1400 }];
    const MAIN: Geom = Geom { x: 100, y: 50, w: 1280, h: 800 };

    #[test]
    fn v244b_fits_inside_and_on_second_screen() {
        assert!(fits(&Geom { x: 1500, y: 100, w: 300, h: 520 }, &ONE));
        assert!(fits(&Geom { x: 2500, y: -150, w: 300, h: 520 }, &TWO)); // もう 1 枚の画面（上にずれている）
        assert!(!fits(&Geom { x: 2500, y: -150, w: 300, h: 520 }, &ONE)); // その画面が外された
        assert!(!fits(&Geom { x: -5000, y: 100, w: 300, h: 520 }, &TWO));
        assert!(!fits(&Geom { x: 100, y: 1030, w: 300, h: 520 }, &ONE)); // 上の帯が 10 しか入らない
        assert!(fits(&Geom { x: 100, y: 1016, w: 300, h: 520 }, &ONE)); // ちょうど 24
        assert!(!fits(&Geom { x: 1880, y: 100, w: 300, h: 520 }, &ONE)); // 横に 40 しか入らない
        assert!(fits(&Geom { x: 1856, y: 100, w: 300, h: 520 }, &ONE)); // ちょうど 64
        assert!(!fits(&Geom { x: 0, y: 0, w: 0, h: 520 }, &ONE));
        assert!(!fits(&Geom { x: 0, y: 0, w: 300, h: 520 }, &[]));
    }

    #[test]
    fn v244b_default_is_top_right_inside_main() {
        let g = default_geom(&MAIN, 1.0);
        assert_eq!(g, Geom { x: 100 + 1280 - 300 - 24, y: 50 + 64, w: 300, h: 520 });
        let g15 = default_geom(&Geom { x: 0, y: 0, w: 1920, h: 1200 }, 1.5);
        assert_eq!(g15, Geom { x: 1920 - 450 - 36, y: 96, w: 450, h: 780 });
        // 低い窓（900×540）: 高さは窓に収まるだけ（540－88＝452）・最小 300 より小さくしない
        let low = default_geom(&Geom { x: 0, y: 0, w: 900, h: 540 }, 1.0);
        assert_eq!((low.h, low.y), (452, 64));
        let tiny = default_geom(&Geom { x: 0, y: 0, w: 900, h: 200 }, 1.0);
        assert_eq!(tiny.h, 300);
        // 壊れた倍率は 1
        assert_eq!(default_geom(&MAIN, f64::NAN), default_geom(&MAIN, 1.0));
        assert_eq!(default_geom(&MAIN, 0.0), default_geom(&MAIN, 1.0));
    }

    #[test]
    fn v244b_place_uses_saved_only_when_it_fits() {
        let saved = Geom { x: 2500, y: -150, w: 320, h: 600 };
        assert_eq!(place(Some(saved), &TWO, &MAIN, 1.0), saved);
        assert_eq!(place(Some(saved), &ONE, &MAIN, 1.0), default_geom(&MAIN, 1.0));
        assert_eq!(place(None, &TWO, &MAIN, 1.0), default_geom(&MAIN, 1.0));
    }

    #[test]
    fn v244b_geom_json_shape() {
        let g: Geom = serde_json::from_str(r#"{"x":-10,"y":20,"w":300,"h":520}"#).unwrap();
        assert_eq!(g, Geom { x: -10, y: 20, w: 300, h: 520 });
        assert!(serde_json::from_str::<Geom>(r#"{"x":1,"y":2,"w":-3,"h":4}"#).is_err());
        assert_eq!(serde_json::to_string(&g).unwrap(), r#"{"x":-10,"y":20,"w":300,"h":520}"#);
    }
}
