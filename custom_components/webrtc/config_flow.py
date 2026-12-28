import asyncio
import os.path
import platform
from pathlib import Path

import homeassistant.helpers.config_validation as cv
import voluptuous as vol
import yaml
from homeassistant.config_entries import ConfigFlow, OptionsFlow
from homeassistant.const import CONF_URL, CONF_USERNAME, CONF_PASSWORD
from homeassistant.core import callback

from . import (
    CONF_ALLOW_UNSAFE_SERVER,
    CONF_ALLOW_UNSAFE_URLS,
    CONF_IGNORE_SSL_VERIFICATION,
    DOMAIN,
    utils,
)

# links for the user step description (hassfest does not allow URLs inside translations)
USER_PLACEHOLDERS = {
    "go2rtc_url": "https://github.com/AlexxIT/go2rtc",
    "go2rtc_addon_url": "https://github.com/AlexxIT/go2rtc#go2rtc-home-assistant-add-on",
    "frigate_url": "https://docs.frigate.video/",
    "local_url": "http://localhost:1984",
}


class FlowHandler(ConfigFlow, domain=DOMAIN):
    @staticmethod
    @callback
    def async_get_options_flow(config_entry):
        return OptionsFlowHandler(config_entry)

    async def async_step_user(self, user_input=None):
        # check if only one integration instance
        if self._async_current_entries():
            return self.async_abort(reason="single_instance_allowed")

        errors = None
        ignore_ssl_verification = False
        if user_input is not None:
            url = user_input.get(CONF_URL)
            ignore_ssl_verification = user_input.get(CONF_IGNORE_SSL_VERIFICATION, False)
            if not url:
                # Only a locally managed binary requires a supported architecture.
                if not utils.get_arch() and not await utils.check_go2rtc(self.hass):
                    return self.async_abort(
                        reason="arch",
                        description_placeholders={"uname": str(platform.uname())},
                    )
                # create config file first time
                config = self.hass.config.path("go2rtc.yaml")
                if not await self.hass.async_add_executor_job(os.path.isfile, config):
                    return await self.async_step_config(None)

            elif not await utils.check_go2rtc(
                self.hass, url, verify_ssl=not ignore_ssl_verification
            ):
                errors = {"base": "connect"}

            if errors is None:
                return self.async_create_entry(
                    title="WebRTC Camera",
                    data={CONF_URL: url} if url else {},
                    options={CONF_IGNORE_SSL_VERIFICATION: ignore_ssl_verification},
                )
        else:
            # Check for local go2rtc and Frigate instances.
            tests = await asyncio.gather(
                utils.check_go2rtc(self.hass),
                utils.check_go2rtc(self.hass, "http://ccab4aaf-frigate:1984"),
                utils.check_go2rtc(self.hass, "http://ccab4aaf-frigate-fa:1984"),
                utils.check_go2rtc(self.hass, "http://ccab4aaf-frigate-beta:1984"),
            )
            url = next((url for url in tests if url), vol.UNDEFINED)

        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema(
                {
                    vol.Optional(CONF_URL, default=url): cv.string,
                    vol.Optional(
                        CONF_IGNORE_SSL_VERIFICATION, default=ignore_ssl_verification
                    ): cv.boolean,
                }
            ),
            errors=errors,
            description_placeholders=USER_PLACEHOLDERS,
        )

    async def async_step_config(self, user_input: dict = None):
        path = self.hass.config.path("go2rtc.yaml")

        if user_input:
            config = {}

            if not user_input["api"]:
                config.setdefault("api", {}).setdefault("listen", "127.0.0.1:1984")

            if not user_input["rtsp"]:
                config.setdefault("rtsp", {}).setdefault("listen", "127.0.0.1:8554")

            if user := user_input.get(CONF_USERNAME):
                config.setdefault("api", {}).setdefault("username", user)
                config.setdefault("rtsp", {}).setdefault("username", user)

            if pasw := user_input.get(CONF_PASSWORD):
                config.setdefault("api", {}).setdefault("password", pasw)
                config.setdefault("rtsp", {}).setdefault("password", pasw)

            if config:
                await self.hass.async_add_executor_job(
                    Path(path).write_text, yaml.dump(config), "utf-8"
                )

            return self.async_create_entry(title="WebRTC Camera", data={})

        return self.async_show_form(
            step_id="config",
            data_schema=vol.Schema(
                {
                    vol.Required("api", default=True): cv.boolean,
                    vol.Required("rtsp", default=True): cv.boolean,
                    vol.Optional(CONF_USERNAME): cv.string,
                    vol.Optional(CONF_PASSWORD): cv.string,
                }
            ),
            description_placeholders={"path": path},
        )


class OptionsFlowHandler(OptionsFlow):
    def __init__(self, config_entry):
        # Keep compatibility with HA versions before OptionsFlow.config_entry.
        self._initial_options = config_entry.options

    async def async_step_init(self, user_input=None):
        if user_input is not None:
            return self.async_create_entry(title="", data=user_input)

        return self.async_show_form(
            step_id="init",
            data_schema=vol.Schema(
                {
                    vol.Required(
                        CONF_ALLOW_UNSAFE_URLS,
                        default=self._initial_options.get(CONF_ALLOW_UNSAFE_URLS, False),
                    ): cv.boolean,
                    vol.Required(
                        CONF_ALLOW_UNSAFE_SERVER,
                        default=self._initial_options.get(CONF_ALLOW_UNSAFE_SERVER, False),
                    ): cv.boolean,
                    vol.Required(
                        CONF_IGNORE_SSL_VERIFICATION,
                        default=self._initial_options.get(CONF_IGNORE_SSL_VERIFICATION, False),
                    ): cv.boolean,
                }
            ),
        )
