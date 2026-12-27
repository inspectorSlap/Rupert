"""references.py: what it takes for a reference, and what a public copy may not point to."""
import importlib.util
import json
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('references', HERE / 'references.py')
rf = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rf)


def check(files, allow=(), private=(), outside=None):
    names = rf.published(list(files), private)
    return [(name, line, path) for name, line, path in rf.check(names, files.get, dict.fromkeys(allow, 'why'), {f.split('/')[0] for f in files if '/' in f}, outside)]


class References(unittest.TestCase):
    def test_links_and_paths_that_are_there(self):
        self.assertEqual(check({'docs/a.md': '[b](b.md) [c](../gateway/tv.py#L1) and `docs/sub/`, gateway/tv.py. See [x](https://e.x/docs/none.md) [y](#here)',
                                'docs/b.md': '', 'docs/sub/c.md': '../../gateway/tv.py', 'gateway/tv.py': '# (docs/b.md)'}), [])

    def test_what_is_not_there_with_its_line(self):
        self.assertEqual(check({'docs/a.md': 'one\n[b](gone.md)\nthe docs/old/ folder', 'gateway/tv.py': '# why: docs/why.md.'}),
                         [('docs/a.md', 2, 'docs/gone.md'), ('docs/a.md', 3, 'docs/old/'), ('gateway/tv.py', 1, 'docs/why.md')])

    def test_what_is_no_reference(self):
        self.assertEqual(check({'docs/a.md': 'docs/*.md docs/$x.md /etc/docs/a.conf mydocs/a.md docs/${x}.md docs/word', 'docs/b.md': ''}), [])

    def test_a_private_file_counts_as_missing_unless_something_is_in_its_place(self):
        files = {'docs/a.md': 'docs/house.md docs/story.md docs/secret/x.md', 'docs/house.md': '', 'docs/story.md': '', 'docs/secret/x.md': '',
                 'tools/checks/public-files/docs/house.md': 'docs/none.md'}
        self.assertEqual(check(files, private=['docs/house.md', 'docs/story.md', 'docs/secret/', 'tools/checks/public-files/']),
                         [('docs/a.md', 1, 'docs/secret/x.md'), ('docs/a.md', 1, 'docs/story.md'), ('docs/house.md', 1, 'docs/none.md')])

    def test_a_link_out_of_this_folder(self):
        files = {'README.md': '[home](../agents/home/README.md) [gone](../agents/gone.md)', 'docs/a.md': '[up](../../README.md)'}
        there = {'../agents/home/README.md', '../README.md'}
        self.assertEqual(check(files, outside=there.__contains__), [('README.md', 1, '../agents/gone.md')])
        self.assertEqual(check(files), [])  # only this folder is here: nothing can be said

    def test_the_allow_list(self):
        self.assertEqual(check({'docs/a.md': 'docs/built.js docs/made/x.md', 'docs/b.md': ''}, allow=['docs/built.js', 'docs/made/']), [])
        listed = json.loads((HERE / 'references-allow.json').read_text())['paths']
        self.assertTrue(all(isinstance(why, str) and why for why in listed.values()))


if __name__ == '__main__':
    unittest.main()
