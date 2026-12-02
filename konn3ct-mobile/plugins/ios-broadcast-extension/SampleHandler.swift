import ReplayKit
import CoreImage
import ImageIO
import UIKit

/// ReplayKit Broadcast Upload Extension for Konn3ct (iOS & iPadOS).
///
/// Captures screen sample buffers and streams HTTP-framed JPEG frames over
/// the shared App Group Unix socket (`rtc_SSFD`) consumed by react-native-webrtc's
/// `ScreenCapturer.m`.
final class SampleHandler: RPBroadcastSampleHandler {

    private static let socketFileName = "rtc_SSFD"
    private static let defaultAppGroup = "group.com.konn3ct"
    private static let maxDimension: CGFloat = 1280.0
    private static let minFrameIntervalSec: CFTimeInterval = 1.0 / 15.0 // ~15 fps cap to stay well under 50 MB RAM
    private static let jpegQuality: CGFloat = 0.45

    private var clientConnection: SocketConnection?
    private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
    private let frameQueue = DispatchQueue(label: "com.konn3ct.broadcast.frames", qos: .userInitiated)
    private var lastFrameTimestamp: CFTimeInterval = 0
    private var isProcessingFrame = false

    private var socketFilePath: String? {
        let appGroup = (Bundle.main.infoDictionary?["RTCAppGroupIdentifier"] as? String) ?? Self.defaultAppGroup
        guard let containerURL = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) else {
            NSLog("[Konn3ctBroadcast] Missing App Group container for %@", appGroup)
            return nil
        }
        return containerURL.appendingPathComponent(Self.socketFileName).path
    }

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        guard let filePath = socketFilePath else {
            finishBroadcastWithError(
                NSError(
                    domain: "com.konn3ct.broadcast",
                    code: -1,
                    userInfo: [NSLocalizedDescriptionKey: "Screen sharing App Group is not configured."]
                )
            )
            return
        }

        // Retry briefly in case the host app is still binding the Unix socket via getDisplayMedia()
        var connected = false
        for attempt in 0..<20 {
            guard let connection = SocketConnection(filePath: filePath) else { break }
            connection.didClose = { [weak self] _ in
                self?.finishBroadcastWithError(
                    NSError(
                        domain: "com.konn3ct.broadcast",
                        code: 0,
                        userInfo: [NSLocalizedDescriptionKey: "Screen sharing stopped."]
                    )
                )
            }
            if connection.open() {
                self.clientConnection = connection
                connected = true
                NSLog("[Konn3ctBroadcast] Connected to host socket on attempt %d", attempt + 1)
                break
            }
            Thread.sleep(forTimeInterval: 0.1)
        }

        if !connected {
            finishBroadcastWithError(
                NSError(
                    domain: "com.konn3ct.broadcast",
                    code: -2,
                    userInfo: [NSLocalizedDescriptionKey: "Please start screen sharing from inside an active Konn3ct meeting."]
                )
            )
        }
    }

    override func broadcastPaused() {
        // No-op: host retains last frame until resumed
    }

    override func broadcastResumed() {
        // No-op: frames resume automatically
    }

    override func broadcastFinished() {
        clientConnection?.close()
        clientConnection = nil
    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
        guard sampleBufferType == .video else { return }
        guard let connection = clientConnection else { return }

        let now = CACurrentMediaTime()
        if now - lastFrameTimestamp < Self.minFrameIntervalSec || isProcessingFrame {
            return
        }

        guard let imageBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }

        var orientation = CGImagePropertyOrientation.up
        if let orientationAttachment = CMGetAttachment(
            sampleBuffer,
            key: RPVideoSampleOrientationKey as CFString,
            attachmentModeOut: nil
        ) as? NSNumber {
            orientation = CGImagePropertyOrientation(rawValue: orientationAttachment.uint32Value) ?? .up
        }

        lastFrameTimestamp = now
        isProcessingFrame = true

        // Retain pixel buffer across async dispatch on frameQueue
        let retainedBuffer = imageBuffer
        frameQueue.async { [weak self] in
            guard let self = self else { return }
            defer { self.isProcessingFrame = false }

            autoreleasepool {
                guard let framed = self.encodeFramedMessage(pixelBuffer: retainedBuffer, orientation: orientation) else {
                    return
                }
                _ = connection.writeToStream(data: framed)
            }
        }
    }

    private func encodeFramedMessage(
        pixelBuffer: CVImageBuffer,
        orientation: CGImagePropertyOrientation
    ) -> Data? {
        var ciImage = CIImage(cvPixelBuffer: pixelBuffer)
        let originalWidth = ciImage.extent.width
        let originalHeight = ciImage.extent.height
        guard originalWidth > 0, originalHeight > 0 else { return nil }

        let maxSide = max(originalWidth, originalHeight)
        if maxSide > Self.maxDimension {
            let scale = Self.maxDimension / maxSide
            ciImage = ciImage.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        }

        let targetWidth = Int(ciImage.extent.width.rounded())
        let targetHeight = Int(ciImage.extent.height.rounded())
        guard targetWidth > 0, targetHeight > 0 else { return nil }

        guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
              let jpegData = ciContext.jpegRepresentation(
                of: ciImage,
                colorSpace: colorSpace,
                options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: Self.jpegQuality]
              )
        else {
            return nil
        }

        let header =
            "HTTP/1.1 200 OK\r\n" +
            "Content-Length: \(jpegData.count)\r\n" +
            "Buffer-Width: \(targetWidth)\r\n" +
            "Buffer-Height: \(targetHeight)\r\n" +
            "Buffer-Orientation: \(orientation.rawValue)\r\n" +
            "\r\n"

        guard var messageData = header.data(using: .utf8) else { return nil }
        messageData.append(jpegData)
        return messageData
    }
}
