// Hue Relay menu bar app: runs `hue-relay run --status` and shows its state.
import AppKit
import ServiceManagement
import WebKit

struct BridgeStatus: Decodable {
    let ip: String
    let fps: Int
}

struct RelayStatus: Decodable {
    let fps: Int
    let bridges: [BridgeStatus]?
    let dmx_age: Double?
    let universes: [Int]
    let universe: Int
    let lights: Int
    let bridge: String
    let demo: Bool?
}

enum RelayState: Equatable {
    case stopped, starting, noBridges, connecting, waitingForDMX, wrongUniverse([Int]), live(Int), failed(String), demo

    var title: String {
        switch self {
        case .stopped: return "Stopped"
        case .starting: return "Starting…"
        case .noBridges: return "No bridges"
        case .connecting: return "Connecting to bridge…"
        case .waitingForDMX: return "Waiting for Lightkey"
        case .wrongUniverse(let seen): return "Wrong universe (receiving \(seen.map(String.init).joined(separator: ", ")))"
        case .live(let fps): return "Live · \(fps) fps"
        case .demo: return "Demo Mode · pretend lights"
        case .failed(let message): return message
        }
    }

    var symbol: String {
        switch self {
        case .live: return "lightbulb.fill"
        case .demo: return "sparkles"
        case .stopped, .noBridges: return "lightbulb.slash"
        case .failed, .wrongUniverse: return "exclamationmark.triangle"
        default: return "lightbulb"
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate, WKNavigationDelegate {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let menu = NSMenu()
    private let stateRow = NSMenuItem()
    private let detailRow = NSMenuItem()
    private let toggleRow = NSMenuItem()
    private let loginRow = NSMenuItem()
    private let demoRow = NSMenuItem()
    private let demoMenuRow = NSMenuItem()
    private var demo = false        // not remembered: the app always starts on the real lights
    private var switching = false   // stopping the relay on purpose, start it again straight away

    private let relayExe: URL
    private let supportDir = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/Hue Relay")
    private var configURL: URL { supportDir.appendingPathComponent("hue-relay.toml") }
    private let logURL = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Logs/hue-relay.log")

    private var process: Process?
    private var wantRunning = true
    private var restartDelay: TimeInterval = 1
    private var stdoutBuffer = Data()
    private var lastStatus: (RelayStatus, Date)?
    private var lastWarning: String?
    private var state: RelayState = .stopped { didSet { if state != oldValue { refresh() } } }
    private var timer: Timer?
    private var dashboard: NSWindow?
    private var webView: WKWebView?
    private let dashboardURL = URL(string: "http://127.0.0.1:4480/")!

    override init() {
        // Packaged app: the relay is bundled in Resources. Developer build: fall back to the project's venv.
        let bundled = Bundle.main.resourceURL!.appendingPathComponent("relay/hue-relay")
        if FileManager.default.isExecutableFile(atPath: bundled.path) {
            relayExe = bundled
        } else {
            let project = Bundle.main.object(forInfoDictionaryKey: "HRProjectDir") as? String ?? ""
            relayExe = URL(fileURLWithPath: project).appendingPathComponent(".venv/bin/hue-relay")
        }
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        stateRow.isEnabled = false
        detailRow.isEnabled = false
        toggleRow.target = self
        toggleRow.action = #selector(toggleRelay)
        loginRow.target = self
        loginRow.action = #selector(toggleLogin)
        for row in [demoRow, demoMenuRow] {
            row.title = "Demo Mode"
            row.target = self
            row.action = #selector(toggleDemo)
        }

        menu.addItem(stateRow)
        menu.addItem(detailRow)
        menu.addItem(.separator())
        menu.addItem(withTitle: "Open Dashboard", action: #selector(openDashboard), keyEquivalent: "d").target = self
        menu.addItem(.separator())
        menu.addItem(toggleRow)
        menu.addItem(withTitle: "Restart Relay", action: #selector(restartRelay), keyEquivalent: "r").target = self
        menu.addItem(demoRow)
        menu.addItem(.separator())
        menu.addItem(withTitle: "Show Log", action: #selector(showLog), keyEquivalent: "l").target = self
        menu.addItem(loginRow)
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Hue Relay", action: #selector(quit), keyEquivalent: "q").target = self
        menu.delegate = self
        item.menu = menu

        NSApp.mainMenu = makeMainMenu()
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.evaluate() }
        refresh()
        startRelay()
        if !launchedAtLogin { openDashboard() }
    }

    private var launchedAtLogin: Bool {
        let event = NSAppleEventManager.shared().currentAppleEvent
        return event?.eventID == kAEOpenApplication
            && event?.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { openDashboard() }
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    private func makeMainMenu() -> NSMenu {
        let main = NSMenu()
        func submenu(_ title: String, _ items: [NSMenuItem]) {
            let holder = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            let m = NSMenu(title: title)
            items.forEach(m.addItem)
            holder.submenu = m
            main.addItem(holder)
        }
        func item(_ t: String, _ a: Selector?, _ k: String, _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: k)
            i.keyEquivalentModifierMask = mods
            return i
        }
        let dash = item("Dashboard", #selector(openDashboard), "0"); dash.target = self
        let restart = item("Restart Relay", #selector(restartRelay), "r"); restart.target = self
        let log = item("Show Log", #selector(showLog), "l"); log.target = self
        let quitItem = item("Quit Hue Relay", #selector(quit), "q"); quitItem.target = self
        submenu("Hue Relay", [
            item("About Hue Relay", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""),
            .separator(), restart, demoMenuRow, log, .separator(),
            item("Hide Hue Relay", #selector(NSApplication.hide(_:)), "h"),
            item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            .separator(), quitItem])
        submenu("Edit", [
            item("Undo", Selector(("undo:")), "z"), item("Redo", Selector(("redo:")), "z", [.command, .shift]),
            .separator(),
            item("Cut", #selector(NSText.cut(_:)), "x"), item("Copy", #selector(NSText.copy(_:)), "c"),
            item("Paste", #selector(NSText.paste(_:)), "v"), item("Select All", #selector(NSText.selectAll(_:)), "a")])
        let reload = item("Reload", #selector(reloadDashboard), "r", [.command, .shift]); reload.target = self
        submenu("View", [reload])
        submenu("Window", [
            dash,
            item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
            item("Close", #selector(NSWindow.performClose(_:)), "w")])
        return main
    }

    @objc private func reloadDashboard() { webView?.reload() }

    func applicationWillTerminate(_ notification: Notification) {
        wantRunning = false
        stopProcess(wait: true)
    }

    func menuWillOpen(_ menu: NSMenu) { refresh() }

    // MARK: process

    private func startRelay() {
        wantRunning = true
        guard process == nil else { return }
        guard FileManager.default.isExecutableFile(atPath: relayExe.path) else {
            state = .failed("Relay not found")
            return
        }
        try? FileManager.default.createDirectory(at: supportDir, withIntermediateDirectories: true)
        let p = Process()
        p.executableURL = relayExe
        p.arguments = ["-c", configURL.path, demo ? "demo" : "run", "--status"]
        p.currentDirectoryURL = supportDir
        var env = ProcessInfo.processInfo.environment
        env["PYTHONUNBUFFERED"] = "1"
        env["HUE_RELAY_APP"] = "1"  // lets the dashboard switch between demo and normal mode
        p.environment = env

        let out = Pipe(), err = Pipe()
        p.standardOutput = out
        p.standardError = err
        out.fileHandleForReading.readabilityHandler = { [weak self] h in
            let data = h.availableData
            DispatchQueue.main.async { self?.consumeStdout(data) }
        }
        err.fileHandleForReading.readabilityHandler = { [weak self] h in
            let data = h.availableData
            DispatchQueue.main.async { self?.consumeStderr(data) }
        }
        p.terminationHandler = { [weak self] proc in
            DispatchQueue.main.async { self?.processEnded(proc) }
        }
        do {
            try p.run()
            process = p
            lastStatus = nil
            lastWarning = nil
            state = .starting
            appendLog("--- relay started (pid \(p.processIdentifier)) ---\n")
        } catch {
            state = .failed("Could not start relay")
        }
    }

    private func stopProcess(wait: Bool) {
        guard let p = process, p.isRunning else { return }
        p.terminate()  // SIGTERM: hue-relay hands the area back to the bridge before exiting
        if wait {
            let deadline = Date().addingTimeInterval(3)
            while p.isRunning && Date() < deadline { usleep(50_000) }
            if p.isRunning { kill(p.processIdentifier, SIGKILL) }
        }
    }

    private func processEnded(_ p: Process) {
        guard p === process else { return }
        (p.standardOutput as? Pipe)?.fileHandleForReading.readabilityHandler = nil
        (p.standardError as? Pipe)?.fileHandleForReading.readabilityHandler = nil
        process = nil
        lastStatus = nil
        appendLog("--- relay exited (\(p.terminationStatus)) ---\n")
        guard wantRunning else {
            state = .stopped
            return
        }
        // 75: restart (bridges or inputs changed); 76 / 77: restart as the demo / on the real lights.
        if switching || [75, 76, 77].contains(p.terminationStatus) {
            if p.terminationStatus == 76 { demo = true }
            if p.terminationStatus == 77 { demo = false }
            switching = false
            restartDelay = 1
            startRelay()
            refresh()
            return
        }
        state = .failed(lastWarning ?? "Relay stopped unexpectedly")
        let delay = restartDelay
        restartDelay = min(restartDelay * 2, 30)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, self.wantRunning, self.process == nil else { return }
            self.startRelay()
        }
    }

    private func consumeStdout(_ data: Data) {
        stdoutBuffer.append(data)
        while let nl = stdoutBuffer.firstIndex(of: 0x0A) {
            let line = String(decoding: stdoutBuffer[..<nl], as: UTF8.self)
            stdoutBuffer.removeSubrange(...nl)
            if line.hasPrefix("@status "),
               let status = try? JSONDecoder().decode(RelayStatus.self, from: Data(line.dropFirst(8).utf8)) {
                lastStatus = (status, Date())
                if status.fps > 0 { restartDelay = 1 }
                evaluate()
            } else {
                appendLog(line + "\n")
            }
        }
    }

    private func consumeStderr(_ data: Data) {
        guard !data.isEmpty else { return }
        appendLog(String(decoding: data, as: UTF8.self))
        for line in String(decoding: data, as: UTF8.self).split(separator: "\n") {
            if line.contains("WARNING") || line.contains("error:") {
                lastWarning = Self.shortWarning(String(line))
            } else if line.contains("streaming to bridge") {
                lastWarning = nil
            }
        }
    }

    private static func shortWarning(_ line: String) -> String {
        if line.contains("cannot reach bridge") || line.contains("stream interrupted") { return "Bridge unreachable" }
        if line.contains("already running") { return "Already running" }
        if line.contains("missing bridge details") { return "Not paired" }
        if line.contains("Address already in use") { return "DMX port in use" }
        return "Relay error"
    }

    // MARK: state

    private func evaluate() {
        guard process != nil else { return }
        guard let (s, at) = lastStatus, Date().timeIntervalSince(at) < 3 else {
            state = lastWarning.map { .failed($0) } ?? .starting
            return
        }
        if s.demo == true { state = .demo; return }
        let down = (s.bridges ?? []).filter { $0.fps == 0 }
        if s.lights == 0 && (s.bridges ?? []).isEmpty {
            state = .noBridges
        } else if s.fps == 0, let first = down.first, down.count < (s.bridges?.count ?? 0) {
            state = .failed("Bridge \(first.ip) not streaming")
        } else if s.fps == 0 {
            state = lastWarning.map { .failed($0) } ?? .connecting
        } else if !s.universes.isEmpty && !s.universes.contains(s.universe) {
            state = .wrongUniverse(s.universes)
        } else if s.dmx_age == nil || s.dmx_age! > 5 {
            state = .waitingForDMX
        } else {
            state = .live(s.fps)
        }
    }

    private func refresh() {
        let image = NSImage(systemSymbolName: state.symbol, accessibilityDescription: "Hue Relay")
        image?.isTemplate = true
        item.button?.image = image

        stateRow.title = state.title
        if let (s, _) = lastStatus, s.lights > 0 {
            let count = s.bridges?.count ?? 1
            let where_ = count > 1 ? "\(count) bridges" : s.bridge
            detailRow.title = "\(s.lights) \(s.lights == 1 ? "light" : "lights") · Universe \(s.universe) · \(where_)"
            detailRow.isHidden = false
        } else {
            detailRow.isHidden = true
        }
        toggleRow.title = process == nil ? "Start Relay" : "Stop Relay"
        demoRow.state = demo ? .on : .off
        demoMenuRow.state = demo ? .on : .off
        loginRow.title = "Start at Login"
        loginRow.state = SMAppService.mainApp.status == .enabled ? .on : .off
    }

    // MARK: actions

    @objc private func toggleRelay() {
        if process == nil {
            restartDelay = 1
            startRelay()
        } else {
            wantRunning = false
            stopProcess(wait: false)
        }
        refresh()
    }

    @objc private func restartRelay() {
        restartDelay = 1
        if process == nil { startRelay(); return }
        wantRunning = true
        switching = true
        stopProcess(wait: true)  // processEnded restarts it
    }

    @objc private func toggleDemo() {
        demo.toggle()
        refresh()
        restartRelay()
    }

    @objc private func toggleLogin() {
        do {
            if SMAppService.mainApp.status == .enabled {
                try SMAppService.mainApp.unregister()
            } else {
                try SMAppService.mainApp.register()
            }
        } catch {
            let alert = NSAlert()
            alert.messageText = "Couldn't change Start at Login"
            alert.informativeText = error.localizedDescription
            alert.runModal()
        }
        refresh()
    }

    @objc private func showLog() {
        if !FileManager.default.fileExists(atPath: logURL.path) { appendLog("") }
        NSWorkspace.shared.open(logURL)
    }

    @objc private func quit() { NSApp.terminate(nil) }

    @objc private func openDashboard() {
        if dashboard == nil {
            let web = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
            web.navigationDelegate = self
            web.setValue(false, forKey: "drawsBackground")
            let win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 780),
                               styleMask: [.titled, .closable, .miniaturizable, .resizable],
                               backing: .buffered, defer: false)
            win.title = "Hue Relay"
            win.titlebarAppearsTransparent = true
            win.titleVisibility = .hidden  // the page's own toolbar shows the name
            win.appearance = NSAppearance(named: .darkAqua)
            win.backgroundColor = NSColor(red: 0.039, green: 0.039, blue: 0.047, alpha: 1)
            win.minSize = NSSize(width: 720, height: 480)
            win.isReleasedWhenClosed = false
            win.contentView = web
            win.setFrameAutosaveName("HueRelayDashboard")
            if !win.setFrameUsingName("HueRelayDashboard") { win.center() }
            dashboard = win
            webView = web
            web.load(URLRequest(url: dashboardURL))
        } else if webView?.url == nil {
            webView?.load(URLRequest(url: dashboardURL))
        }
        NSApp.activate(ignoringOtherApps: true)
        dashboard?.makeKeyAndOrderFront(nil)
    }

    // The relay may still be starting: keep retrying until the page loads.
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self, weak webView] in
            guard let self, let webView, self.dashboard?.isVisible == true else { return }
            webView.load(URLRequest(url: self.dashboardURL))
        }
    }

    private func appendLog(_ text: String) {
        // Keep the log small: past 2 MB it moves to hue-relay.old.log and starts fresh.
        if let size = (try? FileManager.default.attributesOfItem(atPath: logURL.path))?[.size] as? Int, size > 2_000_000 {
            let old = logURL.deletingLastPathComponent().appendingPathComponent("hue-relay.old.log")
            try? FileManager.default.removeItem(at: old)
            try? FileManager.default.moveItem(at: logURL, to: old)
        }
        let data = Data(text.utf8)
        if let h = try? FileHandle(forWritingTo: logURL) {
            h.seekToEndOfFile()
            h.write(data)
            try? h.close()
        } else {
            try? data.write(to: logURL)
        }
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
