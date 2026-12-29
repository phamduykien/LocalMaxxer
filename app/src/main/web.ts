import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { Downloads } from './downloads';
import { EngineProcess } from './engine';
import { RamDisk } from './ramdisk';

const root = resolve(__dirname, '../../..');
const ui = join(root, 'app/ui');
const models = resolve(process.env.LMX_MODELS || join(root, 'models'));
const home = resolve(process.env.LMX_PROFILE || join(homedir(), '.localmaxxer-web'));
const exe = resolve(process.env.LMX_ENGINE || join(root, 'engine/target/release/lmx-engine' + (process.platform === 'win32' ? '.exe' : '')));
const token = randomBytes(32).toString('hex');
const engine = new EngineProcess(exe, { LMX_MODELS: models, LMX_ALLCORES: '1' });
const ramDisk = process.platform === 'linux' && ['0', '1'].includes(process.env.LMX_RAMDISK ?? '')
  ? new RamDisk(process.env.LMX_RAMDISK === '1') : undefined;
const downloads = new Downloads(() => models, () => join(home, 'catalog.json'), {
  ramDisk,
  home: () => join(home, 'downloader'), engine: () => exe, app: () => '',
});
const clients = new Set<ServerResponse>();
function publish(event: unknown) {
  const line = JSON.stringify(event) + '\n';
  for (const client of clients) {
    if (client.writableLength > 16 * 1024 * 1024) client.destroy();
    else client.write(line);
  }
}

let status = { running: false, error: null as string | null };
engine.on('status', s => {
  status = s;
  publish({ type: 'engine_status', ...s });
  if (s.error) console.error(s.error);
});
engine.on('log', console.error);
engine.on('message', publish);
downloads.on('state', s => publish({ type: 'download', ...s }));

const allowed = new Set(['hello', 'probe', 'bench', 'recommend', 'generate', 'cancel', 'load', 'unload', 'memory', 'config', 'transcribe']);
async function rpc(method: string, args: unknown[]) {
  const [arg, model, variant] = args;
  switch (method) {
    case 'status': return status;
    case 'ramDisk':
      if (!ramDisk || typeof arg !== 'boolean') return null;
      ramDisk.enabled = arg;
      return arg;
    case 'downloads': return { dir: models, items: await downloads.list() };
    case 'download': {
      if (typeof model !== 'string' || typeof variant !== 'string' || !downloads.find(model, variant)) return false;
      if (arg === 'start') {
        void downloads.start(model, variant);
        const extra = downloads.drafter(model);
        if (extra && extra !== variant) void downloads.start(model, extra);
      } else if (arg === 'pause') downloads.pause(model, variant);
      else if (arg === 'remove') {
        engine.send({ type: 'unload' });
        await new Promise(done => setTimeout(done, 1500));
        await downloads.remove(model, variant);
      } else return false;
      return true;
    }
    case 'send': {
      const msg = arg as Record<string, unknown>;
      if (!status.running || typeof msg?.type !== 'string' || !allowed.has(msg.type) || 'agent' in msg) return false;
      if (msg.type === 'generate') msg.plain = true;
      return engine.send(msg);
    }
    default: return false;
  }
}

const mime: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  const url = req.url || '/';
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    if (req.method === 'GET') {
      const file = url === '/' ? 'index.html' : url.slice(1);
      if (!/^(index\.html|styles\.css|logo\.svg|js\/[\w-]+\.js)$/.test(file)) return res.writeHead(404).end();
      let body = await readFile(join(ui, file), 'utf8');
      if (file === 'index.html') body = body.replace("connect-src 'none'", "connect-src 'self'").replace('js/app.js', 'js/web.js');
      return res.writeHead(200, { 'Content-Type': mime[extname(file)] + '; charset=utf-8' }).end(body);
    }
    if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + token) return res.writeHead(403).end();
    if (url === '/events') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ platform: process.platform, ramDisk: ramDisk?.enabled }) + '\n');
      clients.add(res);
      res.on('close', () => clients.delete(res));
      return;
    }
    if (url !== '/rpc') return res.writeHead(404).end();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 17 * 1024 * 1024) return res.writeHead(413).end();
      chunks.push(chunk);
    }
    const { method, args } = JSON.parse(Buffer.concat(chunks).toString());
    const result = await rpc(method, args);
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
  } catch (err) {
    console.error(err);
    res.writeHead(400).end();
  }
});

const port = Number(process.env.LMX_PORT || 8787);
server.listen(port, '127.0.0.1', () => {
  engine.start();
  void downloads.resume().catch(console.error);
  const address = server.address();
  if (address && typeof address !== 'string') console.log(`LocalMaxxer http://127.0.0.1:${address.port}/#${token}`);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  server.close();
  server.closeAllConnections();
  engine.stop();
  setTimeout(() => process.exit(), 2000).unref();
});
