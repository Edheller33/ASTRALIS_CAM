/**
 * @fileoverview Orquestador principal de ASTRALIS CAM PWA.
 * Integra cámara WebRTC, shaders WebGL 2.0, HUD geoespacial/orbital AR
 * con catálogo híbrido de satélites LEO (Offline TLE + CelesTrak),
 * histograma en vivo y bóveda privada IndexedDB.
 *
 * @module app
 */

import {
  BUILTIN_TLES,
  parseTLE,
  parseTLECatalog,
  propagateTLE,
  predictNextPass,
  getSunPosition,
  getMoonPosition,
  computeDailySunArc,
  classifyLightPhase,
} from "./ephemeris.js";
import {
  deviceOrientationToAim,
  smoothAngleDeg,
  projectSkyToScreen,
  estimateGroundDistance,
  azimuthToCardinal,
} from "./orientation.js";
import { WebGLCameraPipeline } from "./pipeline.js";
import { CameraController } from "./controller.js";
import { saveCapture, listCaptures, deleteCapture } from "./vault.js";

const SAT_STORAGE_KEY = "astralis_sat_catalog_v1";
const SAT_ACTIVE_KEY = "astralis_sat_active_v1";
const CAM_HEIGHT_KEY = "astralis_cam_height_v1";

const CELESTRAK_URLS = {
  stations: "https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=tle",
  visual: "https://celestrak.org/NORAD/elements/gp.php?GROUP=visual&FORMAT=tle",
  weather: "https://celestrak.org/NORAD/elements/gp.php?GROUP=weather&FORMAT=tle",
  starlink: "https://celestrak.org/NORAD/elements/gp.php?GROUP=starlink&FORMAT=tle",
};

const $ = (sel) => document.querySelector(sel);

const state = {
  running: false,
  arEnabled: true,
  horizonEnabled: true,
  histogramEnabled: false,
  stampTelemetry: false,
  vaultMode: true,
  lat: null,
  lon: null,
  alt: null,
  camHeightM: 1.55,
  azDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
  hasOrientation: false,
  sunArc: [],
  lastArcDateKey: "",
  satCatalog: [],
  activeSatIndex: 0,
};

let pipeline = null;
let cameraCtrl = null;
let rafId = 0;

function setStatus(msg, isError = false) {
  const el = $("#statusBanner");
  if (!el) return;
  el.textContent = msg;
  el.dataset.error = isError ? "true" : "false";
  el.hidden = !msg;
}

function loadSatCatalog() {
  const builtin = BUILTIN_TLES.map((item) =>
    parseTLE(`[DEMO] ${item.name}`, item.line1, item.line2, { skipChecksum: true, demo: true })
  );
  let custom = [];
  try {
    const raw = localStorage.getItem(SAT_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        try {
          custom.push(Object.assign(parseTLE(item.name, item.line1, item.line2), { src: item.src || "custom" }));
        } catch {
          // Se descarta solo la entrada corrupta, no todo el catálogo
        }
      }
    }
  } catch {
    custom = [];
  }
  state.satCatalog = custom.length > 0 ? custom : builtin;

  const savedIdx = Number(localStorage.getItem(SAT_ACTIVE_KEY) || "0");
  state.activeSatIndex =
    Number.isInteger(savedIdx) && savedIdx >= 0 && savedIdx < state.satCatalog.length ? savedIdx : 0;

  const savedH = Number(localStorage.getItem(CAM_HEIGHT_KEY) || "1.55");
  if (Number.isFinite(savedH) && savedH >= 0.3 && savedH <= 50) {
    state.camHeightM = savedH;
  }
}

function saveSatCatalogToStorage() {
  try {
    const serialized = state.satCatalog
      .filter((s) => !s.demo)
      .map((s) => ({ name: s.name, line1: s.line1, line2: s.line2, src: s.src || "custom" }));
    localStorage.setItem(SAT_STORAGE_KEY, JSON.stringify(serialized));
    localStorage.setItem(SAT_ACTIVE_KEY, String(state.activeSatIndex));
  } catch {
    // Ignorar error de cuota
  }
}

function satStatusLine(sat) {
  if (sat.demo) {
    return "⚠ DATOS DE EJEMPLO (no reales): sincroniza con CelesTrak o pega un TLE vigente.";
  }
  const days = (Date.now() - sat.epochDate.getTime()) / 86400000;
  if (days > 7) return `⚠ TLE de hace ${days.toFixed(1)} días: la posición puede desviarse. Actualiza.`;
  return `TLE de hace ${days.toFixed(1)} días`;
}

function getActiveSatellite() {
  return state.satCatalog[state.activeSatIndex] || state.satCatalog[0] || null;
}

function populateSatSelect() {
  const sel = $("#satSelect");
  if (!sel) return;
  sel.replaceChildren();
  state.satCatalog.forEach((sat, idx) => {
    const opt = document.createElement("option");
    opt.value = String(idx);
    opt.textContent = `${sat.name} (#${sat.noradId})`;
    if (idx === state.activeSatIndex) opt.selected = true;
    sel.appendChild(opt);
  });
}

function updateSatInfoBox() {
  const box = $("#satInfoBox");
  if (!box) return;
  const sat = getActiveSatellite();
  if (!sat) {
    box.textContent = "Sin satélite seleccionado.";
    return;
  }

  if (state.lat === null || state.lon === null) {
    box.textContent = `${sat.name} (NORAD ${sat.noradId})\nInclinación: ${sat.inclinationDeg.toFixed(2)}° · Época TLE: ${sat.epochDate.toISOString().slice(0, 16)}Z\nEsperando señal GPS para calcular paso sobre tu zona...\n${satStatusLine(sat)}`;
    return;
  }

  const now = new Date();
  const pos = propagateTLE(sat, now, state.lat, state.lon);
  const nextPass = predictNextPass(sat, now, state.lat, state.lon, 10);
  const passText = nextPass
    ? `Próximo paso >10°: ${nextPass.start.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} (máx ${nextPass.maxElevDeg.toFixed(0)}° hacia ${azimuthToCardinal(nextPass.peakAzDeg)})`
    : "Sin pasos >10° en las próximas 24 h";

  box.textContent =
    `${sat.name} (NORAD ${sat.noradId})\n` +
    `Posición actual: AZ ${pos.azimuthDeg.toFixed(1)}° ${azimuthToCardinal(pos.azimuthDeg)} · EL ${pos.elevationDeg.toFixed(1)}°\n` +
    `Distancia: ${pos.rangeKm.toFixed(0)} km · Altitud: ${pos.altitudeKm.toFixed(0)} km\n` +
    passText +
    `\n${satStatusLine(sat)}`;
}

const SAT_SYNC_COOLDOWN_MS = 2 * 60 * 60 * 1000; // evita saturar CelesTrak

async function syncCelesTrakGroup(groupKey) {
  const url = CELESTRAK_URLS[groupKey];
  if (!url) return;
  const box = $("#satInfoBox");
  const say = (m) => {
    if (box) box.textContent = m;
  };
  const key = `astralis_sat_sync_${groupKey}`;
  const last = Number(localStorage.getItem(key) || "0");
  const hasReal = state.satCatalog.some((s) => !s.demo && s.src === groupKey);
  if (hasReal && Date.now() - last < SAT_SYNC_COOLDOWN_MS) {
    const mins = Math.round((Date.now() - last) / 60000);
    say(`Grupo "${groupKey}" sincronizado hace ${mins} min. Se reutilizan los datos guardados (pausa de 2 h para no saturar CelesTrak).`);
    return;
  }
  say("Descargando efemérides desde CelesTrak...");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12000);
  try {
    const res = await fetch(url, { cache: "no-store", signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parsed = parseTLECatalog(await res.text(), 35).map((t) => Object.assign(t, { src: groupKey }));
    if (parsed.length === 0) throw new Error("sin TLE válidos (formato o checksum)");
    const prevId = getActiveSatellite()?.noradId;
    const keepCustom = state.satCatalog.filter((s) => !s.demo && s.src === "custom");
    const seen = new Set(keepCustom.map((s) => s.noradId));
    const merged = [...keepCustom, ...parsed.filter((t) => !seen.has(t.noradId))].slice(0, 60);
    state.satCatalog = merged;
    const idx = merged.findIndex((s) => s.noradId === prevId);
    state.activeSatIndex = idx >= 0 ? idx : keepCustom.length;
    try {
      localStorage.setItem(key, String(Date.now()));
    } catch {}
    saveSatCatalogToStorage();
    populateSatSelect();
    updateSatInfoBox();
  } catch (err) {
    const why = err.name === "AbortError" ? "tiempo de espera agotado" : err.message;
    say(`No se pudo sincronizar con CelesTrak (${why}). Se mantiene el catálogo actual.`);
  } finally {
    clearTimeout(timer);
  }
}

function renderPassList() {
  const ol = $("#passList");
  const box = $("#satInfoBox");
  if (!ol) return;
  ol.textContent = "";
  if (state.lat === null || state.lon === null) {
    if (box) box.textContent = "Esperando señal GPS para calcular los pasos sobre tu zona...";
    return;
  }
  const now = new Date();
  const rows = [];
  state.satCatalog.forEach((sat, idx) => {
    if (sat.demo) return;
    const p = predictNextPass(sat, now, state.lat, state.lon, 10);
    if (p) rows.push({ sat, idx, p });
  });
  rows.sort((a, b) => a.p.start - b.p.start);
  if (rows.length === 0) {
    if (box) box.textContent = "Sin pasos >10° en 24 h, o el catálogo solo tiene datos [DEMO]. Sincroniza con CelesTrak.";
    return;
  }
  if (box) box.textContent = `${rows.length} satélites con paso visible en las próximas 24 h. Toca uno para proyectarlo.`;
  rows.slice(0, 10).forEach(({ sat, idx, p }) => {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "secondary-btn";
    const hh = p.start.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    btn.textContent = `${hh} · ${sat.name} · máx ${p.maxElevDeg.toFixed(0)}° ${azimuthToCardinal(p.peakAzDeg)}`;
    btn.addEventListener("click", () => {
      state.activeSatIndex = idx;
      saveSatCatalogToStorage();
      populateSatSelect();
      updateSatInfoBox();
    });
    li.append(btn);
    ol.append(li);
  });
}

function initGeolocation() {
  if (!("geolocation" in navigator)) return;
  navigator.geolocation.watchPosition(
    (pos) => {
      state.lat = pos.coords.latitude;
      state.lon = pos.coords.longitude;
      state.alt = pos.coords.altitude;

      const dayKey = new Date().toISOString().slice(0, 10);
      if (state.lastArcDateKey !== dayKey) {
        state.sunArc = computeDailySunArc(new Date(), state.lat, state.lon, 30);
        state.lastArcDateKey = dayKey;
      }
    },
    () => {},
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 10000 }
  );
}

function initSensors() {
  const handler = (evt) => {
    if (evt.alpha === null && evt.beta === null) return;
    const aim = deviceOrientationToAim(evt, 0);
    if (!state.hasOrientation) {
      state.azDeg = aim.azimuthDeg;
      state.pitchDeg = aim.pitchDeg;
      state.rollDeg = aim.rollDeg;
      state.hasOrientation = true;
    } else {
      state.azDeg = smoothAngleDeg(state.azDeg, aim.azimuthDeg, 0.22);
      state.pitchDeg = state.pitchDeg + (aim.pitchDeg - state.pitchDeg) * 0.22;
      state.rollDeg = state.rollDeg + (aim.rollDeg - state.rollDeg) * 0.22;
    }
  };

  if ("ondeviceorientationabsolute" in window) {
    window.addEventListener("deviceorientationabsolute", handler, true);
  } else {
    window.addEventListener("deviceorientation", handler, true);
  }
}

function drawHUD(hudCanvas) {
  const rect = hudCanvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));

  if (hudCanvas.width !== w || hudCanvas.height !== h) {
    hudCanvas.width = w;
    hudCanvas.height = h;
  }

  const ctx = hudCanvas.getContext("2d");
  ctx.clearRect(0, 0, w, h);

  if (state.horizonEnabled && state.hasOrientation) {
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.rotate((-state.rollDeg * Math.PI) / 180);

    const isLevel = Math.abs(state.rollDeg) < 1.2 && Math.abs(state.pitchDeg) < 2.0;
    ctx.strokeStyle = isLevel ? "#34D399" : "rgba(255,255,255,0.65)";
    ctx.lineWidth = 2 * dpr;

    const gap = 26 * dpr;
    const len = 54 * dpr;
    ctx.beginPath();
    ctx.moveTo(-gap - len, 0);
    ctx.lineTo(-gap, 0);
    ctx.moveTo(gap, 0);
    ctx.lineTo(gap + len, 0);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 0, 4 * dpr, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  if (state.arEnabled && state.hasOrientation && state.lat !== null && state.lon !== null) {
    const now = new Date();
    const sun = getSunPosition(now, state.lat, state.lon);
    const moon = getMoonPosition(now, state.lat, state.lon);

    if (state.sunArc.length > 1) {
      ctx.save();
      ctx.strokeStyle = "rgba(251, 191, 36, 0.55)";
      ctx.lineWidth = 2 * dpr;
      ctx.setLineDash([6 * dpr, 6 * dpr]);
      ctx.beginPath();
      let started = false;
      for (const pt of state.sunArc) {
        const p = projectSkyToScreen(
          pt.azimuthDeg,
          pt.elevationDeg,
          state.azDeg,
          state.pitchDeg,
          state.rollDeg,
          w,
          h
        );
        if (p.visible) {
          if (!started) {
            ctx.moveTo(p.x, p.y);
            started = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
        } else {
          started = false;
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    const sunPt = projectSkyToScreen(
      sun.azimuthDeg,
      sun.elevationDeg,
      state.azDeg,
      state.pitchDeg,
      state.rollDeg,
      w,
      h
    );
    if (sunPt.visible) {
      ctx.save();
      ctx.fillStyle = "#FBBF24";
      ctx.strokeStyle = "#FEF3C7";
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.arc(sunPt.x, sunPt.y, 11 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.font = `600 ${11 * dpr}px system-ui, sans-serif`;
      ctx.fillText(`SOL ${sun.elevationDeg.toFixed(1)}°`, sunPt.x + 15 * dpr, sunPt.y + 4 * dpr);
      ctx.restore();
    }

    const moonPt = projectSkyToScreen(
      moon.azimuthDeg,
      moon.elevationDeg,
      state.azDeg,
      state.pitchDeg,
      state.rollDeg,
      w,
      h
    );
    if (moonPt.visible) {
      ctx.save();
      ctx.fillStyle = "#E2E8F0";
      ctx.beginPath();
      ctx.arc(moonPt.x, moonPt.y, 9 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = `600 ${11 * dpr}px system-ui, sans-serif`;
      ctx.fillText(
        `LUNA ${(moon.illumination * 100).toFixed(0)}%`,
        moonPt.x + 14 * dpr,
        moonPt.y + 4 * dpr
      );
      ctx.restore();
    }

    const sat = getActiveSatellite();
    if (sat) {
      // Trayectoria orbital futura (+10 min)
      ctx.save();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
      ctx.lineWidth = 1.5 * dpr;
      ctx.setLineDash([4 * dpr, 4 * dpr]);
      ctx.beginPath();
      let satStarted = false;
      for (let m = 0; m <= 10; m += 1) {
        const future = new Date(now.getTime() + m * 60000);
        const fPos = propagateTLE(sat, future, state.lat, state.lon);
        const fp = projectSkyToScreen(
          fPos.azimuthDeg,
          fPos.elevationDeg,
          state.azDeg,
          state.pitchDeg,
          state.rollDeg,
          w,
          h
        );
        if (fp.visible) {
          if (!satStarted) {
            ctx.moveTo(fp.x, fp.y);
            satStarted = true;
          } else {
            ctx.lineTo(fp.x, fp.y);
          }
        } else {
          satStarted = false;
        }
      }
      ctx.stroke();
      ctx.restore();

      const leo = propagateTLE(sat, now, state.lat, state.lon);
      const leoPt = projectSkyToScreen(
        leo.azimuthDeg,
        leo.elevationDeg,
        state.azDeg,
        state.pitchDeg,
        state.rollDeg,
        w,
        h
      );
      if (leoPt.visible) {
        ctx.save();
        ctx.strokeStyle = leo.visible ? "#38BDF8" : "rgba(56, 189, 248, 0.5)";
        ctx.lineWidth = 2 * dpr;
        ctx.strokeRect(leoPt.x - 8 * dpr, leoPt.y - 8 * dpr, 16 * dpr, 16 * dpr);
        ctx.fillStyle = leo.visible ? "#38BDF8" : "rgba(148, 163, 184, 0.85)";
        ctx.font = `600 ${10 * dpr}px ui-monospace, monospace`;
        ctx.fillText(
          `${sat.name} ${leo.rangeKm.toFixed(0)}km`,
          leoPt.x + 12 * dpr,
          leoPt.y + 3 * dpr
        );
        ctx.restore();
      }
    }
  }
}

function updateTelemetryBar() {
  const bar = $("#telemetryReadout");
  if (!bar) return;
  const az = state.hasOrientation ? `${state.azDeg.toFixed(0)}° ${azimuthToCardinal(state.azDeg)}` : "--";
  const pitch = state.hasOrientation ? `${state.pitchDeg.toFixed(1)}°` : "--";
  const dist = state.hasOrientation
    ? estimateGroundDistance(state.camHeightM, state.pitchDeg).distanceMeters
    : null;
  const distTxt = dist !== null ? `${dist}m` : "--";

  let lightTxt = "Sin GPS";
  if (state.lat !== null && state.lon !== null) {
    const sun = getSunPosition(new Date(), state.lat, state.lon);
    lightTxt = classifyLightPhase(sun.elevationDeg).label;
  }

  bar.textContent = `AZ ${az} · EL ${pitch} · DIST ${distTxt} · ${lightTxt}`;
}

function drawHistogram(glCanvas, histCanvas) {
  if (!state.histogramEnabled || !histCanvas) return;
  const ctx = histCanvas.getContext("2d");
  const w = histCanvas.width;
  const h = histCanvas.height;

  if (!drawHistogram._tmp) {
    drawHistogram._tmp = document.createElement("canvas");
    drawHistogram._tmp.width = 64;
    drawHistogram._tmp.height = 36;
  }
  const tmp = drawHistogram._tmp;
  const tctx = tmp.getContext("2d", { willReadFrequently: true });
  tctx.drawImage(glCanvas, 0, 0, 64, 36);
  const data = tctx.getImageData(0, 0, 64, 36).data;

  const bins = new Uint16Array(64);
  for (let i = 0; i < data.length; i += 4) {
    const luma = Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
    bins[luma >> 2]++;
  }

  let maxBin = 1;
  for (let i = 0; i < 64; i++) {
    if (bins[i] > maxBin) maxBin = bins[i];
  }

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "rgba(10, 15, 25, 0.72)";
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = "#5EEAD4";
  const barW = w / 64;
  for (let i = 0; i < 64; i++) {
    const bh = (bins[i] / maxBin) * (h - 4);
    ctx.fillRect(i * barW, h - bh, Math.max(1, barW - 0.5), bh);
  }
}

function renderLoop(ts) {
  if (!state.running) return;
  const video = $("#cameraVideo");
  const glCanvas = $("#glCanvas");
  const hudCanvas = $("#hudCanvas");
  const histCanvas = $("#histCanvas");

  pipeline.render(video, ts * 0.001);
  drawHUD(hudCanvas);

  if (Math.floor(ts / 120) !== renderLoop._lastTick) {
    renderLoop._lastTick = Math.floor(ts / 120);
    updateTelemetryBar();
    drawHistogram(glCanvas, histCanvas);
  }

  rafId = requestAnimationFrame(renderLoop);
}

function populateLensSelector(devices) {
  const select = $("#lensSelect");
  if (!select) return;
  select.replaceChildren();

  devices.forEach((dev, idx) => {
    const opt = document.createElement("option");
    opt.value = dev.deviceId;
    opt.textContent = dev.label || `Cámara ${idx + 1}`;
    if (dev.deviceId === cameraCtrl.currentDeviceId) {
      opt.selected = true;
    }
    select.appendChild(opt);
  });
}

function setupManualCapabilities(caps) {
  const zoomInput = $("#zoomRange");
  if (zoomInput && caps.zoom) {
    zoomInput.min = String(caps.zoom.min ?? 1);
    zoomInput.max = String(caps.zoom.max ?? 4);
    zoomInput.step = String(caps.zoom.step ?? 0.1);
    zoomInput.disabled = false;
  } else if (zoomInput) {
    zoomInput.disabled = true;
  }

  const evInput = $("#evRange");
  if (evInput && caps.exposureCompensation) {
    evInput.min = String(caps.exposureCompensation.min ?? -2);
    evInput.max = String(caps.exposureCompensation.max ?? 2);
    evInput.step = String(caps.exposureCompensation.step ?? 0.25);
    evInput.value = "0";
    evInput.disabled = false;
  } else if (evInput) {
    evInput.disabled = true;
  }
}

async function refreshVaultModal() {
  const grid = $("#vaultGrid");
  if (!grid) return;
  grid.replaceChildren();
  const items = await listCaptures();
  if (items.length === 0) {
    const empty = document.createElement("p");
    empty.className = "vault-empty";
    empty.textContent = "La bóveda privada está vacía.";
    grid.appendChild(empty);
    return;
  }

  for (const item of items) {
    const card = document.createElement("div");
    card.className = "vault-card";

    const img = document.createElement("img");
    const url = URL.createObjectURL(item.blob);
    img.src = url;
    img.alt = "Captura privada";
    img.loading = "lazy";

    const meta = document.createElement("div");
    meta.className = "vault-meta";
    meta.textContent = `${new Date(item.createdAt).toLocaleString()} · ${item.sha256.slice(0, 10)}`;

    const actions = document.createElement("div");
    actions.className = "vault-actions";

    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.textContent = "Exportar";
    dlBtn.addEventListener("click", () => {
      const a = document.createElement("a");
      a.href = url;
      a.download = `astralis_${item.createdAt}.jpg`;
      a.click();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.textContent = "Borrar";
    delBtn.addEventListener("click", async () => {
      await deleteCapture(item.id);
      URL.revokeObjectURL(url);
      await refreshVaultModal();
    });

    actions.append(dlBtn, delBtn);
    card.append(img, meta, actions);
    grid.appendChild(card);
  }
}

async function startCamera(deviceId = null) {
  try {
    setStatus("Iniciando sensores ópticos...");
    const { capabilities } = await cameraCtrl.start({ deviceId });
    populateLensSelector(cameraCtrl.devices);
    setupManualCapabilities(capabilities);
    setStatus("");
    state.running = true;
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(renderLoop);
  } catch (err) {
    setStatus(`No se pudo acceder a la cámara: ${err.message}`, true);
  }
}

function bindUI() {
  $("#lensSelect")?.addEventListener("change", (e) => {
    startCamera(e.target.value);
  });

  $("#colorModeSelect")?.addEventListener("change", (e) => {
    pipeline.state.colorMode = Number(e.target.value);
  });

  $("#longExpSelect")?.addEventListener("change", (e) => {
    pipeline.state.longExpMode = Number(e.target.value);
    pipeline.resetLongExposure();
  });

  $("#btnPeaking")?.addEventListener("click", (e) => {
    pipeline.state.focusPeaking = !pipeline.state.focusPeaking;
    e.currentTarget.setAttribute("aria-pressed", String(pipeline.state.focusPeaking));
  });

  $("#btnZebra")?.addEventListener("click", (e) => {
    pipeline.state.zebras = !pipeline.state.zebras;
    e.currentTarget.setAttribute("aria-pressed", String(pipeline.state.zebras));
  });

  $("#btnAR")?.addEventListener("click", (e) => {
    state.arEnabled = !state.arEnabled;
    e.currentTarget.setAttribute("aria-pressed", String(state.arEnabled));
  });

  $("#btnHist")?.addEventListener("click", (e) => {
    state.histogramEnabled = !state.histogramEnabled;
    $("#histCanvas").hidden = !state.histogramEnabled;
    e.currentTarget.setAttribute("aria-pressed", String(state.histogramEnabled));
  });

  $("#btnStamp")?.addEventListener("click", (e) => {
    state.stampTelemetry = !state.stampTelemetry;
    e.currentTarget.setAttribute("aria-pressed", String(state.stampTelemetry));
  });

  $("#btnSat")?.addEventListener("click", () => {
    populateSatSelect();
    const hInput = $("#camHeightInput");
    if (hInput) hInput.value = String(state.camHeightM);
    updateSatInfoBox();
    $("#satModal")?.showModal();
  });

  $("#btnCloseSat")?.addEventListener("click", () => {
    $("#satModal")?.close();
  });

  $("#satSelect")?.addEventListener("change", (e) => {
    state.activeSatIndex = Number(e.target.value) || 0;
    saveSatCatalogToStorage();
    updateSatInfoBox();
  });

  $("#btnSyncStations")?.addEventListener("click", () => syncCelesTrakGroup("stations"));
  $("#btnSyncVisual")?.addEventListener("click", () => syncCelesTrakGroup("visual"));
  $("#btnSyncWeather")?.addEventListener("click", () => syncCelesTrakGroup("weather"));
  $("#btnSyncStarlink")?.addEventListener("click", () => syncCelesTrakGroup("starlink"));

  $("#btnAddTle")?.addEventListener("click", () => {
    const raw = $("#tleInput")?.value || "";
    const parsed = parseTLECatalog(raw, 10).map((t) => Object.assign(t, { src: "custom" }));
    const box = $("#satInfoBox");
    if (parsed.length === 0) {
      if (box) box.textContent = "TLE inválido (formato o checksum). Pega 3 líneas: Nombre, línea '1 ...' y línea '2 ...' sin recortar.";
      return;
    }
    const ids = new Set(parsed.map((t) => t.noradId));
    const rest = state.satCatalog.filter((s) => !s.demo && !ids.has(s.noradId));
    state.satCatalog = [...parsed, ...rest].slice(0, 60);
    state.activeSatIndex = 0;
    saveSatCatalogToStorage();
    populateSatSelect();
    updateSatInfoBox();
    $("#tleInput").value = "";
  });

  $("#btnPasses")?.addEventListener("click", renderPassList);

  $("#camHeightInput")?.addEventListener("change", (e) => {
    const val = Number(e.target.value);
    if (Number.isFinite(val) && val >= 0.3 && val <= 50) {
      state.camHeightM = val;
      try {
        localStorage.setItem(CAM_HEIGHT_KEY, String(val));
      } catch {}
    }
  });

  $("#zoomRange")?.addEventListener("input", (e) => {
    cameraCtrl.applyAdvancedConstraints({ zoom: Number(e.target.value) }).catch(() => {});
  });

  $("#evRange")?.addEventListener("input", (e) => {
    cameraCtrl
      .applyAdvancedConstraints({ exposureCompensation: Number(e.target.value) })
      .catch(() => {});
  });

  $("#ghostInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const bmp = await createImageBitmap(file);
    pipeline.setGhostImage(bmp);
    pipeline.state.ghostAlpha = 0.38;
    $("#ghostAlphaRange").value = "0.38";
  });

  $("#ghostAlphaRange")?.addEventListener("input", (e) => {
    pipeline.state.ghostAlpha = Number(e.target.value);
  });

  $("#btnShutter")?.addEventListener("click", async () => {
    const glCanvas = $("#glCanvas");
    const telemetry = {
      isoTime: new Date().toISOString(),
      lat: state.lat,
      lon: state.lon,
      azimuth: state.hasOrientation ? state.azDeg : null,
      pitch: state.hasOrientation ? state.pitchDeg : null,
    };

    const result = await cameraCtrl.captureFromCanvas(glCanvas, {
      stampTelemetry: state.stampTelemetry,
      telemetry,
      mimeType: "image/jpeg",
      quality: 0.95,
    });

    if (state.vaultMode) {
      await saveCapture({ ...result, meta: telemetry });
      setStatus(`Guardado en bóveda privada · SHA-256 ${result.sha256.slice(0, 12)}`);
      setTimeout(() => setStatus(""), 2500);
    } else {
      const url = URL.createObjectURL(result.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `astralis_${Date.now()}.jpg`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
  });

  $("#btnVault")?.addEventListener("click", async () => {
    const modal = $("#vaultModal");
    await refreshVaultModal();
    modal.showModal();
  });

  $("#btnCloseVault")?.addEventListener("click", () => {
    $("#vaultModal").close();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      state.running = false;
      cancelAnimationFrame(rafId);
      cameraCtrl.stop();
    } else {
      startCamera(cameraCtrl.currentDeviceId);
    }
  });
}

async function bootstrap() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  loadSatCatalog();

  const video = $("#cameraVideo");
  const glCanvas = $("#glCanvas");

  try {
    pipeline = new WebGLCameraPipeline(glCanvas);
  } catch (err) {
    setStatus(err.message, true);
    return;
  }

  cameraCtrl = new CameraController(video);
  initGeolocation();
  initSensors();
  bindUI();
  await startCamera();
}

window.addEventListener("DOMContentLoaded", bootstrap);
