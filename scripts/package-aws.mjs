// Backend AWS package (Node.js API, pm2 settings, install.sh):
//   npm run package:prod  →  release/ingage-edutech-backend.zip      https://ingageedutech.com   database ingageEdutech
//   npm run package:qa    →  release/ingage-edutech-qa-backend.zip   https://qa.ingageedutech.com database ingageEdutechQa (CCAvenue test)
// The website has its own project and zip (ingage-frontend: npm run package:prod). Both unzip into the same server folder
// (ingage-edutech/); install.sh installs the parts that are there (deploy/README.md).
// Settings come from .env.production or .env.qa (git-ignored; copy .env.example), else .env. They become
// backend/.env.production in the zip with live addresses filled in, so the zip CONTAINS PASSWORDS: keep it private.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENVS = {
  production: { origin: 'https://ingageedutech.com', app: 'ingage', port: 8787, db: 'ingageEdutech', www: 1, webroot: '/var/www/ingage', folder: 'ingage-edutech', ccav: null },
  qa: { origin: 'https://qa.ingageedutech.com', app: 'ingage-qa', port: 8788, db: 'ingageEdutechQa', www: 0, webroot: '/var/www/ingage-qa', folder: 'ingage-edutech-qa', ccav: 'test' },
};
const argEnv = (process.argv.find((a) => a.startsWith('--env=')) || '').slice(6) || process.env.DEPLOY_ENV || 'production';
const E = ENVS[argEnv == 'prod' ? 'production' : argEnv];
if (!E) { console.error('Unknown environment "' + argEnv + '": use --env=qa or --env=production'); process.exit(1); }
const ENV_NAME = E === ENVS.qa ? 'qa' : 'production';
const ORIGIN = (process.env.SITE_ORIGIN || E.origin).replace(/\/+$/, '');
const host = new URL(ORIGIN).host.replace(/^www\./, '');
const release = join(root, 'release'), pkg = join(release, E.folder), zipFile = join(release, E.folder + '-backend.zip');

// 1. files: everything in this project except packages, settings with passwords, releases and editor/OS files
const SKIP = /^(node_modules|release|\.git|\.env(\..*)?|\.DS_Store|Thumbs\.db)$/;
function copyTree(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const e of readdirSync(src, { withFileTypes: true })) {
    if (SKIP.test(e.name) && e.name !== '.env.example') continue;
    const a = join(src, e.name), b = join(dst, e.name);
    if (e.isDirectory()) copyTree(a, b); else copyFileSync(a, b);
  }
}
console.log('\n1/3 Assembling release/' + E.folder + '/ (' + ENV_NAME + ', backend)');
rmSync(release, { recursive: true, force: true });
mkdirSync(pkg, { recursive: true });
for (const d of ['src', 'scripts', 'data', 'test', 'postman']) if (existsSync(join(root, d))) copyTree(join(root, d), join(pkg, 'backend', d));
for (const f of readdirSync(root)) { const p = join(root, f); if (statSync(p).isFile() && (!SKIP.test(f) || f === '.env.example')) copyFileSync(p, join(pkg, 'backend', f)); }
// server files next to backend/: install.sh, pm2 settings, guide
for (const f of ['install.sh', 'ecosystem.config.cjs', 'README.md']) copyFileSync(join(root, 'deploy', f), join(pkg, f));

// 2. settings for the server (passwords) and which environment this is
const envSrc = [join(root, '.env.' + ENV_NAME), join(root, '.env'), join(root, '.env.example')].find((f) => existsSync(f));
console.log('Settings from ' + relative(root, envSrc));
if (!envSrc.endsWith('.env') && !envSrc.endsWith('.env.' + ENV_NAME)) console.warn('⚠ .env not found: the package gets the blank .env.example settings.');
let env = readFileSync(envSrc, 'utf8').replace(/\r\n/g, '\n');
const set = (k, v) => { const re = new RegExp(`^#?\\s*${k}=.*$`, 'm'); env = re.test(env) ? env.replace(re, `${k}=${v}`) : env.trimEnd() + `\n${k}=${v}\n`; };
set('NODE_ENV', 'production'); set('PORT', String(E.port)); set('MONGODB_DB', E.db);
if (E.ccav) set('CCAVENUE_ENV', E.ccav); // QA never takes real payments
if (ENV_NAME == 'production' && !/^CCAVENUE_ENV=live/m.test(env)) console.warn('⚠ Production: CCAVENUE_ENV is not "live", so payments run in CCAvenue test mode.');
set('PUBLIC_API_URL', ORIGIN); set('SITE_URL', ORIGIN);
set('ALLOWED_ORIGINS', E.www ? `https://${host},https://www.${host}` : `https://${host}`);
writeFileSync(join(pkg, 'backend', '.env.production'), '# InGage backend settings for the server (contains passwords: never share or commit). install.sh copies this to backend/.env on first install; edit backend/.env on the server, then: pm2 restart ' + E.app + '\n' + env);
writeFileSync(join(pkg, 'deploy.env'), ['# written by npm run package:' + (ENV_NAME == 'qa' ? 'qa' : 'prod'), 'ENV_NAME=' + ENV_NAME, 'APP_NAME=' + E.app, 'PORT=' + E.port, 'DOMAIN=' + host, 'WWW=' + E.www, 'WEBROOT=' + E.webroot, ''].join('\n'));

// 3. Linux line endings, then the zip (folders 755, files 644, *.sh 755), paths under ingage-edutech/
const BIN = /\.(png|jpe?g|webp|avif|gif|ico|mp4|webm|mov|mp3|pdf|xlsx|pptx|docx|zip|woff2?|ttf|otf|eot)$/i;
function walk(d, out = []) {
  for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = join(d, e.name);
    out.push({ p, dir: e.isDirectory() });
    if (e.isDirectory()) walk(p, out);
  }
  return out;
}
const items = walk(pkg);
for (const it of items) {
  if (it.dir || BIN.test(it.p)) continue;
  const b = readFileSync(it.p);
  if (!b.includes(0) && b.includes(13)) writeFileSync(it.p, b.toString('utf8').replace(/\r\n/g, '\n'));
}
console.log('\n2/3 Zipping');
const STORE = /\.(mp4|m4v|webm|mov|mp3|jpe?g|png|webp|avif|gif|zip|gz|br|woff2?|pdf|xlsx)$/i;
function writeZip(zipFile, list) {
  const locals = [], centrals = [];
  let off = 0, files = 0;
  for (const it of [{ p: pkg, dir: true }, ...list]) {
    let name = E.folder + '/' + relative(pkg, it.p).split('\\').join('/');
    if (it.dir) name = name.replace(/\/?$/, '/');
    const nameB = Buffer.from(name, 'utf8'), t = new Date(statSync(it.p).mtimeMs);
    const time = (t.getHours() << 11) | (t.getMinutes() << 5) | (t.getSeconds() >> 1);
    const date = ((Math.max(1980, t.getFullYear()) - 1980) << 9) | ((t.getMonth() + 1) << 5) | t.getDate();
    let data = Buffer.alloc(0), method = 0, crc = 0, size = 0;
    if (!it.dir) {
      const raw = readFileSync(it.p); size = raw.length; crc = zlib.crc32(raw) >>> 0; data = raw; files++;
      if (!STORE.test(name) && raw.length > 64) { const z = zlib.deflateRawSync(raw, { level: 9 }); if (z.length < raw.length) { data = z; method = 8; } }
    }
    const mode = it.dir ? 0o040755 : name.endsWith('.sh') ? 0o100755 : 0o100644;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(time, 10); lh.writeUInt16LE(date, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(size, 22); lh.writeUInt16LE(nameB.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE((3 << 8) | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(method, 10); ch.writeUInt16LE(time, 12); ch.writeUInt16LE(date, 14); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(size, 24); ch.writeUInt16LE(nameB.length, 28);
    ch.writeUInt32LE(((mode << 16) | (it.dir ? 0x10 : 0)) >>> 0, 38); ch.writeUInt32LE(off, 42);
    locals.push(lh, nameB, data); centrals.push(ch, nameB);
    off += lh.length + nameB.length + data.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(list.length + 1, 8); end.writeUInt16LE(list.length + 1, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  writeFileSync(zipFile, Buffer.concat([...locals, cd, end]));
  return files;
}
const n = writeZip(zipFile, items);
console.log(`\n3/3 Done (${ENV_NAME}): release/${E.folder}-backend.zip (${(statSync(zipFile).size / 1048576).toFixed(1)} MB, ${n} files) for ${ORIGIN}`);
console.log('It contains passwords (backend/.env.production): keep it private. Next: deploy/README.md');
