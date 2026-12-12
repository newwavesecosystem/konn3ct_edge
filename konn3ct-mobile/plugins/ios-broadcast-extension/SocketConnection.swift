import Foundation

/// AF_UNIX stream socket client that streams HTTP-framed JPEG video frames
/// from the iOS/iPadOS ReplayKit Broadcast Upload Extension to react-native-webrtc's
/// ScreenCapturer (`rtc_SSFD` inside the shared App Group container).
final class SocketConnection: NSObject {
    var didOpen: (() -> Void)?
    var didClose: ((Error?) -> Void)?

    private let filePath: String
    private var socketHandle: Int32 = -1
    private var address: sockaddr_un?

    private var inputStream: InputStream?
    private var outputStream: OutputStream?
    private var networkQueue: DispatchQueue?
    private var shouldKeepRunning = false
    private var isWriting = false
    private let writeLock = NSLock()

    init?(filePath path: String) {
        self.filePath = path
        super.init()

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)

        let pathBytes = path.utf8CString
        let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
        guard pathBytes.count <= maxLen else {
            NSLog("[Konn3ctBroadcast] Socket path too long: %@", path)
            return nil
        }

        withUnsafeMutablePointer(to: &addr.sun_path.0) { ptr in
            pathBytes.withUnsafeBufferPointer { buf in
                if let base = buf.baseAddress {
                    memcpy(ptr, base, buf.count)
                }
            }
        }
        self.address = addr
    }

    func open() -> Bool {
        guard var addr = self.address else { return false }

        socketHandle = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard socketHandle >= 0 else {
            NSLog("[Konn3ctBroadcast] Failed to create AF_UNIX socket")
            return false
        }

        // Prevent SIGPIPE from crashing the extension if the host app closes the socket
        var noSigPipe: Int32 = 1
        setsockopt(socketHandle, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

        let addrLen = socklen_t(MemoryLayout<sockaddr_un>.size)
        let connectResult = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockAddrPtr in
                Darwin.connect(socketHandle, sockAddrPtr, addrLen)
            }
        }

        guard connectResult == 0 else {
            Darwin.close(socketHandle)
            socketHandle = -1
            return false
        }

        var readStreamUnmanaged: Unmanaged<CFReadStream>?
        var writeStreamUnmanaged: Unmanaged<CFWriteStream>?
        CFStreamCreatePairWithSocket(
            kCFAllocatorDefault,
            socketHandle,
            &readStreamUnmanaged,
            &writeStreamUnmanaged
        )

        guard
            let readStream = readStreamUnmanaged?.takeRetainedValue() as InputStream?,
            let writeStream = writeStreamUnmanaged?.takeRetainedValue() as OutputStream?
        else {
            Darwin.close(socketHandle)
            socketHandle = -1
            return false
        }

        inputStream = readStream
        outputStream = writeStream

        readStream.delegate = self
        writeStream.delegate = self

        readStream.setProperty(kCFBooleanTrue, forKey: Stream.PropertyKey(kCFStreamPropertyShouldCloseNativeSocket as String))
        writeStream.setProperty(kCFBooleanTrue, forKey: Stream.PropertyKey(kCFStreamPropertyShouldCloseNativeSocket as String))

        let queue = DispatchQueue(label: "com.konn3ct.broadcast.socket", qos: .userInitiated)
        networkQueue = queue
        shouldKeepRunning = true

        queue.async { [weak self] in
            guard let self = self else { return }
            let runLoop = RunLoop.current
            self.inputStream?.schedule(in: runLoop, forMode: .default)
            self.outputStream?.schedule(in: runLoop, forMode: .default)
            self.inputStream?.open()
            self.outputStream?.open()

            while self.shouldKeepRunning && runLoop.run(mode: .default, before: Date(timeIntervalSinceNow: 0.1)) {}
        }

        return true
    }

    func close() {
        shouldKeepRunning = false
        inputStream?.delegate = nil
        outputStream?.delegate = nil
        inputStream?.close()
        outputStream?.close()
        inputStream = nil
        outputStream = nil
        if socketHandle >= 0 {
            Darwin.close(socketHandle)
            socketHandle = -1
        }
    }

    /// Writes a framed JPEG payload to the host app if the stream is ready.
    /// Drops the frame rather than blocking if a previous write is still in progress,
    /// keeping memory well below Apple's 50 MB Broadcast Extension limit.
    func writeToStream(data: Data) -> Bool {
        writeLock.lock()
        if isWriting {
            writeLock.unlock()
            return false
        }
        guard let stream = outputStream, stream.streamStatus == .open, stream.hasSpaceAvailable else {
            writeLock.unlock()
            return false
        }
        isWriting = true
        writeLock.unlock()

        defer {
            writeLock.lock()
            isWriting = false
            writeLock.unlock()
        }

        let totalBytes = data.count
        var bytesWritten = 0

        let success = data.withUnsafeBytes { rawBuffer -> Bool in
            guard let basePtr = rawBuffer.bindMemory(to: UInt8.self).baseAddress else {
                return false
            }
            while bytesWritten < totalBytes {
                if !shouldKeepRunning { return false }
                let written = stream.write(basePtr.advanced(by: bytesWritten), maxLength: totalBytes - bytesWritten)
                if written < 0 {
                    return false
                }
                if written == 0 {
                    break
                }
                bytesWritten += written
            }
            return bytesWritten == totalBytes
        }

        return success
    }
}

extension SocketConnection: StreamDelegate {
    func stream(_ aStream: Stream, handle eventCode: Stream.Event) {
        switch eventCode {
        case .openCompleted:
            if aStream === outputStream {
                didOpen?()
            }
        case .endEncountered:
            close()
            didClose?(nil)
        case .errorOccurred:
            let err = aStream.streamError
            close()
            didClose?(err)
        default:
            break
        }
    }

    func stream(_ aStream: Stream, handleEvent eventCode: Stream.Event) {
        stream(aStream, handle: eventCode)
    }
}
