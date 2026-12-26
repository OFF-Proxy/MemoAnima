// V248a (M-5b・要件 docs/REQ_mobile_iap_v1.md v0.4): StoreKit 2 の薄い包み。
//
// ★StoreKit にさわるのはこのファイルだけ。呼ぶのは MAGallery.m（ギャラリーの橋 purchase と、ギャラリーを開いたときの送り直し）だけ。
//   通信（ギャラリーの受け口）と長い印はここに持たない。
// ★取引の番号と account_token は、呼んだ MAGallery.m へ返すだけ。記録・ファイル・画面へ出さない。
import Foundation
import StoreKit
import UIKit

@objc(MAStore)
final class MAStore: NSObject {
    // 商品の ID は約束の正（docs/CONTRACT_app_gallery_v1.json の iap.products）。v248_smoke が字で突き合わせる
    static let monthId = "com.arcana.memoanima.pass.month"
    static let yearId = "com.arcana.memoanima.pass.year"
    static var ids: [String] { [monthId, yearId] }

    private static var watcher: Task<Void, Never>?

    // ---- ★V245z (A-269): 確かめ画面の印のビルドは、試しのセッションができるまで StoreKit を 1 回も呼ばない ----
    // StoreKit を呼ぶ入口は全部 enter() を通る。MA:STORE の印の間は、確かめ画面の印のビルドのときだけ
    // scripts/mobile_build.ts が試しの形に入れ替える（本物の purchase() と AppStore.sync() は入れ替えたあとの字に無い）。
    // MA:STORE-GATE-BEGIN
    @objc static var available: Bool { true }
    // MA:STORE-GATE-END
    private static var passed: [String: Int] = [:]
    private static let gateLock = NSLock()

    /// StoreKit を呼ぶ直前に必ず通る。false なら呼ばない
    private static func enter(_ name: String) -> Bool {
        if !available { return false }
        gateLock.lock(); defer { gateLock.unlock() }
        passed[name, default: 0] += 1
        return true
    }

    /// 門を通った数（入口ごと）
    @objc(gateCounts) static func gateCounts() -> [String: Int] {
        gateLock.lock(); defer { gateLock.unlock() }
        return passed
    }

    private static func main(_ f: @escaping () -> Void) { DispatchQueue.main.async(execute: f) }

    private static func word(_ id: String) -> String { id == monthId ? "pass_month" : "pass_year" }

    /// 2 つの商品（値段はストアの表示の字のまま）。1 つでも取れなければ空
    @objc(products:)
    static func products(_ done: @escaping ([[String: Any]]) -> Void) {
        guard enter("products") else { main { done([]) }; return }
        Task {
            var out: [[String: Any]] = []
            let list = (try? await Product.products(for: ids)) ?? []
            for id in ids {
                guard let p = list.first(where: { $0.id == id }), let sub = p.subscription else { continue }
                var trial = 0
                if let offer = sub.introductoryOffer, offer.paymentMode == .freeTrial, await sub.isEligibleForIntroOffer {
                    let v = offer.period.value * offer.periodCount
                    switch offer.period.unit {
                    case .day: trial = v
                    case .week: trial = v * 7
                    default: trial = 0
                    }
                }
                out.append(["product": word(id), "price": p.displayPrice, "period": sub.subscriptionPeriod.unit == .year ? "year" : "month", "trial_days": trial])
            }
            let result = out.count == ids.count ? out : []
            main { done(result) }
        }
    }

    /// ストアの画面を出して買う。word は ok／cancelled／pending／failed／not_available。ok のときだけ取引の番号（まだ finish していない）
    @objc(purchase:token:from:done:)
    static func purchase(_ product: String, token: String, from: UIViewController, done: @escaping (String, String?) -> Void) {
        guard enter("purchase") else { main { done("not_available", nil) }; return }
        // MA:STORE-PURCHASE-BEGIN
        Task { @MainActor in
            let id = product == "pass_month" ? monthId : yearId
            guard let uuid = UUID(uuidString: token) else { done("failed", nil); return }
            guard let p = ((try? await Product.products(for: [id])) ?? []).first else { done("not_available", nil); return }
            do {
                let r = try await p.purchase(confirmIn: from, options: [.appAccountToken(uuid)])
                switch r {
                case .success(let v):
                    if case .verified(let t) = v { done("ok", String(t.id)) } else { done("failed", nil) }
                case .userCancelled: done("cancelled", nil)
                case .pending: done("pending", nil)
                @unknown default: done("failed", nil)
                }
            } catch {
                done("failed", nil)
            }
        }
        // MA:STORE-PURCHASE-END
    }

    private static func row(_ t: Transaction) -> [String: String] {
        var d = ["id": String(t.id)]
        if let a = t.appAccountToken { d["account"] = a.uuidString.lowercased() }
        return d
    }

    /// 終わっていない取引（検証できた・この 2 つの商品の物だけ）
    @objc(unfinished:)
    static func unfinished(_ done: @escaping ([[String: String]]) -> Void) {
        guard enter("unfinished") else { main { done([]) }; return }
        Task {
            var out: [[String: String]] = []
            for await v in Transaction.unfinished {
                if case .verified(let t) = v, ids.contains(t.productID) { out.append(row(t)) }
            }
            let result = out
            main { done(result) }
        }
    }

    /// 今持っている取引（復元）
    @objc(entitlements:)
    static func entitlements(_ done: @escaping ([[String: String]]) -> Void) {
        guard enter("entitlements") else { main { done([]) }; return }
        Task {
            var out: [[String: String]] = []
            for await v in Transaction.currentEntitlements {
                if case .verified(let t) = v, ids.contains(t.productID) { out.append(row(t)) }
            }
            let result = out
            main { done(result) }
        }
    }

    /// 取引を終える。呼んでよいのは verify が 200 か conflict か sandbox_not_allowed のときだけ（呼ぶ側の決まり）
    @objc(finish:done:)
    static func finish(_ transactionId: String, done: @escaping () -> Void) {
        guard enter("finish") else { main { done() }; return }
        Task {
            for await v in Transaction.unfinished {
                if case .verified(let t) = v, String(t.id) == transactionId { await t.finish() }
            }
            main { done() }
        }
    }

    /// OS の同期（復元で 1 つも無いときだけ。サインインを聞かれることがある）
    @objc(sync:)
    static func sync(_ done: @escaping (Bool) -> Void) {
        guard enter("sync") else { main { done(false) }; return }
        // MA:STORE-SYNC-BEGIN
        Task {
            var ok = true
            do { try await AppStore.sync() } catch { ok = false }
            let result = ok
            main { done(result) }
        }
        // MA:STORE-SYNC-END
    }

    /// アプリの外で起きた取引（更新・承認のあとの購入）の見張り。ギャラリーを初めて開いたあとに 1 回だけ始める
    @objc(watch:)
    static func watch(_ changed: @escaping () -> Void) {
        if watcher != nil { return }
        guard enter("watch") else { return }
        watcher = Task.detached {
            for await v in Transaction.updates {
                if case .verified(let t) = v, ids.contains(t.productID) { main { changed() } }
            }
        }
    }
}
