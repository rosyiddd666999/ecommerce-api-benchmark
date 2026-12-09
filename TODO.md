# Project Handoff & Manual Deployment TODO (`ecommerce-api-benchmark`)

Dokumen ini berisi daftar pekerjaan yang **sudah selesai dan diverifikasi di `main`** (`2c7bca1`) serta panduan langkah demi langkah berbentuk *checkbox* yang dapat dieksekusi langsung oleh *junior developer* untuk menyelesaikan sisa **Milestone M8 (Deploy VPS, Restore Drill Live, dan Rilis `v1.0.0`)**.

> **Target Infrastruktur Staging / Demo:**
> - **Host SSH Lokal:** alias `private-project-pub` (Ubuntu 24.x `amd64`)
> - **Direktori Aplikasi:** `~/rosyid/niche-ecommerce` (disymlink ke `/opt/niche-ecommerce` via `DATA_SYMLINK_SOURCE`)
> - **Domain API:** `ecommerce-test-api.brancline.web.id`
> - **Domain Object Storage (MinIO S3):** `ecommerce-test-storage.brancline.web.id`
> - **Mode Pembayaran Awal:** `PAYMENT_PROVIDER=mock`
>
> **Aturan Keamanan Wajib:** Jangan pernah men-commit `.env.production`, menempelkan *private key* SSH, token GHCR, password database/Redis/MinIO ke issue, PR, chat, atau screenshot.

---

## Bagian 1 — Pekerjaan yang Sudah Selesai (`M0`–`M7` + `M8` Parsial)

Seluruh kode aplikasi, test, benchmark, skrip infrastruktur, runbook, dan artikel engineering sudah ter-merge ke `main`. **Jangan tulis ulang komponen di bawah ini.**

### Ringkasan Milestone (`M0`–`M7` Selesai `100%`)

- [x] **M0 — Contract & Reset (`3/3` issue closed):** Kontrak API ([`docs/07-API-CONTRACT.md`](docs/07-API-CONTRACT.md)), skema data ([`docs/08-DATA-MODEL.md`](docs/08-DATA-MODEL.md)), protokol benchmark ([`docs/09-BENCHMARK.md`](docs/09-BENCHMARK.md)), ADR ([`docs/adr/`](docs/adr/)), dan verifikasi spike Bun/BullMQ/Stripe/S3 (`#18` closed).
- [x] **M1 — Infra & Schema (`8/8` issue closed):** Monorepo Bun `1.3.14` ([`package.json`](package.json)), Compose lokal [`docker-compose.yml`](docker-compose.yml) (`core`/`obs`/`bench`), 13 tabel Drizzle ORM + migrasi ([`apps/api-elysia/drizzle/`](apps/api-elysia/drizzle/)), seed deterministik (`db:seed`, `db:seed:test`), config fail-fast (`src/config/env.ts`), endpoint `/health` & `/ready`, guard `ecommerce_test`, dan CI drift check.
- [x] **M2 — Auth & Platform (`10/10` issue closed):** Password Argon2id, JWT access + rotating SHA-256 refresh token dengan *reuse detection*, RBAC customer/admin, global error envelope + `X-Request-Id`, logging Pino redact, rate limit Redis Lua bertingkat, OpenAPI (`/openapi.json`, `/docs`), dan tipe client Eden Treaty.
- [x] **M3 — Catalog & Media (`7/7` issue closed):** CRUD Category & Product, filter/sort berindeks (`idx_products_category_active_id`), cache-aside Redis O(1) berversi (`catalog:v`, `catalog:products:list:v`), serta presigned `PUT` MinIO + konfirmasi ukuran/MIME (`<= 5` gambar/produk).
- [x] **M4 — Commerce Core (`11/11` issue closed):** Cart API, Coupon CRUD & validasi, checkout atomik `SELECT ... FOR UPDATE` terurut ID menaik, `PaymentGateway` (`stripe` & `mock`) + transaksi kompensasi restock, `Idempotency-Key` SHA-256 kanonik (`409` jika payload beda), verifikasi webhook raw UTF-8 + `processed_events`, transactional `outbox_events`, order status machine + cancel restock, serta verified-purchase reviews.
- [x] **M5 — Async & Observability (`8/8` issue closed):** Queue BullMQ `email` (DLQ) & `maintenance`, worker entrypoint (`start:worker` / `src/worker.ts`), outbox relay `FOR UPDATE SKIP LOCKED` + Nodemailer, cron `expire-pending-orders` (>24h) & `prune-and-expire`, Prometheus `/metrics`, provisioning Grafana [`infra/grafana/`](infra/grafana/provisioning/dashboards/dashboards.yml), dan single-flight `SIGTERM` graceful shutdown.
- [x] **M6 — Tests & CI (`6/6` issue closed):** Unit suite (`102 pass` / `44` file), integration suite (`38 pass` / `34` file), LCOV service-layer coverage gate `>= 80%` (tercapai `86.11%`), uji acak `--randomize`, serta laporan visual CI + artifact HTML (`PR #127`).
- [x] **M7 — Benchmark (`10/10` issue closed):** Shared parity contract (`bun run bench:contract`), komparator Track A ([`benchmarks/api-elysia-raw/`](benchmarks/api-elysia-raw/src/app.ts), [`benchmarks/api-fastapi/`](benchmarks/api-fastapi/app/main.py), [`benchmarks/api-rust-axum/`](benchmarks/api-rust-axum/src/app.rs)), skrip k6 ([`benchmarks/k6/`](benchmarks/k6/read.js)), stack Compose terisolasi ([`docker-compose.bench.yml`](docker-compose.bench.yml)), hasil terukur [`benchmarks/results/2026-12-08T045012Z/SUMMARY.md`](benchmarks/results/2026-12-08T045012Z/SUMMARY.md), grafik SVG, dan audit fairness ([`benchmarks/FAIRNESS.md`](benchmarks/FAIRNESS.md)).

### Progres Milestone M8 (`Docs & deploy`) yang Sudah Selesai

- [x] **`M8-01` (`#148` closed via `PR #156`, commit `5d2664d`):** Visual arsitektur (`docs/assets/ecommerce-arct-*.png` / `.svg`) dan tabel status di [`README.md`](README.md).
- [x] **Skrip Provisioning, Backup/Restore & Deploy Sync (`PR #157`, commit `41d1d32`, `Refs #149`, `Refs #152`):**
  - [`infra/scripts/bootstrap-vps.sh`](infra/scripts/bootstrap-vps.sh) — script idempoten setup VPS Ubuntu 24.x, `ufw`, `fail2ban`, user `deploy`, symlink `DATA_SYMLINK_SOURCE`, dan `.env.production` (`chmod 600`).
  - [`infra/scripts/backup.sh`](infra/scripts/backup.sh) — diperluas mendukung `BACKUP_MINIO=true` + verifikasi `gzip -t` & `tar -tzf`.
  - [`infra/scripts/restore.sh`](infra/scripts/restore.sh) — skrip restore `[--yes] <mysql.sql.gz> [minio.tar.gz]` dengan pengecekan `TABLE_COUNT >= 1` dan restore MinIO via `pgsty/mc`.
  - [`deploy.yml`](.github/workflows/deploy.yml) — menyinkronkan `restore.sh` ke VPS selain `deploy.sh` dan `backup.sh`.
  - **Sudah teruji lokal:** rehearsal Docker Compose (`backup-rehearsal` terhadap `mysql` + `minio`) lulus penuh (`REHEARSAL_PASSED` dengan kecocokan baris MySQL & checksum SHA-256 objek MinIO), serta lolos `shellcheck`, `bash -n`, dan `actionlint`.
- [x] **`M8-06` (`#153` closed via `PR #158`, commit `2c7bca1`):** Pembaruan operasional di [`docs/10-RUNBOOK.md`](docs/10-RUNBOOK.md).
- [x] **`M8-07` (`#154` closed via `PR #158`, commit `2c7bca1`):** Artikel engineering Bahasa Indonesia di [`docs/12-ARTICLE.md`](docs/12-ARTICLE.md), ditautkan dari [`README.md`](README.md) dan [`docs/README.md`](docs/README.md).

---

## Bagian 2 — Checklist Eksekusi Manual oleh Junior Developer (Sisa M8 → `v1.0.0`)

Berikut adalah **5 issue tersisa** (`#149`, `#150`, `#151`, `#152`, `#155`) yang tertahan karena prasyarat SSH, NAT/IP publik, dan DNS belum aktif. Kerjakan **berurutan dari Langkah 0 ke Langkah 5**.

### Langkah 0 — Prasyarat Jaringan, SSH, dan DNS (Di Luar Repo)

Kenapa sebelumnya gagal: saat pengujian dari mesin lokal, `ssh -o BatchMode=yes private-project-pub` menuju `10.10.10.11` lewat `ProxyJump labit-pub` meminta password / timeout, DNS untuk kedua domain belum resolve, dan GitHub Actions (`ubuntu-latest`) butuh alamat IP/hostname publik untuk SSH.

- [ ] **0.1 Buka akses SSH non-interaktif ke server (`private-project-pub`):**
  - Pastikan SSH key lokal (`~/.ssh/labit_key` atau key baru) terdaftar di `/root/.ssh/authorized_keys` atau sudo user server, termasuk jump host `labit-pub` jika masih dipakai.
  - Uji dari mesin lokal hingga langsung masuk tanpa prompt password:
    ```bash
    ssh -o BatchMode=yes private-project-pub "uname -a && lsb_release -a"
    ```
- [ ] **0.2 Pastikan keterjangkauan publik port `22` (SSH), `80` (HTTP), dan `443` (HTTPS):**
  - **Caddy TLS** wajib bisa diakses dari internet di port `80/tcp` dan `443/tcp` agar Let's Encrypt bisa memverifikasi sertifikat HTTPS untuk API dan MinIO.
  - **GitHub Actions (`deploy.yml`)** wajib bisa melakukan `ssh` dan `scp` dari runner `ubuntu-latest` ke port `22` host VPS (`secrets.VPS_HOST`). *(Catatan: `.github/workflows/deploy.yml` memakai port SSH standar `22`; jika VPS menggunakan NAT/port selain `22`, perlu menyesuaikan port forward ke `22` pada IP publik tersebut atau menambah konfigurasi port di workflow via PR).*
- [ ] **0.3 Buat DNS `A` (dan `AAAA` jika ada IPv6) menuju IP publik server:**
  - `ecommerce-test-api.brancline.web.id` -> `<PUBLIC_IP_VPS>`
  - `ecommerce-test-storage.brancline.web.id` -> `<PUBLIC_IP_VPS>`
  - Uji propagasi DNS sebelum menyalakan Caddy:
    ```bash
    getent hosts ecommerce-test-api.brancline.web.id
    getent hosts ecommerce-test-storage.brancline.web.id
    ```

---

### Langkah 1 — Provisioning VPS Ubuntu 24.x (`Issue #149` / `M8-02`)

Siapkan sepasang SSH key khusus untuk GitHub Actions (`deploy` user) **di mesin lokal atau operator**, bukan menggunakan SSH key pribadi.

- [ ] **1.1 Generate SSH key khusus CI/CD deploy (jalankan di mesin lokal, passphrase kosong untuk GitHub Actions):**
  ```bash
  ssh-keygen -t ed25519 -C "github-actions-deploy@ecommerce-api-benchmark" -f ~/.ssh/ecommerce_deploy_ed25519 -N ""
  cat ~/.ssh/ecommerce_deploy_ed25519.pub
  ```
- [ ] **1.2 Salin skrip bootstrap & jalankan sebagai `root` / `sudo` di VPS:**
  *(Sesuaikan `DATA_SYMLINK_SOURCE` dengan path `~/rosyid` di server; pastikan path absolut karena `root` tidak sama dengan `~user`).*
  ```bash
  scp infra/scripts/bootstrap-vps.sh private-project-pub:/tmp/bootstrap-vps.sh

  ssh -t private-project-pub '
    chmod +x /tmp/bootstrap-vps.sh &&
    sudo DOMAIN=ecommerce-test-api.brancline.web.id \
      S3_DOMAIN=ecommerce-test-storage.brancline.web.id \
      DATA_SYMLINK_SOURCE=/home/rosyid/niche-ecommerce \
      PAYMENT_PROVIDER=mock \
      DEPLOY_SSH_PUBKEY="PASTE_ISI_ecommerce_deploy_ed25519_PUB" \
      /tmp/bootstrap-vps.sh &&
    rm -f /tmp/bootstrap-vps.sh
  '
  ```
- [ ] **1.3 Verifikasi hasil bootstrap di VPS:**
  ```bash
  ssh private-project-pub "
    docker --version &&
    docker compose version &&
    sudo ufw status &&
    sudo systemctl is-active docker fail2ban &&
    ls -ld /opt/niche-ecommerce &&
    ls -la /opt/niche-ecommerce/.env.production
  "
  ```
  Pastikan:
  - `/opt/niche-ecommerce` mengarah (symlink) ke direktori target `~/rosyid/...` yang dimiliki oleh `deploy:deploy`.
  - `.env.production` ber-izin `-rw-------` (`600`) milik `deploy:deploy`.
  - `ufw` hanya mengizinkan `OpenSSH`, `80/tcp`, dan `443/tcp` (port `3306`, `6379`, `9000`, `9001`, `9090`, `3001` **tidak** dibuka keluar).
- [ ] **1.4 Uji koneksi SSH user `deploy` menggunakan key CI:**
  ```bash
  ssh -i ~/.ssh/ecommerce_deploy_ed25519 deploy@<PUBLIC_IP_OR_HOST> "docker ps"
  ```

---

### Langkah 2 — Konfigurasi `.env.production` & GitHub Environment `production` (`Issue #150` / `M8-03`)

- [ ] **2.1 Review `.env.production` di VPS (jangan tampilkan nilai secret ke log/chat):**
  Periksa hanya daftar nama variabel atau domainnya:
  ```bash
  ssh -i ~/.ssh/ecommerce_deploy_ed25519 deploy@<PUBLIC_IP_OR_HOST> \
    "grep -E '^(DOMAIN|S3_DOMAIN|ALLOWED_ORIGINS|PAYMENT_PROVIDER|COOKIE_DOMAIN|BENCHMARK_MODE)=' /opt/niche-ecommerce/.env.production"
  ```
  Pastikan nilainya:
  - `DOMAIN=ecommerce-test-api.brancline.web.id`
  - `S3_DOMAIN=ecommerce-test-storage.brancline.web.id`
  - `ALLOWED_ORIGINS=https://ecommerce-test-api.brancline.web.id`
  - `PAYMENT_PROVIDER=mock`
  - `BENCHMARK_MODE=false`
- [ ] **2.2 Cek visibilitas image GHCR (`ghcr.io/rosyiddd666999/ecommerce-api-benchmark/api-elysia`):**
  Jalankan di VPS sebagai `deploy`:
  ```bash
  docker manifest inspect ghcr.io/rosyiddd666999/ecommerce-api-benchmark/api-elysia:latest >/dev/null && echo "PUBLIC_OK" || echo "NEED_GHCR_LOGIN"
  ```
  Jika output `NEED_GHCR_LOGIN`, pilih salah satu:
  - Ubah visibilitas package `api-elysia` di GitHub Packages menjadi `Public`, **atau**
  - Login sekali sebagai `deploy` di VPS memakai GitHub PAT dengan scope `read:packages`:
    ```bash
    echo "$GHCR_PAT" | docker login ghcr.io -u rosyiddd666999 --password-stdin
    ```
- [ ] **2.3 Ambil `VPS_KNOWN_HOSTS` yang ter-pin dari mesin lokal:**
  ```bash
  ssh-keyscan -H <PUBLIC_IP_OR_HOST>
  ```
- [ ] **2.4 Isi konfigurasi GitHub Actions (Repository Settings -> Environments & Variables):**
  **Penting:** perhatikan pemisahan lokasi di `.github/workflows/deploy.yml`!
  1. **Repository Variable** *(Settings -> Secrets and variables -> Actions -> tab **Variables** -> **Repository variables**)*:
     - `DEPLOY_ENABLED` = `true`  
       *(Jika ditaruh di Environment `production`, job `Deploy guard` di baris 37 `deploy.yml` akan tetap membacanya kosong dan men-skip deploy VPS!)*
  2. **Environment `production`** *(Settings -> Environments -> `production`)*:
     - **Environment Secrets:**
       - `VPS_HOST` = `<PUBLIC_IP_OR_HOST>`
       - `VPS_USER` = `deploy`
       - `VPS_SSH_KEY` = isi penuh `~/.ssh/ecommerce_deploy_ed25519`
       - `VPS_KNOWN_HOSTS` = output `ssh-keyscan -H <PUBLIC_IP_OR_HOST>`
     - **Environment Variables:**
       - `DOMAIN` = `ecommerce-test-api.brancline.web.id`

  Atau lewat GitHub CLI (`gh`):
  ```bash
  gh variable set DEPLOY_ENABLED --body "true"
  gh variable set DOMAIN --env production --body "ecommerce-test-api.brancline.web.id"
  gh secret set VPS_HOST --env production --body "<PUBLIC_IP_OR_HOST>"
  gh secret set VPS_USER --env production --body "deploy"
  gh secret set VPS_KNOWN_HOSTS --env production --body "$(ssh-keyscan -H <PUBLIC_IP_OR_HOST>)"
  gh secret set VPS_SSH_KEY --env production < ~/.ssh/ecommerce_deploy_ed25519
  ```

---

### Langkah 3 — Deploy Live Pertama, Verifikasi HTTPS, Cron Backup, & Uji Rollback (`Issue #151` / `M8-04`)

- [ ] **3.1 Trigger workflow `Deploy` pada `main`:**
  ```bash
  gh workflow run deploy.yml --ref main
  gh run list --workflow=deploy.yml --limit 3
  ```
  Tunggu dan pantau hingga ketiga job (`Deploy guard`, `Build and push image`, `Deploy to production`) hijau:
  ```bash
  gh run watch <RUN_ID>
  ```
- [ ] **3.2 Verifikasi endpoint publik HTTPS & kontainer di VPS:**
  ```bash
  curl -i https://ecommerce-test-api.brancline.web.id/health
  curl -i https://ecommerce-test-api.brancline.web.id/ready
  curl -i https://ecommerce-test-api.brancline.web.id/metrics   # WAJIB return 404 (diblokir Caddyfile)
  curl -I https://ecommerce-test-storage.brancline.web.id
  ```
  Di VPS sebagai `deploy`, cek status semua service:
  ```bash
  cd /opt/niche-ecommerce
  docker compose --project-name niche-ecommerce --env-file .env.production -f infra/docker-compose.prod.yml ps
  cat .last-good-image
  ```
- [ ] **3.3 (Opsional namun disarankan) Seed data demo jika API masih kosong & uji smoke flow `mock` payment:**
  Uji `GET /api/v1/products`, `POST /api/v1/auth/register`, login, dan buat order checkout mock melalui `https://ecommerce-test-api.brancline.web.id/docs` atau `curl`.
- [ ] **3.4 Pasang cron backup harian otomatis di VPS sebagai user `deploy`:**
  ```cron
  15 2 * * * BACKUP_MINIO=true /opt/niche-ecommerce/infra/scripts/backup.sh >> /opt/niche-ecommerce/backups/backup.log 2>&1
  ```
  Tambahkan via `crontab -e` pada user `deploy`.
- [ ] **3.5 Uji rollback deterministik di VPS:**
  1. Catat tag aktif saat ini: `TAG_GOOD="$(cat /opt/niche-ecommerce/.last-good-image)"`.
  2. Uji men-deploy tag valid sebelumnya (atau men-deploy kembali tag yang sama / mensimulasikan tag rusak non-eksis hanya pada container uji — **disarankan** uji dengan 2 tag `sha-...` berbeda yang sudah ada di GHCR, misal `sha-b1bb310` dan `sha-2c7bca1`):
     ```bash
     cd /opt/niche-ecommerce
     export API_IMAGE_BASE=ghcr.io/rosyiddd666999/ecommerce-api-benchmark/api-elysia
     ./infra/scripts/deploy.sh "$(cat .last-good-image)"
     curl -fsS https://ecommerce-test-api.brancline.web.id/ready
     ```
  3. Pastikan rollback mengembalikan service dalam kondisi `/ready` `200 OK` tanpa kehilangan volume.
- [ ] **3.6 Catat bukti hasil di komentar Issue `#149`, `#150`, dan `#151`, lalu tutup ketiga issue tersebut (`gh issue close 149 150 151`).**

---

### Langkah 4 — Verifikasi Live Backup & Restore Drill di VPS (`Issue #152` / `M8-05`)

> Rehearsal lokal sudah lulus, sehingga langkah ini tinggal membuktikan alur backup + restore pada stack VPS yang berjalan.

- [ ] **4.1 Jalankan backup penuh MySQL + MinIO di VPS:**
  ```bash
  cd /opt/niche-ecommerce
  BACKUP_MINIO=true IMAGE_TAG="$(cat .last-good-image)" ./infra/scripts/backup.sh
  ls -lh /opt/niche-ecommerce/backups/
  ```
- [ ] **4.2 Verifikasi restore drill dengan `restore.sh`:**
  *(Atau uji restore ke database/staging jika sudah ada trafik; saat awal sebelum trafik nyata, lakukan drill langsung sebelum rilis `v1.0.0` sesuai [`docs/10-RUNBOOK.md`](docs/10-RUNBOOK.md)).*
  ```bash
  cd /opt/niche-ecommerce
  DUMP_SQL="$(ls -t backups/*.sql.gz | head -n1)"
  DUMP_MINIO="$(ls -t backups/*-minio.tar.gz | head -n1)"
  ./infra/scripts/restore.sh --yes "$DUMP_SQL" "$DUMP_MINIO"
  curl -fsS https://ecommerce-test-api.brancline.web.id/ready
  ```
- [ ] **4.3 Pastikan output menampilkan `Restore completed and verified cleanly.` dengan `Restored MySQL table count:` (`>= 1`) dan `/ready` mengembalikan `200 OK`.**
- [ ] **4.4 Dokumentasikan hasil drill (tanpa data sensitif) pada Issue `#152` dan tutup issue (`gh issue close 152`).**

---

### Langkah 5 — Update Status README & Cut Rilis `v1.0.0` (`Issue #155` / `M8-08`)

- [ ] **5.1 Buat PR kecil untuk memperbarui tabel status M8 di [`README.md`](README.md) menjadi `Completed`** (baris `**M8 — Docs & Deploy**`), sertakan `Closes #155` di deskripsi PR, tunggu semua check CI hijau (`CI required`), lalu *squash-merge* ke `main`.
  *(Sekaligus update/hapus checklist sementara di `TODO.md` bila dirasa perlu).*
- [ ] **5.2 Tarik `main` terbaru dan buat annotated tag `v1.0.0`:**
  ```bash
  git checkout main
  git pull origin main
  git tag -a v1.0.0 -m "Release v1.0.0 — E-Commerce API & Multi-Runtime Benchmark"
  git push origin v1.0.0
  ```
- [ ] **5.3 Verifikasi `.github/workflows/release.yml` selesai hijau dan halaman GitHub Release `v1.0.0` terbit:**
  ```bash
  gh run list --workflow=release.yml --limit 3
  gh release view v1.0.0
  ```
- [ ] **5.4 Pastikan seluruh issue M8 (`#148`–`#155`) berstatus `CLOSED`:**
  ```bash
  gh issue list --milestone "M8 Docs & deploy" --state open
  ```

---

## Lampiran Cepat: Perintah Verifikasi Lokal & Observabilitas

- **Cek kualitas kode lokal:** `bun run lint && bun run typecheck && bun run test:unit`
- **Cek shell & workflow lint:** `shellcheck infra/scripts/*.sh && bash -n infra/scripts/*.sh && actionlint .github/workflows/*.yml`
- **Akses Grafana & Prometheus di VPS lewat SSH tunnel (karena terikat di `127.0.0.1`):**
  ```bash
  ssh -L 3001:127.0.0.1:3001 -L 9090:127.0.0.1:9090 -i ~/.ssh/ecommerce_deploy_ed25519 deploy@<PUBLIC_IP_OR_HOST>
  ```
  Lalu buka `http://localhost:3001` (Grafana, login `admin` + `GRAFANA_ADMIN_PASSWORD` di `.env.production`) dan `http://localhost:9090` (Prometheus).
