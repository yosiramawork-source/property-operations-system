# Skema Sistem S2 — Invoice Capture & Work-Order Matching

> **Status:** Disetujui (18 November 2026). Diimplementasi oleh migrasi 012 (view S1) dan 013 (tabel S2), 19 November 2026.
> **Tanggal:** 18 November 2026
> **Context induk:** `context/schema.md` (konvensi, prefiks, aturan integritas)

---

## 1. Aturan Umum

Seluruh konvensi di `context/schema.md` §2 berlaku: `snake_case`, ID `TEXT` berprefiks + ULID, `TIMESTAMPTZ` UTC, uang `BIGINT` satuan terkecil + `CHAR(3)`, `JSONB` untuk payload, `TEXT + CHECK` untuk enum.

Tambahan untuk sistem ini:

- Semua tabel berprefiks `s2_`, wajib punya `tenant_id` dengan foreign key ke `tenants` (`ON DELETE CASCADE`, supaya penghapusan tenant platform ikut menghapus data S2).
- **Tidak ada foreign key ke tabel `s1_*`.** S2 menyimpan ID work order sebagai teks dan membacanya lewat view kontrak (§10, ADR-0011).
- Data transaksi tidak dihapus; pembatalan diwakili status.

Prefiks ID:

| Prefiks | Entitas |
|---|---|
| `s2vnd_` | vendor |
| `s2vem_` | email vendor |
| `s2inv_` | invoice |
| `s2doc_` | dokumen invoice |
| `s2ext_` | hasil ekstraksi |
| `s2chk_` | hasil cek |
| `s2mat_` | pasangan invoice–work order |
| `s2evt_` | kejadian domain (timeline) |
| `s2exp_` | batch ekspor |

## 2. `s2_vendors`

Master vendor, diimpor dari CSV.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s2vnd_…` |
| `tenant_id` | `TEXT FK → tenants NOT NULL` | — |
| `name` | `TEXT NOT NULL` | Nama resmi |
| `normalized_name` | `TEXT NOT NULL` | Hasil normalisasi `design.md` §7 |
| `aliases` | `TEXT[] NOT NULL DEFAULT '{}'` | Nama lain di invoice atau di `assignee_ref` S1 |
| `normalized_aliases` | `TEXT[] NOT NULL DEFAULT '{}'` | — |
| `source` | `TEXT NOT NULL` | `csv` \| `manual` |
| `external_ref` | `TEXT` | ID vendor di software akuntansi klien, bila ada |
| `is_active` | `BOOLEAN NOT NULL DEFAULT true` | — |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |
| — | `UNIQUE (tenant_id, normalized_name)` | — |

Index: GIN pada `normalized_aliases`. Impor menolak alias yang sama dengan nama atau alias vendor lain, karena satu nama harus menunjuk tepat satu vendor.

## 3. `s2_vendor_emails`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s2vem_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `vendor_id` | `TEXT FK → s2_vendors NOT NULL` | — |
| `email` | `TEXT NOT NULL` | Huruf kecil |
| `created_at` | `TIMESTAMPTZ NOT NULL` | — |
| — | `UNIQUE (tenant_id, email)` | Satu alamat = satu vendor |

## 4. `s2_invoices`

Inti sistem. Satu baris = satu invoice = satu dokumen sumber = satu run.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s2inv_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `run_id` | `TEXT FK → workflow_runs NOT NULL` | — |
| `event_id` | `TEXT FK → events` | — |
| `source_external_id` | `TEXT NOT NULL` | `<Message-ID>#<sha256>` atau `<Message-ID>#body` (`design.md` §2) |
| `sender_email` | `TEXT` | Huruf kecil |
| `vendor_id` | `TEXT FK → s2_vendors` | `NULL` sampai vendor dikenali |
| `vendor_name_raw` | `TEXT` | Seperti tertulis |
| `invoice_number` | `TEXT` | Seperti tertulis |
| `invoice_number_normalized` | `TEXT` | Huruf besar, hanya huruf dan angka |
| `invoice_date`, `due_date` | `DATE` | Hasil pengurai kode |
| `currency` | `CHAR(3)` | ISO 4217 |
| `subtotal_minor`, `tax_minor`, `total_minor` | `BIGINT` | Satuan terkecil |
| `amounts_source` | `TEXT NOT NULL DEFAULT 'extracted'` | `extracted` \| `human` |
| `mr_reference` | `TEXT` | Nomor MR hasil pola kode, bentuk baku |
| `status` | `TEXT NOT NULL` | `design.md` §1.1 |
| `review_reasons` | `TEXT[] NOT NULL DEFAULT '{}'` | Semua alasan periksa terakhir |
| `rejected_reason_code` | `TEXT` | `not_an_invoice` \| `out_of_scope` \| `duplicate` \| `wrong_vendor` \| `other` |
| `rejected_note` | `TEXT` | — |
| `duplicate_of` | `TEXT FK → s2_invoices` | — |
| `export_batch_id` | `TEXT FK → s2_export_batches` | — |
| `matched_at`, `exported_at` | `TIMESTAMPTZ` | — |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |

Constraint:

- `CHECK (status IN ('received','needs_review','matched','exported','duplicate','rejected'))`
- `CHECK (total_minor IS NULL OR total_minor > 0)`
- `CHECK (status NOT IN ('matched','exported') OR (vendor_id IS NOT NULL AND invoice_number_normalized IS NOT NULL AND invoice_date IS NOT NULL AND currency IS NOT NULL AND total_minor IS NOT NULL))` — tidak ada invoice siap bayar tanpa data wajib
- `CHECK (status <> 'duplicate' OR duplicate_of IS NOT NULL)`
- `CHECK (duplicate_of IS NULL OR duplicate_of <> id)`
- `CHECK (status <> 'exported' OR export_batch_id IS NOT NULL)`
- `CHECK (status <> 'rejected' OR rejected_reason_code IS NOT NULL)`
- `UNIQUE (tenant_id, source_external_id)` — dokumen yang sama tidak menjadi dua invoice
- `UNIQUE (run_id)`
- Indeks unik parsial `s2_invoices_one_payable (tenant_id, vendor_id, invoice_number_normalized) WHERE status IN ('matched','exported')` — **penjaga utama AC-1**

Index: `(tenant_id, status, created_at DESC)`, `(tenant_id, vendor_id, invoice_number_normalized)`, `(tenant_id, vendor_id, total_minor, invoice_date)` untuk duplikat mirip.

## 5. `s2_invoice_documents`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s2doc_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `invoice_id` | `TEXT FK → s2_invoices NOT NULL` | — |
| `kind` | `TEXT NOT NULL` | `pdf` \| `email_body` \| `other` |
| `is_invoice_source` | `BOOLEAN NOT NULL` | `true` untuk dokumen yang dibaca sebagai invoice |
| `filename`, `mime_type` | `TEXT` | — |
| `storage_ref` | `TEXT` | Penyimpanan lampiran platform; `NULL` untuk badan email atau berkas yang tidak disimpan |
| `bytes` | `INTEGER` | — |
| `checksum_sha256` | `TEXT` | — |
| `page_count` | `INTEGER` | — |
| `text_status` | `TEXT NOT NULL` | `ok` \| `no_text` \| `encrypted` \| `corrupt` \| `too_large` \| `too_long` \| `not_read` |
| `extracted_text` | `TEXT` | Teks yang dibaca (dipakai cek dan tampilan) |
| `created_at` | `TIMESTAMPTZ NOT NULL` | — |

Constraint: indeks unik parsial `(invoice_id) WHERE is_invoice_source` (satu sumber per invoice). Index: `(tenant_id, checksum_sha256)` untuk duplikat persis.

## 6. `s2_extractions`

Sama bentuknya dengan `s1_extractions` (`systems/s1-maintenance/context/schema.md` §5), dengan `invoice_id` menggantikan `request_id`: `id` (`s2ext_…`), `tenant_id`, `invoice_id`, `attempt`, `provider`, `model`, `prompt_version`, `raw_output`, `validated_output`, `schema_valid`, `created_at`, `UNIQUE (invoice_id, attempt)`.

`raw_output` tidak ditampilkan ke pengguna; dipakai untuk investigasi dan evaluasi.

## 7. `s2_invoice_checks`

Satu baris per cek per putaran. Inilah jawaban untuk "kenapa invoice ini masuk antrean?".

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s2chk_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `invoice_id` | `TEXT FK → s2_invoices NOT NULL` | — |
| `round` | `INTEGER NOT NULL` | 1 = otomatis; 2 dan seterusnya = setelah koreksi manusia |
| `check_key` | `TEXT NOT NULL` | `design.md` §6 |
| `result` | `TEXT NOT NULL` | `pass` \| `fail` \| `skip` |
| `review_reason` | `TEXT` | Diisi bila `fail` |
| `detail` | `JSONB` | Mis. angka yang diharapkan dan yang ditemukan |
| `created_at` | `TIMESTAMPTZ NOT NULL` | — |
| — | `UNIQUE (invoice_id, round, check_key)` | — |

## 8. `s2_invoice_matches`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s2mat_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `invoice_id` | `TEXT FK → s2_invoices NOT NULL` | — |
| `work_order_id` | `TEXT NOT NULL` | ID work order S1, **tanpa** foreign key |
| `mr_reference` | `TEXT NOT NULL` | — |
| `wo_snapshot` | `JSONB NOT NULL` | Baris view kontrak saat dipasangkan |
| `matched_by` | `TEXT NOT NULL` | `system` \| `human` |
| `decided_by` | `TEXT` | Wajib bila `human` |
| `overridden_checks` | `TEXT[] NOT NULL DEFAULT '{}'` | Cek gagal yang dikesampingkan manusia |
| `status` | `TEXT NOT NULL DEFAULT 'active'` | `active` \| `released` |
| `released_by`, `released_reason` | `TEXT` | — |
| `created_at` | `TIMESTAMPTZ NOT NULL` | — |
| `released_at` | `TIMESTAMPTZ` | — |

Constraint:

- Indeks unik parsial `(tenant_id, work_order_id) WHERE status = 'active'` — **penjaga utama AC-3**
- Indeks unik parsial `(invoice_id) WHERE status = 'active'`
- `CHECK (matched_by <> 'human' OR decided_by IS NOT NULL)`
- `CHECK ((status = 'released') = (released_at IS NOT NULL))`

## 9. `s2_invoice_events`

Timeline domain, bentuk sama dengan `s1_request_events`. `event_type`: `received` \| `text_read` \| `extracted` \| `checked` \| `review_opened` \| `decided` \| `matched` \| `duplicate_detected` \| `rejected` \| `match_released` \| `exported`. Kolom: `id` (`s2evt_…`), `tenant_id`, `invoice_id`, `event_type`, `actor_type`, `actor_id`, `reason`, `payload`, `created_at`. Index: `(invoice_id, created_at)`.

## 10. View Kontrak S1: `s1_work_order_lookup_v1`

Milik S1, dibuat oleh migrasi S1, dibaca S2. Hanya permintaan yang punya work order.

| Kolom | Sumber |
|---|---|
| `tenant_id` | `s1_requests.tenant_id` |
| `request_id` | `s1_requests.id` |
| `reference_code` | `s1_requests.reference_code` |
| `request_status` | `s1_requests.status` |
| `request_opened_at` | `s1_requests.opened_at` |
| `property_id` | `s1_requests.property_id` |
| `property_label` | `s1_properties.label` |
| `unit_reference` | `s1_requests.unit_reference`, atau `s1_properties.unit_reference` bila kosong |
| `work_order_id` | `s1_work_orders.id` |
| `work_order_status` | `s1_work_orders.status` |
| `assignee_type` | `s1_work_orders.assignee_type` |
| `assignee_ref` | `s1_work_orders.assignee_ref` |
| `work_order_completed_at` | `s1_work_orders.completed_at` |

Bentuk: `s1_requests JOIN s1_work_orders ON request_id LEFT JOIN s1_properties ON property_id`. Kolom tidak boleh diubah atau dihapus; perubahan berarti `_v2` (`rules.md` §4.4). Tes kontrak di S2 memeriksa nama dan tipe kolom.

## 11. `s2_export_batches`

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s2exp_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `created_by` | `TEXT NOT NULL` | Operator |
| `invoice_count` | `INTEGER NOT NULL` | > 0 |
| `totals` | `JSONB NOT NULL` | Total per mata uang dalam satuan terkecil, mis. `{"USD": 1234500}` |
| `csv_sha256` | `TEXT NOT NULL` | Checksum berkas saat batch dibuat; unduhan berikutnya harus sama |
| `created_at` | `TIMESTAMPTZ NOT NULL` | — |

## 12. Konfigurasi `tenant_systems.config` untuk `s2-invoices`

| Kunci | Nilai awal (simulasi) | Dipakai di |
|---|---|---|
| `inbound_addresses` | `["<mailbox>+invoices@gmail.com"]` | Router email (ADR-0011) |
| `currency` | `"USD"` | Cek mata uang |
| `number_format` | `{"decimal": ".", "group": ","}` | Pengurai angka |
| `date_order` | `"MDY"` | Pengurai tanggal |
| `auto_match_limit_minor` | `100000` (USD 1.000,00) | Cek ambang |
| `duplicate_window_days` | `30` | Duplikat mirip |
| `candidate_window_days` | `90` | Kandidat work order |
| `review_expiry_hours` | `168` | Kedaluwarsa tugas HITL |
| `review_alert_hours` | `48` | Alert `s2_review_backlog` |
| `document_retention_days` | `90` | Pembersihan teks dan PDF (baris tetap ada) |

## 13. Retensi

Mengikuti pola platform (`context/schema.md` §7): setelah `document_retention_days`, PDF dihapus dari penyimpanan, `storage_ref` dan `extracted_text` dikosongkan, tetapi baris invoice, hasil cek, pasangan, dan timeline tetap ada. Angka 90 hari hanya untuk fase laptop; dokumen keuangan klien nyata kemungkinan butuh masa simpan jauh lebih lama (PRD Q3).

## 14. Urutan Migrasi

Nomor mengikuti urutan saat dikerjakan (migrasi terakhir saat ini: `010`).

1. **Platform** (Task 1 rencana): alamat masuk per sistem; alamat S1 dipindah dari `tenants.settings` ke `tenant_systems.config` (ADR-0011).
2. **S1** (Task 2): view `s1_work_order_lookup_v1`; `systems/s1-maintenance/context/schema.md` diperbarui pada pekerjaan yang sama.
3. **S2** (Task 2): `s2_vendors`, `s2_vendor_emails`, `s2_export_batches`, `s2_invoices`, `s2_invoice_documents`, `s2_extractions`, `s2_invoice_checks`, `s2_invoice_matches`, `s2_invoice_events`.
4. **S2 untuk S4** (rencana S4 Task 2, migrasi 017): view `s2_vendor_lookup_v1` (§15).

## 15. View Kontrak untuk S4: `s2_vendor_lookup_v1`

Migrasi 017 (13 Desember 2026, ADR-0017 butir 2). Inilah satu-satunya jalan S4 membaca master vendor S2: vendor mana yang bisa diundang, ke alamat mana, dan apakah vendor itu masih aktif tepat sebelum PO disetujui. Satu baris per vendor.

| Kolom | Sumber |
|---|---|
| `tenant_id` | `s2_vendors.tenant_id` |
| `vendor_id` | `s2_vendors.id` |
| `name` | `s2_vendors.name` |
| `normalized_name` | `s2_vendors.normalized_name` |
| `normalized_aliases` | `s2_vendors.normalized_aliases` |
| `emails` | `s2_vendor_emails.email`, digabung menjadi `TEXT[]` terurut; `'{}'` bila tidak ada |
| `is_active` | `s2_vendors.is_active` |

Aturan untuk S2 sama dengan kontrak S1 (ADR-0011 butir 5): tabel S2 boleh diubah asalkan view ini tetap memberi kolom yang sama dengan tipe yang sama; perubahan bentuk berarti `s2_vendor_lookup_v2`. Tes kontrak S4 (`src/systems/s4-procurement/__tests__/setup-contract.test.ts`) memeriksa nama dan tipe kolom, dan alert `s4_contract_broken` menyala bila view berubah.

## 16. Rujukan

- Ruang lingkup: `prd.md`
- Komponen: `architecture.md`
- Status, cek, duplikat: `design.md`
- Aturan wajib: `rules.md`
- Konvensi platform: `../../context/schema.md`
- Sumber work order: `../../systems/s1-maintenance/context/schema.md` §4, §7
