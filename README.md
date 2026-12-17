# WebRTC Camera

[![hacs_badge](https://img.shields.io/badge/HACS-Default-orange.svg)](https://github.com/hacs/integration)
![](https://img.shields.io/github/stars/AlexxIT/WebRTC?style=flat-square&logo=github)
![](https://img.shields.io/github/forks/AlexxIT/WebRTC?style=flat-square&logo=github)

[Home Assistant](https://www.home-assistant.io/) custom integration and dashboard card for low-latency camera streaming, powered by [go2rtc](https://github.com/AlexxIT/go2rtc).

- WebRTC, MSE, HLS and MJPEG playback with automatic selection based on codecs, browser capabilities and network conditions
- Home Assistant camera entities, go2rtc streams and direct camera URLs
- Multiple streams, custom controls, digital zoom and physical PTZ
- Two-way audio and audio playback on supported cameras
- Chromecast support and stream sharing

---

<!-- TOC -->
* [Installation](#installation)
* [Configuration](#configuration)
* [go2rtc](#go2rtc)
* [Custom card](#custom-card)
  * [Access permissions](#access-permissions)
  * [Options](#options)
  * [Multiple streams](#multiple-streams)
  * [Controls](#controls)
  * [Styling](#styling)
* [Templates](#templates)
* [Two-way audio](#two-way-audio)
* [Snapshots to Telegram](#snapshots-to-telegram)
* [Cast or share stream](#cast-or-share-stream)
* [Stream to camera](#stream-to-camera)
* [Troubleshooting](#troubleshooting)
  * [FAQ](#faq)
  * [Debug](#debug)
* [Related projects](#related-projects)
<!-- TOC -->

## Installation

**Method 1.** Open [HACS](https://hacs.xyz/), search for **WebRTC Camera** and download the integration.

[![Open in HACS](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=AlexxIT&repository=WebRTC&category=integration)

**Method 2.** Download the [latest release](https://github.com/AlexxIT/WebRTC/releases/latest) and copy the `custom_components/webrtc` folder to `/config/custom_components/`.

Restart Home Assistant after installation.

## Configuration

[![Add integration](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=webrtc)

1. Go to Settings > Devices & services > Add integration > **WebRTC Camera**.
2. Select the [go2rtc server](#go2rtc) to use. Leave the URL empty for automatic setup, or enter the address of an existing server (e.g. `http://192.168.1.123:1984/`).
3. If prompted, configure access to the go2rtc WebUI and RTSP server.
4. Add a [custom card](#custom-card) to your dashboard using the card configuration examples below.

If the integration is not listed, verify the installation, restart Home Assistant and refresh the browser (clear its cache if necessary).

The integration provides a custom dashboard card and two actions: `webrtc.create_link` and `webrtc.dash_cast`. Both actions require administrator access when called with a user context. It does not create camera entities. Optional [media player entities](#stream-to-camera) can be configured in YAML.

<details>
  <summary>Dashboard resources in YAML mode</summary>

  The integration registers the card automatically: as a dashboard resource in storage mode or as an extra JavaScript module in YAML mode. For YAML resources, especially when using Chromecast, add the following resource if needed:

  ```yaml
  url: /webrtc/webrtc-camera.js
  type: module
  ```

  Refresh the browser. Do not add a duplicate resource if the card is already registered.
</details>

## go2rtc

![](https://img.shields.io/github/stars/AlexxIT/go2rtc?style=flat-square&logo=github)
![](https://img.shields.io/docker/pulls/alexxit/go2rtc?style=flat-square&logo=docker&logoColor=white&label=pulls)
![](https://img.shields.io/github/downloads/AlexxIT/go2rtc/total?color=blue&style=flat-square&logo=github)

This integration uses [go2rtc](https://github.com/AlexxIT/go2rtc) as its streaming server. go2rtc supports RTSP, RTMP, HTTP, HomeKit, USB cameras and many other sources, popular codecs (H.264/H.265, AAC, PCMU/PCMA, Opus), and optional transcoding via FFmpeg.

You can use go2rtc in several ways:

1. **Automatic setup** - leave the server URL empty. The integration reuses a local go2rtc instance if available; otherwise, it downloads and runs the go2rtc version selected by the integration for supported architectures.
2. **Home Assistant add-on** - use the [go2rtc](https://github.com/AlexxIT/go2rtc#go2rtc-home-assistant-add-on) or [Frigate](https://docs.frigate.video/) add-on. During setup, the integration checks for local go2rtc and supported Frigate add-on addresses and may prefill the URL.
3. **External server** - run go2rtc as a [standalone binary](https://github.com/AlexxIT/go2rtc#go2rtc-binary) or [Docker container](https://github.com/AlexxIT/go2rtc#go2rtc-docker) and enter its HTTP API base URL during setup. The server must be reachable from Home Assistant.

To configure an instance managed by this integration, edit `go2rtc.yaml` in the Home Assistant configuration directory and restart Home Assistant. For add-ons and external servers, use their own configuration.

**Security.** By default, go2rtc can expose its WebUI/API on port `1984` and RTSP server on port `8554` without authentication. Other devices that can reach these ports may access your camera streams. When setting up the managed instance, you can restrict either port to localhost and configure a username and password. For existing instances, review the [go2rtc configuration](https://github.com/AlexxIT/go2rtc#configuration). Do not expose unauthenticated API or RTSP ports to the Internet. Home Assistant entity permissions do not protect clients that connect directly to go2rtc.

See the [go2rtc documentation](https://github.com/AlexxIT/go2rtc) for supported sources, codecs, transcoding and network configuration.

## Custom card

**Minimal examples** (choose one):

Use a Home Assistant camera entity (recommended for shared dashboards):

```yaml
type: custom:webrtc-camera
entity: camera.generic_stream
```

Use a stream name from your go2rtc configuration:

```yaml
type: custom:webrtc-camera
url: camera1
```

Use a direct camera URL (administrators only):

```yaml
type: custom:webrtc-camera
url: rtsp://user:password@192.168.1.123:554/av_stream/ch0
```

### Access permissions

Authenticated, active Home Assistant users can use the card subject to their permissions:

| Source or option | Non-admin users |
| --- | --- |
| `entity: camera.*` | Requires read permission for the camera entity |
| `poster: camera.*` or `image.*` | Requires read permission for the corresponding entity |
| `poster`: static image or direct HTTP(S) URL | Loaded by the browser; the image must be accessible to it |
| `url`: go2rtc stream name | Requires read access to all entities (default for Home Assistant users) |
| `poster`: go2rtc stream name | Requires read access to all entities |
| `url`: direct source (`rtsp:`, `ffmpeg:`, etc.) | Administrators only by default |
| `server`: custom go2rtc server | Administrators only by default |
| `poster`: direct go2rtc source | Administrators only by default |
| Server-side Jinja2 templates (`url` and `poster`) | Administrators only by default |

For shared dashboards, prefer `entity` or a configured go2rtc stream name. A configured go2rtc stream name also avoids embedding camera credentials in the dashboard configuration.

In **Settings → Devices & services → WebRTC Camera → Configure**, administrators can independently enable two options (both disabled by default):

- **Allow arbitrary stream and poster URLs for non-admin users**: allows arbitrary go2rtc sources and server-side Jinja2 templates in both `url` and `poster`.
- **Allow custom go2rtc servers for non-admin users**: allows the `server` override, including with `entity` sources.

Both options require read access to all entities. They take effect for new requests without restarting Home Assistant and do not change checks for literal entity IDs or authentication. Administrator-only restrictions on `url`, `poster` and `server` elsewhere in this document describe the default configuration.

**Security warning:** only enable these options if you trust these users. Arbitrary URLs may access internal services, evaluate Home Assistant templates and, depending on go2rtc configuration, execute commands on the streaming server. Custom servers may receive camera URLs including credentials and allow requests to internal services. Disabling either option affects new requests only; existing connections are not terminated.

Stream names are not linked to Home Assistant entities: every user with read access to all entities can open any stream configured in go2rtc, including streams not shown on their dashboards. By default, a name containing `:` or `{` is treated as a source or template and requires administrator access.

The `webrtc.create_link` and `webrtc.dash_cast` actions require administrator access when called with a user context. Existing public embed links retain their expiration and open limits (see [Cast or share stream](#cast-or-share-stream)).

### Options

Specify `url`, `entity` or a non-empty `streams` list. When `streams` is specified, it defines the sources instead of the top-level `url` and `entity`. If both `entity` and `url` are provided for a source, `entity` takes precedence.

| Option | Default | Description |
| --- | --- | --- |
| `url` | - | go2rtc stream name, or a source URL or Jinja2 template (administrators only) |
| `entity` | - | Home Assistant camera entity (requires read permission) |
| `streams` | - | Non-empty list of selectable sources; see [Multiple streams](#multiple-streams) |
| `mode` | `webrtc,mse,hls,mjpeg` | Comma-separated playback modes |
| `media` | `video,audio` | Comma-separated media types: `video`, `audio`, `microphone` (WebRTC only) |
| `ice_servers` | Cloudflare and Google STUN | Browser-side ICE servers (WebRTC only); list of `RTCIceServer` objects |
| `server` | - | go2rtc HTTP API base URL; overrides the integration's server for stream WebSocket connections (administrators only) |
| `ui` | `false` | Custom video controls instead of native browser controls |
| `live_indicator` | `false` | Video activity and estimated player buffer delay |
| `title` | - | Card title |
| `poster` | - | Placeholder image |
| `muted` | `false` | Initial mute state; browser autoplay policies may still require muted playback |
| `intersection` | `0.75` | Viewport visibility observer threshold (0–1); `0` disables viewport observation |
| `background` | `false` | Keep streaming when the card is not displayed |
| `digital_ptz` | enabled | Digital zoom and pan; set `false` to disable |
| `ptz` | - | Physical PTZ controls; see [PTZ config examples](https://github.com/AlexxIT/WebRTC/wiki/PTZ-Config-Examples) |
| `shortcuts` | - | Custom shortcut buttons |
| `tap_action` | - | Dashboard tap action (requires `ui: true`) |
| `style` | - | Custom CSS |

Supported playback modes: `webrtc`, `webrtc/tcp`, `mse`, `hls`, `mp4`, `mjpeg`. Use `webrtc/tcp` instead of `webrtc` to filter out UDP ICE candidates. The `mp4` mode displays periodic MP4 snapshots and is not enabled by default. See the [go2rtc documentation](https://github.com/AlexxIT/go2rtc) for codec and browser compatibility.

`url` accepts any supported go2rtc source (e.g. `rtsp`, `rtmp`, `http`, `onvif`, `dvrip`, `homekit`, `roborock`). See [Templates](#templates) for dynamic URLs.

`poster` accepts:

- an HTTP(S) URL accessible to the browser
- a local static image, e.g. `/local/camera.png` for `www/camera.png` in the Home Assistant configuration directory
- a Home Assistant `camera.*` or `image.*` entity (requires read permission)
- a go2rtc stream name (resolved using the integration's go2rtc server)
- a Jinja2 template rendering a camera or image entity ID or go2rtc stream name (administrators only)

The `server` override applies to stream WebSocket connections. Stream-name posters and proxied HLS requests use the integration's configured server.

Use `ice_servers` to configure the browser's STUN/TURN servers independently of go2rtc. The list replaces the default STUN servers; omit the option to use the defaults, or set `ice_servers: []` to use no ICE servers. The option applies to all streams in the card.

```yaml
type: custom:webrtc-camera
entity: camera.front_door
ice_servers:
  - urls: stun:stun.l.google.com:19302
  - urls: turn:turn.example.org:3478?transport=udp
    username: rtc
    credential: password
```

TURN credentials in card configuration are visible to users who can access that configuration.

The live indicator shows `LIVE` when recent video frames have been detected and `NOT LIVE` otherwise. Its time value represents the estimated player buffer delay when available, or the time since the last detected frame. It is not the end-to-end camera latency.

### Multiple streams

Use a non-empty `streams` list to switch between camera sources (e.g. HD and SD). This example uses go2rtc stream names:

```yaml
type: custom:webrtc-camera
ui: true
streams:
  - url: camera_hd
    name: HD
    icon: mdi:video
  - url: camera_sd
    name: SD
    icon: mdi:video-outline
```

| Stream option | Description |
| --- | --- |
| `url` | go2rtc stream name, or a source URL or Jinja2 template (administrators only) |
| `entity` | Home Assistant camera entity ID (alternative to `url`; requires read permission) |
| `name` | Optional display name; defaults to `S0`, `S1`, etc. |
| `icon` | Optional icon displayed with `ui: true` |
| `mode` | Override the card's playback modes |
| `media` | Override the card's requested media types |
| `muted` | Override mute state when this stream is selected; if omitted, switching preserves the current mute state |
| `service` | Optional Home Assistant action called when this stream is selected using the custom stream control |
| `service_data` | Optional data for `service` |

Click the mode label to cycle through streams, or click the stream name or icon when `ui: true`. Use `style: '.stream-name {display: none}'` to show only stream icons (set an `icon` for each stream).

**Per-stream playback and actions**

For non-admin users, use camera entities or go2rtc stream names for all streams. Any configured action is still subject to Home Assistant permissions.

```yaml
type: custom:webrtc-camera
ui: true
streams:
  - entity: camera.driveway
    name: Driveway
    mode: webrtc
    media: video,audio
    muted: true
  - entity: camera.front_door
    name: Door
    mode: mse
    media: video,audio
    muted: false
    service: light.turn_on
    service_data:
      entity_id: light.front_door
```

The action is not called during initialization, reconnection or when clicking the mode label. It is called only when selecting a stream through the custom stream control (`ui: true`).

**Paused by default**

```yaml
type: custom:webrtc-camera
poster: image.front_door_snapshot
streams:
  - url: ''                    # show only the poster
  - entity: camera.front_door  # start the live stream when selected
```

### Controls

**Digital PTZ**

Digital zoom and pan are enabled by default. The following options show the defaults:

```yaml
digital_ptz:
  mouse_drag_pan: true
  mouse_wheel_zoom: true
  mouse_double_click_zoom: true
  touch_drag_pan: true
  touch_pinch_zoom: true
  touch_tap_drag_zoom: true
  persist: true  # save zoom and pan in browser storage across page reloads
```

Set `digital_ptz: false` to disable digital PTZ.

<details>
  <summary>Initial zoom and pan</summary>

Use `scale` (1–10, default 1), `x` and `y` (default 0) to set the initial zoom and pan. Offsets are relative to the displayed video width and height; positive values move the image right and down. Both offsets are limited to ±(scale - 1) / 2.

```yaml
digital_ptz:
  scale: 2
  x: -0.5
  y: 0.25
  persist: false
```

With `persist: true`, previously saved positions take precedence. Set `persist: false` to use the configured position on every load, including different positions for cards using the same camera. Disable individual gestures if you want to keep a fixed view.

</details>

**Physical PTZ**

Pan, tilt, zoom and focus controls: [PTZ config examples](https://github.com/AlexxIT/WebRTC/wiki/PTZ-Config-Examples).

Override individual PTZ icons using `icon_left`, `icon_right`, `icon_up`, `icon_down`, `icon_zoom_in`, `icon_zoom_out`, `icon_focus_in`, `icon_focus_out` or `icon_home` inside `ptz`. For example, `icon_home: mdi:crosshairs-gps`.

Use `service_left`, `service_right`, `service_up`, `service_down`, `service_zoom_in`, `service_zoom_out`, `service_focus_in`, `service_focus_out` or `service_home` to override the shared `service` for individual buttons. The same `start_`, `end_` and `long_` prefixes as for `data_*` are supported (for example, `service_start_left`). With an individual service, the corresponding `data_*` is optional.

```yaml
ptz:
  service_left: shell_command.street_turn_left
  service_right: shell_command.street_turn_right
  service_up: shell_command.street_turn_up
  service_down: shell_command.street_turn_down
```

**PTZ presets**

For some camera integrations, `preset` fills in all the PTZ actions, so the card needs only the preset and the camera. `speed` sets how fast the arrows move the camera (`${speed}` in an action); by default it is the middle of the integration's range. `invert_x` and `invert_y` are for cameras that move the other way. Keys set in `ptz` win over the preset's. With `ui: joystick` (see below), a preset also gives the joystick its 4 speeds and, for `onvif` and `icsee`, the diagonals.

| preset    | integration                                                          | `entity_id`          | `speed`         | also                                                                   |
|-----------|----------------------------------------------------------------------|----------------------|-----------------|------------------------------------------------------------------------|
| `onvif`   | [ONVIF](https://www.home-assistant.io/integrations/onvif/)           | the ONVIF camera     | 0 to 1, `0.5`   | `zoom: true` for zoom buttons, `home_preset` for a home button          |
| `icsee`   | [iCSee PTZ](https://github.com/dbuezas/icsee-ptz)                    | the motion sensor    | 1 to 8, `5`     | home button (tap: go to `home_preset`, hold: save it), `zoom: true`   |
| `carecam` | [CareCam PTZ](https://github.com/dbuezas/carecam-ptz)                | the camera           | 1 to 20, `11`   | the lenses as zoom buttons (`+`: tele, `-`: wide)                     |

```yaml
ptz:
  preset: onvif
  entity_id: camera.garden
  speed: 0.3  # optional
  invert_x: false  # optional
  invert_y: false  # optional
  zoom: true  # optional
  home_preset: 1  # optional
```

**PTZ joystick**

`ui: joystick` replaces the arrow pad with a thumb joystick (`ui: arrows`, the arrow pad, is the default). The angle picks the direction, the distance from the center the speed: each entry of `speeds` is a band. Only the thumb shows until it is touched; then rings mark the edges between the bands, out to twice the size of the pad, and past the last ring it is the fastest speed. The rings are fitted to the card, so the outermost one ends at its nearest edge. It uses the same actions as the arrow pad: `start_<direction>` when a move starts and `end_<direction>` when it stops (a direction with only a plain `<direction>` action gets it every `repeat` ms while held, 500 by default). `${speed}` in an action is the speed of the current band. Diagonals `up_left`, `up_right`, `down_left` and `down_right` are used when any of them has an action; otherwise the joystick has 4 directions. A new speed in the same direction ends the move and starts it again.

```yaml
ptz:
  ui: joystick
  speeds: [1, 3, 5, 8]  # optional, one band without it
  service: my_camera.move
  data_start_up:
    direction: up
    speed: ${speed}
  data_end_up:
    direction: stop
  # ... the same for down, left, right and, optionally, the diagonals
```

**Shortcuts**

```yaml
shortcuts:
  - name: Record
    icon: mdi:record-circle-outline
    service: switch.toggle
    service_data:
      entity_id: switch.camera_record
  - name: Camera settings
    icon: mdi:cog
    more_info: camera.front_door
```

Use `service` and optional `service_data` to call a Home Assistant action, or `more_info` to open an entity's More Info dialog.

Use `action: fire-dom-event` to dispatch a custom Lovelace event, for example to perform a [Browser Mod](https://github.com/thomasloven/hass-browser_mod) action in the current browser.

```yaml
shortcuts:
  - name: Close popup
    icon: mdi:close-circle
    action: fire-dom-event
    browser_mod:
      service: browser_mod.close_popup
```

<details>
  <summary>See also</summary>

- [Browser calls vs. server calls](https://github.com/thomasloven/hass-browser_mod/blob/master/documentation/services.md#calling-services---server-call-vs-browser-call)
- [Browser Mod services](https://github.com/thomasloven/hass-browser_mod/blob/master/documentation/services.md)
- [Browser Mod popup examples](https://github.com/thomasloven/hass-browser_mod/blob/master/documentation/popups.md)
- [Feature request #940](https://github.com/AlexxIT/WebRTC/issues/940)

</details>

**Tap action**

```yaml
type: custom:webrtc-camera
entity: camera.generic_stream
ui: true
tap_action:
  action: more-info
```

Supports Home Assistant [dashboard actions](https://www.home-assistant.io/dashboards/actions/) with `ui: true`.
Use `action: fullscreen` to toggle fullscreen by tapping the video.

When a tap action other than `none` is configured, `mouse_double_click_zoom` and `touch_tap_drag_zoom` are disabled. Other digital PTZ gestures and the card's controls remain available.

### Styling

Common CSS examples:

**Video aspect ratio** [issue](https://github.com/AlexxIT/WebRTC/issues/21)

```yaml
style: 'video {aspect-ratio: 16/9; object-fit: fill;}'
```

**Video rotation**

1. On the client (no server-side transcoding):
   ```yaml
   style: 'video {transform: rotate(90deg); aspect-ratio: 1}'
   ```
2. On the server - [FFmpeg transcoding](https://github.com/AlexxIT/go2rtc#source-ffmpeg) (may increase CPU usage).

<details>
  <summary>More CSS examples</summary>

  **Hide mode label**

  ```yaml
  style: '.mode {display: none}'
  ```

  **Hide fullscreen button**

  ```yaml
  style: '.fullscreen {display: none}'
  ```

  **Hide screenshot button**

  ```yaml
  style: '.screenshot {display: none}'
  ```

  **Hide PiP button**

  ```yaml
  style: '.pictureinpicture {display: none}'
  ```

  **Hide loading spinner** (with `ui: true`)

  ```yaml
  style: '.spinner {display: none !important}'
  ```

  **Shortcuts position**

  ```yaml
  style: ".shortcuts {left: unset; top: 25px; right: 5px; display: flex; flex-direction: column}"
  ```

  **PTZ position**

  ```yaml
  style: ".ptz {right: unset; left: 10px}"
  ```

  **Mode label position**

  ```yaml
  style: '.header {bottom: 6px} .mode {position: absolute; bottom: 0px}'
  ```

  **Header line position**

  ```yaml
  style: '.header {top: unset; bottom: 6px}'
  ```

</details>

## Templates

The card supports two different template languages:

- **Jinja2** (`{{ ... }}`) runs in Home Assistant and is supported in `url` and `poster` for administrators only.
- **JavaScript** (`${ ... }`) runs in the browser and is supported in `shortcuts`, `style` and `ptz`.

For Jinja2, `url` should render a supported go2rtc source or stream name. A `poster` template should render a camera entity ID, image entity ID or go2rtc stream name. Arbitrary templated HTTP(S) image URLs are not supported; direct image URLs are loaded by the browser without server-side template rendering.

```yaml
type: custom:webrtc-camera
url: "{{ states('input_select.camera_stream') }}"
```

For JavaScript templates in `shortcuts`, `style` and `ptz`, use `states` to access Home Assistant entity states:

```yaml
shortcuts:
  - name: Barn Light
    icon: "${ states['light.yeelight_lamp'].state === 'on' ? 'mdi:outdoor-lamp' : 'mdi:lamp' }"
    service: light.toggle
    service_data:
      entity_id: light.yeelight_lamp
```

In `ptz`, use `this.streamName` or `this.streamID` to refer to the current stream:

```yaml
ptz:
  service: notify.persistent_notification
  data_left:
    message: Left for ${ this.streamName } clicked
  data_right:
    message: Right for ${ this.streamID } clicked
```

## Two-way audio

Requirements:

- a [supported two-way audio source](https://github.com/AlexxIT/go2rtc#two-way-audio) in go2rtc
- WebRTC playback mode
- a [secure browser context](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia) (normally HTTPS) and permission to access the microphone

Add `microphone` to `media`. You can use two streams: one without a microphone and one with it. The following example uses a go2rtc stream name:

```yaml
type: custom:webrtc-camera
ui: true
streams:
  - url: go2rtc_stream
    name: Listen
  - url: go2rtc_stream
    name: Talk
    mode: webrtc
    media: video,audio,microphone
```

For the Home Assistant [mobile app](https://www.home-assistant.io/integrations/mobile_app/), ensure that microphone access also works with the built-in [Assist](https://www.home-assistant.io/voice_control/). HTTPS is recommended for mobile app access.

## Snapshots to Telegram

See the [go2rtc Wiki](https://github.com/AlexxIT/go2rtc/wiki/Snapshot-to-Telegram).

## Cast or share stream

The integration supports streaming to [Google Cast](https://www.home-assistant.io/integrations/cast/) devices, including Chromecast, supported Android TV devices and smart displays. Use the `webrtc.dash_cast` action.

Use the `webrtc.create_link` action to create a temporary or permanent stream link without granting access to your Home Assistant account. Both `webrtc.create_link` and `webrtc.dash_cast` require administrator access when called with a user context. Existing public embed links retain their expiration and open limits. Treat shared links as secrets: anyone with a valid link can access the stream. Prefer limited lifetimes and access counts when sharing.

See the [cast or share camera stream guide](https://github.com/AlexxIT/WebRTC/wiki/Cast-or-share-camera-stream).

## Stream to camera

go2rtc supports playing audio files (e.g. [music](https://www.home-assistant.io/integrations/media_source/) or [TTS](https://www.home-assistant.io/integrations/#text-to-speech)) and live streams (e.g. radio) on cameras with [two-way audio](https://github.com/AlexxIT/go2rtc#two-way-audio) support.

1. Check if your camera has a supported two-way audio source.
2. Configure the camera stream in [go2rtc](https://github.com/AlexxIT/go2rtc#configuration).
3. Create virtual [media players](https://www.home-assistant.io/integrations/media_player/) for your cameras in `configuration.yaml`:

```yaml
media_player:
  - platform: webrtc
    name: Dahua Camera
    stream: dahua
    audio: pcmu/48000
  - platform: webrtc
    name: Tapo Camera
    stream: tapo
    volume_entity: number.tapo_camera_speaker_volume
```

The `audio` option defaults to `auto`. Specify an audio codec manually if automatic codec selection does not work with your camera.

The optional `volume_entity` links volume control to an existing `number` or `input_number` entity. Omit it if your camera has no such entity.

## Troubleshooting

### FAQ

| Problem | What to check |
| --- | --- |
| Custom element doesn't exist | Verify installation and integration setup, check dashboard resources, restart Home Assistant and refresh the browser. |
| Works for admin but not another user / HTTP 403 | Check [access permissions](#access-permissions). Use permitted camera/image entities or go2rtc stream names, not direct sources, custom servers or server-side templates. |
| Loading... / no video | Test the source directly in the go2rtc WebUI (if enabled and accessible); check the source URL, credentials and supported codecs. |
| WebRTC doesn't work remotely | Check network connectivity and ICE candidates in go2rtc. Try `mode: mse` for comparison. See [issue #378](https://github.com/AlexxIT/WebRTC/issues/378) and the [go2rtc documentation](https://github.com/AlexxIT/go2rtc). |
| No audio | Check the source audio codec, active playback mode, `media`, mute state and browser autoplay restrictions. |
| Microphone doesn't work | Check [two-way audio requirements](#two-way-audio) and browser or app permissions. |
| High latency | Check the active playback mode and source latency. The live indicator is not an end-to-end latency measurement. |
| High CPU usage | Check if go2rtc is using FFmpeg to transcode streams; avoid unnecessary transcoding. |
| Stream stops when scrolling or switching tabs | Check `intersection` and `background`. Set `intersection: 0` to disable viewport observation or `background: true` to keep streaming in the background. |
| Duplicate card resources | Check dashboard resources and remove duplicate entries for `/webrtc/webrtc-camera.js`. |
| go2rtc server not available | Check the configured URL, server logs and whether the managed binary supports your OS and architecture. |

### Debug

Add to your `configuration.yaml` and restart Home Assistant (merge with an existing `logger` section if present):

```yaml
logger:
  default: warning
  logs:
    custom_components.webrtc: debug
```

Also check the go2rtc logs and your browser's developer console (including WebSocket errors).

Before opening an [issue](https://github.com/AlexxIT/WebRTC/issues), check the FAQ and search existing issues. Include:

- Home Assistant, WebRTC Camera and go2rtc versions, and how go2rtc is installed
- browser or Home Assistant app version and platform, and whether the affected user is an administrator
- card configuration, relevant go2rtc stream configuration, active playback mode and source codecs
- whether the stream works directly in go2rtc, steps to reproduce and relevant logs

Remove camera credentials, access tokens, private URLs and stream-sharing link IDs before posting.

## Related projects

- [go2rtc](https://github.com/AlexxIT/go2rtc) - streaming server and source configuration
- [Advanced Camera Card](https://github.com/dermotduffy/advanced-camera-card) - another Home Assistant dashboard card with go2rtc support
- [WebRTC Camera Wiki](https://github.com/AlexxIT/WebRTC/wiki) - additional configuration examples
