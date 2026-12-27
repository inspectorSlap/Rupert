"""Bounded, private, atomic last-display storage. Never stores an upstream token."""
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile
from datetime import datetime
from server import valid_interface

MAX_CACHE_BYTES = 65536


def source_fingerprint(base, token):
    return hashlib.sha256((base + '\0' + token).encode()).hexdigest()


def validate_record(record, expected_source):
    if not isinstance(record, dict) or set(record) != {'version','source','fetched_at','interface'}:
        raise ValueError('cache schema')
    if type(record['version']) is not int or record['version'] != 1 or record['source'] != expected_source:
        raise ValueError('cache scope')
    fetched=record['fetched_at']
    if not isinstance(fetched,str) or len(fetched)>40 or datetime.fromisoformat(fetched.replace('Z','+00:00')).tzinfo is None:
        raise ValueError('cache timestamp')
    ui=valid_interface(record['interface'])
    if len(ui['controls'])<2 or ui['controls'][0]['id']!='line-0' or ui['controls'][1]['id']!='line-1':
        raise ValueError('cache display shape')
    for control in ui['controls']:
        if control['type']!='text' or len(control['label'].encode('utf-16-le'))>320:
            raise ValueError('cache must contain bounded read-only text')
    return record


class DisplayCache:
    def __init__(self, path, source):
        self.path=Path(path)
        self.source=source

    def check_parent(self, create=False):
        parent=self.path.parent
        if create: parent.mkdir(mode=0o700,parents=True,exist_ok=True)
        info=parent.stat()
        if parent.is_symlink() or info.st_uid!=os.geteuid() or stat.S_IMODE(info.st_mode)&0o077:
            raise ValueError('cache directory must be private and owned by service user')

    def load(self):
        try:
            self.check_parent()
            fd=os.open(self.path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        except FileNotFoundError:
            return None
        with os.fdopen(fd,'rb') as stream:
            info=os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.geteuid() or stat.S_IMODE(info.st_mode)&0o077 or info.st_size>MAX_CACHE_BYTES:
                raise ValueError('unsafe cache file')
            raw=stream.read(MAX_CACHE_BYTES+1)
        if len(raw)>MAX_CACHE_BYTES: raise ValueError('cache too large')
        return validate_record(json.loads(raw),self.source)

    def save(self, interface, fetched_at):
        record=validate_record({'version':1,'source':self.source,'fetched_at':fetched_at,'interface':interface},self.source)
        raw=json.dumps(record,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()
        if len(raw)>MAX_CACHE_BYTES: raise ValueError('cache too large')
        self.check_parent(create=True)
        fd,name=tempfile.mkstemp(prefix='.display-',suffix='.tmp',dir=self.path.parent)
        try:
            with os.fdopen(fd,'wb') as stream:
                os.fchmod(stream.fileno(),0o600)
                stream.write(raw);stream.flush();os.fsync(stream.fileno())
            os.replace(name,self.path)
            directory=os.open(self.path.parent,os.O_RDONLY|os.O_DIRECTORY)
            try: os.fsync(directory)
            finally: os.close(directory)
        finally:
            try:os.unlink(name)
            except FileNotFoundError:pass
