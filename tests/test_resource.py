import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from custom_components.webrtc import utils


URL = "/webrtc/webrtc-camera.js"
VERSION = "v3.6.1"
CURRENT = f"{URL}?v={VERSION}"


class YAMLResources:
    def __init__(self, items):
        self.items = items
        self.async_get_info = AsyncMock()

    def async_items(self):
        self.async_get_info.assert_awaited_once()
        return self.items


class StorageResources(YAMLResources):
    def __init__(self, items):
        super().__init__(items)
        self.async_create_item = AsyncMock()
        self.async_update_item = AsyncMock()
        self.async_delete_item = AsyncMock()


def init_resource(resources, legacy=False):
    lovelace = (
        {"resources": resources} if legacy else SimpleNamespace(resources=resources)
    )
    hass = SimpleNamespace(data={"lovelace": lovelace})
    return asyncio.run(utils.init_resource(hass, URL, VERSION))


@pytest.fixture(autouse=True)
def resource_classes(monkeypatch):
    monkeypatch.setattr(utils, "ResourceStorageCollection", StorageResources)
    extra_js = Mock()
    monkeypatch.setattr(utils, "add_extra_js_url", extra_js)
    return extra_js


@pytest.mark.parametrize("legacy", [False, True])
def test_create_storage_resource(legacy, resource_classes):
    resources = StorageResources([])
    assert init_resource(resources, legacy) is True
    resources.async_create_item.assert_awaited_once_with(
        {"res_type": "module", "url": CURRENT}
    )
    resources.async_update_item.assert_not_awaited()
    resource_classes.assert_not_called()


@pytest.mark.parametrize("url, resource_type", [
    (URL, "module"),
    (f"{URL}?v=old", "module"),
    (f"{URL}?wrong={VERSION}", "module"),
    (CURRENT, "css"),
])
def test_update_storage_resource(url, resource_type, resource_classes):
    resources = StorageResources([{"id": "1", "url": url, "type": resource_type}])
    assert init_resource(resources) is True
    resources.async_update_item.assert_awaited_once_with(
        "1", {"res_type": "module", "url": CURRENT}
    )
    resources.async_create_item.assert_not_awaited()
    resource_classes.assert_not_called()


def test_current_resource(resource_classes):
    resources = StorageResources([{"id": "1", "url": CURRENT, "type": "module"}])
    assert init_resource(resources) is False
    resources.async_update_item.assert_not_awaited()
    resources.async_create_item.assert_not_awaited()
    resource_classes.assert_not_called()


@pytest.mark.parametrize("current", [False, True])
def test_duplicate_resources(current, resource_classes):
    items = [
        {"id": "1", "url": CURRENT if current else URL, "type": "module"},
        {"id": "2", "url": CURRENT, "type": "module"},
        {"id": "3", "url": f"{URL}?v3.0.0", "type": "module"},
        {"id": "4", "url": "/local/other.js", "type": "module"},
    ]
    resources = StorageResources(items)
    assert init_resource(resources) is True
    if current:
        resources.async_update_item.assert_not_awaited()
    else:
        resources.async_update_item.assert_awaited_once_with(
            "1", {"res_type": "module", "url": CURRENT}
        )
    assert [c.args for c in resources.async_delete_item.await_args_list] == [
        ("3",), ("2",)
    ]
    resources.async_create_item.assert_not_awaited()
    resource_classes.assert_not_called()


@pytest.mark.parametrize("current", [False, True])
def test_duplicate_yaml_resources(current, resource_classes):
    unrelated = {"url": "/local/other.js", "type": "module"}
    items = [
        {"url": CURRENT if current else URL, "type": "module"},
        {"url": CURRENT if current else f"{URL}?v=old", "type": "module"},
        {"url": CURRENT if current else f"{URL}?v3.0.0", "type": "module"},
        unrelated,
    ]
    resources = YAMLResources(items)
    assert init_resource(resources) is True
    assert items == [{"url": CURRENT, "type": "module"}, unrelated]
    resource_classes.assert_not_called()


def test_unrelated_resource(resource_classes):
    items = [{"id": "1", "url": f"{URL}.bak?v={VERSION}", "type": "module"}]
    resources = StorageResources(items)
    assert init_resource(resources) is True
    resources.async_create_item.assert_awaited_once_with(
        {"res_type": "module", "url": CURRENT}
    )
    resources.async_update_item.assert_not_awaited()
    resource_classes.assert_not_called()


@pytest.mark.parametrize("legacy", [False, True])
def test_update_yaml_resource(legacy, resource_classes):
    item = {"url": URL, "type": "css"}
    assert init_resource(YAMLResources([item]), legacy) is True
    assert item == {"url": CURRENT, "type": "module"}
    resource_classes.assert_not_called()


def test_current_yaml_resource(resource_classes):
    item = {"url": CURRENT, "type": "module"}
    assert init_resource(YAMLResources([item])) is False
    resource_classes.assert_not_called()


def test_empty_yaml_resources(resource_classes):
    resources = YAMLResources([])
    assert init_resource(resources) is True
    resource_classes.assert_called_once()
    hass, url = resource_classes.call_args.args
    assert hass.data["lovelace"].resources is resources
    assert url == CURRENT
