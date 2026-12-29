let websocket = null;
let pluginUUID = null;
let settings;
let timerId;
// For each visible key, remember the latest refresh allowed to update it.
const visibleContexts = new Map();

function connectElgatoStreamDeckSocket(inPort, inPluginUUID, inRegisterEvent, inInfo) {
    pluginUUID = inPluginUUID;
    websocket = new WebSocket("ws://localhost:" + inPort);

    websocket.onopen = () => registerPlugin(inRegisterEvent);
    websocket.onmessage = (event) => handleMessage(event);
    websocket.onerror = () => console.warn('Stream Deck websocket error.');
    websocket.onclose = (event) => unregisterPlugin(event);
}

function handleMessage(event) {
    const message = readMessage(event);
    if (!message) return;

    const { context } = message;
    if (['willAppear', 'willDisappear', 'keyUp', 'sendToPlugin'].includes(message.event)
        && (typeof context !== 'string' || !context.trim())) {
        console.warn('Missing Stream Deck action context.');
        return;
    }

    switch (message.event) {
        case 'willAppear':
            visibleContexts.set(context, null);
            // Registration requests settings asynchronously.
            if (settings !== undefined) fetchWakaTimeStats(context);
            break;
        case 'willDisappear':
            visibleContexts.delete(context);
            break;
        case 'sendToPlugin':
            getGlobalSettings();
            break;
        case 'didReceiveGlobalSettings':
            settings = message.payload?.settings ?? {};
            fetchWakaTimeStats();
            break;
        case 'keyUp':
            if (visibleContexts.has(context)) fetchWakaTimeStats(context);
            break;
        default:
            console.log('Unknown Event: ' + message.event);
            break;
    }
}

async function fetchWakaTimeStats(context) {
    const contexts = context ? [context] : [...visibleContexts.keys()];
    if (!contexts.length) return;
    if (settings === undefined) getGlobalSettings();

    const refresh = new AbortController();
    contexts.forEach(key => visibleContexts.set(key, refresh));
    const { token, minutes } = settings ?? {};
    let title = '--';
    let timeout;

    try {
        if (!validToken(token) || !validMinutes(minutes)) {
            throw new Error('Check the OAuth token and daily goal.');
        }
        timeout = setTimeout(() => refresh.abort(), 15000);
        const response = await fetch('https://api.wakatime.com/api/v1/users/current/durations?date=today', {
            headers: { Authorization: 'Bearer ' + token },
            signal: refresh.signal
        });
        if (!response.ok) {
            throw new Error(`WakaTime API returned HTTP ${response.status}`);
        }
        const result = await response.json();
        if (!Array.isArray(result?.data) || !result.data.every(item =>
            Number.isFinite(item?.duration) && item.duration >= 0)) {
            throw new Error('Invalid WakaTime durations.');
        }
        title = calculateRemainingMinutes(result.data, Number(minutes));
    } catch (error) {
        console.warn('WakaTime refresh failed:', error?.message ?? 'Unknown error');
    } finally {
        clearTimeout(timeout);
    }

    if (websocket.readyState !== WebSocket.OPEN) return;
    for (const key of contexts) {
        if (visibleContexts.get(key) !== refresh) continue;
        setTitle(key, title);
        if (title === '--') showAlert(key);
    }
}

function registerPlugin(inRegisterEvent) {
    const json = {
        "event": inRegisterEvent,
        "uuid": pluginUUID
    };

    websocket.send(JSON.stringify(json));

    getGlobalSettings();
    startTimer();
}

function startTimer() {
    timerId = setInterval(function () {
        fetchWakaTimeStats();
    }, 30 * 1000);
}

function showAlert(context) {
    const json = {
        "event": "showAlert",
        "context": context,
    };

    websocket.send(JSON.stringify(json));
}

function getGlobalSettings() {
    const json = {
        "event": "getGlobalSettings",
        "context": pluginUUID,
    };

    websocket.send(JSON.stringify(json));
}

function unregisterPlugin(event) {
    const reason = getWebsocketReason(event);
    console.warn('Websocket closed:', reason);

    clearInterval(timerId);
    visibleContexts.clear();
    settings = undefined;
}

function setTitle(context, title) {
    const json = {
        "event": "setTitle",
        "context": context,
        "payload": {
            "title": "" + title,
            "target": 0
        }
    };

    websocket.send(JSON.stringify(json));
}

function calculateRemainingMinutes(durations, minutesToReach) {
    const workedSeconds = durations.reduce((total, value) => total + value.duration, 0);
    const remainingTime = minutesToReach - Math.floor(workedSeconds / 60);
    return remainingTime > 0 ? remainingTime : 0;
}

function getWebsocketReason(event) {
    const reasons = {
        1000: 'Normal Closure. The purpose for which the connection was established has been fulfilled.',
        1001: 'Going Away. An endpoint is "going away", such as a server going down or a browser having navigated away from a page.',
        1002: 'Protocol error. An endpoint is terminating the connection due to a protocol error',
        1003: "Unsupported Data. An endpoint received a type of data it doesn't support.",
        1004: '--Reserved--. The specific meaning might be defined in the future.',
        1005: 'No Status. No status code was actually present.',
        1006: 'Abnormal Closure. The connection was closed abnormally, e.g., without sending or receiving a Close control frame',
        1007: 'Invalid frame payload data. The connection was closed, because the received data was not consistent with the type of the message.',
        1008: 'Policy Violation. The connection was closed, because current message data "violates its policy". ',
        1009: 'Message Too Big. Connection closed because the message is too big for it to process.',
        1010: 'Mandatory Ext. Connection is terminated the connection because the server didn\'t negotiate one or more extensions in the WebSocket handshake.' + event.reason,
        1011: 'Internal Server Error. Connection closed because it encountered an unexpected condition that prevented it from fulfilling the request.',
        1015: 'TLS Handshake. The connection was closed due to a failure to perform a TLS handshake',
    };

    return reasons[event.code] || 'Unknown reason';
}
