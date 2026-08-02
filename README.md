# Kanon

Tarayıcıda çalışan anlatı motoru. Build step yok, backend yok, veritabanı yok.
Düz `index.html` + tek `app.js` + `style.css`. Veri IndexedDB'de, telefonda ana
ekrana eklenince uygulama gibi açılır.

## Ne yapar

- **Akışlı anlatı** — model kelime kelime yazar, cevap ortasında durdurulabilir.
- **Durum motoru** — model her cevabın sonuna gizli bir `<<<STATE ... STATE>>>`
  bloğu koyar; uygulama bloğu söker, duruma işler, kalan metni gösterir. Saat,
  mekân, bağlılık, rütbe ve NPC ilişkileri böyle yürür. Açılan bir alan geri
  kapanmaz.
- **Bilgi kartı** — her mesajın altına o andaki durumun donmuş görüntüsü düşer.
  Geri kaydırınca durumun geçmişini görürsün.
- **Karakter tanıtım kartları** — sahneye ilk giren NPC için FLUX portresi
  üretir, kartı akışa düşürür. Aynı NPC ikinci kez tanıtılmaz.
- **Hafıza** — son 20 mesaj ham gider; öncesi 20 mesajda bir kronolojik olay
  listesine özetlenir ve system prompt'a eklenir.
- **Lore** — anahtar kelime eşleşince ilgili metin prompt'a enjekte edilir.
- **Dışa/içe aktarma** — her şey tek JSON dosyası (görseller dahil).

## Kurulu ortam

Worker yayında: `https://kanon.cryption.workers.dev` (uygulamada varsayılan olarak
gömülü, ayar girmeye gerek yok). NVIDIA anahtarı Worker secret'ında.

**Görsel modeli:** `black-forest-labs/flux.1-dev`, `steps: 8`.
`flux.1-schnell` uç noktası istekleri yanıtsız bırakıyor (bağlantı asılı kalıp
524 ile düşüyor), bu yüzden dev kullanılıyor. Uç nokta en az 5 adım istiyor.
İkisi de Ayarlar → Üretim altından değiştirilebilir.

## Sıfırdan kurulum

### 1. NVIDIA anahtarı

[build.nvidia.com](https://build.nvidia.com) → giriş yap → API key al (`nvapi-...`).
Ücretsiz, kart istemiyor.

### 2. Worker (zorunlu)

NVIDIA yalnızca `build.nvidia.com` origin'ine CORS izni veriyor — tarayıcı
doğrudan konuşamıyor. Araya bir Cloudflare Worker girer:

```bash
cd worker
npx wrangler login
npx wrangler secret put NVIDIA_API_KEY
npx wrangler deploy
```

Ayrıntı: [worker/README.md](worker/README.md). Anahtar Worker secret'ında durur,
tarayıcıya inmez.

### 3. Yayınlama

Repoyu GitHub'a at → **Settings → Pages → Deploy from a branch** → `main` / `root`.
Actions çalışmaz, dakika yenmez. Build adımı olmamasının sebebi budur.

Açılan adreste **Ayarlar**'a gir, Worker adresini yapıştır, "Bağlantıyı sına"ya bas.

### Yerelde denemek

`file://` ile açma — IndexedDB ve service worker orada çalışmaz. Bir sunucu yeter:

```bash
python3 -m http.server 8000
# http://localhost:8000
```

## Kullanım

- Kitaplıkta **HUNTERS** dünyası hazır gelir. Üstüne basınca yeni kayıt açılır.
- Başlıktaki açılır menüden model kademesi değişir (hızlı / iyi / en iyi) —
  kota dolduğunda ucuz kademeye düşmek tek kurtuluş yolu.
- Mesajın altındaki 🖼 o sahnenin görselini üretir (otomatik değil, isteğe bağlı).
- **+ Dünya ekle** ile kendi kurgunu tanımlarsın: başlangıç durumu JSON, lore
  satırları `anahtar1, anahtar2 :: metin` biçiminde.

## Ayarlar

| Alan | Not |
|---|---|
| Worker adresi | `https://kanon.hesabin.workers.dev` |
| Model kademeleri | Hızlı `openai/gpt-oss-120b` (9s) · İyi `openai/gpt-oss-120b` (9s, deepseek-v4-pro bozuk) · En iyi `z-ai/glm-5.2` (33s). "Bağlantıyı sına"dan sonra alanlar gerçek katalog listesini önerir |
| Görsel stil eki | Her görsel prompt'unun sonuna eklenir. Sonradan değiştirirsen eski portrelerle uyum bozulur |
| Sıcaklık | 0.85 iyi bir başlangıç; 1.1 üstü dağılmaya başlar |

## Sınırlar

- Veri yalnızca bu tarayıcıda. **Tarayıcı verisini temizlersen her şey gider** —
  düzenli olarak Ayarlar → Dışa aktar.
- Doğrudan NVIDIA modu ayarlarda duruyor ama normal tarayıcıda CORS yüzünden
  çalışmaz; yalnızca CORS'u kapalı bir tarayıcı/uzantı arkasında işe yarar.
- Model kimlikleri zamanla değişir; katalogdan düşen bir kimlik 404 verir,
  Ayarlar'dan güncelle.

## Dosyalar

```
index.html      arayüz iskeleti
style.css       mürekkep ve altın varak
app.js          her şey: db, api, durum motoru, çizim
sw.js           kabuk önbelleği (çevrimdışı açılış)
test-cors.html  bağlantı sınama sayfası
worker/         Cloudflare proxy
tools/          ikon üretici (node tools/make-icons.js)
```
