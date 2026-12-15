import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import CONF_URL

from custom_components import webrtc
from custom_components.webrtc.config_flow import FlowHandler, OptionsFlowHandler


@pytest.fixture(autouse=True)
def reset_options(monkeypatch):
    monkeypatch.setattr(webrtc.WebSocketView, "allow_unsafe_urls", False)
    monkeypatch.setattr(webrtc.WebSocketView, "allow_unsafe_server", False)


@pytest.mark.parametrize("local_server", [False, True])
def test_websocket_options_lifecycle(monkeypatch, local_server):
    async def run():
        view = webrtc.WebSocketView()
        hass = SimpleNamespace(data={})
        entry = Mock()
        entry.state = ConfigEntryState.SETUP_IN_PROGRESS
        entry.data = {CONF_URL: "http://example.invalid/"}
        if local_server:
            entry.data = {}
            monkeypatch.setattr(webrtc.utils, "check_go2rtc", AsyncMock(return_value=None))
            hass.async_add_executor_job = AsyncMock(return_value="go2rtc")
            hass.bus = Mock()
            monkeypatch.setattr(webrtc.Server, "__init__", lambda self, binary: None)
            monkeypatch.setattr(webrtc.Server, "start", Mock())
            monkeypatch.setattr(webrtc.Server, "stop", Mock())
        entry.options = {webrtc.CONF_ALLOW_UNSAFE_URLS: True}

        assert not view.allow_unsafe_urls
        assert not view.allow_unsafe_server

        assert await webrtc.async_setup_entry(hass, entry)
        if local_server:
            server = hass.data[webrtc.DOMAIN]
            assert isinstance(server, webrtc.Server)
            server.start.assert_called_once_with()
            hass.bus.async_listen_once.assert_called_once_with(
                webrtc.EVENT_HOMEASSISTANT_STOP, server.stop
            )
        entry.state = ConfigEntryState.LOADED
        assert view.allow_unsafe_urls
        assert not view.allow_unsafe_server
        assert webrtc.utils.verify_go2rtc_ssl(hass)
        entry.add_update_listener.assert_called_once_with(webrtc.async_update_options)
        entry.async_on_unload.assert_called_once_with(entry.add_update_listener.return_value)

        listener = entry.add_update_listener.call_args.args[0]
        entry.options = {
            webrtc.CONF_ALLOW_UNSAFE_SERVER: True,
            webrtc.CONF_IGNORE_SSL_VERIFICATION: True,
        }
        await listener(hass, entry)
        assert not view.allow_unsafe_urls
        assert view.allow_unsafe_server
        assert not webrtc.utils.verify_go2rtc_ssl(hass)

        entry.options = {}
        await listener(hass, entry)
        assert not view.allow_unsafe_urls
        assert not view.allow_unsafe_server
        assert webrtc.utils.verify_go2rtc_ssl(hass)

        entry.options = {
            webrtc.CONF_ALLOW_UNSAFE_URLS: True,
            webrtc.CONF_ALLOW_UNSAFE_SERVER: True,
            webrtc.CONF_IGNORE_SSL_VERIFICATION: True,
        }
        await listener(hass, entry)
        assert view.allow_unsafe_urls
        assert view.allow_unsafe_server

        entry.state = getattr(
            ConfigEntryState, "UNLOAD_IN_PROGRESS", ConfigEntryState.NOT_LOADED
        )
        assert await webrtc.async_unload_entry(hass, entry)
        if local_server:
            server.stop.assert_called_once_with()
        assert not view.allow_unsafe_urls
        assert not view.allow_unsafe_server
        assert webrtc.utils.verify_go2rtc_ssl(hass)

        # A queued update must not re-enable options after unload.
        await listener(hass, entry)
        entry.state = ConfigEntryState.NOT_LOADED
        await listener(hass, entry)
        assert not view.allow_unsafe_urls
        assert not view.allow_unsafe_server
        assert webrtc.utils.verify_go2rtc_ssl(hass)

    asyncio.run(run())


def test_websocket_options_failed_setup(monkeypatch):
    async def run():
        view = webrtc.WebSocketView()
        hass = SimpleNamespace(data={}, async_add_executor_job=AsyncMock(return_value=None))
        entry = Mock()
        entry.data = {}
        entry.options = {
            webrtc.CONF_ALLOW_UNSAFE_URLS: True,
            webrtc.CONF_ALLOW_UNSAFE_SERVER: True,
            webrtc.CONF_IGNORE_SSL_VERIFICATION: True,
        }
        monkeypatch.setattr(webrtc.utils, "check_go2rtc", AsyncMock(return_value=None))

        assert not await webrtc.async_setup_entry(hass, entry)
        assert not view.allow_unsafe_urls
        assert not view.allow_unsafe_server
        assert webrtc.utils.verify_go2rtc_ssl(hass)
        entry.add_update_listener.assert_not_called()

    asyncio.run(run())


def test_setup_can_opt_in_to_ignoring_ssl_verification(monkeypatch):
    async def run():
        url = "https://example.invalid/"
        option = webrtc.CONF_IGNORE_SSL_VERIFICATION
        flow = FlowHandler()
        flow.hass = SimpleNamespace(data={})
        flow.context = {"source": "user"}
        flow.flow_id = "setup-flow"
        flow.handler = webrtc.DOMAIN
        monkeypatch.setattr(flow, "_async_current_entries", lambda: [])
        check = AsyncMock(side_effect=[None, url])
        monkeypatch.setattr(webrtc.utils, "check_go2rtc", check)

        form = await flow.async_step_user({CONF_URL: url})
        assert form["errors"] == {"base": "connect"}
        assert form["data_schema"]({})[option] is False
        check.assert_awaited_once_with(flow.hass, url, verify_ssl=True)

        result = await flow.async_step_user({CONF_URL: url, option: True})
        check.assert_awaited_with(flow.hass, url, verify_ssl=False)
        assert result["data"] == {CONF_URL: url}
        assert result["options"] == {option: True}

        entry = Mock(data=result["data"], options=result["options"])
        assert await webrtc.async_setup_entry(flow.hass, entry)
        assert not webrtc.utils.verify_go2rtc_ssl(flow.hass)

    asyncio.run(run())


@pytest.mark.parametrize("options", [{}, {webrtc.CONF_IGNORE_SSL_VERIFICATION: True}])
def test_ssl_verification_options_form(options):
    async def run():
        option = webrtc.CONF_IGNORE_SSL_VERIFICATION
        flow = OptionsFlowHandler(SimpleNamespace(options=options))
        flow.flow_id = "options-flow"
        flow.handler = "entry-id"
        form = await flow.async_step_init()
        assert form["data_schema"]({})[option] is options.get(option, False)
        result = await flow.async_step_init(form["data_schema"]({option: False}))
        assert result["data"][option] is False

    asyncio.run(run())
