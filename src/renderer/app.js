'use strict';

(() => {
  const { AsciiRain, RainSound } = globalThis;
  const $ = (id) => document.getElementById(id);
  const STORAGE_KEY = 'ascii-rain';
  const IDLE_MS = 3000;
  const themes = Object.keys(AsciiRain.THEMES);

  const settings = loadSettings();
  const motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
  const rain = new AsciiRain($('rain'), {
    theme: settings.theme,
    intensity: settings.intensity / 100,
    reducedMotion: motionQuery.matches,
  });
  const sound = new RainSound({
    volume: settings.volume / 100,
    intensity: settings.intensity / 100,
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
    };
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
    $('theme').textContent = theme.label;
    document.documentElement.style.setProperty('--bg', theme.background);
    document.documentElement.style.setProperty('--accent', theme.accent);
    saveSettings();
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

  addEventListener('resize', () => rain.resize());
  // Moving to a screen with another pixel density does not always fire resize.
  (function watchPixelRatio() {
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => {
      rain.resize();
      watchPixelRatio();
    }, { once: true });
  })();
  motionQuery.addEventListener('change', (e) => rain.setReducedMotion(e.matches));

  // --- Start ---------------------------------------------------------------

  $('volume').value = settings.volume;
  $('intensity').value = settings.intensity;
  setTheme(settings.theme);
  wake();
  rain.start();
  setSound(true);
})();
