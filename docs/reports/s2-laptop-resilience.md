# S2 — Uji ketahanan di laptop (beban + chaos)

> **Status:** fase laptop S2 selesai 20 November 2026 (01.42 WIB, setelah invoice manual pemilik). Milestone: **lulus dengan catatan**, disetujui pemilik 20 November 2026 (§10).
> **Dasar:** ADR-0009, ADR-0010, ADR-0011, runbook `docs/runbooks/s2-invoice-operations.md` §5, rencana `docs/plans/s2-invoices-fase-1.md` Task 9–10.
> **Label:** semua angka berasal dari **simulasi**: vendor dan invoice buatan, akun Gmail uji. Bukan pemakaian klien.

## 1. Lingkungan

- Laptop Windows 11, Docker Desktop (PostgreSQL 16 dev), Node 24, stack `npm run session` (poller, worker, halaman) untuk S1 dan S2 bersama.
- Mailbox operator: akun Gmail uji yang sama dengan S1. Alamat S2 adalah alamat plus `…+invoices@…` (ADR-0010 D1). `INBOUND_SENDER_ALLOWLIST` aktif.
- Vendor: akun Gmail uji simulator (`npm run simulate:vendors`), master vendor `fixtures/vendors-example.csv` (6 vendor).
- Work order: 73 permintaan S1 uji yang sudah `triage_ready`; simulator memerankan coordinator lewat aksi S1 sendiri: 66 ditugaskan dan ditutup, 7 ditugaskan dan dibiarkan terbuka.
- LLM: gateway lokal, `DeepSeek-V4.1-Flash`, temperature 0 (ADR-0007), prompt `invoice-extract-v1`.
- Kode di awal fase: `8de3232`; perbaikan selama fase: `75fcdfb` (aturan duplikat) dan perubahan yang di-commit bersama laporan ini.

## 2. Bukti Task 1 (platform untuk dua sistem)

Gelombang 10 email S1 (`npm run simulate -- send --count 10 --seed 20261119`) setelah migrasi 011 di database dev: **10/10 tuntas** (darurat dibalas, kasus ragu ke antrean, `needs_info` ditanya balik), 0 gagal, 0 menjadi invoice. Alamat S1 pindah ke `tenant_systems.config` (2 alamat), tidak ada alamat tersisa di `tenants.settings`.

33 tugas antrean S1 dari 18 November kedaluwarsa saat worker menyala lagi dan memicu `hitl_expired`, alert baru dari pekerjaan ini. Semuanya dibuka ulang dengan `npm run hitl -- reopen --all` (33 dibuka, 0 dilewati): alat baru itu teruji pada data nyata uji.

## 3. Eval

`docs/reports/eval-s2-extract-v1.md`: 23 invoice sintetis, akurasi per field 1,0, gerbang 22/23, **0 salah cocok diam-diam** (AC-7).

## 4. Beban

| Gelombang | Isi | Hasil |
|---|---|---|
| 1 | 25 invoice, jarak 12 detik | 25/25 masuk. **Dua temuan** (§7 no. 1–2) |
| 2 | 30 invoice, jarak 12 detik | 30/30 masuk, sesuai harapan |
| 3 | 30 invoice, jarak 12 detik | 30/30 masuk, sesuai harapan |
| Chaos | 18 invoice dari percobaan §5 | Semua masuk |

Total invoice di tenant uji: **104** saat chaos selesai (85 dari gelombang, 18 dari chaos, 1 invoice pertama run kontinu; target fase laptop: 100), dari 104 event invoice; tidak ada event tanpa invoice.

Menurut `npm run simulate:vendors -- report` (85 invoice gelombang 1–3): 83 sesuai harapan. Dua sisanya: SEP-2638 (korban temuan §7 no. 2, sengaja dibiarkan sebagai bukti) dan satu "scan" yang ditandai duplikat karena simulator mengirim berkas scan yang byte-nya persis sama dengan scan sebelumnya. Sistemnya benar (berkas sama = invoice sama); simulatornya diperbaiki agar setiap scan berbeda.

Hasil akhir sebelum run kontinu: 48 invoice dibayar lewat ekspor, 40 menunggu manusia, 16 duplikat. 47 cocok tanpa manusia, 1 cocok oleh manusia.

Alasan antrean pada pemeriksaan pertama (jumlah invoice; satu invoice bisa lebih dari satu alasan): `possible_duplicate` 24, `already_invoiced` 15, `unreadable` 8, `work_not_completed` 7, `arithmetic_mismatch` 6, `reference_not_found` 5, `no_reference` 5, `vendor_mismatch` 4, `not_an_invoice` 2, `unknown_vendor` 1, `threshold_exceeded` 1. Sebaran ini mengikuti campuran skenario simulator, bukan perilaku vendor nyata.

**Kecepatan (AC-12):** dari email tiba sampai pemeriksaan pertama selesai, 95/95 invoice (di luar percobaan yang sengaja mematikan LLM atau worker) dalam ≤ 5 menit: median 4 detik, p95 19 detik, terlama 42 detik.

**LLM:** 109 panggilan, 13 gagal: 8 sengaja (S2-C1), 5 karena penyedia di belakang gateway membalas 429 "rate limit exceeded" saat gelombang. Kelima yang terakhir dicoba ulang oleh worker dan berhasil, tanpa DLQ. Biaya di ledger USD 0,05; angka ini belum akurat karena harga per token masih harga default (ADR-0007).

**Penjaga (diperiksa dengan SQL setelah semua gelombang):** 0 vendor + nomor yang bisa dibayar dua kali, 0 work order dengan dua invoice aktif, 0 event tanpa invoice, 0 run menggantung, 0 invoice cocok otomatis untuk work order yang belum selesai.

## 5. Katalog chaos S2

| # | Yang dirusak | Hasil |
|---|---|---|
| S2-C1 | Gateway LLM diarahkan ke port mati (variabel lingkungan sementara saat sesi), 2 invoice | Lolos: 3 retry per run (6 tercatat), lalu DLQ; invoice tetap `received`; alert `dlq_unresolved`. `npm run dlq -- replay all` setelah pulih: keduanya cocok |
| S2-C2 | Worker dibunuh paksa setelah 2 invoice dari gelombang 6 masuk | Lolos: run yang sedang dikerjakan diambil ulang (percobaan ke-2) setelah worker hidup lagi; `worker_stale` CRITICAL muncul tepat 306 detik setelah denyut terakhir; 0 ganda |
| S2-C3 | `docker restart` database setelah 4 invoice masuk | Lolos: poller mencatat `db.idle_connection_lost` lalu jalan terus; 6/6 invoice tuntas setelah pulih |
| S2-C4 | View `s1_work_order_lookup_v1` dihapus | Lolos: alert `s2_contract_broken`; invoice yang masuk ke DLQ (`permanent`, pesan jelas), tidak pernah cocok. View dibuat ulang dari migrasi 012, replay: cocok |
| S2-C5 | Semua vendor dinonaktifkan | Lolos: alert `s2_vendor_master_empty`; invoice `unknown_vendor`; alert hilang setelah vendor aktif lagi |
| S2-C6 | Satu email: PDF 12 MB, PDF bersandi, PDF rusak, PDF ±33 halaman | Lolos: 4 invoice `unreadable` (`too_large`, `encrypted`, `corrupt`, `too_long`); tidak ada yang hilang, model tidak dipanggil |
| S2-C7 | Satu email ke alamat S1 dan S2 sekaligus | Sesuai ADR-0011: satu invoice (cocok) dan satu permintaan S1 (`needs_info`, sehingga S1 menanyai vendor). Konsekuensi ini sudah tercatat di ADR-0011 |
| S2-C8 | Email yang sama (Message-ID sama) dikirim dua kali | Lolos: satu event. Invoice-nya masuk antrean karena skrip chaos memakai work order yang sama dengan S2-C7, dan sistem menolak invoice kedua untuk satu work order |
| S2-C9 | Dua invoice berbeda untuk satu work order dalam satu email | Lolos: satu cocok, satu `already_invoiced` |
| S2-C10 | Ekspor nama vendor berisi formula | Diuji otomatis (`ui-export.test.ts`); ekspor nyata 48 invoice di §8 |

Perubahan data dev untuk chaos (vendor nonaktif, view dihapus) dikembalikan segera setelah percobaan; alert bersih setelah setiap pemulihan. Di log simulator, kiriman chaos membawa harapan sementara `needs_review`; harapan sebenarnya adalah kolom "Hasil" di atas, sehingga `report` menampilkan S2-C7 (invoice yang memang cocok) sebagai selisih.

## 6. Run kontinu (dipersingkat)

Dipersingkat atas keputusan pemilik (ADR-0009 riwayat 19 November): satu invoice simulasi setiap 30 menit dari 15:28 sampai 17:59 UTC (22.28–00.59 WIB), sekitar 2,5 jam, dengan pemeriksaan alert platform setiap 15 menit (`--notify`, email ke `OPS_ALERT_EMAILS`). Durasi 3 jam dipilih tanpa jawaban pemilik atas pilihan 1 atau 3 jam; tidak ada yang meminta dihentikan.

| Waktu (UTC) | Skenario | Hasil | Email tiba → dicek |
|---|---|---|---|
| 15:28 | scan | `needs_review`: `unreadable` | 1 detik |
| 15:58 | bersih | `matched` | 3 detik |
| 16:28 | bersih | `matched` | 4 detik |
| 16:58 | tanpa MR | `needs_review`: `no_reference` | 3 detik |
| 17:29 | MR di subjek | `matched` | 3 detik |
| 17:59 | di atas ambang | `needs_review`: `threshold_exceeded` | 2 detik |

6/6 sesuai harapan. Jarak kiriman tepat 30 menit sepanjang run: laptop tidak tidur. 11 pemeriksaan alert, semuanya bersih. Poller, worker, dan halaman masih hidup di akhir run. Total invoice setelah run: **109** dari 109 event; penjaga tetap 0 (§4).

## 6b. Invoice manual pemilik (ADR-0009 butir 1)

Pemilik mengirim satu invoice yang ditulis di badan email dari Gmail pribadinya (alamat di allowlist) ke alamat plus S2, untuk `MR-2026-0105`.

- **Email itu masuk folder Spam** Gmail operator. Poller hanya membaca Inbox, jadi invoice itu tidak terlihat sampai pemilik menandainya "Not spam" dan "belum dibaca" (temuan no. 6).
- Setelah di Inbox: diambil dalam satu putaran poller (18:42:17 UTC) dan dibaca benar oleh model sungguhan: vendor dikenali (Sydney Handyman Group), total USD 231,00, tanggal 19 November, `MR-2026-0105`.
- Hasil: `needs_review` dengan `already_invoiced` dan `possible_duplicate`. Work order itu sudah dipakai invoice percobaan S2-C7 pukul 15:00 UTC, karena skrip chaos memilih work order yang paling baru selesai, justru yang disisihkan untuk pemilik (temuan no. 7). Sistemnya benar: invoice kedua untuk work order yang sama tidak boleh menjadi siap bayar, dan tiga invoice Sydney Handyman lain bertotal sama dalam 30 hari tidak lagi dilindungi oleh MR karena work order-nya sudah terpakai.

## 7. Temuan dan perbaikan

| # | Temuan | Ditemukan oleh | Tindakan |
|---|---|---|---|
| 1 | Aturan "total sama dalam 30 hari" menahan invoice sah dari vendor bertarif tetap (dua invoice USD 302,50 untuk dua work order valid) | Gelombang 1 | Keputusan pemilik: total sama hanya dihitung bila MR tidak melindungi. `75fcdfb`, tes untuk setiap kasus |
| 2 | Invoice asli yang dicek ulang menjadi duplikat dari salinannya sendiri; tidak ada yang bisa dibayar | Gelombang 1 (SEP-2638) | Invoice berstatus `duplicate` tidak lagi menjadi pembanding. `75fcdfb`, tes regresi. Data SEP-2638 dibiarkan sebagai bukti |
| 3 | Simulator mengirim scan yang identik byte demi byte | Gelombang 2 | Simulator diperbaiki; sistem sudah benar |
| 4 | Penyedia LLM membatasi permintaan (429) saat gelombang dan saat eval | Gelombang 1–2, eval | Worker sudah mencoba ulang; skrip eval kini memberi jeda dan mencoba ulang |
| 5 | `restore-check.sh` tidak membandingkan tabel S2 | Gladi produksi | Ditambah `s2_vendors`, `s2_invoices`, `s2_invoice_matches`, `s2_export_batches` |
| 6 | Invoice dari pengirim baru masuk folder Spam Gmail; poller hanya membaca Inbox, sehingga invoice itu tidak terlihat oleh siapa pun | Invoice manual pemilik | Belum diubah di kode. Untuk klien nyata: filter mailbox "jangan pernah ke Spam" untuk alamat invoice, masuk checklist go-live S2. Membaca folder Spam secara otomatis ditolak: membuka jalan bagi email sampah yang sengaja disaring |
| 7 | Skrip chaos memakai work order yang sudah disisihkan untuk invoice manual pemilik | Invoice manual pemilik | Kesalahan proses uji, bukan sistem. Untuk fase berikutnya: work order untuk uji manual dicadangkan di log simulator sebelum chaos dijalankan |

**Tambahan 15 Desember 2026** (ditemukan saat menyiapkan VPS, bukan di fase ini):

| # | Temuan | Ditemukan oleh | Tindakan |
|---|---|---|---|
| 8 | **Tugas S2 kedaluwarsa setelah 24 jam, bukan 168 jam** seperti di `design.md` §11. Setelan `review_expiry_hours` dibaca dan diuji, tetapi tidak pernah diteruskan ke tugasnya. 51 dari 53 tugas S2 di database uji hangus karena itu. Alert `s2_review_backlog` (48 jam) juga tidak pernah bisa menyala, karena tugasnya sudah hangus lebih dulu | Data `hitl_tasks` di database dev | Diperbaiki, dengan tes yang mengukur umur tugas sungguhan |
| 9 | Retensi S2 menghapus PDF walaupun S1 atau S4 masih menunjuk berkas yang sama | Tinjauan kode | Diperbaiki: `src/platform/storage/remove.ts`, tes `retention-shared-files.test.ts` |

## 8. Ekspor dan gladi produksi

**Ekspor:** satu batch berisi 48 invoice siap bayar (total USD 12.551,00); unduhan ulang identik byte demi byte; batch kedua ditolak `nothing_to_export`.

**Gladi produksi di laptop** (`docker-compose.prod.yml` + `docker-compose.local.yml`, proyek Docker terpisah, env buangan, LLM palsu, Mailpit): image dibangun dengan `unpdf` 2.1.0; migrasi 001–013 di database kosong; tenant dibuat, S2 diaktifkan, 6 vendor diimpor di dalam container; satu invoice PDF dirutekan ke S2 dan teksnya terbaca oleh `unpdf` di image produksi (`ok`, 1 halaman). Run-nya masuk DLQ karena worker produksi dengan LLM palsu menolak bekerja, sesuai rancangan; jalur LLM di container baru diuji di gladi VPS (ADR-0007). `backup.sh` lalu `restore-check.sh`: semua tabel cocok, termasuk tabel S2, arsip lampiran terbaca. Stack gladi dibongkar beserta volumenya.

## 9. Yang belum terbukti di laptop

- Uptime 24 jam ke atas, kedaluwarsa tugas S2 (7 hari) secara langsung, dan alert malam hari: pindah ke fase VPS (ADR-0009 riwayat 19 November).
- Jalur LLM di dalam container produksi dan API provider langsung (ADR-0007): gladi VPS.
- Invoice nyata: tata letak, scan, dan kebiasaan menulis nomor MR vendor sungguhan. Dataset dan simulator berasal dari generator yang sama.

## 10. Milestone

**Lulus dengan catatan.** Bukti fase laptop untuk S2 terpenuhi: 109 invoice (target 100), seluruh katalog chaos S2 (10 percobaan) dengan pemulihan, run kontinu yang dipersingkat atas keputusan pemilik, gladi produksi termasuk backup dan restore, eval tanpa salah cocok diam-diam. Dua kesalahan aturan duplikat ditemukan dan diperbaiki dengan tes regresi; tidak ada invoice yang bisa dibayar dua kali sepanjang fase.

Catatan yang harus selesai sebelum atau di fase VPS:

1. **Filter Spam mailbox invoice** (temuan no. 6) untuk klien nyata, di checklist go-live S2. *(15 Des 2026: checklist ditulis, `docs/runbooks/s2-go-live-checklist.md` baris A2; pengerjaannya di server.)*
2. **Run 24 jam ke atas, kedaluwarsa tugas S2 7 hari secara langsung, dan alert malam hari** di fase VPS (ADR-0009 riwayat 19 November).
3. **Jalur LLM di dalam container dan syarat layanan provider** (ADR-0007), di gladi VPS terakhir.
4. **Urutan tanggal tenant (`date_order`)** disepakati dengan klien pertama: tanggal `05/11/2026` vendor Australia dibaca 11 Mei oleh tenant `MDY` (tertahan oleh cek tanggal, tidak cocok diam-diam).
5. **Batas laju penyedia LLM**: lima kali 429 dalam gelombang 25–30 invoice; tertangani retry, tetapi perlu dipantau saat volume nyata.

Di luar ruang lingkup S2, dicatat sebagai tindak lanjut: `npm audit` melaporkan satu kerentanan tinggi pada `nodemailer` (sudah ada sebelum S2). *(15 Des 2026: selesai. `nodemailer` 10, `mailparser` 3.15, `npm audit` 0 temuan.)*

**Disetujui pemilik 20 November 2026: lulus dengan catatan.** Catatan di atas dibawa ke fase berikutnya; tidak ada yang menghalangi sistem berikutnya dimulai (ADR-0006, ADR-0009).
