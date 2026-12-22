import Foundation
import Capacitor
import FirebaseMessaging

/// El token de avisos de este teléfono, solo como respuesta a la página que lo pide.
///
/// @capacitor/push-notifications entrega en iOS el token de APNs, y el servidor
/// manda los avisos con el de Firebase. La web lo pide desde
/// lib/push/token-iphone.ts cuando el teléfono ya se registró.
@objc(VicinoAvisosPlugin)
public final class VicinoAvisosPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VicinoAvisosPlugin"
    public let jsName = "VicinoAvisos"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "token", returnType: CAPPluginReturnPromise)
    ]

    @objc func token(_ call: CAPPluginCall) {
        Messaging.messaging().token { token, error in
            guard let token, !token.isEmpty else {
                // El código es de Firebase; el mensaje no lleva datos del teléfono.
                let codigo = (error as NSError?).map { "\($0.domain) \($0.code)" } ?? "sin error"
                call.reject("Firebase no entrego el token de avisos (\(codigo))")
                return
            }
            call.resolve(["token": token])
        }
    }
}
