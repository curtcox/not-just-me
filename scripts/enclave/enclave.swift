// The Secure Enclave half of scripts/enclave/check.mjs (spike S4). It uses the same CryptoKit calls
// as mobile/ios/App/App/NjmKeysPlugin.swift, without the biometric prompt, which needs an app.
//   swift enclave.swift create                -> {"handle", "publicKey"}
//   swift enclave.swift agree <handle> <peer> -> {"secret"}   in a new process, from the handle alone
import CryptoKit
import Foundation

func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }
func unhex(_ text: String) -> Data {
    let digits = Array(text)
    return Data(stride(from: 0, to: digits.count - 1, by: 2).map { UInt8(String(digits[$0...$0 + 1]), radix: 16)! })
}

let args = CommandLine.arguments
guard SecureEnclave.isAvailable else { print("{\"available\":false}"); exit(0) }
if args[1] == "create" {
    let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(compactRepresentable: false)
    print("{\"handle\":\"\(hex(key.dataRepresentation))\",\"publicKey\":\"\(hex(key.publicKey.x963Representation))\"}")
} else {
    let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: unhex(args[2]))
    let shared = try key.sharedSecretFromKeyAgreement(with: P256.KeyAgreement.PublicKey(x963Representation: unhex(args[3])))
    print("{\"secret\":\"\(shared.withUnsafeBytes { hex(Data($0)) })\"}")
}
