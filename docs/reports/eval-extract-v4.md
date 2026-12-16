# Laporan Evaluasi Ekstraksi — `extract-v4` (kunci dan pintu)

> **Tanggal:** 15 Desember 2026
> **Dasar:** ADR-0019 butir 6, `docs/plans/platform-gaps-before-vps.md` §6
> **Hasil gerbang:** ✅ **lulus di dua putaran berturut-turut** (exit code 0). Pipeline S1 memakai `extract-v4` sejak hari ini.
> **Laporan sebelumnya:** [`eval-extract-v3.md`](eval-extract-v3.md)

## 1. Yang berubah

| Perubahan | Berkas | Alasan |
|---|---|---|
| Satu kalimat di prompt: masalah kunci, gembok, atau terkunci di luar adalah `other` | `prompts/extract-v4.ts` | Model berpindah-pindah antara `safety`, `structural`, dan `other` (`s1-laptop-resilience.md` §5) |
| Golden dataset versi 3: tiga kasus kunci baru (`lost-key`, `stiff-lock`, `broken-key-id`), total 23 kasus | `fixtures/golden/cases.json` | Satu kasus kunci (`locked-out`) terlalu sedikit untuk mengukur kalimat itu |

Skema, aturan kata kunci, prompt user, dan prompt repair tidak berubah.

## 2. Hasil

Model yang menjawab: `deepseek-ai/DeepSeek-V4.1-Flash`, `temperature 0`, timeout 30 detik. `extract-v3` diukur ulang di dataset yang sama supaya angkanya bisa dibandingkan.

| | v3, 12:00 UTC | v3, 12:00 UTC (kedua) | **v4, 11:55 UTC** | **v4, 11:56 UTC** | Gerbang |
|---|---|---|---|---|---|
| `issue_category` | 0,826 ❌ | 0,783 ❌ | **0,957** | **0,957** | ≥ 0,85 |
| `urgency` | 1,00 | 1,00 | **1,00** | **1,00** | ≥ 0,95 |
| `property_reference` | 0,957 | 0,957 | 0,957 | 0,957 | — |
| `unit_reference` | 0,957 | 0,957 | 0,957 | 0,957 | — |
| Emergency tertangkap | 6/6 | 6/6 | 6/6 | 6/6 | semua |
| Kasus kunci benar | 1 dari 4 | 0 dari 4 | **4 dari 4** | **4 dari 4** | — |
| Keyakinan kategori kasus kunci | 0,6–0,9 | 0,6–0,7 | 0,9 | 0,9 | ambang 0,70 |
| Retry karena penyedia | 1 | 0 | 0 | 0 | — |
| Latensi rata-rata (maks) | 1,2 s (1,7 s) | 1,1 s (1,7 s) | 1,1 s (2,0 s) | 1,0 s (1,4 s) | — |
| Token input / output | 59.684 / 2.865 | 59.684 / 2.869 | 60.121 / 2.867 | 60.121 / 2.865 | — |

`extract-v3` gagal gerbang di dataset ini karena tiga dari 23 kasusnya sengaja menguji hal yang belum pernah dijelaskan kepadanya. Itu bukan penurunan; di dataset versi 2 hasilnya tetap 0,85–0,90.

### Kasus gagal `extract-v4` (identik di kedua putaran)

| Kasus | Field | Diharapkan | Didapat | Akibat di pipeline |
|---|---|---|---|---|
| heater-error | issue_category | appliance | plumbing | Sama dengan v1–v3: kategori salah, work order tetap dibuat |
| two-properties | property_reference, unit_reference | null | Harbour View Apartments, 4B | Tidak ada: aturan `multiple_locations` mengirimnya ke manusia |

## 3. Analisis

- **Yang diperbaiki lebih dari sekadar antrean.** Di putaran v3 kedua, `broken-key-id` dijawab `safety` dengan keyakinan 0,7. Itu tepat di ambang, jadi pipeline akan menerimanya sebagai kategori yang salah tanpa bertanya.
- **Tidak ada kasus lain yang bergeser.** Kegagalan v4 adalah himpunan bagian dari kegagalan v3.
- **Konsekuensi:** keluhan kunci yang menyebut unit dengan jelas sekarang diproses tanpa menunggu coordinator. Urgensinya tidak berubah: terkunci di luar tetap `urgent`.

## 4. Batasan

- Empat kasus kunci ditulis pembuat prompt yang sama. Tinjauan wajib setelah 100 permintaan nyata tetap berlaku (S1 `design.md` §6, D1).
- Angka di atas lewat gateway laptop. Diulang dua kali lewat River, penyedia yang akan dipakai server, pada 16 Desember dengan hasil yang sama: [`eval-river-2026-12-16.md`](eval-river-2026-12-16.md).
