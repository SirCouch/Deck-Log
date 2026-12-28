"""The replay/ folder as it ships: built from the sources here, and every game version in it one the engine can read.

A replay is proof for one game version only (test/replay.test.mjs). For a version nobody has made a test replay of yet
this compares what the engine reads of its definitions with the newest version that has one. It matters because neither
side complains by itself: the parser passes over a packet it cannot read, and takes a subscription to a call that no
longer exists, so a renamed call would give battles without hits and no error. update-replay-parser.yml runs this on
every new bundle before it is published.
"""
import glob
import gzip
import hashlib
import importlib.util
import io
import json
import logging
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
BUNDLE, TOOLS = os.path.join(ROOT, 'replay'), os.path.join(ROOT, 'tools', 'replay')
# calls the engine listens to that these versions do not have: the first is how another kind of ship reported hits
ABSENT = {'Vehicle_receiveShotKills'}
TABLES = ('CLIENT_PUBLIC_RESULTS', 'COMMON_RESULTS', 'PLAYER_PRIVATE_RESULTS', 'CLIENT_VEH_INTERACTION_DETAILS', 'INIT_ECONOMICS',
          'COMMON_ECONOMICS', 'SUBTOTAL_ECONOMICS')
LISTS = ('ships', 'items', 'achievements')

number = lambda version: tuple(int(n) for n in version.split('_'))


def read(path):
    with open(path, 'rb') as f:
        return f.read().replace(b'\r\n', b'\n')          # a Windows checkout may have changed the line ends


def read_bytes(path):
    with open(path, 'rb') as f:
        return f.read()


def tested_versions():
    """Game versions with a replay in test/replays, newest last."""
    out = set()
    for path in glob.glob(os.path.join(ROOT, 'test', 'replays', '*.wowsreplay')):
        with open(path, 'rb') as f:
            size = struct.unpack('<4sii', f.read(12))[2]
            out.add('_'.join(json.loads(f.read(size))['clientVersionFromXml'].replace(' ', '').split(',')[:3]))
    return sorted(out, key=number)


def published(rel):
    """A file of this repository as last committed, or None when git cannot say (no git, no checkout, not committed yet).

    update-replay-parser.yml runs the tests on the new bundle before it commits it, so there this is what is published.
    """
    try:
        out = subprocess.run(['git', 'show', 'HEAD:' + rel], cwd=ROOT, capture_output=True, timeout=60)
    except (OSError, subprocess.SubprocessError):
        return None
    return out.stdout if out.returncode == 0 else None


def changed_files(before, now):
    """The files that differ between two zips of parser data (bytes), line ends aside."""
    def files(data):
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            return {n: z.read(n).replace(b'\r\n', b'\n') for n in z.namelist() if not n.endswith('/')}
    a, b = files(before), files(now)
    return sorted(n for n in set(a) | set(b) if a.get(n) != b.get(n))


def shape(t):
    """A value's type as text, with the names and types of its parts."""
    parts = getattr(t, 'attributes', None)
    if parts is not None:
        return '{%s}' % ', '.join('%s: %s' % (k, shape(v)) for k, v in parts.items())
    inner = [shape(v) for k, v in sorted(vars(t).items()) if hasattr(v, 'create_from_stream')]
    return type(t).__name__ + ('<%s>' % ', '.join(inner) if inner else '')


def part(t, path):
    """The type found by following names down from t, or None."""
    for name in path:
        while not hasattr(t, 'attributes'):
            t = next((v for v in vars(t).values() if hasattr(v, 'create_from_stream')), None)
            if t is None:
                return None
        t = t.attributes.get(name)
        if t is None:
            return None
    return t


class ReplayBundleTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        logging.disable(logging.CRITICAL)
        cls.dir = tempfile.mkdtemp()
        with zipfile.ZipFile(os.path.join(BUNDLE, 'engine.zip')) as z:
            z.extractall(cls.dir)
        cls.versions_dir = os.path.join(cls.dir, 'replay_unpack', 'clients', 'wows', 'versions')
        with open(os.path.join(BUNDLE, 'defs', 'index.json')) as f:
            cls.index = json.load(f)
        for v in cls.index['versions']:
            with zipfile.ZipFile(os.path.join(BUNDLE, 'defs', v + '.zip')) as z:
                z.extractall(os.path.join(cls.versions_dir, v))
        cls.path = sys.path[:]
        sys.path.insert(0, cls.dir)
        sys.path.append(os.path.join(cls.dir, 'shims'))
        spec = importlib.util.spec_from_file_location('decklog_shipped', os.path.join(cls.dir, 'decklog_replay.py'))
        cls.engine = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.engine)
        with open(os.path.join(cls.dir, 'decklog_replay.py'), encoding='utf-8') as f:
            cls.mentioned = set(re.findall(r"'(\w+)'", f.read()))          # every name the engine's source spells out
        cls.read = {}

    @classmethod
    def tearDownClass(cls):
        sys.path[:] = cls.path
        logging.disable(logging.NOTSET)
        shutil.rmtree(cls.dir, ignore_errors=True)

    def reads(self, version):
        """{what the engine reads: its shape in this version's definitions, or None when it is not there}"""
        if version in self.read:
            return self.read[version]
        from replay_unpack.clients.wows import helper
        from replay_unpack.core.entity import Entity
        _, consts, vdir = self.engine._play(version.split('_') + ['0'], b'', self.engine._Sink())       # no packets: it only subscribes
        defs, out, kinds = helper.Definitions(vdir), {}, {}
        entity = lambda name: kinds.setdefault(name, Entity(0, defs.get_entity_def_by_name(name)))
        for hook in Entity._methods_subscriptions:
            kind, name = hook.split('_', 1)
            call = next((m for m in entity(kind)._methods if m.get_name() == name), None)
            out[hook] = call and '(%s)' % ', '.join('%s: %s' % (a.name, shape(a.type)) for a in call._arguments)
        for hook in list(Entity._properties_subscriptions) + list(Entity._nested_properties_subscription):
            kind, name = hook.split('_', 1)
            name, *path = name.split('.')
            prop = next((p for p in entity(kind).client_properties if p.get_name() == name), None)
            found = part(prop._type, path) if prop else None
            out[hook] = shape(found) if found else None
        for table in TABLES:
            out[table] = set(getattr(consts, table, ()))
        for table in ('id_property_map', 'id_property_map_bots'):
            out[table] = set(getattr(consts, table, {}).values())
        for name in LISTS:
            with open(os.path.join(vdir, name + '.json')) as f:
                out[name] = len(json.load(f))
        self.read[version] = out
        return out

    def problems(self, version, tested):
        """What the engine reads that is gone or different in version, against a version known to work."""
        now, then, out = self.reads(version), self.reads(tested), []
        for key, was in then.items():
            if isinstance(was, int):
                if now[key] < was * 0.9:
                    out.append('%s: %d in the list, %d in %s' % (key, now[key], was, tested))
            elif isinstance(was, set):
                lost = sorted((was - now[key]) & self.mentioned)
                if lost:
                    out.append('%s: no %s' % (key, ', '.join(lost)))
            elif now[key] != was:
                out.append('%s: %s, was %s in %s' % (key, now[key] or 'gone', was, tested))
        return out

    def holds(self, version):
        """The names in this version's definitions: ships, upgrades, achievements, results fields, calls and properties."""
        vdir, out = os.path.join(self.versions_dir, version), set()
        for name in LISTS:
            with open(os.path.join(vdir, name + '.json')) as f:
                out |= {(name, k) for k in json.load(f)}
        with open(os.path.join(vdir, 'constants.py'), encoding='utf-8') as f:
            out |= {('constants', k) for k in re.findall(r"'(\w+)'", f.read())}
        for path in glob.glob(os.path.join(vdir, 'scripts', '**', '*.def'), recursive=True):
            with open(path, encoding='utf-8', errors='replace') as f:
                out |= {(os.path.basename(path), k) for k in re.findall(r'^\t\t<(\w+)>', f.read(), re.M)}
        return out

    def backwards(self, earlier, later):
        """Why the later version's definitions must be older than the earlier one's, or ''."""
        was, now = self.holds(earlier), self.holds(later)
        gained, lost = len(now - was), len(was - now)
        return '%s has %d names that %s has not, and lacks %d of its' % (later, gained, earlier, lost) if lost > gained else ''

    # ---- the bundle is what the sources here make ------------------------------------------
    def test_the_bundle_was_built_from_these_sources(self):
        again = 'rebuild it: python tools/replay/build_bundle.py <replays_unpack checkout> replay'
        with zipfile.ZipFile(os.path.join(BUNDLE, 'engine.zip')) as z:
            for name in ['decklog_replay.py', 'map_sizes.json', 'consumable_ids.json'] + [n for n in z.namelist() if n.startswith('shims/')]:
                self.assertTrue(z.read(name).replace(b'\r\n', b'\n') == read(os.path.join(TOOLS, name)), '%s in replay/engine.zip is not the one in tools/replay; %s' % (name, again))
        self.assertTrue(read(os.path.join(BUNDLE, 'worker.mjs')) == read(os.path.join(TOOLS, 'web', 'worker.mjs')), 'replay/worker.mjs is out of date; ' + again)
        before, after = read(os.path.join(TOOLS, 'web', 'codec.mjs')).split(b'__PI__')
        codec = read(os.path.join(BUNDLE, 'codec.mjs'))
        self.assertTrue(codec.startswith(before) and codec.endswith(after), 'replay/codec.mjs is out of date; ' + again)
        self.assertEqual(self.index['engine'], self.engine.ENGINE_VERSION)

    def test_the_page_reads_the_format_the_engine_writes(self):
        # A page a number behind discards every battle the engine reads now, and analyses none of the older ones again.
        page = re.search(rb'const RP_ENGINE = (\d+);', read(os.path.join(ROOT, 'src', 'renderer', 'replays.js')))
        self.assertTrue(page, 'RP_ENGINE is not in src/renderer/replays.js')
        self.assertEqual(int(page.group(1)), self.engine.ENGINE_VERSION, 'RP_ENGINE in replays.js and ENGINE_VERSION in decklog_replay.py')
        for path in glob.glob(os.path.join(ROOT, 'test', 'replays', '*.json.gz')):
            with gzip.open(path) as f:
                self.assertEqual(json.load(f)['v'], self.engine.ENGINE_VERSION, '%s: write the summaries again, make_fixture.py --expect' % os.path.basename(path))

    def test_the_index_lists_the_files_there_are(self):
        files = {os.path.basename(p)[:-4] for p in glob.glob(os.path.join(BUNDLE, 'defs', '*.zip'))}
        self.assertEqual(files, set(self.index['versions']))
        self.assertEqual(self.index['versions'], sorted(self.index['versions'], key=number))
        sums = {}
        for v in files:
            with open(os.path.join(BUNDLE, 'defs', v + '.zip'), 'rb') as f:
                sums[v] = hashlib.sha256(f.read()).hexdigest()
        self.assertEqual(self.index['files'], sums, 'installed apps fetch the files whose sum has changed')

    # ---- every game version in it ------------------------------------------------------------
    def test_a_test_replay_is_of_a_version_in_the_bundle(self):
        tested = tested_versions()
        self.assertTrue(tested, 'test/replays holds no replay')
        old = [v for v in tested if v not in self.index['versions']]
        self.assertEqual(old, [], 'The bundle no longer has these versions. Make test replays of a newer one with '
                                  'tools/replay/make_fixture.py and delete the old ones from test/replays.')

    def test_every_version_has_what_the_engine_listens_to(self):
        for v in self.index['versions']:
            with self.subTest(version=v):
                self.assertEqual({k for k, found in self.reads(v).items() if found is None}, ABSENT)
                self.assertIn('accountDBID', self.reads(v)['id_property_map'])

    def test_versions_newer_than_the_newest_test_replay_have_not_changed_what_the_engine_reads(self):
        newest = tested_versions()[-1]
        for v in [v for v in self.index['versions'] if number(v) > number(newest)]:
            with self.subTest(version=v):
                self.assertEqual(self.problems(v, newest), [], 'Game version %s differs from %s, the newest with a test replay, in something the engine reads. '
                                 'Analyse a replay of it, correct the engine if the battle is wrong, and add it to test/replays with tools/replay/make_fixture.py.' % (v, newest))

    # Definitions of 15.9 published as 15.12 have every name and type the engine reads, so the comparison above lets them
    # through, and a battle then comes out with nobody in it. But a patch adds more than it takes away: each of the eleven in
    # the bundle when this was written did, and every version put after a newer one lacks more than it adds.
    def test_parser_data_already_published_changes_only_for_a_version_with_a_test_replay(self):
        # An installed app reads its battles of a version again when that version's file changes, and with names swapped in
        # the new file the figures come out wrong with nothing to say so but what the replay itself recorded. The replay test
        # proves only the versions it has battles of. A change to any other stops here until a battle of that version is
        # tested (make_fixture.py), or someone has looked at the change and committed the bundle.
        tested, changed = set(tested_versions()), {}
        for v in self.index['versions']:
            before = None if v in tested else published('replay/defs/%s.zip' % v)
            if before is None:
                continue
            diff = changed_files(before, read_bytes(os.path.join(BUNDLE, 'defs', v + '.zip')))
            if diff:
                changed[v] = diff[:5]
        self.assertEqual(changed, {}, 'parser data already published changed for a version no test replay is of: add a replay '
                         'of it with tools/replay/make_fixture.py, or look at the change and commit the bundle yourself')

    def test_the_bundle_is_the_same_whatever_system_builds_it(self):
        # an installed app goes by the checksum: files that differ between Windows and the daily job's Linux are all fetched
        # again, and the battles read again, each time the bundle is built on the other one
        for path in [os.path.join(BUNDLE, 'engine.zip')] + [os.path.join(BUNDLE, 'defs', v + '.zip') for v in self.index['versions']]:
            with zipfile.ZipFile(path) as z:
                self.assertEqual({(i.create_system, i.external_attr, i.date_time) for i in z.infolist()}, {(3, 0o644 << 16, (2020, 1, 1, 0, 0, 0))}, os.path.basename(path))

    def test_the_bundle_has_plain_line_ends(self):
        # build_bundle.py writes them so, whatever the checkout it was built from: a file whose bytes change is fetched by
        # every installed app, and its battles are read again
        crlf = []
        for path in [os.path.join(BUNDLE, 'engine.zip')] + [os.path.join(BUNDLE, 'defs', v + '.zip') for v in self.index['versions']]:
            with zipfile.ZipFile(path) as z:
                crlf += ['%s: %s' % (os.path.basename(path), n) for n in z.namelist() if b'\r\n' in z.read(n)][:3]
        self.assertEqual(crlf, [], 'rebuild the bundle with tools/replay/build_bundle.py')

    def test_that_comparison_sees_a_name_swapped_and_not_line_ends(self):
        def zipped(files):
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, 'w') as z:
                for name, data in files.items():
                    z.writestr(name, data)
            return buf.getvalue()
        right = {'constants.py': b"A = ('damage',\n     'raw_exp')\n", 'scripts/entity_defs/Avatar.def': b'<root>\n</root>\n'}
        crlf = {n: d.replace(b'\n', b'\r\n') for n, d in right.items()}
        swapped = dict(right, **{'constants.py': b"A = ('raw_exp',\n     'damage')\n"})
        self.assertEqual(changed_files(zipped(right), zipped(crlf)), [])
        self.assertEqual(changed_files(zipped(crlf), zipped(swapped)), ['constants.py'])
        self.assertEqual(changed_files(zipped(right), zipped(dict(right, extra=b''))), ['extra'])

    def test_no_version_holds_the_definitions_of_an_older_one(self):
        versions = self.index['versions']
        self.assertIsInstance(self.index.get('minEngine'), int)
        self.assertLessEqual(self.index['minEngine'], self.index['engine'])
        for earlier, later in zip(versions, versions[1:], strict=False):
            with self.subTest(version=later):
                self.assertEqual(self.backwards(earlier, later), '', 'The definitions published as %s look like those of a version before %s. Look at what '
                                 'the parser project has in versions/%s; if a patch really took so much away, analyse a replay of it first.' % (later, earlier, later))

    def test_that_check_knows_an_older_version(self):
        last = tested_versions()[-1]                        # these are published and stay as they are
        before = [v for v in self.index['versions'] if number(v) < number(last)]
        self.assertTrue(before)
        for v in before:
            self.assertIn('lacks', self.backwards(last, v), '%s passed off as the version after %s' % (v, last))

    def test_that_comparison_sees_a_change_and_lets_ordinary_patches_through(self):
        last = tested_versions()[-1]                        # copies of this one only: a real later version may have changed for good

        def doctored(version, file, change):
            shutil.copytree(os.path.join(self.versions_dir, last), os.path.join(self.versions_dir, version))
            path = os.path.join(self.versions_dir, version, *file.split('/'))
            with io.open(path, encoding='utf-8', newline='') as f:
                text = f.read()
            self.assertNotEqual(change(text), text, 'nothing was changed in ' + file)
            with io.open(path, 'w', encoding='utf-8', newline='') as f:
                f.write(change(text))
            return self.problems(version, last)
        longer = doctored('99_0_0', 'constants.py', lambda s: s.replace("'ships_killed'", "'ships_killed', 'something_new'"))
        self.assertEqual(longer, [], 'a longer table is what most patches bring')
        renamed = doctored('99_1_0', 'scripts/entity_defs/Avatar.def', lambda s: s.replace('receiveArtilleryShots', 'receiveShellShots'))
        self.assertEqual([p.split(':')[0] for p in renamed], ['Avatar_receiveArtilleryShots'])
        self.assertIn('gone', renamed[0])
        one = re.findall(r'(\w+): ', self.reads(last)['Avatar_receiveShotKills'])[-1]            # whatever a hit's last field is called by then
        field = doctored('99_2_0', 'scripts/entity_defs/alias.xml', lambda s: re.sub(r'<(/?)%s>' % one, r'<\1%s_new>' % one, s))
        self.assertIn('Avatar_receiveShotKills', [p.split(':')[0] for p in field])
        table = doctored('99_3_0', 'constants.py', lambda s: s.replace("'ships_killed'", "'ships_sunk'"))
        self.assertEqual(table, ['CLIENT_PUBLIC_RESULTS: no ships_killed'])


if __name__ == '__main__':
    unittest.main()
