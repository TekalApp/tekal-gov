import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'

const denied = () => { throw Error('Offline harness: direct network access is forbidden') }
for (const [module, names] of [
  [http, ['request', 'get']], [https, ['request', 'get']],
  [net, ['connect', 'createConnection']], [tls, ['connect']]
]) for (const name of names) module[name] = denied

export function installFetchGuard(handler) {
  if (typeof handler !== 'function') throw TypeError('fetch handler required')
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url)
    if (url.origin !== 'https://api.github.com') throw Error(`Offline harness: unexpected HTTP origin ${url.origin}`)
    if (init?.redirect && init.redirect !== 'error') throw Error('Offline harness: redirects are forbidden')
    return handler(url, init ?? {})
  }
}
