# Kanon proxy — kurulum

NVIDIA tarayıcıdan gelen isteklere CORS izni vermiyor (yalnızca `build.nvidia.com`
origin'ine açık). Bu Worker araya girer, anahtarı ekler, akışı olduğu gibi geçirir.
Anahtar Worker secret'ında durur — tarayıcıya ve repoya hiç girmez.

Cloudflare ücretsiz katmanı: kart istemez, günde 100.000 istek.

## Kurulum (5 dakika)

Bilgisayarda veya Termux'ta, `worker/` klasörünün içinde:

```bash
npx wrangler login                    # tarayıcıda Cloudflare hesabını onayla
npx wrangler secret put NVIDIA_API_KEY   # nvapi-... anahtarını yapıştır
npx wrangler deploy
```

Çıktıda `https://kanon.<hesabın>.workers.dev` adresi görünür. Bunu uygulamanın
**Ayarlar → Worker adresi** alanına yapıştır ve "Bağlantıyı sına"ya bas.

## Panelden kurmak istersen

Cloudflare paneli → Workers & Pages → Create → Create Worker → `index.js`
içeriğini editöre yapıştır → Deploy. Sonra Settings → Variables and Secrets →
`NVIDIA_API_KEY` adında **secret** ekle.

## Sınama

```bash
curl https://kanon.<hesabın>.workers.dev/health
# {"ok":true,"service":"kanon-proxy","keySet":true}
```

`keySet: false` görüyorsan secret eklenmemiş demektir.

## Worker'ı kendine kilitle (önerilir)

Adres tahmin edilirse başkası da anahtarını harcayabilir. `wrangler.toml`
içindeki `ALLOWED_ORIGINS` satırını aç ve kendi Pages adresini yaz:

```toml
[vars]
ALLOWED_ORIGINS = "https://KULLANICI.github.io"
```

Sonra `npx wrangler deploy`. Tanımlıysa başka origin'den gelen ve hiç `Origin`
göndermeyen istekler 403 alır; `/health` herkese açık kalır.

Bu bir kimlik doğrulama değildir: tarayıcı dışı bir program `Origin` başlığını
taklit edebilir. NVIDIA panelindeki kullanımı ara sıra kontrol et; beklemediğin
bir artış görürsen anahtarı yenile.

## Yollar

| Yol | Hedef |
|---|---|
| `POST /v1/chat/completions` | `integrate.api.nvidia.com` (akışlı) |
| `GET /v1/models` | `integrate.api.nvidia.com` |
| `POST /v1/genai/...` | `ai.api.nvidia.com` (FLUX — `flux.1-dev`) |
| `GET /health` | Worker'ın kendi durumu |
