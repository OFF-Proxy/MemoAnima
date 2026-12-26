// V246d: ギャラリーの入口を閉じた版（Google Play のクローズドテストに最初に上げる、描くだけの版）の MAGallery。
// scripts/mobile_build.ts が、環境変数 MA_NO_GALLERY=1 のときだけ gen/android の com/arcana/memoanima/MAGallery.kt としてこの中身を当てる（本物の MAGallery.kt は当てない）。
// ★何もしない: 別の WebView も・橋 memoanima も・画面の JS との口 mbGallery も・ログインも・通信も作らない。
//  MainActivity.kt が呼ぶ名前（attach・onTrim・onPaused・onResumed・dispose・handleAuthIntent）だけ同じにしてある。
//  口が無いので、画面の側の galleryAvailable() は false になり、［ギャラリー］は出ず［投稿］は準備中の札になる。
package com.arcana.memoanima

import android.content.Intent
import android.webkit.WebView

class MAGallery(@Suppress("UNUSED_PARAMETER") act: MainActivity, @Suppress("UNUSED_PARAMETER") app: WebView) {
  fun attach() {}
  fun onTrim(@Suppress("UNUSED_PARAMETER") level: Int) {}
  fun onPaused() {}
  fun onResumed() {}
  fun dispose() {}
  fun handleAuthIntent(@Suppress("UNUSED_PARAMETER") i: Intent?): Boolean = false

  /** MainActivity のギャラリーの選ぶ欄の受け手が MAGallery を使わない版なので、ここには何も要らない */
}

// ★V246h: 入口を閉じた版は通信を開けないので、中継先の差し替えだけでよい（逆向きの除外は要らない・ふりの切り替えも無い）
const val MA_NEEDS_REVERSE_BYPASS = false
fun maPretendNoProxy(@Suppress("UNUSED_PARAMETER") act: android.app.Activity): Boolean {
  return false
}
