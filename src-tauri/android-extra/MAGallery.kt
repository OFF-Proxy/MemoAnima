// V246 (M-5・要件 docs/REQ_mobile_m5_gallery.md v0.6・約束 docs/CONTRACT_app_gallery_v1.json): アプリの中のギャラリーの Android のネイティブ。
// scripts/mobile_build.ts が gen/android の com/arcana/memoanima/MAGallery.kt へ当てる（android-extra）。手本は iOS の ios-extra/MAGallery.m（V245〜V245m で直した決まりは、名前が違っても同じ振る舞い）。
//
// ★Tauri の WebView とは別の android.webkit.WebView にギャラリーを出す（同じ Activity の上に重ねる＝要件 §0-2 の 1）。ギャラリーのページには Tauri の命令を一切見せない
//  （別の WebView・別の置き場〔MULTI_PROFILE が使えれば専用のプロファイル〕・橋の名前は memoanima だけ）。addJavascriptInterface は使わない。
// ★画面の JS（Tauri の頁）との間は、Tauri の WebView に付ける WebMessageListener `mbGallery`（origin は Tauri の頁だけ・いちばん外のページだけ）と、
//  ネイティブからの window.__mbGallery(事象)。Tauri の命令・contract.json は足さない（ギャラリーの口は Rust を通らない＝作品の保存の道に触れない）。
// ★ログインの長い印は Android Keystore の鍵で AES-GCM に包んでから noBackupFilesDir に書く（平文で書かない・バックアップの対象に入らない）。JS・ギャラリーのページ・記録・ファイルに出さない。
// ★記録は Log の印 `[V246 gallery]` の 1 行（操作と語だけ。作品名・道・URL・印を書かない＝W-10）。
// ★origin を替える道（偽のギャラリー）は確かめ画面の印のビルド（android --devcheck）のときだけ、scripts/mobile_build.ts がこのファイルの ORIGIN の行と DEV_MARK の行を書き換えて当てる。
//  配る版（印なし）には偽の行き先の字も DEV_MARK の字も入らない（v246_smoke）。
package com.arcana.memoanima

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.SystemClock
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.browser.customtabs.CustomTabsIntent
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONArray
import org.json.JSONObject

/** ★V249a: 課金の側（MAIap.kt。組み立ての形ごとに入れ替わる・課金なしの版は MAIapNone.kt）へ渡す、ギャラリーの中の物 */
internal class MAIapHost(
  val activity: android.app.Activity,
  val login: () -> Pair<Int, String?>, // (ログインの世代, 長い印)
  val gen: () -> Int,
  val call: (String, String, JSONObject?) -> Pair<Int, String?>, // 裏の糸で使う。道・長い印・本文 → (状態の数（0＝届かない）, 本文)
  val inBackground: (() -> Unit) -> Unit,
  val onMain: (() -> Unit) -> Unit,
  val later: (Long, () -> Unit) -> Unit,
  val setBusy: (Boolean) -> Unit,
  val answer: (JavaScriptReplyProxy, String, JSONObject?, String?) -> Unit,
  val dev: Boolean,
)

internal interface MAIapHandler {
  fun purchase(args: JSONObject, bid: String, proxy: JavaScriptReplyProxy)
  fun onShow()
  fun onHide()
  fun onLogout()
  fun onResumed()
  fun dispose()
}

// ★V246h: MainActivity が読む 2 つ（クラスの外に置く＝入口を閉じた版の確かめは MAGallery の内側のクラスの字があると赤にする）
/** 開いたあとも下調べの行き先だけを止めるのに、逆向きの除外（PROXY_OVERRIDE_REVERSE_BYPASS）が要る（入口を閉じた版は要らない） */
const val MA_NEEDS_REVERSE_BYPASS = true
/** 確かめ画面の印の版だけ、scripts/mobile_build.ts がファイルの名前を入れる。cache にそのファイルがあると「下調べを止める機能が無い」ふりをする。配る版は空 */
private const val DEV_NO_PROXY = ""
fun maPretendNoProxy(act: android.app.Activity): Boolean = DEV_NO_PROXY.isNotEmpty() && File(act.cacheDir, DEV_NO_PROXY).exists()

class MAGallery(private val act: MainActivity, private val app: WebView) {
  companion object {
    // ---- 約束（docs/CONTRACT_app_gallery_v1.json・v246_smoke が字で突き合わせる）----
    /** ★配る版は本物の origin。確かめ画面の印のビルドだけ scripts/mobile_build.ts がこの 1 行を偽のギャラリーの origin に書き換える */
    private const val ORIGIN = "https://gallery.memoanima.com"
    /** ★配る版は空。確かめ画面の印のビルドだけ scripts/mobile_build.ts が印を入れる（印なしの出力に印が無いことを走査で見る） */
    private const val DEV_MARK = ""
    private const val APP_ORIGIN = "https://tauri.localhost"
    private const val GESTURE_MS = 5000L
    private const val PART_BYTES = 4194304L
    private const val HANDOVER_KEEP_MS = 1800_000L
    private const val WORK_MAX = 536870912L // 512MiB（PC・出し入れの門番と同じ）
    private const val REDIRECT_URI = "com.arcana.memoanima:/auth"
    private const val CALLBACK_SCHEME = "com.arcana.memoanima"
    private const val PROFILE = "memoanima-gallery"
    private const val KEY_ALIAS = "memoanima_gallery_token"
    private const val TOKEN_FILE = "gallery-token.bin"
    private const val ASK_MS = 5000L
    private const val RECEIVE_JS_MS = 60_000L
    /** ★V246f (部G): 取得（/dl/<番号> へつなぎ始めてから取り終えるまで・転送を含む）の上限＝10 分。receive は受けてから 665 秒（鍵 5 秒＋取得 600 秒＋取り込み 60 秒）より前に必ず答える。
     *  数を変えるときは、先にギャラリーの線へ知らせる（ギャラリーのページは 720 秒待つ前提） */
    private const val FETCH_TOTAL_MS = 600_000L
    private val BLOCKED = setOf("https://checkout.stripe.com", "https://billing.stripe.com", "https://buy.stripe.com")
    private val STATUS_WORD = mapOf(401 to "not_logged_in", 403 to "not_logged_in", 404 to "not_found", 429 to "limit")
    /** 画面の JS から受ける操作の一覧（src/mobile/contract.json の galleryApp.ops と同じ・v246_smoke が突き合わせる）。ここに無い操作は断る */
    private val APP_OPS = setOf("show", "rect", "hide", "back", "forward", "reload", "stop", "share", "plan", "receiveGo", "receiveDone")
    private val WORK_ID = Regex("[0-9A-HJKMNP-TV-Z]{26}")
    private val BRIDGE_ID = Regex("[A-Za-z0-9_-]{1,64}")
    private val TAG = Regex("[0-9a-f]{16}")
    private val AUTH_LOGIN = Regex("/auth/(google|x|discord|apple)")
    private val WORK_PAGE = Regex("/w/[^/]+/?")
    private val DEFAULT_PORT_ORIGIN = Regex("^https://[^/:]+$")
  }

  private enum class Route { ALLOW, LOGIN, LOGOUT, EXTERNAL, BLOCK }

  private val ui = Handler(Looper.getMainLooper())
  /** ★レビュー 止める-1: Activity が作り直された（文字の大きさ・密度を変えた）あと、古い Activity の MAGallery は動かさない。破棄したあとの知らせ（通信の答え・時計・Cookie の支度）は全部捨てる
   *  （古い方が遅れて返った交換の答えで長い印を書き戻したり、新しい方の WebView の旗を書き換えたりしない） */
  @Volatile private var disposed = false
  private fun onUi(r: () -> Unit) {
    ui.post { if (!disposed) r() }
  }
  private fun onUiDelayed(ms: Long, r: () -> Unit) {
    ui.postDelayed({ if (!disposed) r() }, ms)
  }
  private val bg = Executors.newCachedThreadPool()
  private val rnd = SecureRandom()
  private val origin: String = ORIGIN.trimEnd('/')
  private val dev: Boolean = DEV_MARK.isNotEmpty()

  // ---- 状態（iOS の MAGallery と同じ旗）----
  private var web: WebView? = null
  private var shown = false
  private var everLoaded = false
  private var cookieReady = false
  private var loading = false
  private var busy = false
  private var pendingLogout = false
  private var loggingIn = false
  private var loginQueued = false
  private var postShown = false
  private var clearing = false
  private var clearAgain = false
  private val afterClear = mutableListOf<() -> Unit>()
  private var authGen = 0
  /** ★V249a: 課金（MA_IAP=1 の版だけ中身がある）。起動しただけでは作らない＝ギャラリーを開くか、ページが purchase を頼んだときに作る */
  private val iapLazy = lazy {
    maIapCreate(MAIapHost(
      activity = act,
      login = { authGen to tokenRead() },
      gen = { authGen },
      call = { path, token, body -> http(if (body == null) "GET" else "POST", path, token, body).let { it.status to it.body } },
      inBackground = { r -> if (!disposed) bg.execute { r() } },
      onMain = { r -> onUi(r) },
      later = { ms, r -> onUiDelayed(ms, r) },
      setBusy = { b -> busy = b },
      answer = { proxy, bid, extra, error -> bridgeReply(proxy, bid, extra, error) },
      dev = dev,
    ))
  }
  private val iap: MAIapHandler? get() = iapLazy.value
  /** 知らせを渡すだけのとき（作っていないなら作らない） */
  private val iapMade: MAIapHandler? get() = if (iapLazy.isInitialized()) iapLazy.value else null
  private var startPath: String? = null
  /** ★レビュー 直す-2: 隠れている間に描画プロセスが落ちたあと、次に開くときに読む道（開く道を指定されなければこれ。指定があればそちらが先） */
  private var recoverPath: String? = null
  private var lastPath: String = ""
  private var lastRect: JSONObject? = null
  /** 今の読み込みでいちばん外のページの失敗があった（Android の WebView は失敗のあとにも onPageFinished を呼ぶので、成功と見分ける）。onPageStarted で下ろす */
  private var loadErrored = false
  /** ★V246b: いちばん外のページの新しい書類が本当に始まった（onPageStarted が来た）あと、まだ onPageFinished で使っていない。
   *  止めた移動（stopLoading・204・shouldOverrideUrlLoading の true）は onPageStarted が来ないまま onPageFinished だけ来る。同じ書類の中の移動（#fragment）も同じ。
   *  この旗が無い onPageFinished は「読み終わった」ではない（iOS の didFinishNavigation と同じ意味）。ログアウトを始めたら下ろす（前の書類の終わりを後始末に使わない） */
  private var pageStarted = false
  /** ★V246b: こちらから loadUrl を出して、まだ新しい書類が始まっていない時刻（0＝無い）。Android の onPageStarted は書類が始まる（commit）ときに来るので、答えが遅いあいだ loading は false のまま。
   *  最初の読み込みの最中の［更新］が二重に読まないよう、この間は「読み込み中」と同じに数える（3 秒まで。何も来なくても読めなくならない） */
  private var loadIssuedAt = 0L
  /** ★V246c（A-261）: 今ページの <input type=file> が待っている結果の返し先。どの道でも必ず 1 回だけ返す（返さないと、そのページの欄が二度と開かない）。同時に 1 つ */
  private var chooserCb: ValueCallback<Array<Uri>>? = null
  private fun loadPending(): Boolean = loadIssuedAt != 0L && SystemClock.uptimeMillis() - loadIssuedAt < 3000

  // 渡す予定
  private var planPath: String? = null
  private var planName = ""
  private var planFormat = ""
  private var planSha = ""
  private var planParent: String? = null
  private var planSize = 0L
  private var planAt = 0L

  // 触れた時刻の見張り
  private var touching = false
  private var lastTouchEnd = 0L

  // 受け取りの待ち
  private val asks = HashMap<String, (Boolean) -> Unit>()
  private val dones = HashMap<String, (JSONObject) -> Unit>()

  // ログイン（Custom Tabs）
  private class AuthSession(val state: String, val verifier: String, val returnTo: String, val gen: Int) {
    var left = false
  }
  private var auth: AuthSession? = null

  private fun log(op: String, word: String = "") {
    Log.i("MemoAnima", "[V246 gallery] $op $word".trimEnd())
  }

  // ======================= 道の決まり（rules.ts の routeFor と同じ）=======================
  private fun originOf(u: Uri?): String {
    val s = u?.scheme ?: return ""
    val h = u.host ?: return ""
    val p = u.port
    val def = (s == "https" && (p == -1 || p == 443)) || (s == "http" && (p == -1 || p == 80))
    return if (def) "$s://$h" else "$s://$h:${if (p == -1) (if (s == "https") 443 else 80) else p}"
  }

  private fun sameOrigin(u: Uri?): Boolean = originOf(u) == origin

  private fun safeReturn(r: String?): String {
    if (r.isNullOrEmpty() || r[0] != '/' || r.startsWith("//") || r.contains('\\') || r.contains('\n') || r.contains('\r')) return "/"
    return r
  }

  private fun routeFor(u: Uri?, returnTo: Array<String?>? = null): Route {
    if (u == null) return Route.BLOCK
    if (u.toString() == "about:blank") return Route.ALLOW
    val o = originOf(u)
    if (BLOCKED.contains(o)) return Route.BLOCK
    if (o != origin) return if (u.scheme == "https") Route.EXTERNAL else Route.BLOCK
    val p = u.path ?: ""
    if (p == "/auth/logout") return Route.LOGOUT
    if (p == "/login") {
      if (returnTo != null) returnTo[0] = safeReturn(u.getQueryParameter("return_to"))
      return Route.LOGIN
    }
    if (AUTH_LOGIN.matches(p)) {
      if (returnTo != null) returnTo[0] = "/"
      return Route.LOGIN
    }
    return Route.ALLOW
  }

  private fun isPostPath(p: String): Boolean = p == "/post" || p.startsWith("/post/")
  /** handover を渡すのは道がちょうど /post のページだけ（約束 handover.page。/post/… は渡さない）。予定の寿命（isPostPath）とは分ける */
  private fun isHandoverPath(p: String): Boolean = p == "/post"
  private fun isWorkPagePath(p: String): Boolean = WORK_PAGE.matches(p)

  // ======================= 画面の JS との口（mbGallery）=======================
  fun attach() {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
      log("app", "no-listener")
      return
    }
    try {
      WebViewCompat.addWebMessageListener(app, "mbGallery", setOf(APP_ORIGIN)) { _, message, sourceOrigin, isMainFrame, reply ->
        appMessage(message, sourceOrigin, isMainFrame, reply)
      }
    } catch (e: Exception) {
      log("app", "attach-failed ${e.javaClass.simpleName}")
    }
  }

  /** ネイティブ → 画面の JS（事象）。作品名・道・印は載せない（receive の名札と名前だけは画面の取り込みに要る） */
  private fun emit(ev: JSONObject) {
    val js = ev.toString().replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    onUi { app.evaluateJavascript("window.__mbGallery && window.__mbGallery($js);", null) }
  }

  private fun emitState() {
    val w = web
    emit(
      JSONObject().put("type", "state").put("back", w?.canGoBack() ?: false).put("forward", w?.canGoForward() ?: false)
        .put("loading", loading).put("path", lastPath).put("shown", shown).put("loaded", everLoaded)
    )
  }

  private fun numOf(o: JSONObject, k: String): Double? {
    if (!o.has(k) || o.isNull(k)) return null
    val v = o.opt(k)
    if (v !is Number) return null
    val d = v.toDouble()
    return if (d.isNaN() || d.isInfinite()) null else d
  }

  private fun rectOk(m: JSONObject): Boolean = numOf(m, "x") != null && numOf(m, "y") != null && numOf(m, "w") != null && numOf(m, "h") != null

  private fun reply(proxy: JavaScriptReplyProxy, id: String, ok: Boolean, extra: JSONObject? = null, error: String? = null) {
    val o = JSONObject().put("id", id).put("ok", ok)
    if (error != null) o.put("error", error)
    if (extra != null) for (k in extra.keys()) o.put(k, extra.get(k))
    try {
      proxy.postMessage(o.toString())
    } catch (e: Exception) {
      log("reply", "failed")
    }
  }

  private fun appMessage(message: WebMessageCompat, sourceOrigin: Uri, isMainFrame: Boolean, proxy: JavaScriptReplyProxy) {
    val m = try { JSONObject(message.data ?: "") } catch (e: Exception) { null }
    val id = m?.optString("id", "") ?: ""
    // ★この口はアプリの画面（Tauri の頁）の main frame だけから受ける（WebMessageListener の allowedOriginRules でも絞っているが、ここでも確かめる）
    if (!isMainFrame || sourceOrigin.toString() != APP_ORIGIN) {
      log("app", "refused-origin")
      reply(proxy, id, false, error = "refused")
      return
    }
    val op = m?.opt("op") as? String
    if (m == null || op == null || !APP_OPS.contains(op)) {
      log("app", "refused-op")
      reply(proxy, id, false, error = "refused")
      return
    }
    when (op) {
      "show" -> {
        val sp = if (m.opt("path") is String) m.getString("path") else null
        // 道は / で始まる 1 つの道だけ（@ や // で別の行き先を作らせない）
        if (sp != null && safeReturn(sp) != sp) return reply(proxy, id, false, error = "refused")
        if (!rectOk(m)) return reply(proxy, id, false, error = "refused")
        val existed = web != null
        makeWebIfNeeded(sp)
        if (sp != null && web != null && everLoaded) {
          // 道を指定されて開き直すとき（投稿など）
          web?.loadUrl(origin + sp)
        } else if (web != null && existed && !everLoaded) {
          // 最初の読み込みが終わる前に道を指定された（読み込み前の［投稿］）／最初の読み込みが失敗したあとの出し直し。
          // 道を覚え（Cookie の支度の途中ならその支度の終わりが読む）、読み込みが始まっていたら取って代わる
          if (sp != null) startPath = sp
          // 道を指定しない出し直しで、渡す予定が無いなら、最初に開こうとした道（失敗した・ログインで止めた /post）をもう一度読まず、トップ（/）を読む
          else if (!planLive()) startPath = "/"
          if (cookieReady && (sp != null || !(loading || loadPending()))) { loadIssuedAt = SystemClock.uptimeMillis(); web?.loadUrl(origin + (startPath ?: "/")) }
        }
        lastRect = m
        placeRect(m)
        web?.visibility = View.VISIBLE
        shown = true
        emitState()
        reply(proxy, id, true)
        iap?.onShow() // ★V249a: 終わっていない取引の送り直し（ログインしていなければ店にも聞かない）
      }
      "rect" -> {
        if (!rectOk(m)) return reply(proxy, id, false, error = "refused")
        lastRect = m
        placeRect(m)
        reply(proxy, id, true)
      }
      "hide" -> {
        chooserFinish(null) // ★V246c: 隠したら、残っている選ぶ欄の頼みには null を返す
        web?.visibility = View.GONE
        shown = false
        emitState()
        reply(proxy, id, true)
        iapMade?.onHide() // ★V249a: 店のつなぎを閉じる（買っている・復元している最中は終わってから）
      }
      "back" -> { web?.goBack(); reply(proxy, id, true) }
      "forward" -> { web?.goForward(); reply(proxy, id, true) }
      "reload" -> {
        // WebView が無い・Cookie の支度の途中なら読まない（支度の終わりが startPath を 1 回だけ読む。支度の前に読むと ma_app の Cookie が付かず、終わりでもう 1 回読む）
        val w = web
        if (w == null || !cookieReady) return reply(proxy, id, true)
        if (!everLoaded && (loading || loadPending())) return reply(proxy, id, true) // 最初の読み込みの最中（答えを待っている間も）は読み直さない（［もう一度］は show のすぐあとに reload を送るので、二重に読まない）
        if (w.url != null && w.url != "about:blank") {
          loadIssuedAt = SystemClock.uptimeMillis()
          w.reload()
        } else {
          // まだ何も読めていない WebView の読み直しも、渡す予定が無ければトップ（ログインをやめた /post を読み直さない）
          if (!planLive()) startPath = "/"
          loadIssuedAt = SystemClock.uptimeMillis()
          w.loadUrl(origin + (startPath ?: "/"))
        }
        reply(proxy, id, true)
      }
      "stop" -> {
        // Android の WebView は止めたあと読み込み中のまま戻らない形（iOS の A-255）が無いので、止めたらすぐ「読み込み中でない」にする
        web?.stopLoading()
        loading = false
        loadIssuedAt = 0L
        emitState()
        reply(proxy, id, true)
      }
      "share" -> { share(); reply(proxy, id, true) }
      "plan" -> setPlan(m, proxy, id)
      "receiveGo" -> {
        val rq = m.optString("req", "")
        val cb = asks[rq]
        if (cb != null && m.opt("ok") is Boolean) {
          asks.remove(rq)
          cb(m.getBoolean("ok"))
        }
        reply(proxy, id, true)
      }
      "receiveDone" -> {
        val rq = m.optString("req", "")
        val cb = dones[rq]
        if (cb != null) {
          dones.remove(rq)
          cb(m)
        }
        reply(proxy, id, true)
      }
      else -> reply(proxy, id, false)
    }
  }

  private fun placeRect(r: JSONObject) {
    val w = web ?: return
    val d = app.resources.displayMetrics.density
    val x = numOf(r, "x") ?: return
    val y = numOf(r, "y") ?: return
    val ww = numOf(r, "w") ?: return
    val hh = numOf(r, "h") ?: return
    val lp = FrameLayout.LayoutParams(Math.round(Math.max(0.0, ww) * d).toInt(), Math.round(Math.max(0.0, hh) * d).toInt())
    lp.leftMargin = Math.round(x * d).toInt()
    lp.topMargin = Math.round(y * d).toInt()
    w.layoutParams = lp
  }

  private fun share() {
    val w = web ?: return
    val u = Uri.parse(w.url ?: return)
    if (!sameOrigin(u)) return // ギャラリーの origin のときだけ
    if (u.path == "/app/v1/enter") return // 入る札つきの URL は共有しない
    try {
      val send = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, u.toString())
      }
      act.startActivity(Intent.createChooser(send, null))
    } catch (e: Exception) {
      log("share", "failed")
    }
  }

  // ======================= WebView を作る・捨てる =======================
  private fun profileSupported(): Boolean = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)

  private fun cookieManager(): CookieManager {
    if (profileSupported()) {
      try {
        val p = androidx.webkit.ProfileStore.getInstance().getOrCreateProfile(PROFILE)
        return p.cookieManager
      } catch (e: Exception) {
        log("profile", "cookie-failed")
      }
    }
    return CookieManager.getInstance()
  }

  private fun setCookieThen(then: () -> Unit) {
    val cm = cookieManager()
    cm.setAcceptCookie(true)
    cm.setCookie(origin + "/", "ma_app=android; Path=/; Secure; SameSite=Lax") {
      cm.flush()
      onUi(then)
    }
  }

  @android.annotation.SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
  private fun makeWebIfNeeded(path: String?) {
    if (web != null) return
    val w = WebView(act)
    if (profileSupported()) {
      try {
        WebViewCompat.setProfile(w, PROFILE)
      } catch (e: Exception) {
        log("profile", "set-failed")
      }
    }
    val s = w.settings
    s.javaScriptEnabled = true
    s.domStorageEnabled = true
    s.allowFileAccess = false
    s.allowContentAccess = false
    s.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
    s.setSupportMultipleWindows(true)
    s.javaScriptCanOpenWindowsAutomatically = false
    s.setGeolocationEnabled(false)
    w.setBackgroundColor(Color.TRANSPARENT)
    if (dev) WebView.setWebContentsDebuggingEnabled(true) // 確かめ画面の印のビルドだけ
    CookieManager.getInstance().setAcceptThirdPartyCookies(w, false)
    w.webViewClient = client(w)
    w.webChromeClient = chrome(w)
    w.visibility = View.GONE
    w.setOnTouchListener { _, ev ->
      when (ev.actionMasked) {
        MotionEvent.ACTION_DOWN -> touching = true
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          touching = false
          lastTouchEnd = SystemClock.uptimeMillis()
        }
      }
      false
    }
    // 橋: origin は 1 つだけ・addJavascriptInterface は使わない
    if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
      try {
        WebViewCompat.addWebMessageListener(w, "memoanima", setOf(origin)) { _, message, sourceOrigin, isMainFrame, proxy ->
          bridgeMessage(message, sourceOrigin, isMainFrame, proxy)
        }
      } catch (e: Exception) {
        log("bridge", "attach-failed ${e.javaClass.simpleName}")
      }
    }
    web = w
    everLoaded = false
    loading = false
    val parent = app.parent as? ViewGroup
    if (parent != null) parent.addView(w, FrameLayout.LayoutParams(0, 0)) else act.addContentView(w, FrameLayout.LayoutParams(0, 0))
    val p = if (!path.isNullOrEmpty()) path else recoverPath ?: "/"
    recoverPath = null
    startPath = p
    cookieReady = false
    // ★V246g: 起動のときに止めた WebView の通信（MainActivity.closeNet）を、ここで外してから読み始める
    MainActivity.openNet {
      setCookieThen {
        // 支度の途中で作り直し（メモリ・描画プロセス）→ 新しい WebView が作られていたら、古い支度の終わりは何もしない
        if (web !== w) return@setCookieThen
        // Cookie の支度ができるまでに［投稿］などで開く道が変わっていたら、変わったあとの道（startPath）を読む
        cookieReady = true
        loadIssuedAt = SystemClock.uptimeMillis()
        w.loadUrl(origin + (startPath ?: p))
      }
    }
  }

  /** ★V246c: ファイルを選ぶ欄の結果を返す（us が null・空＝やめた／失敗）。残っていなければ何もしない＝必ず 1 回。記録は種類と数だけ（名前・URI は書かない） */
  private fun chooserFinish(us: List<Uri>?) {
    val cb = chooserCb ?: return
    chooserCb = null
    act.galleryPickDrop()
    val list = if (us != null && us.isNotEmpty()) us else null
    try {
      cb.onReceiveValue(list?.toTypedArray())
    } catch (e: Exception) {
      log("chooser", "return-failed")
    }
    log("chooser", if (list != null) "ok ${list.size}" else "cancel 0")
  }

  /** WebView だけを捨てる（渡す予定は残す） */
  private fun dropWeb() {
    chooserFinish(null) // ★V246c: 選ぶ欄の頼みが残っていれば null で返す（WebView を捨てるとき・Activity の破棄のとき）
    val w = web ?: return
    web = null
    (w.parent as? ViewGroup)?.removeView(w)
    try {
      w.stopLoading()
      w.webViewClient = WebViewClient()
      w.destroy()
    } catch (e: Exception) {
      log("drop", "failed")
    }
    everLoaded = false
    cookieReady = false
    loading = false
    // ★V246b（独立のレビュー FIX-1）: 古い WebView の「始まった」「失敗した」「読み込みを出した」を、新しい WebView へ持ち越さない
    //  （持ち越すと、新しい WebView の最初の止めた移動の終わりが「読み終わった」になって、白い画面が残る）
    pageStarted = false
    loadErrored = false
    loadIssuedAt = 0L
    touching = false
  }

  private fun clearPlan() {
    planPath = null; planName = ""; planFormat = ""; planSha = ""; planParent = null; planSize = 0; planAt = 0
  }

  private fun destroyWeb() {
    if (web == null) return
    dropWeb()
    clearPlan()
    iapMade?.onHide()
  }

  /** MainActivity.onDestroy から。この MAGallery は二度と動かさない（古い Activity の遅れた知らせを捨てる・WebView と通信の係を止める） */
  fun dispose() {
    iapMade?.dispose()
    disposed = true
    ui.removeCallbacksAndMessages(null)
    asks.clear()
    dones.clear()
    auth = null
    dropWeb()
    bg.shutdownNow()
  }

  /** メモリが足りないと OS が知らせたら、隠しているギャラリーの WebView を消してよい（次に開いたときに作り直す） */
  fun onTrim(level: Int) {
    if (web == null || shown) return
    if (level >= 15 && level != 20) {
      log("memory", "drop")
      destroyWeb()
    }
  }

  /** 作り直したあとに読む道。今の URL があればそれ・無ければ startPath。ログインやログアウトの道は読まない・渡す予定が生きていない /post は読まない */
  private fun resumePath(cur: String?): String {
    var p: String? = startPath
    if (cur != null) {
      p = null
      val u = Uri.parse(cur)
      if (sameOrigin(u) && routeFor(u) == Route.ALLOW) {
        p = u.encodedPath ?: "/"
        u.encodedQuery?.let { p += "?$it" }
        u.encodedFragment?.let { p += "#$it" }
      }
    }
    if (p.isNullOrEmpty()) return "/"
    if (!planLive() && isPostPath(p.substringBefore('?'))) return "/"
    return p
  }

  private fun rebuildAfterProcessGone(cur: String?) {
    log("process", "gone")
    val p = resumePath(cur)
    val wasShown = shown
    dropWeb()
    if (wasShown) {
      makeWebIfNeeded(p)
      lastRect?.let { placeRect(it) }
      web?.visibility = View.VISIBLE
    } else {
      recoverPath = p
    }
    emitState()
  }

  private fun planLive(): Boolean = planPath != null && SystemClock.uptimeMillis() - planAt <= HANDOVER_KEEP_MS

  // ======================= WebViewClient =======================
  private fun client(w: WebView): WebViewClient = object : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
      if (view !== web) return true
      if (!request.isForMainFrame) {
        // iframe の中の移動は止めない（埋め込みの再生など）。ただし開かない行き先（Stripe の一覧・https でない形）は iframe でも止める（about・blob・data の中身は通す）。
        // ★WebView が iframe のサーバー転送の行き先でこの関数を呼ぶかは版による（呼ばれない版では shouldInterceptRequest の最初の要求だけが網＝報告の「記録」）
        val su = request.url
        return routeFor(su) == Route.BLOCK && su.scheme != "about" && su.scheme != "blob" && su.scheme != "data"
      }
      return navigate(request.url)
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
      // Stripe は、いちばん外でも iframe でも開かない（iframe の中の移動はここで止める）。開かない行き先（https でない形）も iframe では止める
      val u = request.url
      // ★レビュー 止める-2: POST などは shouldOverrideUrlLoading が呼ばれない（Android の決まり）。いちばん外のページの GET 以外の移動もここで同じ決まりに通す。
      //  止める移動（login・外・Stripe）は答えを 204 で返し（今のページのまま）、native の動き（ログインを始める・ログアウトの後始末・外のブラウザ）は主スレッドで 1 回だけする
      if (request.isForMainFrame && request.method != "GET") {
        val rt = arrayOfNulls<String>(1)
        when (routeFor(u, rt)) {
          Route.ALLOW -> return null
          Route.LOGOUT -> {
            onUi { if (view === web && !pendingLogout) beginLogout() }
            return null
          }
          Route.LOGIN -> onUi {
            if (view === web) {
              loginQueued = true
              startLogin(rt[0] ?: "/")
            }
          }
          Route.EXTERNAL -> onUi { if (view === web) openExternal(u) }
          Route.BLOCK -> log("nav", "block-post")
        }
        // 204（中身なし）で返す: いちばん外のページの移動が 204 だと WebView は今のページのまま動かない（403 を返すと、ギャラリーのページが空の頁に置き換わる）
        return WebResourceResponse("text/plain", "utf-8", 204, "No Content", emptyMap(), ByteArrayInputStream(ByteArray(0)))
      }
      val o = originOf(u)
      val blocked = BLOCKED.contains(o)
      val badFrame = !request.isForMainFrame && u.scheme != "https" && u.scheme != "about" && u.scheme != "blob" && u.scheme != "data"
      if (blocked || badFrame) {
        log("nav", "block-request")
        return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))
      }
      return null
    }

    override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
      if (view !== web) return
      loading = true
      loadIssuedAt = 0L
      loadErrored = false
      pageStarted = true
      // /post の新しい書類が始まったら、前の /post の表示済みを持ち越さない（読み込みが途中で失敗しても、ログインのあと戻った先で早く postDone が出ない）。
      // /post 以外へ変わるときは触らない（投稿が済んで作品のページへ移る知らせの順が分からないので、postDone に要る表示済みを先に消さない）
      val u = if (url != null) Uri.parse(url) else null
      if (u != null && sameOrigin(u) && isPostPath(u.path ?: "")) postShown = false
      emitState()
    }

    override fun onPageFinished(view: WebView, url: String?) {
      if (view !== web) return
      loading = false
      loadIssuedAt = 0L
      // ★V246b: 「読み終わった」は、いちばん外のページの新しい書類が始まって（onPageStarted）、失敗なく終わったときだけ。
      //  止めた移動・失敗のあと・同じ書類の中の移動の onPageFinished は、loading を下ろして state を知らせるだけ
      //  （立てると［もう一度］の箱が消えて白い画面が残る・ログアウトの後始末が先に走る）
      val real = pageStarted && !loadErrored
      pageStarted = false
      if (!real) {
        emitState()
        return
      }
      everLoaded = true
      val u = if (url != null) Uri.parse(url) else null
      if (u != null && sameOrigin(u) && isPostPath(u.path ?: "")) postShown = true // /post が本当に表示された
      finishLogoutIfPending()
      emit(JSONObject().put("type", "loaded"))
      emitState()
    }

    override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
      if (view !== web) return
      val u = if (url != null) Uri.parse(url) else null
      // 渡す予定の寿命は、ページが本当に変わったとき（同じ書類の中の移動も）ここで見る。ログインの途中の入る札の道は数えない。
      // サーバーの転送で /login（と /auth/*）へ向かう URL も数えない
      if (loadErrored) {
        // ★V246b（レビュー 直す）: つながらなかった移動のあとの失敗のページの URL（onReceivedError のあとに来る）は、ページが変わったことに数えない
        //  （数えると、表示中の /post から作品のページへの移動が失敗したとき、投稿していないのに予定を消して postDone が出る）
      } else if (u != null && sameOrigin(u) && u.path != "/app/v1/enter" && routeFor(u) != Route.LOGIN) {
        val p = u.path ?: "/"
        pathChanged(p)
        // 読み込み中でないときに /post へ変わった＝同じ書類の中の移動（pushState）。onPageFinished は来ないので、ここで表示済みと数える。
        // 読み込み中（サーバーの転送の途中の URL）は数えない。つながらなかった移動のあとの失敗のページ（doUpdateVisitedHistory が来る）も数えない（★V246b）。ログインの保護の間も数えない
        if (isPostPath(p) && !loading && !loadErrored && !loggingIn && !loginQueued) postShown = true
        lastPath = p
      } else if (u == null || !sameOrigin(u)) {
        lastPath = ""
      }
      emitState()
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
      if (view !== web || !request.isForMainFrame) return
      loading = false
      loadIssuedAt = 0L
      loadErrored = true
      finishLogoutIfPending()
      log("load", if (everLoaded) "failed-later" else "failed-first")
      if (!everLoaded) emit(JSONObject().put("type", "loadFailed"))
      emitState()
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
      if (view !== web) return true
      rebuildAfterProcessGone(view.url)
      return true
    }
  }

  /** いちばん外のページの移動の決まり。true＝止める（ページは移らない） */
  private fun navigate(u: Uri): Boolean {
    val rt = arrayOfNulls<String>(1)
    return when (routeFor(u, rt)) {
      Route.ALLOW -> false
      Route.LOGOUT -> {
        beginLogout()
        false
      }
      Route.LOGIN -> {
        log("nav", "login")
        loginQueued = true // 止める前に立てる（止めたあと URL が戻る知らせが先に届いても予定を消さない）
        startLogin(rt[0] ?: "/")
        true
      }
      Route.EXTERNAL -> {
        log("nav", "external")
        openExternal(u)
        true
      }
      Route.BLOCK -> {
        log("nav", "block")
        true
      }
    }
  }

  private fun openExternal(u: Uri) {
    if (u.scheme != "https") return // http: は開かない
    try {
      act.startActivity(Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE))
    } catch (e: Exception) {
      log("external", "failed")
    }
  }

  /** 新しい窓（target=_blank・window.open）も同じ決まり。ギャラリーの origin なら同じ WebView で開く */
  private fun chrome(w: WebView): WebChromeClient = object : WebChromeClient() {
    /** ★V246c（A-261）: ページの <input type="file">。Android の WebView はこれを作らないと押しても何も出ない。権限は足さない（写真の選択と OS の文書の選択）。カメラ（capture）は出さない */
    override fun onShowFileChooser(view: WebView, filePathCallback: ValueCallback<Array<Uri>>, fileChooserParams: FileChooserParams): Boolean {
      // 今の WebView・出ているときだけ受ける（捨てた古い WebView・隠れている・破棄したあとは、出さずに null を返す）
      if (view !== w || view !== web || !shown || disposed) {
        try { filePathCallback.onReceiveValue(null) } catch (e: Exception) {}
        log("chooser", "refused 0")
        return true
      }
      chooserFinish(null) // 前の頼みが残っていれば、前の方に null を返してから受ける（同時に 1 つ）
      chooserCb = filePathCallback
      val types = (fileChooserParams.acceptTypes ?: emptyArray()).map { it.trim() }.filter { it.isNotEmpty() }
      // accept が image/* などの画像だけなら写真の選択。ほか（拡張子だけの .memoanima・混ざり・無し）は種類で絞れないので全部見せる
      val imageOnly = types.isNotEmpty() && types.all { it.startsWith("image/") }
      val multiple = fileChooserParams.mode == FileChooserParams.MODE_OPEN_MULTIPLE
      val started = act.galleryPick(imageOnly, multiple) { us -> chooserFinish(us) }
      if (!started) { // 選ぶ画面を出せなかった＝すぐ null を返す（欄が開かなくならない）
        chooserCb = null
        try { filePathCallback.onReceiveValue(null) } catch (e: Exception) {}
        log("chooser", "refused 0")
      }
      return true
    }

    override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
      if (view !== web) return false
      val t = WebView(act)
      t.webViewClient = object : WebViewClient() {
        private var done = false
        private fun take(u: Uri?) {
          if (done) return
          done = true
          if (web !== w) { // ★レビュー 直す-3: この窓を開いた WebView が作り直されたあとの知らせは、新しい WebView に当てない
            ui.post { try { t.destroy() } catch (e: Exception) {} }
            return
          }
          if (u != null) {
            val rt = arrayOfNulls<String>(1)
            when (routeFor(u, rt)) {
              Route.ALLOW, Route.LOGOUT -> {
                if (routeFor(u) == Route.LOGOUT) beginLogout()
                web?.loadUrl(u.toString())
              }
              Route.LOGIN -> {
                loginQueued = true
                startLogin(rt[0] ?: "/")
              }
              Route.EXTERNAL -> openExternal(u)
              Route.BLOCK -> log("nav", "block-window")
            }
          }
          onUi {
            try { t.destroy() } catch (e: Exception) {}
          }
        }
        override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
          take(r.url)
          return true
        }
        override fun onPageStarted(v: WebView, url: String?, f: android.graphics.Bitmap?) {
          if (url != null) take(Uri.parse(url))
        }
      }
      val transport = resultMsg.obj as WebView.WebViewTransport
      transport.webView = t
      resultMsg.sendToTarget()
      return true
    }
  }

  // ======================= 渡す予定（投稿）=======================
  /** 道が /post を離れたら渡す予定を消す。投稿画面から作品のページへ移ったら（投稿が済んだ）画面の JS へ知らせる。呼ぶのは URL の見張り（doUpdateVisitedHistory）だけ */
  private fun pathChanged(path: String) {
    // ログインの途中（OS のブラウザ・入る札の交換）は予定を消さない。止めた /login の転送で URL が前のページへ戻って見えても、予定は残す。後回しで待っている間（loginQueued）も同じ
    if (loggingIn || loginQueued) return
    val wasPost = isPostPath(lastPath) && postShown
    if (!isPostPath(path)) {
      // postDone はアプリが渡した予定がまだあるときだけ（予定の無い /post で別の物を投稿しても、前の続きの控えを消さない）。
      // 続きの元の作品のページへ戻った（［戻る］や頭の「親の作品」）ときは、投稿が済んだことにしない
      val hadPlan = planPath != null
      val par = planParent
      val toParent = !par.isNullOrEmpty() && (path == "/w/$par" || path == "/w/$par/")
      if (planPath != null) clearPlan()
      postShown = false
      if (wasPost && hadPlan && !toParent && isWorkPagePath(path)) emit(JSONObject().put("type", "postDone"))
    }
  }

  private fun setPlan(m: JSONObject, proxy: JavaScriptReplyProxy, id: String) {
    val tag = m.opt("tag") as? String
    val name = (m.opt("name") as? String) ?: "work"
    val parentRaw = m.opt("parent") as? String
    val parent = if (parentRaw != null && WORK_ID.matches(parentRaw)) parentRaw else null
    if (tag == null || tag.length != 16 || !TAG.matches(tag)) return reply(proxy, id, false)
    bg.execute {
      val f = outFile(tag)
      var size = 0L
      var hex = ""
      var fmt: String? = null
      if (f != null) {
        try {
          val md = MessageDigest.getInstance("SHA-256")
          f.inputStream().use { i ->
            val buf = ByteArray(1 shl 20)
            while (true) {
              val k = i.read(buf)
              if (k < 0) break
              md.update(buf, 0, k)
              size += k
            }
          }
          hex = md.digest().joinToString("") { "%02x".format(it) }
          fmt = when (f.extension.lowercase()) {
            "memoanima", "animemo" -> "memoanima"
            "kwz" -> "kwz"
            // ★V246f (部E): .ppm は渡さない（ギャラリーの投稿画面は読まない。画面の決まりを抜けても、ここで断る）
            "ppm" -> null
            else -> null
          }
        } catch (e: Exception) {
          fmt = null
        }
      }
      onUi {
        if (f == null || fmt == null) return@onUi reply(proxy, id, false)
        planPath = f.path; planName = name; planFormat = fmt; planSha = hex; planSize = size; planParent = parent; planAt = SystemClock.uptimeMillis()
        reply(proxy, id, true, JSONObject().put("size", size))
      }
    }
  }

  /** 名札（outWork が作った書き出しの一時の場所＝cacheDir/memoanima-io/out/<名札>）の、終えたファイル。書きかけ・リンク・名札の形が違うものは断る（Rust の iotmp::out_finished と同じ決まり） */
  private fun outFile(tag: String): File? {
    if (!TAG.matches(tag)) return null
    return try {
      val base = File(act.cacheDir, "memoanima-io/out").canonicalFile
      val td = File(base, tag)
      if (!td.isDirectory || java.nio.file.Files.isSymbolicLink(td.toPath())) return null
      if (td.canonicalFile.parentFile != base) return null
      td.listFiles()?.sortedBy { it.name }?.firstOrNull { f ->
        f.name != "data.part" && f.name != "ext" && f.isFile && !java.nio.file.Files.isSymbolicLink(f.toPath())
      }
    } catch (e: Exception) {
      null
    }
  }

  // ======================= 橋（memoanima）=======================
  private fun gestureFresh(): Boolean {
    if (touching) return true
    if (lastTouchEnd <= 0) return false
    return SystemClock.uptimeMillis() - lastTouchEnd <= GESTURE_MS
  }

  private fun bridgeReply(proxy: JavaScriptReplyProxy, bid: String, extra: JSONObject?, error: String?) {
    reply(proxy, bid, error == null, extra, error)
  }

  private fun bridgeMessage(message: WebMessageCompat, sourceOrigin: Uri, isMainFrame: Boolean, proxy: JavaScriptReplyProxy) {
    // ① origin とフレーム: ギャラリーの origin と完全に一致・いちばん外のページだけ（別の origin の iframe・main frame でない物は答えない）
    if (!isMainFrame || sourceOrigin.toString() != origin) {
      log("bridge", "refused-origin")
      bridgeReply(proxy, "", null, "invalid")
      return
    }
    val m = try { JSONObject(message.data ?: "") } catch (e: Exception) { null }
    val bid = m?.opt("id") as? String
    val op = m?.opt("op") as? String
    val args = (m?.opt("args") as? JSONObject) ?: JSONObject()
    if (m == null || bid == null || !BRIDGE_ID.matches(bid) || op == null) {
      bridgeReply(proxy, "", null, "invalid")
      return
    }
    // ② 同時に 1 つ（どの操作も先に見る）
    if (busy) {
      log("bridge", "busy")
      bridgeReply(proxy, bid, null, "busy")
      return
    }
    // ③ 触れてから 5 秒以内（receive と purchase だけ。handover は見ない＝渡すのは利用者がアプリで［投稿］を押した作品だけ・/post のページからだけ・期限つき。約束 bridge.accept）
    // ★V249a: purchase の mode が info のとき（値段を聞くだけ・ギャラリーへ通信しない）は、触れてからの確かめをしない（約束 bridge.accept・iOS と同じ）
    val priceOnly = op == "purchase" && args.opt("mode") == "info"
    if ((op == "receive" || op == "purchase") && !priceOnly && !gestureFresh()) {
      log("bridge", "no_gesture")
      bridgeReply(proxy, bid, null, "no_gesture")
      return
    }
    when (op) {
      "purchase" -> {
        val s = iap
        if (s == null) bridgeReply(proxy, bid, null, "not_available") else s.purchase(args, bid, proxy)
      }
      "handover" -> handover(args, bid, proxy)
      "receive" -> receive(args, bid, proxy)
      else -> bridgeReply(proxy, bid, null, "invalid")
    }
  }

  private fun handover(args: JSONObject, bid: String, proxy: JavaScriptReplyProxy) {
    val cur = web?.url?.let { Uri.parse(it) }
    if (cur == null || !sameOrigin(cur) || !isHandoverPath(cur.path ?: "")) return bridgeReply(proxy, bid, null, "wrong_page")
    val path = planPath
    if (path == null || SystemClock.uptimeMillis() - planAt > HANDOVER_KEEP_MS) {
      clearPlan()
      return bridgeReply(proxy, bid, null, "nothing")
    }
    val pv = args.opt("part")
    if (pv !is Number) return bridgeReply(proxy, bid, null, "invalid")
    val pd = pv.toDouble()
    val parts = Math.max(1L, (planSize + PART_BYTES - 1) / PART_BYTES)
    if (pd.isNaN() || pd < 0 || pd != Math.floor(pd) || pd >= parts) return bridgeReply(proxy, bid, null, "invalid")
    val part = pd.toLong()
    busy = true
    val name = planName; val fmt = planFormat; val sha = planSha; val parent = planParent; val size = planSize
    bg.execute {
      var data: ByteArray? = null
      try {
        java.io.RandomAccessFile(path, "r").use { f ->
          f.seek(part * PART_BYTES)
          val n = Math.min(PART_BYTES, size - part * PART_BYTES).toInt()
          val b = ByteArray(n)
          f.readFully(b)
          data = b
        }
      } catch (e: Exception) {
        data = null
      }
      onUi {
        busy = false
        val d = data
        if (d == null) return@onUi bridgeReply(proxy, bid, null, "failed")
        val ex = JSONObject().put("name", name).put("format", fmt).put("size", size).put("sha256", sha).put("parts", parts).put("part", part)
          .put("data", Base64.encodeToString(d, Base64.NO_WRAP)).put("parent", parent ?: JSONObject.NULL)
        bridgeReply(proxy, bid, ex, null)
      }
    }
  }

  private fun receive(args: JSONObject, bid: String, proxy: JavaScriptReplyProxy) {
    // ページの JSON の値は型を信用しない。文字列だけを読む
    val wid = args.opt("work_id") as? String
    val intent = args.opt("intent") as? String
    // 番号の形を確かめる。ページから URL は受け取らない（アプリが組む）。通信はこのあと
    if (wid == null || !WORK_ID.matches(wid) || (intent != "download" && intent != "continue")) {
      log("receive", "invalid")
      return bridgeReply(proxy, bid, null, "invalid")
    }
    busy = true
    val req = UUID.randomUUID().toString().replace("-", "")
    var answered = false
    val finish: (String?, JSONObject?) -> Unit = fin@{ err, ex ->
      if (answered) return@fin
      answered = true
      busy = false
      asks.remove(req)
      dones.remove(req)
      if (err != null) log("receive", err)
      bridgeReply(proxy, bid, ex, err)
      // 画面の JS が取った出し入れの鍵を放させる（通信の失敗・断りは JS まで届かないので、終わりは必ず知らせる）
      emit(JSONObject().put("type", "receiveEnd").put("req", req))
    }
    // 1. 出し入れの鍵を画面の JS に取らせる（取れなければ busy）
    asks[req] = { ok ->
      if (!ok) finish("busy", null) else fetch(wid, req, intent, finish)
    }
    emit(JSONObject().put("type", "receiveAsk").put("req", req).put("intent", intent))
    onUiDelayed(ASK_MS) {
      if (asks.containsKey(req)) {
        asks.remove(req)
        finish("failed", null)
      }
    }
  }

  private fun cookieHeader(): String = cookieManager().getCookie(origin + "/") ?: ""

  /** 取得全体の上限。★V246g: 確かめ画面の印の版だけ、cache/ma-gal-dl-sec に秒（1〜600）を書くと短くして試せる（配る版は FETCH_TOTAL_MS のまま） */
  private fun fetchTotalMs(): Long {
    if (!dev) return FETCH_TOTAL_MS
    val s = try { File(act.cacheDir, "ma-gal-dl-sec").readText().trim().toLongOrNull() } catch (e: Exception) { null }
    return if (s != null && s in 1L..600L) s * 1000L else FETCH_TOTAL_MS
  }

  private fun fetch(wid: String, req: String, intent: String, finish: (String?, JSONObject?) -> Unit) {
    val hdr = cookieHeader()
    // ★V246f (部G): 取得全体の上限。時間が来たら今つないでいる口を切って読みを失敗させる（少しずつ届き続けても、いつまでも答えないことが無いように）
    val total = fetchTotalMs()
    val deadline = SystemClock.uptimeMillis() + total // ★V246f（レビューの止める）: つなぐ・読むの待ちも残りの時間で切る（切るのが間に合わなくても、上限を大きく越えない）
    val fetchOver = java.util.concurrent.atomic.AtomicBoolean(false)
    val timedOut = java.util.concurrent.atomic.AtomicBoolean(false)
    val live = java.util.concurrent.atomic.AtomicReference<HttpURLConnection?>(null)
    onUiDelayed(total) {
      if (!fetchOver.get()) {
        timedOut.set(true)
        try { live.get()?.disconnect() } catch (e: Exception) { log("receive", "disconnect-failed ${e.javaClass.simpleName}") } // 切れなくても、読みのほうが時間で止まる
      }
    }
    bg.execute {
      val tag = UUID.randomUUID().toString().replace("-", "").substring(0, 16)
      val dir = File(act.cacheDir, "memoanima-io/in/$tag")
      var name = "gallery-" + wid.substring(0, 8)
      var err: String? = null
      try {
        dir.mkdirs()
        var url = URL("$origin/dl/$wid")
        var hops = 0
        var conn: HttpURLConnection? = null
        while (true) {
          if (timedOut.get()) throw IOException("timeout")
          conn = url.openConnection() as HttpURLConnection
          live.set(conn)
          if (timedOut.get()) { conn.disconnect(); throw IOException("timeout") } // 時計がつなぐ前に鳴っていたら、この口を使わない
          val left = (deadline - SystemClock.uptimeMillis()).coerceAtLeast(1L)
          conn.instanceFollowRedirects = false // 転送はこちらで見る（ギャラリーの origin の中だけ追う・/login への転送は追わない）
          conn.connectTimeout = minOf(30000L, left).toInt()
          conn.readTimeout = minOf(30000L, left).toInt()
          conn.useCaches = false
          if (hdr.isNotEmpty()) conn.setRequestProperty("Cookie", hdr)
          val st = conn.responseCode
          if (st in 300..399) {
            val loc = conn.getHeaderField("Location")
            conn.disconnect()
            val next = if (loc == null) null else try { Uri.parse(URL(url, loc).toString()) } catch (e: Exception) { null }
            if (next == null || !sameOrigin(next) || ++hops > 5) { err = "failed"; conn = null; break }
            if (next.path == "/login") { err = "not_logged_in"; conn = null; break }
            url = URL(next.toString())
            continue
          }
          break
        }
        if (err == null && conn != null) {
          val st = conn.responseCode
          if (st !in 200..299) {
            err = STATUS_WORD[st] ?: "failed"
            conn.disconnect()
          } else {
            val cd = conn.getHeaderField("Content-Disposition")
            if (cd != null) {
              val i = cd.indexOf("filename=\"")
              if (i >= 0) {
                val rest = cd.substring(i + 10)
                val e = rest.indexOf('"')
                if (e >= 0) {
                  val n = rest.substring(0, e).substringAfterLast('/').substringAfterLast('\\')
                  if (n.isNotEmpty()) name = n
                }
              }
            }
            if (conn.contentLengthLong > WORK_MAX) {
              err = "too_large"
              conn.disconnect()
            } else {
              val tmp = File(dir, "data.tmp")
              var n = 0L
              conn.inputStream.use { i ->
                java.io.FileOutputStream(tmp).use { o ->
                  val buf = ByteArray(1 shl 20)
                  while (true) {
                    val k = i.read(buf)
                    if (k < 0) break
                    n += k
                    if (timedOut.get()) throw IOException("timeout") // ★V246f (部G): 取得の上限（10 分）
                    if (n > WORK_MAX) throw IOException("too-large") // 取りながら数える（門番）
                    o.write(buf, 0, k)
                  }
                  o.fd.sync()
                }
              }
              conn.disconnect()
              if (!tmp.renameTo(File(dir, "data"))) throw IOException("rename")
              File(dir, "meta.json").writeText(JSONObject().put("tag", tag).put("name", name).put("size", n).toString())
            }
          }
        }
      } catch (e: Exception) {
        // 例外の文には URL や名前が入りうるので書かない（種類だけ）
        log("receive", "fetch-failed ${e.javaClass.simpleName}")
        err = if (e.message == "too-large") "too_large" else "failed"
      }
      fetchOver.set(true)
      live.set(null)
      if (timedOut.get() && err == null) err = "failed" // 時間が来たあとに読み終わった物は使わない（上限を越えて答えを遅らせない）
      if (err != null) dir.deleteRecursively()
      onUi {
        if (err != null) return@onUi finish(err, null)
        // 2. 画面の JS へ名札を渡し、取り込みの答えを待つ（60 秒答えなければ failed）
        dones[req] = { r ->
          if (r.optBoolean("ok", false)) finish(null, JSONObject().put("name", r.optString("name", "")))
          else finish((r.opt("error") as? String) ?: "failed", null)
        }
        emit(JSONObject().put("type", "receive").put("req", req).put("tag", tag).put("name", name).put("workId", wid).put("intent", intent))
        onUiDelayed(RECEIVE_JS_MS) {
          if (dones.containsKey(req)) {
            dones.remove(req)
            // 答えが来なかった物の名札は画面の JS に捨てさせる（一時の物を残さない）。済んでいれば何も起きない
            emit(JSONObject().put("type", "receiveDrop").put("req", req).put("tag", tag))
            finish("failed", null)
          }
        }
      }
    }
  }

  // ======================= ログイン（Custom Tabs・PKCE）=======================
  private data class Http(val status: Int, val body: String?)

  private fun http(method: String, path: String, bearer: String?, body: JSONObject?): Http {
    var c: HttpURLConnection? = null
    return try {
      c = URL(origin + path).openConnection() as HttpURLConnection
      c.requestMethod = method
      c.instanceFollowRedirects = false // 長い印・引き換えの印を送る通信は、転送を追わない（別の行き先へ本文を送らない）
      c.connectTimeout = 20000
      c.readTimeout = 20000
      c.useCaches = false
      if (bearer != null) c.setRequestProperty("Authorization", "Bearer $bearer")
      if (body != null) {
        c.doOutput = true
        c.setRequestProperty("Content-Type", "application/json")
        c.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
      }
      val st = c.responseCode
      val stream = if (st in 200..299) c.inputStream else c.errorStream
      val txt = try {
        stream?.use { s ->
          val out = java.io.ByteArrayOutputStream()
          val buf = ByteArray(8192)
          while (out.size() < 1 shl 20) {
            val k = s.read(buf)
            if (k < 0) break
            out.write(buf, 0, k)
          }
          out.toString("UTF-8")
        }
      } catch (e: Exception) {
        null
      }
      Http(st, txt)
    } catch (e: IOException) {
      Http(0, null)
    } finally {
      c?.disconnect()
    }
  }

  private fun b64url(b: ByteArray): String = Base64.encodeToString(b, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
  private fun randomB64url(n: Int): String = ByteArray(n).also { rnd.nextBytes(it) }.let { b64url(it) }

  // ---- 長い印（Android Keystore の鍵で AES-GCM に包む）----
  private fun tokenFile(): File = File(act.noBackupFilesDir, TOKEN_FILE)

  private fun keyGet(): SecretKey {
    val ks = KeyStore.getInstance("AndroidKeyStore")
    ks.load(null)
    (ks.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    val g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    g.init(
      KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build()
    )
    return g.generateKey()
  }

  private fun tokenWrite(token: String): Boolean {
    if (disposed) return false // 破棄した MAGallery は印を書かない
    return try {
      val c = Cipher.getInstance("AES/GCM/NoPadding")
      c.init(Cipher.ENCRYPT_MODE, keyGet())
      val iv = c.iv
      val enc = c.doFinal(token.toByteArray(Charsets.UTF_8))
      val f = tokenFile()
      val tmp = File(f.parentFile, "$TOKEN_FILE.tmp")
      java.io.FileOutputStream(tmp).use { o ->
        o.write(iv.size)
        o.write(iv)
        o.write(enc)
        o.fd.sync()
      }
      tmp.renameTo(f)
    } catch (e: Exception) {
      log("token", "write-failed ${e.javaClass.simpleName}")
      false
    }
  }

  private fun tokenRead(): String? {
    val f = tokenFile()
    if (!f.isFile) return null
    return try {
      val b = f.readBytes()
      val n = b[0].toInt()
      val c = Cipher.getInstance("AES/GCM/NoPadding")
      c.init(Cipher.DECRYPT_MODE, keyGet(), GCMParameterSpec(128, b, 1, n))
      String(c.doFinal(b, 1 + n, b.size - 1 - n), Charsets.UTF_8)
    } catch (e: Exception) {
      // 読めない印（鍵が消えた・壊れた）は捨てる
      log("token", "read-failed")
      f.delete()
      null
    }
  }

  private fun tokenDelete() {
    tokenFile().delete()
  }

  /** ログインが成功せずに終わった（失敗・中止・拒否）。ログインの間は渡す予定を守っていた（離脱の知らせを見送った）ので、終わりに今のページを見て清算する。
   *  今が /post でなければ予定を消す。postDone は出さない（投稿は済んでいない） */
  private fun finishLoginWithoutPosting() {
    loggingIn = false
    loginQueued = false
    val cu = web?.url?.let { Uri.parse(it) }
    if (cu == null || !sameOrigin(cu) || !isPostPath(cu.path ?: "")) {
      if (planPath != null) clearPlan()
      postShown = false
    }
  }

  private fun loginFailed(word: String) {
    log("login", word)
    auth = null
    finishLoginWithoutPosting()
    emit(JSONObject().put("type", "login").put("result", word))
  }

  private fun startLogin(returnTo: String) {
    if (loggingIn) {
      // Custom Tabs を離れてアプリへ戻っている（待っている戻りが無いまま前に出ている）ときは、新しい頼みで置き換える（ログインが立ち往生しない）
      val pending = auth
      if (pending != null && pending.left) {
        auth = null
        loggingIn = false
      } else {
        loginQueued = false
        return
      }
    }
    // ログアウトの後始末（Cookie を消す）が残っている・消している最中なら、終わるまで待ってからログインを始める（新しい ma_session を消さない）
    if (pendingLogout || clearing) {
      if (pendingLogout) {
        pendingLogout = false
        clearCookies()
      }
      val queuedGen = authGen // 待っている間にログアウトがあれば（世代が進めば）始めない
      afterClear.add {
        if (queuedGen == authGen) startLogin(returnTo)
      }
      return
    }
    loggingIn = true
    loginQueued = false
    val gen = authGen
    val token = tokenRead()
    if (!token.isNullOrEmpty()) webSession(token, returnTo, true, gen) else authorize(returnTo, gen)
  }

  /** ② 長い印があるとき: OS のブラウザを出さずに入る札だけ作る。401 なら印を消して OS のブラウザへ */
  private fun webSession(token: String, to: String, retry: Boolean, gen: Int) {
    bg.execute {
      val r = http("POST", "/api/app/v1/web-session", token, JSONObject().put("to", to))
      onUi {
        if (gen != authGen) return@onUi // ログアウトのあとに返った答えは使わない
        if (r.status == 0) return@onUi loginFailed("offline")
        if (r.status == 401) {
          tokenDelete()
          if (retry) authorize(to, gen) else loginFailed("failed")
          return@onUi
        }
        val url = if (r.status == 200) try { JSONObject(r.body ?: "").optString("url", "") } catch (e: Exception) { "" } else ""
        val eu = if (url.isNotEmpty()) Uri.parse(url) else null
        // 入る札の URL はギャラリーの origin の /app/v1/enter だけ（ほかへは開かない）。記録・画面の JS には出さない
        if (eu == null || !sameOrigin(eu) || eu.path != "/app/v1/enter") return@onUi loginFailed("failed")
        loggingIn = false
        web?.loadUrl(eu.toString())
        log("login", "web-session")
        emit(JSONObject().put("type", "login").put("result", "ok"))
      }
    }
  }

  /** ③ PKCE と state を作り、Custom Tabs（OS のブラウザの Cookie を使う形）で authorize を開く */
  private fun authorize(returnTo: String, gen: Int) {
    val verifier = randomB64url(48) // 64 文字（43〜128）
    val state = randomB64url(32)
    val challenge = b64url(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.UTF_8)))
    val authUrl = Uri.parse("$origin/app/v1/authorize").buildUpon()
      .appendQueryParameter("client", "android").appendQueryParameter("redirect_uri", REDIRECT_URI).appendQueryParameter("state", state)
      .appendQueryParameter("code_challenge", challenge).appendQueryParameter("code_challenge_method", "S256").build()
    // 時計の前（authorize が 404）はブラウザを出さずに「いまはアプリからログインできません」
    bg.execute {
      val pre = http("GET", "/app/v1/authorize?" + (authUrl.encodedQuery ?: ""), null, null)
      onUi {
        if (gen != authGen) return@onUi
        if (pre.status == 0) return@onUi loginFailed("offline")
        if (pre.status == 404) return@onUi loginFailed("unavailable")
        val s = AuthSession(state, verifier, returnTo, gen)
        auth = s
        try {
          CustomTabsIntent.Builder().build().launchUrl(act, authUrl)
        } catch (e: Exception) {
          auth = null
          loginFailed("failed")
        }
      }
    }
  }

  /** MainActivity.onNewIntent から。ログインの戻り（com.arcana.memoanima:/auth）なら true（受け取りの道へ回さない） */
  fun handleAuthIntent(i: Intent?): Boolean {
    val u = i?.data ?: return false
    if (i.action != Intent.ACTION_VIEW || !CALLBACK_SCHEME.equals(u.scheme, ignoreCase = true)) return false
    val s = auth
    // ほかのアプリから同じスキームで呼ばれた・待っていないときの戻りは捨てる（state が合わない限り何も入らない）
    if (s == null || s.gen != authGen) {
      log("login", "stray-redirect")
      return true
    }
    // ★レビュー 直す-1: 形と state を確かめてから、待っているログインを消費する。形の違う戻り・違う state の戻りでは、戻りの code を使わない
    //  （戻り先は redirect_uri〔com.arcana.memoanima:/auth〕と完全に同じ形だけ。ほかの道・host・port・fragment は使わない）
    // ★V246b（レビュー 記録→直した）: 階層でない URI（com.arcana.memoanima:auth）は getQueryParameters が例外を投げて Activity が落ちる。形の違う戻りとして扱う
    val hier = u.isHierarchical
    val codes = if (hier) u.getQueryParameters("code") else emptyList()
    val states = if (hier) u.getQueryParameters("state") else emptyList()
    if (!hier || !u.host.isNullOrEmpty() || u.port != -1 || !u.fragment.isNullOrEmpty() || u.path != "/auth" || codes.size > 1 || states.size > 1 || states.firstOrNull() != s.state) {
      log("login", "stray-redirect")
      // ★V246b（エミュレーターで見た形）: MainActivity は singleTask なので、戻りの intent が届くと OS が上の Custom Tabs を閉じる。
      //  本物の戻りを待ち続けても、待つ先の Custom Tabs はもう無く、［ログイン］を押しても始まらない（loggingIn が残る）。
      //  「やめた」と同じ終わり方にする（待ち続けない・もう一度［ログイン］が効く・渡す予定は finishLoginWithoutPosting で清算）
      auth = null
      finishLoginWithoutPosting()
      emit(JSONObject().put("type", "login").put("result", "cancelled"))
      return true
    }
    auth = null
    val er = u.getQueryParameter("error")
    if (er == "access_denied") {
      finishLoginWithoutPosting()
      log("login", "denied")
      emit(JSONObject().put("type", "login").put("result", "cancelled"))
      return true
    }
    val code = codes.firstOrNull()
    if (code.isNullOrEmpty()) { loginFailed("failed"); return true }
    exchange(code, s.verifier, s.returnTo, s.gen)
    return true
  }

  fun onPaused() {
    auth?.left = true
  }

  /** Custom Tabs を閉じて戻ったのに戻りの知らせが来ない＝やめた（iOS のキャンセルと同じ） */
  fun onResumed() {
    iapMade?.onResumed() // ★V249a: 購入の画面が消されて答えが来ないときの後始末
    val s = auth ?: return
    if (!s.left) return
    onUiDelayed(1500) {
      if (auth === s && s.gen == authGen) {
        auth = null
        finishLoginWithoutPosting()
        log("login", "cancelled")
        emit(JSONObject().put("type", "login").put("result", "cancelled"))
      }
    }
  }

  private fun exchange(code: String, verifier: String, to: String, gen: Int) {
    bg.execute {
      val r = http("POST", "/api/app/v1/token", null, JSONObject().put("code", code).put("code_verifier", verifier).put("redirect_uri", REDIRECT_URI))
      onUi {
        if (gen != authGen) return@onUi // ログアウトのあとに返った答えで印を書き戻さない
        if (r.status == 0) return@onUi loginFailed("offline")
        val tok = if (r.status == 200) try { JSONObject(r.body ?: "").optString("token", "") } catch (e: Exception) { "" } else ""
        if (tok.isEmpty() || !tokenWrite(tok)) return@onUi loginFailed("failed")
        webSession(tok, to, false, gen)
      }
    }
  }

  // ======================= ログアウト =======================
  /** ログアウトの手元の後始末（Cookie を消す）は、ナビゲーションが終わっても・失敗しても・止められても必ずする。8 秒で何も来なくても */
  private fun beginLogout() {
    pendingLogout = true
    pageStarted = false // ★V246b: これ以前に始まった書類の終わりでは後始末をしない（ログアウトの移動の書類が始まって終わったとき・失敗したとき・8 秒の保険で）
    authGen += 1 // 進行中のログイン（交換・入る札）の答えを捨てさせる
    afterClear.clear() // 消し終わるまで待たせていた前のログインも取り消す（ログアウトのあとで OS のログインの画面が出ない）
    auth = null
    loggingIn = false
    loginQueued = false
    iapMade?.onLogout() // ★V249a: 前のログインの account_token を持ち越さない（買っている間のログアウトは、答えを送らずに終える）
    logoutRemote()
    val g = authGen
    onUiDelayed(8000) {
      if (pendingLogout && g == authGen) {
        pendingLogout = false
        clearCookies()
      }
    }
  }

  private fun finishLogoutIfPending() {
    if (pendingLogout) {
      pendingLogout = false
      clearCookies()
    }
  }

  private fun logoutRemote() {
    val token = tokenRead()
    tokenDelete() // 消す（失効の頼みが失敗しても残さない）
    if (token.isNullOrEmpty()) return
    bg.execute { http("POST", "/api/app/v1/logout", token, null) }
    log("logout", "sent")
  }

  /** ギャラリーの置き場の Cookie を全部消し、ma_app を入れ直す。専用のプロファイルが使えない端末では、ギャラリーの origin の Cookie だけ消す（Tauri の WebView の Cookie は消さない） */
  private fun clearCookies() {
    // 消している最中にもう 1 本は始めない（先に終わった方が待たせたログインを始めたあとで、残りが新しい ma_session を消す）。頼みは覚えておき、今の消去が終わったらもう 1 回消し直す
    if (clearing) {
      clearAgain = true
      return
    }
    clearing = true
    val cm = cookieManager()
    val done = {
      setCookieThen {
        if (clearAgain) { // 待たせたログインはまだ動かさない・loggedOut も出さない（最後の 1 回の終わりで 1 回だけ）
          clearAgain = false
          clearing = false
          clearCookies()
        } else {
          log("logout", "cookies-cleared")
          clearing = false
          emit(JSONObject().put("type", "loggedOut"))
          val next = afterClear.toList()
          afterClear.clear()
          for (b in next) b()
        }
      }
    }
    if (profileSupported()) {
      cm.removeAllCookies { done() }
    } else {
      val raw = cm.getCookie(origin + "/") ?: ""
      for (kv in raw.split(";")) {
        val name = kv.trim().substringBefore('=')
        if (name.isNotEmpty()) cm.setCookie(origin + "/", "$name=; Max-Age=0; Path=/; Secure") // ★V246b: Secure を付ける（__Host-・__Secure- で始まる名前も消える）
      }
      cm.flush()
      onUi { done() }
    }
  }
}
