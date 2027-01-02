import XCTest

/// Click-throughs of the running app, on a simulator set to English.
///
/// The page alert, text size and Try again tests serve their own page
/// (FixturePage), and so do those of an empty page and of a server error. The lobby, share sheet and channel tests need a local
/// CueVote with a public channel `uitest`; pass its address with
/// `TEST_RUNNER_CUEVOTE_BASE_URL=http://localhost:5173 xcodebuild test …`
/// (README, "UI tests"). Without it they are skipped.
final class CueVoteUITests: XCTestCase {
    private static let timeout: TimeInterval = 20
    private static let largestTextSize = "UICTContentSizeCategoryAccessibilityXXXL"

    // MARK: Pages the test serves itself

    /// alert(), confirm() and prompt() show as system alerts with the page's
    /// text, and the page gets what the person chose.
    @MainActor
    func testPageAlertsShowAsSystemAlerts() async throws {
        let page = try FixturePage(html: Self.alertPage)
        let app = launch(try await page.start())
        defer { page.stop() }

        app.buttons["Alert"].tap()
        XCTAssertEqual(alertButtons(in: app), ["OK"])
        save(app, as: "page-alert")
        answerAlert(in: app, saying: "Accept cookies first", tap: "OK")
        expectResult("alert: closed", in: app)

        app.buttons["Confirm"].tap()
        XCTAssertEqual(alertButtons(in: app), ["Cancel", "OK"])
        save(app, as: "page-confirm")
        answerAlert(in: app, saying: "Leave the channel?", tap: "OK")
        expectResult("confirm: true", in: app)
        app.buttons["Confirm"].tap()
        answerAlert(in: app, saying: "Leave the channel?", tap: "Cancel")
        expectResult("confirm: false", in: app)

        app.buttons["Prompt"].tap()
        let prompt = app.alerts.firstMatch
        XCTAssertTrue(prompt.waitForExistence(timeout: Self.timeout))
        let field = prompt.textFields.firstMatch
        XCTAssertEqual(field.value as? String, "Late Night")
        save(app, as: "page-prompt")
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 10) + "Rooftop")
        prompt.buttons["OK"].tap()
        expectResult("prompt: Rooftop", in: app)
        app.buttons["Prompt"].tap()
        answerAlert(in: app, saying: "Channel name", tap: "Cancel")
        expectResult("prompt: null", in: app)
    }

    /// Where a law asks for the age and the system says under 16, the app says
    /// so and loads no page, not after a visit to another app either. From 16
    /// on, and without a clear answer, the page opens as everywhere else.
    @MainActor
    func testUnder16KeepsThePageShut() async throws {
        let page = try FixturePage(html: Self.alertPage)
        let url = try await page.start()
        defer { page.stop() }

        for textSize in [nil, Self.largestTextSize] {
            let app = launch(url, textSize: textSize, environment: ["CUEVOTE_DEBUG_AGE": "under16"])
            let message = app.staticTexts["CueVote is for people aged 16 and over"]
            XCTAssertTrue(message.waitForExistence(timeout: Self.timeout))
            save(app, as: textSize == nil ? "age-under16" : "age-under16-large")
            XCUIDevice.shared.press(.home)
            app.activate()
            XCTAssertTrue(message.waitForExistence(timeout: Self.timeout))
            XCTAssertFalse(app.webViews.buttons["Alert"].waitForExistence(timeout: 3))
        }
        XCTAssertEqual(page.loads, 0)

        for answer in ["over16", "unknown"] {
            let app = launch(url, environment: ["CUEVOTE_DEBUG_AGE": answer])
            XCTAssertTrue(app.webViews.buttons["Alert"].waitForExistence(timeout: Self.timeout), answer)
            XCTAssertFalse(app.staticTexts["CueVote is for people aged 16 and over"].exists, answer)
        }
    }

    /// Without a network the system cannot tell the age, and the page would not
    /// come either. The check waits for the connection then; it does not take
    /// the missing answer for one and open the page once the network is back.
    @MainActor
    func testOfflineStartStillChecksTheAge() async throws {
        for answer in ["under16", "over16"] {
            let page = try FixturePage(html: Self.alertPage)
            let app = launch(try await page.start(), environment: ["CUEVOTE_DEBUG_AGE": answer, "CUEVOTE_DEBUG_OFFLINE": "1"])
            defer { page.stop() }
            let offline = app.staticTexts["You're offline"]
            XCTAssertTrue(offline.waitForExistence(timeout: Self.timeout), answer)
            app.buttons["Try again"].tap()
            XCTAssertTrue(offline.waitForExistence(timeout: Self.timeout), answer)
            save(app, as: "age-offline-\(answer)")
            XCTAssertEqual(page.loads, 0)

            // The network is back when the person is.
            XCUIDevice.shared.press(.home)
            app.activate()
            let tooYoung = app.staticTexts["CueVote is for people aged 16 and over"]
            if answer == "under16" {
                XCTAssertTrue(tooYoung.waitForExistence(timeout: Self.timeout))
                XCTAssertFalse(app.webViews.buttons["Alert"].waitForExistence(timeout: 3))
                XCTAssertEqual(page.loads, 0)
            } else {
                XCTAssertTrue(app.webViews.buttons["Alert"].waitForExistence(timeout: Self.timeout))
                XCTAssertFalse(tooYoung.exists)
            }
            XCTAssertFalse(offline.exists, answer)
            app.terminate()
        }
    }

    /// The largest text size zooms the page, as far as the page keeps the
    /// 280 by 400 CSS pixels a channel needs: a box of 100 CSS pixels grows
    /// past 100 points, the page lays out no wider than it shows, its
    /// buttons still answer, and pinch zoom still works. On its side the
    /// page zooms again for the new size. The default and the smallest size
    /// show the page at 100 percent.
    @MainActor
    func testTextSizeZoomsThePage() async throws {
        let page = try FixturePage(html: Self.alertPage)
        let url = try await page.start()
        defer { page.stop() }

        for textSize in [nil, "UICTContentSizeCategoryXS"] {
            let app = launch(url, textSize: textSize)
            XCTAssertEqual(probeWidth(in: app), 100, accuracy: 1)
            app.terminate()
        }

        let app = launch(url, textSize: Self.largestTextSize)
        let zoomed = probeWidth(in: app)
        XCTAssertGreaterThan(zoomed, 101, "The page does not zoom")
        XCTAssertLessThanOrEqual(zoomed, 201)
        let cssSize = pageSize(in: app)
        XCTAssertGreaterThanOrEqual(cssSize.width, 280)
        XCTAssertGreaterThanOrEqual(cssSize.height, 400)
        XCTAssertLessThanOrEqual(layoutWidth(in: app), cssSize.width + 1, "The page lays out wider than the screen shows")
        save(app, as: "fixture-largest-text")
        app.buttons["Confirm"].tap()
        answerAlert(in: app, saying: "Leave the channel?", tap: "OK")
        expectResult("confirm: true", in: app)

        // Pinch zoom still works on top of it, and zooming out stops at it.
        let webView = app.webViews.firstMatch
        webView.pinch(withScale: 1.6, velocity: 1)
        try await Task.sleep(for: .seconds(1))
        XCTAssertGreaterThan(probeWidth(in: app), zoomed * 1.1, "Pinch zoom does not work")
        webView.pinch(withScale: 0.3, velocity: -1)
        try await Task.sleep(for: .seconds(1))
        XCTAssertEqual(probeWidth(in: app), zoomed, accuracy: 2, "Pinch zoom goes below the text size")

        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        try await Task.sleep(for: .seconds(2))
        let screen = app.windows.firstMatch.frame
        let landscape = pageSize(in: app)
        // 400 CSS pixels of height, or all there is at 100 percent.
        XCTAssertGreaterThanOrEqual(landscape.height, min(400, min(screen.width, screen.height)) - 1, "The zoom did not follow the rotation")
        save(app, as: "fixture-largest-text-landscape")
    }

    /// A page whose process stops twice in a row waits for Try again, also
    /// at the largest text size and in landscape. The stops come from a
    /// debug-only hook (CUEVOTE_DEBUG_STOP_PAGE): WebKit has no public way.
    @MainActor
    func testPageThatKeepsStoppingShowsTryAgain() async throws {
        let page = try FixturePage(html: Self.alertPage)
        let url = try await page.start()
        defer {
            page.stop()
            XCUIDevice.shared.orientation = .portrait
        }

        for textSize in [nil, Self.largestTextSize] {
            let app = launch(url, textSize: textSize, environment: ["CUEVOTE_DEBUG_STOP_PAGE": "2"])
            XCTAssertTrue(app.staticTexts["The page stopped"].waitForExistence(timeout: Self.timeout))
            let retry = app.buttons["Try again"]
            XCTAssertTrue(retry.isHittable)
            save(app, as: textSize == nil ? "page-stopped" : "page-stopped-largest-text")
            if textSize != nil {
                // Landscape has no room for the whole message: it scrolls.
                XCUIDevice.shared.orientation = .landscapeLeft
                try await Task.sleep(for: .seconds(1))
                save(app, as: "page-stopped-largest-text-landscape")
                if !retry.waitForHittable(timeout: 3) {
                    app.swipeUp()
                    save(app, as: "page-stopped-largest-text-landscape-scrolled")
                }
                XCTAssertTrue(retry.waitForHittable(timeout: Self.timeout), "Try again is out of reach in landscape")
                XCUIDevice.shared.orientation = .portrait
            }
            retry.tap()
            XCTAssertTrue(app.buttons["Alert"].waitForExistence(timeout: Self.timeout))
            XCTAssertFalse(app.staticTexts["The page stopped"].exists)
            app.terminate()
        }
    }

    /// CueVote's page without its script stays empty. The app loads it again
    /// by itself; empty once more, it waits for Try again.
    @MainActor
    func testEmptyPageLoadsAgain() async throws {
        let empty = FixturePage.Answer(html: #"<!doctype html><html><body><div id="root"></div></body></html>"#)
        for loads in 1...2 {
            let page = try FixturePage(html: Self.alertPage, before: Array(repeating: empty, count: loads))
            let app = launch(try await page.start())
            defer { page.stop() }
            if loads == 2 {
                XCTAssertTrue(app.staticTexts["The page stopped"].waitForExistence(timeout: 2 * Self.timeout))
                XCTAssertFalse(app.buttons["Alert"].exists)
                app.buttons["Try again"].tap()
            }
            // Ten seconds pass before the app calls a page empty, more on a busy Mac.
            XCTAssertTrue(app.buttons["Alert"].waitForExistence(timeout: 2 * Self.timeout), "The page did not load again")
            XCTAssertFalse(app.staticTexts["The page stopped"].exists)
            app.terminate()
        }
    }

    /// An error page of the server is no CueVote: the app says so, and Try
    /// again loads the page.
    @MainActor
    func testServerErrorShowsTryAgain() async throws {
        let error = FixturePage.Answer(status: "502 Bad Gateway", html: "<h1>502 Bad Gateway</h1>")
        let page = try FixturePage(html: Self.alertPage, before: [error])
        let app = launch(try await page.start())
        defer { page.stop() }
        XCTAssertTrue(app.staticTexts["CueVote can't be reached"].waitForExistence(timeout: Self.timeout))
        XCTAssertFalse(app.staticTexts["502 Bad Gateway"].exists)
        save(app, as: "server-error")
        app.buttons["Try again"].tap()
        XCTAssertTrue(app.buttons["Alert"].waitForExistence(timeout: Self.timeout))
        XCTAssertFalse(app.staticTexts["CueVote can't be reached"].exists)
    }

    // MARK: The web client, from a local CueVote

    /// The lobby's create card while nobody is signed in. With Sign in with
    /// Apple on the server it opens the sign-in sheet. Otherwise it calls
    /// alert(), the page's own trigger for a system alert, and the text
    /// depends on the server: no sign-in in the app (no Sign in with Apple
    /// configured), no cookie consent yet, or signed out.
    @MainActor
    func testLobbyAlertFromTheWebClient() throws {
        let app = launch(try localCueVote())
        let labels = ["Sign-in is not available in the app right now.", "Accept cookies", "Log in to create"]
        let card = app.buttons.matching(NSPredicate(format: "label IN %@", labels)).firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: Self.timeout))
        let text = card.label
        card.tap()
        let alert = app.alerts.firstMatch
        let apple = app.buttons["Sign in with Apple"]
        let answer = firstToAppear([alert, apple], timeout: Self.timeout)
        XCTAssertNotNil(answer, "Neither an alert nor the sign-in sheet")
        if answer == 1 {
            XCTAssertEqual(text, "Log in to create")
            save(app, as: "lobby-sign-in")
            app.buttons["Close"].firstMatch.tap()
            XCTAssertTrue(apple.waitForNonExistence(timeout: Self.timeout))
        } else if answer == 0 {
            XCTAssertTrue(alert.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch.exists, "The alert does not say \(text)")
            save(app, as: "lobby-alert")
            alert.buttons["OK"].tap()
            XCTAssertTrue(alert.waitForNonExistence(timeout: Self.timeout))
        }
        XCTAssertEqual(app.state, .runningForeground)
    }

    /// The share sheet carries the channel's QR code; Save Image asks for
    /// Photos with the app's purpose string and saves without stopping the
    /// app.
    @MainActor
    func testShareSheetSavesTheQRCode() throws {
        let app = launch(try localCueVote().appending(path: "room/uitest"))
        joinChannel(app)
        openShareSheet(app)

        let saveImage = app.descendants(matching: .any).matching(identifier: "Save Image").firstMatch
        XCTAssertTrue(saveImage.waitForExistence(timeout: Self.timeout), "The share sheet offers no Save Image")
        save(app, as: "share-sheet")
        saveImage.tap()

        // The system writes this alert in the simulator's language, which
        // launch() does not change, with the app's purpose string in that
        // language. Every translation names the QR code, and Allow is the
        // second of the two buttons in every language.
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let permission = springboard.alerts.firstMatch
        if permission.waitForExistence(timeout: 5) {
            save(app, as: "photos-permission")
            let text = permission.staticTexts.allElementsBoundByIndex.map(\.label).joined(separator: " ")
            if Locale.preferredLanguages.first?.hasPrefix("en") == true {
                XCTAssertTrue(text.contains("CueVote saves the channel's QR code to your photos"), text)
            } else {
                XCTAssertTrue(text.contains("QR"), text)
            }
            XCTAssertEqual(permission.buttons.count, 2)
            permission.buttons.element(boundBy: 1).tap()
        }
        XCTAssertTrue(app.buttons["Share link"].waitForExistence(timeout: Self.timeout))
        XCTAssertEqual(app.state, .runningForeground)
        save(app, as: "after-save-image")
    }

    /// The channel at the largest text size, upright and on its side: the
    /// page zooms only as far as the channel still fits, so the zoom never
    /// makes it ask for a larger window, and its controls stay on the screen.
    @MainActor
    func testChannelAtLargestTextSize() throws {
        let app = launch(try localCueVote().appending(path: "room/uitest"), textSize: Self.largestTextSize)
        defer { XCUIDevice.shared.orientation = .portrait }
        joinChannel(app)
        let share = app.buttons["Share channel"]
        XCTAssertTrue(share.waitForExistence(timeout: Self.timeout))
        save(app, as: "channel-largest-text")
        XCTAssertFalse(app.staticTexts["Window too small"].exists, "The channel asks for a larger window")
        let screen = app.windows.firstMatch.frame
        for control in [share, app.buttons["More"], app.buttons["Submit"]] {
            XCTAssertTrue(screen.contains(control.frame), "\(control.label) is off the screen")
        }

        XCUIDevice.shared.orientation = .landscapeLeft
        let tooSmall = app.staticTexts["Window too small"].waitForExistence(timeout: 3)
        save(app, as: "channel-largest-text-landscape")
        // A channel needs 400 CSS pixels of height. A phone shorter than 400
        // points has too little at any text size, zoom or not.
        if min(screen.width, screen.height) >= 400 {
            XCTAssertFalse(tooSmall, "The zoom makes the channel too small in landscape")
        }
    }

    /// The field for a title stands right above the keyboard, and with the
    /// keyboard down the channel fills the screen again, at the default and at
    /// the largest text size.
    @MainActor
    func testChannelFollowsTheKeyboard() throws {
        for textSize in [nil, Self.largestTextSize] {
            let app = launch(try localCueVote().appending(path: "room/uitest"), textSize: textSize)
            let submit = app.buttons["Submit"]
            if !submit.waitForExistence(timeout: 5) { joinChannel(app) }
            XCTAssertTrue(submit.waitForExistence(timeout: Self.timeout))
            let atRest = submit.frame

            // tap() on the field itself hits its corner in a zoomed page.
            let field = app.webViews.textFields.firstMatch
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            guard app.keyboards.firstMatch.waitForExistence(timeout: 5) else {
                throw XCTSkip("No on-screen keyboard: turn off Connect Hardware Keyboard in the simulator.")
            }
            // Previous, Next and the button that closes the keyboard. Its label
            // changes with iOS ("Done", "selected").
            let bar = app.toolbars.firstMatch
            XCTAssertTrue(bar.waitForExistence(timeout: 5))
            XCTAssertTrue(waitUntil { (0..<34).contains(bar.frame.minY - submit.frame.maxY) },
                          "\(bar.frame.minY - submit.frame.maxY) points between the field and the keyboard's bar")
            save(app, as: "channel-typing-\(textSize == nil ? "default" : "largest")")

            bar.buttons.element(boundBy: bar.buttons.count - 1).tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
            XCTAssertTrue(waitUntil { abs(submit.frame.maxY - atRest.maxY) <= 2 },
                          "The field ends at \(submit.frame.maxY) instead of \(atRest.maxY)")
            save(app, as: "channel-after-typing-\(textSize == nil ? "default" : "largest")")
        }
    }

    // MARK: Helpers

    @MainActor
    private func launch(_ url: URL, textSize: String? = nil, environment: [String: String] = [:]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["CUEVOTE_BASE_URL"] = url.absoluteString
        app.launchEnvironment.merge(environment) { $1 }
        if let textSize { app.launchArguments += ["-UIPreferredContentSizeCategoryName", textSize] }
        // The tests look for English words, and a new simulator takes its
        // language from the Mac.
        app.launchArguments += ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        return app
    }

    /// The local CueVote's address, or a skip.
    private func localCueVote() throws -> URL {
        guard let raw = ProcessInfo.processInfo.environment["CUEVOTE_BASE_URL"], let url = URL(string: raw) else {
            throw XCTSkip("Set TEST_RUNNER_CUEVOTE_BASE_URL to a local CueVote (README, UI tests).")
        }
        return url
    }

    /// Whether the condition comes true within five seconds, while the page
    /// still moves.
    @MainActor
    private func waitUntil(_ condition: () -> Bool) -> Bool {
        let end = Date.now.addingTimeInterval(5)
        while !condition() {
            if Date.now > end { return false }
            RunLoop.current.run(until: .now.addingTimeInterval(0.2))
        }
        return true
    }

    /// The index of the first of the elements that shows within the
    /// timeout, or nil when none does.
    @MainActor
    private func firstToAppear(_ elements: [XCUIElement], timeout: TimeInterval) -> Int? {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let index = elements.firstIndex(where: { $0.exists }) { return index }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return nil
    }

    @MainActor
    private func alertButtons(in app: XCUIApplication) -> [String] {
        let alert = app.alerts.firstMatch
        XCTAssertTrue(alert.waitForExistence(timeout: Self.timeout), "No alert")
        return alert.buttons.allElementsBoundByIndex.map(\.label)
    }

    @MainActor
    private func answerAlert(in app: XCUIApplication, saying message: String, tap button: String, file: StaticString = #filePath, line: UInt = #line) {
        let alert = app.alerts.firstMatch
        XCTAssertTrue(alert.waitForExistence(timeout: Self.timeout), "No alert", file: file, line: line)
        XCTAssertTrue(alert.staticTexts[message].exists, "The alert does not say \(message)", file: file, line: line)
        alert.buttons[button].tap()
        XCTAssertTrue(alert.waitForNonExistence(timeout: Self.timeout), file: file, line: line)
    }

    @MainActor
    private func expectResult(_ text: String, in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(app.staticTexts[text].waitForExistence(timeout: Self.timeout), "The page did not get \(text)", file: file, line: line)
    }

    /// The page's own size in CSS pixels, as the page shows it.
    @MainActor
    private func pageSize(in app: XCUIApplication) -> CGSize {
        let numbers = pageNumbers(in: app)
        return CGSize(width: numbers[0], height: numbers[1])
    }

    /// The width the page lays out at, in CSS pixels.
    @MainActor
    private func layoutWidth(in app: XCUIApplication) -> CGFloat {
        pageNumbers(in: app)[2]
    }

    /// The page's line "page <width> x <height> of <layout width>".
    @MainActor
    private func pageNumbers(in app: XCUIApplication) -> [CGFloat] {
        let line = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'page '")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: Self.timeout))
        let numbers = line.label.split { !$0.isNumber }.compactMap { Double($0) }.map { CGFloat($0) }
        guard numbers.count == 3 else {
            XCTFail("No page size in \(line.label)")
            return [0, 0, 0]
        }
        return numbers
    }

    @MainActor
    private func probeWidth(in app: XCUIApplication) -> CGFloat {
        let probe = app.images["Zoom probe"]
        XCTAssertTrue(probe.waitForExistence(timeout: Self.timeout))
        return probe.frame.width
    }

    /// Past the first screen of a channel, as a guest. The box that lets
    /// YouTube load stays empty: taking part works without it, and no test
    /// here needs a video.
    @MainActor
    private func joinChannel(_ app: XCUIApplication) {
        let join = app.buttons["Join channel"]
        guard join.waitForExistence(timeout: Self.timeout) else { return }
        // The button is off while the page checks the channel, and the page
        // passes over a tap in the first moment of the screen.
        for _ in 0..<10 {
            if join.exists, join.isEnabled { join.tap() }
            if join.waitForNonExistence(timeout: 1) { return }
        }
        XCTFail("The channel did not open")
    }

    @MainActor
    private func openShareSheet(_ app: XCUIApplication) {
        let share = app.buttons["Share channel"]
        XCTAssertTrue(share.waitForExistence(timeout: Self.timeout))
        share.tap()
        let shareLink = app.buttons["Share link"]
        XCTAssertTrue(shareLink.waitForExistence(timeout: Self.timeout))
        shareLink.tap()
    }

    /// Keeps a screenshot with the test result, and in CUEVOTE_UI_SHOTS
    /// (a folder on the Mac) when the run sets it.
    @MainActor
    private func save(_ app: XCUIApplication, as name: String) {
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let folder = ProcessInfo.processInfo.environment["CUEVOTE_UI_SHOTS"] {
            try? shot.pngRepresentation.write(to: URL(fileURLWithPath: folder).appendingPathComponent("ios-\(name).png"))
        }
    }

    // MARK: Page

    /// Buttons for the three page alerts, a line for the answer, the page's
    /// size and the width it lays out at, and a box of 100 CSS pixels to
    /// measure the zoom by.
    private static let alertPage = """
    <!doctype html>
    <html lang="en">
    <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <title>Page alerts</title>
    <style>
      body { margin: 0; padding: 72px 20px; background: #0a0a09; color: #f5f5f4; font: 17px -apple-system, sans-serif; }
      button { display: block; margin: 0 0 12px; padding: 12px 18px; font: inherit; }
      #probe { width: 100px; height: 100px; background: #f97316; }
    </style>
    </head>
    <body>
    <button onclick="alert('Accept cookies first'); show('alert: closed')">Alert</button>
    <button onclick="show('confirm: ' + confirm('Leave the channel?'))">Confirm</button>
    <button onclick="show('prompt: ' + prompt('Channel name', 'Late Night'))">Prompt</button>
    <p id="result">ready</p>
    <p id="size"></p>
    <div id="probe" role="img" aria-label="Zoom probe"></div>
    <script>
    function show(text) { document.getElementById('result').textContent = text; }
    function size() { document.getElementById('size').textContent = 'page ' + innerWidth + ' x ' + innerHeight + ' of ' + document.documentElement.scrollWidth; }
    size();
    addEventListener('resize', size);
    </script>
    </body>
    </html>
    """
}

private extension XCUIElement {
    @MainActor
    func waitForHittable(timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if exists && isHittable { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return false
    }
}
