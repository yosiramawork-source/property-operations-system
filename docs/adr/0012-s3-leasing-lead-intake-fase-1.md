# ADR-0012 — S3 = Leasing Lead Intake & Response, batasnya dengan S1, dan ruang lingkup fase 1

- **Status:** Diterima (11 Desember 2026). Pemilik memilih D1–D7, lalu menyetujui ruang lingkup dan kriteria penerimaan secara keseluruhan.
- **Tanggal:** 11 Desember 2026
- **Mengubah:** `context/prd.md` §7 (nama dan status S3)
- **Terkait:** ADR-0001 dan ADR-0010 (S3 ditolak sebagai sistem pertama dan kedua karena tumpang tindih dengan S1), ADR-0009 butir 6 (memilih sistem tanpa data pengguna), ADR-0011 (router email per alamat), ADR-0013 (sistem yang direncanakan sebelum VPS), ADR-0014 (perubahan platform untuk S3)

## Konteks

S1 dan S2 sudah lulus fase laptop dengan catatan (disetujui pemilik 19 dan 20 November 2026). Belum ada VPS, klien, atau CI. Roadmap di `context/prd.md` §7 mencatat S3 sebagai "Inbound Lead / Work-Order Intake & Triage", dengan peringatan: "tumpang tindih parsial dengan S1; jangan dibangun sebelum batasnya jelas".

Fakta dari repository yang membentuk keputusan ini:

1. **"Work-order intake" lewat email sudah dikerjakan S1.** S1 tidak punya langkah yang membedakan pertanyaan sewa dari laporan kerusakan. Setiap email ke alamat S1 diproses sebagai permintaan perbaikan (kategori `other` bila tidak cocok), lalu berakhir `needs_info`, masuk antrean manusia, atau menjadi work order, tergantung hasil ekstraksi.
2. **Router email platform memilah menurut alamat tujuan** (ADR-0011). Sistem baru cukup mendapat alamat sendiri, tanpa menebak isi email.
3. **Kode kirim email "sekali saja" ada di dalam S1** (`src/systems/s1-maintenance/services/notification-service.ts`). S2 tidak mengirim email sama sekali.
4. **Master properti adalah tabel S1** (`s1_properties`).
5. Dari empat masalah di `context/prd.md` §2, hanya butir 3 (respons lambat menurunkan konversi) yang belum disentuh S1 dan S2.

## Keputusan

1. **S3 adalah Leasing Lead Intake & Response** (`s3-leasing`). Batasnya dengan S1:

   | | S1 | S3 |
   |---|---|---|
   | Siapa pengirimnya | Orang yang sudah tinggal di unit | Orang yang **belum** menyewa |
   | Apa yang diminta | Perbaikan | Informasi unit, kesempatan melihat unit |
   | Hasilnya | Work order | Lead untuk staf leasing |
   | Pemisah teknis | Alamat S1 | Alamat `<mailbox>+leasing@…` |

   Pemisahnya adalah alamat tujuan, bukan tebakan AI atas isi email. Email yang salah alamat ditangani menurut D5.

   Alasan memilihnya (nilai belajar, ADR-0009 butir 6):
   - **Respons cepat yang benar:** balasan dalam hitungan menit, dengan fakta (harga, tanggal tersedia) yang diambil kode dari data, tidak pernah dari model.
   - **Identitas orang:** S1 menahan permintaan ganda dan S2 menahan dokumen ganda. S3 menahan *orang* yang sama agar tidak menjadi dua lead.
   - **Aturan perlakuan setara untuk AI** di domain yang diatur hukum anti-diskriminasi perumahan. AI tidak boleh menilai, mengurutkan, atau menyaring orang, dan hal ini dibuktikan dengan uji.
   - **Kontrak data kedua antar sistem** (master properti S1) dan **pemakai kedua email keluar**, sehingga kode kirim email naik ke platform (ADR-0014).
2. **Tujuh keputusan ruang lingkup** (dipilih pemilik, 11 Desember 2026):
   - **D1 Kanal:** alamat plus `<mailbox>+leasing@…` di mailbox Gmail uji yang sama dengan S1 dan S2. Fase 1 menangani email langsung dari calon penyewa dan email notifikasi dari satu portal iklan rekaan. Balasan hanya dikirim ke pengirim asli, atau ke alamat Reply-To dari portal yang terdaftar di konfigurasi. Balasan tidak pernah dikirim ke alamat yang hanya tertulis di isi email.
   - **D2 Data unit kosong:** CSV (`npm run listings`, direncanakan). Setiap baris harus cocok dengan unit di master properti S1, yang dibaca lewat view baru milik S1, `s1_property_lookup_v1`.
   - **D3 Balasan otomatis:** satu email template. Fakta unit (harga sewa, tanggal tersedia, "per tanggal X, akan dikonfirmasi staf") hanya ditulis bila kode menemukan **tepat satu** unit iklan yang cocok **dan** data unit berumur ≤ 7 hari. Selain itu dikirim balasan tanpa fakta unit. Tidak ada janji ketersediaan, harga, atau jadwal lihat. Isinya berasal dari template dan data, bukan tulisan AI.
   - **D4 Ujung fase 1:** lead masuk antrean staf di `/ui`. Staf mengubah statusnya (dihubungi, jadwal lihat, mendaftar, berhasil, batal). Sistem tidak pernah memberi skor, peringkat, atau menyaring calon penyewa. Tidak ada booking kalender, formulir pendaftaran, cek latar belakang, atau penulisan ke CRM/PMS.
   - **D5 Salah alamat:** laporan kerusakan yang masuk ke alamat leasing tidak menjadi lead. S3 mengirim template arahan ("untuk perbaikan kirim ke alamat maintenance; untuk darurat telepon nomor ini"), lalu memasukkan email itu ke antrean manusia. S3 tidak meneruskan email ke S1.
   - **D6 Orang yang sama:** email dari alamat yang persis sama, selama lead-nya masih terbuka, digabung ke lead itu. Nama yang mirip atau nomor telepon yang sama hanya menjadi petunjuk untuk staf, tidak digabung otomatis. Balasan otomatis paling banyak satu per lead per 24 jam.
   - **D7 Target:** balasan ≤ 2 menit setelah email tiba pada ≥ 95% kasus uji. Alert menyala bila lead belum dihubungi staf dalam 4 jam (jam biasa, bukan jam kerja).
3. **Aturan pendukung** (rinciannya di `systems/s3-leasing/context/design.md`):
   - Satu email = satu inquiry = satu run. Satu lead = satu orang yang sedang mencari unit, dan bisa memuat beberapa inquiry.
   - Unit dicocokkan oleh **kode** yang memindai teks email: kode iklan, atau nama/alias properti ditambah unit, terhadap daftar unit kosong. Tidak ada fuzzy match. Petunjuk dari model hanya dipakai bila teksnya benar-benar tertulis di email.
   - Skema ekstraksi tidak punya field karakteristik pribadi, dan model tidak menulis ringkasan bebas. Staf membaca email aslinya.
   - Lampiran dari calon penyewa (slip gaji, KTP/paspor) **tidak disimpan**.
   - Sistem tidak pernah memindahkan lead melewati status `new`. Semua status sesudahnya diubah manusia.
4. **Kriteria penerimaan** adalah AC-1 sampai AC-13 di `systems/s3-leasing/context/prd.md` §7. Fase laptop S3 mengikuti ADR-0009: minimal 100 email, katalog chaos S3, run kontinu 24–72 jam (kecuali pemilik memutuskan lain secara tertulis), gladi VPS, dan laporan.
5. **S1 tidak diubah perilakunya.** Calon penyewa yang salah kirim ke alamat maintenance tetap diproses S1 sebagai permintaan perbaikan. Ini dicatat sebagai celah yang diketahui (`systems/s3-leasing/context/prd.md` Q3), dengan pemicu peninjauan.
6. **Waktu mulai implementasi:** setelah persetujuan ini dan setelah rencana implementasi ditulis atas permintaan pemilik. Task pertama membuktikan cara simulator memberi setiap calon penyewa simulasi alamat pengirim sendiri (ADR-0014 butir 5).

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| S3 = kanal baru untuk permintaan perbaikan (WhatsApp, formulir web) | Itu S1b, kanal tambahan S1, bukan sistem baru. WhatsApp ditunda ADR-0003 karena belum ada nomor bisnis |
| S3 = satu inbox umum yang dipilah AI ke S1, S2, atau manusia | Tugas router platform. S3 harus menyerahkan pekerjaan ke sistem lain, padahal ADR-0011 melarang satu sistem menulis ke sistem lain |
| S4 (Vendor & Procurement) sebagai sistem ketiga | Paling rumit: menunggu balasan berhari-hari, mengirim email yang mengikat ke vendor. Tetap direncanakan sesudah S3 (ADR-0013) |
| Email langsung saja, tanpa portal (D1) | Tidak meniru jalur lead yang paling umum |
| CSV unit dengan alamat sendiri, terpisah dari S1 (D2) | Dua daftar properti yang lama-lama berbeda isi |
| Tanpa data unit kosong (D2) | S3 hanya mencatat minat; nilainya paling kecil |
| Tanda terima saja, atau tanpa balasan otomatis (D3) | Portal biasanya sudah mengirim tanda terima. Tanpa balasan, nilai utama (kecepatan) hilang |
| Skor prioritas lead oleh AI (D4) | Risiko diskriminasi (misalnya nilai turun karena menyebut anak atau disabilitas), dan model tidak bisa menjelaskan nilainya |
| Jadwal lihat otomatis (D4) | Kalender, bentrok jadwal, dan pembatalan adalah sistem tersendiri. S1 juga sengaja tidak menjadwalkan |
| Meneruskan email salah alamat ke S1 (D5) | Butuh perubahan platform (sistem menyerahkan pekerjaan ke sistem lain), berisiko berputar, dan mengubah S1 |
| Email salah alamat masuk antrean tanpa balasan (D5) | Orang dengan pipa bocor menunggu sampai staf membuka antrean |
| Semua kemiripan orang diputuskan manusia (D6) | Balasan ke calon penyewa jadi lambat |
| Tidak pernah menggabungkan lead (D6) | Staf menghubungi orang yang sama dua kali |
| Alert 24 jam, atau dihitung dalam jam kerja (D7) | 24 jam terlalu lambat untuk calon penyewa. Jam kerja butuh kalender dan hari libur, sehingga ruang lingkup bertambah |
| Model memilih unit (fuzzy) dan fakta diambil dari pilihannya | Unit yang salah berarti harga dan tanggal yang salah terkirim ke orang luar |
| Model menulis ringkasan untuk staf | Ringkasan bebas bisa menyimpan hal pribadi yang tidak boleh dipakai untuk keputusan |

## Konsekuensi

- **Kode S1 berubah lagi** setelah S1 lulus fase laptop: kirim email naik ke platform, dan ada view baru (ADR-0014). Semua tes S1 dan satu gelombang email S1 diulang (AC-11).
- **S3 butuh S1 aktif**, karena master properti milik S1. Klien yang hanya mau S3 belum bisa dilayani. Pemicu menaikkan master properti ke platform ada di ADR-0014.
- **Alamat lengkap tidak dicocokkan di fase 1.** Calon penyewa yang hanya menulis alamat mendapat balasan tanpa fakta unit. Rasio balasan tanpa fakta diukur di uji ketahanan.
- **Bukti yang dihasilkan adalah bukti simulasi.** Status lead sesudah `new` (jadwal lihat, berhasil, batal) digerakkan pemilik sendiri saat uji, jadi angka funnel bukan perilaku pasar dan tidak boleh diklaim sebagai hasil.
- **Aturan perlakuan setara adalah default yang hati-hati, bukan nasihat hukum.** Hukum anti-diskriminasi perumahan berbeda per negara. Aturan ini wajib ditinjau untuk yurisdiksi klien sebelum ada data nyata.
- **Kuota Gmail dibagi tiga sistem** (ADR-0009 butir 4): sekitar 30 email per gelombang dan sekitar 100 per hari untuk S1, S2, dan S3 bersama.
- **Simulator butuh alamat pengirim yang berbeda untuk setiap calon penyewa simulasi**, karena S3 mengenali orang dari alamat email. Simulator S1 mengirim semua email dari satu akun.
- **Pemicu peninjauan:** ada pengguna nyata; rasio balasan tanpa fakta tinggi karena calon penyewa menulis alamat, bukan nama gedung atau kode iklan; staf tidak memperbarui status lead; portal nyata memakai format yang tidak tertangani; atau sistem lain (S4) juga membutuhkan master properti.
