import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verifyShare } from '../src/share.js'

const app = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const release = {
  url: 'https://' + app + '.apps.deploypop.com',
  app_id: app, release_id: 'v2', verified_release_id: 'v2', image_digest: 'digest'
}
const pause = async () => {}
const response = (status, version, image) => new Response(null, {
  status, headers: { 'X-Deploypop-Release': version, 'X-Deploypop-Image': image }
})

test('public proof retries TLS, requires both headers and sends no secrets', async () => {
  let n = 0
  const get = async (url, options) => {
    assert.equal(url, release.url)
    assert.equal(options.redirect, 'manual')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.headers, undefined)
    n++
    if (n === 1) throw Error('TLS')
    if (n === 2) return response(200, 'v1', 'digest')
    if (n === 3) return response(200, 'v2', 'other')
    return response(200, 'v2', 'digest')
  }
  assert.equal(await verifyShare(release, get, pause), release.url)
  assert.equal(n, 4)
})

test('unrelated targets are never contacted and errors never produce a share link', async () => {
  let n = 0
  const get = async () => { n++; return response(502, 'v2', 'digest') }
  for (const url of ['http://localhost', release.url + '.other', release.url + '/path', 'https://user@host']) {
    await assert.rejects(verifyShare({ ...release, url }, get, pause), /不符/)
  }
  assert.equal(n, 0)
  await assert.rejects(verifyShare(release, get, pause), /status/)
  assert.equal(n, 4)
})
