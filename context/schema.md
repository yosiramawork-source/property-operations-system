# Skema Data Platform — Operator Platform

> **Status:** Draf v0.1 — desain tabel. Belum ada migrasi yang dijalankan.
> **Tanggal:** 28 Oktober 2026
> **Dokumen saudara:** `architecture.md` (lapisan), `design.md` (kontrak & state machine), `rules.md` (aturan wajib).

---

## 1. Prinsip Skema

1. **Kebenaran di atas kenyamanan.** Constraint database dipakai untuk mencegah kesalahan, bukan hanya untuk dokumentasi.
2. **Status eksplisit.** Setiap unit pekerjaan adalah baris, bukan state di memori.
3. **Riwayat tidak dihapus.** Audit dan jejak keputusan bersifat append-only.
4. **Tenant terlihat di mana-mana.** Setiap tabel data operasional memiliki `tenant_id`.
5. **Uang adalah bilangan bulat.** Disimpan dalam satuan minor (sen) + kode mata uang. Tidak ada `float`.
6. **Database ini PostgreSQL.** Tidak ada dialek lain di jalur aplikasi (lihat `architecture.md` §7).

## 2. Konvensi

| Aspek | Aturan |
|---|---|
| Nama tabel | `snake_case`, jamak (`workflow_runs`) |
| Nama kolom | `snake_case` |
| Primary key | `TEXT` dengan prefiks entitas + ULID, contoh `tnt_01JB7…`, `run_01JB7…` |
| Waktu | `TIMESTAMPTZ`, selalu UTC di database; konversi zona hanya di lapisan tampilan |
| Uang | `BIGINT` dalam satuan minor + `CHAR(3)` kode mata uang |
| Boolean | `BOOLEAN NOT NULL DEFAULT false` |
| JSON | `JSONB` untuk payload, bukan kolom teks |
| Enum | `TEXT` + `CHECK (… IN (…))`; bukan tipe `ENUM` Postgres agar perubahan murah |
| Penghapusan | `deleted_at TIMESTAMPTZ NULL` (soft delete) hanya untuk entitas konfigurasi; data transaksi tidak dihapus |
| Prefiks tabel sistem | `s1_`, `s2_`, dst. untuk tabel milik sistem |
| Nama constraint | `<tabel>_<kolom>_key`, `<tabel>_<kolom>_fkey`, `<tabel>_<kolom>_check` |

Prefiks ID:

| Prefiks | Entitas |
|---|---|
| `tnt_` | tenant |
| `evt_` | event |
| `run_` | workflow run |
| `stp_` | workflow step |
| `idm_` | idempotency key |
| `ext_` | pemetaan objek eksternal |
| `hitl_` | tugas manusia |
| `dlq_` | item dead-letter |
| `aud_` | audit log |
| `conn_` | koneksi integrasi |
| `llm_` | pemanggilan LLM |
| `evl_` | evaluasi |
| `tok_` | token operator |
| `ers_` | catatan penghapusan tenant |

## 3. Entitas Inti Platform

### 3.1 `tenants`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `tnt_…` |
| `name` | `TEXT NOT NULL` | Nama perusahaan klien |
| `slug` | `TEXT NOT NULL UNIQUE` | Untuk konfigurasi & log |
| `timezone` | `TEXT NOT NULL` | IANA, mis. `Australia/Sydney` |
| `locale` | `TEXT NOT NULL DEFAULT 'en'` | Bahasa komunikasi sistem |
| `status` | `TEXT NOT NULL` | `active` \| `paused` \| `archived` |
| `monthly_llm_cost_limit_usd` | `NUMERIC(10,2)` | Batas biaya; ditegakkan di kode |
| `settings` | `JSONB NOT NULL DEFAULT '{}'` | Ambang, kanal HITL, dsb. |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |

### 3.2 `tenant_systems`

Menentukan sistem mana yang aktif untuk tenant mana.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | — |
| `tenant_id` | `TEXT FK → tenants` | — |
| `system_key` | `TEXT NOT NULL` | `s1-maintenance`, … |
| `status` | `TEXT NOT NULL` | `active` \| `paused` |
| `config` | `JSONB NOT NULL DEFAULT '{}'` | `inbound_addresses` (dibaca platform, ADR-0011), lalu ambang keyakinan, pemetaan status, dsb. (dibaca sistemnya) |
| — | `UNIQUE (tenant_id, system_key)` | Satu konfigurasi per sistem per tenant |

`config.inbound_addresses` (sejak migrasi 011, sebelumnya di `tenants.settings`): alamat email yang suratnya menjadi pekerjaan sistem ini. Satu alamat milik tepat satu pasangan (tenant, sistem); ini dijaga saat sistem diaktifkan (`assertInboundAddressesFree`) dan saat email dipilah (lebih dari satu pemilik = error konfigurasi).

### 3.3 `integration_connections`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `conn_…` |
| `tenant_id` | `TEXT FK → tenants NOT NULL` | — |
| `provider` | `TEXT NOT NULL` | `quickbooks`, `xero`, `appfolio`, `ghl`, `whatsapp`, … |
| `credential_ref` | `TEXT NOT NULL` | Referensi ke secret store, **bukan** nilai secret |
| `scopes` | `TEXT[] NOT NULL` | Scope yang diberikan |
| `status` | `TEXT NOT NULL` | `connected` \| `expired` \| `revoked` \| `error` |
| `last_ok_at` | `TIMESTAMPTZ` | Bukti terakhir koneksi bekerja |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |
| — | `UNIQUE (tenant_id, provider)` | Satu koneksi aktif per provider per tenant |

### 3.4 `events`

Menyimpan event yang sudah diverifikasi di L1, sebelum diolah.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `evt_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `source` | `TEXT NOT NULL` | `whatsapp`, `email`, `webhook`, `manual` (tombol manusia), `schedule` (run yang tidur sampai `resume_at`, mis. pengingat S4; ADR-0017 butir 7) |
| `type` | `TEXT NOT NULL` | `maintenance.request.received`, … |
| `schema_version` | `INTEGER NOT NULL` | — |
| `external_id` | `TEXT` | ID dari provider, mis. `wamid` |
| `occurred_at` | `TIMESTAMPTZ` | Waktu kejadian menurut provider |
| `received_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |
| `payload` | `JSONB NOT NULL` | Data ternormalisasi |
| `raw_payload` | `JSONB` | Body asli (setelah redaksi PII sesuai kebijakan retensi) |
| `correlation_id` | `TEXT` | — |
| — | `UNIQUE (tenant_id, source, external_id)` | Mencegah event yang sama masuk dua kali |

### 3.5 `workflow_runs`

Satu baris = satu unit pekerjaan.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `run_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `system_key` | `TEXT NOT NULL` | — |
| `event_id` | `TEXT FK → events` | Null bila dijalankan manual |
| `status` | `TEXT NOT NULL` | Mengikuti state machine `design.md` §3.4 |
| `attempt` | `INTEGER NOT NULL DEFAULT 0` | Jumlah percobaan keseluruhan |
| `next_retry_at` | `TIMESTAMPTZ` | Diisi saat `RETRY_SCHEDULED` |
| `resume_at` | `TIMESTAMPTZ` | Diisi saat menunggu event manusia |
| `failure_class` | `TEXT` | `transient` \| `auth` \| `validation` \| `business_rule` \| `permanent` |
| `failure_reason` | `TEXT` | Ringkas, bukan stack trace |
| `started_at`, `completed_at` | `TIMESTAMPTZ` | — |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |

Constraint: `CHECK (status IN ('RECEIVED','VALIDATING','NEEDS_HUMAN','READY','EXECUTING','RETRY_SCHEDULED','COMPLETED','REJECTED','EXPIRED','FAILED_TERMINAL'))`.

Index: `(tenant_id, status, created_at DESC)`, `(status, next_retry_at)` untuk pemroses retry.

### 3.6 `workflow_steps`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `stp_…` |
| `run_id` | `TEXT FK → workflow_runs NOT NULL` | — |
| `step_name` | `TEXT NOT NULL` | `extract`, `validate`, `execute`, … |
| `attempt` | `INTEGER NOT NULL DEFAULT 1` | — |
| `status` | `TEXT NOT NULL` | `running` \| `succeeded` \| `failed` |
| `output` | `JSONB` | Hasil langkah (untuk memoization) |
| `error_class`, `error_message` | `TEXT` | — |
| `started_at`, `finished_at` | `TIMESTAMPTZ` | — |
| `duration_ms` | `INTEGER` | — |
| — | `UNIQUE (run_id, step_name, attempt)` | Idempotensi langkah |

### 3.7 `idempotency_keys`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `idm_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `scope` | `TEXT NOT NULL` | `event` \| `step` \| `external_write` \| `hitl` |
| `key` | `TEXT NOT NULL` | Nilai kunci (`design.md` §3.3) |
| `run_id` | `TEXT FK → workflow_runs` | — |
| `result_ref` | `JSONB` | Hasil yang sudah terjadi (mis. ID eksternal) |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |
| — | `UNIQUE (tenant_id, scope, key)` | **Penjaga utama duplikasi** |

Aturan: penulisan efek samping dilakukan dalam transaksi yang **juga** meng-`INSERT` baris kunci ini. Jika `INSERT` gagal karena unique, efek samping dibatalkan.

### 3.8 `external_object_map`

Memetakan objek di sistem klien ke objek internal.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `ext_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `provider` | `TEXT NOT NULL` | — |
| `object_type` | `TEXT NOT NULL` | `invoice`, `vendor`, `work_order`, … |
| `external_id` | `TEXT NOT NULL` | ID di sistem klien |
| `internal_ref` | `TEXT NOT NULL` | `run_…` atau ID domain |
| `last_seen_at` | `TIMESTAMPTZ` | — |
| — | `UNIQUE (tenant_id, provider, object_type, external_id)` | Satu objek eksternal = satu referensi |

### 3.9 `hitl_tasks`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `hitl_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `run_id` | `TEXT FK → workflow_runs NOT NULL` | — |
| `step_name` | `TEXT` | Langkah yang meminta keputusan. Keputusan hanya menjawab langkah yang memintanya (migrasi 007); null untuk task sebelum migrasi itu |
| `reason` | `TEXT NOT NULL` | `low_confidence` \| `threshold_exceeded` \| `possible_duplicate` \| `master_data_change` \| `rule_conflict` |
| `summary` | `TEXT NOT NULL` | Ringkasan untuk manusia |
| `proposed` | `JSONB NOT NULL` | Usulan sistem |
| `decision` | `TEXT` | `approve` \| `edit` \| `reject` (null = belum diputuskan) |
| `decision_payload` | `JSONB` | Koreksi dari manusia |
| `decided_by` | `TEXT` | Identitas staf klien |
| `decided_at` | `TIMESTAMPTZ` | — |
| `expires_at` | `TIMESTAMPTZ NOT NULL` | Setelah ini → `EXPIRED` |
| `channel` | `TEXT` | `slack` \| `whatsapp` \| `web` |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |

Indeks unik parsial `hitl_tasks_one_open_per_run (run_id) WHERE decision IS NULL AND decided_at IS NULL`: satu run paling banyak punya satu task terbuka. Task yang sudah diputuskan adalah riwayat; bila run yang sama butuh manusia lagi, task baru dibuat. (Menggantikan `UNIQUE (run_id, reason)` sejak migrasi 007.)

### 3.10 `dlq_items`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `dlq_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `run_id` | `TEXT FK → workflow_runs` | — |
| `failure_class` | `TEXT NOT NULL` | — |
| `payload` | `JSONB NOT NULL` | Data yang perlu diputar ulang |
| `reason` | `TEXT NOT NULL` | — |
| `replayed_at` | `TIMESTAMPTZ` | — |
| `replay_count` | `INTEGER NOT NULL DEFAULT 0` | — |
| `resolved_at` | `TIMESTAMPTZ` | — |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |

### 3.11 `audit_log`

Append-only. Tidak ada `UPDATE`, tidak ada `DELETE`.

Satu pengecualian (migrasi 007): penghapusan tenant (`eraseTenant`) menghapus baris audit tenant itu lewat cascade. Trigger hanya mengizinkannya di dalam transaksi yang menyetel `app.erasing_tenant` ke `tenant_id` yang sama; bukti penghapusan tersimpan di `erasure_log`.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `aud_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `actor_type` | `TEXT NOT NULL` | `system` \| `human` |
| `actor_id` | `TEXT` | ID staf atau nama komponen |
| `action` | `TEXT NOT NULL` | `run.transitioned`, `external.write`, `hitl.decided`, … |
| `object_type`, `object_id` | `TEXT` | Subjek tindakan |
| `before`, `after` | `JSONB` | Perubahan status/data (tanpa PII mentah) |
| `run_id` | `TEXT` | — |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |

### 3.12 `llm_calls`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `llm_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `run_id`, `step_id` | `TEXT` | — |
| `provider`, `model` | `TEXT NOT NULL` | — |
| `purpose` | `TEXT NOT NULL` | `extract`, `classify`, `summarize`, … |
| `input_tokens`, `output_tokens` | `INTEGER NOT NULL` | — |
| `cost_usd` | `NUMERIC(10,6) NOT NULL` | — |
| `latency_ms` | `INTEGER` | — |
| `status` | `TEXT NOT NULL` | `ok` \| `error` \| `timeout` |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |

### 3.13 `eval_runs` dan `eval_cases`

| `eval_runs` | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `evl_…` |
| `system_key` | `TEXT NOT NULL` | — |
| `dataset_version` | `TEXT NOT NULL` | — |
| `model`, `prompt_version` | `TEXT` | — |
| `metric_name`, `metric_value` | `TEXT`, `NUMERIC` | Mis. `field_accuracy`, 0.94 |
| `cases_total`, `cases_passed` | `INTEGER NOT NULL` | — |
| `run_by` | `TEXT` | — |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |

| `eval_cases` | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | — |
| `system_key` | `TEXT NOT NULL` | — |
| `input_ref` | `TEXT NOT NULL` | Path fixture (tanpa PII) |
| `expected` | `JSONB NOT NULL` | Hasil yang benar |
| `tags` | `TEXT[]` | `handwritten`, `multi-vendor`, `low-quality-scan` |
| `active` | `BOOLEAN NOT NULL DEFAULT true` | — |

### 3.14 `api_tokens`

Identitas operator. `audit_log.actor_id` diambil dari sini, bukan dari header permintaan.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `tok_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `label` | `TEXT NOT NULL` | Nama orang, mis. `Andi` |
| `token_hash` | `TEXT NOT NULL UNIQUE` | SHA-256 dari token; nilai aslinya tidak pernah disimpan |
| `prefix` | `TEXT NOT NULL` | 12 karakter pertama, untuk ditampilkan di daftar token |
| `role` | `TEXT NOT NULL` | `admin` \| `coordinator` \| `property_manager` |
| `created_at`, `last_used_at`, `revoked_at` | `TIMESTAMPTZ` | `revoked_at` diisi = token mati seketika |

Aturan: `property_manager` hanya boleh membaca; assign, close, dan keputusan HITL ditolak 403.

### 3.15 `erasure_log`

Bukti penghapusan data tenant. Sengaja **tanpa** foreign key ke `tenants`, karena baris ini harus bertahan setelah tenant-nya dihapus.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `ers_…` |
| `tenant_id` | `TEXT NOT NULL` | ID tenant yang dihapus (tanpa FK) |
| `actor` | `TEXT NOT NULL` | Siapa yang memerintahkan |
| `erased_at` | `TIMESTAMPTZ NOT NULL` | — |
| `counts` | `JSONB NOT NULL` | Jumlah baris per tabel saat dihapus |

### 3.16 `worker_heartbeats`

Sinyal hidup worker untuk alert lapis 3 (`design.md` §7). Tanpa ini, worker yang mati hanya terlihat ketika klien bertanya.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `worker_id` | `TEXT PK` | `hostname:pid` |
| `last_seen_at` | `TIMESTAMPTZ NOT NULL` | Diperbarui setiap tick worker |
| `note` | `TEXT` | — |

## 4. Aturan Integritas
1. Setiap tabel operasional memiliki `tenant_id NOT NULL` dan foreign key ke `tenants`.
2. `UNIQUE` dipakai untuk menjamin idempotensi, bukan hanya untuk "kebersihan".
3. Transisi status dan penulisan efek samping terjadi dalam satu transaksi database.
4. Tidak ada kolom `float`/`double` untuk nilai uang.
5. Foreign key aktif; penghapusan entitas induk dengan anak data ditolak (kecuali `archived`).
6. `audit_log` dilindungi: hak `UPDATE`/`DELETE` tidak diberikan ke peran aplikasi.

## 5. Akses Data

| Peran | Hak |
|---|---|
| `app_runtime` | `SELECT/INSERT/UPDATE` pada tabel operasional; `INSERT` saja pada `audit_log` |
| `app_migration` | DDL |
| `analytics_readonly` | `SELECT` pada view yang sudah diredaksi |

View pelaporan klien hanya mengekspos KPI, tidak pernah `raw_payload`.

## 6. Ekstensi per Sistem

Tabel milik sistem wajib:

- Berprefiks `s1_`, `s2_`, dst.
- Memiliki `tenant_id` dan foreign key yang jelas.
- Tidak menambah kolom pada tabel inti.
- Mendokumentasikan tabelnya di `systems/<sistem>/context/schema.md`, dan cukup merujuk ke dokumen ini untuk konvensi umum.

Contoh yang diharapkan untuk S1 (belum final, menunggu spesifikasi): `s1_maintenance_requests`, `s1_work_orders`, `s1_vendors` (bila tidak berasal dari sistem klien), `s1_status_history`.

## 7. Retensi dan Arsip

| Data | Retensi awal | Catatan |
|---|---|---|
| `events.raw_payload` | 90 hari (usulan) | Ditinjau per klien; PII diredaksi lebih dulu |
| Berkas lampiran | Menurut konfigurasi tiap sistem | Satu berkas bisa ditunjuk beberapa sistem; dihapus oleh yang terakhir melepasnya (`src/platform/storage/remove.ts`) |
| `workflow_runs`, `workflow_steps` | 24 bulan | Untuk audit dan analisis |
| `audit_log` | Tidak dihapus selama kontrak | Kewajiban audit |
| `llm_calls` | 12 bulan | Cukup untuk analisis biaya |
| `dlq_items` | Sampai `resolved_at` + 90 hari | — |
| Data klien di `local` | 0 | Dilarang (`rules.md` §5) |

Angka retensi adalah **usulan**, bukan komitmen; harus disepakati dengan klien pertama.

## 8. Migrasi dan Versi

- Migrasi berupa file SQL berurutan di `migrations/`, bernomor dan tidak boleh diubah setelah dijalankan.
- Setiap migrasi menuliskan tujuan dan cara rollback manual di komentar kepala.
- Perubahan kontrak event menaikkan `schema_version` pada envelope.
- Skema ini belum diimplementasikan; saat implementasi dimulai, tabel dibuat **hanya** yang dibutuhkan sistem pertama, bukan seluruh daftar di atas.

## 9. Rujukan

- Ruang lingkup platform dan prioritas sistem: `prd.md`
- Lapisan dan tanggung jawab komponen: `architecture.md` §4
- State machine dan taksonomi error: `design.md` §3.4–3.5
- Aturan keamanan dan retensi: `rules.md` §5
