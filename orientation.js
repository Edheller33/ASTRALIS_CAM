/**
 * @fileoverview Fusión sensorial geoespacial, proyección perspectiva 3D->2D para HUD AR
 * y telémetro trigonométrico optimizado para sensores de Android 16 (Chrome/Brave/Samsung Internet).
 *
 * @module geo/orientation
 */

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/**
 * Normaliza un ángulo en grados al rango [0, 360).
 * @param {number} deg
 * @returns {number}
 */
export function wrap360(deg) {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

/**
 * Interpolación angular circular suave (evita el salto 359° -> 0°).
 * @param {number} currentDeg
 * @param {number} targetDeg
 * @param {number} alpha Factor de suavizado [0..1]
 * @returns {number}
 */
export function smoothAngleDeg(currentDeg, targetDeg, alpha = 0.18) {
  const diff = ((targetDeg - currentDeg + 540) % 360) - 180;
  return wrap360(currentDeg + diff * alpha);
}

/**
 * Convierte ángulos de orientación del dispositivo (W3C DeviceOrientation: alpha, beta, gamma)
 * en azimut de puntería de la cámara trasera (True North), elevación (pitch) y alabeo (roll).
 *
 * Nota para Android 16 / Chrome / Samsung Internet:
 * Cuando `event.absolute === true` (o `deviceorientationabsolute`), `alpha` mide rotación
 * antihoraria desde el Norte. Cuando el teléfono está vertical apuntando al horizonte (portrait),
 * `beta ≈ 90°`.
 *
 * @param {{ alpha: number, beta: number, gamma: number, webkitCompassHeading?: number }} evt
 * @param {number} [magneticDeclinationDeg=0] Declinación magnética local
 * @returns {{ azimuthDeg: number, pitchDeg: number, rollDeg: number }}
 */
export function deviceOrientationToAim(evt, magneticDeclinationDeg = 0) {
  const alpha = Number.isFinite(evt.alpha) ? evt.alpha : 0;
  const beta = Number.isFinite(evt.beta) ? evt.beta : 90;
  const gamma = Number.isFinite(evt.gamma) ? evt.gamma : 0;

  // Matriz de rotación Z-X'-Y'' estándar W3C -> vector de cámara trasera (0, 0, -1) en marco dispositivo
  const z = alpha * DEG2RAD;
  const x = beta * DEG2RAD;
  const y = gamma * DEG2RAD;

  const cX = Math.cos(x);
  const cY = Math.cos(y);
  const cZ = Math.cos(z);
  const sX = Math.sin(x);
  const sY = Math.sin(y);
  const sZ = Math.sin(z);

  // Vector de dirección de la cámara trasera (-Z_device) transformado al marco ENU (East, North, Up)
  // R = Rz(alpha) * Rx(beta) * Ry(gamma)
  // Columna 3 (Z_device) negada = -R * [0, 0, 1]^T
  const vx = -(cZ * sY + sZ * sX * cY); // East
  const vy = -(sZ * sY - cZ * sX * cY); // North
  const vz = -(cX * cY); // Up

  let azimuthDeg;
  if (typeof evt.webkitCompassHeading === "number" && Number.isFinite(evt.webkitCompassHeading)) {
    azimuthDeg = wrap360(evt.webkitCompassHeading + magneticDeclinationDeg);
  } else {
    azimuthDeg = wrap360(Math.atan2(vx, vy) * RAD2DEG + magneticDeclinationDeg);
  }

  const horiz = Math.sqrt(vx * vx + vy * vy);
  const pitchDeg = Math.atan2(vz, horiz) * RAD2DEG;

  // Alabeo aproximado respecto al horizonte en modo portrait
  const rollDeg = Math.max(-90, Math.min(90, gamma));

  return { azimuthDeg, pitchDeg, rollDeg };
}

/**
 * Proyecta una coordenada celeste/topocéntrica (azimut, elevación) sobre coordenadas de pantalla
 * (x, y en píxeles) usando un modelo de cámara pinhole y rotación de roll.
 *
 * @param {number} targetAzDeg
 * @param {number} targetElDeg
 * @param {number} camAzDeg
 * @param {number} camElDeg
 * @param {number} camRollDeg
 * @param {number} widthPx
 * @param {number} heightPx
 * @param {number} [vFovDeg=64] FOV vertical típico lente principal Galaxy A34 5G (~64°)
 * @returns {{ x: number, y: number, visible: boolean, angularDistDeg: number }}
 */
export function projectSkyToScreen(
  targetAzDeg,
  targetElDeg,
  camAzDeg,
  camElDeg,
  camRollDeg,
  widthPx,
  heightPx,
  vFovDeg = 64
) {
  let dAz = ((targetAzDeg - camAzDeg + 540) % 360) - 180;
  const dEl = targetElDeg - camElDeg;
  const angularDistDeg = Math.hypot(dAz * Math.cos(camElDeg * DEG2RAD), dEl);

  // Descartar objetos detrás de la cámara (> 85°)
  if (Math.abs(dAz) > 85 || Math.abs(dEl) > 85) {
    return { x: -9999, y: -9999, visible: false, angularDistDeg };
  }

  const focalPx = (heightPx * 0.5) / Math.tan((vFovDeg * 0.5) * DEG2RAD);
  const rawX = Math.tan(dAz * DEG2RAD) * focalPx * Math.cos(camElDeg * DEG2RAD);
  const rawY = -Math.tan(dEl * DEG2RAD) * focalPx;

  // Aplicar rotación de roll del dispositivo
  const r = -camRollDeg * DEG2RAD;
  const rotX = rawX * Math.cos(r) - rawY * Math.sin(r);
  const rotY = rawX * Math.sin(r) + rawY * Math.cos(r);

  const x = widthPx * 0.5 + rotX;
  const y = heightPx * 0.5 + rotY;
  const visible = x >= -40 && x <= widthPx + 40 && y >= -40 && y <= heightPx + 40;

  return { x, y, visible, angularDistDeg };
}

/**
 * Estima la distancia horizontal al suelo y altura de un objetivo usando
 * trigonometría de inclinación y la altura conocida de la cámara sobre el suelo.
 * @param {number} cameraHeightMeters Altura del lente sobre el suelo (ej. 1.55 m)
 * @param {number} pitchDeg Ángulo de inclinación hacia el punto base del objeto (< 0 = mirando abajo)
 * @returns {{ distanceMeters: number | null }}
 */
export function estimateGroundDistance(cameraHeightMeters, pitchDeg) {
  if (pitchDeg >= -0.5 || pitchDeg <= -89.5 || cameraHeightMeters <= 0) {
    return { distanceMeters: null };
  }
  const depressionRad = Math.abs(pitchDeg) * DEG2RAD;
  const distanceMeters = cameraHeightMeters / Math.tan(depressionRad);
  return { distanceMeters: Math.round(distanceMeters * 10) / 10 };
}

/**
 * Devuelve el punto cardinal de 16 rumbos para un azimut dado.
 * @param {number} azDeg
 * @returns {string}
 */
export function azimuthToCardinal(azDeg) {
  const dirs = [
    "N", "NNE", "NE", "ENE",
    "E", "ESE", "SE", "SSE",
    "S", "SSW", "SW", "WSW",
    "W", "WNW", "NW", "NNW",
  ];
  const idx = Math.round(wrap360(azDeg) / 22.5) % 16;
  return dirs[idx];
}
