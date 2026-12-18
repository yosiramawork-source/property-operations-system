# Daftar periksa go-live S3 — Leasing Lead Intake & Response

Kerjakan di server produksi sebelum email calon penyewa nyata diproses. Setiap baris butuh **bukti** (perintah dan hasilnya, header email, atau rujukan tangkapan layar), bukan centang. S3 membalas orang di luar perusahaan secara otomatis, jadi satu baris kosong berarti S3 belum boleh menyala.

**Baris yang sama untuk semua sistem tidak diulang di sini.** Server, HTTPS, mailbox, LLM, data, keamanan, cron, dan backup ada di [`s1-go-live-checklist.md`](s1-go-live-checklist.md) bagian A sampai F. Selesaikan itu lebih dulu.

Keadaan per 15 Desember 2026: hasil fase laptop ada di [`../reports/s3-laptop-resilience.md`](../reports/s3-laptop-resilience.md), lulus dengan syarat. Kolom "Di server" masih kosong semua: itulah pekerjaan go-live.

Tanda: ✅ terbukti di laptop atau oleh tes · ⚠️ sebagian · ❌ butuh server, klien, atau pemilik.

## A. Email

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| A1 | **Alamat leasing terpisah**, bukan alamat plus dari mailbox maintenance. Program email yang mengabaikan Reply-To membuat balasan calon penyewa menjadi permintaan S1 (S3-C12) | `From` email yang diterima calon penyewa adalah alamat leasing; balas dari dua program email, keduanya tiba di S3 | ❌ laptop memakai alamat plus | |
| A2 | SPF, DKIM, dan DMARC lulus untuk alamat itu | Header email yang diterima: `spf=pass dkim=pass dmarc=pass` | ❌ | |
| A3 | Balasan S3 masuk Inbox, bukan Spam, di Gmail dan satu penyedia lain | Dua akun yang belum pernah menerima email dari sistem | ⚠️ hanya akun simulator | |
| A4 | **Pantulan tercatat.** Balasan ke alamat yang tidak ada muncul sebagai `undeliverable` di halaman lead, dan alert `s3_reply_undelivered` menyala | Kirim pertanyaan uji **dari alamat portal terdaftar** dengan Reply-To yang tidak ada (untuk email langsung, S3 menjawab pengirim); log poller `bounce: recorded` | ✅ laptop, 16 Des 2026: pantulan Gmail sungguhan dicatat 20 detik setelah balasan (LD-2026-0068). Diulang di VPS dengan domain sendiri | |
| A5 | Portal iklan klien dikenali, dan alamat calon penyewa diambil dari isi email portal | Satu email nyata dari setiap portal; balasan pergi ke calon penyewa, bukan ke portal | ⚠️ portal simulasi | |

## B. Hukum dan perlakuan setara

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| B1 | **Aturan perlakuan setara ditinjau terhadap hukum negara klien** oleh orang yang berwenang (rules §2, PRD Q7) | Nama, tanggal, dan kesimpulan tertulis | ❌ | |
| B2 | Kalimat balasan otomatis disetujui klien | Teks setiap template dengan persetujuan tertulis | ❌ | |
| B3 | Pasangan perlakuan setara diulang dengan model dan prompt produksi: dua email yang hanya berbeda nama atau keadaan pribadi mendapat balasan yang sama | Laporan pasangan dari simulator, ditinjau orang | ✅ 8 dari 8 ditinjau pemilik | |
| B4 | Masa simpan data calon penyewa disepakati | Surat atau kontrak; `config` S3 | ❌ 90 hari adalah usulan | |

## C. Data dan ambang

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| C1 | Daftar unit tersedia diimpor, dan ada orang yang bertugas mengimpornya lagi minimal seminggu sekali | Keluaran `npm run listings`; nama dan hari; `s3_listings_stale` tidak menyala | ✅ data contoh | |
| C2 | Nomor telepon darurat dan alamat maintenance di config adalah milik klien | `config->>'emergency_phone'` dan `maintenance_redirect_address`; telepon nomornya | ❌ | |
| C3 | Eval S3 lulus dengan pengaturan produksi, dua kali | Perintah di [`../reports/eval-s3-extract-v1.md`](../reports/eval-s3-extract-v1.md), exit 0 dua kali | ✅ dua kali lewat River, 16 Des | |
| C4 | **Ambang keyakinan ditinjau dengan email nyata.** Pertanyaan pendek seperti parkir masuk antrean (keyakinan 0,7 di bawah ambang 0,8) | Sebaran alasan antrean setelah 25 email nyata; keputusan tertulis | ⚠️ dua dari dua masuk antrean, ke arah aman | |

## D. Waktu yang belum terbukti

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| D1 | Poller, worker, dan server hidup 24 jam tanpa henti | `worker_heartbeats` dan log tanpa jeda | ❌ dipersingkat di laptop | |
| D2 | **Kedaluwarsa antrean 24 jam** terjadi sungguhan: `hitl_expired` menyala dan tugas dibuka lagi | Email alert dan `audit_log` | ⚠️ 18 Des: kedaluwarsa terlambat (sistem mati pada jamnya), dibuka lagi dan ditutup `vendor_or_marketing`. Tepat pada jamnya: di server | |
| D3 | Alert malam hari sampai ke orang yang bertugas | Alert sengaja setelah pukul 22.00; waktu terima dicatat | ❌ | |

## E. Orang

| # | Hal | Cara memeriksa | Di laptop | Di server (bukti) |
|---|---|---|---|---|
| E1 | **AC-12: pemilik menjelaskan 17 kasus lagi** (atau 20 kasus baru) hanya dari halaman `/ui/leads` | Lembar kasus terisi. Linimasa sekarang memuat alasan S3, bukan kategori platform | ⚠️ 3 dari 20 | |
| E2 | Staf leasing klien masuk dengan token sendiri dan memutuskan satu email dari antrean tanpa bantuan | Nama di linimasa | ❌ | |
| E3 | Disepakati siapa yang menghubungi lead baru, dan dalam berapa jam | Nama dan jam; alert `s3_lead_uncontacted` memakai batas 4 jam | ❌ | |

## Persetujuan

| | |
|---|---|
| Server | |
| Diperiksa oleh | |
| Tanggal | |
| Tanggal mulai | |
| Baris yang diterima sebagai risiko (dengan alasan) | |
