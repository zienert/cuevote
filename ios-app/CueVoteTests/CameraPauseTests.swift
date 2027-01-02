import AVFoundation
import Testing
@testable import CueVote

@Suite("Camera pauses")
struct CameraPauseTests {
    @Test("The scanner names why the camera stopped")
    func reasons() {
        #expect(CameraPause(reason: .videoDeviceNotAvailableWithMultipleForegroundApps) == .sharedScreen)
        #expect(CameraPause(reason: .videoDeviceInUseByAnotherClient) == .inUse)
        #expect(CameraPause(reason: .videoDeviceNotAvailableInBackground) == .other)
        #expect(CameraPause(reason: nil) == .other)
    }
}
