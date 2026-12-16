/**
 * Gera js/config.js a partir de variáveis de ambiente (ou de um .env local).
 * O arquivo gerado NÃO é versionado: as chaves ficam fora do repositório.
 *
 *   PEXELS_KEY=... FREESOUND_KEY=... npm run config
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const pexels = process.env.PEXELS_KEY || '';
const freesound = process.env.FREESOUND_KEY || '';

const js = `// Gerado por scripts/config.mjs a partir do ENV - não versionar.
window.SC_KEYS = {
  pexels: ${JSON.stringify(pexels)},
  freesound: ${JSON.stringify(freesound)},
};
`;
fs.writeFileSync(path.join(root, 'js', 'config.js'), js);
console.log('js/config.js gerado',
  pexels ? '(Pexels ok)' : '(sem Pexels)',
  freesound ? '(Freesound ok)' : '(sem Freesound)');
