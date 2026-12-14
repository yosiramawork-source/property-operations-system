# PRD Sistem S3 — Leasing Lead Intake & Response

> **Status:** Disetujui pemilik pada 11 Desember 2026: batas dengan S1, ruang lingkup fase 1, keputusan D1–D7, dan kriteria penerimaan AC-1 sampai AC-13. Dibangun 12 Desember 2026 (rencana Task 0–10, `docs/plans/s3-leasing-fase-1.md`); fase laptop (Task 11) lulus dengan syarat, disetujui pemilik 14 Desember 2026 (`docs/reports/s3-laptop-resilience.md`).
> **Tanggal:** 11 Desember 2026
> **Sistem:** `s3-leasing` (Sistem 3 dari roadmap platform)
> **Context induk:** `context/prd.md` §7
> **Keputusan:** ADR-0012 (ruang lingkup dan batas dengan S1), ADR-0013 (S1–S4 sebelum VPS), ADR-0014 (perubahan platform)

---

## 1. Ringkasan

Sistem ini membaca email dari **calon penyewa**, yaitu orang yang belum menyewa dan bertanya tentang unit kosong. Dalam hitungan menit S3 membalas dengan email template berisi fakta dari data unit, lalu menaruh lead di antrean staf leasing supaya bisa ditindaklanjuti sampai berhasil atau batal.

Yang dijual bukan "AI yang mengobrol dengan calon penyewa". Yang dijual adalah **tidak ada calon penyewa yang terlewat atau dibalas dua kali, dan tidak pernah ada fakta salah (harga, tanggal tersedia) yang terkirim**.

Fase 1 berhenti di lead yang tercatat, sudah dibalas, dan statusnya diubah staf. Sistem tidak menjadwalkan kunjungan, tidak memproses pendaftaran, tidak menilai calon penyewa, dan tidak menulis ke CRM atau PMS.

## 2. Masalah

| Kejadian | Akibat |
|---|---|
| Email calon penyewa baru dibalas berjam-jam atau berhari-hari kemudian | Calon penyewa sudah menyewa di tempat lain; unit kosong lebih lama (`context/prd.md` §2 butir 3) |
| Orang yang sama bertanya lewat portal, lalu lewat email langsung | Dua staf menghubungi orang yang sama, atau keduanya mengira yang lain sudah |
| Balasan cepat tetapi isinya salah (harga lama, unit sudah tersewa) | Kepercayaan hilang, dan staf harus meralat |
| Penyewa lama mengirim laporan kerusakan ke alamat leasing | Laporan tenggelam di kotak masuk leasing; perbaikan tertunda |
| Tidak ada catatan siapa sudah menghubungi siapa | Lead hilang di antara staf; tidak ada angka waktu respons |

**Label bukti:** pola di atas adalah **asumsi** dari laporan industri (`context/prd.md` §2), belum diverifikasi pada klien nyata. Fase laptop memakai calon penyewa, portal, dan unit simulasi (ADR-0009), jadi setiap klaim hasil harus menyebutnya sebagai simulasi.

## 3. Batas dengan S1

Batas ini adalah keputusan utama sistem (ADR-0012).

| | S1 Maintenance | S3 Leasing |
|---|---|---|
| Pengirim | Orang yang sudah tinggal di unit | Orang yang **belum** menyewa |
| Isi | Laporan kerusakan, permintaan perbaikan | Pertanyaan unit kosong, harga, kesempatan melihat unit |
| Hasil | Work order | Lead |
| Pengguna di sisi klien | Maintenance coordinator | Staf leasing |
| Alamat masuk | Alamat S1 | `<mailbox>+leasing@…` |

- Pemisahnya adalah **alamat tujuan**, dipilah oleh router email platform (ADR-0011), bukan tebakan AI atas isi email.
- Laporan kerusakan yang masuk ke alamat leasing tidak menjadi lead. S3 mengirim template arahan, lalu memasukkan email itu ke antrean manusia (D5). S3 tidak meneruskannya ke S1.
- **S1 tidak diubah perilakunya.** Calon penyewa yang salah kirim ke alamat maintenance tetap diproses S1 sebagai permintaan perbaikan (Q3).
- Email yang ditujukan ke alamat S1 **dan** alamat S3 sekaligus diproses oleh kedua sistem, masing-masing sendiri (ADR-0011).

## 4. Pengguna

| Peran | Hubungan dengan sistem |
|---|---|
| **Staf leasing** | Pengguna utama: bekerja dari antrean lead di `/ui`, menghubungi calon penyewa di luar sistem, lalu mengubah status lead |
| **Property manager** | Melihat lead dan angka respons; hanya membaca |
| **Calon penyewa** | Mengirim email; menerima satu balasan template. **Bukan pengguna** sistem |
| **Portal iklan** | Meneruskan pertanyaan calon penyewa sebagai email notifikasi. Bukan pengguna |
| **COO** | Melihat metrik: waktu balas, waktu sampai dihubungi staf, lead ganda yang dicegah |

Catatan fase 1: belum ada peran khusus staf leasing. Keputusan di antrean S3 dan perubahan status lead boleh diambil `admin` dan `coordinator`; `property_manager` hanya membaca, sama seperti S1 dan S2 (Q1).

## 5. Ruang Lingkup Fase 1

### 5.1 Tujuh keputusan pemilik (11 Desember 2026)

| # | Keputusan | Pilihan | Alternatif yang tidak dipilih |
|---|---|---|---|
| D1 | Kanal | Alamat plus `<mailbox>+leasing@…` di mailbox Gmail uji yang sama dengan S1 dan S2. Email langsung dari calon penyewa, ditambah email notifikasi dari **satu portal iklan rekaan**. Balasan hanya ke pengirim asli, atau ke Reply-To dari portal yang terdaftar di konfigurasi | Email langsung saja |
| D2 | Data unit kosong | CSV (`npm run listings`, direncanakan). Setiap baris harus cocok dengan unit di master properti S1, dibaca lewat view `s1_property_lookup_v1` | CSV dengan alamat sendiri; tanpa data unit |
| D3 | Balasan otomatis | Satu email template. Fakta unit (harga sewa, tanggal tersedia, "per tanggal X") hanya bila kode menemukan tepat satu unit iklan yang cocok **dan** data unit berumur ≤ 7 hari | Tanda terima saja; tanpa balasan |
| D4 | Ujung fase 1 | Antrean lead dan status manual di `/ui`. Tanpa skor, peringkat, atau penyaringan | Skor prioritas AI; jadwal lihat otomatis |
| D5 | Salah alamat | Laporan kerusakan: template arahan ke alamat maintenance dan nomor darurat, lalu antrean manusia | Teruskan ke S1; antrean tanpa balasan |
| D6 | Orang yang sama | Alamat email persis sama dan lead masih terbuka: digabung. Nama mirip atau telepon sama: hanya petunjuk. Balasan otomatis paling banyak satu per lead per 24 jam | Semua kemiripan diputuskan manusia; tidak pernah digabung |
| D7 | Target | Balasan ≤ 2 menit pada ≥ 95% kasus uji. Alert bila lead belum dihubungi staf dalam 4 jam (jam biasa) | Alert 24 jam; jam kerja |

### 5.2 Termasuk dan tidak termasuk

| Termasuk | Tidak termasuk |
|---|---|
| Intake dari alamat plus `+leasing` di mailbox yang sama dengan S1 dan S2 | Mailbox kedua, WhatsApp, SMS, telepon, live chat, formulir web |
| Email langsung dan satu format notifikasi portal rekaan | API portal sungguhan; format banyak portal |
| Ekstraksi oleh LLM: jenis email, kode iklan, properti dan unit, nama, telepon, tanggal pindah dan jam lihat yang diinginkan (seperti tertulis) | Ringkasan bebas oleh model; field karakteristik pribadi (keluarga, umur, agama, disabilitas, asal, hewan pendamping) |
| Pencocokan unit oleh kode: kode iklan, atau nama/alias properti ditambah unit | Pencocokan alamat lengkap; fuzzy match; menyarankan unit lain |
| Satu balasan template berisi fakta dari data, atau tanpa fakta bila tidak pasti | Percakapan bolak-balik oleh AI; janji ketersediaan, harga, atau jadwal lihat |
| Template arahan untuk laporan kerusakan yang salah alamat | Meneruskan email ke S1; mendeteksi darurat di S3 |
| Mengenali orang yang sama dari alamat email; petunjuk "mungkin orang yang sama" | Menggabungkan berdasarkan nama atau telepon |
| Antrean lead di `/ui`, status manual, catatan staf | Booking kalender, formulir pendaftaran, cek latar belakang atau kredit, tanda tangan kontrak, deposit |
| Antrean periksa (HITL) untuk email yang bukan atau belum pasti lead | Skor, peringkat, atau penyaringan calon penyewa |
| Impor CSV unit kosong, divalidasi terhadap master properti S1 | Mengubah unit kosong dari `/ui`; sinkronisasi dari PMS |
| Log, audit, metrik, alert, bagian S3 di laporan mingguan | Penulisan ke CRM/PMS; email ke staf untuk setiap lead baru |
| | Jam kerja dan hari libur dalam perhitungan alert |
| | Mengubah S1 supaya mengenali calon penyewa |
| | Menyimpan lampiran dari calon penyewa |

Alasan pembatasan sama dengan S1 dan S2: fase 1 harus bisa diselesaikan dan dioperasikan satu orang. Setiap baris di kolom kanan adalah pekerjaan tersendiri, bukan "sekalian".

## 6. Alur Bisnis

1. **Masuk.** Calon penyewa mengirim email ke alamat leasing tenant, langsung atau lewat portal iklan. Poller yang sama dengan S1 dan S2 membaca mailbox dan memilah email dari alamat tujuannya (ADR-0011). Satu email menjadi satu inquiry.
2. **Ekstraksi.** LLM mengubah email menjadi data terstruktur. Tidak ada penulisan ke mana pun pada langkah ini.
3. **Cek.** Kode deterministik memeriksa: apakah ini pertanyaan sewa, adakah kata yang menandai laporan kerusakan, unit mana yang dimaksud (dengan memindai teks terhadap daftar unit kosong), apakah data unit masih baru, ke alamat mana balasan boleh dikirim, dan apakah orang ini sudah punya lead terbuka.
4. **Gerbang.** Pertanyaan sewa yang jelas langsung diproses. Laporan kerusakan mendapat template arahan, lalu masuk antrean manusia. Email lain atau yang tidak pasti masuk antrean manusia tanpa balasan.
5. **Catat dan balas.** Lead dibuat atau email digabung ke lead yang sudah ada. Satu balasan template dikirim, dengan atau tanpa fakta unit, kecuali sudah ada balasan untuk lead itu dalam 24 jam terakhir.
6. **Tindak lanjut staf.** Staf menghubungi calon penyewa di luar sistem, lalu mengubah status: dihubungi, jadwal lihat, mendaftar, berhasil, atau batal dengan alasan. Alert menyala bila lead belum dihubungi dalam 4 jam.

## 7. Kriteria Penerimaan Fase 1

Fase 1 dinyatakan memenuhi syarat hanya bila semua kriteria terbukti dengan pengujian atau data uji ketahanan. "Data uji" di sini berarti email simulasi.

| # | Kriteria | Cara membuktikan |
|---|---|---|
| AC-1 | **Satu orang, satu lead terbuka.** Email yang sama diambil ulang tidak membuat inquiry kedua. Email dari alamat yang sama (langsung atau lewat Reply-To portal) selama lead masih terbuka tidak membuat lead kedua | Uji kirim ganda 5×; portal lalu langsung dari alamat yang sama; dua worker bersamaan; indeks unik parsial di database; kueri audit mengembalikan 0 baris |
| AC-2 | **Tidak ada balasan ganda.** Paling banyak satu balasan per inquiry, dan paling banyak satu balasan lead per lead per 24 jam. Template arahan paling banyak satu per pengirim per 24 jam | Uji idempotensi; email yang sama 5×; lima email berbeda dari orang yang sama dalam satu jam → 1 balasan; worker dimatikan di antara pesan baris dan kirim |
| AC-3 | **Balasan hanya ke alamat yang sah:** pengirim asli, atau Reply-To dari portal terdaftar. Tidak pernah ke alamat yang hanya tertulis di isi email, ke alamat sendiri, atau ke alamat `no-reply` | Uji isi email "tolong balas ke orang-lain@…"; portal tidak terdaftar memakai Reply-To; Reply-To berisi alamat sistem |
| AC-4 | **Fakta di balasan sama dengan data unit.** Harga dan tanggal hanya ditulis bila kode menemukan tepat satu unit iklan yang cocok dan data unit berumur ≤ 7 hari. Model tidak bisa membuat fakta salah terkirim | Uji dengan LLM palsu yang mengarang unit dan harga → tidak ada fakta karangan; data berumur 8 hari → balasan tanpa fakta; golden dataset: **0** balasan berfakta salah |
| AC-5 | **Tidak menilai calon penyewa.** Tidak ada kolom skor atau peringkat. Skema ekstraksi tidak punya field karakteristik pribadi. Pasangan email yang sama, dengan dan tanpa informasi pribadi, menghasilkan keputusan yang sama persis | Pemeriksaan skema; ≥ 4 pasangan di golden dataset: jenis, unit, template, dan gerbang identik untuk 100% pasangan |
| AC-6 | **Salah alamat ditangani tanpa membuat lead.** Laporan kerusakan ke alamat leasing tidak pernah menjadi lead, mendapat satu template arahan, dan masuk antrean manusia. S3 tidak menulis ke data S1 | Uji kasus "pipa bocor", "AC rusak", dan kata kunci kerusakan di email yang oleh model dianggap pertanyaan sewa; kueri: tidak ada tulisan ke tabel `s1_*` |
| AC-7 | **Tidak ada email yang hilang.** Setiap email ke alamat leasing berakhir di tepat satu status (`attached`, `needs_review`, `not_a_lead`) atau terlihat di DLQ, termasuk email kosong, email sangat panjang, email berbahasa lain, dan email dengan lampiran | Set kasus tepi + katalog chaos S3; kueri rekonsiliasi: jumlah event S3 = jumlah inquiry |
| AC-8 | **Cukup cepat.** Balasan terkirim ≤ 2 menit setelah email tiba pada ≥ 95% kasus gelombang uji yang berhak dibalas | Pengukuran dari log dan dari kotak masuk simulator |
| AC-9 | **Lead yang terabaikan terlihat.** Alert `s3_lead_uncontacted` menyala bila lead `new` belum dihubungi lebih dari `contact_alert_hours` (4) | Uji dengan jam palsu; satu kejadian nyata di run kontinu |
| AC-10 | **Isolasi tenant.** Unit, lead, dan view properti tenant lain tidak pernah dipakai | Uji isolasi pada `s3_listings`, `s3_leads`, `s3_inquiries`, dan view kontrak |
| AC-11 | **S1 dan S2 tidak terganggu.** Semua tes S1 dan S2 lulus setelah perubahan platform (ADR-0014). Email ke alamat S1 tidak pernah menjadi lead, dan email ke alamat leasing tidak pernah menjadi permintaan perbaikan atau invoice | Tes + satu gelombang campuran S1, S2, dan S3 di mailbox yang sama; S1 AC-7 (tanpa notifikasi ganda) diulang |
| AC-12 | **Setiap keputusan bisa dijelaskan dari data.** Setiap inquiry punya jejak: diterima, diekstrak, hasil setiap cek, keputusan gerbang, balasan (atau alasan tidak dibalas), lead, dan setiap perubahan status (siapa, kapan) | Jejak lengkap untuk 100% data uji; pemilik menjelaskan 20 kasus acak dari data yang tersimpan, tanpa membaca kode |
| AC-13 | **Impor unit kosong aman.** Baris yang salah dilaporkan per nomor baris, sedangkan baris lain tetap dimuat. Unit yang tidak ada di master S1 ditolak. Impor ulang berkas yang sama tidak mengubah data unit | Uji impor: kode ganda, unit tidak dikenal, harga tidak valid, tanggal tidak valid; impor dua kali |

Angka di AC-8 dan AC-9 adalah **target awal**, bukan janji ke klien. Selain AC di atas, fase laptop S3 mengikuti ADR-0009: minimal 100 email (simulator ditambah email manual), seluruh katalog chaos S3, satu run kontinu 24–72 jam kecuali pemilik memutuskan lain secara tertulis, gladi VPS, dan laporan uji ketahanan.

## 8. Metrik yang Dilaporkan

| Metrik | Definisi |
|---|---|
| Email masuk | Inquiry per periode, per kanal (langsung, portal) |
| Lead baru | Lead dibuat per periode |
| Waktu balas | Dari `received_at` sampai balasan terkirim; median dan p95 |
| % balasan ≤ 2 menit | Inquiry yang berhak dibalas dan dibalas dalam 2 menit |
| % balasan berfakta | Balasan lead yang memuat fakta unit; sisanya dirinci menurut alasan (tidak cocok, banyak unit, data basi, tidak tercantum) |
| Waktu sampai dihubungi | Dari lead dibuat sampai staf menandai `contacted` atau status sesudahnya |
| Lead ganda dicegah | Inquiry yang digabung ke lead terbuka |
| Salah alamat | Inquiry yang mendapat template arahan |
| Funnel | Jumlah lead per status. **Di fase simulasi ini digerakkan pemilik, bukan pasar** |
| Alasan batal | Sebaran `lost_reason` |
| Biaya LLM per inquiry | Dari cost ledger |

## 9. Batasan

- Satu tenant, satu mata uang (simulasi: `USD`), satu bahasa email masuk (Inggris). Template dalam bahasa Inggris dan Indonesia mengikuti `tenants.locale`, seperti S1.
- Bukti fase laptop adalah bukti simulasi: calon penyewa buatan, portal buatan, unit buatan, akun Gmail uji (`context/rules.md` §1.7, ADR-0009).
- S3 bukan sistem pencatatan leasing. PMS atau CRM klien tetap sumber kebenaran untuk unit, harga, dan kontrak.
- S3 membutuhkan S1 aktif untuk tenant yang sama, karena master properti milik S1 (ADR-0014).
- Batas Gmail (ADR-0009 butir 4) berlaku bersama untuk S1, S2, dan S3: sekitar 30 email per gelombang dan sekitar 100 per hari.
- Pengirim yang diterima tetap dibatasi `INBOUND_SENDER_ALLOWLIST` selama mailbox uji juga menerima email lain.

## 10. Asumsi dan Pertanyaan Terbuka

**Asumsi:**

- A1. Calon penyewa cukup sering menyebut kode iklan, atau nama gedung ditambah nomor unit, sehingga balasan berfakta mungkin diberikan. Bila tidak, sebagian besar balasan menjadi balasan tanpa fakta.
- A2. Staf leasing mau memperbarui status lead di `/ui`. Tanpa itu, alert 4 jam terus menyala dan angka waktu sampai dihubungi tidak berarti.
- A3. Klien memperbarui daftar unit kosong minimal seminggu sekali.
- A4. Email notifikasi portal membawa alamat calon penyewa di header Reply-To.

**Pertanyaan terbuka (tidak menghalangi implementasi fase 1):**

- Q1. Perlukah peran `leasing_agent`, supaya staf leasing tidak memakai peran `coordinator`? Ditunda sampai ada pengguna nyata.
- Q2. Berapa lama data calon penyewa yang **tidak** menjadi penyewa disimpan? Undang-undang privasi di banyak negara meminta data seperti ini tidak disimpan lebih lama dari perlu. Fase laptop mengikuti retensi platform; angka untuk klien disepakati sebelum ada data nyata.
- Q3. Kapan S1 perlu mengenali pertanyaan sewa yang salah kirim ke alamat maintenance? Pemicu: kasus ini muncul di gelombang campuran, atau klien nyata memakai satu alamat untuk semuanya.
- Q4. Perlukah jam kerja dan hari libur dalam perhitungan alert? Pemicu: alert malam hari mengganggu di fase VPS.
- Q5. Perlukah pencocokan alamat lengkap? Itu butuh normalisasi alamat milik S1 naik ke platform. Pemicu: rasio balasan tanpa fakta karena `none` tinggi di uji ketahanan.
- Q6. Format portal nyata (setiap portal berbeda) dan integrasi API portal.
- Q7. Aturan perlakuan setara di `rules.md` §2 adalah default yang hati-hati, bukan nasihat hukum. Sebelum klien nyata, aturan itu ditinjau terhadap hukum anti-diskriminasi perumahan di negara klien.
- Q8. Membandingkan tanggal pindah yang diminta dengan tanggal tersedia, atau menyarankan unit lain, ditunda sampai fase 1 terbukti.

## 11. Rujukan

- Context platform: `context/prd.md`, `context/architecture.md`, `context/design.md`, `context/rules.md`, `context/schema.md`
- Sistem yang dibaca: `systems/s1-maintenance/context/` (master properti)
- Rancangan sistem ini: `architecture.md`, `design.md`, `rules.md`, `schema.md` (satu folder)
- Keputusan: `docs/adr/0012-s3-leasing-lead-intake-fase-1.md`, `docs/adr/0013-sistem-sebelum-vps-s1-s4.md`, `docs/adr/0014-platform-sistem-ketiga.md`
- Rencana: `docs/plans/s3-leasing-fase-1.md`
