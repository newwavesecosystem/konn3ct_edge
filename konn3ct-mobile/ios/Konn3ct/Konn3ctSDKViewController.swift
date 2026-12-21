import UIKit
import React

/**
 * Konn3ctSDKViewController - Native iOS UIViewController wrapper for embedding Konn3ct React Native Engine into iOS apps (.xcframework).
 */
@objc public class Konn3ctSDKViewController: UIViewController {
    private var roomId: String
    private var meetingToken: String
    private var signalUrl: String?
    private var onLeaveCallback: (() -> Void)?

    @objc public init(roomId: String, meetingToken: String, signalUrl: String? = null, onLeave: (() -> Void)? = nil) {
        self.roomId = roomId
        self.meetingToken = meetingToken
        self.signalUrl = signalUrl
        self.onLeaveCallback = onLeave
        super.init(nibName: null, bundle: null)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override public func viewDidLoad() {
        super.viewDidLoad()

        var initialProps: [String: Any] = [
            "roomId": roomId,
            "meetingToken": meetingToken
        ]
        if let signalUrl = signalUrl {
            initialProps["signalUrl"] = signalUrl
        }

        let jsCodeLocation = Bundle.main.url(forResource: "main", withExtension: "jsbundle")
            ?? RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")!

        let rootView = RCTRootView(
            bundleURL: jsCodeLocation,
            moduleName: "konn3ct-mobile",
            initialProperties: initialProps,
            launchOptions: nil
        )

        rootView.frame = self.view.bounds
        rootView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        self.view.addSubview(rootView)
    }

    /**
     * Helper factory method for Objective-C and Swift consumers to instantiate the UIViewController.
     */
    @objc public static func create(
        roomId: String,
        meetingToken: String,
        signalUrl: String? = null,
        onLeave: (() -> Void)? = nil
    ) -> UIViewController {
        let vc = Konn3ctSDKViewController(
            roomId: roomId,
            meetingToken: meetingToken,
            signalUrl: signalUrl,
            onLeave: onLeave
        )
        vc.modalPresentationStyle = .fullScreen
        return vc
    }
}
