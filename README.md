<div align="center">

<img src="build/icons/128x128.png" width="96" alt="ASCII Seasons &amp; Weather icon">

# ASCII Seasons &amp; Weather

**The weather outside your window, drawn in falling text, with the sound that goes with it.**

[![Latest release](https://img.shields.io/github/v/release/hunterrholderfield/ASCII-asmr-weather?label=release&color=2ea878)](https://github.com/hunterrholderfield/ASCII-asmr-weather/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/hunterrholderfield/ASCII-asmr-weather/total?color=2ea878)](https://github.com/hunterrholderfield/ASCII-asmr-weather/releases)
[![Build](https://img.shields.io/github/actions/workflow/status/hunterrholderfield/ASCII-asmr-weather/ci.yml?branch=main&label=build)](https://github.com/hunterrholderfield/ASCII-asmr-weather/actions)
[![License: MIT](https://img.shields.io/github/license/hunterrholderfield/ASCII-asmr-weather?color=2ea878)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-2ea878)
![Built with Electron](https://img.shields.io/badge/built%20with-Electron-2ea878)

`ascii-art` &nbsp; `asmr` &nbsp; `live-weather` &nbsp; `ambient-sound` &nbsp; `electron` &nbsp; `offline-friendly` &nbsp; `no-telemetry`

[Download](#download-and-run) · [Weather and privacy](#weather-and-privacy) · [Shortcuts](#shortcuts) · [Run from source](#run-from-source) · [How the sound is made](#how-the-sound-is-made)

<img src="docs/demo.gif" width="800" alt="ASCII Seasons &amp; Weather cycling through rain, snow, a sunny fall day and a summer night with fireflies">

</div>

The weather outside, drawn in falling and drifting text, with the sound that goes with it. Open it and both begin; there is nothing to set up. It is meant for sleeping, reading or simply watching.

| When it is | You see | You hear |
| --- | --- | --- |
| Raining or drizzling | Rain made of falling characters under a heavy sky, lighter or harder as it is outside | Soft rain |
| Thundering | The same, with sheet lightning glowing softly inside the clouds | Rain and distant, rolling thunder |
| Snowing | Slow flakes at several depths, driven sideways when it blows | A muffled hush, and now and then snow sliding off a branch |
| Foggy | Low banks of mist that veil the sun or moon | Still air and water dripping from the leaves |
| Cloudy | Drifting clouds, faster in a wind | A slow breeze in the leaves |
| Windy | Clouds, snow and leaves hurrying across | Long gusts |
| Sunny | A sun that crosses the sky with the hours, a few clouds, birds | Birds chirping |
| Night | A dark sky, stars and the moon in its current phase | Crickets, and now and then a distant owl |

The season is taken from the date and from which side of the equator you are on, and it changes what lives in the scene:

| Season | You see | You hear |
| --- | --- | --- |
| Spring | Blossom drifting past | The most birds; frogs at night |
| Summer | Fireflies at night | Cicadas on sunny days; crickets at night |
| Fall | Leaves swinging down, more of them in a wind | Dry leaves in the breeze; fewer birds and crickets |
| Winter | Bare, clear air | A few birds; at night only the wind |

Lightning never flashes the whole window and is left out when your system asks for reduced motion.

ASCII Seasons &amp; Weather runs on Windows, macOS and Linux. There are no accounts, no telemetry and no updates in the background.

## Weather and privacy

When it opens, and every 15 minutes after that, the app looks up the current weather with [Open-Meteo](https://open-meteo.com/), a free and open weather service. It does not ask where you are. It reads the time zone your computer is set to, such as `America/Chicago`, and asks for the weather at that zone's reference city, so the only thing sent is a pair of coordinates shared by everyone in your time zone.

A time zone is wide. For the weather where you actually are, choose **City** (or press L) and search for your town. What you type is sent to Open-Meteo's search once, and from then on the app asks for the weather at that town instead. The choice is saved on your computer; **Use my time zone** undoes it.

The position of the sun, the phase of the moon and the season are worked out on your computer from the date. Near the equator, where there are no four seasons, the app shows summer.

Without a connection the app still works: it shows and plays rain, as it always did, and looks again every two minutes. You can also pick a scene yourself with the weather button (or W): Live weather, Sun, Clouds, Rain, Storm, Snow, Fog or Night. The season button (or S) does the same for the season.

Those two requests to Open-Meteo are the only ones the app makes. The window itself has no access to the network.

## Download and run

Get the file for your computer from the [Releases page](https://github.com/hunterrholderfield/ASCII-asmr-weather/releases).

Until version 1.2.0 the app was called ASCII Rain. If you used it under that name, your city and other settings carry over; you can delete the old app.

| System | File |
| --- | --- |
| Windows 10 or later, 64-bit | `…-windows-x64-portable.exe` (one file) or `…-windows-x64.zip` (starts faster) |
| Mac with Apple silicon (M1 or later), macOS 13 or later | `…-macos-arm64.zip` |
| Mac with an Intel processor, macOS 13 or later | `…-macos-x64.zip` |
| Linux, 64-bit | `…-linux-x64.AppImage` or `…-linux-x64.tar.gz` |

The apps are not signed with a paid developer certificate, so Windows and macOS warn you the first time. If you would rather not bypass the warning, [run it from source](#run-from-source). `SHA256SUMS.txt` lists the checksum of each file.

### Windows

1. Double-click the portable `.exe`. For the `.zip`, choose **Extract All** first, then open `ASCII Seasons & Weather.exe` in the extracted folder.
2. If "Windows protected your PC" appears, choose **More info**, then **Run anyway**.

If there is no **Run anyway** button, or Smart App Control blocks the app, your Windows settings do not allow unsigned apps. Run it from source instead.

### macOS

1. Double-click the `.zip`, then move **ASCII Seasons & Weather** to your Applications folder.
2. Open it. macOS says it could not verify the app. Choose **Done** (not **Move to Trash**).
3. Open **System Settings > Privacy & Security**, scroll down to **Security**, and choose **Open Anyway** next to the message about ASCII Seasons & Weather.
4. Confirm with **Open Anyway** and your password or Touch ID.

macOS remembers this, so afterwards it opens normally. On macOS 13 and 14 you can instead Control-click the app and choose **Open**.

### Linux

AppImage:

```sh
chmod +x ASCII-Seasons-Weather-*.AppImage
./ASCII-Seasons-Weather-*.AppImage
```

Or the archive:

```sh
tar -xzf ASCII-Seasons-Weather-*-linux-x64.tar.gz
cd ASCII-Seasons-Weather-*-linux-x64
./ascii-seasons-weather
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
| W | Live weather, or a scene of your choice |
| S | Season: by the date, or one of your choice |
| L | Choose your city |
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

There are no recordings. Everything is computed on your computer with the Web Audio API. The rain:

- **Distant rain** is filtered random noise: a warm, low layer and a quieter, brighter one.
- **Patter** is made of hundreds of tiny, quickly fading taps per second. A denser layer joins as you raise the intensity.
- **Near drops** and soft drips are placed at random moments while the app runs.

The other scenes are made the same way: eight birds of six kinds that each sing a few phrases and rest, a field of crickets that are never quite in step, a breeze whose gusts move its level and brightness together, thunder that swells in slowly and never cracks, spring peepers, cicadas, and the near-silence of falling snow.

The noise and patter are loops that keep crossfading to random places, so you should not hear them repeat. Everything then passes through a small, dark room effect, a gentle lowpass filter and a limiter that keeps it soft. The code is in `src/renderer/sound.js`.

## Credits

Weather data by [Open-Meteo.com](https://open-meteo.com/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Its free service is for non-commercial use. The list of time zone cities in `src/main/places.json` is made from the public-domain [IANA time zone database](https://www.iana.org/time-zones) by `scripts/make-places.js`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Created and maintained by [ANOMALIZING LLC](https://anomaliz.ing). Released under the [MIT License](LICENSE).

The downloads also contain Electron and Chromium, whose licenses are included with the app.
