import Foundation
import Network

/// One web page, served by the test itself on the loopback interface. The app
/// loads it as its start page (CUEVOTE_BASE_URL) and trusts it as it trusts
/// a local CueVote, so the page alerts and the text size can be tested
/// without a CueVote server. The port is whatever the system hands out.
///
/// `before`: what the first loads of the page get instead, one after the other.
final class FixturePage: Sendable {
    struct Answer {
        var status = "200 OK"
        let html: String
    }

    private let listener: NWListener
    private let responses: Responses

    init(html: String, before: [Answer] = []) throws {
        let parameters = NWParameters.tcp
        parameters.requiredInterfaceType = .loopback
        listener = try NWListener(using: parameters, on: .any)
        responses = Responses(first: before.map(Self.response), then: Self.response(Answer(html: html)))
    }

    private static func response(_ answer: Answer) -> Data {
        let body = Data(answer.html.utf8)
        let head = "HTTP/1.1 \(answer.status)\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(body.count)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        return Data(head.utf8) + body
    }

    /// Starts serving; returns the page's address.
    func start() async throws -> URL {
        let queue = DispatchQueue(label: "com.cuevote.uitests.fixture")
        let responses = responses
        listener.newConnectionHandler = { connection in
            connection.start(queue: queue)
            // Any request gets the page: the app asks for "/" and its favicon.
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { request, _, _, _ in
                let isPage = request.map { String(decoding: $0, as: UTF8.self).hasPrefix("GET / ") } ?? false
                connection.send(content: responses.next(isPage: isPage), completion: .contentProcessed { _ in connection.cancel() })
            }
        }
        let port: UInt16 = try await withCheckedThrowingContinuation { continuation in
            let once = Once(continuation)
            listener.stateUpdateHandler = { [listener] state in
                switch state {
                case .ready: once.resume(with: .success(listener.port?.rawValue ?? 0))
                case .failed(let error): once.resume(with: .failure(error))
                case .cancelled: once.resume(with: .failure(CancellationError()))
                default: break
                }
            }
            listener.start(queue: queue)
        }
        guard port != 0, let url = URL(string: "http://localhost:\(port)/") else { throw URLError(.cannotConnectToHost) }
        return url
    }

    /// How often the app asked for the page.
    var loads: Int { responses.pages }

    func stop() {
        listener.cancel()
    }
}

/// The answers in their order; the last one stays.
private final class Responses: @unchecked Sendable {
    private let lock = NSLock()
    private var first: [Data]
    private let last: Data
    private var count = 0

    init(first: [Data], then last: Data) {
        self.first = first
        self.last = last
    }

    var pages: Int { lock.withLock { count } }

    func next(isPage: Bool) -> Data {
        lock.lock()
        defer { lock.unlock() }
        if isPage { count += 1 }
        return isPage && !first.isEmpty ? first.removeFirst() : last
    }
}

/// Resumes a continuation once, however often the listener reports.
private final class Once<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<T, Error>?

    init(_ continuation: CheckedContinuation<T, Error>) {
        self.continuation = continuation
    }

    func resume(with result: Result<T, Error>) {
        lock.lock()
        let taken = continuation
        continuation = nil
        lock.unlock()
        taken?.resume(with: result)
    }
}
