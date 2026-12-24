/* ═══════════════════════════════════════════════════════════════
   Kanon proxy — Cloudflare Worker

   NVIDIA yalnızca build.nvidia.com origin'ine CORS izni veriyor, bu yüzden
   tarayıcı doğrudan konuşamıyor. Bu Worker araya girer: anahtarı ekler,
   isteği iletir, CORS başlıklarıyla döner. Akış olduğu gibi geçer.

   Kurulum: worker/README.md
   ═══════════════════════════════════════════════════════════════ */

const UPSTREAM = {
  '/v1/chat/completions': 'https://integrate.api.nvidia.com',
  '/v1/models':           'https://integrate.api.nvidia.com',
  '/v1/genai/':           'https://ai.api.nvidia.com',   // önek eşleşmesi
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const allow = corsOrigin(origin, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors(allow) });
    }

    if (url.pathname === '/' || url.pathname === '/health') {
      return json({ ok: true, service: 'kanon-proxy', keySet: !!env.NVIDIA_API_KEY }, allow);
    }

    if (allow === null) {
      return json({ error: 'Bu origin\'e izin verilmiyor.' }, '*', 403);
    }
    if (!env.NVIDIA_API_KEY) {
      return json({ error: 'Worker\'da NVIDIA_API_KEY secret\'ı tanımlı değil.' }, allow, 500);
    }

    const base = resolve(url.pathname);
    if (!base) return json({ error: 'Bilinmeyen yol: ' + url.pathname }, allow, 404);

    // İstek gövdesi küçük JSON: akıtmaya gerek yok, tamponlamak duplex derdini bitirir.
    // Asıl önemli olan YANIT akışı; o aşağıda olduğu gibi geçiyor.
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const upstream = new Request(base + url.pathname + url.search, {
      method: request.method,
      headers: {
        'Content-Type': request.headers.get('Content-Type') || 'application/json',
        'Accept': request.headers.get('Accept') || 'application/json',
        'Authorization': 'Bearer ' + env.NVIDIA_API_KEY,
      },
      body: hasBody ? await request.arrayBuffer() : undefined,
    });

    let res;
    try {
      res = await fetch(upstream);
    } catch (e) {
      return json({ error: 'NVIDIA\'ya ulaşılamadı: ' + e.message }, allow, 502);
    }

    // gövde akışını olduğu gibi geçir, başlıklara CORS ekle
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(cors(allow))) headers.set(k, v);
    headers.delete('content-encoding');
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  },
};

function resolve(pathname) {
  if (UPSTREAM[pathname]) return UPSTREAM[pathname];
  for (const [key, base] of Object.entries(UPSTREAM)) {
    if (key.endsWith('/') && pathname.startsWith(key)) return base;
  }
  return null;
}

/** ALLOWED_ORIGINS tanımlıysa (virgülle ayrık) sadece onlara izin ver.
    Origin göndermeyen istek (curl, betik) de reddedilir. */
function corsOrigin(origin, env) {
  const list = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!list.length) return '*';
  return list.includes(origin) ? origin : null;
}

function cors(allow) {
  return {
    'Access-Control-Allow-Origin': allow || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function json(obj, allow, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', ...cors(allow) },
  });
}
