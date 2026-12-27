"""Hash-guarded pycync 0.6.1 routing and availability patch generator.

Does not install or import the generated source. Keep the original files for rollback.

    python3 cync_routing.py ORIGINALS_DIR STAGE_DIR

ORIGINALS_DIR holds the two pinned files as pycync installs them (tcp/command_client.py and
cync.py); STAGE_DIR receives the patched pair, laid out the same way, with SHA256SUMS, ready
for install_cync_routing.sh. A source that is not the pinned one is refused.

What the library does, read from its source: every command and the 30-second state query go
through ONE device per home, the first whose Wi-Fi flag was ever set. The flag is never
cleared. Each status answer marks every device it does not list as offline. A bulb that is in
the home's record but not among the account's own devices is never created, and a status page
that mentions a mesh id the library does not know is discarded whole.

What this changes, and nothing else:

1. Routing. A command for a bulb goes through that bulb when it has its own link; a command
   for a group or room goes through a member that has; a bulb with no link of its own goes
   through a neighbour in its group, then its room. Only then another device in the home. The
   command is the same single command with the same target id. A device is never chosen on
   its Wi-Fi flag alone: it must have answered within LINK_FRESH_SECONDS or be listed online.
2. Status. The state query goes to every device with its own link, one small query each. A
   device is online as soon as any answer lists it, and goes offline only after
   MISSES_BEFORE_OFFLINE answered polls in a row in which no answer listed it. A poll nobody
   answered says nothing about any lamp. A device that did not answer the last poll, or was
   never seen on Wi-Fi, gets one probe with the next poll. Polls do not stack while the
   connection is down.
3. Mesh-only bulbs. A bulb in the home's record whose cloud id is not among the account's
   devices is created as a device that is never probed, queried or used to carry a command.
   It is reached through a neighbour, by its mesh id, exactly as the library reaches any bulb
   that is not the carrier today.
"""
import hashlib
import sys
from pathlib import Path

COMMAND_CLIENT_IN = 'a9f97cc54350e13be3ba028689e17a29fefe2624bb0e7e5193dfce66cf5560a0'
CYNC_IN = '8bbc80dfb2c21671333be8a73bbaf6758c7fcd270c3e11cbb7aa5ab6777e5197'
FILES = {'tcp/command_client.py': COMMAND_CLIENT_IN, 'cync.py': CYNC_IN}
LINK_FRESH_SECONDS = 100
MISSES_BEFORE_OFFLINE = 2


def _digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def _swap(source, old, new, count=1):
    if source.count(old) != count:
        raise ValueError('Unexpected pycync source; refusing patch')
    return source.replace(old, new)


def _cut(source, start_marker, end_marker):
    start = source.index(start_marker)
    end = len(source) if end_marker is None else source.index(end_marker, start)
    return start, end


STATE = '''        self._tcp_manager: TcpManager = None

        # Rupert routing repair (cync_routing.py). When each device last answered over its
        # own link, the answers gathered since the last poll, and how many answered polls in
        # a row listed each device nowhere.
        self._link_answered: dict[int, float] = {}
        self._status_cycle: dict[str, set] | None = None
        self._status_misses: dict[str, int] = {}
        self._status_poll_waiting = False
'''

PROBE_OLD = '''                device.set_wifi_connected(True)
                self._device_statuses_updated = True
            case MessageType.SYNC.value:
                await self._send_update_to_listener(parsed_message.data)
'''
PROBE_NEW = '''                device.set_wifi_connected(True)
                self._link_answered[device.device_id] = _clock()
                self._device_statuses_updated = True
            case MessageType.SYNC.value:
                self._link_answered[parsed_message.device_id] = _clock()
                await self._send_update_to_listener(parsed_message.data)
'''

PIPE_OLD = '''                    updated_devices: dict[str, CyncDevice] = parsed_message.data
                    for device in device_storage.get_flattened_devices(self._user.user_id):
                        device.is_online = device.unique_id in updated_devices
                    await self._send_update_to_listener(parsed_message.data)
'''
PIPE_NEW = '''                    self._note_status_answer(parsed_message.device_id, parsed_message.data)
                    await self._send_update_to_listener(parsed_message.data)
'''

PROBE_ALL_OLD = '''        await self._tcp_manager.probe_devices(device_storage.get_flattened_devices(self._user.user_id))
'''
PROBE_ALL_NEW = '''        await self._tcp_manager.probe_devices(self._cloud_devices())
'''

UPDATE = '''    async def update_mesh_devices(self):
        """Get new device state: one query through every device that has its own link."""
        if self._status_poll_waiting:
            return  # an earlier poll is still waiting for the connection; do not stack another
        self._status_poll_waiting = True
        try:
            homes_for_user = device_storage.get_user_homes(self._user.user_id)

            linked: list[CyncDevice] = []
            for home in homes_for_user:
                await self._await_first_probe()
                home_linked = [device for device in home.get_flattened_device_list() if self._has_own_link(device)]
                if not home_linked:
                    raise NoHubConnectedError
                linked.extend(home_linked)

            unanswered = self._close_status_cycle()
            silent = [device for device in self._cloud_devices()
                      if not device.wifi_connected or device.device_id in unanswered]
            self._status_cycle = {"asked": {device.device_id for device in linked}, "answered": set(), "listed": set()}

            if silent:
                await self._tcp_manager.probe_devices(silent)
            await self._tcp_manager.update_mesh_devices(linked)
        finally:
            self._status_poll_waiting = False

'''

HUB = '''    async def _await_first_probe(self):
        while not self._device_statuses_updated:
            await asyncio.sleep(1)
            self._LOGGER.debug("Awaiting probe initialization before fetching hub.")

    def _cloud_devices(self) -> list[CyncDevice]:
        """Devices the account itself holds. A mesh-only bulb is never probed or queried."""
        return [device for device in device_storage.get_flattened_devices(self._user.user_id)
                if not getattr(device, "mesh_only", False)]

    def _has_own_link(self, device) -> bool:
        """Seen on Wi-Fi in this process and able to carry a command into the mesh."""
        return (bool(device.wifi_connected)
                and not getattr(device, "mesh_only", False)
                and CyncCapability.CAN_ACT_AS_WIFI_PROXY in device.capabilities)

    def _link_is_fresh(self, device) -> bool:
        answered = self._link_answered.get(device.device_id)
        return answered is not None and _clock() - answered <= LINK_FRESH_SECONDS

    def _note_status_answer(self, device_id: int, listed_devices: dict[str, CyncDevice]):
        """One device's answer to the state query. It can only bring devices online."""
        self._link_answered[device_id] = _clock()
        if self._status_cycle is None:
            self._status_cycle = {"asked": set(), "answered": set(), "listed": set()}
        self._status_cycle["answered"].add(device_id)

        heard = dict(listed_devices)
        for device in device_storage.get_flattened_devices(self._user.user_id):
            if device.device_id == device_id and not getattr(device, "mesh_only", False):
                heard[device.unique_id] = device
        for unique_id, device in heard.items():
            self._status_cycle["listed"].add(unique_id)
            self._status_misses[unique_id] = 0
            device.is_online = True

    def _close_status_cycle(self) -> set[int]:
        """
        Settle the poll that is ending. A device no answer listed is counted as missed, and is
        offline once it has been missed in MISSES_BEFORE_OFFLINE answered polls in a row. A poll
        nobody answered says nothing about any lamp. Returns the devices that were asked and did
        not answer.
        """
        cycle = self._status_cycle
        if cycle is None:
            return set()
        if cycle["answered"]:
            for device in device_storage.get_flattened_devices(self._user.user_id):
                if device.unique_id in cycle["listed"]:
                    continue
                misses = self._status_misses.get(device.unique_id, 0) + 1
                self._status_misses[device.unique_id] = misses
                if misses >= MISSES_BEFORE_OFFLINE:
                    device.is_online = False
        return cycle["asked"] - cycle["answered"]

    @staticmethod
    def _lamps_of(grouping) -> list[CyncDevice]:
        lamps = list(grouping.devices)
        for group in getattr(grouping, "groups", []):
            lamps.extend(group.devices)
        return lamps

    def _carriers_for(self, controllable, home: CyncHome) -> list[CyncDevice]:
        """The devices that should carry a command for this target, nearest first."""
        if controllable is None:
            return []
        if hasattr(controllable, "device_id"):
            # A bulb: itself, then the others in its group, then the others in its room.
            wanted = controllable.unique_id
            nearest = [device for device in home.get_flattened_device_list() if device.unique_id == wanted]
            for room in home.rooms:
                for group in room.groups:
                    if any(device.unique_id == wanted for device in group.devices):
                        nearest.extend(group.devices)
                if any(device.unique_id == wanted for device in self._lamps_of(room)):
                    nearest.extend(self._lamps_of(room))
            unique = []
            for device in nearest:
                if not any(device is seen for seen in unique):
                    unique.append(device)
            return unique
        if hasattr(controllable, "devices"):
            return self._lamps_of(controllable)
        # An on/off address for a group or room: its id split over the two bytes.
        try:
            reference = int(controllable.mesh_reference_id) | (int(controllable.mesh_group_id) << 8)
        except (AttributeError, TypeError, ValueError):
            return []
        for room in home.rooms:
            for group in room.groups:
                if group.group_id == reference:
                    return list(group.devices)
            if room.room_id == reference:
                return self._lamps_of(room)
        return []

    async def _fetch_hub_device(self, home: CyncHome, controllable=None) -> CyncDevice:
        """
        Fetches the device that carries a command into the Bluetooth mesh.
        The target itself when it has its own link, else a member or neighbour that has, else
        another device in the home. Never a device known only by a Wi-Fi flag set long ago:
        it must have answered recently or be listed online.
        """

        await self._await_first_probe()

        in_home = [device for device in home.get_flattened_device_list() if self._has_own_link(device)]
        nearest = [device for device in self._carriers_for(controllable, home) if self._has_own_link(device)]
        for tier in (
            [device for device in nearest if self._link_is_fresh(device)],
            [device for device in in_home if self._link_is_fresh(device) and device.is_online],
            [device for device in in_home if self._link_is_fresh(device)],
            [device for device in nearest if device.is_online],
            [device for device in in_home if device.is_online],
        ):
            if tier:
                return tier[0]
        raise NoHubConnectedError
'''

MESH_OLD = '''                if matching_device is not None:
                    created_device = create_device(matching_device, mesh_device, home.home_id, self._command_client)

                    home_devices.append(created_device)
'''
MESH_NEW = '''                if matching_device is not None:
                    created_device = create_device(matching_device, mesh_device, home.home_id, self._command_client)

                    home_devices.append(created_device)
                elif (isinstance(mesh_device["switchID"], int) and mesh_device["switchID"] > 0
                      and all(device.device_id != mesh_device["switchID"] for device in home_devices)):
                    # Rupert routing repair (cync_routing.py). In the home's record but not among
                    # the account's devices: reachable through its neighbours only. Without it a
                    # status page naming its mesh id is discarded whole.
                    created_device = create_device({"id": mesh_device["switchID"], "is_online": False},
                                                   mesh_device, home.home_id, self._command_client)
                    created_device.mesh_only = True

                    home_devices.append(created_device)
'''


def patch_command_client(source):
    if _digest(source) != COMMAND_CLIENT_IN:
        raise ValueError('Unexpected pycync source; refusing patch')
    source = _swap(source, 'import asyncio\nimport logging\n', 'import asyncio\nimport logging\nimport time\n')
    source = _swap(source, '\n\nclass CommandClient:\n',
                   '\n_clock = time.monotonic\nLINK_FRESH_SECONDS = %d\nMISSES_BEFORE_OFFLINE = %d\n\n\nclass CommandClient:\n'
                   % (LINK_FRESH_SECONDS, MISSES_BEFORE_OFFLINE))
    source = _swap(source, '        self._tcp_manager: TcpManager = None\n', STATE)
    source = _swap(source, PROBE_OLD, PROBE_NEW)
    source = _swap(source, PIPE_OLD, PIPE_NEW)
    source = _swap(source, PROBE_ALL_OLD, PROBE_ALL_NEW)
    start, end = _cut(source, '    async def update_mesh_devices(self):', '    async def set_power_state(')
    source = source[:start] + UPDATE + source[end:]
    source = _swap(source, 'hub_device = await self._fetch_hub_device(associated_home)\n',
                   'hub_device = await self._fetch_hub_device(associated_home, controllable)\n', 5)
    start, end = _cut(source, '    async def _fetch_hub_device(self, home: CyncHome) -> CyncDevice:', None)
    source = source[:start] + HUB
    compile(source, 'command_client.py', 'exec')
    return source


def patch_cync(source):
    if _digest(source) != CYNC_IN:
        raise ValueError('Unexpected pycync source; refusing patch')
    source = _swap(source, MESH_OLD, MESH_NEW)
    compile(source, 'cync.py', 'exec')
    return source


PATCHES = {'tcp/command_client.py': patch_command_client, 'cync.py': patch_cync}


def build(originals, stage):
    if sys.version_info < (3, 12):
        raise SystemExit('needs Python 3.12 or newer: the library source uses its syntax')
    originals, stage = Path(originals), Path(stage)
    sums = []
    for name, patch in PATCHES.items():
        result = patch((originals / name).read_text())
        target = stage / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(result)
        sums.append('%s  %s\n' % (_digest(result), name))
    (stage / 'SHA256SUMS').write_text(''.join(sums))
    return sums


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    sys.stdout.write(''.join(build(sys.argv[1], sys.argv[2])))
