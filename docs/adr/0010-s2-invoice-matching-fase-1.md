# ADR-0010 — S2 = Invoice Capture & Work-Order Matching, dengan ruang lingkup fase 1

- **Status:** Diterima (18 November 2026). Pemilik memilih D1–D4, lalu menyetujui ruang lingkup dan kriteria penerimaan secara keseluruhan.
- **Tanggal:** 18 November 2026
- **Mengubah:** `context/prd.md` §7 (status S2)
- **Terkait:** ADR-0001 (urutan S1 lalu S2), ADR-0009 butir 6 (memilih sistem berikutnya tanpa data pengguna), ADR-0011 (perubahan platform)

## Konteks

S1 sedang menutup fase laptopnya (`docs/reports/s1-laptop-resilience.md`): 102 permintaan simulasi, 11 dari 13 percobaan chaos, run kontinu 24 jam berjalan sampai 19 November. ADR-0006 mengizinkan sistem berikutnya **dibangun** selama sistem sebelumnya diuji, selama tidak dipilot atau di-deploy lebih dulu.

ADR-0009 butir 6 mewajibkan: tanpa data pengguna, sistem berikutnya dipilih berdasarkan nilai belajar, dan alasannya ditulis. Kandidat di `context/prd.md` §7:

- **S2 Invoice / AP Capture & Reconciliation.** ADR-0001 sengaja menaruhnya setelah S1, karena S1 menghasilkan work order sebagai pembanding. Penolakan ADR-0001 terhadap S2 sebagai sistem pertama berpusat pada akses tulis ke akuntansi klien.
- **S3 Inbound Lead / Work-Order Intake.** PRD sendiri menyatakan "jangan dibangun sebelum batasnya jelas", karena tumpang tindih dengan S1.
- **S4 Vendor & Procurement.** Kandidat jangka panjang, kompleksitas dokumen dan negosiasi tinggi.

Fakta dari kode S1 yang membentuk ruang lingkup:

1. `s1_work_orders` tidak menyimpan harga, estimasi, atau nominal yang disetujui. Yang ada hanya status, `assignee_type`, `assignee_ref` (teks bebas yang diketik coordinator), dan `completed_at`.
2. Nomor referensi S1 berbentuk `MR-YYYY-NNNN` dan dikirim ke pelapor, sehingga bisa diteruskan ke vendor.
3. Model LLM yang dipakai (ADR-0007) hanya membaca teks, dan repo belum punya pustaka PDF.
4. Poller, worker, dan konfigurasi platform saat ini hanya mengenal S1 (rinciannya di ADR-0011).

## Keputusan

1. **S2 adalah Invoice Capture & Work-Order Matching** (`s2-invoices`). Dipilih karena nilai belajarnya:
   - **Uang yang benar:** bilangan bulat satuan terkecil, hitungan deterministik, pencegahan bayar ganda. Ini kompetensi baru yang tidak dilatih S1, dan menjawab KPI platform "0 pembayaran ganda" (`context/prd.md` §8).
   - **Dokumen, bukan teks bebas:** PDF dan tabel angka sebagai input.
   - **Kontrak data pertama antar sistem:** S2 membaca S1.
   - **Platform dipakai ulang sungguhan:** dua sistem memaksa poller, worker, dan penyimpanan lampiran menjadi umum, yang menguji tujuan platform nomor 5 (`context/prd.md` §4).
   - Fase 1 **tidak** membutuhkan akses tulis ke akuntansi, sehingga alasan penolakan di ADR-0001 tidak berlaku.
2. **Empat keputusan ruang lingkup** (dipilih pemilik, 18 November 2026):
   - **D1 Kanal masuk:** alamat plus `<mailbox>+invoices@…` di mailbox Gmail uji yang sama dengan S1. Satu koneksi IMAP; poller memilah dari alamat tujuan.
   - **D2 Format:** PDF berteks, atau invoice di badan email bila tidak ada PDF. Scan, foto, PDF terkunci, dan PDF rusak masuk antrean manusia sebagai "tidak terbaca", tidak dibuang.
   - **D3 Aturan cocok:** otomatis hanya bila invoice menyebut tepat satu nomor MR yang ditemukan kode di dokumen, work order-nya `completed`, dan vendornya sama. Tanpa nomor MR: antrean manusia dengan daftar kandidat; sistem tidak menebak. Nominal hanya dicek hitungannya dan ambang nilainya, karena S1 tidak menyimpan nominal yang disetujui.
   - **D4 Ujung fase 1:** berhenti di `matched` ("siap dibayar") dan ekspor CSV. Tidak ada email ke vendor, tidak ada persetujuan bayar di S2, tidak ada penulisan ke software akuntansi.
3. **Aturan pendukung** (rinciannya di `systems/s2-invoices/context/design.md`):
   - Satu PDF = satu invoice = satu run.
   - Model menyalin angka dan tanggal seperti tertulis; kode yang mengurai, menghitung, dan memastikan angka itu benar-benar tertulis di dokumen.
   - Duplikat persis (PDF sama, atau vendor + nomor + total + mata uang sama) ditandai otomatis; kemiripan diputuskan manusia.
   - Satu work order paling banyak satu invoice aktif, dan satu vendor + nomor invoice paling banyak satu invoice siap bayar. Keduanya dijaga indeks unik.
   - Invoice di atas ambang (awal `USD 1.000,00`) selalu lewat manusia.
4. **Kriteria penerimaan** adalah AC-1 sampai AC-12 di `systems/s2-invoices/context/prd.md` §6. Fase laptop S2 mengikuti ADR-0009: minimal 100 invoice, katalog chaos S2, run kontinu 24–72 jam, gladi VPS, laporan.
5. **Waktu mulai implementasi:** setelah ruang lingkup ini disetujui **dan** run kontinu S1 selesai (dijadwalkan sampai 19 November 2026 09:55 WIB; ditutup lebih awal pada 18 November 20:41 bersama fase laptop S1), karena langkah pertama mengubah poller dan worker yang sedang dipakai run itu. Pekerjaan S1 yang tersisa (C5, versi asli C12, gladi VPS, keputusan milestone) tetap didahulukan bila bersinggungan (ADR-0006 butir 5).

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| S3 sebagai sistem kedua | Tumpang tindih dengan S1; PRD melarang membangunnya sebelum batasnya jelas |
| S4 sebagai sistem kedua | Kompleksitas dokumen dan negosiasi terlalu tinggi untuk sistem kedua |
| Menunda S2 sampai S1 selesai fase laptop sepenuhnya | Sisa S1 sebagian besar menunggu pemilik (C5, C12) atau berjalan sendiri (run 24 jam); dokumen S2 tidak mengganggu S1 |
| Mailbox Gmail terpisah (D1) | Akun baru, sandi aplikasi, dan poller kedua untuk manfaat yang bisa dicapai dengan alamat plus; router alamat tetap mendukung mailbox terpisah untuk klien nyata |
| Upload manual di `/ui` (D1) | Tidak meniru cara vendor mengirim invoice |
| OCR atau model gambar (D2) | Dependensi dan biaya baru, lebih sulit diuji; scan tetap aman karena masuk antrean manusia |
| Menebak kandidat tunggal tanpa nomor MR (D3) | Salah cocok bisa membuat invoice yang salah terlihat "siap dibayar" |
| Menambah nominal disetujui ke S1 dulu (D3) | Mengubah S1 yang sedang menutup fase laptopnya; ditunda dengan pemicu tertulis (PRD Q4) |
| Tombol setujui bayar di S2 (D4) | Persetujuan bayar terjadi di software akuntansi; mencatatnya dua kali menambah status tanpa menambah keamanan di fase simulasi |
| Tanda terima email ke vendor (D4) | Komitmen ke pihak ketiga dan kiriman Gmail tambahan, tanpa kebutuhan di fase 1 |
| Tulis ke QuickBooks/Xero sandbox | Akses tulis akuntansi adalah alasan ADR-0001 menunda S2; tidak perlu untuk membuktikan pencocokan |

## Konsekuensi

- **S2 tidak bisa menangkap tagihan kelebihan harga.** Invoice dengan nominal wajar secara hitungan tetapi lebih mahal dari kesepakatan tetap `matched` bila di bawah ambang. Ini harus disebut terang di setiap klaim. Pemicu peninjauan: PRD Q4.
- **Kualitas pencocokan bergantung pada kebiasaan di S1:** coordinator harus menutup work order dan mengetik nama vendor yang ada di master vendor. Rasio `vendor_mismatch` dan `work_not_completed` di uji ketahanan akan menunjukkan seberapa besar masalah ini.
- **Penipuan ganti rekening tidak tertangkap.** Fase 1 tidak membaca detail rekening sama sekali.
- **Simulasi butuh work order yang sudah ditutup.** 102 permintaan uji S1 semuanya masih terbuka; simulator vendor harus menugaskan dan menutup work order lewat API S1 (sebagai coordinator uji) sebelum mengirim invoice.
- **Batas Gmail dipakai bersama.** S1 dan S2 berbagi sekitar 30 email per gelombang dan sekitar 100 per hari (ADR-0009 butir 4).
- **Dua sistem bergerak bersamaan.** Risiko ADR-0006 berlaku: pekerjaan S1 yang tersisa bisa tertunda. Mitigasinya keputusan 5 dan aturan "S1 didahulukan" di `systems/s2-invoices/context/rules.md` §6.
- **Pemicu peninjauan:** ada pengguna nyata (terutama bila mereka butuh cek nominal atau akses akuntansi); rasio cocok otomatis di uji ketahanan sangat rendah karena vendor tidak menulis nomor MR; atau kebutuhan scan/foto ternyata dominan.
