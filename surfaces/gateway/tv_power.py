"""The room TV's power key, sent by the gateway itself.

Why not through Home Assistant, as every other key goes: a gateway's record showed two things
about Home Assistant's Samsung integration. For about twenty seconds after it turns a TV off it
drops every key it is asked to send, and still answers that it sent it (its own "power off in
progress" window: a power-on tapped 17 s after an off went nowhere). And a power key it
accepted for a TV in standby did not always reach the TV (three of seven in one morning).
Twenty seconds is a long time not to be able to turn the TV back on.

So, where a room asks for it (--tv-direct-power, with the keyboard's pairing: --tv-text), the
power key goes over the gateway's own paired remote connection to the TV (the one the keyboard
uses, gateway/tv_text.py: port 8002, the token the TV issued when Allow was pressed), opened
for this one key and closed again. One key for one tap: nothing is sent twice, nothing is
polled. The key is KEY_POWER, a toggle, so the lane (gateway/tv.py) sends it only after the TV
itself has said which way it is.

    NotSent: nothing reached the TV (no pairing, the TV refused or did not answer the
             connection): the lane may send the key the old way.
    any other exception: the key may or may not have reached the TV (the lane's `unknown`).
"""
import asyncio, functools, json
import tv_text
from tv import NotSent

COMMAND = json.dumps({'method': 'ms.remote.control', 'params': {
    'Cmd': 'Click', 'DataOfCmd': 'KEY_POWER', 'Option': 'false', 'TypeOfRemote': 'SendRemoteKey'}}, separators=(',', ':'))
SETTLE_SECONDS = 0.4            # the connection stays open this long after the key, so the TV has it before the close


class PowerKey:
    """One TV's power key over the gateway's own paired connection. `press()` is one key."""

    def __init__(self, host, pairing_file, port=tv_text.PORT, connect=None, settle=SETTLE_SECONDS):
        tv_text.valid_host(host)
        if not isinstance(pairing_file, str) or not pairing_file.startswith('/') or pairing_file.endswith('/') or len(pairing_file) > 255 or '\x00' in pairing_file:
            raise ValueError('TV power: pairing_file is an absolute path')
        self.host, self.pairing_file, self.port = host, pairing_file, port
        # An Allow pressed after the key was given up on is kept for the next one (tv_text.allowed_late).
        self.connect = connect or functools.partial(tv_text.connect, keep=functools.partial(tv_text.write_pairing, pairing_file))
        self.settle = settle
        tv_text.read_pairing(pairing_file)      # a bad file is found at start, not at the first tap

    async def press(self):
        try:
            pairing = tv_text.read_pairing(self.pairing_file)
        except ValueError:
            raise NotSent() from None
        if pairing is None:
            raise NotSent()
        try:
            ws, renewed = await self.connect(self.host, self.port, pairing, False)
        except (tv_text.Refused, tv_text.Unavailable):
            raise NotSent() from None
        try:
            if renewed is not None:
                try:
                    tv_text.write_pairing(self.pairing_file, renewed['token'], renewed['certificate_sha256'])
                except (OSError, ValueError):
                    pass                        # the old token still opened this connection
            await ws.send(COMMAND)
            await asyncio.sleep(self.settle)
        finally:
            await ws.close()


def from_file(config):
    """A PowerKey from the room's private keyboard file, read: {"host", "pairing_file"}."""
    if not isinstance(config, dict) or set(config) != {'host', 'pairing_file'}:
        raise ValueError('TV power: the keyboard file is {"host", "pairing_file"}')
    return PowerKey(config['host'], config['pairing_file'])
