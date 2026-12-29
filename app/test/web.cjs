const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');

test('web UI, access token, chat event stream and command restrictions', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lmx-web-'));
  const child = spawn(process.execPath, ['-e', `
    const proto = require('./dist/main/engine.js').EngineProcess.prototype;
    proto.start = function () { this.emit('status', { running: true, error: null }); };
    proto.send = function (msg) {
      this.emit('message', { type: 'echo', msg });
      return true;
    };
    require('./dist/main/web.js');
  `], {
    cwd: join(__dirname, '..'),
    env: { ...process.env, LMX_PORT: '0', LMX_PROFILE: dir, LMX_MODELS: dir, LMX_RAMDISK: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exited;
    await rm(dir, { recursive: true, force: true });
  });
  const [line] = await once(child.stdout, 'data');
  const { origin, hash } = new URL(line.toString().trim().split(' ')[1]);
  const auth = { method: 'POST', headers: { Authorization: 'Bearer ' + hash.slice(1) } };
  const rpc = async (method, ...args) => (await fetch(origin + '/rpc', {
    ...auth, body: JSON.stringify({ method, args }),
  })).json();
  const html = await (await fetch(origin)).text();
  assert.match(html, /js\/web\.js/);
  assert.match(html, /connect-src 'self'/);
  assert.equal((await fetch(origin + '/js/app.js')).status, 200);
  assert.equal((await fetch(origin + '/package.json')).status, 404);
  for (const url of ['/rpc', '/events']) {
    assert.equal((await fetch(origin + url, { method: 'POST' })).status, 403);
  }
  assert.ok((await rpc('downloads')).items.length);
  if (process.platform === 'linux') {
    assert.equal(await rpc('ramDisk', true), true);
    assert.equal(await rpc('ramDisk', 'yes'), null);
    assert.equal(await rpc('ramDisk', false), false);
  }
  assert.equal(await rpc('send', { type: 'shutdown' }), false);
  assert.equal(await rpc('send', { type: 'generate', agent: null }), false);
  const stream = (await fetch(origin + '/events', auth)).body.pipeThrough(new TextDecoderStream()).getReader();
  assert.equal(JSON.parse((await stream.read()).value).platform, process.platform);
  assert.equal(await rpc('send', { type: 'generate', id: 'test' }), true);
  let data = '';
  while (!data.includes('\n')) data += (await stream.read()).value;
  assert.deepEqual(JSON.parse(data).msg, { type: 'generate', id: 'test', plain: true });
  await stream.cancel();
});
