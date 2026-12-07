// Leaf keys in the Secure Enclave (STATUS M1, spec/native.md §2). A key is a P-256 key-agreement key
// made inside the Secure Enclave, usable only with the person's current biometrics (or the device
// passcode where there are none), and never backed up. The app gets its public key and the
// Diffie-Hellman step, never the private key. The Keychain holds only the Enclave's encrypted handle,
// which works on this device alone.
import Foundation
import Capacitor
import CryptoKit
import DeviceCheck
import LocalAuthentication
import Security

@objc(NjmKeysPlugin)
public class NjmKeysPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NjmKeysPlugin"
    public let jsName = "NjmKeys"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "create", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "agree", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "attest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise)
    ]

    private let service = "us.notjustme.leaf"
    private let aliasPattern = try! NSRegularExpression(pattern: "^njm-leaf-[0-9a-f]{24}$")

    @objc func status(_ call: CAPPluginCall) {
        call.resolve(["available": SecureEnclave.isAvailable, "hardware": "secure-enclave"])
    }

    @objc func create(_ call: CAPPluginCall) {
        guard let alias = validAlias(call) else { return }
        guard SecureEnclave.isAvailable else { return call.reject("This device has no Secure Enclave") }
        // Current biometrics where enrolled, so re-enrolling makes the key useless; the passcode otherwise.
        let biometrics = LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
                                                           biometrics ? [.privateKeyUsage, .biometryCurrentSet] : [.privateKeyUsage, .devicePasscode], &error) else {
            return call.reject("Could not set the key's protection: \(error!.takeRetainedValue())")
        }
        do {
            let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(compactRepresentable: false, accessControl: access)
            try store(alias: alias, handle: key.dataRepresentation)
            call.resolve(["publicKey": hex(key.publicKey.x963Representation), "hardware": "secure-enclave"])
        } catch {
            call.reject("Could not make the key: \(error.localizedDescription)")
        }
    }

    /// One biometric prompt, then the Diffie-Hellman step for each peer: the x-coordinate of the shared point.
    @objc func agree(_ call: CAPPluginCall) {
        guard let alias = validAlias(call) else { return }
        guard let peers = call.getArray("peers", String.self), !peers.isEmpty, peers.count <= 64 else {
            return call.reject("peers must be a list of public keys")
        }
        let reason = call.getString("reason") ?? "Unlock your share"
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                guard let handle = try self.load(alias: alias) else { return call.reject("That key is not on this device") }
                let context = LAContext()
                context.localizedReason = reason
                let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: handle, authenticationContext: context)
                var secrets: [String] = []
                for peer in peers {
                    guard let bytes = self.unhex(peer), bytes.count == 65 else { return call.reject("A peer is not an uncompressed P-256 point") }
                    let shared = try key.sharedSecretFromKeyAgreement(with: P256.KeyAgreement.PublicKey(x963Representation: bytes))
                    secrets.append(shared.withUnsafeBytes { self.hex(Data($0)) })
                }
                call.resolve(["secrets": secrets])
            } catch {
                call.reject("The key did not unlock: \(error.localizedDescription)")
            }
        }
    }

    /// App Attest (spec/native.md §2): a new App Attest key, attested by Apple with the given client
    /// data hash, which binds a leaf key's public key. Apple has no attestation for Enclave keys
    /// themselves, so the genuine app vouches for the key it made.
    @objc func attest(_ call: CAPPluginCall) {
        guard let hash = call.getString("clientDataHash").flatMap({ unhex($0) }), hash.count == 32 else {
            return call.reject("clientDataHash must be 32 bytes in hex")
        }
        let service = DCAppAttestService.shared
        guard service.isSupported else { return call.reject("App Attest is not available on this device") }
        service.generateKey { keyId, error in
            guard let keyId = keyId else { return call.reject("App Attest could not make a key: \(error?.localizedDescription ?? "")") }
            service.attestKey(keyId, clientDataHash: hash) { object, error in
                guard let object = object else { return call.reject("App Attest failed: \(error?.localizedDescription ?? "")") }
                call.resolve(["keyId": keyId, "object": object.base64EncodedString()])
            }
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let alias = validAlias(call) else { return }
        SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: alias] as CFDictionary)
        call.resolve()
    }

    private func validAlias(_ call: CAPPluginCall) -> String? {
        guard let alias = call.getString("alias"),
              aliasPattern.firstMatch(in: alias, range: NSRange(alias.startIndex..., in: alias)) != nil else {
            call.reject("alias must look like njm-leaf-<24 hex digits>")
            return nil
        }
        return alias
    }

    private func store(alias: String, handle: Data) throws {
        let query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: alias,
            kSecValueData: handle, kSecAttrAccessible: kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
            kSecAttrSynchronizable: false
        ]
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    private func load(alias: String) throws -> Data? {
        var item: CFTypeRef?
        let status = SecItemCopyMatching([kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: alias,
                                          kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne] as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        return item as? Data
    }

    private func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

    private func unhex(_ text: String) -> Data? {
        guard text.count % 2 == 0 else { return nil }
        var data = Data(capacity: text.count / 2)
        var index = text.startIndex
        while index < text.endIndex {
            let next = text.index(index, offsetBy: 2)
            guard let byte = UInt8(text[index..<next], radix: 16) else { return nil }
            data.append(byte)
            index = next
        }
        return data
    }
}
