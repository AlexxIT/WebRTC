import asyncio
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, Mock

import pytest
from aiohttp import WSServerHandshakeError, web
from aiohttp.test_utils import TestClient, TestServer
from homeassistant.auth import AuthManager
from homeassistant.auth.const import GROUP_ID_READ_ONLY, GROUP_ID_USER
from homeassistant.auth.models import Group, User
from homeassistant.auth.permissions import PermissionLookup
from homeassistant.components.http import auth, const as http_const

from custom_components import webrtc


@pytest.mark.parametrize("group_id, policy, allowed", [
    (GROUP_ID_USER, {"entities": {"all": True}}, True),
    (GROUP_ID_READ_ONLY, {"entities": {"all": {"read": True}}}, True),
    ("restricted", {"entities": {"entity_ids": {"camera.other": True}}}, False),
])
def test_signed_camera_websocket(monkeypatch, group_id, policy, allowed):
    async def run():
        entity = "camera.bramyfrigata_2"
        source = "rtsp://example.invalid/front"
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
        manager.async_get_refresh_token.return_value = token
        manager.async_create_system_user.return_value = SimpleNamespace(id="content")
        manager.async_create_refresh_token.return_value = SimpleNamespace(id="content-token")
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
            path = auth.async_sign_path(
                hass, f"/api/webrtc/ws?entity={entity}", timedelta(seconds=30),
                refresh_token_id=token.id,
            )
            if allowed:
                async with client.ws_connect(path) as ws:
                    assert await ws.receive_json(timeout=5) == {
                        "src": source, "name": entity,
                    }
                get_source.assert_awaited_once_with(hass, entity)
            else:
                with pytest.raises(WSServerHandshakeError) as err:
                    await client.ws_connect(path)
                assert err.value.status == 403
                get_source.assert_not_awaited()

    asyncio.run(run())
