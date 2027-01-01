// Used by test/ratelimit.test.js: take RATE_N slots from the shared queue and print when each was used.
const rl = await import('../../src/ratelimit.js');
rl._setWindowMs(Number(process.env.RATE_WINDOW));
const provider = { id: 'shared', rpm: Number(process.env.RATE_RPM), apiKey: 'key-shared', reserveForMain: 0 };
const times = [];
await Promise.all(Array.from({ length: Number(process.env.RATE_N) }, () => rl.acquire(provider, 'key-shared').then((arrived) => { times.push(Date.now()); arrived(); })));
process.stdout.write(JSON.stringify(times));
