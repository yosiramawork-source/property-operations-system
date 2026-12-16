# Rencana — uji laptop terakhir sebelum VPS (15–18 Desember 2026)

> **Keputusan pemilik, 15 Desember 2026 sekitar 18.50 WIB (chat):** "aku ingin semua pengujian di jalankan di laptop, kamis malam sudah selesai, sisanya tinggal jalankan di vps nanti". Jadwal di bawah adalah usulan agent yang ditunjukkan di chat yang sama; jawaban "Ya, kerjakan" menyetujui perbaikan kodenya. Uji yang mengirim email sungguhan dimintakan izin sendiri sebelum dijalankan. Keputusan ini membatalkan bagian "pindah ke fase VPS" untuk run 24 jam, kedaluwarsa antrean langsung, dan alert malam hari (riwayat ADR-0009, 18 November sampai 14 Desember).
> **Bahasa status:** belum · berjalan · lulus · gagal. Kolom hasil diisi dengan bukti, bukan centang.

## 1. Jadwal

| Waktu (WIB) | Sistem | Isi |
|---|---|---|
| Selasa 15 Des malam – Rabu 15.50 | Menyala | U1, U2, U3a; kode perbaikan digabung |
| **Rabu 16 Des 15.50 – 16.10** | **Mati** | U4: melewati jam pengingat 15.59. Versi baru dipasang saat mati |
| Rabu 16.10 – Kamis 17.00 | Menyala terus | U3b, U5, U6 |
| Kamis 17 Des malam | Menyala | U7, U8 |
| Jumat 18 Des 04.50 | Menyala | U3c |

Selama menyala: aplikasi Claude dan jendela terminalnya terbuka, charger terpasang, gateway LLM hidup.

## 2. Yang diuji

| # | Uji | Cara | Lulus bila | Hasil |
|---|---|---|---|---|
| U1 | Pantulan email sungguhan, S1, S3, dan S4 | Alamat di `operator-platform.test` (tidak pernah ada, jadi tidak sampai ke siapa pun). S3: email portal dengan Reply-To itu. S4: permintaan harga ke satu vendor uji beralamat itu. S1: pengirimnya sendiri harus beralamat itu dan masuk `INBOUND_SENDER_ALLOWLIST`, jadi dijalankan setelah sistem dinyalakan ulang Rabu | Log poller `bounce: recorded`; baris kiriman `undeliverable`; terlihat di linimasa; alert yang sesuai menyala | belum |
| U2 | Alert malam hari | Pantulan S4 dikirim setelah pukul 22.00. Bukan S3: `s3_reply_undelivered` sudah menyala sejak sebelumnya, jadi tidak mengirim email baru | Email alert diterima sebelum pagi; jam terima dicatat | belum |
| U3a | Kedaluwarsa tugas S1, 24 jam | Empat tugas S1 terbuka, jatuh tempo Rabu 04.26–04.38. Tidak disentuh | Run menjadi `EXPIRED` dalam beberapa menit; satu dibuka lagi dengan `npm run hitl -- reopen` lalu diputuskan | belum |
| U3b | Kedaluwarsa tugas S3, 24 jam | Satu email yang pasti masuk antrean, dikirim Rabu sekitar 16.15 | Sama seperti U3a, Kamis sekitar 16.15 | belum |
| U3c | Kedaluwarsa tugas S4, 72 jam | Lima tugas S4 terbuka, jatuh tempo Jumat 04.50. Paling sedikit satu dibiarkan | Sama seperti U3a | belum |
| U4 | RFQ 72 jam (S4 AC-6): pengingat terlambat | Sistem mati melewati Rabu 15.59, hidup lagi 16.10 | Tepat satu pengingat per vendor untuk RFQ-2026-0004 | belum |
| U5 | Run 24 jam, keempat sistem | Sekitar satu email per jam, bergantian S1–S4 | 0 pesan tertinggal, 0 DLQ, 0 email ganda, heartbeat tanpa jeda | belum |
| U6 | RFQ 72 jam: batas waktu | Sesudah Kamis 15.59 | Batas terlihat di halaman; alert batas lewat; dicatat di `docs/reports/s4-laptop-resilience.md` §6 | belum |
| U7 | Internet benar-benar putus ±10 menit | Wi-Fi dimatikan saat ada email yang sedang dikirim | Pulih sendiri; **tidak ada** yang masuk DLQ (dulu masuk, S1-C5) | belum |
| U8 | Gladi VPS terakhir, keempat sistem, kode final | `docker-compose.prod.yml` + `docker-compose.local.yml`, proyek Docker terpisah, model sungguhan dari dalam container, termasuk satu invoice S2 | Semua sistem memproses satu item; backup dan restore cocok | belum |
| U9 | Prompt `extract-v4` di pipeline | Satu email uji tentang kunci, setelah versi baru dipasang | Kategori `other`, tanpa antrean karena kategori | belum |

**Bukti awal U1, 15 Desember 19.28 WIB (hanya membaca):** pantulan Gmail sungguhan dari uji S3-C3d (13 Desember) dibaca oleh kode baru sebagai gagal permanen (`5.1.2`). Message-ID dan penerimanya sama persis dengan baris `s3_notifications` yang masih `sent`. Pantulan itu sudah diproses versi lama, jadi barisnya tidak berubah.

**Tidak muat sebelum Jumat:** kedaluwarsa tugas S2 (7 hari). Dibuktikan tes otomatis, dan sekali secara langsung di VPS (checklist S2 D2).

**Catatan jalannya uji:**

- **15 Desember 20.23 WIB:** laptop dimatikan, dan dinyalakan lagi 16 Desember 07.41. Sistem menyala lagi 07.46, langsung dengan versi baru (`50c9819`), jadi pemasangan Rabu sore tidak perlu lagi. Jeda 15.50–16.10 tetap dilakukan untuk U4.
- **U3a belum terbukti:** keempat tugas S1 jatuh tempo 04.26–04.38 saat laptop mati. Keempatnya menjadi `EXPIRED` segera setelah sistem menyala, jadi sekali lagi terlambat dan bukan langsung. Diulang dengan tugas S1 baru yang dibuat Rabu, jatuh tempo Kamis.
- U1 dan U2 bergeser ke Rabu: S3 setelah gateway LLM hidup, S4 setelah pukul 22.00, S1 setelah daftar pengirim diubah.
- **U1 bagian S3 lulus, 16 Desember 07.48 WIB.** Balasan `lead_ack_listing` untuk LD-2026-0068 terkirim 07.48.06; pantulan Gmail (`5.1.2`) dicatat 07.48.26: log poller `bounce: recorded`, baris `s3ntf_01M9Y5457FQBA8Z7GK620GA685` menjadi `undeliverable`, linimasa lead `notification_skipped: bounced`.
- **Pengamatan, bukan galat:** email uji S1 (MR-2026-0198) berbunyi "No sparks, no smell". Model menjawab `routine`, tetapi kata kunci `sparks` menaikkannya menjadi `emergency`. Aturan kata kunci memang tidak membaca "no"; arahnya aman, dan mengubahnya adalah keputusan pemilik. Akibatnya MR itu tidak bisa dipakai untuk permintaan harga S4, jadi perlu satu laporan lain yang tidak darurat.

**Batas email** (ADR-0009 butir 4): paling banyak 30 email per gelombang, berjarak minimal 10 detik.

## 3. Yang dikerjakan pemilik

1. Satu balasan vendor tulisan tangan untuk RFQ-2026-0028, **sebelum Kamis 17 Desember 04.54** (batas RFQ itu).
2. Lembar 20 kasus S4 ([`../reports/s4-laptop-20-kasus.md`](../reports/s4-laptop-20-kasus.md)) dan 17 kasus S3 (checklist S3 E1).
3. Keputusan milestone S4, setelah U6.

## 4. Yang hanya bisa dibuktikan di VPS

Rinciannya di keempat checklist go-live. Ringkasnya:

- domain, sertifikat publik, port dari luar, pemantau luar, dan salinan backup di tempat lain;
- SPF, DKIM, DMARC, dan apakah email dari domain sendiri masuk Spam;
- sambungan LLM: gateway sekarang berjalan di laptop, jadi server butuh jalurnya sendiri, dan keempat eval diulang dua kali di sana;
- pilot simulasi minimal 14 hari kalender (ADR-0009 butir 1);
- semua yang butuh klien: persetujuan ambang, data nyata, tinjauan hukum.
