# Skema Sistem S3 — Leasing Lead Intake & Response

> **Status:** Disetujui (11 Desember 2026). Desain tabel. Migrasi `014_s1_property_lookup_v1.sql` dan `015_s3_leasing.sql` (12 Desember 2026).
> **Tanggal:** 11 Desember 2026
> **Context induk:** `context/schema.md` (konvensi, prefiks, aturan integritas)

---

## 1. Aturan Umum

Seluruh konvensi di `context/schema.md` §2 berlaku: `snake_case`, ID `TEXT` berprefiks + ULID, `TIMESTAMPTZ` UTC, uang `BIGINT` satuan terkecil + `CHAR(3)`, `JSONB` untuk payload, `TEXT + CHECK` untuk enum.

Tambahan untuk sistem ini:

- Semua tabel berprefiks `s3_`, wajib punya `tenant_id` dengan foreign key ke `tenants` (`ON DELETE CASCADE`, supaya penghapusan tenant platform ikut menghapus data S3).
- **Tidak ada foreign key ke tabel `s1_*` atau `s2_*`.** S3 menyimpan ID properti S1 sebagai teks dan membacanya lewat view kontrak (§11, ADR-0011, ADR-0014).
- **Sengaja tidak ada kolom skor, peringkat, prioritas, atau karakteristik pribadi** calon penyewa (`rules.md` §2). Menambahkannya adalah perubahan aturan, bukan perubahan skema biasa.
- Data transaksi tidak dihapus; pembatalan diwakili status.

Prefiks ID:

| Prefiks | Entitas |
|---|---|
| `s3imp_` | impor unit kosong |
| `s3lst_` | unit kosong (listing) |
| `s3lead_` | lead |
| `s3inq_` | inquiry (satu email) |
| `s3ext_` | hasil ekstraksi |
| `s3chk_` | hasil cek |
| `s3ntf_` | notifikasi keluar |
| `s3evt_` | kejadian domain (timeline) |

## 2. `s3_listing_imports`

Satu baris per impor CSV yang **diterapkan** (`--apply`). Uji kering tidak disimpan.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s3imp_…` |
| `tenant_id` | `TEXT FK → tenants NOT NULL` | — |
| `actor` | `TEXT NOT NULL` | Siapa yang menerapkan |
| `filename` | `TEXT` | — |
| `file_sha256` | `TEXT NOT NULL` | Checksum berkas |
| `rows_total`, `rows_valid`, `rows_rejected` | `INTEGER NOT NULL` | — |
| `errors` | `JSONB NOT NULL DEFAULT '[]'` | `[{line, column, message}]` |
| `listed_count`, `unlisted_count`, `unchanged_count` | `INTEGER NOT NULL` | Perubahan yang dibuat impor ini |
| `mass_unlist_override` | `BOOLEAN NOT NULL DEFAULT false` | `true` bila `--allow-mass-unlist` dipakai (`design.md` §12) |
| `applied_at` | `TIMESTAMPTZ NOT NULL` | Dasar cek `listing_fresh` |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |

Constraint: `CHECK (rows_valid > 0)`, karena impor tanpa baris valid ditolak sebelum disimpan. Index: `(tenant_id, applied_at DESC)`.

## 3. `s3_listings`

Unit yang sedang diiklankan. Hanya diubah oleh impor CSV (`rules.md` §1.5).

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s3lst_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `listing_code` | `TEXT NOT NULL` | Huruf besar, mis. `HV-4B` |
| `property_id` | `TEXT NOT NULL` | ID unit di master S1 (dari view), **tanpa** foreign key |
| `unit_reference` | `TEXT NOT NULL` | Seperti di master S1 |
| `property_snapshot` | `JSONB NOT NULL` | Baris view saat impor (label, alias, alamat) |
| `rent_minor` | `BIGINT NOT NULL` | Harga sewa per bulan, satuan terkecil |
| `currency` | `CHAR(3) NOT NULL` | ISO 4217, sama dengan mata uang tenant |
| `available_from` | `DATE NOT NULL` | — |
| `status` | `TEXT NOT NULL` | `listed` \| `unlisted` |
| `last_import_id` | `TEXT FK → s3_listing_imports NOT NULL` | Impor terakhir yang menyentuh baris ini |
| `listed_at` | `TIMESTAMPTZ NOT NULL` | — |
| `unlisted_at` | `TIMESTAMPTZ` | Diisi saat `unlisted`, dikosongkan bila tercantum lagi |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |

Constraint:

- `CHECK (status IN ('listed','unlisted'))`
- `CHECK (rent_minor > 0)`
- `CHECK ((status = 'unlisted') = (unlisted_at IS NOT NULL))`
- `UNIQUE (tenant_id, listing_code)`
- Indeks unik parsial `s3_listings_one_listed_per_unit (tenant_id, property_id) WHERE status = 'listed'`: satu unit S1 paling banyak satu iklan aktif

Index: `(tenant_id, status)`.

## 4. `s3_leads`

Satu baris = satu orang yang sedang mencari unit. Satu lead bisa memuat banyak inquiry.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s3lead_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `reference_code` | `TEXT NOT NULL` | Kode di subject balasan, mis. `LD-2026-0042` |
| `contact_email` | `TEXT` | Alamat balasan seperti diterima |
| `contact_email_normalized` | `TEXT` | Huruf kecil, tanpa spasi. `NULL` bila tidak ada alamat balasan yang sah |
| `contact_email_source` | `TEXT` | `from` \| `reply_to` \| `human` |
| `contact_name` | `TEXT` | Seperti tertulis |
| `contact_name_normalized` | `TEXT` | Untuk petunjuk orang yang sama |
| `contact_phone` | `TEXT` | Seperti tertulis |
| `contact_phone_digits` | `TEXT` | Angka saja, untuk petunjuk orang yang sama |
| `first_channel` | `TEXT NOT NULL` | `direct` \| `portal` |
| `portal_key` | `TEXT` | — |
| `status` | `TEXT NOT NULL` | `design.md` §1.2 |
| `lost_reason` | `TEXT` | `no_response` \| `chose_other` \| `unit_unavailable` \| `withdrew` \| `application_declined` \| `duplicate` \| `other` |
| `lost_note` | `TEXT` | Wajib bila `lost` |
| `duplicate_of` | `TEXT FK → s3_leads` | Wajib bila `lost_reason = duplicate` |
| `previous_lead_id` | `TEXT FK → s3_leads` | Lead final sebelumnya dari orang yang sama (`design.md` §7) |
| `first_inquiry_at`, `last_inquiry_at` | `TIMESTAMPTZ NOT NULL` | — |
| `first_response_at` | `TIMESTAMPTZ` | Balasan lead pertama terkirim (AC-8) |
| `first_contact_at` | `TIMESTAMPTZ` | Lead pertama kali keluar dari `new` (AC-9) |
| `closed_at` | `TIMESTAMPTZ` | Saat `won` atau `lost` |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |

Constraint:

- `CHECK (status IN ('new','contacted','viewing_scheduled','applied','won','lost'))`
- `CHECK (lost_reason IS NULL OR lost_reason IN ('no_response','chose_other','unit_unavailable','withdrew','application_declined','duplicate','other'))`
- `CHECK (status <> 'lost' OR (lost_reason IS NOT NULL AND lost_note IS NOT NULL))`
- `CHECK (lost_reason IS DISTINCT FROM 'duplicate' OR duplicate_of IS NOT NULL)`
- `CHECK (duplicate_of IS NULL OR duplicate_of <> id)`
- `CHECK ((status IN ('won','lost')) = (closed_at IS NOT NULL))`
- `CHECK (status = 'new' OR first_contact_at IS NOT NULL)`
- `UNIQUE (tenant_id, reference_code)`
- Indeks unik parsial `s3_leads_one_open_per_contact (tenant_id, contact_email_normalized) WHERE contact_email_normalized IS NOT NULL AND status IN ('new','contacted','viewing_scheduled','applied')`: **penjaga utama AC-1**

Index: `(tenant_id, status, created_at)`, `(tenant_id, contact_name_normalized)`, `(tenant_id, contact_phone_digits)`.

## 5. `s3_inquiries`

Satu baris = satu email = satu run.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s3inq_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `run_id` | `TEXT FK → workflow_runs NOT NULL` | — |
| `event_id` | `TEXT FK → events` | — |
| `source_external_id` | `TEXT NOT NULL` | `<Message-ID>#leasing` (`design.md` §2) |
| `message_id`, `in_reply_to` | `TEXT` | Untuk thread (`design.md` §7) |
| `channel` | `TEXT NOT NULL` | `direct` \| `portal` |
| `portal_key` | `TEXT` | — |
| `from_address` | `TEXT NOT NULL` | Huruf kecil |
| `reply_to_addresses` | `TEXT[] NOT NULL DEFAULT '{}'` | Dari header Reply-To |
| `reply_target` | `TEXT` | Alamat balasan yang sah, atau `NULL` |
| `reply_target_source` | `TEXT` | `from` \| `reply_to` \| `human` |
| `subject`, `body_text` | `TEXT` | Teks sumber; dikosongkan setelah retensi (§13) |
| `attachments_meta` | `JSONB NOT NULL DEFAULT '[]'` | `[{filename, mime_type, bytes}]`; berkasnya tidak disimpan |
| `kind` | `TEXT` | `rental_inquiry` \| `maintenance` \| `other` |
| `kind_source` | `TEXT` | `model` \| `human` |
| `listing_match` | `TEXT` | `matched` \| `not_listed` \| `multiple` \| `none` |
| `listing_match_source` | `TEXT` | `scan` \| `human` |
| `listing_id` | `TEXT FK → s3_listings` | Diisi bila `matched` |
| `listing_snapshot` | `JSONB` | Fakta yang dipakai di balasan (`design.md` §6) |
| `contact_name_as_written`, `contact_phone_as_written`, `contact_email_as_written` | `TEXT` | Hasil ekstraksi yang lolos cek "tertulis di email" |
| `move_in_as_written`, `viewing_preference_as_written` | `TEXT` | Tidak diurai di fase 1 |
| `same_person_hints` | `JSONB NOT NULL DEFAULT '[]'` | `[{lead_id, signal: "name"\|"phone"}]` |
| `lead_id` | `TEXT FK → s3_leads` | Diisi saat `attached` |
| `lead_link_reason` | `TEXT` | `thread` \| `same_email` \| `new` \| `human` |
| `status` | `TEXT NOT NULL` | `design.md` §1.1 |
| `review_reasons` | `TEXT[] NOT NULL DEFAULT '{}'` | Semua alasan antrean terakhir |
| `not_a_lead_reason` | `TEXT` | `maintenance` \| `spam` \| `vendor_or_marketing` \| `existing_tenant_other` \| `other` |
| `not_a_lead_note` | `TEXT` | — |
| `redirect_sent_at` | `TIMESTAMPTZ` | Template arahan terkirim |
| `received_at` | `TIMESTAMPTZ NOT NULL` | Dasar pengukuran AC-8 |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |

Constraint:

- `CHECK (status IN ('received','needs_review','attached','not_a_lead'))`
- `CHECK (status <> 'attached' OR lead_id IS NOT NULL)`
- `CHECK (status <> 'not_a_lead' OR (not_a_lead_reason IS NOT NULL AND lead_id IS NULL))`
- `CHECK (listing_match IS DISTINCT FROM 'matched' OR (listing_id IS NOT NULL AND listing_snapshot IS NOT NULL))`
- `UNIQUE (tenant_id, source_external_id)`: email yang sama tidak menjadi dua inquiry
- `UNIQUE (run_id)`

Index: `(tenant_id, status, created_at DESC)`, `(lead_id, received_at)`, `(tenant_id, from_address)`.

## 6. `s3_extractions`

Sama bentuknya dengan `s1_extractions` (`systems/s1-maintenance/context/schema.md` §5), dengan `inquiry_id` menggantikan `request_id`: `id` (`s3ext_…`), `tenant_id`, `inquiry_id`, `attempt`, `provider`, `model`, `prompt_version`, `raw_output`, `validated_output`, `schema_valid`, `per_field_confidence`, `created_at`, `UNIQUE (inquiry_id, attempt)`.

`raw_output` tidak ditampilkan ke pengguna; dipakai untuk investigasi dan evaluasi.

## 7. `s3_inquiry_checks`

Satu baris per cek per putaran. Inilah jawaban untuk "kenapa email ini dibalas begini?" dan "kenapa masuk antrean?".

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s3chk_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `inquiry_id` | `TEXT FK → s3_inquiries NOT NULL` | — |
| `round` | `INTEGER NOT NULL` | 1 = otomatis; 2 dan seterusnya = setelah koreksi manusia |
| `check_key` | `TEXT NOT NULL` | `design.md` §5 |
| `result` | `TEXT NOT NULL` | `pass` \| `fail` \| `skip` |
| `outcome` | `TEXT` | Hasil cek balasan, mis. `matched`, `same_email`, `ack_skipped_interval` |
| `review_reason` | `TEXT` | Diisi bila cek gerbang gagal |
| `detail` | `JSONB` | Mis. kode iklan yang ditemukan, nilai model yang dibuang |
| `created_at` | `TIMESTAMPTZ NOT NULL` | — |
| — | `UNIQUE (inquiry_id, round, check_key)` | — |

## 8. `s3_notifications`

Mengikuti kontrak kolom notifikasi platform (ADR-0014 butir 1), sama dengan inti `s1_notifications` (`systems/s1-maintenance/context/schema.md` §9).

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s3ntf_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `inquiry_id` | `TEXT FK → s3_inquiries NOT NULL` | Inquiry yang memicu kiriman |
| `lead_id` | `TEXT FK → s3_leads` | `NULL` untuk `maintenance_redirect` |
| `template_key` | `TEXT NOT NULL` | `lead_ack_listing` \| `lead_ack_not_listed` \| `lead_ack_general` \| `maintenance_redirect` |
| `channel` | `TEXT NOT NULL DEFAULT 'email'` | `email` |
| `to_ref` | `TEXT NOT NULL` | Alamat tujuan, huruf kecil |
| `status` | `TEXT NOT NULL` | `queued` \| `sent` \| `delivered` \| `failed` \| `undeliverable` |
| `provider_message_id` | `TEXT` | Message-ID yang kita buat; dipakai untuk thread |
| `error` | `TEXT` | — |
| `sent_at` | `TIMESTAMPTZ` | — |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |

Constraint:

- `CHECK (template_key = 'maintenance_redirect' OR lead_id IS NOT NULL)`
- `UNIQUE (tenant_id, inquiry_id, template_key, to_ref)`: **penjaga antispam per email (AC-2)**
- `UNIQUE (tenant_id, provider_message_id)` bila diisi

Index: `(tenant_id, lead_id, sent_at DESC)` untuk jendela balasan lead; `(tenant_id, to_ref, template_key, sent_at DESC)` untuk jendela template arahan. Jendela 24 jam tidak bisa dijaga indeks unik, jadi dijaga kunci transaksi (`design.md` §9.2).

## 9. `s3_lead_events`

Timeline domain untuk lead dan inquiry, bentuknya sama dengan `s1_request_events`.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s3evt_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `lead_id` | `TEXT FK → s3_leads` | — |
| `inquiry_id` | `TEXT FK → s3_inquiries` | — |
| `event_type` | `TEXT NOT NULL` | `received` \| `extracted` \| `checked` \| `redirect_sent` \| `review_opened` \| `decided` \| `lead_created` \| `inquiry_attached` \| `notified` \| `notification_skipped` \| `status_changed` \| `note_added` |
| `actor_type` | `TEXT NOT NULL` | `system` \| `human` |
| `actor_id` | `TEXT` | — |
| `reason` | `TEXT` | Mis. `same_email`, `ack_interval`, `hitl:approved` |
| `payload` | `JSONB` | Tanpa PII berlebih |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |

Constraint: `CHECK (lead_id IS NOT NULL OR inquiry_id IS NOT NULL)`. Index: `(lead_id, created_at)`, `(inquiry_id, created_at)`.

## 10. `s3_reference_counters`

Penomoran `LD-2026-0001` memakai pola yang sama dengan `s1_reference_counters` (`systems/s1-maintenance/context/schema.md` §12): `tenant_id`, `year`, `last_value`, `PRIMARY KEY (tenant_id, year)`, dinaikkan dengan satu upsert atomik. Bukan `COUNT(*)`.

## 11. View Kontrak S1: `s1_property_lookup_v1`

Milik S1, dibuat oleh migrasi S1, dibaca S3 (ADR-0014 butir 4). Satu baris per baris `s1_properties`.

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

Aturan:

- Kolom tidak boleh diubah atau dihapus; perubahan berarti `_v2` (`rules.md` §4.4).
- S3 hanya memakai baris `is_active = true` untuk impor dan pencocokan.
- Tes kontrak di S3 memeriksa nama dan tipe kolom. Alert `s3_contract_broken` menyala bila view berubah di produksi.
- `systems/s1-maintenance/context/schema.md` diperbarui pada pekerjaan yang sama dengan migrasinya.

## 12. Konfigurasi `tenant_systems.config` untuk `s3-leasing`

| Kunci | Nilai awal (simulasi) | Dipakai di |
|---|---|---|
| `inbound_addresses` | `["<mailbox>+leasing@gmail.com"]` | Router email (ADR-0011); yang pertama juga menjadi Reply-To balasan |
| `portal_senders` | `[{"key": "sim_portal", "address": "<alamat portal uji>"}]` | Kanal portal (`design.md` §3) |
| `listing_code_pattern` | `"\\b[A-Z]{2,4}-[A-Z0-9]{1,5}\\b"` | Pencocokan unit, impor |
| `currency` | `"USD"` | Impor, format harga |
| `listing_stale_days` | `7` | Cek `listing_fresh`, alert |
| `kind_confidence_min` | `0.80` | Cek `kind` |
| `maintenance_keywords` | `["leak", "leaking", "broken", "not working", "flood", "flooding", "no hot water", "clogged", "mold", "bocor", "rusak", "mampet", "banjir"]` | Cek `maintenance_keywords` |
| `maintenance_redirect_address` | Alamat masuk S1 tenant ini | Template arahan |
| `emergency_phone` | Nomor simulasi | Template arahan |
| `ack_min_interval_hours` | `24` | Cek `ack_interval` |
| `redirect_min_interval_hours` | `24` | Jendela template arahan |
| `contact_alert_hours` | `4` | Alert `s3_lead_uncontacted` |
| `review_alert_hours` | `4` | Alert `s3_review_backlog` |
| `review_expiry_hours` | `24` | Kedaluwarsa tugas HITL |
| `inquiry_retention_days` | `90` | Pembersihan teks email (§13) |

`maintenance_redirect_address` dan `emergency_phone` wajib terisi. Tanpa keduanya, alert `s3_config_invalid` menyala. Kata "repair" dan "perbaikan" sengaja tidak ada di daftar awal, karena calon penyewa sering bertanya "siapa yang menangani perbaikan?".

## 13. Retensi

Mengikuti pola platform (`context/schema.md` §7): setelah `inquiry_retention_days`, kolom `subject`, `body_text`, dan semua kolom `*_as_written` di `s3_inquiries` dikosongkan, begitu juga `raw_output` dan `validated_output` di `s3_extractions`. Baris inquiry, hasil cek, notifikasi, lead, timeline, dan `listing_snapshot` tetap ada. `listing_snapshot` berisi data unit, bukan data calon penyewa. `events.raw_payload` mengikuti retensi platform.

Data kontak di `s3_leads` tetap ada sampai tenant dihapus (`npm run erase`). Masa simpan data calon penyewa yang tidak menjadi penyewa adalah keputusan per klien sebelum data nyata masuk (PRD Q2, `rules.md` §5.4).

## 14. Urutan Migrasi

Nomor mengikuti urutan saat dikerjakan (migrasi terakhir saat ini: `013`).

1. **Platform** (ADR-0014): tidak ada perubahan tabel. `replyTo` dan fungsi kirim sekali saja hanya mengubah kode; `s1_notifications` tidak berubah.
2. **S1:** view `s1_property_lookup_v1`. `systems/s1-maintenance/context/schema.md` diperbarui pada pekerjaan yang sama.
3. **S3:** `s3_reference_counters`, `s3_listing_imports`, `s3_listings`, `s3_leads`, `s3_inquiries`, `s3_extractions`, `s3_inquiry_checks`, `s3_notifications`, `s3_lead_events`.

## 15. Rujukan

- Ruang lingkup: `prd.md`
- Komponen: `architecture.md`
- Status, cek, identitas, balasan: `design.md`
- Aturan wajib: `rules.md`
- Konvensi platform: `../../context/schema.md`
- Sumber master properti: `../../systems/s1-maintenance/context/schema.md` §2
