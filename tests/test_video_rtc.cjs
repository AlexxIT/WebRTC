const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../custom_components/webrtc/www/video-rtc.js'), 'utf8')
    .replace(/^export class VideoRTC/m, 'class VideoRTC');
const context = vm.createContext({HTMLElement: class {}, btoa, atob});
const VideoRTC = vm.runInContext(source + '\n;VideoRTC', context);

const PREFIX = 'data:application/vnd.apple.mpegurl;base64,';
const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhls/playlist.m3u8?id=abc\n';

function hlsPlaylistURL(wsURL) {
    const fake = {
        wsURL, onmessage: {}, video: {canPlayType: () => '', src: ''},
        send() {}, codecs() { return ''; }, play() {},
    };
    VideoRTC.prototype.onhls.call(fake);
    fake.onmessage.hls({type: 'hls', value: MASTER});
    assert.ok(fake.video.src.startsWith(PREFIX), fake.video.src);
    return atob(fake.video.src.slice(PREFIX.length)).split('\n')[2];
}

const cases = [
    ['wss://example.com/api/webrtc/ws?url=cam&authSig=x', 'https://example.com/api/webrtc/hls/playlist.m3u8?id=abc'],
    ['ws://192.168.1.2:8123/api/webrtc/ws?url=cam', 'http://192.168.1.2:8123/api/webrtc/hls/playlist.m3u8?id=abc'],
    ['wss://wshome.example.com/api/webrtc/ws?url=cam&authSig=x', 'https://wshome.example.com/api/webrtc/hls/playlist.m3u8?id=abc'],
    ['ws://ws-ha.local:8123/api/webrtc/ws?url=cam', 'http://ws-ha.local:8123/api/webrtc/hls/playlist.m3u8?id=abc'],
];

for (const [wsURL, expected] of cases) {
    test(`onhls rewrites HLS playlist URL for ${wsURL}`, () => {
        assert.equal(hlsPlaylistURL(wsURL), expected, `wsURL=${wsURL}`);
    });
}
