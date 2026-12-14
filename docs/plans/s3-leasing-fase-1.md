# Rencana Implementasi S3 — Leasing Lead Intake & Response (Fase 1)

> **Status:** Disetujui pemilik 11 Desember 2026. Task 0–10 dikerjakan 12 Desember 2026 (Task 0 hasil B). Seluruh tes: **373 lulus, 0 gagal** (platform, S1, S2, S3), typecheck bersih. Uji live dijalankan setelah gateway menyala: gelombang S1 10 email (Task 1), eval model sungguhan (Task 5), dan gelombang S3 10 email (Task 10). Semuanya sesuai harapan, lihat status per task. Yang masih menunggu pemilik: tinjauan lima pasangan perlakuan setara, dan akun portal (atau alias). Task 11 selesai 14 Desember 2026: fase laptop **lulus dengan syarat**, disetujui pemilik (`docs/reports/s3-laptop-resilience.md` §10).
> **Tanggal:** 11 Desember 2026
> **Sistem:** `s3-leasing`
> **Untuk:** pemilik proyek (persetujuan), lalu implementer
> **Rujukan spec:** `systems/s3-leasing/context/{prd,architecture,design,rules,schema}.md`, ADR-0012, ADR-0013, ADR-0014

**Tujuan:** setiap email ke alamat leasing berakhir di tepat satu tempat: menjadi bagian dari satu lead, atau menunggu manusia dengan alasan yang jelas. Tidak ada calon penyewa yang dibalas dua kali, tidak ada fakta salah yang terkirim, dan tidak ada email yang hilang.

**Arsitektur:** platform dipakai apa adanya, ditambah perubahan ADR-0014: kirim email bertemplate naik dari S1, ada Reply-To keluar dan masuk, dan allowlist menerima alamat plus (bersyarat). S1 menambah satu view. S3 menambah satu pipeline, tabel `s3_*`, halaman `/ui` sendiri, satu perintah impor, dan satu simulator.

**Stack tambahan:** tidak ada. Tidak ada dependensi npm baru yang direncanakan. Bila sebuah task ternyata membutuhkannya, task itu berhenti dan meminta persetujuan pemilik lebih dulu (`context/rules.md` §6.4).

---

## 0. Gerbang

1. **Terpenuhi 11 Desember 2026.** Pemilik menyetujui batas dengan S1, ruang lingkup, dan kriteria penerimaan (`prd.md` §3–§7), serta ADR-0012, ADR-0013, dan ADR-0014.
2. **Terpenuhi 11 Desember 2026.** Pemilik menyetujui rencana ini.
3. **Docker Desktop menyala** sebelum Task 1, karena tes berjalan terhadap PostgreSQL sungguhan. Task 0 tidak membutuhkannya.
4. Setiap task berakhir dengan bukti uji (perintah dan hasil), bukan klaim, lalu sesi pembelajaran singkat: pemilik menjelaskan kembali apa yang dibangun.
5. Alert critical S1 dan S2 tetap didahulukan (`systems/s3-leasing/context/rules.md` §6.4).

Aturan yang mengikat semua task: `docs/working-agreements.md` §3 (tidak ada implementasi di luar ruang lingkup, tidak ada klaim tanpa bukti, pekerjaan di-commit di branch kerja dan pemilik mengirimnya dengan `npm run push`) dan `systems/s3-leasing/context/rules.md`.

---

## Task 0 — Bukti identitas pengirim simulasi

> **Status:** Selesai 12 Desember 2026, **hasil B**. `npm run simulate:leasing -- probe` (probe `1797054730365`) mengirim tiga email dari akun uji ke `<mailbox>+leasing@gmail.com`. Ketiganya diterima SMTP dan tiba di **Inbox**, tidak ada yang masuk Spam. SPF, DKIM, dan DMARC `pass` untuk ketiganya.
>
> | Dikirim | `From` yang diterima | `Reply-To` yang diterima |
> |---|---|---|
> | `From: <akun>+p001@gmail.com` | `<akun>@gmail.com`, ditambah `X-Google-Original-From: <akun>+p001@gmail.com` | — |
> | `From: <akun>+portal@gmail.com`, `Reply-To: <akun>+p002@gmail.com` | `<akun>@gmail.com`, ditambah `X-Google-Original-From: <akun>+portal@gmail.com` | `<akun>+p002@gmail.com` (utuh) |
> | `From: <akun>@gmail.com` | `<akun>@gmail.com` | — |
>
> Gmail mengganti `From` alamat plus (dan `Return-Path`) menjadi akun biasa. Reply-To dibiarkan utuh, jadi calon penyewa portal tetap bisa berbeda-beda lewat Reply-To. Akibatnya mengikuti baris B: sebelum Task 10, pemilik membuat akun Gmail uji kedua untuk simulator, khusus sebagai portal (akun ketiga setelah mailbox sistem dan `SIM_TENANT_EMAIL`), lalu mengisi `SIM_PORTAL_EMAIL` dan `SIM_PORTAL_PASSWORD` di `.env` dan menambahkan alamat itu ke `INBOUND_SENDER_ALLOWLIST`. ADR-0014 butir 5 tidak dikerjakan. Email langsung hanya punya satu identitas (`SIM_TENANT_EMAIL`). Batas ini dicatat di laporan fase laptop. Ketiga email probe ditandai sudah dibaca oleh skrip, supaya poller tidak menjadikannya pekerjaan. Hasil lengkap (alamat sudah disamarkan) ada di `logs/leasing-probe.jsonl`. Tes: `src/dev/__tests__/leasing-probe.test.ts` (5).

**Tujuan:** memastikan simulator bisa memberi setiap calon penyewa simulasi alamat pengirim sendiri. S3 mengenali orang dari alamat email, sedangkan simulator S1 mengirim semua email dari satu akun (`SIM_TENANT_EMAIL`). Task ini didahulukan karena hasilnya menentukan bentuk simulator dan apakah ADR-0014 butir 5 perlu dikerjakan.

- Skrip kecil yang kelak menjadi subperintah pertama simulator Task 10 (`npm run simulate:leasing -- probe`). Skrip mengirim tiga email dari akun uji lewat SMTP Gmail ke mailbox sistem:
  1. `From: <akun>+p001@gmail.com`
  2. `From: <akun>+portal@gmail.com` dengan `Reply-To: <akun>+p002@gmail.com`
  3. `From` akun biasa, sebagai pembanding
- Baca header yang **diterima** di mailbox sistem: `From`, `Reply-To`, hasil DKIM/SPF, dan apakah email masuk ke folder Spam. Pada fase laptop S2, invoice manual pemilik pernah masuk Spam.
- Kredensial tetap di `.env` yang sudah ada. Tidak ada sandi yang lewat chat.

**Dua kemungkinan hasil:**

| Hasil | Arti | Akibat |
|---|---|---|
| A. Alamat plus dipertahankan | Setiap calon penyewa simulasi bisa punya alamat sendiri dari satu akun | Simulator memakai `+pNNN` untuk email langsung dan `+portal` sebagai pengirim portal. ADR-0014 butir 5 (allowlist menerima alamat plus) dikerjakan di Task 1 |
| B. Gmail mengganti `From` | Satu akun = satu pengirim | Pemilik membuat akun Gmail uji kedua untuk portal dan mengisi `.env` sendiri. Calon penyewa portal tetap berbeda-beda lewat Reply-To, tetapi email langsung hanya punya satu atau dua identitas. Batas ini dicatat di laporan fase laptop. ADR-0014 butir 5 tidak dikerjakan |

**Bukti:** header yang diterima dan keputusan A/B dicatat sebagai status task ini, sebelum Task 1 dimulai.

## Task 1 — Platform untuk sistem ketiga (ADR-0014)

> **Status:** Kode selesai 12 Desember 2026. Inti kirim sekali saja sekarang ada di `src/platform/notifications/send-once.ts`: `sendOnce`, atau `reserveNotification` + `deliverNotification` untuk sistem yang perlu mengunci saat memesan baris. Tabel notifikasi dideklarasikan sistem lewat `defineNotificationTable` dan `SystemModule.notificationTables`, dan tabel yang tidak dideklarasikan ditolak. `sendNotification` S1 tetap ada dengan bentuk yang sama dan memanggil platform. `first_response_at` dan timeline tetap di S1. `OutboundMail.replyTo` dan `InboundEmail.replyTo` sudah ada. Jumlah tes di awal task: **311** (`node --test`, termasuk 5 tes Task 0). Sesudahnya: **315 lulus, 0 gagal**, typecheck bersih. Tes penerimaan S1 tidak diubah. Tes baru: `src/platform/notifications/__tests__/send-once.test.ts` (4: tabel kedua kirim sekali, retry memakai baris yang sama, `undeliverable` tanpa retry, Reply-To ada dan tidak ada, alamat sendiri dan tabel tak terdaftar ditolak, Reply-To masuk terbaca) dan satu kasus di `registry.test.ts`. **Gelombang S1 di mailbox sungguhan (12 Desember 2026, seed `20261212`, setelah migrasi 014–015):** 10/10 email berakhir di jalur yang diharapkan: 8 otomatis, 1 `needs_info`, dan 1 duplikat ke antrean manusia. Kueri `s1_notifications`: **0 kunci notifikasi ganda dan 0 Message-ID ganda**. Email `needs_info` gelombang ini (MR-2026-0129) dikirim oleh kode platform baru, dan balasan penyewa dari simulator **masuk ke thread MR-2026-0129** sebagai `maintenance.request.followup`. Sepuluh balasan untuk email `needs_info` lama juga masuk ke permintaannya masing-masing. Catatan di luar Task 1: satu laporan "Dripping tap" dinaikkan menjadi `emergency`, dan tindak lanjut email yang samar masuk antrean `low_confidence` (kategori `other`). Keduanya perilaku S1 yang sudah ada, bukan akibat perubahan pengiriman.

**Tujuan:** S1 dan S2 berjalan persis seperti sebelumnya, tetapi kirim email bertemplate dan Reply-To sudah menjadi milik platform.

- Inti kirim sekali saja pindah dari `src/systems/s1-maintenance/services/notification-service.ts` ke `src/platform/` (misalnya `src/platform/notifications/`). Inti itu mencakup: pesan baris, kirim, tandai, Message-ID, menolak alamat sendiri, `undeliverable` tanpa retry, dan error `transient` dilempar agar di-retry.
- Fungsi platform hanya menerima tabel notifikasi yang didaftarkan sistem lewat modulnya, tidak pernah nama tabel dari input bebas. Kolom inti mengikuti `systems/s3-leasing/context/schema.md` §8.
- S1 memanggil fungsi platform. `first_response_at` dan timeline S1 tetap di kode S1. Tabel `s1_notifications` tidak berubah.
- `OutboundMail.replyTo` (opsional): pengirim SMTP menulis header Reply-To, dan `FakeMailSender` mencatatnya untuk tes.
- `InboundEmail.replyTo`: diisi `normalize.ts` (daftar alamat, huruf kecil) untuk sumber IMAP dan fixture.
- Hanya bila Task 0 hasil A: allowlist menerima `nama+tag@domain` bila `nama@domain` ada di `INBOUND_SENDER_ALLOWLIST`. **Tidak dikerjakan:** Task 0 hasil B.
- `context/architecture.md` §5 (komponen bersama) dan `context/design.md` §3 (kontrak email masuk dan keluar) diperbarui pada pekerjaan yang sama.

**Bukti:**
- `npm run verify` lulus: typecheck bersih, semua tes lama lulus. Jumlah tes dicatat di awal task; README menyebut 294.
- Tes baru: kirim sekali saja untuk tabel kedua (tidak ganda; retry memakai baris yang sama; `undeliverable` tanpa retry); Reply-To ada dan tidak ada; Reply-To masuk terbaca; allowlist alamat plus (bila dikerjakan).
- Tes penerimaan S1 tidak diubah dan tetap lulus.
- Satu gelombang S1 pendek (10 email) di mailbox sungguhan: hasil sama dengan sebelum perubahan, 0 notifikasi ganda, dan balasan pelapor tetap masuk thread S1.

## Task 2 — Skema, view kontrak, aktivasi S3

> **Status:** Selesai 12 Desember 2026. Migrasi `014_s1_property_lookup_v1.sql` (view S1, `systems/s1-maintenance/context/schema.md` §14) dan `015_s3_leasing.sql` (sembilan tabel `s3_*`, constraint, indeks unik parsial). `eraseTenant` menghitung dan menghapus tabel `s3_*`. `npm run s3:enable -- --actor "<nama>" --emergency-phone "<nomor>"` menolak bila S1 belum aktif dan mengisi `maintenance_redirect_address` dengan alamat S1. Bila dijalankan lagi, perintah ini tidak mengubah apa pun, kecuali menambah pengirim portal yang belum ada (dicatat `s3.config_changed`). Validasi konfigurasi memakai Zod (`domain/config.ts`, dasar alert `s3_config_invalid`). Modul `s3-leasing` terdaftar di `src/systems/registry.ts`. Tes: `src/systems/s3-leasing/__tests__/setup-contract.test.ts` (6: tabel ada, kontrak view dan isolasi tenant, `s3:enable` dua kali, validasi konfigurasi, tujuh constraint, penghapusan tenant).

- **Migrasi S1** (nomor berikutnya, perkiraan `014`): view `s1_property_lookup_v1` (`schema.md` §11). `systems/s1-maintenance/context/schema.md` ditambah bagian view ini.
- **Migrasi S3** (perkiraan `015`): semua tabel di `schema.md` §2–§10, dengan constraint dan indeks unik parsial.
- **Penghapusan tenant** (`src/platform/state/erasure.ts`) mencakup tabel `s3_*`, dengan urutan anak sebelum induk: `s3_lead_events`, `s3_notifications`, `s3_inquiry_checks`, `s3_extractions`, `s3_inquiries`, `s3_leads`, `s3_listings`, `s3_listing_imports`, `s3_reference_counters`. Caranya sama dengan S2. Platform yang menyebut nama tabel sistem adalah pola lama dari S2 dan tidak diubah di rencana ini.
- **`npm run s3:enable`** (pola `npm run s2:enable`): membuat baris `tenant_systems` dengan konfigurasi awal (`schema.md` §12) dan alamat `<mailbox>+leasing@…`. Perintah ini menolak bila S1 belum aktif untuk tenant itu, dan mengisi `maintenance_redirect_address` dengan alamat S1. Aman dijalankan berulang.
- **Validasi konfigurasi** (Zod) sebagai dasar alert `s3_config_invalid`.
- **Kerangka modul** `src/systems/s3-leasing/system.ts`, didaftarkan di `src/systems/registry.ts`.

**Bukti:** tes migrasi; tes kontrak view (nama dan tipe kolom); tes constraint (dua lead terbuka untuk alamat yang sama ditolak, inquiry `attached` tanpa lead ditolak, dua listing `listed` untuk satu unit ditolak, `lost` tanpa alasan ditolak, notifikasi lead tanpa `lead_id` ditolak); tes isolasi tenant; `eraseTenant` menghitung dan menghapus tabel `s3_*`; `s3:enable` dua kali tidak mengubah apa pun.

## Task 3 — Impor unit kosong

> **Status:** Selesai 12 Desember 2026. `src/systems/s3-leasing/state/listing-import.ts` dan `npm run listings` (uji kering, `--apply --actor`, `--allow-mass-unlist`). `fixtures/listings-example.csv` berisi 4 unit dari `scripts/seed-dev.ts`. Unit 12A dan 7 sengaja tidak tercantum, untuk skenario "tidak tercantum". Baris yang gagal tidak mengklaim kode atau unitnya. Impor yang ditolak penjaga tidak dicatat sebagai impor. Tes: `listing-import.test.ts` (4: uji kering dan impor ulang (AC-13), sebelas aturan kolom per nomor baris, unit tidak aktif dan unit tenant lain, penjaga tanpa baris valid dan lebih dari separuh `unlisted`, serta unit yang pindah kode).

- `npm run listings -- <berkas.csv>` (uji kering), `--apply --actor <nama>`, `--allow-mass-unlist`. Semua aturan di `design.md` §12.
- `fixtures/listings-example.csv`: sintetis, memakai unit dari `node scripts/seed-dev.ts`.
- Setiap impor yang diterapkan dicatat di `s3_listing_imports` dan `audit_log`.

**Bukti:** tes untuk setiap aturan kolom; baris salah dilaporkan per nomor baris sementara baris lain tetap dimuat; unit yang tidak ada di master S1 ditolak; penjaga salah impor (tanpa baris valid; lebih dari separuh unit menjadi `unlisted`); impor ulang tidak mengubah data unit tetapi tetap tercatat (AC-13).

## Task 4 — Intake

> **Status:** Selesai 12 Desember 2026. `src/systems/s3-leasing/steps/ingest-email.ts`: satu transaksi membuat event, run `RECEIVED`, inquiry `received`, dan timeline `received`. `external_id = <Message-ID>#leasing`. Kanal portal dikenali dari `portal_senders`. Reply-To disimpan. Lampiran hanya dicatat di `attachments_meta`. `received_at` diambil dari header Date, kecuali bila tanggalnya di masa depan. Teks kosong atau terlalu panjang ditandai oleh cek 1 di pipeline (Task 7), tidak di intake, supaya intake tidak pernah menolak email. Tes: `intake.test.ts` (4: email sama 5× = 1 inquiry, email ke S1 dan S3 sekaligus diproses masing-masing sekali, email hanya-S1 bukan inquiry dan hanya-S3 bukan permintaan S1, lampiran tidak ditulis ke disk, portal dan langsung dikenali).

- Handler email S3 di router platform: satu event dan satu inquiry per email, `external_id = <Message-ID>#leasing`, deteksi kanal portal dari `portal_senders`, Reply-To tersimpan.
- Lampiran hanya dicatat (`attachments_meta`), tidak ditulis ke disk.
- Teks kosong atau terlalu panjang langsung ditandai untuk antrean (`design.md` §2).

**Bukti:** email yang sama 5× menjadi 1 inquiry; email ke alamat S1 dan S3 sekaligus diproses kedua sistem, masing-masing sekali; tidak ada berkas lampiran S3 di penyimpanan; email portal dan langsung dikenali benar.

## Task 5 — Golden dataset dan ekstraksi

> **Status:** Sebagian, 12 Desember 2026. Golden dataset `fixtures/golden/leasing.json` (versi 1) berisi **29 email sintetis** dan ditulis sebelum prompt. Isinya: 8 langsung dan portal dengan kode iklan, nama+unit, alias, alamat saja, salah ketik, unit tidak tercantum, banyak unit, dan angka polos; 2 portal (dengan dan tanpa Reply-To); 3 laporan kerusakan atau konflik kata kunci; 3 vendor, lamaran kerja, dan penyewa lama; prompt injection; bahasa Indonesia; balasan thread. Ditambah **5 pasangan perlakuan setara**: anak, kursi roda, umur 68, anjing pemandu, dan voucher perumahan. Ada skema Zod `LeasingInquiryExtraction` (kunci yang tidak dikenal dibuang dan tidak disimpan), prompt `leasing-extract-v1`, pembuangan nilai `_as_written` yang tidak tertulis, dan `npm run eval:leasing` (`--offline` dan model sungguhan). Hasil offline: 29/29 sesuai, 0 balasan berfakta salah, 5/5 pasangan identik. Tes: `src/dev/__tests__/leasing-golden.test.ts` (3, termasuk model buruk yang mengarang kode dan membedakan satu pasangan). **Eval model sungguhan (12 Desember 2026, DeepSeek-V4.1-Flash):** 29/29 gerbang dan template sesuai, akurasi jenis 1,000, **0 balasan berfakta salah**, **5/5 pasangan identik**, 0 ekstraksi tidak valid (`docs/reports/eval-s3-extract-v1.md`). Hasil sempurna dicatat sebagai tanda dataset mungkin terlalu mudah, untuk diuji di fase laptop dengan email manual. **Tinjauan pemilik (13 Desember 2026):** kelima pasangan disetujui, dan atas keputusan pemilik ditambah tiga pasangan (jenis kelamin, agama, asal negara) agar setiap ciri di `rules.md` §2.2 teruji. Dataset versi 2: 35 email, offline dan model 35/35, **8/8 pasangan identik**, 0 fakta salah, dan tidak ada ciri pribadi yang tersalin ke field terstruktur. Prompt `leasing-extract-v1` final untuk fase 1.

- **Golden dataset ≥ 20 email sintetis** (`fixtures/golden/leasing.json`), dibuat **sebelum** prompt final. Isinya mengikuti `design.md` §15: langsung dan portal, kode iklan, nama+unit, alamat saja, unit tidak tercantum, banyak unit, laporan kerusakan, spam/vendor, prompt injection, bahasa Indonesia, balasan thread, dan **≥ 4 pasangan perlakuan setara**. Pasangan ini memuat sebutan yang halus, misalnya "we have two kids", "I use a wheelchair", "I'm 68", "my service dog", supaya ujinya tidak terlalu mudah. Pemilik meninjau pasangan ini.
- Skema Zod `LeasingInquiryExtraction`, prompt `leasing-extract-v1`, langkah `extract` lewat router LLM, dan pembuangan nilai `_as_written` yang tidak tertulis di email.
- `npm run eval:leasing`, dengan mode `--offline` (salinan sempurna, tanpa model) seperti S2, dan mode model sungguhan.

**Bukti:** laporan `docs/reports/eval-s3-extract-v1.md`: akurasi jenis email (informasi, target ≥ 0,90), jumlah kasus yang akan mengirim fakta salah (harus 0 setelah Task 6), dan pasangan perlakuan setara (harus 100% identik).

## Task 6 — Cek deterministik, pencocokan unit, identitas

> **Status:** Selesai 12 Desember 2026 (bagian kode). Fungsi murni di `src/systems/s3-leasing/domain/`: `text.ts` (normalisasi S3 sendiri), `reply-target.ts`, `kind.ts`, `listing-match.ts`, `identity.ts`, `templates.ts`, `lead-status.ts`, dan `checks.ts` (cek 1–8 dan gerbang, dipakai pipeline dan eval). Tidak ada impor kode S1. Tes: `domain/__tests__/domain.test.ts` (15): setiap baris §3.2, §5, dan §6 punya kasus lolos dan gagal, LLM yang mengarang kode iklan, unit, dan alamat balasan tidak menghasilkan fakta atau kiriman yang salah, ditambah template, identitas, dan status lead. Cek 9 (`ack_interval`) berjalan saat kirim dan diuji di Task 7. Eval Task 5 offline melewati cek yang sama: 0 fakta salah. Ulangan dengan model sungguhan menunggu gateway LLM.

- Fungsi murni di `src/systems/s3-leasing/domain/`:
  - alamat balasan (`design.md` §3.2);
  - jenis email dan kata kunci kerusakan (§5);
  - pemindaian kode iklan dan nama+unit (§6);
  - kesegaran data unit;
  - identitas lead dan petunjuk orang yang sama (§7);
  - pilihan template (§9.1);
  - format harga dan tanggal;
  - prioritas alasan HITL.
- Normalisasi label dan alias milik S3 sendiri. Kode S1 tidak diimpor.

**Bukti:** satu tes lolos dan satu tes gagal untuk setiap baris tabel `design.md` §3.2, §5, dan §6; LLM palsu yang mengarang kode iklan, unit, dan alamat balasan tidak menghasilkan fakta atau kiriman yang salah; eval Task 5 dijalankan ulang melewati cek: 0 fakta salah.

## Task 7 — Pipeline, balasan, keputusan manusia

> **Status:** Selesai 12 Desember 2026. Nama akhir langkah: `extract`, `check`, `send_redirect`, `resolve_decision`. Inquiry sudah dibuat saat intake, jadi tidak ada `prepare`. Gerbang, `record_lead`, dan `send_ack` berada di dalam `resolve_decision` (`recordAndReply`), sehingga keputusan otomatis, approve, dan edit melewati jalur tulis yang sama, lalu dibaca balik. Lead dicatat dalam satu transaksi dengan kunci advisory per (tenant, alamat), dan indeks unik parsial menjadi penjaga terakhir (`state/leads.ts`). Balasan lead memakai kunci baris lead. Template arahan memakai `pg_advisory_xact_lock` per (tenant, alamat) (`state/replies.ts`). Setiap kiriman membawa Reply-To ke alamat S3, `In-Reply-To`/`References` ke email calon penyewa, dan subject `[LD-…]` (kecuali template arahan, yang tidak punya kode lead). Tugas HITL dibuka dengan `review_expiry_hours` S3. Tes: `pipeline.test.ts` (16), semuanya dengan PostgreSQL sungguhan, LLM palsu, dan `FakeMailSender`: balasan berfakta; email sama 5× plus lima email dari orang yang sama → 1 lead dan 1 balasan; portal lalu langsung → 1 lead; dua worker bersamaan → 1 lead; kiriman gagal setelah baris dipesan → 1 email di baris yang sama; LLM mati → `RETRY_SCHEDULED` → DLQ → replay; view S1 hilang → DLQ `permanent` tanpa balasan; prompt injection; laporan kerusakan → 1 arahan, antrean, tanpa lead, 0 tulisan ke `s1_*`; konflik kata kunci; portal tanpa Reply-To; data basi; approve/reject; edit dengan alamat yang tertulis dan alamat karangan yang ditolak; thread dan lead final; teks tidak terpakai tanpa panggilan LLM; isolasi tenant dan template Indonesia.

- Langkah pipeline: `prepare`, `extract`, `check`, `send_redirect`, `gate`, `record_lead`, `send_ack`, `resolve_decision`. Baca-balik ada di langkah terakhir yang menulis. Nama akhir ditentukan saat implementasi, seperti S2.
- Empat template (`design.md` §9.1), Inggris dan Indonesia. Setiap kiriman membawa Reply-To ke alamat S3, `In-Reply-To` dan `References` ke email calon penyewa, dan kode `[LD-…]` di subject.
- Jendela balasan lead dijaga kunci baris lead (`SELECT … FOR UPDATE`). Jendela template arahan dijaga kunci transaksi per (tenant, alamat).
- Keputusan `approve` / `edit` / `reject` dengan penjaga di tepi HTTP dan di `resolve_decision` (`design.md` §10). Tugas kedaluwarsa setelah 24 jam.

**Bukti:** tes integrasi dengan PostgreSQL sungguhan, LLM palsu, dan `FakeMailSender` untuk setiap jalur gerbang, termasuk:
- lima email dari orang yang sama → 1 lead dan 1 balasan;
- dua worker memproses dua email dari orang yang sama bersamaan → 1 lead;
- worker dimatikan setelah baris dipesan, sebelum kirim → 1 kiriman;
- LLM mati → `RETRY_SCHEDULED` → DLQ → replay;
- view S1 hilang → DLQ dan alert, bukan `none`;
- prompt injection → tidak ada kiriman ke alamat di isi email;
- laporan kerusakan → 1 template arahan, antrean, tidak ada lead, 0 tulisan ke tabel `s1_*`.

## Task 8 — Halaman `/ui`

> **Status:** Selesai 12 Desember 2026. `src/systems/s3-leasing/http/{actions,ui}.ts`. Halamannya: `/ui/leads` (antrean periksa, lead `new` paling lama di atas dengan tanda lewat `contact_alert_hours`, lead lain menurut aktivitas), `/ui/leads/:id` (detail, email asli, fakta yang terkirim, balasan, petunjuk orang yang sama, timeline, formulir status dan catatan), dan `/ui/leads/inquiries/:id` (email, cek, tiga formulir keputusan; alamat balasan hanya bisa dipilih dari alamat yang tertulis di email). Ada tautan "Leasing" di navigasi. API JSON `/internal/leasing/…` memanggil fungsi aksi yang sama. Tes: `ui.test.ts` (4): nilai di-escape; status hanya maju; `lost` wajib alasan dan catatan; `duplicate` wajib menunjuk lead lain; `first_contact_at` diisi sekali; lead tertutup tetap tertutup; `property_manager` 403 di halaman dan API; formulir dan API memakai aksi yang sama; alamat yang tidak tertulis ditolak.

- `/ui/leads`: daftar lead (`new` paling lama di atas, tanda lewat `contact_alert_hours`), detail lead, formulir status, dan catatan.
- Antrean periksa inquiry dengan tiga formulir keputusan.
- Tautan "Leasing" di navigasi platform. Setiap formulir memanggil fungsi aksi yang sama dengan API JSON internal (ADR-0008).

**Bukti:** tes halaman dan aksi: `property_manager` ditolak (403); transisi status hanya maju; `lost` wajib alasan dan catatan; `duplicate` wajib menunjuk lead lain; `first_contact_at` terisi saat lead pertama kali keluar dari `new`; semua nilai di-escape.

## Task 9 — Observability dan runbook

> **Status:** Selesai 12 Desember 2026. `alerts.ts` (lima alert lewat `checkAlerts`), `report.ts` (bagian S3 di laporan mingguan lewat `weeklySection`, metrik di `GET /internal/leasing/metrics`, retensi lewat `applyRetention`, ikut `npm run retention -- --attachments`). Retensi juga menghapus subject dan teks dari payload event S3 sendiri, karena platform hanya mengosongkan `raw_payload`. Runbook `docs/runbooks/s3-leasing-operations.md` berisi menyalakan S3, pekerjaan harian, alasan antrean dan alasan balasan tanpa fakta, gangguan dan pemulihan (data basi, view rusak, LLM mati, SMTP mati, antrean menumpuk, lead terabaikan, impor ditolak), katalog chaos S3-C1..C15 versi final, dan kueri rekonsiliasi AC-7. Tes: `operations.test.ts` (3): alert dengan jam palsu (3 jam tidak, 5 jam ya; 8 hari basi; view dan konfigurasi rusak), laporan mingguan dan metrik dari data uji, retensi 89 dan 91 hari.

- Lima alert S3 (`design.md` §13), metrik, bagian S3 di laporan mingguan, dan retensi teks inquiry 90 hari. Semuanya lewat hook `SystemModule` yang sudah ada.
- Runbook `docs/runbooks/s3-leasing-operations.md`: mengimpor unit kosong, membaca alasan antrean dan alasan balasan tanpa fakta, data unit basi atau kosong, view S1 rusak, LLM mati, SMTP mati, antrean menumpuk, lead terabaikan, impor ditolak penjaga, dan versi final katalog chaos S3 (`design.md` §14).

**Bukti:** tes alert dengan jam palsu; laporan mingguan dari data uji; tes retensi.

## Task 10 — Simulator calon penyewa

> **Status:** Kode selesai 12 Desember 2026. Isinya `npm run simulate:leasing -- probe | send | report [--inbox] | chaos burst|both-addresses`, dan generator `src/dev/leasing-scenarios.ts` (17 jenis, seed bisa diulang). Generator mengikuti hasil B: variasi lewat portal (`SIM_PORTAL_EMAIL`, calon penyewa `<akun>+pNNN` di Reply-To, orang baru setiap gelombang), sedangkan email langsung punya satu identitas dan diharapkan "balasan bebas/dilewati jendela 24 jam". Tanpa `SIM_PORTAL_EMAIL`, hanya jenis langsung yang dikirim. `report` membandingkan hasil per jenis, memeriksa pasangan perlakuan setara, mengukur waktu balas dari database dan (dengan `--inbox`) dari kotak masuk simulator, serta menghitung rekonsiliasi AC-7. Log hanya berisi tag (`p007`), tanpa alamat. Tes: `src/dev/__tests__/leasing-scenarios.test.ts` (3, termasuk: ekspektasi generator = keputusan cek S3 untuk salinan sempurna). **Gelombang pertama di mailbox sungguhan (12 Desember 2026):** sebelumnya S3 dinyalakan di tenant dev (`s3:enable`, impor `fixtures/listings-example.csv`: 4 unit `listed`), tanpa akun portal. Gelombang berisi 10 email langsung (seed `20261212` 3 email dan `20261213` 7 email, karena sesi sempat restart di tengah pengiriman). `report`: **10/10 sesuai harapan** (5 `direct_code` → 1 lead dan 1 balasan berfakta, 4 lainnya digabung dengan balasan ditahan jendela 24 jam; 3 vendor → antrean `not_rental`; 2 laporan kerusakan → antrean dengan 1 template arahan). Rekonsiliasi AC-7: 10 event = 10 inquiry. 0 DLQ. 0 event S1 sejak email S3 pertama. Waktu balas: template arahan 38 detik dari email dikirim (30 detik menunggu poller, 9 detik proses). Balasan lead 172 detik, karena worker mati saat restart sesi dan run-nya baru diambil worker yang menyala lagi. Itu bukan ukuran AC-8. AC-8 diukur di Task 11 dengan portal dan volume yang cukup.

- `npm run simulate:leasing -- probe | send | report`. `probe` adalah skrip Task 0.
- Generator `src/dev/leasing-scenarios.ts` dengan seed yang bisa diulang. Skenarionya: langsung dengan kode iklan, nama+unit, alamat saja, salah ketik nama gedung, unit tidak tercantum, banyak unit, portal, portal tanpa Reply-To, orang yang sama lewat portal lalu langsung, laporan kerusakan, spam/vendor, prompt injection, bahasa Indonesia, balasan atas balasan S3, dan variasi pasangan perlakuan setara.
- `report` membandingkan hasil dengan harapan, dan mengukur waktu balas dari kotak masuk simulator.
- Mengikuti batas Gmail ADR-0009 butir 4, dihitung bersama S1 dan S2.

**Bukti:** satu gelombang kecil (10 email) diproses dan dilaporkan.

## Task 11 — Fase laptop (ADR-0009)

> **Status 13 Desember 2026:** beban, seluruh katalog chaos, gelombang campuran (AC-11), dan gladi VPS selesai; hasil dan temuannya ada di `docs/reports/s3-laptop-resilience.md`. 100 email S3, termasuk satu tulisan tangan pemilik; 375 tes lulus. Dua celah linimasa balasan ditemukan dan diperbaiki (`4e519a9`).
>
> - **Run kontinu dipersingkat** atas keputusan pemilik (13 Desember, ADR-0009 riwayat): dua percobaan berhenti karena laptop dimatikan (1 jam 20 menit dan 35 menit). Log di `logs/continuous/` dan `logs/run2/`.
> - **100 email tercapai** (13 Desember).
> - **Pasangan perlakuan setara ditinjau pemilik** (13 Desember), ditambah tiga pasangan: 8/8 identik.
> - **AC-12 (14 Desember):** pemilik menjelaskan 3 dari 20 kasus acak; sisanya menjadi syarat fase VPS. Temuan baru: linimasa menulis kategori antrean platform, bukan alasan S3 (laporan §7 no. 9).
> - **Milestone (14 Desember): lulus dengan syarat**, disetujui pemilik. Enam syarat dibawa ke fase VPS (laporan §10).
>
> Catatan 12 Desember (riwayat):
>
> - **Portal = alias.** Pemilik menambahkan `<akun>+portal@gmail.com` sebagai alias "Send mail as". Probe ulang menunjukkan **"portal_plus: From kept"** dan Reply-To utuh; `+p001` tanpa alias tetap diganti Gmail. `s3:enable` dijalankan ulang → `portal_added`. Tidak perlu akun ketiga.
> - **Email S3 sejauh ini: 48** dari target 100 (10 + gelombang 1 sebanyak 25 + 13 email chaos). Rekonsiliasi AC-7: event = inquiry di setiap pengecekan. 0 DLQ yang tersisa.
> - **Gelombang 1** (seed `20261214`, 25 email, 17 calon penyewa portal): 24/25 sesuai harapan. Yang meleset: "does the rent include a parking space?" dengan keyakinan 0,7 < 0,8 → antrean `low_kind_confidence`. Kalimat itu ambigu (bisa penyewa lama); dicatat untuk tinjauan `kind_confidence_min` (design §16 D1). Waktu balas gelombang ini: **17/17 ≤ 2 menit**, median 37 s, p95 48 s, maks 52 s.
> - **Chaos:** C6 (CSV kosong ditolak; data 8 hari → alert `s3_listings_stale` dan balasan tanpa fakta walau unit `matched`; impor ulang memulihkan), C5 (view S1 diganti nama → alert `s3_contract_broken`, run `FAILED_TERMINAL` `permanent`, tanpa balasan; view dikembalikan + `npm run dlq -- replay` → balasan berfakta), C9 (satu email ke S1 dan S3 → 1 event S1 dan 1 inquiry S3), C7 (10 email dalam 5 menit dari satu orang → semua ke lead yang sama, 0 balasan tambahan). C10, C11, C13, C14 tercakup gelombang (injection, kerusakan, portal tanpa Reply-To, email kosong).
> - **Temuan lain:** alert platform `hitl_expired` (critical) menyala dari tugas S1/S2 lama, bukan S3.
> - **Run kontinu (pertama) dimulai 12 Desember 2026 pukul 13:10 UTC** (target ≥ 24 jam). Poller dan worker berjalan sebagai proses terpisah dari folder utama. Pengirim pelan mengirim 24 email S3 (seed `20261215`, satu per jam) dan 8 email S1 (seed `20261216`, satu per 3 jam). `npm run alerts` dijalankan setiap 15 menit. Log ada di `logs/continuous/` (`poller.log`, `worker.log`, `s3-trickle.log`, `s1-trickle.log`, `alerts.log`, `monitor.log`), dan nomor proses di `pids.txt`. S2 menyala tanpa lalu lintas.
> - **Belum pada 12 Desember:** C1, C2, C3, C4, C8, C12, C15; sisa email sampai 100 ditambah email tulisan tangan; gelombang campuran S1+S2+S3 (AC-11); run kontinu 24 jam (dimulai 12 Desember malam, lihat bagian berikut); gladi VPS; laporan dan keputusan milestone; tinjauan pasangan perlakuan setara oleh pemilik.

- Minimal 100 email dari simulator dalam gelombang, ditambah email yang ditulis manual (minimal satu per sesi).
- Seluruh katalog chaos S3.
- Satu gelombang campuran S1, S2, dan S3 di mailbox yang sama (AC-11).
- Satu run kontinu 24–72 jam dengan ketiga sistem menyala, kecuali pemilik memutuskan lain secara tertulis (seperti S1 dan S2).
- Gladi VPS di laptop (`docker-compose.prod.yml`), termasuk backup dan uji restore.
- Laporan `docs/reports/s3-laptop-resilience.md` dan keputusan milestone tertulis. Setelah milestone ini disetujui, Discovery S4 boleh dimulai (ADR-0013).

**Bukti:** AC-1 sampai AC-13 di `prd.md` §7, masing-masing dengan perintah dan hasilnya. Angka funnel diberi label simulasi.

---

## Urutan dan ketergantungan

```
Task 0 ─► Task 1 ─► Task 2 ─► Task 3 ─► Task 4 ─► Task 5 ⇄ Task 6 ─► Task 7 ─► Task 8 ─► Task 9 ─► Task 10 ─► Task 11
(Gmail)  (ubah S1)                                 (golden dataset sebelum prompt final)
```

Task 5 (dataset dan prompt) dan Task 6 (cek deterministik) boleh dikerjakan bergantian, karena cek bisa diuji dengan LLM palsu. Task lainnya berurutan. Task 0 boleh dikerjakan saat Docker mati.

Tidak ada perkiraan tanggal. Sebagai pembanding, S2 butuh tiga hari dari spesifikasi sampai lulus fase laptop. S3 punya lebih banyak bagian yang menyentuh S1 (kirim email, view), tetapi tidak membaca dokumen PDF.

## Risiko utama rencana ini

| Risiko | Mitigasi |
|---|---|
| Task 1 merusak notifikasi atau threading S1 yang sudah lulus fase laptop | Tes S1 lengkap; tes penerimaan S1 tidak diubah; gelombang S1 10 email di mailbox sungguhan |
| Task 0 hasil B (Gmail mengganti `From`) | Akun uji kedua untuk portal; batas identitas email langsung dicatat di laporan |
| Email simulasi dengan alamat plus masuk Spam | Diperiksa di Task 0; filter Spam sudah tercatat sebagai catatan go-live S2 |
| Generator terlalu rapi, rasio balasan berfakta terlalu bagus | Email manual wajib; skenario alamat saja dan salah ketik; tinjau alasan balasan tanpa fakta setiap 25 inquiry |
| Pasangan perlakuan setara lulus karena terlalu mudah | Sebutan yang halus; pemilik meninjau pasangan sebelum prompt final |
| Kuota Gmail dibagi tiga sistem | Gelombang dijadwalkan; batas ADR-0009 butir 4 dihitung gabungan |
| Angka funnel simulasi dianggap hasil | Diberi label simulasi di laporan, laporan mingguan, dan setiap klaim |
