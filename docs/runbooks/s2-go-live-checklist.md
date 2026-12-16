# Daftar periksa go-live S2 — Invoice Capture & Work-Order Matching

Kerjakan di server produksi sebelum invoice pertama milik klien diproses. Setiap baris butuh **bukti** (perintah dan hasilnya, header email, atau rujukan tangkapan layar), bukan centang. S2 baru boleh menerima invoice nyata bila setiap baris terisi dan tabel persetujuan di bawah lengkap.

**Baris yang sama untuk semua sistem tidak diulang di sini.** Server, HTTPS, mailbox, LLM, data, keamanan, cron, dan backup ada di [`s1-go-live-checklist.md`](s1-go-live-checklist.md) bagian A sampai F. Selesaikan itu lebih dulu.

Keadaan per 15 Desember 2026: hasil fase laptop ada di [`../reports/s2-laptop-resilience.md`](../reports/s2-laptop-resilience.md). Kolom "Di server" masih kosong semua: itulah pekerjaan go-live.

Tanda: ✅ terbukti di laptop atau oleh tes · ⚠️ sebagian · ❌ butuh server, klien, atau pemilik.

## A. Mailbox invoice

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| A1 | Alamat invoice terpisah dari alamat maintenance, dan terdaftar di `tenant_systems.inbound_addresses` S2 | Keluaran `npm run s2:enable`; kirim satu email uji, log poller `email.ingested` menyebut `s2-invoices` | ✅ alamat plus | |
| A2 | **Filter Spam:** email ke alamat invoice tidak pernah masuk Spam. Poller hanya membaca Inbox | Pengaturan filter "Never send it to Spam"; kirim invoice uji dari alamat yang belum pernah dipakai | ❌ temuan no. 6: ada invoice yang masuk Spam | |
| A3 | Folder Spam diperiksa orang setiap minggu, dan namanya tertulis | Nama dan hari | ❌ | |
| A4 | Vendor yang diizinkan ada di `INBOUND_SENDER_ALLOWLIST`, atau daftar itu sengaja dikosongkan | `.env.production`; tidak ada `sender_not_allowed` untuk vendor sungguhan | ✅ dengan akun simulator | |

## B. Data dan aturan klien

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| B1 | **Urutan tanggal (`date_order`) disepakati dengan klien.** `05/11/2026` dibaca 11 Mei oleh `MDY` dan 5 November oleh `DMY` | Jawaban tertulis klien; `SELECT config->>'date_order' FROM tenant_systems WHERE system_key = 's2-invoices'` | ⚠️ bawaan `MDY` | |
| B2 | Mata uang dan format angka sesuai invoice vendor klien | Tiga invoice contoh klien dibaca benar; kueri config di atas dengan `currency` dan `number_format` | ⚠️ USD, `1,250.00` | |
| B3 | Master vendor diimpor tanpa baris gagal, termasuk alias nama | Keluaran `npm run vendors -- <berkas> --apply`; alert `s2_vendor_master_empty` tidak menyala | ✅ data contoh | |
| B4 | Ambang nominal yang wajib diperiksa orang disetujui klien | Jawaban tertulis; `config->>'auto_match_limit_minor'` | ❌ bawaan USD 1.000,00 adalah usulan | |
| B5 | Format ekspor diterima software akuntansi klien | Satu batch uji diimpor klien | ❌ | |
| B6 | Masa simpan lampiran invoice disepakati (kewajiban pajak bisa lebih lama dari 90 hari) | Surat atau kontrak | ❌ | |

## C. Model dan laju

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| C1 | Eval S2 lulus dengan pengaturan produksi, dua kali | Perintah di [`../reports/eval-s2-extract-v1.md`](../reports/eval-s2-extract-v1.md), exit 0 dua kali | ✅ dua kali lewat River, 16 Des | |
| C2 | **Batas laju penyedia LLM** diketahui dan di atas volume terpadat (awal bulan) | Halaman penyedia; hitung 429 di `llm_calls` setelah gelombang 25 invoice | ⚠️ batas River belum diketahui; 4 dari 21 panggilan mendapat 429 di gelombang 15 email (16 Des), tertangani retry | |
| C3 | Panggilan LLM berhasil dari dalam container | `llm_calls` berstatus `ok` setelah A1 | ✅ gladi 16 Des: satu invoice PDF dibaca benar lewat River | |
| C4 | Sepuluh invoice nyata (sudah lewat) dicoba, dan hasilnya dibandingkan dengan pembukuan klien | Tabel sepuluh baris: nomor, total, cocok atau tidak | ❌ semua data laptop buatan | |

## D. Waktu yang belum terbukti

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| D1 | Poller, worker, dan server hidup 24 jam tanpa henti | `worker_heartbeats` dan log tanpa jeda | ❌ dipersingkat di laptop | |
| D2 | **Kedaluwarsa tugas 7 hari** terjadi sungguhan: `hitl_expired` menyala, tugas dibuka lagi dengan `npm run hitl -- reopen` | Email alert dan `audit_log`; `expires_at - created_at` di `hitl_tasks` adalah 7 hari | ⚠️ tes; sebelum 15 Des 2026 tugas S2 hangus setelah 24 jam. Umur 7 hari terlihat di gladi dan di database laptop (16 Des); kedaluwarsanya sendiri belum terjadi | |
| D3 | Alert malam hari sampai ke orang yang bertugas | Alert sengaja setelah pukul 22.00; waktu terima dicatat | ❌ | |

## E. Orang

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| E1 | Staf keuangan klien masuk dengan token sendiri | Nama di linimasa invoice | ✅ (tes) | |
| E2 | Staf memutuskan satu invoice bermasalah dan membuat satu batch ekspor tanpa bantuan | Linimasa invoice dan batch | ❌ | |
| E3 | Staf tahu bahwa invoice yang sudah diekspor tidak bisa diubah di sini | Dibaca di [`s2-invoice-operations.md`](s2-invoice-operations.md) §2 | ❌ | |

## Persetujuan

| | |
|---|---|
| Server | |
| Diperiksa oleh | |
| Tanggal | |
| Tanggal mulai | |
| Baris yang diterima sebagai risiko (dengan alasan) | |
