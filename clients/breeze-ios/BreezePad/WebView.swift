import SwiftUI
import WebKit
import UIKit

/// 返回桥：父层（工具栏按钮 / 侧滑手势）调用 back()，由 WebView 的 Coordinator 接管网页内返回。
final class BackBridge: ObservableObject {
    var backAction: (() -> Void)?
    func back() { backAction?() }
}

/// WKWebView 容器：承载 NAS 网页端，注入 iPad 原生标识与一次性自动登录。
struct WebView: UIViewRepresentable {
    let url: URL
    let username: String
    let password: String
    @Binding var isOffline: Bool
    @Binding var progress: Double
    let bridge: BackBridge

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.preferences.javaScriptEnabled = true
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.websiteDataStore = .default()
        // 公开 API：在默认 UA 后追加标识，网页端可识别原生 iPad 壳
        config.applicationNameForUserAgent = "BreezeIpad"

        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = false // 单页应用，禁掉历史侧滑避免误触
        web.scrollView.bounces = false
        web.scrollView.showsVerticalScrollIndicator = false
        web.scrollView.showsHorizontalScrollIndicator = false
        web.backgroundColor = UIColor.white
        context.coordinator.web = web

        // 左侧边缘滑入 → 网页内返回
        let edge = UIScreenEdgePanGestureRecognizer(target: context.coordinator,
                                                     action: #selector(Coordinator.onEdgeSwipe(_:)))
        edge.edges = .left
        web.addGestureRecognizer(edge)

        // 监听加载进度
        context.coordinator.progressObservation = web.observe(\.estimatedProgress, options: [.initial]) { w, _ in
            DispatchQueue.main.async { self.progress = w.estimatedProgress }
        }

        // 父层返回调用 → 交给本 Coordinator
        context.coordinator.bridge = bridge
        bridge.backAction = { [weak coordinator = context.coordinator] in
            coordinator?.requestBack()
        }

        web.load(URLRequest(url: url, timeoutInterval: 12))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        // 换服务器时由父层重建整个 WebView（通过 id），这里不重复 load
    }

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        coordinator.progressObservation?.invalidate()
        coordinator.bridge.backAction = nil
        web.navigationDelegate = nil
        web.uiDelegate = nil
        web.stopLoading()
    }

    // MARK: - Coordinator
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var parent: WebView
        weak var web: WKWebView?
        var bridge: BackBridge?
        var progressObservation: NSKeyValueObservation?
        private var autoLoginTried = false
        private var offlineTimer: Timer?
        private var pageLoaded = false

        init(_ parent: WebView) { self.parent = parent }

        // ---- 生命周期 ----
        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            pageLoaded = false
            offlineTimer?.invalidate()
            offlineTimer = Timer.scheduledTimer(withTimeInterval: 12, repeats: false) { [weak self] _ in
                guard let self = self, !self.pageLoaded else { return }
                DispatchQueue.main.async { self.parent.isOffline = true }
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            pageLoaded = true
            offlineTimer?.invalidate()
            DispatchQueue.main.async { self.parent.progress = 1 }
            // 仅首次加载尝试自动登录；退出登录会 reload，之后不再注入，避免自动重登
            if !autoLoginTried {
                autoLoginTried = true
                injectLogin(webView)
            }
            injectNative(webView) // 幂等
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            offlineTimer?.invalidate()
            if !pageLoaded { DispatchQueue.main.async { self.parent.isOffline = true } }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            offlineTimer?.invalidate()
            DispatchQueue.main.async { self.parent.isOffline = true }
        }

        func webView(_ webView: WKWebView,
                     decidePolicyFor navigationResponse: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            if let resp = navigationResponse.response as? HTTPURLResponse,
               navigationResponse.isForMainFrame, resp.statusCode >= 400 {
                DispatchQueue.main.async { self.parent.isOffline = true }
            }
            decisionHandler(.allow)
        }

        // ---- 让网页端识别原生 iPad 壳（对齐安卓 BREEZE_ANDROID 通道思路）----
        /// 超分继续走 NAS 核显，不在本机做，因此不注入 upscaleBase。
        private func injectNative(_ web: WKWebView) {
            let js = """
            (function(){try{
              window.BREEZE_IPAD={native:true,pwa:false,standalone:true,shell:true};
              if(window.BREEZE_UPSCALE&&window.BREEZE_UPSCALE.setIpadNative)
                window.BREEZE_UPSCALE.setIpadNative(window.BREEZE_IPAD);
            }catch(e){}})()
            """
            web.evaluateJavaScript(js, completionHandler: nil)
        }

        /// 首次加载时在登录页填入账号密码并提交；若已登录则无副作用。
        private func injectLogin(_ web: WKWebView) {
            let u = jsString(parent.username)
            let p = jsString(parent.password)
            let js = """
            (function(){try{
              var f=document.getElementById('loginForm'); if(!f)return;
              var u=document.getElementById('loginUser'), p=document.getElementById('loginPass');
              if(u)u.value=\(u);
              if(p)p.value=\(p);
              var a=document.getElementById('loginAuto'); if(a)a.checked=true;
              f.dispatchEvent(new Event('submit',{cancelable:true,bubbles:true}));
            }catch(e){}})()
            """
            web.evaluateJavaScript(js, completionHandler: nil)
        }

        // ---- 返回：优先让网页端关闭阅读器 / 弹窗 / 视图后退 ----
        @objc func onEdgeSwipe(_ gesture: UIScreenEdgePanGestureRecognizer) {
            if gesture.state == .ended { requestBack() }
        }

        func requestBack() {
            guard let web = web else { return }
            let js = """
            (function(){try{
              var r=document.querySelector('.reader');
              if(r){
                if(window.BREEZE_VIEWS&&typeof window.BREEZE_VIEWS.closeReader==='function'){
                  window.BREEZE_VIEWS.closeReader();
                } else {
                  var b=r.querySelector('[data-v="reader-close"]'); if(b)b.click(); else r.remove();
                }
                return 'reader';
              }
              var m=document.querySelector('.modal-mask,.reader-sheet-mask,.reader-picker-mask');
              if(m){m.remove();return 'modal';}
              if(window.BREEZE&&window.BREEZE.state&&window.BREEZE.state.view!=='home'){
                window.BREEZE.back(); return 'back';
              }
              return '';
            }catch(e){return ''}})()
            """
            web.evaluateJavaScript(js, completionHandler: nil)
        }

        // ---- WKUIDelegate：JS alert/confirm 需要实现一个空弹窗否则不显示 ----
        func webView(_ webView: WKWebView,
                     runJavaScriptAlertPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping () -> Void) {
            completionHandler()
        }

        func webView(_ webView: WKWebView,
                     runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping (Bool) -> Void) {
            completionHandler(true)
        }

        deinit { offlineTimer?.invalidate(); progressObservation?.invalidate() }
    }
}

/// JS 字符串安全转义
private func jsString(_ s: String) -> String {
    let escaped = s.replacingOccurrences(of: "\\", with: "\\\\")
        .replacingOccurrences(of: "\"", with: "\\\"")
        .replacingOccurrences(of: "\n", with: "\\n")
        .replacingOccurrences(of: "\r", with: "\\r")
    return "\"\(escaped)\""
}
