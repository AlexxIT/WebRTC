const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '../custom_components/webrtc/www/embed.html'), 'utf8');
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
    .replace(/^\s*import '\/webrtc\/webrtc-camera\.js';/m, '');

function embed(params) {
    let config;
    const card = {
        setConfig(value) {
            config = JSON.parse(JSON.stringify(value));
            assert.equal(Object.getPrototypeOf(value), vm.runInContext('Object.prototype', context));
        },
    };
    const context = vm.createContext({
        URLSearchParams,
        location: {search: '?' + new URLSearchParams(params), origin: 'https://example.invalid'},
        document: {
            createElement(tag) {
                assert.equal(tag, 'webrtc-camera');
                return card;
            },
            body: {appendChild(element) { assert.equal(element, card); }},
        },
    });
    vm.runInContext(script, context);
    return config;
}

test('embed accepts a link ID and leaves playback defaults unchanged', () => {
    assert.deepEqual(embed({url: 'true'}), {url: 'true'});
    assert.deepEqual(embed({url: 'false'}), {url: 'false'});
    assert.deepEqual(embed({}), {url: null});
});

test('embed accepts supported playback options with the right types', () => {
    assert.deepEqual(embed({url: 'link', mode: 'webrtc/tcp,mse', media: 'video,audio,microphone', muted: 'true'}),
        {url: 'link', mode: 'webrtc/tcp,mse', media: 'video,audio,microphone', muted: true});
    assert.deepEqual(embed({url: 'link', muted: 'false'}), {url: 'link', muted: false});
});

test('embed ignores invalid playback options', () => {
    assert.deepEqual(embed({url: 'link', mode: 'webrtc,invalid', media: 'video,invalid', muted: 'yes'}), {url: 'link'});
    assert.deepEqual(embed({url: 'link', mode: '', media: '', muted: ''}), {url: 'link'});
});

test('embed never forwards template or other card options', () => {
    const params = new URLSearchParams([
        ['url', 'link'], ['style', '.header { color: red; } /* ${1 + 1} */'],
        ['shortcuts', '${1 + 1}'], ['ptz', 'ignored'], ['streams', 'ignored'], ['ice_servers', 'ignored'],
        ['tap_action', 'ignored'], ['server', 'ignored'], ['entity', 'ignored'], ['poster', '/local/camera.png'],
        ['poster_remote', 'true'], ['title', 'ignored'], ['ui', 'true'], ['background', 'true'],
        ['live_indicator', 'true'], ['digital_ptz', 'false'], ['intersection', '0'], ['mse', 'false'],
        ['webrtc', 'false'], ['__proto__', 'ignored'], ['constructor', 'ignored'], ['unknown', 'true'],
    ]);
    assert.deepEqual(embed(params), {url: 'link'});
});
