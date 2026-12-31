import Foundation

// Smoke test for LocalHTTPServer. It is compiled with LocalHTTPServer.swift on macOS in CI,
// then serves the real web build and checks status codes, MIME handling and path-traversal protection.

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("FAIL: \(message)\n".utf8))
    exit(1)
}

guard CommandLine.arguments.count >= 2 else {
    fail("usage: rmfs-http-smoke <web-root>")
}
let root = URL(fileURLWithPath: CommandLine.arguments[1])
let server = LocalHTTPServer(webRoot: root)
let port: UInt16
do {
    port = try server.start()
} catch {
    fail("server did not start: \(error)")
}
if port == 0 { fail("server returned port 0") }

let session = URLSession(configuration: .ephemeral)

func get(_ path: String) -> (status: Int, body: Data, contentType: String, error: String) {
    var result: (status: Int, body: Data, contentType: String, error: String) = (0, Data(), "", "")
    let done = DispatchSemaphore(value: 0)
    guard let url = URL(string: "http://127.0.0.1:\(port)\(path)") else { return result }
    var request = URLRequest(url: url)
    request.timeoutInterval = 10
    session.dataTask(with: request) { data, response, error in
        let http = response as? HTTPURLResponse
        result = (http?.statusCode ?? 0, data ?? Data(), http?.value(forHTTPHeaderField: "Content-Type") ?? "", error?.localizedDescription ?? "")
        done.signal()
    }.resume()
    if done.wait(timeout: .now() + 15) == .timedOut {
        result.error = "timed out"
    }
    return result
}

let index = get("/")
if index.status != 200 { fail("GET / returned \(index.status) \(index.error)") }
let html = String(data: index.body, encoding: .utf8) ?? ""
if !html.contains("<section id=\"screen-menu\"") { fail("GET / did not return the RMFS HTML shell") }
if !index.contentType.hasPrefix("text/html") { fail("GET / returned content type \(index.contentType)") }

let worker = get("/cesium/Workers/createTaskProcessorWorker.js")
if worker.status != 200 || worker.body.count < 100 { fail("GET /cesium worker returned \(worker.status) (\(worker.body.count) bytes)") }
if !worker.contentType.hasPrefix("text/javascript") { fail("worker content type was \(worker.contentType)") }

let missing = get("/definitely-not-here.txt")
if missing.status != 404 { fail("missing file returned \(missing.status), expected 404") }

let traversal = get("/..%2FInfo.plist")
if traversal.status != 403 && traversal.status != 404 { fail("path traversal returned \(traversal.status), expected 403 or 404") }
if String(data: traversal.body, encoding: .utf8)?.contains("CFBundleIdentifier") ?? false {
    fail("path traversal leaked the app Info.plist")
}

print("LocalHTTPServer smoke passed on port \(port): / -> 200 (\(index.body.count) bytes), worker -> 200, missing -> 404, traversal -> \(traversal.status)")
server.stop()
exit(0)
