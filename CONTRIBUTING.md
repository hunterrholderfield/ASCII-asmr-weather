# Contributing

Bug reports, ideas and pull requests are welcome.

1. Run `npm install`, then `npm start`.
2. Make your change and run `npm test`.
3. For a change to the rain or the sound, say what you looked at or listened to, and on which system.

A few things to keep to:

- Calm first. Nothing should flash, startle or get loud.
- Fully offline: no network requests, no telemetry.
- Plain JavaScript, with no runtime dependencies.
- No recordings, fonts or images that are not under a compatible license.

| Path | Contents |
| --- | --- |
| `src/main/` | Electron window, security settings and the `window.desktop` bridge |
| `src/renderer/rain.js` | The falling text |
| `src/renderer/sound.js` | The sound |
| `src/renderer/app.js`, `index.html`, `style.css` | Controls, shortcuts and settings |
| `scripts/` | Icons and packaging |
| `test/` | Tests, run with Node's built-in test runner |

By contributing, you agree that your work is released under the MIT License.
