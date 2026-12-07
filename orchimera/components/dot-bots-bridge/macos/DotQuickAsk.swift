import AppKit
import Carbon

private let panelWidth: CGFloat = 640
private let panelHeight: CGFloat = 92

final class QuickAskController: NSObject, NSApplicationDelegate, NSTextFieldDelegate {
    private var panel: NSPanel?
    private let input = NSTextField()
    private let status = NSTextField(labelWithString: "⌥Space で閉じる ・ Esc で閉じる")
    private var hotKey: EventHotKeyRef?
    private var sending = false
    private var activeProcess: Process?
    private let hiddenProbe = CommandLine.arguments.contains("--hidden-probe")

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        panel = makePanel()
        if hiddenProbe {
            print("{\"supported\":true,\"visible\":false,\"shortcutRegistered\":false}")
            NSApp.terminate(nil)
            return
        }
        registerShortcut()
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let hotKey { UnregisterEventHotKey(hotKey) }
    }

    private func makePanel() -> NSPanel {
        let window = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: panelWidth, height: panelHeight),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        window.level = .floating
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        window.hidesOnDeactivate = true
        window.isMovableByWindowBackground = true
        window.hasShadow = true
        window.backgroundColor = .clear
        window.isOpaque = false

        let surface = NSVisualEffectView(frame: window.contentView!.bounds)
        surface.autoresizingMask = [.width, .height]
        surface.material = .popover
        surface.state = .active
        surface.wantsLayer = true
        surface.layer?.cornerRadius = 14
        surface.layer?.masksToBounds = true
        window.contentView?.addSubview(surface)

        input.placeholderString = "dotに頼む…"
        input.font = .systemFont(ofSize: 17)
        input.isBezeled = false
        input.drawsBackground = false
        input.focusRingType = .none
        input.delegate = self
        input.translatesAutoresizingMaskIntoConstraints = false
        surface.addSubview(input)

        status.font = .systemFont(ofSize: 11)
        status.textColor = .secondaryLabelColor
        status.translatesAutoresizingMaskIntoConstraints = false
        surface.addSubview(status)

        NSLayoutConstraint.activate([
            input.leadingAnchor.constraint(equalTo: surface.leadingAnchor, constant: 20),
            input.trailingAnchor.constraint(equalTo: surface.trailingAnchor, constant: -20),
            input.topAnchor.constraint(equalTo: surface.topAnchor, constant: 16),
            input.heightAnchor.constraint(equalToConstant: 30),
            status.leadingAnchor.constraint(equalTo: input.leadingAnchor),
            status.trailingAnchor.constraint(equalTo: input.trailingAnchor),
            status.topAnchor.constraint(equalTo: input.bottomAnchor, constant: 10)
        ])
        return window
    }

    private func registerShortcut() {
        var eventType = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: OSType(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, _, pointer in
            guard let pointer else { return noErr }
            Unmanaged<QuickAskController>.fromOpaque(pointer).takeUnretainedValue().toggle()
            return noErr
        }, 1, &eventType, Unmanaged.passUnretained(self).toOpaque(), nil)
        let hotKeyID = EventHotKeyID(signature: OSType(0x444F5451), id: 1)
        let result = RegisterEventHotKey(UInt32(kVK_Space), UInt32(optionKey), hotKeyID, GetApplicationEventTarget(), 0, &hotKey)
        if result != noErr {
            fputs("⌥Space は別のアプリが使用中です。\n", stderr)
        }
    }

    private func toggle() {
        guard let panel else { return }
        if panel.isVisible {
            if sending, let activeProcess, activeProcess.isRunning {
                activeProcess.terminate()
                status.stringValue = "送信を止めました。"
            }
            panel.orderOut(nil)
            return
        }
        let point = NSEvent.mouseLocation
        let screen = NSScreen.screens.first(where: { NSMouseInRect(point, $0.frame, false) }) ?? NSScreen.main
        if let frame = screen?.visibleFrame {
            panel.setFrameOrigin(NSPoint(
                x: frame.midX - panelWidth / 2,
                y: frame.maxY - frame.height * 0.22 - panelHeight
            ))
        }
        panel.makeKeyAndOrderFront(nil)
        panel.makeFirstResponder(input)
        input.selectText(nil)
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
            panel?.orderOut(nil)
            return true
        }
        if commandSelector == #selector(NSResponder.insertNewline(_:)) {
            submit()
            return true
        }
        return false
    }

    private func submit() {
        let question = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !question.isEmpty, !sending else { return }
        sending = true
        status.stringValue = "dotのHome Chatへ送信中…"

        let process = Process()
        let source = URL(fileURLWithPath: #filePath)
        let component = source.deletingLastPathComponent().deletingLastPathComponent()
        let script = component.appendingPathComponent("quick-ask-rpc.mjs").path
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", script, "--text", question]
        process.standardOutput = Pipe()
        let errorPipe = Pipe()
        process.standardError = errorPipe
        process.terminationHandler = { [weak self] task in
            let data = errorPipe.fileHandleForReading.readDataToEndOfFile()
            let detail = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
            DispatchQueue.main.async {
                guard let self else { return }
                self.sending = false
                self.activeProcess = nil
                if task.terminationReason == .uncaughtSignal {
                    self.status.stringValue = "送信を止めました。"
                } else if task.terminationStatus == 0 {
                    self.input.stringValue = ""
                    self.status.stringValue = "送りました ・ ⌥Space で閉じる"
                } else {
                    self.status.stringValue = detail?.isEmpty == false ? detail! : "送れませんでした。"
                }
            }
        }
        do {
            try process.run()
            activeProcess = process
        } catch {
            sending = false
            activeProcess = nil
            status.stringValue = "送れませんでした: \(error.localizedDescription)"
        }
    }
}

@main
struct DotQuickAskApplication {
    static func main() {
        let app = NSApplication.shared
        let delegate = QuickAskController()
        app.delegate = delegate
        app.run()
    }
}
