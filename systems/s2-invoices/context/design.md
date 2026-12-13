# Design Sistem S2 — Invoice Capture & Work-Order Matching

> **Status:** Disetujui (18 November 2026). Dibangun dan diuji 19 November 2026; fase laptop **lulus dengan catatan**, disetujui pemilik 20 November 2026 (`docs/reports/s2-laptop-resilience.md` §10).
> **Tanggal:** 18 November 2026
> **Context induk:** `context/design.md` (event envelope, state machine platform, taksonomi error, HITL)

---

## 1. Dua Jenis Status

Sama seperti S1 (`systems/s1-maintenance/context/design.md` §1): **status run** (`workflow_runs.status`, platform) menjawab "apakah pemrosesan otomatis berjalan, menunggu, atau gagal?"; **status domain** (`s2_invoices.status`, milik S2) menjawab "sudah sampai mana invoice ini secara bisnis?". Keduanya tidak boleh disatukan.

### 1.1 Status domain `s2_invoices`

| Status | Arti | Pemilik transisi |
|---|---|---|
| `received` | Tercatat, belum diproses | Sistem |
| `needs_review` | Menunggu manusia; semua alasan ada di `review_reasons` | Sistem |
| `matched` | Cocok dengan tepat satu work order; siap dibayar | Sistem (semua cek lolos) atau manusia (setujui) |
| `exported` | Masuk satu batch ekspor CSV. Final | Manusia (memicu ekspor) |
| `duplicate` | Invoice yang sama sudah ada di sistem. Final | Sistem (duplikat persis) atau manusia |
| `rejected` | Ditolak manusia dengan kode alasan. Final | Manusia |

Transisi yang sah:

```
received ──► matched | needs_review | duplicate
needs_review ──► matched | duplicate | rejected | needs_review (koreksi, lalu cek ulang gagal lagi)
matched ──► exported | rejected (oleh manusia, sebelum ekspor; pasangan work order dilepas)
exported, duplicate, rejected ──► (final)
```

Aturan: sistem tidak pernah memindahkan invoice ke `exported` atau `rejected` sendiri. Ekspor dan penolakan selalu tindakan manusia.

### 1.2 Pemetaan run → domain

| Kejadian | Status run | Efek pada domain |
|---|---|---|
| Event diterima | `RECEIVED` | `s2_invoices` dibuat `received` |
| Baca teks, ekstraksi, cek | `VALIDATING` | — |
| Duplikat persis | `COMPLETED` | `duplicate`, tanpa tugas manusia |
| Ada cek gagal, atau teks tidak terbaca | `NEEDS_HUMAN` | `needs_review` |
| Semua cek lolos | `READY` → `EXECUTING` | pasangan dicatat di `s2_invoice_matches` |
| Pasangan tercatat dan dibaca balik | `COMPLETED` | `matched` |
| Manusia menolak | `REJECTED` | `rejected` atau `duplicate` |
| Ekspor | (run sudah `COMPLETED`) | `exported`; tindakan manusia di luar run |

## 2. Satu Dokumen, Satu Invoice

| Isi email | Yang dibuat |
|---|---|
| Satu atau lebih lampiran PDF | Satu event, satu run, dan satu invoice **per PDF**. `external_id = <Message-ID>#<sha256 PDF>` |
| Tidak ada PDF | Satu invoice dari badan email (setelah kutipan balasan dibuang oleh normalisasi platform). `external_id = <Message-ID>#body` |
| Lampiran selain PDF (gambar, Word, Excel) | Tidak dibaca. Dicatat di invoice sebagai lampiran yang tidak dibaca, supaya manusia tahu ada |

Akibat aturan ini:

- `external_id` S2 selalu berakhiran `#…`. S1 memakai Message-ID polos untuk event-nya, dan `events` unik per (tenant, sumber, `external_id`). Tanpa akhiran, email yang dikirim ke alamat S1 dan S2 sekaligus akan dianggap duplikat oleh sistem yang datang kedua (ditemukan saat Task 1, 19 November 2026).
- Badan email yang menyertai PDF dianggap surat pengantar: tidak diekstrak, tetapi disimpan dan ditampilkan ke manusia. Satu-satunya pemakaiannya adalah pencarian nomor MR (§9.1).
- PDF yang bukan invoice (syarat dan ketentuan, foto pekerjaan dalam PDF) tetap menjadi kandidat, lalu berakhir di antrean sebagai `not_an_invoice`. Lebih baik satu dokumen salah masuk antrean daripada satu invoice hilang.
- Email ke alamat invoice yang ternyata tidak berisi invoice sama sekali tetap menjadi satu invoice `needs_review`. Tidak ada email yang dibuang diam-diam.

## 3. Membaca Teks

Teks diambil dari PDF oleh pustaka lokal berbasis pdf.js (dipilih di Task 3 rencana). Tidak ada data yang dikirim ke layanan luar untuk langkah ini.

| `text_status` | Arti | Hasil |
|---|---|---|
| `ok` | Teks terbaca | Lanjut ke ekstraksi |
| `no_text` | Kurang dari 50 karakter bukan spasi untuk seluruh dokumen: hampir pasti scan atau foto | `needs_review`, alasan `unreadable` |
| `encrypted` | PDF dikunci sandi | `needs_review`, alasan `unreadable` |
| `corrupt` | PDF tidak bisa dibuka | `needs_review`, alasan `unreadable` |
| `too_large` | Lampiran melewati `MAX_ATTACHMENT_BYTES` platform, tidak disimpan | `needs_review`, alasan `unreadable`; manusia harus membuka email aslinya di mailbox |
| `too_long` | Lebih dari 20 halaman, atau teks lebih dari 20.000 karakter | `needs_review`, alasan `unreadable`. Mencegah biaya LLM yang tidak wajar |

Teks yang terbaca disimpan (`s2_invoice_documents.extracted_text`), karena cek "angka benar-benar tertulis" (§6) dan tampilan untuk manusia membutuhkannya.

## 4. Skema Ekstraksi

Prinsip: **model menyalin, kode menafsirkan.** Model mengembalikan angka dan tanggal persis seperti tertulis; kode yang mengubahnya menjadi sen dan tanggal.

```ts
type InvoiceExtraction = {
  document_type: "invoice" | "credit_note" | "quote" | "statement" | "receipt" | "other";
  vendor_name: string | null;          // seperti tertulis di kop invoice
  invoice_number: string | null;       // seperti tertulis
  invoice_date_as_written: string | null;
  due_date_as_written: string | null;
  currency_as_written: string | null;  // "USD", "US$", "$", ...
  amounts_as_written: {
    subtotal: string | null;           // persis seperti tertulis, mis. "1,250.00"
    tax: string | null;
    total: string | null;
  };
  lines: {
    description: string;
    quantity: string | null;
    unit_price: string | null;
    amount: string | null;
  }[];
  work_order_references: string[];     // hanya petunjuk; kode mencari sendiri (§9)
  property_reference: string | null;
  confidence: Record<string, number>;  // 0..1 per field penting
};
```

Aturan ekstraksi:

1. Nilai yang tidak tertulis diisi `null`. **Dilarang mengarang**, termasuk menghitung total sendiri bila total tidak tertulis.
2. Output divalidasi Zod. Output cacat mendapat satu percobaan perbaikan; bila tetap cacat, invoice masuk antrean dengan alasan `extraction_failed`.
3. Prompt berversi (`invoice-extract-v1`, …) dan setiap perubahan diuji terhadap golden dataset sebelum dipakai (`context/rules.md` §4.6).
4. Panggilan memakai router LLM platform dan tercatat di `llm_calls` (`purpose = 'extract'`, run S2).

## 5. Uang dan Tanggal

**Uang.** Setiap nominal disimpan sebagai `BIGINT` dalam satuan terkecil mata uang (sen untuk USD) ditambah kode mata uang (`context/schema.md` §1.5).

- Pengurai angka memakai format angka tenant (`number_format`, simulasi: titik sebagai desimal, koma sebagai pemisah ribuan). `"1,250.00"` menjadi `125000`.
- Jumlah digit desimal mengikuti eksponen ISO 4217 mata uang tenant. Desimal berlebih, dua tanda desimal, atau huruf di dalam angka: tidak terbaca, bukan dibulatkan.
- Tanda minus atau angka dalam kurung: dokumen dianggap bukan invoice biasa (`not_an_invoice`).

**Mata uang.** `currency_as_written` dipetakan oleh kode: kode ISO apa adanya; simbol `$` atau `US$` dianggap mata uang tenant hanya bila mata uang tenant memakai simbol itu. Tanpa keterangan mata uang sama sekali: mata uang tenant, dan detail cek mencatat bahwa itu asumsi.

**Tanggal.** Pengurai menerima ISO (`2026-11-18`), nama bulan Inggris (`18 Nov 2026`, `Nov 18, 2026`, `November 18, 2026`), dan tanggal angka menurut urutan tanggal tenant (`date_order`, simulasi: `MDY`). Tanggal yang tidak bisa diurai dianggap tidak ada.

## 6. Cek Deterministik

Semua cek dijalankan kode. Setiap cek menyimpan hasilnya (`pass`, `fail`, atau `skip` bila datanya tidak ada) beserta detail di `s2_invoice_checks`. Cek 1–2 menghentikan alur bila gagal; cek lainnya **semua dijalankan**, supaya manusia melihat semua masalah sekaligus.

| # | Kunci | Aturan | Bila gagal: `review_reason` | Alasan HITL platform |
|---|---|---|---|---|
| 1 | `text_readable` | `text_status = ok`, atau badan email berisi teks | `unreadable` | `low_confidence` |
| 2 | `extraction_valid` | Output model lolos Zod | `extraction_failed` | `low_confidence` |
| 3 | `is_invoice` | `document_type = invoice`, tidak ada nominal negatif | `not_an_invoice` | `rule_conflict` |
| 4 | `required_fields` | Ada nama vendor, nomor invoice, tanggal invoice terurai, total terurai | `missing_fields` | `low_confidence` |
| 5 | `amounts_in_text` | Setiap angka yang dipakai (total, subtotal, pajak) tertulis persis di teks sumber sebagai angka utuh, bukan bagian dari angka yang lebih panjang (lihat di bawah tabel) | `amount_not_in_text` | `rule_conflict` |
| 6 | `arithmetic` | §6.1 | `arithmetic_mismatch` | `rule_conflict` |
| 7 | `currency` | Mata uang = mata uang tenant | `currency_mismatch` | `rule_conflict` |
| 8 | `dates` | Tanggal invoice ≤ hari ini + 1 (zona tenant), dan tidak lebih awal dari tanggal permintaan S1 dibuka | `date_conflict` | `rule_conflict` |
| 9 | `vendor_known` | §7 | `unknown_vendor` / `vendor_conflict` | `master_data_change` / `rule_conflict` |
| 10 | `not_duplicate` | §8 | `possible_duplicate` | `possible_duplicate` |
| 11 | `mr_reference` | Tepat satu nomor MR (§9.1) | `no_reference` / `multiple_references` | `rule_conflict` |
| 12 | `work_order_exists` | Nomor MR ada di view kontrak untuk tenant ini, dengan work order | `reference_not_found` | `rule_conflict` |
| 13 | `work_order_completed` | `work_order_status = completed` | `work_not_completed` | `rule_conflict` |
| 14 | `work_order_vendor` | `assignee_type = vendor` dan `assignee_ref` ternormalisasi sama dengan nama atau alias vendor invoice | `vendor_mismatch` | `rule_conflict` |
| 15 | `work_order_free` | Belum ada invoice aktif untuk work order ini | `already_invoiced` | `possible_duplicate` |
| 16 | `threshold` | Total ≤ `auto_match_limit_minor` tenant | `threshold_exceeded` | `threshold_exceeded` |

Bila beberapa cek gagal, `hitl_tasks.reason` diambil menurut prioritas: `possible_duplicate`, `master_data_change`, `rule_conflict`, `threshold_exceeded`, `low_confidence`. Semua alasan tetap tersimpan di `review_reasons` dan tampil di `/ui`.

**Cek 5: angka utuh.** Angka yang ditulis model dicari di teks sumber (spasi diringkas). Satu kemunculan utuh sudah cukup. Kemunculan dianggap utuh bila, menurut `number_format` tenant:

- sebelumnya tidak ada digit, dan tidak ada pemisah (desimal atau ribuan) yang didahului digit;
- sesudahnya tidak ada digit, dan, selama angkanya belum punya bagian desimal, tidak ada pemisah yang diikuti digit.

Jadi `50.00` tidak dihitung tertulis di `Total: 450.00`, `1,250.00` tidak di `21,250.00`, dan `1,250` tidak di `1,250.75`. Simbol atau kode mata uang yang menempel (`$450.00`, `USD450.00`) dan titik akhir kalimat (`450.00.`) tidak mengganggu. Aturan ini penting karena, bila invoice hanya mencetak total, cek 6 tidak punya pembanding: sebelum aturan ini, invoice `1,450.00` yang terbaca `450.00` lolos semua cek, jatuh di bawah ambang, dan cocok otomatis (dicoba 13 Desember 2026). Batasannya:

- Untuk tenant yang memakai spasi sebagai pemisah ribuan, `3 450,00` dibaca sebagai satu angka, sehingga `450,00` di situ tidak dihitung. Kesalahannya selalu ke arah antrean manusia, tidak pernah ke cocok otomatis.
- Cek ini membuktikan angkanya tertulis utuh di dokumen, bukan bahwa angka itu memang total. Angka yang juga tercetak di tempat lain (misalnya satu baris pekerjaan) tetap lolos cek 5; yang menjaganya adalah cek 6.

### 6.1 Hitungan

- Subtotal dan pajak ada: `subtotal + pajak = total`, persis dalam sen.
- Hanya subtotal tanpa pajak: `subtotal = total`.
- Semua baris punya `amount`: jumlah baris = subtotal (atau total bila subtotal tidak ada), persis.
- Baris yang punya `quantity`, `unit_price`, dan `amount`: `quantity × unit_price` boleh berbeda paling banyak 1 sen dari `amount` (pembulatan).
- Baris tanpa `amount`: cek jumlah baris dilewati (`skip`, dicatat), bukan gagal.
- Total harus lebih dari 0.

Tarif pajak **tidak** diperiksa. Cek ini hanya memastikan angka di dokumen saling cocok.

## 7. Identifikasi Vendor

Dua sinyal, keduanya cocok persis setelah normalisasi. **Tidak ada fuzzy match**: nama yang hanya mirip dianggap tidak dikenal, dan manusia menambah alias lewat CSV.

1. **Email pengirim** cocok dengan tepat satu vendor di `s2_vendor_emails`.
2. **Nama vendor** di invoice cocok dengan nama atau alias vendor.

Normalisasi nama: huruf kecil, `&` menjadi `and`, tanda baca dibuang, spasi dirapikan, akhiran badan usaha dibuang (`inc`, `llc`, `ltd`, `pty`, `co`, `corp`, `company`, `pt`, `cv`, `tbk`). Normalisasi yang sama dipakai untuk `assignee_ref` work order S1 di cek 14.

| Email pengirim | Nama | Hasil |
|---|---|---|
| Vendor A | Vendor A | Dikenal |
| Vendor A | tidak cocok siapa pun | Dikenal lewat email; perbedaan nama dicatat di detail |
| tidak dikenal | Vendor B | Dikenal lewat nama (sinyal lebih lemah; dicatat) |
| Vendor A | Vendor B | `vendor_conflict` |
| tidak dikenal | tidak cocok siapa pun | `unknown_vendor` |

Catatan simulasi: semua vendor simulasi mengirim dari satu akun Gmail uji, jadi alamat itu **tidak** didaftarkan ke vendor mana pun, dan vendor dikenali lewat nama. Ini sengaja menguji jalur yang lebih lemah.

## 8. Duplikat

| Kasus | Perlakuan |
|---|---|
| Email yang sama diambil ulang (Message-ID dan PDF sama) | Ditahan di tingkat event (`events` unik); tidak ada run baru |
| PDF dengan checksum sama dengan invoice yang sudah ada, lewat email lain | `duplicate` otomatis, menunjuk invoice asli |
| Vendor sama + nomor invoice ternormalisasi sama + total sama + mata uang sama | `duplicate` otomatis, menunjuk invoice asli |
| Vendor sama + nomor sama, total **berbeda** (mungkin invoice koreksi) | `needs_review`, alasan `possible_duplicate` |
| Vendor sama + total sama + nomor berbeda + tanggal invoice berselisih ≤ 30 hari | `needs_review`, alasan `possible_duplicate`, **kecuali** invoice ini menyebut tepat satu MR untuk work order selesai milik vendor itu yang belum punya invoice (diputuskan pemilik 19 November 2026, lihat catatan di bawah) |

Catatan aturan total sama (19 November 2026): gelombang uji pertama menahan invoice sah dari vendor bertarif tetap (dua invoice USD 302,50 untuk dua work order berbeda yang sama-sama valid). Bila MR invoice menunjuk work order selesai milik vendor yang belum punya invoice, tagihan kedua untuk work order yang sama sudah ditolak oleh penjaga "satu work order, satu invoice", sehingga total yang sama pada work order lain bukan tanda duplikat. Aturan total sama tetap berlaku bila MR tidak ada, tidak ditemukan, belum selesai, milik vendor lain, atau sudah punya invoice. Detail cek mencatat invoice bertotal sama yang diabaikan.

Pembanding: semua invoice tenant yang tidak `rejected` dan tidak `duplicate`. Dua salinan yang sama-sama menunggu di antrean juga saling menemukan. Invoice yang sudah ditandai duplikat tidak pernah menjadi "asli": sebelum 19 November 2026 itu membuat invoice asli yang dicek ulang ikut ditandai duplikat dari salinannya sendiri (ditemukan di gelombang uji pertama).

Nomor invoice dinormalisasi dengan huruf besar dan membuang semua karakter selain huruf dan angka (`INV-001`, `inv 001`, dan `INV001` dianggap sama).

Duplikat persis boleh otomatis, berbeda dengan S1 yang tidak pernah menggabungkan permintaan otomatis. Alasannya, arah salahnya berbeda: duplikat persis yang salah menahan satu pembayaran (vendor akan bertanya, kesalahan terlihat), sedangkan duplikat yang lolos berarti membayar dua kali (kesalahan tidak terlihat sampai tutup buku). Yang hanya mirip tetap diputuskan manusia.

Penjaga terakhir ada di database: tidak boleh ada dua invoice `matched`/`exported` dengan vendor dan nomor ternormalisasi yang sama (`schema.md` §4).

## 9. Pencocokan Work Order

### 9.1 Nomor MR

- Dicari oleh **kode** dengan pola `MR[-\s]?(\d{4})[-\s]?(\d{4,})` (tanpa membedakan huruf besar/kecil), lalu diseragamkan menjadi `MR-YYYY-NNNN`, format yang dibuat S1 (`src/systems/s1-maintenance/domain/status.ts`).
- Urutan sumber: teks PDF. Bila teks PDF tidak berisi nomor MR **dan** email hanya punya satu PDF (atau tidak punya PDF), subject dan badan email ikut dicari.
- Nomor yang hanya disebut model (`work_order_references`) tetapi tidak ditemukan pola diabaikan dan dicatat (`model_reference_ignored`). Model tidak bisa membuat invoice cocok dengan nomor karangannya.
- Lebih dari satu nomor MR yang berbeda: `multiple_references`. Satu invoice untuk beberapa work order di luar ruang lingkup fase 1.

### 9.2 Membaca work order

S2 membaca S1 hanya lewat view `s1_work_order_lookup_v1` (`schema.md` §10), selalu dengan `tenant_id` di `WHERE`. Baris view yang dipakai disimpan sebagai `wo_snapshot` di pasangan, supaya keputusan tetap bisa dijelaskan walaupun data S1 berubah kemudian.

### 9.3 Kandidat untuk manusia

Bila tidak ada nomor MR, sistem **tidak menebak** (keputusan D3). Tugas antrean berisi paling banyak 10 kandidat: work order `completed` dalam 90 hari terakhir (`candidate_window_days`), dengan vendor yang sama bila vendor dikenal, yang belum punya invoice aktif, diurutkan dari yang paling baru selesai. Manusia memilih salah satu, atau menolak invoice.

## 10. Gerbang

1. Cek 1–2 gagal: berhenti, `needs_review`.
2. Cek 3–16 dijalankan semua.
3. Duplikat persis (§8): `duplicate`, tanpa tugas manusia.
4. Ada cek yang gagal: `needs_review`, tugas HITL dengan semua alasan, kandidat (bila ada), teks dokumen, dan hasil ekstraksi.
5. Semua lolos: pasangan dicatat (`s2_invoice_matches`), dibaca balik, lalu `matched`.

Ambang (`auto_match_limit_minor`, durasi jendela, dsb.) disimpan di `tenant_systems.config`, bukan di kode (`schema.md` §11).

## 11. Keputusan Manusia

| Keputusan | Isi wajib | Efek |
|---|---|---|
| `approve` | `work_order_id` | `matched`. Cek yang gagal tetap tersimpan dan dicatat sebagai `overridden_checks` beserta siapa yang memutuskan |
| `edit` | Field yang dikoreksi: vendor (dari master), nomor, tanggal, mata uang, nominal (dalam sen), nomor MR | Cek 3–16 dijalankan ulang dengan data koreksi. Lolos: `matched`. Gagal: tugas baru (pola sama dengan `resolve_decision` S1) |
| `reject` | `reason_code` (`not_an_invoice`, `out_of_scope`, `duplicate`, `wrong_vendor`, `other`) dan catatan | `rejected`, atau `duplicate` bila `reason_code = duplicate` dengan `duplicate_of` |

Penjaga di dua lapis (tepi HTTP dan langkah `resolve_decision`):

- `approve` ditolak bila field wajib (vendor, nomor, tanggal, total, mata uang) belum ada. Manusia harus `edit` dulu. Invoice yang tidak terbaca selalu lewat `edit`.
- `approve` ditolak bila work order yang dipilih sudah punya invoice aktif. Database menolaknya juga (indeks unik parsial).
- Nominal yang diketik manusia tidak melewati cek `amounts_in_text`. Sumbernya dicatat sebagai `human`.
- Invoice `matched` boleh ditolak manusia **sebelum** diekspor (alasan wajib); pasangannya dilepas sehingga work order bisa dipasangkan dengan invoice lain. Invoice `exported` tidak bisa diubah.
- Fase 1: `admin` dan `coordinator` boleh memutuskan, termasuk invoice di atas ambang. `property_manager` hanya membaca.

Tugas HITL S2 kedaluwarsa setelah 168 jam (7 hari, `review_expiry_hours`), bukan 24 jam seperti S1: invoice boleh menunggu beberapa hari, tetapi alert antrean menyala lebih dulu (48 jam, §14). Tugas yang kedaluwarsa (diputuskan pemilik 19 November 2026): run berubah menjadi `EXPIRED` dan alert platform `hitl_expired` (critical) menyala. Operator membukanya lagi dengan `npm run hitl -- reopen`, yang membuat tugas baru dengan pertanyaan yang sama dan tenggat baru (`context/design.md` §3.4, §7). Sebelumnya run seperti itu berhenti diam-diam, di S1 juga.

## 12. Ekspor CSV

- Tombol "Buat batch ekspor" (`admin`/`coordinator`) menjalankan satu transaksi: buat baris `s2_export_batches`, kunci semua invoice `matched` yang belum punya batch, isi `export_batch_id`, ubah status menjadi `exported`, catat timeline. Tidak ada invoice `matched`: tidak ada batch.
- Unduhan dibuat ulang dari data tersimpan, diurutkan menurut nama vendor lalu nomor invoice. Karena invoice yang sudah diekspor tidak berubah, berkasnya selalu sama. Checksum unduhan pertama disimpan; unduhan berikutnya dibandingkan, dan bila berbeda, unduhan gagal dengan error yang jelas (baca-balik, `context/rules.md` §3.7).
- Kolom: `batch_id`, `vendor_name`, `invoice_number`, `invoice_date`, `due_date`, `currency`, `subtotal`, `tax`, `total`, `mr_reference`, `property`, `unit`, `matched_by`, `matched_at`, `s2_invoice_id`. Nominal ditulis dari sen dengan titik desimal, tanpa pemisah ribuan.
- Perlindungan *CSV injection*: teks dari vendor yang diawali `=`, `+`, `-`, `@`, tab, atau carriage return diberi awalan `'`, karena berkas ini akan dibuka di spreadsheet.

## 13. Notifikasi

Fase 1 **tidak mengirim email apa pun ke vendor** dan tidak menambah template. Orang mengetahui pekerjaan S2 dari antrean `/ui` dan dari alert (§14). Model tidak pernah menulis pesan keluar.

## 14. Penanganan Kegagalan dan Observability

| Langkah | Kegagalan umum | Perlakuan |
|---|---|---|
| Intake | Alamat invoice tidak dikenal | Email tetap belum dibaca, dicatat (perilaku router platform) |
| Intake | Lampiran terlalu besar | Invoice dibuat dengan `text_status = too_large`, tidak dibuang |
| Baca teks | PDF terkunci, rusak, atau scan | `needs_review`, alasan `unreadable` |
| Ekstraksi | LLM timeout atau 5xx | Retry `transient`, lalu `RETRY_SCHEDULED`, lalu DLQ |
| Ekstraksi | Output tidak lolos skema | Satu perbaikan, lalu `needs_review` `extraction_failed` |
| Pencocokan | View kontrak S1 tidak ada atau kolomnya berubah | Error `permanent`: DLQ dan alert; tidak pernah dianggap "MR tidak ditemukan" |
| Pencocokan | Master vendor kosong | Alert; semua invoice `unknown_vendor` |
| Catat pasangan | Indeks unik menolak (work order sudah punya invoice) | `needs_review` `already_invoiced`, bukan error |
| Ekspor | Checksum unduhan berbeda | Unduhan ditolak, alert; data tidak diubah |

**Metrik minimum:** `s2_invoices_total` (per status), `s2_auto_match_ratio`, `s2_review_open`, `s2_review_oldest_hours`, `s2_duplicates_blocked`, `s2_processing_seconds`, `s2_llm_cost_usd`.

**Alert S2** (`src/systems/s2-invoices/alerts.ts`, lewat `npm run alerts`): (a) `s2_review_backlog`: tugas S2 terbuka tertua > `review_alert_hours` (48), warning; (b) `s2_vendor_master_empty`: S2 aktif tanpa vendor, critical; (c) `s2_contract_broken`: kolom view kontrak S1 hilang, critical; (d) `s2_config_invalid`: konfigurasi S2 tidak lolos validasi, critical. Ditambah alert platform: `dlq_unresolved`, `worker_stale`, `mailbox_unreachable`, `database_unreachable`, `hitl_expired`.

**Laporan mingguan:** bagian S2 ditambahkan di bawah laporan platform (`src/systems/s2-invoices/report.ts`): invoice masuk, cocok tanpa manusia, cocok oleh manusia, antrean sekarang, duplikat dicegah beserta nilainya, ditolak, diekspor, p95 waktu proses, median waktu tunggu, biaya LLM per invoice, dan sebaran alasan periksa.

## 15. Pengujian

| Jenis | Kasus wajib |
|---|---|
| Unit | Pengurai angka, mata uang, dan tanggal; angka utuh untuk cek 5 (digit depan atau belakang terpotong, simbol mata uang menempel, awal dan akhir teks, akhir kalimat); hitungan (semua aturan §6.1); normalisasi nama vendor dan nomor invoice; pola MR; prioritas alasan |
| Kontrak | View `s1_work_order_lookup_v1`: kolom dan tipe sesuai `schema.md` §10; tes gagal bila S1 mengubahnya |
| Dokumen | Fixture PDF: berteks, scan (gambar saja), terkunci sandi, rusak, 25 halaman, tabel multi-kolom |
| Integrasi | Alur penuh dengan PostgreSQL sungguhan dan LLM palsu, termasuk LLM yang sengaja mengarang total dan nomor MR |
| Idempotensi | Email yang sama 5×; PDF sama lewat email berbeda; dua worker memproses dua invoice untuk work order yang sama bersamaan |
| Isolasi | Nomor MR tenant lain; data S2 tenant lain |
| Routing | Email ke alamat S1 hanya menjadi permintaan; email ke alamat S2 hanya menjadi invoice |
| Evaluasi | Golden dataset ≥ 20 invoice sintetis, dibuat **sebelum** prompt final |

## 16. Keputusan Terbuka

| # | Pertanyaan | Nilai awal | Pemicu peninjauan |
|---|---|---|---|
| D1 | Ambang cocok otomatis | `USD 1.000,00` (`100000` sen) | Pemilik; data klien |
| D2 | Jendela duplikat mirip | 30 hari | 50 kandidat duplikat |
| D3 | Jendela kandidat work order | 90 hari | Kebiasaan tagih vendor |
| D4 | Kedaluwarsa tugas dan alert antrean | 168 jam / 48 jam | Ritme kerja staf keuangan |
| D5 | Format angka dan urutan tanggal | Titik desimal; `MDY` | Klien pertama |

## 17. Rujukan

- Ruang lingkup: `prd.md`
- Komponen & dependensi: `architecture.md`
- Aturan wajib: `rules.md`
- Tabel & kolom: `schema.md`
- Platform: `../../context/design.md` §3–§6
- S1 (sumber work order): `../../systems/s1-maintenance/context/design.md` §1, §8
