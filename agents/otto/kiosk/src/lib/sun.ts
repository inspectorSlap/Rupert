/**
 * Real sunset, computed on-device (no network), accurate to ~1 minute. Uses the DEVICE's local
 * timezone, which must match the household's, so the returned "HH:mm" lines up with the wall
 * clock the rest of the app reads.
 *
 * The sunset calculation is adapted from SunCalc, https://github.com/mourner/suncalc
 *
 * Copyright (c) 2014, Vladimir Agafonkin. All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without modification, are
 * permitted provided that the following conditions are met:
 *
 *    1. Redistributions of source code must retain the above copyright notice, this list of
 *       conditions and the following disclaimer.
 *
 *    2. Redistributions in binary form must reproduce the above copyright notice, this list
 *       of conditions and the following disclaimer in the documentation and/or other materials
 *       provided with the distribution.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY
 * EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 * COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
 * EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
 * SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR
 * TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
 * SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
import { installation } from '../installation';

const rad = Math.PI / 180;
const dayMs = 86400000;
const J1970 = 2440588;
const J2000 = 2451545;
const obliquity = rad * 23.4397;

function toDays(date: Date): number {
  return date.valueOf() / dayMs - 0.5 + J1970 - J2000;
}
function solarMeanAnomaly(d: number): number {
  return rad * (357.5291 + 0.98560028 * d);
}
function eclipticLongitude(m: number): number {
  const c = rad * (1.9148 * Math.sin(m) + 0.02 * Math.sin(2 * m) + 0.0003 * Math.sin(3 * m));
  const perihelion = rad * 102.9372;
  return m + c + perihelion + Math.PI;
}
function declination(l: number): number {
  return Math.asin(Math.sin(obliquity) * Math.sin(l));
}
function approxTransit(ht: number, lw: number, n: number): number {
  return 0.0009 + (ht + lw) / (2 * Math.PI) + n;
}
function solarTransitJ(ds: number, m: number, l: number): number {
  return J2000 + ds + 0.0053 * Math.sin(m) - 0.0069 * Math.sin(2 * l);
}

/** Date of sunset for `date` at lat/lng, or null in polar day/night. */
export function sunsetDate(date: Date, lat: number, lng: number): Date | null {
  const lw = rad * -lng;
  const phi = rad * lat;
  const d = toDays(date);
  const n = Math.round(d - 0.0009 - lw / (2 * Math.PI));
  const ds = approxTransit(0, lw, n);
  const m = solarMeanAnomaly(ds);
  const l = eclipticLongitude(m);
  const dec = declination(l);
  const h0 = -0.833 * rad; // sun's upper limb at the horizon, with refraction
  const cosH = (Math.sin(h0) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec));
  if (cosH > 1 || cosH < -1) return null;
  const w = Math.acos(cosH);
  const jset = solarTransitJ(approxTransit(w, lw, n), m, l);
  return new Date((jset + 0.5 - J1970) * dayMs);
}

/** Local "HH:mm" of sunset for `date`; `fallback` when the sun never sets. */
export function sunsetHHMM(date: Date, lat = installation.sunset.latitude, lng = installation.sunset.longitude, fallback = '19:00'): string {
  const set = sunsetDate(date, lat, lng);
  if (!set) return fallback;
  return `${String(set.getHours()).padStart(2, '0')}:${String(set.getMinutes()).padStart(2, '0')}`;
}
