import xml.etree.ElementTree as _ET

Element = _ET.Element
ElementBase = _ET.Element


class XMLParser(_ET.XMLParser):
    def __init__(self, encoding=None, remove_comments=True, **_ignored):
        # The standard-library parser already drops comments. It reads UTF-8 by
        # default and does not know the spelling "utf8", so only pass through
        # other encodings.
        if encoding and str(encoding).lower().replace('-', '') == 'utf8':
            encoding = None
        super(XMLParser, self).__init__(encoding=encoding)


def parse(source, parser=None):
    return _ET.parse(source, parser=parser or XMLParser())
