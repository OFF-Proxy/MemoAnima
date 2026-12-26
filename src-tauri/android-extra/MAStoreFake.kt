package com.arcana.memoanima

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.os.Process
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

/**
 * ★V249a: 確かめ画面の印のビルドだけが使う偽の店（ma-fake-play）。このビルドには本物の Play Billing の部品が入らない（依存も字も無い）。
 * 端末の姿は files/ma-fake-play.json（adb の run-as で書く）:
 *   {"mode":"buy|cancel|pending|owned|failed|lost|die|unavailable","trial":true,"delay":800,
 *    "purchases":[{"token":"…","state":"purchased|pending","acked":false,"account":"…"}]}
 * delay は購入の画面が答えるまでのミリ秒（買っている間のログアウトなどを確かめるため）。
 */
internal fun maStoreCreate(activity: Activity, changed: () -> Unit): MAStore = MAStoreFake(File(activity.filesDir, "ma-fake-play.json"))

private class MAStoreFake(private val file: File) : MAStore {
  private val ui = Handler(Looper.getMainLooper())
  private var closed = false
  private var buying: ((String, MAPurchase?) -> Unit)? = null

  private fun state(): JSONObject = try { JSONObject(file.readText()) } catch (e: Exception) { JSONObject() }
  private fun save(s: JSONObject) = file.writeText(s.toString())
  private fun mode(s: JSONObject): String = s.optString("mode", "buy")
  private fun post(ms: Long, r: () -> Unit) {
    ui.postDelayed(r, ms)
  }

  override fun offers(done: (List<MAOffer>?) -> Unit) = post(100) {
    val s = state()
    done(if (closed || mode(s) == "unavailable") null else listOf("month" to "￥600", "year" to "￥6,000").flatMap { (plan, price) ->
      val paid = MAPhase(price, 1, if (plan == "month") "P1M" else "P1Y", 0, 1)
      val base = MAOffer(plan, null, "fake-$plan", listOf(paid))
      if (s.optBoolean("trial", true)) listOf(base, MAOffer(plan, "trial7", "fake-$plan-trial", listOf(MAPhase("￥0", 0, "P7D", 1, 2), paid))) else listOf(base)
    })
  }

  override fun purchases(done: (List<MAPurchase>?) -> Unit) = post(100) {
    val s = state()
    done(if (closed || mode(s) == "unavailable") null else rows(s))
  }

  private fun rows(s: JSONObject): List<MAPurchase> {
    val a = s.optJSONArray("purchases") ?: return emptyList()
    return (0 until a.length()).map { row(a.getJSONObject(it)) }
  }

  private fun row(p: JSONObject) = MAPurchase(p.optString("token"), p.optString("state") == "purchased", p.optBoolean("acked"), p.opt("account") as? String)

  override fun buy(offerToken: String, account: String, done: (String, MAPurchase?) -> Unit) {
    buying = done
    post(state().optLong("delay", 800)) {
      val s = state()
      val m = mode(s)
      // lost: 答えが来ない形（アプリの画面へ戻ると、決まりの側が 3 秒で「失敗」にする）
      if (buying !== done || m == "lost") return@post
      buying = null
      when (m) {
        "cancel" -> done("cancelled", null)
        "owned" -> done("already_subscribed", null)
        "failed" -> done("failed", null)
        else -> {
          val p = JSONObject().put("token", "fake-${UUID.randomUUID()}").put("state", if (m == "pending") "pending" else "purchased").put("acked", false).put("account", account)
          save(s.put("purchases", (s.optJSONArray("purchases") ?: JSONArray()).put(p)))
          if (m == "die") Process.killProcess(Process.myPid()) // 買ってすぐアプリが落ちる
          else done("ok", row(p))
        }
      }
    }
  }

  override fun accepted(purchaseToken: String) {
    val s = state()
    val a = s.optJSONArray("purchases") ?: return
    for (i in 0 until a.length()) {
      val p = a.getJSONObject(i)
      if (p.optString("token") == purchaseToken) p.put("acked", true)
    }
    save(s)
  }

  override fun close() {
    closed = true
    val b = buying
    buying = null
    b?.invoke("failed", null)
  }
}
