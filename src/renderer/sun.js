/*
 * Where the sun and moon are, worked out on the computer from the date and a place. No network.
 *
 * Accurate to a minute or two for sunrise and sunset, which is plenty for a picture.
 * Classic script exposing globalThis.SunClock; also require()-able in Node.
 */
(function (root) {
  'use strict';

  const DAY = 86400000;
  const RAD = Math.PI / 180;
  const J2000 = Date.UTC(2000, 0, 1, 12);
  const NEW_MOON = Date.UTC(2000, 0, 6, 18, 14);
  const LUNAR_MONTH = 29.530588853 * DAY;
  const HORIZON = -0.833; // degrees: the sun's upper edge touches the horizon, with refraction

  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const smooth = (v) => v * v * (3 - 2 * v);
  const mod = (v, n) => ((v % n) + n) % n;

  /** Declination (radians) and equation of time (ms) at a moment. */
  function solar(time) {
    const d = (time - J2000) / DAY;
    const g = (357.529 + 0.98560028 * d) * RAD;
    const q = mod(280.459 + 0.98564736 * d, 360);
    const l = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
    const e = 23.439 * RAD;
    const ascension = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l)) / RAD;
    const minutes = (mod(q - ascension + 180, 360) - 180) * 4;
    return { declination: Math.asin(Math.sin(e) * Math.sin(l)), equation: minutes * 60000 };
  }

  /** Solar noon nearest to a moment at a longitude, in ms. */
  function nearestNoon(time, longitude) {
    const offset = DAY / 2 - (longitude / 360) * DAY - solar(time).equation;
    return Math.round((time - offset) / DAY) * DAY + offset;
  }

  /** Half the length of the day around a solar noon, in ms: 0 in polar night, DAY / 2 in polar day. */
  function halfDay(noon, latitude) {
    const lat = Math.min(89.9, Math.max(-89.9, latitude)) * RAD;
    const { declination } = solar(noon);
    const c = (Math.sin(HORIZON * RAD) - Math.sin(lat) * Math.sin(declination)) /
      (Math.cos(lat) * Math.cos(declination));
    return (Math.acos(Math.min(1, Math.max(-1, c))) / Math.PI) * (DAY / 2);
  }

  /** Degrees of the sun above the horizon. */
  function sunAltitude(time, latitude, longitude) {
    const lat = latitude * RAD;
    const { declination } = solar(time);
    const angle = ((time - nearestNoon(time, longitude)) / DAY) * 2 * Math.PI;
    return Math.asin(Math.sin(lat) * Math.sin(declination) +
      Math.cos(lat) * Math.cos(declination) * Math.cos(angle)) / RAD;
  }

  /**
   * The sky at a moment and place.
   *  isDay      the sun is up
   *  daylight   0 in full night to 1 in full day, passing smoothly through twilight
   *  progress   0..1 along the way of whichever body is up: sunrise to sunset for the sun,
   *             sunset to sunrise for the moon (a picture, not the moon's real path)
   *  moonPhase  0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter
   */
  function skyAt(time, latitude, longitude) {
    const t = Number(time);
    const noon = nearestNoon(t, longitude);
    const half = halfDay(noon, latitude);
    const isDay = Math.abs(t - noon) < half;
    let progress;
    if (isDay) {
      progress = (t - (noon - half)) / (2 * half);
    } else {
      const before = t < noon;
      const other = nearestNoon(noon + (before ? -DAY : DAY), longitude);
      const otherHalf = halfDay(other, latitude);
      const sunset = before ? other + otherHalf : noon + half;
      const sunrise = before ? noon - half : other - otherHalf;
      progress = sunrise > sunset ? (t - sunset) / (sunrise - sunset) : 0.5;
    }
    return {
      isDay,
      daylight: smooth(clamp01((sunAltitude(t, latitude, longitude) + 8) / 14)),
      progress: clamp01(progress),
      moonPhase: mod(t - NEW_MOON, LUNAR_MONTH) / LUNAR_MONTH,
    };
  }

  const SunClock = { skyAt, sunAltitude };
  root.SunClock = SunClock;
  if (typeof module !== 'undefined') module.exports = SunClock;
})(globalThis);
