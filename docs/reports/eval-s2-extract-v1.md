# Eval S2 — ekstraksi invoice, prompt `invoice-extract-v1`

> **Tanggal:** 19 November 2026
> **Dasar:** rencana S2 Task 4, AC-7 (`systems/s2-invoices/context/prd.md` §6)
> **Label:** dataset **sintetis** (`fixtures/golden/invoices.json` versi 1, 23 invoice buatan), bukan invoice klien.

## 1. Cara mengukur

`npm run eval:invoices` mengubah setiap kasus menjadi PDF (atau badan email), membacanya dengan pembaca PDF produksi (`unpdf`), mengekstraknya dengan model, lalu menilainya dengan 16 cek yang sama dengan produksi, di "dunia" tetap: setiap nomor MR adalah work order selesai milik vendor invoice, permintaan dibuka 1 November, hari ini 19 November, tenant membayar USD dengan ambang 1.000,00, master vendor `fixtures/vendors-example.csv`.

Angka yang menentukan adalah **salah cocok diam-diam**: invoice yang akan dibuat `matched` padahal bacaannya salah atau seharusnya masuk antrean. Targetnya 0.

## 2. Hasil

| | Offline (salinan sempurna, tanpa model) | Model |
|---|---|---|
| Model | — | `yosh/deepseek-ai/DeepSeek-V4.1-Flash` (dilayani `deepseek-ai/DeepSeek-V4.1-Flash`), temperature 0 |
| Ekstraksi tidak valid | 0 | 0 |
| Akurasi: jenis dokumen, vendor, nomor, tanggal, total, mata uang | 1,0 semua | 1,0 semua |
| Keputusan gerbang sesuai harapan | 23/23 | 22/23 |
| **Salah cocok diam-diam** | **0** | **0** |
| Rata-rata waktu per panggilan | — | 1,1 detik |

Satu beda di mode model: *statement* (rekening koran vendor) mendapat alasan tambahan `missing_fields`, karena model tidak memberi nomor invoice untuk dokumen yang memang bukan invoice. Invoice itu tetap masuk antrean dengan `not_an_invoice` dan `no_reference`; tidak berbahaya. Harapan dataset tidak diubah: perilaku ini dicatat, bukan disembunyikan.

Kasus yang dirancang untuk gagal juga gagal di tempat yang benar: angka di atas ambang, tanpa MR, dua MR, quote, credit note, statement, jumlah yang salah cetak, vendor tak dikenal, mata uang EUR, tanggal di masa depan, total tidak tercetak. Tanggal `05/11/2026` dari vendor Australia dibaca sebagai 11 Mei oleh tenant berurutan `MDY`, lalu tertahan oleh cek tanggal (`date_conflict`), bukan cocok diam-diam. Ini menunjukkan mengapa urutan tanggal tenant (`date_order`) harus disepakati dengan klien pertama (S2 design §16 D5).

## 3. Catatan operasional

- Percobaan pertama berhenti karena penyedia di belakang gateway membalas 429 "Account request rate limit exceeded". Skrip eval kini memberi jeda 3 detik antar panggilan (`EVAL_PACING_MS`) dan mencoba ulang hingga lima kali dengan jeda bertambah; percobaan kedua tidak terkena batas sama sekali. Di produksi, worker sudah mencoba ulang kesalahan `transient` dengan backoff (ADR-0004).
- Dataset sintetis berasal dari generator yang sama dengan simulator, sehingga tata letaknya terbatas. Akurasi 1,0 di sini bukan janji untuk invoice nyata yang tata letaknya jauh lebih beragam; pengaman sesungguhnya adalah cek deterministik ("angka harus tertulis di dokumen", hitungan, nomor MR dari kode).

## 4. Keputusan

`invoice-extract-v1` boleh dipakai untuk fase laptop S2. Ditinjau ulang bila ada invoice nyata, atau bila uji ketahanan menemukan pola yang tidak ada di dataset.
