const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../custom_components/webrtc/www/webrtc-camera.js'), 'utf8');

function setup({rvfc, totalVideoFrames = () => 0}) {
    let now = 0, update = null;
    const context = vm.createContext({
        VideoRTC: class {},
        customElements: {get() {}, define() {}},
        window: {},
        WebSocket: {OPEN: 1, CLOSED: 3},
        MutationObserver: class {
            observe() {}
            disconnect() {}
        },
        performance: {now: () => now},
        setInterval(fn) {
            update = fn;
            return 1;
        },
        clearInterval() {
            update = null;
        },
    });
    const WebRTCCamera = vm.runInContext(source + '\nWebRTCCamera;', context);

    const callbacks = new Map();
    let handle = 0;
    const video = {
        paused: false,
        poster: '',
        buffered: {length: 0},
        // Firefox counts no frames here for WebRTC (MediaStream) video.
        getVideoPlaybackQuality: () => ({totalVideoFrames: totalVideoFrames(), droppedVideoFrames: 0}),
    };
    if (rvfc) {
        video.requestVideoFrameCallback = callback => {
            callbacks.set(++handle, callback);
            return handle;
        };
        video.cancelVideoFrameCallback = id => callbacks.delete(id);
    }

    const badge = {hidden: true, style: {}, title: '', textContent: ''};
    const element = {insertAdjacentHTML() {}};
    const card = new WebRTCCamera();
    card.config = {live_indicator: true};
    card.isConnected = true;
    card.video = video;
    card.shadowRoot = {querySelector: () => element};
    card.querySelector = selector => selector === '.live-indicator' ? badge : element;

    return {
        card,
        badge,
        callbacks,
        // the browser shows a new frame
        present() {
            const pending = [...callbacks.values()];
            callbacks.clear();
            for (const callback of pending) callback(now, {});
        },
        // the indicator's one second timer
        tick(ms = 1000) {
            now += ms;
            update();
        },
    };
}

test('live indicator counts WebRTC frames that getVideoPlaybackQuality does not report', () => {
    const t = setup({rvfc: true});
    t.card.startLiveIndicator();
    assert.match(t.badge.textContent, /^NOT LIVE/);

    t.present();
    t.tick();
    assert.match(t.badge.textContent, /^LIVE/);
});

test('live indicator shows NOT LIVE when frames stop and LIVE when they come back', () => {
    const t = setup({rvfc: true});
    t.card.startLiveIndicator();
    t.present();
    t.tick();
    assert.match(t.badge.textContent, /^LIVE/);

    t.tick(3000);
    assert.equal(t.badge.textContent, 'NOT LIVE · 3s');

    t.present();
    t.tick();
    assert.match(t.badge.textContent, /^LIVE/);
});

test('live indicator falls back to getVideoPlaybackQuality without requestVideoFrameCallback', () => {
    let frames = 0;
    const t = setup({rvfc: false, totalVideoFrames: () => frames});
    t.card.startLiveIndicator();

    frames = 15;
    t.tick();
    assert.match(t.badge.textContent, /^LIVE/);

    t.tick(3000);
    assert.equal(t.badge.textContent, 'NOT LIVE · 3s');
});

test('live indicator cancels its frame callback when it stops', () => {
    const t = setup({rvfc: true});
    t.card.startLiveIndicator();
    t.present();
    assert.equal(t.callbacks.size, 1);

    t.card.stopLiveIndicator();
    assert.equal(t.callbacks.size, 0);
    assert.equal(t.badge.hidden, true);
});
