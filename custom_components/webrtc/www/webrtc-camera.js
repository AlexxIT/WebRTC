/** Chrome 63+, Safari 11.1+ */
class WebRTCCamera extends VideoRTC {
    /**
     * Step 1. Called by the Hass, when config changed.
     * @param {Object} config
     */
    setConfig(config) {
        if (!config.url && !config.entity && !config.streams) throw new Error('Missing `url` or `entity` or `streams`');

        // Streams are optional, but an empty list breaks stream selection.
        if (config.streams !== undefined && (!Array.isArray(config.streams) || !config.streams.length)) {
            throw new Error('`streams` must be a non-empty array');
        }

        if (config.ice_servers !== undefined && !Array.isArray(config.ice_servers)) {
            throw new Error('`ice_servers` must be an array');
        }

        const configJSON = JSON.stringify(config);
        if (this.configJSON === configJSON) return;
        this.configJSON = configJSON;

        this.defaultIceServers = this.defaultIceServers || this.pcConfig.iceServers;
        this.pcConfig.iceServers = config.ice_servers || this.defaultIceServers;

        // Reset background on config updates, but keep playback active in PiP.
        this.background = !!config.background || !!(this.video && document.pictureInPictureElement === this.video);

        if (config.intersection === 0) this.visibilityThreshold = 0;
        else this.visibilityThreshold = config.intersection || 0.75;

        /**
         * @type {{
         *     url: string,
         *     entity: string,
         *     mode: string,
         *     media: string,
         *     ice_servers: RTCIceServer[],
         *
         *     streams: Array<{
         *         name: string,
         *         icon: string,
         *         url: string,
         *         entity: string,
         *         mode: string,
         *         media: string,
         *         muted: boolean,
         *         service: string,
         *         service_data: Object,
         *     }>,
         *
         *     title: string,
         *     poster: string,
         *     poster_remote: boolean,
         *     muted: boolean,
         *     intersection: number,
         *     ui: boolean,
         *     live_indicator: boolean,
         *     tap_action: {action: string},
         *     style: string,
         *     background: boolean,
         *
         *     server: string,
         *
         *     mse: boolean,
         *     webrtc: boolean,
         *
         *     digital_ptz:{
         *         mouse_drag_pan: boolean,
         *         mouse_wheel_zoom: boolean,
         *         mouse_double_click_zoom: boolean,
         *         touch_pinch_zoom: boolean,
         *         touch_drag_pan: boolean,
         *         touch_tap_drag_zoom: boolean,
         *         persist: boolean|string,
         *         scale: number,
         *         x: number,
         *         y: number,
         *     },
         *     ptz:{
         *         opacity: number|string,
         *         service: string,
         *         preset: 'icsee'|'carecam'|'onvif',
         *         speed: number,
         *         ui: 'arrows'|'joystick', // default arrows
         *         data_left, data_up, data_right, data_down, data_zoom_in, data_zoom_out, data_focus_in, data_focus_out, data_home
         *     },
         *     shortcuts:Array<{ name:string, icon:string }>,
         * }} config
         */
        this.config = Object.assign({
            mode: config.mse === false ? 'webrtc' : config.webrtc === false ? 'mse' : undefined,
            streams: [{url: config.url, entity: config.entity}],
            poster_remote: config.poster && (config.poster.indexOf('://') > 0 || config.poster.charAt(0) === '/'),
        }, config);

        this.streamID = -1;
        this.nextStream(false);

        this.onhass = [];

        if (this.video) {
            this.stopLiveIndicator();
            this.ondisconnect();
            this.render();
            this.onconnect();
            this.startLiveIndicator();
        }
    }

    set hass(hass) {
        const hadHass = !!this._hass;
        this._hass = hass;
        this.onhass.forEach(fn => fn());

        if (!hadHass && hass && this.video && this.isConnected) {
            this.onconnect();
        }
    }

    get hass() {
        return this._hass;
    }

    /**
     * Called by the Hass to calculate default card height.
     */
    getCardSize() {
        return 5; // x 50px
    }

    /**
     * Called by the Hass to get defaul card config
     * @return {{url: string}}
     */
    static getStubConfig() {
        return {'url': ''};
    }

    setStatus(mode, status) {
        const divMode = this.querySelector('.mode').innerText;
        if (mode === 'error' && divMode !== 'Loading..' && divMode !== 'Loading...') return;

        this.querySelector('.mode').innerText = mode;
        this.querySelector('.status').innerText = status || '';
    }

    /** @param reload {boolean} */
    nextStream(reload) {
        this.streamID = (this.streamID + 1) % this.config.streams.length;

        const stream = this.config.streams[this.streamID];
        this.config.url = stream.url;
        this.config.entity = stream.entity;
        this.mode = stream.mode || this.config.mode || 'webrtc,mse,hls,mjpeg';
        this.media = stream.media || this.config.media || 'video,audio';
        if (this.video && stream.muted !== undefined) this.video.muted = stream.muted;
        this.updateStreamUI();

        if (reload) {
            this.onhass.forEach(fn => fn());
            this.ondisconnect();
            setTimeout(() => this.onconnect(), 100); // wait ws.close event
        }
    }

    /** @return {string} */
    get streamName() {
        return this.config.streams[this.streamID].name || `S${this.streamID}`;
    }

    connectedCallback() {
        super.connectedCallback();
        this.startLiveIndicator();
    }

    disconnectedCallback() {
        this.stopLiveIndicator();
        super.disconnectedCallback();
    }

    ondisconnect() {
        const restart = !!this.liveMonitor;
        this.stopLiveIndicator();
        super.ondisconnect();
        if (restart) this.startLiveIndicator();
    }

    oninit() {
        super.oninit();
        this.render();
    }

    render() {
        if (this.digitalPTZ) this.digitalPTZ.destroy();
        this.digitalPTZ = null;
        if (this.uiListeners) this.uiListeners.forEach(off => off());
        this.uiListeners = [];
        this.liveBadge = null;
        this.video.controls = true;
        this.video.style.pointerEvents = '';
        this.video.removeAttribute('poster');

        this.renderMain();
        this.renderDigitalPTZ();
        this.renderPTZ();
        this.renderCustomUI();
        this.renderShortcuts();
        this.renderStyle();
    }

    listenUI(target, type, listener) {
        target.addEventListener(type, listener);
        this.uiListeners.push(() => target.removeEventListener(type, listener));
    }

    onconnect() {
        if (!this.config || !this.hass) return false;
        if (!this.isConnected || this.ws || this.pc) return false;

        const divMode = this.querySelector('.mode').innerText;
        if (divMode === 'Loading..') return;

        this.setStatus('Loading..');

        const signPath = params => {
            const path = '/api/webrtc/ws?' + new URLSearchParams(params);
            return this.hass.callWS({type: 'auth/sign_path', path}).then(data => {
                // Hass returns the query string decoded, which corrupts `#` and `%xx` in stream URLs.
                // So keep our own encoding and take only the signature (or the embed flag).
                const signature = data.path.match(/[?&]((authSig|embed)=[^&]*)$/)[1];
                return this.hass.hassUrl(path + '&' + signature);
            });
        };

        const connect = async () => {
            const {poster, poster_remote, entity, url, server} = this.config;

            if (poster && !poster_remote) {
                this.video.poster = await signPath({poster});
            }

            const params = {};
            if (entity) {
                params.entity = entity;
            } else if (url) {
                params.url = url;
            } else {
                this.setStatus('IMG');
                return;
            }

            if (server) {
                params.server = server;
            }

            const path = await signPath(params);
            this.wsURL = 'ws' + path.substring(4);

            if (super.onconnect()) {
                this.setStatus('Loading...');
            } else {
                this.setStatus('error', 'unable to connect');
            }
        };

        connect().catch(er => {
            this.setStatus('error', er);
        });
    }

    onopen() {
        const result = super.onopen();

        this.onmessage['stream'] = msg => {
            switch (msg.type) {
                case 'error':
                    this.setStatus('error', msg.value);
                    break;
                case 'mse':
                case 'hls':
                case 'mp4':
                case 'mjpeg':
                    this.setStatus(msg.type.toUpperCase(), this.config.title || '');
                    break;
            }
        };

        return result;
    }

    onpcvideo(ev) {
        super.onpcvideo(ev);

        if (this.pcState !== WebSocket.CLOSED) {
            this.setStatus('RTC', this.config.title || '');
        }
    }

    updateStreamUI() {
        if (!this.shadowRoot) return;

        const volume = this.querySelector('.volume');
        if (volume) {
            volume.icon = this.video.muted ? 'mdi:volume-mute' : 'mdi:volume-high';
        }

        const stream = this.querySelector('.stream');
        if (!stream) return;

        const icon = this.config.streams[this.streamID].icon;
        const el = stream.querySelector('.stream-icon');
        el.setAttribute('icon', icon || '');
        el.hidden = !icon;
        stream.querySelector('.stream-name').textContent = this.streamName;
        stream.style.display = this.config.streams.length > 1 ? (icon ? 'inline-flex' : 'block') : 'none';
    }

    renderMain() {
        const shadow = this.shadowRoot || this.attachShadow({mode: 'open'});
        shadow.innerHTML = `
        <style>
            ha-card {
                width: 100%;
                height: 100%;
                margin: auto;
                overflow: hidden;
                position: relative;
            }
            ha-icon {
                color: white;
                cursor: pointer;
            }
            .player {
                background-color: black;
                height: 100%;
                position: relative; /* important for Safari */
            }
            .player:active {
                cursor: move; /* important for zoom-controller */
            }
            .player .ptz-transform {
                height: 100%;
            }
            .header {
                position: absolute;
                top: 6px;
                left: 10px;
                right: 10px;
                color: white;
                display: flex;
                justify-content: space-between;
                pointer-events: none;
            }
            .mode {
                cursor: pointer;
                opacity: 0.6;
                pointer-events: auto;
            }
        </style>
        <ha-card class="card">
            <div class="player">
                <div class="ptz-transform"></div>
            </div>
            <div class="header">
                <div class="status"></div>
                <div class="mode"></div>
            </div>
        </ha-card>
        `;

        this.querySelector = selectors => this.shadowRoot.querySelector(selectors);
        this.querySelector('.ptz-transform').appendChild(this.video);

        const mode = this.querySelector('.mode');
        mode.addEventListener('click', () => {
            this.haptic();
            this.nextStream(true);
        });

        const stream = this.config.streams[this.streamID];
        this.video.muted = stream.muted !== undefined ? stream.muted : !!this.config.muted;
        if (this.config.poster_remote) this.video.poster = this.config.poster;

        // without a poster, Android WebView draws its grey play-button placeholder whenever the video has
        // no frame (before the first one and while switching MSE -> WebRTC). A transparent image hides it;
        // 300x150 is the default size of an empty video, so the layout while loading stays the same
        if (!this.config.poster) this.video.poster = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAASwAAACWAQMAAABelSeRAAAABlBMVEUAAAD///+l2Z/dAAAAAXRSTlMAQObYZgAAAB1JREFUeNrtwQENAAAAwqD3T20ON6AAAAAAAODJABbaAAFmMAvYAAAAAElFTkSuQmCC';

        // Fix bug with poster on some browsers
        // https://github.com/AlexxIT/WebRTC/issues/985
        this.listenUI(this.video, 'loadeddata', () => {
            this.video.removeAttribute('poster');
        });
    }

    get hasTapAction() {
        const action = this.config.tap_action && this.config.tap_action.action;
        return !!(this.config.ui && action && action !== 'none');
    }

    renderDigitalPTZ() {
        if (this.config.digital_ptz === false) return;
        const options = Object.assign({}, this.config.digital_ptz, {
            persist_key: this.config.url || this.config.entity,
        });
        // Tap actions take priority over double-tap zoom gestures.
        if (this.hasTapAction) {
            options.mouse_double_click_zoom = false;
            options.touch_tap_drag_zoom = false;
        }
        this.digitalPTZ = new DigitalPTZ(
            this.querySelector('.player'),
            this.querySelector('.player .ptz-transform'),
            this.video,
            options
        );
    }

    renderPTZ() {
        if (!this.config.ptz) return;
        const ptzConfig = WebRTCCamera.ptzConfig(this.config.ptz);
        const joystick = ptzConfig.ui === 'joystick';

        const hasAction = path => ptzConfig['service_' + path] ||
            (ptzConfig.service && ptzConfig['data_' + path]);
        let hasMove = false;
        let hasZoom = false;
        let hasFocus = false;
        let hasHome = false;
        for (const prefix of ['', 'start_', 'end_', 'long_']) {
            hasMove = hasMove || WebRTCCamera.PTZ_DIRECTIONS.some(dir => hasAction(prefix + dir));
            hasZoom = hasZoom || hasAction(prefix + 'zoom_in') || hasAction(prefix + 'zoom_out');
            hasFocus = hasFocus || hasAction(prefix + 'focus_in') || hasAction(prefix + 'focus_out');
            hasHome = hasHome || hasAction(prefix + 'home');
        }
        if (!hasMove && !hasZoom && !hasFocus && !hasHome) return;

        // Joystick speed bands: the distance from the center picks one of `speeds`, in equal bands; each band's
        // outer edge is a ring on the joystick. Without `speeds` there is one band, at `speed` (1 without it).
        const MIN_PX = 4; // how far the thumb must move to give a stable angle
        const speedList = Array.isArray(ptzConfig.speeds) && ptzConfig.speeds.length ?
            ptzConfig.speeds : [ptzConfig.speed !== undefined ? ptzConfig.speed : 1];
        const speeds = speedList.map((speed, i) => ({speed, to: (i + 1) / speedList.length}));

        const opacity = parseFloat(ptzConfig.opacity);
        const card = this.querySelector('.card');
        card.insertAdjacentHTML('beforebegin', `
            <style>
                .ptz {
                    position: absolute;
                    top: 50%;
                    /* the joystick's speed rings need room past the pad */
                    right: ${joystick ? 40 : 10}px;
                    transform: translateY(-50%);
                    display: flex;
                    flex-direction: column;
                    gap: 10px;
                    transition: opacity .3s ease-in-out;
                    opacity: ${Number.isFinite(opacity) ? opacity : 0.4};
                }
                .ptz:hover {
                    opacity: 1 !important;
                }
                .ptz-move {
                    position: relative;
                    background-color: rgba(0, 0, 0, 0.3);
                    border-radius: 50%;
                    width: 80px;
                    height: 80px;
                    display: ${hasMove ? (joystick ? 'grid' : 'block') : 'none'};
                }
                .ptz.active {
                    opacity: 1 !important;
                }
                /* only the thumb until touched; then the speed rings, out to twice the pad's size */
                .ptz-move.joystick {
                    place-items: center;
                    background-color: transparent !important;
                    touch-action: none;
                }
                .joystick::before {
                    content: '';
                    position: absolute;
                    left: 50%;
                    top: 50%;
                    width: var(--disc, 200%);
                    aspect-ratio: 1;
                    transform: translate(-50%, -50%);
                    border-radius: 50%;
                    background: rgba(0, 0, 0, 0.3);
                    opacity: 0;
                    transition: opacity .15s;
                    pointer-events: none;
                }
                .joystick.on::before {
                    opacity: 1;
                }
                .joystick b {
                    position: absolute;
                    left: 50%;
                    top: 50%;
                    aspect-ratio: 1;
                    transform: translate(-50%, -50%);
                    box-sizing: border-box;
                    border-radius: 50%;
                    border: 1px solid rgba(255, 255, 255, 0.4);
                    pointer-events: none;
                    opacity: 0;
                    transition: opacity .15s;
                }
                .joystick.on b {
                    opacity: 1;
                }
                .joystick.on b.on {
                    border: 2px solid rgba(255, 255, 255, 0.87);
                }
                .joystick i {
                    width: 44%;
                    height: 44%;
                    border-radius: 50%;
                    background: #ddd;
                    opacity: 0.85;
                    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.5);
                    transition: transform .2s;
                    pointer-events: none;
                }
                .joystick.on i {
                    transition: none;
                    background: #fff;
                    opacity: 1;
                }
                .ptz-zoom, .ptz-focus {
                    position: relative;
                    width: 80px;
                    height: 40px;
                    background-color: rgba(0, 0, 0, 0.3);
                    border-radius: 4px;
                }
                .ptz-zoom {
                    display: ${hasZoom ? 'block' : 'none'};
                }
                .ptz-focus {
                    display: ${hasFocus ? 'block' : 'none'};
                }
                .ptz-home {
                    position: relative;
                    width: 40px;
                    height: 40px;
                    background-color: rgba(0, 0, 0, 0.3);
                    border-radius: 4px;
                    align-self: center;
                    display: ${hasHome ? 'block' : 'none'};
                }
                .up {
                    position: absolute;
                    top: 5px;
                    left: 50%;
                    transform: translateX(-50%);
                }
                .down {
                    position: absolute;
                    bottom: 5px;
                    left: 50%;
                    transform: translateX(-50%);
                }
                .left {
                    position: absolute;
                    left: 5px;
                    top: 50%;
                    transform: translateY(-50%);
                }
                .right {
                    position: absolute;
                    right: 5px;
                    top: 50%;
                    transform: translateY(-50%);
                }
                .zoom_out, .focus_out {
                    position: absolute;
                    left: 5px;
                    top: 50%;
                    transform: translateY(-50%);
                }
                .zoom_in, .focus_in {
                    position: absolute;
                    right: 5px;
                    top: 50%;
                    transform: translateY(-50%);
                }
                .home {
                    position: absolute;
                    top: 50%;
                    left: 50%;
                    transform: translate(-50%, -50%);
                }
            </style>
        `);
        card.insertAdjacentHTML('beforeend', `
            <div class="ptz">
                <div class="ptz-move${joystick ? ' joystick' : ''}">${joystick ? `
                    ${speeds.slice(0, -1).map(() => '<b></b>').join('')}
                    <i></i>` : `
                    <ha-icon class="right" icon="mdi:arrow-right"></ha-icon>
                    <ha-icon class="left" icon="mdi:arrow-left"></ha-icon>
                    <ha-icon class="up" icon="mdi:arrow-up"></ha-icon>
                    <ha-icon class="down" icon="mdi:arrow-down"></ha-icon>`}
                </div>
                <div class="ptz-zoom">
                    <ha-icon class="zoom_in" icon="mdi:plus"></ha-icon>
                    <ha-icon class="zoom_out" icon="mdi:minus"></ha-icon>
                </div>
                <div class="ptz-focus">
                    <ha-icon class="focus_in" icon="mdi:arrow-collapse-horizontal" title="Focus in"></ha-icon>
                    <ha-icon class="focus_out" icon="mdi:arrow-expand-horizontal" title="Focus out"></ha-icon>
                </div>
                <div class="ptz-home">
                    <ha-icon class="home" icon="mdi:home"></ha-icon>
                </div>
            </div>
        `);

        // `${speed}` alone as a value becomes a number, not a string
        const template = JSON.stringify(ptzConfig).replace(/"\$\{speed\}"/g, '${speed}');
        // the arrows move at `speed`, the joystick at the speed of its band
        // eslint-disable-next-line no-unused-vars
        const handle = (path, speed = ptzConfig.speed !== undefined ? ptzConfig.speed : speeds[0].speed) => {
            if (!hasAction(path)) return;
            const states = this.hass ? this.hass.states : undefined;
            const config = template.indexOf('${') < 0 ? ptzConfig : JSON.parse(eval('`' + template + '`'));
            const [domain, service] = (config['service_' + path] || config.service).split('.', 2);
            const data = config['data_' + path] || {};
            this.hass.callService(domain, service, data).catch(console.warn);
        };
        const ptz = this.querySelector('.ptz');
        for (const icon of ptz.querySelectorAll('ha-icon')) {
            const value = ptzConfig['icon_' + icon.className];
            if (value) icon.setAttribute('icon', value);
        }
        for (const [start, end] of [['touchstart', 'touchend'], ['mousedown', 'mouseup']]) {
            ptz.addEventListener(start, startEvt => {
                if (!startEvt.target.icon || (start === 'mousedown' && startEvt.button !== 0)) return;
                const {className} = startEvt.target;
                startEvt.preventDefault();
                this.haptic();
                handle('start_' + className);
                window.addEventListener(end, endEvt => {
                    endEvt.preventDefault();
                    handle('end_' + className);
                    if (endEvt.timeStamp - startEvt.timeStamp > 400) {
                        handle('long_' + className);
                    } else {
                        handle(className);
                    }
                }, {once: true});
            });
        }

        if (joystick) this.renderJoystick(handle, hasAction, speeds, MIN_PX);
    }

    static get PTZ_DIRECTIONS() {
        return ['right', 'up_right', 'up', 'up_left', 'left', 'down_left', 'down', 'down_right']; // counterclockwise
    }

    /**
     * `ptz: {ui: joystick}`: a thumb joystick instead of the arrow pad. The angle picks a direction (8 when any
     * diagonal has an action, else 4), the distance from the center a speed from `speeds`. It uses the same
     * actions as the pad: `start_<dir>` when a move starts, `end_<dir>` when it stops; a direction with only a
     * plain `<dir>` action gets it again every `repeat` ms (500) while held. `${speed}` in an action is the speed.
     */
    renderJoystick(handle, hasAction, speeds, MIN_PX) {
        const EVERY = 100; // ms between actions while moving
        const RESTART = 300; // ms between restarts for a new speed: a move can't change speed while it runs
        const HYST = 0.15; // of the narrower of two bands: how far past an edge the thumb must go to change band
        const repeat = parseInt(this.config.ptz.repeat) || 500;
        const all = WebRTCCamera.PTZ_DIRECTIONS;
        const has = dir => ['', 'start_', 'end_'].some(prefix => hasAction(prefix + dir));
        const eight = all.some(dir => dir.includes('_') && has(dir));

        const to = i => speeds[i] ? speeds[i].to : 1;
        const from = i => i > 0 ? to(i - 1) : 0;
        const width = i => i < 0 || i >= speeds.length ? 1 : to(i) - from(i);
        const margin = (a, b) => HYST * Math.min(width(a), width(b));
        const band = (f, cur) => {
            if (cur >= 0 && f > from(cur) - margin(cur - 1, cur) && f < to(cur) + margin(cur, cur + 1)) return cur;
            const i = speeds.findIndex(s => f < s.to);
            return i < 0 ? speeds.length - 1 : i;
        };

        // The one wanted state, null (stopped) or {dir, speed}; reconcile() drives the camera toward it
        let want = null, sent = null, last = 0, restarted = 0, timer, repeater;
        const start = move => {
            if (hasAction('start_' + move.dir)) {
                handle('start_' + move.dir, move.speed);
            } else if (hasAction(move.dir)) {
                handle(move.dir, move.speed);
                repeater = setInterval(() => handle(move.dir, move.speed), repeat);
            }
        };
        const end = move => {
            clearInterval(repeater);
            handle('end_' + move.dir, move.speed);
        };
        const reconcile = () => {
            clearTimeout(timer);
            const now = performance.now();
            if (!want) {
                if (sent) {
                    end(sent);
                    sent = null;
                    last = now;
                }
                return;
            }
            if (sent && sent.dir === want.dir && sent.speed === want.speed) return;
            const respeed = sent && sent.dir === want.dir;
            const wait = Math.max(last + EVERY, respeed ? restarted + RESTART : 0) - now;
            if (wait > 0) {
                timer = setTimeout(reconcile, wait);
                return;
            }
            if (sent) end(sent);
            if (respeed || !sent) restarted = now;
            sent = want;
            last = now;
            start(sent);
        };

        const ptz = this.querySelector('.ptz');
        const pad = this.querySelector('.joystick');
        const rings = pad.querySelectorAll('b');
        const thumb = pad.querySelector('i');
        let level = -1, pointer = null, range = 0, reach = 0;
        // Fit the rings in the card, measured when a touch starts: the outermost ring ends at the nearest edge of
        // the card (at most twice the pad's radius away), so it is never cut off. Past it is the fastest speed.
        const layout = () => {
            const r = pad.getBoundingClientRect(), c = this.querySelector('.card').getBoundingClientRect();
            const R = r.width / 2, x = r.left + R, y = r.top + R;
            const room = Math.max(R, Math.min(2 * R, c.right - x, x - c.left, c.bottom - y, y - c.top));
            const last = rings.length ? speeds[rings.length - 1].to : 1;
            range = MIN_PX + (room - MIN_PX) / last;
            rings.forEach((ring, i) => {
                ring.style.width = 2 * (MIN_PX + speeds[i].to * (range - MIN_PX)) + 'px';
            });
            pad.style.setProperty('--disc', 2 * room + 'px');
            reach = Math.max(0, room - thumb.offsetWidth / 2); // the whole thumb stays inside the outermost ring
        };
        const show = (x, y) => {
            thumb.style.transform = `translate(${x}px, ${y}px)`;
            // the ring at the band's outer edge; the fastest band has none, so its inner one
            rings.forEach((ring, i) => ring.classList.toggle('on', i === Math.min(level, rings.length - 1)));
        };
        const move = ev => {
            const r = pad.getBoundingClientRect(), R = r.width / 2;
            const x = ev.clientX - r.left - R, y = ev.clientY - r.top - R;
            const d = Math.hypot(x, y), k = d > reach ? reach / d : 1;
            if (d >= MIN_PX) { // closer to the center there is no stable angle: keep what is moving
                const lv = band(Math.min((d - MIN_PX) / (range - MIN_PX), 1), level);
                if (lv !== level && level >= 0) this.haptic();
                level = lv;
                const sectors = eight ? 8 : 4;
                const i = (Math.round(Math.atan2(-y, x) / (2 * Math.PI / sectors)) + sectors) % sectors;
                want = {dir: all[i * 8 / sectors], speed: speeds[lv].speed};
                reconcile();
            }
            show(x * k, y * k);
        };
        const stop = () => {
            pointer = null;
            level = -1;
            pad.classList.remove('on');
            ptz.classList.remove('active');
            show(0, 0);
            want = null;
            reconcile();
        };

        pad.addEventListener('pointerdown', ev => {
            if (pointer !== null || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
            ev.preventDefault();
            pointer = ev.pointerId;
            pad.setPointerCapture(ev.pointerId);
            layout();
            pad.classList.add('on');
            ptz.classList.add('active');
            this.haptic();
            move(ev);
        });
        pad.addEventListener('pointermove', ev => {
            if (ev.pointerId === pointer) move(ev);
        });
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
            pad.addEventListener(type, ev => {
                if (ev.pointerId === pointer) stop();
            });
        }
        // a release would never come when the page loses focus or is hidden
        this.listenUI(window, 'blur', stop);
        this.listenUI(document, 'visibilitychange', () => document.hidden && stop());
        this.uiListeners.push(stop); // the card is rendered again: stop the camera
    }

    /**
     * The `ptz` config with its `preset` filled in: ready-made actions for a camera integration, so the card
     * config needs only the preset and the entity. Keys set in the card config win over the preset's.
     * `speed` is the speed of a move, `${speed}` in an action; each preset defaults to the middle of its range.
     * With `ui: joystick`, a preset also gives the joystick its `speeds` and, where the camera has them, diagonals.
     */
    static ptzConfig(ptz) {
        const preset = {
            icsee: WebRTCCamera.ptzIcsee, carecam: WebRTCCamera.ptzCarecam, onvif: WebRTCCamera.ptzOnvif,
        }[ptz.preset];
        if (!preset) return ptz;
        const target = ptz.entity_id ? {entity_id: ptz.entity_id} : {};
        // the camera's own direction for each screen direction, after `invert_x` and `invert_y`
        const name = {
            left: ptz.invert_x ? 'right' : 'left', right: ptz.invert_x ? 'left' : 'right',
            up: ptz.invert_y ? 'down' : 'up', down: ptz.invert_y ? 'up' : 'down',
        };
        return Object.assign(preset(ptz, target, name), ptz);
    }

    // https://github.com/dbuezas/icsee-ptz: a Direction* command moves at `step` (1 slowest, 8 fastest) until Stop.
    static ptzIcsee(ptz, target, lower) {
        const name = {};
        for (const dir in lower) name[dir] = lower[dir].charAt(0).toUpperCase() + lower[dir].slice(1);
        const config = {
            service: 'icsee_ptz.move',
            speed: 5,
            speeds: [1, 3, 5, 8],
            data_home: Object.assign({cmd: 'GotoPreset', preset: ptz.home_preset || 0}, target),
            data_long_home: Object.assign({cmd: 'SetPreset', preset: ptz.home_preset || 0}, target),
        };
        for (const dir of WebRTCCamera.PTZ_DIRECTIONS) {
            const [a, b] = dir.split('_'); // up_left: the camera's name is LeftUp
            const cmd = 'Direction' + (b ? name[b] + name[a] : name[a]);
            config['data_start_' + dir] = Object.assign({cmd, step: '${speed}'}, target);
            config['data_end_' + dir] = Object.assign({cmd: 'Stop'}, target);
        }
        if (ptz.zoom) {
            for (const [dir, cmd] of [['zoom_in', 'ZoomTile'], ['zoom_out', 'ZoomWide']]) {
                config['data_start_' + dir] = Object.assign({cmd, step: 5}, target);
                config['data_end_' + dir] = Object.assign({cmd: 'Stop'}, target);
            }
        }
        return config;
    }

    // https://github.com/dbuezas/carecam-ptz: `carecam.ptz` with a direction keeps moving (in short steps that end
    // by themselves) until `stop`; `step` (1 to 20) is the size of those steps, so bigger is faster.
    // The lenses are the zoom buttons.
    static ptzCarecam(ptz, target, name) {
        const config = {
            service: 'carecam.ptz',
            speed: 11,
            speeds: [2, 5, 10, 20],
            data_zoom_in: Object.assign({action: 'tele'}, target),
            data_zoom_out: Object.assign({action: 'wide'}, target),
        };
        for (const dir of ['left', 'right', 'up', 'down']) {
            config['data_start_' + dir] = Object.assign({action: name[dir], step: '${speed}'}, target);
            config['data_end_' + dir] = Object.assign({action: 'stop'}, target);
        }
        return config;
    }

    // Home Assistant's ONVIF integration: `onvif.ptz` with ContinuousMove moves at `distance` (0 to 1) as the
    // velocity; `continuous_duration: 0` keeps it moving until the Stop sent on release.
    static ptzOnvif(ptz, target, name) {
        const move = fields => Object.assign({
            move_mode: 'ContinuousMove', distance: '${speed}', continuous_duration: 0,
        }, fields, target);
        const stop = Object.assign({move_mode: 'Stop'}, target);
        const config = {service: 'onvif.ptz', speed: 0.5, speeds: [0.1, 0.3, 0.6, 1]};
        for (const dir of WebRTCCamera.PTZ_DIRECTIONS) {
            const fields = {};
            for (const part of dir.split('_')) {
                fields[part === 'left' || part === 'right' ? 'pan' : 'tilt'] = name[part].toUpperCase();
            }
            config['data_start_' + dir] = move(fields);
            config['data_end_' + dir] = stop;
        }
        if (ptz.zoom) {
            config.data_start_zoom_in = move({zoom: 'ZOOM_IN'});
            config.data_start_zoom_out = move({zoom: 'ZOOM_OUT'});
            config.data_end_zoom_in = config.data_end_zoom_out = stop;
        }
        if (ptz.home_preset !== undefined) {
            config.data_home = Object.assign({move_mode: 'GotoPreset', preset: String(ptz.home_preset)}, target);
        }
        return config;
    }

    saveScreenshot() {
        const a = document.createElement('a');

        if (this.video.videoWidth && this.video.videoHeight) {
            const canvas = document.createElement('canvas');
            canvas.width = this.video.videoWidth;
            canvas.height = this.video.videoHeight;
            canvas.getContext('2d').drawImage(this.video, 0, 0, canvas.width, canvas.height);
            a.href = canvas.toDataURL('image/jpeg');
        } else if (this.video.poster && this.video.poster.startsWith('data:image/jpeg')) {
            a.href = this.video.poster;
        } else {
            return;
        }

        const ts = new Date().toISOString().substring(0, 19).replace(/[-:]/g, '');
        a.download = `snapshot_${ts}.jpeg`;
        a.click();
    }

    renderCustomUI() {
        if (!this.config.ui) return;

        this.video.controls = false;
        this.video.style.pointerEvents = 'none';

        if (this.hasTapAction) {
            const player = this.querySelector('.player');
            let down;
            const moved = ev => Math.hypot(ev.clientX - down.clientX, ev.clientY - down.clientY) > 10;
            const cancel = () => {
                down = null;
            };

            player.addEventListener('pointerdown', ev => {
                down = ev.isPrimary && ev.button === 0 ? ev : null;
            });
            player.addEventListener('pointermove', ev => {
                if (down && ev.pointerId === down.pointerId && moved(ev)) cancel();
            });
            player.addEventListener('pointercancel', cancel);
            player.addEventListener('pointerleave', cancel);
            player.addEventListener('pointerup', ev => {
                const tap = down && ev.pointerId === down.pointerId && ev.button === 0 &&
                    !moved(ev) && ev.timeStamp - down.timeStamp < 400;
                cancel();
                if (!tap || !this.hasTapAction) return;

                if (this.config.tap_action.action === 'fullscreen') {
                    if (fullscreen.style.display !== 'none') fullscreen.click();
                    return;
                }

                this.dispatchEvent(new CustomEvent('hass-action', {
                    bubbles: true,
                    composed: true,
                    detail: {config: this.config, action: 'tap'},
                }));
            });
        }

        const card = this.querySelector('.card');
        card.insertAdjacentHTML('beforebegin', `
            <style>
                .spinner {
                    position: absolute;
                    top: 50%;
                    left: 50%;
                    transform: translate(-50%, -50%);
                }
                .controls {
                    position: absolute;
                    left: 5px;
                    right: 5px;
                    bottom: 2px;
                    display: flex;
                    align-items: center;
                }
                .controls > ha-icon, .controls > .stream {
                    padding: 6px 6px;
                    border-radius: 18px;
                    -webkit-tap-highlight-color: transparent;
                }
                .controls > ha-icon:active, .controls > .stream:active {
                    background-color: rgba(255, 255, 255, 0.25);
                }
                .controls > ha-icon {
                    flex: none;
                    line-height: 0;
                }
                .space {
                    flex: 1;
                }
                .volume {
                    display: none;
                }
                .stream {
                    min-width: 0;
                    font-weight: 400;
                    font-size: 20px;
                    color: white;
                    display: none;
                    cursor: pointer;
                    align-items: center;
                    line-height: 24px;
                }
                .stream-name {
                    min-width: 0;
                    display: block;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                .stream-icon {
                    flex: none;
                    margin-right: 2px;
                }
                .stream-icon[hidden] {
                    display: none;
                }
            </style>
        `);
        card.insertAdjacentHTML('beforeend', `
            <div class="ui">
                <ha-circular-progress class="spinner"></ha-circular-progress>
                <div class="controls">
                    <ha-icon class="fullscreen" icon="mdi:fullscreen"></ha-icon>
                    <ha-icon class="screenshot" icon="mdi:floppy"></ha-icon>
                    <ha-icon class="pictureinpicture" icon="mdi:picture-in-picture-bottom-right"></ha-icon>
                    <span class="stream">
                        <ha-icon class="stream-icon" hidden></ha-icon>
                        <span class="stream-name"></span>
                    </span>
                    <span class="space"></span>
                    <ha-icon class="play" icon="mdi:play"></ha-icon>
                    <ha-icon class="volume" icon="mdi:volume-high"></ha-icon>
                </div>
            </div>
        `);

        const video = this.video;

        const fullscreen = this.querySelector('.fullscreen');
        let requestFullscreen = () => this.requestFullscreen();
        if (this.requestFullscreen) {
            this.listenUI(this, 'fullscreenchange', () => {
                fullscreen.icon = this.getRootNode().fullscreenElement === this ? 'mdi:fullscreen-exit' : 'mdi:fullscreen';
            });
        } else if (video.webkitEnterFullscreen) {
            requestFullscreen = () => new Promise((resolve, reject) => {
                try {
                    video.webkitEnterFullscreen();
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });
            this.listenUI(video, 'webkitendfullscreen', () => {
                setTimeout(() => this.play(), 1000); // fix bug in iOS
            });
        } else {
            fullscreen.style.display = 'none';
        }

        const pip = this.querySelector('.pictureinpicture');
        // Android WebView (the HA app) has the method but refuses it; pictureInPictureEnabled tells the truth
        if (video.requestPictureInPicture && document.pictureInPictureEnabled) {
            this.listenUI(video, 'enterpictureinpicture', () => {
                pip.icon = 'mdi:rectangle';
                this.background = true;
            });
            this.listenUI(video, 'leavepictureinpicture', () => {
                pip.icon = 'mdi:picture-in-picture-bottom-right';
                this.background = this.config.background;
                this.play();
            });
        } else {
            pip.style.display = 'none';
        }

        const stream = this.querySelector('.stream');
        const controls = this.querySelector('.controls');
        controls.addEventListener('click', ev => {
            const isStream = stream.contains(ev.target);
            const icon = ev.target.icon;
            if (isStream || icon) this.haptic();
            if (isStream) {
                this.nextStream(true);
                const value = this.config.streams[this.streamID];
                if (value.service && this.hass) {
                    const [domain, name] = value.service.split('.');
                    this.hass.callService(domain, name, value.service_data || {}).catch(console.warn);
                }
                return;
            }
            if (icon === 'mdi:play' || icon === 'mdi:pause') {
                if (video.paused) this.play();
                else video.pause();
            } else if (icon === 'mdi:volume-mute' || icon === 'mdi:volume-high') {
                video.muted = !video.muted;
            } else if (icon === 'mdi:fullscreen' || icon === 'mdi:fullscreen-exit') {
                if (this.getRootNode().fullscreenElement === this) {
                    document.exitFullscreen().catch(console.warn);
                } else {
                    requestFullscreen().catch(console.warn);
                }
            } else if (icon === 'mdi:floppy') {
                this.saveScreenshot();
            } else if (icon === 'mdi:picture-in-picture-bottom-right') {
                video.requestPictureInPicture().catch(console.warn);
            } else if (icon === 'mdi:rectangle') {
                document.exitPictureInPicture().catch(console.warn);
            }
        });

        const spinner = this.querySelector('.spinner');
        this.listenUI(video, 'waiting', () => {
            spinner.style.display = 'block';
        });
        this.listenUI(video, 'playing', () => {
            spinner.style.display = 'none';
        });

        const play = this.querySelector('.play');
        const updatePlay = () => {
            play.icon = video.paused ? 'mdi:play' : 'mdi:pause';
        };
        this.listenUI(video, 'play', updatePlay);
        this.listenUI(video, 'pause', updatePlay);
        updatePlay();

        const volume = this.querySelector('.volume');
        this.listenUI(video, 'loadeddata', () => {
            volume.style.display = this.hasAudio ? 'block' : 'none';
        });
        this.listenUI(video, 'volumechange', () => {
            volume.icon = video.muted ? 'mdi:volume-mute' : 'mdi:volume-high';
        });

        this.updateStreamUI();
    }

    haptic() {
        this.dispatchEvent(new CustomEvent('haptic', {
            detail: 'selection',
            bubbles: true,
            composed: true,
        }));
    }

    renderShortcuts() {
        if (!this.config.shortcuts) return;

        const card = this.querySelector('.card');
        card.insertAdjacentHTML('beforebegin', `
            <style>
                .shortcuts {
                    position: absolute;
                    top: 5px;
                    left: 5px;
                }
            </style>
        `);
        card.insertAdjacentHTML('beforeend', '<div class="shortcuts"></div>');

        const shortcuts = this.querySelector('.shortcuts');
        shortcuts.addEventListener('click', ev => {
            const value = this.config.shortcuts[ev.target.dataset.index];
            if (!value) return;
            if (value.more_info !== undefined || value.service !== undefined || value.action === 'fire-dom-event') this.haptic();
            if (value.more_info !== undefined) {
                const event = new Event('hass-more-info', {
                    bubbles: true,
                    cancelable: true,
                    composed: true,
                });
                event.detail = {entityId: value.more_info};
                ev.target.dispatchEvent(event);
            }
            if (value.action === 'fire-dom-event') {
                ev.target.dispatchEvent(new CustomEvent('ll-custom', {
                    bubbles: true,
                    composed: true,
                    detail: value,
                }));
            } else if (value.service !== undefined) {
                const [domain, name] = value.service.split('.');
                this.hass.callService(domain, name, value.service_data || {}).catch(console.warn);
            }
        });

        this.renderTemplate('shortcuts', () => {
            const innerHTML = this.config.shortcuts.map((value, index) => `
                <ha-icon data-index="${index}" icon="${value.icon}" title="${value.name}"></ha-icon>
            `).join('');

            if (shortcuts.innerHTML !== innerHTML) {
                shortcuts.innerHTML = innerHTML;
            }
        });
    }

    startLiveIndicator() {
        if (!this.config.live_indicator) return this.stopLiveIndicator();
        if (!this.isConnected || this.liveMonitor) return;

        if (!this.liveBadge) {
            this.shadowRoot.querySelector('style').insertAdjacentHTML('afterend', `
                <style>
                    .live-indicator {
                        position: absolute;
                        bottom: 5px;
                        left: 50%;
                        transform: translateX(-50%);
                        padding: 3px 8px;
                        border-radius: 4px;
                        background: rgba(0, 0, 0, 0.75);
                        font-weight: bold;
                        white-space: nowrap;
                        pointer-events: none;
                        z-index: 1;
                    }
                </style>
            `);
            this.querySelector('.card').insertAdjacentHTML('beforeend', '<div class="live-indicator"></div>');
            this.liveBadge = this.querySelector('.live-indicator');
        }

        const video = this.video, badge = this.liveBadge;
        badge.hidden = false;
        const frames = () => {
            if (video.getVideoPlaybackQuality) {
                const q = video.getVideoPlaybackQuality();
                return q.totalVideoFrames - q.droppedVideoFrames;
            }
            return (video.webkitDecodedFrameCount || 0) - (video.webkitDroppedFrameCount || 0);
        };
        let count = frames(), lastFrame = -Infinity, snapshot = false;
        let statsPC = null, jitter = null, pending = false;

        // MJPEG and MP4 snapshots are rendered using the video poster.
        const observer = new MutationObserver(() => {
            if (this.wsState === WebSocket.OPEN && video.poster.startsWith('data:image/jpeg;base64,')) {
                lastFrame = performance.now();
                snapshot = true;
            }
        });
        observer.observe(video, {attributes: true, attributeFilter: ['poster']});

        const update = () => {
            const total = frames();
            if (!video.paused && total > count) {
                lastFrame = performance.now();
                snapshot = false;
            }
            count = total;
            const age = (performance.now() - lastFrame) / 1000;
            const live = age < 3;
            const pc = !snapshot && this.pcState === WebSocket.OPEN ? this.pc : null;
            if (pc !== statsPC) {
                statsPC = pc;
                jitter = null;
            }
            // Mean jitter buffer delay for the current video receiver, not camera latency.
            if (live && pc && !pending) {
                pending = true;
                pc.getStats().then(stats => {
                    if (pc !== statsPC) return;
                    jitter = null;
                    stats.forEach(r => {
                        if (r.type === 'inbound-rtp' && (r.kind || r.mediaType) === 'video' &&
                            r.jitterBufferEmittedCount && Number.isFinite(r.jitterBufferDelay)) {
                            jitter = r.jitterBufferDelay / r.jitterBufferEmittedCount;
                        }
                    });
                }).catch(() => {
                    if (pc === statsPC) jitter = null;
                }).then(() => {
                    pending = false;
                });
            }
            const ranges = video.buffered;
            const buffer = pc ? jitter : !snapshot && ranges.length ?
                Math.max(0, ranges.end(ranges.length - 1) - video.currentTime) : null;
            badge.style.color = live ? '#3bd16f' : '#ff4040';
            badge.title = live && buffer !== null ? 'Estimated player buffer delay' : 'Time since last detected frame';
            badge.textContent = live ? `LIVE · ${(buffer === null ? age : buffer).toFixed(2)}s` :
                Number.isFinite(age) ? `NOT LIVE · ${Math.floor(age)}s` : 'NOT LIVE';
        };
        update();
        const timer = setInterval(update, 1000);
        this.liveMonitor = () => {
            clearInterval(timer);
            observer.disconnect();
            statsPC = null;
            badge.hidden = true;
        };
    }

    stopLiveIndicator() {
        if (!this.liveMonitor) return;
        this.liveMonitor();
        this.liveMonitor = null;
    }

    renderStyle() {
        if (!this.config.style) return;

        const style = document.createElement('style');
        const card = this.querySelector('.card');
        card.insertAdjacentElement('beforebegin', style);

        this.renderTemplate('style', () => {
            if (style.textContent !== this.config.style) {
                style.textContent = this.config.style;
            }
        });
    }

    renderTemplate(name, renderHTML) {
        const config = this.config[name];
        // support config param as string or as object
        const template = typeof config === 'string' ? config : JSON.stringify(config);
        // check if config param has template
        if (template.indexOf('${') >= 0) {
            const render = () => {
                try {
                    const states = this.hass ? this.hass.states : undefined;
                    const value = eval('`' + template + '`');
                    this.config[name] = typeof config === 'string' ? value : JSON.parse(value);
                    renderHTML();
                } catch (e) {
                    console.debug(e);
                }
            };
            this.onhass.push(render);
            render();
        } else {
            renderHTML();
        }
    }

    get hasAudio() {
        return (
            (this.video.srcObject && this.video.srcObject.getAudioTracks && this.video.srcObject.getAudioTracks().length) ||
            (this.video.mozHasAudio || this.video.webkitAudioDecodedByteCount) ||
            (this.video.audioTracks && this.video.audioTracks.length)
        );
    }
}

if (!customElements.get('webrtc-camera')) {
    customElements.define('webrtc-camera', WebRTCCamera);
}

const card = {
    type: 'webrtc-camera',
    name: 'WebRTC Camera',
    preview: false,
    description: 'WebRTC camera allows you to view the stream of almost any camera without delay',
};
// Apple iOS 12 doesn't support `||=`
if (!window.customCards) window.customCards = [];
if (!window.customCards.some(item => item.type === card.type)) {
    window.customCards.push(card);
}
