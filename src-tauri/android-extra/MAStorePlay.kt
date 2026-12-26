package com.arcana.memoanima

import android.app.Activity
import android.os.Handler
import android.os.Looper
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams

/**
 * ★V249a: 本物の Google Play の店（課金ありの版だけ。確かめ画面の印のビルドは MAStoreFake.kt に入れ替える）。
 * 承認（acknowledge）も消費（consume）も呼ばない: 承認はサーバーがする。
 * 頼みの答えは必ず 1 回だけ返す（つながらない・時間切れ・閉じたときは失敗として返す）。
 */
internal fun maStoreCreate(activity: Activity, changed: () -> Unit): MAStore = MAStorePlay(activity, changed)

/** Play への頼み（値段・取引）の答えを待つ上限（購入の画面は利用者の番なので待ち続ける） */
private const val MA_PLAY_WAIT_MS = 15_000L

private class MAStorePlay(private val activity: Activity, private val changed: () -> Unit) : MAStore, PurchasesUpdatedListener {
  private val ui = Handler(Looper.getMainLooper())
  private var closed = false
  private var connecting = false
  private val waiting = ArrayList<(Boolean) -> Unit>()
  private val cancels = LinkedHashSet<() -> Unit>()
  private var details: ProductDetails? = null
  private var buyDone: ((String, MAPurchase?) -> Unit)? = null

  private val client: BillingClient = BillingClient.newBuilder(activity.applicationContext)
    .setListener(this)
    .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
    .enableAutoServiceReconnection()
    .build()

  private fun connect(then: (Boolean) -> Unit) {
    if (client.isReady) return then(true)
    waiting.add(then)
    if (connecting) return
    connecting = true
    client.startConnection(object : BillingClientStateListener {
      override fun onBillingSetupFinished(result: BillingResult) {
        ui.post { settle(result.responseCode == BillingClient.BillingResponseCode.OK) }
      }

      override fun onBillingServiceDisconnected() {
        ui.post { settle(false) }
      }
    })
  }

  private fun settle(ok: Boolean) {
    connecting = false
    val next = waiting.toList()
    waiting.clear()
    for (t in next) t(ok)
  }

  /** つないでから action を出す。答えは主の糸で 1 回だけ（失敗・時間切れ・close のときは fail） */
  private fun <T> request(fail: T, done: (T) -> Unit, action: ((T) -> Unit) -> Unit) {
    var answered = false
    var cancel: () -> Unit = {}
    val answer: (T) -> Unit = { value ->
      ui.post {
        if (!answered) {
          answered = true
          cancels.remove(cancel)
          done(value)
        }
      }
    }
    cancel = { answer(fail) }
    if (closed) return answer(fail)
    cancels.add(cancel)
    ui.postDelayed({ answer(fail) }, MA_PLAY_WAIT_MS)
    connect { ok ->
      if (!ok) answer(fail) else try { action(answer) } catch (e: Exception) { answer(fail) }
    }
  }

  override fun offers(done: (List<MAOffer>?) -> Unit) = request<List<MAOffer>?>(null, done) { answer ->
    val params = QueryProductDetailsParams.newBuilder().setProductList(
      listOf(QueryProductDetailsParams.Product.newBuilder().setProductId(MA_IAP_SUBSCRIPTION).setProductType(BillingClient.ProductType.SUBS).build())
    ).build()
    client.queryProductDetailsAsync(params) { result, found ->
      val d = found.productDetailsList.firstOrNull { it.productId == MA_IAP_SUBSCRIPTION }
      ui.post {
        details = d
        answer(if (result.responseCode != BillingClient.BillingResponseCode.OK) null else d?.subscriptionOfferDetails?.map { o ->
          MAOffer(o.basePlanId, o.offerId, o.offerToken, o.pricingPhases.pricingPhaseList.map { p ->
            MAPhase(p.formattedPrice, p.priceAmountMicros, p.billingPeriod, p.billingCycleCount, p.recurrenceMode)
          })
        })
      }
    }
  }

  override fun purchases(done: (List<MAPurchase>?) -> Unit) = request<List<MAPurchase>?>(null, done) { answer ->
    val params = QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build()
    client.queryPurchasesAsync(params) { result, found ->
      answer(if (result.responseCode != BillingClient.BillingResponseCode.OK) null else found.filter { MA_IAP_SUBSCRIPTION in it.products }.map { row(it) })
    }
  }

  private fun row(p: Purchase) =
    MAPurchase(p.purchaseToken, p.purchaseState == Purchase.PurchaseState.PURCHASED, p.isAcknowledged, p.accountIdentifiers?.obfuscatedAccountId)

  override fun buy(offerToken: String, account: String, done: (String, MAPurchase?) -> Unit) {
    buyDone = done
    val d = details
    if (closed || d == null) return finishBuy("not_available", null)
    connect { ok ->
      if (!ok) return@connect finishBuy("not_available", null)
      try {
        val params = BillingFlowParams.newBuilder()
          .setProductDetailsParamsList(listOf(BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(d).setOfferToken(offerToken).build()))
          .setObfuscatedAccountId(account)
          .build()
        val result = client.launchBillingFlow(activity, params)
        if (result.responseCode != BillingClient.BillingResponseCode.OK) finishBuy(word(result.responseCode), null)
      } catch (e: Exception) {
        finishBuy("failed", null)
      }
    }
  }

  override fun onPurchasesUpdated(result: BillingResult, list: MutableList<Purchase>?) {
    ui.post {
      val mine = list?.firstOrNull { MA_IAP_SUBSCRIPTION in it.products }
      val ok = result.responseCode == BillingClient.BillingResponseCode.OK
      if (buyDone == null) {
        if (ok && mine != null && !closed) changed() // 画面を出していないときに届いた取引は送り直しへ
      } else if (ok) {
        finishBuy(if (mine == null) "failed" else "ok", mine?.let { row(it) })
      } else {
        finishBuy(word(result.responseCode), null)
      }
    }
  }

  private fun finishBuy(word: String, p: MAPurchase?) {
    val d = buyDone ?: return
    buyDone = null
    d(word, p)
  }

  private fun word(code: Int): String = when (code) {
    BillingClient.BillingResponseCode.USER_CANCELED -> "cancelled"
    BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED -> "already_subscribed"
    BillingClient.BillingResponseCode.BILLING_UNAVAILABLE,
    BillingClient.BillingResponseCode.ITEM_UNAVAILABLE,
    BillingClient.BillingResponseCode.FEATURE_NOT_SUPPORTED -> "not_available"
    else -> "failed"
  }

  override fun accepted(purchaseToken: String) {}

  override fun close() {
    if (closed) return
    closed = true
    finishBuy("failed", null)
    for (c in cancels.toList()) c()
    waiting.clear()
    try {
      client.endConnection()
    } catch (e: Exception) {
      android.util.Log.i("MemoAnima", "[V249 iap] close failed")
    }
  }
}
