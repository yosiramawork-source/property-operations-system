# Skema Sistem S4 — Vendor Quotes & Purchase Orders

> **Status:** Disetujui bersama ruang lingkup S4 (13 Desember 2026). Ditulis sebagai migrasi 016–018 (13 Desember 2026, rencana Task 2); **belum dijalankan** di database mana pun sampai mesin bebas dari S3 (ADR-0018 butir 3). Kunci `from_address` ditambahkan setelah tinjauan email terhadap S3 (13 Desember 2026).
> **Tanggal:** 13 Desember 2026
> **Context induk:** `context/schema.md` (konvensi, prefiks, aturan integritas)

---

## 1. Aturan Umum

Seluruh konvensi di `context/schema.md` §2 berlaku: `snake_case`, ID `TEXT` berprefiks + ULID, `TIMESTAMPTZ` UTC, uang `BIGINT` satuan terkecil + `CHAR(3)`, `JSONB` untuk payload, `TEXT + CHECK` untuk enum.

Tambahan untuk sistem ini:

- Semua tabel berprefiks `s4_`, wajib punya `tenant_id` dengan foreign key ke `tenants` (`ON DELETE CASCADE`), dan didaftarkan di penghapusan tenant platform.
- **Tidak ada foreign key ke tabel `s1_*` atau `s2_*`.** S4 menyimpan ID work order, properti, dan vendor sebagai teks dan membacanya lewat view kontrak (§13, §14).
- **Salinan (`*_snapshot`)** menyimpan apa yang dilihat staf saat memutuskan, supaya keputusan bisa dijelaskan walaupun data S1 atau S2 berubah.
- Setiap keputusan manusia menyimpan `…_by` (`actorId`, mis. `Sari (tok_…)`), dan untuk pemilihan serta persetujuan PO juga ID token dan perannya.
- Data transaksi tidak dihapus; pembatalan diwakili status.

Prefiks ID:

| Prefiks | Entitas |
|---|---|
| `s4rfq_` | permintaan harga |
| `s4inv_` | undangan satu vendor |
| `s4msg_` | pesan (satu email vendor) |
| `s4doc_` | dokumen PDF |
| `s4ext_` | hasil ekstraksi |
| `s4chk_` | hasil cek |
| `s4qte_` | penawaran |
| `s4po_` | PO |
| `s4ntf_` | notifikasi keluar |
| `s4evt_` | kejadian domain (timeline) |

## 2. `s4_rfqs`

Satu baris = satu permintaan harga untuk satu work order S1.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s4rfq_…` |
| `tenant_id` | `TEXT FK → tenants NOT NULL` | — |
| `reference_code` | `TEXT NOT NULL` | `RFQ-2026-0007` |
| `work_order_id` | `TEXT NOT NULL` | ID di S1, **tanpa** foreign key |
| `request_id` | `TEXT NOT NULL` | ID permintaan S1 |
| `request_reference` | `TEXT NOT NULL` | `MR-2026-0042` |
| `work_order_snapshot` | `JSONB NOT NULL` | Baris `s1_work_order_lookup_v2` saat draf dibuat, tanpa `description_normalized` |
| `property_snapshot` | `JSONB` | Label, alamat, kota, unit. `NULL` bila work order tidak punya properti |
| `scope_text` | `TEXT NOT NULL` | Rincian kerja yang ditulis staf (`design.md` §2) |
| `status` | `TEXT NOT NULL` | `draft` \| `open` \| `completed` \| `cancelled` |
| `deadline_at` | `TIMESTAMPTZ` | Diisi saat dikirim |
| `opened_at`, `completed_at`, `cancelled_at` | `TIMESTAMPTZ` | — |
| `cancel_reason` | `TEXT` | Wajib bila `cancelled` |
| `created_by`, `opened_by`, `cancelled_by` | `TEXT` | `created_by` wajib |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |

Constraint:

- `CHECK (status IN ('draft','open','completed','cancelled'))`
- `CHECK (length(scope_text) BETWEEN 20 AND 4000)`
- `CHECK (status NOT IN ('open','completed') OR (deadline_at IS NOT NULL AND opened_at IS NOT NULL AND opened_by IS NOT NULL))`
- `CHECK ((status = 'completed') = (completed_at IS NOT NULL))`
- `CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))`
- `CHECK (status <> 'cancelled' OR (cancel_reason IS NOT NULL AND cancelled_by IS NOT NULL))`
- `UNIQUE (tenant_id, reference_code)`
- Indeks unik parsial `s4_rfqs_one_per_work_order (tenant_id, work_order_id) WHERE status <> 'cancelled'` (AC-1)

Index: `(tenant_id, status, deadline_at)`.

`description_normalized` tidak disalin karena bisa memuat kata-kata penyewa. Halaman draf membacanya langsung dari view.

## 3. `s4_rfq_vendors`

Satu baris = satu vendor yang diundang di satu permintaan.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s4inv_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `rfq_id` | `TEXT FK → s4_rfqs NOT NULL` | — |
| `vendor_id` | `TEXT NOT NULL` | ID di master S2, **tanpa** foreign key |
| `vendor_name` | `TEXT NOT NULL` | Salinan saat dipilih |
| `vendor_email` | `TEXT NOT NULL` | Huruf kecil; salah satu alamat di master saat dipilih |
| `suffix` | `CHAR(1) NOT NULL` | `A` \| `B` \| `C` |
| `code` | `TEXT NOT NULL` | `RFQ-2026-0007-B` |
| `status` | `TEXT NOT NULL` | `draft` \| `sent` \| `undeliverable` \| `quoted` \| `declined` |
| `sent_at` | `TIMESTAMPTZ` | — |
| `first_reply_at` | `TIMESTAMPTZ` | Pesan pertama yang dikenal sebagai miliknya |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |

Constraint:

- `CHECK (status IN ('draft','sent','undeliverable','quoted','declined'))`
- `CHECK (suffix IN ('A','B','C'))`: dengan `UNIQUE (rfq_id, suffix)`, paling banyak tiga vendor
- `CHECK (vendor_email = lower(vendor_email) AND vendor_email LIKE '%@%')`
- `CHECK (status NOT IN ('sent','quoted','declined') OR sent_at IS NOT NULL)`
- `UNIQUE (tenant_id, code)`
- `UNIQUE (rfq_id, vendor_id)`, `UNIQUE (rfq_id, vendor_email)`

Index: `(tenant_id, vendor_email)`.

## 4. `s4_messages`

Satu baris = satu email vendor = satu run.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s4msg_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `run_id` | `TEXT FK → workflow_runs NOT NULL` | — |
| `event_id` | `TEXT FK → events` | — |
| `source_external_id` | `TEXT NOT NULL` | `<Message-ID>#procurement` |
| `message_id`, `in_reply_to` | `TEXT` | — |
| `from_address` | `TEXT NOT NULL` | Huruf kecil |
| `subject`, `body_text` | `TEXT` | Dikosongkan setelah retensi (§16) |
| `attachments_meta` | `JSONB NOT NULL DEFAULT '[]'` | Semua lampiran: `[{filename, mime_type, bytes, stored}]` |
| `rfq_vendor_id` | `TEXT FK → s4_rfq_vendors` | Undangan yang dikenali atau diusulkan |
| `rfq_vendor_source` | `TEXT` | `thread` \| `code` \| `address` \| `human` |
| `sender_verified` | `BOOLEAN NOT NULL DEFAULT false` | `true` hanya untuk hasil **Dikenal** di `design.md` §5.2, atau setelah dipastikan manusia |
| `purchase_order_id` | `TEXT FK → s4_purchase_orders` | Bila thread atau kode menunjuk PO |
| `message_kind` | `TEXT` | `quote` \| `decline` \| `question` \| `po_answer` \| `other` |
| `is_late` | `BOOLEAN NOT NULL DEFAULT false` | Diterima setelah `deadline_at` saat itu |
| `status` | `TEXT NOT NULL` | `received` \| `needs_review` \| `recorded` \| `handled` \| `dismissed` |
| `review_reasons` | `TEXT[] NOT NULL DEFAULT '{}'` | Semua alasan antrean terakhir |
| `overridden_checks` | `TEXT[] NOT NULL DEFAULT '{}'` | Cek gagal yang disetujui manusia |
| `resolution` | `TEXT` | `vendor_declined` \| `vendor_question` \| `po_answer` \| `late_quote` \| `not_related` |
| `resolution_note` | `TEXT` | — |
| `decided_by` | `TEXT` | — |
| `received_at` | `TIMESTAMPTZ NOT NULL` | Dasar AC-14 |
| `processed_at` | `TIMESTAMPTZ` | Status pertama setelah `received` |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |

Constraint:

- `CHECK (status IN ('received','needs_review','recorded','handled','dismissed'))`
- `CHECK (status <> 'recorded' OR (rfq_vendor_id IS NOT NULL AND sender_verified))`
- `CHECK (status NOT IN ('handled','dismissed') OR (resolution IS NOT NULL AND decided_by IS NOT NULL))`
- `CHECK (status = 'received' OR processed_at IS NOT NULL)`
- `UNIQUE (tenant_id, source_external_id)`
- `UNIQUE (run_id)`

Index: `(tenant_id, status, received_at DESC)`, `(rfq_vendor_id, received_at)`.

## 5. `s4_message_documents`

PDF yang disimpan, satu baris per berkas.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s4doc_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `message_id` | `TEXT FK → s4_messages NOT NULL` | Baris pesan S4, bukan Message-ID email |
| `filename` | `TEXT` | — |
| `bytes` | `INTEGER NOT NULL` | — |
| `sha256` | `TEXT NOT NULL` | — |
| `storage_path` | `TEXT` | `NULL` bila terlalu besar, atau setelah retensi |
| `text_status` | `TEXT NOT NULL` | Nilai yang sama dengan S2: `ok` \| `no_text` \| `encrypted` \| `corrupt` \| `too_large` \| `too_long` |
| `page_count` | `INTEGER` | — |
| `extracted_text` | `TEXT` | Dikosongkan setelah retensi |
| `created_at` | `TIMESTAMPTZ NOT NULL` | — |

Constraint: `UNIQUE (message_id, sha256)`.

## 6. `s4_extractions`

Sama bentuknya dengan `s1_extractions` (`systems/s1-maintenance/context/schema.md` §5), dengan `message_id` menggantikan `request_id`: `id` (`s4ext_…`), `tenant_id`, `message_id`, `attempt`, `provider`, `model`, `prompt_version`, `raw_output`, `validated_output`, `schema_valid`, `per_field_confidence`, `created_at`, `UNIQUE (message_id, attempt)`.

## 7. `s4_message_checks`

Satu baris per cek per putaran.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s4chk_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `message_id` | `TEXT FK → s4_messages NOT NULL` | — |
| `round` | `INTEGER NOT NULL` | 1 = otomatis; 2 dan seterusnya = setelah koreksi manusia |
| `check_key` | `TEXT NOT NULL` | `design.md` §6 |
| `result` | `TEXT NOT NULL` | `pass` \| `fail` \| `skip` |
| `review_reason` | `TEXT` | Diisi bila gagal |
| `detail` | `JSONB` | Mis. angka uang yang ditemukan, kata bersyarat, nilai model yang dibuang |
| `created_at` | `TIMESTAMPTZ NOT NULL` | — |
| — | `UNIQUE (message_id, round, check_key)` | — |

## 8. `s4_quotes`

Satu baris = satu penawaran yang tercatat. Tidak pernah diubah selain statusnya.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s4qte_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `rfq_vendor_id` | `TEXT FK → s4_rfq_vendors NOT NULL` | — |
| `message_id` | `TEXT FK → s4_messages NOT NULL` | Email asalnya |
| `total_minor` | `BIGINT NOT NULL` | Total seperti ditawarkan vendor |
| `currency` | `CHAR(3) NOT NULL` | — |
| `currency_assumed` | `BOOLEAN NOT NULL DEFAULT false` | Vendor tidak menyebut mata uang |
| `total_as_written` | `TEXT` | `NULL` bila diketik manusia |
| `total_source` | `TEXT NOT NULL` | `model` \| `human` |
| `subtotal_minor`, `tax_minor` | `BIGINT` | Bila tertulis |
| `tax_status` | `TEXT NOT NULL` | `included` \| `excluded` \| `not_stated` |
| `available_from` | `DATE` | Bila terurai |
| `available_from_as_written` | `TEXT` | — |
| `valid_until` | `DATE` | Bila terurai |
| `valid_until_as_written` | `TEXT` | — |
| `is_conditional` | `BOOLEAN NOT NULL DEFAULT false` | Cek `price_firm` gagal |
| `condition_as_written` | `TEXT` | — |
| `is_late` | `BOOLEAN NOT NULL DEFAULT false` | — |
| `status` | `TEXT NOT NULL` | `active` \| `superseded` \| `withdrawn` |
| `recorded_by` | `TEXT` | `NULL` = sistem |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |

Constraint:

- `CHECK (total_minor > 0)`
- `CHECK (tax_status IN ('included','excluded','not_stated'))`
- `CHECK (status IN ('active','superseded','withdrawn'))`
- `CHECK (total_source <> 'model' OR total_as_written IS NOT NULL)`
- `CHECK (total_source <> 'human' OR recorded_by IS NOT NULL)`
- `CHECK (NOT is_conditional OR recorded_by IS NOT NULL)`: penawaran bersyarat tidak pernah tercatat otomatis
- `UNIQUE (message_id)`
- Indeks unik parsial `s4_quotes_one_active (rfq_vendor_id) WHERE status = 'active'`

## 9. `s4_purchase_orders`

Satu baris = satu PO. Isinya tidak pernah diubah setelah dibuat; hanya status dan kolom keputusan yang berubah.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s4po_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `reference_code` | `TEXT NOT NULL` | `PO-2026-0003` |
| `rfq_id` | `TEXT FK → s4_rfqs NOT NULL` | — |
| `rfq_vendor_id` | `TEXT FK → s4_rfq_vendors NOT NULL` | — |
| `quote_id` | `TEXT FK → s4_quotes NOT NULL` | Penawaran asal |
| `work_order_id` | `TEXT NOT NULL` | Salinan dari RFQ; dasar penjaga "satu PO aktif" |
| `request_reference` | `TEXT NOT NULL` | `MR-…`, ditulis di email |
| `vendor_id`, `vendor_name`, `vendor_email` | `TEXT NOT NULL` | Salinan |
| `vendor_names_normalized` | `TEXT[] NOT NULL` | Nama dan alias ternormalisasi saat dibuat; pembanding vendor di S1 |
| `scope_text` | `TEXT NOT NULL` | Salinan |
| `property_snapshot` | `JSONB` | Salinan, termasuk unit |
| `amount_minor` | `BIGINT NOT NULL` | Jumlah akhir termasuk pajak, dipastikan manusia |
| `currency` | `CHAR(3) NOT NULL` | — |
| `tax_basis` | `TEXT NOT NULL` | `included` \| `not_applicable` |
| `start_date` | `DATE` | Bila disepakati |
| `approval_limit_minor` | `BIGINT NOT NULL` | Batas yang berlaku saat dibuat |
| `selection_reason` | `TEXT` | `design.md` §10.2 |
| `selection_facts` | `JSONB NOT NULL` | Yang dilihat pemilih: penawaran `active` saat itu, mana yang jelas termurah, kenapa alasan diwajibkan |
| `selected_by`, `selected_by_token` | `TEXT NOT NULL` | — |
| `selected_at` | `TIMESTAMPTZ NOT NULL` | — |
| `approved_by`, `approved_by_token`, `approved_by_role` | `TEXT` | — |
| `approved_at` | `TIMESTAMPTZ` | — |
| `status` | `TEXT NOT NULL` | `pending_approval` \| `approved` \| `sent` \| `accepted` \| `refused` \| `cancelled` |
| `sent_at`, `answered_at` | `TIMESTAMPTZ` | — |
| `answered_by`, `answer_note` | `TEXT` | Diisi staf |
| `cancelled_at` | `TIMESTAMPTZ` | — |
| `cancelled_by`, `cancel_reason` | `TEXT` | — |
| `mismatch_handled_at` | `TIMESTAMPTZ` | Staf mencatat "sudah ditangani" (`design.md` §10.7) |
| `mismatch_handled_by`, `mismatch_note` | `TEXT` | — |
| `created_at`, `updated_at` | `TIMESTAMPTZ NOT NULL` | — |

Constraint:

- `CHECK (status IN ('pending_approval','approved','sent','accepted','refused','cancelled'))`
- `CHECK (amount_minor > 0)`, `CHECK (tax_basis IN ('included','not_applicable'))`
- `CHECK (status IN ('pending_approval','cancelled') OR (approved_by IS NOT NULL AND approved_by_token IS NOT NULL AND approved_by_role IS NOT NULL AND approved_at IS NOT NULL))`
- **Aturan dua orang (AC-3):** `CHECK (approved_by_token IS NULL OR amount_minor <= approval_limit_minor OR (approved_by_role = 'admin' AND approved_by_token <> selected_by_token))`
- `CHECK (approved_by_role IS NULL OR approved_by_role IN ('admin','coordinator'))`
- `CHECK (status NOT IN ('sent','accepted','refused') OR sent_at IS NOT NULL)`
- `CHECK (status NOT IN ('accepted','refused') OR (answered_at IS NOT NULL AND answered_by IS NOT NULL))`
- `CHECK (status <> 'cancelled' OR (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL AND cancel_reason IS NOT NULL))`
- `UNIQUE (tenant_id, reference_code)`
- Indeks unik parsial `s4_pos_one_active (tenant_id, work_order_id) WHERE status IN ('pending_approval','approved','sent','accepted')`: **penjaga utama AC-1**

Index: `(tenant_id, status, updated_at)`, `(rfq_id)`.

Label token yang berbeda (`design.md` §10.3) diperiksa di kode, bukan di constraint, karena label ada di `api_tokens`.

## 10. `s4_notifications`

Mengikuti kontrak kolom notifikasi platform (ADR-0014 butir 1), dideklarasikan dengan `ownerColumn = owner_id`.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s4ntf_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `owner_id` | `TEXT NOT NULL` | Objek yang dikirimi email: ID PO untuk `po_issue` dan `po_cancel`, ID undangan untuk yang lain (`design.md` §8) |
| `rfq_vendor_id` | `TEXT FK → s4_rfq_vendors NOT NULL` | Selalu diisi |
| `purchase_order_id` | `TEXT FK → s4_purchase_orders` | Hanya untuk template PO |
| `template_key` | `TEXT NOT NULL` | `rfq_invite` \| `rfq_reminder` \| `po_issue` \| `po_cancel` \| `rfq_closed` |
| `requested_by` | `TEXT` | Siapa yang menekan tombol |
| `channel` | `TEXT NOT NULL DEFAULT 'email'` | `email` |
| `to_ref` | `TEXT NOT NULL` | Alamat tujuan, huruf kecil |
| `status` | `TEXT NOT NULL` | `queued` \| `sent` \| `delivered` \| `failed` \| `undeliverable` |
| `provider_message_id` | `TEXT` | Message-ID yang kita buat; dasar pengenalan balasan |
| `error` | `TEXT` | — |
| `sent_at` | `TIMESTAMPTZ` | — |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |

Constraint:

- `CHECK ((template_key IN ('po_issue','po_cancel')) = (purchase_order_id IS NOT NULL))`
- `CHECK (owner_id = COALESCE(purchase_order_id, rfq_vendor_id))`
- `CHECK (template_key = 'rfq_reminder' OR requested_by IS NOT NULL)`: **penjaga AC-2**
- `UNIQUE (tenant_id, owner_id, template_key, to_ref)`: satu kiriman per objek, template, dan penerima
- `UNIQUE (tenant_id, provider_message_id)` bila diisi

Index: `(rfq_vendor_id, created_at)`.

## 11. `s4_events`

Timeline domain, bentuknya sama dengan `s3_lead_events`.

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `TEXT PK` | `s4evt_…` |
| `tenant_id` | `TEXT FK NOT NULL` | — |
| `rfq_id` | `TEXT FK → s4_rfqs` | `NULL` hanya untuk pesan yang belum dikenal |
| `rfq_vendor_id` | `TEXT FK → s4_rfq_vendors` | — |
| `message_id` | `TEXT FK → s4_messages` | — |
| `purchase_order_id` | `TEXT FK → s4_purchase_orders` | — |
| `event_type` | `TEXT NOT NULL` | `rfq_created` \| `rfq_opened` \| `deadline_changed` \| `email_sent` \| `email_undeliverable` \| `reminder_scheduled` \| `reminder_skipped` \| `message_received` \| `message_checked` \| `review_opened` \| `message_decided` \| `quote_recorded` \| `quote_replaced` \| `quote_withdrawn` \| `vendor_selected` \| `po_approved` \| `po_held` \| `po_answered` \| `po_cancelled` \| `rfq_completed` \| `rfq_reopened` \| `rfq_cancelled` \| `mismatch_handled` |
| `actor_type` | `TEXT NOT NULL` | `system` \| `human` |
| `actor_id` | `TEXT` | — |
| `reason` | `TEXT` | Mis. `deadline_passed`, `work_order_changed` |
| `payload` | `JSONB` | Tanpa alamat atau isi email |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | — |

Constraint: `CHECK (rfq_id IS NOT NULL OR message_id IS NOT NULL)`, `CHECK (actor_type <> 'human' OR actor_id IS NOT NULL)`. Index: `(rfq_id, created_at)`, `(purchase_order_id, created_at)`, `(message_id, created_at)`.

## 12. `s4_reference_counters`

Pola yang sama dengan `s1_reference_counters` (`systems/s1-maintenance/context/schema.md` §12), ditambah jenis: `tenant_id`, `kind` (`rfq` \| `po`), `year`, `last_value`, `PRIMARY KEY (tenant_id, kind, year)`, dinaikkan dengan satu upsert atomik.

## 13. View Kontrak S1

**`s1_work_order_lookup_v2`** (baru, ADR-0017 butir 3): milik S1, dibuat oleh migrasi S1, dibaca S4. Satu baris per work order.

| Kolom | Sumber |
|---|---|
| Semua kolom `s1_work_order_lookup_v1` | Nama, tipe, dan arti sama |
| `issue_category` | `s1_requests.issue_category` |
| `urgency` | `s1_requests.urgency` |
| `description_normalized` | `s1_requests.description_normalized`. Bisa memuat kata-kata penyewa: hanya untuk ditampilkan ke staf, tidak disalin ke tabel `s4_*` dan tidak dikirim |

**`s1_property_lookup_v1`** (sudah ada, ADR-0014 butir 4): S4 memakai `property_id`, `label`, `unit_reference`, `address_line1`, dan `city`.

Aturannya sama dengan kontrak lain: kolom tidak boleh diubah atau dihapus (perubahan berarti versi baru), selalu dibaca dengan `tenant_id`, dan tes kontrak di S4 memeriksa nama serta tipe kolom.

## 14. View Kontrak S2: `s2_vendor_lookup_v1`

Baru (ADR-0017 butir 2): milik S2, dibuat oleh migrasi S2, dibaca S4. Satu baris per vendor.

| Kolom | Sumber |
|---|---|
| `tenant_id` | `s2_vendors.tenant_id` |
| `vendor_id` | `s2_vendors.id` |
| `name` | `s2_vendors.name` |
| `normalized_name` | `s2_vendors.normalized_name` |
| `normalized_aliases` | `s2_vendors.normalized_aliases` |
| `emails` | `s2_vendor_emails.email`, digabung menjadi `TEXT[]` terurut; `'{}'` bila tidak ada |
| `is_active` | `s2_vendors.is_active` |

`systems/s1-maintenance/context/schema.md` dan `systems/s2-invoices/context/schema.md` diperbarui pada pekerjaan yang sama dengan migrasinya.

## 15. Konfigurasi `tenant_systems.config` untuk `s4-procurement`

| Kunci | Nilai awal (simulasi) | Dipakai di |
|---|---|---|
| `inbound_addresses` | `["<mailbox>+procurement@gmail.com"]` | Router email; yang pertama juga menjadi Reply-To |
| `from_address` | `null`; setelah probe alias lolos: `"<mailbox>+procurement@gmail.com"` | Header `From` email S4 (`design.md` §7, ADR-0018 butir 4). Harus salah satu `inbound_addresses`. `null` = `SMTP_FROM` platform |
| `currency` | `"USD"` | Penawaran dan PO |
| `number_format` | `{ "decimal": ".", "group": "," }` | Pengurai angka |
| `date_order` | `"MDY"` | Pengurai tanggal |
| `approval_limit_minor` | `100000` | Persetujuan PO (`design.md` §10.3) |
| `default_deadline_hours` | `72` | Batas awal |
| `deadline_min_hours` / `deadline_max_hours` | `24` / `336` | Batas yang boleh dipilih |
| `reminder_before_hours` | `24` | Pengingat |
| `po_answer_alert_hours` | `24` | `s4_po_unanswered` |
| `po_unsent_alert_minutes` | `30` | `s4_po_not_sent` |
| `approval_alert_hours` | `24` | `s4_po_awaiting_approval` |
| `assignment_alert_hours` | `4` | `s4_assignment_mismatch` |
| `kind_confidence_min` | `0.80` | Cek `is_quote` |
| `conditional_price_terms` | `["estimate", "estimated", "approx", "approximately", "starting at", "starting from", "per hour", "hourly", "/hr", "call-out", "callout", "plus parts", "parts extra", "excluding parts", "subject to", "depending on", "depends on", "assumes", "assuming", "provided that", "if no"]` | Cek `price_firm` |
| `office_contact` | `{ "name": …, "phone": …, "email": … }` (simulasi) | Template |
| `review_alert_hours` / `review_expiry_hours` | `8` / `72` | Antrean |
| `document_retention_days` | `180` | Retensi (§16) |

- `inbound_addresses` dan `office_contact` wajib terisi. Tanpa keduanya, alert `s4_config_invalid` menyala dan tombol kirim ditolak.
- `reminder_before_hours` harus lebih kecil dari `default_deadline_hours`, dan `review_alert_hours` lebih kecil dari `review_expiry_hours`.
- Di fase laptop, `deadline_min_hours` boleh diturunkan supaya satu siklus selesai dalam beberapa jam. Minimal satu permintaan tetap memakai 72 jam sungguhan (AC-6).
- `currency`, `number_format`, dan `date_order` harus sama dengan konfigurasi S2 untuk tenant yang sama. S4 tidak bisa membaca konfigurasi S2, jadi kesamaannya diperiksa saat S4 diaktifkan oleh operator (runbook).
- Jumlah vendor maksimum (3) **bukan** konfigurasi; dijaga `suffix`.

## 16. Retensi

Mengikuti pola platform (`context/schema.md` §7). Setelah `document_retention_days`: `subject` dan `body_text` di `s4_messages`, `extracted_text` dan berkas di `s4_message_documents`, serta `raw_output` dan `validated_output` di `s4_extractions` dikosongkan. `events.raw_payload` mengikuti retensi platform.

Pesan yang belum selesai (`received` atau `needs_review`) dan pesan milik RFQ yang masih `open` tidak dikosongkan. RFQ, undangan, penawaran, PO, hasil cek, notifikasi, dan timeline tetap ada sampai tenant dihapus.

## 17. Urutan Migrasi

Nomor mengikuti urutan saat dikerjakan: `016_s1_work_order_lookup_v2.sql`, `017_s2_vendor_lookup_v1.sql`, `018_s4_procurement.sql`. Implementasi dimulai sebelum milestone S3 (ADR-0018); migrasi baru dijalankan setelah sesi S3 atau pemilik menyatakan mesin bebas (ADR-0018 butir 3).

1. **S1:** view `s1_work_order_lookup_v2`.
2. **S2:** view `s2_vendor_lookup_v1`.
3. **S4:** `s4_reference_counters`, `s4_rfqs`, `s4_rfq_vendors`, `s4_messages`, `s4_message_documents`, `s4_extractions`, `s4_message_checks`, `s4_quotes`, `s4_purchase_orders`, lalu foreign key `s4_messages.purchase_order_id`, `s4_notifications`, `s4_events`.

Platform tidak butuh migrasi: `events.source` dan `workflow_runs.resume_at` sudah ada, dan sisanya perubahan kode (ADR-0017).

## 18. Rujukan

- Ruang lingkup: `prd.md`
- Komponen: `architecture.md`
- Status, cek, persetujuan: `design.md`
- Aturan wajib: `rules.md`
- Konvensi platform: `../../../context/schema.md`
- Sumber data: `../../s1-maintenance/context/schema.md`, `../../s2-invoices/context/schema.md`
