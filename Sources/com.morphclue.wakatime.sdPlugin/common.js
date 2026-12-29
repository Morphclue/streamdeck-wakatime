function readMessage(event) {
    try {
        const message = JSON.parse(event?.data);
        if (typeof message?.event === 'string') return message;
    } catch {
        // Malformed messages may contain credentials. Do not log the raw input.
    }
    console.warn('Invalid Stream Deck message.');
    return null;
}

function validToken(token) {
    return typeof token === 'string' && /^[!-~]+$/.test(token);
}

function validMinutes(minutes) {
    return (typeof minutes === 'number' || (typeof minutes === 'string' && /^\d+$/.test(minutes)))
        && Number.isSafeInteger(Number(minutes)) && Number(minutes) > 0;
}
