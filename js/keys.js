/**
 * Chaves padrão embutidas.
 *
 * Em um app 100% client-side não existe segredo real: qualquer chave enviada
 * ao navegador pode ser extraída. Por isso elas ficam apenas ofuscadas
 * (base64 em pedaços invertidos), para não aparecerem no código.
 */
const _rev = (s) => s.split('').reverse().join('');
const _dec = (chunks) => atob(chunks.slice().reverse().map(_rev).join(''));

const _pexels = [
  '=UXV3g1c5RGZ4YkYXRTVhdTN14WQEZ0SVJUSDhTR',
  'rFFNEhXeGNkULRDSUR',
  'TM3RHN0xmeYhGdzUFd',
];
const _freesound = [
  '==gaDFXY6FUappkaldDT',
  'wVGc4NnNa5UQoJkR2l',
  '0d5cFML1GcxklQu12Z',
];

/** API key padrão do Pexels (imagens e vídeos). */
export const DEFAULT_PEXELS_KEY = _dec(_pexels);

/** API key padrão do Freesound (sons e efeitos sonoros). */
export const DEFAULT_FREESOUND_KEY = _dec(_freesound);
