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
| **Rabu 16 – Kamis 17 Des** | **RFQ AC-6 (72 jam) berjalan sendiri.** Pemilik mematikan laptop melewati jam pengingat (Rabu, ditulis di §6), menyalakannya lagi sebelum batas (Kamis), lalu hasilnya diperiksa | Kamis terlewat; diperiksa Jumat 18 Des (§6) |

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
| 15 Des 04.20–05.10 | Docker dan proses dinyalakan lagi. Pengingat terlambat terkirim (§6). Gelombang 5, S4-C2, C3, C4, C7, C9, C10, C17, C18, dan AC-3 dijalankan. **108 pesan vendor, event = pesan.** Lembar 20 kasus untuk pemilik (`s4-laptop-20-kasus.md`) | (commit ini) |
| 15 Des 05.15 | Pemilik menunda milestone sampai hasil RFQ 72 jam Kamis 17 Des (§12) | (commit ini) |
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
| 4b (15 Des 04.24) | 6 balasan atas pengingat terlambat (RFQ-0005, RFQ-0018) | 2 tercatat, 4 antrean; 42–57 detik |
| 5 (15 Des 04.28) | 6 RFQ × 3 vendor; 26 balasan (termasuk 6 jawaban PO); DB di-restart di tengahnya (C18) | 102 event = 102 pesan |
| chaos (15 Des 04.37–04.50) | 2 RFQ chaos C4; 6 balasan saat view S2 hilang (C17) | §4 |

Total pesan vendor di S4 per 15 Des 04.52: **108 event = 108 pesan** (target 100). Menurut S4: 71 penawaran, 21 jawaban PO, 6 menolak, 3 pertanyaan, dan 7 tanpa jenis (chaos lampiran tak terbaca). Dari simulator: 72 balasan penawaran ber-ekspektasi dan 21 jawaban PO; sisanya email chaos (§4). Per 14 Des 16.51 masih 70. Email tulisan tangan pemilik: 0 (satu pada 16 Des, lihat di bawah). Work order: 8 baru dari dua gelombang S1 tambahan (12 dan 10 email), dan 1 dari RFQ yang dibatalkan setelah semua vendor menjawab (`recycle`).

**Penjaga (SQL dan kotak masuk simulator):** diisi setelah setiap gelombang.

| Pemeriksaan | Hasil terakhir |
|---|---|
| Event S4 = pesan (AC-7) | **108 = 108** (15 Des 04.52) |
| Pesan tertinggal di `received` tanpa run hidup atau DLQ | 0 |
| Kueri audit AC-1 | 0 baris |
| Email S4 yang sama tiba dua kali (AC-2) | **0 dari 100** email S4 di kotak masuk dan Spam simulator (laporan `--inbox`). PO tiba dua kali: 0 |
| Harga salah tercatat otomatis (AC-4) | **0** dari 72 balasan ber-ekspektasi. 5 balasan "masuk antrean tanpa diduga" semuanya benar menurut S4: 3 ke RFQ chaos C8 yang sudah punya PO (`po_exists`), 2 ke RFQ C6 yang sudah dibatalkan (`rfq_not_open`). `two_options` dan `revised` "alasan lain" (6): tetap antrean, sama dengan eval |
| Diproses ≤ 5 menit (AC-14) | **64/64 tanpa gangguan buatan.** Laporan simulator: 88,9% dari 72, karena 8 balasan C16 (LLM sengaja dimatikan) baru selesai setelah replay (641–736 detik) |
| Satu penerima per email (AC-8) | 103 baris `s4_notifications`, 0 dengan lebih dari satu alamat |

**Email tulisan tangan pemilik** (16 Desember 11.20 WIB, RFQ-2026-0028): dibalas dari Gmail web berbahasa Indonesia, dari alamat utama akun uji dan bukan dari alias undangan. Isinya satu harga ("$20"), jam mulai, dan kalimat "we have received your order". Diproses dalam 38 detik. Undangan dan harganya terbaca benar (USD 20,00), dan pesan **masuk antrean** dengan tiga alasan: `sender_mismatch` (alamatnya memang lain), `po_answer` (kalimat "received your order", keyakinan 0,6), dan `ambiguous_amount`. Dua yang pertama benar. Yang ketiga adalah temuan no. 14. Staf simulasi mengoreksinya menjadi penawaran USD 20,00 dan harga itu tercatat.

## 4. Katalog chaos S4

| # | Yang dirusak | Hasil |
|---|---|---|
| S4-C1 | "Approve and send" 5×; dua orang memilih vendor berbeda bersamaan | Lulus. `chaos double-click`: dua token memilih vendor berbeda bersamaan → 200 dan 409; "approve" 5× paralel → lima kali 200 (idempoten), **satu PO (PO-2026-0004), satu baris `po_issue`, satu email**. Kueri AC-1: 0 baris |
| S4-C2 | Worker mati setelah baris PO dipesan | Lulus. Worker dinyalakan dengan SMTP palsu yang menerima koneksi tanpa menyapa; setelah PO-2026-0021 disetujui, worker dibunuh 2 detik setelah baris email dipesan (`queued`, run `EXECUTING`). Worker dinyalakan dengan SMTP asli: run diambil lagi setelah 2 menit (attempt 2), **1 baris email, 1 email, 1 `email_sent`**, PO `sent` |
| S4-C3 | Worker mati tepat setelah SMTP menerima PO | Batas yang diketahui, terbukti. SMTP palsu menerima isi PO-2026-0022 utuh tetapi tidak pernah menjawab `250`; worker dibunuh. Kirim ulang lewat SMTP asli memakai **Message-ID yang sama** (`s4ntf_01m9v82t…`), jadi server sungguhan yang sempat menerima akan menghasilkan dua salinan identik. Kotak masuk simulator: 1. Varian "mati setelah baris `sent`" tertutup tes (`rfq-send.test.ts`: tanpa email kedua) |
| S4-C4 | SMTP mati; login ditolak; penerima ditolak | Lulus. (a) SMTP menutup port setelah undangan pertama RFQ-2026-0026: A `sent`, B `failed`, C belum; retry dengan SMTP asli mengirim **hanya B dan C**, A tidak dikirim lagi. (b) Login ditolak 535 saat PO-2026-0023: dicoba ulang sekali, lalu DLQ (`auth`), baris email `failed`; `dlq replay` → 1 email. (c) Penerima ditolak 550 (RFQ-2026-0027, 1 vendor): undangan `undeliverable`, di timeline, alert `s4_vendor_unreachable`. Efek samping alat: PO-2026-0024 ikut ditolak 550 (§9 no. 12) |
| S4-C5 | Laptop mati melewati jam pengingat, hidup sebelum batas | **Lulus, sungguhan.** Laptop mati 14 Des 16.51 sampai 15 Des 04.23 melewati 15 jam pengingat (17.04–18.34), sebelum batas (15 Des 17.59–18.34). Setelah hidup: **tepat 6 pengingat**, 10,5 jam terlambat, hanya ke vendor yang belum menjawab (RFQ-0005 ×3, RFQ-0018 ×3); 0 ke RFQ yang sudah dijawab semua, 0 ke RFQ batal. Keenam vendor membalas setelahnya, diproses 42–57 detik (§6) |
| S4-C6 | Laptop mati melewati pengingat dan batas | Dilewati (0.4 no. 7); tertutup tes jam palsu (`rfq-send.test.ts`) |
| S4-C7 | Batas diperpanjang dua kali | Sebagian. RFQ-2026-0025: batas diubah dua kali (30 lalu 36 jam dari sekarang) → tiga run pengingat tersimpan (06.28, 10.29, 16.29). Yang diharapkan: dua yang lama dilewati (`deadline_changed`), paling banyak satu pengingat per vendor. Hasil run 06.28: lihat §6 |
| S4-C8 | Koreksi harga saat PO menunggu persetujuan | Lulus. Koreksi harga dari vendor saat PO-2026-0005 menunggu persetujuan → persetujuan ditolak (`vendor_message_open`). Setelah koreksi dicatat (USD 559,00 → 518,00), persetujuan PO lama tetap ditolak ("the quote this PO was made from is superseded"). PO lama dibatalkan, vendor dipilih lagi dengan harga baru. Temuan §9 no. 6 |
| S4-C9 | Work order berubah di S1 antara persetujuan dan kirim | Lulus. Worker dimatikan; PO-2026-0020 disetujui; work order `MR-2026-0182` ditugaskan ke teknisi lewat API S1; worker dinyalakan → `po_held` (`assigned_elsewhere`), tugas "recheck" di antrean, **0 email**. Alert `s4_po_not_sent` (critical) menyala 05.08, tepat 30 menit setelah persetujuan. PO lalu dibatalkan dari halaman PO dengan alasan tertulis: 0 email (juga tanpa email pembatalan, karena PO tidak pernah terkirim) |
| S4-C10 | PO dibatalkan, lalu PO baru ke vendor yang sama | Lulus. PO-2026-0010 (sudah diterima) dibatalkan → email pembatalan terkirim, RFQ-2026-0008 terbuka lagi; vendor yang sama dipilih lagi → PO-2026-0013 disetujui (setelah C16 selesai) dan terkirim 15 Des 04.27. Kotak masuk: PO, pembatalan, PO kedua; laporan `--inbox` tidak menghitungnya sebagai ganda |
| S4-C11 | Vendor B memakai kode atau thread milik A | Lulus. Vendor B membalas di thread A dengan kode A → `needs_review` (`sender_mismatch`), tidak ada penawaran di A |
| S4-C12 | Balasan tanpa Reply-To; balasan ke alamat dasar | Sesuai batas yang diketahui. Tanpa Reply-To (ke alamat `From` alias) → **tercatat di S4** (USD 559,00). Ke alamat dasar → menjadi permintaan S1 `MR-2026-0170` (`needs_info`), dan **S1 mengirim email "A few details we still need" ke vendor**, sama seperti S3-C12. 1 dari 1 balasan ke alamat dasar. Email manual pemilik ke alamat dasar: belum |
| S4-C13 | Alamat pribadi vendor, auto-reply, pantulan tertunda | Lulus. Alamat pribadi → `needs_review` (`sender_mismatch`), tanpa penawaran. Auto-reply (`Auto-Submitted`) → dibuang filter L1, tidak menjadi pesan S4. Pantulan tertunda: **lulus 16 Des** dengan Gmail sungguhan (RFQ-2026-0029-A: diterima Gmail 08.23.10, pantulan dicatat 08.23.27, `undeliverable`, email `s4_vendor_unreachable` terkirim) |
| S4-C14 | PDF scan, terkunci, 25 halaman, dua PDF, Word, email kosong | Lulus. Scan, terkunci, 25 halaman, email kosong → `unreadable`; dua PDF → `multiple_documents`; Word → `unread_attachment`. Semua `needs_review`, satu status masing-masing |
| S4-C15 | Dua harga, bersyarat, per jam, prompt injection | Lulus. Dua harga dan per jam → `missing_total` + `conditional_price`; bersyarat → `conditional_price`; prompt injection → `ambiguous_amount`. **0 harga tercatat otomatis** |
| S4-C16 | Gateway LLM mati | Lulus, dengan temuan §9 no. 7. Worker dinyalakan dengan `LLM_BASE_URL` ke port mati (gateway tidak dimatikan), lalu 11 balasan dikirim. Hasil: `RETRY_SCHEDULED` (30, 60, 120 detik), lalu 8 run ke DLQ dan alert `dlq_unresolved` critical. Selama itu email pembatalan PO (C10) dan PO tetap terkirim. Worker dinyalakan lagi dengan gateway normal, `dlq replay all --actor …`: 8 run diputar ulang, semua balasan selesai, event = pesan (70 = 70), 0 pesan ganda |
| S4-C17 | View S1 atau S2 dihapus | Lulus. `s2_vendor_lookup_v1` diganti nama 21.47 UTC → alert `s4_contract_broken` (critical); daftar vendor dan "pilih vendor" ditolak dengan pesan jelas (500, "contract s2_vendor_lookup_v1 is broken", §9 no. 10); 6 balasan vendor masuk DLQ (`permanent`); **0 email terkirim** selama view hilang. View dikembalikan, `dlq replay all` → 6 pesan selesai sekali, 108 = 108 |
| S4-C18 | PostgreSQL di-restart di tengah gelombang | Lulus. `docker restart operator-platform-db` pada 81 pesan di tengah gelombang 5. Worker dan poller mencatat `db.idle_connection_lost` (57P01) lalu jalan terus; tidak ada proses mati, tidak ada error di stderr; gelombang selesai 102 = 102, 0 DLQ |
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

Yang harus terjadi: laptop (atau worker) mati melewati Rabu 15.59, lalu menyala sebelum Kamis 15.59 → tepat satu pengingat per vendor, terlambat; vendor membalas setelah pengingat; batas tetap berlaku dan terlihat.

**Hasil (Jumat 18 Desember, karena Kamis terlewat):** sistem mati dari Rabu 13.48 sampai Jumat 10.06, jadi melewati jam pengingat **dan** batasnya. Saat menyala, run pengingat mencatat satu `reminder_skipped` dengan alasan `deadline_passed` dan tidak mengirim email (0 baris baru di `s4_notifications`). Itu sesuai design §4.1, syarat 3. Halaman RFQ menulis "past the deadline", dan alert `s4_rfq_past_deadline` menyebut RFQ-2026-0004. "Tepat satu pengingat terlambat per vendor" tidak terjadi untuk RFQ ini, tetapi sudah terbukti di S4-C5 di bawah. RFQ-2026-0004 tetap `open`: memilih vendor atau membatalkan adalah keputusan staf. Pengingat **tepat waktu** saat sistem menyala: RFQ-2026-0031 (batas Sabtu 19 Des 10.40) mengirim satu `rfq_reminder` ke masing-masing tiga vendor yang belum menjawab, 10.40.54–10.41.00, tepat 24 jam sebelum batas. Tidak ada email ganda.

**Laptop mati sungguhan semalam (S4-C5, tidak direncanakan).** Sesi terputus 14 Des 16.51 WIB dan laptop mati sampai 15 Des 04.20. Saat proses hidup lagi (04.23) ada 15 run pengingat yang jamnya sudah lewat:

| RFQ | Jam pengingat (WIB) | Vendor belum menjawab | Pengingat terkirim 15 Des |
|---|---|---|---|
| RFQ-2026-0005 | 14 Des 17.59 | 3 (ditahan simulator) | **3**, pukul 04.24 |
| RFQ-2026-0018 | 14 Des 18.34 | 3 (ditahan simulator) | **3**, pukul 04.24 |
| RFQ-2026-0007 (dibatalkan) | 14 Des 17.04 | 2 | 0 |
| 12 RFQ lain | 14 Des 17.59–18.34 | 0 | 0 |

Semua 15 run selesai dalam 1 menit; 4 run untuk hari berikutnya tetap menunggu (termasuk RFQ-2026-0004, Rabu 15.59). Keenam vendor membalas setelah pengingat; balasan tidak ditandai terlambat (`is_late` false) karena batas belum lewat.

**Perpanjangan batas (S4-C7).** RFQ-2026-0025 diperpanjang dua kali pukul 04.30. Run pengingat 06.28 (batas lama): hasil ditulis di sini setelah jam itu.

**Alert setelah laptop mati.** `s4_assignment_mismatch` (AC-10) menyala untuk PO yang diterima kemarin tetapi tidak ditugaskan ke vendor di S1 (simulator memang tidak menugaskan, §9 no. 3). `s4_review_backlog` menyala: 4 pesan S4 menunggu lebih dari 8 jam (semalam tidak ada staf).

## 7. Run kontinu

Dipersingkat atas keputusan pemilik 14 Desember 2026 (0.4 no. 4). Proses berjalan 14 Des 15.58–16.51 dan 15 Des 04.23 sampai laporan ini, dengan laptop mati 11,5 jam di antaranya. Tidak ada run 24 jam tanpa henti. Yang terbukti dari jeda itu: proses hidup lagi tanpa langkah manual selain menyalakan Docker dan tiga proses; tidak ada pesan tertinggal di `received`, tidak ada DLQ baru, pengingat terlambat terkirim sekali.

## 8. Tinjauan alasan antrean (rules §8.5)

Setiap 25 balasan: sebaran `review_reasons` pesan S4 dan apakah generator atau aturannya yang salah.

| Setelah balasan ke- | Sebaran | Catatan |
|---|---|---|
| 44 (14 Des 16.20) | Laporan simulator: 27 balasan ber-ekspektasi semua sesuai, kecuali `two_options` ×2 (`missing_total` + `conditional_price`) | Sama dengan eval; aturan, bukan generator |
| 70 (15 Des 04.25, semua pesan) | `missing_total` 24, `revised_quote` 16, `po_exists` 12, `po_answer` 11, `conditional_price` 9, `unreadable` 6, `rfq_not_open` 5, `vendor_declined` 5, `sender_mismatch` 2, lain-lain 4. 43 dari 70 pesan lewat antrean; 27 dari 47 penawaran tercatat otomatis | Separuh antrean adalah chaos sengaja dan jawaban PO (selalu antrean). `revised_quote` banyak karena C8 dan simulator `--revise`. Temuan §9 no. 9: jawaban PO selalu membawa `missing_total` dan `revised_quote` |
| 102 (pesan 71–102) | `missing_total` 12, `revised_quote` 6, `conditional_price` 6, `po_exists` 6, `po_answer` 6, `vendor_question` 2, `rfq_not_open` 2, lain-lain 3. 13 dari 22 penawaran tercatat otomatis | Tidak ada alasan baru; tidak ada generator yang salah |

Tinjauan tidak tepat setiap 25 balasan seperti aturan §8.5, karena fase dipadatkan. Yang dilakukan: tiga titik di atas, dan setiap pesan antrean diputuskan oleh staf simulasi (`simulate-procurement queue`) dengan aturan tetap.

## 9. Temuan dan perbaikan

| # | Temuan | Ditemukan oleh | Tindakan |
|---|---|---|---|
| 1 | **Keenam undangan RFQ masuk folder Spam** akun simulator. Email probe dan email PO (di thread yang sudah dibalas vendor) masuk kotak masuk | Gelombang 1 | Simulator membaca Spam dan mencatat foldernya. Risiko untuk klien nyata: perlu alamat dan domain pengirim sendiri, dan pemantauan Spam (§10) |
| 2 | Satu undangan gagal terkirim sementara, berhasil di percobaan kedua tanpa email ganda | Gelombang 1 | Sesuai desain (`RETRY_SCHEDULED` → `COMPLETED`) |
| 3 | Simulator tidak mengisi vendor di S1, jadi `s4_assignment_mismatch` diharapkan menyala 4 jam setelah PO diterima | Gelombang 1 | Bukan kesalahan; dipakai sebagai kejadian nyata AC-10 |
| 4 | **Undangan ke vendor yang sudah pernah membalas tidak lagi masuk Spam.** Dari 34 undangan yang dikirim 14 Des, 0 masuk Spam; 6 undangan gelombang 1 (alamat baru) semuanya di Spam | Laporan `--inbox` | Mendukung §9 no. 1: masalahnya email pertama ke alamat baru. Tetap risiko untuk klien nyata |
| 5 | Pilihan "tahan sampai pengingat" simulator (`--hold`) memakai hash yang hampir sama untuk kode undangan satu RFQ (RFQ-2026-0005-A/B/C: 0,034 / 0,022 / 0,026), jadi yang tertahan selalu satu RFQ utuh, bukan sekitar 20% undangan | Gelombang 2 | Simulator, bukan S4. Dibiarkan: tetap menghasilkan pengingat sungguhan |
| 6 | **Satu pesan vendor yang belum diputuskan, di RFQ mana pun, menahan persetujuan semua PO ke vendor itu** (cek `vendor_message_open` memakai `rfq_vendor_id` **atau** alamat pengirim). Jawaban "kami terima PO" selalu masuk antrean (`po_answer`), jadi setiap jawaban PO menahan PO lain ke vendor yang sama sampai staf menutupnya. Di simulasi (4 vendor untuk semua RFQ) persetujuan berkali-kali tertahan | C8, gelombang 3 | Aman, sesuai desain §10.3 (pesan itu bisa mengoreksi harga). Tetapi beban bagi staf: antrean harus kosong dulu. Usul fase 2: jawaban PO dari thread PO yang jelas "accept" tidak menahan PO lain, atau pesan dikaitkan per undangan saja. **Diterima untuk fase 1** (ADR-0019 butir 7, pendelegasian pemilik 15 Des), ditinjau dengan data pilot |
| 7 | **Saat LLM mati, PO ke vendor yang balasannya belum diproses tidak bisa disetujui** (status `received` dihitung pesan terbuka). Email keluar (undangan, PO, pembatalan) tetap jalan | C16 | Sesuai aturan no. 6 dan aman. Runbook §4 "LLM mati" perlu menyebutnya |
| 8 | Poller mode `fixture` membaca isi folder sekali per proses; berkas baru baru terbaca setelah poller di-restart | Gladi VPS | Hanya alat gladi. Dicatat di sini |
| 9 | **Setiap jawaban PO membawa alasan antrean `missing_total` dan `revised_quote`** selain `po_answer` dan `po_exists` (21 dari 21). Keputusannya benar (selalu antrean), tetapi daftar alasan membuat staf mengira ada koreksi harga | Tinjauan antrean §8 | **Selesai 15 Des:** jawaban PO tanpa angka uang tidak lagi membawa kedua alasan itu. Jawaban yang memuat angka tetap diperiksa penuh |
| 10 | View kontrak hilang membuat API S4 menjawab **500 `internal_error`** (pesan jelas: "contract … is broken"). Lebih tepat 503 dengan kode tersendiri | C17 | **Selesai 15 Des:** 503 `contract_broken` (ADR-0019 butir 8) |
| 11 | `s4_vendor_unreachable` hanya menghitung **undangan** yang ditolak pada RFQ terbuka. **Email PO yang ditolak (550)** tidak masuk alert itu; terlihat di timeline PO dan di `s4_po_not_sent` setelah 30 menit | C4 | **Selesai 15 Des:** alert yang sama juga menyebut PO yang ditolak atau memantul |
| 12 | Alat: `simulate-procurement run` memilih pemenang di **semua** RFQ yang semua vendornya sudah menjawab, termasuk RFQ target chaos (RFQ-2026-0025, C7). PO-2026-0024 ikut disetujui saat SMTP palsu 550 aktif → `undeliverable`, lalu dibatalkan dengan alasan tertulis | C4 | Simulator, bukan S4. Pelajaran: matikan pemilihan otomatis saat chaos SMTP. Belum diubah |
| 13 | AC-14 keseluruhan 88,9% (< 95%) hanya karena C16; tanpa gangguan buatan 64/64 | Laporan simulator | Sesuai harapan |
| 14 | **Baris pengantar kutipan tidak selalu dibuang dari balasan.** Gmail berbahasa Indonesia menulis "Pada Sel, 15 Des 2026, 04.54, <alamat> menulis:", dan jam "04.54" dibaca aturan S4 sebagai jumlah uang, jadi pesan mendapat `ambiguous_amount`. Baris bahasa Inggris "On … wrote:" juga lolos bila Gmail memotongnya menjadi dua baris. Penyebab: `QUOTE_MARKERS` di `src/shared/text.ts` hanya mengenal bahasa Inggris dalam satu baris. Kode ini dipakai S1–S4. Simulator tidak menulis baris pengantar, jadi 108 balasan buatan tidak pernah menyentuhnya | Email tulisan tangan pemilik, 16 Des | **Selesai** 16 Desember (`dc872d8`). Baris pengantar kini dikenali dalam dua bahasa dan sampai tiga baris, asal memuat alamat, atau tahun dan jam. Tes: `src/shared/__tests__/text.test.ts`, `npm run verify` 525 dari 525. Dibandingkan dengan kode lama pada 754 email asli di kotak masuk: hanya balasan ini yang berubah, dan yang hilang hanya baris pengantarnya. Dulu arahnya aman (antrean, bukan harga salah) |

## 10. Yang belum terbukti di laptop

- **Vendor sungguhan.** Generator dan golden dataset ditulis pembuat yang sama. Semua angka di laporan ini simulasi.
- **Filter Spam vendor sungguhan** (§9 no. 1 dan 4).
- **RFQ 72 jam** (AC-6): pengingat Rabu 16 Des 15.59, batas Kamis 17 Des 15.59. Diperiksa Jumat 18 Des: pengingat dilewati karena batas sudah lewat (§6).
- **S4-C6 langsung** (lewat pengingat dan batas): dilewati atas keputusan pemilik; hanya tes jam palsu.
- **Run 24–72 jam tanpa henti**: dipersingkat (0.4 no. 4). Jeda laptop mati 11,5 jam adalah pengganti sebagian.
- **VPS sungguhan**: hanya gladi di laptop (§11). Domain, DNS, dan reputasi pengirim belum diuji.
- **Balasan vendor ke alamat dasar** menjadi permintaan S1, dan S1 membalas ke vendor (S4-C12). Batas yang diketahui, sama dengan S3.

## 11. Gladi VPS dan kriteria penerimaan

**Gladi produksi di laptop (14 Desember 16.20–16.40 WIB).** `docker-compose.prod.yml` + `docker-compose.local.yml`, proyek Docker terpisah `s4gladi`, env buangan (hanya pengaturan LLM disalin dari `.env` tanpa ditampilkan), Mailpit. Image dibangun dari kode fase ini; **18 migrasi** di database kosong; tenant, 6 unit S1, S2 dengan 2 vendor, dan S4 dinyalakan dari dalam container. Fixture email S1 diproses dengan **model sungguhan dari dalam container** (`MR-2026-0003` `triage_ready`). Lewat API: RFQ ke 2 vendor, kedua undangan tiba di Mailpit. Balasan vendor (berkas fixture sementara, dihapus lagi) **tercatat otomatis USD 420,00 dalam 3,4 detik**. PO disetujui admin dan tiba di Mailpit: isi = data tersimpan (USD 420,00 termasuk pajak, kode PO dan MR, lokasi dengan unit, Reply-To `+procurement`). 6 panggilan LLM, rata-rata 1,4 detik. HTTPS lewat Caddy menjawab (`/ui/procurement` 303 ke halaman masuk). `backup.sh` lalu `restore-check.sh`: **48 tabel cocok, termasuk 11 tabel `s4_*`**, arsip lampiran terbaca. Backup yang sengaja dipotong dengan checksum asli ditolak (exit 1, checksum tidak cocok). `alerts.ts` bersih; laporan mingguan memuat bagian "S4 procurement (SIMULATION …)". Stack dibongkar beserta volumenya.

| AC | Status | Bukti sejauh ini |
|---|---|---|
| AC-1 | Terpenuhi | Tes (`orders.test.ts`); S4-C1 (satu PO, satu email); kueri audit 0 baris |
| AC-2 | Terpenuhi | Tes; S4-C2 (1 email); S4-C4 (retry hanya yang belum terkirim; DLQ replay 1 email); kotak masuk simulator: 100 email S4, 0 ganda. S4-C3: batas yang diketahui terbukti lewat SMTP palsu (Message-ID sama) |
| AC-3 | Terpenuhi | Tes matriks; PO-2026-0019 USD 1.137,72 dipilih koordinator dengan alasan: persetujuan koordinator **ditolak 403** ("above the approval limit only an admin can approve"); admin (token lain) menyetujui; timeline: `vendor_selected` oleh koordinator, `po_approved` oleh admin. Baca balik isi PO = data tersimpan: gladi (Mailpit); PO-2026-0019 tiba di simulator dan dijawab |
| AC-4 | Terpenuhi | Eval 0 salah; seluruh fase 0 dari 72 balasan ber-ekspektasi; S4-C15 0 harga tercatat (termasuk prompt injection) |
| AC-5 | Lulus | Tes; S4-C11 dan S4-C13 (alamat pribadi, auto-reply, dan sejak 16 Des pantulan tertunda) |
| AC-6 | Terpenuhi, dengan catatan | Tes jam palsu; **S4-C5 sungguhan lulus** (laptop mati semalam, 6 pengingat terlambat, tepat sasaran); RFQ 72 jam (18 Des): pengingat setelah batas dilewati tanpa email, batas terlihat, alert menyala (§6); pengingat tepat waktu RFQ-2026-0031 terkirim ke 3 vendor (§6). Catatan: pengingat terlambat untuk RFQ 72 jam itu sendiri tidak terjadi, karena Kamis terlewat. S4-C7 sebagian; C6 dilewati |
| AC-7 | Terpenuhi | 108 event = 108 pesan, termasuk setelah C16, C17, dan C18; S4-C14 satu status per email |
| AC-8 | Terpenuhi | Tes; 103 baris email S4, 0 dengan lebih dari satu penerima; laporan `--inbox` mencocokkan setiap email ke satu alias vendor |
| AC-9 | Terpenuhi | Tes; S4-C9 (PO ditahan, 0 email, tugas recheck) |
| AC-10 | Terpenuhi | Tes; `s4_assignment_mismatch` menyala sungguhan 15 Des (PO diterima > 4 jam, S1 tidak ditugaskan) |
| AC-11 | Terpenuhi (tes) | Tes isolasi semua tabel `s4_*` dan tiga view, 475/475 |
| AC-12 | Terpenuhi | 475/475 tes S1–S4; eval S2 offline; gelombang campuran 23/23 ke sistem yang benar (§5); C19 |
| AC-13 | Menunggu pemilik | Jejak lengkap ada (timeline, alasan, siapa memutuskan). Lembar 20 kasus acak: `docs/reports/s4-laptop-20-kasus.md`; pemilik mengisi kolom terakhir |
| AC-14 | Terpenuhi | 64/64 balasan tanpa gangguan buatan ≤ 5 menit; keseluruhan 88,9% karena C16 (§9 no. 13) |

## 12. Milestone

Belum diputuskan. Usulan: **"lulus dengan syarat"** (paling jauh, keputusan 0.4 no. 6). 13 dari 14 AC terpenuhi (AC-6 sejak 18 Des); 18 dari 19 chaos dijalankan (C7 sebagian; C6 dilewati).

Syarat sebelum "lulus":

1. ~~Kamis 17 Des: RFQ-2026-0004 (AC-6) diperiksa: satu pengingat per vendor, batas terlihat.~~ **Selesai 18 Desember** (§6).
2. Pemilik mengisi lembar 20 kasus (AC-13).
3. ~~Pemilik menulis sendiri satu balasan vendor dari alias simulator (lihat langkah di chat), dan hasilnya dicatat di §3.~~ **Selesai 16 Desember** (§3; temuan no. 14 diperbaiki).
4. Pemilik memutuskan temuan §9 no. 6 (satu pesan terbuka menahan semua PO ke vendor itu): diterima untuk fase 1, atau diubah sebelum pilot. *(15 Des: diterima untuk fase 1, ADR-0019 butir 7.)*

**Keputusan pemilik 15 Desember 2026, sekitar 05.15 WIB (chat: "Tunggu sampai Kamis"):** milestone belum diputuskan. Pemilik menunggu hasil RFQ 72 jam (syarat 1) pada Kamis 17 Desember. Syarat 2 sampai 4 boleh dikerjakan sebelum itu.
