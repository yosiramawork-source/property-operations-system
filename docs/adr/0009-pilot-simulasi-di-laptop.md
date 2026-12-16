# ADR-0009 — Uji ketahanan di laptop, pilot simulasi teratur di VPS

- **Status:** Diterima (16 November 2026), direvisi 18 November 2026 (lihat Riwayat). Butir 3 diperjelas oleh ADR-0013 (11 Desember 2026): sistem yang direncanakan sebelum VPS adalah S1–S4
- **Tanggal:** 16 November 2026
- **Mengubah:** ADR-0006 butir 2 (pilot berbasis volume **nyata**) dan butir 3 (kapan VPS disewa). Butir lain ADR-0006 tetap berlaku.

## Konteks

ADR-0006 menetapkan bahwa sebuah sistem selesai setelah pilot dengan minimal 100 permintaan **nyata** dalam minimal 14 hari, dan bahwa VPS disewa saat sistem siap dipilot. Kedua hal itu mengandaikan ada klien.

Pemilik memutuskan **tidak mencari klien untuk saat ini**, dengan alasan belum ada calon yang akan percaya pada sistem tanpa rekam jejak. Pemilik menguji 1–2 jam per hari di laptop.

Uji mailbox sungguhan pada 15 November (`docs/reports/s1-real-mailbox-test.md`) menunjukkan bahwa uji di laptop dengan email asli tetap menemukan bug yang tidak tertangkap 194 tes. Laptop juga sudah bisa menjalankan stack produksi lengkap (`docker-compose.prod.yml` + `docker-compose.local.yml`).

Sesi uji 1–2 jam per hari di laptop tidak bisa meniru ritme harian sebuah server yang menyala 24 jam. Yang bisa dilakukan laptop dengan baik adalah menekan sistem: banyak email dalam waktu singkat, dan komponen yang sengaja dirusak di tengah jalan. Kegagalan seperti itu lebih murah ditemukan sekarang daripada setelah semua sistem pindah ke server.

## Keputusan

1. **Selama belum ada pengguna nyata, setiap sistem melewati dua fase.**

   **Fase laptop: uji ketahanan (beban + chaos).** Sistem selesai di laptop setelah:
   - minimal **100 permintaan** diproses: dari generator penyewa simulasi (`npm run simulate`) dikirim dalam gelombang, ditambah email yang ditulis manual (minimal satu per sesi);
   - **setiap percobaan di katalog chaos** (`docs/runbooks/s1-email-operations.md` §8.2) dijalankan minimal sekali. Hasilnya sesuai harapan, atau masalahnya diperbaiki lalu percobaannya diulang;
   - **satu run kontinu 24–72 jam** (sleep dimatikan, satu email kira-kira setiap 30 menit), supaya kedaluwarsa HITL 24 jam dan alert saat tidak ada yang menonton ikut teruji;
   - **gladi VPS** di laptop (`docker-compose.prod.yml`), termasuk backup dan uji restore;
   - **laporan uji ketahanan** dan keputusan milestone tertulis.

   Tidak ada syarat jumlah hari. Perkiraan: sekitar satu minggu per sistem.

   **Fase VPS: pilot simulasi teratur.** Setelah VPS disewa (butir 3), sistem menjalani pilot simulasi dengan ritme harian yang realistis selama minimal **14 hari kalender**, dengan laporan mingguan (`weekly-report.ts`). Rinciannya (volume per hari, jadwal, siapa yang menulis email manual) ditetapkan saat VPS disewa.
2. **Pilot nyata ditunda, bukan dihapus.** Begitu ada satu pengguna nyata, ADR-0006 berlaku lagi untuk sistem itu.
3. **Semua sistem dijalankan di laptop dulu.** VPS disewa saat (a) semua sistem yang direncanakan selesai fase laptop, **atau** (b) ada pengguna nyata, mana yang lebih dulu.
4. **Batas volume di laptop mengikuti Gmail.** Maksimal sekitar 30 email per gelombang, berjarak minimal 10 detik, dan sekitar 100 permintaan per hari. Akun operator ikut mengirim 2–3 email per permintaan (konfirmasi ke penyewa, notifikasi coordinator), dan Gmail bisa mengunci sementara akun yang pengirimannya tiba-tiba melonjak. Uji beban yang lebih besar membutuhkan server email lokal, yang baru dibuat bila dibutuhkan.
5. **Mailbox, penyewa simulasi, dan data properti memakai akun dan data uji**, tidak pernah data klien.
6. **Satu sistem pada satu waktu tetap berlaku.** Tanpa data pengguna, sistem berikutnya dipilih berdasarkan nilai belajar (`docs/working-agreements.md` §1), dan alasannya ditulis.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Mencari klien sekarang (ADR-0006 apa adanya) | Pemilik menilai belum ada calon yang akan percaya tanpa rekam jejak |
| Menyewa VPS sekarang untuk uji 24 jam | Biaya bulanan tanpa pengguna; run kontinu 24–72 jam di laptop mencakup sebagian besar manfaatnya |
| Pilot teratur 14 hari di laptop untuk setiap sistem (versi 16 November) | Sesi 1–2 jam per hari tidak meniru ritme server 24 jam, dan setelah beberapa hari pertama hampir tidak ada temuan baru. Dua minggu per sistem dikali banyak sistem terlalu lama |
| Langsung pilot teratur tanpa uji beban dan chaos | Kegagalan saat ramai atau saat komponen mati baru ketahuan setelah semua sistem ada di server, bersamaan |
| Uji sesekali tanpa ukuran | Tidak menghasilkan bukti; tidak bisa dibandingkan dengan target ADR-0006 |
| Gladi deployment hanya sekali di akhir semua sistem | Semua masalah server muncul bersamaan dan sulit dilacak |

## Konsekuensi

- **Bukti yang dihasilkan adalah bukti simulasi.** Setiap klaim (portofolio, proposal, README) harus menyebutnya sebagai uji ketahanan atau pilot simulasi dengan penyewa buatan, bukan pemakaian klien (`context/rules.md` §1.7).
- **Generator adalah tebakan perilaku penyewa.** Hasil yang terlalu bagus bisa berarti generatornya terlalu rapi. Karena itu email manual tetap wajib, dan variasi generator ditambah setiap kali ada temuan.
- **Percobaan chaos diharapkan menemukan celah.** Misalnya, belum ada alert bila poller berhenti membaca mailbox. Celah seperti itu dicatat di laporan, lalu diperbaiki atau diputuskan secara tertulis untuk ditunda, sebelum fase VPS.
- **Ketergantungan pada gateway LLM di laptop tetap ada** sampai deployment (ADR-0007). Jalur API provider langsung diuji saat gladi VPS terakhir.
- **Perilaku yang hanya muncul di server atau dalam waktu lama** (sertifikat publik, reputasi IP pengirim, uptime berminggu-minggu, ritme harian) baru teruji di fase VPS.
- **Pemicu peninjauan:** ada pengguna nyata; batas Gmail menghalangi uji beban yang dibutuhkan; percobaan chaos berhenti menemukan masalah baru; atau semua sistem yang direncanakan selesai fase laptop.

## Riwayat

- **16 November 2026:** diterima. Pilot simulasi di laptop: 100 permintaan tersebar dalam minimal 14 hari kalender sesi uji, satu uji gangguan per minggu, laporan mingguan.
- **18 November 2026 (malam), khusus S1:** pemilik memutuskan menutup fase laptop S1 malam itu (paling lambat 21:30; ditutup 20:41). Run kontinu S1 di laptop totalnya sekitar 5 jam (09:55–14:26 dan 20:15–20:41), bukan 24–72 jam, karena laptop dipakai berpindah tempat dan tidur. Bukti uptime 24 jam ke atas, kedaluwarsa antrean 24 jam secara langsung, dan alert malam hari untuk S1 dipindah ke fase VPS. Kedaluwarsa antrean tetap dibuktikan oleh tes otomatis. Sistem berikutnya tetap menjalani run kontinu sesuai butir 1, kecuali pemilik memutuskan lain secara tertulis.
- **19 November 2026, khusus S2:** pemilik memutuskan secara tertulis (di sesi S2) bahwa run kontinu S2 di laptop dipersingkat seperti S1, beberapa jam saja. Uptime 24 jam ke atas, kedaluwarsa antrean S2 (7 hari) secara langsung, dan alert malam hari untuk S2 pindah ke fase VPS. Syarat lain butir 1 (100 invoice, katalog chaos S2, gladi VPS, laporan) tetap berlaku.
- **13 Desember 2026, khusus S3:** pemilik memutuskan secara tertulis (di sesi S3, jawaban "Persingkat") bahwa run kontinu S3 di laptop dipersingkat seperti S1 dan S2. Dua percobaan run berhenti karena laptop dimatikan: 1 jam 20 menit dan 35 menit. Uptime 24 jam ke atas, kedaluwarsa antrean S3 (24 jam) secara langsung, dan alert malam hari untuk S3 pindah ke fase VPS. Syarat lain butir 1 (100 email termasuk email tulisan tangan, katalog chaos S3, gladi VPS, laporan) tetap berlaku. Dengan ini belum ada satu sistem pun yang menjalani run 24 jam: fase VPS harus membuktikannya untuk S1, S2, dan S3 sekaligus.
- **14 Desember 2026, khusus S4:** pemilik memutuskan secara tertulis (di sesi S4 Task 11, jawaban "Ya, padatkan hari ini") bahwa fase laptop S4 dipadatkan menjadi satu sesi pada 14 Desember, dan **run kontinu S4 dipersingkat** seperti S1–S3: sesi itu sendiri, beberapa jam dengan keempat sistem menyala. Uptime 24 jam ke atas dan alert malam hari untuk S4 pindah ke fase VPS. Volume email hari itu (sekitar 300–400 dari kedua akun) melebihi pedoman butir 4 atas keputusan yang sama; pengamannya gelombang paling banyak 30 email berjarak ≥ 10 detik dan berhenti bila Gmail menolak. Satu permintaan harga 72 jam sungguhan (S4 AC-6) tetap dijalankan dan selesai 17 Desember. Syarat lain butir 1 (100 balasan vendor termasuk email tulisan tangan, katalog chaos S4, gladi VPS, laporan) tetap berlaku. Dengan ini belum ada satu sistem pun yang menjalani run 24 jam: fase VPS harus membuktikannya untuk S1–S4 sekaligus.
- **15 Desember 2026, S1–S4:** pemilik memutuskan di chat ("aku ingin semua pengujian di jalankan di laptop, kamis malam sudah selesai") bahwa run 24 jam, kedaluwarsa antrean langsung (S1, S3, S4), dan alert malam hari **kembali dijalankan di laptop**, untuk keempat sistem sekaligus, 15–18 Desember. Yang pindah ke fase VPS hanya kedaluwarsa S2 (7 hari) dan hal yang memang butuh server. Jadwal dan hasil: `docs/plans/laptop-tests-before-vps.md`. Pilot simulasi 14 hari di VPS tetap berlaku.
- **16 Desember 2026, S1–S4:** pemilik mempersingkat lagi di chat ("untuk uji hari ini atur sampai jam 2 siang saja"). Run 24 jam, alert setelah pukul 22.00, dan kedaluwarsa tugas S4 (72 jam) **kembali ke fase VPS**. Yang tetap di laptop pada Kamis 17 Desember: pengingat terlambat dan batas RFQ 72 jam, serta kedaluwarsa langsung S1 dan S3. Belum ada satu sistem pun yang menjalani run 24 jam.
- **18 November 2026:** direvisi atas usul pemilik. Fase laptop menjadi uji ketahanan yang dipadatkan (beban + seluruh katalog chaos, tanpa syarat jumlah hari). Ritme harian 14 hari pindah ke fase VPS, saat sistem benar-benar menyala 24 jam. Belum ada sesi uji yang berjalan dengan aturan lama selain simulasi pertama (4 email, 17 November).
