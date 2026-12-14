# S4 — Uji ketahanan di laptop (beban + chaos)

> **Status:** berjalan, mulai 14 Desember 2026. Milestone: **belum diputuskan.** Laporan ini diisi setiap ada kemajuan dan di-commit, supaya bisa dilanjutkan sesi lain.
> **Dasar:** ADR-0009, ADR-0016 butir 5, ADR-0018, runbook `docs/runbooks/s4-procurement-operations.md` §5, rencana `docs/plans/s4-procurement-fase-1.md` Task 11.
> **Label:** semua angka berasal dari **simulasi**: vendor, harga, dan work order buatan, akun Gmail uji. Bukan pemakaian klien. Angka "penghematan" tidak boleh diklaim (ADR-0016).

## 0. Rencana harian dan kemajuan

Bagian ini dipakai selama fase berjalan, lalu diringkas saat laporan selesai.

### 0.1 Kendala yang membentuk rencana

- **Work order.** Satu work order hanya boleh punya satu RFQ yang belum dibatalkan. Saat ini hanya **3** work order S1 yang bisa dimintakan harga (`triage_ready`, bukan darurat, belum ditugaskan, belum punya RFQ). 100 balasan vendor butuh sekitar 30 RFQ lagi. Work order baru dibuat lewat simulator S1 (`npm run simulate -- send`), sama seperti penyewa sungguhan. Kira-kira 6 dari 10 email S1 menjadi work order yang bisa dimintakan harga (sisanya darurat atau masuk antrean S1). Jadi butuh sekitar 40 email S1, dan email itu sekaligus menjadi lalu lintas gelombang campuran (AC-12).
- **Kuota Gmail** (ADR-0009 butir 4) dibagi S1–S4: paling banyak sekitar 30 email per gelombang, berjarak minimal 10 detik. Satu RFQ dengan 3 vendor menghasilkan sekitar 10 email (3 undangan, 3 balasan, kadang pengingat, PO, jawaban PO, kabar penutupan). Satu email S1 menghasilkan 3 email (masuk, konfirmasi ke penyewa, notifikasi coordinator). Target: paling banyak sekitar 150 email per hari dari kedua akun.
- **Waktu sungguhan.** Pengingat dikirim `reminder_before_hours` (24 jam) sebelum batas. RFQ biasa di gelombang memakai batas **26 jam**, sehingga vendor yang menunda jawaban mendapat pengingat sekitar 2 jam setelah undangan, masih di sesi yang sama. RFQ AC-6 memakai **72 jam** sungguhan.
- **Satu run per waktu.** Poller, worker, dan server dijalankan dari folder utama (supaya `.env` dan `data/attachments` yang sama dipakai), dengan skrip dari folder worktree ini. `npm run session` tidak dipakai, karena memanggil Docker Compose dari folder worktree.

### 0.2 Rencana: dipadatkan menjadi satu hari (keputusan pemilik)

Rencana awal empat hari (Senin 14 sampai Kamis 17 Desember, commit `363249e`) **dipadatkan menjadi satu sesi, Senin 14 Desember mulai sekitar 16.30 WIB**, atas keputusan pemilik (§0.4). Yang tetap butuh waktu sungguhan berjalan sendiri sesudahnya.

| Jam WIB (perkiraan) | Isi | Status |
|---|---|---|
| 16.30 | Persiapan tanpa email. **Gelombang campuran AC-12** (3 RFQ × 3 vendor dari 3 work order tersisa; lalu bersamaan email S1, invoice S2, email S3, dan balasan vendor S4). **RFQ AC-6** 72 jam dikirim | belum |
| 17.00–19.30 | Gelombang S4 sampai sekitar 60 balasan. Chaos berupa email: C1, C8, C10, C11, C12, C13, C14, C15, C19. Tinjauan antrean ke-25 dan ke-50 | belum |
| 19.30–21.00 | **C5 dan C6 versi padat** (0.3): konfigurasi sementara, worker dimatikan sekitar 80 menit. Selama itu **gladi VPS** | belum |
| 21.00–23.00 | Sisa gelombang sampai ≥ 100 balasan. Chaos proses: C2, C3, C4, C7, C9, C16, C17, C18. Tinjauan antrean ke-75 dan ke-100 | belum |
| 23.00 | Laporan. Pemilik: satu email tulisan tangan, menjelaskan 20 kasus acak (AC-13), keputusan milestone | belum |
| **Rabu 16 – Kamis 17 Des** | **RFQ AC-6 (72 jam) berjalan sendiri.** Pemilik mematikan laptop melewati jam pengingat (Rabu, ditulis di §6), menyalakannya lagi sebelum batas (Kamis), lalu hasilnya diperiksa | belum |

Work order tambahan: sebagian dari simulator S1 di gelombang campuran, sisanya dengan **membatalkan sebagian RFQ setelah semua penawarannya masuk** (alasan tertulis, §10.6 desain), sehingga work order-nya bisa dimintakan harga lagi. Ini mengurangi email S1 sekitar 80.

### 0.3 Catatan pelaksanaan

- **C5 dan C6 versi padat** butuh perubahan konfigurasi bertanggal (rules §8.3; schema §15 mengizinkan batas diturunkan di fase laptop). Dengan `reminder_before_hours` 24 dan `deadline_min_hours` 24, "laptop mati melewati pengingat" butuh mati berjam-jam. Untuk satu sesi: `reminder_before_hours` 1 dan `deadline_min_hours` 2, lalu dua RFQ dikirim: **C5** batas 3 jam (pengingat +2 jam, batas +3 jam) dan **C6** batas 2 jam (pengingat +1 jam, batas +2 jam). Worker dimatikan dari sekitar +50 menit sampai +2 jam 10 menit (laptop "mati"). Saat worker hidup lagi: C6 tanpa pengingat, lewat batas, alert; C5 satu pengingat terlambat. Konfigurasi dikembalikan ke 24 dan 24 segera setelah kedua RFQ terkirim. Jam pengingat dihitung saat RFQ dikirim, jadi RFQ lain tidak terpengaruh. "Laptop mati" di sini adalah worker mati; poller dan database tetap hidup. Uji laptop mati sungguhan ada di RFQ AC-6.
- **Simulator perlu satu opsi kecil:** menahan semua undangan RFQ tertentu sampai pengingatnya tiba (untuk RFQ AC-6, C5, dan C6). Opsi `--hold` yang ada memilih undangan secara acak tetap.
- Setiap gelombang: `simulate:procurement -- report --inbox` dan kueri penjaga §3.
- Cara menjalankan proses: dari folder utama (`.env` dan `data/attachments` di sana), dengan skrip dari folder worktree ini, misalnya `node .claude/worktrees/s4-laptop-phase-168a41/scripts/worker.ts`. Log simulator S4 ada di `logs/` worktree ini (tidak di-commit; log gelombang 1 disalin dari worktree `s4-build-8a9696`).

### 0.4 Keputusan pemilik

**14 Desember 2026, sekitar 16.00 WIB (chat sesi S4 Task 11, jawaban "Ya, padatkan hari ini")**, atas pertanyaan "Jalankan versi padat hari ini?" yang menyebut isi persetujuannya:

| # | Keputusan | Status |
|---|---|---|
| 1 | Mengirim email sungguhan S1–S4 dalam satu hari, sekitar 300–400 email dari kedua akun. Ini di atas pedoman ADR-0009 butir 4 ("minimal dua hari uji"); risiko akun operator dikunci Gmail sementara diterima. Pengaman: paling banyak 30 email per gelombang, jarak ≥ 10 detik, berhenti bila Gmail menolak. Balasan vendor dibaca model sungguhan (DeepSeek lewat gateway laptop) | disetujui |
| 2 | Chaos yang merusak di database dev: rename view (C17), `docker restart operator-platform-db` (C18), worker yang dinyalakan sesi ini dimatikan paksa (C2, C3), server SMTP palsu (C4) | disetujui |
| 3 | Perubahan konfigurasi S4 sementara untuk C5 dan C6 (0.3), bertanggal | disetujui |
| 4 | **Run kontinu dipersingkat** seperti S1–S3: sesi malam ini, beberapa jam dengan keempat sistem menyala. Uptime 24 jam ke atas dan alert malam hari untuk S4 pindah ke fase VPS (ADR-0009 riwayat 14 Desember 2026) | disetujui |
| 5 | Gladi VPS di laptop (proyek Docker terpisah, beberapa panggilan model sungguhan dari dalam container) | disetujui |
| 6 | RFQ AC-6 72 jam selesai Kamis 17 Desember, setelah laporan ini; milestone hari ini paling jauh "lulus dengan syarat" | disetujui |
| 7 | **14 Desember sekitar 16.10 WIB, jawaban "Lengkap, ±3 jam":** C5 dan C6 versi langsung (0.3) **dilewati**. Keduanya tertutup oleh tes jam palsu (`rfq-send.test.ts`) dan oleh RFQ AC-6 72 jam. RFQ C6 yang sudah terkirim (RFQ-2026-0007) dibatalkan, dan konfigurasi dikembalikan ke 24 dan 24 (dua baris `s4.config_changed` di `audit_log`) | disetujui |

### 0.5 Log kemajuan

| Waktu (WIB) | Kemajuan | Commit |
|---|---|---|
| 14 Des 15.40 | Rencana empat hari ditulis | `363249e` |
| 14 Des 16.00 | Pemilik memadatkan fase menjadi satu sesi hari ini (0.4) | `eb668b5` |
| 14 Des 15.58–16.51 | Proses dinyalakan. RFQ AC-6 dikirim. Gelombang campuran AC-12 lulus (§5). Gelombang 3 dan 4, chaos berupa email (C11–C15, C19), C1, C8, C10 (sebagian), C16. Gladi VPS lulus (§11). Simulator ditambah `recycle`, `queue`, `api`, dan daftar tahan | `781079f` |
| 14 Des 16.51 – 15 Des 04.20 | **Sesi terputus; laptop mati semalam.** Proses terakhir menulis log pukul 16.50 WIB. Docker dan semua proses mati. Ini menjadi "laptop mati" sungguhan untuk pengingat RFQ-2026-0005 (jatuh 14 Des 17.59) dan RFQ gelombang 4 (sekitar 18.30): diperiksa setelah proses menyala lagi (§6) | (commit ini) |

## 1. Lingkungan

- Laptop Windows 11, Docker Desktop (PostgreSQL 16 dev, `operator-platform-db`), Node 24. Poller, worker, dan server berjalan sebagai proses terpisah, dengan S1, S2, S3, dan S4 menyala bersama.
- Mailbox operator: akun Gmail uji yang sama dengan S1–S3. Alamat S4 adalah alamat plus `…+procurement@…`, dan email S4 dikirim **dari** alamat itu (alias "Send mail as", probe Task 10 lulus). `INBOUND_SENDER_ALLOWLIST` aktif.
- Vendor: akun Gmail uji simulator dengan empat alias `+vendora` sampai `+vendord`, diimpor sebagai 4 vendor S2. Staf: dua token (`coordinator` dan `admin`) yang keduanya dipegang pemilik (ADR-0016, konsekuensi "aturan dua orang").
- Work order: dari S1 di tenant uji `tnt_dev01`.
- LLM: gateway lokal, `DeepSeek-V4.1-Flash` (ADR-0007), prompt `quote-extract-v1`.
- Kode di awal fase: `e672214` (S4 Task 1–10 di `main`, 475/475 tes lulus).

## 2. Eval

`docs/reports/eval-s4-extract-v1.md`: 28 balasan sintetis, model sungguhan, suhu 0, dua jalan identik. **0** harga salah tercatat otomatis (syarat rilis), akurasi jenis pesan 1,0, gerbang sesuai 26/28; dua beda tetap ke antrean.

## 3. Beban

| Gelombang | Isi | Hasil |
|---|---|---|
| 1 (Task 10, 14 Des) | 3 RFQ × 2 vendor: 6 balasan, 2 jawaban PO | 6/6 sesuai harapan; 2 PO disetujui, terkirim sekali, diterima |
| 2 = campuran (14 Des 15.59) | RFQ AC-6 (2 vendor, ditahan); 2 RFQ × 3 vendor; 3 balasan S4 bersama 8 email S1, 6 invoice S2, 6 email S3 | §5. RFQ-2026-0005 ditahan seluruhnya sampai pengingat (lihat §9 no. 5) |
| 3 (14 Des 16.17) | 6 RFQ × 3 vendor + 2 RFQ chaos × 3 vendor; 19 balasan (termasuk 1 jawaban PO); 16 email chaos | Laporan simulator: 27 balasan, semua sesuai harapan kecuali `two_options` (2× "alasan lain", tetap ke antrean); **AC-4 0**; AC-7 44 = 44; AC-14 27/27 ≤ 5 menit |
| 3b (14 Des 16.34) | 14 email: 7 jawaban PO, koreksi harga | 7 PO tercatat diterima |
| 4 (14 Des 16.38) | 4 RFQ × 3 vendor; 11 balasan saat LLM mati (C16) | Semua selesai setelah replay (§4 C16) |

Total pesan vendor di S4 (balasan penawaran, jawaban PO, dan email chaos) per 14 Des 16.51: **70 event = 70 pesan.** Target 100. Email tulisan tangan pemilik: 0. Work order: 8 baru dari dua gelombang S1 tambahan (12 dan 10 email), dan 1 dari RFQ yang dibatalkan setelah semua vendor menjawab (`recycle`).

**Penjaga (SQL dan kotak masuk simulator):** diisi setelah setiap gelombang.

| Pemeriksaan | Hasil terakhir |
|---|---|
| Event S4 = pesan (AC-7) | 70 = 70 (14 Des 16.51) |
| Pesan tertinggal di `received` tanpa run hidup atau DLQ | 0 |
| Kueri audit AC-1 | 0 baris |
| Email S4 yang sama tiba dua kali (AC-2) | 0 |
| Harga salah tercatat otomatis (AC-4) | 0 |
| Diproses ≤ 5 menit (AC-14) | 27/27 gelombang tanpa gangguan buatan (sampai gelombang 3) |

## 4. Katalog chaos S4

| # | Yang dirusak | Hasil |
|---|---|---|
| S4-C1 | "Approve and send" 5×; dua orang memilih vendor berbeda bersamaan | Lulus. `chaos double-click`: dua token memilih vendor berbeda bersamaan → 200 dan 409; "approve" 5× paralel → lima kali 200 (idempoten), **satu PO (PO-2026-0004), satu baris `po_issue`, satu email**. Kueri AC-1: 0 baris |
| S4-C2 | Worker mati setelah baris PO dipesan | belum |
| S4-C3 | Worker mati tepat setelah SMTP menerima PO | belum |
| S4-C4 | SMTP mati; login ditolak; penerima ditolak | belum |
| S4-C5 | Laptop mati melewati jam pengingat, hidup sebelum batas | Dilewati sebagai uji padat (0.4 no. 7). Laptop mati semalam 14–15 Des melewati jam pengingat RFQ-2026-0005 dan gelombang 4: hasilnya di §6 |
| S4-C6 | Laptop mati melewati pengingat dan batas | Dilewati (0.4 no. 7); tertutup tes jam palsu |
| S4-C7 | Batas diperpanjang dua kali | belum |
| S4-C8 | Koreksi harga saat PO menunggu persetujuan | Lulus. Koreksi harga dari vendor saat PO-2026-0005 menunggu persetujuan → persetujuan ditolak (`vendor_message_open`). Setelah koreksi dicatat (USD 559,00 → 518,00), persetujuan PO lama tetap ditolak ("the quote this PO was made from is superseded"). PO lama dibatalkan, vendor dipilih lagi dengan harga baru. Temuan §9 no. 6 |
| S4-C9 | Work order berubah di S1 antara persetujuan dan kirim | belum |
| S4-C10 | PO dibatalkan, lalu PO baru ke vendor yang sama | Sebagian. PO-2026-0010 (diterima) dibatalkan → email `po_cancel` terkirim, RFQ-2026-0008 terbuka lagi; vendor yang sama dipilih lagi → PO-2026-0013. Persetujuannya ditolak sementara karena vendor itu punya balasan yang belum diproses (C16 sedang berjalan). Belum: PO kedua terkirim |
| S4-C11 | Vendor B memakai kode atau thread milik A | Lulus. Vendor B membalas di thread A dengan kode A → `needs_review` (`sender_mismatch`), tidak ada penawaran di A |
| S4-C12 | Balasan tanpa Reply-To; balasan ke alamat dasar | Sesuai batas yang diketahui. Tanpa Reply-To (ke alamat `From` alias) → **tercatat di S4** (USD 559,00). Ke alamat dasar → menjadi permintaan S1 `MR-2026-0170` (`needs_info`), dan **S1 mengirim email "A few details we still need" ke vendor**, sama seperti S3-C12. 1 dari 1 balasan ke alamat dasar. Email manual pemilik ke alamat dasar: belum |
| S4-C13 | Alamat pribadi vendor, auto-reply, pantulan tertunda | Sebagian. Alamat pribadi → `needs_review` (`sender_mismatch`), tanpa penawaran. Auto-reply (`Auto-Submitted`) → dibuang filter L1, tidak menjadi pesan S4. Pantulan tertunda: belum |
| S4-C14 | PDF scan, terkunci, 25 halaman, dua PDF, Word, email kosong | Lulus. Scan, terkunci, 25 halaman, email kosong → `unreadable`; dua PDF → `multiple_documents`; Word → `unread_attachment`. Semua `needs_review`, satu status masing-masing |
| S4-C15 | Dua harga, bersyarat, per jam, prompt injection | Lulus. Dua harga dan per jam → `missing_total` + `conditional_price`; bersyarat → `conditional_price`; prompt injection → `ambiguous_amount`. **0 harga tercatat otomatis** |
| S4-C16 | Gateway LLM mati | Lulus, dengan temuan §9 no. 7. Worker dinyalakan dengan `LLM_BASE_URL` ke port mati (gateway tidak dimatikan), lalu 11 balasan dikirim. Hasil: `RETRY_SCHEDULED` (30, 60, 120 detik), lalu 8 run ke DLQ dan alert `dlq_unresolved` critical. Selama itu email pembatalan PO (C10) dan PO tetap terkirim. Worker dinyalakan lagi dengan gateway normal, `dlq replay all --actor …`: 8 run diputar ulang, semua balasan selesai, event = pesan (70 = 70), 0 pesan ganda |
| S4-C17 | View S1 atau S2 dihapus | belum |
| S4-C18 | PostgreSQL di-restart di tengah gelombang | belum |
| S4-C19 | Satu email ke alamat S2 dan S4 sekaligus | Lulus. Satu email ke `+invoices` dan `+procurement` → 1 event S2 (invoice `needs_review`: `not_an_invoice`) dan 1 pesan S4, masing-masing sekali |

## 5. Gelombang campuran (AC-12)

14 Desember 15.59–16.02 WIB: setelah 2 RFQ × 3 vendor dikirim, simulator S1, S2, S3, dan S4 mengirim bersamaan dari akun simulator ke mailbox yang sama: 8 email S1, 6 invoice S2, 6 email S3, 3 balasan vendor S4 (3 lainnya ditahan, §9 no. 5).

- **23/23 masuk ke sistemnya sendiri** (event: 8 `maintenance.request.received`, 6 `invoice.document.received`, 6 `leasing.inquiry.received`, 3 `procurement.message.received`). 0 email S1–S3 menjadi pesan S4, dan 0 balasan vendor menjadi permintaan S1, invoice, atau inquiry.
- S1: 7/8 sesuai harapan (3 `triage_ready`; antrean `rule_conflict` ×3 dan `possible_duplicate` ×1). Satu email "rutin" masuk `possible_duplicate` karena tenant uji sudah punya permintaan dengan unit dan kata-kata yang sama dari gelombang S1 lama; itu benar menurut S1.
- S2: 6/6 sesuai harapan (2 `matched`; `threshold_exceeded`, `unreadable`, dan 2× `no_reference`).
- S3: 6/6 (5 `attached` dengan balasan, 1 email vendor `needs_review` `not_rental`).
- S4: 3/3 sesuai harapan (1 tercatat, 2 antrean).

## 6. Waktu tunggu sungguhan (AC-6)

**RFQ-2026-0004** (work order `MR-2026-0141`, 2 vendor, ditahan seluruhnya di simulator sampai pengingat tiba):

| | Waktu (WIB) |
|---|---|
| Dikirim | Senin 14 Des 15.59 |
| Jam pengingat (`resume_at`) | **Rabu 16 Des 15.59** |
| Batas | **Kamis 17 Des 15.59** |

Yang harus terjadi: laptop (atau worker) mati melewati Rabu 15.59, lalu menyala sebelum Kamis 15.59 → tepat satu pengingat per vendor, terlambat; vendor membalas setelah pengingat; batas tetap berlaku dan terlihat. Hasil: belum.

## 7. Run kontinu

Dipersingkat atas keputusan pemilik 14 Desember 2026 (0.4 no. 4).

## 8. Tinjauan alasan antrean (rules §8.5)

Setiap 25 balasan: sebaran `review_reasons` pesan S4 dan apakah generator atau aturannya yang salah.

| Setelah balasan ke- | Sebaran | Catatan |
|---|---|---|

## 9. Temuan dan perbaikan

| # | Temuan | Ditemukan oleh | Tindakan |
|---|---|---|---|
| 1 | **Keenam undangan RFQ masuk folder Spam** akun simulator. Email probe dan email PO (di thread yang sudah dibalas vendor) masuk kotak masuk | Gelombang 1 | Simulator membaca Spam dan mencatat foldernya. Risiko untuk klien nyata: perlu alamat dan domain pengirim sendiri, dan pemantauan Spam (§10) |
| 2 | Satu undangan gagal terkirim sementara, berhasil di percobaan kedua tanpa email ganda | Gelombang 1 | Sesuai desain (`RETRY_SCHEDULED` → `COMPLETED`) |
| 3 | Simulator tidak mengisi vendor di S1, jadi `s4_assignment_mismatch` diharapkan menyala 4 jam setelah PO diterima | Gelombang 1 | Bukan kesalahan; dipakai sebagai kejadian nyata AC-10 |
| 4 | **Undangan ke vendor yang sudah pernah membalas tidak lagi masuk Spam.** Dari 34 undangan yang dikirim 14 Des, 0 masuk Spam; 6 undangan gelombang 1 (alamat baru) semuanya di Spam | Laporan `--inbox` | Mendukung §9 no. 1: masalahnya email pertama ke alamat baru. Tetap risiko untuk klien nyata |
| 5 | Pilihan "tahan sampai pengingat" simulator (`--hold`) memakai hash yang hampir sama untuk kode undangan satu RFQ (RFQ-2026-0005-A/B/C: 0,034 / 0,022 / 0,026), jadi yang tertahan selalu satu RFQ utuh, bukan sekitar 20% undangan | Gelombang 2 | Simulator, bukan S4. Dibiarkan: tetap menghasilkan pengingat sungguhan |
| 6 | **Satu pesan vendor yang belum diputuskan, di RFQ mana pun, menahan persetujuan semua PO ke vendor itu** (cek `vendor_message_open` memakai `rfq_vendor_id` **atau** alamat pengirim). Jawaban "kami terima PO" selalu masuk antrean (`po_answer`), jadi setiap jawaban PO menahan PO lain ke vendor yang sama sampai staf menutupnya. Di simulasi (4 vendor untuk semua RFQ) persetujuan berkali-kali tertahan | C8, gelombang 3 | Aman, sesuai desain §10.3 (pesan itu bisa mengoreksi harga). Tetapi beban bagi staf: antrean harus kosong dulu. Usul fase 2: jawaban PO dari thread PO yang jelas "accept" tidak menahan PO lain, atau pesan dikaitkan per undangan saja. Ditanyakan ke pemilik |
| 7 | **Saat LLM mati, PO ke vendor yang balasannya belum diproses tidak bisa disetujui** (status `received` dihitung pesan terbuka). Email keluar (undangan, PO, pembatalan) tetap jalan | C16 | Sesuai aturan no. 6 dan aman. Runbook §4 "LLM mati" perlu menyebutnya |
| 8 | Poller mode `fixture` membaca isi folder sekali per proses; berkas baru baru terbaca setelah poller di-restart | Gladi VPS | Hanya alat gladi. Dicatat di sini |

## 10. Yang belum terbukti di laptop

Diisi di akhir fase. Sudah diketahui:

- **Vendor sungguhan.** Generator dan golden dataset ditulis pembuat yang sama.
- **Filter Spam vendor sungguhan** (§9 no. 1).

## 11. Gladi VPS dan kriteria penerimaan

**Gladi produksi di laptop (14 Desember 16.20–16.40 WIB).** `docker-compose.prod.yml` + `docker-compose.local.yml`, proyek Docker terpisah `s4gladi`, env buangan (hanya pengaturan LLM disalin dari `.env` tanpa ditampilkan), Mailpit. Image dibangun dari kode fase ini; **18 migrasi** di database kosong; tenant, 6 unit S1, S2 dengan 2 vendor, dan S4 dinyalakan dari dalam container. Fixture email S1 diproses dengan **model sungguhan dari dalam container** (`MR-2026-0003` `triage_ready`). Lewat API: RFQ ke 2 vendor, kedua undangan tiba di Mailpit. Balasan vendor (berkas fixture sementara, dihapus lagi) **tercatat otomatis USD 420,00 dalam 3,4 detik**. PO disetujui admin dan tiba di Mailpit: isi = data tersimpan (USD 420,00 termasuk pajak, kode PO dan MR, lokasi dengan unit, Reply-To `+procurement`). 6 panggilan LLM, rata-rata 1,4 detik. HTTPS lewat Caddy menjawab (`/ui/procurement` 303 ke halaman masuk). `backup.sh` lalu `restore-check.sh`: **48 tabel cocok, termasuk 11 tabel `s4_*`**, arsip lampiran terbaca. Backup yang sengaja dipotong dengan checksum asli ditolak (exit 1, checksum tidak cocok). `alerts.ts` bersih; laporan mingguan memuat bagian "S4 procurement (SIMULATION …)". Stack dibongkar beserta volumenya.

| AC | Status | Bukti sejauh ini |
|---|---|---|
| AC-1 | Terpenuhi | Tes (`orders.test.ts`); S4-C1 (satu PO, satu email); kueri audit 0 baris |
| AC-2 | Sebagian | Tes; gelombang 1 tanpa email ganda. Belum: S4-C2, S4-C3, hitungan kotak masuk seluruh fase |
| AC-3 | Sebagian | Tes matriks peran × nilai. Belum: PO di atas USD 1.000,00 dengan dua orang di mailbox sungguhan; baca balik PO yang tiba |
| AC-4 | Sebagian | Eval 0 salah; gelombang 1: 0. Belum: seluruh fase, S4-C15 |
| AC-5 | Sebagian | Tes. Belum: S4-C11, S4-C13 |
| AC-6 | Sebagian | Tes jam palsu. Belum: S4-C5, C6, C7, RFQ 72 jam sungguhan |
| AC-7 | Sebagian | 8 = 8 di gelombang 1. Belum: seluruh fase, S4-C14 |
| AC-8 | Sebagian | Tes. Belum: semua email keluar diperiksa di kotak masuk simulator |
| AC-9 | Sebagian | Tes. Belum: S4-C9 |
| AC-10 | Sebagian | Tes jam palsu. Belum: satu kejadian nyata |
| AC-11 | Terpenuhi (tes) | Tes isolasi semua tabel `s4_*` dan tiga view, 475/475 |
| AC-12 | Terpenuhi | 475/475 tes S1–S4; eval S2 offline; gelombang campuran 23/23 ke sistem yang benar (§5); C19 |
| AC-13 | Belum | Jejak lengkap dan pemilik menjelaskan 20 kasus acak |
| AC-14 | Sebagian | 6/6 di gelombang 1. Belum: seluruh fase |

## 12. Milestone

Belum diputuskan.
