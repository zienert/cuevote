import JavaScriptCore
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

/// TextZoom.script against a stand-in page: a viewport tag, frames that run
/// when the test says so, a parser that adds the tag when the test says so,
/// and a screen that shows the page at its own width unless the test says
/// otherwise.
@Suite("Text size on the page")
struct TextZoomScriptTests {
    private static let page = "width=device-width, initial-scale=1, viewport-fit=cover"

    private func open(_ content: String, zoom: CGFloat, parsed: Bool = true) throws -> JSContext {
        let context = try #require(JSContext())
        let tag = String(data: try JSONEncoder().encode(content), encoding: .utf8) ?? "\"\""
        context.evaluateScript("""
        var window = this, frames = [], parsed = \(parsed), parse = null, resizes = 0;
        function Event(type) { this.type = type; }
        function dispatchEvent(event) { if (event.type === 'resize') resizes += 1; }
        var meta = {
          attributes: { name: 'viewport', content: \(tag) },
          getAttribute: function (name) { return name in this.attributes ? this.attributes[name] : null; },
          setAttribute: function (name, value) { this.attributes[name] = String(value); },
          hasAttribute: function (name) { return name in this.attributes; },
        };
        var document = {
          documentElement: { clientWidth: 281 },
          querySelector: function () { return parsed ? meta : null; },
          addEventListener: function () {},
        };
        var visualViewport = { width: 281 };
        function requestAnimationFrame(callback) { frames.push(callback); }
        function MutationObserver(callback) { parse = callback; this.observe = function () {}; this.disconnect = function () { parse = null; }; }
        function nextFrame() { var due = frames; frames = []; due.forEach(function (callback) { callback(); }); }
        """)
        context.evaluateScript(TextZoom.script(zoom: zoom))
        #expect(context.exception == nil)
        return context
    }

    private func viewport(_ context: JSContext) -> String? {
        context.evaluateScript("meta.getAttribute('content')")?.toString()
    }

    @Test("At 100 percent the page keeps its own viewport")
    func pageOwn() throws {
        #expect(viewport(try open(Self.page, zoom: 1)) == Self.page)
    }

    @Test("A zoom lays the page out at the web view's width divided by it")
    func zoomed() throws {
        #expect(viewport(try open(Self.page, zoom: 1.5)) == "initial-scale=1.5, viewport-fit=cover")
    }

    @Test("The page's scale limits grow with the zoom, its other settings stay")
    func limits() throws {
        let context = try open("width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no", zoom: 1.5)
        #expect(viewport(context) == "initial-scale=1.5, maximum-scale=1.5, user-scalable=no")
    }

    @Test("A viewport parsed after the script gets the zoom too")
    func parsedLater() throws {
        let context = try open(Self.page, zoom: 1.5, parsed: false)
        #expect(viewport(context) == Self.page)
        context.evaluateScript("parsed = true; parse();")
        #expect(viewport(context) == "initial-scale=1.5, viewport-fit=cover")
    }

    @Test("A new zoom pins the scale until the screen shows it, then the page may pinch again")
    func change() throws {
        let context = try open(Self.page, zoom: 1.5)
        context.evaluateScript("cuevoteSetTextZoom(1.25)")
        let pinned = "initial-scale=1.25, viewport-fit=cover, minimum-scale=1.25, maximum-scale=1.25"
        #expect(viewport(context) == pinned)
        context.evaluateScript("nextFrame()")
        #expect(viewport(context) == pinned)
        #expect(context.evaluateScript("resizes")?.toInt32() == 0)
        context.evaluateScript("nextFrame()")
        #expect(viewport(context) == "initial-scale=1.25, viewport-fit=cover")
        // The page's size checks hear about the size it ends up with.
        #expect(context.evaluateScript("resizes")?.toInt32() == 1)

        context.evaluateScript("cuevoteSetTextZoom(1); nextFrame(); nextFrame()")
        #expect(viewport(context) == Self.page)
    }

    @Test("The limits stay pinned while the screen shows the page at another scale, two seconds at most")
    func notShownYet() throws {
        let context = try open(Self.page, zoom: 1.5)
        context.evaluateScript("visualViewport.width = 196; cuevoteSetTextZoom(1.25)")
        let pinned = "initial-scale=1.25, viewport-fit=cover, minimum-scale=1.25, maximum-scale=1.25"
        for _ in 1...10 { context.evaluateScript("nextFrame()") }
        #expect(viewport(context) == pinned)
        context.evaluateScript("visualViewport.width = 281; nextFrame()")
        #expect(viewport(context) == pinned)
        context.evaluateScript("nextFrame()")
        #expect(viewport(context) == "initial-scale=1.25, viewport-fit=cover")

        context.evaluateScript("visualViewport.width = 196; cuevoteSetTextZoom(1.5)")
        for _ in 1...119 { context.evaluateScript("nextFrame()") }
        #expect(viewport(context) == "initial-scale=1.5, viewport-fit=cover, minimum-scale=1.5, maximum-scale=1.5")
        context.evaluateScript("nextFrame()")
        #expect(viewport(context) == "initial-scale=1.5, viewport-fit=cover")
    }

    @Test("The same zoom again changes nothing")
    func same() throws {
        let context = try open(Self.page, zoom: 1.5)
        context.evaluateScript("cuevoteSetTextZoom(1.5)")
        #expect(viewport(context) == "initial-scale=1.5, viewport-fit=cover")
        #expect(context.evaluateScript("frames.length")?.toInt32() == 0)
    }
}
