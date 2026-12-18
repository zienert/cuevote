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
}
