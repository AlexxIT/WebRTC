import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import CONF_URL

from custom_components import webrtc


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
        entry.add_update_listener.assert_called_once_with(webrtc.async_update_options)
        entry.async_on_unload.assert_called_once_with(entry.add_update_listener.return_value)

        listener = entry.add_update_listener.call_args.args[0]
        entry.options = {webrtc.CONF_ALLOW_UNSAFE_SERVER: True}
        await listener(hass, entry)
        assert not view.allow_unsafe_urls
        assert view.allow_unsafe_server

        entry.options = {}
        await listener(hass, entry)
        assert not view.allow_unsafe_urls
        assert not view.allow_unsafe_server

        entry.options = {
            webrtc.CONF_ALLOW_UNSAFE_URLS: True,
            webrtc.CONF_ALLOW_UNSAFE_SERVER: True,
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

        # A queued update must not re-enable options after unload.
        await listener(hass, entry)
        entry.state = ConfigEntryState.NOT_LOADED
        await listener(hass, entry)
        assert not view.allow_unsafe_urls
        assert not view.allow_unsafe_server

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
        }
        monkeypatch.setattr(webrtc.utils, "check_go2rtc", AsyncMock(return_value=None))

        assert not await webrtc.async_setup_entry(hass, entry)
        assert not view.allow_unsafe_urls
        assert not view.allow_unsafe_server
        entry.add_update_listener.assert_not_called()

    asyncio.run(run())
