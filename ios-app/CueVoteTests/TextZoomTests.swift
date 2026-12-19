import Testing
import UIKit
@testable import CueVote

@Suite("Text size")
struct TextZoomTests {
    private static let sizes: [UIContentSizeCategory] = [
        .extraSmall, .small, .medium, .large, .extraLarge, .extraExtraLarge, .extraExtraExtraLarge,
        .accessibilityMedium, .accessibilityLarge, .accessibilityExtraLarge,
        .accessibilityExtraExtraLarge, .accessibilityExtraExtraExtraLarge,
    ]

    @Test("The default size shows the page at 100 percent")
    func standard() {
        #expect(TextZoom.pageZoom(for: .large) == 1)
        #expect(TextZoom.pageZoom(for: .unspecified) == 1)
    }

    @Test("The page grows as much as body text: 17 points at Large, 23 at the largest size without Larger Accessibility Sizes")
    func larger() {
        #expect(abs(TextZoom.pageZoom(for: .extraExtraExtraLarge) - 23.0 / 17.0) < 0.001)
    }

    @Test("Smaller text shrinks the page")
    func smaller() {
        #expect(TextZoom.pageZoom(for: .extraSmall) < 1)
    }

    @Test("Every step is at least as large as the one before, up to 200 percent")
    func steps() {
        let zooms = Self.sizes.map(TextZoom.pageZoom(for:))
        #expect(zooms == zooms.sorted())
        #expect(zooms.allSatisfy { $0 > 0 && $0 <= TextZoom.maximum })
        #expect(TextZoom.pageZoom(for: .accessibilityExtraExtraExtraLarge) == TextZoom.maximum)
    }
}
