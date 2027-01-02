import Foundation
import Testing
import WebKit
@testable import CueVote

@Suite("The page is lost")
struct PageRecoveryTests {
    @Test("Its process stops: loads it again once, then shows Try again")
    func once() {
        var recovery = PageRecovery()
        let start = ContinuousClock.now
        #expect(recovery.pageStopped(at: start) == .reload)
        #expect(recovery.pageStopped(at: start + .seconds(5)) == .showRetry)
        // Try again, and it stops at once: Try again, not a loop.
        #expect(recovery.pageStopped(at: start + .seconds(20)) == .showRetry)
    }

    @Test("A stop long after the last one loads the page again")
    func later() {
        var recovery = PageRecovery()
        let start = ContinuousClock.now
        #expect(recovery.pageStopped(at: start) == .reload)
        #expect(recovery.pageStopped(at: start + .seconds(61)) == .reload)
    }

    @Test("It stays empty: loads it again once, then shows Try again until it has drawn something")
    func empty() {
        var recovery = PageRecovery()
        #expect(recovery.pageStayedEmpty() == .reload)
        #expect(recovery.pageStayedEmpty() == .showRetry)
        // Try again, and it stays empty: Try again, not a loop.
        #expect(recovery.pageStayedEmpty() == .showRetry)
        recovery.pageDrew()
        #expect(recovery.pageStayedEmpty() == .reload)
    }
}

@Suite("A page without its script")
@MainActor
struct EmptyPageTests {
    private func page(_ body: String) async throws -> WKWebView {
        let view = WKWebView()
        view.loadHTMLString("<!doctype html><html><body>\(body)</body></html>", baseURL: nil)
        while view.isLoading { try await Task.sleep(for: .milliseconds(20)) }
        return view
    }

    @Test("CueVote's page is empty until the web app has drawn something")
    func empty() async throws {
        let view = try await page(#"<div id="root"></div>"#)
        #expect(await EmptyPage.shows(in: view) == true)
        _ = try await view.evaluateJavaScript("document.getElementById('root').append(document.createElement('main')); true")
        #expect(await EmptyPage.shows(in: view) == false)
    }

    @Test("Another page is none of its business", arguments: ["", "<h1>404 Not Found</h1>"])
    func other(body: String) async throws {
        #expect(await EmptyPage.shows(in: try await page(body)) == nil)
    }

    @Test("The web app still draws where the check looks")
    func sameElement() throws {
        // Only where the sources are at hand: the tests also run from a copy of the app alone.
        let client = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appending(path: "cuevote-client")
        guard let html = try? String(contentsOf: client.appending(path: "index.html"), encoding: .utf8) else { return }
        #expect(html.contains(#"<div id="root"></div>"#))
    }
}
