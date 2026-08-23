/* ═══════════════════════════════════════════════════════════════
   Kanon — sunucusuz anlatı motoru
   Tek dosya, import yok: file:// altında da yüklenir.
   ═══════════════════════════════════════════════════════════════ */
'use strict';

/* ───────────────────────── 1. Ayarlar ───────────────────────── */

const LS_KEY = 'kanon.settings';
const LS_APIKEY = 'kanon.apiKey';

const DEFAULTS = {
  mode: 'worker',                 // 'worker' | 'direct'
  workerUrl: 'https://kanon.cryption.workers.dev',
  // Katalogdaki adaylar gerçek Kanon prompt'uyla ölçüldü: biçim uyumu + Türkçe + süre.
  // llama-3.3-70b elendi (31s, durum bloğunu atlıyor, Çince karakter sızdırıyor).
  models: {
    fast: 'openai/gpt-oss-120b',              //  9s, biçim tam
    good: 'deepseek-ai/deepseek-v4-flash-0731', // ~12s, flash 0731 (NIM doğrulanmış)
    best: 'nvidia/nemotron-3-ultra-550b-a55b', // ~5s, en güçlü beleş model
    // Yardımcı model reasoning YAPMAMALI: gpt-oss düşünme adımını max_tokens'tan
    // yiyor ve 60-160 token'lık çağrılarda content null dönüyor. Görsel prompt'u
    // 160 token ile isteniyor, o yüzden burada sade bir model duruyor.
    utility: 'meta/llama-3.1-8b-instruct',
    // 4. kademe: Ox Alpha — OpenCode Zen proxy (telefonda 127.0.0.1:4097) üzerinden.
    // 'zen-' önekli her model otomatik Zen proxy'ye yönlendirilir.
    ox: 'zen-nemotron',
  },
  modelsVersion: 10,
  tier: 'best',
  temperature: 0.85,
  maxTokens: 1000,
  autoPortrait: true,
  seededWorlds: [],
  // En iyi ücretsiz görsel model: black-forest-labs/flux.1-dev (NIM'de çalışıyor, min 5 step)
  // flux.1-schnell uç noktası yanıt vermiyor (istek asılı kalıyor).
  // diffusiongemma, kosmos-2, phi-3-vision, vila, neva görsel üretimi YOK (sadece vision/analiz).
  // Katalog değişirse burayı Ayarlar'dan güncelle.
  imageModel: 'black-forest-labs/flux.1-dev',
  imageSteps: 5,
  // Manhwa/webtoon eki seçildi: yüz küçük kartta da okunuyor, altın vurgu tutuyor.
  // Değiştirirsen eski portrelerle uyum bozulur — styleVersion'ı da artır.
  styleSuffix:
    'Korean manhwa illustration, modern webtoon style, crisp clean line art, ' +
    'cel shading, sharp detailed eyes, dramatic rim lighting, muted palette with ' +
    'warm gold accents, upper body portrait, no text, no watermark',
  // Sahne/görsel için genel amaçlı eki (portrait vurgusu yok)
  styleSuffixScene:
    'Korean manhwa illustration, modern webtoon style, crisp clean line art, ' +
    'cel shading, dramatic lighting, atmospheric, detailed environment, wide angle, ' +
    'muted palette with warm gold accents, no text, no watermark',
  styleVersion: 2,
};

let S = load();

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    // Model kademeleri yenilendiyse kayıtlı eski kimlikleri geçersiz say —
    // yoksa cihazda kalan eski ayar düzeltmeyi görmez.
    const stale = (raw.modelsVersion || 0) < DEFAULTS.modelsVersion;
    const models = stale ? { ...DEFAULTS.models } : { ...DEFAULTS.models, ...(raw.models || {}) };
    const s = { ...DEFAULTS, ...raw, models, modelsVersion: DEFAULTS.modelsVersion };
    // görsel stili yenilendiyse cihazdaki eski eki de tazele
    if ((raw.styleVersion || 0) < DEFAULTS.styleVersion) {
      s.styleSuffix = DEFAULTS.styleSuffix;
      s.styleVersion = DEFAULTS.styleVersion;
    }
    return s;
  } catch {
    return { ...DEFAULTS };
  }
}
function saveSettings() {
  localStorage.setItem(LS_KEY, JSON.stringify(S));
}
function apiKey() { return localStorage.getItem(LS_APIKEY) || ''; }
function setApiKey(v) {
  if (v) localStorage.setItem(LS_APIKEY, v);
  else localStorage.removeItem(LS_APIKEY);
}
function configured() {
  return S.mode === 'worker' ? !!S.workerUrl : !!apiKey();
}

/* ───────────────────────── 2. Veritabanı ────────────────────── */

const DB_NAME = 'kanon';
const DB_VERSION = 1;
let _db = null;

function db() {
  if (_db) return Promise.resolve(_db);
  return new Promise((res, rej) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('worlds')) d.createObjectStore('worlds', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('sessions')) {
        const s = d.createObjectStore('sessions', { keyPath: 'id' });
        s.createIndex('updatedAt', 'updatedAt');
      }
      if (!d.objectStoreNames.contains('messages')) {
        const m = d.createObjectStore('messages', { keyPath: 'id' });
        m.createIndex('session', ['sessionId', 'seq']);
      }
      if (!d.objectStoreNames.contains('images')) d.createObjectStore('images', { keyPath: 'id' });
    };
    req.onsuccess = () => { _db = req.result; res(_db); };
    req.onerror = () => rej(new Error(
      'IndexedDB açılamadı. Sayfayı file:// ile açtıysan bir sunucudan (veya GitHub Pages üzerinden) aç.'
    ));
  });
}

function tx(store, mode, fn) {
  return db().then(d => new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => res(out instanceof IDBRequest ? out.result : out);
    t.onerror = () => rej(t.error);
  }));
}
const put = (store, val) => tx(store, 'readwrite', s => s.put(val)).then(() => val);
const del = (store, key) => tx(store, 'readwrite', s => s.delete(key));
const get = (store, key) => tx(store, 'readonly', s => s.get(key));
const all = (store) => tx(store, 'readonly', s => s.getAll());

function messagesOf(sessionId) {
  return tx('messages', 'readonly', s =>
    s.index('session').getAll(IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER]))
  );
}

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/* ───────────────────────── 3. API katmanı ───────────────────── */

const NVIDIA_CHAT = 'https://integrate.api.nvidia.com';
const NVIDIA_GENAI = 'https://ai.api.nvidia.com';
// Ox Alpha kademesi: OpenCode Zen proxy (telefonda lokal çalışır, CORS'u açık)
const ZEN_PROXY = 'http://127.0.0.1:4097';
const fluxPath = () => '/v1/genai/' + (S.imageModel || DEFAULTS.imageModel);
// 'zen-' önekli modeller Zen proxy'ye gider
const isZen = m => (m || S.models[S.tier]).startsWith('zen-');

function endpoint(kind, path) {
  if (isZen()) return ZEN_PROXY + path;
  if (S.mode === 'worker') {
    const base = S.workerUrl.replace(/\/+$/, '');
    if (!base) throw new Error('Worker adresi ayarlanmamış.');
    return base + path;
  }
  return (kind === 'genai' ? NVIDIA_GENAI : NVIDIA_CHAT) + path;
}

function headers(extra) {
  const h = { 'Content-Type': 'application/json', ...extra };
  if (S.mode === 'direct' && !isZen()) {
    const k = apiKey();
    if (!k) throw new Error('API anahtarı girilmemiş.');
    h.Authorization = 'Bearer ' + k;
  }
  return h;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 429 ve 5xx'te üstel geri çekilme ile 3 deneme. */
async function request(kind, path, body, { signal, accept } = {}) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(800 * 2 ** (attempt - 1));
    let r;
    try {
      r = await fetch(endpoint(kind, path), {
        method: 'POST',
        headers: headers(accept ? { Accept: accept } : null),
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      lastErr = new Error(
        'Ağa ulaşılamadı. ' +
        (S.mode === 'direct'
          ? 'NVIDIA tarayıcıdan gelen isteklere CORS izni vermiyor — Worker moduna geç.'
          : 'Worker adresini ve internet bağlantını kontrol et.')
      );
      continue;
    }
    if (r.ok) return r;
    if (r.status === 429 || r.status >= 500) {
      lastErr = new Error(r.status === 429
        ? 'Model şu an meşgul (kota/hız sınırı).'
        : `Sunucu hatası (${r.status}).`);
      continue;
    }
    const text = await r.text().catch(() => '');
    throw new Error(`İstek reddedildi (${r.status}). ${text.slice(0, 300)}`);
  }
  throw new Error((lastErr ? lastErr.message + ' ' : '') + '3 denemede olmadı, tekrar dene.');
}

/** Streaming sohbet. onDelta(parça) çağrılır, tam metin döner. */
async function chatStream(messages, { model, signal, onDelta, temperature, maxTokens }) {
  const r = await request('chat', '/v1/chat/completions', {
    model: model || S.models[S.tier],
    messages,
    temperature: temperature ?? S.temperature,
    max_tokens: maxTokens ?? S.maxTokens,
    stream: true,
  }, { signal, accept: 'text/event-stream' });

  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '', full = '';

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const payload = t.slice(5).trim();
      if (payload === '[DONE]') continue;
      try {
        const j = JSON.parse(payload);
        const piece = j.choices?.[0]?.delta?.content;
        if (piece) { full += piece; onDelta && onDelta(piece, full); }
      } catch { /* yarım parça, sonraki turda tamamlanır */ }
    }
  }
  return full;
}

/** Akışsız çağrı — özet ve görsel prompt'u için. */
async function chatOnce(messages, { model, maxTokens = 700, temperature = 0.4, signal } = {}) {
  const r = await request('chat', '/v1/chat/completions', {
    model: model || S.models.utility,
    messages, temperature, max_tokens: maxTokens, stream: false,
  }, { signal });
  const j = await r.json();
  // reasoning modellerinde bütçe düşünmeye giderse content null döner
  return j.choices?.[0]?.message?.content || '';
}

/** FLUX.1-schnell → {blob, seed} */
async function generateImage(prompt, { seed, width = 768, height = 1024, signal } = {}) {
  const s = seed ?? Math.floor(Math.random() * 2 ** 31);
  const r = await request('genai', fluxPath(), {
    prompt: prompt.slice(0, 1000),
    width, height,
    steps: Math.max(5, S.imageSteps || DEFAULTS.imageSteps),   // uç nokta 5'ten azını reddediyor
    seed: s,
  }, { signal, accept: 'application/json' });
  const j = await r.json();
  const b64 = j.artifacts?.[0]?.base64 || j.image || j.data?.[0]?.b64_json;
  if (!b64) throw new Error('Görsel yanıtı çözülemedi.');
  const clean = b64.replace(/^data:image\/\w+;base64,/, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { blob: new Blob([bytes], { type: 'image/jpeg' }), seed: j.artifacts?.[0]?.seed ?? s };
}

async function listModels() {
  const url = endpoint('chat', '/v1/models');
  const r = await fetch(url, { headers: headers() });
  if (!r.ok) throw new Error(`Model listesi alınamadı (${r.status}).`);
  const j = await r.json();
  return (j.data || []).map(m => m.id).filter(Boolean).sort();
}

/* ───────────────────── 4. Durum motoru ──────────────────────── */

const MARK_OPEN = '<<<STATE';
const MARK_CLOSE = 'STATE>>>';

/**
 * Akış sırasında gösterilecek kısım. Durum bloğu ve yarım kalmış işaretçi kırpılır.
 * Blok cevabın BAŞINDA da gelebiliyor — o yüzden bloktan sonrası da gösterilir.
 */
function visiblePart(raw) {
  const i = raw.indexOf(MARK_OPEN);
  if (i >= 0) {
    const c = raw.indexOf(MARK_CLOSE, i);
    return c < 0 ? raw.slice(0, i) : raw.slice(0, i) + raw.slice(c + MARK_CLOSE.length);
  }
  for (let n = Math.min(MARK_OPEN.length - 1, raw.length); n > 0; n--) {
    if (raw.endsWith(MARK_OPEN.slice(0, n))) return raw.slice(0, raw.length - n);
  }
  return raw;
}

/** {text, patch} — parse edilemezse patch null, metin olduğu gibi kalır. */
function extractState(raw) {
  const i = raw.indexOf(MARK_OPEN);
  if (i < 0) return { text: raw.trim(), patch: null };

  let inner = raw.slice(i + MARK_OPEN.length);
  let after = '';
  const c = inner.indexOf(MARK_CLOSE);
  if (c >= 0) { after = inner.slice(c + MARK_CLOSE.length); inner = inner.slice(0, c); }

  // blok başta gelirse anlatı ondan sonra geliyor: iki yakayı da topla
  const text = (raw.slice(0, i).trim() + '\n\n' + after.trim()).trim();
  return { text, patch: parseLoose(inner) };
}

function parseLoose(s) {
  let t = s.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  t = t.slice(a, b + 1);
  try { return JSON.parse(t); } catch { /* onarmayı dene */ }
  try { return JSON.parse(t.replace(/,\s*([}\]])/g, '$1')); } catch { return null; }
}

const isHidden = v => v && typeof v === 'object' && !Array.isArray(v) && v.bilinen === false;
const isKnownWrap = v => v && typeof v === 'object' && !Array.isArray(v) && v.bilinen === true;

/**
 * Birleştirme: üzerine yazma, birleştir.
 *  - iliskiler NPC başına birleşir
 *  - açılmış bir alan geri kapanmaz
 */
function mergeState(prev, patch) {
  const next = JSON.parse(JSON.stringify(prev || {}));
  if (!patch || typeof patch !== 'object') return next;

  for (const [k, v] of Object.entries(patch)) {
    if (k === 'yeniKarakter' || k === 'not') continue;

    if (k === 'iliskiler') {
      next.iliskiler = next.iliskiler || {};
      if (v && typeof v === 'object') {
        for (const [name, rec] of Object.entries(v)) {
          const cur = next.iliskiler[name] || {};
          next.iliskiler[name] = typeof rec === 'string'
            ? { ...cur, tutum: rec }
            : { ...cur, ...rec };
        }
      }
      continue;
    }

    const old = next[k];
    // açılmış alan geri kapanmaz
    if (isHidden(v) && old !== undefined && !isHidden(old)) continue;
    next[k] = isKnownWrap(v) && 'deger' in v ? v.deger : v;
  }
  return next;
}

const LABELS = {
  saat: ['🕐', 'Saat'], mekan: ['📍', 'Mekân'], baglilik: ['🏢', 'Bağlılık'],
  rutbe: ['🏅', 'Rütbe'], iliskiler: ['👥', 'İlişkiler'],
};

function displayValue(v) {
  if (v == null || v === '') return null;
  if (isHidden(v)) return { unknown: true, text: v.sebep ? `Bilinmiyor (${v.sebep})` : '???' };
  if (typeof v === 'object') {
    if ('deger' in v) return { text: String(v.deger) };
    return { text: Object.entries(v).map(([a, b]) => `${a}: ${b}`).join(', ') };
  }
  return { text: String(v) };
}

/* ───────────────────── 5. Sistem prompt'u ───────────────────── */

/*
 * Biçim kuralları bilerek İNGİLİZCE: bunlar makineyle yapılan sözleşme ve
 * ölçümde zayıf modelin uyumunu belirgin biçimde yükseltti (gpt-oss: %50 → %100).
 * Dünya metni (kurgu, üslup, açılış) Türkçe kalıyor — tonu o taşıyor.
 * Çıktının Türkçe olması burada açıkça emrediliyor.
 */
const FORMAT_RULES = `
OUTPUT FORMAT (follow exactly):
- Write the narrative in TURKISH. Present tense, second person singular
  ("kapıyı itiyorsun"). Never write narrative in English.
- Environment and scene description: plain paragraphs, no ornament.
- Character dialogue on its own line: **İsim** | "replik"
  (name in bold, vertical bar, line in quotes)
- In-world broadcast / announcement / radio lines start with "> ".
- Never decide or speak for the player. Advance the scene by one move and leave
  room for their choice. 2-4 paragraphs is enough.
- At the very END of your reply, append this block and nothing after it:

<<<STATE
{"saat":"...","mekan":"...","not":"tek cümle, ne değişti"}
STATE>>>

STATE block rules:
- Only include fields that CHANGED. Do not repeat unchanged fields.
- Keys stay exactly as shown (Turkish keys). Values are Turkish, except gorselPrompt.
- Add NPCs present in the scene to "iliskiler":
  "iliskiler": {"İsim": {"rol": "...", "tutum": "kısa betim"}}
- Reveal a hidden field only when the narrative has actually uncovered it.
- For every important NPC entering the scene FOR THE FIRST TIME:
  "yeniKarakter": {"isim":"...","cinsiyet":"erkek|kadın","baglilik":"...","rutbe":"...","gorselPrompt":"ENGLISH description"}
  "cinsiyet" is required. "gorselPrompt" must be ENGLISH and must start with the
  person and state the gender explicitly, e.g. "a bearded man in his forties,
  scarred jaw, worn grey coat, ...". Include age, hair, clothing, expression, light.
  Use an array if there are several. Never re-introduce an NPC already listed.
- The block must be valid JSON; a single line is fine. No commentary outside it.
`.trim();

const NUDGE_EMPTY =
  'Önceki denemende anlatı metni yoktu, yalnızca durum bloğu döndürdün. ' +
  'Bu turda ÖNCE anlatıyı yaz (2-4 paragraf), durum bloğunu en sona koy. ' +
  'Durum bloğu tek başına cevap değildir.';

/** FLUX portrede kadın yüzüne kayıyor; özneyi İngilizce olarak prompt'un başına koyuyoruz. */
function genderPhrase(c) {
  const g = fold(c || '');
  if (/erkek|adam|bay\b|male|man/.test(g)) return 'a man';
  if (/kadin|kiz|bayan|female|woman/.test(g)) return 'a woman';
  return '';
}

function buildSystemPrompt(world, session, loreHits) {
  const st = session.state || {};
  const hidden = Object.entries(st).filter(([, v]) => isHidden(v)).map(([k]) => k);
  const npcs = Object.entries(st.iliskiler || {})
    .map(([n, r]) => `- ${n}: ${r.rol || 'bilinmiyor'} — ${r.tutum || ''}`.trim());

  const parts = [
    `Sen "${world.name}" adlı dünyanın anlatıcısısın.`,
    `KURGU:\n${world.premise}`,
    `ANLATICI ÜSLUBU:\n${world.narratorStyle}`,
  ];

  if (session.summary) parts.push(`ŞİMDİYE KADAR OLANLAR (kronolojik):\n${session.summary}`);
  if (loreHits && loreHits.length) {
    parts.push('DÜNYA BİLGİSİ (bu sahne için ilgili):\n' +
      loreHits.map(l => `- ${l.text}`).join('\n'));
  }

  parts.push('GÜNCEL DURUM:\n' + JSON.stringify(stripPrivate(st), null, 1));
  if (npcs.length) parts.push('KAYITLI KARAKTERLER (bunları yeniden tanıtma):\n' + npcs.join('\n'));
  if (hidden.length) {
    parts.push('HÂLÂ GİZLİ ALANLAR: ' + hidden.join(', ') +
      '. Bunları uydurma; anlatı ortaya çıkarana kadar gizli kalsınlar.');
  }
  parts.push(FORMAT_RULES);
  return parts.join('\n\n');
}

function stripPrivate(st) {
  const o = { ...st };
  delete o.not;
  return o;
}

const KEEP_RAW = 20;     // ham gidecek son mesaj sayısı
const SUMMARY_EVERY = 20; // kaç mesajda bir özet tazelenir

function buildMessages(world, session, history, userText, loreHits) {
  const msgs = [{ role: 'system', content: buildSystemPrompt(world, session, loreHits) }];
  for (const m of history.slice(-KEEP_RAW)) {
    msgs.push({ role: m.role, content: m.content });
  }
  if (userText) msgs.push({ role: 'user', content: userText });
  return msgs;
}

async function refreshSummary(session, history) {
  const cut = history.length - KEEP_RAW;
  if (cut <= 0) return;
  if (session.summarizedUpTo && cut - session.summarizedUpTo < SUMMARY_EVERY) return;

  const older = history.slice(0, cut);
  const transcript = older.map(m =>
    (m.role === 'user' ? 'OYUNCU: ' : 'ANLATICI: ') + m.content).join('\n\n').slice(-24000);

  try {
    const out = await chatOnce([
      { role: 'system', content:
        'Aşağıdaki rol yapma kaydını KRONOLOJİK OLAY LİSTESİNE çevir. ' +
        'Her satır tek olay: "- kim, ne yaptı, sonucu ne oldu". Edebi paragraf yazma, ' +
        'yorum katma, isim ve sayıları koru. Türkçe. En fazla 40 satır. ' +
        (session.summary ? 'Var olan özeti güncelleyip devamını ekle.' : '') },
      { role: 'user', content:
        (session.summary ? `VAR OLAN ÖZET:\n${session.summary}\n\nYENİ KAYIT:\n` : '') + transcript },
    ], { maxTokens: 900 });
    if (out.trim()) {
      session.summary = out.trim();
      session.summarizedUpTo = cut;
      await put('sessions', session);
    }
  } catch (e) {
    console.warn('Özet çıkarılamadı:', e.message);
  }
}

/** Türkçe I/İ/ı ayrımı anahtar eşleşmesini bozmasın diye tek harfe indiriyoruz. */
const fold = s => (s || '').replace(/[İIı]/g, 'i').toLocaleLowerCase('tr');

function loreFor(world, text) {
  const hay = fold(text);
  return (world.lore || []).filter(l =>
    (l.keys || []).some(k => k && hay.includes(fold(k))));
}

/* ───────────────────── 6. Metin biçimlendirme ───────────────── */

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function inline(s) {
  return esc(s)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/\n/g, '<br>');
}

function renderProse(text) {
  const blocks = text.replace(/\r/g, '').split(/\n{2,}/);
  let html = '';
  for (const b of blocks) {
    const t = b.trim();
    if (!t) continue;
    if (/^>\s?/m.test(t) && t.split('\n').every(l => /^\s*>/.test(l) || !l.trim())) {
      html += `<div class="broadcast">${inline(t.replace(/^\s*>\s?/gm, ''))}</div>`;
    } else {
      const cls = /\*\*[^*]+\*\*/.test(t) ? 'voice' : 'narration';
      html += `<p class="${cls}">${inline(t)}</p>`;
    }
  }
  return html || '<p class="narration"></p>';
}

/* ───────────────────── 7. Arayüz iskeleti ───────────────────── */

const $ = sel => document.querySelector(sel);
const el = (tag, cls, html) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html != null) n.innerHTML = html;
  return n;
};

const UI = {
  library: $('#library'), chat: $('#chat'), stream: $('#stream'),
  input: $('#input'), send: $('#btn-send'), stop: $('#btn-stop'),
  title: $('#chat-title'), modelSel: $('#model-select'), loreHint: $('#lore-hint'),
};

let current = null;   // {session, world, history}
let busy = false;
let abort = null;
const urlCache = new Map();

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}

function show(screen) {
  UI.library.hidden = screen !== 'library';
  UI.chat.hidden = screen !== 'chat';
}

async function imageUrl(id) {
  if (urlCache.has(id)) return urlCache.get(id);
  const rec = await get('images', id);
  if (!rec) return null;
  const url = URL.createObjectURL(rec.blob);
  urlCache.set(id, url);
  return url;
}

/* ───────────────────── 8. Kitaplık ──────────────────────────── */

async function renderLibrary() {
  $('#setup-warning').hidden = configured();

  const [worlds, sessions] = await Promise.all([all('worlds'), all('sessions')]);
  sessions.sort((a, b) => b.updatedAt - a.updatedAt);

  const sl = $('#session-list');
  sl.textContent = '';
  $('#no-sessions').hidden = sessions.length > 0;

  for (const s of sessions) {
    const w = worlds.find(x => x.id === s.worldId);
    const card = el('div', 'card');
    const row = el('div', 'card-row');
    const main = el('div', 'grow');
    main.append(
      el('div', 'card-title', esc(s.title || w?.name || 'Adsız')),
      el('div', 'card-sub', esc(
        [s.state?.mekan, s.state?.saat].filter(v => typeof v === 'string').join(' · ') || '—')),
      el('div', 'card-meta', `<span>${s.count || 0} mesaj</span><span>${fmtDate(s.updatedAt)}</span>`)
    );
    main.onclick = () => openSession(s.id);
    const rm = el('button', 'icon-btn', '🗑');
    rm.title = 'Bu kaydı sil';
    rm.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm(`"${s.title}" silinsin mi? Geri alınamaz.`)) return;
      const msgs = await messagesOf(s.id);
      for (const m of msgs) await del('messages', m.id);
      await del('sessions', s.id);
      renderLibrary();
    };
    row.append(main, rm);
    card.append(row);
    sl.append(card);
  }

  const wl = $('#world-list');
  wl.textContent = '';
  for (const w of worlds) {
    const card = el('div', 'card');
    const row = el('div', 'card-row');
    const main = el('div', 'grow');
    main.append(
      el('div', 'card-title', esc(w.name)),
      el('div', 'card-sub', esc(w.tagline || ''))
    );
    main.onclick = () => startSession(w);
    const edit = el('button', 'icon-btn', '✎');
    edit.title = 'Dünyayı düzenle';
    edit.onclick = (e) => { e.stopPropagation(); openWorldEditor(w); };
    row.append(main, edit);
    card.append(row);
    wl.append(card);
  }
}

function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleDateString('tr-TR', { day: '2-digit', month: 'short' }) + ' ' +
         d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
}

/* ───────────────────── 9. Oturum ────────────────────────────── */

async function startSession(world) {
  const session = {
    id: uid(),
    worldId: world.id,
    title: world.name,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    state: JSON.parse(JSON.stringify(world.state || {})),
    summary: '',
    summarizedUpTo: 0,
    npcs: {},
    seq: 0,
    count: 0,
  };
  await put('sessions', session);
  current = { session, world, history: [] };

  if (world.openingScene) {
    const { patch } = extractState(world.openingScene);
    if (patch) session.state = mergeState(session.state, patch);
    await addMessage('assistant', extractState(world.openingScene).text, session.state);
  }
  await openSession(session.id);
}

async function openSession(id) {
  const session = await get('sessions', id);
  if (!session) return toast('Kayıt bulunamadı.');
  const world = await get('worlds', session.worldId);
  if (!world) return toast('Bu kaydın dünyası silinmiş.');

  current = { session, world, history: await messagesOf(id) };
  UI.title.textContent = session.title || world.name;
  show('chat');
  UI.stream.textContent = '';

  for (const m of current.history) await renderTurn(m);
  scrollEnd(true);
  UI.input.focus();
}

async function addMessage(role, content, snapshot, cards) {
  const s = current.session;
  const msg = {
    id: uid(), sessionId: s.id, seq: s.seq++, role, content,
    snapshot: snapshot ? JSON.parse(JSON.stringify(snapshot)) : null,
    cards: cards || [], ts: Date.now(),
  };
  s.count = (s.count || 0) + 1;
  s.updatedAt = Date.now();
  await put('messages', msg);
  await put('sessions', s);
  current.history.push(msg);
  return msg;
}

function scrollEnd(instant) {
  requestAnimationFrame(() => {
    UI.stream.scrollTo({ top: UI.stream.scrollHeight, behavior: instant ? 'auto' : 'smooth' });
  });
}

/* ───────────────────── 10. Tur çizimi ───────────────────────── */

async function renderTurn(msg, prevSnapshot) {
  if (msg.role === 'user') {
    const n = el('div', 'turn');
    n.append(el('div', 'turn-user', inline(msg.content)));
    UI.stream.append(n);
    return n;
  }

  const turn = el('div', 'turn');
  turn.dataset.id = msg.id;

  const prose = el('div', 'prose');
  prose.innerHTML = renderProse(msg.content);
  turn.append(prose);

  for (const c of msg.cards || []) turn.append(await renderCard(c));

  if (msg.snapshot) turn.append(infoCard(msg.snapshot, prevSnapshot));

  const tools = el('div', 'turn-tools');
  const sceneBtn = el('button', null, '🖼');
  sceneBtn.title = 'Sahne görseli üret';
  sceneBtn.onclick = () => sceneImage(msg, turn);
  const copyBtn = el('button', null, '⧉');
  copyBtn.title = 'Metni kopyala';
  copyBtn.onclick = () => { navigator.clipboard.writeText(msg.content); toast('Kopyalandı.'); };
  tools.append(sceneBtn, copyBtn);
  turn.append(tools);

  UI.stream.append(turn);
  return turn;
}

function infoCard(snap, prev) {
  const box = el('div', 'info');
  box.append(el('div', 'info-head', 'BİLGİ'));
  const grid = el('div', 'info-grid');

  const order = ['mekan', 'saat', 'baglilik', 'rutbe'];
  const extras = Object.keys(snap).filter(k =>
    !order.includes(k) && k !== 'iliskiler' && k !== 'not');

  for (const key of [...order, ...extras]) {
    if (!(key in snap)) continue;
    const d = displayValue(snap[key]);
    if (!d) continue;
    const [icon, label] = LABELS[key] || ['•', key];
    const line = el('div', 'info-line');
    line.append(el('span', null, icon));
    const val = el('span', d.unknown ? 'info-unknown' : null,
      `<b>${esc(label)}</b> ${esc(d.text)}`);
    if (prev && wasRevealed(prev[key], snap[key])) val.classList.add('reveal');
    line.append(val);
    grid.append(line);
  }

  const rel = snap.iliskiler || {};
  for (const [name, r] of Object.entries(rel)) {
    const line = el('div', 'info-line');
    line.append(el('span', null, '👥'));
    const bits = [r.rol, r.tutum].filter(Boolean).join(' — ');
    line.append(el('span', null, `<b>${esc(name)}</b> ${esc(bits)}`));
    grid.append(line);
  }

  box.append(grid);
  return box;
}

const wasRevealed = (o, n) => isHidden(o) && n !== undefined && !isHidden(n);

async function renderCard(card) {
  if (card.type === 'scene') {
    const wrap = el('div');
    const url = await imageUrl(card.imageId);
    if (url) {
      const img = el('img', 'scene-img');
      img.src = url; img.alt = 'Sahne görseli'; img.loading = 'lazy';
      wrap.append(img);
    }
    wrap.append(el('div', 'img-tools', `<span>seed ${card.seed}</span>`));
    return wrap;
  }

  const wrap = el('div');
  const box = el('div', 'charcard');
  const url = card.imageId ? await imageUrl(card.imageId) : null;
  if (url) {
    const img = el('img');
    img.src = url; img.alt = card.isim + ' portresi'; img.loading = 'lazy';
    box.append(img);
  } else {
    box.className = 'charcard charcard-pending';
    box.textContent = 'Portre üretilemedi';
  }
  if (card.rutbe) box.append(el('div', 'badge', esc(String(card.rutbe))));

  const scrim = el('div', 'charcard-scrim');
  if (card.baglilik) scrim.append(el('div', 'pill', esc(card.baglilik)));
  scrim.append(el('div', 'charcard-name', esc(card.isim)));
  box.append(scrim);
  wrap.append(box);

  const tools = el('div', 'img-tools');
  tools.append(el('span', null, `seed ${card.seed ?? '—'}`));
  const again = el('button', null, '↻ yeniden üret');
  again.className = 'link-btn';
  again.onclick = async () => {
    again.disabled = true; again.textContent = 'üretiliyor…';
    try {
      const { blob, seed } = await generateImage(card.prompt, {});
      const imageId = uid();
      await put('images', { id: imageId, blob, prompt: card.prompt, seed, ts: Date.now() });
      card.imageId = imageId; card.seed = seed;
      const msg = current.history.find(m => (m.cards || []).some(c => c.id === card.id));
      if (msg) { const i = msg.cards.findIndex(c => c.id === card.id); msg.cards[i] = card; await put('messages', msg); }
      if (current.session.npcs[card.isim]) {
        current.session.npcs[card.isim].seed = seed;
        current.session.npcs[card.isim].imageId = imageId;
        await put('sessions', current.session);
      }
      const fresh = await renderCard(card);
      wrap.replaceWith(fresh);
    } catch (e) {
      toast(e.message); again.disabled = false; again.textContent = '↻ yeniden üret';
    }
  };
  tools.append(again);
  wrap.append(tools);
  return wrap;
}

/* ───────────────────── 11. Tur akışı ────────────────────────── */

async function sendTurn(text) {
  if (busy || !current) return;
  if (!configured()) { openSettings(); return toast('Önce bağlantıyı ayarla.'); }

  busy = true;
  UI.send.hidden = true; UI.stop.hidden = false;
  abort = new AbortController();

  const { world, session } = current;
  const prevSnapshot = lastSnapshot();

  const userMsg = await addMessage('user', text, null);
  await renderTurn(userMsg);
  scrollEnd();

  const hits = loreFor(world, text);
  UI.loreHint.hidden = !hits.length;
  if (hits.length) UI.loreHint.textContent = 'Lore: ' + hits.map(h => h.keys[0]).join(', ');

  const turn = el('div', 'turn');
  const prose = el('div', 'prose');
  prose.innerHTML = '<p class="narration"><span class="caret"></span></p>';
  turn.append(prose);
  UI.stream.append(turn);
  scrollEnd();

  const msgs = buildMessages(world, session, current.history.slice(0, -1), text, hits);
  const stream = (extra) => chatStream(extra ? msgs.concat(extra) : msgs, {
    signal: abort.signal,
    onDelta: (_, full) => {
      prose.innerHTML = renderProse(visiblePart(full)) +
        '<p class="narration"><span class="caret"></span></p>';
      scrollEnd(true);
    },
  });

  let raw = '';
  try {
    raw = await stream();
  } catch (e) {
    turn.remove();
    if (e.name !== 'AbortError') {
      UI.stream.append(el('div', 'sys-note error', esc(e.message)));
      scrollEnd();
      busy = false; UI.send.hidden = false; UI.stop.hidden = true;
      return;
    }
    if (!raw) {
      UI.stream.append(el('div', 'sys-note', 'Durduruldu.'));
      busy = false; UI.send.hidden = false; UI.stop.hidden = true;
      return;
    }
  }

  let { text: body, patch } = extractState(raw);

  // Uzun sohbette biçim çöküp yalnızca durum bloğu dönebiliyor: anlatı boş kalır.
  // Bir kez daha, açık uyarıyla iste.
  if (!body.trim() && !abort.signal.aborted) {
    prose.innerHTML = '<p class="narration"><span class="caret"></span></p>';
    try {
      const raw2 = await stream([{ role: 'system', content: NUDGE_EMPTY }]);
      const second = extractState(raw2);
      if (second.text.trim()) {
        body = second.text;
        if (second.patch) patch = { ...(patch || {}), ...second.patch };
      }
    } catch (e) {
      if (e.name !== 'AbortError') console.warn('Boş cevap tekrarı da olmadı:', e.message);
    }
  }

  turn.remove();

  if (!body.trim()) {
    UI.stream.append(el('div', 'sys-note error',
      'Model anlatı üretmedi (yalnızca durum bloğu döndü). Mesajını biraz daha somut yaz ' +
      'ya da üstteki menüden başka bir model kademesi seç.'));
    scrollEnd();
    busy = false; UI.send.hidden = false; UI.stop.hidden = true;
    return;
  }

  session.state = mergeState(session.state, patch);
  await put('sessions', session);

  const msg = await addMessage('assistant', body, session.state, []);
  const node = await renderTurn(msg, prevSnapshot);
  scrollEnd();

  busy = false; UI.send.hidden = false; UI.stop.hidden = true;

  // yeni karakterler → portre → tanıtım kartı
  const born = newcomers(patch, session);
  for (const npc of born) await introduce(npc, msg, node);

  // arka planda özet tazele
  refreshSummary(session, current.history).then(() => renderLibraryIfVisible());
}

function lastSnapshot() {
  for (let i = current.history.length - 1; i >= 0; i--) {
    if (current.history[i].snapshot) return current.history[i].snapshot;
  }
  return null;
}

function newcomers(patch, session) {
  if (!patch || !patch.yeniKarakter) return [];
  const list = Array.isArray(patch.yeniKarakter) ? patch.yeniKarakter : [patch.yeniKarakter];
  return list.filter(n => n && n.isim && !session.npcs[n.isim]);
}

async function introduce(npc, msg, node) {
  const session = current.session;
  session.npcs[npc.isim] = { ...npc, introducedAt: msg.id };
  await put('sessions', session);

  const card = {
    id: uid(), type: 'char', isim: npc.isim,
    baglilik: npc.baglilik || '', rutbe: npc.rutbe || '',
    prompt: [genderPhrase(npc.cinsiyet), npc.gorselPrompt || `portrait of ${npc.isim}`, S.styleSuffix]
      .filter(Boolean).join(', '),
    imageId: null, seed: null,
  };

  if (S.autoPortrait && configured()) {
    const pending = el('div', 'charcard charcard-pending', 'portre üretiliyor…');
    node.querySelector('.prose').after(pending);
    scrollEnd();
    try {
      const { blob, seed } = await generateImage(card.prompt, {});
      const imageId = uid();
      await put('images', { id: imageId, blob, prompt: card.prompt, seed, ts: Date.now() });
      card.imageId = imageId; card.seed = seed;
      session.npcs[npc.isim].imageId = imageId;
      session.npcs[npc.isim].seed = seed;
      await put('sessions', session);
      pending.replaceWith(await renderCard(card));
    } catch (e) {
      pending.replaceWith(await renderCard(card));
      toast('Portre üretilemedi: ' + e.message);
    }
  } else {
    node.querySelector('.prose').after(await renderCard(card));
  }

  msg.cards.push(card);
  await put('messages', msg);
  scrollEnd();
}

async function sceneImage(msg, node) {
  if (!configured()) return toast('Önce bağlantıyı ayarla.');
  const pending = el('div', 'charcard charcard-pending', 'sahne görseli üretiliyor…');
  node.append(pending);
  scrollEnd();
  try {
    const i = current.history.findIndex(m => m.id === msg.id);
    const ctx = current.history.slice(Math.max(0, i - 2), i + 1)
      .map(m => m.content).join('\n\n').slice(-3000);
    const prompt = await chatOnce([
      { role: 'system', content:
        'Aşağıdaki sahneyi tek bir İNGİLİZCE görsel üretim prompt\'una çevir. ' +
        'Sadece prompt\'u yaz, açıklama yazma, tırnak kullanma. En fazla 60 kelime. ' +
        'Mekân, ışık, hava durumu, figürlerin duruşu; yazı ve arayüz öğesi isteme.' },
      { role: 'user', content: ctx },
    ], { maxTokens: 160 });

    const full = [prompt.trim().replace(/^["']|["']$/g, ''), S.styleSuffixScene].join(', ');
    const { blob, seed } = await generateImage(full, { width: 1024, height: 768 });
    const imageId = uid();
    await put('images', { id: imageId, blob, prompt: full, seed, ts: Date.now() });

    const card = { id: uid(), type: 'scene', imageId, seed, prompt: full };
    msg.cards = msg.cards || [];
    msg.cards.push(card);
    await put('messages', msg);
    pending.replaceWith(await renderCard(card));
  } catch (e) {
    pending.remove();
    toast(e.message);
  }
}

function renderLibraryIfVisible() {
  if (!UI.library.hidden) renderLibrary();
}

/* ───────────────────── 12. Olay bağlantıları ────────────────── */

$('#btn-back').onclick = () => { show('library'); renderLibrary(); };

$('#composer').addEventListener('submit', e => {
  e.preventDefault();
  const t = UI.input.value.trim();
  if (!t) return;
  UI.input.value = '';
  autosize();
  sendTurn(t);
});

UI.stop.onclick = () => { abort && abort.abort(); };

const coarse = matchMedia('(pointer: coarse)').matches;
UI.input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !coarse) {
    e.preventDefault();
    $('#composer').requestSubmit();
  }
});
UI.input.addEventListener('input', autosize);
function autosize() {
  UI.input.style.height = 'auto';
  UI.input.style.height = Math.min(UI.input.scrollHeight, window.innerHeight * 0.34) + 'px';
}

UI.modelSel.onchange = () => {
  S.tier = UI.modelSel.value;
  saveSettings();
  toast('Model: ' + S.models[S.tier]);
};

function fillModelSelect() {
  UI.modelSel.textContent = '';
  for (const [tier, label] of [['fast', 'Hızlı'], ['good', 'İyi'], ['best', 'En iyi'], ['ox', 'Ox Alpha']]) {
    const o = document.createElement('option');
    o.value = tier;
    o.textContent = `${label} — ${(S.models[tier] || '').split('/').pop()}`;
    UI.modelSel.append(o);
  }
  UI.modelSel.value = S.tier;
}

/* ───────────────────── 13. Ayarlar ekranı ───────────────────── */

const dlgSettings = $('#settings');

function openSettings() {
  for (const r of document.querySelectorAll('input[name=mode]')) r.checked = r.value === S.mode;
  toggleMode();
  $('#worker-url').value = S.workerUrl;
  $('#api-key').value = apiKey();
  $('#m-fast').value = S.models.fast;
  $('#m-good').value = S.models.good;
  $('#m-best').value = S.models.best;
  $('#m-utility').value = S.models.utility;
  if ($('#m-ox')) $('#m-ox').value = S.models.ox || DEFAULTS.models.ox;
  $('#temp').value = S.temperature;
  $('#temp-out').textContent = S.temperature;
  $('#maxtok').value = S.maxTokens;
  $('#img-model').value = S.imageModel;
  $('#img-steps').value = S.imageSteps;
  $('#style-suffix').value = S.styleSuffix;
  $('#style-suffix-scene').value = S.styleSuffixScene || '';
  $('#auto-portrait').checked = S.autoPortrait;
  $('#test-result').textContent = '';
  storageInfo();
  dlgSettings.showModal();
}

$('#btn-settings').onclick = openSettings;
for (const b of document.querySelectorAll('[data-open-settings]')) b.onclick = openSettings;

function toggleMode() {
  const mode = document.querySelector('input[name=mode]:checked')?.value || 'worker';
  $('#mode-worker').hidden = mode !== 'worker';
  $('#mode-direct').hidden = mode !== 'direct';
}
for (const r of document.querySelectorAll('input[name=mode]')) r.onchange = toggleMode;

$('#temp').oninput = e => { $('#temp-out').textContent = e.target.value; };

dlgSettings.addEventListener('close', () => {
  S.mode = document.querySelector('input[name=mode]:checked')?.value || 'worker';
  S.workerUrl = $('#worker-url').value.trim();
  setApiKey($('#api-key').value.trim());
  S.models = {
    fast: $('#m-fast').value.trim() || DEFAULTS.models.fast,
    good: $('#m-good').value.trim() || DEFAULTS.models.good,
    best: $('#m-best').value.trim() || DEFAULTS.models.best,
    utility: $('#m-utility').value.trim() || DEFAULTS.models.utility,
    ox: ($('#m-ox')?.value.trim()) || S.models.ox || DEFAULTS.models.ox,
  };
  S.temperature = parseFloat($('#temp').value);
  S.maxTokens = parseInt($('#maxtok').value, 10) || DEFAULTS.maxTokens;
  S.imageModel = $('#img-model').value.trim() || DEFAULTS.imageModel;
  S.imageSteps = Math.max(5, parseInt($('#img-steps').value, 10) || DEFAULTS.imageSteps);
  S.styleSuffix = $('#style-suffix').value.trim();
  S.styleSuffixScene = $('#style-suffix-scene').value.trim() || DEFAULTS.styleSuffixScene;
  S.autoPortrait = $('#auto-portrait').checked;
  saveSettings();
  fillModelSelect();
  renderLibraryIfVisible();
});

$('#btn-test').onclick = async () => {
  const out = $('#test-result');
  const saved = { mode: S.mode, workerUrl: S.workerUrl };
  S.mode = document.querySelector('input[name=mode]:checked')?.value || 'worker';
  S.workerUrl = $('#worker-url').value.trim();
  const tempKey = $('#api-key').value.trim();
  const realKey = apiKey();
  if (S.mode === 'direct' && tempKey) setApiKey(tempKey);

  out.className = 'hint';
  out.textContent = 'Sınanıyor…';
  try {
    const ids = await listModels();
    attachModelList(ids);
    out.className = 'hint ok';
    out.textContent = `Bağlantı sağlam. ${ids.length} model görünüyor.`;
  } catch (e) {
    out.className = 'hint warn';
    out.textContent = e.message;
  } finally {
    S.mode = saved.mode; S.workerUrl = saved.workerUrl;
    if (!tempKey) setApiKey(realKey);
  }
};

function attachModelList(ids) {
  let dl = document.getElementById('model-options');
  if (!dl) {
    dl = document.createElement('datalist');
    dl.id = 'model-options';
    document.body.append(dl);
  }
  dl.textContent = '';
  for (const id of ids) {
    const o = document.createElement('option');
    o.value = id;
    dl.append(o);
  }
  for (const sel of ['#m-fast', '#m-good', '#m-best', '#m-utility']) {
    $(sel).setAttribute('list', 'model-options');
  }
}

async function storageInfo() {
  const info = $('#storage-info');
  try {
    const est = await navigator.storage.estimate();
    const mb = n => (n / 1048576).toFixed(1) + ' MB';
    info.textContent = `Kullanılan alan: ${mb(est.usage || 0)} / ${mb(est.quota || 0)}`;
  } catch { info.textContent = ''; }
}

/* ───────────────────── 14. Dışa/İçe aktarma ─────────────────── */

const blobToB64 = blob => new Promise((res, rej) => {
  const fr = new FileReader();
  fr.onload = () => res(String(fr.result).split(',')[1]);
  fr.onerror = rej;
  fr.readAsDataURL(blob);
});

$('#btn-export').onclick = async () => {
  toast('Yedek hazırlanıyor…');
  const [worlds, sessions, images] = await Promise.all([all('worlds'), all('sessions'), all('images')]);
  const messages = await all('messages');
  const dump = {
    format: 'kanon/1', exportedAt: new Date().toISOString(),
    settings: { ...S }, worlds, sessions, messages,
    images: await Promise.all(images.map(async i => ({
      id: i.id, prompt: i.prompt, seed: i.seed, ts: i.ts,
      type: i.blob.type, b64: await blobToB64(i.blob),
    }))),
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(dump)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `kanon-yedek-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};

$('#btn-import').onclick = () => $('#file-input').click();

$('#file-input').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  e.target.value = '';
  if (!confirm('İçe aktarma, aynı kimlikli kayıtların üzerine yazar. Devam?')) return;
  try {
    const dump = JSON.parse(await file.text());
    if (dump.format !== 'kanon/1') throw new Error('Tanınmayan yedek biçimi.');
    for (const w of dump.worlds || []) await put('worlds', w);
    for (const s of dump.sessions || []) await put('sessions', s);
    for (const m of dump.messages || []) await put('messages', m);
    for (const i of dump.images || []) {
      const bin = atob(i.b64);
      const bytes = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
      await put('images', {
        id: i.id, prompt: i.prompt, seed: i.seed, ts: i.ts,
        blob: new Blob([bytes], { type: i.type || 'image/jpeg' }),
      });
    }
    if (dump.settings) { S = { ...S, ...dump.settings }; saveSettings(); }
    urlCache.clear();
    toast('İçe aktarıldı.');
    renderLibrary();
  } catch (err) {
    toast('Alınamadı: ' + err.message);
  }
};

/* ───────────────────── 15. Dünya düzenleyici ────────────────── */

const dlgWorld = $('#world-editor');
let editing = null;

function openWorldEditor(world) {
  editing = world || {
    id: uid(), name: '', tagline: '', premise: '', narratorStyle: '',
    openingScene: '', state: {}, lore: [],
  };
  $('#we-title').textContent = world ? 'Dünyayı düzenle' : 'Yeni dünya';
  $('#we-name').value = editing.name;
  $('#we-tagline').value = editing.tagline || '';
  $('#we-premise').value = editing.premise || '';
  $('#we-narrator').value = editing.narratorStyle || '';
  $('#we-opening').value = editing.openingScene || '';
  $('#we-state').value = JSON.stringify(editing.state || {}, null, 2);
  $('#we-lore').value = (editing.lore || [])
    .map(l => `${(l.keys || []).join(', ')} :: ${l.text}`).join('\n');
  $('#we-error').hidden = true;
  $('#we-delete').hidden = !world;
  dlgWorld.showModal();
}

$('#btn-new-world').onclick = () => openWorldEditor(null);

$('#we-save').onclick = async () => {
  const err = $('#we-error');
  let state;
  try { state = JSON.parse($('#we-state').value || '{}'); }
  catch (e) { err.hidden = false; err.textContent = 'Durum JSON hatalı: ' + e.message; return; }
  if (!$('#we-name').value.trim()) { err.hidden = false; err.textContent = 'Ad boş olamaz.'; return; }

  editing.name = $('#we-name').value.trim();
  editing.tagline = $('#we-tagline').value.trim();
  editing.premise = $('#we-premise').value.trim();
  editing.narratorStyle = $('#we-narrator').value.trim();
  editing.openingScene = $('#we-opening').value.trim();
  editing.state = state;
  editing.lore = $('#we-lore').value.split('\n').map(line => {
    const i = line.indexOf('::');
    if (i < 0) return null;
    return {
      keys: line.slice(0, i).split(',').map(s => s.trim()).filter(Boolean),
      text: line.slice(i + 2).trim(),
    };
  }).filter(l => l && l.keys.length && l.text);

  await put('worlds', editing);
  dlgWorld.close();
  renderLibrary();
  toast('Kaydedildi.');
};

$('#we-delete').onclick = async () => {
  if (!confirm(`"${editing.name}" dünyası silinsin mi? Kayıtlı oturumlar açılamaz olur.`)) return;
  await del('worlds', editing.id);
  dlgWorld.close();
  renderLibrary();
};

/* ───────────────────── 16. Tohum dünya ──────────────────────── */

const SEED_WORLD = {
  id: 'hunters',
  name: 'HUNTERS',
  tagline: "Avcı Birliği'nin çöküşünden bir hafta sonra",
  premise:
    'Kapılar açıldıktan sonra dünyayı canavarlardan koruyan tek yapı Avcı Birliği\'ydi. ' +
    'Bir hafta önce Birlik merkezi içeriden patladı; kayıtlar, rütbe dosyaları ve kapı ' +
    'haritaları yandı. Şimdi loncalar boşluğu paylaşıyor: Radiance düzeni savunuyor, ' +
    'Kara Liman kapı sektörlerini satıyor, kayıtsız avcılar tek başına iş alıyor. ' +
    'Oyuncu yıkıntının altından çıkmış bir avcı — kimliği dosyalarla birlikte yandı. ' +
    'Gücünün ne olduğunu ve rütbesini kendisi de bilmiyor.',
  narratorStyle:
    'Soğuk, ölçülü, gereksiz sıfat kullanmayan bir anlatıcı. Şiddet sonuçlarıyla ' +
    'anlatılır, tantanayla değil. NPC\'ler kendi çıkarını gözetir; kimse oyuncuya ' +
    'bedava yardım etmez. Gerilim bilgi eksikliğinden doğar.',
  openingScene:
    'Beton tozu ciğerlerine oturmuş halde uyanıyorsun. Üstünde Birlik merkezinin ' +
    'çökmüş üçüncü katı var; altında, kırık bir tarama masasının cam kasası.\n\n' +
    'Kolundaki künye eriyip deriye yapışmış. Numaranın son üç hanesi okunuyor: 118. ' +
    'Gerisi yok.\n\n' +
    '> [YAYIN — TÜM SEKTÖRLER] Radiance Loncası, Sektör A\'da arama yetkisini devraldı. ' +
    'Kayıtsız avcılar bölgeyi terk etsin.\n\n' +
    'Molozun ötesinde iki ses. Biri yaklaşıyor.',
  state: {
    saat: '07:42',
    mekan: 'Sektör A – Yıkık Birlik Merkezi',
    baglilik: 'Bağımsız',
    rutbe: { bilinen: false, sebep: 'dosya bozuk' },
    guc: { bilinen: false, sebep: 'henüz uyanmadı' },
    iliskiler: {},
  },
  lore: [
    { keys: ['radiance', 'lonca'], text: 'Radiance Loncası: Birlik sonrası en düzenli yapı. Rütbeyi kıyafetteki ışık şeridi sayısıyla gösterir. Kayıtsız avcıları "temizlenmesi gereken risk" sayar.' },
    { keys: ['kara liman', 'liman'], text: 'Kara Liman: kapı sektörlerinin haritasını satan kaçakçı ağı. Merkezi yok, temsilcisi vardır. Ödeme çekirdek taşıyla yapılır.' },
    { keys: ['kapı', 'gate', 'sektör'], text: 'Kapılar renkleriyle sınıflanır: gri (temiz), amber (aktif), kızıl (taşma). Kızıl kapı 12 saat içinde kapatılmazsa çevresindeki her şey içeri çekilir.' },
    { keys: ['çekirdek', 'çekirdek taşı'], text: 'Çekirdek taşı: öldürülen canavarın bıraktığı yoğunlaşmış enerji. Hem para birimi hem güç kaynağı. Taşıyan kişi kapılar tarafından kokusundan tanınır.' },
    { keys: ['künye', '118'], text: 'Künye numarası avcının kayıt sırasını verir. Üç haneli numara, Birlik\'in ilk bin avcısından biri olduğu anlamına gelir.' },
  ],
};

/* ── Kuyu: taşra korkusu. Kaynak tükenişi ve topluluk baskısı üstünden yürür. ── */
const WORLD_KUYU = {
  id: 'kuyu',
  name: 'KUYU',
  tagline: 'Susuz kalan köye su bulmaya geldin, kimse kuyudan söz etmiyor',
  premise:
    '1974, İç Anadolu. Devlet Su İşleri seni Kırkgöz köyüne sondaj için gönderdi. ' +
    'Köyün üç çeşmesi de iki yıldır kuru; ama köylüler susuzluktan ölmüyor, su bir ' +
    'yerden geliyor. Kimse nereden geldiğini söylemiyor. Köyün üst mahallesinde ' +
    'taşla örülmüş, ağzı kapatılmış bir kuyu var — muhtar oraya bakmanı istemiyor, ' +
    'sebebini de açıklamıyor. Akşam ezanından sonra kimse dışarı çıkmıyor. ' +
    'Oyuncu buraya inanmaya değil, ölçüm almaya geldi.',
  narratorStyle:
    'Ağır, sabırlı, taşra ritmi. Korku olaydan değil, söylenmeyen şeyden çıkar. ' +
    'Kimse doğrudan yalan söylemez, konuyu değiştirir. Doğaüstü olan asla ' +
    'açıklanmaz, yalnızca tutarlı davranır. Köylüler misafirperverdir ama ' +
    'misafirperverlik burada bir tür gözetimdir.',
  openingScene:
    'Kamyonet seni köy meydanında bıraktı, arkasından toz kalkmadı bile — yol o ' +
    'kadar kuru.\n\n' +
    'Çeşmenin yalağında toprak var, musluğun ağzı pasla kapanmış. Ama meydanın ' +
    'kenarındaki kavak yeşil. İki yıl susuz kalmış bir köyde kavak yeşil kalmaz.\n\n' +
    'Kahvenin önünde altı adam oturuyor. Hepsi seni izliyor, hiçbiri kalkmıyor.\n\n' +
    '> [DSİ TELSİZ — 07:20] Kırkgöz ekibi, ilk ölçümü akşam üstü geçin. ' +
    'Hava raporunda yağış yok, tekrar ediyorum yağış yok.\n\n' +
    'İçlerinden yaşlı olanı ayağa kalkıyor.',
  state: {
    gun: '1. gün',
    saat: '07:20',
    mekan: 'Kırkgöz — köy meydanı',
    guven: 'Yabancı',
    sondajVerisi: 'Ölçüm yok',
    kuyu: { bilinen: false, sebep: 'kimse söz etmiyor' },
    iliskiler: {},
  },
  lore: [
    { keys: ['kuyu', 'taş yığını'], text: 'Üst mahalledeki kuyu 1961\'de kapatıldı. Ağzına örülen taşlar köyün camisinden söküldü — bu ayrıntıyı yalnızca yaşlılar bilir ve konuşmaz.' },
    { keys: ['muhtar', 'sait'], text: 'Muhtar Sait Kırca: köyün en zengini, tek traktör onda. Kuyunun kapatıldığı yıl köye o döndü. Yabancıyı ağırlar ama gideceği günü sorar.' },
    { keys: ['su', 'çeşme', 'susuzluk'], text: 'Köyde su akşam ezanından sonra taşınır, sabah küpler dolu bulunur. Kimse taşırken görülmez. Sorarsan "Allah veriyor" derler.' },
    { keys: ['kavak', 'ağaç'], text: 'Meydandaki kavak ve üst mahalledeki üç dut ağacı yeşil. Hepsi kuyudan yüz adım ötede. Bahçelerdeki her şey kurudu.' },
    { keys: ['dsi', 'ölçüm', 'sondaj'], text: 'DSİ raporuna göre bölgede yeraltı suyu 180 metrede. Bu derinlikten elle su çekmek mümkün değil, motor gerekir. Köyde motor yok.' },
  ],
};

/* ── Divan: entrika. Sayısal itibar ve borç üstünden yürür. ── */
const WORLD_DIVAN = {
  id: 'divan',
  name: 'MÜREKKEP DİVANI',
  tagline: 'Sarayda kâtipsin; dün gece bir defter kayboldu',
  premise:
    'Payitahtta Divan-ı Hümayun\'un küçük kâtiplerindensin. Görevin sayı yazmak: ' +
    'kimin ne borcu var, hangi tımar kime gitti. Dün gece Defterhane\'den bir ' +
    'defter kayboldu — içinde son üç yılın taşra borçları vardı ve o borçların ' +
    'yarısı sarayın kendi adamlarına ait. Defteri en son senin gördüğünü ' +
    'söylüyorlar. Suç sabit değil, ama sarayda suçun sabit olması gerekmez; ' +
    'şüphenin sürmesi yeter. Üç gün sonra Divan toplanıyor.',
  narratorStyle:
    'Ölçülü, nazik, tehlikeyi kibarlıkla söyleyen bir üslup. Herkes birbirine ' +
    'saygıyla hitap eder, tehdit iltifatın içine gizlenir. Fiziksel şiddet nadir ' +
    'ama sonuçları kalıcıdır. Bilgi para gibi harcanır: bir kez verdiğin sır geri ' +
    'gelmez. Zaman gün ve namaz vakitleriyle ölçülür.',
  openingScene:
    'Defterhane\'nin rutubet kokusu sabahları daha ağır olur. Rafın üçüncü ' +
    'gözü boş — dün akşam kapatırken dolu olduğuna yemin edebilirsin, ama ' +
    'yeminin burada bir hükmü yok.\n\n' +
    'Kapıda ayak sesi. Reisülküttab\'ın adamı Nedim Efendi, elinde senin dün ' +
    'imzaladığın teslim pusulası. Pusulaya bakmıyor bile; bakması gerekmiyor.\n\n' +
    '**Nedim Efendi** | "Sabah şerifleriniz hayrolsun. Efendimiz sizi sormuşlar."\n\n' +
    '> [DİVAN TELLALI] Üç gün sonra Divan-ı Hümayun toplanacaktır. ' +
    'Taşra defterleri hazır edile.\n\n' +
    'Kapı açık duruyor. Kapatmadı.',
  state: {
    gun: '1. gün',
    vakit: 'Kuşluk',
    mekan: 'Defterhane',
    makam: 'Küçük kâtip',
    itibar: 'Zedelenmiş',
    borc: 'Yok',
    defter: { bilinen: false, sebep: 'kim aldı bilinmiyor' },
    iliskiler: {},
  },
  lore: [
    { keys: ['defter', 'taşra defteri'], text: 'Kaybolan defterde Rumeli\'nin üç sancağının borç kayıtları var. Borçluların arasında Reisülküttab\'ın damadı da geçiyor — bunu sarayda üç kişi bilir.' },
    { keys: ['nedim', 'nedim efendi'], text: 'Nedim Efendi: Reisülküttab\'ın gölgesi. Kimseye kızmaz, kimseyi affetmez. Rüşvet almaz ama iyilik biriktirir, iyiliği faiziyle ister.' },
    { keys: ['reisülküttab', 'reis'], text: 'Reisülküttab: Divan\'ın kalemini tutan adam. Sadrazamla arası soğuk. Defterin kaybı ona yararsa suçu kapatır, zarar verirse birine yıkar.' },
    { keys: ['divan', 'toplantı'], text: 'Divan üç gün sonra toplanıyor. O gün defterler eksiksiz sunulmazsa sorumluluk en alttaki kâtibe yıkılır. Bu, sarayda âdettendir.' },
    { keys: ['sadrazam'], text: 'Sadrazam yaşlı ve hasta; herkes ondan sonrasını hesaplıyor. Ona ulaşmanın tek yolu hekimbaşıdan geçer.' },
  ],
};

/* ── Yörünge 9: hayatta kalma. Tükenen sayaçlar üstünden yürür. ── */
const WORLD_YORUNGE = {
  id: 'yorunge9',
  name: 'YÖRÜNGE 9',
  tagline: 'İstasyonda uyanan tek kişisin; mürettebat listesinde adın yok',
  premise:
    'Yörünge 9, Satürn\'ün buz halkasında maden istasyonu. Kırk yedi kişilik ' +
    'mürettebattan uyandırılan tek kişi sensin ve uyandırma kaydında sebep ' +
    'yazmıyor. Diğer kapsüller dolu ama panelleri karartılmış. İstasyonun ana ' +
    'reaktörü kısıtlı güçte; oksijen üretimi yedek hatta düşmüş. Dünya ile ' +
    'bağlantı seksen dakika gecikmeli, yani konuşma değil mektup. ' +
    'Sistem sana "Teknisyen 12" diyor. Hafızanda böyle bir görev yok.',
  narratorStyle:
    'Kısa, teknik, soğuk cümleler. Makine sesleri ve sayılar anlatının parçası. ' +
    'Korku sessizlikten ve tükenen kaynaklardan gelir, canavardan değil. ' +
    'İstasyon yapay zekâsı kibar ama tam doğruyu söylemez; yalan söylemez, ' +
    'sorulmayanı da söylemez. Her eylem oksijen veya güç harcar.',
  openingScene:
    'Kapsül kapağı açıldığında ilk duyduğun şey fan değil, fanın olmayışı.\n\n' +
    'Soğuk. Nefesin buğu yapıyor — yani ısıtma da kısıtlı. Kapsülün camında ' +
    'kendi yüzünü görüyorsun, sağ şakağında yeni dikiş izi var. Hatırlamıyorsun.\n\n' +
    'Koridorda kırk altı kapsül daha. Hepsinin paneli karartılmış, yalnızca ' +
    'seninki yanıyordu.\n\n' +
    '> [İSTASYON — SESLİ BİLDİRİM] Günaydın Teknisyen 12. Uyandırma protokolü ' +
    'tamamlandı. Oksijen üretimi yedek hatta. Tavsiye: reaktör salonuna ilerleyin.\n\n' +
    'Ses tavandan geliyor, ama koridorun sonundaki hoparlör sökülmüş.',
  state: {
    saat: '00:14 (istasyon)',
    mekan: 'Uyanma koridoru B',
    oksijen: '%86',
    guc: 'Kısıtlı',
    kimlik: { bilinen: false, sebep: 'kayıtta yalnızca "Teknisyen 12" yazıyor' },
    iliskiler: {},
  },
  lore: [
    { keys: ['reaktör', 'güç'], text: 'Ana reaktör 14 gün önce kısıtlı moda alındı. Kısıtlama komutu istasyondan değil, Dünya\'dan geldi ve gönderen kimlik alanı boş.' },
    { keys: ['kapsül', 'mürettebat', 'uyku'], text: 'Kapsül panelleri karartıldığında içerideki kişi ya ölmüştür ya da uyandırma yetkisi kilitlenmiştir. İkisi dışarıdan aynı görünür.' },
    { keys: ['istasyon', 'yapay zeka', 'sesli bildirim'], text: 'İstasyon zekâsı ARDIÇ: sorulan soruya doğru cevap verir, sorulmayanı söylemez. "Bilmiyorum" demez, konuyu kapatır.' },
    { keys: ['oksijen', 'yedek hat'], text: 'Yedek oksijen hattı 40 kişilik değil, 4 kişiliktir. Kırk yedi kapsülün hepsi açılırsa hat altı saat dayanır.' },
    { keys: ['teknisyen 12', 'kimlik'], text: 'Mürettebat listesinde 12 numaralı teknisyen kaydı var ama isim alanı silinmiş. Silme işlemi uyandırmadan on dakika önce yapılmış.' },
  ],
};

/* ── Eren Yollar: D&D 5e şablon. Seviye, slot, envanter ve zar üstünden yürür. ── */
const WORLD_DND = {
  id: 'eren-yollar',
  name: 'EREN YOLLAR',
  tagline: 'Seviye 1, boş envanter, köy yakılıyor — at koştur',
  premise:
    'Klasik D&D 5e kampanyası. Oyuncu seviye 1 bir maceracı; ırk, sınıf, yetenek puanları ' +
    've başlangıç ekipmanı kendisi belirler. Dünya "Eren Yollar" — krallıklar arası ticaret ' +
    'yollarının kesiştiği, ejderhalar efsane sayılan, ama goblinoid askerler geceleri ' +
    'köyleri baskınlayan bir coğrafya. İlk sahne: yatağından uyanıyorsun, pencerenin ' +
    'dışından duman ve haykırış geliyor. Köy meydanında birileri ateş yakıyor.',
  narratorStyle:
    'D&D 5e kural setine yakın, "zar at" diyerek mekanik tetikleyen bir anlatıcı. ' +
    'HP, spell slot, envanter, Initiative sırası takip edilir. Crit 20/1 otomatik ' +
    'sonuçlar doğurur. NPC\'ler motivasyonlarıyla oynar, kutuplaşmaz. ' +
    'Seviye atlaması milestone ile ( hikaye olayında ) olur, XP saymaz. ' +
    'Savaş tahtası instead of theater-of-mind: pozisyon, kapak, mesafe önemli.',
  openingScene:
    'Tınak odun kokusu ve duman uyandırıyor. Pencerenin camı titriyor — dışarıda ' +
    'bir patlama, sonra kadın haykırışı, sonra gülme sesi: derin, buruk, goblinoid.\\n\\n' +
    'Yorganı fırlatıp ayağa kalkarsın. Eşyaların çuvalda bir köşede: zırh (varsa), ' +
    'silah, kelepçe, 50 feet ip, ateş çelik, 10 torches, rations (3 gün), waterskin.\\n\\n' +
    'Kapıya doğru koşarken elin otomatikmen nereye gidiyor?\\n\\n' +
    '> [INITIATIVE] Düşman henüz görünmedi ama sesler 가까워지고 있다.',
  state: {
    seviye: 1,
    irk: { bilinen: false, secim: 'bekliyor' },
    sinif: { bilinen: false, secim: 'bekliyor' },
    yetenekler: { STR: 0, DEX: 0, CON: 0, INT: 0, WIS: 0, CHA: 0 },
    hp: { max: 0, current: 0, temp: 0 },
    ac: 10,
    initiative: 0,
    speed: 30,
    spellSlots: { 1: { max: 0, used: 0 } },
    spellsKnown: [],
    inventory: ['Çuval', 'Ateş çeliği', '10 torches', 'Rations (3 gün)', 'Waterskin', '50 feet ip', 'Kelepçe'],
    coins: { pp: 0, gp: 0, sp: 0, cp: 0 },
    features: [],
    conditions: [],
    deathSaves: { success: 0, fail: 0 },
    shortRests: 2,
    longRests: 0,
    inspiration: false,
    proficiencyBonus: 2,
    skills: {},
    languages: ['Ortak', 'İrk dili'],
    notes: 'İrk ve sınıf seçilmedi; ilk kısa dinlenmede veya боя sırasında belirlenebilir.',
  },
  lore: [
    { keys: ['eren', 'yollar', 'ticaret'], text: 'Eren Yollar: Kuzey\'deki Demir Krallık ile Güney\'deki Kum Sultanlığı\'nı bağlayan eski yollar ağı. Orta noktada Serbest Şehirler Birliği yer alır — vergi yok, kanun az, fırsat çok.' },
    { keys: ['goblin', 'goblinoid', 'baskın'], text: 'Geceleri köyleri baskınlayan Kızıl Diş Goblin Kabilesi. Lideri "Çene Kıran" Grumak. Demirçiler ve çocuklar çalınır, hayvanlar kesilir. Askeri yardım Serbest Şehirlerden 3 gün.' },
    { keys: ['ejderha', 'ejder', 'efsane'], text: 'Ejderhalar 300 yıl önce "Büyük Uçuş"ta gökyüzüne çekildi, dönmedi. Şimdi sadece kemikler, hikayeler ve ejder kanı taşıyan az sayıdaki sorcerer kalmış. Ejder kanı: sorcerer kaynak, potion malzemesi, para birimi.' },
    { keys: ['serbest', 'şehirler', 'birliği'], text: 'Serbest Şehirler Birliği: 7 şehrin oluşturduğuゆる bir ittifak. Her şehir kendi yasasını koyar. Ortak para: "Kron" (gümüş), "Altın Kron" (altın). Ticaret serbest, hırsızlık ölüm cezası — ama kanıtlanmalı.' },
    { keys: ['seviye', 'level', 'xp', 'milestone'], text: 'Seviye atlaması milestone ile: büyük bir görev tamamlandığında, boss yenildiğinde, ya da hikayenin bir bölümü bittiğinde. XP sayılmaz. Seviye 2: 300 XP equivalent, Seviye 3: 900, Seviye 4: 2700...' },
    { keys: ['zırh', 'sır', 'armor'], text: 'Zırh tipleri: Light (Dex modu tam), Medium (Dex modu max +2), Heavy (Dex modu yok, Str 13/15 gerek). Kalkan +2 AC. Unarmored Defense (Monk/Barbarian) için zırh giyilmez.' },
    { keys: ['sihir', 'slot', 'spell'], text: 'Spell slotları uzun dinlenmede dolar. Ritual taglı büyüler slot harcamaz (10 dk ekstra). Concentration: hasar alındığında CON save (DC 10 veya hasarın yarısı, hangisi büyükse).' },
    { keys: ['kritik', 'crit', '20', '1'], text: 'Natural 20: auto hit, zarlar 2 kat. Natural 1: auto miss. Death save: 20 = 1 HP ile kalk, 1 = 2 fail. Advantage/Disadvantage: 2 zar at, yüksek/düşük al.' },
  ],
};

const SEED_WORLDS = [SEED_WORLD, WORLD_KUYU, WORLD_DIVAN, WORLD_YORUNGE, WORLD_DND];

/**
 * Hazır dünyaları ekler. Bir dünya bir kez tohumlandıysa bir daha eklenmez —
 * silersen geri gelmesin diye tohumlananların kimliği ayarlarda tutuluyor.
 */
async function seedWorlds() {
  const seeded = new Set(S.seededWorlds || []);
  const existing = new Set((await all('worlds')).map(w => w.id));
  for (const w of SEED_WORLDS) {
    if (!seeded.has(w.id) && !existing.has(w.id)) await put('worlds', w);
    seeded.add(w.id);
  }
  S.seededWorlds = [...seeded];
  saveSettings();
}

/* ───────────────────── 17. Açılış ───────────────────────────── */

async function boot() {
  fillModelSelect();
  autosize();
  try {
    await seedWorlds();
    await renderLibrary();
  } catch (e) {
    $('#session-list').append(el('div', 'notice', `<strong>Veri açılamadı.</strong> ${esc(e.message)}`));
  }
  if (!configured()) setTimeout(openSettings, 400);

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

boot();
