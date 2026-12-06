import Foundation
import CoreWLAN
import CoreLocation
import AppKit

// Continuously scans with this Mac's own Wi-Fi radio and writes the latest
// result as JSON to a file (atomic replace). Runs as its own app bundle so
// macOS attributes the Location permission (required before macOS will reveal
// SSIDs/BSSIDs) to "RUCKUS Heatmap WiFi Helper", not to a terminal.
//
// usage: wifiscan <out.json> <parentPid>
// exits when the parent process dies or <out.json>.stop appears.

let args = CommandLine.arguments
guard args.count >= 3, let parentPid = Int32(args[2]) else {
    FileHandle.standardError.write(Data("usage: wifiscan <out.json> <parentPid>\n".utf8))
    exit(2)
}
let outPath = args[1]
let stopPath = outPath + ".stop"

final class Auth: NSObject, CLLocationManagerDelegate {
    let mgr = CLLocationManager()
    var status: Int32 = 0
    override init() {
        super.init()
        mgr.delegate = self
        status = mgr.authorizationStatus.rawValue
        if status == 0 { mgr.requestWhenInUseAuthorization() }
    }
    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        status = manager.authorizationStatus.rawValue
    }
    var name: String {
        switch status {
        case 0: return "notDetermined"
        case 1: return "restricted"
        case 2: return "denied"
        default: return "authorized"
        }
    }
}

func band(_ ch: CWChannel?) -> String {
    switch ch?.channelBand {
    case .band2GHz?: return "2.4"
    case .band5GHz?: return "5"
    case .band6GHz?: return "6"
    default: return ""
    }
}

func width(_ ch: CWChannel?) -> Int {
    switch ch?.channelWidth {
    case .width20MHz?: return 20
    case .width40MHz?: return 40
    case .width80MHz?: return 80
    case .width160MHz?: return 160
    default: return 0
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let auth = Auth()
let queue = DispatchQueue(label: "scan")

func writeJSON(_ obj: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return }
    let tmp = outPath + ".tmp"
    try? data.write(to: URL(fileURLWithPath: tmp))
    _ = try? FileManager.default.replaceItemAt(URL(fileURLWithPath: outPath), withItemAt: URL(fileURLWithPath: tmp))
}

func scanOnce() {
    var out: [String: Any] = ["auth": auth.name, "startedAt": Date().timeIntervalSince1970 * 1000]
    guard let iface = CWWiFiClient.shared().interface() else {
        out["error"] = "No Wi-Fi interface found"
        out["ts"] = Date().timeIntervalSince1970 * 1000
        writeJSON(out); return
    }
    out["iface"] = iface.interfaceName ?? ""
    if iface.powerOn() == false { out["error"] = "Wi-Fi is turned off" }
    out["current"] = [
        "ssid": iface.ssid() ?? "",
        "bssid": iface.bssid() ?? "",
        "rssi": iface.rssiValue(),
        "noise": iface.noiseMeasurement(),
        "channel": iface.wlanChannel()?.channelNumber ?? 0,
        "band": band(iface.wlanChannel())
    ]
    do {
        let nets = try iface.scanForNetworks(withSSID: nil)
        out["nets"] = nets.map { n -> [String: Any] in
            ["ssid": n.ssid ?? "", "bssid": n.bssid ?? "", "rssi": n.rssiValue, "noise": n.noiseMeasurement,
             "channel": n.wlanChannel?.channelNumber ?? 0, "band": band(n.wlanChannel), "width": width(n.wlanChannel)]
        }
    } catch {
        out["error"] = "Scan failed: \(error.localizedDescription)"
    }
    out["ts"] = Date().timeIntervalSince1970 * 1000
    writeJSON(out)
}

func loop() {
    while true {
        if FileManager.default.fileExists(atPath: stopPath) || kill(parentPid, 0) != 0 {
            try? FileManager.default.removeItem(atPath: stopPath)
            exit(0)
        }
        scanOnce()
        Thread.sleep(forTimeInterval: 0.4)
    }
}
queue.async { loop() }
app.run()
