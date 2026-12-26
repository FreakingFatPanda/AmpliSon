/* Prépare la version Firefox (sans dépendance) : node tools/build-firefox.js
 *  → dist/firefox/                      dossier à charger dans about:debugging (choisir son manifest.json)
 *  → dist/amplison-firefox-<version>.zip archive à déposer sur addons.mozilla.org pour la faire signer
 *  → updates.json                        liste des versions que Firefox consulte pour se mettre à jour seul
 * manifest.json reste celui d'Opera GX / Chromium ; ici on retire ce que Firefox ne connaît pas
 * (service worker, capture d'onglet, document hors écran, clé Chrome) et on ajoute les réglages propres à Firefox. */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'dist', 'firefox');
const FILES = ['background', 'content', 'popup', 'shared', 'icons', 'LICENSE'];
const CHROME_ONLY_PERMISSIONS = ['tabCapture', 'offscreen'];
const GECKO_ID = 'amplison@freakingfatpanda'; // identifiant fixe : réglages conservés d'une version à l'autre
const REPO = 'FreakingFatPanda/AmpliSon';
// Mises à jour automatiques : Firefox lit updates.json sur la branche main (environ une fois par jour)
// et télécharge le .xpi signé joint à la release GitHub de la version.
const UPDATE_URL = `https://raw.githubusercontent.com/${REPO}/main/updates.json`;
const xpiUrl = (v) => `https://github.com/${REPO}/releases/download/v${v}/amplison-firefox-${v}.xpi`;

// Manifest Firefox
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
delete manifest.key;
delete manifest.minimum_chrome_version;
manifest.background = { scripts: ['shared/settings.js', 'background/service-worker.js'] };
manifest.permissions = manifest.permissions.filter((p) => !CHROME_ONLY_PERMISSIONS.includes(p));
manifest.browser_specific_settings = {
  gecko: {
    id: GECKO_ID,
    strict_min_version: '140.0',
    update_url: UPDATE_URL,
    data_collection_permissions: { required: ['none'] } // aucune donnée collectée
  }
};

// Dossier dist/firefox
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const f of FILES) fs.cpSync(path.join(ROOT, f), path.join(OUT, f), { recursive: true });
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

// Archive .zip (format ZIP minimal : fichiers compressés, noms UTF-8, date fixe pour un résultat reproductible)
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function listFiles(dir, base = '') {
  return fs.readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => (e.isDirectory() ? listFiles(path.join(dir, e.name), base + e.name + '/') : [base + e.name]));
}
const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1er janvier 1980
const locals = [], centrals = [];
let offset = 0;
for (const name of listFiles(OUT)) {
  const data = fs.readFileSync(path.join(OUT, name));
  const packed = zlib.deflateRawSync(data, { level: 9 });
  const nameBuf = Buffer.from(name, 'utf8');
  const crc = crc32(data);
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6);
  head.writeUInt16LE(8, 8); head.writeUInt16LE(0, 10); head.writeUInt16LE(DOS_DATE, 12);
  head.writeUInt32LE(crc, 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(data.length, 22);
  head.writeUInt16LE(nameBuf.length, 26); head.writeUInt16LE(0, 28);
  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
  cen.writeUInt16LE(8, 10); cen.writeUInt16LE(0, 12); cen.writeUInt16LE(DOS_DATE, 14);
  cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(packed.length, 20); cen.writeUInt32LE(data.length, 24);
  cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt32LE(offset, 42);
  locals.push(head, nameBuf, packed);
  centrals.push(cen, nameBuf);
  offset += head.length + nameBuf.length + packed.length;
}
const central = Buffer.concat(centrals);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10);
end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
const zipPath = path.join(ROOT, 'dist', `amplison-firefox-${manifest.version}.zip`);
fs.writeFileSync(zipPath, Buffer.concat([...locals, central, end]));

console.log('Firefox : ' + path.relative(ROOT, OUT) + '/ et ' + path.relative(ROOT, zipPath));

// updates.json : ajoute la version si elle n'y est pas encore
const updatesPath = path.join(ROOT, 'updates.json');
const updates = fs.existsSync(updatesPath)
  ? JSON.parse(fs.readFileSync(updatesPath, 'utf8'))
  : { addons: { [GECKO_ID]: { updates: [] } } };
const list = updates.addons[GECKO_ID].updates;
if (!list.some((u) => u.version === manifest.version)) {
  list.push({ version: manifest.version, update_link: xpiUrl(manifest.version) });
  fs.writeFileSync(updatesPath, JSON.stringify(updates, null, 2) + '\n');
  console.log(`updates.json : version ${manifest.version} ajoutée. À pousser seulement une fois la release ` +
    `v${manifest.version} publiée avec le fichier amplison-firefox-${manifest.version}.xpi.`);
}
