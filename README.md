# IPI Keyboard & Mouse Software for Windows — Automatic Profile Switching

An unofficial Windows desktop app for IPI keyboards and mice, including the **IPI QBZ75**
keyboard and **IPI Hazi II X** mouse configurators. Automatically switch each device's
profile independently when games, editing software, or other apps gain focus, and
restore its normal profile when you switch away.

**[Download the Windows installer or portable app](https://github.com/halsoy/ipi-keyboard-automation/releases/latest)**

The app wraps the live [IPI keyboard configurator](https://qbz.ipigame.cn/en-us),
keeping IPI's key remapping, RGB lighting, magnetic-switch settings, and onboard
profile controls available alongside automatic app-based profile switching.
It includes its own Chromium engine through Electron, so you do not need to install
Chrome, Edge, or the WebView2 runtime to use it.

- Give the keyboard and mouse separate rules, defaults and enabled states.
- Switch profiles when an app **has focus** or **is running**, independently per device.
- Return to your default keyboard profile when the app no longer matches.
- Choose running apps or browse for an installed executable.
- Keep automation running in the Windows notification area.
- Use IPI's current web interface, with matching light/dark mode.

This is an independent community project, not an official IPI application. IPI's
website and firmware belong to their respective owners; they are not bundled here.

## Install and connect

Download the installer or portable executable from the [latest release](https://github.com/halsoy/ipi-keyboard-automation/releases/latest).
Windows may display a SmartScreen warning because these builds are not code-signed.
The wrapper tries IPI's current website on every launch, so IPI's web updates remain
available without rebuilding this wrapper. An optional offline backup can keep a
previously prepared configurator usable during an internet/server outage.

On first launch, open **Keyboard settings** from **My devices**, click **Initialize device** (or **Add new device**) and choose the IPI keyboard in the native
device picker. The app retains that authorization in its persistent Electron profile.
The configurator's regular remapping, lighting, profile and magnetic-switch controls
remain available. Hardware support depends on IPI's website; this wrapper was tested
with a QBZ75.

## Keyboard and mouse together

1. Open **Keyboard settings** from the app's **My devices** chooser and pair the keyboard in the **IPI Keyboard** window.
2. Click **Mouse settings** beside **Profile automation**, or use **Ctrl+2**, to open
   the separate **IPI Mouse — Hazi II X** window. Initialize the mouse there.
3. Open **Profile automation** and choose the **Keyboard** or **Mouse** tab. Give each
   device its own default profile, app rules, activation mode and enabled state.
4. Use **Keyboard settings** / **Mouse settings**, **Ctrl+1** / **Ctrl+2**, or the tray
   menu to move between them. Both configurators remain loaded while hidden.

Both configurators initialize in the background on startup. You do not need to open
keyboard settings first: the wrapper waits for slow device discovery and opens the
matching connected card inside each hidden configurator. If several devices of the
same type are connected, open that settings window and choose the intended card.

**My devices** lists connected and remembered keyboards and mice by their names in
IPI, with online/offline state, connection type, battery percentage when available,
and the current device. Click **Add device**, **Add keyboard** or **Add mouse** to
open IPI's existing authorization flow, or **Open settings** beside a connected
device to select it in its existing configurator. A connected USB receiver alone
does not make a sleeping/offline wireless mouse appear connected.

The list reads IPI's live device store and updates on device-state changes; it does
not open additional hardware connections or poll the USB bus. Adding/selecting a
device waits for any in-flight automation command for that device to finish. A
canceled picker preserves the current connection and profile state.

## Optional offline backup

**Keep a backup** on the start page is **off by default**. Enable it while online
with the devices connected. Preparing/updating the backup reloads the device pages
once; pairing permissions and automation rules remain in place. **Backup details**
shows when each device's backup was saved, along with **Update backup** and
**Delete saved backup** controls.

The app always attempts live IPI on a fresh launch/reload. When a required live
resource fails or times out, it can replay the last prepared configurator under
the same HTTPS origin and existing WebHID permissions. A **SAVED IPI** indicator
identifies that mode. The loaded fallback stays stable until you reload or choose
**Update backup** to try live again; it does not interrupt an active connection
with repeated background reloads.

A backup becomes ready only after the configurator initializes and its HTML,
scripts, styles, lazy modules and public device metadata finish downloading.
New saves are staged separately, and a failed/partial update cannot replace the
previous complete generation. Saved files are checked for corruption before replay;
the previous generation is retained as a fallback too. Large assets are streamed
to disk, with bounded background fetching, rather than held as another browser
or a full in-memory copy.

This is not a bundled independent copy of IPI's software. Each device needs an
initial successful online preparation, and uncached/new server features remain
unavailable during an outage. Firmware packages, account services, cloud profiles
and write requests are never served from the offline backup. Firmware shortcuts
are not added to the start page; use IPI's existing update screens for the full
device-specific workflow. Actual firmware flashing is not tested by this wrapper.

## Start page and About

The start page follows the compact, flat styling used by Plan A and Reel, including
light/dark mode and narrow windows. **About** in the bottom-right corner explains
the live configurators, independent app profiles, notification-area behavior and
optional offline backup. This community project is made by **halsoy**, vibed with AI.

## Connection and automation behavior

After initialization, **My devices** opens a lightweight local chooser while keeping
the two configurators mounted. The same keyboard and mouse windows serve both
manual editing and automation; there are no duplicate background hardware clients.
IPI's in-page navigation back to its device list is redirected to this chooser before
it can unload the device controls. The wrapper's own **My devices** button and
**Alt+Home** open it too. Profile polling never navigates the visible window.

The keyboard keeps switching profiles while you edit mouse DPI or haptics, and mouse
automation keeps working while you edit the keyboard. Start-with-Windows and
keep-running-in-tray are shared app preferences. The installed app name remains
**IPI Keyboard** so existing installations and keyboard automation settings upgrade
in place.

Use the wrapper's device buttons to keep both connections alive. IPI's own device
picker can still replace the device inside a single window; the wrapper buttons open
the other device's persistent window instead.

Existing pairings for known IPI models remain usable after upgrading, including when
there is no per-window assignment file yet. Known keyboard/mouse hardware IDs are
scoped to the matching window so both hosts cannot open the same paired device.
Future unrecognized models require a one-time native selection in their intended
window; that explicit assignment is remembered. Pairing never grants access to the
other window, and only the trusted IPI origin can use remembered grants.

The app retains the shared focus watcher and skips renderer scans and switching
commands when the desired profile has not changed. Startup retries back off if a
device is absent, and the local chooser never opens hardware. Actual USB latency and
IPI's own CPU use depend on the devices, firmware and current website; regression
tests use simulated devices and cannot certify performance on physical hardware.

Existing keyboard rules are retained in `automation.json`. Mouse automation starts
disabled with no assumed profile names and is saved separately in `automation-mouse.json`.
The first Mouse window copies missing browser-saved data from the old shared session
once, then uses its own persistent browser session. Existing mouse-session values are
not overwritten. Native HID/USB device grants remain in the existing grant store.

Mouse profiles use the exact names shown in IPI's left sidebar. IPI may ask for
confirmation when leaving an onboard mouse profile for a software profile; complete
that prompt in the Mouse window. Automation pauses at the prompt and never answers it
automatically. Mouse hardware support depends on IPI's current configurator and firmware.
Independent switching, migration, retained navigation, delayed startup, permission
scoping and idle-work suppression are covered by simulated-device tests. The retained
navigation guard was also checked against the live IPI host without accessing hardware.
The new startup/retention behavior still needs checking with the physical QBZ75 and
Hazi II X together.

## Screenshots

Click **Profile automation** in the top-right corner, immediately to the left of
the light/dark icon, to open the new profile automation window.

![IPI keyboard configurator with the Profile automation button at the top right](docs/screenshots/ipi-configurator.png)

The button opens the window shown below. Choose whether to switch when an app has
focus or is running, set your default keyboard profile, and add rules pairing apps
with profiles. Use **Browse for executable…** to choose an app that is not running.

![Profile automation window opened from the top-right button, showing app rules and profile settings](docs/screenshots/profile-automation.png)

## Common questions

**Is this the official IPI keyboard software?**
This is a community desktop wrapper with added profile automation. It loads IPI's
official web configurator; it is not made or endorsed by IPI.

**Does it work with Firefox as my default browser?**
Yes. The desktop app includes the Chromium engine needed for WebHID/WebUSB device
access, so you can keep Firefox as your regular browser.

**Can I switch profiles for apps other than games?**
Yes. Rules match Windows executable names, so you can use separate profiles for
video editors, design software, or other programs as well as games.

**Does it require internet access, and will it receive IPI web updates?**
The normal mode loads IPI's live web app rather than bundling a
frozen copy. Reload or restart to load available changes from IPI.
Optional offline backup is off by default; enable **Keep a backup** while online
to prepare a saved fallback for outages. Firmware/cloud services still require internet.

**Which IPI devices are supported?**
Keyboard support has been tested with a QBZ75. The independent mouse configurator
targets the Hazi II X using IPI's own mouse interface. Other models depend on IPI's
web configurator and have not been verified here.

## Development

```powershell
npm ci
npm start
```

## Build Windows apps

```powershell
npm run dist
```

The installer and portable executable are written to `release`.
The icon assets are committed; regenerate them after editing `src/assets/icon.svg`
with `npm run build:icon`.

```powershell
npm run test:automation
npm run test:ui
npm run test:devices
npm run test:startup
npm run test:management
npm run test:offline
npm run test:backup-startup
npm run test:hub
```

The GitHub Actions build creates Windows executables for pushes and manual runs.
A push to `main` publishes a GitHub Release when the package version has no release
yet. Version tags such as `v1.4.0` can also publish releases; existing releases are
left unchanged.

## Security model

- The remote page has no Node.js or local filesystem access.
- Chromium renderer sandboxing and context isolation remain enabled.
- HID and USB access is allowed only for `https://qbz.ipigame.cn`.
- A device is remembered only after the user selects it in the native picker.
- Navigation away from the trusted IPI origin opens in the normal system browser.

Saved device permissions can be cleared by removing `device-grants.json` from the
Electron user-data directory for this app.

## Profile automation

Click **Profile automation** immediately to the left of IPI's light/dark control, press
**Ctrl+Shift+P** (or **Ctrl+,**, meaning Control plus comma), or open
**IPI Keyboard → Profile automation settings**, to map Windows executables to
onboard keyboard profile names. In the default focus mode, it applies the first rule
matching the foreground Windows app and restores the configured default profile when
you Alt+Tab away. You can alternatively keep the original process-running mode.
Focus changes are observed by one persistent, hidden watcher and settled briefly before
switching, avoiding repeated process launches and transient overlay-driven profile writes.

The configurator must be connected to the keyboard and its left sidebar must remain
expanded so the wrapper can use IPI's own profile selector. Closing the main window can
leave the watcher running in the Windows notification area. Starting it with Windows is
optional.

Select a currently running executable, type its name, or use **Browse for executable…**
to choose an installed `.exe` even when it is not running. Browsing stores its filename,
not its full path; programs with the same executable name will match the same rule.
Select the app's actual process, which may differ from its launcher.

The launcher and automation window follow IPI's light/dark mode, including changes made
while settings is open. Existing shortcuts and notification-area menu access remain available.

The wrapper uses IPI's own profile selector to switch profiles. A future IPI redesign
may require an update to that integration. If automation stops matching the selector,
the regular configurator can still be used manually.

## Privacy and sharing

Process names are checked locally. The wrapper adds no telemetry and does not upload
your process list or rules. IPI's live site retains its own network behavior and policies.
Device permissions and rules are stored in Electron's user-data directory, outside this
repository. Do not upload that directory when sharing a build.

## License

The wrapper's source code and original icon are provided under the MIT license.
