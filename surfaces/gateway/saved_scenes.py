"""Saved scenes (scene-save-v1): a room's scenes as the household last saved them, with their history.

Holding a scene on a tablet sets it to what the lights are now, so a room's light settings are changed
from the wall and not in a file.

One state file per room, in that room's state directory (--saved-scenes, room.json `"saved_scenes": true`):

    {"version": 1,
     "scenes": {"dinner": [{"n": 1, "at": "2026-12-20T19:02:11Z", "how": "saved", "lights": {...}}, ...]},
     "requests": [["<event id>", "saved"], ...]}

Every gateway on the Pi that shows the room (the room's own and the household's) reads and writes the same file,
under an exclusive lock of `<file>.lock` beside it: whoever saves, both see it at their next read. Nothing in
/etc is ever rewritten; the room file's own scene stays the base under every saved version.

- An entry's `lights` is the whole room's setting in the room's own words: a room-lights room's light ids,
  each {level, tone?, mode?}; a room of lamps and a ceiling {"lamps": {level, tone? | tones?}, "ceiling":
  {level}}. null: the room file's own scene. The room that reads it checks it (`check` in its owner) and takes
  the room file's scene for whatever it does not understand, so a room file that changes never breaks a read.
- `how`: saved (a tablet's hold), undone (a tablet's UNDO: the version before the last save), restored
  (tools/ops/saved-scenes.py, any earlier version). The last entry is what the scene is.
- At most HISTORY entries per scene, the oldest dropped; `n` keeps counting.
- `requests`: the last REQUESTS event ids and their outcomes. A repeated id gets its stored outcome and changes
  nothing (one request, idempotent by request id).

The file is written whole, to a temporary file beside it, synced and renamed over it, owner-only. A file that
cannot be read is never written over: every save is then refused and the room shows its file's scenes.
"""
import datetime, fcntl, json, os, re, stat

VERSION = 1
HISTORY = 20                # versions kept of each scene
REQUESTS = 200              # event ids remembered
FILE_BYTES = 1048576
FIXED = ('full_on', 'all_off')      # never saved over: every light full, every light off
OUTCOMES = ('saved', 'undone', 'refused', 'failed')
EVENT = re.compile('[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}')
SCENE = re.compile('[a-z][a-z0-9_]{0,23}')


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


class Broken(Exception):
    """The state file is there and cannot be read: nothing is written over it."""


class SavedScenes:
    def __init__(self, path):
        if not isinstance(path, str) or not os.path.isabs(path):
            raise ValueError('saved scenes: an absolute path')
        self.path = path
        self.lock_path = path + '.lock'
        self.seen = None            # (inode, mtime, size) of the copy held
        self.data = {'version': VERSION, 'scenes': {}, 'requests': []}
        self.broken = False

    # ---- reading ---------------------------------------------------------------------------------
    @staticmethod
    def parse(raw):
        obj = json.loads(raw.decode('utf-8'))
        if not isinstance(obj, dict) or obj.get('version') != VERSION or not isinstance(obj.get('scenes'), dict) or not isinstance(obj.get('requests'), list):
            raise ValueError('shape')
        for scene, entries in obj['scenes'].items():
            if not SCENE.fullmatch(scene) or not isinstance(entries, list):
                raise ValueError('scene')
            for e in entries:
                if not isinstance(e, dict) or type(e.get('n')) is not int or e.get('how') not in ('saved', 'undone', 'restored') or not (e.get('lights') is None or isinstance(e.get('lights'), dict)):
                    raise ValueError('entry')
        for r in obj['requests']:
            if not (isinstance(r, list) and len(r) == 2 and isinstance(r[0], str) and r[1] in OUTCOMES):
                raise ValueError('request')
        return obj

    def load(self):
        """The file as it is now, re-read only when it changed. Missing: nothing saved yet."""
        try:
            info = os.lstat(self.path)
        except FileNotFoundError:
            self.seen, self.broken = None, False
            self.data = {'version': VERSION, 'scenes': {}, 'requests': []}
            return self.data
        key = (info.st_ino, info.st_mtime_ns, info.st_size)
        if key == self.seen:
            if self.broken:
                raise Broken()
            return self.data
        try:
            if not stat.S_ISREG(info.st_mode) or info.st_size > FILE_BYTES:
                raise ValueError('not a plain file of its size')
            with open(self.path, 'rb') as f:
                data = self.parse(f.read(FILE_BYTES + 1))
        except (OSError, ValueError, UnicodeDecodeError):
            if not self.broken:
                print(json.dumps({'event': 'saved_scenes', 'state': 'unreadable'}), flush=True)
            self.seen, self.broken = key, True
            raise Broken() from None
        self.seen, self.broken, self.data = key, False, data
        return data

    def latest(self):
        """{scene: its last entry}, or {} when the file cannot be read (the room's file then holds)."""
        try:
            data = self.load()
        except Broken:
            return {}
        return {scene: entries[-1] for scene, entries in data['scenes'].items() if entries}

    def history(self, scene):
        try:
            return list(self.load()['scenes'].get(scene, []))
        except Broken:
            return []

    # ---- writing, under the lock ----------------------------------------------------------------
    def change(self, event, scene, make):
        """One request: make(entries) -> (outcome, new entry or None). Under the lock, on the file as it is on
        disk then. A repeated event id answers what it answered before and changes nothing."""
        if not isinstance(event, str) or not EVENT.fullmatch(event) or not isinstance(scene, str) or not SCENE.fullmatch(scene):
            raise ValueError('saved scenes: request')
        directory = os.path.dirname(self.path)
        try:
            fd = os.open(self.lock_path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        except OSError:
            return 'failed'
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            self.seen = None                    # read it again: another gateway may have written it
            try:
                data = json.loads(json.dumps(self.load()))
            except Broken:
                return 'failed'
            for said, outcome in data['requests']:
                if said == event:
                    return outcome
            entries = data['scenes'].setdefault(scene, [])
            outcome, entry = make(entries)
            if entry is not None:
                entry = {'n': (entries[-1]['n'] + 1) if entries else 1, 'at': now(), 'how': entry[0], 'lights': entry[1]}
                entries.append(entry)
                del entries[:-HISTORY]
            data['requests'].append([event, outcome])
            del data['requests'][:-REQUESTS]
            if not entries:
                del data['scenes'][scene]
            try:
                self.write(directory, data)
            except OSError:
                return 'failed'
            return outcome
        finally:
            os.close(fd)

    def write(self, directory, data):
        tmp = self.path + '.new'
        raw = (json.dumps(data, separators=(',', ':'), ensure_ascii=False) + '\n').encode()
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
        try:
            os.write(fd, raw)
            os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(tmp, self.path)
        try:
            dfd = os.open(directory or '.', os.O_RDONLY)
            try:
                os.fsync(dfd)
            finally:
                os.close(dfd)
        except OSError:
            pass
        self.seen = None

    def save(self, event, scene, lights):
        """The room's lights as they are now become the scene."""
        if scene in FIXED:
            return self.change(event, scene, lambda entries: ('refused', None))
        return self.change(event, scene, lambda entries: ('saved', ('saved', lights)))

    def undo(self, event, scene):
        """The version before the last save comes back; the room file's own scene when there was none."""
        def make(entries):
            if not entries or entries[-1]['how'] != 'saved':
                return 'refused', None
            return 'undone', ('undone', entries[-2]['lights'] if len(entries) > 1 else None)
        return self.change(event, scene, make)

    def restore(self, event, scene, n):
        """Version n of the scene comes back (0: the room file's own). For tools/ops/saved-scenes.py."""
        def make(entries):
            if n == 0:
                return 'saved', ('restored', None)
            for e in entries:
                if e['n'] == n:
                    return 'saved', ('restored', e['lights'])
            return 'refused', None
        return self.change(event, scene, make)

    def can_undo(self, scene):
        entry = self.latest().get(scene)
        return entry is not None and entry['how'] == 'saved'
