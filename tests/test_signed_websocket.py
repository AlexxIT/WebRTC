import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, Mock

import pytest
from aiohttp import WSServerHandshakeError, web
from aiohttp.test_utils import TestClient, TestServer
from homeassistant.auth import AuthManager
from homeassistant.auth.const import GROUP_ID_READ_ONLY, GROUP_ID_USER
from homeassistant.auth.models import Group, User
from homeassistant.auth.permissions import PermissionLookup
from homeassistant.components import websocket_api
from homeassistant.components.auth import websocket_sign_path
from homeassistant.components.http import auth, const as http_const

from custom_components import webrtc


@pytest.mark.parametrize("group_id, policy, allowed", [
    (GROUP_ID_USER, {"entities": {"all": True}}, True),
    (GROUP_ID_READ_ONLY, {"entities": {"all": {"read": True}}}, True),
    ("restricted", {"entities": {"entity_ids": {"camera.other": True}}}, False),
])
@pytest.mark.parametrize("custom_server, allow_unsafe_server", [
    (False, False),
    (True, False),
    (True, True),
])
@pytest.mark.parametrize("param, direct_url, allow_unsafe_urls", [
    ("entity", False, False),
    ("url", False, False),
    ("url", True, False),
    ("url", True, True),
])
def test_signed_camera_websocket(
    monkeypatch, group_id, policy, allowed, param, direct_url, allow_unsafe_urls,
    custom_server, allow_unsafe_server,
):
    async def run():
        entity = "camera.bramyfrigata_2"
        source = "rtsp://example.invalid/front"
        if param == "entity":
            value = entity
        else:
            value = source if direct_url else "BABY_MONITOR_SUB"
        expected = {"src": source, "name": entity} if param == "entity" else {"src": value}
        user = User(
            name="Viewer",
            is_active=True,
            perm_lookup=PermissionLookup(Mock(), Mock()),
            groups=[Group(name="Viewers", id=group_id, policy=policy)],
        )
        assert not user.is_admin

        token = SimpleNamespace(id="viewer-token", user=user)
        # AuthManager's token lookup is async in older HA versions and sync
        # in newer ones. Mock(spec=...) preserves the installed API.
        manager = Mock(spec=AuthManager)
        manager.async_get_refresh_token.side_effect = {token.id: token}.get
        manager.async_create_system_user.return_value = SimpleNamespace(id="content")
        manager.async_create_refresh_token.return_value = SimpleNamespace(id="content-token")
        monkeypatch.setattr(webrtc.WebSocketView, "allow_unsafe_urls", allow_unsafe_urls)
        monkeypatch.setattr(webrtc.WebSocketView, "allow_unsafe_server", allow_unsafe_server)
        hass = SimpleNamespace(data={}, auth=manager, http=None)
        store = MagicMock(return_value=SimpleNamespace(
            async_load=AsyncMock(return_value=None), async_save=AsyncMock(),
        ))
        store.__getitem__.return_value = store
        monkeypatch.setattr(auth, "Store", store)

        get_source = AsyncMock(return_value=source)
        monkeypatch.setattr(webrtc, "async_get_stream_source", get_source)

        async def go2rtc(request):
            ws = web.WebSocketResponse()
            await ws.prepare(request)
            await ws.send_json(dict(request.query))
            await ws.close()
            return ws

        app = web.Application()
        app["hass"] = hass
        # Newer HA middleware uses an AppKey instead of the legacy string.
        if hasattr(http_const, "KEY_HASS"):
            app[http_const.KEY_HASS] = hass
        await auth.async_setup_auth(hass, app)
        app.router.add_get(webrtc.WebSocketView.url, webrtc.WebSocketView().get)
        app.router.add_get("/api/ws", go2rtc)

        async with TestClient(TestServer(app)) as client:
            hass.data[webrtc.DOMAIN] = str(client.make_url("/"))
            monkeypatch.setattr(webrtc, "async_get_clientsession", lambda _: client.session)

            # Use the same HA command as the frontend. The connection context
            # must supply the refresh token ID, not the content-user fallback.
            websocket_api.async_register_command(hass, websocket_sign_path)
            messages = []
            kwargs = {}
            # Avoid evaluating HA type annotations on Python 3.14.
            if "remote" in websocket_api.ActiveConnection.__init__.__code__.co_varnames:
                kwargs["remote"] = "127.0.0.1"
            connection = websocket_api.ActiveConnection(
                Mock(), hass, messages.append, user, token, **kwargs,
            )
            try:
                path = f"/api/webrtc/ws?{param}={value}"
                if custom_server:
                    path += f"&server={client.make_url('/')}"
                connection.async_handle({
                    "id": 1,
                    "type": "auth/sign_path",
                    "path": path,
                })
                assert len(messages) == 1
                result = messages[0]
                assert result["id"] == 1
                assert result["type"] == "result"
                assert result["success"], result
                path = result["result"]["path"]
            finally:
                connection.async_handle_close()

            if (
                allowed
                and (not direct_url or allow_unsafe_urls)
                and (not custom_server or allow_unsafe_server)
            ):
                async with client.ws_connect(path) as ws:
                    assert await ws.receive_json(timeout=5) == expected
                if param == "entity":
                    get_source.assert_awaited_once_with(hass, entity)
            else:
                with pytest.raises(WSServerHandshakeError) as err:
                    await client.ws_connect(path)
                assert err.value.status == 403
                get_source.assert_not_awaited()

            # A 403 for a restricted user must not be caused by a signature
            # issued for the wrong refresh token or an unknown user.
            lookup = manager.async_get_refresh_token
            if isinstance(lookup, AsyncMock):
                lookup.assert_awaited_once_with(token.id)
            else:
                lookup.assert_called_once_with(token.id)

    asyncio.run(run())
