import assert from 'node:assert/strict';
import test from 'node:test';
import { createStream } from '../../../../src/features/office/stream.js';

/** A stream whose EventSources and timers the test drives. */
function fixture() {
  const sources = [], timers = [], got = [];
  const stream = createStream({
    eventSourceFactory(url) {
      const listeners = new Map(), source = { url, readyState: 0, addEventListener: (type, run) => listeners.set(type, run), close() { this.readyState = 2; }, emit(type, data) { listeners.get(type)?.({ data: JSON.stringify(data) }); } };
      sources.push(source); return source;
    },
    setTimer: (run, delay) => { const timer = { run, delay, on: true }; timers.push(timer); return timer; }, clearTimer: timer => { if (timer) timer.on = false; },
    onState: state => got.push(['state', state]), onMoment: moment => got.push(['moment', moment]), onReturn: () => got.push(['return']),
  });
  return { stream, sources, timers, got };
}

test('the stream tells the state and the moments of the office it is open for', () => {
  const { stream, sources, got } = fixture();
  stream.open('/a'); stream.open('/a');
  assert.equal(sources.length, 1, 'the same address stays open');
  sources[0].emit('open'); sources[0].emit('state', { people: {}, teams: {} }); sources[0].emit('moment', { kind: 'news' });
  assert.deepEqual(got, [['state', { people: {}, teams: {} }], ['moment', { kind: 'news' }]], 'the first connection is no return');
  stream.open('/b');
  assert.equal(sources[0].readyState, 2);
  sources[0].emit('moment', { kind: 'news' });
  assert.equal(got.length, 2, 'a closed stream says nothing more');
  stream.close();
  assert.equal(sources[1].readyState, 2);
});

test('after a break the office is read again', () => {
  const { stream, sources, timers, got } = fixture();
  stream.open('/a'); sources[0].emit('open'); sources[0].emit('error');
  assert.equal(timers.length, 0, 'the browser reconnects by itself');
  sources[0].emit('open');
  assert.deepEqual(got, [['return']]);
});

test('a refused stream opens again, later each time, until it is closed', () => {
  const { stream, sources, timers } = fixture();
  const refuse = () => { const source = sources.at(-1); source.readyState = 2; source.emit('error'); };
  stream.open('/a');
  for (let i = 0; i < 4; i++) { refuse(); timers.at(-1).run(); }
  assert.deepEqual(timers.map(({ delay }) => delay), [5000, 10_000, 30_000, 30_000]);
  sources.at(-1).emit('open'); refuse();
  assert.equal(timers.at(-1).delay, 5000, 'a connection that worked starts the waits anew');
  stream.close();
  assert.equal(timers.at(-1).on, false);
});
