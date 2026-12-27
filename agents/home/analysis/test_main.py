"""The cloud entry, with stand-ins for Google's libraries, so this runs anywhere Python does. Every purchase is made up."""
import sys
import types
import unittest
from datetime import date, datetime, timedelta, timezone
from unittest import mock

NOW = datetime.now(timezone.utc)


def rows(copied):
    return [{"day": date(2026, 1, 1) + timedelta(days=7 * n), "name": "Pears", "product_key": "pears", "quantity": 1.5, "unit": "lb",
             "paid_cents": 300, "regular_cents": None, "exported_at": copied} for n in range(5)]


def load(raw):
    """main.py with its libraries replaced; what it saves lands in the returned dict."""
    saved = {}
    client = types.SimpleNamespace(collection=lambda c: types.SimpleNamespace(document=lambda d: types.SimpleNamespace(set=lambda v: saved.update({f"{c}/{d}": v}))))
    firestore = types.SimpleNamespace(client=lambda: client, SERVER_TIMESTAMP="now")
    functions = types.SimpleNamespace(
        firestore_fn=types.SimpleNamespace(on_document_written=lambda **kw: lambda f: f), logger=types.SimpleNamespace(info=lambda *a, **kw: None),
        options=types.SimpleNamespace(MemoryOption=types.SimpleNamespace(MB_512=512)))
    bigquery = types.SimpleNamespace(Client=lambda project: types.SimpleNamespace(query_and_wait=lambda q: raw))
    stand_ins = {"firebase_admin": types.SimpleNamespace(firestore=firestore, initialize_app=lambda: None), "firebase_functions": functions,
                 "google": types.SimpleNamespace(), "google.cloud": types.SimpleNamespace(bigquery=bigquery)}
    sys.modules.pop("main", None)
    with mock.patch.dict(sys.modules, stand_ins):
        import main
    sys.modules.pop("main", None)
    return main, saved


def written(day, exists=True):
    return types.SimpleNamespace(data=types.SimpleNamespace(after=types.SimpleNamespace(exists=exists, get=lambda field: day)))


class Entry(unittest.TestCase):
    def test_keeps_the_findings_for_the_day_of_the_shop(self):
        main, saved = load(rows(NOW))
        main.weeklyNeeds(written("2026-02-05"))
        found = saved["groceryFindings/2026-02-05"]
        self.assertEqual((found["day"], found["last_order"], found["products"][0]["name"], found["askedAt"]), ("2026-02-05", "2026-01-29", "Pears", "now"))

    def test_saves_nothing_from_an_old_or_empty_copy(self):
        for raw in (rows(NOW - timedelta(days=3)), []):
            main, saved = load(raw)
            with self.assertRaises(RuntimeError):
                main.weeklyNeeds(written("2026-02-05"))
            self.assertEqual(saved, {})

    def test_does_nothing_when_the_day_is_gone(self):
        main, saved = load(rows(NOW))
        main.weeklyNeeds(written(None, exists=False))
        self.assertEqual(saved, {})


if __name__ == "__main__":
    unittest.main()
