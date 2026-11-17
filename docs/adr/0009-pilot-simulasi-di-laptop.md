# ADR-0009 — Pilot simulasi di laptop; VPS setelah semua sistem disimulasikan

- **Status:** Diterima
- **Tanggal:** 16 November 2026
- **Mengubah:** ADR-0006 butir 2 (pilot berbasis volume **nyata**) dan butir 3 (kapan VPS disewa). Butir lain ADR-0006 tetap berlaku.

## Konteks

ADR-0006 menetapkan bahwa sebuah sistem selesai setelah pilot dengan minimal 100 permintaan **nyata** dalam minimal 14 hari, dan bahwa VPS disewa saat sistem siap dipilot. Kedua hal itu mengandaikan ada klien.

Pemilik memutuskan **tidak mencari klien untuk saat ini**, dengan alasan belum ada calon yang akan percaya pada sistem tanpa rekam jejak. Pemilik menguji 1–2 jam per hari di laptop.

Uji mailbox sungguhan pada 15 November (`docs/reports/s1-real-mailbox-test.md`) menunjukkan bahwa uji di laptop dengan email asli tetap menemukan bug yang tidak tertangkap 194 tes. Laptop juga sudah bisa menjalankan stack produksi lengkap (`docker-compose.prod.yml` + `docker-compose.local.yml`).

## Keputusan

1. **Pilot simulasi menggantikan pilot nyata** selama belum ada pengguna nyata. Sebuah sistem dianggap selesai setelah:
   - minimal **100 permintaan** diproses: dari generator penyewa simulasi (`npm run simulate`) ditambah email yang ditulis manual;
   - tersebar dalam minimal **14 hari kalender** dengan sesi uji (tidak harus menyala terus);
   - **satu uji gangguan per minggu** (gateway, worker, atau database dimatikan di tengah jalan; tidak ada email yang hilang);
   - **laporan mingguan** (`weekly-report.ts`) dan keputusan milestone tertulis di akhir.
2. **Pilot nyata ditunda, bukan dihapus.** Begitu ada satu pengguna nyata, ADR-0006 berlaku lagi untuk sistem itu.
3. **Semua sistem dijalankan di laptop dulu.** VPS disewa saat (a) semua sistem yang direncanakan selesai pilot simulasi, **atau** (b) ada pengguna nyata, mana yang lebih dulu.
4. **Tiga syarat supaya deployment di akhir tidak menjadi "big bang":**
   - setiap sistem yang selesai menjalani **gladi VPS** di laptop (`docker-compose.prod.yml`); ini bagian dari definisi selesai;
   - setiap sistem menjalani minimal **satu run kontinu 24–72 jam** di laptop (sleep dimatikan), supaya kedaluwarsa HITL 24 jam, backup dan retensi terjadwal, serta alert malam ikut teruji;
   - mailbox, penyewa simulasi, dan data properti memakai **akun dan data uji**, tidak pernah data klien.
5. **Satu sistem pada satu waktu tetap berlaku.** Tanpa data pengguna, sistem berikutnya dipilih berdasarkan nilai belajar (`docs/working-agreements.md` §1), dan alasannya ditulis.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Mencari klien sekarang (ADR-0006 apa adanya) | Pemilik menilai belum ada calon yang akan percaya tanpa rekam jejak |
| Menyewa VPS sekarang untuk uji 24 jam | Biaya bulanan tanpa pengguna; uji kontinu 24–72 jam di laptop mencakup sebagian besar manfaatnya |
| Uji sesekali tanpa ukuran | Tidak menghasilkan bukti; tidak bisa dibandingkan dengan target ADR-0006 |
| Gladi deployment hanya sekali di akhir semua sistem | Semua masalah server muncul bersamaan dan sulit dilacak |

## Konsekuensi

- **Bukti yang dihasilkan adalah bukti simulasi.** Setiap klaim (portofolio, proposal, README) harus menyebutnya sebagai pilot simulasi dengan penyewa buatan, bukan pemakaian klien (`context/rules.md` §1.7).
- **Generator adalah tebakan perilaku penyewa.** Hasil yang terlalu bagus bisa berarti generatornya terlalu rapi. Karena itu email manual tetap wajib, dan variasi generator ditambah setiap kali ada temuan.
- **Ketergantungan pada gateway LLM di laptop tetap ada** sampai deployment (ADR-0007). Jalur API provider langsung diuji saat gladi VPS terakhir.
- **Perilaku yang hanya muncul di server** (sertifikat publik, reputasi IP pengirim, uptime berminggu-minggu) baru teruji setelah VPS.
- **Pemicu peninjauan:** ada pengguna nyata; generator berhenti menemukan masalah baru dua minggu berturut-turut; atau semua sistem yang direncanakan selesai pilot simulasi.
