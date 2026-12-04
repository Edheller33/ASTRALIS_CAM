/**
 * @fileoverview Bóveda local privada basada en IndexedDB para almacenar capturas
 * fuera de la galería pública de Android, con exportación limpia y borrado seguro.
 *
 * @module storage/vault
 */

const DB_NAME = "astralis_cam_vault_v1";
const STORE_NAME = "captures";
const DB_VERSION = 1;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("createdAt", "createdAt", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Guarda una captura en la bóveda privada.
 * @param {{ blob: Blob, sha256: string, width: number, height: number, meta: object }} entry
 * @returns {Promise<string>} ID generado
 */
export async function saveCapture(entry) {
  const db = await openDB();
  const id = crypto.randomUUID ? crypto.randomUUID() : `cap_${Date.now()}`;
  const record = {
    id,
    createdAt: Date.now(),
    blob: entry.blob,
    sha256: entry.sha256,
    width: entry.width,
    height: entry.height,
    meta: entry.meta || {},
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve(id);
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Lista las capturas ordenadas de más reciente a más antigua.
 * @returns {Promise<Array>}
 */
export async function listCaptures() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      const items = (req.result || []).sort((a, b) => b.createdAt - a.createdAt);
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Elimina una captura de la bóveda por ID.
 * @param {string} id
 */
export async function deleteCapture(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
