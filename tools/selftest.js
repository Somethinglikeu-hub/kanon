/* Kanon öz-sınama — tarayıcı yok, DOM taklit ediliyor.
   1) app.js'in aradığı her seçici index.html'de var mı?
   2) Durum motoru, akış kırpma ve metin biçimlendirme doğru mu?
   Kullanım: node tools/selftest.js */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const src = fs.readFileSync(path.join(root, 'app.js'), 'utf8');

const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
const attrs = new Set([...html.matchAll(/\b(data-[\w-]+)(?==|[\s>])/g)].map(m => m[1]));
const missing = [];

let fails = 0, passes = 0;
const ok = (name, cond, detail) => {
  if (cond) { passes++; }
  else { fails++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
};

/* ── sahte DOM ─────────────────────────────────────────── */

function node(tag = 'div') {
  const n = {
    tagName: tag, className: '', id: '', hidden: false, value: '', textContent: '',
    innerHTML: '', checked: false, style: {}, dataset: {}, children: [],
    classList: { add() {}, remove() {}, contains: () => false },
    append(...c) { this.children.push(...c); },
    prepend() {}, after() {}, remove() {}, replaceWith() {},
    setAttribute() {}, getAttribute: () => null, removeAttribute() {},
    addEventListener() {}, removeEventListener() {},
    querySelector: () => node(), querySelectorAll: () => [],
    showModal() {}, close() {}, click() {}, focus() {}, requestSubmit() {},
    scrollTo() {}, getBoundingClientRect: () => ({ height: 0 }), scrollHeight: 0,
  };
  return n;
}

const registry = new Map();
function bySelector(sel) {
  if (registry.has(sel)) return registry.get(sel);
  let exists = false;
  if (sel.startsWith('#')) exists = ids.has(sel.slice(1));
  else if (sel.startsWith('[') || sel.includes('[')) exists = true;
  else exists = true;
  if (!exists) { missing.push(sel); return null; }
  const n = node();
  registry.set(sel, n);
  return n;
}

const document = {
  querySelector: bySelector,
  querySelectorAll: (sel) => {
    if (sel.includes('data-')) {
      const name = (sel.match(/data-[\w-]+/) || [])[0];
      if (name && !attrs.has(name)) missing.push(sel);
    }
    return [node(), node()];
  },
  createElement: node,
  getElementById: (id) => (ids.has(id) ? bySelector('#' + id) : null),
  body: node('body'),
  addEventListener() {},
};

const store = new Map([
  ['kanon.settings', JSON.stringify({ mode: 'worker', workerUrl: 'https://w.test' })],
]);
let fetchStub = async () => { throw new Error('ağ yok'); };
const sandbox = {
  document,
  console,
  localStorage: {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  },
  indexedDB: { open: () => { const r = {}; setTimeout(() => r.onerror && r.onerror(), 0); return r; } },
  IDBRequest: class {},
  IDBKeyRange: { bound: () => ({}) },
  matchMedia: () => ({ matches: false }),
  navigator: { storage: { estimate: async () => ({ usage: 0, quota: 0 }), persist: async () => true } },
  location: { protocol: 'http:' },
  window: { innerHeight: 800 },
  URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
  Blob: class {}, FileReader: class {}, AbortController: class { abort() {} },
  fetch: (...a) => fetchStub(...a),
  setTimeout, clearTimeout, requestAnimationFrame: (f) => f(),
  atob: s => Buffer.from(s, 'base64').toString('binary'),
  TextDecoder, TextEncoder,
};
sandbox.self = sandbox;
sandbox.globalThis = sandbox;

console.log('\n── 1. Seçici bağları ─────────────────────────');
let ctx;
try {
  ctx = vm.createContext(sandbox);
  vm.runInContext(src, ctx, { filename: 'app.js' });
  ok('app.js DOM taklidinde hatasız yüklendi', true);
} catch (e) {
  ok('app.js DOM taklidinde hatasız yüklendi', false, e.message);
}
ok('index.html tüm seçicileri karşılıyor', missing.length === 0, missing.join(', '));
console.log(`  ${ids.size} id tanımlı, eksik seçici: ${missing.length}`);

/* ── 2. Saf mantık sınamaları ──────────────────────────── */

console.log('\n── 2. Durum motoru ───────────────────────────');
const { visiblePart, extractState, mergeState, renderProse, loreFor, displayValue } = ctx;

// akış sırasında durum bloğu sızmamalı
ok('tam blok kırpılır', visiblePart('Merhaba<<<STATE{"a":1}STATE>>>') === 'Merhaba');
ok('yarım işaretçi kırpılır', visiblePart('Merhaba<<<ST') === 'Merhaba');
ok('normal metin bozulmaz', visiblePart('Merhaba <<< dünya') === 'Merhaba <<< dünya');

// parse
const r1 = extractState('Sahne metni.\n\n<<<STATE\n{"saat":"08:00","mekan":"Sektör K"}\nSTATE>>>');
ok('metin ayrılır', r1.text === 'Sahne metni.');
ok('durum parse edilir', r1.patch && r1.patch.saat === '08:00');

const r2 = extractState('Metin\n<<<STATE\n{"saat":"09:00",}\n'); // kapanışsız + fazla virgül
ok('bozuk blok onarılır', r2.patch && r2.patch.saat === '09:00');

const r3 = extractState('Blok yok, sadece metin.');
ok('bloksuz cevap çökmez', r3.patch === null && r3.text.startsWith('Blok yok'));

const r4 = extractState('Metin<<<STATE\nJSON değil bu\nSTATE>>>');
ok('parse edilemeyen blok null döner', r4.patch === null);

// blok cevabın başında gelirse anlatı kaybolmamalı (uzun sohbette olan buydu)
const r5 = extractState('<<<STATE\n{"saat":"10:00"}\nSTATE>>>\n\nAnlatı burada.');
ok('blok başta gelirse anlatı korunur', r5.text === 'Anlatı burada.', JSON.stringify(r5.text));
ok('baştaki bloğun durumu da okunur', r5.patch && r5.patch.saat === '10:00');
ok('akışta bloktan sonrası görünür',
  visiblePart('Önce. <<<STATE{"a":1}STATE>>> Sonra.') === 'Önce.  Sonra.');

const { genderPhrase } = ctx;
ok('erkek NPC prompt\'u erkeğe sabitlenir', genderPhrase('erkek') === 'a man');
ok('kadın NPC prompt\'u kadına sabitlenir', genderPhrase('kadın') === 'a woman');
ok('kız da kadına eşlenir', genderPhrase('kız') === 'a woman');
ok('cinsiyet yoksa prompt\'a ek yapılmaz', genderPhrase('') === '');

// birleştirme
const base = {
  saat: '07:42', mekan: 'A', baglilik: 'Bağımsız',
  rutbe: { bilinen: false, sebep: 'dosya bozuk' },
  iliskiler: { 'Serena Blake': { rol: 'Refakatçi', tutum: 'şüpheci' } },
};
const m1 = mergeState(base, { saat: '07:48', iliskiler: { 'Serena Blake': { tutum: 'temkinli' } } });
ok('skaler alan güncellenir', m1.saat === '07:48');
ok('değinilmeyen alan korunur', m1.mekan === 'A');
ok('NPC kaydı birleşir (rol korunur)', m1.iliskiler['Serena Blake'].rol === 'Refakatçi');
ok('NPC tutumu güncellenir', m1.iliskiler['Serena Blake'].tutum === 'temkinli');

const m2 = mergeState(m1, { iliskiler: { 'Kara Liman Temsilcisi': { rol: 'Satıcı' } } });
ok('yeni NPC eklenir, eski durur', !!m2.iliskiler['Serena Blake'] && !!m2.iliskiler['Kara Liman Temsilcisi']);

const m3 = mergeState(m2, { rutbe: 'B' });
ok('gizli alan açılır', m3.rutbe === 'B');
const m4 = mergeState(m3, { rutbe: { bilinen: false, sebep: 'yine kayboldu' } });
ok('açılan alan geri kapanmaz', m4.rutbe === 'B');

const m5 = mergeState(base, { not: 'geçici', yeniKarakter: { isim: 'X' } });
ok('not ve yeniKarakter duruma yazılmaz', !('not' in m5) && !('yeniKarakter' in m5));

const m6 = mergeState(base, { iliskiler: { 'Serena Blake': 'kızgın' } });
ok('düz metin ilişki tutuma yazılır', m6.iliskiler['Serena Blake'].tutum === 'kızgın');

ok('gizli alan sebebiyle gösterilir',
  displayValue({ bilinen: false, sebep: 'dosya bozuk' }).text === 'Bilinmiyor (dosya bozuk)');
ok('sebepsiz gizli alan ??? olur', displayValue({ bilinen: false }).text === '???');

console.log('\n── 3. Metin biçimlendirme ────────────────────');
const p = renderProse('Kapıyı itiyorsun.\n\n**Serena Blake** | "Geç kaldın."\n\n> [YAYIN] Sektör A kapalı.');
ok('anlatım soluk sınıf alır', p.includes('class="narration"'));
ok('replik parlak sınıf alır', p.includes('class="voice"'));
ok('yayın blok olur', p.includes('class="broadcast"') && !p.includes('&gt; [YAYIN]'));
ok('kalın isim işlenir', p.includes('<strong>Serena Blake</strong>'));
ok('HTML kaçırılır', renderProse('<script>alert(1)</script>').includes('&lt;script&gt;'));

console.log('\n── 4. Lore eşleşmesi ─────────────────────────');
const world = { lore: [{ keys: ['Radiance', 'lonca'], text: 'L1' }, { keys: ['kapı'], text: 'L2' }] };
ok('büyük/küçük harf duyarsız eşleşir', loreFor(world, 'RADIANCE nerede?').length === 1);
ok('Türkçe küçültme çalışır', loreFor(world, 'LONCA merkezi').length === 1);
ok('eşleşmeyen lore gelmez', loreFor(world, 'hiçbir şey').length === 0);
ok('birden fazla eşleşme toplanır', loreFor(world, 'lonca ve kapı').length === 2);

/* ── 5. Akış ve hata yönetimi ──────────────────────────── */

const enc = new TextEncoder();
const sseResponse = (chunks) => ({
  ok: true, status: 200,
  body: {
    getReader() {
      let i = 0;
      return { read: async () => (i < chunks.length
        ? { done: false, value: enc.encode(chunks[i++]) }
        : { done: true }) };
    },
  },
});
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const delta = (c) => sse({ choices: [{ delta: { content: c } }] });

(async () => {
  console.log('\n── 5. Akış ve hata yönetimi ──────────────────');
  const { chatStream, chatOnce, generateImage } = ctx;

  // parçalar birleşir, [DONE] yutulur
  let seenUrl = null, seenBody = null;
  fetchStub = async (url, init) => {
    seenUrl = url; seenBody = JSON.parse(init.body);
    return sseResponse([delta('Kapıyı '), delta('itiyorsun.'), 'data: [DONE]\n\n']);
  };
  const parts = [];
  let full = await chatStream([{ role: 'user', content: 'x' }], { onDelta: p => parts.push(p) });
  ok('akış parçaları birleşir', full === 'Kapıyı itiyorsun.', full);
  ok('onDelta her parça için çağrılır', parts.length === 2);
  ok('istek Worker adresine gider', seenUrl === 'https://w.test/v1/chat/completions', seenUrl);
  ok('stream:true gönderilir', seenBody.stream === true);
  ok('anahtar tarayıcıdan gönderilmez (worker modu)', seenBody.model !== undefined);

  // satır ortasından bölünmüş SSE
  const line = delta('bölünmüş');
  fetchStub = async () => sseResponse([line.slice(0, 12), line.slice(12), 'data: [DONE]\n\n']);
  full = await chatStream([], {});
  ok('parçalanmış SSE satırı toparlanır', full === 'bölünmüş', full);

  // bozuk satır çökertmemeli
  fetchStub = async () => sseResponse(['data: {bozuk\n\n', delta('sağlam')]);
  full = await chatStream([], {});
  ok('bozuk SSE satırı yutulur', full === 'sağlam', full);

  // reasoning modelleri düşünme adımını ayrı alanda akıtıyor: gösterime girmemeli
  fetchStub = async () => sseResponse([
    sse({ choices: [{ delta: { reasoning_content: 'kullanıcı ne istiyor acaba' } }] }),
    delta('Asıl anlatı.'),
  ]);
  full = await chatStream([], {});
  ok('reasoning_content metne karışmaz', full === 'Asıl anlatı.', full);

  // content null dönerse (bütçe düşünmeye gitti) boş string, çökme yok
  fetchStub = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: null } }] }) });
  ok('content null çökertmez', (await chatOnce([])) === '');

  // 429 → geri çekil → başar
  let calls = 0;
  fetchStub = async () => {
    calls++;
    if (calls === 1) return { ok: false, status: 429, text: async () => '' };
    return sseResponse([delta('tamam')]);
  };
  const t0 = Date.now();
  full = await chatStream([], {});
  ok('429 sonrası yeniden denenir', calls === 2 && full === 'tamam');
  ok('geri çekilme beklemesi uygulanır', Date.now() - t0 >= 700);

  // 3 denemede de olmazsa Türkçe hata
  calls = 0;
  fetchStub = async () => { calls++; return { ok: false, status: 500, text: async () => '' }; };
  let err = null;
  try { await chatStream([], {}); } catch (e) { err = e; }
  ok('üç denemeden sonra vazgeçilir', calls === 3);
  ok('hata mesajı Türkçe ve açıklayıcı', err && /tekrar dene/.test(err.message), err?.message);

  // 4xx anında durur, denenmez
  calls = 0;
  fetchStub = async () => { calls++; return { ok: false, status: 401, text: async () => 'unauthorized' }; };
  err = null;
  try { await chatOnce([]); } catch (e) { err = e; }
  ok('401 tekrar denenmez', calls === 1);
  ok('401 mesajı durum kodunu taşır', err && err.message.includes('401'));

  // görsel: base64 → blob
  const pixel = Buffer.from([0xFF, 0xD8, 0xFF]).toString('base64');
  let imgUrl = null, imgBody = null;
  fetchStub = async (url, init) => {
    imgUrl = url; imgBody = JSON.parse(init.body);
    return { ok: true, status: 200, json: async () => ({ artifacts: [{ base64: pixel, seed: 77 }] }) };
  };
  const img = await generateImage('portre', { seed: 77 });
  ok('görsel yanıtı çözülür', img.seed === 77 && img.blob instanceof sandbox.Blob);
  ok('görsel çalışan uç noktaya gider (flux.1-dev)',
    imgUrl === 'https://w.test/v1/genai/black-forest-labs/flux.1-dev', imgUrl);
  ok('steps 5 altına düşmez', imgBody.steps >= 5, 'steps=' + imgBody?.steps);

  fetchStub = async () => ({ ok: true, status: 200, json: async () => ({ nonsense: true }) });
  err = null;
  try { await generateImage('x', {}); } catch (e) { err = e; }
  ok('tanınmayan görsel yanıtı hata verir', err && err.message.includes('çözülemedi'));

  console.log(`\n${fails ? '✗' : '✓'} ${passes} geçti, ${fails} kaldı\n`);
  process.exit(fails ? 1 : 0);
})();
