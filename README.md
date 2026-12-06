# RUCKUS Heatmap

Post-deployment Wi-Fi survey for RUCKUS One. Pulls a venue's floor plans and AP positions, lets you walk the
site clicking where you stand, and renders a signal heat map you can re-project for different client devices
(laptop vs phone vs handheld vs IoT) to find weak and dead spots.

```bash
npm install     # macOS: also ad-hoc signs the local Electron.app and builds the Wi-Fi helper
npm start
npm test        # heat math, geo, spectrum, Windows netsh parser; node scripts/r1.test.js for the API parsers
```

## Installing a build
Download from the repo's **Releases** (or the *Actions* run artifacts): `RUCKUS-Heatmap-*.dmg` (macOS, arm64 + Intel)
or `RUCKUS-Heatmap-Setup-*.exe` (Windows x64). The builds are **unsigned**: on macOS right-click → Open the first
time (or `xattr -cr "/Applications/RUCKUS Heatmap.app"`); on Windows click *More info → Run anyway* in SmartScreen.

## First run
1. ⚙ Settings → region, Tenant ID, Client ID, client secret (an Application Token from RUCKUS One:
   Administration → Account Management → Settings → Application Tokens). **Read-only access is enough — the app never writes to your tenant.**
   The secret is encrypted with the OS keychain via Electron `safeStorage`.
2. Pick a **venue** and **floor plan**. The image is downloaded through RUCKUS One's signed URL; APs placed on
   that plan appear as blue markers. (**Try demo** loads a sample building with simulated signal; **Use local image…**
   works from any PNG/JPG/SVG.)
3. **Survey**: choose a signal source, press **Start surveying** (or `S`), stand somewhere, click that spot on
   the plan. Each click records one point.
   * **My radio** (default, macOS) — scans with this Mac's own Wi-Fi, ~1–2 s per point, no R1 delay. Records
     every AP heard (BSSID, channel, band, dBm), averaged over 1/3/5 scans, and counts the strongest *RUCKUS AP
     from this venue* (BSSIDs are matched back to R1 APs by MAC), a single SSID, or everything.
   * **Walk a line** (🚶 button or `W`, needs *My radio*) — click the START and END of a straight hallway/aisle,
     press Start, walk it at a steady pace, press Finish (Space). Scans are timestamped while you walk, then spread
     evenly along the line by elapsed time and averaged into dots every 1/2/4 m (uses the plan's scale). Assumes a
     constant pace, so keep it steady and don't stop mid-line; corners = separate walks. **Remove last** undoes a whole walk.
   * **R1 client** — reads your device's RSSI from RUCKUS One (slow: R1 refreshes it periodically).
   * **Manual** — type a dBm value.
4. **Per AP / per band / no dots**: the map toolbar (top-left) has band buttons (All / 2.4 / 5 / 6), an **AP picker** (show only one
   AP's coverage — uses every AP each point heard, so it needs points surveyed with *My radio*; R1-client points only know their
   serving AP) and a **● Dots** toggle (`D`) to hide the survey dots and see just the coverage. They combine (e.g. AP-Reception on
   5 GHz, no dots); stats, exports and the PNG follow the same filters.
5. **View as** another device type, filter by band, switch layers. Weak/dead points get a ✕; the Coverage panel
   lists the weakest spots. Export a PNG (with legend) or CSV.

Keys: `S` survey on/off · `F` fit · `Delete` remove selected point · `⌘Z` undo · `Esc` cancel. Scroll to zoom, drag to pan, click a dot to inspect/edit/delete it.
Surveys are saved automatically per venue + floor plan in the app's user-data folder.

## Wi-Fi analyzer
**📡 Spectrum** (map toolbar) or **All APs I can hear… / Channels…** (sidebar, *My radio*) opens a live analyzer fed by the
Mac's radio scan (updates every second): a **Spectrum** chart per band (channel, width and signal of every network; your RUCKUS
APs outlined and named; noise-floor line; optional max-hold), a **Channels** view (congestion per channel + the three quietest
channels; 2.4 GHz suggests only 1/6/11) and an **All APs** table (SSID, matched RUCKUS AP, BSSID, band, channel, width, dBm; filter
+ CSV). **Save report** writes one standalone HTML file (charts for every band, channel tables, every network heard — open in a
browser, print to PDF) and **Save image** writes a PNG of the current chart. Wi-Fi only: a Mac radio can't see non-Wi-Fi
interference. Tests: `node scripts/spectrum.test.js`. Not saved inside survey files.

## AP location check
**Check AP locations** (under the floor plan picker) is a read-only audit of the coordinates RUCKUS One holds for your
APs: the AFC geolocation (with its declared uncertainty) where returned, else the AP's `deviceGps` field. It flags APs
with no/zero coordinates, detects APs sharing one coordinate (a typed-in building address), and fits the coordinates to
where the APs sit on the current plan (rotation + shift, plan scale trusted; one bad AP is dropped and named instead of
blaming the rest). Result: RMS error in meters, per-AP fit, the direction the plan's top points, CSV export.
Needs ≥ 3 APs with distinct coordinates placed on the plan, and a plan scale. Costs one API call per AP.
This doesn't change how the Mac is located — it tells you whether the coordinates are good enough to georeference the plan.
**Verified on a real tenant (3 APs, 2026-10-08): the public API does not return AP coordinates.** It reports only that a
location is set (`afcStatus.hasGeoLocation`, `geoLocationSource` e.g. GEO_LOCATOR / MOBILE_APP, AFC state/power); the AP
record has no latitude/longitude, `apStatusData.afcInfo` was empty, and the per-AP detail has no `deviceGps` (it does return
the AP admin `loginPassword`, so this app never calls it). Cross-checked in the RUCKUS One web UI (AP → Configure → General): all three APs read "GPS Coordinates <venue address> (As venue)" — they inherit the venue address; no per-AP GPS has been entered, and the web UI uses these same public endpoints (no hidden coordinates API). The dialog therefore shows source + AFC state per AP. The audit
logic (fit/outliers/shared-address) still works if a tenant does return coordinates (tested with synthetic data).

## My-radio scanning
**macOS:** AP names/BSSIDs are hidden from anything without Location permission, so scanning is done by a small native
helper, `native/WifiScan.app` (CoreWLAN, built by `npm install` / `npm run build:helper`, needs Xcode command
line tools). The first time you use *My radio*, macOS asks to allow Location for **RUCKUS Heatmap WiFi Helper** —
allow it (it only reads Wi-Fi scan data; location is never read or stored). If you deny it: System Settings →
Privacy & Security → Location Services. The helper runs only while *My radio* is selected and quits with the app.

**Windows:** scanning uses `netsh wlan show networks mode=bssid` (no helper to build). Differences from macOS:
signal is reported by Windows as a percentage, converted to dBm with the usual `pct/2 − 100` approximation, so
treat values as ±5 dB; there is no noise floor or channel width; Windows refreshes its scan list every few
seconds, so *Walk a line* gets fewer distinct scans than on a Mac; and parsing expects an English-language
Windows. Location Services must be on (Settings → Privacy & security → Location) or Windows returns no networks.
**Not tested on real Windows hardware yet** — the parser is unit-tested against sample `netsh` output only.

Linux scanning isn't built yet.

## Setting the scale
Floor plan section (left sidebar), the **Set scale** box under the plan picker — always visible. Click **Set scale**, click two
ends of something with a known length (a long hallway, or two APs), type the real distance (feet or meters), Apply. Plans
that already carry a scale in RUCKUS One use it automatically ("from RUCKUS One"); a manual one overrides it and is saved per
plan. The scale drives Walk-a-line dot spacing, the predicted layers.

## How the numbers work (read this before trusting a red area)
* **Metric** — *R1 client* points are the RSSI an AP measures from the client (uplink, `signalStatus.rssi`).
  *My radio* points are what your radio receives from the AP (downlink). The two are close but not identical,
  so avoid mixing sources on one floor plan.
* **Device types** — each profile has an effective transmit power and a receive offset (laptop 0, tablet −1, phone −3,
  handheld −5, IoT −6 dB vs the laptop). Uplink points shift by the EIRP difference, scan points by the receive offset. EIRPs: (laptop 16, tablet 13, phone 11, handheld 8,
  IoT 5 dBm EIRP). A reading is shifted by `viewEIRP − surveyEIRP`, so a spot that is −68 dBm with a laptop shows
  as −73 (Weak) for a phone. These EIRPs are typical figures, not measurements of your devices — edit `PROFILES`
  in `renderer/heat.js` to match your fleet.
* **Bins** — Excellent ≥ −55, Good ≥ −65, Fair ≥ −72, Weak ≥ −80, Dead < −80 dBm.
* **Interpolation** — inverse-distance weighting between your points, fading to transparent beyond the *Reach*
  slider so unsurveyed areas read as "no data", not "fine". Survey more points where it fades.
* **Predicted layer** — idealised log-distance model from AP positions + the plan scale. It **ignores walls**
  beyond the chosen environment exponent, so it is optimistic; use it to spot where measured data is *worse than
  expected*, not as a design tool.
* **Live readings can be stale.** RUCKUS One refreshes client stats periodically, not instantly. The app shows the
  reading's age, and asks before recording a second point with an identical (un-refreshed) reading. For fast walks,
  use Manual dBm from your laptop's Wi-Fi diagnostics.

## Status / assumptions
Endpoints and field names come from the published OpenAPI specs (venue-0.2.10, viewmodel-1.0.45, wifi-21.3.5.41.1)
and are covered by mocked tests, **but have not been run against a live tenant yet**: `GET /venues/{id}/floorplans`,
`GET /venues/{id}/signurls/{imageId}/urls`, `POST /venues/aps/query` (`floorPosition`), `POST /venues/aps/clients/query`.
BSSID→AP matching assumes RUCKUS derives radio/WLAN BSSIDs from the AP's base MAC (verified on one real site: `80:f0:cf:{radio}:aa:8{wlan}`); if your APs show raw BSSIDs instead of names, use *Count signal from → your SSID*. Things most likely to need a tweak on first live run: the MAC filter on the clients query (falls back to listing the
venue's clients), and whether floor-plan scale endpoints are pixels or percent (both are handled; *Set scale* overrides).
