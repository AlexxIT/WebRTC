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
    {"poster": "http://example.invalid/front.jpg"},
    {"entity": "camera.front", "server": "http://example.invalid/"},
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


@pytest.mark.parametrize("url", [
    "rtsp://example.invalid/front",
    "ffmpeg:front#video=h264",
    "{{ states('sensor.example') }}",
])
def test_unsafe_urls_allowed(url):
    request, user = make_request({"url": url})
    check_request_permissions(request, allow_unsafe_urls=True)
    user.permissions.access_all_entities.assert_called_once_with(POLICY_READ)


@pytest.mark.parametrize("params, kwargs", [
    ({"url": "rtsp://example.invalid/front"}, {"all_entities": False}),
    ({"url": "rtsp://example.invalid/front"}, {"anonymous": True}),
    ({"url": "rtsp://example.invalid/front"}, {"active": False}),
    ({"url": ""}, {}),
    ({"url": "front", "server": "http://example.invalid/"}, {}),
    ({"poster": "{{ states('sensor.example') }}"}, {"all_entities": False}),
    ({"poster": "camera.{{ 'front' }}"}, {"all_entities": False}),
    ({"poster": "rtsp://example.invalid/front"}, {"all_entities": False}),
    ({"poster": "{{ 'front' }}"}, {"anonymous": True}),
    ({"poster": "{{ 'front' }}"}, {"active": False}),
    ({"poster": ""}, {}),
    ({"poster": "camera.front"}, {"allowed": False}),
    ({"entity": "camera.front"}, {"allowed": False}),
    ({"poster": "image.front"}, {"allowed": False}),
    ([("url", "front"), ("url", "other")], {}),
])
def test_unsafe_urls_preserve_permissions(params, kwargs):
    request, _ = make_request(params, **kwargs)
    with pytest.raises(HTTPForbidden):
        check_request_permissions(request, allow_unsafe_urls=True)


@pytest.mark.parametrize("allow_unsafe_urls", [False, True])
@pytest.mark.parametrize("allow_unsafe_server", [False, True])
@pytest.mark.parametrize("direct_url", [False, True])
def test_independent_unsafe_options(allow_unsafe_urls, allow_unsafe_server, direct_url):
    url = "rtsp://example.invalid/front" if direct_url else "front"
    request, _ = make_request({"url": url, "server": "http://example.invalid/"})
    options = dict(allow_unsafe_urls=allow_unsafe_urls, allow_unsafe_server=allow_unsafe_server)
    if allow_unsafe_server and (allow_unsafe_urls or not direct_url):
        check_request_permissions(request, **options)
    else:
        with pytest.raises(HTTPForbidden):
            check_request_permissions(request, **options)


@pytest.mark.parametrize("params, kwargs", [
    ({"url": "front"}, {}),
    ({"entity": "camera.front"}, {}),
    ({"url": "front"}, {"all_entities": False}),
    ({"entity": "camera.front"}, {"all_entities": False}),
    ({"entity": "camera.front"}, {"allowed": False}),
    ({"url": "front"}, {"anonymous": True}),
    ({"url": "front"}, {"active": False}),
    ({"url": "front", "entity": "camera.front"}, {}),
])
def test_custom_server_permissions(params, kwargs):
    request, user = make_request({**params, "server": "http://example.invalid/"}, **kwargs)
    if kwargs:
        with pytest.raises(HTTPForbidden):
            check_request_permissions(request, allow_unsafe_server=True)
    else:
        check_request_permissions(request, allow_unsafe_server=True)
        if "entity" in params:
            user.permissions.check_entity.assert_called_once_with(params["entity"], POLICY_READ)


@pytest.mark.parametrize("poster", [
    "rtsp://example.invalid/front",
    "{{ 'front' }}",
    "camera.{{ 'front' }}",
    "image.{{ 'front' }}",
    "{% if true %}front{% endif %}",
])
@pytest.mark.parametrize("allow_unsafe_urls", [False, True])
def test_unsafe_poster_permissions(poster, allow_unsafe_urls):
    request, user = make_request({"poster": poster})
    if allow_unsafe_urls:
        check_request_permissions(request, allow_unsafe_urls=True)
        user.permissions.access_all_entities.assert_called_once_with(POLICY_READ)
    else:
        with pytest.raises(HTTPForbidden):
            check_request_permissions(request)
    user.permissions.check_entity.assert_not_called()


@pytest.mark.parametrize("params, entity_id", [
    ({"poster": "camera.front", "url": "front"}, "camera.front"),
    ({"entity": "camera.front", "url": ""}, "camera.front"),
    ({"entity": "camera.front", "url": "front"}, "camera.front"),
    ({"poster": "image.front", "entity": "camera.other", "url": "front"}, "image.front"),
    ({"entity": "camera.front", "url": "rtsp://example.invalid/front"}, "camera.front"),
])
@pytest.mark.parametrize("allow_unsafe_urls", [False, True])
def test_source_priority(params, entity_id, allow_unsafe_urls):
    request, user = make_request(params, all_entities=False)
    check_request_permissions(request, allow_unsafe_urls=allow_unsafe_urls)
    user.permissions.check_entity.assert_called_once_with(entity_id, POLICY_READ)
    user.permissions.access_all_entities.assert_not_called()

    request, user = make_request(params, allowed=False)
    with pytest.raises(HTTPForbidden):
        check_request_permissions(request, allow_unsafe_urls=allow_unsafe_urls)
    user.permissions.check_entity.assert_called_once_with(entity_id, POLICY_READ)
    user.permissions.access_all_entities.assert_not_called()
