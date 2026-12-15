# Architecture Decision Records

Catatan keputusan arsitektur untuk Operator Platform. Satu keputusan material, satu berkas. Format mengikuti `context/rules.md` §1: konteks, keputusan, alternatif yang ditolak, konsekuensi.

| # | Judul | Status |
|---|---|---|
| [0001](0001-sistem-pertama-maintenance.md) | S1 = Maintenance Request-to-Resolution, dengan slice fase 1 | Diterima |
| [0002](0002-tenant-isolation-sejak-awal.md) | Isolasi tenant sejak awal, deployment single-tenant | Diterima |
| [0003](0003-email-only-fase-1a-imap.md) | Fase 1a hanya email, masuk lewat polling IMAP | Diterima; diperluas oleh 0011 (satu mailbox untuk beberapa sistem) |
| [0004](0004-orkestrasi-outbox-worker.md) | Orkestrasi: outbox + worker di PostgreSQL | Diterima |
| [0005](0005-kanal-hitl-fase-1a.md) | Kanal HITL fase 1a: HTTP internal + curl | Sebagian digantikan oleh 0008 |
| [0006](0006-pilot-berbasis-volume-dan-vps-di-akhir.md) | Pilot berbasis volume, sistem berikutnya boleh dibangun selama pilot, VPS di akhir sistem | Diterima; butir 2–3 diubah oleh 0009 |
| [0007](0007-model-llm-s1-deepseek-flash.md) | Model LLM untuk S1: DeepSeek-V4.1-Flash lewat gateway lokal | Diterima (pengembangan; ditinjau sebelum pilot) |
| [0008](0008-halaman-operator-hitl.md) | Halaman operator untuk HITL (menggantikan bagian "tanpa UI" ADR-0005) | Diterima |
| [0009](0009-pilot-simulasi-di-laptop.md) | Uji ketahanan (beban + chaos) di laptop; pilot simulasi teratur di VPS setelah semua sistem lulus fase laptop | Diterima; direvisi 18 Nov 2026; butir 3 diperjelas oleh 0013 |
| [0010](0010-s2-invoice-matching-fase-1.md) | S2 = Invoice Capture & Work-Order Matching, dengan ruang lingkup fase 1 | Diterima; fase laptop lulus dengan catatan (disetujui 20 Nov 2026) |
| [0011](0011-platform-dua-sistem.md) | Platform untuk dua sistem: alamat masuk per sistem, satu router email, kontrak baca antar sistem | Diterima; diimplementasi 19 Nov 2026; diperluas oleh 0014 dan 0017 |
| [0012](0012-s3-leasing-lead-intake-fase-1.md) | S3 = Leasing Lead Intake & Response, batasnya dengan S1, dan ruang lingkup fase 1 | Diterima (11 Des 2026); belum dibangun |
| [0013](0013-sistem-sebelum-vps-s1-s4.md) | Sistem yang direncanakan sebelum VPS: S1 sampai S4 | Diterima (11 Des 2026); butir 3 diubah oleh 0015 untuk pekerjaan dokumen |
| [0014](0014-platform-sistem-ketiga.md) | Platform untuk sistem ketiga: email keluar bertemplate, Reply-To, kontrak data properti | Diterima (11 Des 2026); butir 1–4 diimplementasi 12 Des 2026; diperluas oleh 0017 |
| [0015](0015-dokumen-s4-selama-fase-laptop-s3.md) | Dokumen S4 boleh ditulis selama fase laptop S3 berjalan | Diterima (13 Des 2026); butir 2 diubah oleh 0018 |
| [0016](0016-s4-permintaan-harga-dan-po-fase-1.md) | S4 = Vendor Quotes & Purchase Orders, batasnya dengan S1 dan S2, dan ruang lingkup fase 1 | Diterima (13 Des 2026); belum dibangun |
| [0017](0017-platform-sistem-keempat.md) | Platform untuk sistem keempat: tabel notifikasi tetap terpisah, kontrak master vendor, pembaca dokumen bersama | Diterima (13 Des 2026); belum diimplementasi; diperluas oleh 0018 |
| [0018](0018-kode-s4-sebelum-milestone-s3.md) | Kode S4 dimulai sebelum milestone S3, dengan aturan keamanan run; email S4 dikirim dari alias `+procurement` (hasil tinjauan terhadap S3) | Diterima (13 Des 2026); rencana S4 disetujui hari yang sama; bagian pantulan di butir 4 diubah oleh 0019 |
| [0019](0019-celah-platform-sebelum-vps.md) | Celah platform sebelum VPS: jadwal coba-ulang ±18 menit, pantulan dikaitkan dengan kiriman, kontrak rusak 503, dan empat kebijakan | Diterima (15 Des 2026) lewat pendelegasian; diimplementasi hari yang sama, termasuk prompt `extract-v4` (eval lulus dua kali) |

ADR tidak diubah setelah diterima. Jika keputusan berubah, buat ADR baru yang menggantikan yang lama, dan tandai yang lama sebagai `Digantikan oleh NNNN`.

## Kapan ADR ditulis

Tulis ADR ketika keputusan:

- mengubah struktur data, kontrak antar komponen, atau bentuk tabel;
- memilih (atau mengganti) teknologi, layanan pihak ketiga, atau provider;
- sengaja **menunda** sesuatu — catat pemicunya agar tidak jadi lupa;
- berlaku untuk lebih dari satu sistem, bukan satu sistem saja.

Bukan ADR: perbaikan bug, penamaan variabel, penyesuaian gaya kode, atau hal yang bisa dibalik dalam hitungan menit tanpa biaya.
