import Testing
import UIKit
@testable import CueVote

@Suite("Text size")
struct TextZoomTests {
    /// Room for any zoom: a large iPad in landscape.
    private static let roomy = CGSize(width: 1366, height: 1024)

    private static let sizes: [UIContentSizeCategory] = [
        .extraSmall, .small, .medium, .large, .extraLarge, .extraExtraLarge, .extraExtraExtraLarge,
        .accessibilityMedium, .accessibilityLarge, .accessibilityExtraLarge,
        .accessibilityExtraExtraLarge, .accessibilityExtraExtraExtraLarge,
    ]

    /// Web views of phones upright and on their side, and of iPad Slide Over
    /// and Split View, in points.
    private static let webViews: [CGSize] = [
        CGSize(width: 375, height: 667), CGSize(width: 390, height: 844), CGSize(width: 402, height: 874),
        CGSize(width: 440, height: 956), CGSize(width: 874, height: 402), CGSize(width: 956, height: 440),
        CGSize(width: 320, height: 1024), CGSize(width: 507, height: 1366),
    ]

    @Test("The default size shows the page at 100 percent")
    func standard() {
        #expect(TextZoom.pageZoom(for: .large, in: Self.roomy) == 1)
        #expect(TextZoom.pageZoom(for: .unspecified, in: Self.roomy) == 1)
    }

    @Test("The page grows as much as body text: 17 points at Large, 23 at the largest size without Larger Accessibility Sizes")
    func larger() {
        #expect(abs(TextZoom.pageZoom(for: .extraExtraExtraLarge, in: Self.roomy) - 23.0 / 17.0) < 0.001)
    }

    @Test("Smaller text keeps the page at 100 percent", arguments: [UIContentSizeCategory.extraSmall, .small, .medium])
    func smaller(category: UIContentSizeCategory) {
        #expect(TextZoom.pageZoom(for: category, in: Self.roomy) == 1)
    }

    @Test("Every step is at least as large as the one before, from 100 up to 200 percent")
    func steps() {
        let zooms = Self.sizes.map { TextZoom.pageZoom(for: $0, in: Self.roomy) }
        #expect(zooms == zooms.sorted())
        #expect(zooms.allSatisfy { $0 >= TextZoom.minimum && $0 <= TextZoom.maximum })
        #expect(TextZoom.pageZoom(for: .extraLarge, in: Self.roomy) > 1)
        #expect(TextZoom.pageZoom(for: .accessibilityExtraExtraExtraLarge, in: Self.roomy) == TextZoom.maximum)
    }

    @Test("At any text size the page keeps the 280 by 400 CSS pixels a channel needs", arguments: webViews)
    func room(webView: CGSize) {
        for category in Self.sizes {
            let zoom = TextZoom.pageZoom(for: category, in: webView)
            #expect(zoom >= TextZoom.minimum)
            #expect(webView.width / zoom >= 280 && webView.height / zoom >= 400, "\(category) zooms to \(zoom)")
        }
    }

    @Test("A phone's width limits the zoom: an iPhone 16e gets about 139 percent")
    func phone() {
        let zoom = TextZoom.pageZoom(for: .accessibilityExtraExtraExtraLarge, in: CGSize(width: 390, height: 844))
        #expect(abs(zoom - 389.0 / 280.0) < 0.001)
    }

    @Test("A web view with no size yet, or too small even at 100 percent, shows the page at 100 percent", arguments: [
        CGSize.zero, CGSize(width: 667, height: 375), CGSize(width: 250, height: 800),
    ])
    func noRoom(webView: CGSize) {
        #expect(TextZoom.pageZoom(for: .accessibilityExtraExtraExtraLarge, in: webView) == 1)
    }
}
