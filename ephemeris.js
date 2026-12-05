/**
 * @fileoverview Motor de mecánica orbital y efemérides astronómicas topocéntricas.
 * Incluye cálculo solar/lunar, parser TLE estándar NORAD/CelesTrak, propagador orbital
 * con ecuación de Kepler y perturbaciones seculares J2, y predictor de pasos visibles.
 * Sin dependencias externas; seguro para ejecución en navegador y Node.js.
 *
 * @module orbital/ephemeris
 */

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const TWO_PI = Math.PI * 2;
const J2000_JD = 2451545.0;
const EARTH_MU = 398600.4418; // km^3 / s^2
const EARTH_RADIUS_KM = 6378.137; // WGS84 ecuatorial
const EARTH_J2 = 1.08262668e-3;

/**
 * Catálogo de EJEMPLO para primer arranque offline.
 * AVISO: estos valores NO son datos orbitales reales (checksums inválidos, campos redondeados).
 * app.js los marca como [DEMO]; para predicciones reales sincroniza con CelesTrak o pega un TLE vigente.
 */
export const BUILTIN_TLES = [
  {
    id: "iss",
    name: "ISS (ZARYA)",
    line1: "1 25544U 98067A   26338.50000000  .00016717  00000-0  10270-3 0  9005",
    line2: "2 25544  51.6416 140.2500 0004500 120.0000  45.0000 15.49500000480001",
  },
  {
    id: "hst",
    name: "HST (HUBBLE)",
    line1: "1 20580U 90037B   26338.50000000  .00001800  00000-0  85000-4 0  9991",
    line2: "2 20580  28.4690  85.4000 0002800 210.0000 150.0000 15.09100000900002",
  },
  {
    id: "css",
    name: "CSS (TIANGONG)",
    line1: "1 48274U 21035A   26338.50000000  .00021000  00000-0  22000-3 0  9994",
    line2: "2 48274  41.4740 215.1000 0005200  95.0000 265.0000 15.61000000320003",
  },
  {
    id: "noaa19",
    name: "NOAA 19",
    line1: "1 33591U 09005A   26338.50000000  .00000120  00000-0  89000-4 0  9997",
    line2: "2 33591  99.1850  42.0000 0014000  75.0000 285.0000 14.12400000920004",
  },
];

export function normalizeDeg(deg) {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

export function toJulianDate(date) {
  return date.getTime() / 86400000 + 2440587.5;
}

export function computeGMST(jd) {
  const d = jd - J2000_JD;
  const T = d / 36525.0;
  const gmst =
    280.46061837 +
    360.98564736629 * d +
    0.000387933 * T * T -
    (T * T * T) / 38710000.0;
  return normalizeDeg(gmst);
}

export function equatorialToHorizontal(raDeg, decDeg, latDeg, lonDeg, jd) {
  const gmst = computeGMST(jd);
  const lst = normalizeDeg(gmst + lonDeg);
  const ha = normalizeDeg(lst - raDeg) * DEG2RAD;
  const dec = decDeg * DEG2RAD;
  const lat = latDeg * DEG2RAD;

  const sinAlt =
    Math.sin(dec) * Math.sin(lat) +
    Math.cos(dec) * Math.cos(lat) * Math.cos(ha);
  const altRad = Math.asin(Math.max(-1, Math.min(1, sinAlt)));

  const y = -Math.sin(ha) * Math.cos(dec);
  const x =
    Math.sin(dec) * Math.cos(lat) -
    Math.cos(dec) * Math.sin(lat) * Math.cos(ha);
  let azDeg = Math.atan2(y, x) * RAD2DEG;
  azDeg = normalizeDeg(azDeg);

  let altDeg = altRad * RAD2DEG;
  if (altDeg > -1.0) {
    const rArcMin =
      1.02 / Math.tan((altDeg + 10.3 / (altDeg + 5.11)) * DEG2RAD);
    altDeg += rArcMin / 60.0;
  }

  return { azimuthDeg: azDeg, elevationDeg: altDeg };
}

export function getSunPosition(date, latDeg, lonDeg) {
  const jd = toJulianDate(date);
  const n = jd - J2000_JD;

  const L = normalizeDeg(280.460 + 0.9856474 * n);
  const g = normalizeDeg(357.528 + 0.9856003 * n) * DEG2RAD;

  const lambda =
    (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * DEG2RAD;
  const epsilon = (23.439 - 0.0000004 * n) * DEG2RAD;

  const raRad = Math.atan2(
    Math.cos(epsilon) * Math.sin(lambda),
    Math.cos(lambda)
  );
  const decRad = Math.asin(Math.sin(epsilon) * Math.sin(lambda));

  const raDeg = normalizeDeg(raRad * RAD2DEG);
  const decDeg = decRad * RAD2DEG;

  const horiz = equatorialToHorizontal(raDeg, decDeg, latDeg, lonDeg, jd);
  return { ...horiz, raDeg, decDeg };
}

export function getMoonPosition(date, latDeg, lonDeg) {
  const jd = toJulianDate(date);
  const d = jd - J2000_JD;

  const L = normalizeDeg(218.316 + 13.176396 * d) * DEG2RAD;
  const M = normalizeDeg(134.963 + 13.064993 * d) * DEG2RAD;
  const F = normalizeDeg(93.272 + 13.229350 * d) * DEG2RAD;

  const lon = L + 6.289 * DEG2RAD * Math.sin(M);
  const lat = 5.128 * DEG2RAD * Math.sin(F);
  const epsilon = 23.4397 * DEG2RAD;

  const raRad = Math.atan2(
    Math.sin(lon) * Math.cos(epsilon) - Math.tan(lat) * Math.sin(epsilon),
    Math.cos(lon)
  );
  const decRad = Math.asin(
    Math.sin(lat) * Math.cos(epsilon) +
      Math.cos(lat) * Math.sin(epsilon) * Math.sin(lon)
  );

  const horiz = equatorialToHorizontal(
    normalizeDeg(raRad * RAD2DEG),
    decRad * RAD2DEG,
    latDeg,
    lonDeg,
    jd
  );

  const sun = getSunPosition(date, latDeg, lonDeg);
  const dPsi = Math.acos(
    Math.max(
      -1,
      Math.min(
        1,
        Math.sin(sun.decDeg * DEG2RAD) * Math.sin(decRad) +
          Math.cos(sun.decDeg * DEG2RAD) *
            Math.cos(decRad) *
            Math.cos((sun.raDeg - normalizeDeg(raRad * RAD2DEG)) * DEG2RAD)
      )
    )
  );
  const illumination = (1 - Math.cos(dPsi)) * 0.5;

  return { ...horiz, illumination };
}

export function computeDailySunArc(refDate, latDeg, lonDeg, stepMinutes = 30) {
  const start = new Date(refDate);
  start.setHours(0, 0, 0, 0);
  const points = [];
  for (let m = 0; m < 24 * 60; m += stepMinutes) {
    const t = new Date(start.getTime() + m * 60000);
    const pos = getSunPosition(t, latDeg, lonDeg);
    if (pos.elevationDeg > -8) {
      points.push({
        time: t,
        azimuthDeg: pos.azimuthDeg,
        elevationDeg: pos.elevationDeg,
      });
    }
  }
  return points;
}

export function classifyLightPhase(elevationDeg) {
  if (elevationDeg >= 6) return { phase: "daylight", label: "Luz de día" };
  if (elevationDeg >= -4) return { phase: "golden", label: "Hora Dorada" };
  if (elevationDeg >= -6) return { phase: "blue", label: "Hora Azul" };
  if (elevationDeg >= -18) return { phase: "twilight", label: "Crepúsculo Astro" };
  return { phase: "night", label: "Noche Astronómica" };
}

/**
 * Parsea un TLE de 2 líneas (formato estándar NORAD/CelesTrak).
 * @param {string} name
 * @param {string} line1
 * @param {string} line2
 */
export function tleChecksumOk(line) {
  const s = String(line || "");
  if (s.length < 69) return false;
  let sum = 0;
  for (let i = 0; i < 68; i++) {
    const c = s[i];
    if (c >= "0" && c <= "9") sum += Number(c);
    else if (c === "-") sum += 1;
  }
  return sum % 10 === Number(s[68]);
}

export function parseTLE(name, line1, line2, opts = {}) {
  const l1 = String(line1 || "").trim();
  const l2 = String(line2 || "").trim();
  if (!l1.startsWith("1 ") || !l2.startsWith("2 ") || l1.length < 68 || l2.length < 68) {
    throw new Error("Formato TLE inválido: debe tener líneas 1 y 2 completas.");
  }
  if (!opts.skipChecksum && (!tleChecksumOk(l1) || !tleChecksumOk(l2))) {
    throw new Error("Checksum TLE inválido: dato corrupto, truncado o inventado.");
  }

  const noradId = l1.slice(2, 7).trim();
  const epochYr2 = parseInt(l1.slice(18, 20), 10);
  const epochDay = parseFloat(l1.slice(20, 32));
  const fullYear = epochYr2 < 57 ? 2000 + epochYr2 : 1900 + epochYr2;

  const epochMs =
    Date.UTC(fullYear, 0, 1, 0, 0, 0) + (epochDay - 1) * 86400000;

  const inclinationDeg = parseFloat(l2.slice(8, 16));
  const raanDeg = parseFloat(l2.slice(17, 25));
  const eccentricity = parseFloat("0." + l2.slice(26, 33).trim());
  const argPerigeeDeg = parseFloat(l2.slice(34, 42));
  const meanAnomalyDeg = parseFloat(l2.slice(43, 51));
  const meanMotionRevPerDay = parseFloat(l2.slice(52, 63));

  if (
    !Number.isFinite(epochMs) ||
    !Number.isFinite(inclinationDeg) ||
    !Number.isFinite(meanMotionRevPerDay) ||
    meanMotionRevPerDay <= 0
  ) {
    throw new Error("Campos numéricos del TLE corruptos.");
  }

  return {
    name: String(name || `NORAD ${noradId}`).trim(),
    noradId,
    epochDate: new Date(epochMs),
    inclinationDeg,
    raanDeg,
    eccentricity,
    argPerigeeDeg,
    meanAnomalyDeg,
    meanMotionRevPerDay,
    line1: l1,
    line2: l2,
    demo: Boolean(opts.demo),
  };
}

/**
 * Parsea un bloque de texto con múltiples TLEs (3 líneas por satélite: Nombre, L1, L2).
 * @param {string} rawText
 * @param {number} [limit=40]
 */
export function parseTLECatalog(rawText, limit = 40) {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const results = [];
  for (let i = 0; i < lines.length && results.length < limit; i++) {
    if (lines[i].startsWith("1 ") && lines[i + 1]?.startsWith("2 ")) {
      const name = i > 0 && !lines[i - 1].startsWith("2 ") ? lines[i - 1] : `SAT ${lines[i].slice(2, 7)}`;
      try {
        results.push(parseTLE(name, lines[i], lines[i + 1]));
        i++;
      } catch {
        // Ignorar entrada malformada
      }
    }
  }
  return results;
}

/**
 * Propaga un TLE parseado con ecuación de Kepler y precesión secular J2.
 * @param {ReturnType<typeof parseTLE>} tle
 * @param {Date} targetDate
 * @param {number} latDeg
 * @param {number} lonDeg
 */
export function propagateTLE(tle, targetDate, latDeg, lonDeg) {
  const dtSec = (targetDate.getTime() - tle.epochDate.getTime()) / 1000;
  const nRadPerSec = (tle.meanMotionRevPerDay * TWO_PI) / 86400;
  const a = Math.cbrt(EARTH_MU / (nRadPerSec * nRadPerSec)); // Semieje mayor (km)

  const e = tle.eccentricity;
  const inc = tle.inclinationDeg * DEG2RAD;
  const p = a * (1 - e * e);

  // Tasas seculares J2 (precesión nodal y del perigeo)
  const j2Factor = -1.5 * EARTH_J2 * Math.pow(EARTH_RADIUS_KM / p, 2) * nRadPerSec;
  const raanDot = j2Factor * Math.cos(inc);
  const argPDot = -0.5 * j2Factor * (5 * Math.pow(Math.cos(inc), 2) - 1);

  const raan = tle.raanDeg * DEG2RAD + raanDot * dtSec;
  const argP = tle.argPerigeeDeg * DEG2RAD + argPDot * dtSec;
  const M = ((tle.meanAnomalyDeg * DEG2RAD + nRadPerSec * dtSec) % TWO_PI + TWO_PI) % TWO_PI;

  // Resolver ecuación de Kepler: M = E - e*sin(E) (Newton-Raphson)
  let E = M;
  for (let k = 0; k < 6; k++) {
    E = E - (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  }

  const sinE = Math.sin(E);
  const cosE = Math.cos(E);
  const nu = Math.atan2(Math.sqrt(1 - e * e) * sinE, cosE - e);
  const r = a * (1 - e * cosE);

  const u = argP + nu;
  const cosO = Math.cos(raan);
  const sinO = Math.sin(raan);
  const cosU = Math.cos(u);
  const sinU = Math.sin(u);
  const cosI = Math.cos(inc);
  const sinI = Math.sin(inc);

  const xEci = r * (cosO * cosU - sinO * sinU * cosI);
  const yEci = r * (sinO * cosU + cosO * sinU * cosI);
  const zEci = r * (sinU * sinI);

  const jd = toJulianDate(targetDate);
  const gmstRad = computeGMST(jd) * DEG2RAD;
  const cosG = Math.cos(gmstRad);
  const sinG = Math.sin(gmstRad);

  const xEcef = cosG * xEci + sinG * yEci;
  const yEcef = -sinG * xEci + cosG * yEci;
  const zEcef = zEci;

  const lat = latDeg * DEG2RAD;
  const lon = lonDeg * DEG2RAD;
  const obsX = EARTH_RADIUS_KM * Math.cos(lat) * Math.cos(lon);
  const obsY = EARTH_RADIUS_KM * Math.cos(lat) * Math.sin(lon);
  const obsZ = EARTH_RADIUS_KM * Math.sin(lat);

  const dx = xEcef - obsX;
  const dy = yEcef - obsY;
  const dz = zEcef - obsZ;

  const east = -Math.sin(lon) * dx + Math.cos(lon) * dy;
  const north =
    -Math.sin(lat) * Math.cos(lon) * dx -
    Math.sin(lat) * Math.sin(lon) * dy +
    Math.cos(lat) * dz;
  const up =
    Math.cos(lat) * Math.cos(lon) * dx +
    Math.cos(lat) * Math.sin(lon) * dy +
    Math.sin(lat) * dz;

  const rangeKm = Math.sqrt(east * east + north * north + up * up);
  const horizDist = Math.sqrt(east * east + north * north);
  const elevationDeg = Math.atan2(up, horizDist) * RAD2DEG;
  const azimuthDeg = normalizeDeg(Math.atan2(east, north) * RAD2DEG);

  return {
    azimuthDeg,
    elevationDeg,
    rangeKm,
    altitudeKm: r - EARTH_RADIUS_KM,
    visible: elevationDeg > 0,
  };
}

/**
 * Busca el próximo paso visible (>= minElevDeg) en las siguientes 24 horas.
 */
export function predictNextPass(tle, fromDate, latDeg, lonDeg, minElevDeg = 10) {
  const stepMs = 60000; // 1 minuto
  let inPass = false;
  let start = null;
  let maxEl = -90;
  let peakAz = 0;

  for (let i = 0; i <= 24 * 60; i++) {
    const t = new Date(fromDate.getTime() + i * stepMs);
    const pos = propagateTLE(tle, t, latDeg, lonDeg);
    if (pos.elevationDeg >= minElevDeg) {
      if (!inPass) {
        inPass = true;
        start = t;
      }
      if (pos.elevationDeg > maxEl) {
        maxEl = pos.elevationDeg;
        peakAz = pos.azimuthDeg;
      }
    } else if (inPass) {
      return { start, end: t, maxElevDeg: maxEl, peakAzDeg: peakAz };
    }
  }
  return null;
}

export function propagateCircularLEO(elements, epoch, targetDate, latDeg, lonDeg) {
  const a = EARTH_RADIUS_KM + elements.altitudeKm;
  const nRevPerDay = 86400 / (TWO_PI * Math.sqrt((a * a * a) / EARTH_MU));
  const synthetic = {
    name: "LEO REF",
    noradId: "00000",
    epochDate: epoch,
    inclinationDeg: elements.inclinationDeg,
    raanDeg: elements.raanDeg,
    eccentricity: 0,
    argPerigeeDeg: 0,
    meanAnomalyDeg: elements.meanAnomaly0Deg,
    meanMotionRevPerDay: nRevPerDay,
  };
  return propagateTLE(synthetic, targetDate, latDeg, lonDeg);
}
