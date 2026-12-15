import io
import logging
import os
import platform
import re
import stat
import subprocess
import time
import zipfile
from threading import Lock, Thread
from typing import Optional
from urllib.parse import urljoin

import aiohttp
import requests
from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.lovelace.resources import ResourceStorageCollection
from homeassistant.const import MAJOR_VERSION, MINOR_VERSION
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.entity_component import DATA_INSTANCES

_LOGGER = logging.getLogger(__name__)

DOMAIN = "webrtc"
DATA_GO2RTC_VERIFY_SSL = "webrtc_go2rtc_verify_ssl"

BINARY_VERSION = "1.10.0"

SYSTEM = {
    "Windows": {"AMD64": "go2rtc_win64.zip", "ARM64": "go2rtc_win_arm64.zip"},
    "Darwin": {"x86_64": "go2rtc_mac_amd64.zip", "arm64": "go2rtc_mac_arm64.zip"},
    "Linux": {
        "armv7l": "go2rtc_linux_arm",
        "armv8l": "go2rtc_linux_arm",  # https://github.com/AlexxIT/WebRTC/issues/18
        "aarch64": "go2rtc_linux_arm64",
        "x86_64": "go2rtc_linux_amd64",
        "i386": "go2rtc_linux_386",
        "i486": "go2rtc_linux_386",
        "i586": "go2rtc_linux_386",
        "i686": "go2rtc_linux_386",
    },
}

DEFAULT_URL = "http://localhost:1984/"

BINARY_NAME = re.compile(
    r"^(go2rtc-\d\.\d+\.\d+|go2rtc_v0\.1-rc\.[5-9]|rtsp2webrtc_v[1-5])(\.exe)?$"
)


def get_arch() -> Optional[str]:
    system = SYSTEM.get(platform.system())
    if not system:
        return None
    return system.get(platform.machine())


def unzip(content: bytes) -> bytes:
    with zipfile.ZipFile(io.BytesIO(content)) as zf:
        for filename in zf.namelist():
            with zf.open(filename) as f:
                return f.read()


def validate_binary(hass: HomeAssistant) -> Optional[str]:
    filename = f"go2rtc-{BINARY_VERSION}"
    if platform.system() == "Windows":
        filename += ".exe"

    filename = hass.config.path(filename)
    try:
        if os.path.isfile(filename) and subprocess.check_output(
            [filename, "-v"]
        ).startswith(b"go2rtc"):
            return filename
    except:
        pass

    # download new binary
    url = (
        f"https://github.com/AlexxIT/go2rtc/releases/download/"
        f"v{BINARY_VERSION}/{get_arch()}"
    )
    _LOGGER.debug(f"Download new binary: {url}")
    r = requests.get(url, timeout=60)
    if not r.ok:
        return None

    raw = r.content

    # unzip binary for windows
    if url.endswith(".zip"):
        raw = unzip(raw)

    # save binary to a temporary file
    temp = filename + ".tmp"
    with open(temp, "wb") as f:
        f.write(raw)

    # change binary access rights
    os.chmod(temp, os.stat(temp).st_mode | stat.S_IEXEC)
    os.replace(temp, filename)

    # remove all old binaries
    for file in os.listdir(hass.config.config_dir):
        if file != os.path.basename(filename) and BINARY_NAME.match(file):
            _LOGGER.debug(f"Remove old binary: {file}")
            os.remove(hass.config.path(file))

    return filename


async def register_static_path(hass: HomeAssistant, url_path: str, path: str):
    if (MAJOR_VERSION, MINOR_VERSION) >= (2024, 7):
        from homeassistant.components.http import StaticPathConfig

        await hass.http.async_register_static_paths(
            [StaticPathConfig(url_path, path, False)]
        )
    else:
        hass.http.register_static_path(url_path, path, cache_headers=False)


async def init_resource(hass: HomeAssistant, url: str, ver: str) -> bool:
    """Register or update a Lovelace resource and remove duplicates."""

    # Support both legacy and modern Home Assistant versions.
    lovelace = hass.data["lovelace"]
    resources = (
        lovelace.resources if hasattr(lovelace, "resources")
        else lovelace["resources"]
    )

    # Storage resources may not be loaded yet during integration setup.
    await resources.async_get_info()

    # Changing the version forces browsers to load the updated frontend.
    url2 = f"{url}?v={ver}"
    storage = isinstance(resources, ResourceStorageCollection)
    all_items = resources.async_items()

    # Match the resource regardless of its previous version.
    # Do not touch resources belonging to other integrations.
    indices = [
        i for i, item in enumerate(all_items)
        if item["url"].split("?", 1)[0] == url
    ]

    if indices:
        # Keep the first resource to preserve its ID and loading order.
        item = all_items[indices[0]]
        changed = item["url"] != url2 or item["type"] != "module"

        # Update the existing resource instead of recreating it.
        if changed:
            _LOGGER.debug("Update Lovelace resource to: %s", url2)

            if storage:
                await resources.async_update_item(
                    item["id"], {"res_type": "module", "url": url2}
                )
            else:
                item.update(url=url2, type="module")

        # Duplicate resources may load an outdated cached version
        # of the card before the current version is registered.
        # Iterate backwards to preserve list indices during deletion.
        for i in reversed(indices[1:]):
            _LOGGER.debug(
                "Remove duplicate Lovelace resource: %s",
                all_items[i]["url"],
            )

            if storage:
                await resources.async_delete_item(all_items[i]["id"])
            else:
                # YAML resources can only be modified in memory.
                # Never rewrite the user's configuration files.
                del all_items[i]

        # Removing duplicates also counts as a resource change.
        return changed or len(indices) > 1

    # No existing resource was found.
    if storage:
        _LOGGER.debug("Add Lovelace resource: %s", url2)
        await resources.async_create_item(
            {"res_type": "module", "url": url2}
        )
    else:
        # YAML resources cannot be created through the storage API.
        # Register an extra JS module instead. Chromecast requires
        # an explicit Lovelace resource in the YAML configuration.
        _LOGGER.debug("Add extra JS module: %s", url2)
        add_extra_js_url(hass, url2)

    return True


# noinspection PyProtectedMember
def dash_cast(hass: HomeAssistant, entities: list, url: str, force: bool):
    """Cast webpage to chromecast device via DashCast application."""
    try:
        for entity in hass.data[DATA_INSTANCES]["media_player"].entities:
            if entity.entity_id not in entities or not hasattr(entity, "_chromecast"):
                continue

            if not hasattr(entity, "dashcast"):
                from pychromecast.controllers.dashcast import DashCastController

                entity.dashcast = DashCastController()
                entity._chromecast.register_handler(entity.dashcast)

            _LOGGER.debug(f"DashCast to {entity.entity_id}")
            entity.dashcast.load_url(url, force=force)

    except Exception as e:
        _LOGGER.error(f"Can't DashCast to {entities}", exc_info=e)


def verify_go2rtc_ssl(hass: HomeAssistant) -> bool:
    return hass.data.get(DATA_GO2RTC_VERIFY_SSL, True)


async def check_go2rtc(
    hass: HomeAssistant, url: str = DEFAULT_URL, *, verify_ssl: bool = True
) -> Optional[str]:
    session = async_get_clientsession(hass)
    try:
        async with session.head(url, timeout=2, allow_redirects=False, ssl=verify_ssl) as r:
            return url if r.status < 300 else None
    except Exception:
        return None


def api_streams(hass: HomeAssistant) -> str:
    entry = hass.data[DOMAIN]
    go_url = "http://localhost:1984/" if isinstance(entry, Server) else entry
    return urljoin(go_url, "api/streams")


# copied from homeassistant.components.hassio.ingress import _websocket_forward
async def websocket_forward(ws_from, ws_to) -> None:
    try:
        async for msg in ws_from:
            if msg.type is aiohttp.WSMsgType.TEXT:
                await ws_to.send_str(msg.data)
            elif msg.type is aiohttp.WSMsgType.BINARY:
                await ws_to.send_bytes(msg.data)
            elif msg.type is aiohttp.WSMsgType.PING:
                await ws_to.ping()
            elif msg.type is aiohttp.WSMsgType.PONG:
                await ws_to.pong()
            elif ws_to.closed:
                await ws_to.close(code=ws_to.close_code, message=msg.extra)  # type: ignore[arg-type]
    except Exception as e:
        _LOGGER.debug(f"WebSocket forward exception: {repr(e)}")


class Server(Thread):
    def __init__(self, binary: str):
        super().__init__(name=DOMAIN, daemon=True)
        self.binary = binary
        self.process = None
        self.lock = Lock()

    @property
    def available(self):
        return self.process.poll() is None if self.process else False

    def run(self):
        while True:
            with self.lock:
                if not self.binary:
                    return
                self.process = subprocess.Popen(
                    [self.binary], stdout=subprocess.PIPE, stderr=subprocess.STDOUT
                )

            # check alive
            while self.process.poll() is None:
                line = self.process.stdout.readline()
                if line == b"":
                    break
                _LOGGER.debug(line[:-1].decode(errors="replace"))

            # Ensure the process has exited before restarting.
            self.process.wait()

            # Avoid a tight restart loop if the process keeps crashing.
            if self.binary:
                time.sleep(1)

    def stop(self, *args):
        with self.lock:
            self.binary = None
            if self.process and self.process.poll() is None:
                self.process.terminate()
