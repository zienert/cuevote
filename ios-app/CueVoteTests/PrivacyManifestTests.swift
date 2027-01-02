import Foundation
import Testing
@testable import CueVote

@Suite("Privacy manifest")
struct PrivacyManifestTests {
    @Test("Declares what the server keeps and what YouTube's player collects, and no tracking")
    func dataTypes() throws {
        let url = try #require(Bundle(for: WebViewStore.self).url(forResource: "PrivacyInfo", withExtension: "xcprivacy"))
        let manifest = try #require(try PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil) as? [String: Any])
        #expect(manifest["NSPrivacyTracking"] as? Bool == false)
        let entries = try #require(manifest["NSPrivacyCollectedDataTypes"] as? [[String: Any]])
        var linked: [String: Bool] = [:]
        var forAds: Set<String> = []
        for entry in entries {
            let type = try #require(entry["NSPrivacyCollectedDataType"] as? String)
            linked[type] = entry["NSPrivacyCollectedDataTypeLinked"] as? Bool
            #expect(entry["NSPrivacyCollectedDataTypeTracking"] as? Bool == false)
            let purposes = try #require(entry["NSPrivacyCollectedDataTypePurposes"] as? [String])
            if purposes.contains("NSPrivacyCollectedDataTypePurposeThirdPartyAdvertising") { forAds.insert(type) }
        }
        #expect(linked["NSPrivacyCollectedDataTypeCoarseLocation"] == true)
        #expect(linked["NSPrivacyCollectedDataTypeSearchHistory"] == false)
        #expect(linked["NSPrivacyCollectedDataTypeOtherDataTypes"] == false)
        #expect(linked["NSPrivacyCollectedDataTypeEmailAddress"] == true)
        // The ads in YouTube's player; nothing CueVote stores about a person.
        #expect(forAds == Set(["ProductInteraction", "DeviceID", "AdvertisingData", "CoarseLocation"].map { "NSPrivacyCollectedDataType\($0)" }))
    }
}
