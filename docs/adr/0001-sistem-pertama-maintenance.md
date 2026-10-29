# ADR-0001 — S1 = Maintenance Request-to-Resolution, dengan slice fase 1

- **Status:** Diterima
- **Tanggal:** 28 Oktober 2026

## Konteks

Platform ini belum punya sistem pertama. Tiga kandidat nyata dari riset:

1. **Maintenance Request-to-Resolution** — permintaan perbaikan masuk lewat WhatsApp/email, di-triage, ditugaskan, ditutup.
2. **Invoice / AP Capture & Reconciliation** — ekstraksi faktur vendor, pencocokan dengan PO/work order, penulisan ke akuntansi.
3. **Inbound Lead / Work-Order Intake** — kualifikasi permintaan masuk dan routing.

Kandidat 2 punya ROI paling tajam (uang), tetapi menuntut akses tulis ke sistem akuntansi klien — akses yang paling sulit diberikan kepada pihak luar tanpa rekam jejak produksi. Kandidat 3 tumpang tindih dengan kandidat 1.

## Keputusan

Sistem pertama adalah **Maintenance Request-to-Resolution** (`s1-maintenance`), dengan ruang lingkup fase 1 dibatasi pada:

- intake WhatsApp + email,
- ekstraksi & validasi terstruktur,
- pencocokan properti,
- aturan urgensi deterministik,
- deteksi duplikat,
- pembuatan work order (lokal sebagai sumber kebenaran),
- balasan ke pelapor + ringkasan ke coordinator,
- antrean pengecualian (HITL),
- log, audit, metrik respons.

Di luar ruang lingkup fase 1: penjadwalan, penugasan vendor otomatis, persetujuan biaya, penagihan, portal penyewa, dashboard analitik.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Invoice/AP sebagai sistem pertama | Butuh akses tulis akuntansi; risiko uang keluar dari sistem yang belum terbukti; tidak ada data work order sebagai pembanding |
| Membangun platform lebih dulu, sistem kemudian | Tidak ada bukti yang dihasilkan; komponen akan dibangun tanpa pemakai nyata |
| Mengerjakan tiga kandidat paralel | Melanggar aturan satu-sistem-satu-waktu; kapasitas satu orang |

## Konsekuensi

- S1 menghasilkan catatan work order yang menjadi bahan pembanding untuk S2 (invoice matching) — urutan ini sengaja.
- Klien pertama harus memiliki jalur masuk WhatsApp/email dan master properti; tanpa master properti, fase 1 tertahan.
- Work order disimpan lokal sampai akses PMS diberikan; ini harus dinyatakan ke klien, bukan disembunyikan.
- Jika klien pertama ternyata membutuhkan invoice lebih dulu, keputusan ini ditinjau ulang **sebelum** implementasi dimulai, lewat ADR baru.
