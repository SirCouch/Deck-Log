"""Replay engine checks that need no replay files: python -m unittest discover -s test -p "test_*.py" """
import builtins
import json
import os
import pickle
import struct
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'tools', 'replay'))
import decklog_replay as dr  # noqa: E402


class RunsCode(object):
    """Pickles to a call of exec(); a normal unpickler would run it."""
    def __reduce__(self):
        return (exec, ('import builtins; builtins.DECKLOG_PWNED = True',))


class DeletesFile(object):
    def __init__(self, path):
        self.path = path

    def __reduce__(self):
        return (os.remove, (self.path,))


class SafeUnpicklerTest(unittest.TestCase):
    def test_refuses_to_run_code(self):
        result = dr.safe_loads(pickle.dumps(RunsCode(), protocol=2))
        self.assertFalse(hasattr(builtins, 'DECKLOG_PWNED'))
        self.assertIsInstance(result, dr._Inert)

    def test_refuses_to_touch_files(self):
        fd, path = tempfile.mkstemp()
        os.close(fd)
        try:
            dr.safe_loads(pickle.dumps(DeletesFile(path), protocol=2))
            self.assertTrue(os.path.exists(path))
        finally:
            os.remove(path)

    def test_objects_nested_in_data_stay_inert(self):
        result = dr.safe_loads(pickle.dumps({'roster': [RunsCode(), 1]}, protocol=2))
        self.assertIsInstance(result['roster'][0], dr._Inert)
        self.assertFalse(hasattr(builtins, 'DECKLOG_PWNED'))

    def test_plain_data_comes_through(self):
        data = {'name': 'Captain', 'ships': [1, 2.5, None, True], 'pair': (1, 2)}
        self.assertEqual(dr.safe_loads(pickle.dumps(data, protocol=2)), data)

    def test_python2_strings_come_through_as_bytes(self):
        # The game client is Python 2: its str pickles as SHORT_BINSTRING ('U', length, bytes).
        self.assertEqual(dr.safe_loads(b'\x80\x02U\x05hello.'), b'hello')


class ContainerTest(unittest.TestCase):
    def test_split_container(self):
        meta = {'clientVersionFromXml': '15, 11, 0, 9876543'}
        blocks = [json.dumps(meta).encode(), b'{"second": 1}']
        data = dr.SIGNATURE + struct.pack('<i', len(blocks))
        for b in blocks:
            data += struct.pack('<i', len(b)) + b
        data += b'payload'
        self.assertEqual(dr.split_container(data), (meta, b'payload'))

    def test_split_container_rejects_other_files(self):
        with self.assertRaises(ValueError):
            dr.split_container(b'PK\x03\x04 not a replay')


class CheckRosterTest(unittest.TestCase):
    HEAD = {'vehicles': [{'name': 'p%d' % i, 'shipId': 100 + i, 'relation': 2} for i in range(6)]}

    def read(self, n, wrong=0):
        return [{'name': 'p%d' % i, 'ship': 100 + i if i >= wrong else 7} for i in range(n)]

    def test_lets_a_battle_through_that_is_the_one_in_its_header(self):
        dr.check_roster(self.HEAD, self.read(6))
        dr.check_roster(self.HEAD, self.read(6) + [{'name': 'a bot that came later', 'ship': 9}])
        dr.check_roster(self.HEAD, self.read(3))                    # some are missing: the definitions can still read it
        dr.check_roster({}, self.read(1))

    def test_refuses_one_that_came_out_empty_or_as_something_else(self):
        for players in ([], self.read(2), self.read(6, wrong=4), [{'name': b'p0', 'ship': None}] * 6):
            with self.assertRaises(dr.WrongDefinitions):
                dr.check_roster(self.HEAD, players)
        for head in ({}, {'vehicles': None}, {'vehicles': ['odd']}):
            with self.assertRaises(dr.WrongDefinitions):
                dr.check_roster(head, [])


class CheckResultsTest(unittest.TestCase):
    """The results come as rows of bare values; a row one value longer or shorter than its names shifts every figure after the gap."""
    class Consts:
        CLIENT_PUBLIC_RESULTS = ('account_db_id', 'name', 'interactions', 'damage')
        CLIENT_VEH_INTERACTION_DETAILS = ('damage_main_ap', 'is_killed')
        COMMON_RESULTS = ('winner_team_id', 'duration_sec')
        PLAYER_PRIVATE_RESULTS = ('init_economics', 'subtotal_economics')
        INIT_ECONOMICS = ('credits', 'exp', 'free_exp')
        SUBTOTAL_ECONOMICS = ('credits',)

    def results(self, public=None, inter=None, common=None, private=None, init=None):
        row = public or [1, 'p1', {'2': inter or [100, 0]}, 5000]
        return {'playersPublicInfo': {'1': row, '2': [2, 'p2', {}, 0]}, 'commonList': common or [1, 900],
                'privateDataList': private or [init or [1, 2, 3], [{}]]}

    def test_lets_rows_through_that_are_as_long_as_their_names(self):
        dr.check_results(self.Consts, self.results())
        dr.check_results(self.Consts, None)                          # no results screen: the recorder left early
        dr.check_results(self.Consts, {'playersPublicInfo': {}, 'commonList': None})

    def test_passes_over_a_list_the_parser_data_does_not_have(self):
        class Old:                                                   # games 15.0 and 15.1: nothing of the results is read
            pass
        dr.check_results(Old, self.results())

    def test_refuses_a_row_one_value_out(self):
        for kind, results in (('CLIENT_PUBLIC_RESULTS', self.results(public=[1, 'p1', {}, 5000, 'new'])),
                              ('CLIENT_VEH_INTERACTION_DETAILS', self.results(inter=[100])),
                              ('COMMON_RESULTS', self.results(common=[1, 900, 'new'])),
                              ('PLAYER_PRIVATE_RESULTS', self.results(private=[[1, 2, 3]])),
                              ('INIT_ECONOMICS', self.results(init=[1, 2, 3, 4]))):
            with self.assertRaises(dr.WrongDefinitions) as err:
                dr.check_results(self.Consts, results)
            self.assertIn(kind, str(err.exception))


class CheckEvidenceTest(unittest.TestCase):
    """The results screen against what the replay itself recorded: the kill feed, the recorder's damage counter, the winner."""
    # ships 1 to 3 on team 0, 4 to 6 on team 1; 1 sank 4 and 5, 2 sank 6, 4 sank 3
    DEATHS = [(100.0, 4, 1, 0), (200.0, 5, 1, 0), (300.0, 6, 2, 0), (400.0, 3, 4, 0)]

    def players(self, kills=None, dmg=None):
        kills = {1: 2, 2: 1, 4: 1, **(kills or {})}
        return [{'e': e, 'team': 0 if e < 4 else 1, 'res': {'kills': kills.get(e, 0), 'dmg': (dmg or {}).get(e, 30000)}} for e in range(1, 7)]

    def check(self, mode='pvp', kills=None, dmg=None, ended=True, counted=30000, said=0, won=0):
        ps = self.players(kills, dmg)
        dr.check_evidence(mode, ps, self.DEATHS, ps[0], ended, counted, said, won)

    def test_lets_a_battle_through_that_agrees_with_its_replay(self):
        self.check()
        self.check(kills={1: 3})                             # more kills than the feed shows: the recorder may have left before them
        self.check(kills={1: 1})                             # one player short: not two names swapped, which moves every row
        self.check(dmg={1: 30400})                           # the counter and the results differ a little
        self.check(dmg={1: 40000}, ended=False)             # fires and floods burn on after the recorder left
        self.check(counted=5000, dmg={1: 100})               # too little damage to tell anything by
        self.check(counted=None)                             # no counter read
        self.check(said=None, won=1)                         # no winner announced: the recorder left before the end
        self.check(mode='pve_premium', kills={1: 0, 2: 0, 4: 0})      # a kind of battle the kill feed was not measured on

    def test_refuses_kills_the_feed_does_not_bear_out(self):
        with self.assertRaisesRegex(dr.WrongDefinitions, '3 of the 3 players who sank a ship fewer kills'):
            self.check(kills={1: 0, 2: 0, 4: 0})
        with self.assertRaisesRegex(dr.WrongDefinitions, '2 of the 3 players'):
            self.check(kills={1: 0, 2: 0})
        with self.assertRaisesRegex(dr.WrongDefinitions, 'more kills than there were ships against them'):
            self.check(kills={1: 40, 2: 25, 4: 31})

    def test_refuses_damage_and_winners_far_from_the_replays_own(self):
        for dmg, ended in ((660, True), (14000, False), (52000, True), (130000, False)):
            with self.assertRaisesRegex(dr.WrongDefinitions, 'the recorder %d damage where their client counted 30000' % dmg):
                self.check(dmg={1: dmg}, ended=ended)
        with self.assertRaisesRegex(dr.WrongDefinitions, 'team 13 the winner where the battle announced team 0'):
            self.check(won=13)


class TorpedoPathTest(unittest.TestCase):
    def test_thin_path_drops_fixes_a_straight_run_already_gives(self):
        straight = [(float(t), 2.0 * t, 0.0) for t in range(11)]
        self.assertEqual(dr.thin_path(straight), [straight[0], straight[-1]])
        turn = straight + [(10.0 + t, 20.0, 2.0 * t) for t in range(1, 11)]
        self.assertEqual(dr.thin_path(turn), [turn[0], turn[10], turn[-1]])
        # the same line, but it waited halfway: the pause has to stay
        paused = [(0.0, 0.0, 0.0), (5.0, 10.0, 0.0), (15.0, 10.0, 0.0), (20.0, 20.0, 0.0)]
        self.assertEqual(dr.thin_path(paused), paused)

    def test_torpedo_path_ends_where_the_replay_says(self):
        tp = {'v': (2.0, 0.0), 'pts': [(10.0, 0.0, 0.0), (15.0, 10.0, 0.0)], 'end': (20.0, (3 << 5) | 3, 20.0, 0.5)}
        kind, pts = dr.torpedo_path(tp, None, 900.0)
        self.assertEqual(kind, 3)
        self.assertEqual(pts[0], (10.0, 0.0, 0.0))
        self.assertEqual(pts[-1], (20.0, 20.0, 0.5))
        self.assertEqual(dr.torpedo_path(dict(tp, end=(20.0, 2 << 5, 20.0, 0.0)), None, 900.0)[0], 2)
        self.assertEqual(dr.torpedo_path(dict(tp, end=(20.0, 0, 20.0, 0.0)), None, 900.0)[0], 0)

    def test_torpedo_path_runs_an_unfinished_torpedo_out(self):
        tp = {'v': (2.0, 0.0), 'pts': [(10.0, 0.0, 0.0)], 'end': None}
        kind, pts = dr.torpedo_path(tp, 100.0, 900.0)           # known range of its type: 100 units
        self.assertEqual((kind, pts), (0, [(10.0, 0.0, 0.0), (60.0, 100.0, 0.0)]))
        self.assertEqual(dr.torpedo_path(tp, None, 900.0)[1][-1], (20.0, 20.0, 0.0))     # unknown range: ten more seconds
        self.assertEqual(dr.torpedo_path(tp, 100.0, 15.0)[1][-1], (15.0, 10.0, 0.0))     # the battle ended first
        # after a course change it keeps the new heading
        turned = {'v': (2.0, 0.0), 'pts': [(10.0, 0.0, 0.0), (15.0, 10.0, 0.0), (20.0, 10.0, 10.0)], 'end': None}
        self.assertEqual(dr.torpedo_path(turned, 40.0, 900.0)[1][-1], (30.0, 10.0, 30.0))


class DamageSplitTest(unittest.TestCase):
    def test_weapons_fall_into_kinds(self):
        self.assertEqual(dr.damage_kind('main_ap'), 'ap')
        self.assertEqual(dr.damage_kind('main_cs'), 'sap')
        self.assertEqual(dr.damage_kind('atba_he_manual'), 'sec')
        self.assertEqual(dr.damage_kind('tpd_deep'), 'torp')
        self.assertEqual(dr.damage_kind('tbomb'), 'air')
        self.assertEqual(dr.damage_kind('dbomb_splash'), 'dc')
        self.assertEqual(dr.damage_kind('from_buildings_main_he'), 'he')
        self.assertEqual(dr.damage_kind('sea_mine'), 'other')

    def test_split_adds_up_to_the_total(self):
        # 'damage' is the total, '_avia' and '_airsupport' repeat part of another field,
        # and the last three are damage to aircraft: none of them may be counted
        row = {'damage': 60000, 'damage_main_ap': 30000, 'damage_atba_he': 4000, 'damage_atba_he_manual': 6000,
               'damage_bomb': 9000, 'damage_bomb_avia': 9000, 'damage_dbomb_direct': 500, 'damage_dbomb_splash': 500,
               'damage_dbomb_airsupport': 1000, 'damage_fire': 10000, 'damage_flood': 0,
               'damage_airdefense': 7000, 'damage_bombers_const': 3000, 'damage_bombers_bubble': 4000,
               'damage_shields': 50, 'received_damage_main_he': 1234.4, 'name': 'someone'}
        split = dr.damage_split(row, 'damage_')
        self.assertEqual(split, {'ap': 30000, 'sec': 10000, 'air': 9000, 'dc': 1000, 'fire': 10000})
        self.assertEqual(sum(split.values()), row['damage'])
        self.assertEqual(dr.damage_split(row, 'received_damage_'), {'he': 1234})


class ShipBuildTest(unittest.TestCase):
    ITEMS = {'10': ['PCM030_MainWeapon_Mod_I', 'M', 0], '11': ['PCM039_CrashCrew_Mod_I', 'M', 0], '20': ['PCM020_DamageControl_Mod_I', 'M', 1],
             '50': ['PCY009_CrashCrewPremium', 'A', -1], '51': ['PCY010_RegenCrewPremium', 'A', -1]}

    def pack(self, *vals):
        return struct.pack('<%dI' % len(vals), *vals)

    def test_reads_the_fitted_upgrade_of_each_slot_and_the_consumables(self):
        # header, 2 hull parts, an empty list, 3 slots (the second empty), 1 flag, then consumables with one repeated
        raw = self.pack(1, 999, 30, 2, 7, 8,  0,  3,  10, 2, 10, 11,  0, 1, 20,  20, 1, 20,  1, 77,  3, 50, 51, 50, 0)
        self.assertEqual(dr.ship_build(raw, self.ITEMS), {'up': ['PCM030_MainWeapon_Mod_I', '', 'PCM020_DamageControl_Mod_I'],
                                                         'co': ['PCY009_CrashCrewPremium', 'PCY010_RegenCrewPremium']})

    def test_lists_signal_flags_when_the_item_table_knows_them(self):
        items = dict(self.ITEMS, **{'77': ['PCEF005_SM_SignalFlag', 'F', -1]})
        raw = self.pack(1, 999, 30, 2, 7, 8,  0,  1,  10, 1, 10,  2, 77, 77,  2, 50, 51)
        self.assertEqual(dr.ship_build(raw, items), {'up': ['PCM030_MainWeapon_Mod_I'], 'co': ['PCY009_CrashCrewPremium', 'PCY010_RegenCrewPremium'],
                                                    'sg': ['PCEF005_SM_SignalFlag']})

    def test_names_consumable_types_by_game_version(self):
        self.assertEqual(dr.consumable_names(['15', '11', '0', '123'])[8], 'regenCrew')
        self.assertEqual(dr.consumable_names(['15', '11', '0'])[12], 'rls')
        self.assertEqual(dr.consumable_names(['0', '7', '9'])[9], 'regenCrew', 'older versions number them differently')
        self.assertEqual(dr.consumable_names(['x']), {})

    def test_gives_up_on_a_layout_it_does_not_know(self):
        self.assertIsNone(dr.ship_build(self.pack(1, 999, 30, 2, 7, 8,  0,  3,  77, 1, 10,  0, 0,  0, 0), self.ITEMS), 'fitted item is not an upgrade')
        self.assertIsNone(dr.ship_build(self.pack(1, 999, 30, 2, 7, 8,  0,  40, 10, 0, 0, 0), self.ITEMS), 'too many slots')
        self.assertIsNone(dr.ship_build(self.pack(1, 999, 30, 2, 7, 8,  0,  2,  10, 9, 10), self.ITEMS), 'cut short')
        self.assertIsNone(dr.ship_build(b'', self.ITEMS))
        self.assertIsNone(dr.ship_build('text', self.ITEMS))
        self.assertIsNone(dr.ship_build(self.pack(1, 999, 30, 0, 0, 1, 10, 0), {}), 'no item table for this game version')


class ApShellTypesTest(unittest.TestCase):
    HE, AP = 111, 222

    @staticmethod
    def hit(outcome, collision=dr.HIT_ENTITY):
        return (10.0, collision << 5 | outcome, 0.0, 0.0, None)

    def test_one_stray_outcome_does_not_make_a_high_explosive_shell_armour_piercing(self):
        params = {(1, i): self.HE for i in range(10)}
        kills = {(1, i): self.hit(3) for i in range(9)}
        kills[(1, 9)] = self.hit(0)
        self.assertEqual(dr.ap_shell_types(params, kills), set())

    def test_armour_piercing_shells_are_known_by_most_of_their_hits(self):
        params = {(1, i): self.AP for i in range(10)}
        params.update({(2, i): self.HE for i in range(5)})
        kills = {(1, i): self.hit(o) for i, o in enumerate((0, 1, 2, 4, 0, 1, 3, 3))}        # two shatter like HE
        kills.update({(2, i): self.hit(3) for i in range(5)})
        self.assertEqual(dr.ap_shell_types(params, kills), {self.AP})

    def test_hits_are_counted_across_every_ship_firing_the_shell(self):
        params = {(1, 0): self.HE, (2, 0): self.HE, (2, 1): self.HE, (2, 2): self.HE}
        kills = {(1, 0): self.hit(0), (2, 0): self.hit(3), (2, 1): self.hit(3), (2, 2): self.hit(3)}
        self.assertEqual(dr.ap_shell_types(params, kills), set(), 'the one ship whose only hit read 0 is outvoted')

    def test_only_hits_on_ships_count(self):
        params = {(1, 0): self.HE, (1, 1): self.HE}
        kills = {(1, 0): self.hit(0, collision=1), (1, 1): self.hit(0, collision=0), (9, 9): self.hit(0)}
        self.assertEqual(dr.ap_shell_types(params, kills), set())


class PredictTravelAndWarningsTest(unittest.TestCase):
    def test_predict_travel_matches_js_rpTravel_reference_vectors(self):
        # Cross-language parity with src/renderer/replays.js rpTravel()
        state = {'x': 10.0, 'z': -20.0, 'course': 0.5235987755982988, 'kn': 28.0, 'acc': -1.5, 'omega': 0.06981317007977318}
        tx, tz = dr.predict_travel(state, 8.3, turning=True)
        self.assertAlmostEqual(tx, 22.79157994122521, places=12)
        self.assertAlmostEqual(tz, -7.642085061159642, places=12)
        # Steady course (turning=False): linear motion along initial course
        sx, sz = dr.predict_travel({'x': 0.0, 'z': 0.0, 'course': 0.0, 'kn': 30.0, 'acc': 0.0, 'omega': 0.2}, 10.0, turning=False)
        self.assertAlmostEqual(sx, 0.0, places=6)
        self.assertAlmostEqual(sz, 30.0 * dr.KNOT * 10.0, places=5)

    def test_sink_warn_records_bounded_warnings_and_logs_to_module_logger(self):
        sink = dr._Sink()
        with self.assertLogs('decklog_replay', level='WARNING') as cm:
            for i in range(60):
                sink.warn('on_damage_stat', ValueError('bad blob %d' % i))
        self.assertEqual(len(sink.warnings), 50)
        self.assertIn('on_damage_stat: ValueError: bad blob 0', sink.warnings[0])
        self.assertEqual(len(cm.output), 60)


if __name__ == '__main__':
    unittest.main()
