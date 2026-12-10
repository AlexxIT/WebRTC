import asyncio
import logging
import time
import uuid
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlencode, urljoin

import voluptuous as vol
from aiohttp import web
from aiohttp.web_exceptions import HTTPForbidden, HTTPGone, HTTPNotFound
from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components.binary_sensor import HomeAssistant  # fix tests
from homeassistant.components.camera import async_get_stream_source, async_get_image
from homeassistant.components.http import HomeAssistantView
from homeassistant.components.http.const import KEY_HASS_USER
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import ATTR_ENTITY_ID, CONF_URL, EVENT_HOMEASSISTANT_STOP
from homeassistant.core import ServiceCall
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.network import get_url
from homeassistant.helpers.service import async_register_admin_service
from homeassistant.helpers.template import Template

from . import utils
from .utils import DOMAIN, Server

_LOGGER = logging.getLogger(__name__)

CREATE_LINK_SCHEMA = vol.Schema(
    {
        vol.Required("link_id"): cv.string,
        vol.Exclusive("url", "url"): cv.string,
        vol.Exclusive("entity", "url"): cv.entity_id,
        vol.Optional("open_limit", default=1): cv.positive_int,
        vol.Optional("time_to_live", default=60): cv.positive_int,
    },
    required=True,
)

DASH_CAST_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_ENTITY_ID): cv.entity_ids,
        vol.Exclusive("url", "url"): cv.string,
        vol.Exclusive("entity", "url"): cv.entity_id,
        vol.Optional("extra"): dict,
        vol.Optional("force", default=False): bool,
        vol.Optional("hass_url"): str,
    },
    required=True,
)

LINKS = {}  # 2 3 4

# DDoS protection against requests to HLS proxy
# streams are additionally protected by a random playlist identifier
HLS_COOKIE = "webrtc-hls-session"
HLS_SESSION = str(uuid.uuid4())


async def async_setup(hass: HomeAssistant, config: dict):
    # 1. Serve lovelace card and embed page
    path = Path(__file__).parent / "www"

    content, version = await hass.async_add_executor_job(build_frontend, path)
    # Use HomeAssistantView to enable CORS support for Chromecast.
    hass.http.register_view(FrontendView(content))

    # 2. Add card to resources
    await utils.init_resource(hass, "/webrtc/webrtc-camera.js", version)

    # 3. Serve html page
    await utils.register_static_path(hass, "/webrtc/embed", str(path / "embed.html"))

    # 4. Serve WebSocket API
    hass.http.register_view(WebSocketView)

    # 5. Serve HLS proxy
    hass.http.register_view(HLSView)

    # 6. Register webrtc.create_link and webrtc.dash_cast services:

    async def create_link(call: ServiceCall):
        link_id = call.data["link_id"]
        ttl = call.data["time_to_live"]
        LINKS[link_id] = {
            "url": call.data.get("url"),
            "entity": call.data.get("entity"),
            "limit": call.data["open_limit"],
            "ts": time.time() + ttl if ttl else 0,
        }

    async def dash_cast(call: ServiceCall):
        link_id = uuid.uuid4().hex
        LINKS[link_id] = {
            "url": call.data.get("url"),  # camera URL (rtsp...)
            "entity": call.data.get("entity"),  # camera entity id
            "limit": 1,  # 1 attempt
            "ts": time.time() + 30,  # for 30 seconds
        }

        hass_url = call.data.get("hass_url") or get_url(hass)
        query = call.data.get("extra", {})
        query["url"] = link_id
        cast_url = hass_url + "/webrtc/embed?" + urlencode(query)

        _LOGGER.debug(f"dash_cast: {cast_url}")

        await hass.async_add_executor_job(
            utils.dash_cast,
            hass,
            call.data[ATTR_ENTITY_ID],
            cast_url,
            call.data.get("force", False),
        )

    async_register_admin_service(
        hass, DOMAIN, "create_link", create_link, CREATE_LINK_SCHEMA
    )
    async_register_admin_service(hass, DOMAIN, "dash_cast", dash_cast, DASH_CAST_SCHEMA)

    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry):
    # 1. If user set custom url
    go_url = entry.data.get(CONF_URL)

    # 2. Check if go2rtc running on same server
    if not go_url:
        go_url = await utils.check_go2rtc(hass)

    if go_url:
        # netloc example: admin:admin@192.168.1.123:1984
        hass.data[DOMAIN] = go_url
        return True

    # 3. Serve go2rtc binary manually
    binary = await hass.async_add_executor_job(utils.validate_binary, hass)
    if not binary:
        return False

    hass.data[DOMAIN] = server = Server(binary)
    server.start()

    hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STOP, server.stop)

    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry):
    server = hass.data[DOMAIN]
    if isinstance(server, Server):
        server.stop()
    return True


async def ws_connect(hass: HomeAssistant, params: dict) -> str:
    # 1. Server URL from card param
    server: str = params.get("server")
    # 2. Server URL from integration settings
    if not server:
        server: str | Server = hass.data[DOMAIN]
    # 3. Server is manual binary
    if isinstance(server, Server):
        assert server.available, "WebRTC server not available"
        server = "http://localhost:1984/"

    if entity_id := params.get("entity"):
        src = await async_get_stream_source(hass, entity_id)
        if src is None:
            # build link to MJPEG stream
            if state := hass.states.get(entity_id):
                if token := state.attributes.get("access_token"):
                    src = f"{get_url(hass)}/api/camera_proxy_stream/{entity_id}?token={token}"
        assert src, f"Can't get URL for {entity_id}"
        query = {"src": src, "name": entity_id}
    elif src := params.get("url"):
        if "{{" in src or "{%" in src:
            src = Template(src, hass).async_render()
        query = {"src": src}
    else:
        raise Exception("Missing url or entity")

    return urljoin("ws" + server[4:], "api/ws") + "?" + urlencode(query)


def _get_image_from_entity_id(hass: HomeAssistant, entity_id: str):
    """Get camera component from entity_id."""
    if (component := hass.data.get("image")) is None:
        raise Exception("Image integration not set up")

    if (image := component.get_entity(entity_id)) is None:
        raise Exception("Image not found")

    return image


async def ws_poster(hass: HomeAssistant, params: dict) -> web.Response:
    poster: str = params["poster"]

    if "{{" in poster or "{%" in poster:
        # support Jinja2 tempaltes inside poster
        poster = Template(poster, hass).async_render()

    if poster.startswith("camera."):
        # support entity_id as poster
        image = await async_get_image(hass, poster)
        return web.Response(body=image.content, content_type=image.content_type)

    if poster.startswith("image."):
        # support entity_id as poster
        image_entity = _get_image_from_entity_id(hass, poster)
        image = await image_entity.async_image()
        _LOGGER.debug(
            f"webrtc image_entity: {image_entity} - {len(image) if image else 0}"
        )
        return web.Response(body=image, content_type="image/jpeg")

    # support poster from go2rtc stream name
    entry = hass.data[DOMAIN]
    url = "http://localhost:1984/" if isinstance(entry, Server) else entry
    url = urljoin(url, "api/frame.jpeg") + "?" + urlencode({"src": poster})

    async with async_get_clientsession(hass).get(url) as r:
        body = await r.read()
        return web.Response(body=body, content_type=r.content_type)


def check_request_permissions(request: web.Request) -> None:
    """Use HA authentication and authorize the requested source."""
    user = request.get(KEY_HASS_USER)
    if user is None or not user.is_active:
        raise HTTPForbidden()

    params = request.query

    # Older HA versions canonicalize signed parameters into a dict.
    # Reject duplicates to avoid ambiguous interpretation of signed values.
    if len(params) != len(set(params)):
        raise HTTPForbidden()

    # Administrators can use arbitrary sources, custom servers and templates.
    if user.is_admin:
        return

    # Non-admin users must use the go2rtc server configured by the
    # integration administrator.
    if "server" in params:
        raise HTTPForbidden()

    # Follow the same source selection rules as WebSocketView,
    # ws_poster and ws_connect to authorize the actual requested source.
    if "poster" in params:
        if "url" in params:
            raise HTTPForbidden()

        entity_id = params["poster"]
        domains = ("camera.", "image.")

        # A poster can reference either an HA entity or a go2rtc stream.
        if not entity_id.startswith(domains):
            return check_stream_name(user, entity_id)

    elif "url" in params:
        # Reject ambiguous requests containing both source types.
        if "entity" in params:
            raise HTTPForbidden()

        return check_stream_name(user, params["url"])

    else:
        entity_id = params.get("entity", "")
        domains = ("camera.",)

    # Only camera entities are supported as video sources.
    # Posters can also reference image entities.
    if not entity_id.startswith(domains):
        raise HTTPForbidden()

    # Only literal, canonical entity IDs are allowed.
    # Never render user-provided templates for non-admin users,
    # because templates could access unauthorized entities or sources.
    try:
        if cv.entity_id(entity_id) != entity_id:
            raise HTTPForbidden()
    except vol.Invalid:
        raise HTTPForbidden() from None

    # Delegate entity-level access control to Home Assistant.
    if not user.permissions.check_entity(entity_id, POLICY_READ):
        raise HTTPForbidden()


def check_stream_name(user, name: str) -> None:
    """Authorize access to an existing named go2rtc stream."""

    # go2rtc resolves an existing stream by name before attempting
    # to create a new stream from a source URL.
    #
    # Creating a new source requires a supported scheme followed by
    # a colon (rtsp:, ffmpeg:, exec:, etc.). Rejecting colons prevents
    # non-admin users from supplying arbitrary source URLs.
    #
    # Reject opening braces to prevent server-side Jinja2 rendering.
    if not name or ":" in name or "{" in name:
        raise HTTPForbidden()

    # go2rtc stream names have no reliable mapping to HA entity IDs.
    # Entity-level permissions therefore cannot be enforced here.
    #
    # Allow named streams only to users with unrestricted entity read
    # access. This includes standard HA users and read-only users,
    # but excludes users with granular entity permissions.
    #
    # Such users can access any existing named stream on the configured
    # go2rtc server, including dynamically created streams and streams
    # not exposed as HA entities or displayed on their dashboards.
    if not user.permissions.access_all_entities(POLICY_READ):
        raise HTTPForbidden()


class WebSocketView(HomeAssistantView):
    url = "/api/webrtc/ws"
    name = "api:webrtc:ws"
    requires_auth = False

    async def get(self, request: web.Request):
        params = request.query
        _LOGGER.debug("New client")

        if request.query.get("embed"):
            link_id = request.query.get("url")
            if link_id not in LINKS:
                raise HTTPNotFound()

            link = LINKS[link_id]
            if link["ts"] and time.time() > link["ts"]:
                LINKS.pop(link_id)
                raise HTTPGone()

            if link["limit"]:
                link["limit"] -= 1
                if link["limit"] == 0:
                    LINKS.pop(link_id)

            params = link

        else:
            # Keep requires_auth=False for embed links and to avoid HA IP bans
            # on expired signatures. HA middleware still authenticates requests.
            check_request_permissions(request)

        hass = request.app["hass"]

        if "poster" in params:
            return await ws_poster(hass, params)

        ws_server = web.WebSocketResponse(
            autoclose=False, autoping=False, heartbeat=30, compress=False
        )
        ws_server.set_cookie(HLS_COOKIE, HLS_SESSION)
        await ws_server.prepare(request)

        try:
            url = await ws_connect(hass, params)

            remote = request.headers.get("X-Forwarded-For")
            remote = remote + ", " + request.remote if remote else request.remote

            # https://www.nginx.com/resources/wiki/start/topics/examples/forwarded/
            async with async_get_clientsession(hass).ws_connect(
                url,
                autoclose=False,
                autoping=False,
                headers={
                    "User-Agent": request.headers.get("User-Agent"),
                    "X-Forwarded-For": remote,
                    "X-Forwarded-Host": request.host,
                    "X-Forwarded-Proto": request.scheme,
                },
            ) as ws_client:
                # Proxy requests
                tasks = [
                    asyncio.create_task(utils.websocket_forward(ws_server, ws_client)),
                    asyncio.create_task(utils.websocket_forward(ws_client, ws_server)),
                ]
                try:
                    await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                finally:
                    # Ensure WebSocket proxy task cleanup
                    for task in tasks:
                        if not task.done():
                            task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)

        except Exception as e:
            await ws_server.send_json({"type": "error", "value": str(e)})

        return ws_server


class HLSView(HomeAssistantView):
    url = "/api/webrtc/hls/{filename}"
    name = "api:webrtc:hls"
    requires_auth = False

    async def get(self, request: web.Request, filename: str):
        if request.cookies.get(HLS_COOKIE) != HLS_SESSION:
            raise HTTPForbidden()

        if filename not in ("playlist.m3u8", "init.mp4", "segment.m4s", "segment.ts"):
            raise HTTPNotFound()

        hass: HomeAssistant = request.app["hass"]
        entry = hass.data[DOMAIN]
        url = "http://localhost:1984/" if isinstance(entry, Server) else entry
        url = urljoin(url, "api/hls/" + filename) + "?" + request.query_string

        async with async_get_clientsession(hass).get(url) as r:
            if not r.ok:
                raise HTTPNotFound()

            body = await r.read()
            return web.Response(body=body, content_type=r.content_type)


def build_frontend(path: Path) -> tuple[bytes, str]:
    content = b"\n".join(
        (path / name).read_bytes()
        for name in ("digital-ptz.js", "video-rtc.js", "webrtc-camera.js")
    )
    version = sha256(content).hexdigest()[:8]
    return content, version


class FrontendView(HomeAssistantView):
    url = "/webrtc/webrtc-camera.js"
    name = "webrtc:card"
    requires_auth = False

    def __init__(self, body: bytes):
        self.body = body

    async def get(self, request: web.Request):
        return web.Response(body=self.body, content_type="application/javascript")

    head = get
