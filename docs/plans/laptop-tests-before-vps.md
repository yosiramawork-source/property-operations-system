# Rencana — uji laptop terakhir sebelum VPS (15–18 Desember 2026)

> **Keputusan pemilik, 15 Desember 2026 sekitar 18.50 WIB (chat):** "aku ingin semua pengujian di jalankan di laptop, kamis malam sudah selesai, sisanya tinggal jalankan di vps nanti". Jadwal di bawah adalah usulan agent yang ditunjukkan di chat yang sama; jawaban "Ya, kerjakan" menyetujui perbaikan kodenya. Uji yang mengirim email sungguhan dimintakan izin sendiri sebelum dijalankan. Keputusan ini membatalkan bagian "pindah ke fase VPS" untuk run 24 jam, kedaluwarsa antrean langsung, dan alert malam hari (riwayat ADR-0009, 18 November sampai 14 Desember).
> **Bahasa status:** belum · berjalan · lulus · gagal. Kolom hasil diisi dengan bukti, bukan centang.

> **Dipersingkat, 16 Desember 2026 sekitar 08.15 WIB (chat):** pemilik bertanya apakah laptop harus menyala seharian, lalu menulis "untuk uji hari ini atur sampai jam 2 siang saja". Uji yang butuh laptop menyala semalaman (U2, U3c, U5) pindah ke fase VPS; yang lain tetap di laptop.

## 1. Jadwal

| Waktu (WIB) | Sistem | Isi |
|---|---|---|
| Rabu 16 Des 07.46 – 14.00 | Menyala | U1, U7, U8, U9, gelombang keempat sistem, eval lewat River |
| Rabu 16 Des 13.47 | Menyala | Satu email S1 dan satu email S3 masuk antrean, jatuh tempo Kamis 13.47.21 dan 13.47.55 |
| **Rabu 13.48 – Kamis 13.35** | **Mati** | U4: melewati jam pengingat 15.59 |
| Kamis 17 Des **13.35** – 16.15 | Menyala | U4 (segera setelah menyala), U3a dan U3b (13.47), U6 (15.59). Menyala 13.35 dan bukan 13.45, supaya kedua tugas jatuh tempo saat sistem sudah berjalan |

Selama menyala: aplikasi Claude dan jendela terminalnya terbuka, charger terpasang. Sejak 16 Desember 08.17 aplikasi memanggil penyedia LLM (River) langsung, jadi gateway di laptop tidak dipakai lagi (ADR-0007, riwayat).

## 2. Yang diuji

| # | Uji | Cara | Lulus bila | Hasil |
|---|---|---|---|---|
| U1 | Pantulan email sungguhan, S1, S3, dan S4 | Alamat di `operator-platform.test` (tidak pernah ada, jadi tidak sampai ke siapa pun). S3: email portal dengan Reply-To itu. S4: permintaan harga ke satu vendor uji beralamat itu. S1: pengirimnya sendiri harus beralamat itu dan masuk `INBOUND_SENDER_ALLOWLIST`, jadi dijalankan setelah sistem dinyalakan ulang Rabu | Log poller `bounce: recorded`; baris kiriman `undeliverable`; terlihat di linimasa; alert yang sesuai menyala | **lulus** 16 Des: S3 07.48, S1 08.22, S4 08.23. Dicatat 16–20 detik setelah email dikirim; ketiga alert terkirim lewat email |
| U2 | Alert malam hari | Pantulan S4 dikirim setelah pukul 22.00. Bukan S3: `s3_reply_undelivered` sudah menyala sejak sebelumnya, jadi tidak mengirim email baru | Email alert diterima sebelum pagi; jam terima dicatat | **pindah ke VPS** (S2 D3, S3 D3). Pengiriman email alert siang hari terbukti di U1 |
| U3a | Kedaluwarsa tugas S1, 24 jam | Empat tugas S1 terbuka, jatuh tempo Rabu 04.26–04.38. Tidak disentuh | Run menjadi `EXPIRED` dalam beberapa menit; satu dibuka lagi dengan `npm run hitl -- reopen` lalu diputuskan | **berjalan**: MR-2026-0205, `hitl_01M9YSP1H5KW0G91XW1TN1102D`, jatuh tempo Kamis 13.47.21 |
| U3b | Kedaluwarsa tugas S3, 24 jam | Satu email yang pasti masuk antrean, dikirim Rabu 13.47 | Sama seperti U3a, Kamis 13.47 | **berjalan**: `hitl_01M9YSQ2CR10BZYGEXHNR4PWD7` (`not_rental`), jatuh tempo Kamis 13.47.55 |
| U3c | Kedaluwarsa tugas S4, 72 jam | Lima tugas S4 terbuka, jatuh tempo Jumat 04.50. Paling sedikit satu dibiarkan | Sama seperti U3a | **pindah ke VPS** (S4 E3): sistem mati pada jam itu |
| U4 | RFQ 72 jam (S4 AC-6): pengingat terlambat | Sistem mati melewati Rabu 15.59, hidup lagi Kamis 13.35 | Tepat satu pengingat per vendor untuk RFQ-2026-0004 | Kamis |
| U5 | Run 24 jam, keempat sistem | Sekitar satu email per jam, bergantian S1–S4 | 0 pesan tertinggal, 0 DLQ, 0 email ganda, heartbeat tanpa jeda | **pindah ke VPS**. Gantinya gelombang singkat keempat sistem bersamaan (§2a): 15 email, 0 tertinggal, 0 DLQ |
| U6 | RFQ 72 jam: batas waktu | Sesudah Kamis 15.59 | Batas terlihat di halaman; alert batas lewat; dicatat di `docs/reports/s4-laptop-resilience.md` §6 | Kamis |
| U7 | Internet benar-benar putus ±10 menit | Wi-Fi dimatikan saat ada email yang sedang dikirim | Pulih sendiri; **tidak ada** yang masuk DLQ (dulu masuk, S1-C5) | **lulus** 16 Des 10.40–11.01: putus 10,6 menit, 0 DLQ (§2a) |
| U8 | Gladi VPS terakhir, keempat sistem, kode final | `docker-compose.prod.yml` + `docker-compose.local.yml`, proyek Docker terpisah, model sungguhan dari dalam container, termasuk satu invoice S2 | Semua sistem memproses satu item; backup dan restore cocok | **lulus** 16 Des 08.25–08.28 (§2a) |
| U9 | Prompt `extract-v4` di pipeline | Satu email uji tentang kunci, setelah versi baru dipasang | Kategori `other`, tanpa antrean karena kategori | **lulus** 16 Des 08.17: MR-2026-0199, `other`, `urgent`, langsung menjadi work order |

**Bukti awal U1, 15 Desember 19.28 WIB (hanya membaca):** pantulan Gmail sungguhan dari uji S3-C3d (13 Desember) dibaca oleh kode baru sebagai gagal permanen (`5.1.2`). Message-ID dan penerimanya sama persis dengan baris `s3_notifications` yang masih `sent`. Pantulan itu sudah diproses versi lama, jadi barisnya tidak berubah.

**Tidak muat di laptop:** kedaluwarsa tugas S2 (7 hari). Dibuktikan tes otomatis, dan sekali secara langsung di VPS (checklist S2 D2). Tugas S2 yang dibuat di gladi (U8) dan di gelombang hari ini benar berumur 7 hari.

## 2a. Rincian hasil 16 Desember

- **U1.** S1: MR-2026-0200, balasan 08.22.37, pantulan dicatat 08.22.53. S3: LD-2026-0068, 07.48.06 → 07.48.26. S4: RFQ-2026-0029-A, 08.23.10 → 08.23.27. Alert baru `s1_reporter_unreachable` dan `s4_vendor_unreachable` terkirim lewat email; `s3_reply_undelivered` sudah menyala dan isinya diperbarui. RFQ-2026-0029 dibatalkan setelah uji.
- **U7.** Wi-Fi mati 10.40.48–10.51.27. Saat putus, satu balasan S1 (MR-2026-0202) dan satu permintaan harga S4 ke tiga vendor (RFQ-2026-0031) diminta kirim. Keduanya dicoba ulang lima kali dan terkirim pada percobaan terakhir, 11.00.14 dan 11.01.35, tanpa campur tangan dan tanpa email ganda. Poller mencoba tiap 30 detik dan pulih sendiri. **Batasnya:** percobaan ulang habis setelah sekitar 18 menit. Internet yang putus lebih lama dari itu membuat email yang sedang dikirim masuk DLQ, alert menyala, dan staf mengirimnya ulang dari DLQ; email masuk tidak hilang karena tetap ada di mailbox.
- **U8.** Proyek Docker `gladi`, kode `50c9819`, model sungguhan (River) dipanggil dari dalam container. 18 migrasi; S1 work order dibuat; S3 dibalas; invoice S2 dibaca benar (USD 198,00) dan ditahan dengan alasan yang benar (`work_not_completed`, `vendor_mismatch`), tugasnya berumur 168 jam; penawaran S4 USD 420,00 tercatat, PO disetujui dan terkirim. HTTP dialihkan ke HTTPS; poller pulih setelah dinyalakan ulang; pemeriksaan restore lulus untuk 48 tabel; 0 alert, 0 DLQ. Semuanya dihapus lagi setelah uji.
- **Gelombang keempat sistem**, 08.29–08.34: 4 email S1, 4 invoice S2, 4 email S3, dan 3 balasan vendor S4 ke RFQ-2026-0030. Semua diproses: 4 selesai sendiri, 11 masuk antrean dengan alasan yang benar, 0 hilang, 0 DLQ. Tiga dari empat invoice S2 bertanda `possible_duplicate` karena simulator memakai vendor dan nominal yang sama berulang kali.
- **Eval lewat River**, masing-masing dua putaran, semua exit 0: lihat [`../reports/eval-river-2026-12-16.md`](../reports/eval-river-2026-12-16.md).
- **Temuan: batas laju River rendah.** Dalam gelombang itu 4 dari 21 panggilan LLM dijawab 429 ("Account request rate limit exceeded for this model"). Tiga email terkena: dua selesai pada percobaan ulang pertama (sekitar 30 detik) dan satu pada yang kedua (100 detik), jadi akibatnya hanya penundaan. Angka batasnya belum diketahui. Harus dicek di akun River sebelum volume nyata (S1 C4, S2 C2).

**Catatan jalannya uji:**

- **15 Desember 20.23 WIB:** laptop dimatikan, dan dinyalakan lagi 16 Desember 07.41. Sistem menyala lagi 07.46, langsung dengan versi baru (`50c9819`), jadi pemasangan Rabu sore tidak perlu lagi. Jeda 15.50–16.10 tetap dilakukan untuk U4.
- **U3a belum terbukti:** keempat tugas S1 jatuh tempo 04.26–04.38 saat laptop mati. Keempatnya menjadi `EXPIRED` segera setelah sistem menyala, jadi sekali lagi terlambat dan bukan langsung. Diulang dengan tugas S1 baru yang dibuat Rabu, jatuh tempo Kamis.
- U1 dan U2 bergeser ke Rabu. Pengirim `.test` untuk S1 diizinkan hanya untuk proses hari itu; `.env` tidak diubah.
- **U1 bagian S3 lulus, 16 Desember 07.48 WIB.** Balasan `lead_ack_listing` untuk LD-2026-0068 terkirim 07.48.06; pantulan Gmail (`5.1.2`) dicatat 07.48.26: log poller `bounce: recorded`, baris `s3ntf_01M9Y5457FQBA8Z7GK620GA685` menjadi `undeliverable`, linimasa lead `notification_skipped: bounced`.
- **Pengamatan, bukan galat:** email uji S1 (MR-2026-0198) berbunyi "No sparks, no smell". Model menjawab `routine`, tetapi kata kunci `sparks` menaikkannya menjadi `emergency`. Aturan kata kunci memang tidak membaca "no"; arahnya aman, dan mengubahnya adalah keputusan pemilik. Akibatnya MR itu tidak bisa dipakai untuk permintaan harga S4, jadi perlu satu laporan lain yang tidak darurat.

- **Sistem dihentikan 16 Desember 13.48 WIB**, atas permintaan pemilik. Tidak ada yang sedang dikerjakan atau dicoba ulang saat berhenti; hanya empat pengingat S4 yang menunggu jamnya, yang pertama Rabu 15.59 (RFQ-2026-0004).
- **Kamis sistem memakai kode baru** (`dc872d8`: baris pengantar kutipan Gmail). Kode pengingat dan kedaluwarsa tidak berubah.

**Batas email** (ADR-0009 butir 4): paling banyak 30 email per gelombang, berjarak minimal 10 detik.

## 3. Yang dikerjakan pemilik

1. ~~Satu balasan vendor tulisan tangan untuk RFQ-2026-0028.~~ **Selesai 16 Desember 11.20**, dan menemukan satu kekurangan: laporan ketahanan S4 §3 dan §9 no. 14.
2. Lembar 20 kasus S4 ([`../reports/s4-laptop-20-kasus.md`](../reports/s4-laptop-20-kasus.md)) dan 17 kasus S3 (checklist S3 E1).
3. Keputusan milestone S4, setelah U6.

## 4. Yang hanya bisa dibuktikan di VPS

Rinciannya di keempat checklist go-live. Ringkasnya:

- domain, sertifikat publik, port dari luar, pemantau luar, dan salinan backup di tempat lain;
- SPF, DKIM, DMARC, dan apakah email dari domain sendiri masuk Spam;
- sambungan LLM dari server: alamatnya sama dengan laptop (River langsung), jadi cukup satu kali pemeriksaan. Batas laju dan harga token River dicek lebih dulu;
- run 24 jam tanpa henti, alert setelah pukul 22.00, dan kedaluwarsa tugas S4 (72 jam), dipindah ke sini 16 Desember;
- pilot simulasi minimal 14 hari kalender (ADR-0009 butir 1);
- semua yang butuh klien: persetujuan ambang, data nyata, tinjauan hukum.
