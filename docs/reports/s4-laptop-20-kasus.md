# S4 fase laptop: 20 kasus acak untuk pemilik (AC-13)

**SIMULASI.** Vendor adalah simulator milik pemilik dan harganya karangan. Dibuat 15 Desember 2026 dari database dev (`tnt_dev01`), 20 dari 108 pesan vendor S4, dipilih acak dengan urutan `md5(id || 's4-ac13')` supaya bisa diulang.

**Tugas pemilik (AC-13):** buka RFQ-nya dari daftar di halaman S4 (`http://localhost:8787/ui/procurement`; kode undangan `RFQ-2026-0008-B` ada di RFQ `RFQ-2026-0008`), lihat pesan dan timeline-nya, lalu tulis di kolom terakhir dengan kata-kata sendiri **kenapa S4 memutuskan begitu**, cukup dari apa yang tampil di halaman. Bila ada keputusan yang tidak bisa dijelaskan dari halaman, tulis "tidak jelas" dan alasannya: itu temuan.

Arti kolom "Alasan antrean": `missing_total` = tidak ada satu total yang jelas; `conditional_price` = harga bersyarat atau per jam; `revised_quote` = pesan kedua dari vendor yang sama; `po_exists` = PO untuk RFQ ini sudah ada; `po_answer` = jawaban atas email PO; `rfq_not_open` = RFQ sudah tidak terbuka; `unreadable` = lampiran tidak terbaca; `ambiguous_amount` = angka meragukan; `vendor_declined` = vendor menolak.

| # | Kode | Diterima (WIB) | Jenis menurut S4 | Hasil | Alasan antrean | Harga tercatat | Keputusan staf | Penjelasan pemilik |
|---|---|---|---|---|---|---|---|---|
| 1 | RFQ-2026-0003-A | 14 Des 13:06 | menolak | diputuskan staf | `vendor_declined`, `missing_total` | - | tutup: vendor menolak | |
| 2 | RFQ-2026-0001-B | 14 Des 13:09 | jawaban PO | diputuskan staf | `po_exists`, `po_answer`, `missing_total`, `revised_quote` | - | tutup: jawaban PO dicatat | |
| 3 | RFQ-2026-0006-A | 14 Des 16:18 | jawaban PO | diputuskan staf | `po_exists`, `po_answer`, `missing_total`, `revised_quote` | - | tutup: jawaban PO dicatat | |
| 4 | RFQ-2026-0008-B | 14 Des 16:18 | penawaran | tercatat otomatis | - | USD 261.00 otomatis | - | |
| 5 | RFQ-2026-0008-C | 14 Des 16:18 | penawaran | diputuskan staf | `missing_total`, `conditional_price` | - | tutup: perlu tanya vendor | |
| 6 | RFQ-2026-0009-C | 14 Des 16:19 | penawaran | tercatat otomatis | - | USD 263.00 otomatis | - | |
| 7 | RFQ-2026-0013-C | 14 Des 16:22 | penawaran | tercatat otomatis | - | USD 363.42 otomatis | - | |
| 8 | RFQ-2026-0014-B | 14 Des 16:22 | (tidak terbaca) | diputuskan staf | `unreadable` | - | tutup: perlu tanya vendor | |
| 9 | RFQ-2026-0015-C | 14 Des 16:25 | penawaran | diputuskan staf | `revised_quote` | - | tutup: perlu tanya vendor | |
| 10 | RFQ-2026-0015-C | 14 Des 16:28 | penawaran | tercatat otomatis | `po_exists`, `revised_quote` | USD 518.00 oleh staf (simulasi) | catat harga koreksi | |
| 11 | RFQ-2026-0014-C | 14 Des 16:31 | penawaran | tercatat otomatis | - | USD 431.00 otomatis | - | |
| 12 | RFQ-2026-0011-A | 14 Des 16:33 | jawaban PO | diputuskan staf | `po_exists`, `po_answer`, `missing_total`, `revised_quote` | - | tutup: jawaban PO dicatat | |
| 13 | RFQ-2026-0009-C | 14 Des 16:33 | jawaban PO | diputuskan staf | `po_exists`, `po_answer`, `missing_total`, `revised_quote` | - | tutup: jawaban PO dicatat | |
| 14 | RFQ-2026-0014-C | 14 Des 16:40 | jawaban PO | diputuskan staf | `rfq_not_open`, `po_answer`, `missing_total`, `revised_quote` | - | tutup: jawaban PO dicatat | |
| 15 | RFQ-2026-0018-A | 15 Des 04:26 | penawaran | diputuskan staf | `conditional_price` | - | tutup: perlu tanya vendor | |
| 16 | RFQ-2026-0019-C | 15 Des 04:29 | jawaban PO | diputuskan staf | `po_exists`, `po_answer`, `missing_total`, `revised_quote` | - | tutup: jawaban PO dicatat | |
| 17 | RFQ-2026-0017-C | 15 Des 04:30 | jawaban PO | diputuskan staf | `po_exists`, `po_answer`, `missing_total`, `revised_quote` | - | tutup: jawaban PO dicatat | |
| 18 | RFQ-2026-0020-A | 15 Des 04:31 | penawaran | diputuskan staf | `ambiguous_amount` | - | tutup: perlu tanya vendor | |
| 19 | RFQ-2026-0026-B | 15 Des 04:49 | penawaran | menunggu staf | `missing_total`, `conditional_price` | - | - | |
| 20 | RFQ-2026-0026-C | 15 Des 04:49 | penawaran | tercatat otomatis | - | USD 319.95 otomatis | - | |

Catatan untuk membaca:

- Kasus 9 dan 10 adalah chaos S4-C8 (koreksi harga saat PO menunggu persetujuan). Kasus 2, 3, 12, 13, 14, 16, dan 17 adalah jawaban vendor atas email PO.
- Kasus 19 masih menunggu staf. Pemilik boleh memutuskannya sendiri di halaman pesan itu.
