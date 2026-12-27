"""One Home Assistant light for one Cync group or room.

Home Assistant's Cync integration creates a light per lamp. Changing two lamps is then two
commands through the account's one bridge device into the Bluetooth mesh, and two commands
close together lose one. The vendor app changes a room with a single command addressed to
the group; the library the integration uses can do the same. This platform exposes that:
one light whose commands are each a single group command.

It adds no Cync login, session or credential. It finds the already loaded Cync
integration's own client each time it is used, so it follows that integration through
reloads, and it exposes a group only if its lamps are exactly the lamps named in the
platform's configuration. A group whose lamps are not all Home Assistant entities can be
named instead (cync_group with member_count): it is exposed only if exactly one Cync group
or room has that name and it holds exactly that many lamps.
"""
DOMAIN = "rupert_cync_groups"
