// V245 (M-5・要件 docs/REQ_mobile_m5_gallery.md v0.1・約束 docs/CONTRACT_app_gallery_v1.json): アプリの中のギャラリーの iOS のネイティブ。
//
// ★Tauri の WKWebView とは別の WKWebView にギャラリーを出す（要件 §0-2 の 1）。ギャラリーのページには Tauri の命令を一切見せない
//  （別の WKWebView・別の置き場・橋の名前は `memoanima` だけ）。Cargo の依存なし（MAPencilTap.m・MAIo.m と同じ形で gen/apple へ当てる）。
// ★画面の JS（Tauri の頁）との間は、Tauri の WKWebView に付ける `mbGallery`（WithReply）と、ネイティブからの `window.__mbGallery(事象)`。
//  Tauri の命令・contract.json は足さない（ギャラリーの口は Rust を通さない＝作品の保存の道に触れない）。
// ★ログインの長い印はキーチェーンだけ（この端末だけ・最初のロック解除のあとから）。JS・ギャラリーのページ・記録・ファイルに出さない。
// ★記録は NSLog の印 `[V245 gallery]` の 1 行（操作と語だけ。作品名・道・URL・印を書かない＝W-10）。
// ★originを替える道（偽のギャラリー）は MA_GALLERY_DEV が定義されたビルドだけ（scripts/mobile_build.ts が確かめ画面の印のビルドのときだけ
//  このファイルの頭に定義を足して当てる）。配る版にはこの道も偽の行き先の字も入らない（v245_smoke [X]）。
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <AuthenticationServices/AuthenticationServices.h>
#import <Security/Security.h>
#import <CommonCrypto/CommonDigest.h>

// ---- Rust の口 ----
char *ma_rs_io_take(const char *json);
void ma_rs_io_free(char *s);
/// 名札（outWork が作った書き出しの一時の場所）の終えたファイルの場所。無ければ NULL（ma_rs_io_free で放す）
char *ma_rs_gallery_out_path(const char *tag);

// ---- ★V248a: StoreKit 2 の薄い包み（MAStore.swift・@objc(MAStore)）。呼ぶのは橋 purchase とギャラリーを開いたときの送り直しだけ（起動しただけでは呼ばない） ----
@interface MAStore : NSObject
+ (BOOL)available;  // ★V245z (A-269): 確かめ画面の印のビルドは、試しのセッションができるまで NO（StoreKit を呼ばない）
+ (void)products:(void (^)(NSArray<NSDictionary *> *))done;
+ (void)purchase:(NSString *)product token:(NSString *)token from:(UIViewController *)from done:(void (^)(NSString *, NSString *))done;
+ (void)unfinished:(void (^)(NSArray<NSDictionary<NSString *, NSString *> *> *))done;
+ (void)entitlements:(void (^)(NSArray<NSDictionary<NSString *, NSString *> *> *))done;
+ (void)finish:(NSString *)transactionId done:(void (^)(void))done;
+ (void)sync:(void (^)(BOOL))done;
+ (void)watch:(void (^)(void))changed;
@end

/// ★記録は mode と結果の語だけ（取引の番号・account_token・Bearer・本文を書かない）
static void maIapLog(NSString *mode, NSString *word) {
  NSLog(@"[V248 iap] %@ %@", mode, word ?: @"");
}

// ---- 約束（docs/CONTRACT_app_gallery_v1.json・v245_smoke [A] が字で突き合わせる）----
static NSString *const kMaGalleryOrigin = @"https://gallery.memoanima.com";
static const double kMaGestureMs = 5000;
static const double kMaStopCheckSec = 0.7;  // ★V245s (A-255): 「止める」のあと、この時間が過ぎても読み込み中なら WebView を作り直す
static const long kMaPartBytes = 4194304;
static const double kMaHandoverKeepSec = 1800;
static const long long kMaWorkMax = 536870912;  // 512MiB（PC・出し入れの門番と同じ）
static const NSUInteger kMaDialogMax = 2000;      // ★V245t (A-262): 確かめの箱に出す字の上限（ページの字はそのまま・長すぎる文は切る）
static NSString *const kMaRedirectUri = @"com.arcana.memoanima:/auth";
static NSString *const kMaCallbackScheme = @"com.arcana.memoanima";
static NSString *const kMaDataStoreId = @"6D1E7A52-4B0C-4F8E-9A31-5C2B7E9D1A04";
static NSString *const kMaKeychainService = @"com.arcana.memoanima.gallery";
static NSString *const kMaKeychainAccount = @"app-token";
/// blocked_origins（どちらでも開かない）
static NSString *const kMaBlocked[] = {@"https://checkout.stripe.com", @"https://billing.stripe.com", @"https://buy.stripe.com"};
/// /dl/:id の答えの HTTP の数 → 橋の語（status_to_error。ほかは failed）
static const struct { int status; const char *word; } kMaStatusWord[] = {{401, "not_logged_in"}, {403, "not_logged_in"}, {404, "not_found"}, {429, "limit"}};
static const NSTimeInterval kMaAskSec = 5.0;
static const NSTimeInterval kMaReceiveJsSec = 60.0;
// ★V250a: 受け取り 1 件の取得（/dl/<番号> へつなぎ始めてから取り終えるまで・転送を含む）の上限。少しずつ届き続ける形は 30 秒の無通信では切れない。
//  鍵の待ち 5 秒＋これ＋取り込み 60 秒＝受けてから 665 秒より前に必ず 1 回答える（ギャラリーのページの待ちは 720 秒）
static const NSTimeInterval kMaDownloadSec = 600.0;
static NSTimeInterval maDownloadSec(void) {
#ifdef MA_GALLERY_DEV
  // 開発用のビルドだけ: 短くして試す（simctl launch の SIMCTL_CHILD_MA_GALLERY_DL_SEC）
  const char *e = getenv("MA_GALLERY_DL_SEC");
  if (e && atof(e) > 0) return atof(e);
#endif
  return kMaDownloadSec;
}

static NSString *gOrigin = nil;      // 今の origin（配る版は kMaGalleryOrigin 固定）
static NSString *gHost = nil;
static int gPort = 443;
static NSString *gScheme = @"https";

static void maGalLog(NSString *op, NSString *word) {
  NSLog(@"[V245 gallery] %@ %@", op, word ?: @"");
}

static void maGalSetOrigin(NSString *origin) {
  NSURL *u = [NSURL URLWithString:origin];
  gOrigin = origin;
  gHost = u.host;
  gScheme = u.scheme ?: @"https";
  gPort = u.port ? u.port.intValue : 443;
}

static NSString *maJson(id obj) {
  if (!obj) return @"null";
  NSData *d = [NSJSONSerialization dataWithJSONObject:obj options:0 error:nil];
  return d ? [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding] : @"null";
}

static NSString *maB64Url(NSData *d) {
  NSString *s = [d base64EncodedStringWithOptions:0];
  s = [s stringByReplacingOccurrencesOfString:@"+" withString:@"-"];
  s = [s stringByReplacingOccurrencesOfString:@"/" withString:@"_"];
  return [s stringByReplacingOccurrencesOfString:@"=" withString:@""];
}

static NSString *maRandomB64Url(size_t n) {
  NSMutableData *d = [NSMutableData dataWithLength:n];
  if (SecRandomCopyBytes(kSecRandomDefault, n, d.mutableBytes) != errSecSuccess) return nil;
  return maB64Url(d);
}

/// ★V245d (L3): 正規表現の $ は最後の改行の手前にも合うので、合った範囲が文字列の全部かを見る
static BOOL maFullMatch(NSRegularExpression *re, NSString *s) {
  NSRange r = [re rangeOfFirstMatchInString:s options:0 range:NSMakeRange(0, s.length)];
  return r.location == 0 && r.length == s.length;
}

static BOOL maIsWorkId(NSString *s) {
  if (![s isKindOfClass:[NSString class]] || s.length != 26) return NO;
  static NSRegularExpression *re;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ re = [NSRegularExpression regularExpressionWithPattern:@"^[0-9A-HJKMNP-TV-Z]{26}$" options:0 error:nil]; });
  return maFullMatch(re, s);
}

static BOOL maIsBridgeId(NSString *s) {
  if (![s isKindOfClass:[NSString class]] || s.length < 1 || s.length > 64) return NO;
  static NSRegularExpression *re;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ re = [NSRegularExpression regularExpressionWithPattern:@"^[A-Za-z0-9_-]{1,64}$" options:0 error:nil]; });
  return maFullMatch(re, s);
}

/// ★V245d (L1): 画面の JS から来る値は型を確かめてから読む（NSNull に doubleValue を送って落ちない）。有限の数だけ
static BOOL maNum(id v, double *out) {
  if (![v isKindOfClass:[NSNumber class]]) return NO;
  double d = [v doubleValue];
  if (!isfinite(d)) return NO;
  *out = d;
  return YES;
}

static NSString *maOriginOf(NSURL *u) {
  if (!u.scheme || !u.host) return @"";
  int port = u.port ? u.port.intValue : ([u.scheme isEqualToString:@"https"] ? 443 : 80);
  BOOL def = ([u.scheme isEqualToString:@"https"] && port == 443) || ([u.scheme isEqualToString:@"http"] && port == 80);
  return def ? [NSString stringWithFormat:@"%@://%@", u.scheme, u.host] : [NSString stringWithFormat:@"%@://%@:%d", u.scheme, u.host, port];
}

static BOOL maSameOrigin(NSURL *u) {
  return [maOriginOf(u) isEqualToString:gOrigin];
}

/// return_to は / で始まる道だけ（// とバックスラッシュ・改行は断る）。rules.ts の safeReturn と同じ
static NSString *maSafeReturn(NSString *r) {
  if (!r.length || [r characterAtIndex:0] != '/' || [r hasPrefix:@"//"] || [r containsString:@"\\"] || [r containsString:@"\n"] || [r containsString:@"\r"]) return @"/";
  return r;
}

typedef NS_ENUM(NSInteger, MAGalRoute) { MAGalRouteAllow, MAGalRouteLogin, MAGalRouteLogout, MAGalRouteExternal, MAGalRouteBlock };

/// 道の分け方（rules.ts の routeFor と同じ決まり）
static MAGalRoute maRouteFor(NSURL *u, NSString **returnTo) {
  if (!u) return MAGalRouteBlock;
  if ([u.absoluteString isEqualToString:@"about:blank"]) return MAGalRouteAllow;
  NSString *origin = maOriginOf(u);
  for (size_t i = 0; i < sizeof(kMaBlocked) / sizeof(kMaBlocked[0]); i++) {
    if ([origin isEqualToString:kMaBlocked[i]]) return MAGalRouteBlock;
  }
  if (![origin isEqualToString:gOrigin]) return [u.scheme isEqualToString:@"https"] ? MAGalRouteExternal : MAGalRouteBlock;
  NSString *p = u.path;
  if ([p isEqualToString:@"/auth/logout"]) return MAGalRouteLogout;
  if ([p isEqualToString:@"/login"]) {
    NSString *rt = nil;
    NSURLComponents *c = [NSURLComponents componentsWithURL:u resolvingAgainstBaseURL:NO];
    for (NSURLQueryItem *q in c.queryItems) if ([q.name isEqualToString:@"return_to"]) rt = q.value;
    if (returnTo) *returnTo = maSafeReturn(rt);
    return MAGalRouteLogin;
  }
  static NSRegularExpression *re;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ re = [NSRegularExpression regularExpressionWithPattern:@"^/auth/(google|x|discord|apple)$" options:0 error:nil]; });
  if ([re numberOfMatchesInString:p options:0 range:NSMakeRange(0, p.length)] == 1) {
    if (returnTo) *returnTo = @"/";
    return MAGalRouteLogin;
  }
  return MAGalRouteAllow;
}

static BOOL maIsPostPath(NSString *p) {
  return [p isEqualToString:@"/post"] || [p hasPrefix:@"/post/"];
}

/// ★V245d (M3): handover を渡すのは道がちょうど /post のページだけ（約束 handover.page。/post/… は渡さない）。予定の寿命（maIsPostPath）とは分ける
static BOOL maIsHandoverPath(NSString *p) {
  return [p isEqualToString:@"/post"];
}

static BOOL maIsWorkPagePath(NSString *p) {
  static NSRegularExpression *re;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ re = [NSRegularExpression regularExpressionWithPattern:@"^/w/[^/]+/?$" options:0 error:nil]; });
  return [re numberOfMatchesInString:p options:0 range:NSMakeRange(0, p.length)] == 1;
}

// ---- キーチェーン（長い印）----
static NSDictionary *maKeyQuery(void) {
  return @{(__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword, (__bridge id)kSecAttrService: kMaKeychainService, (__bridge id)kSecAttrAccount: kMaKeychainAccount};
}
static NSString *maKeyRead(void) {
  NSMutableDictionary *q = [maKeyQuery() mutableCopy];
  q[(__bridge id)kSecReturnData] = @YES;
  q[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
  CFTypeRef out = NULL;
  if (SecItemCopyMatching((__bridge CFDictionaryRef)q, &out) != errSecSuccess || !out) return nil;
  NSData *d = (__bridge_transfer NSData *)out;
  return [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding];
}
static void maKeyDelete(void) {
  SecItemDelete((__bridge CFDictionaryRef)maKeyQuery());
}
static BOOL maKeyWrite(NSString *token) {
  maKeyDelete();
  NSMutableDictionary *q = [maKeyQuery() mutableCopy];
  q[(__bridge id)kSecValueData] = [token dataUsingEncoding:NSUTF8StringEncoding];
  q[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
  return SecItemAdd((__bridge CFDictionaryRef)q, NULL) == errSecSuccess;
}

// ---- 触れた時刻の見張り（ほかの身ぶりを止めない）----
@interface MAGalTouchWatch : UIGestureRecognizer
@property(nonatomic) CFTimeInterval lastEnd;
@property(nonatomic) BOOL touching;
@end
@implementation MAGalTouchWatch
- (instancetype)initWithTarget:(id)target action:(SEL)action {
  self = [super initWithTarget:target action:action];
  if (self) {
    self.cancelsTouchesInView = NO;
    self.delaysTouchesBegan = NO;
    self.delaysTouchesEnded = NO;
    self.lastEnd = 0;
  }
  return self;
}
- (void)touchesBegan:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event { self.touching = YES; }
- (void)touchesMoved:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {}
- (void)touchesEnded:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
  self.touching = NO;
  self.lastEnd = CACurrentMediaTime();
  self.state = UIGestureRecognizerStateFailed;
}
- (void)touchesCancelled:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
  self.touching = NO;
  self.lastEnd = CACurrentMediaTime();
  self.state = UIGestureRecognizerStateFailed;
}
- (void)reset { self.touching = NO; }
- (BOOL)canPreventGestureRecognizer:(UIGestureRecognizer *)other { return NO; }
- (BOOL)canBePreventedByGestureRecognizer:(UIGestureRecognizer *)other { return NO; }
@end

// ---- ★V245t (A-262): ページの確かめの箱（alert・confirm・prompt）の返事。WebKit は完了の知らせを呼ばないまま放すと例外で落とし、2 回呼んでも落ちるので、
// ここで 1 回だけにする。箱がどこかで消えて返事の無いまま放されたときも dealloc が「キャンセル」で返す ----
@interface MAGalDialogReply : NSObject
@property(nonatomic, copy) void (^send)(BOOL ok, NSString *text);
@property(nonatomic, copy) NSString *kind;
- (void)answer:(BOOL)ok text:(NSString *)text;
@end
@implementation MAGalDialogReply
- (void)answer:(BOOL)ok text:(NSString *)text {
  void (^s)(BOOL, NSString *) = self.send;
  if (!s) return;
  self.send = nil;
  maGalLog(@"dialog", [NSString stringWithFormat:@"%@ %@", self.kind, ok ? @"ok" : @"cancel"]);  // 記録は種類と押した側だけ（ページの文・入れた字は書かない）
  s(ok, text);
}
- (void)dealloc { [self answer:NO text:nil]; }
@end

/// 上限で切る（組になる字を割らない）
static NSString *maDialogText(NSString *s) {
  if (s.length <= kMaDialogMax) return s ?: @"";
  NSRange r = [s rangeOfComposedCharacterSequenceAtIndex:kMaDialogMax];
  return [s substringToIndex:r.location];
}

/// ボタンの字は OS が選んだアプリの言語（<言語>.lproj/InfoPlist.strings）。OS のログインのシートや共有の画面と同じく OS の言語に従う
static NSString *maDialogWord(NSString *key, NSString *fallback) {
  return [[NSBundle mainBundle] localizedStringForKey:key value:fallback table:@"InfoPlist"];
}

// ---- ダウンロード（/dl/:id）----
@interface MAGalDownload : NSObject <NSURLSessionDataDelegate>
@property(nonatomic, copy) void (^done)(NSString *error, NSString *path, NSString *name);
@property(nonatomic) NSURLSession *session;
@property(nonatomic) NSFileHandle *out;
@property(nonatomic, copy) NSString *path;
@property(nonatomic, copy) NSString *name;
@property(nonatomic) long long got;
@property(nonatomic) BOOL tooBig;
@property(nonatomic) BOOL loginRedirect;
@property(nonatomic) BOOL badRedirect;
@property(nonatomic) int status;
@property(nonatomic, copy) NSString *cookieHeader;
@property(nonatomic) BOOL finished;
@end
@implementation MAGalDownload
- (void)finish:(NSString *)error {
  if (self.finished) return;
  self.finished = YES;
  [self.out closeFile];
  self.out = nil;
  if (error) [[NSFileManager defaultManager] removeItemAtPath:[self.path stringByDeletingLastPathComponent] error:nil];  // ★V245d (L2): 入れ物ごと（空のフォルダを残さない）
  [self.session finishTasksAndInvalidate];
  void (^d)(NSString *, NSString *, NSString *) = self.done;
  self.done = nil;
  if (d) d(error, error ? nil : self.path, self.name);
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))completionHandler {
  NSURL *u = request.URL;
  if (u && maSameOrigin(u)) {
    if ([u.path isEqualToString:@"/login"]) {
      self.loginRedirect = YES;  // ログインの画面を作品として読まない（転送を追わない）
      completionHandler(nil);
      return;
    }
    NSMutableURLRequest *r = [request mutableCopy];
    if (self.cookieHeader.length) [r setValue:self.cookieHeader forHTTPHeaderField:@"Cookie"];
    completionHandler(r);
    return;
  }
  self.badRedirect = YES;  // ギャラリーの origin の外へは追わない
  completionHandler(nil);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveResponse:(NSURLResponse *)response completionHandler:(void (^)(NSURLSessionResponseDisposition))completionHandler {
  NSHTTPURLResponse *h = [response isKindOfClass:[NSHTTPURLResponse class]] ? (NSHTTPURLResponse *)response : nil;
  self.status = h ? (int)h.statusCode : 0;
  NSString *cd = h.allHeaderFields[@"Content-Disposition"];
  if ([cd isKindOfClass:[NSString class]]) {
    NSRange r = [cd rangeOfString:@"filename=\""];
    if (r.location != NSNotFound) {
      NSString *rest = [cd substringFromIndex:NSMaxRange(r)];
      NSRange e = [rest rangeOfString:@"\""];
      if (e.location != NSNotFound) self.name = [[rest substringToIndex:e.location] lastPathComponent];
    }
  }
  if (h.expectedContentLength > kMaWorkMax) {
    self.tooBig = YES;
    completionHandler(NSURLSessionResponseCancel);
    return;
  }
  if (self.status >= 200 && self.status < 300) {
    [[NSFileManager defaultManager] createFileAtPath:self.path contents:nil attributes:nil];
    self.out = [NSFileHandle fileHandleForWritingAtPath:self.path];
  }
  completionHandler(NSURLSessionResponseAllow);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
  if (!self.out) return;
  self.got += (long long)data.length;
  if (self.got > kMaWorkMax) {  // 取りながら数える（門番）
    self.tooBig = YES;
    [task cancel];
    return;
  }
  @try { [self.out writeData:data]; } @catch (NSException *e) { [task cancel]; }
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
  if (self.tooBig) { [self finish:@"too_large"]; return; }
  if (self.loginRedirect) { [self finish:@"not_logged_in"]; return; }
  if (self.badRedirect) { [self finish:@"failed"]; return; }
  if (error && self.status == 0) { [self finish:@"failed"]; return; }
  for (size_t i = 0; i < sizeof(kMaStatusWord) / sizeof(kMaStatusWord[0]); i++) {
    if (self.status == kMaStatusWord[i].status) { [self finish:[NSString stringWithUTF8String:kMaStatusWord[i].word]]; return; }
  }
  if (self.status < 200 || self.status >= 300 || error) { [self finish:@"failed"]; return; }
  [self finish:nil];
}
@end

// ---- 本体 ----
@interface MAGallery : NSObject <WKNavigationDelegate, WKUIDelegate, NSURLSessionTaskDelegate, WKScriptMessageHandlerWithReply, UIGestureRecognizerDelegate, ASWebAuthenticationPresentationContextProviding>
@property(nonatomic, weak) WKWebView *app;       // Tauri の WKWebView
@property(nonatomic) WKWebView *web;             // ギャラリーの WKWebView
@property(nonatomic) MAGalTouchWatch *watch;
@property(nonatomic) BOOL shown;
@property(nonatomic) BOOL everLoaded;
@property(nonatomic) BOOL needsReload;
@property(nonatomic) BOOL stopAsked;            // ★V245s (A-255): 「止める」を受けて、まだ読み込みが終わっていない
@property(nonatomic) BOOL cookieReady;           // ★V245k: ma_app の Cookie の支度が済んだ（済む前は、支度の終わりが startPath を読む）
@property(nonatomic) BOOL busy;                  // 橋は同時に 1 つ
@property(nonatomic) BOOL pendingLogout;
@property(nonatomic) BOOL loggingIn;
@property(nonatomic) BOOL loginQueued;       // ★V245h (A-240): ログインを始めると決めてから（後回しで待っている間も）本当に始まる／終わるまで。loggingIn は後回しの間は立たないので別に持つ
@property(nonatomic) BOOL postShown;         // ★V245h (A-240): /post が本当に表示された（読み終わった）。転送で止められた /post は数えない
@property(nonatomic) BOOL clearAgain;         // ★V245i (C1): 消している最中に 2 つ目の消去を頼まれた（今の消去が終わったら、もう 1 回列挙し直す）
@property(nonatomic) BOOL clearing;           // ★V245d (F3): Cookie を消している最中
@property(nonatomic, strong) NSMutableArray<void (^)(void)> *afterClear;  // 消し終わるまで待たせた次のログイン
@property(nonatomic) NSInteger authGen;       // ★V245d (M4): ログアウトで進める。遅れて返った交換・入る札の答えは世代が違えば捨てる
@property(nonatomic, copy) NSString *startPath;  // 作った直後に開く道
@property(nonatomic, copy) NSString *lastPath;   // 今のいちばん外のページの道（状態を知らせるだけ）
// 渡す予定
@property(nonatomic, copy) NSString *planPath;
@property(nonatomic, copy) NSString *planName;
@property(nonatomic, copy) NSString *planFormat;
@property(nonatomic, copy) NSString *planSha;
@property(nonatomic, copy) NSString *planParent;
@property(nonatomic) long long planSize;
@property(nonatomic) CFTimeInterval planAt;
// 受け取りの待ち
@property(nonatomic, strong) NSMutableDictionary<NSString *, void (^)(BOOL)> *asks;
@property(nonatomic, strong) NSMutableDictionary<NSString *, void (^)(NSDictionary *)> *dones;
@property(nonatomic, strong) ASWebAuthenticationSession *auth;
@property(nonatomic, strong) MAGalDownload *download;
// ★V248a: 課金。送り直しは同時に 1 本（重なったら、終わりを待つ）。accountSeen は今のログインで prepare が返した account_token（メモリだけ）
@property(nonatomic) BOOL flushing;
@property(nonatomic, strong) NSMutableArray<void (^)(void)> *afterFlush;
@property(nonatomic, copy) NSString *accountSeen;
@property(nonatomic) NSInteger accountGen;
// ★V245t: 出ている確かめの箱（弱い参照＝箱が消えたら返事は自分で「キャンセル」になる）
@property(nonatomic, weak) UIAlertController *dialog;
@property(nonatomic, weak) MAGalDialogReply *dialogReply;
// ★V245x: 出る途中の箱を閉じる頼みの「閉じ終わったあと」（出し終わりの手で呼ぶ。出る途中の閉じは UIKit が無視して completion を呼ばないことがある）
@property(nonatomic, copy) void (^dialogThen)(void);
@end

static MAGallery *maGal = nil;

@implementation MAGallery

+ (void)load {
  maGalSetOrigin(kMaGalleryOrigin);
#ifdef MA_GALLERY_DEV
  // 開発用のビルドだけ: 環境変数（simctl launch の SIMCTL_CHILD_MA_GALLERY_ORIGIN）で偽のギャラリーへ向ける。配る版にはこの道が入らない
  const char *dev = getenv("MA_GALLERY_ORIGIN");
  // 環境変数が無い開発用のビルドは、本物のギャラリーへ行かない（つながらない行き先に向ける）。XCUITest がアプリを起動し直すと環境変数が消える
  maGalSetOrigin(dev && dev[0] ? [NSString stringWithUTF8String:dev] : @"https://localhost:1");
#endif
  maGal = [[MAGallery alloc] init];
  maGal.asks = [NSMutableDictionary dictionary];
  maGal.dones = [NSMutableDictionary dictionary];
  NSNotificationCenter *nc = [NSNotificationCenter defaultCenter];
  [nc addObserver:maGal selector:@selector(tryAttach) name:UIWindowDidBecomeKeyNotification object:nil];
  [nc addObserver:maGal selector:@selector(tryAttach) name:UIApplicationDidBecomeActiveNotification object:nil];
  [nc addObserver:maGal selector:@selector(memoryWarning) name:UIApplicationDidReceiveMemoryWarningNotification object:nil];
}

- (WKWebView *)findWeb:(UIView *)view {
  if ([view isKindOfClass:[WKWebView class]] && view != self.web) return (WKWebView *)view;
  for (UIView *sub in view.subviews) {
    WKWebView *hit = [self findWeb:sub];
    if (hit) return hit;
  }
  return nil;
}

/// Tauri の WKWebView に画面の JS の口（mbGallery）を付ける（1 回だけ）。ギャラリーの WebView はここでは作らない（起動しただけでは作らない＝A1）
- (void)tryAttach {
  if (self.app) return;
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:[UIWindowScene class]]) continue;
    for (UIWindow *window in ((UIWindowScene *)scene).windows) {
      WKWebView *web = [self findWeb:window];
      if (!web) continue;
      self.app = web;
      [web.configuration.userContentController addScriptMessageHandlerWithReply:self contentWorld:[WKContentWorld pageWorld] name:@"mbGallery"];
      return;
    }
  }
}

- (void)memoryWarning {
  if (!self.web || self.shown) return;
  maGalLog(@"memory", @"drop");
  [self destroyWeb];
}

- (void)destroyWeb {
  if (!self.web) return;
  [self dropWeb];
  [self clearPlan];
}

/// WebView だけを捨てる（渡す予定は残す）
- (void)dropWeb {
  [self closeDialogThen:nil];  // ★V245t: 箱を出したまま WebView を捨てる（メモリの警告・止まった読み込みの作り直し）＝箱を閉じて「キャンセル」
  @try {
    [self.web removeObserver:self forKeyPath:@"canGoBack"];
    [self.web removeObserver:self forKeyPath:@"canGoForward"];
    [self.web removeObserver:self forKeyPath:@"loading"];
    [self.web removeObserver:self forKeyPath:@"URL"];
  } @catch (NSException *e) {}
  [self.web.configuration.userContentController removeScriptMessageHandlerForName:@"memoanima" contentWorld:[WKContentWorld pageWorld]];
  self.web.navigationDelegate = nil;  // ★V245s: 捨てた WebView の遅れた知らせで、新しい WebView の旗を書き換えない
  self.web.UIDelegate = nil;
  [self.web removeFromSuperview];
  self.web = nil;
  self.everLoaded = NO;
  self.cookieReady = NO;
  self.watch = nil;
  self.stopAsked = NO;
}

/// ★V245s (A-255): 作り直したあとに読む道。今の URL があればそれ・無ければ startPath。ログインやログアウトの道は読まない・渡す予定が生きていない /post は読まない
- (NSString *)resumePath {
  NSURL *u = self.web.URL;
  NSString *p = self.startPath;
  if (u) {
    p = nil;
    if (maSameOrigin(u) && maRouteFor(u, NULL) == MAGalRouteAllow) {
      NSURLComponents *c = [NSURLComponents componentsWithURL:u resolvingAgainstBaseURL:NO];
      p = c.percentEncodedPath;
      if (c.percentEncodedQuery) p = [p stringByAppendingFormat:@"?%@", c.percentEncodedQuery];
      if (c.percentEncodedFragment) p = [p stringByAppendingFormat:@"#%@", c.percentEncodedFragment];
    }
  }
  if (!p.length) return @"/";
  if (![self planLive] && maIsPostPath([p componentsSeparatedByString:@"?"].firstObject)) return @"/";
  return p;
}

/// ★V245s (A-255): 読み込みの途中で止めた WKWebView は、読み込み中のまま戻らないことがある（もう一度押す・枠の開き直しでも戻らない）。捨てて作り直し、枠が出ていれば 1 回だけ読む。
/// 渡す予定・ログインの待ちは持ち越す（destroyWeb を使わない）。path が nil なら今の所を読む
- (void)rebuildStuckWeb:(NSString *)path {
  if (!self.web) return;
  maGalLog(@"stop", @"rebuild");
  NSString *p = path.length ? path : [self resumePath];
  CGRect frame = self.web.frame;
  BOOL hidden = self.web.hidden;
  [self dropWeb];
  if (self.shown) {
    [self makeWebIfNeeded:p];
    self.web.frame = frame;
    self.web.hidden = hidden;
  }
  [self emitState];  // ボタンの「止める」の印を、新しい WebView の状態に合わせる
}

// ---- 画面の JS へ ----
- (void)emit:(NSDictionary *)ev {
  WKWebView *app = self.app;
  if (!app) return;
  NSString *js = [NSString stringWithFormat:@"window.__mbGallery && window.__mbGallery(%@);", maJson(ev)];
  dispatch_async(dispatch_get_main_queue(), ^{ [app evaluateJavaScript:js completionHandler:nil]; });
}

- (void)emitState {
  WKWebView *w = self.web;
  [self emit:@{@"type": @"state", @"back": @(w.canGoBack), @"forward": @(w.canGoForward), @"loading": @(w.loading), @"path": self.lastPath ?: @"", @"shown": @(self.shown), @"loaded": @(self.everLoaded)}];
}

- (void)observeValueForKeyPath:(NSString *)keyPath ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
  if ([keyPath isEqualToString:@"loading"] && !self.web.loading) self.stopAsked = NO;  // ★V245s: ふつうに止まった・読み終わった
  if ([keyPath isEqualToString:@"URL"]) {
    NSURL *u = self.web.URL;
    // ★V245d (M1・M3): 渡す予定の寿命は、ページが本当に変わったとき（同じ書類の中の移動も）ここで見る。ログインの途中の入る札の道は数えない
    // ★V245e: サーバーの転送で /login（と /auth/*）へ向かう URL も数えない。URL の通知は decidePolicy（ログインを始めて loggingIn を立てる所）より先に届くので、
    // ここで数えると loggingIn が立つ前に渡す予定が消える（未ログインの［投稿］→ ログイン → /post で handover が nothing になった）
    if (u && maSameOrigin(u) && ![u.path isEqualToString:@"/app/v1/enter"] && maRouteFor(u, NULL) != MAGalRouteLogin) {
      [self pathChanged:u.path];
      // ★V245i (B2): 読み込み中でないときに /post へ変わった＝同じ書類の中の移動（pushState）。didFinishNavigation は来ないので、ここで表示済みと数える。
      // 読み込み中（サーバーの転送の途中の URL）は数えない（A-240）。ログインの保護の間も数えない
      if (maIsPostPath(u.path) && !self.web.loading && !self.loggingIn && !self.loginQueued) self.postShown = YES;
      self.lastPath = u.path;
    } else if (!u || !maSameOrigin(u)) {
      self.lastPath = @"";
    }
  }
  [self emitState];
}

// ---- WebView を作る ----
/// ★V245d (F3): ギャラリーの専用の置き場。WebView が無い（作り直す前）ときも同じ置き場を指す
- (WKWebsiteDataStore *)galStore {
  return self.web ? self.web.configuration.websiteDataStore : [WKWebsiteDataStore dataStoreForIdentifier:[[NSUUID alloc] initWithUUIDString:kMaDataStoreId]];
}

- (void)setCookieThen:(void (^)(void))then {
  NSDictionary *props = @{NSHTTPCookieName: @"ma_app", NSHTTPCookieValue: @"ios", NSHTTPCookieDomain: gHost ?: @"", NSHTTPCookiePath: @"/", NSHTTPCookieSecure: @"TRUE", NSHTTPCookieSameSitePolicy: NSHTTPCookieSameSiteLax};
  NSHTTPCookie *c = [NSHTTPCookie cookieWithProperties:props];
  WKHTTPCookieStore *store = [self galStore].httpCookieStore;
  if (!c) { then(); return; }
  [store setCookie:c completionHandler:^{ then(); }];
}

- (void)makeWebIfNeeded:(NSString *)path {
  if (self.web) return;
  WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
  cfg.websiteDataStore = [WKWebsiteDataStore dataStoreForIdentifier:[[NSUUID alloc] initWithUUIDString:kMaDataStoreId]];
  [cfg.userContentController addScriptMessageHandlerWithReply:self contentWorld:[WKContentWorld pageWorld] name:@"memoanima"];
  WKWebView *w = [[WKWebView alloc] initWithFrame:CGRectZero configuration:cfg];
  w.navigationDelegate = self;
  w.UIDelegate = self;
  w.allowsBackForwardNavigationGestures = YES;
  w.hidden = YES;
  w.opaque = NO;
  w.backgroundColor = UIColor.clearColor;
  w.scrollView.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
  [w addObserver:self forKeyPath:@"canGoBack" options:0 context:NULL];
  [w addObserver:self forKeyPath:@"canGoForward" options:0 context:NULL];
  [w addObserver:self forKeyPath:@"loading" options:0 context:NULL];
  [w addObserver:self forKeyPath:@"URL" options:0 context:NULL];
  MAGalTouchWatch *tw = [[MAGalTouchWatch alloc] initWithTarget:nil action:nil];
  tw.delegate = self;
  [w addGestureRecognizer:tw];
  self.watch = tw;
  self.web = w;
  self.everLoaded = NO;
  UIView *host = self.app.superview ?: self.app;
  [host insertSubview:w aboveSubview:self.app];
  NSString *p = path.length ? path : @"/";
  self.startPath = p;
  self.cookieReady = NO;
  [self setCookieThen:^{
    // ★V245m (S1): 支度の途中で destroyWeb（メモリ警告）→ 新しい WebView が作られていたら、古い支度の終わりは何もしない
    // （新しい WebView の cookieReady を早く立てて先に読み、新しい支度の終わりでも同じ道を重ねて読んでしまう）
    if (self.web != w) return;
    // ★V245j: Cookie の支度ができるまでに［投稿］などで開く道が変わっていたら、変わったあとの道（startPath）を読む
    self.cookieReady = YES;
    NSURL *u = [NSURL URLWithString:[gOrigin stringByAppendingString:self.startPath ?: p]];
    if (u) [self.web loadRequest:[NSURLRequest requestWithURL:u]];
  }];
}

- (BOOL)gestureRecognizer:(UIGestureRecognizer *)a shouldRecognizeSimultaneouslyWithGestureRecognizer:(UIGestureRecognizer *)b { return YES; }

/// ★V245d (L1): 四角は有限の数 4 つ（x・y・w・h）
- (BOOL)rectOk:(NSDictionary *)r {
  double v;
  return maNum(r[@"x"], &v) && maNum(r[@"y"], &v) && maNum(r[@"w"], &v) && maNum(r[@"h"], &v);
}

- (void)placeRect:(NSDictionary *)r {
  if (!self.web || !self.app) return;
  CGFloat x = [r[@"x"] doubleValue], y = [r[@"y"] doubleValue], w = [r[@"w"] doubleValue], h = [r[@"h"] doubleValue];
  CGRect base = self.app.frame;
  self.web.frame = CGRectMake(base.origin.x + x, base.origin.y + y, MAX(0, w), MAX(0, h));
}

// ---- 画面の JS からの命令（mbGallery）----
- (void)userContentController:(WKUserContentController *)ucc didReceiveScriptMessage:(WKScriptMessage *)message replyHandler:(void (^)(id, NSString *))reply {
  if ([message.name isEqualToString:@"mbGallery"]) {
    // ★V245 (A-2): この口はアプリの画面（Tauri の頁）の main frame だけから受ける。ほかのフレーム・ほかの origin は断る（ギャラリーの WebView には付けていないが、ここでも確かめる）
    WKFrameInfo *fi = message.frameInfo;
    NSURL *au = self.app.URL;
    NSUInteger ap = (NSUInteger)au.port.integerValue;
    BOOL same = fi.isMainFrame && au && [fi.securityOrigin.protocol isEqualToString:au.scheme ?: @""] && [fi.securityOrigin.host isEqualToString:au.host ?: @""] && (NSUInteger)fi.securityOrigin.port == ap;
    if (same && [maOriginOf(self.app.URL) isEqualToString:gOrigin]) same = NO;  // ★V245d: Tauri の WebView がギャラリーへ移っていたら受けない
    if (!same) { maGalLog(@"app", @"refused-origin"); reply(@"{\"ok\":false,\"error\":\"refused\"}", nil); return; }
    [self appMessage:message reply:reply];
    return;
  }
  if ([message.name isEqualToString:@"memoanima"]) { [self bridgeMessage:message reply:reply]; return; }
  reply(nil, @"unknown");
}

- (void)appMessage:(WKScriptMessage *)message reply:(void (^)(id, NSString *))reply {
  // ★ここは Tauri の頁（アプリの画面）からだけ。ギャラリーの WebView からは来ない（別の WebView・名前も別）
  NSDictionary *m = [message.body isKindOfClass:[NSDictionary class]] ? message.body : @{};
  NSString *op = m[@"op"];
  if (![op isKindOfClass:[NSString class]]) { reply(@"{\"ok\":false}", nil); return; }
  // ★V245 (A-2): 受ける操作の一覧。src/mobile/contract.json の galleryApp.ops と同じ（scripts/v245_smoke.ts が突き合わせる）。一覧に無い操作は断る
  static NSSet<NSString *> *allowed;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    allowed = [NSSet setWithArray:@[ @"show", @"rect", @"hide", @"back", @"forward", @"reload", @"stop", @"share", @"plan", @"receiveGo", @"receiveDone" ]];
  });
  if (![allowed containsObject:op]) { maGalLog(@"app", @"refused-op"); reply(@"{\"ok\":false,\"error\":\"refused\"}", nil); return; }
  dispatch_async(dispatch_get_main_queue(), ^{
    if ([op isEqualToString:@"show"]) {
      // ★V245d (L1): 道は / で始まる 1 つの道だけ（@ や // で別の行き先を作らせない）。違えば開かない
      NSString *sp = [m[@"path"] isKindOfClass:[NSString class]] ? m[@"path"] : nil;
      if (sp && ![maSafeReturn(sp) isEqualToString:sp]) { reply(@"{\"ok\":false,\"error\":\"refused\"}", nil); return; }
      if (![self rectOk:m]) { reply(@"{\"ok\":false,\"error\":\"refused\"}", nil); return; }
      [self iapOnShow];  // ★V248a: ギャラリーを開いたときに、終わっていない取引を送り直す（起動しただけでは呼ばれない）
      BOOL existed = self.web != nil;
      [self makeWebIfNeeded:sp];
      if (existed && self.stopAsked && self.web.loading) {
        // ★V245s: 止めたのに読み込み中のまま＝この WebView は戻らない。作り直して読む
        self.shown = YES;
        [self rebuildStuckWeb:sp];
      } else if (sp && self.web && self.everLoaded) {
        // 道を指定されて開き直すとき（投稿など）
        NSURL *u = [NSURL URLWithString:[gOrigin stringByAppendingString:sp]];
        if (u) [self.web loadRequest:[NSURLRequest requestWithURL:u]];
      } else if (self.web && existed && !self.everLoaded) {
        // ★V245j: 最初の読み込みが終わる前に道を指定された（読み込み前の［投稿］）。以前は道が捨てられて、投稿画面が開かなかった。
        // 道を覚え（Cookie の支度の途中ならその支度の終わりが読む）、読み込みが始まっていたら取って代わる。
        // ★V245k: 最初の読み込みが失敗したあと（読み込み中でない）も、出し直したら startPath を読み直す（以前は何も読まず白い画面のままだった）。道を指定しない開き直しは、
        // 読み込み中なら何もしない（二重に読まない）
        if (sp) self.startPath = sp;
        // ★V245l (部B): 道を指定しない出し直しで、渡す予定が無いなら、最初に開こうとした道（失敗した・ログインで止めた /post）をもう一度読まず、トップ（/）を読む。
        // 以前は、未ログインの［投稿］のログインをやめて枠を閉じたあと［ギャラリー］を押すたびに /post を読み、ログインのシートがまた出た。渡す予定があるとき（失敗した /post の［もう一度］）は今のまま
        else if (![self planLive]) self.startPath = @"/";
        if (self.cookieReady && (sp || !self.web.loading)) {
          NSURL *u = [NSURL URLWithString:[gOrigin stringByAppendingString:self.startPath ?: @"/"]];
          if (u) [self.web loadRequest:[NSURLRequest requestWithURL:u]];
        }
      }
      [self placeRect:m];
      self.web.hidden = NO;
      self.shown = YES;
      if (self.needsReload) { self.needsReload = NO; [self.web reload]; }
      [self emitState];
      reply(@"{\"ok\":true}", nil);
    } else if ([op isEqualToString:@"rect"]) {
      if (![self rectOk:m]) { reply(@"{\"ok\":false,\"error\":\"refused\"}", nil); return; }
      [self placeRect:m];
      reply(@"{\"ok\":true}", nil);
    } else if ([op isEqualToString:@"hide"]) {
      [self closeDialogThen:nil];  // ★V245t: 枠を隠すときは箱も閉じて「キャンセル」
      self.web.hidden = YES;
      self.shown = NO;
      [self emitState];
      reply(@"{\"ok\":true}", nil);
    } else if ([op isEqualToString:@"back"]) {
      [self.web goBack];
      reply(@"{\"ok\":true}", nil);
    } else if ([op isEqualToString:@"forward"]) {
      [self.web goForward];
      reply(@"{\"ok\":true}", nil);
    } else if ([op isEqualToString:@"reload"]) {
      // ★V245s (A-255): 止めたのに読み込み中のまま＝戻らないので作り直す（最初の読み込みの最中の抑えより先に見る）
      if (self.stopAsked && self.web.loading) { [self rebuildStuckWeb:nil]; reply(@"{\"ok\":true}", nil); return; }
      // ★V245m (S1): WebView が無い・Cookie の支度の途中なら読まない（支度の終わりが startPath を 1 回だけ読む。支度の前に読むと ma_app の Cookie が付かず、終わりでもう 1 回読む）
      if (!self.web || !self.cookieReady) { reply(@"{\"ok\":true}", nil); return; }
      if (!self.everLoaded && self.web.loading) { reply(@"{\"ok\":true}", nil); return; }  // ★V245k: 最初の読み込みの最中は読み直さない（［もう一度］は show のすぐあとに reload を送るので、二重に読まない）
      if (self.web.URL) [self.web reload];
      else {
        // ★V245l (部B): まだ何も読めていない WebView の読み直しも、渡す予定が無ければトップ（ログインをやめた /post を読み直さない）
        if (![self planLive]) self.startPath = @"/";
        NSURL *u = [NSURL URLWithString:[gOrigin stringByAppendingString:self.startPath ?: @"/"]];
        if (u) [self.web loadRequest:[NSURLRequest requestWithURL:u]];
      }
      reply(@"{\"ok\":true}", nil);
    } else if ([op isEqualToString:@"stop"]) {
      WKWebView *w = self.web;
      [w stopLoading];
      self.stopAsked = w.loading;
      if (self.stopAsked) {
        // ★V245s (A-255): 少し待ってもまだ読み込み中なら作り直す。ふつうに止まれば stopAsked は下りている
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kMaStopCheckSec * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
          if (self.web == w && self.stopAsked && w.loading) [self rebuildStuckWeb:nil];
        });
      }
      reply(@"{\"ok\":true}", nil);
    } else if ([op isEqualToString:@"share"]) {
      [self share:m];
      reply(@"{\"ok\":true}", nil);
    } else if ([op isEqualToString:@"plan"]) {
      [self setPlan:m reply:reply];
    } else if ([op isEqualToString:@"receiveGo"]) {
      NSString *rq = [m[@"req"] isKindOfClass:[NSString class]] ? m[@"req"] : @"";
      void (^cb)(BOOL) = self.asks[rq];
      if (cb && [m[@"ok"] isKindOfClass:[NSNumber class]]) { [self.asks removeObjectForKey:rq]; cb([m[@"ok"] boolValue]); }
      reply(@"{\"ok\":true}", nil);
    } else if ([op isEqualToString:@"receiveDone"]) {
      NSString *rq = [m[@"req"] isKindOfClass:[NSString class]] ? m[@"req"] : @"";
      void (^cb)(NSDictionary *) = self.dones[rq];
      if (cb) { [self.dones removeObjectForKey:rq]; cb(m); }
      reply(@"{\"ok\":true}", nil);
    } else {
      reply(@"{\"ok\":false}", nil);
    }
  });
}

- (void)share:(NSDictionary *)m {
  NSURL *u = self.web.URL;
  if (!u || !maSameOrigin(u)) return;  // ギャラリーの origin のときだけ
  if ([u.path isEqualToString:@"/app/v1/enter"]) return;  // ★V245d: 入る札つきの URL は共有しない（読み込み中に出る）
  UIViewController *top = nil;
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:[UIWindowScene class]]) continue;
    for (UIWindow *w in ((UIWindowScene *)scene).windows) if (w.isKeyWindow) top = w.rootViewController;
  }
  while (top.presentedViewController) top = top.presentedViewController;
  if (!top) return;
  if (self.dialog) {  // ★V245t: 箱が出ていれば閉じて「キャンセル」で返してから、もう一度（閉じ終わったあとの一番上の画面に出す）
    [self closeDialogThen:^{ [self share:m]; }];
    return;
  }
  UIActivityViewController *vc = [[UIActivityViewController alloc] initWithActivityItems:@[u] applicationActivities:nil];
  double sx = 0, sy = 0, sw = 1, sh = 1;
  if (!(maNum(m[@"x"], &sx) && maNum(m[@"y"], &sy) && maNum(m[@"w"], &sw) && maNum(m[@"h"], &sh))) { sx = 0; sy = 0; sw = 1; sh = 1; }
  CGRect a = CGRectMake(sx, sy, MAX(1, sw), MAX(1, sh));
  // ★V245b (A-218): 吹き出しの元を渡すのは iPad だけ。iPhone は元を渡さず、下から出るシート
  if (UIDevice.currentDevice.userInterfaceIdiom == UIUserInterfaceIdiomPad) {
    vc.popoverPresentationController.sourceView = self.app ?: top.view;
    vc.popoverPresentationController.sourceRect = a;
  }
  [top presentViewController:vc animated:YES completion:nil];
}

// ---- 渡す予定（投稿）----
- (void)clearPlan {
  self.planPath = nil; self.planName = nil; self.planFormat = nil; self.planSha = nil; self.planParent = nil; self.planSize = 0; self.planAt = 0;
}

/// ★V245m (F1): 渡す予定がまだ有効か（あって、30 分＝kMaHandoverKeepSec を過ぎていない）。期限を過ぎた予定は handover が nothing を返すので、道なしの出し直しは /post でなくトップを読む
- (BOOL)planLive {
  return self.planPath != nil && CACurrentMediaTime() - self.planAt <= kMaHandoverKeepSec;
}

- (void)setPlan:(NSDictionary *)m reply:(void (^)(id, NSString *))reply {
  NSString *tag = [m[@"tag"] isKindOfClass:[NSString class]] ? m[@"tag"] : nil;
  NSString *name = [m[@"name"] isKindOfClass:[NSString class]] ? m[@"name"] : @"work";
  NSString *parent = [m[@"parent"] isKindOfClass:[NSString class]] && maIsWorkId(m[@"parent"]) ? m[@"parent"] : nil;
  if (!tag || tag.length != 16) { reply(@"{\"ok\":false}", nil); return; }
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    char *p = ma_rs_gallery_out_path(tag.UTF8String);
    NSString *path = p ? [NSString stringWithUTF8String:p] : nil;
    if (p) ma_rs_io_free(p);
    NSFileHandle *fh = path ? [NSFileHandle fileHandleForReadingAtPath:path] : nil;
    if (!fh) { dispatch_async(dispatch_get_main_queue(), ^{ reply(@"{\"ok\":false}", nil); }); return; }
    CC_SHA256_CTX ctx;
    CC_SHA256_Init(&ctx);
    long long size = 0;
    while (true) {
      @autoreleasepool {
        NSData *d = [fh readDataOfLength:1 << 20];
        if (!d.length) break;
        CC_SHA256_Update(&ctx, d.bytes, (CC_LONG)d.length);
        size += (long long)d.length;
      }
    }
    [fh closeFile];
    unsigned char dg[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256_Final(dg, &ctx);
    NSMutableString *hex = [NSMutableString string];
    for (int i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) [hex appendFormat:@"%02x", dg[i]];
    NSString *ext = path.pathExtension.lowercaseString;
    // ★V245u (要件 §6): `.ppm` は渡さない（ギャラリーの投稿画面は読まない）。知らない形式と同じ扱い＝予定を作らない。受け取り（receive）は今までどおり
    NSString *fmt = [ext isEqualToString:@"memoanima"] || [ext isEqualToString:@"animemo"] ? @"memoanima" : ([ext isEqualToString:@"kwz"] ? @"kwz" : nil);
    dispatch_async(dispatch_get_main_queue(), ^{
      if (!fmt) { reply(@"{\"ok\":false}", nil); return; }
      self.planPath = path; self.planName = name; self.planFormat = fmt; self.planSha = hex; self.planSize = size; self.planParent = parent; self.planAt = CACurrentMediaTime();
      reply(maJson(@{@"ok": @YES, @"size": @(size)}), nil);
    });
  });
}

// ---- 橋（memoanima）----
- (NSString *)bridgeReply:(NSString *)bid ok:(NSDictionary *)extra error:(NSString *)err {
  NSMutableDictionary *d = [NSMutableDictionary dictionary];
  d[@"id"] = bid ?: @"";
  if (err) { d[@"ok"] = @NO; d[@"error"] = err; }
  else { d[@"ok"] = @YES; [d addEntriesFromDictionary:extra ?: @{}]; }
  return maJson(d);
}

- (BOOL)gestureFresh {
  if (self.watch.touching) return YES;
  if (self.watch.lastEnd <= 0) return NO;
  return (CACurrentMediaTime() - self.watch.lastEnd) * 1000.0 <= kMaGestureMs;
}

- (void)bridgeMessage:(WKScriptMessage *)message reply:(void (^)(id, NSString *))reply {
  // ① origin とフレーム: ギャラリーの origin と完全に一致・いちばん外のページだけ（別の origin の iframe・main frame でない物は答えない）
  WKFrameInfo *fi = message.frameInfo;
  WKSecurityOrigin *so = fi.securityOrigin;
  BOOL portOk = (so.port == gPort) || (so.port == 0 && gPort == 443 && [gScheme isEqualToString:@"https"]);
  if (!fi.isMainFrame || ![so.protocol isEqualToString:gScheme] || ![so.host isEqualToString:gHost] || !portOk) {
    maGalLog(@"bridge", @"refused-origin");
    reply([self bridgeReply:@"" ok:nil error:@"invalid"], nil);
    return;
  }
  NSDictionary *m = [message.body isKindOfClass:[NSDictionary class]] ? message.body : nil;
  if (!m && [message.body isKindOfClass:[NSString class]]) {
    NSData *d = [(NSString *)message.body dataUsingEncoding:NSUTF8StringEncoding];
    id j = d ? [NSJSONSerialization JSONObjectWithData:d options:0 error:nil] : nil;
    m = [j isKindOfClass:[NSDictionary class]] ? j : nil;
  }
  NSString *bid = m[@"id"];
  NSString *op = m[@"op"];
  NSDictionary *args = [m[@"args"] isKindOfClass:[NSDictionary class]] ? m[@"args"] : @{};
  if (!m || !maIsBridgeId(bid) || ![op isKindOfClass:[NSString class]]) {
    reply([self bridgeReply:@"" ok:nil error:@"invalid"], nil);
    return;
  }
  dispatch_async(dispatch_get_main_queue(), ^{
    // ② 同時に 1 つ（どの操作も先に見る）
    if (self.busy) { maGalLog(@"bridge", @"busy"); reply([self bridgeReply:bid ok:nil error:@"busy"], nil); return; }
    // ③ 触れてから 5 秒以内（receive と purchase だけ。handover は見ない＝渡すのは利用者がアプリで［投稿］を押した作品だけ・/post のページからだけ・期限つき。約束 bridge.accept）
    // ★V248a: purchase の mode が info のとき（値段を聞くだけ・ギャラリーへ通信しない）は、触れてからの確かめをしない
    BOOL priceOnly = [op isEqualToString:@"purchase"] && [args[@"mode"] isKindOfClass:[NSString class]] && [args[@"mode"] isEqualToString:@"info"];
    if (([op isEqualToString:@"receive"] || [op isEqualToString:@"purchase"]) && !priceOnly && ![self gestureFresh]) { maGalLog(@"bridge", @"no_gesture"); reply([self bridgeReply:bid ok:nil error:@"no_gesture"], nil); return; }
    if ([op isEqualToString:@"purchase"]) {
      [self purchase:args bid:bid reply:reply];
    } else if ([op isEqualToString:@"handover"]) {
      [self handover:args bid:bid reply:reply];
    } else if ([op isEqualToString:@"receive"]) {
      [self receive:args bid:bid reply:reply];
    } else {
      reply([self bridgeReply:bid ok:nil error:@"invalid"], nil);
    }
  });
}

// ---- ★V248a: アプリ内課金（要件 docs/REQ_mobile_iap_v1.md v0.4・約束 iap と bridge.ops.purchase）----
// 取引を終えて（finish）よいのは、verify が 200 を返したときと、conflict・sandbox_not_allowed（★V253a）のときだけ。ほかは終えない（ストアが残し、次にギャラリーを開いたときに送り直す）。

/// 橋の purchase。mode は info／buy／restore（無ければ buy）。答えは 1 回だけ
- (void)purchase:(NSDictionary *)args bid:(NSString *)bid reply:(void (^)(id, NSString *))reply {
  id mv = args[@"mode"];
  NSString *mode = mv == nil ? @"buy" : ([mv isKindOfClass:[NSString class]] ? mv : nil);
  NSString *product = [args[@"product"] isKindOfClass:[NSString class]] ? args[@"product"] : nil;
  BOOL buy = [mode isEqualToString:@"buy"];
  if (!(buy || [mode isEqualToString:@"info"] || [mode isEqualToString:@"restore"]) || (buy && !([product isEqualToString:@"pass_month"] || [product isEqualToString:@"pass_year"]))) {
    maIapLog(@"?", @"invalid");
    reply([self bridgeReply:bid ok:nil error:@"invalid"], nil);
    return;
  }
  self.busy = YES;
  __block BOOL answered = NO;
  void (^finish)(NSString *, NSDictionary *) = ^(NSString *err, NSDictionary *ex) {
    if (answered) return;
    answered = YES;
    self.busy = NO;
    maIapLog(mode, err ?: @"ok");
    reply([self bridgeReply:bid ok:ex error:err], nil);
  };
  if (![MAStore available]) { finish(@"not_available", nil); return; }  // ★V245z (A-269)
  if ([mode isEqualToString:@"info"]) {
    [MAStore products:^(NSArray<NSDictionary *> *list) {
      if (!list.count) { finish(@"not_available", nil); return; }
      finish(nil, @{@"store": @"app_store", @"products": list});
    }];
    return;
  }
  if (!maKeyRead().length) { finish(@"not_logged_in", nil); return; }  // ストアの画面を出さない・ストアにも聞かない
  if (buy) [self buy:product finish:finish];
  else [self restore:finish];
}

/// ギャラリーの受け口（Bearer＝長い印）。答えは主のスレッドで（status は通信できなければ 0）
- (void)iapCall:(NSString *)path body:(NSDictionary *)body token:(NSString *)token done:(void (^)(NSInteger, NSDictionary *))done {
  NSMutableURLRequest *r = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:[gOrigin stringByAppendingString:path]]];
  if (body) {
    r.HTTPMethod = @"POST";
    [r setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
    r.HTTPBody = [NSJSONSerialization dataWithJSONObject:body options:0 error:nil];
  }
  [r setValue:[@"Bearer " stringByAppendingString:token] forHTTPHeaderField:@"Authorization"];
  [[[self plainSession] dataTaskWithRequest:r completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
    NSInteger st = [resp isKindOfClass:[NSHTTPURLResponse class]] ? ((NSHTTPURLResponse *)resp).statusCode : 0;
    id j = (data && !err) ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
    NSDictionary *d = [j isKindOfClass:[NSDictionary class]] ? j : @{};
    dispatch_async(dispatch_get_main_queue(), ^{ done(err ? 0 : st, d); });
  }] resume];
}

/// 1 つの取引を verify へ送る。200（state が何でも）と conflict・sandbox_not_allowed のときだけ終える。
/// done の word は nil＝200／conflict／sandbox_not_allowed／pending／failed／not_logged_in
- (void)verify:(NSString *)txid token:(NSString *)token done:(void (^)(NSString *, NSDictionary *))done {
  [self iapCall:@"/api/app/v1/iap/verify" body:@{@"store": @"app_store", @"transaction_id": txid} token:token done:^(NSInteger st, NSDictionary *d) {
    NSString *code = [d[@"error"] isKindOfClass:[NSString class]] ? d[@"error"] : @"";
    BOOL ok = st == 200 && [d[@"plan"] isKindOfClass:[NSString class]] && ([d[@"plan"] isEqualToString:@"pass"] || [d[@"plan"] isEqualToString:@"free"]);
    BOOL conflict = st == 409 && [code isEqualToString:@"conflict"];
    BOOL sandbox = st == 403 && [code isEqualToString:@"sandbox_not_allowed"];  // ★V253a (A-284): 試しの環境の取引は受け付けない
    if (ok || conflict || sandbox) {
      NSString *word = ok ? nil : (conflict ? @"conflict" : @"sandbox_not_allowed");
      maIapLog(@"verify", word ?: @"ok");
      [MAStore finish:txid done:^{ done(word, d); }];
      return;
    }
    NSString *word = (st == 409 && [code isEqualToString:@"store_pending"]) ? @"pending" : (st == 401 ? @"not_logged_in" : @"failed");
    maIapLog(@"verify", word);
    done(word, d);
  }];
}

/// 終わっていない取引の送り直し（ギャラリーを開いたとき・buy と restore の頭・アプリの外の取引が届いたとき）。ログインしていなければ送らない
- (void)flushUnfinished:(void (^)(void))then {
  if (!self.afterFlush) self.afterFlush = [NSMutableArray array];
  if (then) [self.afterFlush addObject:then];
  if (self.flushing) return;
  self.flushing = YES;
  void (^end)(void) = ^{
    self.flushing = NO;
    NSArray<void (^)(void)> *next = [self.afterFlush copy];
    [self.afterFlush removeAllObjects];
    for (void (^b)(void) in next) b();
  };
  NSString *token = maKeyRead();
  if (!token.length) { end(); return; }
  NSInteger gen0 = self.authGen;  // ★V245x: 長い印と世代は対で控える（取得の間にログインが替わったとき、古い印を新しい世代で送らない）
  [MAStore unfinished:^(NSArray<NSDictionary<NSString *, NSString *> *> *rows) {
    [self flushRows:rows index:0 gen:gen0 token:token done:end];
  }];
}

- (void)flushRows:(NSArray<NSDictionary<NSString *, NSString *> *> *)rows index:(NSUInteger)i gen:(NSInteger)gen token:(NSString *)token done:(void (^)(void))done {
  // ★V250a (A-278): 送る直前に、ログアウトしていないこと（世代）と、長い印が控えた物のままであること（401 で消した・入り直した）を確かめる
  if (i >= rows.count || gen != self.authGen || ![maKeyRead() isEqualToString:token]) { done(); return; }
  NSDictionary<NSString *, NSString *> *row = rows[i];
  // 今のログインの account_token が分かっていて、取引の物と違えば送らない（前のアカウントの取引。終えもしない＝持ち主がログインしたときに送る）
  if (self.accountSeen && self.accountGen == gen && row[@"account"] && ![row[@"account"] isEqualToString:self.accountSeen]) {
    maIapLog(@"verify", @"other-account");
    [self flushRows:rows index:i + 1 gen:gen token:token done:done];
    return;
  }
  [self verify:row[@"id"] token:token done:^(NSString *word, NSDictionary *d) {
    [self flushRows:rows index:i + 1 gen:gen token:token done:done];
  }];
}

/// いちばん上に出ている画面（ストアの画面を出す先）
- (UIViewController *)topController {
  UIViewController *vc = [self keyWindow].rootViewController;
  while (vc.presentedViewController && !vc.presentedViewController.isBeingDismissed) vc = vc.presentedViewController;
  return vc;
}

- (void)buy:(NSString *)product finish:(void (^)(NSString *, NSDictionary *))finish {
  NSInteger gen = self.authGen;
  [self flushUnfinished:^{
    NSString *token = maKeyRead();
    if (gen != self.authGen || !token.length) { finish(@"not_logged_in", nil); return; }
    [self iapCall:@"/api/app/v1/iap/prepare" body:@{@"store": @"app_store", @"product": product} token:token done:^(NSInteger st, NSDictionary *d) {
      if (gen != self.authGen) { finish(@"failed", nil); return; }
      NSString *code = [d[@"error"] isKindOfClass:[NSString class]] ? d[@"error"] : @"";
      NSString *account = [d[@"account_token"] isKindOfClass:[NSString class]] ? d[@"account_token"] : nil;
      if (st != 200 || !account.length || ![[NSUUID alloc] initWithUUIDString:account]) {
        // ここで断ればストアの画面は出ない
        NSString *word = @"failed";
        if (st == 404) word = @"not_available";
        else if (st == 401) word = @"not_logged_in";
        else if (st == 403 && ([code isEqualToString:@"age_required"] || [code isEqualToString:@"minor_not_allowed"])) word = code;
        else if (st == 409 && [code isEqualToString:@"already_subscribed"]) word = code;
        else if ([code isEqualToString:@"busy"] || st == 429) word = @"busy";
        finish(word, nil);
        return;
      }
      self.accountSeen = account.lowercaseString;
      self.accountGen = gen;
      UIViewController *vc = [self topController];
      if (!vc) { finish(@"failed", nil); return; }
      [self closeDialogThen:^{
        UIViewController *from = [self topController];  // ★V245x: 箱を閉じる間に窓が無くなったら、nil を渡さずに断る
        if (!from) { finish(@"failed", nil); return; }
        [MAStore purchase:product token:account from:from done:^(NSString *word, NSString *txid) {
          if (![word isEqualToString:@"ok"] || !txid) { finish([word isEqualToString:@"ok"] ? @"failed" : word, nil); return; }
          NSString *now = maKeyRead();
          // 買っている間にログアウトしていたら送らない・終えない（持ち主がログインしてギャラリーを開いたときに送る）
          if (gen != self.authGen || !now.length) { finish(@"failed", nil); return; }
          [self verify:txid token:now done:^(NSString *err, NSDictionary *r) {
            // 橋の語にする: conflict は failed・sandbox_not_allowed は not_available（約束の橋の errors に無い語は返さない）
            if (err) { finish([err isEqualToString:@"conflict"] ? @"failed" : ([err isEqualToString:@"sandbox_not_allowed"] ? @"not_available" : err), nil); return; }
            if (![r[@"plan"] isEqualToString:@"pass"]) { finish(@"failed", nil); return; }
            finish(nil, @{@"plan": @"pass", @"pass_until": [r[@"pass_until"] isKindOfClass:[NSString class]] ? r[@"pass_until"] : (id)[NSNull null]});
          }];
        }];
      }];
    }];
  }];
}

/// 復元: 持っている取引を verify へ送り、最後に me の答えを返す。1 つも無いときだけ OS の同期（サインインを聞かれることがある）
- (void)restore:(void (^)(NSString *, NSDictionary *))finish {
  NSInteger gen = self.authGen;
  void (^me)(void) = ^{
    NSString *token = maKeyRead();
    if (gen != self.authGen || !token.length) { finish(@"not_logged_in", nil); return; }
    [self iapCall:@"/api/app/v1/me" body:nil token:token done:^(NSInteger st, NSDictionary *d) {
      NSString *plan = [d[@"plan"] isKindOfClass:[NSString class]] ? d[@"plan"] : nil;
      if (st == 401) { finish(@"not_logged_in", nil); return; }
      if (st != 200 || !([plan isEqualToString:@"pass"] || [plan isEqualToString:@"free"])) { finish(@"failed", nil); return; }
      finish(nil, @{@"plan": plan, @"pass_until": [d[@"pass_until"] isKindOfClass:[NSString class]] ? d[@"pass_until"] : (id)[NSNull null]});
    }];
  };
  void (^send)(NSArray<NSDictionary<NSString *, NSString *> *> *) = ^(NSArray<NSDictionary<NSString *, NSString *> *> *rows) {
    NSString *token = maKeyRead();
    if (gen != self.authGen || !token.length) { finish(@"not_logged_in", nil); return; }
    [self flushRows:rows index:0 gen:gen token:token done:me];
  };
  [self flushUnfinished:^{
    [MAStore entitlements:^(NSArray<NSDictionary<NSString *, NSString *> *> *rows) {
      if (rows.count) { send(rows); return; }
      [MAStore sync:^(BOOL ok) {
        if (!ok) { me(); return; }  // 同期をやめた・できなかった: 端末には何も無いので、サーバーの今の状態を返す
        [MAStore entitlements:send];
      }];
    }];
  }];
}

/// ギャラリーを開いたとき: 見張りを始め（初回だけ）、終わっていない取引を送り直す
- (void)iapOnShow {
  [MAStore watch:^{ [self flushUnfinished:nil]; }];
  [self flushUnfinished:nil];
}

- (void)handover:(NSDictionary *)args bid:(NSString *)bid reply:(void (^)(id, NSString *))reply {
  NSURL *cur = self.web.URL;
  if (!cur || !maSameOrigin(cur) || !maIsHandoverPath(cur.path)) { reply([self bridgeReply:bid ok:nil error:@"wrong_page"], nil); return; }
  if (!self.planPath || CACurrentMediaTime() - self.planAt > kMaHandoverKeepSec) {
    [self clearPlan];
    reply([self bridgeReply:bid ok:nil error:@"nothing"], nil);
    return;
  }
  id pv = args[@"part"];
  if (![pv isKindOfClass:[NSNumber class]]) { reply([self bridgeReply:bid ok:nil error:@"invalid"], nil); return; }
  double pd = [pv doubleValue];
  long long parts = MAX(1LL, (self.planSize + kMaPartBytes - 1) / kMaPartBytes);
  if (pd < 0 || pd != floor(pd) || (long long)pd >= parts) { reply([self bridgeReply:bid ok:nil error:@"invalid"], nil); return; }
  long long part = (long long)pd;
  self.busy = YES;
  NSString *path = self.planPath, *name = self.planName, *fmt = self.planFormat, *sha = self.planSha, *parent = self.planParent;
  long long size = self.planSize;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSFileHandle *fh = [NSFileHandle fileHandleForReadingAtPath:path];
    NSData *data = nil;
    if (fh) {
      @try {
        [fh seekToOffset:(unsigned long long)(part * kMaPartBytes) error:nil];
        data = [fh readDataOfLength:(NSUInteger)MIN((long long)kMaPartBytes, size - part * kMaPartBytes)];
      } @catch (NSException *e) { data = nil; }
      [fh closeFile];
    }
    dispatch_async(dispatch_get_main_queue(), ^{
      self.busy = NO;
      if (!data) { reply([self bridgeReply:bid ok:nil error:@"failed"], nil); return; }
      NSMutableDictionary *ex = [@{@"name": name, @"format": fmt, @"size": @(size), @"sha256": sha, @"parts": @(parts), @"part": @(part), @"data": [data base64EncodedStringWithOptions:0]} mutableCopy];
      ex[@"parent"] = parent ?: (id)[NSNull null];
      reply([self bridgeReply:bid ok:ex error:nil], nil);
    });
  });
}

- (void)receive:(NSDictionary *)args bid:(NSString *)bid reply:(void (^)(id, NSString *))reply {
  // ★V245d (H1): ページの JSON の値は型を信用しない（null・数・配列に isEqualToString: を送ると落ちる）。文字列だけを読む
  NSString *wid = [args[@"work_id"] isKindOfClass:[NSString class]] ? args[@"work_id"] : nil;
  NSString *intent = [args[@"intent"] isKindOfClass:[NSString class]] ? args[@"intent"] : nil;
  // ★番号の形を確かめる。ページから URL は受け取らない（アプリが組む）。通信はこのあと
  if (!maIsWorkId(wid) || !intent || !([intent isEqualToString:@"download"] || [intent isEqualToString:@"continue"])) {
    maGalLog(@"receive", @"invalid");
    reply([self bridgeReply:bid ok:nil error:@"invalid"], nil);
    return;
  }
  self.busy = YES;
  NSString *req = [NSUUID.UUID.UUIDString stringByReplacingOccurrencesOfString:@"-" withString:@""];
  __block BOOL answered = NO;
  void (^finish)(NSString *, NSDictionary *) = ^(NSString *err, NSDictionary *ex) {
    if (answered) return;
    answered = YES;
    self.busy = NO;
    [self.asks removeObjectForKey:req];
    [self.dones removeObjectForKey:req];
    if (err) maGalLog(@"receive", err);
    reply([self bridgeReply:bid ok:ex error:err], nil);
    // 画面の JS が取った出し入れの鍵を放させる（通信の失敗・断りは JS まで届かないので、終わりは必ず知らせる）
    [self emit:@{@"type": @"receiveEnd", @"req": req}];
  };
  // 1. 出し入れの鍵を画面の JS に取らせる（取れなければ busy）
  self.asks[req] = ^(BOOL ok) {
    if (!ok) { finish(@"busy", nil); return; }
    [self fetch:wid req:req intent:intent finish:finish];
  };
  [self emit:@{@"type": @"receiveAsk", @"req": req, @"intent": intent}];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kMaAskSec * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    if (self.asks[req]) { [self.asks removeObjectForKey:req]; finish(@"failed", nil); }
  });
}

- (void)fetch:(NSString *)wid req:(NSString *)req intent:(NSString *)intent finish:(void (^)(NSString *, NSDictionary *))finish {
  NSURL *u = [NSURL URLWithString:[NSString stringWithFormat:@"%@/dl/%@", gOrigin, wid]];
  WKHTTPCookieStore *store = self.web.configuration.websiteDataStore.httpCookieStore;
  [store getAllCookies:^(NSArray<NSHTTPCookie *> *all) {
    NSMutableArray *mine = [NSMutableArray array];
    for (NSHTTPCookie *c in all) if ([gHost isEqualToString:c.domain] || [[@"." stringByAppendingString:gHost] hasSuffix:c.domain]) [mine addObject:c];
    NSString *hdr = [NSHTTPCookie requestHeaderFieldsWithCookies:mine][@"Cookie"] ?: @"";
    MAGalDownload *dl = [[MAGalDownload alloc] init];
    NSString *dir = [NSTemporaryDirectory() stringByAppendingPathComponent:[@"memoanima-pick-" stringByAppendingString:NSUUID.UUID.UUIDString]];
    [[NSFileManager defaultManager] createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
    dl.path = [dir stringByAppendingPathComponent:@"work"];
    dl.name = [@"gallery-" stringByAppendingString:[wid substringToIndex:MIN((NSUInteger)8, wid.length)]];
    dl.cookieHeader = hdr;
    NSURLSessionConfiguration *sc = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    sc.HTTPShouldSetCookies = NO;
    sc.HTTPCookieAcceptPolicy = NSHTTPCookieAcceptPolicyNever;
    sc.timeoutIntervalForRequest = 30;
    sc.timeoutIntervalForResource = maDownloadSec();  // ★V250a
    dl.session = [NSURLSession sessionWithConfiguration:sc delegate:dl delegateQueue:nil];
    __weak MAGalDownload *wdl = dl;
    dl.done = ^(NSString *error, NSString *path, NSString *name) {
      if (error) { dispatch_async(dispatch_get_main_queue(), ^{ finish(error, nil); }); return; }
      // 一時の場所へ（門番は Rust・既存の ma_rs_io_take と同じ道）。写したあと tmp の写しは消す
      NSData *jd = [NSJSONSerialization dataWithJSONObject:@[@{@"path": path, @"name": name ?: @"gallery"}] options:0 error:nil];
      char *res = ma_rs_io_take([[NSString alloc] initWithData:jd encoding:NSUTF8StringEncoding].UTF8String);
      NSString *out = res ? [NSString stringWithUTF8String:res] : @"[]";
      if (res) ma_rs_io_free(res);
      [[NSFileManager defaultManager] removeItemAtPath:[path stringByDeletingLastPathComponent] error:nil];
      id arr = [NSJSONSerialization JSONObjectWithData:[out dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
      NSDictionary *item = [arr isKindOfClass:[NSArray class]] && [arr count] ? arr[0] : nil;
      NSString *tag = item[@"tag"];
      if (![tag isKindOfClass:[NSString class]] || !tag.length) {
        dispatch_async(dispatch_get_main_queue(), ^{ finish(@"too_large", nil); });
        return;
      }
      dispatch_async(dispatch_get_main_queue(), ^{
        // 2. 画面の JS へ名札を渡し、取り込みの答えを待つ（60 秒答えなければ failed）
        self.dones[req] = ^(NSDictionary *r) {
          if ([r[@"ok"] boolValue]) finish(nil, @{@"name": r[@"name"] ?: @""});
          else finish([r[@"error"] isKindOfClass:[NSString class]] ? r[@"error"] : @"failed", nil);
        };
        [self emit:@{@"type": @"receive", @"req": req, @"tag": tag, @"name": item[@"name"] ?: @"", @"workId": wid, @"intent": intent}];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kMaReceiveJsSec * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
          if (self.dones[req]) {
            [self.dones removeObjectForKey:req];
            // ★V245d (L2・M2): 答えが来なかった物の名札は画面の JS に捨てさせる（一時の物を残さない）。済んでいれば何も起きない
            [self emit:@{@"type": @"receiveDrop", @"req": req, @"tag": tag}];
            finish(@"failed", nil);
          }
        });
      });
    };
    NSMutableURLRequest *r = [NSMutableURLRequest requestWithURL:u];
    if (hdr.length) [r setValue:hdr forHTTPHeaderField:@"Cookie"];
    [[dl.session dataTaskWithRequest:r] resume];
    (void)wdl;
    self.download = dl;
  }];
}

// ---- ナビゲーション ----
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))handler {
  if (!action.targetFrame.isMainFrame) {
    // iframe の中の移動は止めない（埋め込みの再生など）。橋は iframe からは受けない（bridgeMessage の main frame の確かめ）。
    // ★V245d (M7): ただし開かない行き先（Stripe の一覧・https でない形）は iframe でも止める。about: と blob: の中身は通す
    NSURL *su = action.request.URL;
    if (maRouteFor(su, NULL) == MAGalRouteBlock && ![su.scheme isEqualToString:@"about"] && ![su.scheme isEqualToString:@"blob"]) {
      maGalLog(@"nav", @"block-frame");
      handler(WKNavigationActionPolicyCancel);
      return;
    }
    handler(WKNavigationActionPolicyAllow);
    return;
  }
  NSString *rt = nil;
  MAGalRoute route = maRouteFor(action.request.URL, &rt);
  if (route == MAGalRouteAllow) {
    handler(WKNavigationActionPolicyAllow);
  } else if (route == MAGalRouteLogout) {
    [self beginLogout];
    handler(WKNavigationActionPolicyAllow);
  } else if (route == MAGalRouteLogin) {
    maGalLog(@"nav", @"login");
    self.loginQueued = YES; // ★V245h: handler(Cancel) より前に立てる（Cancel のあと URL が戻る知らせが先に届いても予定を消さない）
    handler(WKNavigationActionPolicyCancel);
    [self startLogin:rt ?: @"/"];
  } else if (route == MAGalRouteExternal) {
    maGalLog(@"nav", @"external");
    handler(WKNavigationActionPolicyCancel);
    NSURL *u = action.request.URL;
    if (u) [UIApplication.sharedApplication openURL:u options:@{} completionHandler:nil];
  } else {
    maGalLog(@"nav", @"block");
    handler(WKNavigationActionPolicyCancel);
  }
}

/// 道が /post を離れたら渡す予定を消す。投稿画面から作品のページへ移ったら（投稿が済んだ）画面の JS へ知らせる。呼ぶのは URL の見張り（observeValueForKeyPath）だけ
- (void)pathChanged:(NSString *)path {
  // ★V245d (M1): ログインの途中（OS のブラウザ・入る札の交換）は予定を消さない。止めた /login の転送で URL が前のページへ戻って見えても、予定は残す
  // ★V245h (A-240): 後回しで待っている間（loginQueued）も同じ。止めた /login の転送のあと URL が前のページへ戻る知らせで、渡す予定が消えて postDone が早く出ていた
  if (self.loggingIn || self.loginQueued) return;
  BOOL wasPost = self.lastPath && maIsPostPath(self.lastPath) && self.postShown;
  if (!maIsPostPath(path)) {
    // ★V245i: postDone はアプリが渡した予定がまだあるときだけ（予定の無い /post で別の物を投稿しても、前の続きの控えを消さない）。
    // 続きの元の作品のページへ戻った（［戻る］や頭の「親の作品」）ときは、投稿が済んだことにしない
    BOOL hadPlan = self.planPath != nil;
    NSString *par = self.planParent;
    BOOL toParent = par.length && ([path isEqualToString:[@"/w/" stringByAppendingString:par]] || [path isEqualToString:[NSString stringWithFormat:@"/w/%@/", par]]);
    if (self.planPath) [self clearPlan];
    self.postShown = NO;
    if (wasPost && hadPlan && !toParent && maIsWorkPagePath(path)) [self emit:@{@"type": @"postDone"}];
  }
}

- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
  // 新しい窓（target=_blank・window.open）も同じ決まり。ギャラリーの origin なら同じ WebView で開く
  NSString *rt = nil;
  NSURL *u = action.request.URL;
  MAGalRoute route = maRouteFor(u, &rt);
  if (route == MAGalRouteAllow || route == MAGalRouteLogout) {
    if (route == MAGalRouteLogout) [self beginLogout];
    if (u) [webView loadRequest:[NSURLRequest requestWithURL:u]];
  } else if (route == MAGalRouteLogin) {
    self.loginQueued = YES; // ★V245h
    [self startLogin:rt ?: @"/"];
  } else if (route == MAGalRouteExternal && u) {
    [UIApplication.sharedApplication openURL:u options:@{} completionHandler:nil];
  }
  return nil;
}

// ---- ★V245t (A-262): 確かめの箱（要件 §8-6）----
// 受け手（WKUIDelegate の 3 つ）が無いと、WKWebView は confirm に「キャンセル」と答える＝削除・ブロック・退会が押せなかった。
// 出すのは今の WebView の、いちばん外のページで、そのページがギャラリーの origin で、ギャラリーが出ているときだけ。それ以外は箱を出さずに「キャンセル」で返す。
// 同時に 1 つ。ほかの画面（共有・ログインなど）が出ている・出る途中・閉じる途中なら重ねない。橋の「触れてから 5 秒」には数えない（箱のボタンは OS の部品）

/// 出ている箱を閉じて「キャンセル」で返す。then は閉じ終わったあと（箱が無ければすぐ）
- (void)closeDialogThen:(void (^)(void))then {
  MAGalDialogReply *r = self.dialogReply;
  UIAlertController *a = self.dialog;
  self.dialog = nil;
  self.dialogReply = nil;
  [r answer:NO text:nil];
  if (a.isBeingPresented) {
    void (^old)(void) = self.dialogThen;
    self.dialogThen = (old || then) ? ^{ if (old) old(); if (then) then(); } : nil;  // 重なった頼みは両方呼ぶ
    return;
  }  // ★V245x: 出る途中なら、出し終わりの手（showDialog の completion）が閉じて then を呼ぶ
  if (a.presentingViewController && !a.isBeingDismissed) [a dismissViewControllerAnimated:NO completion:then];
  else if (then) then();
}

- (BOOL)dialogAllowedFor:(WKWebView *)webView frame:(WKFrameInfo *)fi {
  if (webView != self.web || !self.shown || self.web.hidden) return NO;
  if (self.busy) return NO;  // ★V245x: 購入・復元の最中（ストアの画面が出る）は重ねない＝「キャンセル」で返す
  if (!fi.isMainFrame) return NO;
  WKSecurityOrigin *so = fi.securityOrigin;
  BOOL portOk = (so.port == gPort) || (so.port == 0 && gPort == 443 && [gScheme isEqualToString:@"https"]);
  if (![so.protocol isEqualToString:gScheme] || ![so.host isEqualToString:gHost] || !portOk) return NO;
  return webView.URL && maSameOrigin(webView.URL);
}

/// 箱を出せれば YES。出せないときは何もしない（呼んだ側が「キャンセル」で返す）
- (BOOL)showDialog:(NSString *)kind message:(NSString *)message defaultText:(NSString *)def frame:(WKFrameInfo *)fi web:(WKWebView *)webView send:(void (^)(BOOL, NSString *))send {
  if (![self dialogAllowedFor:webView frame:fi]) return NO;
  if (self.dialogReply.send && self.dialog.presentingViewController) return NO;  // 同時に 1 つ
  if (self.auth) return NO;                                                     // ログインのシートを出している
  UIViewController *top = self.app.window.rootViewController;
  if (!top || top.presentedViewController || top.isBeingPresented || top.isBeingDismissed) return NO;  // 重ねて出そうとして落ちない
  [self closeDialogThen:nil];  // 返事の済んでいない古い箱が残っていれば片づける
  MAGalDialogReply *reply = [[MAGalDialogReply alloc] init];
  reply.kind = kind;
  reply.send = send;
  UIAlertController *a = [UIAlertController alertControllerWithTitle:nil message:maDialogText(message) preferredStyle:UIAlertControllerStyleAlert];
  __weak UIAlertController *wa = a;
  if ([kind isEqualToString:@"prompt"]) {
    NSString *init = def ? maDialogText(def) : @"";
    [a addTextFieldWithConfigurationHandler:^(UITextField *f) { f.text = init; }];
  }
  if (![kind isEqualToString:@"alert"]) {
    [a addAction:[UIAlertAction actionWithTitle:maDialogWord(@"MAGalleryDialogCancel", @"Cancel") style:UIAlertActionStyleCancel handler:^(UIAlertAction *x) { [reply answer:NO text:nil]; }]];
  }
  [a addAction:[UIAlertAction actionWithTitle:maDialogWord(@"MAGalleryDialogOK", @"OK") style:UIAlertActionStyleDefault handler:^(UIAlertAction *x) { [reply answer:YES text:wa.textFields.firstObject.text ?: @""]; }]];
  self.dialog = a;
  self.dialogReply = reply;
  [top presentViewController:a animated:YES completion:^{
    // 出る途中で閉じた（枠を隠したなど）ときは閉じるのが効かないことがある＝返事の済んだ箱は出し終わりで閉じる
    void (^pending)(void) = self.dialogThen;  // ★V245x: 出る途中で閉じる頼みがあれば、ここで閉じて then を呼ぶ（呼ばれないまま busy が残らないように）
    self.dialogThen = nil;
    if (!reply.send && wa.presentingViewController) [wa dismissViewControllerAnimated:NO completion:pending];
    else if (pending) pending();
  }];
  return YES;
}

- (void)webView:(WKWebView *)webView runJavaScriptAlertPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))completionHandler {
  if (![self showDialog:@"alert" message:message defaultText:nil frame:frame web:webView send:^(BOOL ok, NSString *t) { completionHandler(); }]) {
    maGalLog(@"dialog", @"alert refused");
    completionHandler();
  }
}

- (void)webView:(WKWebView *)webView runJavaScriptConfirmPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))completionHandler {
  if (![self showDialog:@"confirm" message:message defaultText:nil frame:frame web:webView send:^(BOOL ok, NSString *t) { completionHandler(ok); }]) {
    maGalLog(@"dialog", @"confirm refused");
    completionHandler(NO);
  }
}

- (void)webView:(WKWebView *)webView runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt defaultText:(NSString *)defaultText initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSString *))completionHandler {
  if (![self showDialog:@"prompt" message:prompt defaultText:defaultText frame:frame web:webView send:^(BOOL ok, NSString *t) { completionHandler(ok ? t : nil); }]) {
    maGalLog(@"dialog", @"prompt refused");
    completionHandler(nil);
  }
}

/// ★V245d (M4): ログアウトの手元の後始末（Cookie を消す）は、ナビゲーションが終わっても・失敗しても・止められても必ずする。8 秒で何も来なくても
- (void)beginLogout {
  self.accountSeen = nil;  // ★V248a
  [self closeDialogThen:nil];  // ★V245t: ログアウトと箱を重ねない
  self.pendingLogout = YES;
  self.authGen += 1;                 // 進行中のログイン（交換・入る札）の答えを捨てさせる
  [self.afterClear removeAllObjects]; // ★V245i (B1): 消し終わるまで待たせていた前のログインも取り消す（ログアウトのあとで OS のログインのシートが出ない）
  [self.auth cancel];
  self.auth = nil;
  self.loggingIn = NO;
  self.loginQueued = NO;
  [self logoutRemote];
  NSInteger g = self.authGen;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(8 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    if (self.pendingLogout && g == self.authGen) { self.pendingLogout = NO; [self clearCookies]; }
  });
}

- (void)finishLogoutIfPending {
  if (self.pendingLogout) { self.pendingLogout = NO; [self clearCookies]; }
}

- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
  [self finishLogoutIfPending];
  [self emitState];
}

/// ★V245i (F2): /post の新しい書類が始まったら、前の /post の表示済みを持ち越さない（読み込みが途中で失敗しても、ログインのあと戻った先で早く postDone が出ない）。
/// /post 以外へ変わるときは触らない（投稿が済んで作品のページへ移る知らせの順が分からないので、postDone に要る表示済みを先に消さない）
- (void)webView:(WKWebView *)webView didCommitNavigation:(WKNavigation *)navigation {
  NSURL *cu = webView.URL;
  if (cu && maSameOrigin(cu) && maIsPostPath(cu.path)) self.postShown = NO;
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
  self.everLoaded = YES;
  { NSURL *cu = webView.URL; if (cu && maSameOrigin(cu) && maIsPostPath(cu.path)) self.postShown = YES; } // ★V245h: /post が本当に表示された
  [self finishLogoutIfPending];
  [self emit:@{@"type": @"loaded"}];
  [self emitState];
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
  // ★V245d (M4): ログアウトの後始末は、止められた（取り消し）ときは beginLogout の保険の時計に任せる。取り消しは「前の読み込みが /auth/logout に取って代わられた」ことでも起きるので、
  // ここで消すとログアウトの要求がサーバーに着く前に Cookie が無くなる。ほかの失敗では先に消す
  BOOL cancelled = [error.domain isEqualToString:NSURLErrorDomain] && error.code == NSURLErrorCancelled;
  if (!cancelled) [self finishLogoutIfPending];
  if (cancelled) return;
  if ([error.domain isEqualToString:@"WebKitErrorDomain"] && error.code == 102) return;  // 方針で止めた
  maGalLog(@"load", self.everLoaded ? @"failed-later" : @"failed-first");
  if (!self.everLoaded) [self emit:@{@"type": @"loadFailed"}];
  [self emitState];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
  maGalLog(@"process", @"terminated");
  [self closeDialogThen:nil];  // ★V245t: 聞いたページはもう無い
  self.needsReload = YES;
  if (self.shown) { self.needsReload = NO; [webView reload]; }
}

// ---- ログイン ----
- (UIWindow *)keyWindow {
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:[UIWindowScene class]]) continue;
    for (UIWindow *w in ((UIWindowScene *)scene).windows) if (w.isKeyWindow) return w;
  }
  return nil;
}
- (ASPresentationAnchor)presentationAnchorForWebAuthenticationSession:(ASWebAuthenticationSession *)session {
  return [self keyWindow];
}

/// ★V245d: 長い印・引き換えの印を送る通信は、転送を追わない（別の行き先へ本文を送らない）
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))completionHandler {
  completionHandler(nil);
}

- (NSURLSession *)plainSession {
  // ★V245d: 1 本だけ作って使い回す（呼ぶたびに作って捨てない）
  static NSURLSession *shared;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    NSURLSessionConfiguration *c = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    c.HTTPShouldSetCookies = NO;
    c.HTTPCookieAcceptPolicy = NSHTTPCookieAcceptPolicyNever;
    c.timeoutIntervalForRequest = 20;
    shared = [NSURLSession sessionWithConfiguration:c delegate:self delegateQueue:nil];
  });
  return shared;
}

/// ★V245i (F3): ログインが成功せずに終わった（失敗・中止・拒否）。ログインの間は渡す予定を守っていた（離脱の知らせを見送った）ので、終わりに今のページを見て清算する。
/// 今が /post でなければ予定を消す。postDone は出さない（投稿は済んでいない）
- (void)finishLoginWithoutPosting {
  self.loggingIn = NO;
  self.loginQueued = NO;
  NSURL *cu = self.web.URL;
  if (!cu || !maSameOrigin(cu) || !maIsPostPath(cu.path)) {
    if (self.planPath) [self clearPlan];
    self.postShown = NO;
  }
}

- (void)loginFailed:(NSString *)word {
  maGalLog(@"login", word);
  [self finishLoginWithoutPosting];
  [self emit:@{@"type": @"login", @"result": word}];
}

- (void)startLogin:(NSString *)returnTo {
  if (self.loggingIn) { self.loginQueued = NO; return; }
  // ★V245d (F3): ログアウトの後始末（Cookie を消す）が残っている・消している最中なら、終わるまで待ってからログインを始める（新しい ma_session を消さない）
  if (self.pendingLogout || self.clearing) {
    if (self.pendingLogout) { self.pendingLogout = NO; [self clearCookies]; }
    if (!self.afterClear) self.afterClear = [NSMutableArray array];
    NSInteger queuedGen = self.authGen;  // ★V245i (B1): 待っている間にログアウトがあれば（世代が進めば）始めない
    [self.afterClear addObject:^{
      if (queuedGen != self.authGen) return;
      [self startLogin:returnTo];
    }];
    return;
  }
  self.loggingIn = YES;
  self.loginQueued = NO;
  NSInteger gen = self.authGen;
  NSString *token = maKeyRead();
  if (token.length) { [self webSession:token to:returnTo retry:YES gen:gen]; return; }
  [self authorize:returnTo gen:gen];
}

/// ② 長い印があるとき: OS のブラウザを出さずに入る札だけ作る。401 なら印を消して OS のブラウザへ
- (void)webSession:(NSString *)token to:(NSString *)to retry:(BOOL)retry gen:(NSInteger)gen {
  NSURL *u = [NSURL URLWithString:[gOrigin stringByAppendingString:@"/api/app/v1/web-session"]];
  NSMutableURLRequest *r = [NSMutableURLRequest requestWithURL:u];
  r.HTTPMethod = @"POST";
  [r setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
  [r setValue:[@"Bearer " stringByAppendingString:token] forHTTPHeaderField:@"Authorization"];
  r.HTTPBody = [NSJSONSerialization dataWithJSONObject:@{@"to": to ?: @"/"} options:0 error:nil];
  [[[self plainSession] dataTaskWithRequest:r completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
    NSInteger st = [resp isKindOfClass:[NSHTTPURLResponse class]] ? ((NSHTTPURLResponse *)resp).statusCode : 0;
    dispatch_async(dispatch_get_main_queue(), ^{
      if (gen != self.authGen) return;  // ログアウトのあとに返った答えは使わない
      if (err && st == 0) { [self loginFailed:@"offline"]; return; }
      if (st == 401) {
        maKeyDelete();
        self.accountSeen = nil;  // ★V245x: 長い印が失効して入り直すと別のアカウントになりうる＝前の人の account_token を残さない
        if (retry) { [self authorize:to gen:gen]; return; }
        [self loginFailed:@"failed"];
        return;
      }
      id j = (st == 200 && data) ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
      NSString *url = [j isKindOfClass:[NSDictionary class]] ? j[@"url"] : nil;
      NSURL *eu = [url isKindOfClass:[NSString class]] ? [NSURL URLWithString:url] : nil;
      // 入る札の URL はギャラリーの origin の /app/v1/enter だけ（ほかへは開かない）。記録・画面の JS には出さない
      if (!eu || !maSameOrigin(eu) || ![eu.path isEqualToString:@"/app/v1/enter"]) { [self loginFailed:@"failed"]; return; }
      self.stopAsked = NO;  // ★V245s: 入る札は 1 回きり。作り直しの見張りで読み直さない
      self.loggingIn = NO;
      [self.web loadRequest:[NSURLRequest requestWithURL:eu]];
      maGalLog(@"login", @"web-session");
      [self emit:@{@"type": @"login", @"result": @"ok"}];
    });
  }] resume];
}

/// ③ PKCE と state を作り、ASWebAuthenticationSession（OS のブラウザの Cookie を使う形）で authorize を開く
- (void)authorize:(NSString *)returnTo gen:(NSInteger)gen {
  NSString *verifier = maRandomB64Url(48);   // 64 文字（43〜128）
  NSString *state = maRandomB64Url(32);
  if (!verifier || !state) { [self loginFailed:@"failed"]; return; }
  unsigned char dg[CC_SHA256_DIGEST_LENGTH];
  NSData *vd = [verifier dataUsingEncoding:NSUTF8StringEncoding];
  CC_SHA256(vd.bytes, (CC_LONG)vd.length, dg);
  NSString *challenge = maB64Url([NSData dataWithBytes:dg length:sizeof(dg)]);
  NSURLComponents *c = [NSURLComponents componentsWithString:[gOrigin stringByAppendingString:@"/app/v1/authorize"]];
  c.queryItems = @[[NSURLQueryItem queryItemWithName:@"client" value:@"ios"], [NSURLQueryItem queryItemWithName:@"redirect_uri" value:kMaRedirectUri], [NSURLQueryItem queryItemWithName:@"state" value:state], [NSURLQueryItem queryItemWithName:@"code_challenge" value:challenge], [NSURLQueryItem queryItemWithName:@"code_challenge_method" value:@"S256"]];
  NSURL *authUrl = c.URL;
  if (!authUrl) { [self loginFailed:@"failed"]; return; }
  // 時計の前（authorize が 404）はブラウザを出さずに「いまはアプリからログインできません」
  NSMutableURLRequest *pre = [NSMutableURLRequest requestWithURL:authUrl];
  pre.HTTPMethod = @"GET";
  NSURLSession *ps = [self plainSession];
  [[ps dataTaskWithRequest:pre completionHandler:^(NSData *d, NSURLResponse *resp, NSError *err) {
    NSInteger st = [resp isKindOfClass:[NSHTTPURLResponse class]] ? ((NSHTTPURLResponse *)resp).statusCode : 0;
    dispatch_async(dispatch_get_main_queue(), ^{
      if (gen != self.authGen) return;
      if (err && st == 0) { [self loginFailed:@"offline"]; return; }
      if (st == 404) { [self loginFailed:@"unavailable"]; return; }
      ASWebAuthenticationSession *s = [[ASWebAuthenticationSession alloc] initWithURL:authUrl callbackURLScheme:kMaCallbackScheme completionHandler:^(NSURL *cb, NSError *e) {
        dispatch_async(dispatch_get_main_queue(), ^{
          if (gen != self.authGen) return;
          self.auth = nil;
          if (!cb) { [self finishLoginWithoutPosting]; maGalLog(@"login", @"cancelled"); [self emit:@{@"type": @"login", @"result": @"cancelled"}]; return; }
          NSURLComponents *rc = [NSURLComponents componentsWithURL:cb resolvingAgainstBaseURL:NO];
          // ★V245d (M5): 戻り先は redirect_uri（com.arcana.memoanima:/auth）と完全に同じ形だけ。ほかの道・host・port・fragment は捨てる
          if (![rc.scheme.lowercaseString isEqualToString:kMaCallbackScheme] || rc.host.length || rc.port || rc.fragment.length || ![rc.path isEqualToString:@"/auth"]) { [self loginFailed:@"failed"]; return; }
          NSString *code = nil, *st2 = nil, *er = nil;
          int nCode = 0, nState = 0;
          for (NSURLQueryItem *q in rc.queryItems) {
            if ([q.name isEqualToString:@"code"]) { code = q.value; nCode++; }
            else if ([q.name isEqualToString:@"state"]) { st2 = q.value; nState++; }
            else if ([q.name isEqualToString:@"error"]) er = q.value;
          }
          if (nCode > 1 || nState > 1) { [self loginFailed:@"failed"]; return; }  // 同じ名前が 2 つあるものは捨てる
          if (![st2 isEqualToString:state]) { [self loginFailed:@"failed"]; return; }  // 違う state は捨てる
          if ([er isEqualToString:@"access_denied"]) { [self finishLoginWithoutPosting]; maGalLog(@"login", @"denied"); [self emit:@{@"type": @"login", @"result": @"cancelled"}]; return; }
          if (!code.length) { [self loginFailed:@"failed"]; return; }
          [self exchange:code verifier:verifier to:returnTo gen:gen];
        });
      }];
      s.presentationContextProvider = self;
      s.prefersEphemeralWebBrowserSession = NO;
      self.auth = s;
      [self closeDialogThen:nil];  // ★V245t: ログインのシートを出すときは箱を閉じて「キャンセル」（この下の start は閉じるのを待たない＝別の窓に出る）
      if (![s start]) { self.auth = nil; [self loginFailed:@"failed"]; }
    });
  }] resume];
}

- (void)exchange:(NSString *)code verifier:(NSString *)verifier to:(NSString *)to gen:(NSInteger)gen {
  NSURL *u = [NSURL URLWithString:[gOrigin stringByAppendingString:@"/api/app/v1/token"]];
  NSMutableURLRequest *r = [NSMutableURLRequest requestWithURL:u];
  r.HTTPMethod = @"POST";
  [r setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
  r.HTTPBody = [NSJSONSerialization dataWithJSONObject:@{@"code": code, @"code_verifier": verifier, @"redirect_uri": kMaRedirectUri} options:0 error:nil];
  [[[self plainSession] dataTaskWithRequest:r completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
    NSInteger st = [resp isKindOfClass:[NSHTTPURLResponse class]] ? ((NSHTTPURLResponse *)resp).statusCode : 0;
    dispatch_async(dispatch_get_main_queue(), ^{
      if (gen != self.authGen) return;  // ログアウトのあとに返った答えで印を書き戻さない
      if (err && st == 0) { [self loginFailed:@"offline"]; return; }
      id j = (st == 200 && data) ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
      NSString *tok = [j isKindOfClass:[NSDictionary class]] ? j[@"token"] : nil;
      if (![tok isKindOfClass:[NSString class]] || !tok.length || !maKeyWrite(tok)) { [self loginFailed:@"failed"]; return; }
      self.accountSeen = nil;  // ★V245x: 新しいログイン（別のアカウントかもしれない）では、前の account_token を持ち越さない
      [self webSession:tok to:to retry:NO gen:gen];
    });
  }] resume];
}

// ---- ログアウト ----
- (void)logoutRemote {
  NSString *token = maKeyRead();
  maKeyDelete();  // キーチェーンから消す（失効の頼みが失敗しても残さない）
  if (!token.length) return;
  NSURL *u = [NSURL URLWithString:[gOrigin stringByAppendingString:@"/api/app/v1/logout"]];
  NSMutableURLRequest *r = [NSMutableURLRequest requestWithURL:u];
  r.HTTPMethod = @"POST";
  [r setValue:[@"Bearer " stringByAppendingString:token] forHTTPHeaderField:@"Authorization"];
  [[[self plainSession] dataTaskWithRequest:r completionHandler:^(NSData *d, NSURLResponse *resp, NSError *err) {}] resume];
  maGalLog(@"logout", @"sent");
}

/// ギャラリーの置き場の Cookie を全部消し、ma_app を入れ直す
- (void)clearCookies {
  // ★V245i (F1・C1): 消している最中にもう 1 本は始めない（先に終わった方が待たせたログインを始めたあとで、残りが新しい ma_session を消す）。頼みは覚えておき、今の消去が終わったらもう 1 回列挙し直す
  if (self.clearing) { self.clearAgain = YES; return; }
  self.clearing = YES;
  WKWebsiteDataStore *ds = [self galStore];
  [ds.httpCookieStore getAllCookies:^(NSArray<NSHTTPCookie *> *all) {
    dispatch_group_t g = dispatch_group_create();
    for (NSHTTPCookie *c in all) {
      dispatch_group_enter(g);
      [ds.httpCookieStore deleteCookie:c completionHandler:^{ dispatch_group_leave(g); }];
    }
    dispatch_group_notify(g, dispatch_get_main_queue(), ^{
      [self setCookieThen:^{
        if (self.clearAgain) {  // ★V245i (C1): 待たせたログインはまだ動かさない・loggedOut も出さない（最後の 1 回の終わりで 1 回だけ）
          self.clearAgain = NO;
          self.clearing = NO;
          [self clearCookies];
          return;
        }
        maGalLog(@"logout", @"cookies-cleared");
        self.clearing = NO;
        [self emit:@{@"type": @"loggedOut"}];
        NSArray<void (^)(void)> *next = [self.afterClear copy];
        [self.afterClear removeAllObjects];
        for (void (^b)(void) in next) b();
      }];
    });
  }];
}

@end
