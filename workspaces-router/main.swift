// WorkSpaces Router
//
// Amazon WorkSpaces signs in through the browser, which hands the result back
// with a workspaces:// link. macOS gives that link to any one running
// WorkSpaces instance, so with two clients open it can land in the wrong one.
// This app registers as the workspaces:// handler instead and forwards each
// sign-in link to the instance that is actually waiting for it.
//
//   --status              list running clients and what the router sees
//   --dry-run <url>       show where a link would go, without sending it
//   --install             make this app the workspaces:// handler
//   --uninstall           give workspaces:// back to the WorkSpaces client

import AppKit

let clientBundleID = "com.amazon.workspaces"
let scheme = "workspaces"
let home = FileManager.default.homeDirectoryForCurrentUser
let labelsFile = home.appendingPathComponent(".config/workspaces-router/labels.json")
let routerLog = home.appendingPathComponent("Library/Logs/workspaces-router.log")

struct Client {
    let app: NSRunningApplication
    var pid: pid_t { app.processIdentifier }
    var logPath: String?
    var regCode: String?
    var lastScreen: String?
    var waitingForSignIn = false
}

func note(_ message: String) {
    let line = "\(ISO8601DateFormatter().string(from: Date())) \(message)\n"
    FileHandle.standardError.write(line.data(using: .utf8)!)
    if let handle = try? FileHandle(forWritingTo: routerLog) {
        handle.seekToEndOfFile()
        handle.write(line.data(using: .utf8)!)
        try? handle.close()
    } else {
        try? line.write(to: routerLog, atomically: true, encoding: .utf8)
    }
}

func run(_ tool: String, _ args: [String]) -> String {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: tool)
    process.arguments = args
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = FileHandle.nullDevice
    do { try process.run() } catch { return "" }
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    return String(decoding: data, as: UTF8.self)
}

/// Each client keeps its own log open; that log says which registration it
/// is using and which screen it is on.
func inspect(_ app: NSRunningApplication) -> Client {
    var client = Client(app: app)
    let open = run("/usr/sbin/lsof", ["-p", "\(app.processIdentifier)", "-Fn"])
    client.logPath = open.split(separator: "\n")
        .map { String($0.dropFirst()) }
        .first { $0.contains("/logs/WorkSpacesClient_") && $0.hasSuffix(".log") }
    guard let path = client.logPath,
          let data = FileManager.default.contents(atPath: path) else { return client }

    var signInAnswered = false
    for line in String(decoding: data, as: UTF8.self).split(separator: "\n") {
        if let range = line.range(of: "Resolving region for: ") {
            client.regCode = line[range.upperBound...].trimmingCharacters(in: .whitespaces)
        } else if let range = line.range(of: "Navigating to Use Case ") {
            client.lastScreen = line[range.upperBound...].split(separator: ".").last.map(String.init)
            signInAnswered = false
        } else if line.contains("Authenticate Request") {
            signInAnswered = true
        }
    }
    client.waitingForSignIn = client.lastScreen == "SSOAuthenticationPresenter" && !signInAnswered
    return client
}

func runningClients() -> [Client] {
    NSRunningApplication.runningApplications(withBundleIdentifier: clientBundleID)
        .filter { !$0.isTerminated }
        .map(inspect)
}

func labels() -> [String: String] {
    guard let data = try? Data(contentsOf: labelsFile),
          let map = try? JSONDecoder().decode([String: String].self, from: data) else { return [:] }
    return Dictionary(map.map { ($0.key.lowercased(), $0.value) }, uniquingKeysWith: { first, _ in first })
}

func describe(_ client: Client) -> String {
    let code = client.regCode ?? "unknown registration"
    return labels()[code.lowercased()] ?? code
}

/// workspaces://[user]@[registration code]/?query
func registrationCode(in url: String) -> String? {
    guard let start = url.range(of: "://")?.upperBound else { return nil }
    let authority = url[start...].prefix { $0 != "/" && $0 != "?" }
    guard let at = authority.lastIndex(of: "@") else { return nil }
    let code = authority[authority.index(after: at)...]
    return code.isEmpty ? nil : (code.removingPercentEncoding ?? String(code))
}

func isSignInCallback(_ url: String) -> Bool { url.contains("SsoAuthCode=") }

/// Never write the sign-in code to the router's log.
func redacted(_ url: String) -> String {
    url.split(separator: "?", maxSplits: 1).first.map { "\($0)?…" } ?? url
}

enum Route {
    case newInstance
    case deliver(Client, String)
    case ask([Client], String)
}

func decide(_ url: String, among clients: [Client]) -> Route {
    guard isSignInCallback(url) else { return .newInstance }
    if clients.isEmpty { return .newInstance }

    var candidates = clients.filter(\.waitingForSignIn)
    if let code = registrationCode(in: url) {
        let named = clients.filter { $0.regCode?.lowercased() == code.lowercased() }
        if named.count == 1 { return .deliver(named[0], "link names its registration") }
        if !named.isEmpty { candidates = named.filter(\.waitingForSignIn) }
    }
    if candidates.count == 1 { return .deliver(candidates[0], "only client waiting for sign-in") }
    if candidates.isEmpty {
        if clients.count == 1 { return .deliver(clients[0], "only client running") }
        return .ask(clients, "no client is waiting for sign-in")
    }
    return .ask(candidates, "\(candidates.count) clients are waiting for sign-in")
}

func deliver(_ url: String, to client: Client) -> String? {
    let fourCC: UInt32 = 0x4755_524C  // 'GURL': the standard "open this URL" Apple Event
    let event = NSAppleEventDescriptor(
        eventClass: fourCC, eventID: fourCC,
        targetDescriptor: NSAppleEventDescriptor(processIdentifier: client.pid),
        returnID: AEReturnID(kAutoGenerateReturnID),
        transactionID: AETransactionID(kAnyTransactionID))
    event.setParam(NSAppleEventDescriptor(string: url), forKeyword: keyDirectObject)
    do {
        _ = try event.sendEvent(options: [.waitForReply], timeout: 10)
    } catch let error as NSError where error.code == -1712 {
        // The client took the link but was slow to acknowledge it.
    } catch {
        return error.localizedDescription
    }
    client.app.activate(options: [.activateAllWindows])
    return nil
}

func clientAppURL() -> URL? {
    NSWorkspace.shared.urlForApplication(withBundleIdentifier: clientBundleID)
}

func printStatus(_ clients: [Client]) {
    if clients.isEmpty { print("No WorkSpaces clients running.") }
    for client in clients {
        print("pid \(client.pid)  \(describe(client))  screen=\(client.lastScreen ?? "?")"
            + "  waitingForSignIn=\(client.waitingForSignIn)")
    }
}

func setHandler(_ appURL: URL) {
    _ = run("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
        ["-f", appURL.path])
    let done = DispatchSemaphore(value: 0)
    NSWorkspace.shared.setDefaultApplication(at: appURL, toOpenURLsWithScheme: scheme) { error in
        if let error { print("Failed: \(error.localizedDescription)") }
        done.signal()
    }
    done.wait()
    let now = NSWorkspace.shared.urlForApplication(toOpen: URL(string: "\(scheme)://x")!)
    print("\(scheme):// now opens with \(now?.path ?? "nothing")")
}

final class Router: NSObject, NSApplicationDelegate {
    var handled = false

    func applicationWillFinishLaunching(_ notification: Notification) {
        NSAppleEventManager.shared().setEventHandler(
            self, andSelector: #selector(handle(_:reply:)),
            forEventClass: 0x4755_524C, andEventID: 0x4755_524C)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let args = CommandLine.arguments
        if let flag = args.firstIndex(of: "--send"), args.count > flag + 2,
           let pid = pid_t(args[flag + 1]) {
            // Test hook: deliver a link to one specific client.
            handled = true
            let target = runningClients().first { $0.pid == pid }
            let failure = target.map { deliver(args[flag + 2], to: $0) } ?? "no client with pid \(pid)"
            note("--send to pid \(pid): \(failure ?? "delivered")")
            NSApp.terminate(nil)
        }
        // Opened without a link: nothing to do.
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
            if !self.handled { NSApp.terminate(nil) }
        }
    }

    @objc func handle(_ event: NSAppleEventDescriptor, reply: NSAppleEventDescriptor) {
        handled = true
        guard let url = event.paramDescriptor(forKeyword: keyDirectObject)?.stringValue else {
            NSApp.terminate(nil)
            return
        }
        route(url)
    }

    func route(_ url: String) {
        let clients = runningClients()
        switch decide(url, among: clients) {
        case .newInstance:
            note("\(redacted(url)) -> new client")
            guard let app = clientAppURL(), let parsed = URL(string: url) else {
                return fail("The WorkSpaces client could not be found.")
            }
            let config = NSWorkspace.OpenConfiguration()
            config.createsNewApplicationInstance = true
            NSWorkspace.shared.open([parsed], withApplicationAt: app, configuration: config) { _, _ in
                DispatchQueue.main.async { NSApp.terminate(nil) }
            }
        case .deliver(let client, let why):
            send(url, to: client, why: why)
        case .ask(let choices, let why):
            note("\(redacted(url)) -> asking (\(why))")
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.messageText = "Which WorkSpaces window is this sign-in for?"
            alert.informativeText = "The router could not tell on its own: \(why)."
            for choice in choices.prefix(3) { alert.addButton(withTitle: describe(choice)) }
            alert.addButton(withTitle: "Cancel")
            let index = alert.runModal().rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
            if index >= 0 && index < min(choices.count, 3) {
                send(url, to: choices[index], why: "chosen by hand")
            } else {
                NSApp.terminate(nil)
            }
        }
    }

    func send(_ url: String, to client: Client, why: String) {
        if let failure = deliver(url, to: client) {
            note("\(redacted(url)) -> pid \(client.pid) \(describe(client)) FAILED: \(failure)")
            return fail("Could not pass the sign-in to \(describe(client)): \(failure)")
        }
        note("\(redacted(url)) -> pid \(client.pid) \(describe(client)) (\(why))")
        NSApp.terminate(nil)
    }

    func fail(_ message: String) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "WorkSpaces Router"
        alert.informativeText = message
        alert.runModal()
        NSApp.terminate(nil)
    }
}

let arguments = CommandLine.arguments
if arguments.contains("--status") {
    printStatus(runningClients())
} else if let flag = arguments.firstIndex(of: "--dry-run"), arguments.count > flag + 1 {
    let clients = runningClients()
    printStatus(clients)
    switch decide(arguments[flag + 1], among: clients) {
    case .newInstance: print("-> would open a new client")
    case .deliver(let client, let why): print("-> would deliver to pid \(client.pid) \(describe(client)) (\(why))")
    case .ask(let choices, let why): print("-> would ask: \(choices.map(describe)) (\(why))")
    }
} else if arguments.contains("--install") {
    setHandler(Bundle.main.bundleURL)
} else if arguments.contains("--uninstall") {
    if let client = clientAppURL() { setHandler(client) }
} else {
    let app = NSApplication.shared
    let router = Router()
    app.delegate = router
    app.run()
}
