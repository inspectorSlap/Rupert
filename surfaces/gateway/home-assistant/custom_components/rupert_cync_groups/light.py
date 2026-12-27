"""A light that addresses one Cync group or room with single commands."""

from __future__ import annotations

from datetime import timedelta
import logging
from typing import Any

import voluptuous as vol

from homeassistant.components.light import (
    ATTR_BRIGHTNESS,
    ATTR_COLOR_TEMP_KELVIN,
    ATTR_RGB_COLOR,
    PLATFORM_SCHEMA as LIGHT_PLATFORM_SCHEMA,
    ColorMode,
    LightEntity,
    filter_supported_color_modes,
)
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import CONF_NAME
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv, entity_registry as er

_LOGGER = logging.getLogger(__name__)
CYNC = "cync"
CONF_MEMBERS = "members"
CONF_CYNC_GROUP = "cync_group"
CONF_MEMBER_COUNT = "member_count"
SCAN_INTERVAL = timedelta(seconds=5)
MIN_KELVIN, MAX_KELVIN = 2000, 7000


def one_target(config):
    """Either the lamps by their Home Assistant entities, or a Cync group by its name with
    the number of lamps it must hold. Never both, never neither."""
    by_members, by_name = CONF_MEMBERS in config, CONF_CYNC_GROUP in config
    if by_members == by_name:
        raise vol.Invalid("give either members or cync_group")
    if by_name != (CONF_MEMBER_COUNT in config):
        raise vol.Invalid("member_count goes with cync_group, and only with it")
    return config


PLATFORM_SCHEMA = vol.All(
    LIGHT_PLATFORM_SCHEMA.extend(
        {
            vol.Optional(CONF_MEMBERS): vol.All(cv.entity_ids, vol.Length(min=2, max=8)),
            vol.Optional(CONF_CYNC_GROUP): vol.All(cv.string, vol.Length(min=1, max=60)),
            vol.Optional(CONF_MEMBER_COUNT): vol.All(vol.Coerce(int), vol.Range(min=1, max=8)),
            vol.Required(CONF_NAME): cv.string,
        }
    ),
    one_target,
)


async def async_setup_platform(hass, config, async_add_entities, discovery_info=None):
    """Create the one light. It is unavailable until the Cync integration has the group."""
    if CONF_CYNC_GROUP in config:
        # Named by the Cync group, for a group whose lamps are not all Home Assistant
        # entities. The count is checked every time the group is looked up.
        named = (config[CONF_CYNC_GROUP], config[CONF_MEMBER_COUNT])
        async_add_entities([CyncGroupLight(hass, config[CONF_NAME], frozenset(), named)], True)
        return
    registry = er.async_get(hass)
    members = set()
    for entity_id in config[CONF_MEMBERS]:
        entry = registry.async_get(entity_id)
        if entry is None or entry.platform != CYNC:
            _LOGGER.error("Not a Cync light, so no group light is created: %s", entity_id)
            return
        members.add(entry.unique_id)
    if len(members) != len(config[CONF_MEMBERS]):
        _LOGGER.error("The same lamp is named twice; no group light is created")
        return
    async_add_entities([CyncGroupLight(hass, config[CONF_NAME], frozenset(members))], True)


def lamp_id(device) -> str:
    """The identifier the Cync integration registers a lamp under."""
    return f"{device.parent_home_id}-{device.device_id}"


def find_target(homes, members: frozenset[str]):
    """The Cync group, or failing that the room, whose lamps are exactly `members`."""
    rooms = [room for home in homes for room in home.rooms]
    for room in rooms:
        for group in room.groups:
            if {lamp_id(d) for d in group.devices} == members:
                return group
    for room in rooms:
        lamps = list(room.devices) + [d for group in room.groups for d in group.devices]
        if {lamp_id(d) for d in lamps} == members:
            return room
    return None


def find_named(homes, name: str, count: int):
    """The one Cync group, or failing that the one room, with exactly this name, and only
    if it holds exactly `count` lamps. Two with the same name is nobody."""
    rooms = [room for home in homes for room in home.rooms]
    for found in ([g for room in rooms for g in room.groups if g.name == name], [r for r in rooms if r.name == name]):
        if len(found) > 1:
            return None
        if len(found) == 1:
            return found[0] if len(members_of(found[0])) == count else None
    return None


def members_of(target) -> list:
    lamps = list(target.devices)
    for group in getattr(target, "groups", []):
        lamps.extend(group.devices)
    return lamps


def capabilities_of(target) -> set[str]:
    """What every lamp of the target can do. The library's own answer for a group is always
    empty (it intersects with a list instead of with each lamp's set), so it is not used."""
    lamps = members_of(target)
    if not lamps:
        return set()
    names = [{getattr(c, "name", str(c)) for c in getattr(d, "capabilities", ())} for d in lamps]
    return set.intersection(*names)


def tone_step(kelvin: float) -> int:
    """Kelvin to the library's 1..100 white scale, as the Cync integration does it."""
    return max(1, min(100, int((kelvin - MIN_KELVIN) / (MAX_KELVIN - MIN_KELVIN) * 100)))


def lamp_mode(device) -> ColorMode:
    value = getattr(device, "color_mode", None)
    if isinstance(value, int) and 0 < value <= 100:
        return ColorMode.COLOR_TEMP
    if value == 254:
        return ColorMode.RGB
    return ColorMode.UNKNOWN


class PowerAddress:
    """A group or room as the library's on/off command must be given it.

    Every other command writes the target's mesh id as two bytes. The on/off command writes
    it as one byte followed by a second byte the library calls the mesh group and always
    sets to zero for a group, so a group id above 255 fails before anything is sent. The
    two bytes sit where the two-byte id sits in every other command: low byte, then high.
    """

    def __init__(self, target) -> None:
        reference = target.mesh_reference_id
        if not isinstance(reference, int) or not 0 < reference <= 0xFFFF:
            raise HomeAssistantError("The Cync group has no usable mesh id")
        self.name = getattr(target, "name", None)
        self.parent_home_id = target.parent_home_id
        self.mesh_reference_id = reference & 0xFF
        self.mesh_group_id = reference >> 8


def shared_tone(lamps) -> tuple[int | None, tuple[int, int, int] | None]:
    """The white step or the colour every lamp holds: (step, None), (None, rgb), or
    (None, None) when they differ or hold neither."""
    modes = {lamp_mode(d) for d in lamps}
    if modes == {ColorMode.COLOR_TEMP}:
        steps = {d.color_mode for d in lamps}
        return (steps.pop(), None) if len(steps) == 1 else (None, None)
    if modes == {ColorMode.RGB}:
        colours = {tuple(int(v) for v in d.rgb) for d in lamps}
        return (None, colours.pop()) if len(colours) == 1 else (None, None)
    return None, None


class CyncGroupLight(LightEntity):
    """One light for one Cync group. Every command is one group command."""

    _attr_should_poll = True
    _attr_min_color_temp_kelvin = MIN_KELVIN
    _attr_max_color_temp_kelvin = MAX_KELVIN

    def __init__(self, hass, name: str, members: frozenset[str], named: tuple[str, int] | None = None) -> None:
        self.hass = hass
        self._members = members
        self._named = named
        self._attr_name = name
        if named is None:
            self._attr_unique_id = "rupert_cync_group_" + "_".join(sorted(members))
        else:
            self._attr_unique_id = "rupert_cync_group_named_" + "".join(c if c.isalnum() else "_" for c in named[0].lower())
        self._attr_supported_color_modes = {ColorMode.COLOR_TEMP, ColorMode.RGB}
        self._attr_color_mode = ColorMode.UNKNOWN
        self._attr_available = False
        self._kind = None

    def _coordinator(self):
        for entry in self.hass.config_entries.async_entries(CYNC):
            if entry.state is ConfigEntryState.LOADED and getattr(entry, "runtime_data", None) is not None:
                return entry.runtime_data
        return None

    def _target(self):
        coordinator = self._coordinator()
        if coordinator is None:
            return None, None
        homes = coordinator.cync.get_homes()
        if self._named is not None:
            return coordinator, find_named(homes, *self._named)
        return coordinator, find_target(homes, self._members)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        count = len(self._members) if self._named is None else self._named[1]
        return {"cync_target": self._kind, "member_count": count}

    async def async_update(self) -> None:
        coordinator, target = self._target()
        if target is None:
            self._attr_available = False
            self._kind = None
            return
        self._kind = "room" if hasattr(target, "groups") else "group"
        lamps = self._lamps(target)
        self._attr_available = bool(lamps) and all(getattr(d, "is_online", False) for d in lamps)
        lit = [d for d in lamps if getattr(d, "is_on", False)]
        self._attr_is_on = bool(lit)
        # Level, tone and colour are claimed only when every lit lamp reports the same.
        modes = {lamp_mode(d) for d in lit}
        mode = modes.pop() if len(modes) == 1 else ColorMode.UNKNOWN
        self._attr_color_mode = mode
        levels = {getattr(d, "brightness", None) for d in lit}
        level = levels.pop() if len(levels) == 1 else None
        self._attr_brightness = (
            max(1, round(level * 255 / 100)) if isinstance(level, int) and level > 0 and mode is not ColorMode.UNKNOWN else None
        )
        self._attr_color_temp_kelvin = None
        self._attr_rgb_color = None
        if mode is ColorMode.COLOR_TEMP:
            steps = {d.color_mode for d in lit}
            if len(steps) == 1:
                step = steps.pop()
                self._attr_color_temp_kelvin = MIN_KELVIN - 1 + step * (MAX_KELVIN - MIN_KELVIN + 1) // 100
        elif mode is ColorMode.RGB:
            colours = {tuple(d.rgb) for d in lit}
            if len(colours) == 1:
                self._attr_rgb_color = colours.pop()
        capabilities = capabilities_of(target)
        modes_supported = {ColorMode.ONOFF}
        if "DIMMING" in capabilities:
            modes_supported.add(ColorMode.BRIGHTNESS)
        if "CCT_COLOR" in capabilities:
            modes_supported.add(ColorMode.COLOR_TEMP)
        if "RGB_COLOR" in capabilities:
            modes_supported.add(ColorMode.RGB)
        self._attr_supported_color_modes = filter_supported_color_modes(modes_supported)
        if self._attr_color_mode not in self._attr_supported_color_modes:
            self._attr_color_mode = ColorMode.UNKNOWN if ColorMode.ONOFF not in self._attr_supported_color_modes else ColorMode.ONOFF

    def _lamps(self, target) -> list:
        """The target's lamps as the integration last heard from them."""
        coordinator = self._coordinator()
        data = (coordinator.data if coordinator is not None else None) or {}
        return [data.get(d.unique_id, d) for d in members_of(target)]

    def _need(self, capability: str | None = None):
        """The target and the integration's own command client, or an error. Nothing is sent
        through the group's convenience methods: they refuse every group (see
        capabilities_of)."""
        coordinator, target = self._target()
        if target is None:
            raise HomeAssistantError("The Cync group is not available")
        client = getattr(target, "_command_client", None)
        if client is None:
            raise HomeAssistantError("The Cync integration has no command client for this group")
        if capability is not None and capability not in capabilities_of(target):
            raise HomeAssistantError(f"Not every lamp in the group supports {capability}")
        return target, client

    async def async_turn_on(self, **kwargs: Any) -> None:
        """One command to the group, whatever is asked."""
        brightness = kwargs.get(ATTR_BRIGHTNESS)
        kelvin = kwargs.get(ATTR_COLOR_TEMP_KELVIN)
        rgb = kwargs.get(ATTR_RGB_COLOR)
        if kelvin is not None and rgb is not None:
            raise HomeAssistantError("A white tone and a colour cannot both be set")
        level = None if brightness is None else max(1, min(100, round(brightness / 255 * 100)))
        tone = None if kelvin is None else tone_step(kelvin)
        colour = None if rgb is None else tuple(int(v) for v in rgb)
        target, client = self._need("ON_OFF")
        if tone is not None:
            self._need("CCT_COLOR")
        if colour is not None:
            self._need("RGB_COLOR")
        try:
            if level is None and tone is None and colour is None:
                await client.set_power_state(PowerAddress(target), True)
            elif level is not None:
                self._need("DIMMING")
                if tone is None and colour is None:
                    # A level alone. The combined command always writes a tone, and with
                    # none given it writes the library's "no tone" value, after which
                    # these lamps report no brightness. So send the tone every lamp
                    # already holds; when they hold different ones and are all on, set
                    # the brightness alone, which leaves each lamp's tone as it is.
                    lamps = self._lamps(target)
                    tone, colour = shared_tone(lamps)
                    if tone is None and colour is None and all(getattr(d, "is_on", False) for d in lamps):
                        await client.set_brightness(target, level)
                        return
                # On, level and tone or colour in a single command. Only for lamps that
                # hold different tones and are not all on does it go out with no tone.
                await client.set_combo(target, True, level, tone, colour)
            elif tone is not None:
                await client.set_color_temp(target, tone)
            else:
                await client.set_rgb(target, colour)
        except HomeAssistantError:
            raise
        except Exception as exc:
            raise HomeAssistantError(f"The Cync group command failed: {type(exc).__name__}") from exc

    async def async_turn_off(self, **kwargs: Any) -> None:
        target, client = self._need("ON_OFF")
        try:
            await client.set_power_state(PowerAddress(target), False)
        except HomeAssistantError:
            raise
        except Exception as exc:
            raise HomeAssistantError(f"The Cync group command failed: {type(exc).__name__}") from exc
