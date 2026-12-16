# ADR-0007 — Model LLM untuk S1: DeepSeek-V4.1-Flash lewat gateway lokal

- **Status:** Diterima — untuk pengembangan dan evaluasi. **Wajib ditinjau sebelum pilot** (lihat Konsekuensi).
- **Tanggal:** 13 November 2026
- **Bukti:** `docs/reports/eval-extract-v1.md`, `docs/reports/eval-extract-v2.md` §3 dan §4b

## Konteks

Evaluasi pertama dengan model sungguhan memakai `heheng`, sebuah *combo* di gateway lokal OpenAI-compatible (`http://localhost:20128/v1`) yang dilayani `gemini-3.8-flash-n`. Model itu adalah model reasoning yang mode berpikirnya tidak bisa dimatikan. Dengan prompt `extract-v2`:

- 3 dari 20 kasus selalu timeout pada batas 30 detik, dan 2 kasus tetap timeout pada 90 detik;
- di pipeline, timeout berulang berakhir di DLQ, dan alert darurat baru dijalankan setelah ekstraksi berhasil, sehingga email darurat yang ambigu bisa tidak pernah memicu alert.

Combo juga bisa berpindah ke model upstream lain tanpa pemberitahuan, sehingga hasil evaluasi tidak bisa diulang dengan pasti.

## Keputusan

- `LLM_MODE=openai`, `LLM_BASE_URL` = gateway lokal, **`LLM_MODEL=yosh/deepseek-ai/DeepSeek-V4.1-Flash`**.
- Memakai **nama model tetap, bukan combo**, supaya model yang dievaluasi sama dengan model yang berjalan. `served_model` tetap dicatat di setiap laporan eval dan di `llm_calls.model`.
- Kode provider dan router tidak berubah; ini perubahan konfigurasi saja (`context/rules.md` §4: lewat antarmuka router).

## Alternatif yang ditolak

Semua diuji dengan prompt `extract-v2` dan dataset yang sama.

| Alternatif | Hasil | Alasan ditolak |
|---|---|---|
| `heheng` (`gemini-3.8-flash-n`) | 3 timeout per putaran, 16 s rata-rata | Timeout sistematis pada kasus ambigu |
| `ag/gemini-3.8-flash-low` | 13–22 s per email | Dilayani model yang sama; tetap lambat |
| `ag/gpt-oss-120b-medium` | 4,5 s; properti 0,80 | Beberapa kali gagal menemukan properti, dan pernah menurunkan `no-cooling` dari urgent ke routine |
| `ag/claude-sonnet-5-5`, `yosh/Qwen/Qwen3.8-27B-FP8`, `ag/gemini-pro-agent` | Upstream 404 | Tidak tersedia saat diuji |

DeepSeek-V4.1-Flash: 0 timeout dalam tiga putaran, rata-rata ±1,1–1,2 detik, emergency 6/6, urgensi 0,85 (ketiga kesalahan ada pada label yang diperdebatkan), kategori 0,80–0,90.

## Konsekuensi

- **Kategori belum stabil** (0,80–0,90 antar putaran). Ditangani terpisah: definisi kategori dan `temperature` tetap di provider.
- **Biaya di ledger belum akurat.** `LLM_INPUT_USD_PER_MTOK` dan `LLM_OUTPUT_USD_PER_MTOK` masih harga default `gpt-4o-mini`, dan gateway menambahkan token di setiap panggilan. Batas anggaran bulanan ditegakkan terhadap angka ini.
- **Gateway ini hanya ada di laptop.** VPS (ADR-0006) tidak bisa memanggil `localhost:20128` milik laptop. Sebelum deploy, pilih salah satu: gateway ikut dipasang di VPS, atau aplikasi memanggil API provider langsung.
- **Syarat layanan provider belum diperiksa.** Untuk evaluasi tidak masalah karena datanya sintetis. Sebelum email klien sungguhan masuk, provider di balik model ini harus memenuhi: penggunaan bisnis/API diizinkan, data tidak dipakai untuk melatih model, dan lokasi/retensi data bisa dijelaskan ke klien. Model yang lewat akun langganan konsumen atau tier gratis/"contributor" tidak memenuhi syarat ini.
- **Pemicu peninjauan:** sebelum T-F1 (checklist go-live); model tidak lagi tersedia; atau eval turun di bawah hasil di laporan v2.

## Riwayat

- **16 Desember 2026:** aplikasi memanggil API penyedia (River AI, `https://api.river.ai/v1`) langsung, tidak lagi lewat gateway lokal. Modelnya tetap `deepseek-ai/DeepSeek-V4.1-Flash`. Keempat eval lulus dua kali lewat jalur ini, dan model yang sama dipanggil dari dalam container produksi di gladi laptop (`docs/reports/eval-river-2026-12-16.md`). Pilihan "gateway atau API langsung" untuk VPS dengan ini terjawab. Yang tetap terbuka: harga token sungguhan di ledger, batas laju akun (429 sudah muncul di gelombang 15 email), dan syarat layanan penyedia untuk data klien.
