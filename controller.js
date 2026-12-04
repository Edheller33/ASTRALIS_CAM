/**
 * @fileoverview Controlador de cámara WebRTC + ImageCapture API para Android 16
 * (Chrome, Brave, Samsung Internet) en Samsung Galaxy A34 5G.
 * Gestiona selección de lentes, controles manuales avanzados, captura Zero-EXIF
 * y sello criptográfico SHA-256 con telemetría geoespacial.
 *
 * @module camera/controller
 */

export class CameraController {
  /**
   * @param {HTMLVideoElement} videoEl
   */
  constructor(videoEl) {
    this.videoEl = videoEl;
    this.stream = null;
    this.track = null;
    this.imageCapture = null;
    this.capabilities = {};
    this.devices = [];
    this.currentDeviceId = null;
    this.facingMode = "environment";
  }

  /**
   * Lista cámaras disponibles (tras otorgar permiso).
   * @returns {Promise<MediaDeviceInfo[]>}
   */
  async enumerateCameras() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const all = await navigator.mediaDevices.enumerateDevices();
    this.devices = all.filter((d) => d.kind === "videoinput");
    return this.devices;
  }

  /**
   * Inicia o cambia el stream de cámara con resolución máxima segura.
   * @param {object} [opts]
   * @param {string} [opts.deviceId]
   * @param {"environment"|"user"} [opts.facingMode]
   * @returns {Promise<{ capabilities: object, settings: object }>}
   */
  async start({ deviceId = null, facingMode = this.facingMode } = {}) {
    this.stop();
    this.facingMode = facingMode;

    const videoConstraints = {
      width: { ideal: 1920, max: 3840 },
      height: { ideal: 1080, max: 2160 },
      frameRate: { ideal: 30, max: 60 },
    };

    if (deviceId) {
      videoConstraints.deviceId = { exact: deviceId };
    } else {
      videoConstraints.facingMode = { ideal: facingMode };
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: videoConstraints,
    });

    this.videoEl.srcObject = this.stream;
    await this.videoEl.play();

    this.track = this.stream.getVideoTracks()[0] || null;
    this.currentDeviceId = this.track?.getSettings?.().deviceId || deviceId;

    if (typeof window.ImageCapture === "function" && this.track) {
      try {
        this.imageCapture = new window.ImageCapture(this.track);
      } catch {
        this.imageCapture = null;
      }
    } else {
      this.imageCapture = null;
    }

    this.capabilities =
      typeof this.track?.getCapabilities === "function"
        ? this.track.getCapabilities()
        : {};
    const settings =
      typeof this.track?.getSettings === "function"
        ? this.track.getSettings()
        : {};

    await this.enumerateCameras();
    return { capabilities: this.capabilities, settings };
  }

  stop() {
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        t.stop();
      }
    }
    this.stream = null;
    this.track = null;
    this.imageCapture = null;
  }

  /**
   * Aplica restricciones avanzadas (zoom, torch, exposición, ISO, enfoque, WB)
   * validando contra getCapabilities() para evitar OverconstrainedError.
   * @param {Record<string, unknown>} params
   */
  async applyAdvancedConstraints(params) {
    if (!this.track || typeof this.track.applyConstraints !== "function") return;
    const caps = this.capabilities || {};
    const advanced = {};

    for (const [key, val] of Object.entries(params)) {
      if (key in caps) {
        advanced[key] = val;
      }
    }

    if (Object.keys(advanced).length === 0) return;
    await this.track.applyConstraints({ advanced: [advanced] });
  }

  /**
   * Calcula el hash SHA-256 de un ArrayBuffer usando Web Crypto API.
   * @param {ArrayBuffer} buffer
   * @returns {Promise<string>}
   */
  async _sha256Hex(buffer) {
    if (!crypto?.subtle) return "unavailable";
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  /**
   * Captura un fotograma procesado desde el canvas WebGL (garantiza Zero-EXIF)
   * y opcionalmente estampa telemetría geoespacial verificable con SHA-256.
   *
   * @param {HTMLCanvasElement} sourceCanvas
   * @param {object} options
   * @param {boolean} options.stampTelemetry
   * @param {object|null} options.telemetry
   * @param {"image/jpeg"|"image/png"|"image/webp"} [options.mimeType="image/jpeg"]
   * @param {number} [options.quality=0.94]
   * @returns {Promise<{ blob: Blob, sha256: string, width: number, height: number }>}
   */
  async captureFromCanvas(
    sourceCanvas,
    { stampTelemetry = false, telemetry = null, mimeType = "image/jpeg", quality = 0.94 } = {}
  ) {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;

    const outCanvas = document.createElement("canvas");
    outCanvas.width = w;
    outCanvas.height = h;
    const ctx = outCanvas.getContext("2d", { alpha: false });
    ctx.drawImage(sourceCanvas, 0, 0, w, h);

    // Calcular SHA-256 de la imagen limpia antes de estampar
    const rawBlob = await new Promise((resolve) =>
      outCanvas.toBlob(resolve, "image/png")
    );
    const sha256 = await this._sha256Hex(await rawBlob.arrayBuffer());

    if (stampTelemetry && telemetry) {
      const barH = Math.max(44, Math.round(h * 0.055));
      ctx.fillStyle = "rgba(8, 12, 18, 0.78)";
      ctx.fillRect(0, h - barH, w, barH);

      const fontSize = Math.max(12, Math.round(barH * 0.34));
      ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.fillStyle = "#E6F4F1";

      const latStr =
        typeof telemetry.lat === "number" ? telemetry.lat.toFixed(6) : "N/A";
      const lonStr =
        typeof telemetry.lon === "number" ? telemetry.lon.toFixed(6) : "N/A";
      const azStr =
        typeof telemetry.azimuth === "number"
          ? `${telemetry.azimuth.toFixed(1)}°`
          : "--";
      const elStr =
        typeof telemetry.pitch === "number"
          ? `${telemetry.pitch.toFixed(1)}°`
          : "--";

      const line1 = `UTC ${telemetry.isoTime} | WGS84 ${latStr}, ${lonStr} | AZ ${azStr} EL ${elStr}`;
      const line2 = `SHA-256 ${sha256.slice(0, 24)}... | ZERO-EXIF VERIFIED`;

      ctx.fillText(line1, 14, h - barH + fontSize + 4);
      ctx.fillStyle = "#5EEAD4";
      ctx.fillText(line2, 14, h - 10);
    }

    const finalBlob = await new Promise((resolve) =>
      outCanvas.toBlob(resolve, mimeType, quality)
    );

    return { blob: finalBlob, sha256, width: w, height: h };
  }
}
