/* Worker öz-sınaması — deploy etmeden yönlendirme, CORS ve hata yollarını dener.
   Kullanım: node tools/worker-test.mjs */
import worker from '../worker/index.js';

let fails = 0, passes = 0;
const ok = (name, cond, detail) => {
  if (cond) passes++;
  else { fails++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
};

// upstream'i taklit et: gerçek istek atmadan nereye gittiğini yakala
let seen = null;
globalThis.fetch = async (req) => {
  seen = { url: req.url, auth: req.headers.get('Authorization'), method: req.method };
  return new Response('{"data":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const ENV = { NVIDIA_API_KEY: 'nvapi-TEST' };
const call = (path, init = {}) =>
  worker.fetch(new Request('https://kanon.test' + path, {
    headers: { Origin: 'https://kerem.github.io' }, ...init,
  }), init.env || ENV);

console.log('\n── Worker ────────────────────────────────────');

let r = await call('/health');
let j = await r.json();
ok('/health cevap verir', r.status === 200 && j.ok === true);
ok('/health anahtarın varlığını bildirir', j.keySet === true);
ok('/health CORS başlığı taşır', r.headers.get('Access-Control-Allow-Origin') === '*');

r = await call('/v1/chat/completions', { method: 'OPTIONS' });
ok('preflight 204 döner', r.status === 204);
ok('preflight Authorization başlığına izin verir',
  (r.headers.get('Access-Control-Allow-Headers') || '').includes('Authorization'));

seen = null;
r = await call('/v1/chat/completions', { method: 'POST', body: '{"model":"x"}' });
ok('sohbet integrate.api.nvidia.com\'a gider',
  seen && seen.url.startsWith('https://integrate.api.nvidia.com/v1/chat/completions'), seen?.url);
ok('anahtar sunucuda eklenir', seen && seen.auth === 'Bearer nvapi-TEST');
ok('yanıta CORS eklenir', r.headers.get('Access-Control-Allow-Origin') === '*');

seen = null;
await call('/v1/genai/black-forest-labs/flux.1-schnell', { method: 'POST', body: '{}' });
ok('görsel ai.api.nvidia.com\'a gider',
  seen && seen.url.startsWith('https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-schnell'), seen?.url);

seen = null;
await call('/v1/models');
ok('model listesi integrate\'e gider', seen && seen.url.endsWith('/v1/models'));

r = await call('/v1/embeddings', { method: 'POST', body: '{}' });
ok('bilinmeyen yol 404', r.status === 404);

r = await call('/v1/models', { env: {} });
ok('anahtarsız Worker 500 ve açıklama döner', r.status === 500 && (await r.json()).error.includes('NVIDIA_API_KEY'));

// origin kilidi
const LOCKED = { ...ENV, ALLOWED_ORIGINS: 'https://kerem.github.io' };
r = await worker.fetch(new Request('https://kanon.test/v1/models', {
  headers: { Origin: 'https://kotu.example' },
}), LOCKED);
ok('yabancı origin reddedilir', r.status === 403);

seen = null;
r = await worker.fetch(new Request('https://kanon.test/v1/models'), LOCKED);
ok('origin göndermeyen istek reddedilir', r.status === 403 && seen === null);

r = await worker.fetch(new Request('https://kanon.test/health'), LOCKED);
ok('/health origin olmadan da cevap verir', r.status === 200);

r = await worker.fetch(new Request('https://kanon.test/v1/models', {
  headers: { Origin: 'https://kerem.github.io' },
}), LOCKED);
ok('izinli origin geçer ve yankılanır',
  r.status === 200 && r.headers.get('Access-Control-Allow-Origin') === 'https://kerem.github.io');

console.log(`\n${fails ? '✗' : '✓'} ${passes} geçti, ${fails} kaldı\n`);
process.exit(fails ? 1 : 0);
