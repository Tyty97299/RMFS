import Foundation
import Darwin

/// A tiny loopback-only HTTP server (127.0.0.1, random port) that serves the bundled web engine
/// to WKWebView. CesiumJS workers cannot load from file:// URLs, so the app needs a real origin.
final class LocalHTTPServer {
    enum ServerError: LocalizedError {
        case socketFailed(String)
        case bindFailed(String)
        case listenFailed(String)
        case notRunning

        var errorDescription: String? {
            switch self {
            case .socketFailed(let detail): return "Could not create the local socket (\(detail))."
            case .bindFailed(let detail): return "Could not bind the local port (\(detail))."
            case .listenFailed(let detail): return "Could not listen on the local port (\(detail))."
            case .notRunning: return "The local server is not running."
            }
        }
    }

    private let webRoot: URL
    private let rootPath: String
    private let queue = DispatchQueue(label: "dev.rmfs.httpserver", qos: .userInitiated)
    private var serverFD: Int32 = -1
    private var running = false
    private(set) var port: UInt16 = 0

    private static let mimeTypes: [String: String] = [
        "html": "text/html; charset=utf-8",
        "htm": "text/html; charset=utf-8",
        "js": "text/javascript; charset=utf-8",
        "mjs": "text/javascript; charset=utf-8",
        "css": "text/css; charset=utf-8",
        "json": "application/json; charset=utf-8",
        "map": "application/json; charset=utf-8",
        "svg": "image/svg+xml",
        "png": "image/png",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "gif": "image/gif",
        "webp": "image/webp",
        "ico": "image/x-icon",
        "woff": "font/woff",
        "woff2": "font/woff2",
        "ttf": "font/ttf",
        "otf": "font/otf",
        "wasm": "application/wasm",
        "glb": "model/gltf-binary",
        "gltf": "model/gltf+json",
        "bin": "application/octet-stream",
        "xml": "application/xml; charset=utf-8",
        "txt": "text/plain; charset=utf-8",
        "czml": "application/json; charset=utf-8",
        "wav": "audio/wav",
        "mp3": "audio/mpeg",
    ]

    init(webRoot: URL) {
        self.webRoot = webRoot
        self.rootPath = webRoot.standardizedFileURL.path
    }

    deinit { stop() }

    /// Starts the server on an ephemeral port bound to 127.0.0.1 and returns the port.
    func start() throws -> UInt16 {
        if running { return port }
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw ServerError.socketFailed(String(cString: strerror(errno))) }

        var yes: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = 0
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))

        let bindResult = withUnsafePointer(to: &addr) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bindResult == 0 else {
            let detail = String(cString: strerror(errno))
            close(fd)
            throw ServerError.bindFailed(detail)
        }
        guard listen(fd, 64) == 0 else {
            let detail = String(cString: strerror(errno))
            close(fd)
            throw ServerError.listenFailed(detail)
        }

        var bound = sockaddr_in()
        var boundLen = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &bound) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                getsockname(fd, sockPtr, &boundLen)
            }
        }
        port = UInt16(bigEndian: bound.sin_port)
        serverFD = fd
        running = true
        queue.async { [weak self] in self?.acceptLoop() }
        return port
    }

    func stop() {
        running = false
        if serverFD >= 0 {
            shutdown(serverFD, SHUT_RDWR)
            close(serverFD)
            serverFD = -1
        }
    }

    // MARK: - Accept loop

    private func acceptLoop() {
        while running {
            var clientAddr = sockaddr_in()
            var clientLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let client = withUnsafeMutablePointer(to: &clientAddr) { pointer in
                pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    accept(serverFD, sockPtr, &clientLen)
                }
            }
            if client < 0 {
                if errno == EINTR { continue }
                break
            }
            handleClient(client)
        }
    }

    private func handleClient(_ client: Int32) {
        var one: Int32 = 1
        setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
        var timeout = timeval(tv_sec: 5, tv_usec: 0)
        setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        defer { close(client) }

        guard let request = readRequest(client) else { return }
        let lines = request.components(separatedBy: "\r\n")
        guard let requestLine = lines.first else { return }
        let parts = requestLine.split(separator: " ", maxSplits: 2).map(String.init)
        guard parts.count >= 2 else {
            sendResponse(client, status: "400 Bad Request", contentType: "text/plain; charset=utf-8", body: Data("Bad request".utf8), headOnly: false)
            return
        }
        let method = parts[0].uppercased()
        let target = parts[1]
        let headOnly = method == "HEAD"
        guard method == "GET" || method == "HEAD" else {
            sendResponse(client, status: "405 Method Not Allowed", contentType: "text/plain; charset=utf-8", body: Data("Method not allowed".utf8), headOnly: false)
            return
        }

        // Split the path from the query string and percent-decode it.
        let rawPath = String(target.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first ?? "/")
        let decoded = rawPath.removingPercentEncoding ?? rawPath
        var relative = decoded
        if relative.isEmpty || relative == "/" { relative = "/index.html" }
        if relative.hasSuffix("/") { relative += "index.html" }

        // Resolve inside the web root only (no path traversal).
        let candidate = URL(fileURLWithPath: rootPath).appendingPathComponent(String(relative.dropFirst())).standardizedFileURL
        var isDirectory: ObjCBool = false
        var fileURL = candidate
        if FileManager.default.fileExists(atPath: candidate.path, isDirectory: &isDirectory), isDirectory.boolValue {
            fileURL = candidate.appendingPathComponent("index.html")
        }
        let finalPath = fileURL.standardizedFileURL.path
        guard finalPath == rootPath || finalPath.hasPrefix(rootPath + "/") else {
            sendResponse(client, status: "403 Forbidden", contentType: "text/plain; charset=utf-8", body: Data("Forbidden".utf8), headOnly: headOnly)
            return
        }
        guard let data = try? Data(contentsOf: fileURL, options: [.mappedIfSafe]) else {
            sendResponse(client, status: "404 Not Found", contentType: "text/plain; charset=utf-8", body: Data("Not found".utf8), headOnly: headOnly)
            return
        }
        let ext = fileURL.pathExtension.lowercased()
        let mime = LocalHTTPServer.mimeTypes[ext] ?? "application/octet-stream"
        // The HTML shell must never be cached so app updates load immediately; hashed assets may be cached briefly.
        let cache = ext == "html" ? "no-cache, no-store, must-revalidate" : "public, max-age=3600"
        sendResponse(client, status: "200 OK", contentType: mime, body: data, headOnly: headOnly, cacheControl: cache)
    }

    private func readRequest(_ client: Int32) -> String? {
        var buffer = [UInt8](repeating: 0, count: 4096)
        var received = Data()
        let terminator = Data("\r\n\r\n".utf8)
        while received.count < 32_768 {
            let n = recv(client, &buffer, buffer.count, 0)
            if n <= 0 { break }
            received.append(buffer, count: n)
            if received.range(of: terminator) != nil { break }
        }
        guard received.range(of: terminator) != nil else { return nil }
        return String(data: received, encoding: .utf8)
    }

    private func sendResponse(_ client: Int32, status: String, contentType: String, body: Data, headOnly: Bool, cacheControl: String = "no-cache") {
        var header = "HTTP/1.1 \(status)\r\n"
        header += "Content-Type: \(contentType)\r\n"
        header += "Content-Length: \(body.count)\r\n"
        header += "Cache-Control: \(cacheControl)\r\n"
        header += "Accept-Ranges: none\r\n"
        header += "X-Content-Type-Options: nosniff\r\n"
        header += "Connection: close\r\n\r\n"
        var payload = Data(header.utf8)
        if !headOnly { payload.append(body) }
        payload.withUnsafeBytes { rawBuffer in
            guard let base = rawBuffer.bindMemory(to: UInt8.self).baseAddress else { return }
            var sent = 0
            let total = payload.count
            while sent < total {
                let n = send(client, base + sent, total - sent, 0)
                if n <= 0 { break }
                sent += n
            }
        }
    }
}
