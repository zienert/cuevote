import Testing
import UIKit
@testable import CueVote

@MainActor
@Suite("Page alerts")
struct PagePanelTests {
    @Test("alert() has OK only")
    func alert() {
        let panel = PagePanel.controller(.alert, message: "Accept cookies first", finish: { _ in })
        #expect(panel.message == "Accept cookies first")
        #expect(panel.actions.map(\.style) == [.default])
        #expect(panel.textFields == nil || panel.textFields?.isEmpty == true)
    }

    @Test("confirm() has Cancel and OK")
    func confirm() {
        let panel = PagePanel.controller(.confirm, message: "Leave?", finish: { _ in })
        #expect(panel.actions.map(\.style) == [.cancel, .default])
    }

    @Test("prompt() has a field with the page's default text")
    func prompt() {
        let panel = PagePanel.controller(.prompt(defaultText: "Late Night"), message: "Name", finish: { _ in })
        #expect(panel.textFields?.first?.text == "Late Night")
        #expect(panel.actions.map(\.style) == [.cancel, .default])
    }
}
