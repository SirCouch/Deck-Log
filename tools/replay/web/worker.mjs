// Deck Log replay worker: runs the Python analysis engine with Pyodide, off the main thread.
import { loadPyodide } from './pyodide/pyodide.mjs';
import { splitContainer, decryptPayload, versionKeys } from './codec.mjs';

const BASE = new URL('.', import.meta.url);
let ready = null, py = null, analyze = null, index = null;
const haveDefs = new Set();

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
    'logging.disable(logging.CRITICAL)',
    "sys.path.insert(0, '/engine')",
    "sys.path.append('/engine/shims')",
    'import decklog_replay',
  ].join('\n'));
  analyze = py.globals.get('decklog_replay').analyze_decrypted;
}

async function run(name, buffer) {
  if (!ready) ready = boot();
  await ready;
  const { meta, payload } = splitContainer(new Uint8Array(buffer));
  const { label, keys } = versionKeys(meta);
  let key = keys.find(k => index.versions.includes(k));
  if (!key) {                                    // a new game version: the app may have just downloaded its data
    status(`Looking for parser data for game version ${label}`);
    index = await get('defs/index.json?recheck', 'json');
    key = keys.find(k => index.versions.includes(k));
  }
  if (!key) throw new Error(`Game version ${label} is not in the parser data yet. Deck Log downloads it once the replays_unpack project supports the new version; try again later.`);
  if (!haveDefs.has(key)) {
    status(`Loading game definitions for ${label}`);
    py.unpackArchive(await get(`defs/${key}.zip`), 'zip', { extractDir: `/engine/replay_unpack/clients/wows/versions/${key}` });
    haveDefs.add(key);
  }
  status(`Analysing ${name}`);
  return analyze(meta, decryptPayload(payload), name);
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
      postMessage({ type: 'error', id, error: last.replace(/^\w+(Error|Exception): /, '') || 'The replay could not be read.' });
    }
  });
};
