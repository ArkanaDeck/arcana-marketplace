import UIKit
import Capacitor
import WebKit
import Security
import AuthenticationServices
import StoreKit

final class ArkCardsBridgeViewController: CAPBridgeViewController, WKScriptMessageHandler, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    private let sessionMessageName = "arkCardsSession"
    private let formMessageName = "arkCardsForm"
    private let sessionTokenMessageName = "cacheSessionToken"
    private let appleSignInMessageName = "arkCardsAppleSignIn"
    private let purchaseMessageName = "arkCardsPurchase"
    private var transactionUpdatesTask: Task<Void, Never>?
    private var appleAuthorizationController: ASAuthorizationController?
    private var isPurchaseBridgeReady = false
    private var pendingTransactions: [String: (jws: String, transaction: Transaction)] = [:]
    private let keychainService = "arkcards-session"
    private let keychainAccount = "arkcards-session"
    private weak var observedWebView: WKWebView?
    private var hasInstalledSessionBootstrap = false
    private var isAuthenticated = false {
        didSet { updateProfileActions() }
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.webView?.configuration.userContentController.add(self, name: sessionMessageName)
        bridge?.webView?.configuration.userContentController.add(self, name: formMessageName)
        bridge?.webView?.configuration.userContentController.add(self, name: sessionTokenMessageName)
        bridge?.webView?.configuration.userContentController.add(self, name: appleSignInMessageName)
        bridge?.webView?.configuration.userContentController.add(self, name: purchaseMessageName)
        #if DEBUG
        let pushEnvironment = "sandbox"
        #else
        let pushEnvironment = "production"
        #endif
        let pushBootstrap = WKUserScript(
            source: "window.arkCardsPushEnvironment = '\(pushEnvironment)';",
            injectionTime: .atDocumentStart, forMainFrameOnly: true
        )
        bridge?.webView?.configuration.userContentController.addUserScript(pushBootstrap)
        listenForTransactionUpdates()
        if let webView = bridge?.webView {
            observedWebView = webView
            webView.addObserver(self, forKeyPath: #keyPath(WKWebView.isLoading), options: [.new], context: nil)
            restoreSessionToken(in: webView)
        }
        updateProfileActions()
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(restoreViewportAfterKeyboardHide),
            name: UIResponder.keyboardDidHideNotification,
            object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self, name: UIResponder.keyboardDidHideNotification, object: nil)
        observedWebView?.removeObserver(self, forKeyPath: #keyPath(WKWebView.isLoading))
        bridge?.webView?.configuration.userContentController.removeScriptMessageHandler(forName: sessionMessageName)
        bridge?.webView?.configuration.userContentController.removeScriptMessageHandler(forName: formMessageName)
        bridge?.webView?.configuration.userContentController.removeScriptMessageHandler(forName: sessionTokenMessageName)
        bridge?.webView?.configuration.userContentController.removeScriptMessageHandler(forName: appleSignInMessageName)
        bridge?.webView?.configuration.userContentController.removeScriptMessageHandler(forName: purchaseMessageName)
        transactionUpdatesTask?.cancel()
    }

    @objc private func restoreViewportAfterKeyboardHide() {
        guard isViewLoaded, view.window != nil, let webView = bridge?.webView else { return }
        // WebKit can leave the outer document zoomed or panned after editing. Keep the inner form's scroll position.
        if webView.pageZoom != 1 {
            webView.pageZoom = 1
        }
        webView.layoutIfNeeded()
        let scrollView = webView.scrollView
        if scrollView.zoomScale != 1 {
            scrollView.setZoomScale(1, animated: false)
        }
        let origin = CGPoint(x: -scrollView.adjustedContentInset.left, y: -scrollView.adjustedContentInset.top)
        scrollView.setContentOffset(origin, animated: false)
    }

    override func observeValue(forKeyPath keyPath: String?, of object: Any?, change: [NSKeyValueChangeKey: Any]?, context: UnsafeMutableRawPointer?) {
        guard keyPath == #keyPath(WKWebView.isLoading),
              let webView = object as? WKWebView,
              webView === observedWebView,
              !webView.isLoading else {
            return
        }
        refreshAuthenticationFromHeader(in: webView)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              let appURL = bridge?.webView?.url,
              let frameURL = message.frameInfo.request.url,
              let appScheme = appURL.scheme,
              ["capacitor", "ionic"].contains(appScheme),
              frameURL.scheme == appScheme,
              frameURL.host == appURL.host,
              frameURL.port == appURL.port else { return }

        if message.name == purchaseMessageName {
            if let payload = message.body as? [String: Any],
               payload["action"] as? String == "fulfilled",
               let transactionId = payload["transactionId"] as? String {
                Task { await self.finishFulfilledTransaction(transactionId: transactionId) }
                return
            }
            if let payload = message.body as? [String: Any], payload["action"] as? String == "ready", message.frameInfo.isMainFrame {
                isPurchaseBridgeReady = true
                Task { await self.flushQueuedTransactions() }
                return
            }
            guard message.frameInfo.isMainFrame,
                  let payload = message.body as? [String: Any],
                  let productId = payload["productId"] as? String,
                  productId == "com.arkcards.app.drivetraffic",
                  let tokenString = payload["appAccountToken"] as? String,
                  let appAccountToken = UUID(uuidString: tokenString) else {
                sendPurchaseResult(["error": "Invalid purchase request."])
                return
            }
            Task { await self.purchase(productId: productId, appAccountToken: appAccountToken) }
            return
        }

        if message.name == appleSignInMessageName {
            guard message.frameInfo.isMainFrame,
                  let payload = message.body as? [String: Any],
                  let nonce = payload["nonce"] as? String,
                  !nonce.isEmpty else { return }
            DispatchQueue.main.async { [weak self] in self?.startAppleSignIn(hashedNonce: nonce) }
            return
        }

        if message.name == sessionTokenMessageName {
            if let token = message.body as? String {
                cacheSessionToken(token)
            } else if let payload = message.body as? [String: Any],
                      payload["action"] as? String == "clearSessionToken" {
                clearCachedSessionToken()
            }
            return
        }

        guard let payload = message.body as? [String: Any] else {
            return
        }

        DispatchQueue.main.async { [weak self] in
            if message.name == self?.sessionMessageName,
               let unreadCount = payload["unreadCount"] as? Int {
                UIApplication.shared.applicationIconBadgeNumber = max(0, unreadCount)
            }
            if message.name == self?.sessionMessageName,
               let authenticated = payload["authenticated"] as? Bool {
                self?.isAuthenticated = authenticated
            } else if message.name == self?.formMessageName,
                      payload["action"] as? String == "confirm-discard-listing" {
                self?.presentDiscardListingAlert()
            }
        }
    }

    private func cacheSessionToken(_ token: String) {
        guard isTokenValid(token) else {
            deleteSessionToken()
            return
        }
        saveSessionToken(token)
        if let webView = bridge?.webView {
            installSessionBootstrap(token, in: webView)
            injectSessionToken(token, into: webView)
        }
    }

    private func restoreSessionToken(in webView: WKWebView) {
        guard let token = loadSessionToken(), isTokenValid(token) else {
            deleteSessionToken()
            return
        }
        installSessionBootstrap(token, in: webView)
        injectSessionToken(token, into: webView)
    }

    private func saveSessionToken(_ token: String) {
        let query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: keychainService,
            kSecAttrAccount: keychainAccount,
        ]
        SecItemDelete(query as CFDictionary)
        var newItem = query
        newItem[kSecValueData] = Data(token.utf8)
        newItem[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(newItem as CFDictionary, nil)
    }

    private func loadSessionToken() -> String? {
        let query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: keychainService,
            kSecAttrAccount: keychainAccount,
            kSecReturnData: true,
            kSecMatchLimit: kSecMatchLimitOne,
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }

    private func deleteSessionToken() {
        let query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: keychainService,
            kSecAttrAccount: keychainAccount,
        ]
        SecItemDelete(query as CFDictionary)
    }

    private func clearCachedSessionToken() {
        deleteSessionToken()
        bridge?.webView?.evaluateJavaScript("window.sessionStorage.removeItem('arkcards-session-token');")
        isAuthenticated = false
    }

    private func isTokenValid(_ token: String) -> Bool {
        let components = token.split(separator: ".")
        guard components.count == 3 else { return false }
        var payload = String(components[1])
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        payload.append(String(repeating: "=", count: (4 - payload.count % 4) % 4))
        guard let data = Data(base64Encoded: payload),
              let claims = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let expiresAt = claims["exp"] as? TimeInterval else {
            return false
        }
        return Date().timeIntervalSince1970 < expiresAt - 30
    }

    private func installSessionBootstrap(_ token: String, in webView: WKWebView) {
        guard !hasInstalledSessionBootstrap, let tokenLiteral = jsonStringLiteral(for: token) else { return }
        let source = "window.sessionStorage.setItem('arkcards-session-token', \(tokenLiteral));"
        let script = WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        webView.configuration.userContentController.addUserScript(script)
        hasInstalledSessionBootstrap = true
    }

    private func injectSessionToken(_ token: String, into webView: WKWebView) {
        guard let tokenLiteral = jsonStringLiteral(for: token) else { return }
        webView.evaluateJavaScript("window.sessionStorage.setItem('arkcards-session-token', \(tokenLiteral));")
    }

    private func jsonStringLiteral(for value: String) -> String? {
        guard let data = try? JSONEncoder().encode(value) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private func startAppleSignIn(hashedNonce: String) {
        let request = ASAuthorizationAppleIDProvider().createRequest()
        request.requestedScopes = [.fullName, .email]
        request.nonce = hashedNonce
        let controller = ASAuthorizationController(authorizationRequests: [request])
        controller.delegate = self
        controller.presentationContextProvider = self
        appleAuthorizationController = controller
        controller.performRequests()
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        view.window ?? ASPresentationAnchor()
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard appleAuthorizationController === controller else { return }
        appleAuthorizationController = nil
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let tokenData = credential.identityToken,
              let token = String(data: tokenData, encoding: .utf8) else {
            sendAppleSignInResult(["error": "Apple did not return an identity token."])
            return
        }
        var result: [String: Any] = ["identityToken": token]
        if let codeData = credential.authorizationCode,
           let code = String(data: codeData, encoding: .utf8) {
            result["authorizationCode"] = code
        }
        if let name = credential.fullName {
            let formatted = PersonNameComponentsFormatter().string(from: name)
            if !formatted.isEmpty { result["fullName"] = formatted }
        }
        sendAppleSignInResult(result)
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        guard appleAuthorizationController === controller else { return }
        appleAuthorizationController = nil
        if (error as? ASAuthorizationError)?.code == .canceled {
            sendAppleSignInResult(["cancelled": true])
        } else {
            sendAppleSignInResult(["error": error.localizedDescription])
        }
    }

    private func sendAppleSignInResult(_ result: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: result),
              let json = String(data: data, encoding: .utf8) else { return }
        bridge?.webView?.evaluateJavaScript("window.__arkcardsAppleSignInResult && window.__arkcardsAppleSignInResult(\(json));")
    }

    @MainActor
    private func purchase(productId: String, appAccountToken: UUID) async {
        do {
            guard let product = try await Product.products(for: [productId]).first else {
                sendPurchaseResult(["error": "This promotion is not available right now."])
                return
            }
            let result = try await product.purchase(options: [.appAccountToken(appAccountToken)])
            switch result {
            case .success(let verification):
                guard case .verified(let transaction) = verification else {
                    sendPurchaseResult(["error": "The App Store could not verify this purchase."])
                    return
                }
                pendingTransactions[String(transaction.id)] = (verification.jwsRepresentation, transaction)
                sendPurchaseResult(["signedTransaction": verification.jwsRepresentation])
            case .pending:
                sendPurchaseResult(["pending": true])
            case .userCancelled:
                sendPurchaseResult(["cancelled": true])
            @unknown default:
                sendPurchaseResult(["error": "The purchase did not complete."])
            }
        } catch {
            sendPurchaseResult(["error": error.localizedDescription])
        }
    }

    // Delivers purchases that complete outside the purchase call, e.g. Ask to Buy approvals or interrupted purchases.
    private func listenForTransactionUpdates() {
        transactionUpdatesTask = Task.detached { [weak self] in
            for await verification in Transaction.unfinished {
                guard case .verified(let transaction) = verification else { continue }
                await self?.enqueueTransaction(jws: verification.jwsRepresentation, transaction: transaction)
            }
            for await verification in Transaction.updates {
                guard case .verified(let transaction) = verification else { continue }
                await self?.enqueueTransaction(jws: verification.jwsRepresentation, transaction: transaction)
            }
        }
    }

    @MainActor
    private func enqueueTransaction(jws: String, transaction: Transaction) async {
        guard transaction.productID == "com.arkcards.app.drivetraffic" else { return }
        pendingTransactions[String(transaction.id)] = (jws, transaction)
        if isPurchaseBridgeReady {
            sendPurchaseResult(["signedTransaction": jws, "deferred": true])
        }
    }

    @MainActor
    private func flushQueuedTransactions() async {
        for item in pendingTransactions.values {
            sendPurchaseResult(["signedTransaction": item.jws, "deferred": true])
        }
    }

    @MainActor
    private func finishFulfilledTransaction(transactionId: String) async {
        guard let item = pendingTransactions.removeValue(forKey: transactionId) else { return }
        await item.transaction.finish()
    }

    @MainActor
    private func sendPurchaseResult(_ result: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: result),
              let json = String(data: data, encoding: .utf8) else { return }
        bridge?.webView?.evaluateJavaScript("window.__arkcardsPurchaseResult && window.__arkcardsPurchaseResult(\(json));")
    }

    private func presentDiscardListingAlert() {
        guard presentedViewController == nil else { return }

        let alert = UIAlertController(
            title: "Discard changes?",
            message: "Your listing edits will be lost.",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "Keep Editing", style: .cancel))
        alert.addAction(UIAlertAction(title: "Discard", style: .destructive) { [weak self] _ in
            self?.triggerWebAction("discard-listing")
        })
        present(alert, animated: true)
    }

    private func updateProfileActions() {
        guard isAuthenticated else {
            let signInAction = UIAction { [weak self] _ in
                self?.triggerWebAction("sign-in")
            }
            navigationItem.rightBarButtonItem = UIBarButtonItem(
                image: UIImage(systemName: "person.crop.circle.badge.plus"),
                primaryAction: signInAction
            )
            return
        }

        let profileAction = UIAction(title: "Your Profile", image: UIImage(systemName: "person.circle")) { [weak self] _ in
            self?.triggerWebAction("profile")
        }
        let signOutAction = UIAction(title: "Sign Out", image: UIImage(systemName: "rectangle.portrait.and.arrow.right"), attributes: .destructive) { [weak self] _ in
            self?.triggerWebAction("sign-out")
        }
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            image: UIImage(systemName: "person.circle.fill"),
            menu: UIMenu(children: [profileAction, signOutAction])
        )
    }

    private func refreshAuthenticationFromHeader(in webView: WKWebView) {
        let script = """
        (() => {
          const headerText = Array.from(document.querySelectorAll('a, button, [role="button"]'))
            .map((element) => element.textContent?.trim() || '')
            .join(' ');
          if (headerText.includes('Your Profile')) return 'authenticated';
          if (headerText.includes('Sign In') || headerText.includes('Log In')) return 'unauthenticated';
          return 'unknown';
        })();
        """
        webView.evaluateJavaScript(script) { [weak self] result, error in
            guard error == nil, let state = result as? String, state != "unknown" else { return }
            DispatchQueue.main.async {
                self?.isAuthenticated = state == "authenticated"
            }
        }
    }

    private func triggerWebAction(_ action: String) {
        let script = """
        (() => {
          const target = document.querySelector('[data-native-bridge-action="\(action)"]');
          if (!target) return false;
          target.click();
          return true;
        })();
        """
        bridge?.webView?.evaluateJavaScript(script) { _, error in
            if let error {
                NSLog("ArkCards native bridge action failed: %@", error.localizedDescription)
            }
        }
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        let bridgeController = ArkCardsBridgeViewController()
        let navigationController = UINavigationController(rootViewController: bridgeController)
        navigationController.navigationBar.prefersLargeTitles = false
        // The web header renders the profile action, so the native bar would only add a second, misaligned row.
        navigationController.setNavigationBarHidden(true, animated: false)
        window?.rootViewController = navigationController
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
