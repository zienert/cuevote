import Foundation
import Testing
@testable import CueVote

@Suite("Privacy manifest")
struct PrivacyManifestTests {
    @Test("Declares what the server keeps, and no tracking")
    func dataTypes() throws {
        let url = try #require(Bundle(for: WebViewStore.self).url(forResource: "PrivacyInfo", withExtension: "xcprivacy"))
        let manifest = try #require(try PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil) as? [String: Any])
        #expect(manifest["NSPrivacyTracking"] as? Bool == false)
        let entries = try #require(manifest["NSPrivacyCollectedDataTypes"] as? [[String: Any]])
        var linked: [String: Bool] = [:]
        for entry in entries {
            let type = try #require(entry["NSPrivacyCollectedDataType"] as? String)
            linked[type] = entry["NSPrivacyCollectedDataTypeLinked"] as? Bool
            #expect(entry["NSPrivacyCollectedDataTypeTracking"] as? Bool == false)
        }
        #expect(linked["NSPrivacyCollectedDataTypeCoarseLocation"] == true)
        #expect(linked["NSPrivacyCollectedDataTypeSearchHistory"] == false)
        #expect(linked["NSPrivacyCollectedDataTypeEmailAddress"] == true)
    }
}
