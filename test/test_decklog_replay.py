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


if __name__ == '__main__':
    unittest.main()
