/**
 * Banco de sons e efeitos via Freesound (API v2).
 * https://freesound.org/docs/api/resources_apiv2.html#search-resources
 *
 * A chave padrão é embutida/ofuscada em keys.js; os previews são MP3
 * públicos servidos pelo CDN do Freesound. Baixar o arquivo original
 * exigiria OAuth2, então importamos o preview HQ.
 */
import { DEFAULT_FREESOUND_KEY } from './keys.js';

const BASE = 'https://freesound.org/apiv2';

export const SOUND_SORTS = [
  { value: 'score', label: 'Relevância' },
  { value: 'downloads_desc', label: 'Mais baixados' },
  { value: 'rating_desc', label: 'Melhor avaliados' },
  { value: 'duration_asc', label: 'Mais curtos' },
  { value: 'duration_desc', label: 'Mais longos' },
  { value: 'created_desc', label: 'Mais recentes' },
];

export const SOUND_FIELDS = 'id,name,previews,duration,username,license,tags,description';

/** Busca sons; devolve { count, results } da API do Freesound. */
export async function searchSounds(query, { page = 1, sort = 'score', maxDur = null } = {}) {
  const p = new URLSearchParams();
  p.set('query', query || '');
  p.set('token', DEFAULT_FREESOUND_KEY);
  p.set('fields', SOUND_FIELDS);
  p.set('page_size', '15');
  p.set('page', String(page));
  p.set('sort', sort);
  if (maxDur) p.set('filter', `duration:[0 TO ${maxDur}]`);
  const r = await fetch(`${BASE}/search/text/?${p.toString()}`);
  if (!r.ok) throw new Error('Busca falhou (' + r.status + ')');
  const j = await r.json();
  return { count: j.count || 0, results: j.results || [] };
}

/** URL de preview tocável/importável (HQ primeiro). */
export function previewURL(sound) {
  const p = sound?.previews || {};
  return p['preview-hq-mp3'] || p['preview-lq-mp3'] || p['preview-hq-ogg'] || p['preview-lq-ogg'] || null;
}

/** Nome de arquivo seguro a partir do som. */
export function soundFileName(sound) {
  const base = String(sound?.name || 'som').trim() || 'som';
  const ext = /\.(mp3|ogg|wav|flac)$/i.test(base) ? '' : '.mp3';
  return base.replace(/[\\/:*?"<>|#]+/g, ' ').slice(0, 48) + ext;
}
