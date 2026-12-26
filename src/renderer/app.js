'use strict';

(() => {
  const { AsciiRain, AsciiSky, AsciiDrift, RainSound, SunClock, WeatherScene } = globalThis;
  const $ = (id) => document.getElementById(id);
  const STORAGE_KEY = 'ascii-rain';
  const IDLE_MS = 3000;
  const WEATHER_EVERY_MS = 15 * 60 * 1000;
  const RETRY_MS = 2 * 60 * 1000;
  const SUN_EVERY_MS = 30 * 1000; // the sun moves a quarter of a degree a minute
  const FIRST_ANSWER_MS = 1500; // how long the sound waits to learn what to play
  const themes = Object.keys(AsciiRain.THEMES);

  const settings = loadSettings();
  const motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
  const sky = new AsciiSky($('sky'), { theme: settings.theme, reducedMotion: motionQuery.matches });
  const drift = new AsciiDrift($('drift'), { theme: settings.theme, reducedMotion: motionQuery.matches });
  const rain = new AsciiRain($('rain'), {
    theme: settings.theme,
    intensity: settings.intensity / 100,
    reducedMotion: motionQuery.matches,
    overlay: true,
  });
  let weather = null; // the last answer, or null until the first one
  let season = 'summer'; // the one shown, worked out with each scene
  let scene = composeScene();
  const sound = new RainSound({
    volume: settings.volume / 100,
    intensity: settings.intensity / 100,
    scene: scene.sound,
  });

  let soundOn = false;
  let isFullscreen = false;
  let idleTimer = 0;
  let noticeTimer = 0;

  function loadSettings() {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
    } catch { /* Unreadable settings fall back to the defaults. */ }
    const level = (v, fallback) => (Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : fallback);
    return {
      theme: themes.includes(saved.theme) ? saved.theme : 'green',
      volume: level(saved.volume, 60),
      intensity: level(saved.intensity, 50),
      mode: WeatherScene.MODES.includes(saved.mode) ? saved.mode : 'live',
      season: WeatherScene.SEASONS.includes(saved.season) ? saved.season : 'auto',
      place: validPlace(saved.place),
    };
  }

  // The city the user chose: { name, latitude, longitude }, or null to go by the time zone.
  function validPlace(p) {
    const fine = p && typeof p.name === 'string' && p.name && p.name.length <= 80 &&
      Number.isFinite(p.latitude) && Math.abs(p.latitude) <= 90 &&
      Number.isFinite(p.longitude) && Math.abs(p.longitude) <= 180;
    return fine ? { name: p.name, latitude: p.latitude, longitude: p.longitude } : null;
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch { /* The app works without saved settings. */ }
  }

  function notify(text, ms = 1400) {
    $('notice').textContent = text;
    $('notice').classList.add('show');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => $('notice').classList.remove('show'), ms);
  }

  // --- Sound ---------------------------------------------------------------

  async function setSound(on) {
    soundOn = on;
    $('sound').textContent = on ? 'Sound on' : 'Sound off';
    $('sound').setAttribute('aria-pressed', String(on));
    if (!on) {
      sound.stop();
      return;
    }
    try {
      const playing = await sound.start();
      if (!playing && soundOn) {
        // Only in a plain browser: the desktop app is allowed to autoplay.
        notify('Click anywhere for sound', 6000);
        addEventListener('pointerdown', retrySound, { once: true });
      }
    } catch (error) {
      console.error('Sound could not start', error);
      if (!soundOn) return;
      setSound(false);
      notify('Sound could not start. Check your audio output, then turn sound on.', 6000);
    }
  }

  function retrySound(event) {
    // The sound button does its own toggling.
    if (soundOn && !$('sound').contains(event.target)) setSound(true);
  }

  // --- Weather -------------------------------------------------------------

  let weatherTimer = 0;
  let stormTimer = 0;
  let asked = 0; // counts requests, so that a late answer for an old city is dropped

  function composeScene() {
    // Where the sun is depends on the place; without one, the computer's clock is close enough.
    const at = settings.place || (weather && weather.place) ||
      WeatherScene.placeFromClock(new Date().getTimezoneOffset());
    season = settings.season === 'auto' ? WeatherScene.seasonFor(new Date(), at.latitude) : settings.season;
    return WeatherScene.compose({
      mode: settings.mode,
      season,
      weather,
      sky: SunClock.skyAt(Date.now(), at.latitude, at.longitude),
    });
  }

  function showScene(atOnce = false) {
    scene = composeScene();
    sky.setScene(scene.sky);
    drift.setScene(scene.drift);
    rain.setAmount(scene.rain, atOnce);
    sound.setScene(scene.sound);
    $('season').textContent = settings.season === 'auto'
      ? `${WeatherScene.SEASON_LABELS[season]} (auto)` : WeatherScene.SEASON_LABELS[season];
    if (scene.storm && !stormTimer) stormTimer = setTimeout(strike, 4000 + Math.random() * 8000);
    $('where').textContent = statusText();
    $('credit').hidden = !scene.live;
  }

  function statusText() {
    if (settings.mode !== 'live') return `${WeatherScene.MODE_LABELS[settings.mode]}, chosen by you`;
    if (!weather) return 'Checking the weather...';
    if (weather.ok) {
      const parts = [weather.place.name, WeatherScene.describe(weather, scene.sky.isDay),
        WeatherScene.temperature(weather.temperature, navigator.language)];
      return parts.filter(Boolean).join(' · ');
    }
    if (weather.reason === 'no-place') return 'Choose a city for live weather. Showing rain.';
    if (weather.reason === 'offline') return 'No connection. Showing rain.';
    return 'The weather service did not answer. Showing rain.';
  }

  // Lightning, then its thunder after the seconds the sound takes to arrive. Always far off.
  function strike() {
    stormTimer = 0;
    if (!scene.storm) return;
    const strength = scene.storm * (0.35 + 0.65 * Math.random());
    // With reduced motion there is no flash, but the thunder still rolls.
    if (!document.hidden) sky.flash(strength);
    if (soundOn) sound.thunder({ delay: 1.5 + Math.random() * 5, strength });
    stormTimer = setTimeout(strike, 15000 + Math.random() * 35000);
  }

  function setSeason(name) {
    settings.season = name;
    saveSettings();
    showScene();
  }

  const nextSeason = () => {
    const seasons = WeatherScene.SEASONS;
    setSeason(seasons[(seasons.indexOf(settings.season) + 1) % seasons.length]);
  };

  async function refreshWeather() {
    clearTimeout(weatherTimer);
    const mine = ++asked;
    let answer;
    try {
      // In a plain browser there is no desktop bridge: behave as when offline.
      answer = window.desktop?.getWeather ? await window.desktop.getWeather(settings.place)
        : { ok: false, place: null, reason: 'offline' };
    } catch (error) {
      console.error('Weather lookup failed', error);
      answer = { ok: false, place: null, reason: 'offline' };
    }
    if (mine !== asked) return;
    // A passing failure does not wipe out weather that is still fresh.
    const stale = !weather || !weather.ok || Date.now() - weather.fetchedAt > 2 * WEATHER_EVERY_MS;
    if (answer.ok || stale) weather = answer;
    showScene();
    weatherTimer = setTimeout(refreshWeather, answer.ok ? WEATHER_EVERY_MS : RETRY_MS);
  }

  function setMode(mode) {
    settings.mode = mode;
    $('mode').textContent = WeatherScene.MODE_LABELS[mode];
    saveSettings();
    showScene();
  }

  const nextMode = () => {
    const modes = WeatherScene.MODES;
    setMode(modes[(modes.indexOf(settings.mode) + 1) % modes.length]);
  };

  function setPlace(place) {
    settings.place = validPlace(place);
    saveSettings();
    weather = null;
    if (settings.mode !== 'live') setMode('live');
    else showScene();
    refreshWeather();
  }

  // --- City ----------------------------------------------------------------

  const cityDialog = $('city');

  function openCity() {
    if (cityDialog.open) return;
    $('city-now').textContent = settings.place
      ? `Showing the weather in ${settings.place.name}.`
      : "Showing the weather for your computer's time zone. Search to use your own city.";
    $('city-auto').hidden = !settings.place;
    $('city-name').value = '';
    $('city-note').textContent = '';
    $('city-results').replaceChildren();
    cityDialog.showModal();
    $('city-name').focus();
  }

  async function searchCity() {
    const query = $('city-name').value.trim();
    const note = $('city-note');
    $('city-results').replaceChildren();
    if (query.length < 2) { note.textContent = 'Type at least two letters.'; return; }
    if (!window.desktop?.searchPlaces) { note.textContent = 'City search needs the desktop app.'; return; }
    note.textContent = 'Searching...';
    let found;
    try {
      found = await window.desktop.searchPlaces(query);
    } catch (error) {
      console.error('City search failed', error);
      found = { ok: false, reason: 'offline' };
    }
    if ($('city-name').value.trim() !== query) return; // they typed on
    if (!found.ok) {
      note.textContent = found.reason === 'offline'
        ? 'No connection. Try again in a moment.' : 'The search did not answer. Try again in a moment.';
      return;
    }
    note.textContent = found.places.length ? '' : `Nothing found for "${query}".`;
    $('city-results').replaceChildren(...found.places.map((place) => {
      const button = document.createElement('button');
      button.type = 'button';
      const region = document.createElement('span');
      region.textContent = place.region ? `, ${place.region}` : '';
      button.append(place.name, region);
      button.addEventListener('click', () => {
        cityDialog.close();
        setPlace(place);
        notify(`City set to ${place.name}`, 2500);
      });
      const item = document.createElement('li');
      item.append(button);
      return item;
    }));
  }

  $('city-form').addEventListener('submit', (event) => {
    event.preventDefault();
    searchCity();
  });
  $('city-close').addEventListener('click', () => cityDialog.close());
  $('city-auto').addEventListener('click', () => {
    cityDialog.close();
    setPlace(null);
    notify('Using your time zone', 2500);
  });
  // A click on the backdrop closes it.
  cityDialog.addEventListener('pointerdown', (event) => {
    if (event.target === cityDialog) cityDialog.close();
  });

  // --- Settings ------------------------------------------------------------

  function setVolume(value) {
    settings.volume = Math.min(100, Math.max(0, value));
    $('volume').value = settings.volume;
    sound.setVolume(settings.volume / 100);
    saveSettings();
  }

  function setIntensity(value) {
    settings.intensity = Math.min(100, Math.max(0, value));
    $('intensity').value = settings.intensity;
    rain.setIntensity(settings.intensity / 100);
    sound.setIntensity(settings.intensity / 100);
    saveSettings();
  }

  function setTheme(name) {
    const theme = AsciiRain.THEMES[name];
    settings.theme = name;
    rain.setTheme(name);
    drift.setTheme(name);
    sky.setTheme(name);
    $('theme').textContent = theme.label;
    matchBackground();
    document.documentElement.style.setProperty('--accent', theme.accent);
    saveSettings();
  }

  // The controls take the colour of the sky behind them, which changes with the hour.
  let shownBackground = '';
  function matchBackground() {
    const background = sky.background;
    if (background === shownBackground) return;
    shownBackground = background;
    document.documentElement.style.setProperty('--bg', background);
  }

  const nextTheme = () => setTheme(themes[(themes.indexOf(settings.theme) + 1) % themes.length]);

  // --- Window --------------------------------------------------------------

  function showFullscreenState(value) {
    isFullscreen = value;
    $('fullscreen').textContent = value ? 'Exit fullscreen' : 'Fullscreen';
  }

  async function toggleFullscreen() {
    try {
      if (window.desktop) await window.desktop.toggleFullscreen();
      else if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch (error) {
      console.error('Fullscreen failed', error);
      notify('Fullscreen is not available here');
    }
  }

  if (window.desktop) window.desktop.onFullscreenChange(showFullscreenState);
  else {
    document.addEventListener('fullscreenchange', () => {
      showFullscreenState(Boolean(document.fullscreenElement));
    });
  }

  // --- Controls ------------------------------------------------------------

  function wake() {
    document.body.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => document.body.classList.add('idle'), IDLE_MS);
  }

  function toggleControls() {
    const hidden = document.body.classList.toggle('hidden-controls');
    if (hidden) {
      document.activeElement?.blur();
      notify('Press H or double-click to show the controls', 2500);
    } else wake();
  }

  $('sound').addEventListener('click', () => setSound(!soundOn));
  $('theme').addEventListener('click', nextTheme);
  $('mode').addEventListener('click', nextMode);
  $('season').addEventListener('click', nextSeason);
  $('place').addEventListener('click', openCity);
  $('fullscreen').addEventListener('click', toggleFullscreen);
  $('hide').addEventListener('click', toggleControls);
  $('volume').addEventListener('input', (e) => setVolume(e.target.valueAsNumber));
  $('intensity').addEventListener('input', (e) => setIntensity(e.target.valueAsNumber));

  // After a mouse click, give the keyboard back to the shortcuts.
  $('controls').addEventListener('pointerup', () => {
    setTimeout(() => document.activeElement?.blur());
  });

  const shortcuts = {
    ' ': () => { setSound(!soundOn); notify(soundOn ? 'Sound on' : 'Sound off'); },
    ArrowUp: () => { setVolume(settings.volume + 5); notify(`Volume ${settings.volume}%`); },
    ArrowDown: () => { setVolume(settings.volume - 5); notify(`Volume ${settings.volume}%`); },
    ArrowRight: () => { setIntensity(settings.intensity + 5); notify(`Rain ${settings.intensity}%`); },
    ArrowLeft: () => { setIntensity(settings.intensity - 5); notify(`Rain ${settings.intensity}%`); },
    c: () => { nextTheme(); notify(AsciiRain.THEMES[settings.theme].label); },
    w: () => { nextMode(); notify(WeatherScene.MODE_LABELS[settings.mode]); },
    s: () => { nextSeason(); notify($('season').textContent); },
    l: openCity,
    f: toggleFullscreen,
    h: toggleControls,
    Escape: () => {
      if (isFullscreen) toggleFullscreen();
      else if (document.body.classList.contains('hidden-controls')) toggleControls();
    },
  };
  shortcuts.m = shortcuts[' '];
  shortcuts.F11 = shortcuts.f;
  const repeatable = /^Arrow/;

  addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (cityDialog.open) return; // typing a city; Esc closes the dialog by itself
    if (event.key === 'Tab') wake();
    // A control reached with Tab keeps its own keys.
    const tag = event.target.tagName;
    if (tag === 'BUTTON' && (event.key === ' ' || event.key === 'Enter')) return;
    if (tag === 'INPUT' && event.key.startsWith('Arrow')) return;

    let key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    // On layouts without Latin letters, go by the position of the key.
    if (key.length === 1 && key > '\x7f' && /^Key[A-Z]$/.test(event.code)) {
      key = event.code[3].toLowerCase();
    }
    if (!Object.hasOwn(shortcuts, key)) return;
    event.preventDefault();
    if (event.repeat && !repeatable.test(key)) return;
    shortcuts[key]();
  });

  $('rain').addEventListener('dblclick', () => {
    if (document.body.classList.contains('hidden-controls')) toggleControls();
  });
  addEventListener('pointermove', wake);
  addEventListener('pointerdown', wake);
  $('controls').addEventListener('input', wake);

  // --- Display changes -----------------------------------------------------

  addEventListener('resize', () => { sky.resize(); drift.resize(); rain.resize(); });
  // Moving to a screen with another pixel density does not always fire resize.
  (function watchPixelRatio() {
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => {
      sky.resize();
      drift.resize();
      rain.resize();
      watchPixelRatio();
    }, { once: true });
  })();
  motionQuery.addEventListener('change', (e) => {
    sky.setReducedMotion(e.matches);
    drift.setReducedMotion(e.matches);
    rain.setReducedMotion(e.matches);
  });
  // Back online, or awake again after a sleep: look again rather than wait for the timer.
  addEventListener('online', refreshWeather);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    showScene();
    if (!weather || !weather.ok || Date.now() - weather.fetchedAt > WEATHER_EVERY_MS) refreshWeather();
  });

  // --- Start ---------------------------------------------------------------

  $('volume').value = settings.volume;
  $('intensity').value = settings.intensity;
  setTheme(settings.theme);
  $('mode').textContent = WeatherScene.MODE_LABELS[settings.mode];
  showScene(true);
  wake();
  sky.start();
  drift.start();
  rain.start();
  setInterval(showScene, SUN_EVERY_MS);
  setInterval(matchBackground, 500);
  // The sound starts once it is known what to play, so that rain is not begun and taken back.
  Promise.race([refreshWeather(), new Promise((resolve) => setTimeout(resolve, FIRST_ANSWER_MS))])
    .then(() => setSound(true));
})();
