let websocket = null;
let inspectorUUID = null;

function connectElgatoStreamDeckSocket(inPort, inPropertyInspectorUUID, inRegisterEvent, inInfo, inActionInfo) {
    inspectorUUID = inPropertyInspectorUUID;
    websocket = new WebSocket('ws://localhost:' + inPort);

    websocket.onopen = () => registerPlugin(inRegisterEvent, inPropertyInspectorUUID);
    websocket.onmessage = (event) => handleMessage(event);
    websocket.onclose = () => {
        document.getElementById('accept').disabled = true;
    };
}

function handleMessage(event) {
    const eventObject = readMessage(event);
    if (!eventObject) return;

    switch (eventObject['event']) {
        case 'didReceiveGlobalSettings':
            console.log('Did receive global settings.');
            reloadProperties(eventObject);
            break;
        default:
            console.log('Unknown Event: ' + eventObject.event);
            break;
    }
}

function registerPlugin(inRegisterEvent, inPropertyInspectorUUID) {
    let json = {
        "event": inRegisterEvent,
        "uuid": inPropertyInspectorUUID
    };
    websocket.send(JSON.stringify(json));

    json = {
        "event": "getGlobalSettings",
        "context": inspectorUUID,
    };
    websocket.send(JSON.stringify(json));
    document.getElementById('accept').disabled = false;
}

function reloadProperties(eventObject) {
    const settings = eventObject.payload?.settings;
    document.getElementById('token').value = typeof settings?.token === 'string' ? settings.token : '';
    document.getElementById('minutes').value = validMinutes(settings?.minutes) ? settings.minutes : '';
}

function refreshButtonOnClick() {
    if (websocket?.readyState !== WebSocket.OPEN) return;

    const token = document.getElementById('token');
    const minutes = document.getElementById('minutes');
    token.setCustomValidity(validToken(token.value) ? '' : 'Enter a valid OAuth access token.');
    minutes.setCustomValidity(validMinutes(minutes.value) ? '' : 'Enter a positive whole number of minutes.');
    if (!token.reportValidity() || !minutes.reportValidity()) return;

    // Stream Deck notifies the plugin via didReceiveGlobalSettings after saving.
    websocket.send(JSON.stringify({
        event: 'setGlobalSettings',
        context: inspectorUUID,
        payload: { token: token.value, minutes: minutes.value }
    }));
}
