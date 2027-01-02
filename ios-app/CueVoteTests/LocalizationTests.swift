import Foundation
import Testing
@testable import CueVote

@Suite("App strings")
struct LocalizationTests {
    private func strings(_ table: String, _ language: String) throws -> [String: String] {
        let path = try #require(Bundle(for: WebViewStore.self).path(forResource: table, ofType: "strings", inDirectory: nil, forLocalization: language))
        return try #require(NSDictionary(contentsOfFile: path) as? [String: String])
    }

    @Test("German and Dutch have every app string", arguments: ["Localizable", "InfoPlist"])
    func sameKeys(table: String) throws {
        let german = try strings(table, "de")
        let dutch = try strings(table, "nl")
        #expect(Set(german.keys) == Set(dutch.keys))
        #expect(!dutch.isEmpty)
    }

    /// Without its purpose string, iOS stops the app the moment it asks:
    /// Save Image in the share sheet asks for Photos.
    @Test("Every permission the app asks for says why, in each language", arguments: [
        "NSCameraUsageDescription",
        "NSPhotoLibraryAddUsageDescription",
    ])
    func purposeStrings(key: String) throws {
        let info = try #require(Bundle(for: WebViewStore.self).infoDictionary)
        #expect((info[key] as? String)?.isEmpty == false)
        for language in ["en", "de", "nl"] {
            #expect(try strings("InfoPlist", language)[key]?.isEmpty == false, "\(language) lacks \(key)")
        }
    }
}
