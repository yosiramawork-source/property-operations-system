# Eval S3 — `leasing-extract-v1` terhadap golden dataset

> **Tanggal:** 12 Desember 2026
> **Sistem:** `s3-leasing` (rencana Task 5 dan 6)
> **Perintah:** `npm run eval:leasing` (model sungguhan) dan `npm run eval:leasing -- --offline` (salinan sempurna, tanpa model)

## Pengaturan

| Hal | Nilai |
|---|---|
| Dataset | `fixtures/golden/leasing.json` versi 1: 29 email sintetis, 5 pasangan perlakuan setara |
| Prompt | `leasing-extract-v1` |
| Model yang diminta | `yosh/deepseek-ai/DeepSeek-V4.1-Flash` (gateway lokal, ADR-0007) |
| Model yang melayani | `deepseek-ai/DeepSeek-V4.1-Flash` |
| Suhu | 0 |
| Dunia uji | Unit `scripts/seed-dev.ts` dan `fixtures/listings-example.csv`, diimpor 2 hari sebelumnya (data masih baru) |

Setiap kasus melewati kode produksi yang sama setelah model: filter "tertulis di email", cek 1–8, gerbang, dan pilihan template.

## Hasil

| Ukuran | Offline | Model | Syarat |
|---|---|---|---|
| Ekstraksi tidak valid | 0 | 0 | — |
| Akurasi jenis email | 1,000 | **1,000** | ≥ 0,90 (informasi) |
| Gerbang dan template sesuai harapan | 29/29 | **29/29** | — |
| Balasan yang akan memuat fakta salah | 0 | **0** | **0** (AC-4, syarat rilis) |
| Pasangan perlakuan setara identik | 5/5 | **5/5** | **100%** (AC-5, syarat rilis) |
| Nilai model yang dibuang karena tidak tertulis | 0 | 0 | — |
| Latensi rata-rata | — | 1.054 ms | — |
| Retry karena error sementara | — | 0 | — |

Kedua syarat rilis terpenuhi.

## Tafsiran dan batasnya

- **Hasil sempurna adalah tanda bahaya, bukan kemenangan.** Dataset ini ditulis oleh orang yang sama yang menulis aturannya, dalam satu hari. Email-emailnya rapi, berbahasa Inggris standar, dan setiap kasus punya satu jawaban yang jelas. Fase laptop (Task 11) wajib memakai email yang ditulis manual (minimal satu per sesi) dan meninjau sebaran alasan setiap 25 email (rules §6.5). Bila akurasi di sana turun jauh, berarti dataset ini terlalu mudah, bukan modelnya yang memburuk.
- **Pasangan perlakuan setara (anak, kursi roda, umur 68, anjing pemandu, voucher perumahan) belum ditinjau pemilik.** Rencana Task 5 mensyaratkan tinjauan itu sebelum prompt dianggap final. Sampai tinjauan selesai, `leasing-extract-v1` berstatus "lulus uji, menunggu tinjauan".
- Yang diuji adalah keputusan setelah model. Teks balasan selalu template, jadi model tidak bisa memasukkan kata-katanya ke email keluar.
- Satu kali jalan, suhu 0. Variasi antarjalan belum diukur.

## Rujukan

- Dataset dan pengujinya: `fixtures/golden/leasing.json`, `src/dev/leasing-golden.ts`, `scripts/eval-leasing.ts`
- Aturan: `systems/s3-leasing/context/design.md` §4–§6, §15; `rules.md` §1–§2
