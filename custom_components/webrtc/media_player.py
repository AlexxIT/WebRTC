from datetime import timedelta

import voluptuous as vol
from homeassistant.components import media_source
from homeassistant.components.media_player import (
    async_process_play_media_url,
    BrowseMedia,
    MediaPlayerEntity,
    MediaPlayerEntityFeature,
    PLATFORM_SCHEMA,
)
from homeassistant.const import (
    STATE_PLAYING,
    STATE_IDLE,
    CONF_NAME,
    STATE_UNKNOWN,
    STATE_UNAVAILABLE,
)
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.helpers.reload import async_setup_reload_service
from homeassistant.helpers.typing import ConfigType

from . import utils
from .utils import DOMAIN

PLATFORM_SCHEMA = PLATFORM_SCHEMA.extend(
    {
        vol.Required(CONF_NAME): cv.string,
        vol.Required("stream"): cv.string,
        vol.Optional("audio", default="auto"): cv.string,
        vol.Optional("volume_entity"): cv.entity_domain(["number", "input_number"]),
    },
    extra=vol.REMOVE_EXTRA,
)

SCAN_INTERVAL = timedelta(seconds=60)


async def async_setup_platform(
    hass: HomeAssistant, config: ConfigType, async_add_entities, discovery_info=None
) -> None:
    await async_setup_reload_service(hass, DOMAIN, ["media_player"])

    player = WebRTCPlayer(**config)

    async_add_entities([player])


class WebRTCPlayer(MediaPlayerEntity):
    def __init__(
        self, name: str, stream: str, audio: str, volume_entity=None, **kwargs
    ):
        self._attr_supported_features = (
            MediaPlayerEntityFeature.PLAY_MEDIA
            | MediaPlayerEntityFeature.BROWSE_MEDIA
            | MediaPlayerEntityFeature.STOP
        )

        self._attr_name = name
        self._attr_unique_id = stream
        self.audio = audio
        self.volume_entity = volume_entity

        if volume_entity:
            self._attr_supported_features |= MediaPlayerEntityFeature.VOLUME_SET

    async def async_added_to_hass(self):
        await super().async_added_to_hass()

        if self.volume_entity:
            self.async_on_remove(
                async_track_state_change_event(
                    self.hass, self.volume_entity, self._volume_changed
                )
            )

    @callback
    def _volume_changed(self, event):
        self.async_write_ha_state()

    def _volume_state(self):
        if not self.volume_entity:
            return None
        state = self.hass.states.get(self.volume_entity)
        if not state or state.state in (STATE_UNKNOWN, STATE_UNAVAILABLE):
            return None
        if state.attributes["min"] >= state.attributes["max"]:
            return None
        return state

    @property
    def volume_level(self):
        state = self._volume_state()
        if state is None:
            return None
        low = state.attributes["min"]
        high = state.attributes["max"]
        return (float(state.state) - low) / (high - low)

    async def async_set_volume_level(self, volume: float):
        state = self._volume_state()
        if state is None:
            raise HomeAssistantError("Volume entity unavailable")
        low = state.attributes["min"]
        high = state.attributes["max"]
        step = state.attributes["step"]
        value = low + volume * (high - low)
        if step and 0 < volume < 1:
            value = low + round((value - low) / step) * step
            value = min(value, high)
        await self.hass.services.async_call(
            state.domain,
            "set_value",
            {"entity_id": self.volume_entity, "value": value},
            blocking=True,
        )

    async def async_play_media(self, media_type: str, media_id: str, **kwargs) -> None:
        if media_source.is_media_source_id(media_id):
            sourced_media = await media_source.async_resolve_media(
                self.hass, media_id, self.entity_id
            )
            media_id = sourced_media.url

        media_id = async_process_play_media_url(self.hass, media_id)
        if not media_type.startswith("#"):
            media_type = "#input=file"

        async with async_get_clientsession(self.hass).post(
            utils.api_streams(self.hass),
            ssl=utils.verify_go2rtc_ssl(self.hass),
            params={
                "dst": self.unique_id,
                "src": f"ffmpeg:{media_id}#audio={self.audio}{media_type}",
            },
            timeout=9,
        ) as r:
            if not r.ok:
                raise HomeAssistantError(f"go2rtc playback failed: HTTP {r.status}")

    async def async_media_stop(self) -> None:
        async with async_get_clientsession(self.hass).post(
            utils.api_streams(self.hass),
            ssl=utils.verify_go2rtc_ssl(self.hass),
            params={"dst": self.unique_id, "src": ""},
            timeout=3,
        ) as r:
            if not r.ok:
                raise HomeAssistantError(f"go2rtc stop failed: HTTP {r.status}")

    async def async_update(self):
        try:
            async with async_get_clientsession(self.hass).get(
                utils.api_streams(self.hass),
                ssl=utils.verify_go2rtc_ssl(self.hass),
                params={"src": self.unique_id},
                timeout=9,
            ) as r:
                self._attr_available = r.ok
                resp = await r.json(content_type=None)
            playing = any("type" in p for p in resp["producers"])
            self._attr_state = STATE_PLAYING if playing else STATE_IDLE
        except Exception:
            self._attr_available = False

    async def async_browse_media(
        self, media_content_type: str = None, media_content_id: str = None
    ) -> BrowseMedia:
        return await media_source.async_browse_media(self.hass, media_content_id)
