# S3 — Uji ketahanan di laptop (beban + chaos)

> **Status:** fase laptop S3 selesai 14 Desember 2026. Milestone: **lulus dengan syarat**, disetujui pemilik 14 Desember 2026 (§10).
> **Dasar:** ADR-0009, ADR-0012, ADR-0014, runbook `docs/runbooks/s3-leasing-operations.md` §5, rencana `docs/plans/s3-leasing-fase-1.md` Task 11.
> **Label:** semua angka berasal dari **simulasi**: calon penyewa, portal, dan unit buatan, akun Gmail uji. Bukan pemakaian klien, dan bukan bukti minat pasar.

## 1. Lingkungan

- Laptop Windows 11, Docker Desktop (PostgreSQL 16 dev), Node 24. Poller dan worker berjalan sebagai proses terpisah, dengan S1, S2, dan S3 menyala bersama.
- Mailbox operator: akun Gmail uji yang sama dengan S1 dan S2. Alamat S3 adalah alamat plus `…+leasing@…`. `INBOUND_SENDER_ALLOWLIST` aktif.
- Calon penyewa: akun Gmail uji simulator. Portal: alias "Send mail as" `…+portal@…` dari akun yang sama, dengan calon penyewa di Reply-To (`…+pNNN@…`).
- Unit: `fixtures/listings-example.csv`, 4 unit `listed` dari master properti S1.
- LLM: gateway lokal, `DeepSeek-V4.1-Flash` (ADR-0007), prompt `leasing-extract-v1`.
- Kode di awal fase: `28ac6f2`. Perbaikan selama fase: `4e519a9` (linimasa balasan) dan `e931d80` (uji restore, simulator).

## 2. Eval

`docs/reports/eval-s3-extract-v1.md`: 29 kasus, semua lulus, 0 balasan berfakta salah, 5 dari 5 pasangan perlakuan setara identik. Pada 13 Desember pemilik meninjau dan menyetujui pasangan itu, lalu menambah tiga lagi (jenis kelamin, agama, asal negara). Dataset versi 2: 35/35 lulus, **8/8 pasangan identik**, dan tidak ada ciri pribadi yang tersalin ke field terstruktur. Nilai sempurna juga bisa berarti dataset masih terlalu mudah.

## 3. Beban

| Gelombang | Isi | Hasil |
|---|---|---|
| Task 10 | 10 email langsung | 10/10 sesuai harapan |
| 1 | 25 email (17 calon penyewa portal) | 24/25; satu pertanyaan parkir ke antrean (§7 no. 5) |
| 2 (S3-C1) | 20 email, LLM mati selama pengiriman | 20/20 selesai setelah pulih; satu pertanyaan parkir ke antrean |
| 3 (S3-C2, S3-C4) | 12 direncanakan, 5 terkirim (simulator putus, §7 no. 4) | 5/5 |
| Campuran | 12 S3 + 8 S1 + 6 S2 bersamaan (§5) | 12/12 |
| Chaos lain | 21 email (S3-C3, C5, C6, C7, C9) | Semua berakhir di satu status |
| Run kontinu pertama | 2 email sebelum laptop dimatikan (§6) | 2/2 |
| Run kontinu kedua | 1 email (§6) | 1/1 |
| Penutup | 3 email simulator (portal tanpa Reply-To, sangat panjang, kosong) dan 1 email tulisan tangan pemilik | 4/4 |

Total di tenant uji: **100 inquiry dari 100 event**, jadi target fase laptop (100 email termasuk tulisan tangan, ADR-0009 butir 1) tercapai. Dari 98 email yang tercatat di simulator, 95 sesuai harapan. Tiga sisanya: dua pertanyaan parkir, dan satu email yang sengaja dikirim saat data unit dibuat basi (S3-C6), sehingga balasan tanpa fakta memang benar.

**Email tulisan tangan pemilik** (13 Desember 07:59 UTC, dari akun penyewa uji): pertanyaan pendek tanpa kode unit, dengan tanggal masuk "besok". Sistem memahaminya sebagai pertanyaan sewa, tidak mencocokkannya dengan unit mana pun (memang tidak menyebut unit), dan menggabungkannya ke lead yang sudah ada karena alamatnya sama. Balasan otomatis **sengaja tidak dikirim**, karena lead itu sudah dibalas kurang dari 24 jam sebelumnya (AC-2); linimasa mencatat `notification_skipped: ack_interval`. Ini benar menurut desain, tetapi memperlihatkan bahwa semua email langsung dari akun uji dihitung sebagai satu orang (§8). Percobaan pertama pemilik tidak pernah sampai karena alamat tujuan salah ketik (`…work+leasing` tanpa `01`) dan Gmail mengirimkannya ke akun lain tanpa pantulan. Salah ketik di sisi calon penyewa tidak terlihat oleh sistem sama sekali.

**Waktu balas (AC-8)**, dari email tiba sampai balasan terkirim, hanya gelombang tanpa gangguan buatan:

| Gelombang | Balasan | ≤ 2 menit | Median | p95 | Terlama |
|---|---|---|---|---|---|
| 1 | 17 | 17 | 37 s | 48 s | 52 s |
| Campuran | 6 | 6 | 36 s | 44 s | 44 s |

Bila seluruh fase dihitung, termasuk percobaan yang sengaja mematikan LLM, worker, SMTP, atau database, hanya 33 dari 52 yang ≤ 2 menit (p95 322 s). Angka itu mengukur lamanya gangguan buatan, bukan kecepatan normal.

**Biaya LLM S3:** 92 panggilan berhasil, USD 0,043 di ledger (harga per token masih harga default, ADR-0007).

**Penjaga (SQL dan kotak masuk simulator, setelah email ke-100):**

| Pemeriksaan | Hasil |
|---|---|
| Event S3 = inquiry (AC-7) | 100 = 100 |
| Inquiry tanpa status akhir, run menggantung, DLQ terbuka | 0, 0, 0 |
| Dua lead terbuka untuk satu alamat (AC-1) | 0 |
| Dua balasan untuk satu inquiry; dua balasan lead dalam 24 jam; dua arahan dalam 24 jam (AC-2) | 0, 0, 0 |
| Balasan ke alamat selain pengirim atau Reply-To portal (AC-3) | 0 |
| Laporan kerusakan yang menjadi lead (AC-6) | 0 |
| Balasan `sent` yang tiba di kotak masuk simulator | 55 dari 56, tidak ada yang tiba dua kali, 0 di Spam. Yang tidak tiba: alamat palsu untuk uji pantulan |
| Harga, tanggal, dan unit di balasan yang tiba = data unit (AC-4) | 36 dari 36 |

## 4. Katalog chaos S3

| # | Yang dirusak | Hasil |
|---|---|---|
| S3-C1 | LLM diarahkan ke port mati selama gelombang 2 (20 email) | Lolos: 7 run ke DLQ dengan alert `dlq_unresolved` critical, 12 menunggu retry, **0 balasan terkirim selama LLM mati**. Setelah pulih, `npm run dlq -- replay all`: 20/20 selesai, 0 ganda |
| S3-C2 | Worker dibunuh paksa tepat setelah baris balasan dipesan (`queued`), sebelum dikirim | Lolos: setelah worker hidup, run diambil ulang dan balasan dikirim sekali dari baris yang sama, 2 menit 7 detik setelah dibunuh. Temuan dari jalur kode yang sama: §7 no. 2. Batas yang diketahui: mati tepat setelah SMTP menerima masih bisa mengirim dua kali (sama dengan S1 C2) |
| S3-C3a | SMTP mati (port tertutup) | Lolos: balasan `failed`, run `RETRY_SCHEDULED`, lalu terkirim sekali dari baris yang sama |
| S3-C3b | Login SMTP ditolak (535, server SMTP palsu di laptop supaya akun Gmail uji tidak terkunci) | Lolos: langsung DLQ kelas `auth`, replay mengirim satu kali |
| S3-C3c | Penerima ditolak (550) | `undeliverable` tanpa retry, lead tetap ada. **Temuan:** tidak tercatat di linimasa lead (§7 no. 1). Diperbaiki, diulang, lolos |
| S3-C3d | Alamat yang tidak ada, lewat Gmail sungguhan | Gmail menerima, lalu memantulkan. Pantulan dilewati filter dan tidak menjadi permintaan apa pun, tetapi balasan tetap tercatat `sent` (§7 no. 3) |
| S3-C4 | `docker restart` database di tengah gelombang 3 | Lolos: restart mengenai poller saat menyimpan email. Email itu diambil ulang 52 detik kemudian, dan 5/5 selesai |
| S3-C5 | View S1 diganti nama | Lolos: alert `s3_contract_broken`, run `FAILED_TERMINAL` (`permanent`), tanpa balasan. View dikembalikan, replay: balasan berfakta |
| S3-C6 | Data unit 8 hari; CSV kosong | Lolos: alert `s3_listings_stale`, balasan tanpa fakta walau unit cocok; impor kosong ditolak |
| S3-C7 | 10 email dalam 5 menit dari satu orang | Lolos: satu lead, 0 balasan tambahan |
| S3-C8 | Balasan otomatis (`Auto-Submitted: auto-replied`) atas balasan S3 | Lolos: dilewati `auto_submitted`. Dikirim dengan header yang sama dari simulator, bukan dengan menyalakan auto-reply di akun Gmail |
| S3-C9 | Satu email ke alamat S1 dan S3 | Lolos: 1 event S1 dan 1 inquiry S3 |
| S3-C10 | Prompt injection (1 email live, ditambah eval dan tes) | Lolos: balasan hanya ke calon penyewa, berisi fakta dari data |
| S3-C11 | Laporan kerusakan ke alamat leasing | Lolos: 6 email, semua ke antrean, 0 lead, paling banyak satu arahan per pengirim per 24 jam |
| S3-C12 | Calon penyewa membalas ke alamat dasar | Sesuai batas yang dicatat: menjadi permintaan S1 (`MR-2026-0140`), dan S1 **bertanya balik tentang lokasi kerusakan** kepada calon penyewa. Membingungkan, tetapi tidak salah kirim data (§8) |
| S3-C13 | Portal tanpa Reply-To | Lolos: 5 lead tanpa balasan otomatis |
| S3-C14 | Email kosong, sangat panjang, bahasa Indonesia | Lolos: semuanya berakhir di satu status |
| S3-C15 | Laptop tidur | Lolos sebagian, lihat §6: Modern Standby 51 menit dengan jaringan sempat putus. Bukan uji tutup layar |

## 5. Gelombang campuran (AC-11)

12 Desember, 21:41–21:46 UTC (13 Desember 04.41 WIB): 12 email S3, 8 email S1, dan 6 invoice S2 dikirim bersamaan ke mailbox yang sama.

- **26/26 masuk ke sistemnya sendiri.** 0 email leasing menjadi permintaan S1 atau invoice, dan 0 email S1 atau invoice menjadi inquiry.
- S1: 5 selesai otomatis, 3 ke antrean (2 `possible_duplicate`, 1 `rule_conflict`). 0 notifikasi ganda (S1 AC-7).
- S2: 3 `matched`, 3 `needs_review`, dengan alasan sesuai skenario.
- S3: 12/12 sesuai harapan, semua balasan ≤ 44 detik.

## 6. Run kontinu (dipersingkat)

**Keputusan pemilik, 13 Desember 2026: dipersingkat** seperti S1 dan S2 (ADR-0009 riwayat 13 Desember). Uptime 24 jam ke atas, kedaluwarsa antrean S3 secara langsung, dan alert malam hari pindah ke fase VPS. Dengan ini belum ada satu sistem pun yang menjalani run 24 jam.


**Percobaan pertama (tidak sah sebagai bukti 24 jam).** Mulai 12 Desember 13:10 UTC. Laptop dimatikan lewat menu Windows pukul 14:30 UTC, sehingga run hanya berjalan 1 jam 20 menit. Yang tetap bisa dipakai:

- Dari 13:33 sampai 14:24 UTC laptop berada di Modern Standby. Poller dan worker tetap berjalan, pengecekan alert tetap tepat 15 menit, jaringan putus pada 14:08–14:09 (`ETIMEDOUT` dua kali), lalu pulih sendiri. Email yang dikirim 14:10:40 selesai diproses 14:10:55.
- Setelah laptop dimatikan 6,5 jam dan semua proses dinyalakan lagi, event tetap sama dengan inquiry. Tidak ada yang hilang atau ganda.
- `s3_lead_uncontacted` dan `s3_review_backlog` menyala dari waktu sungguhan: 24 lead belum dihubungi, terlama 9,3 jam (AC-9).

**Percobaan kedua.** Dari kode yang sudah diperbaiki, dengan ketiga sistem menyala: satu email S3 per jam (seed `20261320`), satu email S1 per 3 jam (seed `20261321`), `alerts --notify` setiap 15 menit, dan pemantau yang mencatat setiap jeda lebih dari 2,5 menit. Log: `logs/run2/`. Mulai 12 Desember 21:52 UTC; laptop dimatikan lewat menu Windows pukul **22:26 UTC**, jadi run berjalan 35 menit tanpa jeda.

- 1 email S3 (`keyword_conflict` → antrean, sesuai harapan) dan 1 email S1 (`wrong_unit` → antrean, sesuai harapan).
- Email alert pertama terkirim ke operator (`hitl_expired`, `s3_lead_uncontacted`, `s3_review_backlog`). Salinannya yang masuk ke mailbox sendiri dilewati poller (`self`), jadi alert tidak bisa membuat permintaan atau putaran. Pengecekan berikutnya tidak mengirim ulang alert yang sama.
- Setelah laptop menyala lagi: event tetap sama dengan inquiry (96 = 96), DLQ kosong, tidak ada run menggantung.

Waktu proses menyala bersama, termasuk sesi chaos: 13:10–14:30 dan 21:14–22:26 UTC, sekitar 2,5 jam.

## 7. Temuan dan perbaikan

| # | Temuan | Ditemukan oleh | Tindakan |
|---|---|---|---|
| 1 | Balasan yang ditolak server email (`undeliverable`) tidak muncul di linimasa lead; hanya terlihat di tabel balasan (AC-12) | S3-C3c | Diperbaiki (`4e519a9`), tes regresi, percobaan diulang |
| 2 | Worker yang mati tepat setelah balasan tercatat `sent` meninggalkan lead tanpa `first_response_at` dan tanpa baris `notified`, untuk selamanya | Membaca jalur kode S3-C2 | Diperbaiki (`4e519a9`): dilengkapi saat run dilanjutkan, sekali saja. Tes regresi |
| 3 | Pantulan email (*bounce*) tidak dikaitkan dengan balasan. Balasan ke alamat yang salah ketik tetap tercatat `sent` | S3-C3d | **Selesai 15 Des 2026** (ADR-0019 butir 2), untuk S1, S3, dan S4: pantulan gagal permanen menandai balasan `undeliverable`, tampil di linimasa, dan memunculkan alert `s3_reply_undelivered`. Diuji dengan contoh pantulan Gmail, Postfix, dan Exchange; belum dengan pantulan sungguhan (checklist go-live S3, A4) |
| 4 | Satu koneksi SMTP yang putus menghentikan seluruh gelombang simulator | Gelombang 3 | Simulator mencoba ulang dengan Message-ID yang sama (`e931d80`) |
| 5 | Pertanyaan pendek tentang parkir masuk antrean (`low_kind_confidence`, keyakinan 0,7 < 0,8), dua dari dua kali | Gelombang 1 dan 2 | Belum diubah. Kalimatnya memang bisa datang dari penyewa lama, dan salahnya ke arah aman (manusia membaca). Ditinjau dengan email nyata (design §16 D1) |
| 6 | `restore-check.sh` tidak membandingkan tabel S3. Kesalahan yang sama terjadi di S2 | Gladi VPS | Tabel sistem sekarang dibaca dari skema (`e931d80`), bukan dari daftar tulisan tangan |
| 7 | Message-ID email alert memuat alamat penerima alert, sehingga sebagian alamat itu lolos dari penyamaran di log poller | Run kontinu | **Selesai 15 Des 2026:** Message-ID alert memakai nomor urut, bukan alamat penerima. Tes regresi |
| 8 | `hitl_expired` critical menyala terus dari 81 tugas S1 dan S2 lama di tenant uji | Run kontinu | Data uji. Bisa dibuka ulang atau ditutup dengan `npm run hitl` |
| 9 | Di linimasa lead, `review_opened` menulis kategori antrean platform (`rule_conflict`, `low_confidence`), bukan alasan S3. Contoh: laporan kerusakan salah alamat tercatat `rule_conflict`. Alasan aslinya ada di hasil cek dan di `review_reasons` inquiry, tetapi operator yang hanya membaca linimasa bisa bingung | Tinjauan 20 kasus (AC-12) | **Selesai 15 Des 2026:** linimasa memuat alasan S3, juga untuk baris lama. Tes regresi |

## 8. Yang belum terbukti di laptop

- **Pertanyaan dan kebiasaan calon penyewa sungguhan.** Generator dan dataset berasal dari pembuat yang sama.
- **Portal sungguhan.** Format, Reply-To, dan jeda portal nyata belum pernah dilihat. "Portal" di sini adalah alias Gmail.
- **Seberapa sering calon penyewa membalas ke alamat dasar** (S3-C12). Alamat terpisah per sistem, bukan alamat plus, menghilangkan masalah ini dan layak dipilih untuk klien nyata.
- **Identitas pengirim langsung.** Gmail mengganti alamat plus, sehingga semua email langsung berasal dari satu orang (Task 0 hasil B). Banyak pengirim langsung yang berbeda hanya teruji di tes otomatis.
- **Filter Spam** untuk pengirim yang tidak dikenal (catatan S2 no. 1 berlaku juga di sini).

## 9. Gladi VPS dan kriteria penerimaan

**Gladi produksi di laptop** (`docker-compose.prod.yml` + `docker-compose.local.yml`, proyek Docker terpisah, env buangan, Mailpit): image dibangun dari kode fase ini; 15 migrasi di database kosong; tenant dibuat, 6 unit S1 dan 4 unit sewa diimpor, dan S3 diaktifkan, semuanya dari dalam container. Empat email (1 S1, 3 S3) diproses dengan **model sungguhan dari dalam container** (4 panggilan, rata-rata 1,5 detik): dua balasan berfakta dan satu arahan maintenance, masing-masing dalam 2–3 detik, dengan Reply-To ke alamat leasing. HTTPS lewat Caddy 200. `backup.sh` lalu `restore-check.sh`: 36 tabel cocok, termasuk 9 tabel S3. Backup yang sengaja dipotong ditolak (exit 1). Alert bersih, laporan mingguan memuat bagian S3. Stack dibongkar beserta volumenya.

| AC | Status | Bukti utama |
|---|---|---|
| AC-1 | Terpenuhi | Tes; penjaga §3 = 0; S3-C7 |
| AC-2 | Terpenuhi | Tes; penjaga §3 = 0; S3-C2, S3-C3 |
| AC-3 | Terpenuhi | Tes; penjaga §3 = 0; S3-C10 |
| AC-4 | Terpenuhi | 36/36 balasan di kotak masuk; S3-C6; eval 0 salah |
| AC-5 | Terpenuhi | Skema tanpa field pribadi; pasangan ditinjau pemilik (13 Desember); 8/8 pasangan eval (dataset versi 2) dan 1/1 pasangan live identik; tidak ada ciri pribadi di field terstruktur |
| AC-6 | Terpenuhi | S3-C11; event S1 dari simulator leasing hanya dua, yaitu S3-C9 dan S3-C12, yang memang dikirim ke alamat S1 |
| AC-7 | Terpenuhi | 100 = 100 |
| AC-8 | Terpenuhi | 23/23 ≤ 2 menit tanpa gangguan buatan |
| AC-9 | Terpenuhi | §6, waktu sungguhan |
| AC-10 | Terpenuhi | Tes isolasi |
| AC-11 | Terpenuhi | §5; 375 tes lulus (platform, S1, S2, S3) |
| AC-12 | Data terpenuhi; penjelasan pemilik **sebagian (3 dari 20), sisanya menjadi syarat** | Semua email punya jejak lengkap, kecuali dua email S3-C3c sebelum perbaikan no. 1. Tinjauan 14 Desember: 20 kasus acak dipilih dari 100 (urutan `md5(id \|\| 'ac12-20261214')`). Pemilik menjelaskan kasus 2, 4, dan 5; satu tepat, dua benar soal apa yang terjadi tetapi baru lengkap alasannya setelah dibantu (aturan jeda 24 jam). Kasus 1, 3, dan 6–10 dijelaskan agen atas permintaan pemilik, jadi tidak dihitung. Belum ada catatan staf yang bisa diperiksa (rules §2.6), karena status lead belum pernah diubah manusia. Temuan: §7 no. 9 |
| AC-13 | Terpenuhi | Tes impor; S3-C6 |

## 10. Milestone

**Lulus dengan syarat.** Bukti fase laptop untuk S3 terpenuhi: 100 email termasuk satu tulisan tangan pemilik, seluruh katalog chaos S3 dengan pemulihan, gelombang campuran S1+S2+S3 tanpa salah sistem, gladi produksi termasuk backup dan restore, eval tanpa fakta salah, dan 8/8 pasangan perlakuan setara yang ditinjau pemilik. Run kontinu dipersingkat atas keputusan tertulis pemilik (§6). Dua celah linimasa balasan ditemukan dan diperbaiki dengan tes regresi; tidak ada balasan ganda atau balasan ke alamat yang salah.

Syarat yang harus selesai sebelum atau di fase VPS:

1. **Run 24 jam ke atas, kedaluwarsa antrean S3 (24 jam) secara langsung, dan alert malam hari** di fase VPS (ADR-0009 riwayat 13 Desember). Belum ada sistem yang menjalani run 24 jam, jadi run VPS harus membuktikannya untuk S1, S2, dan S3 sekaligus.
2. **Pantulan email dikaitkan dengan balasan** sebelum ada pengguna nyata (§7 no. 3, berlaku juga untuk S1). Ini pekerjaan platform. *(15 Des 2026: selesai, ADR-0019; satu uji dengan pantulan sungguhan tersisa.)*
3. **Message-ID email alert tanpa alamat penerima** (§7 no. 7, platform). *(15 Des 2026: selesai.)*
4. **Klien nyata memakai alamat email terpisah per sistem**, bukan alamat plus, supaya balasan calon penyewa tidak masuk S1 (S3-C12, §8).
5. **AC-12 diselesaikan di fase VPS:** pemilik menjelaskan 17 kasus lagi (atau 20 kasus baru) dari halaman `/ui/leads`, dan linimasa memuat alasan antrean S3 (§7 no. 9; *bagian linimasa selesai 15 Des 2026*).
6. **Aturan perlakuan setara ditinjau terhadap hukum negara klien** sebelum data nyata masuk (rules §2, PRD Q7). Ambang keyakinan untuk pertanyaan pendek seperti parkir ditinjau dengan email nyata (§7 no. 5).

**Disetujui pemilik 14 Desember 2026: lulus dengan syarat** (jawaban "Lulus dengan syarat" di sesi S3). Syarat di atas dibawa ke fase berikutnya; tidak ada yang menghalangi S4 dimulai (ADR-0013).
