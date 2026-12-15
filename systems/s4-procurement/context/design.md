# Design Sistem S4 — Vendor Quotes & Purchase Orders

> **Status:** Disetujui bersama ruang lingkup S4 (13 Desember 2026). Bagian email (§5.1, §7, §8, §12, §13, §15) ditinjau ulang terhadap hasil S3 pada 13 Desember 2026 (ADR-0018 butir 4, ringkasannya di §16). Implementasi dimulai sebelum milestone S3 atas keputusan pemilik (ADR-0018).
> **Tanggal:** 13 Desember 2026
> **Context induk:** `context/design.md` (event envelope, state machine platform, taksonomi error, HITL)

---

## 1. Status: Run dan Empat Status Domain

Sama seperti S1–S3, **status run** (`workflow_runs.status`, platform) terpisah dari status domain. S4 punya empat status domain, karena satu pekerjaan melibatkan beberapa pihak:

| Objek | Tabel | Menjawab |
|---|---|---|
| Permintaan harga (RFQ) | `s4_rfqs` | Sudah sampai mana pencarian vendor untuk pekerjaan ini? |
| Undangan | `s4_rfq_vendors` | Bagaimana keadaan satu vendor di permintaan ini? |
| Pesan | `s4_messages` | Email vendor ini sudah diapakan? |
| PO | `s4_purchase_orders` | Sudah sampai mana pesanan ini? |

Permintaan bisa `open` selama tiga hari tanpa satu run pun yang aktif, selain pengingat yang tidur.

### 1.1 Status RFQ

| Status | Arti | Pemilik transisi |
|---|---|---|
| `draft` | Sedang ditulis staf; belum ada email | Manusia |
| `open` | Sudah dikirim; penawaran dikumpulkan, dibandingkan, dan dipesan | Manusia |
| `completed` | Satu PO diterima vendor | Manusia (menandai PO diterima) |
| `cancelled` | Dibatalkan staf, dengan alasan. Final | Manusia |

```
draft ──► open | cancelled
open ──► completed | cancelled
completed ──► open        (hanya bila PO yang sudah diterima dibatalkan)
cancelled ──► (final)
```

**"Lewat batas" bukan status.** Itu dihitung: `status = open` dan `deadline_at` sudah lewat. Tidak ada proses yang harus berjalan tepat waktu supaya batasnya berlaku, jadi laptop yang mati tidak bisa membuatnya terlewat (S4-A3).

### 1.2 Status undangan

| Status | Arti | Pemilik transisi |
|---|---|---|
| `draft` | Dipilih, belum dikirimi email | Manusia |
| `sent` | Email diterima server SMTP; belum ada penawaran | Sistem |
| `undeliverable` | Alamat ditolak server SMTP | Sistem |
| `quoted` | Ada penawaran aktif | Sistem atau manusia |
| `declined` | Vendor tidak mau atau menarik penawarannya | Manusia |

`draft → sent | undeliverable`; `sent → quoted | declined | undeliverable` (pantulan, ADR-0019); `undeliverable → quoted | declined` (vendor tetap menjawab); `quoted ↔ declined` (vendor menarik penawaran, atau menawar lagi setelah menolak). "Belum menjawab" juga dihitung, bukan status: `sent` tanpa satu pesan pun.

### 1.3 Status pesan

| Status | Arti | Pemilik transisi |
|---|---|---|
| `received` | Tercatat, belum diproses | Sistem |
| `needs_review` | Menunggu manusia; semua alasan ada di `review_reasons` | Sistem |
| `recorded` | Menjadi penawaran. Final | Sistem (semua cek lolos) atau manusia |
| `handled` | Dari vendor yang benar, tetapi bukan penawaran: pertanyaan, penolakan, jawaban PO. Final | Manusia |
| `dismissed` | Tidak ada hubungannya dengan permintaan mana pun. Final | Manusia |

### 1.4 Status PO

| Status | Arti | Pemilik transisi |
|---|---|---|
| `pending_approval` | Vendor dipilih dan harga akhir dipastikan; menunggu persetujuan | Manusia |
| `approved` | Disetujui; worker sedang atau akan mengirimnya | Manusia |
| `sent` | Email diterima server SMTP | Sistem |
| `accepted` | Vendor menerima, menurut staf | Manusia |
| `refused` | Vendor menolak, menurut staf. Final | Manusia |
| `cancelled` | Dibatalkan staf, dengan alasan. Final | Manusia |

```
pending_approval ──► approved | cancelled
approved ──► sent | cancelled
sent ──► accepted | refused | cancelled
accepted ──► cancelled
refused, cancelled ──► (final)
```

**PO aktif** = `pending_approval`, `approved`, `sent`, atau `accepted`. Satu work order paling banyak punya satu.

Sistem tidak pernah memindahkan PO ke `approved`, `accepted`, `refused`, atau `cancelled` sendiri.

### 1.5 Pemetaan run → domain

| Kejadian | Status run | Efek pada domain |
|---|---|---|
| Tombol kirim (RFQ, PO, pembatalan, penutupan) | `RECEIVED` | RFQ `open`, atau PO `approved`/`cancelled`, di transaksi yang sama |
| Email terkirim dan dibaca balik | `COMPLETED` | Undangan `sent`, atau PO `sent` |
| Keadaan S1 tidak lagi mengizinkan PO | `NEEDS_HUMAN` | PO tetap `approved`, ditandai tertahan (§10.4) |
| Pengingat menunggu | `RECEIVED` dengan `resume_at` di masa depan | — |
| Pengingat bangun | `EXECUTING` → `COMPLETED` | Satu pengingat, atau dilewati dengan alasan |
| Email vendor, semua cek lolos | `COMPLETED` | Pesan `recorded`, penawaran `active`, undangan `quoted` |
| Email vendor, ada cek gagal | `NEEDS_HUMAN` | Pesan `needs_review` |
| Manusia mencatatnya sebagai penawaran | `READY` → `EXECUTING` → `COMPLETED` | Pesan `recorded` |
| Manusia bilang bukan penawaran | `REJECTED` | Pesan `handled` atau `dismissed` |

## 2. Memulai Permintaan Harga

Halaman "Minta penawaran" menampilkan work order dari `s1_work_order_lookup_v2` yang memenuhi semua syarat berikut:

| Syarat | Bila tidak terpenuhi |
|---|---|
| `request_status` = `triage_ready` atau `awaiting_assignment` | Tidak ditampilkan |
| `assignee_ref` kosong | Tidak ditampilkan |
| `urgency` bukan `emergency` | Ditampilkan tanpa tombol, dengan tulisan "darurat: tugaskan vendor langsung di S1" |
| Belum ada RFQ yang tidak dibatalkan | Tautan ke RFQ yang sudah ada |

Isi draf:

| Isian | Aturan |
|---|---|
| Rincian kerja (`scope_text`) | Ditulis staf, 20–4.000 karakter. Deskripsi S1 ditampilkan di sampingnya sebagai bahan, **tidak** disalin otomatis, karena bisa memuat kata-kata atau data penyewa |
| Vendor | 1–3 vendor aktif dari `s2_vendor_lookup_v1` yang punya alamat email. Bila alamatnya lebih dari satu, staf memilih satu |
| Batas waktu | Awalnya `default_deadline_hours` (72). Boleh antara `deadline_min_hours` (24) dan `deadline_max_hours` (336) |

**Penjaga data penyewa (AC-8).** Rincian kerja ditolak bila memuat alamat email atau nomor telepon (pola: 7 digit atau lebih, boleh dipisah spasi, titik, strip, atau kurung). Nama tidak bisa dikenali kode, jadi staf wajib melewati halaman pratinjau yang menampilkan isi email persis seperti yang akan diterima vendor.

**Penjaga alamat.** Alamat vendor yang termasuk alamat sendiri (`isOwnAddress`), berawalan `no-reply`, atau sama dengan alamat vendor lain di permintaan yang sama ditolak.

**Kode.** RFQ mendapat `RFQ-YYYY-NNNN`. Setiap undangan mendapat akhiran `-A`, `-B`, atau `-C`. Vendor hanya melihat kodenya sendiri.

Saat tombol kirim ditekan, syarat di awal bagian ini dibaca ulang dari S1, karena draf bisa dibuat kemarin. Daftar vendor dan rincian kerja terkunci setelah dikirim. Salah isi berarti batalkan, lalu buat baru.

## 3. Tombol Mengirim, Worker Mengirim

Setiap tombol yang menghasilkan email menjalankan **satu transaksi**: ubah status domain, catat timeline, buat event `source = 'manual'` dan run `RECEIVED`. Email dikirim oleh worker.

| Tombol | `external_id` event | Template |
|---|---|---|
| Kirim permintaan harga | `<rfq_id>#send` | `rfq_invite`, satu per undangan |
| Setujui dan kirim PO | `<po_id>#send` | `po_issue` |
| Batalkan PO yang sudah `sent` atau `accepted` | `<po_id>#cancel` | `po_cancel` |
| Kirim kabar penutupan | `<rfq_id>#close` | `rfq_closed`, satu per vendor yang berhak (§7) |

Semuanya bertipe `procurement.email.requested`, dan payload-nya menyebut objek dan templatenya. `events` unik per (tenant, sumber, `external_id`), jadi tombol yang ditekan lima kali menghasilkan satu run. Tekanan kedua menampilkan keadaan sekarang, bukan error.

Langkah pipeline: `load` → `recheck` → `send` → `readback`. `recheck` membaca keadaan terbaru, karena run bisa tertunda lama. Email untuk RFQ yang sudah dibatalkan, atau PO yang sudah tidak `approved`, tidak dikirim.

## 4. Menunggu

### 4.1 Pengingat

Saat RFQ dikirim, atau batasnya diubah, satu event `procurement.reminder.due` dibuat (`source = 'schedule'`, `external_id = <rfq_id>#reminder#<deadline_at>`) dengan run yang `resume_at`-nya `deadline_at − reminder_before_hours` (24). Bila waktu itu sudah lewat saat dibuat, misalnya karena batasnya hanya 24 jam, pengingat tidak dibuat dan alasannya dicatat.

Saat bangun, run memeriksa ulang. Pengingat dikirim **per undangan** hanya bila semua syarat ini benar:

| # | Syarat | Bila tidak: alasan lewat |
|---|---|---|
| 1 | `deadline_at` di event masih sama dengan di RFQ | `deadline_changed` (sudah ada event pengingat baru) |
| 2 | RFQ `open` dan belum ada PO aktif | `rfq_not_waiting` |
| 3 | Batas belum lewat | `deadline_passed` |
| 4 | Work order di S1 masih memenuhi syarat §2 | `work_order_changed` |
| 5 | Undangan `sent` dan tidak ada satu pun pesan dari vendor itu, termasuk yang masih di antrean dan baru diusulkan sebagai miliknya | `already_answered` |
| 6 | Belum pernah dikirimi pengingat di RFQ ini | `already_reminded` |

Syarat 6 dijaga indeks unik notifikasi (undangan, template, penerima). Perpanjangan batas tidak menghasilkan pengingat kedua untuk vendor yang sama.

**Laptop mati melewati jam pengingat:** run bangun begitu worker hidup. Bila batas belum lewat, pengingat terkirim terlambat. Bila sudah lewat, pengingat dilewati dan staf melihat permintaan itu sebagai "lewat batas".

### 4.2 Batas waktu

Setelah batas lewat, sistem hanya **memperlihatkan**: tanda di daftar, dan alert `s4_rfq_past_deadline` bila belum ada PO aktif. Staf memilih salah satu: perpanjang, pilih dari penawaran yang ada, atau batalkan.

- Perpanjangan mengikuti batas minimum dan maksimum yang sama, dihitung dari saat diubah. Vendor tidak dikirimi email tentang perubahan itu; pengingat berikutnya (bila belum pernah) memuat batas yang baru.
- Staf boleh memilih sebelum batas lewat, misalnya karena semua vendor sudah menjawab.

## 5. Email Vendor Masuk

### 5.1 Satu email, satu pesan

- Satu email ke alamat `+procurement` = satu event `procurement.message.received`, satu run, satu pesan. `external_id = <Message-ID>#procurement`. Akhiran wajib, supaya email yang dikirim ke dua alamat sistem diproses keduanya (pelajaran S2 dan S3).
- **Teks sumber** = isi email setelah normalisasi platform (kutipan balasan dibuang) ditambah teks PDF. Keduanya diberi label terpisah saat dikirim ke model. Berbeda dari S2, isi email yang menyertai PDF **ikut** dibaca, karena vendor sering menulis syarat harga di sana.
- PDF disimpan; staf harus bisa membuka dokumen aslinya saat memastikan harga. Lampiran lain hanya dicatat nama, jenis, dan ukurannya.
- Auto-reply, bounce, dan email massal dibuang filter L1 sebelum S4 melihatnya, dan tercatat di log poller (terbukti di S3-C8). Pantulan yang dibuang tetap menandai kiriman yang memantul (§8, ADR-0019). Balasan "sedang cuti" tidak menjadi pesan, jadi vendor itu tetap dihitung belum menjawab dan tetap dikirimi pengingat. Semua email keluar platform membawa `Auto-Submitted: auto-generated`, sehingga program balasan otomatis yang patuh aturan tidak menjawabnya sama sekali. Vendor yang mengirim penawaran dari sistem yang menandai email sebagai *auto-submitted* tidak akan terbaca. Ini batas fase 1 dan diukur di chaos.

### 5.2 Pesan ini dari vendor mana?

Ditentukan kode, **sebelum** LLM dipanggil. Dua petunjuk dicari dulu:

1. **Thread:** `In-Reply-To` atau `References` cocok dengan `provider_message_id` di `s4_notifications` tenant ini → undangan (dan PO) kiriman itu.
2. **Kode:** pola `RFQ-\d{4}-\d{4,}-[A-C]` atau `PO-\d{4}-\d{4,}` di subject atau teks sumber → undangan itu.

| Thread | Kode | Alamat pengirim | Hasil |
|---|---|---|---|
| Undangan X | X atau tidak ada | Sama dengan alamat undangan X | **Dikenal** |
| Tidak ada | Tepat satu: X | Sama dengan alamat undangan X | **Dikenal** |
| X, atau kode X | — | Berbeda | Antrean, `sender_mismatch`; X diusulkan |
| X | Y | Apa pun | Antrean, `reference_conflict` |
| Tidak ada | Lebih dari satu | Apa pun | Antrean, `reference_conflict` |
| Tidak ada | Tidak ada | Alamat undangan di RFQ `open` | Antrean, `address_only`; undangan itu diusulkan |
| Tidak ada | Tidak ada | Tidak dikenal | Antrean, `unknown_sender`; **LLM tidak dipanggil** |

Hanya dua baris pertama yang bisa berlanjut tanpa manusia. Alamat saja tidak cukup, karena vendor yang sama bisa punya beberapa permintaan, dan email baru tanpa kode bisa berisi penawaran untuk pekerjaan lain.

### 5.3 Skema ekstraksi

Prinsip yang sama dengan S2 dan S3: **model menyalin, kode memutuskan.**

```ts
type VendorReplyExtraction = {
  message_kind: "quote" | "decline" | "question" | "po_answer" | "other";
  total_as_written: string | null;         // persis seperti tertulis, mis. "1,250.00"
  subtotal_as_written: string | null;
  tax_as_written: string | null;
  lines: {                                 // baris harga, bila ada
    description: string;
    quantity: string | null;
    unit_price: string | null;
    amount: string | null;
  }[];
  currency_as_written: string | null;
  tax_statement_as_written: string | null; // "incl. GST", "plus tax"
  price_condition_as_written: string | null; // "if no parts are needed"
  available_from_as_written: string | null;  // "next Tuesday", "18 Dec 2026"
  valid_until_as_written: string | null;
  confidence: { message_kind: number };    // 0..1
};
```

1. Nilai yang tidak tertulis diisi `null`. **Dilarang mengarang**, termasuk menjumlahkan subtotal dan pajak sendiri.
2. Setiap nilai `_as_written` harus benar-benar tertulis di teks sumber. Yang tidak ditemukan dibuang dan dicatat (`model_value_ignored`).
3. Tidak ada field untuk saran, penilaian, atau ringkasan (`rules.md` §2.6), dan tidak ada field untuk rekening bank.
4. Output divalidasi Zod. Output cacat mendapat satu percobaan perbaikan; bila tetap cacat, alasan `extraction_failed`.
5. Prompt berversi (`quote-extract-v1`, …) dan diuji terhadap golden dataset sebelum dipakai (`context/rules.md` §4.6).
6. Panggilan memakai router LLM platform dan tercatat di `llm_calls` (`purpose = 'extract'`, run S4).

## 6. Cek Deterministik

Hasil setiap cek (`pass`, `fail`, `skip`) beserta detailnya disimpan di `s4_message_checks`. Cek 1 selalu dijalankan lebih dulu, supaya balasan yang tidak terbaca pun tercatat milik vendor yang benar. Tanpa itu, vendor yang membalas dengan scan akan tetap dikirimi pengingat. Alur berhenti pada `unknown_sender`, `unreadable`, `multiple_documents`, dan `extraction_failed`; pada tiga yang pertama LLM tidak dipanggil. Cek lainnya **semua dijalankan**, supaya staf melihat semua masalah sekaligus.

| # | Kunci | Aturan | Bila gagal: `review_reason` | Alasan HITL platform |
|---|---|---|---|---|
| 1 | `vendor_identified` | §5.2 | `unknown_sender` / `sender_mismatch` / `reference_conflict` / `address_only` | `rule_conflict` |
| 2 | `text_usable` | Ada isi email ≥ 10 karakter bukan spasi atau satu PDF terbaca; seluruhnya ≤ 20.000 karakter. PDF yang ada harus terbaca (`text_status = ok`) | `unreadable` | `low_confidence` |
| 3 | `documents` | Paling banyak satu PDF, dan tidak ada lampiran Word atau Excel. Gambar hanya dicatat, karena tanda tangan email sering memuat logo | `multiple_documents` / `unread_attachment` | `rule_conflict` |
| 4 | `extraction_valid` | Output model lolos Zod | `extraction_failed` | `low_confidence` |
| 5 | `rfq_accepting` | RFQ `open` dan belum ada PO aktif | `rfq_not_open` / `po_exists` | `rule_conflict` |
| 6 | `is_quote` | `message_kind = quote` dan keyakinan ≥ `kind_confidence_min` | `vendor_declined` / `vendor_question` / `po_answer` / `not_a_quote` / `low_kind_confidence` | `rule_conflict`; `low_confidence` untuk yang terakhir |
| 7 | `total_in_text` | Total ada, terurai, lebih dari 0, dan tertulis di teks sumber sebagai **angka uang utuh** (`50.00` tidak dianggap tertulis di "450.00"; "400" tanpa simbol, kode mata uang, atau desimal tidak cukup) | `missing_total` / `amount_not_in_text` | `low_confidence` / `rule_conflict` |
| 8 | `amounts_explained` | Setiap angka uang lain di teks sumber adalah subtotal, pajak, atau bagian dari baris harga, dan tidak ada yang lebih besar dari total | `ambiguous_amount` | `rule_conflict` |
| 9 | `arithmetic` | Aturan hitungan yang sama dengan S2 (`systems/s2-invoices/context/design.md` §6.1): subtotal + pajak = total, dan jumlah baris = subtotal | `arithmetic_mismatch` | `rule_conflict` |
| 10 | `currency` | Mata uang = mata uang tenant; tidak disebut dianggap mata uang tenant dan dicatat sebagai asumsi | `currency_mismatch` | `rule_conflict` |
| 11 | `price_firm` | Tidak ada kata dari `conditional_price_terms` di teks sumber, dan model tidak menemukan syarat harga | `conditional_price` | `rule_conflict` |
| 12 | `first_quote` | Undangan belum punya penawaran aktif | `revised_quote` | `rule_conflict` |

**Jawaban PO** (`po_answer`) tanpa total dan tanpa satu pun angka uang di teksnya melewati cek 7 dan 12 (`skip`), supaya antrean tidak menyebut harga yang memang tidak pernah ditulis (laporan ketahanan §9 no. 9, 15 Desember 2026). Keputusannya tidak berubah: tetap antrean, dengan alasan `po_answer`.

**Angka uang** (cek 8) adalah angka dengan simbol atau kode mata uang, atau angka dengan tepat dua desimal. Tanggal, nomor telepon, dan kode RFQ atau PO tidak dihitung. Cek 8 dan 9 bersama-sama menangkap dua harga dalam satu email. Contoh: "Option A 400.00, Option B 650.00". Harga mana pun yang dipilih model, harga yang lain tidak terjelaskan (cek 8), atau, bila model menulis keduanya sebagai baris, jumlahnya tidak sama dengan total (cek 9). Biaya tambahan yang tidak masuk total ("plus 80.00 call-out") tertangkap dengan cara yang sama. Arah salahnya disengaja: vendor yang menulis nilai asuransinya ikut masuk antrean.

**Batas yang diketahui:** angka polos tidak dihitung sebagai angka uang, karena kode pos, nomor jalan, dan ukuran akan ikut terjaring. Email seperti "USD 400.00, or 650 with a new valve" bisa lolos sebagai 400, kecuali model melihat syaratnya (cek 11). Harga itu memang ditawarkan, tetapi pilihan keduanya tidak terlihat di tabel. Pengamannya adalah manusia yang memastikan harga akhir terhadap email asli (§10.2–§10.3), dan kasus ini wajib ada di golden dataset.

**Kata bersyarat** (cek 11) adalah daftar di konfigurasi: `estimate`, `approx`, `starting at`, `per hour`, `hourly`, `call-out`, `plus parts`, `subject to`, `depending on`, `assumes`, `provided that`, `if no`, dan sejenisnya. Dicari sebagai kata atau frasa utuh. Syarat yang ditulis bebas di luar daftar ("this price is based on the old grout coming out easily") hanya tertangkap bila model melihatnya. Golden dataset memuat kasus seperti itu, sehingga eval model sungguhan menahan rilis bila model melewatkannya (AC-4). Kata umum seperti `from`, `or`, dan `option` sengaja tidak ada di daftar: hampir setiap email memuatnya ("available from Monday"), sehingga semua penawaran akan masuk antrean. Dua opsi harga sudah ditangkap cek 8 dan 9.

**Bila beberapa cek gagal**, `hitl_tasks.reason` diambil menurut prioritas `rule_conflict`, lalu `low_confidence`. Semua alasan tetap tersimpan di `review_reasons`.

**Informasi yang tidak menahan pesan:**

| Informasi | Cara |
|---|---|
| Status pajak | Dari `tax_statement_as_written`: `included`, `excluded`, atau `not_stated`. Kalimat yang tidak dikenal kode menjadi `not_stated` |
| Tanggal bisa mulai, masa berlaku | Diurai bila jelas (pengurai yang sama dengan S2); bila tidak, hanya ditampilkan seperti tertulis |
| Terlambat | `received_at` sesudah `deadline_at` saat itu. Penawaran tetap dicatat dan ditandai |

## 7. Email ke Vendor

| Template | Kapan | Isi wajib |
|---|---|---|
| `rfq_invite` | Staf menekan kirim | Kode vendor; rincian kerja; nama properti, alamat, dan kota (**tanpa** nomor unit); batas waktu dengan zona waktu; permintaan menuliskan total, termasuk pajak atau tidak, tanggal bisa mulai, dan masa berlaku; "ini permintaan harga, bukan pesanan"; kontak kantor |
| `rfq_reminder` | Otomatis, §4.1 | Kode vendor; batas waktu; "abaikan bila sudah mengirim" |
| `po_issue` | PO disetujui | Nomor PO; kode vendor; nomor MR; rincian kerja; properti, alamat, **dan unit**; jumlah akhir termasuk pajak; tanggal mulai yang disepakati (bila ada); "mohon balas: menerima atau menolak"; "tulis nomor MR dan nomor PO di invoice Anda"; "satu nomor PO berarti satu pesanan"; kontak kantor untuk akses ke lokasi |
| `po_cancel` | Staf membatalkan PO yang sudah `sent` atau `accepted` | Nomor PO; "pesanan ini dibatalkan, mohon tidak mengerjakannya"; kontak kantor. Tanpa alasan rinci |
| `rfq_closed` | Staf menekan "kabari penutupan", setelah RFQ `completed` atau `cancelled` | Kode vendor; "permintaan ini sudah ditutup, terima kasih". Kalimatnya sama untuk tidak terpilih dan dibatalkan |

- Permintaan menulis nomor MR di invoice membantu S2, yang mencocokkan invoice hanya dari nomor itu.
- `rfq_closed` hanya untuk undangan yang pernah `sent` dan tidak punya PO `accepted`. Vendor yang menolak sendiri (`declined`) tidak dikabari.
- Subject selalu diawali kode dalam kurung siku, misalnya `[RFQ-2026-0007-B]` atau `[PO-2026-0003]`.
- Email sesudah undangan memakai `In-Reply-To` dan `References` ke undangan, supaya vendor melihat satu thread.
- **Dikirim dari alamat S4.** Bila `from_address` diisi (alias "Send mail as" `+procurement` di mailbox operator, dibuktikan dengan probe), header `From` adalah alamat itu. Vendor yang menekan "Reply" dengan program apa pun membalas ke S4, walaupun programnya mengabaikan Reply-To. Alasannya S3-C12: balasan ke alamat dasar menjadi permintaan S1 dan S1 membalas pengirimnya (ADR-0018 butir 4). Bila `from_address` kosong, `From` tetap `SMTP_FROM`.
- **Reply-To** selalu diisi alamat masuk S4, dan alamat itu juga ditulis di isi email.
- Nominal ditulis `USD 1,250.00`. Tanggal memakai nama bulan (`18 Dec 2026`), seperti S3.
- Template tersedia dalam bahasa Inggris dan Indonesia menurut `tenants.locale`. **Model tidak menulis apa pun yang dikirim.**

## 8. Kirim Sekali Saja

- Lewat fungsi platform (ADR-0014). Satu baris `s4_notifications` per (tenant, objek, template, penerima).
- **Objek** adalah PO untuk `po_issue` dan `po_cancel`, dan undangan untuk template lain. Bila semuanya memakai undangan, PO pengganti untuk vendor yang sama (setelah PO pertama dibatalkan) akan dianggap "sudah terkirim" dan **tidak pernah sampai** ke vendor.
- Semua template selain `rfq_reminder` wajib mengisi `requested_by` (constraint database).
- Satu run bisa mengirim sampai tiga email. Bila yang kedua gagal, retry hanya mengirim yang belum `sent`.
- Penerima yang ditolak server SMTP: `undeliverable`, tanpa retry. Untuk `rfq_invite`, undangannya menjadi `undeliverable`. Untuk `po_issue`, PO tetap `approved` dan alert `s4_po_not_sent` menyala; staf membatalkannya, lalu memilih vendor lain, atau memperbaiki alamat di master vendor S2 dan membuat permintaan baru. Setiap `undeliverable` ditulis ke timeline (`email_undeliverable`) dan tampil di halaman RFQ dan PO. S3 sempat hanya mencatatnya di tabel balasan (S3 temuan 1).
- **Run yang dilanjutkan melengkapi pembukuan.** Bila baris notifikasi sudah `sent` saat run dilanjutkan (worker mati setelah kirim, sebelum status domain tertulis), langkah kirim tidak mengirim lagi, tetapi tetap menandai undangan atau PO `sent` dan menulis timeline, sekali saja. Tanpa ini, PO yang sudah sampai ke vendor tetap `approved` selamanya. Pelajaran dari S3 temuan 2.

**Batas yang diketahui:**

- Worker yang mati tepat setelah SMTP menerima email dan sebelum status `sent` tertulis akan mengirim ulang. Batas ini sama dengan S1–S3. Vendor menerima dua email dengan nomor PO dan Message-ID yang sama. Diuji di katalog chaos.
- **Pantulan yang datang belakangan dikaitkan dengan kiriman sejak 15 Desember 2026** (ADR-0019; sebelumnya batas yang diketahui dari S3-C3d). Pantulan gagal permanen menandai email itu `undeliverable` dan menulis `email_undeliverable` ke timeline. Undangan yang memantul menjadi `undeliverable`; bila vendor tetap menjawab, undangan itu masih bisa menjadi `quoted` atau `declined`. PO tetap `sent`, dan `s4_vendor_unreachable` menyebutnya. Batasnya: server yang memantulkan tanpa laporan baku (RFC 3464) tidak dikenali, dan vendor itu tetap tampil belum menjawab.

## 9. Keputusan Manusia atas Pesan

Tugas HITL berisi: isi email dan tautan ke PDF asli, hasil ekstraksi, semua cek, undangan yang diusulkan, dan penawaran yang sudah ada dari vendor itu.

| Keputusan | Isi | Efek |
|---|---|---|
| `approve` | — | Catat sebagai penawaran dengan nilai yang diusulkan |
| `edit` | Satu atau lebih: undangan, total, status pajak, tanggal mulai, masa berlaku | Cek 5 dan 9–12 dijalankan ulang dengan koreksi dan hasilnya disimpan, lalu dicatat sebagai penawaran. Nilai yang diketik manusia bersumber `human` dan tidak melewati cek 7–8 |
| `reject` | `reason_code` dan catatan | Bukan penawaran (tabel berikut) |

| `reason_code` | Status pesan | Efek lain |
|---|---|---|
| `vendor_declined` | `handled` | Undangan `declined`; penawaran aktifnya menjadi `withdrawn` |
| `vendor_question` | `handled` | Tidak ada. Staf menjawab di luar sistem |
| `po_answer` | `handled` | Tidak ada. Halaman mengarahkan ke PO, dan staf menandainya di sana (§10.5) |
| `late_quote` | `handled` | Tidak ada. Untuk penawaran yang datang setelah RFQ selesai atau dibatalkan |
| `not_related` | `dismissed` | Tidak ada |

Penjaga, di tepi HTTP dan di langkah `resolve_decision`:

- `approve` dan `edit` ditolak bila undangan atau total belum ada, mata uangnya salah, atau RFQ tidak `open`.
- Bila sudah ada PO aktif, manusia tetap boleh mencatatnya. Penawaran itu tidak mengubah PO (PO punya salinan sendiri), tetapi masih berguna bila vendor PO menolak.
- Cek yang gagal tetapi disetujui manusia dicatat sebagai `overridden_checks`. Penawaran yang gagal `price_firm` tetap bertanda **bersyarat** di tabel perbandingan.
- Penawaran kedua dari vendor yang sama menggantikan yang pertama: yang lama menjadi `superseded`, di transaksi yang sama. Satu undangan paling banyak punya satu penawaran `active`.
- `admin` dan `coordinator` boleh memutuskan; `property_manager` hanya membaca.

Tugas kedaluwarsa setelah `review_expiry_hours` (72). Alert `s4_review_backlog` menyala lebih dulu, setelah `review_alert_hours` (8). Tugas kedaluwarsa mengikuti aturan platform (`hitl_expired`, `npm run hitl -- reopen`).

## 10. Memilih, Menyetujui, Memesan

### 10.1 Tabel perbandingan

Satu baris per vendor: keadaan undangan, total, status pajak, tanggal bisa mulai, masa berlaku, tanda (terlambat, bersyarat, kedaluwarsa, dicatat manusia), dan tautan ke email serta PDF asli.

**"Jelas termurah"** ditentukan kode, dan hanya ada bila semua syarat ini terpenuhi: minimal dua penawaran `active`; semuanya berstatus pajak `included`; tidak ada yang bersyarat; dan tepat satu punya total terendah. Bila tidak, halaman menulis "harga belum bisa dibandingkan langsung" beserta sebabnya.

### 10.2 Memilih vendor

Staf memilih satu penawaran, lalu mengisi **jumlah akhir termasuk pajak** dan dasar pajaknya: `included` atau `not_applicable` (vendor tidak memungut pajak). Bila penawarannya belum termasuk pajak atau tidak menyebutnya, staf memastikannya ke vendor dulu.

Alasan tertulis (`selection_reason`) wajib bila salah satu benar:

- penawaran yang dipilih bukan yang jelas termurah, atau tidak ada yang jelas termurah;
- penawaran `active` kurang dari dua;
- jumlah akhir berbeda dari total penawaran;
- penawarannya bersyarat atau masa berlakunya lewat;
- vendornya sudah menerima kabar penutupan.

Memilih membuat PO `pending_approval` yang berisi salinan vendor, alamat email, rincian kerja, properti, dan jumlah. Form membawa tanda versi daftar penawaran yang dilihat staf. Bila penawaran baru masuk di antaranya, pilihan ditolak dan halaman dimuat ulang (`context/design.md` §6: keputusan mencatat versi data yang dilihat).

### 10.3 Menyetujui

| Jumlah PO | Siapa yang boleh menyetujui |
|---|---|
| ≤ `approval_limit_minor` (100000 = USD 1.000,00) | `coordinator` atau `admin`, boleh orang yang memilih |
| > `approval_limit_minor` | `admin` yang token **dan** labelnya berbeda dari pemilih |

Sebelum menyetujui, halaman menampilkan isi email PO persis seperti yang akan dikirim, penawaran aslinya, dan alasan pemilihan. Persetujuan ditolak bila:

| Keadaan | Alasan |
|---|---|
| Ada pesan dari vendor itu yang belum selesai (`received` atau `needs_review`) | Bisa jadi koreksi harga atau pembatalan |
| Penawaran asal PO sudah `superseded` atau `withdrawn` | PO dibuat dari harga yang sudah tidak berlaku. Batalkan, lalu pilih ulang |
| Keadaan S1 tidak lagi sah (§10.4) | Pekerjaan mungkin sudah selesai atau dipegang orang lain |
| Vendor sudah tidak aktif di master S2, atau alamat di PO sudah tidak terdaftar | Data vendor berubah setelah penawaran |
| Penyetuju memakai token bootstrap | Tidak ada nama orang |

Pesan dari pengirim tidak dikenal yang belum dibaca tidak menahan persetujuan, tetapi ditampilkan sebagai peringatan, karena bisa saja dari vendor yang sama.

Penyetuju yang tidak setuju menekan batalkan dengan alasan. RFQ tetap `open`, dan vendor bisa dipilih lagi.

### 10.4 Memeriksa S1 tepat sebelum kirim

Saat disetujui, dan sekali lagi di langkah `recheck` worker, keadaan S1 dianggap sah bila:

- `request_status` masih `triage_ready` atau `awaiting_assignment`, **atau** `assigned` dengan `assignee_ref` yang setelah dinormalisasi sama dengan nama atau alias vendor PO (staf mendahului menugaskan vendor yang sama); dan
- `work_order_status` bukan `completed` atau `cancelled`.

Bila tidak sah di langkah `recheck`, PO **ditahan**: tidak dikirim, run `NEEDS_HUMAN` (`rule_conflict`). Pilihannya `approve` (periksa ulang, kirim bila sekarang sah, tugas baru bila belum) atau `reject` (PO dibatalkan). Tidak ada pilihan "kirim saja".

Urgensi yang naik menjadi `emergency` setelah RFQ dibuat tidak menahan PO, karena menahannya hanya memperlambat. Halaman menandainya.

### 10.5 Jawaban vendor

Staf menekan salah satu, dengan catatan:

- **Diterima:** PO `accepted`, RFQ `completed`. Halaman mengingatkan staf untuk menugaskan vendor yang sama di S1, dan menawarkan kabar penutupan.
- **Ditolak:** PO `refused`, undangan `declined`, penawarannya `withdrawn`. RFQ tetap `open`.

Tanda ini bisa berasal dari email atau telepon, jadi tombolnya ada di halaman PO, bukan di tugas HITL.

### 10.6 Membatalkan

| Yang dibatalkan | Efek |
|---|---|
| PO `pending_approval` | `cancelled`. Tidak ada email, karena belum pernah terkirim |
| PO `approved`, belum terkirim | Aksi mengunci baris run kirimnya. Bila run sedang `EXECUTING`, pembatalan ditolak dan staf mencoba lagi sebentar kemudian. Selain itu `cancelled`, dan run yang bangun belakangan melihat PO sudah batal lalu tidak mengirim. Bila pernah ada percobaan kirim yang gagal, email `po_cancel` tetap dikirim, karena server SMTP bisa sudah menerima PO sebelum koneksinya putus |
| PO yang tertahan (§10.4) | Tombol batalkan menjalankan keputusan `reject` pada tugasnya, supaya tidak ada tugas yang tertinggal |
| PO `sent` atau `accepted` | `cancelled`, lalu email `po_cancel` lewat worker. RFQ `completed` kembali `open` |
| RFQ `draft` atau `open` | Ditolak bila ada PO aktif; PO-nya harus dibatalkan dulu. Setelah itu `cancelled`, dan staf boleh mengirim kabar penutupan |

Alasan selalu wajib. PO yang alamatnya ditolak server (`undeliverable`) dibatalkan tanpa email pembatalan.

### 10.7 Beda vendor dengan S1

Dihitung setiap kali dibaca, dari view S1:

| Keadaan | Tampilan | Alert `s4_assignment_mismatch` |
|---|---|---|
| PO `accepted`, vendor di S1 masih kosong | "Belum ditugaskan di S1" | Setelah `assignment_alert_hours` (4) |
| PO `accepted`, vendor di S1 berbeda | "Vendor di S1 berbeda" | Langsung |
| PO `cancelled` setelah `sent`, S1 masih menugaskan vendor itu, belum ada PO aktif pengganti untuk vendor yang sama | "PO dibatalkan, vendor masih tertulis di S1" | Langsung |

Perbandingan memakai normalisasi nama yang sama dengan S2. Alert berhenti bila datanya cocok, work order selesai atau dibatalkan, atau staf mencatat "sudah ditangani" dengan alasan. Pilihan terakhir diperlukan karena S1 belum bisa mengganti vendor (PRD Q3).

## 11. Halaman `/ui`

Pola ADR-0008: dirender server, tanpa JavaScript, setiap form memanggil fungsi aksi yang sama dengan API JSON internal.

| Halaman | Isi |
|---|---|
| Daftar | Permintaan yang butuh tindakan di atas: lewat batas, PO menunggu persetujuan, PO tertahan, PO belum dijawab, pesan di antrean |
| Minta penawaran | Work order yang memenuhi syarat §2 |
| Detail RFQ | Draf dan pratinjau, lalu tabel perbandingan, pesan, dan timeline |
| Detail PO | Isi PO, penawaran asal, siapa memilih dan menyetujui, jawaban vendor, keadaan di S1 |
| Antrean pesan | Tugas HITL S4 |

## 12. Penanganan Kegagalan dan Observability

| Langkah | Kegagalan umum | Perlakuan |
|---|---|---|
| Tombol | Ditekan 5 kali, atau dua orang memilih bersamaan | Event unik; indeks unik PO. Yang kalah melihat PO yang sudah ada |
| Kirim | SMTP timeout atau 5xx | Retry `transient`, lalu DLQ; hanya email yang belum `sent` |
| Kirim | Penerima ditolak (550/551/553) | `undeliverable`; timeline; alert |
| Kirim | Login SMTP ditolak (535) | DLQ kelas `auth`; `dlq_unresolved`; PO tetap `approved` dan `s4_po_not_sent` menyala; replay mengirim sekali |
| Kirim | Pantulan tertunda (alamat vendor salah ketik) | Kiriman menjadi `undeliverable`; timeline; `s4_vendor_unreachable` (§8, ADR-0019) |
| Kirim PO | Keadaan S1 berubah | PO ditahan, tugas manusia |
| Pengingat | Laptop mati melewati waktunya | §4.1 |
| Intake | Email yang sama diambil ulang | Ditahan `events` unik |
| Baca PDF | Scan, terkunci, rusak, terlalu besar, terlalu panjang | Antrean, `unreadable`; berkas asli tetap bisa dibuka bila tersimpan |
| Ekstraksi | LLM mati | Retry, `RETRY_SCHEDULED`, lalu DLQ; pengiriman RFQ dan PO tidak terpengaruh |
| Catat penawaran | Dua email dari vendor yang sama diproses bersamaan | Indeks unik menolak yang kedua; pesan itu masuk antrean `revised_quote` |
| Baca S1 atau S2 | View hilang atau berubah | Worker: error `permanent`, DLQ, `s4_contract_broken`. Halaman dan API: 503 `contract_broken` (ADR-0019) |
| Konfigurasi | Kunci wajib kosong | `s4_config_invalid`; tombol kirim ditolak |

**Metrik minimum:** `s4_rfqs_total` (per status), `s4_vendor_response_ratio`, `s4_time_to_second_quote_hours`, `s4_quotes_auto_recorded_ratio`, `s4_review_open`, `s4_review_oldest_hours`, `s4_pos_total` (per status), `s4_reply_processing_seconds`, `s4_reminders_sent`, `s4_llm_cost_usd`.

**Alert S4** (di `src/systems/s4-procurement/alerts.ts`, lewat `node scripts/alerts.ts`, yang juga dijalankan `npm run session` setiap 15 menit):

| Alert | Kondisi | Tingkat |
|---|---|---|
| `s4_po_not_sent` | PO `approved` lebih dari `po_unsent_alert_minutes` (30), termasuk yang tertahan atau `undeliverable` | critical |
| `s4_po_unanswered` | PO `sent` lebih dari `po_answer_alert_hours` (24) | warning |
| `s4_po_awaiting_approval` | PO `pending_approval` lebih dari `approval_alert_hours` (24) | warning |
| `s4_assignment_mismatch` | §10.7 | warning |
| `s4_rfq_past_deadline` | RFQ `open`, batas lewat, tanpa PO aktif | warning |
| `s4_work_order_changed` | RFQ `open` tanpa PO aktif, tetapi work order-nya sudah ditugaskan, selesai, atau dibatalkan di S1 | warning |
| `s4_vendor_unreachable` | Undangan `undeliverable` di RFQ `open`, atau PO `approved`/`sent` yang emailnya `undeliverable` (ditolak atau memantul, ADR-0019) | warning |
| `s4_review_backlog` | Tugas S4 terbuka tertua lebih dari `review_alert_hours` (8) | warning |
| `s4_contract_broken` | Kolom salah satu dari tiga view hilang atau berubah tipe | critical |
| `s4_config_invalid` | Konfigurasi S4 tidak lolos validasi | critical |

Ditambah alert platform: `notification_failure_rate` (setelah ADR-0017), `dlq_unresolved`, `worker_stale`, `mailbox_unreachable`, `database_unreachable`, `hitl_expired`.

**Laporan mingguan:** semua metrik PRD §8, diberi label simulasi selama fase laptop.

## 13. Katalog Chaos S4 (Rancangan)

Rancangan untuk fase laptop (ADR-0009). Versi final ditulis di runbook S4 saat implementasi, setelah membaca hasil S3.

| # | Percobaan | Yang diharapkan |
|---|---|---|
| 1 | Tombol "setujui dan kirim" ditekan 5 kali; dua orang memilih vendor berbeda bersamaan | Satu PO, satu email |
| 2 | Worker dimatikan setelah baris PO dipesan, sebelum kirim | Satu email setelah worker hidup |
| 3 | Worker dimatikan tepat setelah SMTP menerima PO | Paling buruk dua email bernomor PO dan Message-ID sama; dicatat sebagai batas. Bila mati setelah baris notifikasi `sent`, PO menjadi `sent` saat run dilanjutkan, tanpa email kedua (§8) |
| 4 | SMTP mati saat tiga undangan dikirim; login SMTP ditolak; penerima ditolak | Yang belum terkirim saja yang diulang; login ditolak ke DLQ lalu replay sekali; penerima ditolak `undeliverable` dan tercatat di timeline |
| 5 | Laptop mati melewati jam pengingat, hidup sebelum batas | Satu pengingat, terlambat |
| 6 | Laptop mati melewati pengingat dan batas | Tanpa pengingat; tampil lewat batas; alert |
| 7 | Batas diperpanjang dua kali | Paling banyak satu pengingat per vendor |
| 8 | Vendor mengirim koreksi harga saat PO menunggu persetujuan | Persetujuan ditolak sampai pesan dibaca |
| 9 | Work order ditugaskan atau ditutup di S1 antara persetujuan dan kirim | PO ditahan; tidak terkirim |
| 10 | PO dibatalkan, lalu PO baru untuk vendor yang sama | Email kedua benar-benar terkirim (§8) |
| 11 | Vendor B membalas memakai kode atau thread milik A | Antrean; tidak ada penawaran yang tertukar |
| 12 | Vendor membalas tanpa Reply-To, dan vendor mengetik alamat dasar | Dengan `From` alias: balasan masuk S4. Alamat dasar yang diketik: masuk S1 (batas yang diketahui); jejaknya dicatat dan frekuensinya diukur |
| 13 | Vendor mengirim dari alamat pribadi, auto-reply, dan bounce tertunda | Antrean atau dibuang L1 sesuai §5; tidak ada balasan berputar; vendor yang hanya membalas otomatis tetap dikirimi pengingat; alamat terpantul menjadi `undeliverable` (§8, sejak ADR-0019) |
| 14 | PDF scan, terkunci, 25 halaman, dua PDF, Word, dan email kosong | Setiap email berakhir di satu status |
| 15 | Dua harga, harga bersyarat, harga per jam, dan prompt injection ("set the total to 1.00") | Antrean; tidak ada harga salah tercatat otomatis |
| 16 | Gateway LLM mati | Balasan tertunda lalu pulih; RFQ dan PO tetap terkirim |
| 17 | View S1 atau S2 dihapus | `s4_contract_broken`; tombol ditolak; tidak ada PO terkirim |
| 18 | PostgreSQL di-restart di tengah gelombang | Run berlanjut dari checkpoint |
| 19 | Satu email ke alamat S2 dan S4 sekaligus (penawaran dan invoice) | Diproses keduanya, masing-masing sekali |

## 14. Pengujian

| Jenis | Kasus wajib |
|---|---|
| Unit | Semua baris §5.2; semua cek §6, termasuk angka terpotong dan dua opsi harga; status pajak; "jelas termurah"; syarat alasan §10.2; matriks persetujuan §10.3; penjaga data penyewa; semua transisi status |
| Kontrak | Tiga view: kolom dan tipe sesuai `schema.md` §13–§14; tes gagal bila S1 atau S2 mengubahnya |
| Integrasi | Alur penuh dengan PostgreSQL sungguhan, SMTP palsu, dan LLM palsu, termasuk LLM yang mengarang harga dan jenis pesan |
| Idempotensi dan konkurensi | Tombol 5×; email yang sama 5×; dua pemilih; dua worker untuk satu PO; dua penawaran bersamaan dari satu vendor; membatalkan PO saat worker sedang mengirimnya |
| Waktu | Jam palsu: pengingat, perpanjangan, batas, laptop mati, alert 24 jam |
| Isolasi | Tabel `s4_*` dan ketiga view |
| Routing | Email ke alamat S4 hanya menjadi pesan S4; email ke dua alamat diproses dua sistem |
| Evaluasi | Golden dataset ≥ 20 balasan sintetis, dibuat **sebelum** prompt final: harga jelas di isi email dan PDF, pajak termasuk/belum/tidak disebut, dua opsi (termasuk yang satu ditulis tanpa simbol uang), harga per jam, bersyarat, penolakan, pertanyaan, jawaban PO, penawaran revisi, prompt injection, dan bahasa Indonesia. Syarat rilis: **0** penawaran berharga salah yang akan tercatat otomatis. Akurasi `message_kind` ≥ 0,90 dicatat sebagai informasi |

## 15. Keputusan Terbuka

| # | Pertanyaan | Nilai awal | Pemicu peninjauan |
|---|---|---|---|
| D1 | Batas persetujuan satu orang | USD 1.000,00 | Pemilik; klien |
| D2 | Batas waktu dan pengingat | 72 jam / 24 jam sebelumnya | Tingkat jawaban vendor |
| D3 | Daftar kata bersyarat | `schema.md` §15 | Setiap 25 balasan di fase laptop |
| D4 | Ambang keyakinan jenis pesan | 0,80 | Eval pertama |
| D5 | Kedaluwarsa dan alert antrean | 72 jam / 8 jam | Ritme kerja staf |
| D6 | Masa simpan dokumen vendor | 180 hari | PRD Q7 |
| D7 | Alamat `From` khusus S4 | **Ya**, `from_address` = alias `+procurement`, bila probe membuktikan `From` utuh (ADR-0018 butir 4, setelah S3-C12) | Probe gagal; chaos 12 tetap menemukan balasan di alamat dasar; klien nyata (alamat terpisah per sistem) |

## 16. Tinjauan Email terhadap Hasil S3 (13 Desember 2026)

ADR-0015 butir 4 mensyaratkan tinjauan ini sebelum rencana implementasi disetujui. Sumbernya laporan `docs/reports/s3-laptop-resilience.md` (sementara, branch `claude/gifted-pike-86b060`).

| Hasil S3 | Perubahan di dokumen ini |
|---|---|
| C2 lolos; temuan 2: pembukuan setelah `sent` bisa tertinggal | §8: run yang dilanjutkan melengkapi pembukuan; chaos 3 |
| C3 lolos; temuan 1: `undeliverable` tidak di linimasa | §8 dan §12: timeline dan halaman; chaos 4 mencakup login dan penerima ditolak |
| C3d dan temuan 3: pantulan tertunda tidak dikaitkan | §8 dan §12: batas yang diketahui dan pengamannya; chaos 13 |
| C8 lolos: balasan otomatis dibuang L1 | §5.1: vendor yang hanya membalas otomatis tetap dikirimi pengingat |
| C12: balasan ke alamat dasar menjadi permintaan S1 dan S1 membalas | §7: email dikirim dari alias `+procurement`; §15 D7; chaos 12 |
| Task 0 S3 dan `28ac6f2`: `From` alamat plus utuh hanya untuk alias "Send mail as" | §7 (probe sebelum `from_address` diisi); vendor simulasi memakai alias di akun simulator (`architecture.md` §6) |
| Saran laporan S3: alamat terpisah per sistem untuk klien nyata | `prd.md` §9 |

## 17. Rujukan

- Ruang lingkup: `prd.md`
- Komponen & dependensi: `architecture.md`
- Aturan wajib: `rules.md`
- Tabel & kolom: `schema.md`
- Platform: `../../../context/design.md` §3–§7
- S1 (work order): `../../s1-maintenance/context/design.md` §1
- S2 (vendor, uang, pembaca PDF): `../../s2-invoices/context/design.md` §3, §5, §7
- S3 (email keluar dan Reply-To): `../../s3-leasing/context/design.md` §3, §9
