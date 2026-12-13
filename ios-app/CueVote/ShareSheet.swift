import CoreImage
import CoreImage.CIFilterBuiltins
import LinkPresentation
import UIKit

/// The invitation to a channel: the system share sheet with the link and
/// the channel's QR code, so people nearby can scan it from the screen and
/// people far away get the link.
@MainActor
enum ShareSheet {
    static func present(url: URL, title: String?, anchor: CGRect?, from view: UIView) async -> Bool {
        guard let presenter = Presenter.top() else { return false }
        var items: [Any] = [InvitationLink(url: url, title: title)]
        if let code = QRCodeImage.make(for: url) { items.append(code) }
        let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = view
            popover.sourceRect = anchor ?? CGRect(x: view.bounds.midX, y: view.safeAreaInsets.top + 24, width: 1, height: 1)
        }
        return await withCheckedContinuation { continuation in
            let once = ResumeOnceNonThrowing(continuation)
            sheet.completionWithItemsHandler = { @Sendable _, completed, _, _ in
                once.resume(completed)
            }
            presenter.present(sheet, animated: true)
        }
    }
}

/// The link with the channel's name as its title in the sheet's header.
final class InvitationLink: NSObject, UIActivityItemSource {
    private let url: URL
    private let title: String?

    init(url: URL, title: String?) {
        self.url = url
        self.title = title
    }

    func activityViewControllerPlaceholderItem(_ activityViewController: UIActivityViewController) -> Any {
        url
    }

    func activityViewController(_ activityViewController: UIActivityViewController, itemForActivityType activityType: UIActivity.ActivityType?) -> Any? {
        url
    }

    func activityViewControllerLinkMetadata(_ activityViewController: UIActivityViewController) -> LPLinkMetadata? {
        let metadata = LPLinkMetadata()
        metadata.originalURL = url
        metadata.url = url
        metadata.title = title ?? String(localized: "Join my channel on CueVote")
        return metadata
    }
}

enum QRCodeImage {
    /// Dark modules on white with a quiet zone of four modules: the form
    /// every camera reads, also from a phone screen.
    static func make(for url: URL, moduleSize: CGFloat = 12) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(url.absoluteString.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage,
              let cgImage = CIContext().createCGImage(output, from: output.extent) else { return nil }
        let modules = output.extent.width
        let quiet: CGFloat = 4
        let side = (modules + quiet * 2) * moduleSize
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: side, height: side))
            context.cgContext.interpolationQuality = .none
            // Core Graphics draws bottom-up; flip so the code is not mirrored.
            context.cgContext.translateBy(x: 0, y: side)
            context.cgContext.scaleBy(x: 1, y: -1)
            context.cgContext.draw(cgImage, in: CGRect(x: quiet * moduleSize, y: quiet * moduleSize, width: modules * moduleSize, height: modules * moduleSize))
        }
    }
}

final class ResumeOnceNonThrowing<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<T, Never>?

    init(_ continuation: CheckedContinuation<T, Never>) {
        self.continuation = continuation
    }

    func resume(_ value: T) {
        lock.lock()
        let taken = continuation
        continuation = nil
        lock.unlock()
        taken?.resume(returning: value)
    }
}
