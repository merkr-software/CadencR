// cadencr-bench-native: the bench's only native side. One JSON command per
// stdin line, one JSON answer per stdout line (same "id"). Needs Accessibility
// for key posts; never Screen Recording.
//
// Keys go to the measured app's pid (CGEventPostToPid), and only while it is
// the frontmost app: a key can never reach another application.
import AppKit
import CoreGraphics
import Darwin
import Foundation

func nowMs() -> Double {
    var ts = timespec()
    clock_gettime(CLOCK_REALTIME, &ts)
    return Double(ts.tv_sec) * 1000 + Double(ts.tv_nsec) / 1_000_000
}

func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object),
          let line = String(data: data, encoding: .utf8) else { return }
    FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
}

func frontmostPid() -> Int32? {
    NSWorkspace.shared.frontmostApplication?.processIdentifier
}

// MARK: keys

let keyCodes: [Character: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11,
    "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21,
    "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35,
    "l": 37, "j": 38, "k": 40, "n": 45, "m": 46, " ": 49, ":": 41, "-": 27, ".": 47,
]
let namedKeys: [String: CGKeyCode] = [
    "enter": 36, "tab": 48, "space": 49, "delete": 51, "escape": 53,
    "left": 123, "right": 124, "down": 125, "up": 126, "pageup": 116, "pagedown": 121,
    "end": 119, "home": 115,
]

struct Combo {
    let flags: CGEventFlags
    let code: CGKeyCode
    let text: String?
}

func parseCombo(_ raw: String) -> Combo? {
    var parts = raw.lowercased().split(separator: "+").map(String.init)
    guard let key = parts.popLast() else { return nil }
    var flags: CGEventFlags = []
    for part in parts {
        switch part {
        case "cmd": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "alt": flags.insert(.maskAlternate)
        case "ctrl": flags.insert(.maskControl)
        default: return nil
        }
    }
    if let code = namedKeys[key] { return Combo(flags: flags, code: code, text: nil) }
    if key.count == 1, let char = key.first, let code = keyCodes[char] {
        return Combo(flags: flags, code: code, text: String(char))
    }
    return nil
}

/// The physical key of an ASCII character, with the character itself attached
/// so the text is right on any keyboard layout.
func comboForCharacter(_ char: Character) -> Combo {
    let lower = Character(char.lowercased())
    let code = keyCodes[lower] ?? 0
    let flags: CGEventFlags = char.isUppercase ? .maskShift : []
    return Combo(flags: flags, code: code, text: String(char))
}

func post(_ combo: Combo, to pid: Int32) {
    let source = CGEventSource(stateID: .hidSystemState)
    for down in [true, false] {
        guard let event = CGEvent(keyboardEventSource: source, virtualKey: combo.code, keyDown: down)
        else { continue }
        event.flags = combo.flags
        if let text = combo.text, combo.flags.isDisjoint(with: [.maskCommand, .maskControl]) {
            let units = Array(text.utf16)
            event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        }
        event.postToPid(pid)
    }
}

/// Posts only while `pid` is frontmost. Returns the post time, or nil when skipped.
func guardedPost(_ combo: Combo, to pid: Int32) -> Double? {
    guard frontmostPid() == pid else { return nil }
    let t = nowMs()
    post(combo, to: pid)
    return t
}

// MARK: probe loop (A1-A3 readiness, A8 typing lag)

var probeGeneration = 0

func runProbe(id: Any, pid: Int32, text: String, intervalMs: Double, jitter: Double, max: Int) {
    probeGeneration += 1
    let generation = probeGeneration
    let chars = Array(text)
    var slot = 0
    func next() {
        guard generation == probeGeneration, slot < max else {
            emit(["id": id, "event": "probe-end", "slots": slot])
            return
        }
        let char = chars[slot % chars.count]
        let t = guardedPost(comboForCharacter(char), to: pid)
        emit(["id": id, "event": "probe", "k": slot, "ch": String(char), "t": t ?? NSNull(),
              "posted": t != nil])
        slot += 1
        let factor = 1 + Double.random(in: -jitter...jitter)
        DispatchQueue.main.asyncAfter(deadline: .now() + intervalMs * factor / 1000) { next() }
    }
    next()
}

// MARK: processes

/// Kernel start time of `pid` in ms (with its pid, the process identity), or nil once it is gone.
func bsdInfo(_ pid: Int32) -> proc_bsdinfo? {
    var info = proc_bsdinfo()
    let size = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.size))
    return size == Int32(MemoryLayout<proc_bsdinfo>.size) ? info : nil
}

func startedMs(_ info: proc_bsdinfo) -> Double {
    Double(info.pbi_start_tvsec) * 1000 + Double(info.pbi_start_tvusec) / 1000
}

func allProcesses() -> [[String: Any]] {
    let count = proc_listallpids(nil, 0)
    var pids = [Int32](repeating: 0, count: Int(count) + 64)
    let filled = proc_listallpids(&pids, Int32(pids.count * MemoryLayout<Int32>.size))
    var result: [[String: Any]] = []
    for pid in pids.prefix(Int(filled)) where pid > 0 {
        guard let info = bsdInfo(pid) else { continue }
        var path = [CChar](repeating: 0, count: 4096)
        let length = proc_pidpath(pid, &path, UInt32(path.count))
        let started = startedMs(info)
        result.append([
            "pid": pid, "ppid": Int32(info.pbi_ppid), "started": started,
            "path": length > 0 ? String(cString: path) : "",
            "name": withUnsafePointer(to: info.pbi_comm) {
                $0.withMemoryRebound(to: CChar.self, capacity: Int(MAXCOMLEN)) { String(cString: $0) }
            },
        ])
    }
    return result
}

func rusage(_ pid: Int32) -> [String: Any]? {
    var info = rusage_info_v6()
    let ok = withUnsafeMutablePointer(to: &info) { pointer -> Bool in
        let raw = UnsafeMutableRawPointer(pointer).assumingMemoryBound(to: rusage_info_t?.self)
        return proc_pid_rusage(pid, RUSAGE_INFO_V6, raw) == 0
    }
    guard ok else { return nil }
    var timebase = mach_timebase_info_data_t()
    mach_timebase_info(&timebase)
    let toNs = { (ticks: UInt64) -> UInt64 in ticks * UInt64(timebase.numer) / UInt64(timebase.denom) }
    return [
        "pid": pid,
        "footprint": info.ri_phys_footprint,
        "lifetime_max": info.ri_lifetime_max_phys_footprint,
        "cpu_ns": toNs(info.ri_user_time) + toNs(info.ri_system_time),
        "wakeups": info.ri_pkg_idle_wkups + info.ri_interrupt_wkups,
        "energy_nj": info.ri_energy_nj,
    ]
}

// MARK: launch

func launch(id: Any, app: String, args: [String], env: [String: String]) {
    let config = NSWorkspace.OpenConfiguration()
    config.arguments = args
    config.environment = env
    config.createsNewApplicationInstance = true
    config.activates = true
    let t0 = nowMs()
    NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: app), configuration: config) { running, error in
        DispatchQueue.main.async {
            if let running {
                let pid = running.processIdentifier
                emit(["id": id, "pid": pid, "started": bsdInfo(pid).map(startedMs) ?? NSNull(), "t0": t0,
                      "t_open": nowMs()])
            } else {
                emit(["id": id, "error": error?.localizedDescription ?? "launch failed", "t0": t0])
            }
        }
    }
}

// MARK: dispatch

// MARK: window

/// The app's standard window (not a panel or an overlay of the same app).
func mainWindow(pid: Int32) -> AXUIElement? {
    let app = AXUIElementCreateApplication(pid)
    var windows: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windows) == .success,
          let list = windows as? [AXUIElement] else { return nil }
    return list.first { window in
        var subrole: CFTypeRef?
        AXUIElementCopyAttributeValue(window, kAXSubroleAttribute as CFString, &subrole)
        return (subrole as? String) == (kAXStandardWindowSubrole as String)
    }
}

/// Moves and sizes the standard window of `pid` through Accessibility (points, top-left origin).
func resizeWindow(pid: Int32, x: Double, y: Double, width: Double, height: Double) -> String? {
    guard let window = mainWindow(pid: pid) else { return "no standard window" }
    var origin = CGPoint(x: x, y: y)
    var size = CGSize(width: width, height: height)
    guard let position = AXValueCreate(.cgPoint, &origin), let extent = AXValueCreate(.cgSize, &size) else {
        return "cannot build AX values"
    }
    let moved = AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, position)
    let sized = AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, extent)
    return moved == .success && sized == .success ? nil : "AX error \(moved.rawValue)/\(sized.rawValue)"
}

/// Every Accessibility window of `pid`, for diagnostics: role, subrole, title, size.
func describeWindows(pid: Int32) -> [[String: Any]] {
    let app = AXUIElementCreateApplication(pid)
    var windows: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windows)
    guard status == .success, let list = windows as? [AXUIElement] else { return [["error": status.rawValue]] }
    return list.map { window in
        var entry: [String: Any] = [:]
        for (key, attribute) in [("role", kAXRoleAttribute), ("subrole", kAXSubroleAttribute), ("title", kAXTitleAttribute)] {
            var value: CFTypeRef?
            AXUIElementCopyAttributeValue(window, attribute as CFString, &value)
            entry[key] = (value as? String) ?? NSNull()
        }
        return entry
    }
}

func windowFrame(pid: Int32) -> [String: Double]? {
    guard let window = mainWindow(pid: pid) else { return nil }
    var sizeRef: CFTypeRef?
    guard AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &sizeRef) == .success,
          let value = sizeRef, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var size = CGSize.zero
    AXValueGetValue(value as! AXValue, .cgSize, &size)
    return ["width": Double(size.width), "height": Double(size.height)]
}

func handle(_ command: [String: Any]) {
    let id = command["id"] ?? NSNull()
    let pid = (command["pid"] as? NSNumber)?.int32Value ?? 0
    switch command["cmd"] as? String ?? "" {
    case "now":
        emit(["id": id, "t": nowMs()])
    case "frontmost":
        emit(["id": id, "pid": frontmostPid() ?? 0])
    case "permissions":
        let session = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]
        emit(["id": id, "accessibility": AXIsProcessTrusted(), "screen": CGPreflightScreenCaptureAccess(),
              "locked": (session["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue ?? false])
    case "launch":
        launch(id: id, app: command["app"] as? String ?? "", args: command["args"] as? [String] ?? [],
               env: command["env"] as? [String: String] ?? [:])
    case "windows":
        emit(["id": id, "windows": describeWindows(pid: pid)])
    case "resize":
        let number = { (key: String) in (command[key] as? NSNumber)?.doubleValue ?? 0 }
        if let error = resizeWindow(pid: pid, x: number("x"), y: number("y"), width: number("width"),
                                    height: number("height")) {
            emit(["id": id, "error": error]); return
        }
        emit(["id": id, "frame": windowFrame(pid: pid) ?? NSNull()])
    case "terminate":
        // The Quit event of that one instance (Cmd+Q), never every app with the same bundle id,
        // and only while `pid` still names the process started at `started`: a reused pid is left alone.
        guard let started = (command["started"] as? NSNumber)?.doubleValue,
              let info = bsdInfo(pid), abs(startedMs(info) - started) < 0.5 else {
            emit(["id": id, "ok": false, "reason": "not the launched process"]); return
        }
        let ok = NSRunningApplication(processIdentifier: pid)?.terminate() ?? false
        emit(["id": id, "ok": ok])
    case "activate":
        let ok = NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateAllWindows]) ?? false
        emit(["id": id, "ok": ok])
    case "keys":
        guard let combo = parseCombo(command["combo"] as? String ?? "") else {
            emit(["id": id, "error": "bad combo"]); return
        }
        let t = guardedPost(combo, to: pid)
        emit(["id": id, "t": t ?? NSNull(), "posted": t != nil])
    case "probe":
        runProbe(id: id, pid: pid, text: command["text"] as? String ?? "ademarkqz",
                 intervalMs: (command["interval_ms"] as? NSNumber)?.doubleValue ?? 50,
                 jitter: (command["jitter"] as? NSNumber)?.doubleValue ?? 0.2,
                 max: (command["max"] as? NSNumber)?.intValue ?? 600)
    case "stop":
        probeGeneration += 1
        emit(["id": id, "ok": true])
    case "procs":
        emit(["id": id, "procs": allProcesses()])
    case "rusage":
        let pids = (command["pids"] as? [NSNumber] ?? []).map { $0.int32Value }
        emit(["id": id, "t": nowMs(), "usage": pids.compactMap(rusage)])
    default:
        emit(["id": id, "error": "unknown command"])
    }
}

var pendingInput = Data()
FileHandle.standardInput.readabilityHandler = { input in
    let data = input.availableData
    if data.isEmpty { exit(0) }
    pendingInput.append(data)
    while let newline = pendingInput.firstIndex(of: 0x0A) {
        let line = pendingInput.subdata(in: pendingInput.startIndex..<newline)
        pendingInput.removeSubrange(pendingInput.startIndex...newline)
        guard let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { continue }
        DispatchQueue.main.async { handle(object) }
    }
}
NSApplication.shared.setActivationPolicy(.prohibited)
RunLoop.main.run()
