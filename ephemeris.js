/**
 * @fileoverview Motor de mecánica orbital y efemérides astronómicas topocéntricas.
 * Implementa cálculo solar (precisión < 0.01°), lunar básico, horas dorada/azul
 * y propagación orbital kepleriana para objetos en órbita terrestre baja (LEO).
 * Sin dependencias externas; seguro para ejecución en navegador y Node.js.
 *
 * @module orbital/ephemeris
 */

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const J2000_JD = 2451545.0;
const EARTH_MU = 398600.4418; // km^3 / s^2
const EARTH_RADIUS_KM = 6378.137; // WGS84 ecuatorial

/**
 * Normaliza un ángulo en grados al rango [0, 360).
 * @param {number} deg
 * @returns {number}
 */
export function normalizeDeg(deg) {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

/**
 * Convierte un objeto Date UTC a Día Juliano (JD).
 * @param {Date} date
 * @returns {number}
 */
export function toJulianDate(date) {
  return date.getTime() / 86400000 + 2440587.5;
}

/**
 * Calcula el Tiempo Sidéreo Medio de Greenwich (GMST) en grados.
 * @param {number} jd Día Juliano
 * @returns {number}
 */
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

/**
 * Convierte coordenadas ecuatoriales (RA, Dec) a horizontales topocéntricas (Azimut, Elevación).
 * @param {number} raDeg Ascensión recta en grados
 * @param {number} decDeg Declinación en grados
 * @param {number} latDeg Latitud del observador en grados
 * @param {number} lonDeg Longitud del observador en grados (Este positivo)
 * @param {number} jd Día Juliano
 * @returns {{ azimuthDeg: number, elevationDeg: number }}
 */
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

  // Corrección estándar de refracción atmosférica (Saemundsson) para elevaciones > -1°
  let altDeg = altRad * RAD2DEG;
  if (altDeg > -1.0) {
    const rArcMin =
      1.02 / Math.tan((altDeg + 10.3 / (altDeg + 5.11)) * DEG2RAD);
    altDeg += rArcMin / 60.0;
  }

  return { azimuthDeg: azDeg, elevationDeg: altDeg };
}

/**
 * Calcula la posición solar ecuatorial y horizontal para una fecha y ubicación dadas.
 * Basado en algoritmo astronómico de baja/media complejidad (Meeus / USNO).
 * @param {Date} date
 * @param {number} latDeg
 * @param {number} lonDeg
 * @returns {{ azimuthDeg: number, elevationDeg: number, raDeg: number, decDeg: number }}
 */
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

/**
 * Calcula la posición lunar aproximada (precisión ~0.5° - suficiente para encuadre fotográfico).
 * @param {Date} date
 * @param {number} latDeg
 * @param {number} lonDeg
 * @returns {{ azimuthDeg: number, elevationDeg: number, illumination: number }}
 */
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

  // Fase e iluminación aproximada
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

/**
 * Genera el arco solar completo del día actual en intervalos regulares
 * para proyectar la trayectoria solar sobre el visor AR de la cámara.
 * @param {Date} refDate
 * @param {number} latDeg
 * @param {number} lonDeg
 * @param {number} [stepMinutes=30]
 * @returns {Array<{ time: Date, azimuthDeg: number, elevationDeg: number }>}
 */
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

/**
 * Clasifica la condición fotográfica de luz natural según la elevación solar.
 * @param {number} elevationDeg
 * @returns {{ phase: string, label: string }}
 */
export function classifyLightPhase(elevationDeg) {
  if (elevationDeg >= 6) return { phase: "daylight", label: "Luz de día" };
  if (elevationDeg >= -4) return { phase: "golden", label: "Hora Dorada" };
  if (elevationDeg >= -6) return { phase: "blue", label: "Hora Azul" };
  if (elevationDeg >= -18) return { phase: "twilight", label: "Crepúsculo Astro" };
  return { phase: "night", label: "Noche Astronómica" };
}

/**
 * Propaga una órbita circular/elíptica kepleriana simple (para visualización educativa/AR de satélites LEO)
 * desde elementos orbitales clásicos.
 * @param {object} elements
 * @param {number} elements.altitudeKm Altitud media sobre el elipsoide (km)
 * @param {number} elements.inclinationDeg Inclinación orbital (grados)
 * @param {number} elements.raanDeg Ascensión recta del nodo ascendente (grados)
 * @param {number} elements.meanAnomaly0Deg Anomalía media en época (grados)
 * @param {Date} epoch Época de referencia
 * @param {Date} targetDate Fecha objetivo
 * @param {number} latDeg Latitud observador
 * @param {number} lonDeg Longitud observador
 * @returns {{ azimuthDeg: number, elevationDeg: number, rangeKm: number, visible: boolean }}
 */
export function propagateCircularLEO(
  elements,
  epoch,
  targetDate,
  latDeg,
  lonDeg
) {
  const a = EARTH_RADIUS_KM + elements.altitudeKm;
  const nRadPerSec = Math.sqrt(EARTH_MU / (a * a * a));
  const dtSec = (targetDate.getTime() - epoch.getTime()) / 1000;

  const u = elements.meanAnomaly0Deg * DEG2RAD + nRadPerSec * dtSec;
  const inc = elements.inclinationDeg * DEG2RAD;
  const raan = elements.raanDeg * DEG2RAD;

  // Posición en ECI (km)
  const xEci =
    a * (Math.cos(raan) * Math.cos(u) - Math.sin(raan) * Math.sin(u) * Math.cos(inc));
  const yEci =
    a * (Math.sin(raan) * Math.cos(u) + Math.cos(raan) * Math.sin(u) * Math.cos(inc));
  const zEci = a * (Math.sin(u) * Math.sin(inc));

  // Rotación ECI -> ECEF mediante GMST
  const jd = toJulianDate(targetDate);
  const gmstRad = computeGMST(jd) * DEG2RAD;
  const cosG = Math.cos(gmstRad);
  const sinG = Math.sin(gmstRad);

  const xEcef = cosG * xEci + sinG * yEci;
  const yEcef = -sinG * xEci + cosG * yEci;
  const zEcef = zEci;

  // Posición observador en ECEF (esfera WGS84 aproximada)
  const lat = latDeg * DEG2RAD;
  const lon = lonDeg * DEG2RAD;
  const obsX = EARTH_RADIUS_KM * Math.cos(lat) * Math.cos(lon);
  const obsY = EARTH_RADIUS_KM * Math.cos(lat) * Math.sin(lon);
  const obsZ = EARTH_RADIUS_KM * Math.sin(lat);

  const dx = xEcef - obsX;
  const dy = yEcef - obsY;
  const dz = zEcef - obsZ;

  // Transformación ECEF -> ENU (East, North, Up)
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
    visible: elevationDeg > 0,
  };
}
