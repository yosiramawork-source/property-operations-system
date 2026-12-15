# Runbook S2 — Invoice Capture & Work-Order Matching

> **Untuk:** operator (pemilik proyek) di fase laptop, dan staf keuangan klien kelak.
> **Dasar:** `systems/s2-invoices/context/`, ADR-0010, ADR-0011.
> **Tanggal:** 19 November 2026.

S2 berjalan di proses yang sama dengan S1: satu poller, satu worker, satu server (`npm run session` menyalakan ketiganya). Tidak ada proses khusus S2.

## 1. Menyalakan S2 untuk tenant (sekali)

```bash
npm run db:migrate
```

```bash
npm run s2:enable -- --actor "you@example.com"
```

Perintah ini memakai alamat plus mailbox operator (`nama+invoices@domain`) dan menampilkannya. Alamat lain bisa diberikan dengan `--address`. Nilai awal (mata uang USD, ambang `100000` sen = USD 1.000,00, kedaluwarsa tugas 168 jam, alert 48 jam) ada di `tenant_systems.config`, `systems/s2-invoices/context/schema.md` §12.

```bash
npm run vendors -- fixtures/vendors-example.csv
```

Tanpa `--apply` hanya diperiksa. Bila hasilnya benar, ulangi dengan `--apply --actor "you@example.com"`. Kolom: `name` (wajib), `aliases`, `emails`, `external_ref`; daftar dipisah `;`.

Bila memakai `INBOUND_SENDER_ALLOWLIST`, alamat pengirim invoice (vendor, atau akun simulator) harus ada di sana. Kalau tidak, email invoice dilewati sebagai `sender_not_allowed`.

## 2. Pekerjaan harian

Buka `/ui/invoices` (masuk dengan token operator pribadi, sama dengan S1).

| Bagian | Artinya | Tindakan |
|---|---|---|
| Needs review | Invoice yang gagal satu cek atau lebih | Buka, baca alasannya, lalu putuskan |
| Ready to pay | Cocok dengan satu work order selesai | Buat batch ekspor saat siap dicatat di akuntansi |
| Export batches | Berkas CSV yang sudah dibuat | Unduh; unduhan ulang selalu berkas yang sama |

Tiga keputusan di halaman invoice:

- **Approve**: pilih work order dari daftar kandidat, atau ketik nomor MR. Cek yang gagal dicatat sebagai "dikesampingkan" atas nama Anda. Approve ditolak bila vendor, nomor, tanggal, total, atau mata uang belum ada; perbaiki dulu.
- **Correct and check again**: ketik data yang benar; semua cek dijalankan ulang. Lolos: invoice langsung cocok. Gagal: muncul tugas baru dengan alasan terbaru.
- **Reject**: pilih alasan dan tulis catatan. Alasan `duplicate` butuh id invoice aslinya.

Invoice yang sudah "Ready to pay" masih bisa ditarik kembali sebelum diekspor ("Take back before export"); work order-nya bebas lagi untuk invoice yang benar. Setelah diekspor, invoice tidak bisa diubah; koreksi dilakukan di software akuntansi.

## 3. Membaca alasan periksa

| Alasan | Artinya | Biasanya |
|---|---|---|
| `unreadable` | PDF scan/foto, bersandi, rusak, terlalu besar, atau lebih dari 20 halaman | Buka email asli di mailbox, ketik datanya lewat "Correct" |
| `extraction_failed` | Jawaban model tidak bisa dipakai dua kali | Ketik datanya lewat "Correct" |
| `not_an_invoice` | Quote, statement, credit note, atau nominal negatif | Reject `not_an_invoice` |
| `missing_fields` | Vendor, nomor, tanggal, atau total tidak terbaca | Correct |
| `amount_not_in_text` | Angka dari model tidak tertulis persis di dokumen sebagai angka utuh. `50.00` yang hanya muncul di dalam `450.00` tidak dihitung: model mungkin kehilangan digit depan | Bandingkan dengan teks dokumen di halaman itu; bila angkanya salah baca, ketik yang benar lewat "Correct" |
| `arithmetic_mismatch` | Baris, subtotal, pajak, dan total tidak saling cocok | Tanya vendor; jangan dibayar sampai jelas |
| `currency_mismatch` | Mata uang bukan mata uang tenant | Reject |
| `date_conflict` | Tanggal di masa depan, atau sebelum permintaan S1 dibuka | Periksa nomor MR dan tanggalnya |
| `unknown_vendor` | Nama dan pengirim tidak ada di master vendor | Tambah vendor/alias lewat `npm run vendors`, lalu Correct dengan memilih vendor |
| `vendor_conflict` | Alamat pengirim milik vendor A, nama di invoice vendor B | Curigai; tanya vendor lewat kanal yang Anda kenal |
| `possible_duplicate` | Nomor sama dengan total berbeda, atau total sama dalam 30 hari | Bandingkan dengan invoice yang disebut di detail cek |
| `no_reference` / `multiple_references` | Tidak ada nomor MR, atau lebih dari satu | Pilih work order dari kandidat, atau Reject |
| `reference_not_found` | Nomor MR tidak ada di tenant ini | Salah ketik? Correct dengan MR yang benar |
| `work_not_completed` | Work order belum ditutup di S1 | Tanyakan coordinator; tutup di S1 lalu Correct (cek ulang) |
| `vendor_mismatch` | Work order ditugaskan ke vendor lain, atau nama di S1 berbeda | Bila nama S1 hanya beda tulisan, tambahkan alias vendor |
| `already_invoiced` | Work order ini sudah punya invoice aktif | Kemungkinan tagihan ganda |
| `threshold_exceeded` | Total di atas ambang | Periksa, lalu Approve bila benar |

## 4. Gangguan dan pemulihan

| Gejala / alert | Penyebab | Tindakan |
|---|---|---|
| `s2_vendor_master_empty` (critical) | S2 aktif tanpa vendor | Impor vendor (§1) |
| `s2_contract_broken` (critical) | View `s1_work_order_lookup_v1` hilang atau kolomnya berubah | Jangan proses invoice; kembalikan view (migrasi 012) atau buat `_v2` dan pindahkan S2 |
| `s2_review_backlog` (warn) | Tugas S2 tertua lebih dari 48 jam | Kerjakan antrean |
| `hitl_expired` (critical, platform) | Tugas tidak diputuskan sebelum kedaluwarsa (S2: 7 hari) | `npm run hitl -- expired`, lalu `npm run hitl -- reopen <run_id> --actor "you@example.com"` dan putuskan |
| `dlq_unresolved` | Run gagal permanen (mis. berkas PDF hilang dari disk) | `npm run dlq` (alat S1 yang berlaku untuk semua sistem) |
| Banyak `unreadable` | Vendor mengirim scan | Normal di fase 1; catat jumlahnya untuk keputusan OCR kelak |
| Banyak `vendor_mismatch` | Coordinator mengetik nama vendor berbeda di S1 | Tambah alias; pemicu PRD Q4 |
| Email invoice tidak muncul | Masuk folder Spam (poller hanya membaca Inbox), sudah dibuka orang, alamat tujuan bukan alamat S2, ada di Cc saja, atau pengirim tidak di allowlist | Cek Spam dan tandai "Not spam" lalu "belum dibaca"; pasang filter "Never send it to Spam" untuk alamat invoice. Lihat log poller `email.ingested` (`result`, `systems`, `unhandled`); email yang tidak pernah dilihat poller tidak punya baris log sama sekali |
| Unduhan ekspor ditolak (`export_changed`) | Data invoice yang sudah diekspor berubah di database | Jangan pakai berkas lama; selidiki siapa yang mengubah (audit_log) |

## 5. Katalog chaos S2 (fase laptop, ADR-0009)

| # | Percobaan | Hasil yang diharapkan |
|---|---|---|
| S2-C1 | Gateway LLM mati saat gelombang invoice | `RETRY_SCHEDULED`, lalu DLQ; invoice tetap `received`; replay setelah pulih |
| S2-C2 | Worker dibunuh tepat setelah cek, sebelum pencocokan | Saat hidup lagi: tepat satu pasangan, tidak ada invoice ganda |
| S2-C3 | `docker restart` database di tengah gelombang | Tidak ada invoice hilang atau ganda |
| S2-C4 | View kontrak S1 dihapus sementara | Alert `s2_contract_broken`; run masuk DLQ atau antrean, tidak pernah "cocok" |
| S2-C5 | Master vendor dikosongkan | Alert; semua invoice `unknown_vendor` |
| S2-C6 | PDF 12 MB, PDF bersandi, PDF rusak, PDF 25 halaman | Semua jadi invoice `unreadable`; tidak ada yang hilang |
| S2-C7 | Satu email ke alamat S1 dan S2 sekaligus | Satu permintaan S1 dan satu invoice; dicatat di log |
| S2-C8 | Email invoice yang sama dikirim ulang | Tidak ada invoice baru |
| S2-C9 | Dua invoice untuk satu work order dalam satu gelombang | Tepat satu cocok, satu `already_invoiced` |
| S2-C10 | Invoice dengan nama vendor berisi `=HYPERLINK(...)` diekspor | Sel CSV diawali `'` |

## 6. Retensi dan penghapusan

- `npm run retention -- --attachments` (dry run) lalu `--apply`: setelah `document_retention_days` (awal 90), PDF invoice dihapus dari disk dan teksnya dikosongkan; invoice, cek, pasangan, dan timeline tetap ada. Berkas yang masih ditunjuk S1 atau S4 dibiarkan (`filesKeptShared`) dan dihapus oleh sistem terakhir yang melepasnya.
- `npm run erase` menghapus semua data S2 tenant bersama data S1 dan platform, dan mencatat jumlah baris per tabel di `erasure_log`.
