// Ding Publisher.app — Native macOS shell around the local Ding Publisher server.
// Self-contained: launches Contents/Resources/src/server.mjs, manages workspace selection,
// displays the interface in a native WKWebView, and shuts down the local server on quit.
import Cocoa
import WebKit

let port = ProcessInfo.processInfo.environment["PORT"] ?? "4400"
let baseURL = URL(string: "http://127.0.0.1:\(port)")!
let bundleRes = Bundle.main.resourceURL!
let serverJS = bundleRes.appendingPathComponent("src/server.mjs").path
let defaultsKey = "DingPublisherWorkspaceRoot"
var server: Process?

func resolveWorkspaceRoot() -> String {
  let fm = FileManager.default
  if let envRoot = ProcessInfo.processInfo.environment["PUBLISHER_ROOT"], !envRoot.isEmpty {
    return envRoot
  }
  if let saved = UserDefaults.standard.string(forKey: defaultsKey), fm.fileExists(atPath: saved) {
    return saved
  }
  let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first!
  let defaultRoot = docs.appendingPathComponent("DingPublisher")
  if !fm.fileExists(atPath: defaultRoot.path) {
    try? fm.createDirectory(at: defaultRoot, withIntermediateDirectories: true)
    let sampleSrc = bundleRes.appendingPathComponent("examples/sample-episode")
    let sampleDst = defaultRoot.appendingPathComponent("sample-episode")
    if fm.fileExists(atPath: sampleSrc.path) && !fm.fileExists(atPath: sampleDst.path) {
      try? fm.copyItem(at: sampleSrc, to: sampleDst)
    }
  }
  return defaultRoot.path
}

func alive() -> Bool {
  var ok = false; let sem = DispatchSemaphore(value: 0)
  var req = URLRequest(url: baseURL.appendingPathComponent("api/episodes")); req.timeoutInterval = 1
  URLSession.shared.dataTask(with: req) { _, r, _ in ok = (r as? HTTPURLResponse)?.statusCode == 200; sem.signal() }.resume()
  _ = sem.wait(timeout: .now() + 1.5); return ok
}

func stopServer() {
  if let p = server, p.isRunning { p.terminate(); p.waitUntilExit() }
  server = nil
}

func startServer(rootPath: String, forceRestart: Bool = false) -> Bool {
  if forceRestart { stopServer() }
  if !forceRestart && alive() { return true }
  let fm = FileManager.default
  guard let node = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"].first(where: { fm.isExecutableFile(atPath: $0) }) else {
    let a = NSAlert()
    a.messageText = "Ding Publisher requires Node.js"
    a.informativeText = "Install Node.js 20+ via Homebrew (brew install node) or nodejs.org, then reopen Ding Publisher."
    a.runModal()
    return false
  }
  let p = Process()
  p.executableURL = URL(fileURLWithPath: node)
  p.arguments = [serverJS]
  var env = ProcessInfo.processInfo.environment
  env["PORT"] = port
  env["AUTOQUIT"] = "1"
  env["PUBLISHER_ROOT"] = rootPath
  p.environment = env
  let log = (NSTemporaryDirectory() as NSString).appendingPathComponent("ding-publisher.log")
  fm.createFile(atPath: log, contents: nil)
  if let fh = FileHandle(forWritingAtPath: log) { p.standardOutput = fh; p.standardError = fh }
  do { try p.run() } catch { return false }
  server = p
  for _ in 0..<40 { if alive() { return true }; Thread.sleep(forTimeInterval: 0.25) }
  return false
}

final class Delegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate {
  var window: NSWindow!
  var web: WKWebView!

  func applicationDidFinishLaunching(_ n: Notification) {
    let rootPath = resolveWorkspaceRoot()
    guard startServer(rootPath: rootPath) else { NSApp.terminate(nil); return }
    let cfg = WKWebViewConfiguration()
    cfg.preferences.setValue(true, forKey: "javaScriptCanAccessClipboard")
    web = WKWebView(frame: .zero, configuration: cfg)
    web.uiDelegate = self
    web.navigationDelegate = self
    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1180, height: 860),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered, defer: false
    )
    window.title = "Ding Publisher"
    window.contentView = web
    window.delegate = self
    window.minSize = NSSize(width: 760, height: 480)
    window.setFrameAutosaveName("DingPublisherMain")
    if !window.setFrameUsingName("DingPublisherMain") { window.center() }
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    web.load(URLRequest(url: baseURL))
    buildMenu()
  }

  func buildMenu() {
    let bar = NSMenu(); NSApp.mainMenu = bar
    func add(_ title: String, _ items: [(String, Selector, String, NSEvent.ModifierFlags)]) {
      let top = NSMenuItem(); bar.addItem(top); let m = NSMenu(title: title); top.submenu = m
      for (t, s, k, mod) in items {
        if t == "-" { m.addItem(.separator()); continue }
        let i = NSMenuItem(title: t, action: s, keyEquivalent: k); i.keyEquivalentModifierMask = mod; m.addItem(i)
      }
    }
    add("Ding Publisher", [
      ("Hide Ding Publisher", #selector(NSApplication.hide(_:)), "h", .command),
      ("-", #selector(NSObject.self.description), "", []),
      ("Quit Ding Publisher", #selector(NSApplication.terminate(_:)), "q", .command),
    ])
    add("File", [
      ("Open Workspace Folder…", #selector(chooseWorkspace), "o", .command),
    ])
    add("Edit", [
      ("Undo", Selector(("undo:")), "z", .command),
      ("Redo", Selector(("redo:")), "Z", [.command, .shift]),
      ("-", #selector(NSObject.self.description), "", []),
      ("Cut", #selector(NSText.cut(_:)), "x", .command),
      ("Copy", #selector(NSText.copy(_:)), "c", .command),
      ("Paste", #selector(NSText.paste(_:)), "v", .command),
      ("Select All", #selector(NSText.selectAll(_:)), "a", .command),
    ])
    add("View", [("Reload", #selector(reload), "r", .command)])
    add("Window", [("Minimize", #selector(NSWindow.miniaturize(_:)), "m", .command), ("Close", #selector(NSWindow.performClose(_:)), "w", .command)])
    for i in bar.items {
      for s in i.submenu?.items ?? [] where s.action == #selector(reload) || s.action == #selector(chooseWorkspace) {
        s.target = self
      }
    }
  }

  @objc func reload() { web.reload() }

  @objc func chooseWorkspace() {
    let panel = NSOpenPanel()
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    panel.allowsMultipleSelection = false
    panel.prompt = "Select Workspace"
    if panel.runModal() == .OK, let dir = panel.url?.path {
      UserDefaults.standard.set(dir, forKey: defaultsKey)
      if startServer(rootPath: dir, forceRestart: true) {
        web.load(URLRequest(url: baseURL))
      }
    }
  }

  func webView(_ v: WKWebView, createWebViewWith cfg: WKWebViewConfiguration, for act: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let u = act.request.url { NSWorkspace.shared.open(u) }
    return nil
  }
  func webView(_ v: WKWebView, decidePolicyFor act: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if let u = act.request.url, u.host != "127.0.0.1" && u.host != "localhost" && u.scheme != "about" {
      NSWorkspace.shared.open(u); decisionHandler(.cancel); return
    }
    decisionHandler(.allow)
  }
  func windowWillClose(_ n: Notification) { NSApp.terminate(nil) }
  func applicationWillTerminate(_ n: Notification) { stopServer() }
}

let app = NSApplication.shared; app.setActivationPolicy(.regular)
let d = Delegate(); app.delegate = d; app.run()
