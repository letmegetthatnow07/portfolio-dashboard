'use strict';
/**
 * Same get/post as axios. With switches.providerQuota on, calls to a limited provider go through provider.js:
 * the call is reserved first, Retry-After is honoured, and a refused call throws (the data stays missing).
 * Off, or for any other host, the call goes straight to axios.
 */
const { PARAMS } = require('./shared/params');
const { createProvider } = require('./provider');

const HOSTS = { 'finnhub.io': 'finnhub', 'api.polygon.io': 'polygon', 'financialmodelingprep.com': 'fmp', 'api.stlouisfed.org': 'fred' };

function wrap(axios, { enabled = () => PARAMS.switches.providerQuota, ...deps } = {}) {
  let provider = null;
  async function get(url, config = {}) {
    const target = new URL(url), name = HOSTS[target.hostname];
    if (!name || !enabled()) return axios.get(url, config);
    for (const [k, v] of Object.entries(config.params || {})) target.searchParams.set(k, v);
    provider = provider || createProvider({ reserve: require('./evidence-store').createStore().reserve, ...deps });
    const r = await provider.call(name, target.toString(), { headers: config.headers, timeoutMs: config.timeout });
    if (r.state !== 'OK') throw new Error(`${name} ${r.state}: ${r.reason}`);
    return { data: r.data };
  }
  return { get, post: (...args) => axios.post(...args) };
}

module.exports = { wrap };
