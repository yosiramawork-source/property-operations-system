# ADR-0003 — Fase 1a hanya email, masuk lewat polling IMAP

- **Status:** Diterima
- **Tanggal:** 28 Oktober 2026
- **Mengubah:** `systems/s1-maintenance/context/prd.md` §4, `architecture.md` §5

## Konteks

Ruang lingkup awal menyebut WhatsApp Cloud API dan email inbound sebagai dua kanal fase 1 (`prd.md` §4), dan `architecture.md` §5 menyatakan WhatsApp "wajib untuk fase 1".

Dua kenyataan mengubah itu:

1. Belum ada klien. Tidak ada nomor WhatsApp bisnis, tidak ada verifikasi Meta, tidak ada kendali atas domain email klien.
2. WhatsApp Cloud API menuntut akun bisnis terverifikasi, template yang disetujui, dan biaya per percakapan. Email hanya menuntut satu mailbox.

`architecture.md` §5 juga menyarankan menghindari polling IMAP bila webhook provider tersedia. Webhook provider (Mailgun/Postmark) menuntut kendali DNS atas domain klien — yang belum ada.

## Keputusan

- **Fase 1a = email saja.** WhatsApp dipindahkan ke Fase 1b, tidak dibangun, tidak diklaim.
- **Transport masuk: polling IMAP** ke satu mailbox khusus (mis. `maintenance@klien`), interval 30 detik, kredensial di `.env` host.
- **Transport keluar: SMTP** dengan `Message-ID` yang kita buat sendiri, disimpan di `s1_notifications.provider_message_id`.
- **Pesan tidak ditandai `\Seen`.** Ingest mendeduplikasi berdasarkan `Message-ID`; menandai seen sebelum ingest berhasil berisiko menghilangkan permintaan.
- **Bentuk data tidak dikhususkan untuk email**: `events.source`, `s1_requests.channel`, dan `MailSource` adalah antarmuka. Menambah WhatsApp berarti menambah adapter + filter, bukan menulis ulang pipeline.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Webhook provider (Mailgun/Postmark/SendGrid) | Butuh kendali DNS domain klien; belum ada klien |
| Gmail API + OAuth2 | Lebih banyak kode dan consent flow untuk manfaat yang sama pada satu mailbox |
| Membaca inbox pribadi staf | Melanggar pemisahan data dan membuat sistem bergantung pada akun pribadi |
| Menunda sampai WhatsApp siap | Menunda seluruh pembelajaran sampai ada nomor bisnis; email sudah cukup untuk membuktikan alur |

## Konsekuensi

- Latensi masuk sampai 30 detik ikut masuk anggaran AC-5 (target 2 menit). Masih longgar.
- Mailbox yang sama akan diambil berulang kali jika ingest gagal; itu disengaja, dan idempotensi yang menahan duplikasi.
- Kredensial mailbox adalah kredensial klien: hanya di secret host, tidak pernah di repo (`rules.md` §5.1).
- Pesan yang sengaja diabaikan (auto-reply, bulk) akan diambil ulang setiap poll. Untuk volume fase 1a ini dapat diterima; ditinjau bila mailbox melewati beberapa ribu pesan.
  - *Pembaruan 13 November 2026:* poller kini mengingat, di memori proses saja, pesan yang sudah selesai ditangani (ter-ingest, duplikat, atau sengaja dilewati) dan tidak mengunduhnya lagi sampai proses di-restart. Mailbox tetap tidak diubah dan `\Seen` tetap tidak disetel, jadi keputusan di atas tidak berubah; setelah restart semua pesan unseen ditawarkan sekali lagi dan ingest mendeduplikasinya. Pesan yang gagal di-ingest tidak lagi menghentikan pesan di belakangnya.
- Pemicu peninjauan: klien memberi kendali DNS atau nomor WhatsApp bisnis.
