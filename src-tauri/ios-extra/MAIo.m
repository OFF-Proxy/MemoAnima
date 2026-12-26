// V231 (M-4・REQ_mobile_m4_io.md §6): 出し入れの iOS のネイティブ。共有（UIActivityViewController）・選ぶ（文書の選択＝写して受け取る形／
// 写真の選択＝権限の要らない形）・「このアプリで開く」で来たファイルを許可の範囲で写す・音を AAC-LC に符号化する（AVAudioConverter）。
//
// ★Cargo の依存を足さない形（MAPencilTap.m と同じ）: scripts/mobile_build.ts が gen/apple の Sources へ写し、Xcode のプロジェクトに入れる。
// ★Rust の命令（src-tauri/src/pclib/mobile/ios_io.rs）が、ここの C の口を呼ぶ。画面の結果は JS の window.__mbIoDone(req, 結果) へ返す。
//  選んだファイルは、ここで一時の場所の外（アプリの tmp）に写ったものを Rust の口（ma_rs_io_take）へ渡し、Rust が門番を通して
//  一時の場所（memoanima-io/in/<名札>/）へ写す。JS へ返るのは名札・名前・大きさだけ（パスを返さない＝IO25）。
// ★元のファイル（ファイル App・他のアプリの物）には書かない（不変条件 2）。セキュリティスコープの中で写すだけ。
// ★通信しない（どこにも送らない・受け取らない＝IO17）。作品の名前・パス・中身を記録に書かない（W-10）。
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <PhotosUI/PhotosUI.h>
#import <AVFoundation/AVFoundation.h>
#import <objc/runtime.h>
#include <fcntl.h>
#include <unistd.h>


// ---- Rust の口（ios_io.rs） ----
/// 写した物（JSON の配列 [{"path":…,"name":…}]）を一時の場所の名札へ。戻りは InItem[] の JSON（ma_rs_io_free で放す）
char *ma_rs_io_take(const char *json);
/// 「このアプリで開く」で閉じているときに来た物（写した物の一覧の JSON）を、受け取りの印つきで一時の場所へ。数・-1＝まだ置き場が決まっていない
int ma_rs_io_receive(const char *json);
void ma_rs_io_free(char *s);
/// ★V236 (A-178): 前に出たとき、Documents/Inbox に残った OS の写しの見回りを 1 回走らせる（写すのは Rust の別のスレッド）。
///  1＝走らせた・0＝もう走っている・-1＝置き場がまだ
int ma_rs_io_sweep_inbox(void);
/// ★V245w: メモリの警告を記録に残す
void ma_rs_io_memory_warning(void);

// ★V236 (A-179): 待ちの上限（数はここだけ）
/// ④ 結果を JS へ返すとき、WKWebView が見つからなければこの間隔で試し直す
static const double kMaIoDoneRetrySec = 0.5;
/// ④ 試し直す回数（0.5 秒 × 20 ＝ 10 秒）。越えたら数だけ記録して捨てる
static const int kMaIoDoneRetryMax = 20;
/// ⑥ 写真 1 枚を受け取るまでの上限（iCloud の写真が取れないまま待ち続けない）。この間に読み込みが少しも進まなければ、その 1 枚を飛ばして
///  数を知らせる。進んでいれば、もう 1 回ぶん待つ（何枚も選ぶと OS が順に取りに行くので、後ろの写真を進んでいる途中で飛ばさない）
static const double kMaIoPhotoWaitSec = 60.0;
/// ★V236 (A-178): 見回りの口が「置き場がまだ」を返したときの試し直し（起動の直後だけ・1 秒おきに 5 回まで）
static const double kMaIoSweepRetrySec = 1.0;
static const int kMaIoSweepRetryMax = 5;

static WKWebView *maIoFindWeb(UIView *view) {
  if ([view isKindOfClass:[WKWebView class]]) return (WKWebView *)view;
  for (UIView *sub in view.subviews) {
    WKWebView *hit = maIoFindWeb(sub);
    if (hit) return hit;
  }
  return nil;
}

static UIWindow *maIoWindow(void) {
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:[UIWindowScene class]]) continue;
    for (UIWindow *w in ((UIWindowScene *)scene).windows) {
      if (w.isKeyWindow) return w;
    }
    UIWindow *first = ((UIWindowScene *)scene).windows.firstObject;
    if (first) return first;
  }
  return nil;
}

/// ★V237（ビルド 7 の前のレビューの直す）: 結果を返す WKWebView を探す。まず今の窓（maIoWindow）、無ければ全部の場面の全部の窓。
///  今の窓だけだと、鍵の窓が別の窓（一時的に出た窓など）のとき見つからず、10 秒で結果を捨てて JS が待ち続けた（選ぶ画面の待ちには上限が無い）
static WKWebView *maIoAnyWeb(void) {
  WKWebView *web = maIoFindWeb(maIoWindow());
  if (web) return web;
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:[UIWindowScene class]]) continue;
    for (UIWindow *w in ((UIWindowScene *)scene).windows) {
      web = maIoFindWeb(w);
      if (web) return web;
    }
  }
  return nil;
}

static UIViewController *maIoTop(void) {
  UIViewController *vc = maIoWindow().rootViewController;
  while (vc.presentedViewController) vc = vc.presentedViewController;
  return vc;
}

/// 結果を JS へ（json は JS の式としてそのまま書ける JSON）。req は Rust が英数字と「-」だけに確かめている
///  ★V236 (A-179 の④): WKWebView が見つからなければ、黙って捨てずに 0.5 秒ごとに試し直す（上限 10 秒）。越えたら数だけ記録して捨てる
static int maIoDoneDropped = 0;
static void maIoDoneTry(NSString *req, NSString *json, int left) {
  dispatch_async(dispatch_get_main_queue(), ^{
    WKWebView *web = maIoAnyWeb();
    if (web) {
      NSString *js = [NSString stringWithFormat:@"window.__mbIoDone && window.__mbIoDone('%@', %@);", req, json];
      [web evaluateJavaScript:js completionHandler:nil];
      return;
    }
    if (left <= 0) {
      maIoDoneDropped++;
      NSLog(@"[V236] io done dropped=%d", maIoDoneDropped);  // 数だけ（req・中身は書かない）
      return;
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kMaIoDoneRetrySec * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
      maIoDoneTry(req, json, left - 1);
    });
  });
}
static void maIoDone(NSString *req, NSString *json) {
  maIoDoneTry(req, json, kMaIoDoneRetryMax);
}

/// 写した物を Rust へ渡して JS へ返す（裏の列で＝大きいファイルを写す間に画面を止めない）。tmp の写しは渡したあと消す
static void maIoHand(NSString *req, NSArray<NSDictionary *> *files) {
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSData *d = [NSJSONSerialization dataWithJSONObject:files options:0 error:nil];
    NSString *s = d ? [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding] : @"[]";
    char *res = ma_rs_io_take(s.UTF8String);
    NSString *out = res ? [NSString stringWithUTF8String:res] : @"[]";
    if (res) ma_rs_io_free(res);
    for (NSDictionary *f in files) [[NSFileManager defaultManager] removeItemAtPath:f[@"path"] error:nil];
    maIoDone(req, out ?: @"[]");
  });
}

/// 書き出しに使う一時のフォルダ（アプリの tmp の下・毎回新しく）
static NSString *maIoTmpDir(void) {
  NSString *d = [NSTemporaryDirectory() stringByAppendingPathComponent:[@"memoanima-pick-" stringByAppendingString:NSUUID.UUID.UUIDString]];
  [[NSFileManager defaultManager] createDirectoryAtPath:d withIntermediateDirectories:YES attributes:nil error:nil];
  return d;
}

// =====================================================================================
// 選ぶ（文書の選択・写真の選択）
// =====================================================================================

// ★V232: 下で定める（選んだ物を 1MiB ずつ写す・門番）
static long long maIoCopyBounded(NSURL *u, NSString *dst, long long max);

/// ★V236 (A-179 の⑥): 写真 1 枚の待ちの見張り。上限の間に読み込みが進んでいなければ giveUp（進んでいれば、もう 1 回ぶん待つ）。
///  isDone＝もう決まった（受け取った・飛ばした）か
static void maIoPhotoWatch(NSProgress *prog, double last, BOOL (^isDone)(void), void (^giveUp)(void)) {
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kMaIoPhotoWaitSec * NSEC_PER_SEC)), dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    if (isDone()) return;
    double now = prog ? prog.fractionCompleted : 0;
    if (prog && now > last) {
      maIoPhotoWatch(prog, now, isDone, giveUp);
      return;
    }
    giveUp();
  });
}

@interface MAIoPicker : NSObject <UIDocumentPickerDelegate, PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate>
@property(nonatomic, copy) NSString *req;
@property(nonatomic) BOOL answered;
@end

static NSMutableSet<MAIoPicker *> *maIoLive;

@implementation MAIoPicker

- (void)finish:(NSArray<NSDictionary *> *)files {
  if (self.answered) return;
  self.answered = YES;
  if (files.count) maIoHand(self.req, files);
  else maIoDone(self.req, @"[]");
  dispatch_async(dispatch_get_main_queue(), ^{
    [maIoLive removeObject:self];
  });
}

// 文書の選択（asCopy:YES＝OS がアプリの tmp へ写した物が来る。元のファイルではない）
- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
  NSMutableArray *files = [NSMutableArray array];
  NSString *dir = maIoTmpDir();
  for (NSURL *u in urls) {
    BOOL scoped = [u startAccessingSecurityScopedResource];
    NSString *dst = [dir stringByAppendingPathComponent:[NSString stringWithFormat:@"%lu", (unsigned long)files.count]];
    NSError *err = nil;
    // ★V232（2 回目のレビュー）: 動かせないときに写す道も 1MiB ずつ（作品の門番 512MiB を超えたら途中で止める）
    BOOL moved = [[NSFileManager defaultManager] moveItemAtURL:u toURL:[NSURL fileURLWithPath:dst] error:&err];
    long long copied = moved ? 0 : maIoCopyBounded(u, dst, 512LL * 1024 * 1024);
    if (scoped) [u stopAccessingSecurityScopedResource];
    if (moved || copied >= 0) [files addObject:@{@"path" : dst, @"name" : u.lastPathComponent ?: @""}];
    // ★V234 (A-168 の 1): 門番を超えて止めた物は、黙って落とさず印だけ渡す（画面が「{n}件は大きすぎる」を出す）
    else if (copied == -2) [files addObject:@{@"path" : @"", @"name" : u.lastPathComponent ?: @"", @"tooBig" : @YES}];
  }
  [self finish:files];
}

- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller {
  [self finish:@[]];
}

- (void)presentationControllerDidDismiss:(UIPresentationController *)presentationController {
  [self finish:@[]];
}

// 写真の選択（権限の要らない形）。元の形のまま写す（HEIC も。WebView で読めるかは T-7）
- (void)picker:(PHPickerViewController *)picker didFinishPicking:(NSArray<PHPickerResult *> *)results {
  [picker dismissViewControllerAnimated:YES completion:nil];
  if (!results.count) {
    [self finish:@[]];
    return;
  }
  NSString *dir = maIoTmpDir();
  NSMutableArray *files = [NSMutableArray array];
  dispatch_group_t g = dispatch_group_create();
  NSUInteger i = 0;
  for (PHPickerResult *r in results) {
    NSItemProvider *p = r.itemProvider;
    NSString *type = UTTypeImage.identifier;
    for (NSString *t in p.registeredTypeIdentifiers) {
      UTType *ut = [UTType typeWithIdentifier:t];
      if (ut && [ut conformsToType:UTTypeImage]) {
        type = t;
        break;
      }
    }
    NSString *dst = [dir stringByAppendingPathComponent:[NSString stringWithFormat:@"%lu", (unsigned long)i++]];
    NSString *suggested = p.suggestedName ?: @"";
    dispatch_group_enter(g);
    // ★V236 (A-179 の⑥): 1 枚ごとに上限。先に決まった方（受け取った・時間切れ）だけが数える（2 回 leave しない）
    __block BOOL settled = NO;
    NSObject *gate = [[NSObject alloc] init];
    NSProgress *prog =
    [p loadFileRepresentationForTypeIdentifier:type
                             completionHandler:^(NSURL *url, NSError *error) {
                               @synchronized(gate) {
                                 if (settled) return;  // 時間切れのあとに届いた＝もう飛ばした（数えない・写さない）
                                 settled = YES;
                               }
                               // url はこの中だけ読める＝ここで写す
                               // ★V232（2 回目のレビュー）: 1MiB ずつ写す（門番を超えたら途中で止める）
                               long long copied = url ? maIoCopyBounded(url, dst, 512LL * 1024 * 1024) : -1;
                               if (url && copied >= 0) {
                                 NSString *ext = url.pathExtension.length ? url.pathExtension : @"";
                                 NSString *name = ext.length && suggested.length ? [suggested stringByAppendingPathExtension:ext] : (url.lastPathComponent ?: @"");
                                 @synchronized(files) {
                                   [files addObject:@{@"path" : dst, @"name" : name}];
                                 }
                               } else if (copied == -2) {
                                 // ★V234 (A-168 の 1): 大きすぎた写真も印だけ渡す
                                 @synchronized(files) {
                                   [files addObject:@{@"path" : @"", @"name" : suggested, @"tooBig" : @YES}];
                                 }
                               }
                               dispatch_group_leave(g);
                             }];
    maIoPhotoWatch(prog, 0, ^BOOL {
      @synchronized(gate) {
        return settled;
      }
    }, ^{
      @synchronized(gate) {
        if (settled) return;
        settled = YES;
      }
      [prog cancel];
      // 飛ばした印だけ渡す（画面が「{n}枚は読み込めなかったので飛ばしました」を出す）。並びは今までどおり読み終えた順
      @synchronized(files) {
        [files addObject:@{@"path" : @"", @"name" : suggested, @"slow" : @YES}];
      }
      dispatch_group_leave(g);
    });
  }
  dispatch_group_notify(g, dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    [self finish:files];
  });
}

@end

/// ★選ぶ（kind: works・image・audio・photo）。結果は window.__mbIoDone(req, InItem[])・やめたら []
void ma_io_pick(const char *ckind, int multiple, const char *creq) {
  NSString *kind = [NSString stringWithUTF8String:ckind];
  NSString *req = [NSString stringWithUTF8String:creq];
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!maIoLive) maIoLive = [NSMutableSet set];
    UIViewController *top = maIoTop();
    MAIoPicker *d = [[MAIoPicker alloc] init];
    d.req = req;
    if (!top) {
      [d finish:@[]];
      return;
    }
    [maIoLive addObject:d];
    if ([kind isEqualToString:@"photo"]) {
      PHPickerConfiguration *cfg = [[PHPickerConfiguration alloc] init];
      cfg.filter = PHPickerFilter.imagesFilter;
      cfg.selectionLimit = multiple ? 0 : 1;
      cfg.preferredAssetRepresentationMode = PHPickerConfigurationAssetRepresentationModeCurrent;
      PHPickerViewController *vc = [[PHPickerViewController alloc] initWithConfiguration:cfg];
      vc.delegate = d;
      vc.presentationController.delegate = d;
      [top presentViewController:vc animated:YES completion:nil];
      return;
    }
    NSMutableArray<UTType *> *types = [NSMutableArray array];
    if ([kind isEqualToString:@"works"]) {
      // 作品・.kwz・.ppm・zip。拡張子の分からないもの（.memoanima.gz・名前の変わったもの）も選べるように public.data も（中身で見分ける＝§3-5）
      // ★V232 (A-162): .animemo は別の型（com.arcana.memoanima.project-old・Mac と同じ）＝2 つとも受ける
      for (NSString *ident in @[ @"com.arcana.memoanima.project", @"com.arcana.memoanima.project-old", @"com.arcana.memoanima.kwz", @"com.arcana.memoanima.ppm" ]) {
        UTType *t = [UTType typeWithIdentifier:ident];
        if (t) [types addObject:t];
      }
      [types addObjectsFromArray:@[ UTTypeZIP, UTTypeGZIP, UTTypeData ]];
    } else if ([kind isEqualToString:@"image"]) {
      [types addObject:UTTypeImage];
    } else {
      // ★V236 (部C): 音は mp3・wav・ogg だけ（PC の直の道と同じ）。動画と m4a は、PC では ffmpeg で音を抜く道なので、ここでは選ばせない。
      //  拡張子と中身が違う物は、取ったあと中身で見分けて断る（画面が「対応形式は mp3 / wav / ogg です」を出す）
      [types addObjectsFromArray:@[ UTTypeMP3, UTTypeWAV ]];
      UTType *ogg = [UTType typeWithFilenameExtension:@"ogg" conformingToType:UTTypeAudio] ?: [UTType typeWithFilenameExtension:@"ogg"];
      if (ogg) [types addObject:ogg];
    }
    UIDocumentPickerViewController *vc = [[UIDocumentPickerViewController alloc] initForOpeningContentTypes:types asCopy:YES];
    vc.allowsMultipleSelection = multiple != 0;
    vc.delegate = d;
    vc.presentationController.delegate = d;
    [top presentViewController:vc animated:YES completion:nil];
  });
}

// =====================================================================================
// 共有
// =====================================================================================

/// ★V245y: iPhone の共有画面を入れる箱（下からはね上がり、後ろにアプリが薄暗く透けて見える）。iOS 27.2 の実機は UIActivityViewController を
///  そのまま出すと、形を指定しても右下の小さい吹き出し（幅 164）になった。下から出るシート（pageSheet）に入れると、後ろが真っ黒になった
@interface MAIoShareHost : UIViewController <UIViewControllerTransitioningDelegate, UIViewControllerAnimatedTransitioning>
@property (nonatomic, strong) UIViewController *child;
@property (nonatomic, copy) void (^closed)(void);
@end
@implementation MAIoShareHost {
  UIVisualEffectView *_card;
  BOOL _closing;
}
- (void)viewDidLoad {
  [super viewDidLoad];
  self.view.backgroundColor = [UIColor colorWithWhite:0 alpha:0.15];
  UIControl *outside = [[UIControl alloc] initWithFrame:self.view.bounds];
  outside.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
  [outside addTarget:self action:@selector(tapOutside) forControlEvents:UIControlEventTouchUpInside];
  [self.view addSubview:outside];
  [self addChildViewController:self.child];
  // 共有画面の中身は透けるので、すりガラスの土台を敷く（後ろの画面がうっすら見える）
  // 端末の明暗に合わせる薄いすりガラス（透明なガラスの素材は、文字が読めなかった）
  _card = [[UIVisualEffectView alloc] initWithEffect:[UIBlurEffect effectWithStyle:UIBlurEffectStyleSystemUltraThinMaterial]];
  _card.layer.cornerRadius = 38;
  _card.layer.cornerCurve = kCACornerCurveContinuous;
  _card.layer.masksToBounds = YES;
  [self.view addSubview:_card];
  self.child.view.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
  self.child.view.backgroundColor = UIColor.clearColor;
  self.child.view.alpha = 0.7; // 中身は iOS が別プロセスで黒く塗る（実機 27.2）ので、全体をわずかに透かして後ろのすりガラスを見せる
  [_card.contentView addSubview:self.child.view];
  [self.child didMoveToParentViewController:self];
}
- (void)viewDidLayoutSubviews {
  [super viewDidLayoutSubviews];
  // 縦は画面の下 6 割。横は低いので、上の安全域を残して全部。左右と下は少し浮かせる
  CGRect b = self.view.bounds;
  CGFloat h = b.size.height > b.size.width ? floor(b.size.height * 0.6) : b.size.height - MAX(self.view.safeAreaInsets.top, 8) - 6;
  CGAffineTransform t = _card.transform;
  _card.transform = CGAffineTransformIdentity;
  _card.frame = CGRectMake(6, b.size.height - h - 6, b.size.width - 12, h);
  _card.transform = t;
  self.child.view.frame = _card.contentView.bounds;
}
- (id<UIViewControllerAnimatedTransitioning>)animationControllerForPresentedController:(UIViewController *)presented presentingController:(UIViewController *)presenting sourceController:(UIViewController *)source {
  _closing = NO;
  return self;
}
- (id<UIViewControllerAnimatedTransitioning>)animationControllerForDismissedController:(UIViewController *)dismissed {
  _closing = YES;
  return self;
}
- (NSTimeInterval)transitionDuration:(id<UIViewControllerContextTransitioning>)ctx {
  return _closing ? 0.25 : 0.45;
}
- (void)animateTransition:(id<UIViewControllerContextTransitioning>)ctx {
  if (!_closing) {
    self.view.frame = [ctx finalFrameForViewController:self];
    [ctx.containerView addSubview:self.view];
    [self.view layoutIfNeeded];
    self.view.backgroundColor = [UIColor colorWithWhite:0 alpha:0];
    _card.transform = CGAffineTransformMakeTranslation(0, self.view.bounds.size.height);
  }
  BOOL closing = _closing;
  [UIView animateWithDuration:[self transitionDuration:ctx]
      delay:0
      usingSpringWithDamping:closing ? 1.0 : 0.86
      initialSpringVelocity:0
      options:UIViewAnimationOptionCurveEaseOut
      animations:^{
        self.view.backgroundColor = [UIColor colorWithWhite:0 alpha:closing ? 0 : 0.15];
        self->_card.transform = closing ? CGAffineTransformMakeTranslation(0, self.view.bounds.size.height) : CGAffineTransformIdentity;
      }
      completion:^(BOOL done) {
        [ctx completeTransition:!ctx.transitionWasCancelled];
      }];
}
- (void)tapOutside {
  [self dismissViewControllerAnimated:YES completion:nil];
}
- (void)viewDidDisappear:(BOOL)animated {
  [super viewDidDisappear:animated];
  // 外を押して閉じると、共有画面の完了は呼ばれない。上に別の画面が出ただけのときは閉じていない
  if ((self.isBeingDismissed || !self.presentingViewController) && self.closed) self.closed();
}
@end

/// ★共有シート。iPad は押したボタンから吹き出しで（x・y・w・h は WebView の中の座標＝CSS の px。無ければ真ん中）。
///  結果は window.__mbIoDone(req, "shared"|"cancelled"|"failed")。共有したファイルはすぐには消さない（24 時間の決まり）
///  ★V241g (A-194): 時間だけで失敗と決めない。共有のシートは自分で表示を遅らせる（初めては中身の用意を待つ）ので、頼んだ直後も
///  1 秒あとも「まだ出ていない・出ている途中でもない」姿のことがあり、前の形（1 秒たって出ていなければ "failed"）は、あとでシートが
///  出るのに「うまくいきませんでした」を返していた（シミュレーターで、頼んでから出るまで 36 秒の記録がある）。頼んだ直後の姿では、
///  断られたのか遅れているだけなのか見分けられない。"failed" は、頼む前に上の画面が出ている途中か閉じている途中（断られる形）か、
///  60 秒たっても表示が始まらないときだけ。答えは 1 回だけ（answered）。
///  記録（NSLog・作品の名前とパスは書かない）: どの道で決めたか・頼んでから出るまでの時間・頼んだ直後と 1 秒のときの姿（前の形なら失敗にしたか）
void ma_io_share(const char *cpath, const char *creq, double x, double y, double w, double h) {
  NSString *path = [NSString stringWithUTF8String:cpath];
  NSString *req = [NSString stringWithUTF8String:creq];
  dispatch_async(dispatch_get_main_queue(), ^{
    UIViewController *top = maIoTop();
    WKWebView *web = maIoFindWeb(maIoWindow());
    if (!top) {
      NSLog(@"[V241g share] failed by=no-top");
      maIoDone(req, @"\"failed\"");
      return;
    }
    // 断られる形: 上の画面が出ている途中・閉じている途中（maIoTop は一番上なので、ほかの画面を出していることは無い）
    if (top.isBeingPresented || top.isBeingDismissed) {
      NSLog(@"[V241g share] failed by=busy");
      maIoDone(req, @"\"failed\"");
      return;
    }
    UIActivityViewController *vc = [[UIActivityViewController alloc] initWithActivityItems:@[ [NSURL fileURLWithPath:path] ] applicationActivities:nil];
    __block BOOL answered = NO;
    __block BOOL shown = NO;
    CFAbsoluteTime t0 = CFAbsoluteTimeGetCurrent();
    MAIoShareHost *host = UIDevice.currentDevice.userInterfaceIdiom == UIUserInterfaceIdiomPad ? nil : [MAIoShareHost new];
    __weak MAIoShareHost *weakHost = host;
    vc.completionWithItemsHandler = ^(UIActivityType type, BOOL completed, NSArray *items, NSError *error) {
      NSLog(@"[V241g share] sheet completed=%d error=%d answered=%d", completed, error != nil, answered);
      if (answered) return;
      // シートの中の操作（「ファイルに保存」など）をやめただけのときは、シートは開いたまま＝まだ決めない
      if (type != nil && !completed && !error) return;
      answered = YES;
      NSLog(@"[V241g share] %s by=sheet ms=%.0f", error ? "failed" : completed ? "shared" : "cancelled", (CFAbsoluteTimeGetCurrent() - t0) * 1000.0);
      maIoDone(req, error ? @"\"failed\"" : completed ? @"\"shared\"" : @"\"cancelled\"");
      if (weakHost.presentingViewController) [weakHost dismissViewControllerAnimated:YES completion:nil];
    };
    // ★V245b (A-218): 吹き出しの元を渡すのは iPad だけ。iPhone は元を渡さず、下から出るシート（iPhone で元を渡すと右端の細い吹き出しになって中が切れた）
    UIPopoverPresentationController *pop = vc.popoverPresentationController;
    if (pop && UIDevice.currentDevice.userInterfaceIdiom == UIUserInterfaceIdiomPad) {
      UIView *src = web ?: top.view;
      pop.sourceView = src;
      pop.sourceRect = (w > 0 && h > 0) ? CGRectMake(x, y, w, h) : CGRectMake(CGRectGetMidX(src.bounds), CGRectGetMidY(src.bounds), 1, 1);
    }
    UIViewController *sheetVc = vc;
    if (host) {
      host.child = vc;
      host.closed = ^{
        // ★V250a: 「“ファイル”に保存」は、箱が先に閉じてから共有画面の完了が呼ばれる。すぐに「やめた」と答えると保存できたのに cancelled になるので、1 秒待つ
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
          if (answered) return;
          answered = YES;
          NSLog(@"[V241g share] cancelled by=closed ms=%.0f", (CFAbsoluteTimeGetCurrent() - t0) * 1000.0);
          maIoDone(req, @"\"cancelled\"");
        });
      };
      host.modalPresentationStyle = UIModalPresentationOverFullScreen;
      host.transitioningDelegate = host;
      sheetVc = host;
    }
    [top presentViewController:sheetVc
                      animated:YES
                    completion:^{
                      shown = YES;
                      NSLog(@"[V241g share] presented ms=%.0f", (CFAbsoluteTimeGetCurrent() - t0) * 1000.0);
                    }];
    // 記録だけ: 頼んだ直後の姿（シートが表示を遅らせると、ここでは 3 つとも 0）
    NSLog(@"[V241g share] asked taken=%d presenting=%d being=%d", top.presentedViewController == sheetVc ? 1 : 0, sheetVc.presentingViewController ? 1 : 0, sheetVc.isBeingPresented ? 1 : 0);
    // 記録だけ: 1 秒のときの姿（前の形は、ここで出ていなければ "failed" にしていた）
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
      BOOL oldFail = !answered && !sheetVc.presentingViewController && !sheetVc.isBeingPresented;
      NSLog(@"[V241g share] at1s shown=%d presenting=%d being=%d oldRuleWouldFail=%d", shown ? 1 : 0, sheetVc.presentingViewController ? 1 : 0, sheetVc.isBeingPresented ? 1 : 0, oldFail ? 1 : 0);
    });
    // 長い上限: 60 秒たっても表示が始まらない（出ていない・出ている途中でもない）ときだけ "failed"
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(60.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
      if (!answered && !shown && !sheetVc.presentingViewController && !sheetVc.isBeingPresented) {
        answered = YES;
        NSLog(@"[V241g share] failed by=timeout60s");
        maIoDone(req, @"\"failed\"");
      }
    });
  });
}

// =====================================================================================
// 「このアプリで開く」: 許可の範囲で写す
// =====================================================================================

/// ★V232: u を dst へ 1MiB ずつ写す（dst は一時の場所の新しい名前）。戻り: 写した大きさ・-1＝読めない／書けない・-2＝max を超える。
///  失敗したら dst を消す（書きかけを残さない）。元には書かない
///  ★V234 (A-168 の 2): dst は新しく作るときだけ書く（もうあれば -1・置き換えない＝O_EXCL）。消すのは自分で作った dst だけ（Rust の copy_bounded と同じ）
static long long maIoCopyBounded(NSURL *u, NSString *dst, long long max) {
  NSFileManager *fm = [NSFileManager defaultManager];
  NSFileHandle *in = [NSFileHandle fileHandleForReadingFromURL:u error:nil];
  if (!in) return -1;
  int fd = open(dst.fileSystemRepresentation, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644);
  if (fd < 0) {
    [in closeAndReturnError:nil];
    return -1;  // 作れなかった（前からある・リンク）＝消さない
  }
  NSFileHandle *out = [[NSFileHandle alloc] initWithFileDescriptor:fd closeOnDealloc:YES];
  long long n = 0;
  long long result = -1;
  if (out) {
    for (;;) {
      NSError *rerr = nil;
      NSData *chunk = nil;
      @autoreleasepool {
        chunk = [in readDataUpToLength:(1 << 20) error:&rerr];
      }
      if (rerr || !chunk) break;
      if (chunk.length == 0) {
        result = [out synchronizeAndReturnError:nil] ? n : -1;
        break;
      }
      n += (long long)chunk.length;
      if (n > max) {
        result = -2;
        break;
      }
      if (![out writeData:chunk error:nil]) break;
    }
    [out closeAndReturnError:nil];
  } else {
    close(fd);  // ★V235: 包めなかったときも、自分で開いた fd を閉じる（閉じ忘れ）
  }
  [in closeAndReturnError:nil];
  if (result < 0) [fm removeItemAtPath:dst error:nil];
  return result;
}

/// ★src（file の URL の字）を dst へ写す（セキュリティスコープの中で・ファイルの調整役を通して読む）。元には書かない。
///  戻り: 写した大きさ・-1＝読めない・-2＝max を超える（写さない）
long long ma_io_scoped_copy(const char *csrc, const char *cdst, long long max) {
  NSURL *src = [NSURL URLWithString:[NSString stringWithUTF8String:csrc]];
  NSString *dst = [NSString stringWithUTF8String:cdst];
  if (!src || !src.isFileURL) return -1;
  BOOL scoped = [src startAccessingSecurityScopedResource];
  __block long long result = -1;
  NSFileCoordinator *fc = [[NSFileCoordinator alloc] initWithFilePresenter:nil];
  NSError *cerr = nil;
  [fc coordinateReadingItemAtURL:src
                         options:NSFileCoordinatorReadingWithoutChanges
                           error:&cerr
                      byAccessor:^(NSURL *u) {
                        NSNumber *size = nil;
                        [u getResourceValue:&size forKey:NSURLFileSizeKey error:nil];
                        if (size && size.longLongValue > max) {
                          result = -2;
                          return;
                        }
                        // ★V232: 写している途中でも門番を見る（大きさを先に読めない物・写している間に大きくなる物）。1MiB ずつ読み、
                        //  max を超えたらそこで止めて書きかけを消す。書けなかった・読めなかったときも書きかけを残さない
                        result = maIoCopyBounded(u, dst, max);
                      }];
  if (scoped) [src stopAccessingSecurityScopedResource];
  return result;
}

// =====================================================================================
// 音: AAC-LC（AVAudioConverter）
// =====================================================================================

/// ★AAC-LC の符号器を作れるか（能力の判定）。1＝作れる
int ma_io_aac_ok(int sampleRate, int channels) {
  @autoreleasepool {
    if (channels < 1 || channels > 2 || sampleRate < 8000) return 0;
    AVAudioFormat *inFmt = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatInt16 sampleRate:sampleRate channels:(AVAudioChannelCount)channels interleaved:YES];
    AudioStreamBasicDescription asbd = {0};
    asbd.mSampleRate = sampleRate;
    asbd.mFormatID = kAudioFormatMPEG4AAC;
    asbd.mFormatFlags = kMPEG4Object_AAC_LC;
    asbd.mFramesPerPacket = 1024;
    asbd.mChannelsPerFrame = (UInt32)channels;
    AVAudioFormat *outFmt = [[AVAudioFormat alloc] initWithStreamDescription:&asbd];
    if (!inFmt || !outFmt) return 0;
    return [[AVAudioConverter alloc] initFromFormat:inFmt toFormat:outFmt] ? 1 : 0;
  }
}

/// ★PCM（s16le・インターリーブ）を AAC-LC にする。符号にした塊を out へ「4 バイトの長さ（LE）＋中身」の並びで書く。
///  前置き（符号器が頭に入れるサンプル）は落とさずに書き、その数を primingOut に返す（どう扱うかは JS＝mp4Encode.ts）。
///  戻り: 塊の数・-1＝符号器を作れない・-2＝読めない・-3＝書けない・-4＝符号にできない
long long ma_io_aac_encode(const char *cpcm, const char *cout, int sampleRate, int channels, int bitrate, long long *primingOut) {
  @autoreleasepool {
    NSString *pcmPath = [NSString stringWithUTF8String:cpcm];
    NSString *outPath = [NSString stringWithUTF8String:cout];
    if (channels < 1 || channels > 2 || sampleRate < 8000) return -1;
    AVAudioFormat *inFmt = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatInt16 sampleRate:sampleRate channels:(AVAudioChannelCount)channels interleaved:YES];
    AudioStreamBasicDescription asbd = {0};
    asbd.mSampleRate = sampleRate;
    asbd.mFormatID = kAudioFormatMPEG4AAC;
    asbd.mFormatFlags = kMPEG4Object_AAC_LC;
    asbd.mFramesPerPacket = 1024;
    asbd.mChannelsPerFrame = (UInt32)channels;
    AVAudioFormat *outFmt = [[AVAudioFormat alloc] initWithStreamDescription:&asbd];
    if (!inFmt || !outFmt) return -1;
    AVAudioConverter *conv = [[AVAudioConverter alloc] initFromFormat:inFmt toFormat:outFmt];
    if (!conv) return -1;
    conv.bitRate = bitrate;
    NSFileHandle *in = [NSFileHandle fileHandleForReadingAtPath:pcmPath];
    if (!in) return -2;
    [[NSFileManager defaultManager] createFileAtPath:outPath contents:nil attributes:nil];
    NSFileHandle *out = [NSFileHandle fileHandleForWritingAtPath:outPath];
    if (!out) return -3;
    const AVAudioFrameCount chunkFrames = 4096;
    const NSUInteger bytesPerFrame = (NSUInteger)channels * 2;
    __block BOOL ended = NO;
    __block BOOL readFailed = NO;
    AVAudioConverterInputBlock feed = ^AVAudioBuffer *(AVAudioPacketCount n, AVAudioConverterInputStatus *status) {
      if (ended) {
        *status = AVAudioConverterInputStatus_EndOfStream;
        return nil;
      }
      NSData *d = nil;
      @try {
        d = [in readDataOfLength:chunkFrames * bytesPerFrame];
      } @catch (NSException *e) {
        readFailed = YES;
      }
      if (!d || d.length == 0) {
        ended = YES;
        *status = AVAudioConverterInputStatus_EndOfStream;
        return nil;
      }
      AVAudioFrameCount frames = (AVAudioFrameCount)(d.length / bytesPerFrame);
      AVAudioPCMBuffer *b = [[AVAudioPCMBuffer alloc] initWithPCMFormat:inFmt frameCapacity:frames];
      b.frameLength = frames;
      memcpy(b.int16ChannelData[0], d.bytes, frames * bytesPerFrame);
      *status = AVAudioConverterInputStatus_HaveData;
      return b;
    };
    long long packets = 0;
    NSInteger maxPacket = conv.maximumOutputPacketSize > 0 ? conv.maximumOutputPacketSize : 1536;
    for (;;) {
      AVAudioCompressedBuffer *ob = [[AVAudioCompressedBuffer alloc] initWithFormat:outFmt packetCapacity:16 maximumPacketSize:maxPacket];
      NSError *err = nil;
      AVAudioConverterOutputStatus st = [conv convertToBuffer:ob error:&err withInputFromBlock:feed];
      if (st == AVAudioConverterOutputStatus_Error || readFailed) {
        [out closeFile];
        return readFailed ? -2 : -4;
      }
      for (AVAudioPacketCount i = 0; i < ob.packetCount; i++) {
        AudioStreamPacketDescription pd = ob.packetDescriptions[i];
        uint32_t len = (uint32_t)pd.mDataByteSize;
        uint8_t hdr[4] = {(uint8_t)(len & 0xff), (uint8_t)((len >> 8) & 0xff), (uint8_t)((len >> 16) & 0xff), (uint8_t)((len >> 24) & 0xff)};
        @try {
          [out writeData:[NSData dataWithBytes:hdr length:4]];
          [out writeData:[NSData dataWithBytes:(const uint8_t *)ob.data + pd.mStartOffset length:len]];
        } @catch (NSException *e) {
          [out closeFile];
          return -3;
        }
        packets++;
      }
      if (st == AVAudioConverterOutputStatus_EndOfStream) break;
      if (st == AVAudioConverterOutputStatus_InputRanDry && ended) break;
    }
    [out synchronizeFile];
    [out closeFile];
    if (primingOut) *primingOut = (long long)conv.primeInfo.leadingFrames;
    return packets;
  }
}

// =====================================================================================
// Rust へ関数の場所を渡す（読み込まれたとき 1 回）。Rust の束は dylib としても組まれるので、Rust からは直に結ばない（ios_io.rs）
// =====================================================================================
void ma_rs_io_register(void (*share)(const char *, const char *, double, double, double, double), void (*pick)(const char *, int, const char *),
                       long long (*copy)(const char *, const char *, long long), int (*aacOk)(int, int),
                       long long (*aac)(const char *, const char *, int, int, int, long long *));

@interface MAIoRegister : NSObject
@end
@implementation MAIoRegister
+ (void)load {
  ma_rs_io_register(ma_io_share, ma_io_pick, ma_io_scoped_copy, ma_io_aac_ok, ma_io_aac_encode);
  // ★V245w (A-268): メモリの警告（間引きと書き込みは Rust）
  [[NSNotificationCenter defaultCenter] addObserverForName:UIApplicationDidReceiveMemoryWarningNotification object:nil queue:nil usingBlock:^(NSNotification *note) {
    ma_rs_io_memory_warning();
  }];
}
@end

// =====================================================================================
// ★閉じているときの「このアプリで開く」の保険: 今のアプリは場面（scene）を使わない形で、起動の URL も窓の土台（tao）の
//  application:openURL:options: から RunEvent::Opened で来る（ios_io.rs の opened）。場面を使う形に変わったときは、tao は起動の URL
//  （場面の接続の URLContexts）を知らせないので、ここで控えて、前に出たときに許可の範囲で写して Rust へ渡す（元には書かない）。
//  2 つの道が同時に動くことは無い（場面を使うかどうかで、どちらか一方だけが呼ばれる）
// =====================================================================================
static NSMutableArray<NSURL *> *maIoLaunchUrls;

/// OS がこのアプリの Documents/Inbox に作った写しか（元のファイルではない＝写したあと消してよい）。
///  ★V232: 字の上だけでなく、ファイルそのものがリンクでない普通のファイルで、親のフォルダのリンクを解いた先が Inbox のリンクを解いた先の中のときだけ
///  （親がリンクで外を指すと、その先の元のファイルを消してしまう）。ios_io.rs の is_os_inbox_copy_on_disk と同じ決まり
static BOOL maIoIsOsInboxCopy(NSURL *u) {
  NSString *inbox = [[NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES) firstObject] stringByAppendingPathComponent:@"Inbox"];
  NSString *p = u.URLByStandardizingPath.path;
  // ★V236 (A-178): 字の上の前置きの比べはしない。実機では Documents が `/var/…`、受け取りの URL が `/private/var/…` で来るので、
  //  字では「Inbox の中」と分からない。下の「親の本当の場所が Inbox の本当の場所の中」で決める（ios_io.rs の real_places と同じ考え）
  if (!inbox.length || !p.length || [p containsString:@"/../"]) return NO;
  NSDictionary *a = [[NSFileManager defaultManager] attributesOfItemAtPath:p error:nil];  // 最後のリンクは辿らない
  if (![a[NSFileType] isEqualToString:NSFileTypeRegular]) return NO;
  NSString *realInbox = [[NSURL fileURLWithPath:inbox] URLByResolvingSymlinksInPath].path;
  // ★V232（2 回目のレビュー）: Inbox そのものがリンク（ほかの場所を指す）なら消さない＝Inbox の本当の場所は Documents の本当の場所の下の「Inbox」
  NSString *realDocs = [[NSURL fileURLWithPath:[inbox stringByDeletingLastPathComponent]] URLByResolvingSymlinksInPath].path;
  NSDictionary *ia = [[NSFileManager defaultManager] attributesOfItemAtPath:inbox error:nil];  // 最後のリンクは辿らない
  if (![ia[NSFileType] isEqualToString:NSFileTypeDirectory] || ![realInbox isEqualToString:[realDocs stringByAppendingPathComponent:@"Inbox"]]) return NO;
  NSString *realParent = [[[NSURL fileURLWithPath:p] URLByDeletingLastPathComponent] URLByResolvingSymlinksInPath].path;
  return realInbox.length && realParent.length && ([realParent isEqualToString:realInbox] || [realParent hasPrefix:[realInbox stringByAppendingString:@"/"]]);
}

static BOOL maIoFlushing = NO;
static void maIoFlushLaunch(void) {
  if (!maIoLaunchUrls.count || maIoFlushing) return;
  // ★V236 (A-178): Documents/Inbox の中を指す URL はここでは扱わない（見回り＝ma_rs_io_sweep_inbox に任せる）。ここは Rust の鍵と控えを
  //  通らないので、同じ 1 件を見回りと同時に扱うと 2 回入りうる。Inbox の写しを扱うのは Rust の鍵を持つ 2 つの道だけにする。
  //  Inbox の外（「その場で開く」の URL）は今までどおり
  NSMutableArray<NSURL *> *mine = [NSMutableArray array];
  for (NSURL *u in [maIoLaunchUrls copy]) {
    if (maIoIsOsInboxCopy(u)) [maIoLaunchUrls removeObject:u];
    else [mine addObject:u];
  }
  if (!mine.count) return;
  maIoFlushing = YES;
  NSArray<NSURL *> *urls = mine;
  // 大きいファイル（512MiB まで）を写すので、主の列から外す（終わったら主の列で知らせる）
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
  NSString *dir = maIoTmpDir();
  // ★V232: 1 件ずつ写して渡し、その 1 件が一時の場所に入ったときだけ、その 1 件の OS の写し（Documents/Inbox）を消す
  //  （前は 1 件でも入れば・0 件でも、全部の OS の写しを消していた＝写せなかった物の受け取り元が無くなる）
  int n = 0;
  NSUInteger i = 0;
  for (NSURL *u in urls) {
    NSString *dst = [dir stringByAppendingPathComponent:[NSString stringWithFormat:@"%lu", (unsigned long)i++]];
    if (ma_io_scoped_copy(u.absoluteString.UTF8String, dst.UTF8String, 512LL * 1024 * 1024) < 0) continue;
    NSData *d = [NSJSONSerialization dataWithJSONObject:@[ @{@"path" : dst, @"name" : u.lastPathComponent ?: @""} ] options:0 error:nil];
    NSString *json = d ? [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding] : @"[]";
    int k = ma_rs_io_receive(json.UTF8String);
    [[NSFileManager defaultManager] removeItemAtPath:dst error:nil];
    if (k < 0) {
      n = -1;  // 置き場がまだ＝次に前に出たときにもう一度（OS の写しは消さない）
      break;
    }
    n += k;
    // ★V236: ここで OS の写しは消さない（Inbox の中の物はここへ来ない。消すのは Rust の receive_one だけ）
  }
  dispatch_async(dispatch_get_main_queue(), ^{
    maIoFlushing = NO;
    if (n < 0) return; // 置き場がまだ＝次に前に出たときにもう一度
    [maIoLaunchUrls removeObjectsInArray:urls];
    WKWebView *web = maIoFindWeb(maIoWindow());
    if (n > 0 && web) [web evaluateJavaScript:@"window.__mbIoInbox && window.__mbIoInbox();" completionHandler:nil];
  });
  });
}

static void maIoNoteOptions(UISceneConnectionOptions *options) {
  for (UIOpenURLContext *c in options.URLContexts) {
    if (c.URL.isFileURL) [maIoLaunchUrls addObject:c.URL];
  }
}

static void maIoHookDelegate(id<UIApplicationDelegate> delegate) {
  if (!delegate) return;
  Class cls = [delegate class];
  SEL sel = @selector(application:configurationForConnectingSceneSession:options:);
  Method dm = class_getInstanceMethod(cls, sel);
  if (dm) {
    IMP prev = method_getImplementation(dm);
    method_setImplementation(dm, imp_implementationWithBlock(^UISceneConfiguration *(id me, UIApplication *a, UISceneSession *session, UISceneConnectionOptions *options) {
      maIoNoteOptions(options);
      return ((UISceneConfiguration * (*)(id, SEL, UIApplication *, UISceneSession *, UISceneConnectionOptions *)) prev)(me, sel, a, session, options);
    }));
  } else {
    class_addMethod(cls, sel, imp_implementationWithBlock(^UISceneConfiguration *(id me, UIApplication *a, UISceneSession *session, UISceneConnectionOptions *options) {
      maIoNoteOptions(options);
      return session.configuration;
    }), "@@:@@@");
  }
}

static void maIoHookScene(UIScene *scene) {
  id d = scene.delegate;
  if (!d) return;
  Class cls = [d class];
  SEL sel = @selector(scene:willConnectToSession:options:);
  Method dm = class_getInstanceMethod(cls, sel);
  if (!dm || objc_getAssociatedObject(cls, &maIoLaunchUrls)) return;
  objc_setAssociatedObject(cls, &maIoLaunchUrls, @YES, OBJC_ASSOCIATION_RETAIN);
  IMP prev = method_getImplementation(dm);
  method_setImplementation(dm, imp_implementationWithBlock(^(id me, UIScene *sc, UISceneSession *session, UISceneConnectionOptions *options) {
    maIoNoteOptions(options);
    ((void (*)(id, SEL, UIScene *, UISceneSession *, UISceneConnectionOptions *))prev)(me, sel, sc, session, options);
  }));
}

/// ★V236 (A-178): 見回りを 1 回走らせる（Rust が別のスレッドで写す・受け取れた物があれば Rust が画面へ知らせる）。
///  「置き場がまだ」（-1・起動の直後）のときだけ、少し待って試し直す。受け取れなかった物が残っても呼び直さない（次に前に出たとき）
static void maIoSweepInbox(int tries) {
  if (ma_rs_io_sweep_inbox() != -1 || tries >= kMaIoSweepRetryMax) return;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kMaIoSweepRetrySec * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    maIoSweepInbox(tries + 1);
  });
}

@interface MAIoLaunch : NSObject
@end
@implementation MAIoLaunch
+ (void)load {
  maIoLaunchUrls = [NSMutableArray array];
  // 起動を終えた知らせ（場面の設定を選ぶ口より前）で、アプリの delegate の「場面の設定を選ぶ」口をくるみ、起動の URL を控える
  // （無ければ足す・あれば前のを呼ぶ）
  [[NSNotificationCenter defaultCenter] addObserverForName:UIApplicationDidFinishLaunchingNotification
                                                    object:nil
                                                     queue:nil
                                                usingBlock:^(NSNotification *n) {
                                                  maIoHookDelegate(UIApplication.sharedApplication.delegate);
                                                }];
  [[NSNotificationCenter defaultCenter] addObserverForName:UISceneWillConnectNotification
                                                    object:nil
                                                     queue:nil
                                                usingBlock:^(NSNotification *n) {
                                                  if ([n.object isKindOfClass:[UIScene class]]) maIoHookScene(n.object);
                                                }];
  [[NSNotificationCenter defaultCenter] addObserverForName:UIApplicationDidBecomeActiveNotification
                                                    object:nil
                                                     queue:[NSOperationQueue mainQueue]
                                                usingBlock:^(NSNotification *n) {
                                                  // 画面（JS）が読み込まれるまで少し待ってから（知らせを受ける口が要る。受け損ねても起動の受け取りで拾う）
                                                  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
                                                    maIoFlushLaunch();
                                                    // ★V236 (A-178): 起動の保険のあとで、Documents/Inbox の見回りを 1 回
                                                    maIoSweepInbox(0);
                                                  });
                                                }];
}
@end
