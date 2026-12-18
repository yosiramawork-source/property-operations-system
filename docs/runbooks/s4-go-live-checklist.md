# Daftar periksa go-live S4 — Vendor Quotes & Purchase Orders

Kerjakan di server produksi sebelum RFQ atau PO pertama dikirim ke vendor nyata. Setiap baris butuh **bukti** (perintah dan hasilnya, header email, atau rujukan tangkapan layar), bukan centang. Sebuah PO adalah janji membayar, jadi satu baris kosong berarti S4 belum boleh menyala.

**Baris yang sama untuk semua sistem tidak diulang di sini.** Server, HTTPS, mailbox, LLM, data, keamanan, cron, dan backup ada di [`s1-go-live-checklist.md`](s1-go-live-checklist.md) bagian A sampai F. S4 juga membaca master vendor S2, jadi bagian B di [`s2-go-live-checklist.md`](s2-go-live-checklist.md) harus selesai lebih dulu.

Keadaan per 15 Desember 2026: hasil fase laptop ada di [`../reports/s4-laptop-resilience.md`](../reports/s4-laptop-resilience.md). **Milestone S4 belum diputuskan.** Kolom "Di server" masih kosong semua: itulah pekerjaan go-live.

Tanda: ✅ terbukti di laptop atau oleh tes · ⚠️ sebagian · ❌ butuh server, klien, atau pemilik.

## A. Syarat milestone yang masih terbuka

| # | Hal | Cara memeriksa | Di laptop | Bukti |
|---|---|---|---|---|
| A1 | **RFQ 72 jam (AC-6):** satu pengingat per vendor, dan batas waktunya terlihat | RFQ-2026-0004, diperiksa Kamis 17 Desember 2026 | ✅ 18 Des: pengingat yang bangun setelah batas dilewati tanpa email; batas terlihat; alert menyala. Pengingat terlambat terbukti di S4-C5 | |
| A2 | **AC-13:** pemilik menjelaskan 20 kasus dari halaman | [`../reports/s4-laptop-20-kasus.md`](../reports/s4-laptop-20-kasus.md) terisi | ❌ | |
| A3 | Satu balasan vendor ditulis tangan oleh pemilik | Dicatat di laporan ketahanan §3 | ✅ 16 Des, RFQ-2026-0028; menemukan temuan no. 14 | |
| A4 | Milestone S4 diputuskan | Laporan ketahanan §12 | ❌ | |

## B. Email ke vendor

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| B1 | **Alamat pengadaan terpisah di domain klien**, bukan alamat plus. Balasan ke alamat dasar menjadi permintaan S1 (S4-C12) | `From` yang diterima vendor; balasan tiba di S4 | ❌ laptop memakai alias `+procurement` | |
| B2 | SPF, DKIM, dan DMARC lulus untuk alamat itu | Header email yang diterima | ❌ | |
| B3 | **Undangan pertama tidak masuk Spam.** Enam undangan pertama ke alamat baru semuanya masuk Spam di laptop | Kirim RFQ uji ke tiga penyedia email berbeda yang belum pernah menerima email dari sistem | ❌ temuan no. 1 | |
| B4 | Setiap vendor diberi tahu lewat telepon bahwa email akan datang dari alamat itu, dan diminta menyimpannya | Daftar vendor dengan tanggal | ❌ | |
| B5 | **Pantulan tercatat.** Undangan ke alamat yang tidak ada menjadi `undeliverable`, dan alert `s4_vendor_unreachable` menyala. Hal yang sama berlaku untuk PO | RFQ uji ke alamat yang tidak ada; log poller `bounce: recorded` | ✅ undangan: pantulan Gmail sungguhan 16 Des (RFQ-2026-0029-A), dicatat 17 detik setelah kirim, email alert terkirim. PO: tes | |

## C. Uang dan wewenang

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| C1 | Mata uang, format angka, dan urutan tanggal S4 sama dengan S2 | Kueri di [`s4-procurement-operations.md`](s4-procurement-operations.md) §1: ketiga kolom sama | ✅ | |
| C2 | Batas persetujuan (`approval_limit_minor`) disetujui klien secara tertulis | Surat; `config->>'approval_limit_minor'` | ❌ bawaan USD 1.000,00 adalah usulan | |
| C3 | Minimal dua orang dengan token sendiri, satu di antaranya admin. Di atas batas, pemilih dan penyetuju harus berbeda | `api_tokens`; PO uji di atas batas ditolak untuk koordinator (403) | ✅ | |
| C4 | Isi PO (nama kantor, telepon, alamat, ketentuan) disetujui klien | Email PO uji dengan persetujuan tertulis | ❌ | |
| C5 | Eval S4 lulus dengan pengaturan produksi, dua kali, dengan 0 harga salah yang tercatat | Perintah di [`../reports/eval-s4-extract-v1.md`](../reports/eval-s4-extract-v1.md), exit 0 dua kali | ✅ dua kali lewat River, 16 Des, 0 harga salah | |
| C6 | Sepuluh penawaran nyata (sudah lewat) dicoba, dan harganya dibandingkan dengan yang sebenarnya | Tabel sepuluh baris | ❌ semua data laptop buatan | |

## D. Antrean

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| D1 | **Staf tahu bahwa satu pesan vendor yang belum diputuskan menahan semua PO ke vendor itu** (temuan no. 6, diterima untuk fase 1, ADR-0019) | Dibaca di runbook S4 §3; satu contoh dikerjakan bersama staf | ⚠️ | |
| D2 | Antrean pesan vendor dikosongkan minimal sekali setiap hari kerja; nama petugasnya tertulis | Nama dan jam; `s4_review_backlog` tidak menyala | ❌ | |
| D3 | Setelah 25 balasan nyata, hitung berapa kali persetujuan tertahan karena D1. Bila lebih dari sekali seminggu, kerjakan usulan fase 2 | Catatan tertulis | ❌ | |

## E. Waktu yang belum terbukti

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| E1 | Poller, worker, dan server hidup 24 jam tanpa henti | `worker_heartbeats` dan log tanpa jeda | ❌ dipersingkat di laptop | |
| E2 | Pengingat dan batas waktu berjalan benar setelah server di-restart | Restart di antara pengingat dan batas; satu pengingat per vendor | ⚠️ pengingat terlambat terbukti (S4-C5); lewat batas dilewati (S4-C6) | |
| E3 | Kedaluwarsa antrean 72 jam terjadi sungguhan dan tugas dibuka lagi | Email alert dan `audit_log` | ⚠️ 18 Des: 5 tugas kedaluwarsa terlambat (sistem mati pada jamnya), satu dibuka lagi dan diputuskan (`hitl.reopened`, `hitl.decided`). Tepat pada jamnya: di server | |
| E4 | Alert malam hari sampai ke orang yang bertugas, terutama `s4_po_not_sent` | Alert sengaja setelah pukul 22.00; waktu terima dicatat | ❌ | |

## F. Orang

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| F1 | Staf pengadaan mengerjakan satu RFQ dari awal sampai PO dijawab tanpa bantuan | Linimasa RFQ dan PO dengan namanya | ❌ | |
| F2 | Staf tahu bahwa vendor tetap harus ditugaskan di S1 setelah PO diterima | Alert `s4_assignment_mismatch` tidak menyala selama seminggu | ❌ | |

## Persetujuan

| | |
|---|---|
| Server | |
| Diperiksa oleh | |
| Tanggal | |
| Tanggal mulai | |
| Baris yang diterima sebagai risiko (dengan alasan) | |
