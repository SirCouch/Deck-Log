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
import bisect
import importlib.util
import io
import json
import math
import os
import pickle
import statistics
import struct
import zlib
from collections import Counter, defaultdict

ENGINE_VERSION = 4
UNIT_M = 30.0            # metres per world unit
SIGNATURE = b'\x12\x32\x34\x11'
BLOWFISH_KEY = bytes([0x29, 0xB7, 0xC9, 0x09, 0x38, 0x3F, 0x84, 0x88, 0xFA, 0x98, 0xEC, 0x4E, 0x13, 0x19, 0x79, 0xFB])
SPECIES = {'Destroyer': 'DD', 'Cruiser': 'CA', 'Battleship': 'BB', 'AirCarrier': 'CV', 'Submarine': 'SS'}
HIT_ENTITY = 3           # collision type: the shell struck a ship
AP_OUTCOMES = (0, 1, 2, 4)   # pen, ricochet, citadel, overpen: only armour-piercing shells produce these
MAP_SIZES = {}           # filled from map_sizes.json when present
SALVO_COLS = ['t', 'o', 'n', 'sec', 'ap', 'hits', 't1', 'rng', 'tg', 'ahead', 'long', 'side', 'miss', 'tspd', 'beta',
              'ox', 'oz', 'lx', 'lz',                       # where the shells left and the centre of where they landed (world units, 30 m each)
              # review data, main-battery salvos with a visible target only:
              'T', 'v0',                                    # flight time s, muzzle velocity m/s
              'px', 'pz', 'hd', 'crs', 'kn', 'acc', 'om', 'rud',  # target when the guns fired: position, heading, course, knots, kn/s, turn deg/s, rudder deg
              'ax', 'az', 'ahd',                            # target when the shells arrived
              'slx', 'slz', 'tlx', 'tlz',                   # where it would have been: holding course and speed / continuing its turn
              'path', 'sh']                                 # its real path in between; each shell's landing offset in metres and whether it hit
KNOT = 2.6854 / 30.0     # world units per second for one knot (the game runs ships 5.22 times faster than scale)
SPEED_RAW = 5.22         # serverSpeedRaw per knot
HIT_COLS = ['t', 'o', 'v', 'beta', 'r', 'ma', 'sec', 'ap']


# --------------------------------------------------------------------------
# container
# --------------------------------------------------------------------------
def split_container(data):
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
    return json.loads(blocks[0].decode('utf-8')), data[off:]


def decrypt_payload(payload):
    """Blowfish-ECB with the previous plaintext block XORed in. CLI only; the page does this step in JavaScript."""
    try:
        from Cryptodome.Cipher import Blowfish
    except ImportError:
        from Crypto.Cipher import Blowfish
    cipher = Blowfish.new(BLOWFISH_KEY, Blowfish.MODE_ECB)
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


def safe_loads(blob):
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
        self.health = defaultdict(list)    # entity -> [(t, hp)]
        self.fire_main = defaultdict(list)
        self.fire_sec = defaultdict(list)
        self.players = {}                  # player id -> dict
        self.results = None
        self.damage = None
        self.avatar = None
        self.created = {}                  # entity -> (x, z) at creation, for objects that never move
        self.props = {'ruddersAngle': defaultdict(list), 'serverSpeedRaw': defaultdict(list), 'speedSignDir': defaultdict(list)}


def _load_py(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


_SHIPS_CACHE = {}


def distill_ships(game_params_path):
    """{ship id: [index, tier, species]} from a replays_unpack game_params.py"""
    by_id = _load_py(game_params_path, 'decklog_gp').BY_ID
    return {str(k): [v.get('index', ''), v.get('level') or 0, (v.get('typeinfo') or {}).get('species') or '']
            for k, v in by_id.items() if (v.get('typeinfo') or {}).get('type') == 'Ship'}


def _ships_table(vdir):
    if vdir not in _SHIPS_CACHE:
        table = {}
        try:
            js = os.path.join(vdir, 'ships.json')
            if os.path.isfile(js):
                with open(js) as f:
                    table = json.load(f)
            elif os.path.isfile(os.path.join(vdir, 'game_params.py')):
                table = distill_ships(os.path.join(vdir, 'game_params.py'))
        except Exception:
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


def _play(version, stream, sink):
    from replay_unpack.clients import wows
    from replay_unpack.clients.wows.network.packets import Position, PlayerPosition, BattleStats, EntityCreate
    from replay_unpack.core import IBattleController
    from replay_unpack.core.entity import Entity

    vdir = _version_dir(version)
    consts = _load_py(os.path.join(vdir, 'constants.py'), 'decklog_constants_' + os.path.basename(vdir))

    class Controller(IBattleController):
        def __init__(self):
            self._entities = {}
            self._map = None

        @property
        def entities(self):
            return self._entities

        def create_entity(self, entity):
            self._entities[entity.id] = entity

        def destroy_entity(self, entity):
            self._entities.pop(entity.id, None)

        def on_player_enter_world(self, entity_id):
            sink.avatar = entity_id

        @property
        def map(self):
            return self._map

        @map.setter
        def map(self, value):
            self._map = value

        def get_info(self):
            return {}

    class Player(wows.ReplayPlayer):
        def _get_controller(self, version):
            return Controller()

        def _get_packets_mapping(self, version):
            m = dict(super(Player, self)._get_packets_mapping(version))
            if m.get(0x22) is BattleStats:     # 12.6+ numbering: own-ship position moved to 0x2c
                m.pop(0x2b, None)
                m[0x2c] = PlayerPosition
            return m

        def _process_packet(self, time, packet):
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

    # replays_unpack keeps subscriptions on the class; start clean every run
    Entity._methods_subscriptions.clear()
    Entity._properties_subscriptions.clear()
    Entity._nested_properties_subscription.clear()

    maps = {1: consts.id_property_map, 2: getattr(consts, 'id_property_map_bots', consts.id_property_map)}

    def roster(blob, kind):
        if not blob:
            return
        for entry in safe_loads(blob):
            d = {}
            for key, value in entry:
                name = maps[kind].get(key)
                if name in ('accountDBID', 'avatarId', 'clanTag', 'id', 'maxHealth', 'name', 'prebattleId', 'shipId', 'shipParamsId', 'teamId', 'realm'):
                    d[name] = _text(value)
            if 'id' in d:
                d['bot'] = kind == 2
                sink.players.setdefault(d['id'], {}).update(d)

    # Methods arrive with positional or named arguments depending on the definition file.
    def arg(args, kwargs, name, index):
        if name in kwargs:
            return kwargs[name]
        vals = list(args) + list(kwargs.values())
        return vals[index] if len(vals) > index else None

    def on_arena(avatar, *a, **kw):
        roster(arg(a, kw, 'playersStates', 3), 1)
        roster(arg(a, kw, 'botsStates', 4), 2)

    def on_roster(avatar, *a, **kw):
        roster(arg(a, kw, 'playersData', 0), 1)
        roster(arg(a, kw, 'botsData', 1), 2)

    def on_shots(avatar, *a, **kw):
        packs = arg(a, kw, 'shots', 0) or []
        t = sink.t
        for pack in packs:
            owner, ids = pack['ownerID'], []
            for s in pack['shots']:
                ids.append(s['shotID'])
                sink.shots[(owner, s['shotID'])] = (t, s['pos'][0], s['pos'][2], s['tarPos'][0], s['tarPos'][2], s['serverTimeLeft'], s.get('speed') or 0.0)
            sink.packs.append((t, owner, pack['salvoID'], pack['paramsID'], ids))

    # Torpedoes: 'dir' is the velocity in world units a second. Later packets give new positions
    # for the ones that change course (homing and course-changing torpedoes).
    def on_torpedoes(avatar, *a, **kw):
        t = sink.t
        for pack in arg(a, kw, 'torpedoes', 0) or []:
            owner = pack['ownerID']
            for tp in pack['torpedoes']:
                key = (owner, tp['shotID'])
                if key in sink.torps:
                    sink.torp_done.append(sink.torps.pop(key))
                sink.torps[key] = {'o': owner, 'params': pack['paramsID'], 'v': (tp['dir'][0], tp['dir'][2]),
                                   'pts': [(t, tp['pos'][0], tp['pos'][2])], 'end': None}

    def on_torpedo_fix(avatar, *a, **kw):
        tp = sink.torps.get((arg(a, kw, 'ownerID', 0), arg(a, kw, 'shotID', 1)))
        pos = arg(a, kw, 'serverPos', 2)
        try:
            if tp is not None and tp['end'] is None:
                tp['pts'].append((sink.t, float(pos[0]), float(pos[2])))
        except (TypeError, ValueError, IndexError):
            pass

    def on_kills(entity, *a, **kw):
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
                sink.kills[(pack['ownerID'], k['shotID'])] = (t, pack['hitType'], k['pos'][0], k['pos'][2], angle)

    def on_death(avatar, *a, **kw):
        sink.deaths.append((sink.t, arg(a, kw, 'killedVehicleId', 0), arg(a, kw, 'fraggerVehicleId', 1), arg(a, kw, 'typeDeath', 2)))

    def on_minimap(avatar, *a, **kw):
        t = sink.t
        for e in arg(a, kw, 'shipsMinimapDiff', 0) or []:
            v = e['packedData']
            x = (v & 2047) / 2047.0 * 5000.0 - 2500.0
            z = ((v >> 11) & 2047) / 2047.0 * 5000.0 - 2500.0
            yaw = ((v >> 22) & 255) / 255.0 * 2 * math.pi - math.pi
            if x > -2499.0 or z > -2499.0:
                sink.mini[e['vehicleID']].append((t, x, z, yaw))

    def on_damage_stat(avatar, *a, **kw):
        try:
            update = safe_loads(arg(a, kw, 'blob', 0))
            if isinstance(update, dict):
                sink.damage = _merge(sink.damage, update)
        except Exception:
            pass

    def on_health(entity, value, *rest):
        try:
            sink.health[entity.id].append((sink.t, float(value)))
        except (TypeError, ValueError):
            pass

    sub = Entity.subscribe_method_call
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
    sub('Avatar', 'updateMinimapVisionInfo', on_minimap)
    sub('Avatar', 'receiveDamageStat', on_damage_stat)
    sub('Vehicle', 'shootOnClient', lambda e, *a: sink.fire_main[e.id].append(sink.t))
    sub('Vehicle', 'shootATBAGuns', lambda e, *a: sink.fire_sec[e.id].append(sink.t))
    Entity.subscribe_property_change('Vehicle', 'health', on_health)
    for prop in sink.props:
        Entity.subscribe_property_change('Vehicle', prop, (lambda name: lambda entity, value, *rest: sink.props[name][entity.id].append((sink.t, value)))(prop))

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
    pts = []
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
        run = sum(math.hypot(b[1] - a[1], b[2] - a[2]) for a, b in zip(pts, pts[1:]))
        left = speed * 10.0 if run_limit is None else max(0.0, run_limit - run)
        dt = min(left / speed, t_end - pts[-1][0])
        if dt > 0.1:
            pts.append((pts[-1][0] + dt, pts[-1][1] + ux * speed * dt, pts[-1][2] + uz * speed * dt))
    return (kind if kind in (2, 3) else 0), thin_path(pts)


def analyze_stream(meta, stream, file_name=''):
    version = meta.get('clientVersionFromXml', '').replace(' ', '').split(',')
    sink = _Sink()
    controller, consts, vdir = _play(version, stream, sink)
    ents = controller.entities

    # ---- roster ----------------------------------------------------------
    ships_db = _ships_table(vdir)
    relation = {v.get('name'): v.get('relation') for v in meta.get('vehicles', [])}
    players, by_ent = [], {}
    for p in sink.players.values():
        ent = p.get('shipId')
        if not ent or 'teamId' not in p:
            continue
        info = ships_db.get(str(p.get('shipParamsId'))) or ['', 0, '']
        index = info[0]
        rec = {
            'e': ent, 'name': p.get('name', '?'), 'clan': p.get('clanTag') or '', 'team': p.get('teamId'),
            'rel': relation.get(p.get('name'), 1 if p.get('bot') else None),
            'ship': p.get('shipParamsId'), 'acc': p.get('accountDBID') or 0, 'hp': p.get('maxHealth') or 0,
            'div': p.get('prebattleId') or 0, 'bot': bool(p.get('bot')),
            'cls': SPECIES.get(info[2], ''), 'tier': info[1] or 0,
            'shipName': index.split('_', 1)[1].replace('_', ' ') if '_' in index else index,
        }
        players.append(rec)
        by_ent[ent] = rec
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

    # ---- tracks ----------------------------------------------------------
    tracks = {e: _Track(sink.pos.get(e, []), sink.mini.get(e, [])) for e in by_ent}
    died = {}
    for t, victim, killer, kind in sink.deaths:
        died.setdefault(victim, (t, killer))
    for p in players:
        d = died.get(p['e'])
        p['died'] = round(d[0], 1) if d else None
        p['killer'] = d[1] if d else None

    def alive(e, t):
        d = died.get(e)
        return d is None or t <= d[0] + 1.0

    # battle clock: first moment any ship has moved
    t_start = 0.0
    starts = []
    for e, tr in tracks.items():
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

    # ---- shells ----------------------------------------------------------
    ratios = []
    for key, k in sink.kills.items():
        s = sink.shots.get(key)
        if s and s[5] > 1.0 and k[0] > s[0]:
            ratios.append((k[0] - s[0]) / s[5])
    k_time = statistics.median(ratios) if len(ratios) >= 20 else 0.36

    # main battery or secondary: which fire event each ammo type coincides with
    votes = defaultdict(lambda: [0, 0])
    for t, owner, salvo, params, ids in sink.packs:
        for which, times in ((0, sink.fire_main.get(owner)), (1, sink.fire_sec.get(owner))):
            if times:
                i = bisect.bisect_left(times, t - 0.05)
                if i < len(times) and times[i] <= t + 0.05:
                    votes[(owner, params)][which] += 1
    secondary = {k for k, v in votes.items() if v[1] > v[0]}

    ap_like = set()
    shot_params = {}
    for t, owner, salvo, params, ids in sink.packs:
        for sid in ids:
            shot_params[(owner, sid)] = params
    for key, k in sink.kills.items():
        if k[1] >> 5 == HIT_ENTITY and (k[1] & 31) in AP_OUTCOMES and key in shot_params:
            ap_like.add((key[0], shot_params[key]))

    def nearest(point_x, point_z, t, teams_excluded, limit, precise=True):
        best = None
        for e, tr in tracks.items():
            if team_of.get(e) in teams_excluded or not alive(e, t):
                continue
            q = tr.precise(t) if precise else tr.any(t)
            if not q:
                continue
            d = math.hypot(q[1] - point_x, q[2] - point_z)
            if d <= limit and (best is None or d < best[0]):
                best = (d, e, q)
        return best

    # ---- salvos: where each one landed relative to its target ----------------
    grouped = {}
    for t, owner, salvo, params, ids in sink.packs:
        g = grouped.setdefault((owner, salvo, params), [t, []])
        g[1].extend(ids)
    salvos = []
    for (owner, salvo, params), (t0, ids) in grouped.items():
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
        row = {'t': round(t0, 1), 'o': owner, 'n': n, 'sec': 1 if (owner, params) in secondary else 0,
               'ap': 1 if (owner, params) in ap_like else 0, 'hits': hits, 't1': round(t1, 1),
               'rng': round(math.hypot(lx - ox, lz - oz) * UNIT_M),
               'ox': round(ox, 1), 'oz': round(oz, 1), 'lx': round(lx, 1), 'lz': round(lz, 1)}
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
                r1 = lambda v: round(v, 1)
                row.update({
                    'T': r1(flight), 'v0': round(v0 / n),
                    'px': r1(st0['x']), 'pz': r1(st0['z']), 'hd': round(math.degrees(st0['yaw'])), 'crs': round(math.degrees(_wrap(st0['course']))),
                    'kn': r1(st0['kn']), 'acc': round(st0['acc'], 2), 'om': round(math.degrees(st0['omega']), 2), 'rud': round(math.degrees(st0['rud'])),
                    'ax': r1(q[1]), 'az': r1(q[2]), 'ahd': round(math.degrees(q[3])),
                    'slx': r1(sl[0]), 'slz': r1(sl[1]), 'tlx': r1(tl[0]), 'tlz': r1(tl[1]), 'path': path, 'sh': sh,
                })
        salvos.append(row)
    salvos.sort(key=lambda r: r['t'])

    # ---- secondary guns, for the map: they fire all battle under one salvo number, so the shells
    # of each ship are gathered by half second and by the eighth of the compass they flew toward:
    # [t fired, owner, shells, from x, z, to x, z, t landed]
    bursts = {}
    for t, owner, salvo, params, ids in sink.packs:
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
    sec_fire = []
    for (owner, _, _), b in sorted(bursts.items(), key=lambda kv: kv[1][1] / max(1, kv[1][0])):
        n = b[0]
        if n and b[6] / n - b[1] / n < 60.0:
            sec_fire.append([round(b[1] / n, 1), owner, n] + [round(v / n, 1) for v in b[2:]])

    # ---- torpedoes: each one's run, for the map ---------------------------------
    launched = sink.torp_done + list(sink.torps.values())
    reach = {}                              # torpedo type -> longest run of one that ran out of range in this battle
    for tp in launched:
        if tp['end'] and tp['end'][1] >> 5 == 0:
            kind, pts = torpedo_path(tp, None, t_end)
            run = sum(math.hypot(b[1] - a[1], b[2] - a[2]) for a, b in zip(pts, pts[1:]))
            reach[tp['params']] = max(reach.get(tp['params'], 0.0), run)
    torps = []
    for tp in launched:
        if tp['o'] not in by_ent:
            continue
        kind, pts = torpedo_path(tp, reach.get(tp['params']), t_end)
        if len(pts) < 2:
            continue
        row = [tp['o'], kind]
        for p in pts:
            row += [round(p[0], 1), round(p[1], 1), round(p[2], 1)]
        torps.append(row)
    torps.sort(key=lambda r: r[2])

    # ---- hits: at what angle each ship was struck ------------------------------
    hits = []
    for (owner, sid), k in sink.kills.items():
        if k[1] >> 5 != HIT_ENTITY or owner not in by_ent:
            continue
        s = sink.shots.get((owner, sid))
        if not s:
            continue
        found = nearest(k[2], k[3], k[0], (team_of.get(owner),), 14.0)
        if not found:
            continue
        d, victim, q = found
        params = shot_params.get((owner, sid))
        hits.append({
            't': round(k[0], 1), 'o': owner, 'v': victim,
            'beta': round(math.degrees(_wrap(math.atan2(s[1] - q[1], s[2] - q[2]) - q[3]))),
            'r': k[1] & 31,
            'ma': round(math.degrees(k[4]), 1) if k[4] is not None else None,
            'sec': 1 if (owner, params) in secondary else 0,
            'ap': 1 if (owner, params) in ap_like else 0,
        })
    hits.sort(key=lambda r: r['t'])

    # ---- output tracks, health, objectives -------------------------------------
    out_tracks = {}
    for e, tr in tracks.items():
        if not tr.all:
            continue
        arr = []
        t = math.ceil(tr.all[0][0] / 2.0) * 2.0
        last = tr.all[-1][0]
        while t <= last + 0.01:
            q = tr.any(t, 5.0)
            if q and alive(e, t):
                arr += [int(t), round(q[1]), round(q[2]), round(math.degrees(q[3]))]
            t += 2.0
        out_tracks[str(e)] = arr

    out_health = {}
    for e, series in sink.health.items():
        if e not in by_ent or not series:
            continue
        arr, last_t = [], -9.0
        for t, hp in series:
            if t - last_t >= 1.0 or hp <= 0:
                arr += [round(t, 1), round(hp)]
                last_t = t
            else:
                arr[-1] = round(hp)
        out_health[str(e)] = arr

    caps = []
    winner = None
    for ent in ents.values():
        try:
            name = ent.get_name()
        except Exception:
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

    # ---- map -------------------------------------------------------------------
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

    # ---- scoreboard from the post-battle block (present when the recorder stayed to the end)
    if isinstance(sink.results, dict):
        names = getattr(consts, 'CLIENT_PUBLIC_RESULTS', ())
        by_acc = {p['acc']: p for p in players if p['acc']}
        by_name = {p['name']: p for p in players}
        for raw in (sink.results.get('playersPublicInfo') or {}).values():
            if not isinstance(raw, list):
                continue
            r = dict(zip(names, raw))
            p = by_acc.get(r.get('account_db_id')) or by_name.get(r.get('name'))
            if not p:
                continue
            num = lambda key: r.get(key) if isinstance(r.get(key), (int, float)) else 0
            p['res'] = {
                'dmg': round(num('damage')), 'xp': round(num('raw_exp')), 'kills': num('ships_killed'),
                'shots': sum(num(k) for k in ('shots_main_ap', 'shots_main_he', 'shots_main_cs')),
                'hits': sum(num(k) for k in ('hits_main_ap', 'hits_main_he', 'hits_main_cs')),
                'pot': round(num('agro_art') + num('agro_tpd')), 'spot': round(num('scouting_damage')),
                'life': num('life_time_sec'),
            }
    my_damage = None
    if isinstance(sink.damage, dict):
        total = 0.0
        for key, value in sink.damage.items():
            try:
                if key[1] == 0:
                    total += float(value[1])
            except Exception:
                pass
        my_damage = round(total)
    if me and me.get('res'):
        my_damage = me['res']['dmg']

    date = meta.get('dateTime', '')
    try:
        d, tm = date.split(' ')
        dd, mm, yy = d.split('.')
        date = '%s-%s-%sT%s' % (yy, mm, dd, tm)
    except ValueError:
        pass
    result = None
    if winner is not None and my_team is not None:
        result = 'win' if winner == my_team else ('draw' if winner < 0 else 'loss')

    return {
        'v': ENGINE_VERSION,
        'id': '%s|%s|%s' % (meta.get('dateTime', ''), meta.get('playerName', ''), map_key),
        'file': file_name,
        'meta': {
            'date': date, 'ver': '.'.join(version[:3]), 'map': map_key, 'mapName': _map_title(map_key),
            'mapId': meta.get('mapId'), 'mode': meta.get('matchGroup') or '', 'size': size, 'sizeKnown': size_known,
            'start': round(t_start, 1), 'end': round(t_end, 1), 'me': me['e'] if me else None, 'myTeam': my_team,
            'winner': winner, 'result': result, 'damage': my_damage, 'hasResults': isinstance(sink.results, dict),
            'realm': next((p.get('realm') for p in sink.players.values() if p.get('realm')), ''),
        },
        'players': players, 'tracks': out_tracks, 'health': out_health, 'caps': caps,
        'salvoCols': SALVO_COLS, 'salvos': [[r.get(c) for c in SALVO_COLS] for r in salvos],
        'hitCols': HIT_COLS, 'hits': [[r.get(c) for c in HIT_COLS] for r in hits],
        'deaths': [[round(t, 1), v, k] for t, v, k, kind in sink.deaths],
        'secFire': sec_fire,
        'torps': torps,                     # [owner, kind, t, x, z, t, x, z, ...] (see torpedo_path), oldest launch first
    }


def _map_title(key):
    parts = [w for w in key.split('_') if w]
    if parts and (parts[0].isdigit() or (len(parts[0]) <= 3 and parts[0][1:].isdigit())):
        parts = parts[1:]
    if parts and len(parts[0]) == 2 and parts[0].isupper():
        parts = parts[1:]
    return ' '.join(w[:1].upper() + w[1:] for w in parts) or key


def _load_map_sizes():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'map_sizes.json')
    if os.path.isfile(path):
        with open(path) as f:
            MAP_SIZES.update(json.load(f))


_load_map_sizes()


def analyze_bytes(data, file_name=''):
    """Command-line path: whole file in, summary dict out."""
    meta, payload = split_container(data)
    return analyze_stream(meta, zlib.decompress(decrypt_payload(payload)), file_name)


def analyze_decrypted(meta_json, compressed, file_name=''):
    """Browser path: the page has already split the container and undone the Blowfish layer."""
    meta = json.loads(meta_json)
    if hasattr(compressed, 'to_bytes') and not isinstance(compressed, (bytes, bytearray)):
        compressed = compressed.to_bytes()          # a JavaScript Uint8Array handed over by Pyodide
    result = analyze_stream(meta, zlib.decompress(bytes(compressed)), file_name)
    return json.dumps(result, separators=(',', ':'))


if __name__ == '__main__':
    import sys
    import logging
    logging.disable(logging.CRITICAL)
    if len(sys.argv) < 2:
        sys.exit('usage: python decklog_replay.py battle.wowsreplay [more.wowsreplay ...]  ->  writes battle.decklog.json next to each')
    here = os.path.dirname(os.path.abspath(__file__))
    for candidate in (here, os.path.join(here, 'replays_unpack')):
        if os.path.isdir(os.path.join(candidate, 'replay_unpack')):
            sys.path.insert(0, candidate)
    sys.path.append(os.path.join(here, 'shims'))      # used only when lxml / packaging are not installed
    for path in sys.argv[1:]:
        with open(path, 'rb') as f:
            summary = analyze_bytes(f.read(), os.path.basename(path))
        out = os.path.splitext(path)[0] + '.decklog.json'
        with open(out, 'w') as f:
            json.dump(summary, f, separators=(',', ':'))
        m = summary['meta']
        print('%s: %s, %d players, %d salvos, %d hits -> %s' % (os.path.basename(path), m['mapName'], len(summary['players']), len(summary['salvos']), len(summary['hits']), out))
