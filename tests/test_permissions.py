from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from aiohttp.web_exceptions import HTTPForbidden
from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components.http.const import KEY_HASS_USER
from multidict import MultiDict

from custom_components.webrtc import check_request_permissions


def make_request(
    params, *, admin=False, active=True, allowed=True, anonymous=False, all_entities=True,
):
    user = SimpleNamespace(
        is_admin=admin,
        is_active=active,
        permissions=Mock(),
    )
    user.permissions.check_entity.return_value = allowed
    user.permissions.access_all_entities.return_value = all_entities
    request = Mock(query=MultiDict(params))
    request.get.side_effect = {KEY_HASS_USER: None if anonymous else user}.get
    return request, user


@pytest.mark.parametrize("params, entity_id", [
    ({"entity": "camera.front"}, "camera.front"),
    ({"poster": "camera.front"}, "camera.front"),
    ({"poster": "image.front"}, "image.front"),
])
def test_entity_permissions(params, entity_id):
    request, user = make_request(params)
    check_request_permissions(request)
    user.permissions.check_entity.assert_called_once_with(entity_id, POLICY_READ)

    request, user = make_request(params, allowed=False)
    with pytest.raises(HTTPForbidden):
        check_request_permissions(request)
    user.permissions.check_entity.assert_called_once_with(entity_id, POLICY_READ)


@pytest.mark.parametrize("params", [{"url": "front"}, {"poster": "front"}])
def test_stream_name_permissions(params):
    request, user = make_request(params)
    check_request_permissions(request)
    user.permissions.access_all_entities.assert_called_once_with(POLICY_READ)

    # a stream name can't be mapped to an entity
    request, _ = make_request(params, all_entities=False)
    with pytest.raises(HTTPForbidden):
        check_request_permissions(request)


@pytest.mark.parametrize("params", [
    {},
    {"url": ""},
    {"url": "rtsp://example.invalid/front"},
    {"url": "exec:echo"},
    {"url": "ffmpeg:front#video=h264"},
    {"url": "{{ states('sensor.example') }}"},
    {"url": "{% if true %}front{% endif %}"},
    {"url": "front", "server": "http://example.invalid/"},
    {"url": "front", "poster": "camera.front"},
    {"poster": "http://example.invalid/front.jpg"},
    {"entity": "camera.front", "server": "http://example.invalid/"},
    {"entity": "camera.front", "url": ""},
    {"entity": "image.front"},
    {"poster": ""},
    {"poster": "{{ states('sensor.example') }}"},
    {"poster": "camera.{{ 'front' }}"},
    [("entity", "camera.front"), ("entity", "camera.other")],
])
def test_non_admin_rejected(params):
    request, user = make_request(params)
    with pytest.raises(HTTPForbidden):
        check_request_permissions(request)
    user.permissions.check_entity.assert_not_called()


@pytest.mark.parametrize("params", [
    {"url": "front"},
    {"entity": "camera.front", "server": "http://example.invalid/"},
    {"poster": "front"},
])
def test_admin_allowed(params):
    request, user = make_request(params, admin=True)
    check_request_permissions(request)
    user.permissions.check_entity.assert_not_called()


@pytest.mark.parametrize("kwargs", [
    {"anonymous": True},
    {"active": False},
    {"active": False, "admin": True},
])
def test_authentication_required(kwargs):
    request, user = make_request({"entity": "camera.front"}, **kwargs)
    with pytest.raises(HTTPForbidden):
        check_request_permissions(request)
    user.permissions.check_entity.assert_not_called()


def test_duplicate_params_rejected_for_admin():
    request, _ = make_request([("url", "front"), ("url", "other")], admin=True)
    with pytest.raises(HTTPForbidden):
        check_request_permissions(request)
