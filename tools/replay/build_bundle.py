"""Builds the replay/ folder of the Deck Log app: analysis engine, parser data per game version, Pyodide runtime."""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import shutil
import sys
import zipfile
from typing import Callable

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import decklog_replay  # noqa: E402  (for distill_ships)
from make_pi import pi_words  # noqa: E402


def zip_write(zf: zipfile.ZipFile, arcname: str, data: bytes | str) -> None:
    # Every file here is text, and its line ends are made plain: a Windows checkout of the parser project has them as
    # CRLF, the daily job's on Linux as LF, and each change of a file's bytes makes every installed app fetch it and read
    # its battles again.
    raw = data.encode('utf-8') if isinstance(data, str) else data
    if b'\0' not in raw:
        raw = raw.replace(b'\r\n', b'\n')
    info = zipfile.ZipInfo(arcname, date_time=(2020, 1, 1, 0, 0, 0))     # fixed timestamps: identical input, identical zip
    info.compress_type = zipfile.ZIP_DEFLATED
    info.external_attr = 0o644 << 16
    info.create_system = 3                 # Unix, as on the daily job's Linux: Python writes down the system it runs on
    zf.writestr(info, raw)


def add_tree(zf: zipfile.ZipFile, root: str, prefix: str, keep: Callable[[str], bool] = lambda rel: True) -> None:
    for base, dirs, files in os.walk(root):
        dirs[:] = sorted(d for d in dirs if d != '__pycache__')
        for name in sorted(files):
            full = os.path.join(base, name)
            rel = os.path.relpath(full, root).replace(os.sep, '/')
            if keep(rel):
                with open(full, 'rb') as f:
                    zip_write(zf, prefix + rel, f.read())


def build(upstream: str, out: str, pyodide_dir: str | None = None, keep_versions: int = 12) -> list[str]:
    pkg = os.path.join(upstream, 'replay_unpack')
    os.makedirs(os.path.join(out, 'defs'), exist_ok=True)

    # ---- engine -------------------------------------------------------------
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as zf:
        zip_write(zf, 'replay_unpack/__init__.py', b'')
        add_tree(zf, os.path.join(pkg, 'core'), 'replay_unpack/core/', lambda rel: rel.endswith('.py'))
        zip_write(zf, 'replay_unpack/clients/__init__.py', b'')
        for name in ('__init__.py', 'helper.py', 'player.py'):
            with open(os.path.join(pkg, 'clients', 'wows', name), 'rb') as f:
                zip_write(zf, 'replay_unpack/clients/wows/' + name, f.read())
        add_tree(zf, os.path.join(pkg, 'clients', 'wows', 'network'), 'replay_unpack/clients/wows/network/', lambda rel: rel.endswith('.py'))
        for name in ('decklog_replay.py', 'map_sizes.json', 'consumable_ids.json'):
            with open(os.path.join(HERE, name), 'rb') as f:
                zip_write(zf, name, f.read())
        add_tree(zf, os.path.join(HERE, 'shims'), 'shims/', lambda rel: rel.endswith('.py'))
    with open(os.path.join(out, 'engine.zip'), 'wb') as f:
        f.write(buf.getvalue())

    # ---- parser data, newest game versions ------------------------------------
    vroot = os.path.join(pkg, 'clients', 'wows', 'versions')
    versions = [d for d in os.listdir(vroot) if re.fullmatch(r'\d+(_\d+)+', d) and os.path.isdir(os.path.join(vroot, d, 'scripts'))]
    versions.sort(key=lambda v: tuple(int(n) for n in v.split('_')))
    versions = versions[-keep_versions:]
    for old in os.listdir(os.path.join(out, 'defs')):
        if old.endswith('.zip') and old[:-4] not in versions:
            os.remove(os.path.join(out, 'defs', old))
    files = {}                               # each file's SHA-256: an installed app fetches the ones that have changed
    for v in versions:
        vdir = os.path.join(vroot, v)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, 'w') as zf:
            add_tree(zf, os.path.join(vdir, 'scripts'), 'scripts/')
            with open(os.path.join(vdir, 'constants.py'), 'rb') as f:
                zip_write(zf, 'constants.py', f.read())
            gp = os.path.join(vdir, 'game_params.py')
            ships = decklog_replay.distill_ships(gp) if os.path.isfile(gp) else {}
            zip_write(zf, 'ships.json', json.dumps(ships, separators=(',', ':'), sort_keys=True))
            awards = decklog_replay.distill_names(gp) if os.path.isfile(gp) else {}
            zip_write(zf, 'achievements.json', json.dumps(awards, separators=(',', ':'), sort_keys=True))
            items = decklog_replay.distill_items(gp) if os.path.isfile(gp) else {}
            zip_write(zf, 'items.json', json.dumps(items, separators=(',', ':'), sort_keys=True))
        with open(os.path.join(out, 'defs', v + '.zip'), 'wb') as f:
            f.write(buf.getvalue())
        files[v] = hashlib.sha256(buf.getvalue()).hexdigest()
    with open(os.path.join(out, 'defs', 'index.json'), 'w', encoding='utf-8') as f:
        json.dump({'versions': versions, 'files': files, 'engine': decklog_replay.ENGINE_VERSION, 'minEngine': decklog_replay.MIN_DEFS_ENGINE, 'parser': 'Monstrofil/replays_unpack'}, f)

    # ---- worker modules ---------------------------------------------------------
    import base64
    import struct
    pi = base64.b64encode(struct.pack('>1042I', *pi_words(1042))).decode()
    with open(os.path.join(HERE, 'web', 'codec.mjs'), encoding='utf-8') as f:
        codec = f.read().replace('__PI__', pi)
    with open(os.path.join(out, 'codec.mjs'), 'w', encoding='utf-8') as f:
        f.write(codec)
    shutil.copy(os.path.join(HERE, 'web', 'worker.mjs'), os.path.join(out, 'worker.mjs'))
    if pyodide_dir:
        os.makedirs(os.path.join(out, 'pyodide'), exist_ok=True)
        for name in ('pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'):
            shutil.copy(os.path.join(pyodide_dir, name), os.path.join(out, 'pyodide', name))
    return versions


if __name__ == '__main__':
    upstream, out = sys.argv[1], sys.argv[2]
    pyo = sys.argv[3] if len(sys.argv) > 3 else None
    vs = build(upstream, out, pyo)
    print('engine + %d versions (%s .. %s)' % (len(vs), vs[0], vs[-1]))
