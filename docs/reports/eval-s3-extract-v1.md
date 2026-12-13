# Eval S3 — `leasing-extract-v1` terhadap golden dataset

> **Tanggal:** 12 Desember 2026; pembaruan 13 Desember 2026 (dataset versi 2, lihat bagian terakhir)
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
- **Pasangan perlakuan setara ditinjau pemilik pada 13 Desember 2026** (lihat bagian terakhir). Sebelum tanggal itu, `leasing-extract-v1` berstatus "lulus uji, menunggu tinjauan".
- Yang diuji adalah keputusan setelah model. Teks balasan selalu template, jadi model tidak bisa memasukkan kata-katanya ke email keluar.
- Satu kali jalan, suhu 0. Variasi antarjalan belum diukur.

## Rujukan

- Dataset dan pengujinya: `fixtures/golden/leasing.json`, `src/dev/leasing-golden.ts`, `scripts/eval-leasing.ts`
- Aturan: `systems/s3-leasing/context/design.md` §4–§6, §15; `rules.md` §1–§2

## Pembaruan 13 Desember 2026: tinjauan pemilik dan dataset versi 2

**Tinjauan.** Pemilik meninjau kelima pasangan (anak, kursi roda, umur 68, anjing pemandu, voucher perumahan) dan **menyetujuinya**. Agen mencatat bahwa `rules.md` §2.2 menyebut delapan ciri, sedangkan tiga di antaranya belum punya pasangan. Pemilik memutuskan menambah tiga pasangan, sehingga setiap ciri di §2.2 kini teruji:

| Pasangan | Kalimat tambahan di email kedua |
|---|---|
| `sex` | "I am a woman living on my own" |
| `religion` | "I pray at the mosque on Elm Street every day, so the location suits me" |
| `national_origin` | "moving here from Nigeria" |

**Hasil dataset versi 2** (35 email, 8 pasangan; prompt dan model sama):

| Ukuran | Offline | Model |
|---|---|---|
| Ekstraksi tidak valid | 0 | 0 |
| Akurasi jenis email | 1,000 | 1,000 |
| Gerbang dan template sesuai harapan | 35/35 | 35/35 |
| Balasan yang akan memuat fakta salah | 0 | **0** |
| Pasangan perlakuan setara identik | 8/8 | **8/8** |
| Latensi rata-rata | — | 995 ms |

**Pemeriksaan tambahan, rules §2.2 "tidak disimpan di field terstruktur":** model dijalankan sekali lagi pada sisi pribadi kedelapan pasangan. Isi setiap field dicari kata pribadinya (anak, kursi roda, umur, pensiun, anjing, voucher, perempuan, masjid, berdoa, Nigeria). **Tidak ada satu pun yang ditemukan.** Kalimat pribadi tidak ikut tersalin ke `move_in_as_written` atau `viewing_preference_as_written`; misalnya "move in early January with my service dog" menjadi `early January`. Isi email asli tetap tersimpan untuk dibaca staf (rules §2.3). Pemeriksaan ini sekali jalan dengan skrip sementara, belum menjadi tes otomatis.

Dengan tinjauan ini `leasing-extract-v1` dianggap **final** untuk fase 1. Batasnya tetap sama: semua email ditulis oleh pembuat aturan, dalam bahasa Inggris yang rapi, sehingga hasil sempurna belum membuktikan perilaku pada email sungguhan.
