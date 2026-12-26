package com.arcana.memoanima

import java.io.File
import java.security.MessageDigest

/**
 * ★V249a: アプリ内課金（Google Play の定期購入）の決まり。Android にも Play にも触らない字だけ
 * （scripts/v249_smoke.ts が手元の Java で動かして確かめる。要件 docs/REQ_mobile_iap_v1.md・約束 iap と bridge.ops.purchase）。
 * 順番と答えの語は iOS（MAGallery.m の purchase:・verify:・flushUnfinished・buy:・restore:・iapOnShow）と同じ。
 * 違うのは「終える」が無いこと: Google Play の承認はサーバーがする。アプリは acknowledge も consume も呼ばない。
 * 送り直すのは、承認されていない PURCHASED の取引。
 * ここに無い物（通信・印・画面・店）は、口（MAStore・MAServer・MAConflicts）の向こうにある。
 */

/** 定期購入の ID（約束 iap.products の google_play.subscription） */
internal const val MA_IAP_SUBSCRIPTION = "gallery_pass"

/** 橋の product → 基本プラン */
internal val MA_IAP_PLANS = linkedMapOf("pass_month" to "month", "pass_year" to "year")

/** 購入の画面が消えたのに答えが来ないときに「失敗」で返すまでの時間（画面へ戻ってから） */
internal const val MA_IAP_SCREEN_GONE_MS = 3000L

private val MA_IAP_ACCOUNT = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")

/** 端末の取引の 1 件。purchaseToken は記録にも画面にも出さない。account は obfuscatedAccountId（アプリの外で買った物には無い） */
internal class MAPurchase(val token: String, val purchased: Boolean, val acknowledged: Boolean, val account: String?)

/** 値段の段の 1 つ。period は ISO 8601（P7D・P1M・P1Y）・recurrence は 1＝ずっと繰り返す */
internal class MAPhase(val price: String, val micros: Long, val period: String, val cycles: Int, val recurrence: Int)

/** 申し込みの 1 つ。offerId が無い物は基本プランそのもの */
internal class MAOffer(val basePlan: String, val offerId: String?, val offerToken: String, val phases: List<MAPhase>)

/** 今のログイン（世代はログアウトで進む・token は長い印） */
internal data class MALogin(val gen: Int, val token: String)

/** ギャラリーの受け口の答え（status 0＝届かない） */
internal class MAReply(val status: Int, val error: String, val plan: String?, val passUntil: String?, val account: String?)

/** 橋へ返す物（ok の中身）か、断りの語。どちらか 1 つ */
internal typealias MADone = (Map<String, Any?>?, String?) -> Unit

/** 店の口。本物は MAStorePlay.kt、確かめ画面の印のビルドは MAStoreFake.kt（組み立てで 1 つだけ入る）。答えは主の糸で 1 回だけ返す */
internal interface MAStore {
  /** 定期購入 gallery_pass の申し込み（取れない・無い＝null） */
  fun offers(done: (List<MAOffer>?) -> Unit)

  /** 端末の定期購入の取引（PURCHASED と PENDING。聞けなければ null） */
  fun purchases(done: (List<MAPurchase>?) -> Unit)

  /** 購入の画面を出す。word: ok（purchase あり）・cancelled・already_subscribed・failed・not_available */
  fun buy(offerToken: String, account: String, done: (String, MAPurchase?) -> Unit)

  /** サーバーが 200 を返した（本物の Play では何もしない。承認はサーバーがする。偽の店だけが「承認されたあと」を映す） */
  fun accepted(purchaseToken: String)

  fun close()
}

internal interface MAServer {
  /** 今のログイン。ログインしていなければ null */
  fun login(): MALogin?
  fun gen(): Int
  fun prepare(token: String, product: String, done: (MAReply) -> Unit)
  fun verify(token: String, purchaseToken: String, done: (MAReply) -> Unit)
  fun me(token: String, done: (MAReply) -> Unit)
}

/** conflict か sandbox_not_allowed（★V246g）が返った取引の控え（長い印と取引の印をハッシュにした物だけを持つ） */
internal interface MAConflicts {
  fun has(key: String): Boolean
  fun add(key: String)
}

/** 控えの置き場（1 行に 64 桁・新しい方から 50 行まで）。端末のファイルだけを使う＝手元の Java で確かめられる */
internal class MAConflictFile(private val file: File, private val failed: () -> Unit) : MAConflicts {
  private fun read(): List<String> =
    try { if (file.isFile) file.readLines().filter { it.length == 64 } else emptyList() } catch (e: Exception) { emptyList() }

  override fun has(key: String): Boolean = read().contains(key)

  override fun add(key: String) {
    try {
      file.writeText((read().filter { it != key } + key).takeLast(50).joinToString("\n"))
    } catch (e: Exception) {
      failed()
    }
  }
}

internal fun maConflictKey(token: String, purchaseToken: String): String =
  MessageDigest.getInstance("SHA-256").digest("$token\n$purchaseToken".toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

/** ★V246g: 同じ控えに置くもう 1 行＝「試しの環境の取引として断られた」印（買い直しの答えを分けるため） */
internal fun maSandboxKey(token: String, purchaseToken: String): String = maConflictKey("sandbox\n$token", purchaseToken)

/** 出す申し込みの 1 つを選ぶ: 無料の特典（0 円の段がある）がその人に出ていればそれ・無ければ基本プランそのもの */
internal fun maPick(offers: List<MAOffer>?, plan: String): MAOffer? {
  val mine = (offers ?: return null).filter { it.basePlan == plan }
  return mine.firstOrNull { o -> o.offerId != null && o.phases.any { it.micros == 0L } } ?: mine.firstOrNull { it.offerId == null }
}

/** ISO 8601 の期間（P7D・P1W・P1M・P1Y）を日数に */
internal fun maPeriodDays(p: String): Int {
  val m = Regex("P(?:(\\d+)Y)?(?:(\\d+)M)?(?:(\\d+)W)?(?:(\\d+)D)?").matchEntire(p) ?: return 0
  fun n(i: Int) = m.groupValues[i].toIntOrNull() ?: 0
  return n(1) * 365 + n(2) * 30 + n(3) * 7 + n(4)
}

/** 橋の info の 1 行。price は更新のたびに払う段の字（Play の字のまま）・trial_days は無料の段の日数（出ないなら 0） */
internal fun maPriceRow(product: String, plan: String, o: MAOffer): Map<String, Any?>? {
  val paid = o.phases.firstOrNull { it.recurrence == 1 && it.micros > 0 } ?: o.phases.lastOrNull { it.micros > 0 } ?: return null
  val trial = o.phases.filter { it.micros == 0L }.fold(0) { sum, x -> sum + maPeriodDays(x.period) * maxOf(1, x.cycles) }
  return linkedMapOf("product" to product, "price" to paid.price, "period" to plan, "trial_days" to trial)
}

/** prepare の断りを橋の語へ（iOS の buy: と同じ） */
internal fun maPrepareWord(r: MAReply): String = when {
  r.status == 404 -> "not_available"
  r.status == 401 -> "not_logged_in"
  r.status == 403 && (r.error == "age_required" || r.error == "minor_not_allowed") -> r.error
  r.status == 409 && r.error == "already_subscribed" -> r.error
  r.error == "busy" || r.status == 429 -> "busy"
  else -> "failed"
}

/** 捨てたあと（破棄した画面）の店: 何もしない */
private object MADeadStore : MAStore {
  override fun offers(done: (List<MAOffer>?) -> Unit) = done(null)
  override fun purchases(done: (List<MAPurchase>?) -> Unit) = done(null)
  override fun buy(offerToken: String, account: String, done: (String, MAPurchase?) -> Unit) = done("failed", null)
  override fun accepted(purchaseToken: String) {}
  override fun close() {}
}

internal class MAIapCore(
  private val makeStore: (changed: () -> Unit) -> MAStore,
  private val server: MAServer,
  private val conflicts: MAConflicts,
  private val later: (Long, () -> Unit) -> Unit,
  private val log: (String, String) -> Unit,
  private val door: (String) -> Unit,
) {
  private var store: MAStore? = null
  private var disposed = false
  private var seen: Pair<MALogin, String>? = null // 今のログインで prepare が返した account_token
  private var flushing = false
  private val afterFlush = ArrayList<() -> Unit>()
  private var working = 0 // buy・restore の最中の数（その間はつなぎを閉じるのを待つ）
  private var asking = 0 // 値段を聞いている最中の数（これも答えるまで閉じない）
  private var closeWanted = false
  private var screen = 0 // 購入の画面を出している番号（0＝出していない）
  private var screens = 0
  private var screenDone: ((String, MAPurchase?) -> Unit)? = null

  /** 課金の口の門。店はここを通ってだけ使う。起動しただけでは店を作らない（G1） */
  private fun shop(op: String): MAStore {
    door(op)
    if (disposed) return MADeadStore
    return store ?: makeStore { onChanged() }.also { store = it }
  }

  // ---- ギャラリーからの知らせ ----
  /** ギャラリーを開いたとき: 終わっていない取引を送り直す（ログインしていなければ店にも聞かない） */
  fun onShow() {
    closeWanted = false
    flush {}
  }

  fun onHide() = closeWhenIdle()

  fun onLogout() {
    seen = null
    closeWhenIdle()
  }

  /** アプリの画面へ戻った。購入の画面を出したまま答えが来ないのは、画面が消されたとき（ランチャーから開き直した、など） */
  fun onResumed() {
    val s = screen
    if (s != 0) later(MA_IAP_SCREEN_GONE_MS) {
      if (screen == s) {
        log("buy", "lost")
        screenDone?.invoke("failed", null)
      }
    }
  }

  fun dispose() {
    disposed = true
    closeNow()
  }

  /** アプリの外の取引が届いた */
  private fun onChanged() {
    if (working == 0) flush {}
  }

  private fun closeWhenIdle() {
    if (working > 0 || asking > 0) closeWanted = true else closeNow()
  }

  private fun closeNow() {
    closeWanted = false
    val s = store
    store = null
    s?.close()
  }

  private fun idle() {
    working -= 1
    closeIfAsked()
  }

  private fun closeIfAsked() {
    if (working == 0 && asking == 0 && closeWanted) closeNow()
  }

  // ---- 送り直し ----
  /** 承認されていない PURCHASED を送り直す。同時に 1 本。ログインしていなければ店にも聞かない */
  private fun flush(then: () -> Unit) {
    afterFlush.add(then)
    if (flushing) return
    flushing = true
    val end = {
      flushing = false
      val next = afterFlush.toList()
      afterFlush.clear()
      for (b in next) b()
    }
    val login = server.login() ?: return end()
    shop("purchases").purchases { rows ->
      send((rows ?: emptyList()).filter { it.purchased && !it.acknowledged }, 0, login, true, end)
    }
  }

  private fun send(rows: List<MAPurchase>, i: Int, login: MALogin, skipConflicted: Boolean, done: () -> Unit) {
    // 送る直前に、ログアウトしていないこと（世代）と、長い印が控えた物のままであること（401 で消した・入り直した）を確かめる
    if (disposed || i >= rows.size || server.login() != login) return done()
    val p = rows[i]
    val next = { send(rows, i + 1, login, skipConflicted, done) }
    val mine = seen?.takeIf { it.first == login }?.second
    // 今のログインの account_token が分かっていて、取引の物と違えば送らない（前のアカウントの取引。持ち主がログインしたときに送る）
    if (mine != null && p.account != null && !p.account.equals(mine, ignoreCase = true)) {
      log("verify", "other-account")
      return next()
    }
    if (skipConflicted && conflicts.has(maConflictKey(login.token, p.token))) return next()
    verify(login, p) { _, _ -> next() }
  }

  /**
   * 1 件を verify へ。word: null（200）・conflict・sandbox_not_allowed・pending・failed・not_logged_in。Android には「終える」が無い（承認はサーバー）。
   * ★V246g: sandbox_not_allowed（403・試しの環境の取引を断る語）は conflict と同じに控える＝開いたときには送り直さない（［購入を復元］では送る）。
   */
  private fun verify(login: MALogin, p: MAPurchase, done: (String?, MAReply) -> Unit) {
    server.verify(login.token, p.token) { r ->
      val word: String? = when {
        r.status == 200 && (r.plan == "pass" || r.plan == "free") -> null
        r.status == 409 && r.error == "conflict" -> "conflict"
        r.status == 409 && r.error == "store_pending" -> "pending"
        r.status == 403 && r.error == "sandbox_not_allowed" -> "sandbox_not_allowed"
        r.status == 401 -> "not_logged_in"
        else -> "failed"
      }
      if (word == null) store?.accepted(p.token)
      if (word == "conflict" || word == "sandbox_not_allowed") conflicts.add(maConflictKey(login.token, p.token))
      if (word == "sandbox_not_allowed") conflicts.add(maSandboxKey(login.token, p.token))
      log("verify", word ?: "ok")
      done(word, r)
    }
  }

  // ---- 橋の 3 つ ----
  /** 値段を聞く（ログインの前でも答える・ギャラリーへは通信しない） */
  fun info(done: MADone) {
    asking += 1 // 聞いている間に隠しても閉じない（閉じると「購入できません」がページに残る）
    shop("offers").offers { offers ->
      val list = MA_IAP_PLANS.mapNotNull { (product, plan) -> maPick(offers, plan)?.let { maPriceRow(product, plan, it) } }
      if (list.isEmpty()) done(null, "not_available") else done(linkedMapOf("store" to "google_play", "products" to list), null)
      asking -= 1
      closeIfAsked()
    }
  }

  fun buy(product: String, done: MADone) {
    val plan = MA_IAP_PLANS[product] ?: return done(null, "invalid")
    val start = server.login() ?: return done(null, "not_logged_in") // 店の画面を出さない・店にも聞かない
    working += 1
    val finish: MADone = { ok, err ->
      done(ok, err)
      idle()
    }
    flush {
      val login = server.login()
      if (login == null || login.gen != start.gen) finish(null, "not_logged_in") else askPrepare(product, plan, login, finish)
    }
  }

  private fun askPrepare(product: String, plan: String, login: MALogin, finish: MADone) {
    server.prepare(login.token, product) { r ->
      val account = r.account?.takeIf { MA_IAP_ACCOUNT.matches(it) }
      if (server.gen() != login.gen) {
        finish(null, "failed")
      } else if (r.status != 200 || account == null) {
        finish(null, maPrepareWord(r))
      } else {
        seen = login to account
        askDevice(plan, account, login, finish)
      }
    }
  }

  /** 生きている申し込みがある端末では、購入の画面を出さない（月と年の切り替えは最初の形では作らない） */
  private fun askDevice(plan: String, account: String, login: MALogin, finish: MADone) {
    shop("purchases").purchases { rows ->
      if (rows == null) finish(null, "not_available")
      else if (rows.any { !it.purchased }) finish(null, "pending")
      // 払ったのにまだ届いていない自分の取引が残っていれば「失敗」（ページは「開き直すと反映されます」を出す。「もう持っています」にしない）
      else if (rows.any { !it.acknowledged && (it.account == null || it.account.equals(account, ignoreCase = true)) && !conflicts.has(maConflictKey(login.token, it.token)) }) finish(null, "failed")
      // ★V246g: サーバーが試しの環境の取引だと断ったまま残っている: パスは付いていないので「もう持っています」にしない（付けるのは［購入を復元］）
      else if (rows.any { !it.acknowledged && conflicts.has(maSandboxKey(login.token, it.token)) }) finish(null, "not_available")
      else if (rows.isNotEmpty()) finish(null, "already_subscribed")
      else askOffer(plan, account, login, finish)
    }
  }

  private fun askOffer(plan: String, account: String, login: MALogin, finish: MADone) {
    shop("offers").offers { offers ->
      val offer = maPick(offers, plan)
      if (offer == null) finish(null, "not_available")
      else if (server.gen() != login.gen) finish(null, "failed")
      else show(offer, account, login, finish)
    }
  }

  private fun show(offer: MAOffer, account: String, login: MALogin, finish: MADone) {
    screens += 1
    val id = screens
    screen = id
    val answer: (String, MAPurchase?) -> Unit = { word, p ->
      if (screen == id) {
        screen = 0
        screenDone = null
        bought(word, p, login, finish)
      } else if (word == "ok") {
        flush {} // もう「失敗」で返したあとに届いた: 送り直しで付ける
      }
    }
    screenDone = answer
    shop("buy").buy(offer.offerToken, account, answer)
  }

  private fun bought(word: String, p: MAPurchase?, login: MALogin, finish: MADone) {
    if (word != "ok") return finish(null, word)
    val now = server.login()
    // 買っている間にログアウトしていたら送らない（持ち主がログインしてギャラリーを開いたときに送る）
    if (server.gen() != login.gen || now == null || p == null) return finish(null, "failed")
    if (!p.purchased) return finish(null, "pending") // 支払いがまだ決まらない（PENDING）は verify へ送らない
    verify(now, p) { err, r ->
      // 橋の語にする: conflict は failed・sandbox_not_allowed は not_available（約束の橋の errors に無い語は返さない）
      if (err != null) finish(null, when (err) { "conflict" -> "failed"; "sandbox_not_allowed" -> "not_available"; else -> err })
      else if (r.plan != "pass") finish(null, "failed")
      else finish(linkedMapOf("plan" to "pass", "pass_until" to r.passUntil), null)
    }
  }

  fun restore(done: MADone) {
    val start = server.login() ?: return done(null, "not_logged_in")
    working += 1
    val finish: MADone = { ok, err ->
      done(ok, err)
      idle()
    }
    flush {
      shop("purchases").purchases { rows ->
        val login = server.login()
        if (login == null || login.gen != start.gen) finish(null, "not_logged_in")
        // 復元は承認ずみも含めて全部送る（控えがあっても送る＝持ち主がログインして押せば届く・審査の切り替えを開いたあとも届く）
        else send((rows ?: emptyList()).filter { it.purchased }, 0, login, false) { me(start, finish) }
      }
    }
  }

  private fun me(start: MALogin, finish: MADone) {
    val login = server.login()
    if (login == null || login.gen != start.gen) return finish(null, "not_logged_in")
    server.me(login.token) { r ->
      if (r.status == 401) finish(null, "not_logged_in")
      else if (r.status != 200 || (r.plan != "pass" && r.plan != "free")) finish(null, "failed")
      else finish(linkedMapOf("plan" to r.plan, "pass_until" to r.passUntil), null)
    }
  }
}
