"""A source of titles for tests (gateway/catalogue.py, source_named('invented')): the invented titles of
gateway/test-fixtures/catalogue/invented.json, whose ids fit the launch table and are no real title's. It knows the
searches in that file; anything else finds nothing, and "offline" does not answer."""
import json
from pathlib import Path

import catalogue

FIXTURES = Path(__file__).resolve().parents[3] / 'gateway/test-fixtures/catalogue'


class Source(catalogue.Catalogue):
    name = 'invented'

    def __init__(self, table, services, country='US', cache=None, opener=None):
        self.services = tuple(services)
        self.searches = json.loads((FIXTURES / 'invented.json').read_text(encoding='utf-8'))['searches']

    def shown(self, item):
        """The title with the offers of this household's services, in its order."""
        held = {offer['service']: offer for offer in item['offers']}
        return dict(item, offers=[dict(held[service]) for service in self.services if service in held])

    def search(self, text):
        if text.casefold() == 'offline':
            raise catalogue.Unavailable('connection')
        return [self.shown(item) for item in self.searches.get(text.casefold(), ())]

    def lookup(self, obj):
        return next((self.shown(item) for found in self.searches.values() for item in found if item['object'] == obj), None)

    def poster(self, key):
        return catalogue.clean_jpeg((FIXTURES / 'poster.jpg').read_bytes())
