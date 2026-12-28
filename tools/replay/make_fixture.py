"""Makes the test replays in test/replays out of real ones, with everything that says who played taken out.

    python tools/replay/make_fixture.py battle.wowsreplay random-15.11              a whole battle
    python tools/replay/make_fixture.py battle.wowsreplay coop-left-15.11 --cut 60  only its first 60 seconds
    python tools/replay/make_fixture.py --expect                                    the summaries again, after a change to the engine

Writes <name>.wowsreplay and <name>.json.gz, the summary the engine gives for it. Needs the replays_unpack checkout
and pycryptodomex, as the engine's command line does. The tests need neither.

A replay names up to 24 people with their accounts, clans and chat, and this repository is public. So nothing is kept
because it looked harmless: the roster and the results are written anew from the fields the engine reads, with made-up
names, accounts, clans, messages and earnings, and packets and calls the engine does not use are dropped. Before
anything is written the result is searched for every name, account, clan and id the original had, and the engine has to
give the same summary for both apart from what was replaced.
"""
import glob
import gzip
import json
import logging
import os
import struct
import sys
import zlib
from io import BytesIO

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', '..', 'test', 'replays')
sys.path[:0] = [HERE, os.path.join(HERE, 'replays_unpack')]
sys.path.append(os.path.join(HERE, 'shims'))
import decklog_replay as dr  # noqa: E402

DATE = '01.01.2026 12:00:00'
# the game's number of the battle, made up from the test replay's name, so that two of them are never one battle
arena_of = lambda name: 3 * 10 ** 15 + zlib.crc32(name.encode())
# what the engine reads of a roster entry; every other field is left out
ROSTER = ('accountDBID', 'clanColor', 'clanTag', 'id', 'isAbuser', 'isConnected', 'isHidden', 'maxHealth', 'name', 'prebattleId', 'realm',
          'shipConfigDump', 'shipId', 'shipParamsId', 'teamId')
META = ('clientVersionFromXml', 'gameType', 'mapId', 'mapName', 'matchGroup')
COMMON = ('winner_team_id', 'win_type_id', 'team_build_type_id', 'duration_sec', 'map_type_id', 'scenario_name', 'game_mode')
BASE_CREATE, CELL_CREATE, CREATE, PROPERTY, METHOD, RESULTS, MAP, OWN_POSITION = 0x0, 0x1, 0x5, 0x7, 0x8, 0x22, 0x28, 0x2c


# ---- writing ------------------------------------------------------------------
def pickled(v):
    """A pickle of plain data as the game's Python 2 writes it: bytes stay bytes, which Python 3's own pickler cannot do."""
    def put(v):
        if v is None:
            return b'N'
        if v is True or v is False:
            return b'\x88' if v else b'\x89'
        if isinstance(v, int):
            if -2 ** 31 <= v < 2 ** 31:
                return b'J' + struct.pack('<i', v)
            raw = v.to_bytes(v.bit_length() // 8 + 1, 'little', signed=True)
            return b'\x8a' + bytes([len(raw)]) + raw
        if isinstance(v, float):
            return b'G' + struct.pack('>d', v)
        if isinstance(v, bytes):
            return (b'U' + bytes([len(v)]) if len(v) < 256 else b'T' + struct.pack('<i', len(v))) + v
        if isinstance(v, str):
            raw = v.encode('utf-8')
            return b'X' + struct.pack('<I', len(raw)) + raw
        if isinstance(v, list):
            return b'](' + b''.join(put(x) for x in v) + b'e'
        if isinstance(v, tuple):
            return b'(' + b''.join(put(x) for x in v) + b't'
        raise TypeError(type(v))
    return b'\x80\x02' + put(v) + b'.'


def blob(raw):
    return (bytes([len(raw)]) if len(raw) < 255 else b'\xff' + struct.pack('<I', len(raw))[:3]) + raw


def unblob(raw):
    return raw[4:] if raw[:1] == b'\xff' else raw[1:]


def sized(raw):
    return struct.pack('<I', len(raw)) + raw


def container(meta, stream):
    """The .wowsreplay file for a packet stream: the reverse of split_container and decrypt_payload."""
    from Cryptodome.Cipher import Blowfish
    body = zlib.compress(stream, 9)
    body += b'\0' * (-len(body) % 8)
    n = len(body)
    shifted = int.from_bytes(body, 'big') ^ int.from_bytes(b'\0' * 8 + body[:n - 8], 'big')        # each block with the one before it
    cipher = Blowfish.new(dr.BLOWFISH_KEY, Blowfish.MODE_ECB)
    head = json.dumps(meta, separators=(',', ':')).encode()
    return dr.SIGNATURE + struct.pack('<i', 1) + sized(head) + b'\0' * 8 + cipher.encrypt(shifted.to_bytes(n, 'big'))


# ---- taking people out ----------------------------------------------------------
class Anonymiser(object):
    def __init__(self, meta, stream, cut=None, arena=0):
        from replay_unpack.clients.wows import helper
        from replay_unpack.clients.wows.network.packets import PACKETS_MAPPING_12_6
        from replay_unpack.core.entity import Entity
        self.Entity, self.meta, self.cut, self.arena = Entity, meta, cut, arena
        self.version = meta['clientVersionFromXml'].replace(' ', '').split(',')
        self.sink = dr._Sink()
        _, self.consts, vdir = dr._play(self.version, stream, self.sink)
        self.calls = set(Entity._methods_subscriptions)               # what the engine listens to
        self.values = set(Entity._properties_subscriptions)
        self.defs = helper.Definitions(vdir)
        self.kinds = (set(PACKETS_MAPPING_12_6) - {0x2b}) | {OWN_POSITION}
        self.names, self.accounts, self.clans, self.parties = {}, {}, {}, {}
        self.secrets = set()                                          # every original text and number that names somebody
        self.messages = 0
        self.bots = {p.get('name') for p in self.sink.players.values() if p.get('bot')}       # named by the game, so they stay
        for p in self.sink.players.values():
            self.name(p.get('name'))
            self.account(p.get('accountDBID'))
            self.clan(p.get('clanTag'))
        self.stream = b''.join(self.packets(stream))
        self.head = {k: meta[k] for k in META if k in meta}
        self.head.update(dateTime=DATE, playerName=self.name(meta.get('playerName')),
                         vehicles=[{'shipId': v.get('shipId'), 'relation': v.get('relation'), 'id': i, 'name': self.name(v.get('name'))}
                                   for i, v in enumerate(meta.get('vehicles', []))])

    def new(self, table, old, make):
        if not old:
            return old
        if old not in table:
            table[old] = make(len(table) + 1)
            self.secrets.add(old)
        return table[old]

    def name(self, v):
        return v if v in self.bots else self.new(self.names, v, lambda n: 'Captain_%02d' % n)

    def account(self, v):
        return v if isinstance(v, int) and v < 0 else self.new(self.accounts, v, lambda n: 1000000000 + n)

    def clan(self, v):
        return self.new(self.clans, v, lambda n: 'CLN%d' % n)

    def party(self, v):
        return self.parties.setdefault(v, len(self.parties) + 1) if v else v

    def packets(self, stream):
        ents, off, end = {}, 0, b''
        avatar = self.Entity(0, self.defs.get_entity_def_by_name('Avatar'))
        while off < len(stream):
            size, kind, t = struct.unpack_from('<IIf', stream, off)
            head, d = stream[off + 4:off + 12], stream[off + 12:off + 12 + size]
            off += 12 + size
            if self.cut and t > self.cut:
                continue
            end = head[4:]
            if kind not in self.kinds:
                continue
            if kind == BASE_CREATE:
                ents[struct.unpack_from('<i', d)[0]] = avatar
                d = d[:10] + b'\0' * (len(d) - 10)
            elif kind == CELL_CREATE:
                ents[struct.unpack_from('<i', d)[0]] = avatar
            elif kind == CREATE:
                ent = ents[struct.unpack_from('<i', d)[0]] = self.Entity(0, self.defs.get_entity_def_by_index(struct.unpack_from('<h', d, 4)[0]))
                d = d[:38] + sized(self.created(ent, d[42:]))
            elif kind in (PROPERTY, METHOD):
                eid, index = struct.unpack_from('<II', d)
                ent = ents.get(eid)
                if ent is None:
                    continue
                if kind == METHOD:
                    method = ent._methods[index]
                    if ent.get_name() + '_' + method.get_name() not in self.calls:
                        continue
                    d = d[:8] + sized(self.call(method, d[12:]))
                else:
                    prop = ent.client_properties[index].get_name()
                    if ent.get_name() == 'Vehicle' and 'Vehicle_' + prop not in self.values and len(d) <= 16:
                        continue                                      # a number nothing reads
            elif kind == RESULTS:
                raw = json.dumps(self.results(json.loads(d[4:])), separators=(',', ':')).encode()
                d = sized(raw)
            elif kind == MAP:
                d = d[:4] + b'\0' * 8 + d[12:]                          # the number of the battle
            yield struct.pack('<I', len(d)) + head + d
        yield struct.pack('<II', 0, 0xffff) + end                       # an empty packet the parser does not know: when the recording ends

    @staticmethod
    def pieces(types, raw):
        """[(type, the bytes it took)] for values written one after another."""
        io, out = BytesIO(raw), []
        for read in types:
            start = io.tell()
            read(io)
            out.append(raw[start:io.tell()])
        return out, io.read()

    def created(self, ent, raw):
        """A new entity's values, without the recorder's captain and the ship's own copy of its fittings."""
        io, out = BytesIO(raw), raw[:1]
        for _ in range(io.read(1)[0]):
            index = io.read(1)
            prop, start = ent.client_properties[index[0]], io.tell()
            prop.create_from_stream(io)
            value = raw[start:io.tell()]
            if prop.get_name() in ('crewConfig', 'shipConfig'):
                value = blob(b'\0' * len(unblob(value)))
            out += index + value
        return out

    def call(self, method, raw):
        size = method._variable_header_size
        args, rest = self.pieces([lambda io, a=a: a.type.create_from_stream(io, size) for a in method._arguments], raw)
        name = method.get_name()
        if name == 'onChatMessage':
            self.messages += 1
            args[2:] = [blob(b'Message %d' % self.messages)] + [blob(b'') for _ in args[3:]]
        elif name in ('onArenaStateReceived', 'onGameRoomStateChanged', 'onNewPlayerSpawnedInBattle'):
            for i, a in enumerate(method._arguments):
                if a.name in ('playersStates', 'playersData', 'botsStates', 'botsData'):
                    args[i] = blob(self.roster(unblob(args[i]), a.name.startswith('bots')))
                elif a.name == 'arenaUniqueId':
                    was = struct.unpack('<q', args[i])[0]
                    if was:
                        self.secrets.add(was)
                    args[i] = struct.pack('<q', self.arena)
                elif a.name != 'teamBuildTypeId':
                    args[i] = blob(pickled([]))
        return b''.join(args) + rest

    def roster(self, raw, bots):
        if not raw:
            return raw
        keys = getattr(self.consts, 'id_property_map_bots', self.consts.id_property_map) if bots else self.consts.id_property_map
        as_was = lambda new, old: new.encode() if isinstance(old, bytes) else new
        out = []
        for entry in dr.safe_loads(raw):
            rows = []
            for key, v in entry:
                field = keys.get(key)
                if field not in ROSTER:
                    continue
                if field in ('name', 'clanTag') and v:
                    v = as_was((self.name if field == 'name' else self.clan)(dr._text(v)), v)
                elif field == 'accountDBID':
                    v = self.account(v)
                elif field == 'prebattleId':
                    v = self.party(v)
                elif field == 'shipConfigDump' and isinstance(v, bytes):
                    v = self.fittings(v)
                rows.append((key, v))
            out.append(rows)
        return pickled(out)

    def fittings(self, raw):
        """A ship's fittings with whatever follows the part the engine reads blanked: it may number the captain."""
        items = dr._items_table(dr._version_dir(self.version))
        want, n = dr.ship_build(raw, items), len(raw) // 4
        if want is None:
            return b'\0' * len(raw)
        while n and dr.ship_build(raw[:4 * (n - 1)] + b'\0' * (len(raw) - 4 * (n - 1)), items) == want:
            n -= 1
        return raw[:4 * n] + b'\0' * (len(raw) - 4 * n)

    def results(self, r):
        c, public = self.consts, {}
        for acc, row in (r.get('playersPublicInfo') or {}).items():
            new = dict(zip(c.CLIENT_PUBLIC_RESULTS, row, strict=False))
            for k, v in new.items():
                if k.endswith('db_id'):                                # the player, and who sank them
                    new[k] = self.account(v)
                elif k in ('name', 'clan_tag'):
                    new[k] = (self.name if k == 'name' else self.clan)(v)
                elif k == 'interactions':
                    new[k] = {str(self.account(int(a))): x for a, x in (v or {}).items()}
                elif k == 'clan_id' and v:
                    self.secrets.add(v)
                    new[k] = 0
                elif k in ('prebattle_id', 'initial_prebattle_id'):
                    new[k] = self.party(v)
                elif k == 'rank_info_dump' or k not in ('achievements', 'home_realm') and not isinstance(v, (int, float)):
                    new[k] = None
            public[str(self.account(int(acc)))] = [new[k] for k in c.CLIENT_PUBLIC_RESULTS[:len(row)]]
        self.secrets.update(x for x in (r.get('arenaUniqueID'), r.get('accountDBID')) if x)
        common = [v if k in COMMON else None for k, v in zip(c.COMMON_RESULTS, r.get('commonList') or [], strict=False)]
        private = [self.earnings(k, v) for k, v in zip(c.PLAYER_PRIVATE_RESULTS, r.get('privateDataList') or [], strict=False)]
        return {'playersPublicInfo': public, 'commonList': common, 'privateDataList': private}

    def earnings(self, key, v):
        """The recorder's credits and experience: every figure replaced by one of its own, so a mix-up of two still shows."""
        count = [1000]

        def made_up(x):
            if isinstance(x, bool) or x is None:
                return x
            if isinstance(x, (int, float)):
                count[0] += 1
                return count[0] if isinstance(x, int) else count[0] / 8
            if isinstance(x, dict):
                return {k: made_up(y) for k, y in x.items() if k in ('sse', 'base', 'mod')}
            if isinstance(x, list) and len(x) >= 2 and isinstance(x[0], (int, str)) and not isinstance(x[0], bool) and key == 'subtotal_economics':
                return x[:1] + [made_up(y) for y in x[1:]]               # [the game's name or number of a bonus, figures]
            return [made_up(y) for y in x] if isinstance(x, list) else None
        if key == 'premium_type':
            return 1
        return made_up(v) if key in ('init_economics', 'common_economics', 'subtotal_economics') else None

    # ---- proof ----------------------------------------------------------------------
    def left_behind(self):
        """How many of the original names, accounts, clans and ids can still be found, in any form they are written in."""
        text = json.dumps(self.head).encode() + self.stream
        for key in ('dateTime', 'playerID'):
            if self.meta.get(key):
                self.secrets.add(self.meta[key])
        found = 0
        for s in self.secrets:
            forms = []
            if isinstance(s, str):
                if len(s) < 4:                                        # two or three letters turn up by chance: looked for as a whole value
                    forms = [b'"' + s.encode() + b'"', b'U' + bytes([len(s.encode())]) + s.encode(), b'X' + struct.pack('<I', len(s.encode())) + s.encode()]
                else:
                    forms = [s.encode('utf-8'), s.encode('utf-16-le')]
            elif abs(s) >= 10 ** 6:
                forms = [str(s).encode()] + [s.to_bytes(8 if s >= 2 ** 32 else 4, order, signed=s < 0) for order in ('little', 'big')]
            found += any(f in text for f in forms)
        return found

    def same_battle(self, before, after):
        """The fields whose summary differs although nothing in them was replaced."""
        def plain(s):
            s = json.loads(json.dumps(s))
            for k in ('id', 'eco', 'file'):
                s.pop(k)
            s['meta'].pop('date')
            s['meta'].pop('arena')
            s['chat'] = [row[:3] for row in s['chat']]
            for p in s['players']:
                for k in ('name', 'clan', 'acc', 'div'):
                    p.pop(k)
            return s
        a, b = plain(before), plain(after)
        return [k for k in a if a[k] != b.get(k)]


def make(path, name, cut=None):
    with open(path, 'rb') as f:
        meta, payload = dr.split_container(f.read())
    stream = zlib.decompress(dr.decrypt_payload(payload))
    who = Anonymiser(meta, stream, cut, arena_of(name))
    data = container(who.head, who.stream)
    after = dr.analyze_bytes(data)
    if cut:                                                             # the original, cut the same way
        off, kept = 0, []
        while off < len(stream):
            size, _, t = struct.unpack_from('<IIf', stream, off)
            if t <= cut:
                kept.append(stream[off:off + 12 + size])
            off += 12 + size
        stream = b''.join(kept)
    differs, left = who.same_battle(dr.analyze_stream(meta, stream), after), who.left_behind()
    if left or differs:
        sys.exit('Not written: %d of the original names or numbers are still in it; fields that differ: %s' % (left, ', '.join(differs) or 'none'))
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, name + '.wowsreplay'), 'wb') as f:
        f.write(data)
    print('%s: %d people made anonymous, %.0f KB' % (name, len(who.names), len(data) / 1024))


def expect():
    for path in sorted(glob.glob(os.path.join(OUT, '*.wowsreplay'))):
        with open(path, 'rb') as f:
            summary = dr.analyze_bytes(f.read(), os.path.basename(path))
        with open(path[:-len('.wowsreplay')] + '.json.gz', 'wb') as f:
            f.write(gzip.compress(json.dumps(summary, separators=(',', ':')).encode(), 9, mtime=0))
        m = summary['meta']
        print('%s: %s, %s, %d players, %d hits' % (os.path.basename(path), m['mapName'], m['result'] or 'no result', len(summary['players']), len(summary['hits'])))


if __name__ == '__main__':
    logging.getLogger().setLevel(logging.CRITICAL + 1)
    logging.getLogger('replay_unpack').setLevel(logging.CRITICAL + 1)
    args = sys.argv[1:]
    cut = float(args.pop(args.index('--cut') + 1)) if '--cut' in args else None
    names = [a for a in args if not a.startswith('--')]
    if len(names) == 2:
        make(names[0], names[1], cut)
    elif names or '--expect' not in args:
        sys.exit(__doc__)
    expect()
