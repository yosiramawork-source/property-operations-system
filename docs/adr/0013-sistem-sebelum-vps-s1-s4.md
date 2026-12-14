# ADR-0013 — Sistem yang direncanakan sebelum VPS: S1 sampai S4

- **Status:** Diterima (11 Desember 2026). Keputusan pemilik di sesi Discovery S3. Butir 3 diubah oleh ADR-0015 (13 Desember 2026): dokumen S4 boleh ditulis sebelum milestone S3, kode S4 tetap menunggu.
- **Tanggal:** 11 Desember 2026
- **Mengubah:** memperjelas ADR-0009 butir 3 ("semua sistem yang direncanakan"); `context/prd.md` §7 (status S4)
- **Terkait:** ADR-0006 (VPS dipakai bersama semua sistem), ADR-0009 (fase laptop lalu fase VPS), ADR-0012 (S3)

## Konteks

ADR-0009 butir 3 menetapkan bahwa VPS disewa saat (a) semua sistem yang direncanakan selesai fase laptop, **atau** (b) ada pengguna nyata, mana yang lebih dulu. Daftar "sistem yang direncanakan" belum pernah ditulis.

Keadaan pada 11 Desember 2026:

- S1 dan S2 sudah lulus fase laptop dengan catatan. Catatan yang tersisa hanya bisa dibuktikan di server: run 24 jam ke atas, kedaluwarsa antrean secara langsung, alert malam hari, jalur LLM di dalam container, dan filter Spam untuk klien nyata (`docs/reports/s1-laptop-resilience.md` §7, `docs/reports/s2-laptop-resilience.md` §10).
- S3 baru disepakati (ADR-0012). S4 (Vendor & Procurement, RFQ/PO) masih "kandidat jangka panjang".
- Belum ada pengguna nyata, jadi pemicu (b) belum terjadi.

Tanpa daftar tertulis, pemicu VPS bisa bergeser setiap kali ada kandidat sistem baru.

## Keputusan

1. **Daftar sistem yang direncanakan sebelum VPS: S1, S2, S3, S4.**
   - S1 `s1-maintenance`: lulus fase laptop dengan catatan.
   - S2 `s2-invoices`: lulus fase laptop dengan catatan.
   - S3 `s3-leasing` (ADR-0012): ruang lingkup disetujui, belum dibangun.
   - S4 Vendor & Procurement (RFQ/PO): belum dispesifikasi.
2. **VPS disewa setelah S3 dan S4 lulus fase laptop**, atau lebih awal bila ada pengguna nyata (ADR-0009 butir 3b tetap berlaku).
3. **Satu sistem pada satu waktu tetap berlaku.** Discovery S4 dimulai setelah milestone fase laptop S3 disetujui pemilik.
4. **Menambah sistem lain ke daftar ini butuh ADR baru.** Termasuk S1b (WhatsApp), yang tetap ditunda oleh ADR-0003 dan tidak masuk daftar.
5. **Catatan fase VPS milik S1 dan S2 dibawa sampai VPS.** Tidak ada yang dikerjakan di server sebelum itu.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| S3 sebagai sistem terakhir sebelum VPS (usulan agent saat Discovery, karena setiap sistem tambahan menunda bukti di server) | Tidak dipilih pemilik. Alasan ADR-0009 untuk tidak menyewa VPS tanpa pengguna (biaya bulanan tanpa beban nyata) tetap berlaku sampai semua sistem yang ingin dibangun pemilik selesai di laptop |
| Memutuskan daftar nanti | Pemicu VPS bisa bergeser tanpa batas |
| Memasukkan S1b (WhatsApp) ke daftar | Butuh nomor bisnis WhatsApp dan klien (ADR-0003) |

## Konsekuensi

- **VPS dan semua bukti yang hanya bisa didapat di server mundur** sampai dua fase laptop lagi selesai (S3 dan S4). Tidak ada perkiraan tanggal. S2 butuh tiga hari dari spesifikasi sampai lulus fase laptop, sedangkan S4 diperkirakan jauh lebih besar.
- **Catatan S1 dan S2 menua.** Filter Spam, run 24 jam, LLM di container, `date_order`, batas laju provider LLM, dan kerentanan `nodemailer` yang dilaporkan `npm audit` menunggu lebih lama. Kode platform juga berubah dua kali lagi (ADR-0014, dan kemungkinan S4) sebelum diuji di server.
- **Gladi VPS tetap dijalankan di laptop untuk setiap sistem** (ADR-0009 butir 1). Gladi terakhir sebelum VPS mencakup keempat sistem sekaligus.
- **Pemicu peninjauan:** ada pengguna nyata; spesifikasi S4 menunjukkan fase 1 yang tidak bisa diselesaikan dan dijelaskan satu orang dalam waktu wajar; atau pemilik ingin bukti server lebih cepat. Mengeluarkan S4 dari daftar juga butuh ADR baru.
