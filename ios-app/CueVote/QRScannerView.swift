@preconcurrency import AVFoundation
import SwiftUI
import UIKit

enum QRScanner {
    /// A camera to scan with. The simulator has none; debug builds show the
    /// button there anyway, to check the sheet.
    @MainActor
    static var isAvailable: Bool {
        #if DEBUG && targetEnvironment(simulator)
        return true
        #else
        return AVCaptureDevice.default(for: .video) != nil
        #endif
    }
}

/// The scanner as a sheet: the camera, a line that says what to do, and a
/// close button. A code that is not a CueVote link says so and scanning goes
/// on; a CueVote link closes the sheet and opens the channel.
struct QRScannerSheet: View {
    let onLink: (URL) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var access = CameraAccess.current
    @State private var rejected = false
    @State private var pause: CameraPause?

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            switch access {
            case .granted:
                ScannerView(onCode: handle, onPause: { pause = $0 })
                    .ignoresSafeArea()
            case .undetermined:
                Color.clear
            case .denied:
                message(
                    title: "Camera access is off",
                    text: "Allow CueVote to use the camera in Settings to scan a channel's QR code.",
                    action: ("Open Settings", openSettings)
                )
            case .unavailable:
                message(title: "No camera", text: "This device has no camera to scan with.", action: nil)
            }
            VStack {
                HStack {
                    Spacer()
                    Button { dismiss() } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(.white)
                            .frame(width: 44, height: 44)
                            .background(Circle().fill(.black.opacity(0.45)))
                    }
                    .accessibilityLabel(Text("Close"))
                    .padding(12)
                }
                Spacer()
                if access == .granted {
                    Text(hint)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.white)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(.black.opacity(0.55)))
                        .padding(.bottom, 32)
                        .animation(Motion.easeOut(0.15), value: rejected)
                        .animation(Motion.easeOut(0.15), value: pause)
                        .accessibilityAddTraits(.updatesFrequently)
                }
            }
        }
        .preferredColorScheme(.dark)
        .presentationDragIndicator(.visible)
        .task {
            if access == .undetermined { access = await CameraAccess.request() }
        }
    }

    /// What the line under the camera says: why the camera stopped, if it
    /// did, else what to do.
    private var hint: LocalizedStringKey {
        if let pause { return pause.hint }
        return rejected ? "That's not a CueVote code" : "Point the camera at a channel's QR code"
    }

    private func handle(_ code: String) -> Bool {
        guard let url = QRLink.url(from: code) else {
            rejected = true
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
            return false
        }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        onLink(url)
        return true
    }

    private func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }

    private func message(title: LocalizedStringKey, text: LocalizedStringKey, action: (LocalizedStringKey, () -> Void)?) -> some View {
        VStack(spacing: 10) {
            Image(systemName: "camera")
                .font(.system(size: 30))
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            Text(title).font(.title3.weight(.semibold))
            Text(text)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 300)
            if let action {
                Button(action.0, action: action.1)
                    .buttonStyle(.bordered)
                    .padding(.top, 8)
            }
        }
        .padding(24)
    }
}

/// Why the camera stopped while the scanner is open. It starts again by
/// itself once the reason is gone.
enum CameraPause: Equatable, Sendable {
    /// iPad: CueVote shares the screen with another app.
    case sharedScreen
    /// Another app took the camera.
    case inUse
    case other

    init(reason: AVCaptureSession.InterruptionReason?) {
        switch reason {
        case .videoDeviceNotAvailableWithMultipleForegroundApps: self = .sharedScreen
        case .videoDeviceInUseByAnotherClient: self = .inUse
        default: self = .other
        }
    }

    var hint: LocalizedStringKey {
        switch self {
        case .sharedScreen: return "The camera works only with CueVote in full screen"
        case .inUse: return "Another app is using the camera"
        case .other: return "The camera is paused"
        }
    }
}

enum CameraAccess: Equatable {
    case granted, undetermined, denied, unavailable

    @MainActor
    static var current: CameraAccess {
        guard QRScannerDevice.hasCamera else { return .unavailable }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return .granted
        case .notDetermined: return .undetermined
        default: return .denied
        }
    }

    @MainActor
    static func request() async -> CameraAccess {
        await AVCaptureDevice.requestAccess(for: .video) ? .granted : .denied
    }
}

enum QRScannerDevice {
    static var hasCamera: Bool { AVCaptureDevice.default(for: .video) != nil }
}

/// The camera preview with a QR reader. `onCode` answers whether the code was
/// taken; if not, the reader waits a moment before it reads again.
private struct ScannerView: UIViewControllerRepresentable {
    let onCode: (String) -> Bool
    let onPause: (CameraPause?) -> Void

    func makeUIViewController(context: Context) -> ScannerViewController {
        ScannerViewController(onCode: onCode, onPause: onPause)
    }

    func updateUIViewController(_ controller: ScannerViewController, context: Context) {}
}

final class ScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let onCode: (String) -> Bool
    private let onPause: (CameraPause?) -> Void
    private let camera = CaptureSession()
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var pausedUntil = Date.distantPast
    private var done = false
    private var interruptionObservers: [NSObjectProtocol] = []

    init(onCode: @escaping (String) -> Bool, onPause: @escaping (CameraPause?) -> Void) {
        self.onCode = onCode
        self.onPause = onPause
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device),
              camera.session.canAddInput(input) else { return }
        camera.session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard camera.session.canAddOutput(output) else { return }
        camera.session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]

        let preview = AVCaptureVideoPreviewLayer(session: camera.session)
        preview.videoGravity = .resizeAspectFill
        view.layer.addSublayer(preview)
        previewLayer = preview
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
        if let connection = previewLayer?.connection, connection.isVideoOrientationSupported,
           let orientation = view.window?.windowScene?.interfaceOrientation {
            switch orientation {
            case .landscapeLeft: connection.videoOrientation = .landscapeLeft
            case .landscapeRight: connection.videoOrientation = .landscapeRight
            case .portraitUpsideDown: connection.videoOrientation = .portraitUpsideDown
            default: connection.videoOrientation = .portrait
            }
        }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        observeInterruptions()
        camera.start()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        camera.stop()
        interruptionObservers.forEach(NotificationCenter.default.removeObserver)
        interruptionObservers = []
    }

    /// iPad multitasking, a call or another app can take the camera away
    /// while the scanner is open; the sheet then says why.
    private func observeInterruptions() {
        guard interruptionObservers.isEmpty else { return }
        let center = NotificationCenter.default
        interruptionObservers = [
            center.addObserver(forName: AVCaptureSession.wasInterruptedNotification, object: camera.session, queue: .main) { [weak self] note in
                let raw = (note.userInfo?[AVCaptureSessionInterruptionReasonKey] as? NSNumber)?.intValue
                let pause = CameraPause(reason: raw.flatMap(AVCaptureSession.InterruptionReason.init(rawValue:)))
                MainActor.assumeIsolated { self?.onPause(pause) }
            },
            center.addObserver(forName: AVCaptureSession.interruptionEndedNotification, object: camera.session, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.onPause(nil) }
            },
        ]
    }

    nonisolated func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
        // Delivered on the main queue (see setMetadataObjectsDelegate).
        guard let code = (metadataObjects.first as? AVMetadataMachineReadableCodeObject)?.stringValue else { return }
        MainActor.assumeIsolated {
            guard !done, Date() >= pausedUntil else { return }
            if onCode(code) {
                done = true
                camera.stop()
            } else {
                pausedUntil = Date().addingTimeInterval(2)
            }
        }
    }
}

/// The capture session runs on a queue of its own: starting it blocks.
private final class CaptureSession: @unchecked Sendable {
    let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "com.cuevote.camera")

    func start() {
        queue.async { [session] in
            if !session.isRunning { session.startRunning() }
        }
    }

    func stop() {
        queue.async { [session] in
            if session.isRunning { session.stopRunning() }
        }
    }
}
