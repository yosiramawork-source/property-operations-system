# PRD Platform — Operator Platform

> **Status:** Draf v0.1 — arah dan ruang lingkup. Bukan spesifikasi sistem.
> **Tanggal:** 28 Oktober 2026
> **Dokumen saudara:** `architecture.md` (struktur teknis), `design.md` (pola), `rules.md` (aturan), `schema.md` (data).

---

## 1. Ringkasan

Operator Platform adalah fondasi teknis untuk mengoperasikan sistem AI di dalam perusahaan yang pekerjaannya berbasis transaksi: setiap event harus menghasilkan catatan yang benar, sekali, dan bisa diaudit.

Rencana awal: satu klien pertama dari segmen **operator manajemen properti multi-lokasi**, dengan satu sistem pertama yang menangani satu alur bisnis secara utuh. Perluasan ke sistem dan klien berikutnya hanya dilakukan setelah sistem pertama terbukti stabil dalam operasi nyata.

## 2. Masalah yang Diselesaikan

Urutan keparahan menurut bukti yang dikumpulkan dari dokumen riset yang dilampirkan (Oktober 2026):

1. **Data terpecah antar aplikasi.** Permintaan pemeliharaan, penugasan vendor, invoice, dan pencatatan akuntansi tersebar di email, WhatsApp, spreadsheet, software properti (AppFolio/Buildium/Yardi), dan software akuntansi (QuickBooks/Xero). Perpindahan data dilakukan manual.
2. **Kegagalan diam-diam.** Pekerjaan hilang dari pelacakan, tiket masuk dua kali, invoice tercatat ganda, vendor ditagih dua kali. Kerugiannya tidak terlihat sampai tutup buku.
3. **Waktu respons lambat.** Permintaan penyewa/klien yang lambat ditindaklanjuti menurunkan konversi dan kepuasan.
4. **Kesiapan AI belum menjadi keandalan.** Sebagian besar organisasi sudah mencoba AI, tetapi berhenti di tahap pilot karena integrasi dan kualitas data, bukan karena modelnya kurang pintar.

**Label bukti:** poin 1–3 adalah **asumsi berbasis laporan pihak ketiga** (JLL, Buildium, Intuit, Menlo Ventures, McKinsey, LangChain) yang tercantum di dokumen riset lampiran. Angka-angka tersebut **belum diverifikasi ulang** dan **belum diganti dengan data klien nyata**. Poin 4 adalah **temuan umum lintas laporan**, bukan kesimpulan tentang satu perusahaan tertentu.

Konsekuensi metodologis: setiap klaim ROI pada proposal klien harus berasal dari pengukuran baseline klien itu sendiri, bukan dari angka industri.

## 3. Pengguna dan Pembeli

| Peran | Yang ia pedulikan | Perannya dalam sistem |
|---|---|---|
| **COO / VP Operations** | Pekerjaan selesai, tidak ada yang hilang, tim tidak lembur memasukkan data | Sponsor dan pembeli utama |
| **Controller / Finance Manager** | Angka benar, tidak ada pembayaran ganda, jejak audit lengkap | Pemberi persetujuan (HITL) dan penguji rekonsiliasi |
| **Property / Operations Manager** | Respons cepat ke penyewa, vendor tepat waktu | Pengguna harian antrean pengecualian |
| **Founder (perusahaan kecil)** | Biaya lebih murah daripada merekrut engineer internal | Pengambil keputusan anggaran |
| **Staf admin / dispatcher** | Tidak dibebani alat baru yang rumit | Penerima manfaat, bukan pembeli |

Profil perusahaan target (dari dokumen riset, diperlakukan sebagai **filter awal, bukan aturan mutlak**):

- 15–150 karyawan, atau mengelola banyak properti/lokasi.
- Sudah memakai minimal satu sistem pencatatan (PMS, akuntansi, CRM).
- Volume transaksi cukup untuk menjustifikasi biaya operasional bulanan.
- Belum mampu membayar engineer AI internal, tetapi sanggup membayar layanan terkelola.

## 4. Tujuan Platform

1. Menyediakan fondasi yang membuat satu alur bisnis bisa dijalankan **tanpa pengawasan harian** dan tetap benar saat terjadi kegagalan.
2. Menghasilkan **bukti terukur** (waktu yang dihemat, error yang dicegah, kasus yang tertangani tanpa intervensi) yang bisa ditunjukkan ke calon klien berikutnya.
3. Menjaga biaya operasional per klien cukup rendah sehingga model retainer masuk akal.
4. Menjadi tempat belajar yang sah untuk kompetensi target: desain sistem, integrasi, manajemen status, reliabilitas, keamanan, operasi produksi.
5. Memungkinkan pemakaian ulang komponen inti untuk klien berikutnya tanpa menyalin sistem secara utuh.

## 5. Non-Goals (Eksplisit)

- **Bukan platform SaaS multi-tenant dengan klien mengelola sendiri.** Tidak ada editor workflow untuk klien.
- **Bukan penjual template atau workflow siap pakai.**
- **Bukan chatbot generik** atau asisten yang hanya menjawab pertanyaan.
- **Bukan produk yang menangani uang secara otonom.** Sistem boleh menyiapkan transaksi; manusia yang menyetujui.
- **Bukan frontend-heavy product.** Antarmuka dibatasi pada halaman persetujuan, antrean pengecualian, dan dashboard KPI.
- **Bukan mobile app.**
- **Bukan sistem yang mengklaim kepatuhan regulasi** (HIPAA/SOC 2) sebelum audit nyata dilakukan.

## 6. Ruang Lingkup

**Termasuk:** integrasi event masuk, ekstraksi & validasi data, manajemen status, penulisan balik ke sistem klien, persetujuan manusia, observability, audit, evaluasi kualitas, pelaporan KPI.

**Tidak termasuk:** menggantikan PMS/akuntansi klien, menjadi sistem pencatatan utama, menyimpan dokumen klien lebih lama dari yang diperlukan untuk audit.

## 7. Roadmap Sistem

| # | Sistem | Status | Catatan |
|---|---|---|---|
| **S1** | Maintenance Request-to-Resolution | **Fase 1a (email) terimplementasi & terverifikasi lokal — belum ada deployment klien** | Spesifikasi: [`systems/s1-maintenance/context/`](../systems/s1-maintenance/context/). Lingkup dipersempit ke email saja oleh [ADR-0003](../docs/adr/0003-email-only-fase-1a-imap.md). Bukti & celah: [`docs/reports/s1-email-fase-1a.md`](../docs/reports/s1-email-fase-1a.md) |
| S2 | Invoice / AP Capture & Reconciliation | **Fase 1 dibangun; fase laptop lulus dengan catatan (disetujui pemilik 20 Nov 2026)** — belum ada deployment klien — laporan [`docs/reports/s2-laptop-resilience.md`](../docs/reports/s2-laptop-resilience.md) | Fase 1 = invoice email dicocokkan ke work order S1, berhenti di "siap dibayar" + ekspor CSV. Spesifikasi: [`systems/s2-invoices/context/`](../systems/s2-invoices/context/). Keputusan: [ADR-0010](../docs/adr/0010-s2-invoice-matching-fase-1.md), [ADR-0011](../docs/adr/0011-platform-dua-sistem.md) |
| S3 | Leasing Lead Intake & Response | **Ruang lingkup fase 1 disetujui pemilik (11 Des 2026)** — belum dibangun | Batas dengan S1: S3 untuk calon penyewa (belum menyewa) yang bertanya soal unit, hasilnya lead; S1 untuk penghuni yang melapor kerusakan, hasilnya work order. Dipisah oleh alamat tujuan. Spesifikasi: [`systems/s3-leasing/context/`](../systems/s3-leasing/context/). Keputusan: [ADR-0012](../docs/adr/0012-s3-leasing-lead-intake-fase-1.md), [ADR-0014](../docs/adr/0014-platform-sistem-ketiga.md) |
| S4 | Vendor Quotes & Purchase Orders (RFQ/PO) | **Ruang lingkup fase 1 disetujui pemilik (13 Des 2026); fase 1 dibangun** — dimulai sebelum milestone S3 (ADR-0018); fase laptop S3 disetujui 14 Des 2026. Semua tes dan eval model sungguhan lulus; gelombang email simulasi pertama lulus 14 Des 2026; fase laptop berjalan — rencana [`docs/plans/s4-procurement-fase-1.md`](../docs/plans/s4-procurement-fase-1.md) | Untuk satu pekerjaan S1: minta harga ke paling banyak 3 vendor, manusia memilih, PO disetujui lalu dikirim. Tanpa negosiasi dan tanpa belanja barang. Spesifikasi: [`systems/s4-procurement/context/`](../systems/s4-procurement/context/). Keputusan: [ADR-0016](../docs/adr/0016-s4-permintaan-harga-dan-po-fase-1.md), [ADR-0017](../docs/adr/0017-platform-sistem-keempat.md), [ADR-0015](../docs/adr/0015-dokumen-s4-selama-fase-laptop-s3.md), [ADR-0018](../docs/adr/0018-kode-s4-sebelum-milestone-s3.md) |

Aturan: **satu sistem pada satu waktu untuk klien**. Sistem berikutnya boleh mulai dibangun selama pilot sistem sebelumnya berjalan, tetapi tidak dipilot, dijual, atau di-deploy ke klien sebelum sesi pembelajaran sistem sebelumnya selesai dan milestone-nya disetujui. Pilot selesai berdasarkan volume (minimal 100 permintaan nyata dan 14 hari), bukan kalender. Lihat ADR-0006. Selama belum ada pengguna nyata, setiap sistem lebih dulu menjalani **uji ketahanan di laptop** (100 permintaan dari penyewa simulasi dan email manual yang dikirim bergelombang, seluruh katalog chaos, satu run kontinu 24–72 jam), lalu **pilot simulasi teratur** minimal 14 hari di VPS. VPS baru disewa setelah semua sistem lulus fase laptop atau ada pengguna nyata. Lihat ADR-0009. Daftar sistem yang direncanakan sebelum VPS adalah S1–S4 (ADR-0013); menambah sistem lain ke daftar itu butuh ADR baru.

## 8. Kriteria Keberhasilan

Kriteria platform (diukur setelah S1 berjalan):

| Kriteria | Target awal | Cara mengukur |
|---|---|---|
| Stabilitas operasional | 60 hari berturut-turut tanpa kegagalan diam-diam | Audit log + tinjauan DLQ mingguan |
| Pekerjaan tanpa intervensi | ≥ 75% kasus selesai tanpa sentuhan manusia | Metrik `workflow_runs` per status |
| Duplikasi efek samping | 0 pembayaran/tiket ganda | Uji idempotensi + audit `external_object_map` |
| Waktu pemantauan | ≤ 4 jam/minggu per klien | Catatan waktu nyata |
| Biaya inferensi | ≤ 10% nilai retainer | Cost ledger |
| Kemampuan menjelaskan | Pemilik bisa menjelaskan alur & kegagalan tanpa membaca kode | Sesi learning review |

Kriteria di atas adalah **hipotesis**, bukan janji. Angkanya ditinjau setelah data 30 hari pertama terkumpul.

## 9. Batasan

- Kapasitas satu orang, dikerjakan sambil membangun kompetensi; bukan tim.
- Basis di Indonesia (GMT+7), target klien lintas zona waktu.
- Pendidikan formal terakhir SMA: tidak ada jalur lamaran korporat formal; jalur masuk adalah kontrak, pilot berbayar, dan bukti sistem.
- Belum ada klien yang menandatangani apa pun. Semua rencana klien bersifat prospektif.
- Waktu dan biaya infrastruktur harus ditekan sampai ada pendapatan.

## 10. Ketergantungan Eksternal

| Ketergantungan | Risiko | Rencana |
|---|---|---|
| Akses API sistem klien (QuickBooks, Xero, AppFolio, dst.) | Persetujuan dan biaya aplikasi developer per provider | Mulai dari satu provider yang paling dibutuhkan S1 |
| Provider LLM | Perubahan harga/kualitas, pemadaman | Router multi-provider (lihat `architecture.md` §7) |
| n8n (jika dipakai) | Batasan lisensi | Hanya sebagai konektor internal (`rules.md` §6) |
| Platform hosting | Biaya bulanan | Ditunda sampai ada beban nyata |
| Ketersediaan klien untuk uji coba | Pilot bisa berhenti di tengah | Kriteria penerimaan pilot ditulis sebelum mulai |

## 11. Asumsi dan Pertanyaan Terbuka

**Asumsi (belum diuji):**

- A1. Operator properti 15–150 karyawan bersedia membayar pilot berbayar berlingkup kecil sebelum kontrak bulanan.
- A2. Masalah paling menyakitkan bagi mereka adalah pemeliharaan/dispatch, bukan rekonsiliasi invoice.
- A3. Data uji yang dianonimkan dapat diperoleh tanpa negosiasi hukum panjang.
- A4. Zona waktu GMT+7 dapat diterima untuk peran operasional dengan overlap beberapa jam.

**Pertanyaan terbuka:**

- Q1. Apakah klien pertama akan berupa kontrak kerja (dipekerjakan) atau klien jasa (kita sebagai vendor)? Keduanya mengubah bentuk deliverable.
- Q2. Sistem mana yang benar-benar menjadi rasa sakit utama pada klien nyata? S1 masih kandidat, bukan keputusan final.
- Q3. Siapa yang menjadi pengguna antrean HITL di sisi klien, dan berapa lama mereka bersedia menunggu?
- Q4. Apakah klien mengizinkan akses tulis ke sistem akuntansi, atau hanya baca?

Pertanyaan-pertanyaan ini wajib dijawab oleh data klien nyata, bukan oleh laporan industri.

## 12. Rujukan

- Struktur teknis: `architecture.md`
- Pola dan konvensi: `design.md`
- Aturan wajib: `rules.md`
- Model data: `schema.md`
- Dokumen riset sumber (lampiran percakapan, Oktober 2026): strategi karier AI Systems Architect, analisis target perusahaan, master context build
