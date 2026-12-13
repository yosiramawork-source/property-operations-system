# ADR-0015 — Dokumen S4 boleh ditulis selama fase laptop S3 berjalan

- **Status:** Diterima (13 Desember 2026). Keputusan pemilik di sesi Discovery S4. Butir 2 diubah oleh ADR-0018 (13 Desember 2026): kode S4 dimulai sebelum milestone S3; butir 3–5 tetap berlaku.
- **Tanggal:** 13 Desember 2026
- **Mengubah:** ADR-0013 butir 3 (Discovery S4 menunggu milestone fase laptop S3), hanya untuk pekerjaan dokumen. Butir lain ADR-0013 tetap berlaku.
- **Terkait:** ADR-0006 (membangun sistem berikutnya selama sistem sebelumnya diuji), ADR-0009 (fase laptop), ADR-0012 dan ADR-0014 (S3)

## Konteks

ADR-0013 butir 3 menetapkan bahwa Discovery S4 dimulai setelah milestone fase laptop S3 disetujui pemilik. Keadaan S3 pada 13 Desember 2026 pukul 04.00 WIB:

- Task 0–10 selesai dan ada di `main`. Task 11 (fase laptop) sedang berjalan di branch `claude/gifted-pike-86b060`. Laporan `docs/reports/s3-laptop-resilience.md` belum ada dan milestone belum disetujui.
- Email uji S3: 48 dari target 100 menurut catatan Task 11. Percobaan chaos C1, C2, C3, C4, C8, C12, dan C15 belum dijalankan. Gelombang campuran tiga sistem dan gladi VPS juga belum.
- Run kontinu 24 jam dimulai 12 Desember 2026 pukul 20.10 WIB dan **terhenti** saat laptop dimatikan pukul 21.31 WIB. Run itu harus diulang.

Sisa fase laptop S3 sebagian besar adalah menunggu: run kontinu berjalan sendiri selama laptop menyala. Menulis dokumen S4 tidak menyentuh kode, database, Docker, mailbox, atau proses yang dipakai run itu. Preseden: dokumen S2 ditulis selama run kontinu S1 berjalan (ADR-0010 butir 5).

## Keputusan

1. **Discovery, spesifikasi, dan dokumen S4 boleh dikerjakan sebelum milestone S3 disetujui.** Termasuk ADR S4 dan, bila pemilik memintanya, rencana implementasi.
2. **Kode S4 tetap menunggu milestone S3.** Tidak ada kode, migrasi, dependensi, atau perubahan konfigurasi untuk S4 sebelum itu.
3. **S3 didahulukan.** Bila fase laptop S3 membutuhkan pemilik (percobaan chaos, email manual, tinjauan, keputusan), pekerjaan S4 berhenti dulu.
4. **Bagian email S4 ditinjau ulang setelah hasil S3 ada.** S4 mengirim email ke vendor dan menunggu balasannya, jadi ia bergantung pada jalur yang belum diuji di S3: worker mati di antara memesan baris dan mengirim (C2), SMTP mati atau menolak (C3), balasan otomatis (C8), dan balasan yang mengabaikan Reply-To (C12). Persetujuan rencana implementasi S4 menunggu tinjauan ini.
5. **Pekerjaan S4 tidak boleh mengganggu run S3:** tidak menyalakan, menghentikan, atau memulai ulang Docker, database, poller, atau worker, dan tidak menjalankan tes atau migrasi.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Menunggu milestone S3 (ADR-0013 apa adanya) | Tidak dipilih pemilik. Run 24 jam harus diulang, jadi penundaannya lebih dari satu hari, sedangkan pekerjaan dokumen tidak berisiko bagi run itu |
| Mengizinkan dokumen dan kode S4 sekaligus | Kode S4 mengubah platform (email keluar) yang sedang diuji S3. Hasil uji S3 jadi tidak bisa dipercaya |
| Memulai tanpa mencatatnya | `docs/working-agreements.md` §3 melarang mengubah keputusan yang sudah disepakati secara diam-diam |

## Konsekuensi

- **Perhatian pemilik terbagi.** Risikonya fase laptop S3 tertunda. Mitigasinya butir 3.
- **Temuan S3 bisa mengubah dokumen S4** yang sudah ditulis. Biayanya merevisi dokumen, bukan membongkar kode.
- **Laptop harus tetap menyala dan tidak tidur** selama run kontinu S3 diulang. Pekerjaan dokumen S4 bisa berjalan bersamaan.
- **Pemicu peninjauan:** fase laptop S3 menemukan masalah di jalur email keluar atau pencocokan balasan; atau fase laptop S3 tidak bergerak karena pekerjaan S4.
