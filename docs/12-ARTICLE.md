# 12 — Catatan Engineering: Merancang API E-Commerce Transaksional & Benchmark Adil Multi-Runtime (`Bun/ElysiaJS`, `FastAPI`, `Rust/Axum`)

Sebagian besar *benchmark* backend di internet hanya menguji endpoint `GET /ping` atau `Hello World`. Angka throughput mentah seperti itu jarang membantu saat kita harus membangun sistem *e-commerce* nyata yang memuat auth JWT, idempotensi *checkout*, penguncian stok konkuren di MySQL, pencatatan *outbox* transaksional, *rate limit* terdistribusi, antrean *background worker*, serta observabilitas produksi.

Artikel ini merangkum arsitektur `ecommerce-api-benchmark`, kompromi desain (*engineering trade-offs*), metodologi **Benchmark Dua Jalur (Track A & Track B)**, hasil terukur terbaru pada baseline [`benchmarks/results/2026-12-08T045012Z/`](../benchmarks/results/2026-12-08T045012Z/SUMMARY.md), serta batas validitas yang kami catat secara transparan di [`benchmarks/FAIRNESS.md`](../benchmarks/FAIRNESS.md).

---

## 1. Mengapa API Ini Dibangun dengan Desain Transaksional Ketat

Backend produksi utama (`apps/api-elysia`, dibangun di atas **Bun + TypeScript + ElysiaJS + Drizzle ORM + MySQL 8.4 + Redis 7 + MinIO**) tidak dioptimalkan untuk memanipulasi skor *microbenchmark*, melainkan untuk menjaga kebenaran data di bawah konkurensi tinggi:

1. **Integritas Stok & Pencegahan *Overselling* (`SELECT ... FOR UPDATE`)**  
   Setiap *checkout* mengunci baris produk (`products`) dalam transaksi MySQL `InnoDB` dengan pengurutan ID produk secara menaik (*ascending product ID locking*). Pengurutan kunci ini mencegah *deadlock* ketika dua transaksi membeli kombinasi produk yang saling bersilangan.
2. **Idempotensi *Checkout* dengan Hash Kanonik (`SHA-256`)**  
   Klien wajib menyertakan `Idempotency-Key`. Permintaan duplikat dengan *payload* identik mengembalikan respons tersimpan tanpa mengurangi stok ulang, sedangkan *key* yang sama dengan *payload* berbeda ditolak dengan status `409`.
3. **Kenaikan Harga & Pajak Berbasis Integer (*Half-Up 2% Tax*)**  
   Seluruh perhitungan uang menggunakan integer IDR (tanpa `float`) dan aturan pembulatan *half-up* yang konsisten lintas implementasi Bun, Python, dan Rust.
4. ***Transactional Outbox* + BullMQ Worker**  
   Event email dan pasca-*order* ditulis ke tabel `outbox_events` di dalam transaksi DB yang sama dengan pembuatan *order* atau konfirmasi pembayaran. Proses `worker` terpisah menyalurkan event ke antrean BullMQ Redis dengan *exponential backoff* dan perlindungan *Dead Letter Queue* (DLQ), sehingga *commit* DB tidak pernah terputus dari pengiriman event.
5. **Keamanan & Kompensasi Pembayaran**  
   Pembayaran mendukung adapter `mock` dan `stripe` (verifikasi *raw body* webhook `Stripe-Signature`). Apabila inisialisasi sesi pembayaran gagal setelah reservasi stok, API menjalankan pembatalan kompensatif untuk mengembalikan stok dan `sold_count`.
6. **Guard Keamanan Produksi & Enkapsulasi Observabilitas**  
   Bypass header `X-Benchmark-User` ditolak jika `BENCHMARK_MODE=false`, dan aplikasi menolak menyala apabila `NODE_ENV=production` digabungkan dengan `BENCHMARK_MODE=true`. Di produksi, Caddy memblokir akses publik ke `/metrics` dengan `404` sementara Prometheus dan Grafana hanya mengikat ke `127.0.0.1`.

---

## 2. Mengapa Harus Track A dan Track B?

Membandingkan server minimalis berisi 3 endpoint secara langsung melawan API produksi lengkap berisi auth JWT, validasi skema kompleks, *rate limiter* Redis, dan *structured logging* akan menciptakan bias apel-dengan-jeruk. Oleh karena itu protokol [`docs/09-BENCHMARK.md`](./09-BENCHMARK.md) memisahkan pengukuran ke dalam dua jalur:

- **Track A (*Apple-to-Apple Runtime Comparator*):**  
  Tiga implementasi dengan cakupan tepat sama (hanya 3 endpoint inti: `/health`, list produk, dan transaksi *checkout* atomik, semuanya terhubung ke MySQL 8.4 + Redis yang sama dengan ukuran *connection pool* identik `10`):
  - `benchmarks/api-elysia-raw` — **Bun + ElysiaJS + `mysql2/promise`** (`938` LoC)
  - `benchmarks/api-fastapi` — **Python + FastAPI + Granian ASGI + SQLAlchemy Async / `asyncmy`** (`836` LoC)
  - `benchmarks/api-rust-axum` — **Rust + Axum + SQLx MySQL** (`1,239` LoC)
  Ketiganya sengaja menonaktifkan auth JWT, *rate limiter*, caching Redis, tracing, dan *access log* agar selisih performa benar-benar mencerminkan runtime, driver MySQL, dan model konkurensi.
- **Track B (*Production Overhead Measurement*):**  
  Aplikasi produksi penuh `apps/api-elysia` (`13,547` LoC) dijalankan dalam dua mode baca:
  - `elysia-prod-warm`: Redis cache hangat + seluruh middleware produksi aktif.
  - `elysia-prod-cold`: Redis cache kosong (*miss* langsung ke MySQL) + middleware produksi aktif.

Dengan membandingkan **Track A vs Track B** sekaligus, kita bisa mengukur *seberapa besar* pajak latensi dan CPU yang dibayar demi fitur produksi (validasi, auth JWT, *rate limiting*, *outbox*, observabilitas).

---

## 3. Lingkungan & Kalibrasi Pengujian (`2026-12-08`)

Seluruh angka di artikel ini berasal dari run baseline commit `5742daa` pada [`benchmarks/results/2026-12-08T045012Z/SUMMARY.md`](../benchmarks/results/2026-12-08T045012Z/SUMMARY.md):

- **Topologi & Perangkat Keras:** `co-located`, 8 vCPU (`AMD Ryzen 3 7320U with Radeon Graphics`), RAM `7.0 GiB`, Docker `29.8.2`.
- **Kuota Kontainer Seragam:** Aplikasi `2.0 CPU / 1g` (masing-masing **hanya 1 kontainer & 1 proses**), MySQL 8.4 `1.5 CPU / 2g` (`innodb_buffer_pool_size=512M`, `max_connections=100`, ukuran pool DB `10` untuk semua app), Redis 7 `0.25 CPU / 256m`, `grafana/k6:0.54.0` `1.0 CPU`.
- **Protokol Adil:** Satu aplikasi berjalan pada satu waktu (isolasi profil Compose), urutan aplikasi diacak deterministik (`seed: 1409082569`), tiap skenario menjalani `20s` *warmup* (tidak dihitung), **`3 × 60s` run terukur**, dan `20s` *cooldown*. Sebelum tiap run *write/hot*, `./benchmarks/seed/reset.sh` mengosongkan tabel transaksi, memulihkan stok produk `1..100`, membersihkan Redis, dan menjalankan `ANALYZE TABLE`.
- **Tarif Kalibrasi (`api-elysia-raw`):** Health `1,694 req/s`, Read `855 req/s`, Write & Hot-Row `200 req/s`.

---

## 4. Hasil Terukur di Empat Skenario

### A. Framework `/health` Baseline (`1,694 req/s`)

| Aplikasi | Jalur | RPS Median (Min–Max) | p50 | p95 | p99 | Error % | CPU % | Peak RAM |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `rust-axum` | A | `1694.00` (1693.37–1694.01) | `0.21ms` | `0.38ms` | `8.13ms` | `0.00%` | `13.6%` | `8.5 MB` |
| `elysia-prod-warm` | B | `1693.84` (1693.50–1693.99) | `0.34ms` | `0.79ms` | `13.57ms` | `0.00%` | `49.7%` | `93.5 MB` |
| `fastapi` | A | `1693.99` (1693.97–1693.99) | `0.46ms` | `0.86ms` | `7.88ms` | `0.00%` | `66.7%` | `86.7 MB` |
| `elysia-raw` | A | `1621.53` (1615.89–1626.74) | `0.40ms` | `7.54ms` | `202.61ms` | `0.00%` | `16.1%` | `22.9 MB` |

**Analisis:** Rust/Axum paling hemat sumber daya dengan `13.6%` CPU dan `8.5 MB` RAM untuk melayani beban penuh `1,694 req/s`. Granian + FastAPI tetap memenuhi target rate `1,694 req/s` pada respons JSON ringan tanpa I/O DB, tetapi memakan `66.7%` CPU (hampir `5×` CPU Axum).

### B. Product List Read (`855 req/s`)

| Aplikasi | Jalur | RPS Median (Min–Max) | p50 | p95 | p99 | Error % | CPU % | Peak RAM | Image | Cold Start |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `rust-axum` | A | `854.98` (854.98–855.00) | `0.73ms` | `0.99ms` | `21.93ms` | `0.00%` | `36.6%` | `7.9 MB` | `134.0 MB` | `963 ms` |
| `elysia-raw` | A | `855.00` (854.99–855.00) | `0.78ms` | `1.08ms` | `14.81ms` | `0.00%` | `34.4%` | `38.0 MB` | `412.8 MB` | `1065 ms` |
| `fastapi` | A | `335.33` (333.26–336.32) | `2.15s` | `10.74s` | `60.00s` | `0.04%` | `104.8%` | `158.6 MB` | `299.6 MB` | `2002 ms` |
| `elysia-prod-warm` | B | `854.99` (854.99–855.00) | `0.85ms` | `2.18ms` | `75.70ms` | `0.00%` | `66.3%` | `104.1 MB` | `413.6 MB` | `1375 ms` |
| `elysia-prod-cold` | B | `854.99` (854.13–854.99) | `0.86ms` | `2.20ms` | `74.09ms` | `0.00%` | `67.5%` | `123.1 MB` | `413.6 MB` | `1362 ms` |

**Analisis:**
1. **`rust-axum` dan `elysia-raw` seimbang di puncak:** Keduanya menembus `855 req/s` dengan `p95 ~1 ms` dan pemakaian CPU di bawah `37%`. `rust-axum` unggul telak pada jejak memori (`7.9 MB` vs `38.0 MB`) dan ukuran image (`134.0 MB` vs `412.8 MB`).
2. **`fastapi` (`1` worker `--workers 1`) mengalami saturasi:** Di rate `855 req/s`, `fastapi` mentok pada `335.33 RPS` (`p50 2.15s`, `p95 10.74s`, `error 0.04%`, `CPU 104.8%`). Satu proses worker Python/ASGI mencapai titik jenuh *serialisasi Pydantic/JSON + ORM/driver* jauh lebih cepat dibanding Bun dan Tokio.
3. **Biaya Track B sangat terukur:** `elysia-prod` tetap mencapai penuh `854.99 RPS` dengan kenaikan `p95` hanya sekitar `+1.1 ms` (`1.08ms -> 2.18ms`), sementara CPU naik dari `34.4%` ke `66.3%` (`warm`) / `67.5%` (`cold`) karena validasi auth, header keamanan, *rate limit* Redis, dan Drizzle ORM.

### C. Distributed Order Checkout (`200 req/s`)

| Aplikasi | Jalur | RPS Median (Min–Max) | p50 | p95 | p99 | Error % | CPU % | Peak RAM |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `elysia-raw` | A | `200.00` (200.00–200.00) | `4.12ms` | `5.77ms` | `61.40ms` | `0.00%` | `22.0%` | `39.1 MB` |
| `rust-axum` | A | `200.00` (200.00–200.00) | `4.44ms` | `7.36ms` | `62.68ms` | `0.00%` | `19.8%` | `9.7 MB` |
| `elysia-prod-warm` | B | `199.98` (199.98–199.98) | `10.67ms` | `23.70ms` | `112.67ms` | `0.00%` | `72.2%` | `126.9 MB` |
| `fastapi` | A | `179.73` (179.29–179.85) | `1.52s` | `5.62s` | `14.68s` | `0.00%` | `123.5%` | `132.0 MB` |

**Analisis:** Pada transaksi terdistribusi di banyak SKU, bottleneck utama berada pada *round-trip* transaksi `InnoDB` sehingga `elysia-raw` dan `rust-axum` nyaris identik (`p50 4.12ms` vs `4.44ms`, `~20%` CPU). `elysia-prod-warm` membayar pajak transaksi produksi penuh (`idempotency + JWT verify + rate-limit + outbox`) sebesar `~6.5 ms` pada `p50` (`10.67ms`, `p95 23.70ms`) dengan `0.00%` error. Sementara `fastapi` mulai jenuh di `179.73 RPS` (`CPU 123.5%`, `p95 5.62s`).

### D. Hot-Row Contention (`200 req/s`, Semua Transaksi Mengunci `product_id=1`)

| Aplikasi | Jalur | RPS Median (Min–Max) | p50 | p95 | p99 | Error % | CPU % | Peak RAM |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `elysia-raw` | A | `200.00` (200.00–200.00) | `4.12ms` | `8.66ms` | `61.90ms` | `0.00%` | `22.3%` | `39.6 MB` |
| `rust-axum` | A | `200.00` (200.00–200.00) | `4.46ms` | `8.80ms` | `60.60ms` | `0.00%` | `20.1%` | `10.7 MB` |
| `elysia-prod-warm` | B | `168.88` (168.66–169.42) | `3.83s` | `5.91s` | `6.03s` | `0.00%` | `77.6%` | `155.7 MB` |
| `fastapi` | A | `99.29` (97.33–101.09) | `7.33s` | `9.02s` | `60.00s` | `0.07%` | `68.9%` | `172.8 MB` |

**Analisis Paling Penting dalam Pengujian Ini:**  
Ketika seluruh `200 req/s` berebut satu baris stok yang sama (`SELECT ... FOR UPDATE` pada `product_id=1`), **kecepatan keluar dari transaksi setelah kunci dipegang menentukan segalanya**:

- `elysia-raw` (`200.00 RPS`, `p95 8.66ms`) dan `rust-axum` (`200.00 RPS`, `p95 8.80ms`) menyelesaikan *critical section* cukup cepat sehingga antrean kunci baris `InnoDB` tidak pernah menumpuk.
- Sebaliknya, pada `elysia-prod-warm`, pekerjaan tambahan di dalam atau sekitar siklus checkout lengkap (query *outbox*, *rate limit*, Drizzle *overhead*, dan *middleware* produksi) memperpanjang durasi *lock hold time* melewati batas stabil `1/200s` (`5 ms`). Begitu waktu pegang kunci melampaui *inter-arrival time*, hukum Little mendorong antrean transaksi naik drastis: throughput turun ke `168.88 RPS` dan `p50` melonjak ke `3.83s` (meski `0.00%` error).
- Pelajaran praktisnya jelas: **saat terjadi *flash sale* pada satu SKU populer, setiap milidetik pekerjaan ekstra di dalam transaksi pengunci stok berdampak eksponensial terhadap antrean latensi**, jauh lebih besar daripada perbedaan kecepatan HTTP router semata.

---

## 5. Keterbatasan & Pengungkapan Kejujuran (*Honest Limitations*)

Mengacu pada [`benchmarks/FAIRNESS.md`](../benchmarks/FAIRNESS.md), hasil di atas wajib dibaca dengan lima catatan berikut:

1. **Generator Beban Ko-Lokasi (`co-located`):** `k6` berjalan pada mesin yang sama (`8 vCPU`, `7.0 GiB RAM`) dengan aplikasi dan MySQL. Angka ini valid untuk perbandingan antar-kontainer pada perangkat keras yang sama, tetapi **tidak boleh** dicampur langsung dengan pengujian VPS jarak jauh yang terpisah secara jaringan.
2. **Konfigurasi Memori & Durasi Lokal:** Pengujian M7 memakai `MYSQL_BUFFER_POOL_SIZE=512M` dan `3 × 60s` (`20s` warmup/cooldown) agar host desktop `7.0 GiB` tidak mengalami *swap* saat seluruh kontainer aktif bersamaan.
3. **Satu Proses per Kontainer (`--workers 1` vs Multi-thread Tokio):** Sesuai kontrak isolasi satu proses, Bun berjalan pada satu *event loop* JS, Granian/FastAPI dibatasi `--workers 1` ASGI worker, sedangkan Rust/Axum memanfaatkan runtime Tokio multi-thread di dalam kuota `2.0 CPU` yang sama.
4. **Build Time Cache Hangat:** Waktu *build* image di `meta.json` (`2.2s–7.5s`) merefleksikan layer cache Docker hangat pasca-*contract runner*, bukan *cold build* dari nol.
5. **Kasus Jenuh Dilaporkan Apa Adanya:** Saturasi `fastapi` di semua skenario DB/write serta degradasi `elysia-prod-warm` di skenario *hot-row* (`168.88 RPS`) dilaporkan penuh tanpa menghapus data ekor maupun menaikkan error filter.

---

## 6. Rekomendasi Memilih Runtime dari Data Nyata

- **Pilih `Rust + Axum`** ketika jejak RAM ultra-ketat (`~8–11 MB`), ukuran image minimal (`134 MB`), dan konsistensi *tail latency* adalah prioritas utama, serta tim siap menanggung kompleksitas *compile-time* SQLx dan *boilerplate* lebih tinggi.
- **Pilih `Bun + ElysiaJS` (`apps/api-elysia`)** ketika tim menginginkan produktivitas TypeScript end-to-end dengan performa runtime mendekati Rust pada beban HTTP + MySQL normal (`855 req/s` read di `p95 ~1–2 ms` bahkan dengan penuh fitur produksi), sambil tetap menjaga disiplin agar *critical section* `FOR UPDATE` di *flash-sale* sesingkat mungkin (mis. menjaga operasi non-esensial di luar transaksi kunci baris atau memakai partisi antrean).
- **Pertimbangkan multi-worker pada `Python + FastAPI`** bila tim membutuhkan ekosistem Python (ML/data): pada konfigurasi *single-worker* (`--workers 1`) yang ketat sekalipun ia mampu memenuhi `/health`, namun untuk beban I/O & serialisasi transaksi tinggi di produksi perlu dijalankan multi-worker di balik *process manager* sesuai jumlah core.

---

## Referensi Dokumentasi Proyek

- Ringkasan angka mentah & CSV: [`benchmarks/results/2026-12-08T045012Z/SUMMARY.md`](../benchmarks/results/2026-12-08T045012Z/SUMMARY.md)
- Audit metodologi & keterbatasan: [`benchmarks/FAIRNESS.md`](../benchmarks/FAIRNESS.md)
- Protokol benchmark lengkap: [`docs/09-BENCHMARK.md`](./09-BENCHMARK.md)
- Panduan operasional & deploy VPS: [`docs/10-RUNBOOK.md`](./10-RUNBOOK.md)
