import { Notice } from './auth.js'
import { setTimeout as delay } from 'node:timers/promises'

// The API response is untrusted. Only contact a derived public hostname,
// without CLI credentials, cookies or redirects to another destination.
export async function verifyShare(release, get = fetch, pause = delay) {
  const { app_id: app, release_id: id, image_digest: digest, url } = release
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(app) ||
      url !== 'https://' + app + '.apps.deploypop.com' || !id || !digest ||
      release.verified_release_id !== id)
    throw new Notice('分享地址与发布目标不符，已停止检查。')
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await pause(1500 * attempt)
    try {
      const response = await get(url, {
        redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(15000)
      })
      await response.body?.cancel()
      if (response.status >= 200 && response.status < 400 &&
          response.headers.get('x-deploypop-release') === id &&
          response.headers.get('x-deploypop-image') === digest) return url
    } catch { /* DNS propagation and first certificate issuance can take time. */ }
  }
  throw new Notice('服务端已验收，公网 HTTPS 或版本还未核对通过。请稍后用 deploypop status 复查，无需重新上传。')
}
