// @ts-check

/** What happens in an office now, as the server tells it. The browser opens a stream that broke again; one the server refused opens again here, later each time. */

/**
 * @typedef {{kind:'hand',from:string,to:string,taskId:string}|{kind:'say',who:string,text:string}|{kind:'visit',from:string,to:string,text:string}|{kind:'news'}} Moment
 *   a task handed over, words said aloud, a walk to another lead to say something there, or something to read again
 */

const CLOSED = 2, WAITS = [5000, 10_000, 30_000];

/**
 * @param {{
 *   eventSourceFactory:(url:string) => EventSource, setTimer:(run:() => void, delay:number) => any, clearTimer:(timer:any) => void,
 *   onState:(live:import('./model.js').Live) => void, onMoment:(moment:Moment) => void, onReturn:() => void,
 * }} options `onReturn` runs once the stream is back after a break, in which something may have been missed
 */
export function createStream({ eventSourceFactory, setTimer, clearTimer, onState, onMoment, onReturn }) {
  /** @type {EventSource|null} */
  let source = null;
  let address = '', timer = /** @type {any} */ (null), refused = 0, broken = false;

  function start() {
    timer = null;
    const own = source = eventSourceFactory(address);
    const listen = (/** @type {string} */ type, /** @type {(data:any) => void} */ run) => own.addEventListener(type, event => { if (own === source) run(JSON.parse(/** @type {MessageEvent} */ (event).data)); });
    listen('state', onState); listen('moment', onMoment);
    own.addEventListener('open', () => { if (own !== source) return; refused = 0; if (broken) { broken = false; onReturn(); } });
    own.addEventListener('error', () => {
      if (own !== source) return;
      broken = true;
      if (own.readyState !== CLOSED) return;
      source = null; timer = setTimer(start, WAITS[Math.min(refused++, WAITS.length - 1)]);
    });
  }
  function close() { clearTimer(timer); timer = null; source?.close(); source = null; address = ''; refused = 0; broken = false; }

  return {
    /** Listens to this address, unless it does already. @param {string} url */
    open(url) { if (url === address) return; close(); address = url; start(); },
    close,
  };
}
