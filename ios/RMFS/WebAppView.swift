import SwiftUI
import WebKit
import UIKit

/// Hosts the WKWebView that runs the RMFS web engine from the bundled local HTTP server.
struct WebAppView: UIViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let coordinator = context.coordinator
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.mediaTypesRequiringUserActionForPlayback = []
        config.applicationNameForUserAgent = "RMFS/1.0 iOS"

        let bridge = NativeBridge.shared
        config.userContentController.add(bridge, name: "rmfsNative")
        let script = WKUserScript(source: bridge.injectedScript(), injectionTime: .atDocumentStart, forMainFrameOnly: true)
        config.userContentController.addUserScript(script)

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        webView.scrollView.showsVerticalScrollIndicator = false
        webView.scrollView.showsHorizontalScrollIndicator = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.maximumZoomScale = 1
        webView.scrollView.minimumZoomScale = 1
        webView.isOpaque = false
        webView.backgroundColor = .black
        webView.allowsBackForwardNavigationGestures = false
        if #available(iOS 16.4, *) { webView.isInspectable = true }

        webView.navigationDelegate = coordinator
        webView.uiDelegate = coordinator
        bridge.webView = webView
        coordinator.webView = webView
        coordinator.start(webView: webView)
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        weak var webView: WKWebView?
        private var server: LocalHTTPServer?
        private var baseURL: URL?
        private var didFailInitialLoad = false

        func start(webView: WKWebView) {
            guard let root = Bundle.main.url(forResource: "Web", withExtension: nil) else {
                showFatal(webView, message: "The Web folder is missing from the app bundle. Run npm run build before archiving.")
                return
            }
            let srv = LocalHTTPServer(webRoot: root)
            do {
                let port = try srv.start()
                server = srv
                guard let base = URL(string: "http://127.0.0.1:\(port)/"),
                      let entry = URL(string: "http://127.0.0.1:\(port)/index.html") else {
                    showFatal(webView, message: "Could not build the local URL.")
                    return
                }
                baseURL = base
                webView.load(URLRequest(url: entry, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30))
            } catch {
                showFatal(webView, message: "Local server error: \(error.localizedDescription)")
            }
        }

        private func showFatal(_ webView: WKWebView, message: String) {
            let safe = message
                .replacingOccurrences(of: "&", with: "&amp;")
                .replacingOccurrences(of: "<", with: "&lt;")
                .replacingOccurrences(of: ">", with: "&gt;")
            let html = """
            <!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
            <style>body{margin:0;background:#04080e;color:#e6f1fb;font:15px -apple-system,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;text-align:center}
            h1{font-size:22px;margin:0 0 8px}p{color:#9db4ca;line-height:1.5;margin:0}</style></head>
            <body><div><h1>RMFS could not start</h1><p>\(safe)</p></div></body></html>
            """
            webView.loadHTMLString(html, baseURL: nil)
        }

        // MARK: Navigation policy

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }
            if url.scheme == "about" || url.scheme == "data" || url.scheme == "blob" {
                decisionHandler(.allow)
                return
            }
            let localPort: Int? = server.map { Int($0.port) }
            let isLocal = url.host == "127.0.0.1" && url.port == localPort
            if isLocal {
                decisionHandler(.allow)
                return
            }
            // External links (OpenStreetMap credits, data sources, etc.) open in the system browser.
            if navigationAction.targetFrame?.isMainFrame ?? true {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
            }
            decisionHandler(.cancel)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            // The CI simulator smoke test (and the device Console) reads this marker to confirm the shell booted.
            NSLog("RMFS_BOOT_OK %@", webView.url?.absoluteString ?? "")
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            guard !didFailInitialLoad, (error as NSError).code != NSURLErrorCancelled else { return }
            didFailInitialLoad = true
            showFatal(webView, message: "The local page did not load: \(error.localizedDescription)")
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            if let base = baseURL {
                webView.load(URLRequest(url: base.appendingPathComponent("index.html"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30))
            }
        }

        // MARK: UI delegate (JS dialogs and target=_blank)

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = navigationAction.request.url, url.scheme == "http" || url.scheme == "https" {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
            }
            return nil
        }

        func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
            let alert = UIAlertController(title: "RMFS", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
            webView.window?.rootViewController?.present(alert, animated: true)
        }

        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
            let alert = UIAlertController(title: "RMFS", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
            webView.window?.rootViewController?.present(alert, animated: true)
        }

        deinit { server?.stop() }
    }
}
