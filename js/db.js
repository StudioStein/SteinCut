// Projetos em localStorage (JSON). Arquivos de mídia em IndexedDB (Blobs).
const DB_NAME = 'steincut';
const DB_VER = 2;

function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const db = r.result;
      let media;
      if (!db.objectStoreNames.contains('media')) media = db.createObjectStore('media', { keyPath: 'id' });
      else media = r.transaction.objectStore('media');
      // biblioteca exclusiva por projeto
      if (!media.indexNames.contains('projectId')) media.createIndex('projectId', 'projectId');
      if (!db.objectStoreNames.contains('folders')) db.createObjectStore('folders', { keyPath: 'projectId' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

let dbp = null;
const db = () => (dbp ||= openDB());

async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    const req = fn(s);
    t.oncomplete = () => res(req && req.result);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}

export const putMedia = (row) => tx('media', 'readwrite', (s) => s.put(row));
export const getMediaRow = (id) => tx('media', 'readonly', (s) => s.get(id));
/** Atualiza só o meta (waveform etc.) sem regravar o blob. */
export const patchMediaMeta = (id, patch) => tx('media', 'readwrite', (s) => {
  const req = s.get(id);
  req.onsuccess = () => {
    const row = req.result;
    if (!row) return;
    row.meta = { ...(row.meta || {}), ...patch };
    s.put(row);
  };
  return req;
});
export const delMedia = (id) => tx('media', 'readwrite', (s) => s.delete(id));
export const allMedia = () => tx('media', 'readonly', (s) => s.getAll());

/** Mídias que pertencem a um projeto (index projectId). */
export async function getMediaByProject(projectId) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('media', 'readonly');
    const req = t.objectStore('media').index('projectId').getAll(projectId);
    t.oncomplete = () => res(req.result || []);
    t.onerror = () => rej(t.error);
  });
}

/** Apaga a biblioteca inteira de um projeto. */
export async function deleteMediaOfProject(projectId) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('media', 'readwrite');
    const store = t.objectStore('media');
    const req = store.index('projectId').openKeyCursor(IDBKeyRange.only(projectId));
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return;
      store.delete(cur.primaryKey);
      cur.continue();
    };
    t.oncomplete = () => res(true);
    t.onerror = () => rej(t.error);
  });
}

/** Tamanho total (bytes) das mídias de um projeto, sem carregar os blobs na memória. */
export async function mediaSizeOfProject(projectId) {
  const d = await db();
  return new Promise((res, rej) => {
    let total = 0;
    const t = d.transaction('media', 'readonly');
    const req = t.objectStore('media').index('projectId').openCursor(IDBKeyRange.only(projectId));
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return;
      total += cur.value?.blob?.size || 0;
      cur.continue();
    };
    t.oncomplete = () => res(total);
    t.onerror = () => rej(t.error);
  });
}

/* ---------------- pastas locais vinculadas (File System Access) ---------------- */
export const putFolderLink = (row) => tx('folders', 'readwrite', (s) => s.put(row));
export const getFolderLink = (projectId) => tx('folders', 'readonly', (s) => s.get(projectId));
export const delFolderLink = (projectId) => tx('folders', 'readwrite', (s) => s.delete(projectId));

/* ---------------- Projetos (localStorage) ---------------- */
const K_INDEX = 'sc.index';
const K_ACTIVE = 'sc.active';
const K_SETTINGS = 'sc.settings';
const kProj = (id) => 'sc.p.' + id;

export function listProjects() {
  try { return JSON.parse(localStorage.getItem(K_INDEX) || '[]'); } catch { return []; }
}

function setIndex(rows) {
  localStorage.setItem(K_INDEX, JSON.stringify(rows.slice(0, 200)));
}

export function saveProjectRow(project) {
  const json = JSON.stringify(project);
  try {
    localStorage.setItem(kProj(project.id), json);
  } catch (e) {
    // quota — tenta liberar projetos antigos que não sejam o ativo
    const rows = listProjects().filter((r) => r.id !== project.id);
    for (const r of rows.slice(20)) localStorage.removeItem(kProj(r.id));
    setIndex(rows.slice(0, 20));
    localStorage.setItem(kProj(project.id), json);
  }
  const rows = listProjects().filter((r) => r.id !== project.id);
  rows.unshift({ id: project.id, name: project.name, updatedAt: Date.now(), w: project.width, h: project.height });
  setIndex(rows);
  localStorage.setItem(K_ACTIVE, project.id);
  return json.length;
}

export function loadProjectRow(id) {
  try { return JSON.parse(localStorage.getItem(kProj(id)) || 'null'); } catch { return null; }
}

export function deleteProjectRow(id) {
  localStorage.removeItem(kProj(id));
  setIndex(listProjects().filter((r) => r.id !== id));
  if (localStorage.getItem(K_ACTIVE) === id) localStorage.removeItem(K_ACTIVE);
}

export const getActiveId = () => localStorage.getItem(K_ACTIVE);
export const setActiveId = (id) => localStorage.setItem(K_ACTIVE, id);

export function loadSettings() {
  try { return JSON.parse(localStorage.getItem(K_SETTINGS) || '{}'); } catch { return {}; }
}
export function saveSettings(obj) {
  localStorage.setItem(K_SETTINGS, JSON.stringify(obj));
}
