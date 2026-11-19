# PRD Sistem S2 — Invoice Capture & Work-Order Matching

> **Status:** Disetujui pemilik pada 18 November 2026: ruang lingkup fase 1, keputusan D1–D4, dan kriteria penerimaan AC-1 sampai AC-12. Dibangun dan diuji 19 November 2026; fase laptop selesai 20 November 2026 dengan usulan "lulus dengan catatan" (`docs/reports/s2-laptop-resilience.md`), menunggu keputusan pemilik.
> **Tanggal:** 18 November 2026
> **Sistem:** `s2-invoices` (Sistem 2 dari roadmap platform)
> **Context induk:** `context/prd.md` §7
> **Keputusan:** ADR-0010 (ruang lingkup fase 1), ADR-0011 (platform untuk dua sistem)

---

## 1. Ringkasan

Sistem ini membaca invoice (tagihan) vendor yang masuk lewat email, lalu memeriksa setiap invoice terhadap work order yang dibuat S1: apakah pekerjaannya memang dipesan, sudah selesai, dikerjakan oleh vendor yang menagih, dan apakah invoice ini belum pernah masuk sebelumnya.

Yang dijual bukan "AI yang membaca PDF". Yang dijual adalah **tidak ada invoice yang dibayar dua kali, dan tidak ada invoice untuk pekerjaan yang tidak dipesan atau belum selesai yang lolos tanpa dilihat manusia**.

Fase 1 berhenti di dua hasil: **cocok** (siap dibayar) atau **perlu diperiksa manusia**. Sistem tidak membayar, tidak menulis ke software akuntansi, dan tidak mengirim email ke vendor.

## 2. Masalah

Pada operator properti, invoice vendor perbaikan biasanya diperiksa manual oleh staf keuangan:

| Kejadian | Akibat |
|---|---|
| Vendor mengirim ulang invoice yang sama sebagai pengingat | Dibayar dua kali bila staf tidak ingat sudah membayarnya |
| Vendor mengirim invoice koreksi dengan nomor sama tetapi nominal berbeda | Dua versi beredar; salah satunya bisa dibayar |
| Invoice untuk pekerjaan yang belum selesai, atau tidak pernah dipesan | Uang keluar tanpa pekerjaan |
| Invoice menyebut pekerjaan yang ditugaskan ke vendor lain | Membayar pihak yang salah |
| Hitungan invoice salah (jumlah baris tidak sama dengan total) | Bayar lebih atau kurang |
| Staf keuangan harus bertanya ke coordinator "pekerjaan ini sudah selesai?" | Bolak-balik, invoice menumpuk, vendor telat dibayar |

**Label bukti:** pola di atas adalah **asumsi** dari laporan industri (`context/prd.md` §2 butir 1–2), belum diverifikasi pada klien nyata. Fase laptop memakai vendor dan invoice simulasi (ADR-0009), jadi setiap klaim hasil harus menyebutnya sebagai simulasi.

## 3. Pengguna

| Peran | Hubungan dengan sistem |
|---|---|
| **Staf keuangan / AP** (*accounts payable*, bagian utang usaha) | Pengguna utama: memeriksa antrean S2 dan membuat ekspor CSV |
| **Controller / finance manager** | Melihat invoice di atas ambang nilai |
| **Maintenance coordinator** | Menutup work order di S1. S2 tidak mengubah apa pun di S1 |
| **Vendor** | Mengirim invoice. **Bukan pengguna**, dan tidak menerima pesan apa pun dari S2 di fase 1 |
| **COO** | Melihat metrik: persentase cocok otomatis, duplikat yang dicegah, waktu proses |

Catatan fase 1: belum ada peran khusus keuangan. Keputusan di antrean S2 boleh diambil `admin` dan `coordinator`; `property_manager` hanya membaca, sama seperti di S1. Lihat Q2.

## 4. Ruang Lingkup Fase 1

### 4.1 Empat keputusan pemilik (18 November 2026)

| # | Keputusan | Pilihan | Alternatif yang tidak dipilih |
|---|---|---|---|
| D1 | Kanal masuk | Alamat plus (`<mailbox>+invoices@…`) di mailbox Gmail uji yang sama dengan S1. Satu koneksi IMAP; poller memilah ke S1 atau S2 dari alamat tujuan | Mailbox terpisah; upload manual di `/ui` |
| D2 | Format | PDF yang berisi teks, atau invoice yang ditulis di badan email. Scan, foto, PDF terkunci, atau PDF rusak masuk antrean manusia sebagai "tidak terbaca", tidak dibuang | PDF berteks saja; OCR/model gambar |
| D3 | Aturan cocok | Cocok otomatis hanya bila invoice menyebut **tepat satu** nomor MR S1, work order-nya sudah selesai, dan vendornya sama. Tanpa nomor MR: antrean manusia dengan daftar kandidat. Nominal hanya dicek hitungannya dan ambang nilainya | Menebak kandidat tunggal; menambah nominal disetujui ke S1 |
| D4 | Ujung fase 1 | Berhenti di `matched` ("siap dibayar") ditambah ekspor CSV. Tidak ada email ke vendor, tidak ada tulis ke akuntansi | Tombol setujui bayar; tanda terima ke vendor |

Alasan D3 perlu dicatat: **work order S1 tidak menyimpan harga atau nominal yang disetujui**, dan nama vendor di work order diketik bebas oleh coordinator (`s1_work_orders.assignee_ref`). Karena itu fase 1 tidak bisa membandingkan nominal invoice dengan nominal yang disetujui.

### 4.2 Termasuk dan tidak termasuk

| Termasuk | Tidak termasuk |
|---|---|
| Intake dari alamat plus di mailbox yang sama dengan S1 | Mailbox kedua, upload manual, WhatsApp, portal vendor |
| Satu PDF lampiran = satu invoice; badan email = invoice bila tidak ada PDF | Satu PDF berisi beberapa invoice; satu invoice untuk beberapa work order |
| Membaca teks PDF dengan pustaka lokal | OCR, model gambar, layanan pembaca dokumen pihak ketiga |
| Ekstraksi terstruktur oleh LLM: vendor, nomor, tanggal, mata uang, baris, subtotal, pajak, total, nomor MR | Validasi tarif pajak; konversi mata uang |
| Cek deterministik: hitungan, angka benar-benar tertulis, mata uang, vendor dikenal, duplikat, nomor MR, status dan vendor work order, ambang nilai, tanggal | Membandingkan nominal dengan biaya yang disetujui (S1 tidak menyimpannya) |
| Master vendor dari CSV (`npm run vendors`, direncanakan) | Menambah atau mengubah vendor dari `/ui`; onboarding vendor |
| Antrean periksa di `/ui` dengan tiga keputusan: setujui, koreksi, tolak | Persetujuan bayar; pemisahan tugas (orang yang menutup work order boleh juga menyetujui invoice) |
| Ekspor CSV per batch; invoice yang sudah diekspor tidak berubah lagi | Tulis ke QuickBooks/Xero; jadwal bayar; laporan umur utang |
| Log, audit, metrik, alert antrean | Email ke vendor (tanda terima, penolakan) |
| | Credit note, invoice parsial, beberapa invoice untuk satu work order |
| | Mendeteksi perubahan rekening bank vendor (penipuan ganti rekening) |
| | Invoice yang bukan untuk work order (listrik, air, kontrak kebersihan bulanan) selain menolaknya dengan alasan `out_of_scope` |

Alasan pembatasan sama dengan S1: fase 1 harus bisa diselesaikan dan dioperasikan satu orang. Setiap baris di kolom kanan adalah pekerjaan tersendiri, bukan "sekalian".

## 5. Alur Bisnis

1. **Masuk.** Vendor mengirim invoice ke alamat plus invoice tenant. Poller yang sama dengan S1 membaca mailbox dan memilah email dari alamat tujuannya (ADR-0011). Setiap PDF lampiran menjadi satu invoice. Email tanpa PDF: badan email dianggap invoice.
2. **Baca teks.** Teks diambil dari PDF dengan kode lokal, tanpa layanan luar. PDF tanpa teks (scan atau foto), terkunci sandi, atau rusak masuk antrean manusia sebagai "tidak terbaca".
3. **Ekstraksi.** LLM mengubah teks menjadi data terstruktur. Tidak ada penulisan ke mana pun pada langkah ini.
4. **Cek.** Kode deterministik, bukan model, memeriksa angka, vendor, duplikat, nomor MR, work order, dan ambang nilai. Setiap cek dan hasilnya disimpan.
5. **Gerbang.** Semua cek lolos: `matched`. Duplikat persis: `duplicate`. Selain itu: antrean periksa, dengan semua cek yang gagal ditampilkan.
6. **Keputusan manusia.** Setujui (dengan memilih work order), koreksi data lalu cek ulang, atau tolak dengan alasan.
7. **Ekspor.** Staf keuangan membuat batch CSV dari invoice `matched`. Setiap invoice masuk tepat satu batch, lalu dicatat manual di software akuntansi.

## 6. Kriteria Penerimaan Fase 1

Fase 1 dinyatakan memenuhi syarat hanya bila semua kriteria terbukti dengan pengujian atau data uji ketahanan. "Data uji" di sini berarti invoice simulasi.

| # | Kriteria | Cara membuktikan |
|---|---|---|
| AC-1 | **Tidak ada invoice ganda yang siap dibayar.** Email yang sama (Message-ID sama), PDF yang sama (checksum sama), atau vendor + nomor invoice yang sama tidak pernah menghasilkan dua invoice `matched`/`exported` | Uji kirim ganda 5×, kirim ulang PDF lewat email lain, invoice koreksi bernomor sama; indeks unik di database; kueri audit mengembalikan 0 baris |
| AC-2 | **Tidak ada cocok otomatis tanpa dasar.** Invoice hanya menjadi `matched` otomatis bila menyebut tepat satu nomor MR yang tertulis di dokumen, menunjuk work order tenant yang sama, berstatus `completed`, dengan vendor yang sama | Uji untuk setiap cabang gagal: tanpa MR, dua MR, MR tidak ada, MR milik tenant lain, work order belum selesai, vendor beda → semua `needs_review`; kueri verifikasi atas semua invoice `matched` mengembalikan 0 pelanggaran |
| AC-3 | **Satu work order, paling banyak satu invoice aktif** | Indeks unik parsial; uji invoice kedua untuk work order yang sama → `needs_review` alasan `already_invoiced` |
| AC-4 | **Uang dihitung kode, bukan model.** Semua nominal disimpan sebagai bilangan bulat satuan terkecil (sen). Invoice yang hitungannya tidak cocok, atau totalnya tidak tertulis di dokumen, tidak pernah `matched` | Uji unit; uji dengan LLM palsu yang sengaja mengembalikan total salah → `arithmetic_mismatch` atau `amount_not_in_text` |
| AC-5 | **Invoice di atas ambang tidak pernah cocok otomatis** | Uji batas: tepat di ambang → otomatis; ambang + 1 sen → `threshold_exceeded` |
| AC-6 | **Tidak ada invoice yang hilang.** Setiap PDF atau email invoice yang masuk berakhir di tepat satu status (`matched`, `exported`, `needs_review`, `duplicate`, `rejected`) atau terlihat di DLQ, termasuk scan, PDF terkunci, PDF rusak, email tanpa lampiran, dan lampiran terlalu besar | Set kasus tepi + katalog chaos S2; kueri rekonsiliasi: jumlah event S2 = jumlah invoice + jumlah yang dilewati dengan alasan tercatat |
| AC-7 | **Tidak ada salah cocok diam-diam pada golden dataset.** 0 kasus di mana nilai yang salah membuat invoice `matched`. Akurasi per field (vendor, nomor invoice, total, mata uang, nomor MR) ≥ 0,90 dicatat sebagai informasi | `npm run eval` untuk S2 pada ≥ 20 invoice sintetis; laporan eval |
| AC-8 | **Isolasi tenant.** Nomor MR milik tenant lain tidak pernah cocok, dan data S2 satu tenant tidak terlihat dari tenant lain | Uji isolasi |
| AC-9 | **Setiap keputusan bisa dijelaskan dari data.** Setiap invoice punya jejak: diterima, teks dibaca, diekstrak, hasil setiap cek, keputusan (siapa, kapan, alasan), batch ekspor | Jejak lengkap untuk 100% data uji; pemilik menjelaskan 20 kasus acak dari data yang tersimpan, tanpa membaca kode |
| AC-10 | **Ekspor idempoten.** Setiap invoice `matched` masuk tepat satu batch. Mengunduh ulang batch menghasilkan berkas yang sama persis | Uji |
| AC-11 | **S1 tidak terganggu.** Semua tes S1 lulus setelah perubahan platform. Email ke alamat S1 tidak pernah menjadi invoice, dan email ke alamat invoice tidak pernah menjadi permintaan perbaikan | Tes + satu gelombang campuran S1 dan S2 di mailbox yang sama |
| AC-12 | **Cukup cepat.** Invoice mencapai `matched` atau `needs_review` dalam ≤ 5 menit setelah email tiba pada ≥ 95% kasus gelombang uji | Pengukuran dari log dan metrik |

Angka di AC-7 dan AC-12 adalah **target awal**, bukan janji ke klien. Selain AC di atas, fase laptop S2 mengikuti ADR-0009: minimal 100 invoice, seluruh katalog chaos S2, satu run kontinu 24–72 jam, gladi VPS, dan laporan uji ketahanan.

## 7. Metrik yang Dilaporkan

| Metrik | Definisi |
|---|---|
| Invoice masuk | Jumlah invoice per periode |
| % cocok otomatis | Invoice yang mencapai `matched` tanpa sentuhan manusia |
| Alasan periksa | Sebaran `review_reason` (berapa yang gagal karena vendor, MR, hitungan, dst.) |
| Duplikat dicegah | Duplikat persis (otomatis) + duplikat yang dikonfirmasi manusia |
| Nilai duplikat dicegah | Jumlah total nominal invoice duplikat, per mata uang |
| Waktu proses | Dari email tiba sampai `matched` atau `needs_review` |
| Waktu di antrean | Dari `needs_review` sampai keputusan manusia |
| Biaya LLM per invoice | Dari cost ledger |

## 8. Batasan

- Satu tenant, satu mata uang per tenant (simulasi: `USD`), satu bahasa invoice (Inggris).
- Bukti fase laptop adalah bukti simulasi: vendor buatan, invoice buatan, akun Gmail uji (`context/rules.md` §1.7, ADR-0009).
- Sistem ini **bukan** sistem pencatatan keuangan. Software akuntansi klien tetap sumber kebenaran pembayaran.
- Batas Gmail (ADR-0009 butir 4) berlaku bersama untuk S1 dan S2: sekitar 30 email per gelombang dan sekitar 100 per hari.
- Pengirim yang diterima tetap dibatasi `INBOUND_SENDER_ALLOWLIST`; akun vendor simulasi harus ditambahkan.

## 9. Asumsi dan Pertanyaan Terbuka

**Asumsi:**

- A1. Vendor perbaikan mau menulis nomor MR di invoice bila diminta. Tanpa itu, hampir semua invoice masuk antrean manusia.
- A2. Coordinator menutup work order di S1 sebelum invoice-nya diperiksa. Bila tidak, invoice masuk antrean dengan alasan `work_not_completed`.
- A3. Nama vendor yang diketik coordinator saat assign di S1 sama dengan nama atau alias vendor di master vendor.
- A4. Sebagian besar invoice vendor kecil dibuat dari software (PDF berteks), bukan foto.

**Pertanyaan terbuka (tidak menghalangi implementasi fase 1):**

- Q1. Ambang nilai awal `USD 1.000,00` dan mata uang `USD` untuk simulasi. Dipakai sebagai nilai awal di konfigurasi; pemilik boleh mengubahnya.
- Q2. Perlukah peran `finance`, supaya orang yang menutup work order bukan orang yang menyetujui invoice? Ditunda sampai ada pengguna nyata.
- Q3. Berapa lama PDF invoice disimpan? Dokumen keuangan biasanya wajib disimpan bertahun-tahun, tetapi S2 bukan sistem pencatatan. Fase laptop mengikuti retensi platform; angka untuk klien disepakati sebelum ada data nyata.
- Q4. Kapan S1 perlu menyimpan biaya yang disetujui, atau memilih vendor dari daftar saat assign? Pemicu: rasio `vendor_mismatch` tinggi di uji ketahanan, atau pemilik ingin cek nominal.
- Q5. Bagaimana menangani invoice yang bukan untuk work order (utilitas, kontrak bulanan) pada klien nyata? Fase 1 hanya menolaknya dengan alasan `out_of_scope`.

## 10. Rujukan

- Context platform: `context/prd.md`, `context/architecture.md`, `context/design.md`, `context/rules.md`, `context/schema.md`
- Sistem yang dibaca: `systems/s1-maintenance/context/` (work order dan nomor MR)
- Rancangan sistem ini: `architecture.md`, `design.md`, `rules.md`, `schema.md` (satu folder)
- Keputusan: `docs/adr/0010-s2-invoice-matching-fase-1.md`, `docs/adr/0011-platform-dua-sistem.md`
- Rencana: `docs/plans/s2-invoices-fase-1.md`
