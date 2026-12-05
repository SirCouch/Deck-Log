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


if __name__ == '__main__':
    unittest.main()
