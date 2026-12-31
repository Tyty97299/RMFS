import Foundation
import WebKit
import UIKit
import UserNotifications

/// Handles messages from the web engine through the `rmfsNative` script message handler.
/// Actions: haptic, speak, stopSpeak, storeSet, orientation, keepAwake, statusBar, exit, openUrl, notify, fetch.
final class NativeBridge: NSObject, WKScriptMessageHandler {
    static let shared = NativeBridge()

    weak var webView: WKWebView?
    private let storePrefix = "rmfs."
    private let fetchSession: URLSession

    private override init() {
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 12
        config.timeoutIntervalForResource = 15
        config.httpAdditionalHeaders = ["Accept": "application/json", "User-Agent": "RMFS/1.0 iOS"]
        fetchSession = URLSession(configuration: config)
        super.init()
    }

    // MARK: - Injected bootstrap

    /// Builds the script that runs before the page loads and exposes persisted state to JS.
    func injectedScript() -> String {
        var storage: [String: String] = [:]
        for (key, value) in UserDefaults.standard.dictionaryRepresentation() {
            if key.hasPrefix(storePrefix), let string = value as? String {
                storage[key] = string
            }
        }
        let version = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "1.0.0"
        let payload: [String: Any] = [
            "platform": "ios",
            "version": version,
            "storage": storage,
        ]
        var json = "{\"platform\":\"ios\",\"version\":\"1.0.0\",\"storage\":{}}"
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
           let text = String(data: data, encoding: .utf8) {
            json = text
                .replacingOccurrences(of: "\u{2028}", with: "\\u2028")
                .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        }
        return "window.__RMFS_NATIVE__ = \(json);"
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "rmfsNative",
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }

        switch action {
        case "haptic":
            let kind = body["kind"] as? String ?? "light"
            DispatchQueue.main.async { HapticsManager.play(kind) }

        case "speak":
            if let text = body["text"] as? String { SpeechManager.shared.speak(text) }

        case "stopSpeak":
            SpeechManager.shared.stop()

        case "storeSet":
            if let key = body["key"] as? String {
                let fullKey = key.hasPrefix(storePrefix) ? key : storePrefix + key
                if let value = body["value"] as? String {
                    UserDefaults.standard.set(value, forKey: fullKey)
                } else if let value = body["value"] {
                    UserDefaults.standard.set("\(value)", forKey: fullKey)
                }
            }

        case "fetch":
            if let id = body["id"] as? String, let url = body["url"] as? String {
                let timeoutMs = (body["timeoutMs"] as? Double) ?? 9000
                handleFetch(id: id, urlString: url, timeoutMs: timeoutMs)
            }

        case "orientation":
            let mode = body["mode"] as? String ?? "portrait"
            let mask: UIInterfaceOrientationMask
            switch mode {
            case "landscape": mask = .landscape
            case "portrait": mask = .portrait
            default: mask = .allButUpsideDown
            }
            DispatchQueue.main.async { SceneDelegate.applyOrientation(mask) }

        case "keepAwake":
            let on = (body["on"] as? Bool) ?? false
            DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = on }

        case "statusBar":
            // The simulator is always full-screen with the status bar hidden.
            break

        case "openUrl":
            if let string = body["url"] as? String, let url = URL(string: string), let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" {
                DispatchQueue.main.async { UIApplication.shared.open(url, options: [:], completionHandler: nil) }
            }

        case "notify":
            let title = body["title"] as? String ?? "RMFS"
            let text = body["body"] as? String ?? ""
            postLocalNotification(title: title, text: text)

        case "exit":
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { exit(0) }

        default:
            break
        }
    }

    // MARK: - Native URLSession fetch (weather API without CORS)

    private func handleFetch(id: String, urlString: String, timeoutMs: Double) {
        guard let url = URL(string: urlString),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else {
            DispatchQueue.main.async { [weak self] in self?.replyFetch(id: id, ok: false, status: 0, body: "") }
            return
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: max(2.0, timeoutMs / 1000.0))
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("RMFS/1.0 iOS", forHTTPHeaderField: "User-Agent")
        fetchSession.dataTask(with: request) { [weak self] data, response, error in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let ok = error == nil && status >= 200 && status < 300
            var text = ""
            if let data = data {
                let limited = data.prefix(2_000_000)
                text = String(data: limited, encoding: .utf8) ?? ""
            }
            DispatchQueue.main.async {
                self?.replyFetch(id: id, ok: ok, status: status, body: text)
            }
        }.resume()
    }

    private func replyFetch(id: String, ok: Bool, status: Int, body: String) {
        guard let webView = webView else { return }
        let js = "window.__RMFS_NATIVE_FETCH__ && window.__RMFS_NATIVE_FETCH__(\(jsString(id)), \(ok ? "true" : "false"), \(status), \(jsString(body)));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    /// JSON-encodes a Swift string into a safe JavaScript string literal.
    private func jsString(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value], options: []),
              let wrapped = String(data: data, encoding: .utf8),
              wrapped.count >= 2 else { return "\"\"" }
        let inner = String(wrapped.dropFirst().dropLast())
        return inner
            .replacingOccurrences(of: "\u{2028}", with: "\\u2028")
            .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
    }

    // MARK: - Local notifications

    private func postLocalNotification(title: String, text: String) {
        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
            guard granted else { return }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = text
            let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
            center.add(request, withCompletionHandler: nil)
        }
    }
}
