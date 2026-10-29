# Rencana Implementasi S1 — Email-Only (Fase 1a)

> **Status:** Draf rencana — belum ada kode, belum ada migrasi, belum ada commit.
> **Tanggal:** 28 Oktober 2026
> **Sistem:** `s1-maintenance`
> **Untuk:** pemilik proyek (review & persetujuan), lalu implementer (sesi ini atau sesi baru)
> **Rujukan spec:** `systems/s1-maintenance/context/{prd,architecture,design,rules,schema}.md`, `context/{architecture,design,rules,schema}.md`

**Goal:** Satu mailbox email perusahaan klien berubah menjadi permintaan pemeliharaan yang tervalidasi, tidak ganda, dan bisa dilacak — dengan antrean pengecualian manusia, tanpa ada pesan yang hilang.

**Architecture:** Empat lapisan platform dipakai apa adanya: L1 menerima dan menyaring email lalu menetapkan tenant; L2 menjalankan pipeline bertahap dengan status di PostgreSQL (outbox + worker, tanpa vendor orkestrasi); L3 mengekstrak lewat router LLM dan memutuskan dengan aturan deterministik; L4 mengirim notifikasi idempoten, membuat work order lokal, dan menyajikan antrean HITL. WhatsApp tidak dibangun pada fase ini, tetapi bentuk data dan kontrak ingress tidak dikhususkan untuk email.

**Tech Stack:** Node.js 24 + TypeScript (type stripping, tanpa build step), PostgreSQL 16 (Docker Compose), `pg`, `zod`, `express`, `imapflow`, `mailparser`, `nodemailer`, `node --test`.

**Spec:** `systems/s1-maintenance/context/prd.md` §4, §6 · `design.md` §1–§11 · `schema.md` §1–§11 · `context/design.md` §3–§6 · `context/rules.md` §2–§5

---

## 0. Gerbang: dokumen ini bukan izin menulis kode

Rencana ini boleh dieksekusi **hanya setelah** §2 disetujui. Urutannya:

1. Pemilik menyetujui atau mengoreksi §2 (delapan keputusan).
2. Task 0 dijalankan: dokumen context + ADR diperbarui agar tidak ada dokumen yang berbohong tentang ruang lingkup.
3. Task 1 dimulai. Setiap task berakhir dengan bukti uji, bukan klaim.

Aturan repo yang mengikat seluruh task: `docs/working-agreements.md` §3 (tidak ada implementasi sebelum scope+AC disetujui, tidak ada commit atas nama pemilik, tidak ada klaim tanpa bukti).

---

## 1. Delta ruang lingkup: email hanya (Fase 1a)

Keputusan pemilik: fase pertama cukup email. Ini **mengubah** tiga dokumen yang sudah ada, dan perubahannya harus ditulis, bukan didiamkan.

### 1.1 Yang berubah dari dokumen saat ini

| Dokumen | Pernyataan sekarang | Menjadi |
|---|---|---|
| `systems/s1-maintenance/context/prd.md` §4 | WhatsApp Cloud API + email masuk ruang lingkup fase 1 | Fase 1a = email saja. WhatsApp menjadi Fase 1b, tidak dibangun, tidak diklaim |
| `systems/s1-maintenance/context/architecture.md` §5 | "WhatsApp Cloud API — wajib untuk fase 1: Ya" | Wajib untuk Fase 1b; Fase 1a tidak memakainya |
| `systems/s1-maintenance/context/architecture.md` §5 | "Email inbound (provider dengan webhook) — alternatif polling IMAP menambah kompleksitas; hindari bila bisa" | Fase 1a memakai **polling IMAP** karena belum ada kendali atas DNS/domain klien. Konsekuensinya (latensi poll, state UID) dicatat di ADR-0003 |
| `prd.md` §6 AC-1 | "Pesan WhatsApp dan email yang sama tidak menghasilkan dua work order" | AC-1 versi 1a: pesan email yang sama (Message-ID sama) dan balasan thread tidak menghasilkan permintaan/work order kedua |
| `prd.md` §6 AC-2 | Permintaan tanpa properti/unit jelas tidak dibuatkan WO otomatis | Tetap, tanpa perubahan |
| `systems/s1-maintenance/context/schema.md` | Tidak ada tabel penomoran referensi | Tambah `s1_reference_counters` (lihat §1.3) |
| `systems/s1-maintenance/context/schema.md` §4 | `urgency_source` ∈ `rule\|model\|human` | Tambah nilai `none` (khusus status `new`, sebelum urgensi dihitung) |
| `systems/s1-maintenance/context/design.md` §1.2 | "Data kurang → run `NEEDS_HUMAN`" | Data kurang → run tetap `COMPLETED`, request `needs_info`, karena yang ditunggu adalah jawaban pelapor, bukan keputusan staf. `NEEDS_HUMAN` hanya untuk HITL yang punya task |
| `systems/s1-maintenance/context/design.md` §7 | Empat template notifikasi | `status_update` ke pelapor **tidak** termasuk fase 1a; "pembaruan status" berarti timeline internal + akses coordinator. Menambah template = perubahan design, bukan tambahan diam-diam |

### 1.2 Yang tetap berlaku tanpa perubahan

- State machine domain (§1.1 design) dan state machine run (`context/design.md` §3.4) — tidak ada status baru.
- Urgensi deterministik, larangan menebak properti, larangan menggabung duplikat otomatis, template notifikasi tetap.
- Work order lokal sebagai sumber kebenaran; tidak ada akses tulis PMS pada 1a.
- Isolasi tenant sejak baris pertama (ADR-0002).

### 1.3 Tambahan skema yang dibutuhkan (dan alasannya)

| Tambahan | Alasan | Kalau tidak ada |
|---|---|---|
| `s1_reference_counters (tenant_id, year, last_value)` | `reference_code` (`MR-2026-0001`) harus unik, berurutan, dan tahan konkurensi | Hitung `COUNT(*)+1` → dua request bersamaan mendapat kode sama, atau kode bolong |
| `urgency_source = 'none'` | Baris `s1_requests` dibuat saat ingest, sebelum model/aturan berjalan; kolom ini `NOT NULL` | Terpaksa menulis `'model'` sebelum ada model yang berbicara → data audit bohong |

### 1.4 Ditunda secara eksplisit (jangan dikerjakan di fase ini)

WhatsApp, portal penyewa, penjadwalan, penugasan vendor otomatis, persetujuan biaya, invoice/rekonsiliasi, dashboard analitik, multi-bahasa, UI frontend penuh, sinkronisasi PMS dua arah, OCR lampiran, klasifikasi gambar.

---

## 2. Keputusan yang harus disetujui sebelum Task 1

| # | Keputusan | Rekomendasi | Konsekuensi bila salah |
|---|---|---|---|
| **K1** | Transport email | **IMAP polling (interval 30 s) + SMTP keluar**, kredensial di `.env` host, bukan di repo. Mailbox khusus (`maintenance@klien`), bukan inbox pribadi | Ganti ke webhook provider (Mailgun/Postmark) berarti menulis ulang `MailSource`, tetapi tidak menyentuh pipeline di atasnya |
| **K2** | Engine durable (A1 `context/architecture.md` §9) | **Outbox + worker di PostgreSQL** (`FOR UPDATE SKIP LOCKED`), bukan Trigger.dev/Inngest | Kalau nanti butuh retry berhari-hari/visualisasi, migrasi ke engine berbayar = menulis ulang worker, bukan domain |
| **K3** | Kanal HITL (D3 `context/design.md` §12) | **HTTP internal + `curl`** (token bearer tunggal) + email pemberitahuan ke coordinator berisi tautan. Tanpa UI | Coordinator tidak akan memakai `curl` untuk 20 kasus/hari → UI minimal jadi pekerjaan tak terjadwal |
| **K4** | Akses tulis PMS (Q1 `prd.md` §9) | **Tidak ada pada 1a.** Work order lokal + ekspor CSV | Kalau klien ternyata memberi akses, adapter PMS masuk sebagai task baru, bukan diselipkan |
| **K5** | Ambang awal (Q2, D1, D2) | Pakai nilai design §6 apa adanya: kategori 0,70; properti 0,85; duplikat 0,72; jendela 72 jam. Disimpan di `tenant_systems.config`, bukan di kode | Ambang yang ditanam di kode membuat peninjauan setelah 100 permintaan menjadi refactor |
| **K6** | Siapa yang menutup permintaan (Q3) | **Coordinator** lewat endpoint `POST /internal/requests/:id/close`, wajib `completion_note` | Kalau property manager juga berwenang, cukup tambah peran di token — skema tidak berubah |
| **K7** | Retensi (Q4) | `events.raw_payload` 90 hari (job pembersih dijadwalkan, bukan manual); isi pesan mentah di `s1_requests.description_raw` ikut aturan yang sama | Retensi tanpa job = janji kosong ke klien |
| **K8** | Provider LLM | Antarmuka `LlmProvider` + implementasi OpenAI-compatible; model & vendor dari env; **tidak ada provider nyata di test** | Vendor terkunci di kode = biaya naik tanpa jalan keluar |

Tambahan yang bukan keputusan, tetapi harus diketahui: **belum ada klien**. Semua pengujian fase ini memakai fixture sintetis. Aturan `context/rules.md` §5.6 (tidak ada data klien di `local`) terpenuhi secara default.

---

## 3. Global Constraints

Berlaku implisit untuk setiap task.

- Node.js 24, ESM (`"type": "module"`), TypeScript dijalankan langsung (`node src/x.ts`) — tanpa bundler, tanpa `dist/`.
- PostgreSQL 16 satu-satunya database di jalur aplikasi. `node:sqlite` hanya untuk skrip sekali pakai, bukan jalur ini.
- Setiap query ke tabel ber-`tenant_id` wajib menyertakan `tenant_id`; pelanggaran = bug kritis.
- Setiap panggilan jaringan punya timeout eksplisit. Retry hanya untuk `TRANSIENT`, exponential backoff + jitter, maksimum 3 percobaan.
- Tidak ada `catch` kosong; kegagalan tidak boleh diubah menjadi sukses.
- Efek samping eksternal (notifikasi keluar) idempoten lewat `UNIQUE (tenant_id, request_id, template_key, to_ref)`.
- Migrasi forward-only, bernomor, tidak diedit setelah dijalankan, berkomentar tujuan + cara rollback manual.
- Tidak ada data klien di repo, fixture, atau log. Email/telepon diredaksi di log.
- Dokumen context diperbarui pada pekerjaan yang sama dengan kode.
- Penamaan: file `kebab-case`, tipe `PascalCase`, fungsi `camelCase`, tabel/kolom `snake_case`, konstanta `SCREAMING_SNAKE_CASE`.
- Test title, komentar kode, nama variabel: Inggris. Dokumen: Indonesia. README/runbook: Inggris.

---

## 4. Review Focus

Lima hal yang tidak diuji oleh "happy path" dan paling mungkin menggigit pemakai nyata. Setiap baris punya test yang menempel di task yang memiliki kodenya.

1. **Email balasan otomatis / out-of-office membuat permintaan kedua atau ping-pong balasan.** Test di Task 5 (`auto_submitted`, `precedence: bulk`, `x-autoreply`) dan Task 12 (tidak membalas alamat diri sendiri).
2. **Balasan pelapor atas `request_ack` dianggap permintaan baru.** Test di Task 15 (`In-Reply-To` cocok dengan `s1_notifications.provider_message_id` → menempel ke request yang sama, bukan request baru).
3. **HTML-only / charset aneh / quoted-printable membuat teks kosong sehingga kategori jatuh ke `other` diam-diam.** Test di Task 5 dan Task 8 (ekstraksi menerima teks kosong → `VALIDATION`, bukan request `other` yang lolos).
4. **Provider lambat/timeout di tengah langkah membuat ack terkirim dua kali atau work order ganda.** Test di Task 7 (resume setelah langkah sukses tidak mengulang langkah) dan Task 12 (unique constraint menahan pengiriman kedua).
5. **Email masuk ke alamat yang tidak dikenal tetap diproses dengan tenant tebakan.** Test di Task 6 (alamat tak dikenal → event ditolak + log, tidak ada run).

Tambahan yang tetap diuji karena murah: `Message-ID` kosong atau duplikat lintas tenant, lampiran > batas, subjek `Re:`/`Fwd:` dengan Message-ID baru.

---

## 5. Peta File

```
src/
  shared/
    ids.ts                     newId(prefix), ulid()
    time.ts                    nowUtc(), addSeconds()
    text.ts                    normalizeForMatch(), similarity(), collapseWhitespace()
  platform/
    config.ts                  loadConfig(): Config (zod, fail-fast)
    state/
      db.ts                    createDb(url): Db; Db.query / Db.tx
      repositories.ts          tenant rows, events, runs, steps, idempotency, audit
      migrations.ts            applyMigrations(db, dir)
    tenancy/
      tenant-context.ts        resolveTenantByInboundAddress()
      system-config.ts         readSystemConfig() → thresholds & keyword rules
    orchestration/
      types.ts                 Step, StepContext, StepResult, Pipeline, RunOutcome
      worker.ts                runOnce(db, pipeline), claimRun(), backoffMs()
      run-state.ts             transition(), startRun(), completeRun(), scheduleRetry()
    adapters/
      email/
        types.ts               InboundEmail, MailSource
        fixture-source.ts      FixtureMailSource (baca .eml dari folder)
        imap-source.ts         ImapMailSource (imapflow)
        normalize.ts           parse .eml → InboundEmail, hapus kutipan balasan
        filter.ts              classifyInbound() → SkipReason | accept
        smtp-sender.ts         sendMail() (nodemailer)
    llm/
      types.ts                 LlmProvider, LlmRequest, LlmResponse
      fake-provider.ts         FakeLlmProvider (skrip jawaban per test)
      openai-provider.ts       OpenAI-compatible, timeout + retry TRANSIENT
      router.ts                LlmRouter (pilih provider/model, catat llm_calls)
    hitl/
      service.ts               openTask(), decideTask(), expireOverdue()
    http/
      server.ts                createServer(deps), token auth
      routes.ts                /internal/*, /healthz
    observability/
      logger.ts                log terstruktur + redaksi email/telepon
      metrics.ts               query KPI (SQL view / fungsi)
  systems/s1-maintenance/
    domain/
      extraction-schema.ts     zod schema + grounding check
      urgency.ts               decideUrgency()
      property-match.ts        matchProperty()
      duplicate.ts             findDuplicateCandidates()
      triage.ts                triage()
      reference-code.ts        nextReferenceCode()
      notifications.ts         renderTemplate()
      status.ts                status domain + transisi legal
    steps/
      ingest-email.ts          ingestEmail()
      extract.ts               step Extract
      match-property.ts        step MatchProperty
      apply-urgency.ts         step ApplyUrgency
      detect-duplicate.ts      step DetectDuplicate
      gate.ts                  step Gate (buat/ubah request, timeline)
      create-work-order.ts     step CreateWorkOrder
      notify.ts                step Notify
      pipeline.ts              PIPELINE_RECEIVED, PIPELINE_FOLLOWUP
    __tests__/                 *.test.ts (colocated per unit, bukan satu folder besar)
migrations/
  001_platform_core.sql
  002_s1_intake.sql
  003_s1_pipeline.sql
  004_platform_hitl_dlq_llm.sql
scripts/
  migrate.ts                   jalankan migrasi
  worker.ts                    loop worker (SIGTERM-safe)
  poll-email.ts                loop polling IMAP → ingestEmail()
  eval.ts                      jalankan golden dataset
docs/
  plans/s1-maintenance-email-mvp.md   (dokumen ini)
  runbooks/s1-email-operations.md     (bahasa Inggris)
  adr/0003-email-only-fase-1a-imap.md
  adr/0004-orkestrasi-outbox-worker.md
  adr/0005-kanal-hitl-fase-1a.md
fixtures/
  email/                       *.eml sintetis (multipart, html-only, balasan, auto-reply)
  golden/                      kasus ekstraksi (input + expected JSON)
```

---

## 6. Urutan Migrasi

| File | Isi | Task |
|---|---|---|
| `001_platform_core.sql` | `tenants`, `tenant_systems`, `integration_connections`, `events`, `workflow_runs`, `workflow_steps`, `idempotency_keys`, `audit_log` | Task 2–3 |
| `002_s1_intake.sql` | `s1_properties`, `s1_contacts`, `s1_requests` (+`urgency_source` `none`), `s1_request_events`, `s1_reference_counters` | Task 3 |
| `003_s1_pipeline.sql` | `s1_extractions`, `s1_notifications`, `s1_work_orders`, `s1_duplicate_links`, `s1_attachments` | Task 3, dipakai Task 8–13 |
| `004_platform_hitl_dlq_llm.sql` | `hitl_tasks`, `dlq_items`, `llm_calls` | Task 3, dipakai Task 8, 14 |

Boleh membuat semua tabel di Task 3 karena bentuknya sudah disepakati di `schema.md`; yang **tidak** boleh adalah memakai kolom yang belum dipakai kode tanpa test. `external_object_map` tidak dibuat pada 1a (tidak ada penulisan eksternal selain email; kolom `s1_notifications.provider_message_id` memadai).

---

## 7. Task

### Task 0: Amandemen dokumen + ADR (tanpa kode)

**Files:**
- Modify: `systems/s1-maintenance/context/prd.md` (§4 tabel ruang lingkup, §6 AC-1, §8 batasan, §9 Q1/Q3/Q4 dijawab)
- Modify: `systems/s1-maintenance/context/architecture.md` (§5 dependency WhatsApp → 1b, catatan IMAP)
- Modify: `systems/s1-maintenance/context/schema.md` (§4 `urgency_source`, §13 `s1_reference_counters`)
- Modify: `systems/s1-maintenance/context/design.md` (§12 D1–D4 diberi status "diputuskan di Fase 1a" atau tetap terbuka)
- Create: `docs/adr/0003-email-only-fase-1a-imap.md`, `docs/adr/0004-orkestrasi-outbox-worker.md`, `docs/adr/0005-kanal-hitl-fase-1a.md`
- Modify: `docs/adr/README.md` (daftar ADR)
- Modify: `docs/working-agreements.md` §5 (tambah baris `Rencana implementasi → docs/plans/`)
- Modify: `README.md` (roadmap: S1 = "specified, fase 1a email")

**Interfaces:** tidak ada kode.

- [ ] **Step 1: Tulis ADR-0003.** Isi wajib: konteks (tanpa kendali DNS klien, tanpa nomor WhatsApp), keputusan (IMAP polling 30 s + SMTP, mailbox khusus), alternatif ditolak (webhook provider, Gmail API OAuth, membaca inbox pribadi), konsekuensi (latensi poll masuk hitungan AC-5; state UID harus tahan restart; kuota mailbox), pemicu peninjauan (klien memberi domain/kelola DNS).
- [ ] **Step 2: Tulis ADR-0004.** Konteks: A1 di `context/architecture.md` §9 belum diputuskan. Keputusan: outbox + worker PostgreSQL, `FOR UPDATE SKIP LOCKED`, status di DB. Alternatif ditolak: Trigger.dev, Inngest, Temporal. Konsekuensi: retry hanya selama proses hidup + cron pemulihan; tidak ada UI orkestrasi.
- [ ] **Step 3: Tulis ADR-0005.** Keputusan: HITL fase 1a = HTTP internal + token tunggal + email pemberitahuan; tanpa UI; kedaluwarsa 24 jam lalu eskalasi.
- [ ] **Step 4: Perbarui PRD/architecture/schema/design** sesuai tabel §1.1 dan §1.3 dokumen ini. Kalimat yang dihapus harus dihapus, bukan ditambahi "catatan".
- [ ] **Step 5: Verifikasi konsistensi** — `grep -rn "WhatsApp" systems/s1-maintenance/context/*.md` tidak boleh menyisakan klaim bahwa WhatsApp ada di fase 1a; `grep -rn "urgency_source" systems/s1-maintenance/context/schema.md` harus memuat `none`.
- [ ] **Step 6: Checkpoint** — laporkan diff dokumen ke pemilik. Commit adalah keputusan pemilik (`docs/working-agreements.md` §3).

---

### Task 1: Kerangka runtime, config, dan test runner

**Files:** Create `package.json`, `.env.example`, `src/platform/config.ts`, `src/platform/config.test.ts`, `src/shared/ids.ts`, `src/shared/ids.test.ts`, `src/shared/time.ts`.

**Interfaces (Produces):**
```ts
// src/platform/config.ts
export type Config = {
  databaseUrl: string; testDatabaseUrl: string | null;
  tenantId: string; internalApiToken: string; internalApiPort: number;
  selfAddresses: string[];                    // alamat kita, untuk filter self-loop
  coordinatorEmails: string[];                // penerima alert
  mail: { mode: 'fixture' | 'imap'; fixtureDir: string;
          imap: { host: string; port: number; secure: boolean; user: string; password: string } | null;
          smtp: { host: string; port: number; secure: boolean; user: string; password: string; from: string } | null };
  llm: { mode: 'fake' | 'openai'; baseUrl: string | null; apiKey: string | null; model: string; timeoutMs: number };
  pollIntervalMs: number;                     // 30000
};
export function loadConfig(env?: NodeJS.ProcessEnv): Config;   // lempar error jelas bila env wajib kosong
```
```ts
// src/shared/ids.ts
export function ulid(now?: Date): string;                 // 26 karakter Crockford base32
export function newId(prefix: string, now?: Date): string; // `${prefix}_${ulid()}`
```

- [ ] **Step 1: Tulis test yang gagal** — `src/platform/config.test.ts`: `loadConfig` tanpa `DATABASE_URL` melempar `Error` yang menyebut nama variabel; `loadConfig` dengan `MAIL_MODE=imap` tanpa `IMAP_HOST` melempar; `MAIL_MODE=fixture` tidak mewajibkan `IMAP_*`; `pollIntervalMs` default 30000.
- [ ] **Step 2: Jalankan, pastikan gagal** — `node --test src/platform/config.test.ts`. Expected: FAIL `Cannot find module`.
- [ ] **Step 3: Implementasi `config.ts`** dengan `zod` (`z.object({...}).parse(process.env)` + pesan error yang menyebut variabel). Jangan menyimpan secret di objek yang di-log.
- [ ] **Step 4: Tulis test `ids.test.ts`** — panjang 26, karakter hanya Crockford, dua panggilan pada ms yang sama tetap menghasilkan nilai berbeda dan terurut leksikografis (monotonic), `newId('s1req')` diawali `s1req_`.
- [ ] **Step 5: Implementasi `ids.ts`** — timestamp 48-bit + 80-bit acak, counter dalam-process untuk ms yang sama, encoding Crockford.
- [ ] **Step 6: Tetapkan perintah uji yang benar-benar jalan** — jalankan `node --test src/**/*.test.ts`; bila shell glob tidak didukung, catat perintah yang bekerja (mis. `node --test src/`) ke `package.json` script `test`. Bukti: output test lulus ditempel di laporan.
- [ ] **Step 7: `.env.example`** — daftar variabel tanpa nilai nyata; komentar bahwa password IMAP/SMTP hanya di host, tidak pernah di repo.
- [ ] **Step 8: Checkpoint** — `node --test` hijau; `git status` tidak memuat `.env`.

---

### Task 2: Postgres lokal + migration runner

**Files:** Create `docker-compose.yml`, `src/platform/state/db.ts`, `src/platform/state/migrations.ts`, `src/platform/state/__tests__/migrations.test.ts`, `scripts/migrate.ts`, `migrations/000_schema_migrations.sql` (dibuat oleh runner, bukan file).

**Interfaces (Produces):**
```ts
export type Db = {
  query<T extends object>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (c: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};
export function createDb(url: string): Db;
export async function applyMigrations(db: Db, dir?: string): Promise<{ applied: string[]; skipped: string[] }>;
```

- [ ] **Step 1: `docker-compose.yml`** — `postgres:16-alpine`, user `operator`, dua database (`operator_platform`, `operator_platform_test`), port host 5433, volume.
- [ ] **Step 2: Tulis test gagal** — `migrations.test.ts`: (a) `applyMigrations` pada DB kosong menerapkan `001..004` berurutan dan mencatatnya di `schema_migrations`; (b) menjalankannya dua kali tidak menerapkan ulang (`applied` kedua kosong); (c) file yang gagal di tengah transaksi tidak meninggalkan tabel setengah jadi.
- [ ] **Step 3: Jalankan, pastikan gagal** — `docker compose up -d`, `TEST_DATABASE_URL=... node --test src/platform/state/__tests__/migrations.test.ts`, expected FAIL.
- [ ] **Step 4: Implementasi `db.ts`** — satu `Pool` per proses, `tx()` memakai `BEGIN/COMMIT/ROLLBACK` pada client yang sama, `query` mencatat `duration_ms` ke logger (logger minimal dulu, `console.log` JSON).
- [ ] **Step 5: Implementasi `migrations.ts`** — baca `migrations/*.sql` terurut nama, buat `schema_migrations(version TEXT PK, applied_at TIMESTAMPTZ)`, jalankan setiap file dalam satu transaksi, tolak file yang sudah tercatat tetapi checksum-nya berubah (kolom `checksum`).
- [ ] **Step 6: `scripts/migrate.ts`** — `node scripts/migrate.ts` memakai `DATABASE_URL`, mencetak `applied`/`skipped`.
- [ ] **Step 7: Jalankan test, pastikan lulus**, lalu `node scripts/migrate.ts` dua kali dan tempel outputnya.

---

### Task 3: Migrasi 001–004 + uji constraint

**Files:** Create `migrations/001_platform_core.sql`, `migrations/002_s1_intake.sql`, `migrations/003_s1_pipeline.sql`, `migrations/004_platform_hitl_dlq_llm.sql`; Test: `src/platform/state/__tests__/schema-constraints.test.ts`.

**Interfaces (Produces):** tabel sesuai `context/schema.md` §3 dan `systems/s1-maintenance/context/schema.md` §2–§10, ditambah:
```sql
s1_reference_counters (tenant_id TEXT, year INT, last_value INT NOT NULL, PRIMARY KEY (tenant_id, year))
s1_requests.urgency_source CHECK (urgency_source IN ('none','rule','model','human'))
   + CHECK (status <> 'new' OR urgency_source = 'none')  -- baseline hanya saat new
s1_requests UNIQUE (run_id)                              -- satu request per run; follow-up memakai run baru
```

- [ ] **Step 1: Tulis test gagal** — delapan assertion: (1) `idempotency_keys` menolak baris kedua dengan `(tenant_id, scope, key)` sama; (2) `events` menolak `(tenant_id, source, external_id)` sama; (3) `s1_notifications` menolak template sama untuk `to_ref` sama; (4) `s1_requests` menolak `status='bogus'`; (5) `s1_requests` menolak `duplicate_of = id`; (6) `workflow_steps` menolak `(run_id, step_name, attempt)` sama; (7) `s1_requests` menolak `status='triage_ready'` dengan `urgency_source='none'`; (8) `s1_work_orders` menolak dua baris untuk `request_id` sama.
- [ ] **Step 2: Jalankan, pastikan gagal.**
- [ ] **Step 3: Tulis keempat file migrasi** — setiap file diawali komentar: tujuan, tabel yang dibuat, cara rollback manual (daftar `DROP TABLE` berurutan terbalik). Nama constraint mengikuti `context/schema.md` §2 (`<tabel>_<kolom>_key|fkey|check`). Index sesuai dokumen sistem `schema.md` §4.
- [ ] **Step 4: Jalankan migrasi + test**, pastikan delapan assertion lulus.
- [ ] **Step 5: Uji isolasi tenant tingkat skema** — test menambahkan dua tenant, memastikan query yang lupa `tenant_id` tertangkap oleh helper repository (Task 4), bukan oleh database.
- [ ] **Step 6: Checkpoint** — tempel output `\d` untuk empat tabel inti sebagai bukti.

---

### Task 4: Repository, tenant resolution, audit

**Files:** Create `src/platform/state/repositories.ts`, `src/platform/tenancy/tenant-context.ts`, `src/platform/tenancy/system-config.ts`, `src/platform/state/audit.ts`; Tests colocated.

**Interfaces (Produces):**
```ts
export type TenantContext = { tenantId: string; systemKey: string; locale: string; timezone: string;
  limits: { monthlyLlmCostUsd: number; maxRetries: number } };
export async function resolveTenantByInboundAddress(db: Db, address: string): Promise<TenantContext | null>;
export async function readSystemConfig(db: Db, tenantId: string): Promise<{
  thresholds: { category: number; property: number; duplicate: number; conflictGap: number };
  duplicateWindowHours: number; urgencyRules: { ruleId: string; keywords: string[]; minUrgency: Urgency }[];
}>;
export async function writeAudit(db: Db, e: { tenantId: string; actorType: 'system'|'human'; actorId?: string;
  action: string; objectType?: string; objectId?: string; before?: unknown; after?: unknown; runId?: string }): Promise<void>;
```
Setiap fungsi repository menerima `tenantId` sebagai parameter pertama dan **selalu** memakainya di `WHERE`.

- [ ] **Step 1: Test gagal** — `resolveTenantByInboundAddress` mengembalikan `null` untuk alamat tak dikenal; `readSystemConfig` mengembalikan ambang default K5 bila `tenant_systems.config` kosong; `writeAudit` menolak `UPDATE`/`DELETE` (test memanggil `UPDATE audit_log` lewat `db.query` dan mengharapkan error dari trigger/privilege — bila tidak ada, cukup assertion bahwa tabel tidak dipakai ulang).
- [ ] **Step 2: Implementasi** — mapping alamat masuk disimpan di `tenants.settings.inbound_addresses` (`TEXT[]`), dibaca case-insensitive, harus cocok tepat satu tenant.
- [ ] **Step 3: Test isolasi tenant** — dua tenant, `listRequests(db, tenantA)` tidak pernah mengembalikan baris tenant B; jalankan untuk `s1_requests` dan `s1_work_orders` (wajib menurut `systems/s1-maintenance/context/rules.md` §7).
- [ ] **Step 4: Implementasi `system-config.ts`** — default ambang dari K5, kata kunci darurat dari design §3, dibaca dari config tenant bila ada; perubahan config tidak butuh deploy.
- [ ] **Step 5: Checkpoint.**

---

### Task 5: Adapter email masuk (fixture + IMAP) dan normalisasi MIME

**Files:** Create `src/platform/adapters/email/{types,normalize,filter,fixture-source,imap-source}.ts`; `fixtures/email/*.eml`; Tests `__tests__/normalize.test.ts`, `__tests__/filter.test.ts`.

**Interfaces (Produces):**
```ts
export type InboundEmail = {
  messageId: string;                       // lowercase, tanpa < >
  from: { address: string; name: string | null };
  to: { address: string; name: string | null }[];
  subject: string | null; date: Date | null;
  text: string | null; html: string | null;
  inReplyTo: string | null; references: string[];
  autoSubmitted: string | null; precedence: string | null; listId: string | null;
  attachments: { filename: string | null; mimeType: string; bytes: number; checksumSha256: string }[];
};
export interface MailSource { poll(): Promise<InboundEmail[]>; }
export function parseEml(raw: Buffer): Promise<InboundEmail>;
export function stripQuotedReply(text: string): string;      // buang "On ... wrote:" dan "> " block
export type SkipReason = 'self' | 'auto_submitted' | 'bulk' | 'no_message_id' | 'list' | 'bounce' | 'oversize';
export function classifyInbound(e: InboundEmail, self: { addresses: string[]; maxBytes?: number }): { accept: true } | { accept: false; reason: SkipReason };
```

- [ ] **Step 1: Buat fixture** — minimal enam file: (a) teks polos, (b) multipart/alternative HTML+saja, (c) quoted-printable dengan charset ISO-8859-1, (d) balasan dengan kutipan `On ... wrote:` + `>` block, (e) auto-reply (`Auto-Submitted: auto-replied`), (f) multipart dengan lampiran PNG 2 KB.
- [ ] **Step 2: Test gagal** — `parseEml` menormalkan `Message-ID` (tanpa `<>`, lowercase); (b) menghasilkan `text` non-null meski hanya HTML (konversi teks minimal: buang tag, decode entity); (c) charset ter-decode benar (assert karakter non-ASCII); (d) `stripQuotedReply` menyisakan hanya kalimat pelapor; (e) `classifyInbound` menolak dengan `auto_submitted`; (f) lampiran menghasilkan `checksumSha256` stabil untuk isi sama.
- [ ] **Step 3: Jalankan, pastikan gagal** — `node --test src/platform/adapters/email/__tests__/`.
- [ ] **Step 4: Implementasi `normalize.ts`** memakai `mailparser`; konversi HTML→teks ditulis sendiri (≤ 30 baris, tanpa dependency baru).
- [ ] **Step 5: Implementasi `filter.ts`** — urutan pemeriksaan: `no_message_id` → `self` (alamat pengirim ∈ `selfAddresses`) → `auto_submitted`/`bulk`/`list`/`bounce` → `oversize`. Alasan penolakan dikembalikan, bukan di-log di dalam filter.
- [ ] **Step 6: Implementasi `FixtureMailSource`** (folder → urut nama file → `parseEml`, hanya file yang belum pernah dikembalikan dalam proses) dan `ImapMailSource` (`imapflow`, `uid` state disimpan di file `.imap-state.json` di luar repo atau di tabel `tenant_systems.config`, timeout koneksi 15 s, `poll()` mengembalikan `[]` bila tidak ada pesan baru).
- [ ] **Step 7: Test `ImapMailSource`** — tanpa server IMAP, uji hanya kontrak: `poll()` dengan konfigurasi tidak lengkap melempar error yang menyebut variabel; tidak ada percobaan koneksi jaringan di test.
- [ ] **Step 8: Checkpoint** — 6 fixture ter-parse; filter punya test untuk setiap `SkipReason`.

---

### Task 6: Ingest email → event + run (idempotensi tingkat event)

**Files:** Create `src/systems/s1-maintenance/steps/ingest-email.ts`; Test `__tests__/ingest-email.test.ts`.

**Interfaces (Produces):**
```ts
export type IngestResult =
  | { kind: 'created'; eventId: string; runId: string }
  | { kind: 'duplicate'; eventId: string }
  | { kind: 'skipped'; reason: SkipReason }
  | { kind: 'unknown_recipient'; address: string };
export async function ingestEmail(deps: { db: Db; config: Config }, email: InboundEmail): Promise<IngestResult>;
```

Aturan yang dikunci:
- `idempotency_key = "email:" + messageId`; `events.external_id = messageId`; `source = 'email'`.
- `events.type = 'maintenance.request.received'` untuk pesan baru, `'maintenance.request.followup'` bila `inReplyTo`/`references` menunjuk pesan kita (ditentukan Task 15; Task 6 hanya menulis `received`).
- `raw_payload` disimpan **tanpa** isi lampiran; PII dipertahankan di sini (bukan di log), sesuai `rules.md` §5.1.
- Insert `events` + `workflow_runs` (status `RECEIVED`) dalam **satu transaksi**.
- Alamat penerima tak dikenal → `unknown_recipient`, tidak ada baris apa pun.

- [ ] **Step 1: Test gagal** — (1) kirim email sama dua kali → panggilan kedua `{kind:'duplicate'}`, `count(events)=1`, `count(workflow_runs)=1`; (2) alamat tak dikenal → `unknown_recipient`, tidak ada baris; (3) `auto_submitted` → `skipped`, tidak ada baris; (4) email dari alamat kita sendiri → `skipped:self`.
- [ ] **Step 2: Implementasi**, dengan `INSERT ... ON CONFLICT (tenant_id, source, external_id) DO NOTHING RETURNING id` sebagai penjaga; bila tidak ada baris kembali → `duplicate`.
- [ ] **Step 3: Test konkurensi** — dua `ingestEmail` paralel (`Promise.all`) untuk email yang sama → tepat satu `created`, satu `duplicate`.
- [ ] **Step 4: Test isolasi** — tenant A dan B mengirim `Message-ID` identik → dua baris `events` berbeda tenant, keduanya `created`.
- [ ] **Step 5: Checkpoint** — bukti: output test + `SELECT count(*) FROM events`.

---

### Task 7: Worker orkestrasi (claim, resume, retry, DLQ)

**Files:** Create `src/platform/orchestration/{types,worker,run-state}.ts`; Test `__tests__/worker.test.ts`.

**Interfaces (Produces):**
```ts
export type StepContext = { db: Db; config: Config; tenant: TenantContext; runId: string;
  stepName: string; attempt: number; previous: Record<string, unknown> };
export type HitlReason = 'low_confidence' | 'possible_duplicate' | 'rule_conflict';
export type StepResult =
  | { kind: 'continue'; output?: unknown }
  | { kind: 'wait_human'; reason: HitlReason; output?: unknown }   // hanya untuk HITL yang punya task
  | { kind: 'reject'; reason: string }
  | { kind: 'done'; output?: unknown };                            // termasuk needs_info: run COMPLETED
export type Step = { name: string; run(ctx: StepContext): Promise<StepResult> };
export type Pipeline = { eventType: string; steps: Step[] };
export async function runOnce(deps: { db: Db; config: Config }, pipeline: Pipeline,
  opts?: { now?: Date; limit?: number }): Promise<RunOutcome[]>;
export function backoffMs(attempt: number, baseMs?: number): number;   // 30s * 2^(n-1) + jitter 0..20%
```

Aturan yang dikunci:
- Claim: `SELECT ... FROM workflow_runs WHERE status IN ('RECEIVED','READY','EXECUTING','RETRY_SCHEDULED') AND (next_retry_at IS NULL OR next_retry_at <= now()) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT n`.
- Langkah yang sudah `succeeded` **tidak dijalankan ulang**; output dibaca dari `workflow_steps.output` ke `previous`. Pemeriksaan langkah memakai `workflow_steps` (`UNIQUE (run_id, step_name, attempt)`).
- `continue` → langkah berikutnya; `wait_human` → run `NEEDS_HUMAN`, `resume_at` diisi; `reject` → `REJECTED`; `done` → `COMPLETED`.
- Error `TRANSIENT` → `RETRY_SCHEDULED` + `next_retry_at`, `attempt+1`; `AUTH` → retry sekali lalu `FAILED_TERMINAL`; `VALIDATION`/`BUSINESS_RULE` → `NEEDS_HUMAN`; `PERMANENT` → `FAILED_TERMINAL` + baris `dlq_items`.
- Setiap transisi menulis `workflow_steps` + `audit_log` (`run.transitioned`, `before`/`after` status).

- [ ] **Step 1: Test gagal** — (1) pipeline dua langkah: langkah kedua melempar `TransientError` → run `RETRY_SCHEDULED`, `next_retry_at` ≈ `backoffMs(1)`; (2) `runOnce` dipanggil lagi setelah `now` lewat → langkah pertama **tidak** dipanggil ulang (spy counter = 1), langkah kedua jalan; (3) error `PERMANENT` → `FAILED_TERMINAL` + satu baris `dlq_items`; (4) dua worker paralel pada satu run → hanya satu yang memproses (uji `SKIP LOCKED` dengan dua koneksi); (5) `backoffMs` monoton naik dan mengandung jitter (dua panggilan nilai berbeda).
- [ ] **Step 2: Jalankan, pastikan gagal.**
- [ ] **Step 3: Implementasi `types.ts` + `run-state.ts`** — `transition()` satu-satunya jalan mengubah status; menolak transisi yang tidak ada di tabel `context/design.md` §3.4.
- [ ] **Step 4: Implementasi `worker.ts`**, termasuk `PG_TYPES`/`Date` handling dan timeout transaksi (statement_timeout 30 s).
- [ ] **Step 5: Test pemulihan setelah proses mati** — simulasikan dengan menghentikan `runOnce` di tengah (throw setelah `workflow_steps` langkah pertama `succeeded`), buat `Db` baru, `runOnce` lagi → hasil akhir tetap benar dan tidak ada langkah ganda.
- [ ] **Step 6: Checkpoint** — tempel tabel `workflow_runs`/`workflow_steps` dari test.

---

### Task 8: LLM router + langkah ekstraksi + grounding

**Files:** Create `src/platform/llm/{types,fake-provider,openai-provider,router}.ts`, `src/systems/s1-maintenance/domain/extraction-schema.ts`, `src/systems/s1-maintenance/steps/extract.ts`, `src/systems/s1-maintenance/prompts/extract-v1.ts`, `fixtures/golden/*.json`; Tests colocated.

**Interfaces (Produces):**
```ts
export interface LlmProvider { readonly id: string; complete(req: LlmRequest): Promise<LlmResponse>; }
export type LlmRequest = { system: string; user: string; model: string; maxOutputTokens: number; timeoutMs: number; responseFormat: 'json' };
export type LlmResponse = { text: string; model: string; inputTokens: number; outputTokens: number; costUsd: number; latencyMs: number };
export class LlmRouter { constructor(provider: LlmProvider, deps: { db: Db; tenant: TenantContext; runId: string; promptVersion: string });
  async extract(input: { rawText: string }): Promise<{ parsed: unknown; response: LlmResponse; attempt: number }>; }
export const MAINTENANCE_EXTRACTION_SCHEMA: z.ZodType<MaintenanceExtraction>;
export function enforceGroundedReferences(v: MaintenanceExtraction, sourceText: string): {
  value: MaintenanceExtraction; dropped: string[] };   // ref yang tidak ada di teks → null
export function computeMissingFields(v: MaintenanceExtraction): string[];
```

- [ ] **Step 1: Test gagal** — (1) `FakeLlmProvider` mengembalikan JSON valid → `parsed` sesuai; (2) JSON cacat (field hilang) → satu percobaan perbaikan, lalu error kelas `VALIDATION`; (3) `enforceGroundedReferences` men-null-kan `property_reference` yang tidak muncul di teks (model mengarang) dan mencatatnya di `dropped`; (4) `computeMissingFields` mengisi `missing_fields` dari skema, bukan dari model; (5) setiap panggilan menulis satu baris `llm_calls` (model, token, biaya, tenant, run) dan biaya dijumlahkan — test memaksa `costUsd` melewati `limits.monthlyLlmCostUsd` → panggilan ditolak, bukan hanya dicatat.
- [ ] **Step 2: Implementasi `fake-provider.ts`** — menerima daftar respons berurutan atau fungsi `(req) => string`; mencatat request untuk assertion.
- [ ] **Step 3: Implementasi `openai-provider.ts`** — `fetch` + `AbortSignal.timeout`, retry `TRANSIENT` (3×, backoff), tidak pernah mencatat prompt berisi PII ke log.
- [ ] **Step 4: `extract.ts`** — langkah pipeline bernama `extract`: panggil router, validasi zod, ground referensi, `computeMissingFields`, simpan `s1_extractions` (attempt, raw, validated, schema_valid, per_field_confidence). Output langkah = objek tervalidasi (dipakai langkah berikut lewat `previous`).
- [ ] **Step 5: Golden dataset 20 kasus** — `fixtures/golden/<slug>.json` berisi `{ input: {subject, text}, expected: {issue_category, urgency, property_reference, unit_reference, missing_fields} }`. Wajib mencakup: teks kosong, HTML-sisa, bahasa campur ID/EN, dua properti disebut sekaligus, tidak ada properti, darurat listrik, darurat air, keluhan berulang dengan kata berbeda.
- [ ] **Step 6: `scripts/eval.ts`** — hitung `field_accuracy` per field + confusion matrix kategori, cetak ringkas, exit code 1 bila di bawah ambang (kategori ≥ 0,85; urgensi ≥ 0,95 pada kasus darurat). Dijalankan dengan provider nyata atau rekaman; **bukan** bagian `npm test`.
- [ ] **Step 7: Checkpoint** — tempel output `node scripts/eval.ts` (boleh dengan provider fake + rekaman) dan daftar kasus yang gagal.

---

### Task 9: Urgensi deterministik + pencocokan properti

**Files:** Create `src/systems/s1-maintenance/domain/{urgency,property-match}.ts`, `src/systems/s1-maintenance/steps/{apply-urgency,match-property}.ts`; Tests colocated; `src/shared/text.ts` (normalisasi + similarity).

**Interfaces (Produces):**
```ts
export function decideUrgency(i: { text: string; modelUrgency: Urgency; category: IssueCategory;
  rules: UrgencyRule[] }): { urgency: Urgency; source: 'rule'|'model'; raisedBy: string[] };
export type PropertyRow = { id: string; label: string; unitReference: string | null; normalizedAddress: string;
  aliases: string[]; isActive: boolean };
export type ContactRow = { id: string; email: string | null; phoneE164: string | null; propertyId: string | null; role: string };
export type PropertyMatchResult = { propertyId: string | null; score: number;
  method: 'contact'|'unit_exact'|'label_exact'|'address'|'fuzzy'|null;
  candidates: { propertyId: string; score: number; method: string }[]; conflict: boolean };
export function normalizeAddress(s: string): string;
export function matchProperty(i: { refs: { property: string|null; unit: string|null; contactEmail: string|null };
  properties: PropertyRow[]; contacts: ContactRow[]; thresholds: { accept: number; conflictGap: number } }): PropertyMatchResult;
```

Aturan yang dikunci (dari design §3–§4, jangan ditafsir ulang):
- Aturan hanya menaikkan; `emergency` tidak bisa diturunkan oleh model **atau** config tenant.
- Setiap kenaikan dicatat dengan `reason = 'rule:keyword:<kata>'`; pencocokan menyimpan seluruh kandidat + skor di `s1_request_events.payload`.
- Di bawah ambang → `propertyId = null` (tidak menebak). Selisih skor dua kandidat teratas < `conflictGap` → `conflict: true`.

- [ ] **Step 1: Test gagal (urgensi)** — satu test per baris tabel design §3, termasuk: model bilang `routine` + teks memuat `flood` → `emergency`; model bilang `emergency` + tidak ada kata kunci → tetap `emergency` (model boleh menaikkan); kategori `safety` → minimal `urgent`; kata kunci dari config tenant menambah (`tenant rules override default, tanpa menghapus`).
- [ ] **Step 2: Test gagal (pencocokan)** — `unit_exact` menang atas fuzzy; alamat dinormalisasi (`St.` = `Street`, `Apt 4B` = `Unit 4B`); dua properti skor 0,86 dan 0,84 dengan `conflictGap 0,05` → `conflict: true`; tidak ada kandidat → `null` + `candidates: []`; master kosong → `propertyId: null` dan langkah mengembalikan `VALIDATION` (bukan crash).
- [ ] **Step 3: Implementasi `text.ts`** — `normalizeAddress`, `similarity` (token set + Levenshtein ternormalisasi, tanpa dependency).
- [ ] **Step 4: Implementasi `urgency.ts`** dan langkah `apply-urgency`.
- [ ] **Step 5: Implementasi `property-match.ts`** dan langkah `match-property` (baca `s1_properties`/`s1_contacts` tenant; master kosong = kegagalan yang terlihat, sesuai rules §2.1).
- [ ] **Step 6: Checkpoint** — tempel jumlah test per aturan.

---

### Task 10: Detektor duplikat

**Files:** Create `src/systems/s1-maintenance/domain/duplicate.ts`, `src/systems/s1-maintenance/steps/detect-duplicate.ts`; Test colocated.

**Interfaces (Produces):**
```ts
export async function findDuplicateCandidates(db: Db, i: { tenantId: string; propertyId: string | null;
  category: IssueCategory; description: string; excludeRequestId?: string; now?: Date;
  windowHours?: number; threshold?: number }): Promise<{ requestId: string; score: number }[]>;
```

- [ ] **Step 1: Test gagal** — properti sama + kategori sama + 71 jam + skor ≥ 0,72 → kandidat; 73 jam → tidak; kategori beda → tidak; properti `null` → tidak ada kandidat (tidak boleh mencocokkan lintas properti); request pembanding `closed`/`rejected` → tidak; skor 0,71 → tidak.
- [ ] **Step 2: Implementasi** — query memakai index `(tenant_id, property_id, issue_category, opened_at DESC)`; skor dihitung di aplikasi dari `description_normalized`; hasil diurutkan menurun, maksimum 3 kandidat disimpan.
- [ ] **Step 3: Test bahwa tidak ada penggabungan otomatis** — kandidat ditemukan → langkah mengembalikan `wait_human: possible_duplicate`; `s1_requests.duplicate_of` tetap `NULL`; tidak ada work order.
- [ ] **Step 4: Checkpoint.**

---

### Task 11: Triage gate + pembuatan/pembaruan `s1_requests`

**Files:** Create `src/systems/s1-maintenance/domain/{triage,status,reference-code}.ts`, `src/systems/s1-maintenance/steps/gate.ts`; Test colocated.

**Interfaces (Produces):**
```ts
export type GateDecision = { kind: 'auto' } | { kind: 'needs_info'; missing: string[] }
  | { kind: 'hitl'; reason: 'low_confidence'|'possible_duplicate'|'rule_conflict' };
export function triage(i: { extraction: MaintenanceExtraction; property: PropertyMatchResult; duplicates: {requestId:string;score:number}[];
  thresholds: { category: number; property: number } }): GateDecision;
export async function nextReferenceCode(db: Db, tenantId: string, now?: Date): Promise<string>;  // MR-2026-0001
```
Gate bertanggung jawab membuat baris `s1_requests` (status `new` tidak pernah dipakai lagi setelah gate) dan menulis `s1_request_events`: `received`, `extracted`, `property_matched`, `urgency_raised`, `duplicate_flagged`, `status_changed`.

- [ ] **Step 1: Test gagal** — enam baris tabel design §6: properti `null` → `needs_info`; kategori `other` tanpa deskripsi → `needs_info`; keyakinan kategori 0,69 → `hitl low_confidence`; keyakinan properti 0,84 → `hitl low_confidence`; ada kandidat duplikat → `hitl possible_duplicate`; semua bersih → `auto`; `emergency` bersih → `auto` **dan** penanda `emergency: true` di output (dipakai Task 12).
- [ ] **Step 2: Test `nextReferenceCode`** — 50 panggilan paralel menghasilkan 50 kode unik berurutan tanpa gap; tahun berganti → mulai dari 1.
- [ ] **Step 3: Implementasi `status.ts`** — tabel transisi legal domain (design §1.1); `transitionRequest()` menolak transisi ilegal dan menulis `status_changed`.
- [ ] **Step 4: Implementasi `gate.ts`** — `auto` → request `triage_ready`, output berisi payload untuk work order + notifikasi; `needs_info` → `needs_info` + output daftar field yang ditanyakan; `hitl` → `wait_human`.
- [ ] **Step 5: Test** — `gate` dua kali pada run yang sama (resume) tidak membuat dua `s1_requests`; penjaganya `UNIQUE (run_id)` dari migrasi 002, jadi kegagalan kedua muncul sebagai constraint error yang ditangani sebagai `BUSINESS_RULE`, bukan request ganda.
- [ ] **Step 6: Checkpoint** — tempel timeline satu request dari `s1_request_events`.

---

### Task 12: Notifikasi keluar + anti-duplikat

**Files:** Create `src/platform/adapters/email/smtp-sender.ts`, `src/systems/s1-maintenance/domain/notifications.ts`, `src/systems/s1-maintenance/steps/notify.ts`; Test colocated.

**Interfaces (Produces):**
```ts
export async function sendMail(cfg: Config['mail']['smtp'], m: { to: string; subject: string; text: string;
  messageId: string; inReplyTo?: string; references?: string[] }): Promise<{ providerMessageId: string | null }>;
export function renderTemplate(k: TemplateKey, data: Record<string, unknown>, locale: string): { subject: string; text: string };
export async function sendNotification(deps: { db: Db; config: Config; tenant: TenantContext }, i: {
  requestId: string; referenceCode: string; templateKey: TemplateKey; toRef: string;
  data: Record<string, unknown>; inReplyTo?: string }): Promise<{ notificationId: string;
  status: 'sent' | 'skipped_duplicate' | 'undeliverable' }>;
```

Aturan yang dikunci:
- `Message-ID` keluar dibuat sendiri: `<s1ntf_...@<domain pengirim>>`, disimpan di `provider_message_id` — **ini kunci threading Task 15**.
- `inReplyTo` = `Message-ID` masuk, sehingga email klien menampilkan thread.
- Unique `(tenant_id, request_id, template_key, to_ref)` → pengiriman kedua `skipped_duplicate` tanpa memanggil SMTP.
- `request_ack` pertama mengisi `s1_requests.first_response_at` (dasar AC-5).
- `needs_info` maksimal 2 kali per request; `emergency_alert` tidak menunggu gate selesai (dipanggil dari langkah gate bila `emergency`).
- Tidak pernah membalas ke `selfAddresses`; template tidak memuat janji jadwal/biaya.

- [ ] **Step 1: Test gagal** — (1) kirim `request_ack` dua kali → panggilan SMTP 1, keduanya `sent`/`skipped_duplicate`, `count(s1_notifications)=1` (AC-7); (2) SMTP 5xx/timeout → `TransientError` dilempar (run `RETRY_SCHEDULED`, bukan status `failed`), dan setelah 3× tetap tercatat di `s1_notifications.error`; (3) SMTP 550/551/553 → `undeliverable`, tanpa retry; (4) template `request_ack` memuat `reference_code`; (5) alamat tujuan sama dengan `selfAddresses` → ditolak sebelum SMTP; (6) `first_response_at` terisi setelah ack pertama dan tidak berubah pada ack berikutnya.
- [ ] **Step 2: Implementasi `smtp-sender.ts`** (`nodemailer`, timeout 15 s, tanpa logging body).
- [ ] **Step 3: Implementasi `notifications.ts`** — template EN (locale `en`) + ID (`id`) untuk empat template; bahasa mengikuti `tenant.locale`, dengan fallback EN.
- [ ] **Step 4: Implementasi `notify.ts`** — baca output gate, tentukan template yang dikirim, hormati batas, catat `notified` di timeline.
- [ ] **Step 5: Test AC-5 di level unit** — dengan fake SMTP, ukur `first_response_at - opened_at` < 120 s pada seluruh kasus uji (tanpa latensi IMAP).
- [ ] **Step 6: Checkpoint** — tempel isi `s1_notifications` dari test: satu ack, satu alert, nol duplikat.

---

### Task 13: Work order lokal + ekspor CSV

**Files:** Create `src/systems/s1-maintenance/steps/create-work-order.ts`, `src/systems/s1-maintenance/export/csv.ts`; Test colocated.

**Interfaces (Produces):**
```ts
export async function createWorkOrder(db: Db, i: { tenantId: string; requestId: string; runId: string;
  assigneeType?: 'vendor'|'technician'|'internal' }): Promise<{ workOrderId: string; created: boolean }>;
export function toCsv(rows: RequestExportRow[]): string;
```

- [ ] **Step 1: Test gagal** — satu WO per request (`UNIQUE (request_id)`), panggilan kedua `created: false` tanpa error; WO dibuat hanya bila request `triage_ready` (aturan `rules.md` §8.4); CSV berisi kolom `reference_code, opened_at, property_label, unit_reference, issue_category, urgency, status, description, assigned_to, completion_note` dan meng-escape koma/kutip/baris baru.
- [ ] **Step 2: Implementasi**, termasuk penanda bahwa PMS tidak dikonfigurasi → catat `external_provider = null` dan **jangan** gagal.
- [ ] **Step 3: Test** — request `needs_info` tidak menghasilkan WO.
- [ ] **Step 4: Checkpoint** — tempel CSV 3 baris.

---

### Task 14: HITL + HTTP internal

**Files:** Create `src/platform/hitl/service.ts`, `src/platform/http/{server,routes}.ts`, `src/platform/http/auth.ts`, `scripts/serve.ts`; Test `__tests__/http.test.ts`.

**Interfaces (Produces):**
```ts
export async function openTask(db: Db, i: { tenantId: string; runId: string; reason: HitlReason;
  summary: string; proposed: unknown; expiresInHours?: number }): Promise<{ taskId: string }>;
export async function decideTask(db: Db, i: { tenantId: string; taskId: string; decision: 'approve'|'edit'|'reject';
  payload?: unknown; decidedBy: string }): Promise<{ resumed: boolean }>;
export async function expireOverdue(db: Db, now?: Date): Promise<number>;
export function createServer(deps: { db: Db; config: Config; pipeline: Pipeline }): http.Server;
```
Endpoint: `GET /healthz`, `GET /internal/requests?status=`, `GET /internal/requests/:id` (request + timeline + extraction valid + notifikasi), `POST /internal/requests/:id/assign`, `POST /internal/requests/:id/close`, `GET /internal/hitl`, `POST /internal/hitl/:id/decision`, `GET /internal/kpi?from=&to=`.

- [ ] **Step 1: Test gagal** — tanpa token → 401; token salah → 401; `GET /internal/requests/:id` milik tenant lain → 404 (bukan 403, jangan membocorkan keberadaan); `POST /internal/hitl/:id/decision` `approve` → task terisi `decided_*`, run kembali `READY` dan diproses worker, `audit_log` bertambah; `reject` tanpa alasan → 400; task kedaluwarsa → 409 dan run `EXPIRED`.
- [ ] **Step 2: Implementasi `auth.ts`** — bandingkan token dengan `crypto.timingSafeEqual`.
- [ ] **Step 3: Implementasi service HITL** — `openTask` idempoten per `(run_id, reason)` (unique), `expires_at` default 24 jam.
- [ ] **Step 4: Implementasi routes + `scripts/serve.ts`** — body limit 64 KB, semua error jadi JSON `{error, class}`, tanpa stack trace ke klien.
- [ ] **Step 5: Test alur penuh lewat HTTP** — buat run yang `wait_human`, decision `edit` dengan koreksi `property_id`, worker lanjut, request `triage_ready`, WO dibuat.
- [ ] **Step 6: Checkpoint** — tempel transkrip `curl` (4 perintah) + output JSON.

---

### Task 15: Balasan thread → request yang sama

**Files:** Modify `src/systems/s1-maintenance/steps/ingest-email.ts`, `src/systems/s1-maintenance/steps/{extract,gate}.ts`; Create `src/systems/s1-maintenance/steps/followup.ts`; Test `__tests__/threading.test.ts`.

**Interfaces (Produces):**
```ts
export async function resolveThread(db: Db, i: { tenantId: string; email: InboundEmail }): Promise<{
  requestId: string; kind: 'reply_to_notification' | 'reply_in_thread' } | null>;
export const PIPELINE_FOLLOWUP: Pipeline;   // eventType 'maintenance.request.followup'
```

Aturan yang dikunci:
- Resolusi thread mencoba: `s1_notifications.provider_message_id` = `inReplyTo` → `events.external_id` (inbound sebelumnya di request yang sama) → rantai `references[]` → `null`.
- Ditemukan & request `needs_info` → ekstraksi ulang dengan teks gabungan (pesan awal + balasan), lalu gate ulang. Field yang sudah ada tidak ditimpa `null`.
- Ditemukan & request `triage_ready`/setelahnya → lampirkan sebagai `note_added` di timeline; **tidak** membuat request/WO baru; tidak mengirim `request_ack` kedua.
- Tidak ditemukan → perilaku Task 6 (request baru, tetap melewati detektor duplikat).
- `Re:`/`Fwd:` **tanpa** `inReplyTo` yang cocok → request baru (subjek bukan bukti).

- [ ] **Step 1: Test gagal** — (1) `request_ack` terkirim → pelapor balas dengan `In-Reply-To` = `Message-ID` kita → `count(s1_requests)` tetap 1, timeline bertambah `note_added`; (2) balasan mengisi properti yang kurang pada request `needs_info` → status jadi `triage_ready`, WO satu; (3) balasan kedua dengan `Message-ID` baru tetapi `References` memuat pesan pertama → tetap satu request; (4) `Fwd:` dari orang lain tanpa referensi → request baru; (5) balasan dari alamat berbeda (pasangan penyewa) → menempel lewat referensi, bukan alamat; (6) dua balasan identik (Message-ID sama) → satu event.
- [ ] **Step 2: Implementasi `resolveThread` + `followup.ts`.**
- [ ] **Step 3: Perbarui `ingest-email.ts`** untuk memilih `event.type` dan melampirkan `request_id` di `events.payload`.
- [ ] **Step 4: Test end-to-end lewat dua `ingestEmail` + worker**, bukan memanggil fungsi internal.
- [ ] **Step 5: Checkpoint** — tempel timeline lengkap: received → ack → reply → needs_info terisi → WO.

---

### Task 16: Observability, KPI, alert

**Files:** Create `src/platform/observability/{logger,metrics,alerts}.ts`, `scripts/alerts.ts`, `src/platform/observability/__tests__/*.test.ts`; Modify `docs/runbooks/s1-email-operations.md` (dibuat Task 17).

**Interfaces (Produces):**
```ts
export function log(level: 'info'|'warn'|'error', event: string, f: Record<string, unknown>): void;  // JSON satu baris, redaksi
export function redact(s: string): string;      // email → a***@domain, telepon → +62***1234
export async function kpi(db: Db, i: { tenantId: string; from: Date; to: Date }): Promise<{
  received: number; autoTriageRatio: number; hitlOpen: number; duplicateCandidates: number;
  duplicatesPrevented: number; needsInfoRatio: number; touchesPerRequest: number;
  firstResponseP95Seconds: number; resolutionMedianHours: number | null }>;
export async function checkAlerts(db: Db, now?: Date): Promise<{ code: string; severity: 'warn'|'critical'; detail: string }[]>;
```

- [ ] **Step 1: Test gagal** — `redact` menyamarkan email dan telepon tetapi mempertahankan domain; `log` tidak pernah mengeluarkan field bernama `password`/`apiKey`/`token` (test dengan objek yang memuatnya → output tidak memuat nilai); `kpi` menghitung `firstResponseP95Seconds` dari data uji (assert angka pasti); empat alert dari design §10 memicu pada data yang disiapkan (master kosong, HITL >10 & tertua >4 jam, kegagalan notifikasi >5%/1 jam, emergency tanpa balasan 5 menit) dan **tidak** memicu pada data sehat.
- [ ] **Step 2: Implementasi `logger.ts`** — field wajib `timestamp, level, tenant_id, system_key, run_id, step, event, error_class, duration_ms`.
- [ ] **Step 3: Implementasi `metrics.ts`** — SQL agregat, tanpa `raw_payload`.
- [ ] **Step 4: `scripts/alerts.ts`** — satu kali jalan (cron eksternal), exit code 1 bila ada `critical`.
- [ ] **Step 5: Test** — jalankan `kpi` pada 20 request fixture, tempel angka.
- [ ] **Step 6: Checkpoint.**

---

### Task 17: Suite penerimaan AC-1…AC-8, runbook, dan laporan

**Files:** Create `src/systems/s1-maintenance/__tests__/acceptance.test.ts`, `docs/runbooks/s1-email-operations.md`; Modify `README.md` (status S1).

**Interfaces:** hanya memakai API publik task sebelumnya.

- [ ] **Step 1: Tulis test penerimaan** (satu test per AC, nama test memuat kode AC):
  - `AC-1 same Message-ID twice → one request, one work order` — kirim 5×, assert `count(s1_requests)=1`, `count(s1_work_orders)=1`, `count(s1_duplicate_links)` tidak bertambah tanpa keputusan.
  - `AC-2 request without property → needs_info, never auto WO` — `property_reference` tidak ada di master → status `needs_info`, `count(s1_work_orders)=0`.
  - `AC-3 keyword flood overrides model routine → emergency` — provider fake menjawab `routine`, teks memuat `flood` → `urgency=emergency`, `urgency_source='rule'`, timeline memuat `rule:keyword:flood`.
  - `AC-4 every request has full trail` — untuk 100% fixture: ada `received`, `extracted`, `property_matched`/`needs_info`, `notified`.
  - `AC-5 first response ≤ 120 s for ≥ 95%` — hitung dari `first_response_at - opened_at` pada 20 fixture (fake SMTP), assert p95 < 120 s dan rasio ≥ 0,95.
  - `AC-6 provider failure does not lose the request` — fake provider melempar timeout 3× → run `RETRY_SCHEDULED`, `events` tetap ada, lalu dipulihkan → `COMPLETED`.
  - `AC-7 no duplicate outbound to the same reporter` — jalankan langkah notify 3× → satu baris `s1_notifications`, SMTP dipanggil sekali.
  - `AC-8 every decision explainable from stored data` — untuk 20 kasus acak: `s1_request_events` + `s1_extractions.per_field_confidence` + `s1_duplicate_links` cukup untuk menjelaskan kategori, urgensi, properti, dan keputusan gate tanpa membaca log.
- [ ] **Step 2: Jalankan seluruh suite `npm test`** — semua hijau, tempel ringkasan (jumlah test, durasi).
- [ ] **Step 3: Jalankan `scripts/eval.ts`** dengan golden dataset — tempel akurasi per field.
- [ ] **Step 4: Tulis runbook (Inggris)** — bagian wajib: start/stop worker & poller, mailbox penuh, IMAP auth gagal, SMTP 5xx, master properti kosong, antrean HITL menumpuk, `needs_info` tanpa jawaban 7 hari, replay DLQ (`UPDATE workflow_runs SET status='READY' ...` + alasan), rotasi kredensial, cara membaca `kpi`.
- [ ] **Step 5: Laporan penutup** — format `docs/working-agreements.md` §4: status, perubahan, bukti, risiko, keputusan yang dibutuhkan. Sertakan daftar AC yang **belum** terbukti live (semua, karena belum ada klien) dan bedakan mock/lokal/live secara eksplisit.
- [ ] **Step 6: Checkpoint** — minta persetujuan milestone pemilik sebelum menyentuh Sistem 2.

---

## 8. Matriks AC → Bukti

| AC (`prd.md` §6) | Bukti yang dihasilkan | Task |
|---|---|---|
| AC-1 | test 5× kirim + `count` | 6, 15, 17 |
| AC-2 | test properti tidak dikenal → `needs_info`, WO 0 | 9, 11, 17 |
| AC-3 | test model salah → `emergency` | 9, 17 |
| AC-4 | assert timeline lengkap 100% fixture | 11, 17 |
| AC-5 | `first_response_at`, p95 + rasio | 12, 16, 17 |
| AC-6 | test provider mati → `RETRY_SCHEDULED` | 7, 17 |
| AC-7 | unique constraint + SMTP call count | 12, 17 |
| AC-8 | review 20 kasus dari tabel saja | 14, 16, 17 |

Catatan jujur: AC-5 hanya bisa dibuktikan penuh setelah ada mailbox nyata (latensi IMAP ikut dihitung). Di fase ini yang dibuktikan adalah jalur pemrosesan; latensi poll 30 s membuat target 120 s realistis tetapi **belum terukur di produksi**.

---

## 9. Definition of Done (mengacu `context/rules.md` §8 + `systems/s1-maintenance/context/rules.md` §7)

- [ ] Ruang lingkup 1a terpenuhi; WhatsApp tidak diklaim, tidak ada kode WhatsApp.
- [ ] Dokumen context platform + S1 konsisten dengan kode (Task 0 + pembaruan akhir).
- [ ] `npm test` hijau dengan output dilampirkan.
- [ ] Jalur gagal teruji: timeout LLM, duplikat, email tanpa properti, master kosong, SMTP 5xx/550, respawn worker.
- [ ] Idempotensi terverifikasi: event 5×, notifikasi 3×, WO 2×.
- [ ] Isolasi tenant teruji pada `s1_requests` dan `s1_work_orders`.
- [ ] Observability: log terstruktur + 4 alert + `kpi` bisa dijalankan.
- [ ] Runbook ada dan bisa diikuti orang lain tanpa membaca kode.
- [ ] Golden dataset ≥ 20 kasus, dipakai `scripts/eval.ts`.
- [ ] Sesi pembelajaran: pemilik bisa menjelaskan alur, tabel, dan penanganan kegagalan.
- [ ] Persetujuan milestone pemilik diperoleh.

---

## 10. Estimasi dan Urutan Sesi

| Sesi | Task | Keluaran | Estimasi |
|---|---|---|---|
| 1 | 0 | Dokumen + ADR sepakat | 1–1,5 jam |
| 2 | 1–3 | Repo jalan, migrasi, constraint terbukti | 3–4 jam |
| 3 | 4–6 | Email masuk jadi event + run | 3–4 jam |
| 4 | 7 | Worker tahan gagal | 2–3 jam |
| 5 | 8 | Ekstraksi + golden dataset | 4–5 jam |
| 6 | 9–11 | Aturan, duplikat, gate | 4–5 jam |
| 7 | 12–13 | Notifikasi + WO | 3 jam |
| 8 | 14–15 | HITL + threading | 4 jam |
| 9 | 16–17 | Observability + penerimaan + runbook | 3–4 jam |

Total realistis: **9 sesi, 27–33 jam kerja fokus**, tanpa menghitung waktu menunggu akses klien. Kalau dikerjakan agent dengan review manusia, tambah 30–50% untuk siklus koreksi.

---

## 11. Risiko

| Risiko | Dampak | Mitigasi di rencana |
|---|---|---|
| IMAP polling rapuh (reconnect, UIDVALIDITY berubah, mailbox besar) | Email tidak terambil, terlambat | State UID di DB, retry koneksi, alert kegagalan poll, runbook |
| Ekstraksi LLM tidak stabil antar format email | Kategori/urgensi salah | Grounding referensi, ambang keyakinan, golden dataset sebelum prompt final, HITL |
| Threading salah → request ganda | Vendor datang dua kali | Test Task 15, dedup 72 jam, tidak menggabung otomatis |
| Belum ada klien → AC tidak bisa dibuktikan live | Klaim berlebihan | Laporan memisahkan mock/lokal/live |
| Ambang awal salah | Terlalu banyak HITL atau terlalu sedikit | Ambang di config, ditinjau setelah 100 request |
| Satu orang mengoperasikan | Berhenti saat pemilik tidak ada | Runbook + alert + worker idempoten |
| `pg` + `SKIP LOCKED` disalahgunakan (transaksi panjang) | Lock menumpuk | `statement_timeout` 30 s, satu run per transaksi, test konkurensi |

---

## 12. Di Luar Rencana Ini

WhatsApp (Fase 1b), webhook provider email, Gmail/Graph OAuth, UI web, dashboard klien, penugasan vendor otomatis, penjadwalan, persetujuan biaya, invoice, sinkronisasi PMS, OCR/lampiran, multi-tenant onboarding, deployment produksi (hosting belum diputuskan — A3), backup & restore produksi.

---

## 13. Rujukan

- `docs/working-agreements.md` §2–§5 — siklus kerja, batasan, format laporan
- `context/rules.md` §2–§8 — aturan pengembangan, reliabilitas, AI, keamanan, DoD
- `context/design.md` §3–§6, §10–§11 — envelope, state machine, error, HITL, testing
- `context/schema.md` §2–§8 — konvensi, tabel inti, migrasi
- `systems/s1-maintenance/context/prd.md` §4, §6, §9 — ruang lingkup, AC, pertanyaan terbuka
- `systems/s1-maintenance/context/design.md` §1–§11 — status domain, ekstraksi, urgensi, properti, duplikat, gate, notifikasi
- `systems/s1-maintenance/context/schema.md` §2–§11 — tabel S1
- `docs/adr/0001`, `0002` — sistem pertama, isolasi tenant
