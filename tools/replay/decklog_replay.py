# coding=utf-8
"""
Deck Log replay engine.

Turns one World of Warships .wowsreplay file into a compact JSON summary for
the Deck Log page: who was where, where every salvo landed relative to its
target, and at what angle each ship was struck.

Packet decoding is done by Monstrofil's replays_unpack (MIT). This module adds
the analysis on top and deliberately does NOT use that project's battle
controller, because it unpickles data from the replay with plain pickle; here
a restricted unpickler is used so a replay file cannot run code.

Runs unchanged under CPython (command line) and Pyodide (in the browser).
"""
from __future__ import annotations

import bisect
import collections
import importlib.util
import io
import json
import logging
import math
import os
import pickle
import statistics
import struct
import zlib
from collections import defaultdict
from typing import Any

logger = logging.getLogger(__name__)
logger.addHandler(logging.NullHandler())

ENGINE_VERSION = 12
MIN_DEFS_ENGINE = 6      # oldest engine version whose defs/*.zip schema (scripts + constants + ships/achievements/items.json) matches
UNIT_M = 30.0            # metres per world unit
SIGNATURE = b'\x12\x32\x34\x11'
BLOWFISH_KEY = bytes([0x29, 0xB7, 0xC9, 0x09, 0x38, 0x3F, 0x84, 0x88, 0xFA, 0x98, 0xEC, 0x4E, 0x13, 0x19, 0x79, 0xFB])
SPECIES = {'Destroyer': 'DD', 'Cruiser': 'CA', 'Battleship': 'BB', 'AirCarrier': 'CV', 'Submarine': 'SS'}
HULL_HALF_LENGTH, HULL_HALF_BEAM = 10.5, 2.2      # world units: longer and wider than any ship's armour model
HIT_ENTITY = 3           # collision type: the shell struck a ship
AP_OUTCOMES = (0, 1, 2, 4)   # pen, ricochet, citadel, overpen: only armour-piercing shells produce these
MAP_SIZES: dict[str, Any] = {}           # filled from map_sizes.json when present
SALVO_COLS = ['t', 'o', 'n', 'sec', 'ap', 'hits', 't1', 'rng', 'tg', 'ahead', 'long', 'side', 'miss', 'tspd', 'beta',
              'ox', 'oz', 'lx', 'lz',                       # where the shells left and the centre of where they landed (world units, 30 m each)
              # review data, main-battery salvos with a visible target only:
              'T', 'v0',                                    # flight time s, muzzle velocity m/s
              'px', 'pz', 'hd', 'crs', 'kn', 'acc', 'om', 'rud',  # target when the guns fired: position, heading, course, knots, kn/s, turn deg/s, rudder deg
              'ax', 'az', 'ahd',                            # target when the shells arrived
              'slx', 'slz', 'tlx', 'tlz',                   # where it would have been: holding course and speed / continuing its turn
              'path', 'sh', 'pid']                                 # its real path in between; each shell's landing offset in metres and whether it hit
KNOT = 2.6854 / 30.0     # world units per second for one knot (the game runs ships 5.22 times faster than scale)
SPEED_RAW = 5.22         # serverSpeedRaw per knot
HIT_COLS = ['t', 'o', 'v', 'beta', 'r', 'ma', 'sec', 'ap',
            # format 8, for the armour view: the shell's game parameter id, the salvo it belongs to, whether the impact
            # lies on the hull of the ship it is given to (1) or only near it (0), metres flown along the sea,
            'pid', 'sv', 'sure', 'rng',
            # the impact in the struck ship's own frame (starboard, up, towards the bow; world units, the armour
            # model's scale), the direction the shell came from in that frame (starboard, towards the bow), the
            # shell's velocity after the impact in that frame (m/s) and whether its fuse was armed
            'hx', 'hy', 'hz', 'bx', 'bz', 'vx', 'vy', 'vz', 'det',
            # format 9: where the struck ship's guns pointed then, degrees from its bow towards starboard (None when not aiming)
            'ty']
CHAT_LIMIT, CHAT_TEXT = 400, 300   # most chat lines kept from one battle, and the longest one

# Damage in the results block is split by weapon ('damage_main_ap', 'received_damage_tpd_deep', ...).
# The scoreboard groups those into a few kinds, by how the weapon's name starts.
DAMAGE_KINDS = (('main_ap', 'ap'), ('main_he', 'he'), ('main_cs', 'sap'), ('atba', 'sec'), ('tpd', 'torp'),
                ('fire', 'fire'), ('flood', 'flood'), ('ram', 'ram'),
                ('tbomb', 'air'), ('bomb', 'air'), ('rocket', 'air'), ('skip', 'air'),
                ('dbomb', 'dc'), ('adbomb', 'dc'))
NOT_WEAPONS = ('airdefense', 'planes_by_plane', 'shields', 'shield')     # 'damage_' fields that are not damage to ships
# These repeat part of a figure already counted: 'damage_bomb_avia' is the share of 'damage_bomb' dropped by
# carrier aircraft, 'damage_dbomb_airsupport' the share of the depth-charge damage that came from an airstrike.
SHARES = ('_avia', '_alt', '_airsupport')
# Damage to aircraft, by continuous fire and by flak bursts ('damage_bombers_bubble'): not damage to a ship.
TO_AIRCRAFT = ('_const', '_bubble')


def damage_kind(weapon: str) -> str:
    """'main_ap' -> 'ap', 'tpd_deep' -> 'torp', 'from_buildings_atba_he' -> 'sec'; anything unlisted is 'other'."""
    if weapon.startswith('from_buildings_'):
        weapon = weapon[len('from_buildings_'):]
    for start, kind in DAMAGE_KINDS:
        if weapon == start or weapon.startswith(start + '_'):
            return kind
    return 'other'


def damage_split(row: dict[str, Any], prefix: str) -> dict[str, int]:
    """{kind: damage} from the fields of `row` (name -> value) that start with `prefix`, zero kinds left out."""
    out: dict[str, float] = {}
    for key, value in row.items():
        if not key.startswith(prefix) or key[len(prefix):] in NOT_WEAPONS or key.endswith(SHARES + TO_AIRCRAFT):
            continue
        if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0:
            kind = damage_kind(key[len(prefix):])
            out[kind] = out.get(kind, 0.0) + float(value)
    return {k: int(round(v)) for k, v in out.items()}


# --------------------------------------------------------------------------
# container
# --------------------------------------------------------------------------
def split_container(data: bytes | bytearray) -> tuple[dict[str, Any], bytes]:
    """-> (meta dict, encrypted payload bytes)"""
    if data[:4] != SIGNATURE:
        raise ValueError('This is not a World of Warships replay file.')
    count = struct.unpack_from('<i', data, 4)[0]
    off, blocks = 8, []
    for _ in range(count):
        size = struct.unpack_from('<i', data, off)[0]
        off += 4
        blocks.append(data[off:off + size])
        off += size
    return json.loads(blocks[0].decode('utf-8')), bytes(data[off:])


def decrypt_payload(payload: bytes | bytearray) -> bytes:
    """Blowfish-ECB with the previous plaintext block XORed in. CLI only; the page does this step in JavaScript."""
    blowfish_mod: Any
    try:
        from Cryptodome.Cipher import Blowfish as _cryptodome_bf
        blowfish_mod = _cryptodome_bf
    except ImportError:
        from Crypto.Cipher import Blowfish as _crypto_bf
        blowfish_mod = _crypto_bf
    cipher = blowfish_mod.new(BLOWFISH_KEY, blowfish_mod.MODE_ECB)
    body = payload[8:]
    body = body[:len(body) - len(body) % 8]
    plain = cipher.decrypt(body)
    out = bytearray(len(plain))
    prev = 0
    for i in range(0, len(plain), 8):
        block = int.from_bytes(plain[i:i + 8], 'little') ^ prev
        prev = block
        out[i:i + 8] = block.to_bytes(8, 'little')
    return bytes(out)


# --------------------------------------------------------------------------
# safe unpickling of roster / damage blobs
# --------------------------------------------------------------------------
class _Inert(object):
    """Stand-in for any class a pickle asks for. Holds data, runs nothing."""
    def __init__(self, *args, **kwargs):
        pass

    def __setstate__(self, state):
        pass

    def __call__(self, *args, **kwargs):
        return self


class _SafeUnpickler(pickle.Unpickler):
    def find_class(self, module, name):
        return _Inert


def safe_loads(blob: bytes | bytearray) -> Any:
    return _SafeUnpickler(io.BytesIO(blob), encoding='bytes').load()


def _merge(old, update):
    merged = dict(old or {})
    merged.update(update)
    return merged


def _text(v):
    if isinstance(v, bytes):
        try:
            return v.decode('utf-8')
        except UnicodeDecodeError:
            return v.decode('latin-1')
    return v


# --------------------------------------------------------------------------
# playing the packet stream
# --------------------------------------------------------------------------
class _Sink(object):
    def __init__(self):
        self.t = 0.0
        self.pos = defaultdict(list)       # entity -> [(t, x, z, yaw)]
        self.mini = defaultdict(list)      # entity -> [(t, x, z, yaw)]  coarse minimap fixes
        self.shots = {}                    # (owner, shotID) -> dict
        self.packs = []                    # (t, owner, salvoID, paramsID, [shotIDs])
        self.kills = {}                    # (owner, shotID) -> (t, hitType, x, z, materialAngle)
        self.torps = {}                    # (owner, shotID) -> torpedo in the water: {'o', 'params', 'v': (vx, vz), 'pts': [(t, x, z)], 'end'}
        self.torp_done = []                # torpedoes whose shot number was used again
        self.deaths = []                   # (t, victim, killer, kind)
        self.chat = []                     # (t, sender's player id, channel, text)
        self.health = defaultdict(list)    # entity -> [(t, hp)]
        self.fire_main = defaultdict(list)
        self.fire_sec = defaultdict(list)
        self.players = {}                  # player id -> dict
        self.results = None
        self.arena = None                  # the game's number of the battle (arenaUniqueId), '' when it gives none
        self.damage = None
        self.avatar = None
        self.created = {}                  # entity -> (x, z) at creation, for objects that never move
        self.props: dict[str, defaultdict[int, list[tuple[float, Any]]]] = {
            'ruddersAngle': defaultdict(list), 'serverSpeedRaw': defaultdict(list), 'speedSignDir': defaultdict(list),
        }
        # format 7: the state of the battle over time, for the scoreboard extras and the map
        self.score = []                    # (t, team, score)
        self.stage = []                    # (t, battleStage); 0 once the battle is running
        self.clock = []                    # (t, timeLeft) while the battle runs, thinned
        self.caps = defaultdict(list)      # zone entity -> [(t, owner team, invader team, progress, has invaders, both inside)]
        self.smoke = {}                    # smoke entity -> {'r': radius, 's': [(t, [(x, z)])], 'end': t}
        self.planes = {}                   # squadron id -> {'team', 'params', 'pts': [(t, x, z)], 'end'}
        self.planes_done = []
        self.cons = []                     # (t, ship, consumable type id, seconds it works for)
        self.charges = {}                  # ship -> {consumable type id: number carried}
        self.series: dict[str, defaultdict[int, list[tuple[float, int]]]] = {
            'visibilityFlags': defaultdict(list), 'targetLocalPos': defaultdict(list), 'burningFlags': defaultdict(list),
        }
        self.seen_damage = defaultdict(float)   # attacker ship -> damage the recorder's client saw it do
        self.seen_hits = defaultdict(list)      # (attacker ship, victim ship) -> [(t, damage)]
        self.ended = None                       # replay time the battle was seen to end
        self.conn = defaultdict(list)      # player id -> [(t, connected)]
        self.warnings: list[str] = []

    def warn(self, context: str, exc: BaseException) -> None:
        msg = '%s: %s: %s' % (context, type(exc).__name__, exc)
        if len(self.warnings) < 50:
            self.warnings.append(msg)
        logger.warning(msg)


def _load_py(path: str, name: str) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ImportError('Cannot load %s from %s' % (name, path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


_SHIPS_CACHE: dict[str, dict[str, list[Any]]] = {}


def distill_ships(game_params_path: str) -> dict[str, list[Any]]:
    """{ship id: [index, tier, species]} from a replays_unpack game_params.py"""
    by_id = _load_py(game_params_path, 'decklog_gp').BY_ID
    return {str(k): [v.get('index', ''), v.get('level') or 0, (v.get('typeinfo') or {}).get('species') or '']
            for k, v in by_id.items() if (v.get('typeinfo') or {}).get('type') == 'Ship'}


def distill_names(game_params_path: str) -> dict[str, str]:
    """{achievement id: name as the game's data spells it, e.g. 'FIRST_BLOOD'} from a replays_unpack game_params.py"""
    by_id = _load_py(game_params_path, 'decklog_gp').BY_ID
    return {str(k): v.get('uiName') or v.get('name') or ''
            for k, v in by_id.items() if (v.get('typeinfo') or {}).get('type') == 'Achievement'}


_NAMES_CACHE: dict[str, dict[str, str]] = {}
_ITEMS_CACHE: dict[str, dict[str, list[Any]]] = {}


def distill_items(game_params_path: str) -> dict[str, list[Any]]:
    """{id: [index, kind, slot]} for upgrades ('M', with the slot they fit) and consumables ('A', slot -1),
    from a replays_unpack game_params.py"""
    by_id = _load_py(game_params_path, 'decklog_gp').BY_ID
    out: dict[str, list[Any]] = {}
    for k, v in by_id.items():
        info = v.get('typeinfo') or {}
        info_type = str(info.get('type') or '')
        kind = {'Modernization': 'M', 'Ability': 'A'}.get(info_type) or ('F' if info_type == 'Exterior' and info.get('species') == 'Flags' else None)
        if kind:
            slot = v.get('slot')
            out[str(k)] = [v.get('index') or v.get('name') or '', kind, slot if isinstance(slot, int) and kind == 'M' else -1]
    return out


def _items_table(vdir: str) -> dict[str, list[Any]]:
    if vdir not in _ITEMS_CACHE:
        table: dict[str, list[Any]] = {}
        try:
            js = os.path.join(vdir, 'items.json')
            if os.path.isfile(js):
                with open(js, encoding='utf-8') as f:
                    table = json.load(f)
            elif os.path.isfile(os.path.join(vdir, 'game_params.py')):
                table = distill_items(os.path.join(vdir, 'game_params.py'))
        except (OSError, json.JSONDecodeError, ValueError, TypeError, AttributeError, ImportError) as exc:
            logger.warning('failed to load items table from %s: %s', vdir, exc)
            table = {}
        _ITEMS_CACHE[vdir] = table
    return _ITEMS_CACHE[vdir]


def ship_build(raw: Any, items: dict[str, list[Any]]) -> dict[str, list[str]] | None:
    """Upgrades and consumables from a player's ship configuration: little-endian 32-bit numbers,
    [1, ship, length, hull parts: count then ids, a second counted list, upgrades: slot count, then for each slot the upgrade
    fitted (0: empty), a count and that many upgrades the slot could take, ...]. Consumables are every
    consumable id after the upgrades. -> {'up': [name per slot, '' when empty], 'co': [names]}, or None
    when the layout is not the expected one."""
    if not isinstance(raw, (bytes, bytearray)) or len(raw) < 20 or not items:
        return None
    n = len(raw) // 4
    vals = struct.unpack('<%dI' % n, bytes(raw[:n * 4]))
    upgrade = lambda v: (items.get(str(v)) or ['', '', -1])[1] == 'M'
    p = 4 + vals[3]
    if p >= n:
        return None
    p += 1 + vals[p]
    if p >= n or not 0 < vals[p] <= 8:
        return None
    slots = vals[p]
    ups: list[str] = []
    p += 1
    for _ in range(slots):
        if p + 1 >= n:
            return None
        fitted, count = vals[p], vals[p + 1]
        if count > 12 or p + 2 + count > n or (fitted and not upgrade(fitted)) or not all(upgrade(v) for v in vals[p + 2:p + 2 + count]):
            return None
        ups.append(items[str(fitted)][0] if fitted else '')
        p += 2 + count
    cons: list[str] = []
    flags: list[str] = []
    for v in vals[p:]:
        it = items.get(str(v))
        if it and it[1] == 'A' and it[0] not in cons:
            cons.append(it[0])
        elif it and it[1] == 'F' and it[0] not in flags:
            flags.append(it[0])
    out: dict[str, list[str]] = {'up': ups, 'co': cons}
    if flags:
        out['sg'] = flags                       # signal flags (format 7)
    return out


def _names_table(vdir: str) -> dict[str, str]:
    if vdir not in _NAMES_CACHE:
        table: dict[str, str] = {}
        try:
            js = os.path.join(vdir, 'achievements.json')
            if os.path.isfile(js):
                with open(js, encoding='utf-8') as f:
                    table = json.load(f)
            elif os.path.isfile(os.path.join(vdir, 'game_params.py')):
                table = distill_names(os.path.join(vdir, 'game_params.py'))
        except (OSError, json.JSONDecodeError, ValueError, TypeError, AttributeError, ImportError) as exc:
            logger.warning('failed to load names table from %s: %s', vdir, exc)
            table = {}
        _NAMES_CACHE[vdir] = table
    return _NAMES_CACHE[vdir]


def _ships_table(vdir: str) -> dict[str, list[Any]]:
    if vdir not in _SHIPS_CACHE:
        table: dict[str, list[Any]] = {}
        try:
            js = os.path.join(vdir, 'ships.json')
            if os.path.isfile(js):
                with open(js, encoding='utf-8') as f:
                    table = json.load(f)
            elif os.path.isfile(os.path.join(vdir, 'game_params.py')):
                table = distill_ships(os.path.join(vdir, 'game_params.py'))
        except (OSError, json.JSONDecodeError, ValueError, TypeError, AttributeError, ImportError) as exc:
            logger.warning('failed to load ships table from %s: %s', vdir, exc)
            table = {}
        _SHIPS_CACHE[vdir] = table
    return _SHIPS_CACHE[vdir]


def _version_dir(version):
    from replay_unpack.clients.wows import helper
    base = os.path.join(helper.BASE_DIR, 'versions')
    for n in (4, 3):
        d = os.path.join(base, '_'.join(version[:n]))
        if os.path.isdir(os.path.join(d, 'scripts')):
            return d
    raise RuntimeError('Game version %s is not supported by the bundled parser data yet.' % '.'.join(version[:3]))


def _make_prop_handler(sink: _Sink, name: str) -> Any:
    def _on_prop(entity: Any, value: Any, *_rest: Any) -> None:
        sink.props[name][entity.id].append((sink.t, value))
    return _on_prop


def _subscribe_stream_events(entity_cls: Any, consts: Any, sink: _Sink) -> None:
    """Register replay packet method and property listeners onto replays_unpack's Entity class."""
    entity_cls._methods_subscriptions.clear()
    entity_cls._properties_subscriptions.clear()
    entity_cls._nested_properties_subscription.clear()

    maps = {1: consts.id_property_map, 2: getattr(consts, 'id_property_map_bots', consts.id_property_map)}

    def roster(blob: Any, kind: int) -> None:
        if not blob:
            return
        for entry in safe_loads(blob):
            d: dict[str, Any] = {}
            for key, value in entry:
                name = maps[kind].get(key)
                if name in ('accountDBID', 'avatarId', 'clanTag', 'id', 'maxHealth', 'name', 'prebattleId', 'shipId', 'shipParamsId', 'teamId', 'realm',
                            'clanColor', 'isHidden', 'isConnected', 'isAbuser'):
                    d[name] = _text(value)
                elif name == 'shipConfigDump' and isinstance(value, bytes):
                    d[name] = value
            if 'id' in d:
                d['bot'] = kind == 2
                if 'isConnected' in d:
                    log, on = sink.conn[d['id']], 1 if d['isConnected'] else 0
                    if not log or log[-1][1] != on:
                        log.append((sink.t, on))
                sink.players.setdefault(d['id'], {}).update(d)

    # Methods arrive with positional or named arguments depending on the definition file.
    def arg(args: tuple[Any, ...], kwargs: dict[str, Any], name: str, index: int) -> Any:
        if name in kwargs:
            return kwargs[name]
        vals = list(args) + list(kwargs.values())
        return vals[index] if len(vals) > index else None

    def on_arena(_avatar: Any, *a: Any, **kw: Any) -> None:
        if sink.arena is None:
            num = arg(a, kw, 'arenaUniqueId', 0)
            sink.arena = str(num) if isinstance(num, int) and num else ''
        roster(arg(a, kw, 'playersStates', 3), 1)
        roster(arg(a, kw, 'botsStates', 4), 2)

    def on_roster(_avatar: Any, *a: Any, **kw: Any) -> None:
        roster(arg(a, kw, 'playersData', 0), 1)
        roster(arg(a, kw, 'botsData', 1), 2)

    def on_shots(_avatar: Any, *a: Any, **kw: Any) -> None:
        packs = arg(a, kw, 'shots', 0) or []
        t = sink.t
        for pack in packs:
            owner, ids = pack['ownerID'], []
            for s in pack['shots']:
                ids.append(s['shotID'])
                sink.shots[(owner, s['shotID'])] = (t, s['pos'][0], s['pos'][2], s['tarPos'][0], s['tarPos'][2], s['serverTimeLeft'], s.get('speed') or 0.0, s['pos'][1])
            sink.packs.append((t, owner, pack['salvoID'], pack['paramsID'], ids))

    # Torpedoes: 'dir' is the velocity in world units a second. Later packets give new positions
    # for the ones that change course (homing and course-changing torpedoes).
    def on_torpedoes(_avatar: Any, *a: Any, **kw: Any) -> None:
        t = sink.t
        for pack in arg(a, kw, 'torpedoes', 0) or []:
            owner = pack['ownerID']
            for tp in pack['torpedoes']:
                key = (owner, tp['shotID'])
                if key in sink.torps:
                    sink.torp_done.append(sink.torps.pop(key))
                sink.torps[key] = {'o': owner, 'params': pack['paramsID'], 'v': (tp['dir'][0], tp['dir'][2]),
                                   'pts': [(t, tp['pos'][0], tp['pos'][2])], 'end': None}

    def on_torpedo_fix(_avatar: Any, *a: Any, **kw: Any) -> None:
        tp = sink.torps.get((arg(a, kw, 'ownerID', 0), arg(a, kw, 'shotID', 1)))
        pos = arg(a, kw, 'serverPos', 2)
        try:
            if tp is not None and tp['end'] is None:
                tp['pts'].append((sink.t, float(pos[0]), float(pos[2])))
        except (TypeError, ValueError, IndexError):
            pass

    def on_kills(_entity: Any, *a: Any, **kw: Any) -> None:
        packs = arg(a, kw, 'kills', 0) or []
        t = sink.t
        for pack in packs:
            for k in pack['kills']:
                tp = sink.torps.get((pack['ownerID'], k['shotID']))
                if tp is not None and tp['end'] is None:        # shells and torpedoes of one ship share a numbering
                    shell = sink.shots.get((pack['ownerID'], k['shotID']))
                    if shell is None or shell[0] < tp['pts'][0][0]:
                        tp['end'] = (t, pack['hitType'], k['pos'][0], k['pos'][2])
                        continue
                tbi = k.get('terminalBallisticsInfo')
                angle = tbi.get('materialAngle') if isinstance(tbi, dict) else None
                vel, det = None, None
                try:
                    if isinstance(tbi, dict):
                        v = tbi.get('velocity')
                        vel = (float(v[0]), float(v[1]), float(v[2])) if v is not None else None
                        det = 1 if tbi.get('detonatorActivated') else 0
                except (TypeError, ValueError, IndexError):
                    vel = None
                sink.kills[(pack['ownerID'], k['shotID'])] = (t, pack['hitType'], k['pos'][0], k['pos'][2], angle, k['pos'][1], vel, det)

    def on_death(_avatar: Any, *a: Any, **kw: Any) -> None:
        sink.deaths.append((sink.t, arg(a, kw, 'killedVehicleId', 0), arg(a, kw, 'fraggerVehicleId', 1), arg(a, kw, 'typeDeath', 2)))

    def on_chat(_avatar: Any, *a: Any, **kw: Any) -> None:
        text = arg(a, kw, 'message', 2)
        if isinstance(text, (str, bytes)) and len(sink.chat) < CHAT_LIMIT:
            sink.chat.append((sink.t, arg(a, kw, 'playerId', 0), _text(arg(a, kw, 'namespace', 1)) or '', (_text(text) or '')[:CHAT_TEXT]))

    def on_minimap(_avatar: Any, *a: Any, **kw: Any) -> None:
        t = sink.t
        for e in arg(a, kw, 'shipsMinimapDiff', 0) or []:
            v = e['packedData']
            x = (v & 2047) / 2047.0 * 5000.0 - 2500.0
            z = ((v >> 11) & 2047) / 2047.0 * 5000.0 - 2500.0
            yaw = ((v >> 22) & 255) / 255.0 * 2 * math.pi - math.pi
            if x > -2499.0 or z > -2499.0:
                sink.mini[e['vehicleID']].append((t, x, z, yaw))

    def on_damage_stat(_avatar: Any, *a: Any, **kw: Any) -> None:
        try:
            update = safe_loads(arg(a, kw, 'blob', 0))
            if isinstance(update, dict):
                sink.damage = _merge(sink.damage, update)
        except (pickle.UnpicklingError, EOFError, ValueError, TypeError, AttributeError) as exc:
            sink.warn('on_damage_stat', exc)

    def on_health(entity: Any, value: Any, *_rest: Any) -> None:
        try:
            sink.health[entity.id].append((sink.t, float(value)))
        except (TypeError, ValueError):
            pass

    # ---- format 7 -----------------------------------------------------------------
    def series(name: str, gap: float) -> Any:
        store = sink.series[name]

        def on_value(entity: Any, value: Any, *_rest: Any) -> None:
            log = store[entity.id]
            if not isinstance(value, int) or (log and log[-1][1] == value):
                return
            if log and gap and sink.t - log[-1][0] < gap:
                log[-1] = (log[-1][0], value)
            else:
                log.append((sink.t, value))
        return on_value

    def on_stage(_entity: Any, value: Any, *_rest: Any) -> None:
        sink.stage.append((sink.t, value))

    def on_clock(_entity: Any, value: Any, *_rest: Any) -> None:
        if isinstance(value, int) and (not sink.clock or sink.t - sink.clock[-1][0] >= 20.0):
            sink.clock.append((sink.t, value))

    def on_score(_entity: Any, obj: Any, *_rest: Any) -> None:
        try:
            if isinstance(obj, dict) and 'teamId' in obj:
                sink.score.append((sink.t, int(obj['teamId']), int(obj['score'])))
        except (TypeError, ValueError, KeyError):
            pass

    def cap_state(entity: Any) -> None:
        client = entity.properties.get('client', {})
        logic = (client.get('componentsState') or {}).get('captureLogic') or {}
        try:
            row = (sink.t, int(client.get('teamId', -1)), int(logic.get('invaderTeam', -1)), round(float(logic.get('progress') or 0.0), 3),
                   1 if logic.get('hasInvaders') else 0, 1 if logic.get('bothInside') else 0)
        except (TypeError, ValueError):
            return
        log = sink.caps[entity.id]
        if log and log[-1][1:] == row[1:]:
            return
        if log and sink.t - log[-1][0] < 1.0 and log[-1][1:3] == row[1:3] and log[-1][4:] == row[4:]:
            log[-1] = (log[-1][0],) + row[1:]                   # progress ticks several times a second
        else:
            log.append(row)

    def on_cap(entity: Any, *_rest: Any) -> None:
        cap_state(entity)

    def smoke_state(entity: Any, *_rest: Any) -> None:
        client = entity.properties.get('client', {})
        try:
            pts = [(round(float(p[0])), round(float(p[2]))) for p in client.get('points') or []]
            radius = float(client.get('bcRadius') or client.get('radius') or 0.0)
        except (TypeError, ValueError, IndexError):
            return
        rec = sink.smoke.setdefault(entity.id, {'r': 0.0, 's': [], 'end': None})
        rec['r'] = max(rec['r'], radius)
        if not rec['s'] or rec['s'][-1][1] != pts:
            rec['s'].append((sink.t, pts))

    def on_squadron_add(_avatar: Any, *a: Any, **kw: Any) -> None:
        sid, pos = arg(a, kw, 'planeID', 0), arg(a, kw, 'position', 3)
        try:
            old = sink.planes.pop(sid, None)
            if old:
                sink.planes_done.append(old)
            sink.planes[sid] = {'id': sid, 'team': arg(a, kw, 'teamID', 1), 'params': arg(a, kw, 'paramsID', 2), 'pts': [(sink.t, float(pos[0]), float(pos[1]))], 'end': None}
        except (TypeError, ValueError, IndexError):
            pass

    def on_squadron_move(_avatar: Any, *a: Any, **kw: Any) -> None:
        sq, pos = sink.planes.get(arg(a, kw, 'planeID', 0)), arg(a, kw, 'position', 1)
        try:
            if sq is not None:
                sq['pts'].append((sink.t, float(pos[0]), float(pos[1])))
        except (TypeError, ValueError, IndexError):
            pass

    def on_squadron_gone(_avatar: Any, *a: Any, **kw: Any) -> None:
        sq = sink.planes.pop(arg(a, kw, 'planeID', 0), None)
        if sq is not None:
            sq['end'] = sink.t
            sink.planes_done.append(sq)

    def on_consumable(entity: Any, *a: Any, **kw: Any) -> None:
        params, left = arg(a, kw, 'consumableUsageParams', 0), arg(a, kw, 'workTimeLeft', 1)
        try:
            if isinstance(params, (bytes, bytearray)) and len(params) >= 2 and len(sink.cons) < 4000:
                sink.cons.append((sink.t, entity.id, params[1], float(left or 0.0)))
        except (TypeError, ValueError):
            pass

    def on_charges(entity: Any, *a: Any, **kw: Any) -> None:
        if entity.id in sink.charges:
            return                                      # the first one is the load-out; later ones are mid-battle states
        try:
            state = safe_loads(arg(a, kw, 'dump', 0))
            got = {}
            for cid, body in (state.get(b'consumablesDict') or state.get('consumablesDict') or []):
                life = body.get(b'lifecycleDump') or body.get('lifecycleDump') or {}
                ctx = life.get(b'contextDump') or life.get('contextDump') or {}
                n = ctx.get(b'numConsumables', ctx.get('numConsumables'))
                if isinstance(cid, int) and isinstance(n, int):
                    got[cid] = n
            sink.charges[entity.id] = got
        except (pickle.UnpicklingError, EOFError, ValueError, TypeError, KeyError, AttributeError) as exc:
            sink.warn('on_charges', exc)

    def on_seen_damage(vehicle: Any, *a: Any, **kw: Any) -> None:
        try:
            for d in arg(a, kw, 'damages', 0) or []:
                sink.seen_damage[d['vehicleID']] += float(d['damage'])
                sink.seen_hits[(d['vehicleID'], vehicle.id)].append((sink.t, float(d['damage'])))
        except (TypeError, ValueError, KeyError):
            pass

    sub = entity_cls.subscribe_method_call
    sub('Avatar', 'receive_addMinimapSquadron', on_squadron_add)
    sub('Avatar', 'receive_updateMinimapSquadron', on_squadron_move)
    sub('Avatar', 'receive_removeMinimapSquadron', on_squadron_gone)
    sub('Vehicle', 'onConsumableUsed', on_consumable)
    sub('Vehicle', 'setConsumables', on_charges)
    sub('Vehicle', 'receiveDamagesOnShip', on_seen_damage)
    sub('Avatar', 'onBattleEnd', lambda *a, **kw: setattr(sink, 'ended', sink.t))
    entity_cls.subscribe_property_change('BattleLogic', 'battleResult', lambda *a, **kw: setattr(sink, 'ended', sink.t) if sink.ended is None and sink.t > 0 else None)
    entity_cls.subscribe_property_change('Vehicle', 'visibilityFlags', series('visibilityFlags', 0))
    entity_cls.subscribe_property_change('Vehicle', 'burningFlags', series('burningFlags', 0))
    entity_cls.subscribe_property_change('Vehicle', 'targetLocalPos', series('targetLocalPos', 1.0))
    entity_cls.subscribe_property_change('BattleLogic', 'battleStage', on_stage)
    entity_cls.subscribe_property_change('BattleLogic', 'timeLeft', on_clock)
    entity_cls.subscribe_nested_property_change('BattleLogic', 'state.missions.teamsScore', on_score)
    entity_cls.subscribe_property_change('InteractiveZone', 'teamId', on_cap)
    entity_cls.subscribe_property_change('InteractiveZone', 'componentsState', on_cap)
    entity_cls.subscribe_nested_property_change('InteractiveZone', 'componentsState.captureLogic', on_cap)
    for prop in ('points', 'radius', 'bcRadius'):
        entity_cls.subscribe_property_change('SmokeScreen', prop, smoke_state)
    entity_cls.subscribe_nested_property_change('SmokeScreen', 'points', smoke_state)
    sub('Avatar', 'onArenaStateReceived', on_arena)
    sub('Avatar', 'onGameRoomStateChanged', on_roster)
    sub('Avatar', 'onNewPlayerSpawnedInBattle', on_roster)
    sub('Avatar', 'receiveArtilleryShots', on_shots)
    sub('Avatar', 'receiveTorpedoes', on_torpedoes)
    sub('Avatar', 'receiveTorpedoSynchronization', on_torpedo_fix)
    sub('Avatar', 'receiveTorpedoDirection', on_torpedo_fix)
    sub('Avatar', 'receiveTorpedoManeuverEnd', on_torpedo_fix)
    sub('Avatar', 'receiveShotKills', on_kills)
    sub('Vehicle', 'receiveShotKills', on_kills)
    sub('Avatar', 'receiveVehicleDeath', on_death)
    sub('Avatar', 'onChatMessage', on_chat)
    sub('Avatar', 'updateMinimapVisionInfo', on_minimap)
    sub('Avatar', 'receiveDamageStat', on_damage_stat)
    sub('Vehicle', 'shootOnClient', lambda e, *a: sink.fire_main[e.id].append(sink.t))
    sub('Vehicle', 'shootATBAGuns', lambda e, *a: sink.fire_sec[e.id].append(sink.t))
    entity_cls.subscribe_property_change('Vehicle', 'health', on_health)
    for prop in sink.props:
        entity_cls.subscribe_property_change('Vehicle', prop, _make_prop_handler(sink, prop))


def _play(version: list[str], stream: bytes, sink: _Sink) -> tuple[Any, Any, str]:
    from replay_unpack.clients import wows
    from replay_unpack.clients.wows.network.packets import Position, PlayerPosition, BattleStats, EntityCreate
    from replay_unpack.core import IBattleController
    from replay_unpack.core.entity import Entity

    vdir = _version_dir(version)
    consts = _load_py(os.path.join(vdir, 'constants.py'), 'decklog_constants_' + os.path.basename(vdir))

    class Controller(IBattleController):
        def __init__(self) -> None:
            self._entities: dict[int, Any] = {}
            self._map: Any = None

        @property
        def entities(self) -> dict[int, Any]:
            return self._entities

        def create_entity(self, entity: Any) -> None:
            self._entities[entity.id] = entity

        def destroy_entity(self, entity: Any) -> None:
            self._entities.pop(entity.id, None)
            if entity.id in sink.smoke and sink.smoke[entity.id]['end'] is None:
                sink.smoke[entity.id]['end'] = sink.t

        def on_player_enter_world(self, entity_id: int) -> None:
            sink.avatar = entity_id

        @property
        def map(self) -> Any:
            return self._map

        @map.setter
        def map(self, value: Any) -> None:
            self._map = value

        def get_info(self) -> dict[str, Any]:
            return {}

    class Player(wows.ReplayPlayer):
        def _get_controller(self, _ver: Any) -> Controller:
            return Controller()

        def _get_packets_mapping(self, ver: Any) -> dict[int, Any]:
            m = dict(super(Player, self)._get_packets_mapping(ver))
            if m.get(0x22) is BattleStats:     # 12.6+ numbering: own-ship position moved to 0x2c
                m.pop(0x2b, None)
                m[0x2c] = PlayerPosition
            return m

        def _process_packet(self, time: float, packet: Any) -> None:
            sink.t = time
            if isinstance(packet, Position):
                p = packet.position
                sink.pos[packet.entityId].append((time, p.x, p.z, packet.yaw))
            elif isinstance(packet, PlayerPosition):
                if packet.entityId2 == 0 and packet.entityId1:
                    p = packet.position
                    sink.pos[packet.entityId1].append((time, p.x, p.z, packet.yaw))
                return
            elif isinstance(packet, BattleStats):
                sink.results = packet.serverData
                return
            elif isinstance(packet, EntityCreate):
                sink.created[packet.entityID] = (packet.position.x, packet.position.z)
            super(Player, self)._process_packet(time, packet)

    _subscribe_stream_events(Entity, consts, sink)
    player = Player(version)
    player.play(stream, strict_mode=False)
    return player._battle_controller, consts, vdir


# --------------------------------------------------------------------------
# geometry helpers
# --------------------------------------------------------------------------
def _wrap(a):
    return (a + math.pi) % (2 * math.pi) - math.pi


class _Track(object):
    """Position lookup for one ship: precise fixes, with coarse minimap fixes filling the gaps."""

    def __init__(self, fine, coarse):
        fine.sort()
        self.fine = fine
        merged = list(fine)
        if coarse:
            ft = [p[0] for p in fine]
            for p in coarse:
                i = bisect.bisect_left(ft, p[0])
                near = min((abs(ft[j] - p[0]) for j in (i - 1, i) if 0 <= j < len(ft)), default=1e9)
                if near > 3.0:
                    merged.append(p)
            merged.sort()
        self.all = merged
        self._ft = [p[0] for p in fine]
        self._at = [p[0] for p in merged]

    @staticmethod
    def _interp(arr, times, t, gap):
        if not arr:
            return None
        i = bisect.bisect_left(times, t)
        if i == 0:
            return arr[0] if arr[0][0] - t <= gap else None
        if i >= len(arr):
            return arr[-1] if t - arr[-1][0] <= gap else None
        p, q = arr[i - 1], arr[i]
        if q[0] - p[0] > 2 * gap:
            if t - p[0] <= gap:
                return p
            return q if q[0] - t <= gap else None
        f = (t - p[0]) / (q[0] - p[0]) if q[0] > p[0] else 0.0
        return (t, p[1] + f * (q[1] - p[1]), p[2] + f * (q[2] - p[2]), p[3] + f * _wrap(q[3] - p[3]))

    def precise(self, t, gap=2.5):
        return self._interp(self.fine, self._ft, t, gap)

    def any(self, t, gap=6.0):
        return self._interp(self.all, self._at, t, gap)

    def speed(self, t):
        a, b = self.precise(t - 2.0, 3.0), self.precise(t + 2.0, 3.0)
        if not a or not b or b[0] - a[0] < 1.0:
            return None
        return math.hypot(b[1] - a[1], b[2] - a[2]) / (b[0] - a[0])


def _step(series, t, default=None):
    """Value of a property that holds until its next update."""
    if not series:
        return default
    i = bisect.bisect_right(series, (t, float('inf'))) - 1
    return series[i][1] if i >= 0 else default


def target_state(track, props, e, t0):
    """What an observer could know about a ship at the moment the guns fire: nothing after t0 is used."""
    p, q = track.precise(t0, 1.5), track.precise(t0 - 2.0, 1.5)
    if not p or not q or p[0] - q[0] < 1.0:
        return None
    dt = p[0] - q[0]
    vx, vz = (p[1] - q[1]) / dt, (p[2] - q[2]) / dt
    moved = math.hypot(vx, vz)
    raw, raw_before = _step(props['serverSpeedRaw'].get(e), t0), _step(props['serverSpeedRaw'].get(e), t0 - 2.0)
    kn = raw / SPEED_RAW if raw is not None else moved / KNOT
    acc = (kn - raw_before / SPEED_RAW) / 2.0 if raw is not None and raw_before is not None else 0.0
    astern = (_step(props['speedSignDir'].get(e), t0, 1) or 1) < 0
    course = math.atan2(vx, vz) if moved > 0.3 else (p[3] + math.pi if astern else p[3])
    return {'x': p[1], 'z': p[2], 'yaw': p[3], 'course': course, 'kn': kn, 'acc': acc,
            'omega': _wrap(p[3] - q[3]) / dt, 'rud': _step(props['ruddersAngle'].get(e), t0, 0.0) or 0.0}


def predict_travel(state, seconds, turning):
    """Where the ship ends up after `seconds`. Straight: course and speed held. Turning: its turn rate held,
    and its change of speed for the first three seconds. Tested against real replays, steering this by the
    commanded rudder instead of the observed turn rate was less accurate, so the rudder is reported but not used."""
    x, z, c, kn, w = state['x'], state['z'], state['course'], state['kn'], state['omega']
    if not turning:
        d = kn * KNOT * seconds
        return x + d * math.sin(c), z + d * math.cos(c)
    t = 0.0
    while t < seconds - 1e-9:
        h = min(0.1, seconds - t)
        if t < 3.0:
            kn = max(0.0, kn + state['acc'] * h)
        x += kn * KNOT * math.sin(c) * h
        z += kn * KNOT * math.cos(c) * h
        c += w * h
        t += h
    return x, z


# --------------------------------------------------------------------------
# analysis
# --------------------------------------------------------------------------
def ap_shell_types(shot_params, kills):
    """The shell types (paramsID) that are armour-piercing: those whose hits on ships, from every ship firing
    them, mostly end in an AP outcome. One such hit is not enough, because a high-explosive shell now and
    then reports outcome 0 too. shot_params: (owner, shotID) -> paramsID; kills: (owner, shotID) -> (t, hitType, ...)."""
    outcomes: dict[Any, list[int]] = defaultdict(lambda: [0, 0])
    for key, k in kills.items():
        if k[1] >> 5 == HIT_ENTITY and key in shot_params:
            outcomes[shot_params[key]][1 if (k[1] & 31) in AP_OUTCOMES else 0] += 1
    return {p for p, v in outcomes.items() if v[1] > v[0]}


def thin_path(pts, tol=0.5):
    """[(t, x, z)] with the points left out that a straight run at steady speed between their
    neighbours already gives to within `tol` world units."""
    if len(pts) < 3:
        return list(pts)
    keep, stack = {0, len(pts) - 1}, [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (ta, xa, za), (tb, xb, zb) = pts[a], pts[b]
        worst, at = tol, None
        for i in range(a + 1, b):
            f = (pts[i][0] - ta) / (tb - ta) if tb > ta else 0.0
            d = math.hypot(pts[i][1] - (xa + (xb - xa) * f), pts[i][2] - (za + (zb - za) * f))
            if d > worst:
                worst, at = d, i
        if at is not None:
            keep.add(at)
            stack += [(a, at), (at, b)]
    return [pts[i] for i in sorted(keep)]


def torpedo_path(tp, run_limit, t_end):
    """One torpedo's run as (kind, [(t, x, z)]): its fixes in time order, then where it ended.
    kind: 3 struck a ship, 2 ran into land, 0 ran out of range or was lost from view. A torpedo
    with no recorded end keeps its last heading up to run_limit (world units from launch; None:
    ten more seconds), and never past the end of the battle."""
    pts: list[tuple[float, float, float]] = []
    for p in tp['pts']:
        if not pts or p[0] > pts[-1][0]:
            pts.append(p)
        elif p[0] == pts[-1][0]:
            pts[-1] = p if len(pts) > 1 else pts[-1]
    speed = math.hypot(tp['v'][0], tp['v'][1])
    end, kind = tp.get('end'), 0
    if end:
        kind = end[1] >> 5
        pts.append((max(end[0], pts[-1][0] + 0.1), end[2], end[3]))
    elif speed > 0.01:
        ux, uz = tp['v'][0] / speed, tp['v'][1] / speed
        if len(pts) > 1:
            dx, dz = pts[-1][1] - pts[-2][1], pts[-1][2] - pts[-2][2]
            if math.hypot(dx, dz) > 1.0:
                ux, uz = dx / math.hypot(dx, dz), dz / math.hypot(dx, dz)
        run = sum(math.hypot(b[1] - a[1], b[2] - a[2]) for a, b in zip(pts, pts[1:], strict=False))
        left = speed * 10.0 if run_limit is None else max(0.0, run_limit - run)
        dt = min(left / speed, t_end - pts[-1][0])
        if dt > 0.1:
            pts.append((pts[-1][0] + dt, pts[-1][1] + ux * speed * dt, pts[-1][2] + uz * speed * dt))
    return (kind if kind in (2, 3) else 0), thin_path(pts)


class WrongDefinitions(ValueError):
    """The battle did not come out as its own header says: the definitions are not those of its game version."""


def check_roster(meta, players):
    """Refuse a battle whose ships are not the ones its header names.

    The header is plain JSON, so it is right whatever the definitions are. The parser says nothing when they are wrong:
    it passes over what it cannot read, and the battle comes out with nobody in it (worker.mjs knows this error by name).
    In every real replay tried, each ship of the header was read.
    """
    head = {(v.get('name'), v.get('shipId')) for v in meta.get('vehicles') or [] if isinstance(v, dict)}
    read = len(head & {(p['name'], p['ship']) for p in players})
    if not players or read * 2 < len(head):
        raise WrongDefinitions('%d of the %d ships in the header were read' % (read, len(head)))


# The results screen comes as rows of bare values, named by position with these lists of the parser data's constants.py
# (the public row's interactions and the private row's economics inside them). A list out of step with its row names
# every value after the gap wrongly, and nothing else would show it.
RESULT_TABLES = (('playersPublicInfo', 'CLIENT_PUBLIC_RESULTS'), ('commonList', 'COMMON_RESULTS'), ('privateDataList', 'PLAYER_PRIVATE_RESULTS'))
INNER_TABLES = (('CLIENT_PUBLIC_RESULTS', 'interactions', 'CLIENT_VEH_INTERACTION_DETAILS'), ('PLAYER_PRIVATE_RESULTS', 'init_economics', 'INIT_ECONOMICS'),
                ('PLAYER_PRIVATE_RESULTS', 'common_economics', 'COMMON_ECONOMICS'), ('PLAYER_PRIVATE_RESULTS', 'subtotal_economics', 'SUBTOTAL_ECONOMICS'))


def check_results(consts, results):
    """Refuse a battle whose results rows are not as long as the parser data's names for them.

    In every replay tried (game 15.4 and 15.11) each row has exactly as many values as its list has names, so any other
    length means the parser data is not that of the game version. A list the parser data does not have at all is not
    read either (games 15.0 and 15.1), and is passed over.
    """
    if not isinstance(results, dict):
        return
    rows = {}
    for key, table in RESULT_TABLES:
        value = results.get(key)
        got = [r for r in value.values() if isinstance(r, list)] if key == 'playersPublicInfo' and isinstance(value, dict) else [value] if isinstance(value, list) else []
        rows[table] = got
    for outer, field, table in INNER_TABLES:
        names = list(getattr(consts, outer, ()) or ())
        if field not in names:
            continue
        at, inner = names.index(field), []
        for row in rows.get(outer, ()):
            value = row[at] if at < len(row) else None
            inner += [v for v in value.values() if isinstance(v, list)] if isinstance(value, dict) else [value] if isinstance(value, list) else []
        rows[table] = inner
    for table, got in rows.items():
        want = len(getattr(consts, table, ()) or ())
        bad = sorted({len(r) for r in got if len(r) != want})
        if want and bad:
            raise WrongDefinitions('the results have %s values where the parser data names %d (%s)' % (' or '.join(map(str, bad)), want, table))


# The kill feed is checked against the results in the kinds of battle it was measured on: in 228 Random and Co-op battles of
# one player (3,788 rows of battles seen to the end, 1,766 of battles left early) no player's results gave fewer kills than
# the feed shows them making, and in a battle seen to the end never more.
KILLS_CHECKED = ('pvp', 'pve')


def check_evidence(mode, players, deaths, me, ended, counted, said, won):
    """Refuse a battle whose results screen disagrees with what the replay itself recorded of the same figures.

    Parser data with two result names swapped has rows of the right length (check_results cannot see it) and puts one
    figure in the place of another. Three figures have a record of their own in the replay: the kills (the kill feed), the
    recorder's damage (their client's counter, counted) and the winner (as the battle announced it, said; won is the
    results screen's). The tolerances are wide: only a figure read from the wrong place is refused, never a battle the
    game counted a little differently. In 30 battles the results gave the recorder's damage between the counter and 1.5%
    above it when the battle was seen to the end, up to 34% above when the recorder left (fires and floods burn on), and
    the same winner in all 21 that announced one. Swapping two names in the parser data of those battles, every battle with
    results was refused for kills against the team's kills or against shots fired, and for damage against experience; for
    damage against potential damage, and for the winner against the kind of win, those seen to the end (and for damage the
    others too). A battle left before the end announces no winner, and nothing here judges the other figures.
    """
    if mode in KILLS_CHECKED:
        team = {p['e']: p['team'] for p in players}
        sank = collections.Counter(k for _, v, k, _ in deaths if k in team and v in team and team[v] != team[k])
        scored = [p for p in players if p.get('res') and sank[p['e']]]
        short = [p for p in scored if p['res']['kills'] < sank[p['e']]]
        if len(short) >= 2 and 2 * len(short) >= len(scored):
            raise WrongDefinitions('the results give %d of the %d players who sank a ship fewer kills than the battle shows' % (len(short), len(scored)))
        over = [p for p in players if p.get('res') and p['res']['kills'] > sum(1 for q in players if q['team'] != p['team'])]
        if len(over) >= 2:
            raise WrongDefinitions('the results give %d players more kills than there were ships against them' % len(over))
    if me and me.get('res') and isinstance(counted, (int, float)) and counted >= 10000:
        dmg = me['res']['dmg']
        if dmg < counted * 0.5 or dmg > (counted * 1.5 + 5000 if ended else counted * 3 + 30000):
            raise WrongDefinitions('the results give the recorder %d damage where their client counted %d' % (dmg, counted))
    if isinstance(said, int) and isinstance(won, int) and said >= -1 and won != said:
        raise WrongDefinitions('the results name team %d the winner where the battle announced team %d' % (won, said))


def _is_alive(died: dict[int, tuple[float, Any]], e: int, t: float) -> bool:
    d = died.get(e)
    return d is None or t <= d[0] + 1.0


def _to_ship_frame(v: tuple[float, float], stb: tuple[float, float], fwd: tuple[float, float]) -> tuple[float, float]:
    return (v[0] * stb[0] + v[1] * stb[1], v[0] * fwd[0] + v[1] * fwd[1])


def _row_num(row: dict[str, Any], key: str) -> int | float:
    val = row.get(key)
    return val if isinstance(val, (int, float)) and not isinstance(val, bool) else 0


def _row_prefix_sum(row: dict[str, Any], start: str) -> int | float:
    return sum(_row_num(row, k) for k in row if k.startswith(start))


def _is_scalar_num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _build_roster(
    meta: dict[str, Any],
    sink: _Sink,
    ents: dict[int, Any],
    consts: Any,
    vdir: str,
    con_names: dict[int, str],
    items_db: dict[str, list[Any]],
) -> tuple[list[dict[str, Any]], dict[int, dict[str, Any]], dict[str, Any] | None, int | None, dict[int, Any]]:
    """Assemble player roster entries with builds, captain skills, observed damage, and team relations."""
    ships_db = _ships_table(vdir)
    skill_names = getattr(consts, 'SKILL_TYPE_ID_TO_NAME', None) or {}
    type_index = {name: i for i, name in (getattr(consts, 'SHIP_TYPE_BY_ID', None) or {}).items()}
    relation = {v.get('name'): v.get('relation') for v in meta.get('vehicles', [])}
    players: list[dict[str, Any]] = []
    by_ent: dict[int, dict[str, Any]] = {}
    for p in sink.players.values():
        ent = p.get('shipId')
        if not ent or 'teamId' not in p:
            continue
        info = ships_db.get(str(p.get('shipParamsId'))) or ['', 0, '']
        index = info[0]
        rec: dict[str, Any] = {
            'e': ent, 'name': p.get('name', '?'), 'clan': p.get('clanTag') or '', 'team': p.get('teamId'),
            'rel': relation.get(p.get('name'), 1 if p.get('bot') else None),
            'ship': p.get('shipParamsId'), 'acc': p.get('accountDBID') or 0, 'hp': p.get('maxHealth') or 0,
            'div': p.get('prebattleId') or 0, 'bot': bool(p.get('bot')),
            'cls': SPECIES.get(info[2], ''), 'tier': info[1] or 0,
            'shipName': index.split('_', 1)[1].replace('_', ' ') if '_' in index else index,
            'si': index.split('_', 1)[0],          # the game's code for the ship ('PBSB110'), which its texts name
            'idx': index,                           # format 7: the full index, which build links use
        }
        if isinstance(p.get('clanColor'), int):
            rec['cc'] = p['clanColor'] & 0xFFFFFF
        if p.get('isHidden'):
            rec['hid'] = 1
        if p.get('isAbuser'):
            rec['abuser'] = 1
        if ent in sink.seen_damage:
            rec['od'] = int(math.ceil(sink.seen_damage[ent]))
        if sink.charges.get(ent):
            rec['cn'] = {con_names.get(k) or str(k): v for k, v in sink.charges[ent].items()}
        conn = sink.conn.get(p.get('id')) or []
        if any(not on for _, on in conn):
            rec['conn'] = [[round(t, 1), on] for t, on in conn]
        # format 6: what the ship was fitted with. Skills come from the ship itself, so only for ships
        # the recorder's client was sent; the captain has one list of skills per ship type.
        build: dict[str, Any] = dict(ship_build(p.get('shipConfigDump'), items_db) or {})
        try:
            learned = ents[ent].properties['client']['crewModifiersCompactParams']['learnedSkills']
            picked = learned[type_index[info[2]]]
            build['sk'] = [str(skill_names.get(i) or i) for i in picked if isinstance(i, int)]
            build['ski'] = [i for i in picked if isinstance(i, int)]      # format 7: the numbers build links use
        except (KeyError, IndexError, TypeError):
            pass
        if build:
            rec['build'] = build
        players.append(rec)
        by_ent[ent] = rec
    check_roster(meta, players)
    check_results(consts, sink.results)
    me = next((p for p in players if p['name'] == meta.get('playerName')), None)
    if me is None and players:
        me = next((p for p in players if p['rel'] == 0), None)
    my_team = me['team'] if me else None
    for p in players:
        if p['rel'] is None:
            p['rel'] = 0 if p is me else (1 if p['team'] == my_team else 2)
    if me:
        me['rel'] = 0
    team_of = {p['e']: p['team'] for p in players}
    return players, by_ent, me, my_team, team_of


def _build_tracks_and_clock(
    sink: _Sink,
    players: list[dict[str, Any]],
    by_ent: dict[int, dict[str, Any]],
) -> tuple[dict[int, _Track], dict[int, tuple[float, Any]], float, float]:
    """Build interpolated entity tracks, record ship death times, and determine battle start/end clock."""
    tracks = {e: _Track(sink.pos.get(e, []), sink.mini.get(e, [])) for e in by_ent}
    died: dict[int, tuple[float, Any]] = {}
    for t, victim, killer, _kind in sink.deaths:
        died.setdefault(victim, (t, killer))
    for p in players:
        d = died.get(p['e'])
        p['died'] = round(d[0], 1) if d else None
        p['killer'] = d[1] if d else None

    t_start = 0.0
    starts = []
    for _e, tr in tracks.items():
        a = tr.fine
        if len(a) > 2:
            x0, z0 = a[0][1], a[0][2]
            for s in a:
                if math.hypot(s[1] - x0, s[2] - z0) > 0.5:
                    starts.append(s[0])
                    break
    if starts:
        t_start = max(0.0, min(starts) - 1.0)
    t_end = max([tr.all[-1][0] for tr in tracks.values() if tr.all] + [sink.t])
    return tracks, died, t_start, t_end


def _classify_shells(sink: _Sink) -> tuple[float, set[tuple[Any, Any]], dict[tuple[Any, Any], Any], dict[tuple[Any, Any], Any], set[tuple[Any, Any]]]:
    """Estimate shell flight-time scaling and classify secondary mounts and AP ammunition types."""
    ratios = []
    for key, k in sink.kills.items():
        s = sink.shots.get(key)
        if s and s[5] > 1.0 and k[0] > s[0]:
            ratios.append((k[0] - s[0]) / s[5])
    k_time = statistics.median(ratios) if len(ratios) >= 20 else 0.36

    votes: dict[tuple[Any, Any], list[int]] = defaultdict(lambda: [0, 0])
    for t, owner, _salvo, params, _ids in sink.packs:
        for which, times in ((0, sink.fire_main.get(owner)), (1, sink.fire_sec.get(owner))):
            if times:
                i = bisect.bisect_left(times, t - 0.05)
                if i < len(times) and times[i] <= t + 0.05:
                    votes[(owner, params)][which] += 1
    secondary = {k for k, v in votes.items() if v[1] > v[0]}

    shot_params: dict[tuple[Any, Any], Any] = {}
    salvo_of: dict[tuple[Any, Any], Any] = {}
    for _t, owner, salvo, params, ids in sink.packs:
        for sid in ids:
            shot_params[(owner, sid)] = params
            salvo_of[(owner, sid)] = salvo
    ap_params = ap_shell_types(shot_params, sink.kills)
    ap_like = {(owner, params) for _t, owner, _salvo, params, _ids in sink.packs if params in ap_params}
    return k_time, secondary, shot_params, salvo_of, ap_like


def _analyze_salvos(
    sink: _Sink,
    by_ent: dict[int, dict[str, Any]],
    team_of: dict[int, Any],
    tracks: dict[int, _Track],
    died: dict[int, tuple[float, Any]],
    k_time: float,
    secondary: set[tuple[Any, Any]],
    ap_like: set[tuple[Any, Any]],
) -> list[dict[str, Any]]:
    """Cluster artillery shots into salvos and compute target lead, range, dispersion, and evasion trajectories."""
    def nearest(point_x: float, point_z: float, t: float, teams_excluded: tuple[Any, ...], limit: float, precise: bool = True) -> tuple[float, int, Any] | None:
        best: tuple[float, int, Any] | None = None
        for e, tr in tracks.items():
            if team_of.get(e) in teams_excluded or not _is_alive(died, e, t):
                continue
            q = tr.precise(t) if precise else tr.any(t)
            if not q:
                continue
            dist = math.hypot(q[1] - point_x, q[2] - point_z)
            if dist <= limit and (best is None or dist < best[0]):
                best = (dist, e, q)
        return best

    grouped: dict[tuple[Any, Any, Any], list[Any]] = {}
    for t, owner, salvo, params, ids in sink.packs:
        g = grouped.setdefault((owner, salvo, params), [t, []])
        g[1].extend(ids)
    salvos: list[dict[str, Any]] = []
    for (owner, _salvo, params), (t0, ids) in grouped.items():
        if owner not in by_ent:
            continue
        lx = lz = ox = oz = v0 = 0.0
        times, hits, n, shells = [], 0, 0, []
        for sid in ids:
            s = sink.shots.get((owner, sid))
            if not s:
                continue
            n += 1
            ox += s[1]
            oz += s[2]
            v0 += s[6]
            k = sink.kills.get((owner, sid))
            if k:
                lx += k[2]
                lz += k[3]
                times.append(k[0])
                struck = k[1] >> 5 == HIT_ENTITY
                hits += 1 if struck else 0
                shells.append((k[2], k[3], 1 if struck else 0))
            else:
                lx += s[3]
                lz += s[4]
                times.append(s[0] + s[5] * k_time)
                shells.append((s[3], s[4], 0))
        if not n:
            continue
        lx, lz, ox, oz = lx / n, lz / n, ox / n, oz / n
        t1 = statistics.median(times)
        row: dict[str, Any] = {
            't': round(t0, 1), 'o': owner, 'n': n, 'sec': 1 if (owner, params) in secondary else 0,
            'pid': params, 'ap': 1 if (owner, params) in ap_like else 0, 'hits': hits, 't1': round(t1, 1),
            'rng': round(math.hypot(lx - ox, lz - oz) * UNIT_M),
            'ox': round(ox, 1), 'oz': round(oz, 1), 'lx': round(lx, 1), 'lz': round(lz, 1),
        }
        hit = nearest(lx, lz, t1, (team_of.get(owner),), 40.0)
        if hit:
            d, target, q = hit
            vx, vz = lx - q[1], lz - q[2]
            hx, hz = math.sin(q[3]), math.cos(q[3])                 # target heading
            fx, fz = q[1] - ox, q[2] - oz
            fl = math.hypot(fx, fz) or 1.0
            fx, fz = fx / fl, fz / fl                               # line of fire
            spd = tracks[target].speed(t1)
            row.update({
                'tg': target,
                'ahead': round((vx * hx + vz * hz) * UNIT_M),       # + = landed ahead of the target along its course
                'long': round((vx * fx + vz * fz) * UNIT_M),        # + = landed beyond the target
                'side': round((vx * fz - vz * fx) * UNIT_M),        # + = landed to the right, seen from the shooter
                'miss': round(d * UNIT_M),
                'tspd': round(spd * UNIT_M, 1) if spd is not None else None,
                'rng': round(fl * UNIT_M),
                # where the shooter sits relative to the target's bow: 0 ahead, +-90 on the beam, 180 astern
                'beta': round(math.degrees(_wrap(math.atan2(ox - q[1], oz - q[2]) - q[3]))),
            })
            st0 = target_state(tracks[target], sink.props, target, t0) if not row['sec'] and t1 - t0 >= 0.5 else None
            if st0:
                flight = t1 - t0
                sl, tl = predict_travel(st0, flight, False), predict_travel(st0, flight, True)
                path = []
                for f in (0.25, 0.5, 0.75):
                    mid = tracks[target].precise(t0 + flight * f)
                    if mid:
                        path += [round(mid[1] - st0['x'], 1), round(mid[2] - st0['z'], 1)]
                sh = []
                for sx, sz, struck in shells:
                    sh += [round((sx - lx) * UNIT_M), round((sz - lz) * UNIT_M), struck]
                row.update({
                    'T': round(flight, 1), 'v0': round(v0 / n),
                    'px': round(st0['x'], 1), 'pz': round(st0['z'], 1), 'hd': round(math.degrees(st0['yaw'])), 'crs': round(math.degrees(_wrap(st0['course']))),
                    'kn': round(st0['kn'], 1), 'acc': round(st0['acc'], 2), 'om': round(math.degrees(st0['omega']), 2), 'rud': round(math.degrees(st0['rud'])),
                    'ax': round(q[1], 1), 'az': round(q[2], 1), 'ahd': round(math.degrees(q[3])),
                    'slx': round(sl[0], 1), 'slz': round(sl[1], 1), 'tlx': round(tl[0], 1), 'tlz': round(tl[1], 1), 'path': path, 'sh': sh,
                })
        salvos.append(row)
    salvos.sort(key=lambda r: r['t'])
    return salvos


def _analyze_secondaries_and_torps(
    sink: _Sink,
    by_ent: dict[int, dict[str, Any]],
    k_time: float,
    secondary: set[tuple[Any, Any]],
    t_end: float,
) -> tuple[list[list[Any]], list[list[Any]]]:
    """Summarize secondary battery bursts by half-second/octant and reconstruct torpedo trajectories."""
    bursts: dict[tuple[Any, int, int], list[float]] = {}
    for t, owner, _salvo, params, ids in sink.packs:
        if owner not in by_ent or (owner, params) not in secondary:
            continue
        for sid in ids:
            sh = sink.shots.get((owner, sid))
            if not sh:
                continue
            k = sink.kills.get((owner, sid))
            land = (k[2], k[3], k[0]) if k and k[0] > sh[0] else (sh[3], sh[4], sh[0] + sh[5] * k_time)
            toward = int(round(math.atan2(land[0] - sh[1], land[1] - sh[2]) / (math.pi / 4))) % 8
            b = bursts.setdefault((owner, int(t * 2), toward), [0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0])
            for i, v in enumerate((1, sh[0], sh[1], sh[2]) + land):
                b[i] += v
    sec_fire: list[list[Any]] = []
    for (owner, _, _), b in sorted(bursts.items(), key=lambda kv: kv[1][1] / max(1.0, kv[1][0])):
        n = int(b[0])
        if n and b[6] / n - b[1] / n < 60.0:
            sec_fire.append([round(b[1] / n, 1), owner, n] + [round(v / n, 1) for v in b[2:]])

    launched = sink.torp_done + list(sink.torps.values())
    reach: dict[Any, float] = {}            # torpedo type -> longest run of one that ran out of range in this battle
    for tp in launched:
        if tp['end'] and tp['end'][1] >> 5 == 0:
            _kind, pts = torpedo_path(tp, None, t_end)
            run = sum(math.hypot(b[1] - a[1], b[2] - a[2]) for a, b in zip(pts, pts[1:], strict=False))
            reach[tp['params']] = max(reach.get(tp['params'], 0.0), run)
    torps: list[list[Any]] = []
    for tp in launched:
        if tp['o'] not in by_ent:
            continue
        kind, pts = torpedo_path(tp, reach.get(tp['params']), t_end)
        if len(pts) < 2:
            continue
        row: list[Any] = [tp['o'], kind]
        for p in pts:
            row += [round(p[0], 1), round(p[1], 1), round(p[2], 1)]
        torps.append(row)
    torps.sort(key=lambda r: r[2])
    return sec_fire, torps


def _analyze_hits(
    sink: _Sink,
    by_ent: dict[int, dict[str, Any]],
    team_of: dict[int, Any],
    tracks: dict[int, _Track],
    died: dict[int, tuple[float, Any]],
    shot_params: dict[tuple[Any, Any], Any],
    salvo_of: dict[tuple[Any, Any], Any],
    secondary: set[tuple[Any, Any]],
    ap_like: set[tuple[Any, Any]],
) -> list[dict[str, Any]]:
    """Attribute shell impacts to struck enemy hulls and transform coordinates into ship-local armour space."""
    hits: list[dict[str, Any]] = []
    for (owner, sid), k in sink.kills.items():
        if k[1] >> 5 != HIT_ENTITY or owner not in by_ent:
            continue
        s = sink.shots.get((owner, sid))
        if not s:
            continue
        found: tuple[float, int, Any] | None = None
        sure = 0
        for e, tr in tracks.items():
            if team_of.get(e) == team_of.get(owner) or e not in by_ent or not _is_alive(died, e, k[0]):
                continue
            c = tr.precise(k[0])
            if not c or math.hypot(c[1] - k[2], c[2] - k[3]) > 14.0:
                continue
            dx, dz = k[2] - c[1], k[3] - c[2]
            along, across = dx * math.sin(c[3]) + dz * math.cos(c[3]), dx * math.cos(c[3]) - dz * math.sin(c[3])
            score = (along / HULL_HALF_LENGTH) ** 2 + (across / HULL_HALF_BEAM) ** 2
            if found is None or score < found[0]:
                found, sure = (score, e, c), 1 if score <= 1.0 else 0
        if not found:
            continue
        _d, victim, q = found
        params = shot_params.get((owner, sid))
        fwd, stb = (math.sin(q[3]), math.cos(q[3])), (math.cos(q[3]), -math.sin(q[3]))      # the ship's bow and starboard on the map (x, z)
        off = (k[2] - q[1], k[3] - q[2])
        came = (k[2] - s[1], k[3] - s[2])
        flown = math.hypot(came[0], came[1])
        bear = _to_ship_frame((came[0] / flown, came[1] / flown), stb, fwd) if flown > 1e-6 else (0.0, 0.0)
        vel = k[6]
        vloc = _to_ship_frame((vel[0], vel[2]), stb, fwd) if vel else None
        hit_loc = _to_ship_frame(off, stb, fwd)
        ty = None
        for at, v in sink.series['targetLocalPos'].get(victim, ()):
            if at > k[0]:
                break
            ty = None if v == 65535 else ((v & 0xFF) / 256.0 * 360.0 - 180.0) % 360.0
        if ty is not None:
            ty = round(math.degrees(_wrap(math.radians(ty) - q[3])), 1)
        hits.append({
            'ty': ty, 'pid': params, 'sv': salvo_of.get((owner, sid)), 'sure': sure, 'rng': round(flown * 30.0),
            'hx': round(hit_loc[0], 3), 'hy': round(k[5], 3), 'hz': round(hit_loc[1], 3),
            'bx': round(bear[0], 4), 'bz': round(bear[1], 4),
            'vx': round(vloc[0], 1) if vloc else None, 'vy': round(vel[1], 1) if vel else None, 'vz': round(vloc[1], 1) if vloc else None,
            'det': k[7],
            't': round(k[0], 1), 'o': owner, 'v': victim,
            'beta': round(math.degrees(_wrap(math.atan2(s[1] - q[1], s[2] - q[2]) - q[3]))),
            'r': k[1] & 31,
            'ma': round(math.degrees(k[4]), 1) if k[4] is not None else None,
            'sec': 1 if (owner, params) in secondary else 0,
            'ap': 1 if (owner, params) in ap_like else 0,
        })
    hits.sort(key=lambda r: r['t'])
    return hits


def _sample_tracks_and_health(
    sink: _Sink,
    by_ent: dict[int, dict[str, Any]],
    tracks: dict[int, _Track],
    died: dict[int, tuple[float, Any]],
) -> tuple[dict[str, list[int]], dict[str, list[Any]]]:
    """Downsample ship tracks to 2-second ticks and health histories to >=1-second steps."""
    out_tracks: dict[str, list[int]] = {}
    for e, tr in tracks.items():
        if not tr.all:
            continue
        arr: list[int] = []
        t = math.ceil(tr.all[0][0] / 2.0) * 2.0
        last = tr.all[-1][0]
        while t <= last + 0.01:
            q = tr.any(t, 5.0)
            if q and _is_alive(died, e, t):
                arr += [int(t), round(q[1]), round(q[2]), round(math.degrees(q[3]))]
            t += 2.0
        out_tracks[str(e)] = arr

    out_health: dict[str, list[Any]] = {}
    for e, series in sink.health.items():
        if e not in by_ent or not series:
            continue
        h_arr: list[Any] = []
        last_t = -9.0
        for t, hp in series:
            if t - last_t >= 1.0 or hp <= 0:
                h_arr += [round(t, 1), round(hp)]
                last_t = t
            else:
                h_arr[-1] = round(hp)
        out_health[str(e)] = h_arr
    return out_tracks, out_health


def _extract_arena_state(
    sink: _Sink,
    ents: dict[int, Any],
    by_ent: dict[int, dict[str, Any]],
    t_end: float,
) -> tuple[list[list[Any]], list[list[Any]], Any, list[list[Any]], Any, list[Any] | None, list[Any] | None, list[list[Any]], list[list[Any]], dict[str, list[Any]]]:
    """Extract capture zones, score timeline, mission rules, clock, smoke screens, planes, and turret aim series."""
    caps: list[list[Any]] = []
    winner: Any = None
    for ent in ents.values():
        try:
            name = ent.get_name()
        except (AttributeError, KeyError, TypeError) as exc:
            sink.warn('entity_name', exc)
            continue
        client = ent.properties.get('client', {})
        if name == 'BattleLogic':
            res = client.get('battleResult')
            if isinstance(res, dict) and res.get('winnerTeamId') is not None:
                winner = res.get('winnerTeamId')
        elif name == 'InteractiveZone':
            where = sink.created.get(ent.id)
            comp = client.get('componentsState')
            try:
                radius = float(client.get('radius') or 0)
            except (TypeError, ValueError):
                radius = 0.0
            if where and 5.0 < radius < 400.0 and isinstance(comp, dict) and comp.get('controlPoint'):
                caps.append([round(where[0]), round(where[1]), round(radius)])

    logic_winner = winner
    cap_ids: list[int] = []
    cap_log: list[list[Any]] = []
    for ent in ents.values():
        try:
            if ent.get_name() != 'InteractiveZone':
                continue
        except (AttributeError, KeyError, TypeError) as exc:
            sink.warn('entity_name', exc)
            continue
        client = ent.properties.get('client', {})
        where, comp = sink.created.get(ent.id), client.get('componentsState')
        try:
            radius = float(client.get('radius') or 0)
        except (TypeError, ValueError):
            radius = 0.0
        if where and 5.0 < radius < 400.0 and isinstance(comp, dict) and comp.get('controlPoint'):
            cp = comp['controlPoint']
            cap_ids.append(ent.id)
            caps[len(cap_ids) - 1] += [cp.get('index') if isinstance(cp.get('index'), int) else len(cap_ids) - 1, cp.get('type') if isinstance(cp.get('type'), int) else 0]
            flat: list[Any] = []
            for row in sink.caps.get(ent.id, []):
                flat += [round(row[0], 1)] + list(row[1:])
            cap_log.append(flat)
    score: list[list[Any]] = [[round(t, 1), team, value] for t, team, value in sink.score]
    win_score: Any = None
    hold: list[Any] | None = None
    for ent in ents.values():
        try:
            if ent.get_name() == 'BattleLogic':
                missions = (ent.properties.get('client', {}).get('state') or {}).get('missions') or {}
                if isinstance(missions.get('teamWinScore'), (int, float)):
                    win_score = missions['teamWinScore']
                h = (missions.get('hold') or [None])[0]
                if isinstance(h, dict) and isinstance(h.get('reward'), (int, float)) and isinstance(h.get('period'), (int, float)):
                    hold = [h['reward'], h['period']]
                if not score:
                    score = [[round(t_end, 1), s.get('teamId'), s.get('score')] for s in missions.get('teamsScore') or [] if isinstance(s, dict)]
        except (AttributeError, KeyError, IndexError, TypeError, ValueError) as exc:
            sink.warn('battle_logic_missions', exc)
    running = next((t for t, stage in sink.stage if stage == 0), None)
    clock: list[Any] | None = None
    if running is not None:
        after = [c for c in sink.clock if c[0] >= running]
        if after:
            clock = [round(after[0][0], 1), after[0][1]]
    smoke: list[list[Any]] = []
    for rec in sink.smoke.values():
        if not rec['s'] or rec['r'] <= 0:
            continue
        s_row: list[Any] = [round(rec['r'], 1), round(rec['end'] if rec['end'] is not None else t_end, 1)]
        for t, pts in rec['s']:
            s_row += [round(t, 1), len(pts)] + [c for pt in pts for c in pt]
        smoke.append(s_row)
    smoke.sort(key=lambda r: r[2])
    planes: list[list[Any]] = []
    for sq in sink.planes_done + list(sink.planes.values()):
        owner = sq['id'] & 0xFFFFFFFF if isinstance(sq['id'], int) else 0
        p_row: list[Any] = [owner if owner in by_ent else 0, sq['team'] if isinstance(sq['team'], int) else -1, sq['params'] if isinstance(sq['params'], int) else 0,
                            round(sq['end'] if sq['end'] is not None else t_end, 1)]
        last = -9.0
        for t, x, z in sq['pts']:
            if t - last >= 1.0:
                p_row += [round(t, 1), round(x), round(z)]
                last = t
        if len(p_row) > 4:
            planes.append(p_row)
    planes.sort(key=lambda r: r[4])

    aim: dict[str, list[Any]] = {}
    for e, log in sink.series['targetLocalPos'].items():
        if e not in by_ent:
            continue
        arr: list[Any] = []
        prev: int | None = None
        for t, v in log:
            deg = -1 if v == 65535 else int(round(((v & 0xFF) / 256.0 * 360.0 - 180.0) % 360.0))
            if deg != prev:
                arr += [round(t, 1), deg]
                prev = deg
        if len(arr) > 2:
            aim[str(e)] = arr
    return caps, cap_log, logic_winner, score, win_score, hold, clock, smoke, planes, aim


def _detail_fields(row: dict[str, Any], prefix: str) -> dict[str, int]:
    """Every non-zero field of one family, by the game's own suffix."""
    out: dict[str, int] = {}
    for k, v in row.items():
        if k.startswith(prefix) and isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 and not k.endswith(SHARES):
            if prefix == 'received_hits_' and k.startswith('received_hits_from_buildings'):
                continue
            if prefix == 'damage_' and k in ('damage_airdefense', 'damage_planes_by_plane'):
                continue                    # damage to aircraft, which the battle's damage figure leaves out
            out[k[len(prefix):]] = round(v)
    return out


def _decode_post_battle(
    sink: _Sink,
    players: list[dict[str, Any]],
    by_ent: dict[int, dict[str, Any]],
    consts: Any,
    vdir: str,
    items_db: dict[str, list[Any]],
    logic_winner: Any,
) -> tuple[Any, dict[str, Any], dict[str, Any] | None]:
    """Compute critical-damage bursts and decode the post-battle server results and economics blocks."""
    for (attacker, victim_id), blows in sink.seen_hits.items():
        shooter, target = by_ent.get(attacker), by_ent.get(victim_id)
        if not shooter or not target or shooter['team'] == target['team'] or not target.get('hp'):
            continue
        blows.sort()
        best, lo, run = (0.0, 0.0), 0, 0.0
        for hi in range(len(blows)):
            run += blows[hi][1]
            while blows[hi][0] - blows[lo][0] > 10.0:
                run -= blows[lo][1]
                lo += 1
            if run > best[0]:
                best = (run, blows[hi][0] - blows[lo][0])
        if best[0] / float(target['hp']) >= 0.5:
            shooter.setdefault('cb', []).append([victim_id, round(best[0] / float(target['hp']), 3), round(best[1], 1)])

    winner = logic_winner
    common_out: dict[str, Any] = {}
    eco: dict[str, Any] | None = None
    if isinstance(sink.results, dict):
        names = list(getattr(consts, 'CLIENT_PUBLIC_RESULTS', ()) or ())
        versus = list(getattr(consts, 'CLIENT_VEH_INTERACTION_DETAILS', ()) or ())
        awards = _names_table(vdir)
        by_acc = {p['acc']: p for p in players if p['acc']}
        by_name = {p['name']: p for p in players}
        for raw in (sink.results.get('playersPublicInfo') or {}).values() if names else ():
            if not isinstance(raw, list):
                continue
            r = dict(zip(names, raw, strict=True))
            p = by_acc.get(r.get('account_db_id')) or by_name.get(r.get('name'))
            if not p:
                continue
            res: dict[str, Any] = {
                'dmg': round(_row_num(r, 'damage')), 'xp': round(_row_num(r, 'raw_exp')), 'kills': _row_num(r, 'ships_killed'),
                'shots': sum(_row_num(r, k) for k in ('shots_main_ap', 'shots_main_he', 'shots_main_cs')),
                'hits': sum(_row_num(r, k) for k in ('hits_main_ap', 'hits_main_he', 'hits_main_cs')),
                'pot': round(_row_num(r, 'agro_art') + _row_num(r, 'agro_tpd') + _row_num(r, 'agro_air') + _row_num(r, 'agro_dbomb')),
                'spot': round(_row_num(r, 'scouting_damage')),
                'life': _row_num(r, 'life_time_sec'),
                'd': damage_split(r, 'damage_'), 'rd': damage_split(r, 'received_damage_'),
                'rib': {k[len('RIBBON_'):]: int(v) for k, v in r.items()
                        if k.startswith('RIBBON_') and isinstance(v, (int, float)) and v > 0},
                'tp': [int(_row_num(r, 'shots_tpd')), int(_row_num(r, 'hits_tpd'))],
                'sec': [int(_row_prefix_sum(r, 'shots_atba_')), int(_row_prefix_sum(r, 'hits_atba_'))],
                'planes': int(_row_num(r, 'planes_killed_by_ship') + _row_num(r, 'planes_killed_by_plane')),
                'left': round(_row_num(r, 'remained_hp')),
                'bxp': round(_row_num(r, 'exp')), 'dist': round(_row_num(r, 'distance'), 2),
                'ev': [int(_row_num(r, 'module_fires')), int(_row_num(r, 'module_floods')), int(_row_num(r, 'RIBBON_CITADEL')), int(_row_num(r, 'module_crits'))],
                'ag': [round(_row_num(r, k)) for k in ('agro_art', 'agro_tpd', 'agro_air', 'agro_dbomb')],
                'dx': _detail_fields(r, 'damage_'), 'rx': _detail_fields(r, 'received_damage_'),
                'hx': _detail_fields(r, 'hits_'), 'rhx': _detail_fields(r, 'received_hits_'),
                'cap': [round(_row_num(r, 'capture_points'), 1), round(_row_num(r, 'dropped_capture_points'), 1)],
                'obj': {k[len('victory_points_'):]: round(v, 1) for k, v in r.items() if k.startswith('victory_points_cp_') and isinstance(v, (int, float)) and v},
                'aa': [int(sum(_row_num(r, 'planes_killed_' + k) for k in ('fighters', 'bombers', 'tbombers', 'skipbombers'))),
                       int(_row_num(r, 'planes_killed_sfighters') + _row_num(r, 'planes_killed_scouts')), round(_row_num(r, 'damage_airdefense'))],
                'tsp': int(_row_num(r, 'tpds_spotted')),
                'ssp': int(_row_num(r, 'first_ships_spotted_by_ship') + _row_num(r, 'first_ships_spotted_by_plane')),
            }
            p['res'] = res
            if r.get('is_hidden'):
                p['hid'] = 1
            if isinstance(r.get('clan_color'), int) and 'cc' not in p:
                p['cc'] = r['clan_color'] & 0xFFFFFF
            ach = r.get('achievements')
            if isinstance(ach, list):
                got = []
                for item in ach:
                    if isinstance(item, (list, tuple)) and len(item) >= 2 and isinstance(item[1], int):
                        got.append([str(awards.get(str(item[0])) or ''), item[1]])
                if got:
                    res['ach'] = got
            inter = r.get('interactions')
            if isinstance(inter, dict) and versus:
                rows, spotted = [], 0.0
                for acc, vals in inter.items():
                    try:
                        victim = by_acc.get(int(acc))
                    except (TypeError, ValueError):
                        victim = None
                    if not victim or not isinstance(vals, list):
                        continue
                    v = dict(zip(versus, vals, strict=True))
                    row = [victim['e'], sum(damage_split(v, 'damage_').values()), 1 if _row_num(v, 'is_killed') else 0,
                           int(_row_num(v, 'fires')), int(_row_num(v, 'floods')), int(_row_num(v, 'citadels')),
                           int(_row_num(v, 'crits')), round(_row_num(v, 'scouting_damage'))]
                    if victim.get('hp'):
                        spotted += _row_num(v, 'scouting_damage') / float(victim['hp'])
                    if any(row[1:]):
                        rows.append(row)
                res['ssd'] = round(spotted, 3)           # spotting damage in ships' worth of health (format 7)
                if rows:
                    res['vs'] = sorted(rows, key=lambda x: -x[1])
        common = sink.results.get('commonList')
        fields = list(getattr(consts, 'COMMON_RESULTS', ()) or ())
        if isinstance(common, list) and 'winner_team_id' in fields and len(common) > fields.index('winner_team_id'):
            won = common[fields.index('winner_team_id')]
            if isinstance(won, int) and not isinstance(won, bool):
                winner = won
        if isinstance(common, list) and fields:
            c = dict(zip(fields, common, strict=True))
            common_out = {k: c.get(k) for k in ('duration_sec', 'win_type_id', 'scenario_name', 'game_mode') if isinstance(c.get(k), (int, float, str))}
        private = sink.results.get('privateDataList')
        pnames = list(getattr(consts, 'PLAYER_PRIVATE_RESULTS', ()) or ())
        if isinstance(private, list) and pnames:
            pv = dict(zip(pnames, private, strict=True))
            eco = {'prem': pv.get('premium_type') if _is_scalar_num(pv.get('premium_type')) else 0}
            init = pv.get('init_economics')
            init_names = list(getattr(consts, 'INIT_ECONOMICS', ()) or ())
            if isinstance(init, list) and init_names:
                eco['init'] = {k: v for k, v in zip(init_names, init, strict=True) if _is_scalar_num(v)}
            com = pv.get('common_economics')
            com_names = list(getattr(consts, 'COMMON_ECONOMICS', ()) or ())
            if isinstance(com, list) and com_names:
                eco['com'] = {k: v for k, v in zip(com_names, com, strict=True) if _is_scalar_num(v) or isinstance(v, bool)}
            sub_e = pv.get('subtotal_economics')
            sub_names = list(getattr(consts, 'SUBTOTAL_ECONOMICS', ()) or ())
            if isinstance(sub_e, list) and sub_names:
                bonus: dict[str, list[list[Any]]] = {}
                for k, v in zip(sub_names, sub_e, strict=True):
                    if isinstance(v, dict):
                        b_rows: list[list[Any]] = []
                        for kind in ('sse', 'base', 'mod'):
                            for item in v.get(kind) or []:
                                if isinstance(item, (list, tuple)) and len(item) >= 2 and _is_scalar_num(item[1]):
                                    label = item[0] if isinstance(item[0], str) else (items_db.get(str(item[0])) or [str(item[0])])[0]
                                    b_rows.append([kind, str(label)[:60], item[1], item[3] if len(item) > 3 and _is_scalar_num(item[3]) else 0])
                        bonus[k] = b_rows
                eco['sub'] = bonus
    elif winner is not None and winner < -1:
        winner = None                           # the battle was still running when the recording stopped
    return winner, common_out, eco


def analyze_stream(meta: dict[str, Any], stream: bytes, file_name: str = '', defs: str = '') -> dict[str, Any]:
    version = meta.get('clientVersionFromXml', '').replace(' ', '').split(',')
    sink = _Sink()
    controller, consts, vdir = _play(version, stream, sink)
    ents = controller.entities

    items_db = _items_table(vdir)
    con_names = consumable_names(version)
    players, by_ent, me, my_team, team_of = _build_roster(meta, sink, ents, consts, vdir, con_names, items_db)
    tracks, died, t_start, t_end = _build_tracks_and_clock(sink, players, by_ent)
    k_time, secondary, shot_params, salvo_of, ap_like = _classify_shells(sink)
    salvos = _analyze_salvos(sink, by_ent, team_of, tracks, died, k_time, secondary, ap_like)
    sec_fire, torps = _analyze_secondaries_and_torps(sink, by_ent, k_time, secondary, t_end)
    hits = _analyze_hits(sink, by_ent, team_of, tracks, died, shot_params, salvo_of, secondary, ap_like)
    out_tracks, out_health = _sample_tracks_and_health(sink, by_ent, tracks, died)
    caps, cap_log, logic_winner, score, win_score, hold, clock, smoke, planes, aim = _extract_arena_state(sink, ents, by_ent, t_end)

    def flags_out(name: str) -> dict[str, list[Any]]:
        out: dict[str, list[Any]] = {}
        for e, log in sink.series[name].items():
            if e in by_ent and any(v for _, v in log):
                out[str(e)] = [c for t, v in log for c in (round(t, 1), v)]
        return out

    map_key = (meta.get('mapName') or '').split('/')[-1]
    size, size_known = MAP_SIZES.get(map_key), True
    if not isinstance(size, (int, float)):
        size_known = False
        ext = 0.0
        for tr in tracks.values():
            for s in tr.fine[::10]:
                ext = max(ext, abs(s[1]), abs(s[2]))
        for c in caps:
            ext = max(ext, abs(c[0]) + c[2], abs(c[1]) + c[2])
        size = next((w for w in (800, 1000, 1200, 1400, 1600) if w >= 2 * ext - 2), 1600)

    winner, common_out, eco = _decode_post_battle(sink, players, by_ent, consts, vdir, items_db, logic_winner)
    by_player_id = {pid: by_ent.get(p.get('shipId')) for pid, p in sink.players.items()}
    chat = []
    for t, sender, channel, text in sink.chat:
        who = by_player_id.get(sender)
        chat.append([round(t, 1), who['e'] if who else 0, channel, text])
    my_damage = None
    if isinstance(sink.damage, dict):
        dmg_total = 0.0
        for key, value in sink.damage.items():
            try:
                if key[1] == 0:
                    dmg_total += float(value[1])
            except (TypeError, ValueError, IndexError, KeyError) as exc:
                sink.warn('damage_stat_item', exc)
        my_damage = round(dmg_total)
    counted = my_damage                     # the recorder's damage as their own client counted it (format 12: dc)
    if me and me.get('res'):
        my_damage = me['res']['dmg']

    date = meta.get('dateTime', '')
    try:
        d_str, tm = date.split(' ')
        dd, mm, yy = d_str.split('.')
        date = '%s-%s-%sT%s' % (yy, mm, dd, tm)
    except ValueError:
        pass
    check_evidence(meta.get('matchGroup') or '', players, sink.deaths, me, sink.ended is not None, counted, logic_winner, winner)
    result = None
    if winner is not None and my_team is not None:
        result = 'win' if winner == my_team else ('draw' if winner < 0 else 'loss')

    summary: dict[str, Any] = {
        'v': ENGINE_VERSION,
        'id': '%s|%s|%s' % (meta.get('dateTime', ''), meta.get('playerName', ''), map_key),
        'file': file_name,
        'meta': {
            'date': date, 'ver': '.'.join(version[:3]), 'map': map_key, 'mapName': _map_title(map_key),
            'mapId': meta.get('mapId'), 'mode': meta.get('matchGroup') or '', 'size': size, 'sizeKnown': size_known,
            'start': round(t_start, 1), 'end': round(t_end, 1), 'me': me['e'] if me else None, 'myTeam': my_team,
            'winner': winner, 'result': result, 'damage': my_damage, 'hasResults': isinstance(sink.results, dict),
            'realm': next((p.get('realm') for p in sink.players.values() if p.get('realm')), ''),
            'common': common_out, 'winScore': win_score, 'hold': hold, 'clock': clock,
            'ended': round(sink.ended, 1) if sink.ended is not None else None, 'seen': 1 if sink.seen_hits else 0,
            'gameType': meta.get('gameType') or meta.get('matchGroup') or '',
            'defs': defs,                   # format 10: the parser data that read it, '<version>:<sha-256 of its file>' ('' on the command line)
            # format 11: the game's number of the battle, as text ('' when not known). The second replay the game writes when the
            # player rejoins a battle they were disconnected from has its own date and so its own id, and this number.
            'arena': sink.arena or '',
            # format 12: what the replay itself says of the figures the results screen gives, so that two readings of a battle
            # can be judged (see check_evidence): the recorder's damage as their client counted it, and the winner as the battle
            # announced it (None when not known; the recorder may have left before the end).
            'dc': counted, 'bw': logic_winner if isinstance(logic_winner, int) and not isinstance(logic_winner, bool) and logic_winner >= -1 else None,
        },
        'score': score,                     # [t, team, score] each time a team's score changes
        'capT': cap_log,                    # per capture area, in the order of 'caps': [t, owner, invader, progress 0-1, has invaders, both inside, ...]
        'smoke': smoke,                     # [radius, t end, t, n, x, z, ..., t, n, x, z, ...] one row per screen: its puffs each time they change
        'planes': planes,                   # [owner ship, team, params id, t end, t, x, z, ...] per squadron on the minimap
        'cons': [[round(t, 1), e, con_names.get(cid) or str(cid), round(d, 1)] for t, e, cid, d in sink.cons if e in by_ent],
        'vis': flags_out('visibilityFlags'), 'burn': flags_out('burningFlags'), 'aim': aim,
        'eco': eco,
        'players': players, 'tracks': out_tracks, 'health': out_health, 'caps': caps,
        'salvoCols': SALVO_COLS, 'salvos': [[r.get(c) for c in SALVO_COLS] for r in salvos],
        'hitCols': HIT_COLS, 'hits': [[r.get(c) for c in HIT_COLS] for r in hits],
        'deaths': [[round(t, 1), v, k, _death_cause(consts, kind)] for t, v, k, kind in sink.deaths],
        'chat': chat,                       # [t, sender's ship (0: not in the roster), channel, text]
        'secFire': sec_fire,
        'torps': torps,                     # [owner, kind, t, x, z, t, x, z, ...] (see torpedo_path), oldest launch first
    }
    if sink.warnings:
        summary['warnings'] = sink.warnings
    return summary


def _death_cause(consts, kind):
    """The game's name for what sank a ship ('AP_SHELL', 'TORPEDO', 'BURNING', ...), '' when it gives none."""
    entry = (getattr(consts, 'DEATH_TYPES', None) or {}).get(kind)
    return str(entry.get('name') or '') if isinstance(entry, dict) else ''


def _map_title(key):
    parts = [w for w in key.split('_') if w]
    if parts and (parts[0].isdigit() or (len(parts[0]) <= 3 and parts[0][1:].isdigit())):
        parts = parts[1:]
    if parts and len(parts[0]) == 2 and parts[0].isupper():
        parts = parts[1:]
    return ' '.join(w[:1].upper() + w[1:] for w in parts) or key


def _load_map_sizes() -> None:
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'map_sizes.json')
    if os.path.isfile(path):
        with open(path, encoding='utf-8') as f:
            MAP_SIZES.update(json.load(f))


_load_map_sizes()

CONSUMABLE_LAYOUTS: list[tuple[tuple[int, ...], dict[int, str]]] = []   # [((major, minor, patch), {type id: name})], oldest first, from consumable_ids.json


def _load_consumables() -> None:
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'consumable_ids.json')
    if os.path.isfile(path):
        with open(path, encoding='utf-8') as f:
            for lay in json.load(f).get('layouts', []):
                CONSUMABLE_LAYOUTS.append((tuple(int(x) for x in lay['version'].split('.')), {int(k): v for k, v in lay['ids'].items()}))
        CONSUMABLE_LAYOUTS.sort(key=lambda x: x[0])


def consumable_names(version: list[str] | tuple[str, ...]) -> dict[int, str]:
    """{consumable type id: the game's name for it} for a game version given as ['15', '11', '0', ...]."""
    try:
        v = tuple(int(x) for x in list(version)[:3])
    except (TypeError, ValueError):
        return {}
    best: dict[int, str] = {}
    for ver, ids in CONSUMABLE_LAYOUTS:
        if ver <= v:
            best = ids
    return best


_load_consumables()


def analyze_bytes(data: bytes | bytearray, file_name: str = '') -> dict[str, Any]:
    """Command-line path: whole file in, summary dict out."""
    meta, payload = split_container(data)
    return analyze_stream(meta, zlib.decompress(decrypt_payload(payload)), file_name)


def analyze_decrypted(meta_json: str, compressed: Any, file_name: str = '', defs: str = '') -> str:
    """Browser path: the page has already split the container and undone the Blowfish layer. defs: which parser data file is in use."""
    meta = json.loads(meta_json)
    if hasattr(compressed, 'to_bytes') and not isinstance(compressed, (bytes, bytearray)):
        compressed = compressed.to_bytes()          # a JavaScript Uint8Array handed over by Pyodide
    result = analyze_stream(meta, zlib.decompress(bytes(compressed)), file_name, str(defs or ''))
    return json.dumps(result, separators=(',', ':'))


if __name__ == '__main__':
    import sys
    logging.getLogger().setLevel(logging.CRITICAL + 1)
    logging.getLogger('replay_unpack').setLevel(logging.CRITICAL + 1)
    if len(sys.argv) < 2:
        sys.exit('usage: python decklog_replay.py battle.wowsreplay [more.wowsreplay ...]  ->  writes battle.decklog.json next to each')
    here = os.path.dirname(os.path.abspath(__file__))
    for candidate in (here, os.path.join(here, 'replays_unpack')):
        if os.path.isdir(os.path.join(candidate, 'replay_unpack')):
            sys.path.insert(0, candidate)
    sys.path.append(os.path.join(here, 'shims'))      # used only when lxml / packaging are not installed
    for path in sys.argv[1:]:
        with open(path, 'rb') as in_f:
            summary = analyze_bytes(in_f.read(), os.path.basename(path))
        out = os.path.splitext(path)[0] + '.decklog.json'
        with open(out, 'w', encoding='utf-8') as out_f:
            json.dump(summary, out_f, separators=(',', ':'))
        m = summary['meta']
        print('%s: %s, %d players, %d salvos, %d hits -> %s' % (os.path.basename(path), m['mapName'], len(summary['players']), len(summary['salvos']), len(summary['hits']), out))
