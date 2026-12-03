import functools
import re


@functools.total_ordering
class Version(object):
    def __init__(self, text):
        self.release = tuple(int(n) for n in re.findall(r'\d+', str(text)))

    def __eq__(self, other):
        return self.release == other.release

    def __lt__(self, other):
        return self.release < other.release

    def __repr__(self):
        return '<Version %s>' % '.'.join(map(str, self.release))
