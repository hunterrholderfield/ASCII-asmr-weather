# ASCII Rain

<img src="build/icons/128x128.png" width="96" alt="ASCII Rain icon">

Rain made of falling text, with the sound of soft rain. Open it and both begin; there is nothing to set up. It is meant for sleeping, reading or simply watching.

ASCII Rain runs on Windows, macOS and Linux. It works fully offline: no accounts, no telemetry, no updates in the background.

## Download and run

Get the file for your computer from the [Releases page](https://github.com/hunterrholderfield/ASCII-asmr-weather/releases).

| System | File |
| --- | --- |
| Windows 10 or later, 64-bit | `…-windows-x64-portable.exe` (one file) or `…-windows-x64.zip` (starts faster) |
| Mac with Apple silicon (M1 or later), macOS 13 or later | `…-macos-arm64.zip` |
| Mac with an Intel processor, macOS 13 or later | `…-macos-x64.zip` |
| Linux, 64-bit | `…-linux-x64.AppImage` or `…-linux-x64.tar.gz` |

The apps are not signed with a paid developer certificate, so Windows and macOS warn you the first time. If you would rather not bypass the warning, [run it from source](#run-from-source). `SHA256SUMS.txt` lists the checksum of each file.

### Windows

1. Double-click the portable `.exe`. For the `.zip`, choose **Extract All** first, then open `ASCII Rain.exe` in the extracted folder.
2. If "Windows protected your PC" appears, choose **More info**, then **Run anyway**.

If there is no **Run anyway** button, or Smart App Control blocks the app, your Windows settings do not allow unsigned apps. Run it from source instead.

### macOS

1. Double-click the `.zip`, then move **ASCII Rain** to your Applications folder.
2. Open it. macOS says it could not verify the app. Choose **Done** (not **Move to Trash**).
3. Open **System Settings > Privacy & Security**, scroll down to **Security**, and choose **Open Anyway** next to the message about ASCII Rain.
4. Confirm with **Open Anyway** and your password or Touch ID.

macOS remembers this, so afterwards it opens normally. On macOS 13 and 14 you can instead Control-click the app and choose **Open**.

### Linux

AppImage:

```sh
chmod +x ASCII-Rain-*.AppImage
./ASCII-Rain-*.AppImage
```

Or the archive:

```sh
tar -xzf ASCII-Rain-*-linux-x64.tar.gz
cd ASCII-Rain-*-linux-x64
./ascii-rain
```

Ubuntu 23.10 and later, and some other systems, restrict the feature that Chromium's sandbox uses. There the AppImage starts without that sandbox, and the archive version stops with a message about `chrome-sandbox`. To run the archive version with the sandbox on, give the helper the permissions it asks for, once, from inside the folder:

```sh
sudo chown root:root chrome-sandbox && sudo chmod 4755 chrome-sandbox
```

## Shortcuts

| Key | Action |
| --- | --- |
| Space or M | Sound on or off |
| Up / Down | Volume |
| Left / Right | Rain intensity |
| C | Change color |
| F (or F11 on Windows and Linux) | Fullscreen |
| H, or double-click when hidden | Hide or show the controls |
| Esc | Leave fullscreen |

## Run from source

You need [Node.js](https://nodejs.org) 22.12 or later. In a copy of this repository:

```sh
npm install
npm start
```

`npm test` runs the tests.

## Build the downloads

```sh
npm run dist
```

The files appear in `dist/`. On Linux this builds for all three systems, without Wine. On macOS and Windows it builds for that system only (on Windows, run it from Git Bash). To choose, name the systems: `bash scripts/dist.sh win linux`.

When macOS apps are built on Linux, the script downloads [rcodesign](https://github.com/indygreg/apple-platform-rs), checks its checksum and uses it to add the ad-hoc signature that Apple silicon requires.

Pushing a tag such as `v1.0.0` to GitHub builds everything on GitHub Actions and creates a draft release. The icons are drawn by `scripts/make-icons.js`; run `npm run icons` after changing it.

## How the sound is made

There are no recordings. The rain is computed on your computer with the Web Audio API:

- **Distant rain** is filtered random noise: a warm, low layer and a quieter, brighter one.
- **Patter** is made of hundreds of tiny, quickly fading taps per second. A denser layer joins as you raise the intensity.
- **Near drops** and soft drips are placed at random moments while the app runs.

The noise and patter are loops that keep crossfading to random places, so you should not hear them repeat. Everything then passes through a small, dark room effect, a gentle lowpass filter and a limiter that keeps it soft. The code is in `src/renderer/sound.js`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). The downloads also contain Electron and Chromium, whose licenses are included with the app.
