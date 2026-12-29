import type { Attachment, LmxBridge } from './api.js';

const key = 'lmx.web.token';
const token = location.hash.slice(1) || sessionStorage.getItem(key);
history.replaceState(null, '', '/');
function post(url: string, body?: string) {
  return fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body });
}

function notice(message: string) {
  const el = document.createElement('div');
  el.setAttribute('role', 'alert');
  el.className = 'web-notice';
  el.textContent = message;
  document.body.append(el);
}

async function rpc<T>(method: string, fallback: T, ...args: unknown[]): Promise<T> {
  try {
    const response = await post('/rpc', JSON.stringify({ method, args }));
    if (response.ok) return await response.json();
  } catch (error) { console.error(error); }
  return fallback;
}

function save(name: string, value: string) {
  try { localStorage.setItem(name, value); return true; }
  catch { return false; }
}

async function attachment(file: File): Promise<Attachment> {
  const base = { name: file.name, path: '', size: file.size };
  if (file.size <= 10_000_000 && /^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
    const data = await new Promise<string>(resolve => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ''));
      reader.readAsDataURL(file);
    });
    return { ...base, kind: 'image', data };
  }
  if (file.type.startsWith('text/') || /\.(md|json|ts|js|py|rs|log|yaml|toml)$/i.test(file.name)) {
    return { ...base, kind: 'text', text: await file.slice(0, 200000).text(), truncated: file.size > 200000 };
  }
  return { ...base, kind: 'other', error: 'Choose a text file or an image up to 10 MB.' };
}

function pickFiles(): Promise<Attachment[]> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.oncancel = () => resolve([]);
    input.onchange = () => resolve(Promise.all(Array.from(input.files ?? [], attachment)));
    input.click();
  });
}

const listeners = new Set<(event: unknown) => void>();
const no = async () => false;
const none = async () => null;
const locked = async () => ({ ok: false as const, left: 0, wipe: false });
const bookSaveNow = (text: string) => save('lmx.web.book', text);
function bridge(platform: string, ramDisk?: boolean): LmxBridge {
  return {
    web: true, platform, demo: false, onboard: false,
    ramDisk, setRamDisk: enabled => rpc('ramDisk', null, enabled),
    onEvent(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    send: msg => rpc('send', false, msg),
    status: () => rpc('status', null),
    downloads: () => rpc('downloads', null),
    download: (...args) => rpc('download', false, ...args),
    bookLoad: async () => localStorage.getItem('lmx.web.book'),
    bookSaveNow, bookSave: async text => bookSaveNow(text),
    blobPut: async (id, data) => save('lmx.web.file.' + id, data),
    blobGet: async id => localStorage.getItem('lmx.web.file.' + id),
    blobDrop: async ids => { ids.forEach(id => localStorage.removeItem('lmx.web.file.' + id)); return true; },
    copy: async text => {
      try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
    },
    openLink: async url => {
      if (!/^https?:\/\//i.test(url)) return false;
      window.open(url, '_blank', 'noopener,noreferrer');
      return true;
    },
    pickFiles, readFiles: async () => [], filePath: () => '',
    setIcon: no, setTheme: no, reveal: no, chooseModelsDir: none, chooseWorkspace: none,
    skills: none, skillPick: none, skillImport: none, skillTexts: none, skillRemove: no,
    agentSettings: none, perf: async () => ({ maxSpeed: true }), showAgentBrowser: no, keepAwake: no,
    hubSearch: none, modelRepos: none, hubRepo: none, hubAdd: async () => ({ ok: false }),
    lockState: none, unlock: locked, lockEnable: no, lockDisable: locked, lockNow: no,
    vaultSave: no, panic: none, lsRestore: none, version: none, updateCheck: none, updateInstall: none,
    browserBounds: no, browserNav: none, showItem: no, mediaUrl: none, videosDir: none,
    existing: async () => [], openMediaDir: no, pcPermission: none, pcPermissionAsk: no,
    pcVoice: no, videoPrefs: no, imagesDir: none, copyImage: no, videoWorkspace: none, deleteVideo: async () => 0,
  };
}

async function connect() {
  const response = await post('/events');
  if (!response.ok || !response.body) {
    notice('Open the full LocalMaxxer URL printed by the server, including the access token.');
    return;
  }
  sessionStorage.setItem(key, token!);
  const stream = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  let started = false;
  while (true) {
    const { value, done } = await stream.read();
    if (done) break;
    const lines = (pending + value).split('\n');
    pending = lines.pop()!;
    for (const line of lines) {
      const event = JSON.parse(line);
      if (!started) {
        window.lmx = bridge(event.platform, event.ramDisk);
        await import('./app.js');
        started = true;
      } else {
        for (const cb of listeners) {
          try { cb(event); } catch (error) { console.error(error); }
        }
      }
    }
  }
  throw new Error('Event stream closed');
}

void connect().catch(error => {
  console.error(error);
  notice('LocalMaxxer disconnected. Reload or open the latest URL printed by the server.');
});
