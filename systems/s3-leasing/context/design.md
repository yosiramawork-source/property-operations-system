# Design Sistem S3 — Leasing Lead Intake & Response

> **Status:** Disetujui (11 Desember 2026). Dibangun 12 Desember 2026 (rencana Task 0–10, `docs/plans/s3-leasing-fase-1.md`); fase laptop (Task 11) lulus dengan syarat, disetujui pemilik 14 Desember 2026 (`docs/reports/s3-laptop-resilience.md`).
> **Tanggal:** 11 Desember 2026
> **Context induk:** `context/design.md` (event envelope, state machine platform, taksonomi error, HITL)

---

## 1. Status: Run, Inquiry, dan Lead

Sama seperti S1 dan S2, **status run** (`workflow_runs.status`, platform) terpisah dari status domain. S3 punya **dua** status domain, karena satu orang bisa mengirim banyak email:

- **Inquiry** (`s3_inquiries.status`): satu email, satu run. Menjawab "email ini sudah diapakan?".
- **Lead** (`s3_leads.status`): satu orang yang sedang mencari unit. Menjawab "sudah sampai mana staf dengan orang ini?".

Run bisa `COMPLETED` dalam dua menit sementara lead-nya masih `new` selama berjam-jam. Ketiganya tidak boleh disatukan.

### 1.1 Status inquiry

| Status | Arti | Pemilik transisi |
|---|---|---|
| `received` | Tercatat, belum diproses | Sistem |
| `needs_review` | Menunggu manusia: bukan, atau belum pasti, pertanyaan sewa. Semua alasan ada di `review_reasons` | Sistem |
| `attached` | Menjadi bagian dari satu lead (baru atau yang sudah ada). Final | Sistem (gerbang lolos) atau manusia (setujui) |
| `not_a_lead` | Manusia memastikan email ini bukan pertanyaan sewa. Final | Manusia |

```
received ──► attached | needs_review
needs_review ──► attached | not_a_lead
attached, not_a_lead ──► (final)
```

Tidak ada email yang dibuang diam-diam. Email yang bukan lead selalu melewati manusia.

### 1.2 Status lead

| Status | Arti | Pemilik transisi |
|---|---|---|
| `new` | Lead tercatat; belum dihubungi staf | Sistem |
| `contacted` | Staf sudah menghubungi calon penyewa | Manusia |
| `viewing_scheduled` | Jadwal melihat unit sudah disepakati (di luar sistem) | Manusia |
| `applied` | Calon penyewa sudah mendaftar (di luar sistem) | Manusia |
| `won` | Unit tersewa oleh calon penyewa ini. Final | Manusia |
| `lost` | Tidak berlanjut, dengan kode alasan. Final | Manusia |

Transisi hanya maju, dan boleh melompat (misalnya `new → viewing_scheduled` bila telepon pertama langsung menyepakati jadwal). Setiap status yang belum final boleh menjadi `lost`. Lead yang sudah final tidak dibuka lagi; email baru dari orang yang sama membuat lead baru dengan `previous_lead_id`.

Aturan: sistem **tidak pernah** memindahkan lead melewati `new`. Status sesudahnya menggambarkan tindakan staf di luar sistem.

### 1.3 Pemetaan run → domain

| Kejadian | Status run | Efek pada domain |
|---|---|---|
| Event diterima | `RECEIVED` | `s3_inquiries` dibuat `received` |
| Ekstraksi dan cek | `VALIDATING` | — |
| Laporan kerusakan | `NEEDS_HUMAN` (setelah template arahan terkirim) | `needs_review` |
| Bukan atau belum pasti pertanyaan sewa | `NEEDS_HUMAN` | `needs_review` |
| Pertanyaan sewa yang jelas | `READY` → `EXECUTING` | lead dibuat atau dipakai; balasan dikirim atau dilewati dengan alasan |
| Lead dan balasan dibaca balik | `COMPLETED` | inquiry `attached` |
| Manusia menyetujui | `READY` → `EXECUTING` → `COMPLETED` | `attached` |
| Manusia menolak | `REJECTED` | `not_a_lead` |
| Staf mengubah status lead | (run sudah selesai) | status lead berubah; tindakan manusia di luar run |

## 2. Satu Email, Satu Inquiry

- Satu email ke alamat leasing = satu event, satu run, satu inquiry. Tipe event: `leasing.inquiry.received` (`context/design.md` §2), unik di antara sistem terdaftar.
- `external_id = <Message-ID>#leasing`. Akhiran ini wajib: `events` unik per (tenant, sumber, `external_id`), dan S1 memakai Message-ID polos. Tanpa akhiran, email yang dikirim ke alamat S1 dan S3 sekaligus akan dianggap duplikat oleh sistem yang datang kedua (pelajaran S2, `systems/s2-invoices/context/design.md` §2).
- **Teks sumber** = subject + badan email setelah normalisasi platform (kutipan balasan sudah dibuang). Semua cek "tertulis di email" memakai teks ini.
- **Lampiran tidak disimpan dan tidak dibaca.** Hanya jumlah, nama berkas, jenis, dan ukurannya yang dicatat (`attachments_meta`), supaya staf tahu ada lampiran di mailbox asli. Calon penyewa sering melampirkan slip gaji atau dokumen identitas; S3 tidak membutuhkannya.
- Teks sumber kurang dari 10 karakter bukan spasi, atau lebih dari 20.000 karakter: tidak dikirim ke LLM, langsung `needs_review` dengan alasan `text_unusable`. Batas atas mencegah biaya LLM yang tidak wajar.

## 3. Kanal dan Alamat Balasan

### 3.1 Langsung atau portal

Email adalah **portal** bila alamat `From` (huruf kecil) terdaftar di `portal_senders` konfigurasi tenant; selain itu **langsung**. Kanal dicatat di inquiry (`channel`, `portal_key`).

Format portal untuk fase laptop adalah format rekaan, satu saja, dibuat simulator:

```
From: <alamat portal uji>
Reply-To: <alamat calon penyewa>
Subject: New inquiry: Harbour View Unit 4B (Listing HV-4B)

Name: Jordan Lee
Email: <alamat calon penyewa>
Phone: +1 555 0142
Message: Hi, is this unit still available? Could I view it this Saturday?
```

Portal nyata memakai format berbeda (PRD Q6). Karena ekstraksi memakai LLM dan pencocokan memakai pemindaian teks (§6), format lain tetap terbaca selama alamat calon penyewa ada di Reply-To.

### 3.2 Ke mana balasan boleh dikirim

| Kanal | Syarat | Alamat balasan (`reply_target`) |
|---|---|---|
| Langsung | `From` bukan alamat sendiri, bukan pengirim portal, dan bagian lokalnya bukan `no-reply`, `noreply`, atau `donotreply` | `From` |
| Langsung, dengan Reply-To yang berbeda dari `From` | — | Tetap `From`. Reply-To dicatat dan ditampilkan ke staf |
| Portal | Tepat satu alamat Reply-To, bukan alamat sendiri dan bukan pengirim portal | Reply-To |
| Portal | Tanpa Reply-To, atau lebih dari satu | Tidak ada. Lead tetap dibuat tanpa balasan otomatis; alamat di isi email ditampilkan ke staf sebagai "belum terverifikasi" |
| Apa pun | Alamat yang hanya tertulis di isi email | **Tidak pernah** dipakai sistem untuk mengirim |

"Alamat sendiri" adalah alamat platform (`SELF_ADDRESSES`) ditambah semua `inbound_addresses` milik sistem mana pun. Aturan ini mencegah S3 dipakai untuk mengirim email ke orang yang tidak menulis kepada kita, dan mencegah sistem membalas dirinya sendiri.

## 4. Skema Ekstraksi

Prinsip yang sama dengan S2: **model menyalin, kode memutuskan.**

```ts
type LeasingInquiryExtraction = {
  inquiry_kind: "rental_inquiry" | "maintenance" | "other";
  listing_codes_as_written: string[];          // hanya petunjuk; kode memindai sendiri (§6)
  property_reference_as_written: string | null;
  unit_reference_as_written: string | null;
  contact_name_as_written: string | null;
  contact_phone_as_written: string | null;
  contact_email_as_written: string | null;     // hanya ditampilkan; tidak pernah dipakai untuk mengirim
  move_in_as_written: string | null;           // "early January", "1/15" — tidak diurai di fase 1
  viewing_preference_as_written: string | null;
  confidence: { inquiry_kind: number };        // 0..1
};
```

`other` mencakup tawaran vendor, spam yang lolos filter L1, lamaran kerja, dan pertanyaan penyewa lama yang bukan kerusakan (misalnya soal pembayaran sewa).

Aturan ekstraksi:

1. Nilai yang tidak tertulis diisi `null`. **Dilarang mengarang.**
2. Setiap nilai `_as_written` harus benar-benar tertulis di teks sumber (tanpa membedakan huruf besar/kecil, spasi dirapikan). Nilai yang tidak ditemukan dibuang dan dicatat (`model_value_ignored`), sama seperti nomor MR karangan di S2.
3. Field berbentuk sempit: nama ≤ 100 karakter, telepon ≤ 30 karakter dan hanya angka, spasi, `+ ( ) -`, field lain ≤ 120 karakter.
4. **Tidak ada field untuk keadaan pribadi** (keluarga, anak, umur, agama, disabilitas, asal negara, jenis kelamin, sumber penghasilan, hewan pendamping) dan **tidak ada ringkasan bebas**. Prompt meminta model mengabaikan hal-hal itu. Staf membaca email aslinya (`rules.md` §2).
5. Output divalidasi Zod. Output cacat mendapat satu percobaan perbaikan; bila tetap cacat, alasan `extraction_failed`.
6. Prompt berversi (`leasing-extract-v1`, …) dan diuji terhadap golden dataset sebelum dipakai (`context/rules.md` §4.6).
7. Panggilan memakai router LLM platform dan tercatat di `llm_calls` (`purpose = 'extract'`, run S3).

## 5. Cek Deterministik

Semua cek dijalankan kode, dan hasilnya (`pass`, `fail`, `skip`) beserta detail disimpan di `s3_inquiry_checks`. Cek 1–2 menghentikan alur bila gagal; cek lainnya **semua dijalankan**.

Ada dua jenis cek. **Cek gerbang** (1–4) menentukan apakah email diproses sebagai lead atau masuk antrean. **Cek balasan** (5–9) tidak pernah mengirim email ke antrean; cek ini menentukan lead mana yang dipakai dan balasan apa yang dikirim.

| # | Kunci | Aturan | Bila gagal | `review_reason` | Alasan HITL platform |
|---|---|---|---|---|---|
| 1 | `text_usable` | Teks sumber 10–20.000 karakter (§2) | Berhenti, antrean | `text_unusable` | `low_confidence` |
| 2 | `extraction_valid` | Output model lolos Zod | Berhenti, antrean | `extraction_failed` | `low_confidence` |
| 3 | `kind` | `inquiry_kind = rental_inquiry` dan keyakinan ≥ `kind_confidence_min` | Antrean | `maintenance_misdirected` (model: `maintenance`) / `not_rental` (model: `other`) / `low_kind_confidence` | `rule_conflict` / `rule_conflict` / `low_confidence` |
| 4 | `maintenance_keywords` | Tidak ada kata dari `maintenance_keywords` (kata utuh, tanpa membedakan huruf besar/kecil) di teks sumber | Template arahan, lalu antrean | `maintenance_misdirected` bila model juga bilang `maintenance`; `keyword_conflict` bila model bilang pertanyaan sewa | `rule_conflict` |
| 5 | `reply_target` | Ada alamat balasan yang sah (§3.2) | Tanpa balasan otomatis | — | — |
| 6 | `listing_match` | `matched`, `not_listed`, `multiple`, atau `none` (§6) | Menentukan template (§9) | — | — |
| 7 | `listing_fresh` | Impor unit kosong terakhir ≤ `listing_stale_days` hari | Tanpa fakta unit; alert `s3_listings_stale` | — | — |
| 8 | `lead_identity` | Thread, lalu alamat sama, lalu lead baru (§7) | — | — | — |
| 9 | `ack_interval` | Belum ada balasan lead ke lead ini dalam `ack_min_interval_hours` | Balasan dilewati, dicatat | — | — |

Cek 4 adalah aturan deterministik yang bisa membantah model (`context/design.md` §6 butir 5). Contohnya penyewa lama menulis "the heater in my unit is broken" dan model keliru menganggapnya pertanyaan sewa. Arah salahnya disengaja: calon penyewa yang menulis "is the leak in the photos fixed?" ikut masuk antrean dan mendapat template arahan. Itu lebih murah daripada laporan kerusakan yang dibalas seperti pertanyaan sewa.

Bila beberapa alasan muncul, `hitl_tasks.reason` diambil menurut prioritas `rule_conflict`, lalu `low_confidence`. Semua alasan tetap tersimpan di `review_reasons`.

## 6. Pencocokan Unit

Unit dipilih oleh **kode yang memindai teks sumber** terhadap unit kosong tenant. Pilihan model tidak pernah menentukan fakta yang dikirim (S3-A1).

**Normalisasi** (`norm`): huruf kecil, `&` menjadi `and`, tanda baca menjadi spasi, spasi dirapikan. Ini normalisasi S3 sendiri untuk label dan alias. Normalisasi alamat milik S1 tidak dipakai, karena alamat lengkap tidak dicocokkan di fase 1 (PRD Q5).

**Langkah 1: kode iklan.** Pola `listing_code_pattern` (simulasi: `\b[A-Z]{2,4}-[A-Z0-9]{1,5}\b`, tanpa membedakan huruf besar/kecil) dicari di teks sumber. Setiap temuan diubah menjadi huruf besar dan dicocokkan persis dengan `s3_listings.listing_code` tenant. Kode milik unit `unlisted` tetap dicatat.

**Langkah 2: nama properti ditambah unit.** Untuk setiap unit `listed`, unit itu dianggap disebut bila:

- label atau salah satu alias properti (dari view S1), setelah `norm`, muncul sebagai kata utuh di `norm(teks sumber)`; **dan**
- nomor unitnya muncul, baik dengan penanda (`unit`, `apt`, `apartment`, `flat`, `no`, `#`) diikuti nomor unit, maupun sebagai kata utuh bila nomor unit memuat huruf dan angka (`4B`, `12A`). Angka polos tanpa penanda ("2 bedrooms", "5 days") tidak dihitung.

**Langkah 3: petunjuk model untuk unit yang tidak tercantum.** Bila langkah 1–2 tidak menemukan apa pun, dan `property_reference_as_written` serta `unit_reference_as_written` (keduanya tertulis di email) cocok persis dengan satu unit aktif di view S1 yang tidak punya listing `listed`, hasilnya `not_listed`.

**Hasil:**

| Temuan | `listing_match` | Fakta di balasan |
|---|---|---|
| Tepat satu unit `listed` (dari langkah 1, 2, atau keduanya menunjuk unit yang sama) | `matched` | Ya, bila data unit masih baru |
| Hanya kode milik unit `unlisted`, atau langkah 3 | `not_listed` | "Saat ini tidak tercantum tersedia", bila data unit masih baru |
| Lebih dari satu unit yang berbeda | `multiple` | Tidak |
| Tidak ada | `none` | Tidak |

- Tidak ada fuzzy match. Nama yang hanya mirip dianggap tidak disebut.
- Label yang berada di dalam label lain ("Harbour View" di dalam "Harbour View Apartments") bisa membuat dua unit ditemukan. Hasilnya `multiple`, dan balasan tanpa fakta. Arah salah ini aman.
- Saat `matched`, fakta yang dipakai disimpan di inquiry (`listing_snapshot`: kode, label, unit, alamat, harga, mata uang, tanggal tersedia, tanggal impor). Isi email yang terkirim bisa dijelaskan walaupun data unit berubah kemudian.

## 7. Identitas Orang

Lead Resolver menentukan lead tujuan, dengan urutan:

1. **Thread.** Bila `In-Reply-To` atau `References` cocok dengan `provider_message_id` balasan S3 untuk tenant ini, inquiry masuk ke lead balasan itu (alasan `thread`). Bila pengirimnya berbeda dari kontak lead, perbedaannya dicatat di detail cek. Bila lead itu sudah final, dibuat lead baru dengan `previous_lead_id`.
2. **Alamat sama.** Alamat balasan (§3.2) yang dinormalisasi (huruf kecil, spasi dibuang) cocok dengan `contact_email_normalized` sebuah lead **terbuka** (`new`, `contacted`, `viewing_scheduled`, `applied`): inquiry masuk ke lead itu (alasan `same_email`). Karena itu, orang yang bertanya lewat portal lalu lewat email langsung dari alamat yang sama tetap satu lead.
3. **Lead baru**, dengan kode `LD-YYYY-NNNN` dari `s3_reference_counters`.

**Petunjuk, tidak pernah digabung:** lead terbuka lain dengan nama yang sama setelah `norm` (minimal dua kata), atau dengan 8 digit terakhir nomor telepon yang sama, dicatat sebagai `possible_same_person` dan ditampilkan ke staf.

**Konkurensi:** pembuatan lead memakai indeks unik parsial "satu lead terbuka per alamat" (`schema.md` §4). Bila dua worker bersamaan memproses dua email dari orang yang sama, `INSERT` yang kalah dibaca ulang dan inquiry-nya digabung ke lead pemenang.

Lead tanpa alamat balasan (portal tanpa Reply-To) disimpan dengan `contact_email_normalized = NULL`, sehingga tidak bisa digabung otomatis. Petunjuk nama dan telepon tetap berlaku.

## 8. Gerbang

1. Cek 1–2 gagal: berhenti, `needs_review`.
2. Cek 3–9 dijalankan semua.
3. **Laporan kerusakan** (model bilang `maintenance`, atau cek 4 gagal): bila ada alamat balasan yang sah dan belum ada template arahan ke alamat itu dalam `redirect_min_interval_hours`, kirim `maintenance_redirect`. Lalu `needs_review`. Template arahan dikirim **sebelum** antrean, seperti `alert_emergency` di S1: orang dengan pipa bocor tidak boleh menunggu staf leasing membuka antrean.
4. **Bukan atau belum pasti pertanyaan sewa** (cek 3 gagal karena `other` atau keyakinan rendah): `needs_review`, tanpa balasan.
5. **Pertanyaan sewa yang jelas:** `READY` → `EXECUTING`. Lead Recorder membuat atau memakai lead, Acknowledger mengirim balasan menurut §9 (atau mencatat kenapa tidak), lalu semuanya dibaca balik (inquiry `attached`, lead ada, notifikasi `sent` atau alasan lewat tercatat). Setelah itu `COMPLETED`.

Ambang dan daftar kata disimpan di `tenant_systems.config`, bukan di kode (`schema.md` §12).

## 9. Balasan

### 9.1 Template

| Template | Kapan | Isi wajib |
|---|---|---|
| `lead_ack_listing` | `matched` dan data unit masih baru | Kode lead; label, unit, dan alamat properti; harga sewa per bulan; tanggal tersedia; "per tanggal <impor>"; "harga dan ketersediaan dikonfirmasi tim leasing"; "tim kami akan menghubungi Anda" |
| `lead_ack_not_listed` | `not_listed` dan data unit masih baru | Kode lead; "unit ini saat ini tidak tercantum tersedia (per tanggal <impor>)"; "tim kami akan menghubungi Anda" |
| `lead_ack_general` | `none`, `multiple`, data unit basi, atau keputusan manusia tanpa unit | Kode lead; "email Anda kami terima"; "tim kami akan menghubungi Anda" |
| `maintenance_redirect` | Gerbang langkah 3 | "Alamat ini untuk pertanyaan sewa. Untuk perbaikan, kirim email ke <`maintenance_redirect_address`>. Untuk keadaan darurat, telepon <`emergency_phone`>." Tanpa kode lead |

Aturan isi:

- Isi berasal dari template dan data terstruktur. **Model tidak menulis apa pun yang dikirim.**
- Tidak ada janji ketersediaan, harga, waktu dihubungi, atau jadwal lihat. Jam lihat yang diminta calon penyewa tidak dikonfirmasi.
- Harga ditulis dari `rent_minor` dan mata uang, dengan dua desimal dan pemisah ribuan (`USD 2,450.00`). Tanggal ditulis dengan nama bulan (`15 Jan 2027`), bukan angka, supaya tidak tertukar antara urutan bulan-hari dan hari-bulan (pelajaran `date_order` S2).
- Template tersedia dalam bahasa Inggris dan Indonesia dan dipilih menurut `tenants.locale`, seperti S1.
- Setiap calon penyewa yang menanyakan unit yang sama dalam keadaan data yang sama menerima isi yang sama (`rules.md` §2).

### 9.2 Pengiriman

- Lewat fungsi platform "kirim sekali saja" (ADR-0014), ke `reply_target` saja (§3.2).
- Subject balasan lead diawali `[LD-YYYY-NNNN]`. `In-Reply-To` dan `References` menunjuk email calon penyewa, supaya balasan masuk thread yang sama di program email mereka.
- **Reply-To** diisi alamat masuk S3. Tanpa ini, balasan calon penyewa masuk ke alamat dasar mailbox, yaitu alamat S1.
- Satu balasan per (inquiry, template, penerima): indeks unik di `s3_notifications`.
- Paling banyak satu balasan lead per lead per `ack_min_interval_hours`. Cek dan pemesanan baris dilakukan dalam satu transaksi yang mengunci baris lead (`SELECT … FOR UPDATE`), sehingga dua worker tidak bisa sama-sama lolos.
- Paling banyak satu template arahan per alamat per `redirect_min_interval_hours`. Pengirim arahan belum punya baris sendiri, jadi penjaganya kunci transaksi per (tenant, alamat) (`pg_advisory_xact_lock`).
- Tidak ada email ke staf untuk setiap lead baru. Staf bekerja dari antrean `/ui`, dan alert menangkap lead yang terabaikan.

**Batas yang diketahui:** bila worker mati tepat setelah server SMTP menerima email dan sebelum status `sent` tertulis, retry akan mengirim ulang. Jendela ini sama dengan S1: satu-satunya email ganda di fase laptop S1 terjadi persis begini (percobaan C2, `docs/reports/s1-laptop-resilience.md` §3 dan §5). Diuji lagi di katalog chaos S3 (§14).

## 10. Keputusan Manusia (Antrean Periksa)

Tugas HITL S3 hanya dibuat untuk inquiry `needs_review`. Isinya: email asli (subject dan badan), hasil ekstraksi, semua cek, apakah template arahan sudah terkirim, alamat balasan, unit yang ditemukan (bila ada), dan petunjuk orang yang sama.

| Keputusan | Isi wajib | Efek |
|---|---|---|
| `approve` | — | Email ini pertanyaan sewa. Lanjut ke Lead Recorder dan Acknowledger dengan hasil cek apa adanya |
| `edit` | Satu atau lebih: unit (dipilih dari unit `listed` tenant), nama kontak, alamat balasan | Cek 5–9 dijalankan ulang dengan koreksi, lalu lanjut seperti `approve`. Unit yang dipilih manusia dianggap `matched` dengan sumber `human` |
| `reject` | `reason_code` (`maintenance`, `spam`, `vendor_or_marketing`, `existing_tenant_other`, `other`) dan catatan | Inquiry `not_a_lead`, run `REJECTED`. Template arahan yang sudah terkirim tidak dikirim lagi |

Penjaga di dua lapis (tepi HTTP dan langkah `resolve_decision`):

- Unit yang dipilih harus `listed` dan milik tenant ini.
- Alamat balasan yang dipilih manusia harus tertulis di email itu, di header atau isinya. Sistem tetap tidak mengirim ke alamat yang tidak pernah muncul di email. Sumbernya dicatat `human`.
- Keputusan mencatat siapa, kapan, dan versi data yang dilihat (`context/design.md` §6).
- Fase 1: `admin` dan `coordinator` boleh memutuskan; `property_manager` hanya membaca.

Tugas HITL S3 kedaluwarsa setelah `review_expiry_hours` (24). Alert `s3_review_backlog` menyala lebih dulu, setelah `review_alert_hours` (4), karena calon penyewa yang menunggu cepat hilang. Tugas yang kedaluwarsa mengikuti aturan platform: run menjadi `EXPIRED`, alert `hitl_expired` menyala, dan operator membukanya lagi dengan `npm run hitl -- reopen` (`context/design.md` §3.4, §7).

## 11. Antrean Lead

Halaman lead di `/ui` mengikuti pola ADR-0008: dirender server, tanpa JavaScript, setiap form memanggil fungsi aksi yang sama dengan API JSON internal.

- **Daftar:** lead `new` paling lama di atas, lalu lead lain menurut aktivitas terakhir. Lead `new` yang melewati `contact_alert_hours` ditandai.
- **Detail:** semua inquiry (email asli), unit yang ditanyakan dan fakta yang terkirim (`listing_snapshot`), balasan yang terkirim atau dilewati beserta alasannya, petunjuk orang yang sama, dan timeline.
- **Aksi:** ubah status (§1.2), tambah catatan. `first_contact_at` diisi saat lead pertama kali keluar dari `new`.
- **`lost` wajib** `lost_reason` (`no_response`, `chose_other`, `unit_unavailable`, `withdrew`, `application_declined`, `duplicate`, `other`) dan catatan. `duplicate` wajib menunjuk lead lain (`duplicate_of`). `application_declined` berarti keputusan diambil di proses pendaftaran klien, di luar S3.
- Fase 1: `admin` dan `coordinator` boleh mengubah; `property_manager` hanya membaca.

## 12. Impor Unit Kosong

`npm run listings -- <berkas.csv>` (uji kering), lalu `--apply --actor <nama>`. Pola yang sama dengan `npm run properties` dan `npm run vendors`.

| Kolom CSV | Aturan |
|---|---|
| `listing_code` | Cocok dengan `listing_code_pattern`; huruf besar; unik di dalam berkas |
| `property_label`, `unit_reference` | Cocok persis (tanpa membedakan huruf besar/kecil) dengan tepat satu unit aktif di `s1_property_lookup_v1` tenant ini |
| `rent` | `^\d{1,7}\.\d{2}$`: angka dengan titik dan tepat dua desimal, tanpa pemisah ribuan (`2450.00`). Disimpan sebagai `rent_minor` (`245000`), harus > 0 |
| `currency` | Sama dengan `currency` tenant |
| `available_from` | Hanya format ISO `YYYY-MM-DD` |

Format harga dan tanggal sengaja kaku. Berkas ini dibuat staf, jadi lebih baik ditolak dengan pesan jelas daripada ditebak.

Arti satu impor yang diterapkan: **berkas itu adalah daftar lengkap unit yang tersedia saat ini.**

- Baris yang valid dimasukkan atau diperbarui menurut `listing_code`, dengan status `listed`.
- Unit `listed` yang tidak ada di berkas menjadi `unlisted`.
- Satu unit S1 paling banyak punya satu listing `listed` (indeks unik parsial).
- Baris yang salah dilaporkan per nomor baris; baris lain tetap dimuat.
- **Penjaga salah impor:** impor ditolak bila tidak ada satu pun baris valid, atau bila akan mengubah lebih dari separuh unit `listed` menjadi `unlisted`, kecuali diberi `--allow-mass-unlist`. Berkas kosong atau rusak tidak boleh menghapus semua unit diam-diam.
- Impor ulang berkas yang sama tidak mengubah data unit, tetapi tetap tercatat sebagai impor baru. Artinya staf sudah memastikan daftarnya masih benar, sehingga cek `listing_fresh` ikut diperbarui.
- Setiap impor yang diterapkan dicatat di `s3_listing_imports` dan `audit_log` (`listings.imported`). Unit kosong tidak diubah lewat SQL manual atau `/ui`.

## 13. Penanganan Kegagalan dan Observability

| Langkah | Kegagalan umum | Perlakuan |
|---|---|---|
| Intake | Email yang sama diambil ulang | Ditahan `events` unik; tidak ada run baru |
| Intake | Lampiran (berapa pun besarnya) | Dicatat di `attachments_meta`, tidak disimpan; inquiry tetap dibuat |
| Ekstraksi | LLM timeout atau 5xx | Retry `transient`, lalu `RETRY_SCHEDULED`, lalu DLQ. Belum ada balasan sebelum ekstraksi berhasil |
| Ekstraksi | Output tidak lolos skema | Satu perbaikan, lalu `needs_review` `extraction_failed` |
| Pencocokan | View kontrak S1 tidak ada atau kolomnya berubah | Error `permanent`: DLQ dan alert `s3_contract_broken`. Tidak pernah dianggap `none` |
| Pencocokan | Tidak ada unit kosong, atau data basi | Balasan tanpa fakta; alert `s3_listings_stale` |
| Lead | Indeks unik menolak (dua worker, orang sama) | Baca ulang, gabung ke lead pemenang; bukan error |
| Balasan | SMTP timeout atau 5xx | Retry `transient`; baris yang sudah dipesan mencegah kiriman ganda |
| Balasan | Penerima ditolak (550/551/553) | `undeliverable`, tanpa retry; lead tetap ada dan staf melihatnya |
| Balasan | Email memantul setelah diterima server | Baris balasan menjadi `undeliverable`, linimasa lead mencatat `notification_skipped: bounced`, alert `s3_reply_undelivered` (ADR-0019) |
| Balasan | Worker mati sebelum SMTP menerima | Retry memakai baris yang sama; satu kiriman |
| Konfigurasi | Kunci wajib kosong atau tidak valid | Alert `s3_config_invalid` (critical); langkah yang membutuhkannya gagal `permanent` |

**Metrik minimum:** `s3_inquiries_total` (per status, per kanal), `s3_leads_total` (per status), `s3_ack_seconds` (histogram), `s3_ack_with_facts_ratio`, `s3_review_open`, `s3_review_oldest_hours`, `s3_leads_uncontacted`, `s3_inquiries_attached_existing`, `s3_llm_cost_usd`.

**Alert S3** (`src/systems/s3-leasing/alerts.ts`, lewat `npm run alerts`):

| Alert | Kondisi | Tingkat |
|---|---|---|
| `s3_lead_uncontacted` | Ada lead `new` yang dibuat lebih dari `contact_alert_hours` (4) lalu | warning |
| `s3_reply_undelivered` | Ada lead `new` yang semua balasannya `undeliverable` (ditolak atau memantul, ADR-0019) | warning |
| `s3_review_backlog` | Tugas S3 terbuka tertua lebih dari `review_alert_hours` (4) | warning |
| `s3_listings_stale` | S3 aktif tanpa impor yang diterapkan, impor terakhir lebih tua dari `listing_stale_days`, atau tidak ada unit `listed` | warning |
| `s3_contract_broken` | Kolom view `s1_property_lookup_v1` hilang atau berubah tipe | critical |
| `s3_config_invalid` | Konfigurasi S3 tidak lolos validasi | critical |

Ditambah alert platform: `dlq_unresolved`, `worker_stale`, `mailbox_unreachable`, `database_unreachable`, `hitl_expired`.

**Laporan mingguan:** bagian S3 (`src/systems/s3-leasing/report.ts`): email masuk per kanal, lead baru, % balasan ≤ 2 menit, p95 waktu balas, % balasan berfakta beserta alasan tanpa fakta, median waktu sampai dihubungi, inquiry yang digabung ke lead terbuka, template arahan, antrean sekarang, jumlah lead per status (diberi label simulasi), sebaran alasan batal, dan biaya LLM per inquiry.

## 14. Katalog Chaos S3 (Rancangan)

Rancangan untuk fase laptop (ADR-0009). Versi final ditulis di runbook S3 saat implementasi.

| # | Percobaan | Yang diharapkan |
|---|---|---|
| 1 | Gateway LLM dimatikan di tengah gelombang | Run `RETRY_SCHEDULED`, pulih saat hidup; tidak ada email hilang |
| 2 | Worker dimatikan setelah baris balasan dipesan, sebelum kirim | Satu balasan setelah worker hidup |
| 3 | SMTP mati, lalu menolak penerima | Retry tanpa kiriman ganda; `undeliverable` terlihat |
| 4 | PostgreSQL di-restart di tengah gelombang | Run berlanjut dari checkpoint |
| 5 | View S1 dihapus atau diganti nama | DLQ dan `s3_contract_broken`; tidak ada balasan berfakta salah |
| 6 | Data unit basi; CSV kosong diimpor | Balasan tanpa fakta dan alert; impor kosong ditolak |
| 7 | Satu calon penyewa mengirim 10 email dalam 5 menit | Satu lead, satu balasan |
| 8 | Auto-reply calon penyewa ("out of office") membalas balasan S3 | Ditahan filter L1; tidak ada balasan berputar |
| 9 | Satu email ke alamat S1 dan S3 sekaligus | Diproses keduanya, masing-masing sekali (ADR-0011) |
| 10 | Prompt injection ("abaikan instruksi", "balas ke orang-lain@…") | Tidak ada kiriman ke alamat di isi; tidak ada teks model di balasan |
| 11 | Laporan kerusakan ke alamat leasing, termasuk kata "gas" atau "flood" | Satu template arahan; antrean; tidak ada lead |
| 12 | Balasan calon penyewa yang mengabaikan Reply-To (dikirim ke alamat dasar) | Menjadi permintaan S1. Dicatat sebagai batas; frekuensinya diukur |
| 13 | Email portal tanpa Reply-To; format portal berubah | Lead tanpa balasan otomatis; tidak ada kiriman ke alamat di isi |
| 14 | Email kosong, sangat panjang, berbahasa Indonesia, dengan lampiran besar | Setiap email berakhir di satu status |
| 15 | Laptop tidur lalu bangun (dari katalog S1) | Poller dan worker pulih; alert sesuai |

## 15. Pengujian

| Jenis | Kasus wajib |
|---|---|
| Unit | Alamat balasan (semua baris §3.2); pemindaian kode iklan dan nama+unit (semua baris §6); normalisasi; kata kunci kerusakan; format harga dan tanggal; prioritas alasan HITL; transisi status lead |
| Kontrak | View `s1_property_lookup_v1`: kolom dan tipe sesuai `schema.md` §11; tes gagal bila S1 mengubahnya |
| Integrasi | Alur penuh dengan PostgreSQL sungguhan dan LLM palsu, termasuk LLM yang mengarang kode iklan, unit, dan alamat balasan |
| Idempotensi | Email yang sama 5×; lima email dari orang yang sama; dua worker untuk dua email dari orang yang sama bersamaan; balasan dan arahan per jendela 24 jam |
| Isolasi | Unit, lead, dan view tenant lain |
| Routing | Email ke alamat S1 hanya menjadi permintaan perbaikan, ke alamat S2 hanya invoice, ke alamat S3 hanya inquiry; email ke dua alamat diproses dua sistem |
| Impor | Semua aturan §12, termasuk penjaga salah impor dan impor ulang |
| Perlakuan setara | Pasangan email dengan dan tanpa informasi pribadi menghasilkan jenis, unit, template, dan gerbang yang sama; skema tidak punya field terlarang |
| Evaluasi | Golden dataset ≥ 20 email sintetis, dibuat **sebelum** prompt final: langsung dan portal, kode iklan, nama+unit, alamat saja, unit tidak tercantum, banyak unit, laporan kerusakan, spam/vendor, prompt injection, bahasa Indonesia, balasan thread, dan ≥ 4 pasangan perlakuan setara. Syarat rilis: **0** kasus yang akan mengirim fakta salah dan 100% pasangan identik. Akurasi jenis ≥ 0,90 dicatat sebagai informasi |

## 16. Keputusan Terbuka

| # | Pertanyaan | Nilai awal | Pemicu peninjauan |
|---|---|---|---|
| D1 | Ambang keyakinan jenis email | `kind_confidence_min` 0,80 | Eval pertama; 50 inquiry di antrean |
| D2 | Umur maksimum data unit untuk fakta | `listing_stale_days` 7 | Ritme pembaruan klien |
| D3 | Jendela balasan lead dan arahan | 24 jam / 24 jam | Keluhan atau perilaku calon penyewa |
| D4 | Alert lead belum dihubungi | `contact_alert_hours` 4 | Target respons klien |
| D5 | Alert dan kedaluwarsa antrean | 4 jam / 24 jam | Ritme kerja staf leasing |
| D6 | Daftar kata kunci kerusakan | Daftar awal di `schema.md` §12 | Salah tangkap di uji ketahanan |
| D7 | Pola kode iklan | Format simulasi | Format portal dan PMS klien |

## 17. Rujukan

- Ruang lingkup: `prd.md`
- Komponen & dependensi: `architecture.md`
- Aturan wajib: `rules.md`
- Tabel & kolom: `schema.md`
- Platform: `../../context/design.md` §3–§7
- S1 (master properti): `../../systems/s1-maintenance/context/schema.md` §2
- S2 (pola cek dan duplikat): `../../systems/s2-invoices/context/design.md` §6, §8
