const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const plugin = join(__dirname, '..', 'Sources', 'com.morphclue.wakatime.sdPlugin');
const validSettings = { token: 'test-token', minutes: '10' };
const durations = (...data) => Response.json({ data: data.map(duration => ({ duration })) });
const settle = () => new Promise(resolve => setImmediate(resolve));

// Exercise the same WebSocket callbacks as Stream Deck, without a device or account.
function start(page = 'index.html') {
    const sent = [];
    const input = () => ({
        setCustomValidity(error) { this.error = error; },
        reportValidity() { return !this.error; }
    });
    const inputs = { token: input(), minutes: input(), accept: {} };
    let socket, tick, timeout;
    const requests = [];
    class WebSocket {
        static OPEN = 1;
        readyState = WebSocket.OPEN;
        constructor() { socket = this; }
        send(message) { sent.push(JSON.parse(message)); }
    }
    const env = {
        WebSocket, Headers, AbortController,
        console: { log() {}, warn() {} },
        document: { getElementById: id => inputs[id] },
        setInterval(fn) { tick = fn; },
        clearInterval() { tick = undefined; },
        setTimeout(fn) { timeout = fn; },
        clearTimeout() { timeout = undefined; },
        fetch(url) { requests.push(url); }
    };
    const html = readFileSync(join(plugin, page), 'utf8');
    for (const [, src] of html.matchAll(/<script src="([^"]+)"/g)) {
        runInNewContext(readFileSync(join(plugin, dirname(page), src), 'utf8'), env);
    }
    env.connectElgatoStreamDeckSocket('1234', 'uuid', 'registerPlugin', '{}', '{}');
    socket.onopen();
    assert.deepEqual(sent.map(message => message.event), ['registerPlugin', 'getGlobalSettings']);
    sent.length = 0;
    const emit = (event, context, payload) => socket.onmessage({ data: JSON.stringify({ event, context, payload }) });
    return {
        env, inputs, socket, emit, sent, requests,
        settings: settings => emit('didReceiveGlobalSettings', undefined, { settings }),
        tick: () => tick(),
        timeout: () => timeout(),
        alerts: () => sent.filter(m => m.event === 'showAlert').map(m => m.context),
        titles: () => sent.filter(m => m.event === 'setTitle').map(m => [m.context, m.payload.title])
    };
}

test('malformed messages and missing key contexts do not trigger requests', () => {
    const app = start();
    app.socket.onmessage({ data: '{' });
    app.socket.onmessage({ data: 'null' });
    app.settings(validSettings);
    app.emit('willAppear');
    app.emit('willDisappear', {});
    app.emit('keyUp', '');
    app.emit('unknown');
    app.tick();
    assert.deepEqual(app.sent, []);
    assert.deepEqual(app.requests, []);
    app.emit('sendToPlugin');
    assert.deepEqual(app.sent, []);
    app.emit('sendToPlugin', 'a', {});
    assert.deepEqual(app.sent, [{ event: 'getGlobalSettings', context: 'uuid' }]);
});

test('missing or invalid settings alert visible keys without fetching', () => {
    const app = start();
    app.emit('willAppear', 'a');
    app.emit('willAppear', 'b');
    app.emit('didReceiveGlobalSettings');
    assert.deepEqual(app.alerts(), ['a', 'b']);
    for (const settings of [null, {}, { token: '  ', minutes: 10 }, { token: 42, minutes: 10 },
        ...[undefined, 0, -1, 'abc', '2.5', '0x20', true, [10]].map(minutes => ({ token: 'test', minutes }))]) {
        app.sent.length = 0;
        app.settings(settings);
        assert.deepEqual(app.alerts(), ['a', 'b']);
    }
    assert.deepEqual(app.requests, []);
});

test('a missed settings response can be retried from a visible key', async () => {
    const app = start();
    app.emit('willAppear', 'a');
    assert.deepEqual(app.sent, []);
    app.emit('keyUp', 'a');
    assert.equal(app.sent[0].event, 'getGlobalSettings');
    assert.deepEqual(app.alerts(), ['a']);
    app.env.fetch = async () => durations(60);
    app.settings(validSettings);
    await settle();
    assert.deepEqual(app.titles(), [['a', '--'], ['a', '9']]);
});

test('refresh failures clear stale counts, alert only the affected key and recover', async () => {
    const app = start();
    app.env.fetch = async () => durations(60, 59.5);
    app.settings(validSettings);
    app.emit('willAppear', 'a');
    app.emit('willAppear', 'b');
    await settle();
    assert.deepEqual(app.titles(), [['a', '9'], ['b', '9']]);
    for (const failure of [
        () => { throw new Error('offline'); },
        () => Promise.reject(),
        async () => new Response('unauthorized', { status: 401 }),
        async () => new Response('invalid JSON'),
        async () => Response.json({}),
        async () => Response.json({ data: [null] }),
        async () => durations(-1),
        async () => durations('60')
    ]) {
        app.sent.length = 0;
        app.env.fetch = failure;
        app.emit('keyUp', 'b');
        await settle();
        assert.deepEqual(app.alerts(), ['b']);
        assert.deepEqual(app.titles(), [['b', '--']]);
    }
    app.sent.length = 0;
    app.env.fetch = async () => durations(610);
    app.tick();
    await settle();
    assert.deepEqual(app.titles(), [['a', '0'], ['b', '0']]);
});

test('timeouts alert, and late results cannot update hidden keys or overwrite new settings', async () => {
    const app = start();
    app.env.fetch = (_, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
    });
    app.settings(validSettings);
    app.emit('willAppear', 'a');
    app.timeout();
    await settle();
    assert.deepEqual(app.alerts(), ['a']);
    app.sent.length = 0;
    const pending = [];
    app.env.fetch = () => new Promise(resolve => pending.push(resolve));
    app.emit('keyUp', 'a');
    app.emit('willAppear', 'b');
    app.emit('willDisappear', 'b');
    app.env.fetch = async () => durations();
    app.settings({ token: 'new-token', minutes: 5 });
    await settle();
    pending.forEach(resolve => resolve(durations(120)));
    await settle();
    assert.deepEqual(app.titles(), [['a', '5']]);
    app.emit('keyUp', 'a');
    app.socket.onclose({ code: 1000 });
    await settle();
    assert.deepEqual(app.titles(), [['a', '5']]);
});

test('the property inspector tolerates missing data and saves only valid settings', () => {
    const app = start('propertyinspector/index.html');
    app.socket.onmessage({ data: '{' });
    app.emit('didReceiveGlobalSettings');
    assert.equal(app.inputs.token.value, '');
    assert.equal(app.inputs.minutes.value, '');
    app.settings({ token: '  ', minutes: '30' });
    app.env.refreshButtonOnClick();
    app.settings({ token: 'test', minutes: '0' });
    app.inputs.minutes.value = '1.5';
    app.env.refreshButtonOnClick();
    assert.deepEqual(app.sent, []);
    app.settings(validSettings);
    app.env.refreshButtonOnClick();
    assert.deepEqual(app.sent, [{ event: 'setGlobalSettings', context: 'uuid', payload: validSettings }]);
    app.socket.readyState = 3;
    app.socket.onclose();
    app.env.refreshButtonOnClick();
    assert.equal(app.inputs.accept.disabled, true);
    assert.equal(app.sent.length, 1);
});
