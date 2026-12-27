"""The gateway's capabilities: one module each, registered by name.

A capability is what a room may have (protocol/room-v1.md): its contract(s), how it is built from
the room description, its Home Assistant reads, the frames it sends a tablet that advertised it
and the one handler for each message of its contract. server.Gateway only authenticates
sessions, checks every message with the generated validators and dispatches it here by type.

    capability     module           messages it handles (contract)
    transport      transport.py     capabilities, health, ping, interaction (transport-v1)
    lights         lights.py        a lamp's interaction (light-actions-v1)
    light-groups   light_groups.py  light_set (light-groups-v1, room-scenes-v1)
    room-lights    room_lights.py   room_light_set (room-lights-v1)
    tv             tv.py            tv_key, tv_recent_remove (tv-keys-v1)
    rupertlife     rupertlife.py    none: the read-only feed replaces the interface (rupert-surface-integration-v1)
    doorbell       doorbell.py      doorbell_clip_get (doorbell-v1), doorbell_call_start, doorbell_call_end (doorbell-call-v1)
    tv-text        tv_text.py       tv_keyboard, tv_text (tv-text-v1): the keyboard path to the room's TV
    tv-titles      tv_titles.py     tv_title_search, tv_title_open, tv_title_remove, tv_title_keep, tv_title_thumb_get (tv-titles-v1)
    comms          comms.py         comms_page, comms_send, comms_part, comms_again, comms_seen, comms_media_get (comms-v1): the family's messages
    home-data      home_data.py     none: the weather from RupertHome, display only (home-data-v1)
    groceries      groceries.py     groceries_change, groceries_find, groceries_picture_get (groceries-v1), groceries_day, groceries_order_get (groceries-shops-v1), groceries_cart_set (groceries-cart-v1)
    house          house.py         house_set (house-v1): every room's lights, each TV off
    scene-save     scene_save.py    scene_save (scene-save-v1): a scene becomes the room as it is now, and UNDO
    recipes        recipes.py       recipe_get, recipe_remove (recipes-v1): the recipes sent to the kitchen

ORDER is the order capabilities are built, announced to a tablet that sends its capabilities,
and started: the order the gateway always had, so the frames on the wire are the same.
"""
import importlib,json,stat
from pathlib import Path

ORDER=('lights','light-groups','room-lights','tv','rupertlife','doorbell','tv-text','tv-titles','comms','home-data','groceries','house','scene-save','recipes')
# Built in this order, as the gateway always built them: the feed may replace the interface first,
# room lights or the lamps before the lamp group that needs them.
# tv-text comes after them: it is the TV's keyboard path, and announces nothing. tv-titles is
# last: a room without it is built, announced to and started exactly as before it existed.
BUILD_ORDER=('rupertlife','room-lights','lights','light-groups','tv','doorbell','tv-text','tv-titles','comms','home-data','groceries','house','scene-save','recipes')
MODULES={'transport':'transport','lights':'lights','light-groups':'light_groups','room-lights':'room_lights',
         'tv':'tv','rupertlife':'rupertlife','doorbell':'doorbell','tv-text':'tv_text','tv-titles':'tv_titles','comms':'comms','home-data':'home_data',
         'groceries':'groceries','house':'house','scene-save':'scene_save','recipes':'recipes'}
CLASSES={}          # capability name -> its class
HANDLERS={}         # message type -> (contract, message name, capability name): one handler each

def private_json(path):
    """A private file the gateway reads (a credential or a Home Assistant configuration): only its
    owner may read it, and it is at most 16384 bytes."""
    p=Path(path)
    if stat.S_IMODE(p.stat().st_mode) & 0o077: raise ValueError('credential file must be owner-only')
    if p.stat().st_size > 16384: raise ValueError('credential file too large')
    return json.loads(p.read_text())

def register(cls):
    """A capability class registers its name and the messages it handles, each only once."""
    if cls.NAME in CLASSES:raise RuntimeError('capability registered twice: '+cls.NAME)
    CLASSES[cls.NAME]=cls
    for kind,(contract,message) in cls.MESSAGES.items():
        if kind in HANDLERS:raise RuntimeError('two handlers for the message '+kind)
        HANDLERS[kind]=(contract,message,cls.NAME)
    return cls

class Capability:
    """One capability of one gateway. `adapter` is what talks to Home Assistant (or upstream)."""
    NAME=None
    CONTRACTS=()
    MESSAGES={}         # message type -> (contract, message name)
    FOLLOWS_LAMP_READ=False     # read right after every lamp read (lights.Lights.poll), not on a timer of its own
    def __init__(self,gateway,adapter):
        self.gateway=gateway;self.adapter=adapter
    def check(self):
        """Refuse a configuration that does not fit the gateway (its tablets, the other parts).
        Run once, when the gateway is made, in ORDER."""
    def attached(self):
        """Wire the adapter's callbacks to the gateway (when the gateway is made)."""
    def detached(self):
        """Undo what attached() did to the rest of the gateway (another adapter replaces it)."""
    # ---- built from the room description ---------------------------------------------------------
    @staticmethod
    def build(description,built,interface):
        """The adapter this capability needs, from the description and what was built before it
        (built: name -> adapter), or None when the room does not have it. May return a new
        interface as well, as (adapter, interface)."""
        return None
    # ---- a session --------------------------------------------------------------------------------
    def context(self,ident,context):
        """Add what a tablet's messages are checked against (protocol/schemas/README.md)."""
    async def announce(self,ident,writer):
        """The frames a session gets once it has said what it takes."""
    def session(self):
        """This capability's state for one session, or None."""
        return None
    async def handle(self,kind,ident,writer,message,state):
        raise ValueError('message type')
    def claims(self,message):
        """Is this interaction (transport-v1) one of this capability's controls?"""
        return False
    async def interaction(self,ident,writer,message):
        raise ValueError('interaction')
    def ended(self,ident,writer,state):
        """The session ended: forget what it had waiting. Never writes."""
    # ---- the gateway's life -----------------------------------------------------------------------
    def tasks(self):
        """Coroutines that run while the gateway listens: its Home Assistant reads and lanes."""
        return []
    async def close(self):
        pass

def load():
    for name in ('transport',)+ORDER:importlib.import_module('capabilities.'+MODULES[name])
    return CLASSES
