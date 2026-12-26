// V224 (A-4・D-M1-7): scripts/mobile_build.ts が src-tauri/gen/android の MainActivity.kt をこの中身に置き換える
// （ひな形〔tauri android init〕か、前の回のこのファイルの中身のときだけ。違えば止める）。ひな形の 2 行（enableEdgeToEdge・super.onCreate）はそのまま。
// ★V224 で足したのは、戻るボタンの最後の受け手: 画面（JS）が戻るボタンを受けていない間（古い Android System WebView の画面・起動の途中）は、
//  Tauri の AppPlugin が Activity の onBackPressed へ回す → ここで Activity を閉じずに裏へ回す（V212: 閉じると、Activity が壊れたあと
//  ネイティブで落ちていた）。画面が受けている間（onBackButtonPress）は、AppPlugin が先に受けるので、ここには来ない
// ★V226: Activity が作り直されたあとは AppPlugin の受け口が付かず、戻るボタンはいつも最後の受け手に来る（エミュレーターで確かめた）。
//  最後の受け手は、画面が置いた受け手（window.__mbAndroidBack＝androidGlue.ts）があれば渡し、無ければ裏へ回す
// ★V226 (T-1・D-M2-6): 一番短い辺が 600dp 以上の端末（タブレット）では、時計と電池の帯を隠す（端からのスワイプで一時的に出せる＝OS の標準の出し方）。
//  下のナビゲーションの帯（ジェスチャーの線・3 つのボタン）は隠さない。スマホ（600dp 未満）は隠さない。
//  端末の大きさで決める（窓の大きさではない＝画面分割で窓が狭くなっても、同じ端末なら同じ扱い）。
// ★V226 (T-2): API 35 からはアプリが画面の端まで描く。見えている帯（下のナビゲーションの帯・スマホの上の帯・切り欠き）の分だけ
//  画面（WebView）を内側に置く＝下の帯やライブラリの操作が、ナビゲーションの帯に隠れない。画面の側（CSS・倍率の計算）は、
//  「帯を除いた大きさの画面」として今までどおり動く。文字の入力のキーボードが出ている間は、その分も内側に置く。帯の後ろは黒（配色〔明るい紙・夜の紙〕は OS に伝えていないので、どちらでも同じ色にする）
// ★V229 (M-4): 出し入れ（共有・保存・選ぶ・受け取り）を足した（下の「出し入れ」の節・MemoAnimaIoProvider）。マニフェストの intent-filter と
//  FileProvider は scripts/mobile_build.ts が当てる（patchIoManifest）
package com.arcana.memoanima

import android.graphics.Color
import android.os.Bundle
import android.util.DisplayMetrics
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewFeature

class MainActivity : TauriActivity() {
  companion object {
    /** タブレットとして扱う、端末の一番短い辺（dp） */
    const val TABLET_MIN_DP = 600

    // ★V246g: ギャラリーを開くまで、アプリの中の WebView（Chromium）から外へ出る通信を止める。
    //  WebView は入力欄のある頁を読むと、自動入力の下調べを Google へ送る（content-autofill.googleapis.com・OS の自動入力の設定に関係なく）。
    //  アプリの画面は端末の中（https://tauri.localhost の差し込み）で通信を使わないので、起動のときに WebView 全体の中継先を行き止まりにし、
    //  ギャラリーの WebView を作るとき（MAGallery.makeWebIfNeeded）に入れ替える。1 度入れ替えたら、このプロセスの間は全部止める形へ戻さない。入口を閉じた版は入れ替えない
    // ★V246h: 開いたあとも、下調べの行き先（NET_AUTOFILL_HOST）だけは行き止まりに残す。逆向きの除外＝並べた行き先だけが中継先へ行き、ほかは直につながる
    private const val NET_DEAD_END = "127.0.0.1:9"
    private const val NET_AUTOFILL_HOST = "content-autofill.googleapis.com"
    private const val NET_OPEN_WAIT_MS = 5000L
    private var netOpened = false

    /** ★V246h: 下調べを止め続けられる WebView か。入口を閉じた版は中継先の差し替えだけ・ギャラリーの入った版は逆向きの除外も要る。
     *  無い WebView では画面を始めない（onWebViewCreate が頁へ伝え、mobile.html の頭が更新を頼む文を出す） */
    fun netSupported(): Boolean = WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE) &&
      (!MA_NEEDS_REVERSE_BYPASS || WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE_REVERSE_BYPASS))

    fun closeNet() {
      if (netOpened || !WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) return
      ProxyController.getInstance().setProxyOverride(ProxyConfig.Builder().addProxyRule(NET_DEAD_END).build(), { it.run() }, {})
    }

    /** ギャラリーが通信を始める前に呼ぶ（主のスレッドから）。入れ替え終えてから then を 1 回だけ（主のスレッドで） */
    fun openNet(then: () -> Unit) {
      netOpened = true
      // ★V246h: 止め続けられない WebView では画面を始めないのでここへは来ない。来たときは何も替えない（全部止めた形があればそのまま）
      if (!netSupported()) return then()
      val main = android.os.Handler(android.os.Looper.getMainLooper())
      var done = false
      val once = Runnable { if (!done) { done = true; then() } }
      // ★V246h: 全部止める形から、外れている間を作らずに直に入れ替える（下調べの行き先は、どちらの形でも行き止まり）
      val only = ProxyConfig.Builder().addProxyRule(NET_DEAD_END).addBypassRule(NET_AUTOFILL_HOST).setReverseBypassEnabled(true).build()
      ProxyController.getInstance().setProxyOverride(only, { it.run() }, { main.post(once) })
      // 入れ替え終えた知らせが来ないまま待ち続けない。替わっていなければ読み込みは行き止まりで失敗するだけで、外へは出ない
      main.postDelayed(once, NET_OPEN_WAIT_MS)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    // 先に足した受け手ほど後に呼ばれる（AppPlugin の受け手より後＝最後の受け手）
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        backFromFallback()
      }
    })
    // ★V246h: 止める機能の無い WebView では画面を始めない（確かめ画面の印の版だけ「無い」ふりができる。ふりのときは何も掛けない）
    val pretend = maPretendNoProxy(this)
    netMissing = pretend || !netSupported()
    if (!pretend) closeNet() // ★V246g: 頁を読み始める前に（super.onCreate が画面の WebView を作る）
    // ★V246h: 起動の記録に、WebView の版と 2 つの印の有る無し（古い端末で止められるかを後から見られるように。端末の外へは出ない）
    android.util.Log.i("MemoAnima", "[V246h net] webview=${androidx.webkit.WebViewCompat.getCurrentWebViewPackage(this)?.versionName} proxyOverride=${WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)} reverseBypass=${WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE_REVERSE_BYPASS)} missing=$netMissing")
    super.onCreate(savedInstanceState)
    window.decorView.setBackgroundColor(Color.BLACK)
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
      // 見えている帯の分だけ内側へ（隠れている帯は 0）。文字の入力のキーボード（IME）が出ている間は、その分も内側へ
      // （端まで描く形では OS が画面を縮めないので、縮めないと名前の欄の箱のボタンがキーボードの下に隠れる＝エミュレーターで確かめた）
      val bars = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
      val i = insets.getInsets(bars)
      v.setPadding(i.left, i.top, i.right, i.bottom)
      WindowInsetsCompat.Builder(insets).setInsets(bars, Insets.NONE).build()
    }
    applyBars()
    // ★V229: 選ぶ・保存の途中で Activity が作り直されたら、待っている要求を引き継ぐ。初めての作成なら受け取りの intent を扱う
    if (savedInstanceState != null) {
      ioReq = savedInstanceState.getString("memoanima.io.req")
      ioKind = savedInstanceState.getString("memoanima.io.kind")
      ioSaveFrom = savedInstanceState.getString("memoanima.io.saveFrom")
    } else {
      ioHandleIntent(intent)
    }
  }

  // ★V226: 画面（WebView）。最後の受け手が、画面の受け手（window.__mbAndroidBack）へ渡すのに使う
  private var web: WebView? = null

  // ★V246h: 下調べを止め続けられない（か、そのふり）
  private var netMissing = false

  /** ★V246h: 頁へ知らせる印（window.__mbNetMissing）。中身は要らない＝あるかどうかだけを mobile.html の頭が見る。R8 で名前が縮んでも JS の名前は変わらない */
  private class NetMissing

  override fun onWebViewCreate(webView: WebView) {
    web = webView
    // ★V246h: 1 回目の読み込みの前に足す（頁の本体より先に届く。addDocumentStartJavaScript の無い WebView でも効く）
    if (netMissing) webView.addJavascriptInterface(NetMissing(), "__mbNetMissing")
    // ★V246 (M-5): アプリの中のギャラリー（別の WebView・橋・ログイン）。Tauri の WebView には画面の JS との口（mbGallery）だけを付ける。
    //  ギャラリーの WebView はここでは作らない（初めて開いたときに作る＝起動しただけでは通信しない）
    gallery = MAGallery(this, webView).also { it.attach() }
  }

  // ★V246: アプリの中のギャラリー（MAGallery.kt）
  private var gallery: MAGallery? = null

  override fun onTrimMemory(level: Int) {
    super.onTrimMemory(level)
    gallery?.onTrim(level)
  }

  override fun onPause() {
    super.onPause()
    gallery?.onPaused()
  }

  override fun onDestroy() {
    // ★V246（レビュー 止める-1）: 作り直された古い Activity のギャラリーは動かさない（遅れて返った通信の答えで印を書き戻さない）
    gallery?.dispose()
    gallery = null
    super.onDestroy()
  }

  /** 最後の受け手。Activity が作り直されたあと（密度・文字の大きさ・ナビゲーションの形を変えたあと）は、Tauri の受け口（AppPlugin）が
   *  新しい Activity に付かないので、戻るボタンはいつもここに来る。画面が受け手を置いていれば渡し（開いているものを先に閉じる順は画面の側）、
   *  置いていなければ（古い WebView の画面・起動の途中）今までどおり Activity を閉じずに裏へ回す */
  private fun backFromFallback() {
    val w = web
    if (w == null) {
      moveTaskToBack(true)
      return
    }
    w.evaluateJavascript("(function(){try{if(typeof window.__mbAndroidBack==='function'){window.__mbAndroidBack();return 1}}catch(e){}return 0})()") { r ->
      if (r != "1") moveTaskToBack(true)
    }
  }

  /** 端末の一番短い辺（dp）。窓ではなく画面そのものの大きさ */
  private fun deviceSmallestDp(): Float {
    val m = DisplayMetrics()
    @Suppress("DEPRECATION")
    windowManager.defaultDisplay.getRealMetrics(m)
    return minOf(m.widthPixels, m.heightPixels) / m.density
  }

  /** ★V242 (D-M3-5): 端末が横向きか（窓ではなく画面そのものの向き＝回したあとの縦と横の画素の数で決める） */
  private fun deviceLandscape(): Boolean {
    val m = DisplayMetrics()
    @Suppress("DEPRECATION")
    windowManager.defaultDisplay.getRealMetrics(m)
    return m.widthPixels > m.heightPixels
  }

  /** タブレットなら時計と電池の帯を隠す。ナビゲーションの帯には触らない（statusBars だけ）。
   *  ★V242 (D-M3-5): スマホ（一番短い辺が 600dp 未満）でも、横のときは隠す（端からのスワイプで一時的に出せる＝タブレットと同じ出し方）。
   *  スマホの縦では今までどおり出す。タブレットは向きに関係なく隠す（今のまま） */
  private fun applyBars() {
    val c = WindowCompat.getInsetsController(window, window.decorView)
    c.isAppearanceLightStatusBars = false
    c.isAppearanceLightNavigationBars = false
    if (deviceSmallestDp() >= TABLET_MIN_DP || deviceLandscape()) {
      c.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      c.hide(WindowInsetsCompat.Type.statusBars())
    } else {
      c.show(WindowInsetsCompat.Type.statusBars())
    }
  }

  // ★V242 (D-M3-5): 回したとき（Activity は作り直さない＝configChanges）にも当て直す。画面の向きが決まったあとにもう一度（OS が帯を出し直すことがある）
  override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
    super.onConfigurationChanged(newConfig)
    applyBars()
    window.decorView.post { applyBars() }
  }

  // 回転・画面分割・裏から戻ったあとも同じ形に（OS が帯を出し直すことがある）
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) applyBars()
  }

  override fun onResume() {
    super.onResume()
    applyBars()
    gallery?.onResumed()
  }

  // ======================= ★V229 (M-4・REQ_mobile_m4_io.md §4): 出し入れ =======================
  // 共有（ACTION_SEND）・保存（ACTION_CREATE_DOCUMENT）・選ぶ（ACTION_OPEN_DOCUMENT・PickVisualMedia）・受け取り（VIEW・SEND・SEND_MULTIPLE）。
  // ・Rust（commands.rs の mobile_out_share・mobile_out_save・mobile_in_pick）が JNI でここの io* を主スレッドで呼ぶ。結果は
  //   window.__mbIoDone(req, 結果) で画面へ返す（共有は開けたら "shared"・保存は "saved"／"cancelled"／"failed"・選ぶは InItem の配列）。
  // ・選んだ・受け取ったファイルは cacheDir/memoanima-io/in/<名札>/data へストリームで写す（全部をメモリに読まない）。meta.json に表示名と大きさ。
  //   受け取りは印 recv も置く（Rust の mobile_in_received が印を held に変えて返す＝同じ画面には 1 回だけ。取り込めなかった物は recv に戻る）。
  // ・写している途中で大きさの門番（作品 512MiB・画像と音 64MiB）を超えたら止めて消す。元のファイルには書かない・永続の許可は取らない。
  // ・受け取りで file:// と、このアプリ自身の FileProvider の URI を断る（記録に 1 行・名前と URI は書かない）。
  // ・HEIC（写真）は ImageDecoder で PNG にしてから渡す（WebView で読めない）。向きは ImageDecoder が写真アプリと同じにそろえる。

  private val ioMain = android.os.Handler(android.os.Looper.getMainLooper())
  private var ioReq: String? = null
  private var ioKind: String? = null
  private var ioSaveFrom: String? = null

  private val ioDocs = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { r ->
    val req = ioReq ?: return@registerForActivityResult
    ioReq = null
    val uris = mutableListOf<android.net.Uri>()
    val data = r.data
    if (r.resultCode == RESULT_OK && data != null) {
      val clip = data.clipData
      if (clip != null) for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let { uris.add(it) }
      else data.data?.let { uris.add(it) }
    }
    ioCopyAndReport(req, ioKind ?: "works", uris, false)
  }
  private val ioPhotoOne = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia()) { u ->
    val req = ioReq ?: return@registerForActivityResult
    ioReq = null
    ioCopyAndReport(req, "photo", if (u != null) listOf(u) else emptyList(), false)
  }
  private val ioPhotoMany = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia(50)) { us ->
    val req = ioReq ?: return@registerForActivityResult
    ioReq = null
    ioCopyAndReport(req, "photo", us, false)
  }
  private val ioCreate = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { r ->
    val req = ioReq ?: return@registerForActivityResult
    val from = ioSaveFrom
    ioReq = null
    ioSaveFrom = null
    val dest = r.data?.data
    if (r.resultCode != RESULT_OK || dest == null || from == null) {
      ioDone(req, org.json.JSONObject.quote("cancelled"))
      return@registerForActivityResult
    }
    Thread {
      val ok = try {
        java.io.FileInputStream(from).use { i -> contentResolver.openOutputStream(dest, "w")!!.use { o -> i.copyTo(o, 1 shl 20) } }
        true
      } catch (e: Exception) {
        android.util.Log.w("MemoAnima", "[io] save failed ${e.javaClass.simpleName}")
        false
      }
      ioDone(req, org.json.JSONObject.quote(if (ok) "saved" else "failed"))
    }.start()
  }

  private fun ioInDir(): java.io.File = java.io.File(cacheDir, "memoanima-io/in")

  private fun ioDone(req: String, json: String) {
    ioMain.post {
      web?.evaluateJavascript("(function(){try{if(typeof window.__mbIoDone==='function'){window.__mbIoDone(${org.json.JSONObject.quote(req)},$json)}}catch(e){}})()", null)
    }
  }

  /** 共有（Rust から）: 書き出しの一時の場所のファイルを、このアプリの FileProvider の URI で ACTION_SEND に渡す（読む許可を一時的に） */
  // ★R8 が消さないように（JNI からだけ呼ぶ＝コードの中に呼ぶ所が無い。消えると NoSuchMethodError でアプリごと落ちていた）
  @androidx.annotation.Keep
  @Suppress("unused")
  fun ioShare(path: String, mime: String, req: String, unused: Boolean) {
    try {
      val f = java.io.File(path)
      val out = java.io.File(cacheDir, "memoanima-io/out").canonicalFile
      if (!f.canonicalFile.path.startsWith(out.path + java.io.File.separator)) throw SecurityException("outside")
      val uri = androidx.core.content.FileProvider.getUriForFile(this, "$packageName.memoanimaio", f)
      val send = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
        type = mime
        putExtra(android.content.Intent.EXTRA_STREAM, uri)
        clipData = android.content.ClipData.newRawUri(f.name, uri)
        addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      startActivity(android.content.Intent.createChooser(send, null))
      ioDone(req, org.json.JSONObject.quote("shared"))
    } catch (e: Exception) {
      android.util.Log.w("MemoAnima", "[io] share failed ${e.javaClass.simpleName}")
      ioDone(req, org.json.JSONObject.quote("failed"))
    }
  }

  /** 保存（Rust から）: ドキュメントを作る画面に名前と種類を渡し、選ばれた場所へストリームで写す */
  @androidx.annotation.Keep
  @Suppress("unused")
  fun ioSave(path: String, mime: String, name: String, req: String, unused: Boolean) {
    ioReq = req
    ioSaveFrom = path
    try {
      ioCreate.launch(android.content.Intent(android.content.Intent.ACTION_CREATE_DOCUMENT).apply {
        addCategory(android.content.Intent.CATEGORY_OPENABLE)
        type = mime
        putExtra(android.content.Intent.EXTRA_TITLE, name)
      })
    } catch (e: Exception) {
      ioReq = null
      ioSaveFrom = null
      ioDone(req, org.json.JSONObject.quote("failed"))
    }
  }

  // ★V246c（A-261）: ギャラリーのページの <input type="file">（WebChromeClient.onShowFileChooser）。出し入れの ioReq・ioKind とは混ぜない別の受け手・別の頼み。
  //  出し入れの鍵は取らない・永続の許可は取らない・権限は足さない（写真の選択と OS の文書の選択だけ）。結果は頼んだ MAGallery の控えへ 1 回だけ返す
  private var galleryChoose: ((List<android.net.Uri>?) -> Unit)? = null
  private var galleryMultiple = false

  /** ページへ渡してよい URI だけ残す（独立のレビュー FIX-1・2）: content だけ（file:// は渡さない）・このアプリ自身の provider（出し入れ・FileProvider）の物は渡さない・複数でない欄には 1 つだけ */
  private fun galleryUsable(u: android.net.Uri): Boolean {
    if (u.scheme != "content") return false
    // ★V246e: content:// の authority は頭に利用者の番号を付けられる（content://0@<パッケージ名>.fileprovider/…）。@ より後ろ（host）と authority の @ より後ろの両方で、
    //   パッケージ名ちょうど・「<パッケージ名>.」で始まる物（このアプリ自身の provider）は渡さない。別の利用者の媒体（content://10@media/…）は渡す
    val own = packageName
    val auth = u.authority ?: ""
    return listOf(u.host ?: "", auth.substringAfterLast('@')).none { it == own || it.startsWith("$own.") }
  }

  private fun galleryDeliver(us: List<android.net.Uri>?) {
    val cb = galleryChoose ?: return
    galleryChoose = null
    val ok = (us ?: emptyList()).filter { galleryUsable(it) }.let { if (galleryMultiple) it else it.take(1) }
    cb(if (ok.isNotEmpty()) ok else null)
  }
  private val galleryDocs = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { r ->
    val uris = mutableListOf<android.net.Uri>()
    val data = r.data
    if (r.resultCode == RESULT_OK && data != null) {
      val clip = data.clipData
      if (clip != null) for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let { uris.add(it) }
      else data.data?.let { uris.add(it) }
    }
    galleryDeliver(uris)
  }
  private val galleryPhotoOne = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia()) { u ->
    galleryDeliver(if (u != null) listOf(u) else null)
  }
  private val galleryPhotoMany = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia(50)) { us ->
    galleryDeliver(us)
  }

  /** ギャラリーのページの欄から選ぶ。画像だけを頼まれたら写真の選択・それ以外は OS の文書の選択（種類は絞らない）。出せなければ false（cb は呼ばない）。前の頼みが残っていれば、先にそちらへ null を返す */
  fun galleryPick(imageOnly: Boolean, multiple: Boolean, cb: (List<android.net.Uri>?) -> Unit): Boolean {
    galleryDeliver(null)
    galleryChoose = cb
    galleryMultiple = multiple
    return try {
      if (imageOnly) {
        val r = androidx.activity.result.PickVisualMediaRequest(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageOnly)
        if (multiple) galleryPhotoMany.launch(r) else galleryPhotoOne.launch(r)
      } else {
        galleryDocs.launch(android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT).apply {
          addCategory(android.content.Intent.CATEGORY_OPENABLE)
          type = "*/*"
          putExtra(android.content.Intent.EXTRA_ALLOW_MULTIPLE, multiple)
        })
      }
      true
    } catch (e: Exception) {
      galleryChoose = null
      false
    }
  }

  /** ★V246f (部D・A21): 設定から、決まった 3 つのページだけを OS のブラウザで開く。語（terms・privacy・external）を選ぶだけで、URL は引数に取らない。
   *  アプリからは通信しない（ブラウザを開くだけ）。一覧に無い語・開ける物が無いときは false */
  // ★R8 が消さないように（ioShare と同じ・JNI からだけ呼ぶ。無いと release では呼んだ所でアプリごと落ちる＝独立のレビュー）
  @androidx.annotation.Keep
  @Suppress("unused")
  fun openExternal(which: String): Boolean {
    val url = when (which) {
      "terms" -> "https://gallery.memoanima.com/terms"
      "privacy" -> "https://gallery.memoanima.com/privacy"
      "external" -> "https://gallery.memoanima.com/gaibusoushin"
      else -> return false
    }
    return try {
      val i = android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url))
      i.addCategory(android.content.Intent.CATEGORY_BROWSABLE)
      startActivity(i)
      true
    } catch (e: Exception) {
      false
    }
  }

  /** 頼んだ側が先に終えた（隠した・WebView を捨てた・破棄した）。選ぶ画面の結果が後から来ても、もう誰にも返さない */
  fun galleryPickDrop() {
    galleryChoose = null
  }

  /** 選ぶ（Rust から）: works・image・audio は ACTION_OPEN_DOCUMENT（複数可）・photo は写真の選択（権限なし） */
  @androidx.annotation.Keep
  @Suppress("unused")
  fun ioPick(kind: String, inDir: String, req: String, multiple: Boolean) {
    ioReq = req
    ioKind = kind
    try {
      if (kind == "photo") {
        val r = androidx.activity.result.PickVisualMediaRequest(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageOnly)
        if (multiple) ioPhotoMany.launch(r) else ioPhotoOne.launch(r)
        return
      }
      val mimes = when (kind) {
        "image" -> arrayOf("image/png", "image/jpeg", "image/heic", "image/heif")
        "audio" -> arrayOf("audio/*", "video/*")
        else -> arrayOf("*/*")
      }
      ioDocs.launch(android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(android.content.Intent.CATEGORY_OPENABLE)
        type = if (mimes.size == 1) mimes[0] else "*/*"
        if (mimes.size > 1) putExtra(android.content.Intent.EXTRA_MIME_TYPES, mimes)
        putExtra(android.content.Intent.EXTRA_ALLOW_MULTIPLE, multiple)
      })
    } catch (e: Exception) {
      ioReq = null
      ioDone(req, "[]")
    }
  }

  /** 名札（16 桁の 16 進） */
  private fun ioTag(): String = java.util.UUID.randomUUID().toString().replace("-", "").substring(0, 16)

  /** 断る URI（file://・このアプリ自身の FileProvider） */
  private fun ioRefused(u: android.net.Uri): Boolean {
    if (u.scheme != "content") return true
    val a = u.authority ?: return true
    return a == "$packageName.fileprovider" || a == "$packageName.memoanimaio" || a.startsWith("$packageName.")
  }

  /** 1 つを in/<名札>/ へ写す。門番を超えたら止めて消す。HEIC は PNG に */
  private fun ioCopyOne(u: android.net.Uri, kind: String, recv: Boolean): org.json.JSONObject? {
    if (ioRefused(u)) {
      android.util.Log.w("MemoAnima", "[io] refused uri scheme=${u.scheme}")
      return null
    }
    val limit = if (kind == "works") 512L shl 20 else 64L shl 20
    val tag = ioTag()
    val dir = java.io.File(ioInDir(), tag)
    try {
      dir.mkdirs()
      var name = ""
      var declared = -1L
      contentResolver.query(u, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME, android.provider.OpenableColumns.SIZE), null, null, null)?.use { c ->
        if (c.moveToFirst()) {
          if (!c.isNull(0)) name = c.getString(0) ?: ""
          if (!c.isNull(1)) declared = c.getLong(1)
        }
      }
      if (declared > limit) throw java.io.IOException("too-large")
      val tmp = java.io.File(dir, "data.tmp")
      var n = 0L
      contentResolver.openInputStream(u)!!.use { i ->
        java.io.FileOutputStream(tmp).use { o ->
          val buf = ByteArray(1 shl 20)
          while (true) {
            val k = i.read(buf)
            if (k < 0) break
            n += k
            if (n > limit) throw java.io.IOException("too-large")
            o.write(buf, 0, k)
          }
          o.fd.sync()
        }
      }
      val mime = contentResolver.getType(u) ?: ""
      if ((kind == "photo" || kind == "image") && ioIsHeic(tmp, mime)) {
        val png = java.io.File(dir, "data.png.tmp")
        // ★V229（独立レビューの指摘・直す）: 画素の数の門番（4,000 万画素＝PNG にして 160MB 級を超えない）。超えたら読まない
        val bmp = android.graphics.ImageDecoder.decodeBitmap(android.graphics.ImageDecoder.createSource(tmp)) { d, info, _ ->
          if (info.size.width.toLong() * info.size.height.toLong() > 40_000_000L) throw java.io.IOException("too-large")
          d.allocator = android.graphics.ImageDecoder.ALLOCATOR_SOFTWARE
        }
        java.io.FileOutputStream(png).use { o -> bmp.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, o) }
        bmp.recycle()
        tmp.delete()
        png.renameTo(tmp)
        n = tmp.length()
        // 変換したあとの PNG も門番（画像は 64MiB）
        if (n > limit) throw java.io.IOException("too-large")
        name = name.replace(Regex("\\.(heic|heif)$", RegexOption.IGNORE_CASE), "") + ".png"
      }
      if (!tmp.renameTo(java.io.File(dir, "data"))) throw java.io.IOException("rename")
      val meta = org.json.JSONObject().put("tag", tag).put("name", name).put("size", n)
      java.io.File(dir, "meta.json").writeText(meta.toString())
      if (recv) java.io.File(dir, "recv").writeText("")
      return meta
    } catch (e: Exception) {
      // ★V229（独立レビューの指摘・記録）: 例外の文には URI や名前が入りうるので書かない（種類だけ）
      android.util.Log.w("MemoAnima", "[io] copy failed ${e.javaClass.simpleName}")
      dir.deleteRecursively()
      return null
    }
  }

  private fun ioIsHeic(f: java.io.File, mime: String): Boolean {
    if (mime == "image/heic" || mime == "image/heif") return true
    val h = ByteArray(12)
    val k = java.io.FileInputStream(f).use { it.read(h) }
    if (k < 12) return false
    val brand = String(h, 8, 4, Charsets.ISO_8859_1)
    return String(h, 4, 4, Charsets.ISO_8859_1) == "ftyp" && brand in setOf("heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1")
  }

  /** 写して、画面へ InItem の配列を返す（選ぶ）か、受け取りの知らせを出す（受け取り） */
  private fun ioCopyAndReport(req: String?, kind: String, uris: List<android.net.Uri>, recv: Boolean) {
    Thread {
      val arr = org.json.JSONArray()
      // ★V229（独立レビューの指摘・直す）: 同じ URI を 2 回写さない（SEND_MULTIPLE に同じものが並んでいても 1 回）
      for (u in uris.distinct()) ioCopyOne(u, kind, recv)?.let { arr.put(it) }
      if (req != null) ioDone(req, arr.toString())
      if (recv && arr.length() > 0) {
        ioMain.post { web?.evaluateJavascript("(function(){try{if(typeof window.__mbIoInbox==='function'){window.__mbIoInbox()}}catch(e){}})()", null) }
      }
    }.start()
  }

  /** ★受け取り（VIEW・SEND・SEND_MULTIPLE）。同じ intent を 2 回扱わない（印の extra を付ける＝Activity の作り直しで 2 回にならない） */
  private fun ioHandleIntent(i: android.content.Intent?) {
    if (i == null || i.getBooleanExtra("memoanima.io.handled", false)) return
    // ★V246: ギャラリーのログインの戻り（com.arcana.memoanima:/auth）は受け取りの道へ回さない（アプリを閉じていたあとの戻りは、待っているログインが無いので捨てる）
    if (i.action == android.content.Intent.ACTION_VIEW && i.data?.scheme.equals("com.arcana.memoanima", ignoreCase = true)) {
      gallery?.handleAuthIntent(i)
      i.putExtra("memoanima.io.handled", true)
      return
    }
    val uris = mutableListOf<android.net.Uri>()
    when (i.action) {
      android.content.Intent.ACTION_VIEW -> i.data?.let { uris.add(it) }
      android.content.Intent.ACTION_SEND -> ioStream(i)?.let { uris.add(it) }
      android.content.Intent.ACTION_SEND_MULTIPLE -> uris.addAll(ioStreams(i))
      else -> return
    }
    i.putExtra("memoanima.io.handled", true)
    if (uris.isEmpty()) return
    ioCopyAndReport(null, "works", uris, true)
  }

  @Suppress("DEPRECATION")
  private fun ioStream(i: android.content.Intent): android.net.Uri? =
    if (android.os.Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(android.content.Intent.EXTRA_STREAM, android.net.Uri::class.java)
    else i.getParcelableExtra(android.content.Intent.EXTRA_STREAM)

  @Suppress("DEPRECATION")
  private fun ioStreams(i: android.content.Intent): List<android.net.Uri> =
    (if (android.os.Build.VERSION.SDK_INT >= 33) i.getParcelableArrayListExtra(android.content.Intent.EXTRA_STREAM, android.net.Uri::class.java)
    else i.getParcelableArrayListExtra(android.content.Intent.EXTRA_STREAM)) ?: emptyList()

  override fun onNewIntent(intent: android.content.Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    ioHandleIntent(intent) // ★V246: ログインの戻りはここ（ioHandleIntent の頭）でギャラリーへ渡る
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    outState.putString("memoanima.io.req", ioReq)
    outState.putString("memoanima.io.kind", ioKind)
    outState.putString("memoanima.io.saveFrom", ioSaveFrom)
  }
}

/** ★V229: 書き出しの一時の場所（cacheDir/memoanima-io/out）だけを指す FileProvider（公開しない・res/xml/memoanima_io_paths.xml） */
class MemoAnimaIoProvider : androidx.core.content.FileProvider()
