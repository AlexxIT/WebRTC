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
        if (this.updateAppPiP) this.updateAppPiP();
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
        this.renderAppPiP();
    }

    /**
     * The Home Assistant Android app shrinks its whole window into a picture-in-picture window when Home is
     * pressed while the video is fullscreen. Buttons can't be pressed there, so hide everything but the video.
     * The page is not told about this; it only sees its window, still fullscreen, become much smaller than
     * it was earlier in the same fullscreen.
     * The window listener is there only while the card is fullscreen and connected, so it never keeps a
     * removed card alive.
     */
    renderAppPiP() {
        const card = this.querySelector('.card');
        let largest = 0; // the largest window size seen in the current fullscreen
        const update = () => {
            const fullscreen = this.isConnected && this.getRootNode().fullscreenElement === this;
            const size = Math.max(window.innerWidth, window.innerHeight);
            largest = fullscreen ? Math.max(largest, size) : 0;
            card.classList.toggle('app-pip', fullscreen && size < largest * 0.6);
            if (fullscreen) window.addEventListener('resize', update);
            else window.removeEventListener('resize', update);
        };
        this.updateAppPiP = update;
        this.listenUI(this, 'fullscreenchange', update);
        this.uiListeners.push(() => window.removeEventListener('resize', update));
        update();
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
            .card.app-pip > :not(.player) {
                display: none !important;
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

        const hasAction = path => this.config.ptz['service_' + path] ||
            (this.config.ptz.service && this.config.ptz['data_' + path]);
        let hasMove = false;
        let hasZoom = false;
        let hasFocus = false;
        let hasHome = false;
        for (const prefix of ['', 'start_', 'end_', 'long_']) {
            hasMove = hasMove || hasAction(prefix + 'right') || hasAction(prefix + 'left') ||
                hasAction(prefix + 'up') || hasAction(prefix + 'down');
            hasZoom = hasZoom || hasAction(prefix + 'zoom_in') || hasAction(prefix + 'zoom_out');
            hasFocus = hasFocus || hasAction(prefix + 'focus_in') || hasAction(prefix + 'focus_out');
            hasHome = hasHome || hasAction(prefix + 'home');
        }
        if (!hasMove && !hasZoom && !hasFocus && !hasHome) return;

        const opacity = parseFloat(this.config.ptz.opacity);
        const card = this.querySelector('.card');
        card.insertAdjacentHTML('beforebegin', `
            <style>
                .ptz {
                    position: absolute;
                    top: 50%;
                    right: 10px;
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
                    display: ${hasMove ? 'block' : 'none'};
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
                <div class="ptz-move">
                    <ha-icon class="right" icon="mdi:arrow-right"></ha-icon>
                    <ha-icon class="left" icon="mdi:arrow-left"></ha-icon>
                    <ha-icon class="up" icon="mdi:arrow-up"></ha-icon>
                    <ha-icon class="down" icon="mdi:arrow-down"></ha-icon>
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

        const template = JSON.stringify(this.config.ptz);
        const handle = path => {
            if (!hasAction(path)) return;
            const states = this.hass ? this.hass.states : undefined;
            const config = template.indexOf('${') < 0 ? this.config.ptz : JSON.parse(eval('`' + template + '`'));
            const [domain, service] = (config['service_' + path] || config.service).split('.', 2);
            const data = config['data_' + path] || {};
            this.hass.callService(domain, service, data).catch(console.warn);
        };
        const ptz = this.querySelector('.ptz');
        for (const icon of ptz.querySelectorAll('ha-icon')) {
            const value = this.config.ptz['icon_' + icon.className];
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
        // Firefox counts no WebRTC frames in getVideoPlaybackQuality(), requestVideoFrameCallback does.
        const rvfc = !!video.requestVideoFrameCallback;
        let shown = 0, frameRequest = 0;
        const onFrame = () => {
            shown++;
            frameRequest = video.requestVideoFrameCallback(onFrame);
        };
        if (rvfc) frameRequest = video.requestVideoFrameCallback(onFrame);
        const frames = () => {
            if (rvfc) return shown;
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
            if (rvfc) video.cancelVideoFrameCallback(frameRequest);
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
