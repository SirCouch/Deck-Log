// Deck Log replay worker: runs the Python analysis engine with Pyodide, off the main thread.
import { loadPyodide } from './pyodide/pyodide.mjs';
import { splitContainer, decryptPayload, versionKeys } from './codec.mjs';

const BASE = new URL('.', import.meta.url);
let ready = null, py = null, analyze = null, index = null;
const defs = new Map();             // game version -> the SHA-256 of the definitions unpacked for it
const listed = new Map();           // game version -> the SHA-256 the index named for it then
const misses = new Map();           // game version -> battles in a row that these did not fit

async function get(path, as) {
  const r = await fetch(new URL(path, BASE));
  if (!r.ok) throw new Error(`Could not load ${path} (${r.status}).`);
  return as === 'json' ? r.json() : r.arrayBuffer();
}
function status(text) { postMessage({ type: 'status', text }); }

async function boot() {
  status('Starting the analyzer');
  py = await loadPyodide({ indexURL: new URL('pyodide/', BASE).href });
  const [engine, idx] = await Promise.all([get('engine.zip'), get('defs/index.json', 'json')]);
  index = idx;
  py.unpackArchive(engine, 'zip', { extractDir: '/engine' });
  py.runPython([
    'import sys, logging',
    "logging.getLogger().setLevel(logging.CRITICAL + 1)",
    "logging.getLogger('replay_unpack').setLevel(logging.CRITICAL + 1)",
    "sys.path.insert(0, '/engine')",
    "sys.path.append('/engine/shims')",
    'import decklog_replay',
  ].join('\n'));
  analyze = py.globals.get('decklog_replay').analyze_decrypted;
}

const newer = (a, b) => { const p = a.split('_'), q = b.split('_'), i = p.findIndex((x, n) => +x !== +(q[n] || 0)); return i >= 0 && +p[i] > +(q[i] || 0); };
// An error of a battle that may be read later, when there is other parser data: the page keeps it waiting.
const later = (label, text) => Object.assign(new Error(text), { wait: label });
const hex = async data => [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(b => b.toString(16).padStart(2, '0')).join('');

async function run(name, buffer) {
  const { meta, payload } = splitContainer(new Uint8Array(buffer));
  const { label, keys } = versionKeys(meta), known = () => keys.find(k => index.versions.includes(k));
  let data = null;
  for (let tries = 1; ; tries++) {
    if (!ready) ready = boot();
    await ready;
    // The app may have fetched corrected data since these were unpacked (Settings): then all starts afresh, as below.
    const now = await get('defs/index.json', 'json').catch(() => null);
    if (now && now.files) {
      index = now;
      if ([...listed].some(([k, sha]) => (now.files[k] || '') !== sha)) { ready = null; defs.clear(); listed.clear(); misses.clear(); continue; }
    }
    if (!known()) {                              // a new game version: the app may have just downloaded its data
      status(`Looking for parser data for game version ${label}`);
      index = await get('defs/index.json?recheck', 'json');
    }
    const key = known();
    if (!key && index.versions.length && index.versions.every(v => newer(v, keys[0]))) throw new Error(`Game version ${label} is older than the parser data Deck Log has, so this battle cannot be read.`);
    if (!key) throw later(label, `Game version ${label} is not in the parser data yet. Deck Log downloads it once the replays_unpack project supports the new version; try again later.`);
    try {
      if (!defs.has(key)) {
        status(`Loading game definitions for ${label}`);
        const zip = await get(`defs/${key}.zip`);
        defs.set(key, await hex(zip)); listed.set(key, (index.files && index.files[key]) || '');
        py.unpackArchive(zip, 'zip', { extractDir: `/engine/replay_unpack/clients/wows/versions/${key}` });
      }
      // after three misses in a row the rest of a full folder is not worked through, only whether there is another file
      if (misses.get(key) >= 3) throw new Error('WrongDefinitions');
      status(`Analysing ${name}`);
      const json = analyze(meta, data || (data = decryptPayload(payload)), name, `${key}:${defs.get(key)}`);      // which file read it (format 10)
      misses.delete(key);
      return json;
    } catch (err) {
      // Faulty definitions give a battle without its ships (check_roster in the engine) or an error. The app is asked
      // for others, and with those all starts afresh, because Python remembers what it read of the old ones.
      const text = String((err && err.message) || err), misfit = /\bWrongDefinitions\b/.test(text), used = defs.get(key);
      if (used && tries < 4 && !/\bzlib\.error\b/.test(text)) {
        status(`Looking for other parser data for game version ${label}`);
        const now = await get(`defs/index.json?recheck${misfit ? `&bad=${key}:${used}` : ''}`, 'json').catch(() => ({}));
        if (now.files && now.files[key] && now.files[key] !== used) { ready = null; defs.clear(); listed.clear(); misses.clear(); continue; }
      }
      if (misfit) misses.set(key, (misses.get(key) || 0) + 1);
      throw misfit ? later(label, `The parser data for game version ${label} does not fit this battle, so it was not added. Deck Log fetches corrected data once there is some; try again later.`) : err;
    }
  }
}

let chain = Promise.resolve();
onmessage = e => {
  const { id, name, buffer } = e.data;
  chain = chain.then(async () => {
    try {
      postMessage({ type: 'done', id, json: await run(name, buffer) });
    } catch (err) {
      const text = String((err && err.message) || err);
      const last = text.trim().split('\n').pop();          // Python tracebacks: keep the final line
      postMessage({ type: 'error', id, wait: (err && err.wait) || '', error: last.replace(/^\w+(Error|Exception): /, '') || 'The replay could not be read.' });
    }
  });
};
