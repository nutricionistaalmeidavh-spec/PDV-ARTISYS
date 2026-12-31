'use strict';

// Os outros testes usam um atualizador simulado. Este roda o electron-updater de verdade, com o js-yaml e o
// semver instalados, lendo o manifesto no formato publicado: é o caminho que decide se o cliente recebe versão nova.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { HttpExecutor } = require('builder-util-runtime');
const { createUpdaterService } = require('../desktop/updater-service.cjs');

const originalLoad = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? {} : originalLoad.call(this, request, ...rest); };
const { NsisUpdater } = require('electron-updater/out/NsisUpdater');
Module._load = originalLoad;

class NodeHttpExecutor extends HttpExecutor {
  createRequest(options, callback) { return http.request(options, callback); }
}

const manifest = version => `version: ${version}
files:
  - url: PDV-ArtiSys-Setup-${version}.exe
    sha512: ${Buffer.alloc(64, 1).toString('base64')}
    size: 1024
path: PDV-ArtiSys-Setup-${version}.exe
sha512: ${Buffer.alloc(64, 1).toString('base64')}
releaseDate: '2026-12-31T12:00:00.000Z'
`;

async function check(t, current, body) {
  const server = http.createServer((request, response) => {
    if (!/^\/latest(-\w+)?\.yml/.test(request.url)) { response.statusCode = 404; return response.end(); }
    return response.end(body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdv-updater-'));
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const app = { version: current, name: 'pdv', isPackaged: true, appUpdateConfigPath: path.join(dir, 'app-update.yml'), userDataPath: dir, baseCachePath: dir, whenReady: async () => {}, relaunch() {}, quit() {}, onQuit() {} };
  const updater = new NsisUpdater(null, app);
  updater.logger = null;
  updater.httpExecutor = new NodeHttpExecutor();
  const service = createUpdaterService({ app: { getVersion: () => current, isPackaged: true }, autoUpdater: updater, platform: 'win32', updateUrl: `http://127.0.0.1:${server.address().port}`, logger: {} });
  await service.check().catch(() => {});
  return service.state();
}

test('atualizador real encontra a versão nova e ignora a igual e a antiga', async t => {
  const found = await check(t, '2.0.13', manifest('2.0.14'));
  assert.equal(found.status, 'available', found.error);
  assert.equal(found.availableVersion, '2.0.14');
  assert.equal((await check(t, '2.0.9', manifest('2.0.10'))).status, 'available', 'compara número, não texto');
  assert.equal((await check(t, '2.0.13', manifest('2.0.13'))).status, 'current');
  assert.equal((await check(t, '2.0.13', manifest('2.0.12'))).status, 'current');
});

test('manifesto quebrado vira erro tratado, sem derrubar o PDV', async t => {
  const broken = await check(t, '2.0.13', 'version: [');
  assert.equal(broken.status, 'error');
  assert.match(broken.error, /Cannot parse update info/);
  const unversioned = await check(t, '2.0.13', manifest('sem-versao'));
  assert.equal(unversioned.status, 'error');
  assert.match(unversioned.error, /semver/);
});

test('atualizador usa js-yaml e semver com as correções de segurança', () => {
  const from = Module.createRequire(require.resolve('electron-updater'));
  const semver = from('semver');
  assert.ok(semver.gte(from('js-yaml/package.json').version, '4.3.3'));
  assert.ok(semver.gte(from('semver/package.json').version, '7.8.6'));
});
