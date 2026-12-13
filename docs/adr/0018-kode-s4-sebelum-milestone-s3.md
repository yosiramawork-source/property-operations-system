# ADR-0018 — Kode S4 dimulai sebelum milestone S3, dan hasil tinjauan email S4 terhadap S3

- **Status:** Diterima (13 Desember 2026). Butir 1–3 adalah keputusan pemilik di chat. Butir 4 (hasil tinjauan email) diusulkan agent dan disetujui pemilik bersama rencana implementasi S4 pada hari yang sama ("Setuju, mulai").
- **Tanggal:** 13 Desember 2026
- **Mengubah:** ADR-0015 butir 2 (kode S4 menunggu milestone S3) dan ADR-0016 butir 6 (waktu mulai implementasi). ADR-0015 butir 3, 4, dan 5 tetap berlaku.
- **Memperluas:** ADR-0017 (satu perubahan platform tambahan: alamat `From` per email, butir 4)
- **Terkait:** ADR-0009 (fase laptop), ADR-0013 (S1–S4 sebelum VPS), ADR-0014 (email keluar dan Reply-To)

## Konteks

ADR-0015 mengizinkan dokumen S4 ditulis selama fase laptop S3, tetapi menahan kode S4 sampai milestone S3 disetujui. Pada 13 Desember 2026 pemilik meminta di chat: "sekarang buat implementasi end to end nya s4, buat sesi baru".

Keadaan S3 saat itu (`docs/reports/s3-laptop-resilience.md` di branch `claude/gifted-pike-86b060`, status sementara):

- Beban, seluruh katalog chaos S3, gelombang campuran S1–S3, dan gladi VPS selesai.
- Run kontinu dipersingkat atas keputusan pemilik (ADR-0009 riwayat 13 Desember 2026), karena dua percobaan 24 jam berhenti saat laptop dimatikan.
- **Milestone belum diputuskan.** Masih kurang 4 email sampai 100 (minimal satu ditulis pemilik), tinjauan lima pasangan perlakuan setara, dan pemilik menjelaskan 20 kasus. Ketiganya butuh Docker, gateway LLM, mailbox, dan perhatian pemilik.
- Kode fase laptop S3 (`4e519a9`, `e931d80`) belum ada di `main`.

ADR-0015 butir 4 mensyaratkan bagian email S4 ditinjau ulang terhadap hasil S3 sebelum rencana implementasi disetujui. Hasil yang relevan:

| Percobaan S3 | Hasil | Arti untuk S4 |
|---|---|---|
| C2: worker dimatikan setelah baris balasan dipesan | Terkirim sekali dari baris yang sama. **Temuan 2:** worker yang mati tepat setelah baris `sent` meninggalkan pembukuan lead tidak lengkap selamanya | Langkah kirim S4 harus melengkapi efek domain (undangan atau PO `sent`, timeline) juga saat baris notifikasi ditemukan sudah `sent` |
| C3: SMTP mati, login ditolak, penerima ditolak, alamat tidak ada | Lolos, kecuali dua temuan: `undeliverable` tidak tercatat di linimasa (diperbaiki), dan pantulan dari Gmail tidak dikaitkan dengan kiriman (belum diubah, berlaku juga untuk S1) | `undeliverable` wajib tercatat di timeline S4. Vendor dengan alamat salah ketik terlihat "terkirim, belum menjawab"; pengingat, batas waktu, dan alert PO 24 jam yang memunculkannya |
| C8: balasan otomatis | Dilewati filter L1 (`auto_submitted`) | Balasan "sedang cuti" vendor tidak menjadi pesan S4, dan vendor itu tetap dikirimi pengingat. Itu benar |
| C12: calon penyewa membalas ke alamat dasar | Menjadi permintaan S1, dan S1 **bertanya balik** kepada calon penyewa | Penawaran vendor yang tiba di alamat dasar akan menjadi permintaan perbaikan, bisa dinilai mendesak, dan S1 membalas vendor. S4 melihat vendor itu sebagai belum menjawab |
| Task 0 S3 | Gmail mengganti `From` alamat plus menjadi akun biasa, **kecuali** alamat itu didaftarkan sebagai alias "Send mail as" (`28ac6f2`) | Email S4 bisa dikirim **dari** alamat `+procurement` bila alamat itu didaftarkan sebagai alias di mailbox operator. Vendor simulasi butuh 3–4 alias di akun simulator |

Saran laporan S3 untuk klien nyata: alamat terpisah per sistem, bukan alamat plus.

## Keputusan

1. **Implementasi S4 dimulai sekarang, sebelum milestone S3.** Keputusan pemilik, 13 Desember 2026. Rencananya `docs/plans/s4-procurement-fase-1.md` dan baru dikerjakan setelah pemilik menyetujuinya di chat.
2. **S3 tetap didahulukan** (ADR-0015 butir 3 berlaku). Bila sisa fase laptop S3 membutuhkan pemilik, mesin, atau mailbox, pekerjaan S4 menunggu.
3. **Aturan keamanan run.** Sampai sesi S3 atau pemilik menyatakan pekerjaan S3 yang memakai mesin sudah selesai:
   - sesi S4 tidak menyalakan, menghentikan, atau memulai ulang Docker, PostgreSQL, poller, worker, atau `npm run session`;
   - tidak menjalankan migrasi, tes yang membutuhkan PostgreSQL, `npm test` lengkap, atau eval dengan LLM, dan tidak mengirim email;
   - typecheck dan tes unit tanpa database boleh;
   - setiap laporan S4 menyebut pemeriksaan mana yang belum dijalankan karena aturan ini.

   Setelah itu, database dan mailbox dicek lagi sebelum dipakai. Urutan push: **S3 masuk `main` lebih dulu**, lalu branch S4 di-rebase di atasnya. Dengan begitu kode yang diuji S3 adalah kode yang dikirim, dan pemeriksaan restore S3 (`e931d80`) ikut mencakup tabel `s4_*`.
4. **Hasil tinjauan email S4 terhadap S3** (ADR-0015 butir 4):
   - **Email S4 dikirim dari alamat `+procurement`**, bukan hanya memakai Reply-To ke sana. Ini menjawab S4-D1 dan design D7 dengan "ya", karena pemicunya (S3-C12) sudah terjadi. Vendor yang menekan "Reply" dengan program apa pun akan membalas ke alamat S4.
     - Perubahan platform: `OutboundMail.from` opsional. Tanpa nilai itu, pengirim tetap `SMTP_FROM`, jadi S1–S3 tidak berubah.
     - Konfigurasi S4: `from_address`, harus salah satu `inbound_addresses`. Kosong berarti hanya Reply-To.
     - Syarat: pemilik mendaftarkan `+procurement` sebagai alias "Send mail as" di mailbox operator, dan satu probe membuktikan `From` yang diterima vendor utuh. Bila tidak utuh, `from_address` dikosongkan dan risiko C12 dicatat di laporan fase laptop.
     - Reply-To dan alamat di isi email tetap ada.
   - **Efek domain kiriman dilengkapi saat run dilanjutkan** (S3 temuan 2): bila baris notifikasi sudah `sent`, langkah kirim tidak mengirim lagi, tetapi tetap menandai undangan atau PO `sent` dan menulis timeline, sekali saja.
   - **`undeliverable` tercatat di timeline S4** dan tampil di halaman RFQ dan PO (S3 temuan 1).
   - **Pantulan tertunda tetap batas yang diketahui** (S3 temuan 3). S4 tidak mengaitkan pantulan dengan kiriman. Pengamannya pengingat, `s4_rfq_past_deadline`, dan `s4_po_unanswered`.
   - **Alamat terpisah per sistem** menjadi syarat sebelum klien nyata, bukan pekerjaan fase 1.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Menunggu milestone S3 (ADR-0015 apa adanya) | Tidak dipilih pemilik |
| Memulai tanpa ADR | `docs/working-agreements.md` §3 melarang mengubah keputusan secara diam-diam |
| Membebaskan sesi S4 memakai Docker dan mailbox sejak awal | Sisa email S3 dan eval memakai mesin, mailbox, dan kuota Gmail yang sama. Restart atau email S4 di tengahnya membuat bukti S3 tidak bisa dipercaya |
| Tetap hanya Reply-To (rancangan awal D7) | S3-C12 menunjukkan balasan ke alamat dasar benar-benar menjadi permintaan S1 yang dibalas otomatis. Untuk vendor akibatnya lebih buruk: penawaran hilang dan bisa dinilai sebagai kerusakan mendesak |
| Router mengalihkan balasan ke sistem pemilik thread, walaupun dikirim ke alamat S1 | Mengubah perilaku S1 yang sudah lulus fase laptop. Dengan `From` alias, tombol "Reply" sudah menuju S4. Pemicu peninjauan: chaos 12 S4 tetap menemukan balasan ke alamat dasar |
| Mengaitkan pantulan dengan kiriman di fase 1 S4 | Pekerjaan platform yang juga mengubah S1 dan S3. Diusulkan laporan S3 sebelum pengguna nyata |

## Konsekuensi

- **Dua fase laptop berjalan di mesin yang sama.** Uji S4 yang butuh database atau mailbox menunggu sinyal dari S3. Perkiraan jadwal S4 ikut mundur bila S3 tertunda.
- **Perhatian pemilik terbagi.** Mitigasinya butir 2. Pekerjaan pemilik untuk S4 (alias Gmail, token, email manual) dijadwalkan setelah sisa pekerjaan S3.
- **Kode platform berubah lagi saat S3 belum masuk `main`.** Perubahan ADR-0017 (alert, pembaca dokumen, pencarian Message-ID, alamat sendiri) dan butir 4 menyentuh jalur yang baru diuji S3. Tes S1–S3 dan gelombang pendek di mailbox sungguhan menjaganya (AC-12 S4). Rebase setelah S3 masuk bisa menimbulkan konflik kecil di `src/systems/s3-leasing/`.
- **Pemilik menambah satu alias di mailbox operator** (`+procurement`) dan 3–4 alias di akun simulator. Email verifikasi alias operator bisa ditandai sudah dibaca oleh poller, tetapi tetap bisa dibuka di Gmail.
- **Batas Gmail dibagi empat sistem.** Sesi uji S4 dan sisa S3 tidak berjalan bersamaan.
- **Pemicu peninjauan:** sisa fase laptop S3 menemukan masalah di jalur email keluar atau pencocokan balasan; S3 tertunda karena pekerjaan S4; probe alias gagal; atau chaos 12 S4 tetap menemukan balasan vendor di alamat dasar.
