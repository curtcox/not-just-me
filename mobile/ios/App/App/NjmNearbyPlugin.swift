// Anchors nearby (STATUS M1, spec/anchors.md §2). An anchor serves its nearby link as a Bluetooth LE
// characteristic while the app is in front; a phone finds the nearest anchor and reads it. An iPhone
// cannot act as an NFC tag, so an iPhone anchor serves by Bluetooth only; iPhones read NFC anchors
// (Android tablets) with no code here, since the tag is a link that opens the app.
import Foundation
import Capacitor
import CoreBluetooth

@objc(NjmNearbyPlugin)
public class NjmNearbyPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NjmNearbyPlugin"
    public let jsName = "NjmNearby"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "serve", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise)
    ]

    static let service = CBUUID(string: "b3f1c0de-6e6a-4d6d-9a5b-6e6a6d750001")
    static let link = CBUUID(string: "b3f1c0de-6e6a-4d6d-9a5b-6e6a6d750002")
    private let maxLink = 512

    private var anchor: Anchor?
    private var reader: Reader?

    @objc func status(_ call: CAPPluginCall) {
        call.resolve(["serve": true, "nfc": false, "read": true])
    }

    @objc func serve(_ call: CAPPluginCall) {
        guard let ble = call.getString("ble"), valid(ble) else { return call.reject("ble must be an https link of at most 512 bytes") }
        DispatchQueue.main.async {
            if self.anchor == nil { self.anchor = Anchor() }
            self.anchor?.value = Data(ble.utf8)
            call.resolve()
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.anchor?.close()
            self.anchor = nil
            call.resolve()
        }
    }

    @objc func read(_ call: CAPPluginCall) {
        let timeout = min(max(Double(call.getInt("timeout") ?? 20000), 1000), 60000) / 1000
        DispatchQueue.main.async {
            self.reader?.finish(nil, "Another search started")
            self.reader = Reader(timeout: timeout) { link, error in
                if let link = link { call.resolve(["link": link]) } else { call.reject(error ?? "No anchor found nearby") }
            }
        }
    }

    private func valid(_ link: String) -> Bool {
        (link.hasPrefix("https://") || link.hasPrefix("http://localhost")) && link.utf8.count <= maxLink
    }
}

/// The anchor's side: a connectable advertisement and one readable characteristic.
private class Anchor: NSObject, CBPeripheralManagerDelegate {
    var value = Data()
    private var manager: CBPeripheralManager!

    override init() {
        super.init()
        manager = CBPeripheralManager(delegate: self, queue: .main)
    }

    func close() {
        manager.stopAdvertising()
        manager.removeAllServices()
    }

    func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
        guard peripheral.state == .poweredOn else { return }
        let characteristic = CBMutableCharacteristic(type: NjmNearbyPlugin.link, properties: [.read], value: nil, permissions: [.readable])
        let service = CBMutableService(type: NjmNearbyPlugin.service, primary: true)
        service.characteristics = [characteristic]
        peripheral.removeAllServices()
        peripheral.add(service)
        peripheral.startAdvertising([CBAdvertisementDataServiceUUIDsKey: [NjmNearbyPlugin.service]])
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveRead request: CBATTRequest) {
        guard request.characteristic.uuid == NjmNearbyPlugin.link, request.offset <= value.count else {
            return peripheral.respond(to: request, withResult: .invalidOffset)
        }
        request.value = value.subdata(in: request.offset..<value.count)
        peripheral.respond(to: request, withResult: .success)
    }
}

/// The phone's side: find the nearest anchor, connect, read its link.
private class Reader: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private var manager: CBCentralManager!
    private var peripheral: CBPeripheral?
    private var done: ((String?, String?) -> Void)?

    init(timeout: TimeInterval, done: @escaping (String?, String?) -> Void) {
        self.done = done
        super.init()
        manager = CBCentralManager(delegate: self, queue: .main)
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in self?.finish(nil, "No anchor found nearby") }
    }

    func finish(_ link: String?, _ error: String?) {
        guard let done = done else { return }
        self.done = nil
        manager.stopScan()
        if let p = peripheral { manager.cancelPeripheralConnection(p) }
        done(link, error)
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn: central.scanForPeripherals(withServices: [NjmNearbyPlugin.service])
        case .unauthorized: finish(nil, "Bluetooth is not allowed for this app")
        case .poweredOff: finish(nil, "Turn on Bluetooth to find the anchor")
        case .unsupported: finish(nil, "This phone has no Bluetooth LE")
        default: break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard self.peripheral == nil else { return }
        central.stopScan()
        self.peripheral = peripheral
        peripheral.delegate = self
        central.connect(peripheral)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        peripheral.discoverServices([NjmNearbyPlugin.service])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        finish(nil, "Could not connect to the anchor")
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard let service = peripheral.services?.first(where: { $0.uuid == NjmNearbyPlugin.service }) else { return finish(nil, "That device is not an anchor") }
        peripheral.discoverCharacteristics([NjmNearbyPlugin.link], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard let characteristic = service.characteristics?.first(where: { $0.uuid == NjmNearbyPlugin.link }) else { return finish(nil, "That device is not an anchor") }
        peripheral.readValue(for: characteristic)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard error == nil, let data = characteristic.value, let link = String(data: data, encoding: .utf8) else { return finish(nil, "The anchor did not answer") }
        finish(link, nil)
    }
}
