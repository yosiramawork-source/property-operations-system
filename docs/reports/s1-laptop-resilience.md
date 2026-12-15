# S1 — Uji ketahanan di laptop (beban + chaos)

> **Status:** fase laptop ditutup 18 November 2026 pukul 20:41 atas keputusan pemilik (batas yang ia tetapkan: 21:30). Hasilnya **lulus dengan catatan**, disetujui pemilik 19 November 2026 (§7). Semua 13 percobaan chaos dijalankan. Run kontinu dipersingkat menjadi sekitar 5 jam; uji 24 jam ke atas pindah ke fase VPS (ADR-0009, riwayat 18 November malam).
> **Dasar:** ADR-0009 (direvisi 18 November), runbook `docs/runbooks/s1-email-operations.md` §8.
> **Label:** semua angka di sini berasal dari **simulasi** (penyewa buatan dan akun Gmail uji), bukan pemakaian klien.

## 1. Lingkungan

- Laptop Windows 11, Docker Desktop (PostgreSQL 16 dev), Node 24.
- Mailbox operator: akun Gmail uji lama dengan `INBOUND_SENDER_ALLOWLIST` (hanya akun penyewa uji dan email pemilik).
- Penyewa: akun Gmail uji kedua (`npm run simulate`), ditambah email buatan khusus untuk percobaan chaos.
- LLM: gateway lokal, `DeepSeek-V4.1-Flash`, temperature 0 (ADR-0007).
- Cara mematikan komponen tanpa mengubah `.env`: variabel lingkungan sementara saat sesi dinyalakan (nilai lingkungan menang atas `.env`), `docker restart|stop|kill`, dan menghentikan proses secara paksa.

## 2. Beban

| Gelombang | Isi | Hasil |
|---|---|---|
| 1 | 30 email, jarak 10 detik (5 menit) | 30/30 diproses; antrean kosong sekitar 1,5 menit setelah email terakhir tiba; panggilan LLM rata-rata 1,5 detik; 0 error, 0 DLQ, 0 work order ganda, 0 balasan ganda |
| 2 | 30 email, jarak 10 detik, dengan "listrik padam" di tengah (C12) | 30/30 diproses setelah dinyalakan ulang; 0 hilang, 0 macet, 0 balasan ganda |

Total permintaan di tenant uji: **102** pada akhir uji beban (target fase laptop: 100) dan **116** saat fase ditutup, termasuk email run kontinu dan C5.

Akurasi menurut `npm run simulate -- report` (90 email simulator):

| Jenis | Kategori tepat | Urgensi tepat | Jalur tepat |
|---|---|---|---|
| emergency | 14/14 | 14/14 | 11/14 |
| routine | 30/30 | 30/30 | 25/30 |
| urgent | 13/16 | 16/16 | 11/16 |
| wrong_unit | 7/7 | 7/7 | 7/7 |
| typo_building | 8/8 | 8/8 | 6/8 |
| duplicate | 7/8 | 8/8 | 7/8 |
| vague, common_area, two_locations | — | 7/7 | 7/7 |

**Urgensi tepat di semua 90 email.** Ketidakcocokan jalur hampir semuanya "masuk antrean manusia, padahal diharapkan otomatis". Penyebab utamanya: 20 dari 31 tugas antrean hari itu adalah `possible_duplicate`. Tidak ada satu pun permintaan uji yang ditutup, dan simulator memakai ulang sekitar 20 templat untuk sekitar 10 unit, sehingga gelombang berikutnya memang mirip permintaan yang masih terbuka dalam 72 jam. Sistemnya benar; harapan simulator tidak tahu riwayat. Ketidakcocokan kategori yang tersisa adalah soal kunci/pintu (§5).

## 3. Katalog chaos

| # | Yang dirusak | Hasil pertama | Setelah perbaikan |
|---|---|---|---|
| C1 | Gateway LLM mati (alamat LLM diarahkan ke port mati) | Lolos: retry 30/60/120 detik, DLQ setelah ±3,5 menit, email alert CRITICAL `dlq_unresolved`, replay berhasil, satu balasan per penyewa. Terjadi juga sungguhan malam hari (§6) | — |
| C2 | Worker dimatikan paksa saat langkah `notify` | Semua run selesai setelah worker hidup lagi, `worker_stale` CRITICAL terkirim. **Temuan:** satu tanda terima terkirim dua kali (SMTP sudah mengirim, catatan di database belum sempat ditulis) | Stop yang wajar (Ctrl+C, deploy, `docker stop`) sekarang menyelesaikan satu run lalu berhenti; `stop_grace_period: 60s` untuk worker. Mati mendadak tepat di jendela SMTP ±1 detik tetap bisa menggandakan satu email (sisa risiko, §5) |
| C3 | `docker restart` database di tengah gelombang | **Gagal:** worker dan poller crash (`57P01`, event `error` tidak ditangani) dan tidak hidup lagi. **Temuan kedua:** poll pertama setelah restart mengunduh ulang ±150 email lama selama 100 detik | Lolos: proses mencatat `db.idle_connection_lost` lalu jalan terus; email ditandai `\Seen` setelah ingest (ADR-0003 diperbarui), restart berikutnya tidak mengunduh ulang |
| C4 | Database mati 5 menit, 3 email datang | Email tidak hilang (tetap belum dibaca, diproses setelah database hidup). **Temuan:** pemeriksaan alert crash saat database mati, jadi tidak ada yang diberi tahu; pesan error kosong (`error=`); worker mencatat error setiap 2 detik (136 baris) | Lolos: alert `database_unreachable` dikirim walaupun database mati; pesan error terbaca (`ECONNREFUSED (...)`); worker menunggu makin lama (2 → 4 → … 60 detik) dan mencatat `worker.recovered` saat pulih |
| C5 | Internet putus (Wi-Fi dimatikan pemilik 20:29–20:39) | Lolos dengan satu temuan: poller hidup terus dan mencatat `ENOTFOUND imap.gmail.com` setiap 30 detik, lalu pulih sendiri 20:39:46; tidak ada yang hang, hilang, atau ganda. Dari 3 email yang masuk tepat sebelum putus, 2 selesai; yang ketiga sudah mengirim tanda terima dan alert darurat, tetapi notifikasi ke coordinator gagal 4 kali (30/60/120 detik) lalu masuk DLQ. **Temuan:** putus lebih lama dari ±3,5 menit membuat pengiriman yang sedang berjalan masuk DLQ | Diproses ulang dengan `npm run dlq`: notifikasi coordinator terkirim sekali, tidak ada yang ganda. Usul jadwal retry lebih panjang di §5 |
| C6 | Sandi mailbox salah | **Lebih buruk dari dugaan:** poller crash (socket IMAP setengah terbuka timeout, event `error` tidak ditangani); sebelum crash pesannya hanya "Command failed"; tidak ada alert | Lolos: poller hidup terus, pesan "Invalid credentials", alert `mailbox_unreachable` dalam ±2 menit, email "resolved" setelah sandi benar, 2 email yang tertahan diproses |
| C7 | Sandi SMTP salah | Lolos: kegagalan auth langsung ke DLQ (tidak berguna diulang), replay setelah pulih, setiap penerima tepat satu email. **Temuan kecil:** pemeriksaan alert crash saat mengirim alert lewat SMTP yang rusak | Lolos: alert tetap tercetak di log, skrip keluar dengan pesan jelas, dicoba lagi 15 menit kemudian |
| C8 | Batch lama dikirim ulang (Message-ID sama) | Lolos: 3/3 dikenali `duplicate`, tidak ada yang baru | — |
| C9 | Teks sama dikirim 3 kali | Lolos: 1 diproses, 2 menjadi `possible_duplicate` | — |
| C10 | Balasan otomatis (`Auto-Submitted`) | Lolos: dilewati `auto_submitted`, tidak ada loop | — |
| C11 | Email aneh | HTML saja, riwayat kutipan panjang, campuran bahasa, isi kosong: lolos. **Temuan:** foto tanpa teks dan subjek → run gagal permanen (DLQ); lampiran 12 MB → **seluruh email dibuang tanpa balasan** | Lolos: foto saja menjadi permintaan dengan keterangan dan penyewa ditanya detailnya; email dengan lampiran besar tetap diproses, lampirannya dicatat tetapi tidak disimpan |
| C12 | "Listrik padam": semua proses dibunuh paksa dan `docker kill` database di tengah gelombang 2 | Lolos: 30/30 diproses setelah dinyalakan, 0 hilang, 0 ganda. Laptop juga benar-benar tidur 14:38–20:01 (§6) | — |
| C13 | Email dibuka orang sebelum poller melihatnya | Sesuai dugaan: email itu terlewat. Ini alasan mailbox harus khusus (ADR-0003) | — |

## 4. Perbaikan (18 November 2026)

| # | Perbaikan | Ditemukan oleh | Tes |
|---|---|---|---|
| 1 | Deteksi duplikat memakai "kemiripan atau keterkandungan" (`descriptionSimilarity`): kirim ulang dengan "Sorry, sending this again… Thanks" kini terdeteksi (skor 0,68 → 1,0) | Gelombang 1 | `domain/__tests__/duplicate.test.ts` |
| 2 | Permintaan darurat yang menunggu keputusan manusia langsung mengirim tanda terima ke penyewa | C1 (alert `emergency_unanswered`) | `subject-and-emergency.test.ts` |
| 3 | Worker berhenti setelah run yang sedang dikerjakan, bukan setelah 20 run; `stop_grace_period: 60s` | C2 | `pipeline-safety.test.ts` |
| 4 | Pool database menangani koneksi yang diputus server | C3 | dibuktikan ulang dengan C3 |
| 5 | Email ditandai `\Seen` setelah ingest (ADR-0003, pembaruan 18 November) | C3 | `imap-source.test.ts` |
| 6 | Alert `database_unreachable` saat database tidak bisa dibaca | C4 | `alert-notify.test.ts` |
| 7 | Pesan error terbaca untuk koneksi ditolak dan kegagalan IMAP | C4, C6 | `errors.test.ts` |
| 8 | Klien IMAP: listener `error` dan koneksi ditutup saat login gagal | C6 | `imap-source.test.ts` |
| 9 | Alert `mailbox_unreachable` dan `poller_stale` (migrasi 010 `mail_poller_status`) | C6 | `metrics.test.ts` |
| 10 | Pemeriksaan alert tidak crash saat SMTP rusak | C7 | dibuktikan ulang dengan C7 |
| 11 | Lampiran di atas `MAX_ATTACHMENT_BYTES` tidak menjatuhkan email | C11 | `filter.test.ts`, `ingest-batch.test.ts` |
| 12 | Email tanpa teks menjadi permintaan dengan keterangan | C11 | `describe-email.test.ts` |
| 13 | `npm run dlq`: daftar, replay, dan tutup DLQ tanpa SQL, dicatat di `audit_log` | Replay manual empat kali selama chaos | `pipeline-safety.test.ts` |
| 14 | Worker menunggu makin lama setelah tick gagal dan mencatat saat pulih | C4 (136 baris log) | `pipeline-safety.test.ts` |

Pendukung: pemeriksaan alert pertama di `npm run session` menunggu 2 menit supaya poller sempat melapor. `npm run verify`: **237/237** setelah semua perbaikan.

## 5. Sisa risiko dan keputusan yang dibutuhkan

| Hal | Status | Usul |
|---|---|---|
| Email ganda bila worker mati mendadak tepat saat SMTP mengirim (±1 detik) | Diterima sementara | Kedua salinan memakai Message-ID yang sama. Perbaikan penuh: memeriksa folder Sent lewat IMAP sebelum mengirim ulang; ditunda sampai fase VPS |
| Masalah kunci/pintu tidak punya kategori yang jelas (model memilih `structural`/`safety`, confidence rendah → antrean manusia) | **Selesai 15 Des 2026** | Kategori `other` lewat satu kalimat di prompt `extract-v4` (ADR-0019 butir 6), dipakai pipeline setelah eval lulus dua kali: kategori 0,957, kasus kunci 4 dari 4 (`eval-extract-v4.md`) |
| Kata kunci darurat "bocor" dan "asap" membuat "AC bocor" dan email berbahasa Inggris dengan "ASAP" menjadi `emergency` | **Selesai 15 Des 2026** (ADR-0019 butir 5, pendelegasian tertulis pemilik) | Satu pengecualian sempit per kata: "ASAP" di teks yang jelas berbahasa Inggris tidak dihitung; AC yang bocor tanpa tanda bahaya menjadi minimal `urgent`. Semua kalimat lain tetap darurat. Tes: `domain/__tests__/urgency.test.ts` |
| Gateway LLM tidak hidup lagi setelah laptop tidur (§6) | Khusus laptop | Di VPS gateway dijalankan sebagai layanan, atau API provider dipakai langsung (ADR-0007) |
| Putus jaringan lebih dari ±3,5 menit memindahkan pengiriman yang sedang berjalan ke DLQ (C5); harus di-replay manual | **Selesai 15 Des 2026** (ADR-0019 butir 1) | Jadwal sekarang 30 detik, 1, 2, 5, 10 menit (±18 menit), lalu DLQ. Tes: `orchestration/__tests__/retry-schedule.test.ts`. Belum diulang dengan internet yang benar-benar diputus |
| Permintaan darurat yang ditolak atau digabung sebagai duplikat tanpa balasan tetap dihitung `emergency_unanswered` | Kecil | Sejak perbaikan 2, darurat yang menunggu sudah dibalas sebelum diputuskan, jadi kasus ini hanya untuk data lama |

## 6. Run kontinu (runbook §8.3)

| Bagian | Waktu | Yang terjadi |
|---|---|---|
| 1 | 18 Nov 09:55–14:26 | Satu email penyewa setiap 30 menit. 0 error, 0 macet, 0 DLQ, 0 balasan ganda. Pemilik meng-approve MR-2026-0031 lewat `/ui` pukul ±13:55 dan alert `emergency_unanswered` mengirim email "resolved" |
| — | 14:26–20:01 | Sesi berhenti dari luar sekitar 14:26 (jendela ditutup atau Docker Desktop berhenti), lalu laptop dicabut dari listrik dan tidur 14:38–20:01. Sesi tidak pernah crash sendiri; log berhenti tanpa error |
| 2 | 18 Nov 20:15–20:41 | Dinyalakan ulang di dua jendela. **Kejadian nyata:** gateway LLM tidak hidup lagi setelah laptop bangun. Email pertama (20:16) dicoba 3 kali lalu masuk DLQ, sesuai desain. Setelah pemilik menyalakan gateway, `npm run dlq -- replay all` memprosesnya: selesai, penyewa dibalas, item DLQ tertutup otomatis, tindakan tercatat di `audit_log`. Lalu C5 (§3). Dihentikan 20:41 |

Yang **belum** terbukti secara langsung di laptop dan pindah ke fase VPS: uptime 24 jam ke atas, kedaluwarsa tugas antrean 24 jam saat berjalan (sudah dibuktikan oleh tes `HITL: an expired task escalates the run instead of hanging`), dan alert saat tidak ada yang menonton di malam hari.

## 7. Keputusan milestone fase laptop S1

**Keputusan: lulus dengan catatan.** Diusulkan 18 November, disetujui pemilik 19 November 2026. Volume tercapai (116 permintaan), semua 13 percobaan chaos dijalankan dan lolos setelah perbaikan, dan setiap kegagalan yang ditemukan sudah diperbaiki dan diuji ulang atau dicatat sebagai sisa risiko. Sepanjang hari: 0 permintaan hilang, 0 work order ganda, 0 run macet. Satu-satunya email ganda adalah tanda terima pada C2 (worker dibunuh tepat saat SMTP mengirim; sisa risiko §5). Catatannya:

1. Dua keputusan kebijakan (§5: kategori kunci/pintu, kata kunci "bocor"/"asap") diambil sebelum pilot di VPS. *(15 Des 2026: selesai, ADR-0019; prompt `extract-v4` lulus eval dan dipakai.)*
2. Jadwal retry untuk putus jaringan diperpanjang sebelum fase VPS (§5, temuan C5). *(15 Des 2026: selesai, ADR-0019.)*
3. Run kontinu 24 jam ke atas, kedaluwarsa antrean secara langsung, dan alert malam diulang di fase VPS (ADR-0009, riwayat 18 November malam).

Milestone penuh S1 (T-F3) tetap setelah pilot simulasi teratur di VPS.
