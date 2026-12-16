# Laporan Evaluasi — keempat sistem lewat River AI

> **Tanggal:** 16 Desember 2026, 08.16–08.29 WIB
> **Dasar:** ADR-0007 (riwayat), `docs/plans/laptop-tests-before-vps.md` §2a
> **Hasil gerbang:** ✅ keempat eval **lulus di dua putaran berturut-turut** (exit code 0).

## 1. Kenapa diulang

Semua eval sebelumnya lewat gateway di laptop. Sejak 16 Desember aplikasi memanggil River AI langsung, jalur yang sama dengan yang akan dipakai server. Model, prompt, dataset, dan ambang tidak berubah.

Model: `deepseek-ai/DeepSeek-V4.1-Flash` (yang diminta sama dengan yang menjawab).

## 2. Hasil

| Sistem | Prompt | Kasus | Putaran 1 | Putaran 2 |
|---|---|---|---|---|
| S1 `eval.ts` | `extract-v4` | 23 | kategori 0,957 · urgensi 1,00 · darurat terlewat 0 dari 6 | sama |
| S2 `eval-invoices` | `invoice-extract-v1` | 23 | keenam field 1,00 · gerbang 22/23 · salah cocok diam-diam 0 | sama |
| S3 `eval-leasing` | `leasing-extract-v1` | 35 | jenis 1,00 · gerbang dan template 35/35 · fakta salah 0 · pasangan identik 8/8 | sama |
| S4 `eval-procurement` | `quote-extract-v1` | 28 | jenis 1,00 · gerbang 26/28 · **harga salah tercatat 0** | sama |

Waktu jawab rata-rata 0,9–1,2 detik. S1 mendapat satu jawaban 429 per putaran, yang berhasil setelah dicoba lagi; ketiga sistem lain tidak.

## 3. Batas laju

Di luar eval, gelombang 15 email pada 08.29–08.34 menghasilkan 4 jawaban 429 dari 21 panggilan ("Account request rate limit exceeded for this model"). Tiga email terkena; semuanya tetap selesai, 30 sampai 100 detik lebih lambat (paling banyak dua percobaan ulang). Batas pastinya belum diketahui. Worker mencoba lagi sampai lima kali selama sekitar 18 menit, jadi lonjakan singkat aman; volume yang terus-menerus di atas batas akan berakhir di DLQ.

Yang harus dilakukan sebelum volume nyata: baca batas laju di akun River, lalu bandingkan dengan jam terpadat (S1 C4, S2 C2).

## 4. Batasan

- Semua kasus ditulis pembuat prompt. Tinjauan dengan email nyata tetap wajib (checklist tiap sistem).
- Harga token di ledger masih harga bawaan, bukan harga River (S1 C3).
