import Foundation
import Testing
@testable import CueVote

@Suite("Page process stops")
struct CrashRecoveryTests {
    @Test("Loads the page again once, then shows Try again")
    func once() {
        var recovery = CrashRecovery()
        let start = ContinuousClock.now
        #expect(recovery.pageStopped(at: start) == .reload)
        #expect(recovery.pageStopped(at: start + .seconds(5)) == .showRetry)
        // Try again, and it stops at once: Try again, not a loop.
        #expect(recovery.pageStopped(at: start + .seconds(20)) == .showRetry)
    }

    @Test("A stop long after the last one loads the page again")
    func later() {
        var recovery = CrashRecovery()
        let start = ContinuousClock.now
        #expect(recovery.pageStopped(at: start) == .reload)
        #expect(recovery.pageStopped(at: start + .seconds(61)) == .reload)
    }
}
