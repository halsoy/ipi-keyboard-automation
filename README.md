# IPI Keyboard Software for Windows — Automatic Profile Switching

An unofficial Windows desktop app for IPI keyboards, tested with the **IPI QBZ75**.
Automatically switch keyboard profiles when games, editing software, or other apps
gain focus, and restore your normal profile when you switch away.

**[Download the Windows installer or portable app](https://github.com/halsoy/ipi-keyboard-automation/releases/latest)**

The app wraps the live [IPI keyboard configurator](https://qbz.ipigame.cn/en-us),
keeping IPI's key remapping, RGB lighting, magnetic-switch settings, and onboard
profile controls available alongside automatic app-based profile switching.
It includes its own Chromium engine through Electron, so you do not need to install
Chrome, Edge, or the WebView2 runtime to use it.

- Switch profiles when an app **has focus** or **is running**.
- Return to your default keyboard profile when the app no longer matches.
- Choose running apps or browse for an installed executable.
- Keep automation running in the Windows notification area.
- Use IPI's current web interface, with matching light/dark mode.

This is an independent community project, not an official IPI application. IPI's
website and firmware belong to their respective owners; they are not bundled here.

## Install and connect

Download the installer or portable executable from the [latest release](https://github.com/halsoy/ipi-keyboard-automation/releases/latest).
Windows may display a SmartScreen warning because these builds are not code-signed.
Internet access is required: the wrapper loads IPI's current website on every launch,
so IPI's web updates remain available without rebuilding this wrapper.

On first launch, click **Initialize device** and choose the IPI keyboard in the native
device picker. The app retains that authorization in its persistent Electron profile.
The configurator's regular remapping, lighting, profile and magnetic-switch controls
remain available. Hardware support depends on IPI's website; this wrapper was tested
with a QBZ75.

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
Internet access is required. It loads IPI's live web app rather than bundling a
frozen copy. Reload or restart to load available changes from IPI.

**Which IPI keyboards are supported?**
The wrapper has been tested with a QBZ75. Other models depend on compatibility
with IPI's web configurator and have not been verified here.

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
