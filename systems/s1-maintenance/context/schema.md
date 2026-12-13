# Skema Sistem S1 — Maintenance Request-to-Resolution

> **Status:** Draf v0.1 — desain tabel. Belum ada migrasi.
> **Tanggal:** 28 Oktober 2026
> **Context induk:** `context/schema.md` (konvensi, prefiks, aturan integritas)

---

## 1. Aturan Umum

Seluruh konvensi di `context/schema.md` §2 berlaku: `snake_case`, `TEXT` ID berprefiks ULID, `TIMESTAMPTZ` UTC, uang `BIGINT` minor, `JSONB` untuk payload, `TEXT + CHECK` untuk enum.

Tambahan untuk sistem ini:

- Semua tabel berprefiks `s1_` dan wajib memiliki `tenant_id`.
- Tabel domain terhubung ke `workflow_runs` lewat `run_id` (boleh `NULL` untuk data yang dibuat manual).
- Penghapusan data transaksi tidak dilakukan; pembatalan diwakili status.

Prefiks ID:

| Prefiks | Entitas |
|---|---|
| `s1prp_` | properti |
| `s1con_` | kontak |
| `s1req_` | permintaan |
| `s1ext_` | hasil ekstraksi |
| `s1evt_` | kejadian domain (timeline) |
| `s1wo_` | work order |
| `s1dup_` | tautan duplikat |
| `s1ntf_` | notifikasi keluar |
| `s1att_` | lampiran |

## 2. `s1_properties`

Master properti/unit yang dipakai untuk pencocokan.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s1prp_…` |
| `tenant_id` | `TEXT FK → tenants NOT NULL` | — |
| `source` | `TEXT NOT NULL` | `pms` \| `csv` \| `manual` |
| `external_provider` | `TEXT` | `appfolio`, `buildium`, `yardi`, … |
| `external_id` | `TEXT` | ID di sistem klien |
| `label` | `TEXT NOT NULL` | Nama properti seperti dikenali pelapor |
| `unit_reference` | `TEXT` | Nomor unit/lantai; `NULL` untuk properti tanpa unit |
| `address_line1`, `address_line2` | `TEXT` | — |
| `city`, `region`, `postal_code` | `TEXT` | — |
| `country` | `CHAR(2)` | ISO-3166 alpha-2 |
| `normalized_address` | `TEXT NOT NULL` | Hasil normalisasi untuk pencocokan |
| `aliases` | `TEXT[]` | Nama lain yang sering dipakai pelapor |
| `is_active` | `BOOLEAN NOT NULL DEFAULT true` | — |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |
| — | `UNIQUE (tenant_id, external_provider, external_id)` | Bila berasal dari PMS |
| — | `UNIQUE (tenant_id, label, unit_reference)` | Bila diinput manual |

Index: `(tenant_id, normalized_address)`, GIN pada `aliases`.

## 3. `s1_contacts`

Kontak pelapor yang dikenal, dipakai untuk pencocokan dan pengiriman.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s1con_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `role` | `TEXT NOT NULL` | `tenant` \| `owner` \| `staff` \| `vendor` |
| `name` | `TEXT` | — |
| `phone_e164` | `TEXT` | Disimpan ternormalisasi |
| `email` | `TEXT` | — |
| `property_id` | `TEXT FK → s1_properties` | Unit yang terkait (bila diketahui) |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |
| — | `UNIQUE (tenant_id, phone_e164)` | Bila `phone_e164` tidak null |
| — | `UNIQUE (tenant_id, email)` | Bila `email` tidak null |

## 4. `s1_requests`

Inti sistem. Satu baris = satu permintaan perbaikan.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s1req_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `run_id` | `TEXT FK → workflow_runs` | Run yang memproses event masuk |
| `event_id` | `TEXT FK → events` | Null bila dibuat manual |
| `channel` | `TEXT NOT NULL` | `whatsapp` \| `email` \| `manual` |
| `source_external_id` | `TEXT` | `wamid` / `message-id` |
| `reference_code` | `TEXT NOT NULL` | Kode yang dikirim ke pelapor, mis. `MR-2026-0417` |
| `reporter_contact_id` | `TEXT FK → s1_contacts` | — |
| `property_id` | `TEXT FK → s1_properties` | `NULL` bila belum cocok |
| `unit_reference` | `TEXT` | Salinan dari pesan/konfirmasi manusia |
| `issue_category` | `TEXT NOT NULL` | `plumbing` \| `electrical` \| `hvac` \| `appliance` \| `structural` \| `pest` \| `safety` \| `cleaning` \| `other` |
| `urgency` | `TEXT NOT NULL` | `emergency` \| `urgent` \| `routine` |
| `urgency_source` | `TEXT NOT NULL` | `none` \| `rule` \| `model` \| `human`. `none` hanya selama baris belum punya hasil ekstraksi (`description_normalized IS NULL`) |
| `description_raw` | `TEXT NOT NULL` | Pesan asli pelapor |
| `description_normalized` | `TEXT` | Hasil ekstraksi (≤ 500 karakter) |
| `status` | `TEXT NOT NULL` | Lihat `design.md` §1.1 |
| `confidence_score` | `NUMERIC(4,3)` | Skor gabungan 0..1 |
| `duplicate_of` | `TEXT FK → s1_requests` | Diisi hanya setelah keputusan manusia |
| `opened_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |
| `first_response_at` | `TIMESTAMPTZ` | Untuk metrik AC-5 |
| `closed_at` | `TIMESTAMPTZ` | — |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |

Constraint:

- `CHECK (status IN ('new','needs_info','triage_ready','awaiting_assignment','assigned','in_progress','resolved','closed','duplicate','rejected','cancelled'))`
- `CHECK (urgency IN ('emergency','urgent','routine'))`
- `CHECK (urgency_source IN ('none','rule','model','human'))`
- `CHECK (urgency_source <> 'none' OR description_normalized IS NULL)` — baseline hanya sebelum ekstraksi
- `CHECK (duplicate_of IS NULL OR duplicate_of <> id)` — tidak boleh merujuk dirinya sendiri
- `UNIQUE (tenant_id, reference_code)`
- `UNIQUE (tenant_id, channel, source_external_id)` — mencegah permintaan ganda dari event yang sama
- `UNIQUE (run_id)` — satu permintaan per run; balasan thread memakai run baru dengan `request_id` yang sama

Index: `(tenant_id, status, created_at DESC)`, `(tenant_id, property_id, issue_category, opened_at DESC)` untuk pencarian duplikat, `(tenant_id, urgency, status)` untuk papan darurat.

## 5. `s1_extractions`

Menyimpan keluaran mentah dan hasil validasi untuk setiap percobaan ekstraksi.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s1ext_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `request_id` | `TEXT FK → s1_requests NOT NULL` | — |
| `attempt` | `INTEGER NOT NULL` | — |
| `provider`, `model` | `TEXT NOT NULL` | — |
| `prompt_version` | `TEXT NOT NULL` | — |
| `raw_output` | `JSONB` | Apa adanya, sebelum validasi |
| `validated_output` | `JSONB` | Setelah Zod (null bila gagal) |
| `schema_valid` | `BOOLEAN NOT NULL` | — |
| `per_field_confidence` | `JSONB` | — |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |
| — | `UNIQUE (request_id, attempt)` | — |

`raw_output` tidak ditampilkan ke klien; dipakai untuk investigasi dan evaluasi.

## 6. `s1_request_events`

Timeline domain (bukan pengganti `audit_log` platform).

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s1evt_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `request_id` | `TEXT FK → s1_requests NOT NULL` | — |
| `event_type` | `TEXT NOT NULL` | `received` \| `extracted` \| `property_matched` \| `urgency_raised` \| `duplicate_flagged` \| `status_changed` \| `notified` \| `assigned` \| `note_added` \| `closed` |
| `actor_type` | `TEXT NOT NULL` | `system` \| `human` |
| `actor_id` | `TEXT` | — |
| `reason` | `TEXT` | Mis. `rule:keyword:flood`, `hitl:approved` |
| `payload` | `JSONB` | Data pendukung, tanpa PII berlebih |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |

Index: `(request_id, created_at)`.

## 7. `s1_work_orders`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s1wo_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `request_id` | `TEXT FK → s1_requests NOT NULL` | — |
| `status` | `TEXT NOT NULL` | `created` \| `assigned` \| `in_progress` \| `completed` \| `cancelled` |
| `assignee_type` | `TEXT` | `vendor` \| `technician` \| `internal` |
| `assignee_ref` | `TEXT` | Nama/ID di sistem klien |
| `scheduled_for` | `TIMESTAMPTZ` | — |
| `completed_at` | `TIMESTAMPTZ` | — |
| `completion_note` | `TEXT` | Catatan penyelesaian |
| `external_provider`, `external_id` | `TEXT` | Bila disalin ke PMS |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |
| — | `UNIQUE (request_id)` | Satu work order aktif per permintaan pada fase 1 |

Index: `(tenant_id, status, scheduled_for)`.

## 8. `s1_duplicate_links`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s1dup_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `request_id` | `TEXT FK → s1_requests NOT NULL` | Permintaan yang ditandai |
| `candidate_id` | `TEXT FK → s1_requests NOT NULL` | Permintaan pembanding |
| `score` | `NUMERIC(4,3) NOT NULL` | Skor kemiripan |
| `decision` | `TEXT NOT NULL` | `merged` \| `separate` |
| `decided_by` | `TEXT NOT NULL` | — |
| `decided_at` | `TIMESTAMPTZ NOT NULL` | — |
| — | `UNIQUE (request_id, candidate_id)` | — |
| — | `CHECK (request_id <> candidate_id)` | — |

## 9. `s1_notifications`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s1ntf_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `request_id` | `TEXT FK → s1_requests NOT NULL` | — |
| `template_key` | `TEXT NOT NULL` | `request_ack` \| `needs_info` \| `coordinator_alert` \| `emergency_alert` |
| `channel` | `TEXT NOT NULL` | `whatsapp` \| `email` |
| `to_ref` | `TEXT NOT NULL` | Nomor/email tujuan |
| `status` | `TEXT NOT NULL` | `queued` \| `sent` \| `delivered` \| `failed` \| `undeliverable` |
| `provider_message_id` | `TEXT` | ID dari provider |
| `error` | `TEXT` | — |
| `sent_at` | `TIMESTAMPTZ` | — |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |
| — | `UNIQUE (tenant_id, request_id, template_key, to_ref)` | **Penjaga anti-spam** |
| — | `UNIQUE (tenant_id, provider_message_id)` | Bila diisi |

Constraint unik di atas adalah mekanisme utama AC-7: permintaan yang sama tidak bisa mengirim template yang sama dua kali ke penerima yang sama.

## 10. `s1_attachments`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s1att_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `request_id` | `TEXT FK → s1_requests NOT NULL` | — |
| `kind` | `TEXT NOT NULL` | `image` \| `pdf` \| `audio` \| `other` |
| `storage_ref` | `TEXT NOT NULL` | Path/objek di penyimpanan |
| `mime_type` | `TEXT` | — |
| `bytes` | `INTEGER` | — |
| `checksum_sha256` | `TEXT` | — |
| `provider_media_id` | `TEXT` | — |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |
| — | `UNIQUE (tenant_id, checksum_sha256)` | Mencegah penyimpanan berkas identik berulang |

## 11. Urutan Migrasi

Tabel dibuat hanya saat langkah implementasi terkait dikerjakan:

1. `s1_properties`, `s1_contacts` — dibutuhkan sebelum pencocokan.
2. `s1_requests`, `s1_request_events` — inti alur.
3. `s1_extractions` — bersamaan dengan implementasi ekstraksi.
4. `s1_notifications` — bersamaan dengan implementasi pengiriman.
5. `s1_work_orders` — bersamaan dengan pembuatan work order.
6. `s1_duplicate_links` — bersamaan dengan deteksi duplikat.
7. `s1_attachments` — fase terakhir; fase 1 boleh hanya menyimpan referensi.

## 12. `s1_reference_counters`

Penomoran `MR-2026-0001` tidak boleh dihitung dengan `COUNT(*)`: dua permintaan bersamaan akan mendapat kode yang sama, atau kode bolong setelah penghapusan.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `year` | `INTEGER NOT NULL` | Tahun UTC |
| `last_value` | `INTEGER NOT NULL` | Nilai terakhir yang dipakai |
| — | `PRIMARY KEY (tenant_id, year)` | — |

Penambahan dilakukan dengan satu upsert atomik:

```sql
INSERT INTO s1_reference_counters (tenant_id, year, last_value)
VALUES ($1, $2, 1)
ON CONFLICT (tenant_id, year)
DO UPDATE SET last_value = s1_reference_counters.last_value + 1
RETURNING last_value;
```

## 13. View Kontrak untuk Sistem Lain: `s1_work_order_lookup_v1`

Migrasi 012 (19 November 2026, ADR-0011). Inilah satu-satunya jalan S2 (invoice) membaca data S1: nomor MR, status work order, vendor yang ditugaskan, dan properti, hanya untuk permintaan yang punya work order. Kolom dan sumbernya tercatat di `systems/s2-invoices/context/schema.md` §10.

Aturan untuk S1:

- Tabel S1 boleh diubah, asalkan view ini tetap memberi kolom yang sama dengan tipe yang sama.
- Perubahan bentuk view berarti membuat `s1_work_order_lookup_v2`. Versi 1 tetap ada sampai S2 pindah.
- Tes kontrak di S2 (`setup-contract.test.ts`) gagal bila kolomnya hilang atau tipenya berubah, dan alert `s2_contract_broken` menyala di produksi.

## 14. View Kontrak untuk S3: `s1_property_lookup_v1`

Migrasi 014 (12 Desember 2026, ADR-0014 butir 4). Inilah satu-satunya jalan S3 (leasing) membaca master properti S1. S3 memakainya untuk memvalidasi CSV unit kosong dan untuk mencocokkan unit yang disebut calon penyewa. Satu baris per baris `s1_properties`.

| Kolom | Sumber |
|---|---|
| `tenant_id` | `s1_properties.tenant_id` |
| `property_id` | `s1_properties.id` |
| `label` | `s1_properties.label` |
| `aliases` | `s1_properties.aliases` (kosong bila `NULL`) |
| `unit_reference` | `s1_properties.unit_reference` |
| `address_line1` | `s1_properties.address_line1` |
| `city` | `s1_properties.city` |
| `is_active` | `s1_properties.is_active` |

Aturannya sama dengan §13. Perubahan bentuk berarti `s1_property_lookup_v2`. Tes kontrak S3 (`systems/s3-leasing` → `src/systems/s3-leasing/__tests__/setup-contract.test.ts`) memeriksa nama dan tipe kolom, dan alert `s3_contract_broken` menyala bila view berubah.

## 15. View Kontrak untuk S4: `s1_work_order_lookup_v2`

Migrasi 016 (13 Desember 2026, ADR-0017 butir 3). S4 (permintaan harga dan PO) membaca work order yang menunggu vendor, dan memeriksa S1 sekali lagi tepat sebelum PO dikirim. S4 butuh kategori, urgensi, dan deskripsi, yang tidak ada di `v1`. Satu baris per work order, sama seperti `v1`.

| Kolom | Sumber |
|---|---|
| Semua kolom `s1_work_order_lookup_v1` | Nama, tipe, dan arti sama (§13) |
| `issue_category` | `s1_requests.issue_category` |
| `urgency` | `s1_requests.urgency` |
| `description_normalized` | `s1_requests.description_normalized` |

`description_normalized` bisa memuat kata-kata penyewa. S4 hanya menampilkannya ke staf di samping rincian kerja yang mereka tulis; tidak disalin ke tabel `s4_*` dan tidak dikirim ke vendor (`systems/s4-procurement/context/schema.md` §13).

Aturannya sama dengan §13. `v1` tidak berubah dan tetap dipakai S2. Tes kontrak S4 (`src/systems/s4-procurement/__tests__/setup-contract.test.ts`) memeriksa nama dan tipe kolom, dan alert `s4_contract_broken` menyala bila view berubah.

## 16. Rujukan

- Ruang lingkup: `prd.md`
- Komponen: `architecture.md`
- Aturan status, urgensi, duplikat: `design.md`
- Aturan wajib: `rules.md`
- Konvensi platform: `../../context/schema.md`
