import Foundation
import Network

/// One web page, served by the test itself on the loopback interface. The app
/// loads it as its start page (CUEVOTE_BASE_URL) and trusts it as it trusts
/// a local CueVote, so the page alerts and the text size can be tested
/// without a CueVote server. The port is whatever the system hands out.
final class FixturePage: Sendable {
    private let listener: NWListener
    private let response: Data

    init(html: String) throws {
        let parameters = NWParameters.tcp
        parameters.requiredInterfaceType = .loopback
        listener = try NWListener(using: parameters, on: .any)
        let body = Data(html.utf8)
        let head = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(body.count)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        response = Data(head.utf8) + body
    }

    /// Starts serving; returns the page's address.
    func start() async throws -> URL {
        let queue = DispatchQueue(label: "com.cuevote.uitests.fixture")
        let response = response
        listener.newConnectionHandler = { connection in
            connection.start(queue: queue)
            // Any request gets the page: the app asks for "/" and its favicon.
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { _, _, _, _ in
                connection.send(content: response, completion: .contentProcessed { _ in connection.cancel() })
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

    func stop() {
        listener.cancel()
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
