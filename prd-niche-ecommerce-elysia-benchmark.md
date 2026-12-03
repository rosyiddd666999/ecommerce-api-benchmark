# PRD: Upgrade `niche-ecommerce-rest-api` (Bun + ElysiaJS) & Multi-Runtime Benchmark Suite

**Repositori:** [rosyiddd666999/niche-ecommerce-rest-api](https://www.google.com/search?q=https://github.com/rosyiddd666999/niche-ecommerce-rest-api)\
**Target Output:** Backend E-Commerce siap produksi (Bun + TypeScript + ElysiaJS), Suite Benchmark (ElysiaJS vs FastAPI vs Rust Axum), serta bahan artikel teknis Medium.

---

## 1. Latar Belakang & Tujuan

Repositori `niche-ecommerce-rest-api` saat ini dibangun menggunakan Express 5 (CommonJS), Sequelize (MySQL), `express-validator`, `express-rate-limit` (*in-memory*), `morgan`, Midtrans, dan Cloudinary, tanpa *automated testing*, *cron jobs*, maupun *observability*.

Upgrade ini bertujuan untuk:

1. **Modernisasi Arsitektur:** Menulis ulang backend ke **Bun + TypeScript + ElysiaJS** dengan standar produksi (*type-safe validation*, *distributed rate limiting*, *idempotent payment webhook*, *S3-compatible self-hosted storage*, *background queue & cron jobs*, *observability*, serta *automated testing* & CI).
2. **Benchmark Adil Lintas Runtime:** Membangun subset *endpoint* identik menggunakan **Python (FastAPI)** dan **Rust (Axum)** untuk mengukur performa nyata (*throughput*, *tail latency* p95/p99, dan penggunaan memori) pada skenario baca dan transaksi *database*.
3. **Aset Portofolio & Konten:** Menjadi referensi *best practice* pembangunan *backend* modern untuk rekruter global/remote dan bahan artikel mendalam di Medium.

---

## 2. Arsitektur Monorepo

Agar mudah direproduksi oleh rekruter dan pembaca Medium dengan satu perintah Docker, repositori diatur sebagai *monorepo*:

```text
niche-ecommerce-rest-api/
├── apps/
│   └── api-elysia/            # Backend utama produksi (Bun + ElysiaJS + Drizzle)
├── benchmarks/
│   ├── api-fastapi/           # Pembanding Python (FastAPI + SQLAlchemy Async)
│   ├── api-rust-axum/         # Pembanding Rust (Axum + SQLx + Tokio)
│   └── k6/                    # Skrip load testing & skenario benchmark
├── infra/
│   ├── prometheus/            # Konfigurasi scrape /metrics
│   ├── grafana/               # Provisioning dashboard latency, RPS, & resource
│   └── mysql/                 # Skema SQL & seed data (10.000 produk, 1.000 user)
├── docker-compose.yml         # Menjalankan MySQL, Redis, MinIO, Observability & app
└── .github/workflows/ci.yml   # Typecheck, lint, dan bun test otomatis
```

---

## 3. Spesifikasi Teknis Aplikasi Utama (`apps/api-elysia`)

### 3.1 Tech Stack Inti

* **Runtime & Framework:** Bun + TypeScript + **ElysiaJS**
* **Database & ORM:** MySQL 8 dengan **Drizzle ORM** + *connection pooling*
* **Cache, Queue & Rate Limit:** Redis 7
* **Object Storage:** **MinIO** (self-hosted S3-compatible di Docker, API port `9000` & Console port `9001`) diakses langsung via **`Bun.S3Client`** *native* tanpa AWS SDK eksternal
* **Payment Gateway:** **Stripe** (`stripe` TypeScript SDK) dengan *adapter pattern* (`StripeProvider` & `MockPaymentProvider`)
* **Validasi & Dokumentasi:** TypeBox bawaan Elysia (`t`) + `@elysiajs/openapi` (OpenAPI/Swagger otomatis) + Eden Treaty (*end-to-end type safety* untuk pengujian klien)

### 3.2 Migrasi Modul Fungsional (8 Domain Eksisting)

Seluruh rute pada versi Express (`auth`, `user`, `product`, `category`, `cart`, `order`, `coupon`, `review`) dimigrasikan ke struktur modular berbasis fitur (`src/modules/<domain>/`):

1. **Auth & Users:** Register, login, refresh token, logout (token *revocation* di Redis), serta RBAC *middleware* (`admin`, `customer`).
2. **Products, Categories & Media Upload (MinIO):** CRUD produk/kategori, *pagination*, filter harga/kategori, dan **Redis Cache-Aside** (`GET /products` dengan invalidasi cache saat produk diubah). Untuk unggah gambar produk, backend menerbitkan **Presigned PUT URL** via `Bun.S3Client` agar klien mengunggah langsung ke MinIO tanpa membebani *event loop* API, lalu menyimpan *object key* di MySQL.
3. **Cart:** Manajemen keranjang per *user* dengan validasi ketersediaan stok terkini.
4. **Orders & Stripe Checkout:** Checkout menggunakan *adapter* `PaymentGateway` dalam transaksi database atomik (*lock* baris stok produk agar tidak *overselling*), pembuatan Stripe Checkout Session / PaymentIntent dengan **Idempotency-Key**, serta *webhook handler* (`POST /webhooks/stripe`) yang memverifikasi *signature* atas *raw body* dan mencatat `stripe_event_id` di tabel `processed_events` (idempoten) sebelum mendorong pengiriman email ke *outbox/queue*.
5. **Coupons & Reviews:** Validasi kupon aktif/kuota/tanggal kedaluwarsa saat checkout, serta ulasan produk terverifikasi untuk *order* berstatus `Delivered`.

### 3.3 Standar Produksi (*Non-Functional Requirements*)

| Pilar | Implementasi Teknis | Target & Perilaku |
| :--- | :--- | :--- |
| **Validation** | Skema `t.Object(...)` pada setiap *route* Elysia (`body`, `query`, `params`, `headers`). | Menolak input tidak valid sebelum masuk ke *service layer* dengan format error seragam (`code`, `message`, `requestId`, `details`). |
| **Rate Limiter** | Redis *Sliding Window* (custom plugin Elysia atau `rate-limiter-flexible`). | Multi-tier: `/auth/*` (10 req/menit/IP), `/orders` (30 req/menit/user), `/products` (120 req/menit/IP). Mengembalikan header `X-RateLimit-*` dan HTTP `429`. |
| **Observability — Logging** | **Pino** (*structured JSON logging*). | Menyertakan `requestId`, `method`, `path`, `status`, `durationMs`, dan `userId` (tanpa mencatat password/token sensitif). |
| **Observability — Metrics** | `prom-client` pada endpoint `GET /metrics`. | Mengekspor `http_requests_total`, `http_request_duration_seconds` (histogram p50/p95/p99), status koneksi DB/Redis/MinIO, dan hit/miss cache. |
| **Observability — Tracing** | **OpenTelemetry** (`@opentelemetry/sdk-node`) diekspor via OTLP ke Grafana Tempo/Jaeger. | Melacak waktu eksekusi per *span*: HTTP Handler → Redis → Drizzle SQL Query. |
| **Background Queue & Cron** | **BullMQ** (berbasis Redis) di *worker* terpisah atau terintegrasi. | **Queue:** Kirim email Nodemailer saat registrasi/order, *post-processing* gambar di MinIO (resize/WebP), dan pembersihan *orphan object*.<br>**Cron 1 (tiap 15 menit):** Batalkan order `Pending` > 24 jam & kembalikan stok.<br>**Cron 2 (harian):** Nonaktifkan kupon/token kedaluwarsa & pangkas log `processed_events` lama. |
| **Testing & CI** | **`bun test`** + GitHub Actions. | Unit test kalkulasi diskon/stok/webhook idempotency (memakai `MockPaymentProvider`) + integration test terhadap MySQL/Redis/MinIO di CI. |

---

## 4. Spesifikasi Suite Benchmark (ElysiaJS vs FastAPI vs Rust Axum)

Agar perbandingan objektif dan layak dijadikan artikel Medium, ketiga layanan harus mengimplementasikan **3 endpoint identik** yang terhubung ke **database MySQL dan Redis yang sama**, dengan batas resource container yang ketat dan seragam.

### 4.1 Parameter Keadilan (*Controlled Environment*)

* **Batas Container per App:** `cpus: "2.0"`, `mem_limit: "1024m"` di Docker Compose.
* **Dataset Awal:** 10.000 produk, 1.000 pengguna, 50 kategori (*seeded* sebelum pengujian).
* **Implementasi Pembanding:**
  * **Bun + ElysiaJS:** Elysia + Drizzle ORM (`mysql2` pool) + `ioredis`.
  * **Python + FastAPI:** FastAPI + Pydantic v2 + SQLAlchemy Async (`aiomysql`/`asyncmy`) + `redis.asyncio` (dijalankan dengan `granian` atau `uvicorn --workers 4`).
  * **Rust + Axum:** Axum + Tokio + **SQLx** (pool MySQL) + `deadpool-redis` + Serde.

### 4.2 Tiga Endpoint & Skenario Uji (`k6`)

| Skenario | Endpoint | Fokus Pengujian | Beban (`k6`) |
| :--- | :--- | :--- | :--- |
| **1. Baseline Overhead** | `GET /health` | *Overhead* HTTP router, runtime event loop, dan *thread pool*. | 100 → 500 VUs (60 detik) |
| **2. Read-Heavy (Cached & Uncached)** | `GET /products?category=1&page=1&limit=20` | Efisiensi serialisasi JSON, query SQL dengan *index*, dan Redis *cache hit*. | 100 → 300 VUs (90 detik) |
| **3. Write & Transaction** | `POST /orders` | Validasi payload, transaksi DB (`BEGIN`, cek & kurangi stok secara atomik, `INSERT order`, `COMMIT`) dengan `MockPaymentProvider` agar murni mengukur backend tanpa latensi jaringan Stripe. | 50 → 200 VUs (90 detik) |

### 4.3 Metrik yang Dikumpulkan

1. **Throughput:** Requests per second (RPS) rata-rata dan puncak.
2. **Tail Latency:** **p50**, **p95**, dan **p99** (dalam milidetik).
3. **Error Rate:** Persentase HTTP `5xx` atau *timeout* di bawah konkurensi tinggi.
4. **Efisiensi Resource:** Penggunaan RAM (MB) saat *idle* vs *peak load*, serta utilisasi CPU (%).
5. **Developer Experience (DX):** Ukuran Docker image akhir, waktu *build*, dan baris kode (*LoC*) untuk 3 *endpoint* yang sama.

---

## 5. Rencana Eksekusi (4 Fase)

* **Fase 1 — Fondasi Monorepo & Infrastruktur:** Siapkan `docker-compose.yml` (MySQL, Redis, MinIO, Prometheus, Grafana), skema Drizzle ORM (termasuk `processed_events`), serta skrip *seeding* 10.000 produk.
* **Fase 2 — Implementasi `api-elysia`:** Bangun 8 modul fitur, integrasi **Stripe** (*adapter* + *idempotent webhook*), upload **MinIO** (`Bun.S3Client` *presigned URL*), Redis rate limiter, Pino + `/metrics` + OpenTelemetry, BullMQ cron jobs, dan `bun test`.
* **Fase 3 — Implementasi Pembanding & Benchmark:** Bangun 3 endpoint identik di `api-fastapi` dan `api-rust-axum`, jalankan skrip `k6`, dan dokumentasikan grafik hasil (RPS, p95/p99, RAM).
* **Fase 4 — Dokumentasi & Publikasi Medium:** Lengkapi `README.md` dengan arsitektur, cara menjalankan satu perintah, dan tabel hasil benchmark, lalu susun artikel Medium berdasarkan temuan nyata (*"Rewriting My Express API to ElysiaJS & Benchmarking It Against FastAPI and Rust"*).