/**
 * Chaves de API vindas de js/config.js, gerado a partir do ENV
 * (scripts/config.mjs). O arquivo gerado não entra no repositório.
 */
const cfg = (typeof window !== 'undefined' && window.SC_KEYS) || {};

/** API key do Pexels (imagens e vídeos). */
export const DEFAULT_PEXELS_KEY = cfg.pexels || '';

/** API key do Freesound (sons e efeitos sonoros). */
export const DEFAULT_FREESOUND_KEY = cfg.freesound || '';
