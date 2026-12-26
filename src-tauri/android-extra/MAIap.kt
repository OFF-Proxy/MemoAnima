package com.arcana.memoanima

import android.util.Log
import androidx.webkit.JavaScriptReplyProxy
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * ★V249a: 課金ありの版（MA_IAP=1）だけに入る、ギャラリーと決まり（MAIapCore.kt）と店（MAStorePlay.kt か MAStoreFake.kt）のつなぎ。
 * 記録に出すのは [V249 iap] <mode> <語> だけ（取引の印・注文の番号・account_token・長い印は出さない）。
 */
internal fun maIapCreate(host: MAIapHost): MAIapHandler? = MAIap(host)

private const val CONFLICT_FILE = "gallery-iap-conflicts"

private class MAIap(private val host: MAIapHost) : MAIapHandler, MAServer {
  private val core = MAIapCore(
    makeStore = { changed -> maStoreCreate(host.activity, changed) },
    server = this,
    conflicts = MAConflictFile(File(host.activity.noBackupFilesDir, CONFLICT_FILE)) { Log.i("MemoAnima", "[V249 iap] verify conflict-not-kept") },
    later = host.later,
    log = { mode, word -> Log.i("MemoAnima", "[V249 iap] $mode $word") },
    door = { op -> if (host.dev) Log.i("MemoAnima", "[V249 iap] door $op") },
  )

  /** 橋の purchase。mode は info／buy／restore（無ければ buy）。答えは 1 回だけ（iOS の purchase: と同じ） */
  override fun purchase(args: JSONObject, bid: String, proxy: JavaScriptReplyProxy) {
    val mode = if (args.has("mode")) args.opt("mode") as? String else "buy"
    val product = args.opt("product") as? String ?: ""
    if (mode == null || (mode != "info" && mode != "buy" && mode != "restore") || (mode == "buy" && !MA_IAP_PLANS.containsKey(product))) {
      Log.i("MemoAnima", "[V249 iap] ? invalid")
      host.answer(proxy, bid, null, "invalid")
      return
    }
    host.setBusy(true)
    var answered = false
    val done: MADone = done@{ ok, err ->
      if (answered) return@done
      answered = true
      host.setBusy(false)
      Log.i("MemoAnima", "[V249 iap] $mode ${err ?: "ok"}")
      host.answer(proxy, bid, ok?.let { json(it) }, err)
    }
    when (mode) {
      "info" -> core.info(done)
      "buy" -> core.buy(product, done)
      else -> core.restore(done)
    }
  }

  override fun onShow() = core.onShow()
  override fun onHide() = core.onHide()
  override fun onLogout() = core.onLogout()
  override fun onResumed() = core.onResumed()
  override fun dispose() = core.dispose()

  private fun json(m: Map<*, *>): JSONObject {
    val o = JSONObject()
    for ((k, v) in m) o.put(k as String, value(v))
    return o
  }

  private fun value(v: Any?): Any = when (v) {
    null -> JSONObject.NULL
    is Map<*, *> -> json(v)
    is List<*> -> JSONArray().also { a -> for (x in v) a.put(value(x)) }
    else -> v
  }

  // ---- ギャラリーの受け口（Bearer＝長い印）----
  override fun login(): MALogin? {
    val (gen, token) = host.login()
    return if (token.isNullOrEmpty()) null else MALogin(gen, token)
  }

  override fun gen(): Int = host.gen()

  override fun prepare(token: String, product: String, done: (MAReply) -> Unit) =
    call("/api/app/v1/iap/prepare", token, JSONObject().put("store", "google_play").put("product", product), done)

  override fun verify(token: String, purchaseToken: String, done: (MAReply) -> Unit) =
    call("/api/app/v1/iap/verify", token, JSONObject().put("store", "google_play").put("purchase_token", purchaseToken), done)

  override fun me(token: String, done: (MAReply) -> Unit) = call("/api/app/v1/me", token, null, done)

  private fun call(path: String, token: String, body: JSONObject?, done: (MAReply) -> Unit) {
    host.inBackground {
      val (status, text) = host.call(path, token, body)
      val j = try { JSONObject(text ?: "") } catch (e: Exception) { JSONObject() }
      val reply = MAReply(status, j.opt("error") as? String ?: "", j.opt("plan") as? String, j.opt("pass_until") as? String, j.opt("account_token") as? String)
      host.onMain { done(reply) }
    }
  }
}
