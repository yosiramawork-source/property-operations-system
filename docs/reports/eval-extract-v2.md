# Laporan Evaluasi Ekstraksi — `extract-v2` (T-B2)

> **Tanggal:** 13 November 2026
> **Task:** T-B2 di `docs/plans/s1-hardening-to-pilot.md`
> **Hasil gerbang:** ❌ **tidak lulus** (resmi, timeout 30 detik). Definisi urgensi bekerja, tetapi tiga kasus selalu timeout dan dua label golden bertentangan dengan definisi yang disetujui.
> **Laporan sebelumnya:** `docs/reports/eval-extract-v1.md` · **Lanjutan:** `docs/reports/eval-extract-v3.md` (gerbang lulus)

---

## 1. Yang berubah dari `extract-v1`

Berkas: `src/systems/s1-maintenance/prompts/extract-v2.ts`. Pipeline (`steps/extract.ts`) dan `scripts/eval.ts` sekarang memakai v2.

| Perubahan | Alasan (kasus gagal di v1) |
|---|---|
| Definisi `emergency` / `urgent` / `routine` beserta contoh, sesuai `systems/s1-maintenance/context/design.md` §3 (disetujui pemilik 13 November 2026) | Enam kasus routine dinaikkan ke urgent karena v1 tidak punya definisi |
| Kalimat penjaga: bahaya bagi orang atau kerusakan yang sedang terjadi tetap `emergency` walau pelapor terdengar tenang | Definisi baru tidak boleh membuat emergency terlewat |
| `unit_reference` ditulis kodenya saja ("7", bukan "unit 7") | `no-power` di v1 putaran 1 |

**Tidak** diubah: skema, aturan kata kunci, label golden, prompt user, prompt repair.

`scripts/eval.ts` juga diubah: panggilan LLM yang gagal (misalnya timeout) sekarang dicatat sebagai kegagalan kasus itu (`llm_error`) dan eval lanjut ke kasus berikutnya, tidak berhenti. Eval juga mencetak lima panggilan paling lambat.

## 2. Hasil resmi — dua putaran, timeout 30 detik (`LLM_TIMEOUT_MS` default)

Keduanya **exit code 1**. Model yang menjawab: `gemini-3.8-flash-n` (combo `heheng`).

| Field | v1 (rata-rata 2 putaran) | v2 putaran 1 | v2 putaran 2 | Gerbang |
|---|---|---|---|---|
| `issue_category` | 0,90 | 0,75 | 0,75 | ≥ 0,85 |
| `urgency` | 0,65 | 0,80 | 0,75 | ≥ 0,95 |
| `property_reference` | 1,00 | 0,85 | 0,85 | — |
| `unit_reference` | 0,95–1,00 | 0,85 | 0,85 | — |
| Emergency tertangkap | 6/6 | 6/6 | 6/6 | semua |
| Timeout | 0 | **3** | **3** | — |
| Latensi rata-rata | 14,2 s | 16,5 s | 16,0 s | — |

Angka resmi v2 lebih rendah dari v1 **hanya karena timeout**: kasus yang timeout dihitung gagal di semua field.

### Dilihat dari 17 kasus yang dijawab

| Field | v2 putaran 1 | v2 putaran 2 |
|---|---|---|
| `issue_category` | 15/17 (0,88) | 15/17 (0,88) |
| `urgency` | **16/17 (0,94)** | 15/17 (0,88) |

Kesalahan urgensi turun dari **7** (v1) menjadi **1–2**.

### Kasus gagal (sama di kedua putaran kecuali yang ditandai)

| Kasus | Field | Diharapkan | Didapat |
|---|---|---|---|
| plain-leak | semua | — | timeout 30 s (kedua putaran) |
| safety-handrail | semua | — | timeout 30 s (kedua putaran) |
| two-properties | semua | — | timeout 30 s (kedua putaran) |
| heater-error | urgency | routine | urgent |
| roof-leak | urgency | routine | emergency (**putaran 2 saja**) |
| locked-out | issue_category | other | safety |
| heater-error | issue_category | appliance | plumbing |

## 3. Diagnosis — satu putaran dengan timeout 90 detik

Bukan putaran gerbang resmi; tujuannya mengukur berapa lama kasus yang timeout sebenarnya, dan apa jawabannya. Perintah: `LLM_TIMEOUT_MS=90000 node scripts/eval.ts`, **exit code 1**.

| Field | Hasil (20 kasus) |
|---|---|
| `issue_category` | 0,85 |
| `urgency` | 0,80 |
| Emergency tertangkap | 6/6 |
| Timeout (> 90 s) | **2**: `heater-error`, `two-properties` |
| Latensi rata-rata | 22,2 s |

Lima panggilan paling lambat:

| Kasus | Latensi | Di putaran resmi (30 s) |
|---|---|---|
| heater-error | **> 90 s (timeout)** | dijawab |
| two-properties | **> 90 s (timeout)** | timeout |
| roof-leak | 29,5 s | dijawab |
| safety-handrail | 28,2 s | timeout |
| plain-leak | 21,8 s | timeout |

Jawaban untuk kasus yang sebelumnya timeout:

| Kasus | Diharapkan | Didapat |
|---|---|---|
| plain-leak | plumbing / routine | ✅ benar |
| safety-handrail | safety / urgent | urgency: **emergency** ("someone could fall" dibaca sebagai bahaya bagi orang) |
| roof-leak | routine | **emergency** (sama dengan v2 putaran 2) |

Temuan:
- **Latensi sangat bervariasi.** Kasus yang sama bisa 20 detik di satu putaran dan lebih dari 30 detik di putaran lain. Menaikkan batas ke 90 detik tetap menyisakan dua timeout.
- **Kedua kasus yang macet > 90 detik sama-sama tentang air panas mati.** Definisi yang disetujui tidak menyebut apakah air panas termasuk "layanan penting", dan pada kasus inilah model tidak selesai menjawab. Apakah penyebabnya model yang terus menimbang, atau gateway yang berpindah upstream, tidak bisa dibedakan dari luar.
- Dari 18 kasus yang dijawab: kategori 17/18, urgensi 16/18. Dua kesalahan urgensi adalah pembacaan definisi yang lebih ketat dari label (`safety-handrail`, `roof-leak` → emergency), bukan kelalaian.

## 4. Analisis

**1. Definisi urgensi bekerja.** Kesalahan "routine dianggap urgent" yang mendominasi v1 hampir hilang. Semua kasus emergency tetap tertangkap.

**2. Timeout bersifat sistematis, bukan gateway yang kebetulan lambat.** Tiga kasus yang sama timeout di kedua putaran, sementara permintaan kecil ke gateway dijawab dalam 5–7 detik. Ketiganya tepat berada di **batas antar definisi**:

| Kasus | Isi | Kenapa ambigu |
|---|---|---|
| plain-leak | Keran menetes, "water is pooling under the sink" | Keran menetes = routine, tapi air menggenang = kerusakan yang sedang terjadi? |
| safety-handrail | "someone could fall" | Bahaya bagi orang = emergency, atau risiko (belum terjadi) = urgent? |
| two-properties | Air panas mati di dua unit | Air panas termasuk "layanan penting"? |

`gemini-3.8-flash-n` adalah model reasoning yang tidak bisa dimatikan mode berpikirnya (dilaporkan gateway: `thinkingCanDisable: false`). Pada kasus ambigu ia berpikir lebih lama dari 30 detik.

**3. Akibatnya di pipeline nyata lebih buruk daripada di eval.** Timeout diklasifikasikan `transient`. Worker (`src/platform/orchestration/worker.ts`) mengulang maksimal 3 kali dengan jeda 30, 60, dan 120 detik, lalu mengarantina run ke `dlq_items` (`FAILED_TERMINAL`). Kalau kasusnya selalu lebih dari 30 detik:
- email itu tidak pernah diproses otomatis, dan target AC-5 (balasan pertama ≤ 120 detik) pasti terlewat;
- **alert darurat tidak terkirim**, karena urutan langkahnya `extract` → `match_property` → `apply_urgency` → `alert_emergency` (`steps/pipeline.ts`). Aturan kata kunci emergency baru dijalankan setelah ekstraksi berhasil. Email darurat yang ambigu dan selalu timeout hanya akan terlihat sebagai item DLQ, dan alert DLQ critical baru sampai ke manusia bila `scripts/alerts.ts` sudah dijadwalkan (T-C6, belum dikerjakan).

Ketiga kasus yang timeout di eval ini bukan kasus emergency, tetapi celahnya nyata. Usulan terpisah (bukan bagian T-B2): jalankan aturan kata kunci emergency **sebelum** panggilan LLM, supaya bau gas atau banjir tetap memicu alert walaupun model gagal.

**4. Dua "kesalahan" urgensi yang tersisa adalah label yang bertentangan dengan definisi yang disetujui.**
- `heater-error` ("no hot water"): model menjawab urgent, sesuai definisi "layanan penting mati total" bila air panas dianggap layanan penting. Label: routine.
- `roof-leak` ("water is coming through the ceiling when it rains"): model menjawab emergency di putaran 2, sesuai definisi "kerusakan properti yang sedang terjadi". Label: routine.

Label tidak diubah agar eval lulus. Ini keputusan kebijakan (lihat §5).

**5. Kesalahan kategori tidak berubah dari v1** (`locked-out` → safety, `heater-error` → plumbing). Prompt v2 sengaja tidak menyentuh kategori.

## 4b. Perbandingan model (prompt `extract-v2` yang sama, dataset sama)

Model diganti lewat variabel lingkungan untuk satu perintah (`LLM_MODEL=<model> node scripts/eval.ts`); `.env` tidak diubah. Uji pendahuluan pada dua kasus: `ag/claude-sonnet-5-5`, `yosh/Qwen/Qwen3.8-27B-FP8`, dan `ag/gemini-pro-agent` tidak tersedia (upstream 404); `ag/gemini-3.8-flash-low` tetap 13–22 detik dan dilayani oleh `gemini-3.8-flash-n` yang sama.

| Model | Putaran | Kategori | Urgensi | Properti | Emergency | Timeout | Latensi rata-rata |
|---|---|---|---|---|---|---|---|
| `heheng` (`gemini-3.8-flash-n`) | 1 / 2 | 0,75 / 0,75 | 0,80 / 0,75 | 0,85 / 0,85 | 6/6 | 3 / 3 | 16 s |
| `yosh/deepseek-ai/DeepSeek-V4.1-Flash` | 1 / 2 | 0,90 / **0,80** | **0,85 / 0,85** | 1,00 / 0,95 | 6/6 | **0 / 0** | **1,2 s** (maks 1,8 s) |
| `ag/gpt-oss-120b-medium` | 1 | 0,90 | 0,80 | **0,80** | 6/6 | 0 | 4,5 s |

Pengamatan:
- **DeepSeek-V4.1-Flash** tidak pernah timeout dan ±13 kali lebih cepat. Ketiga kesalahan urgensinya identik di kedua putaran, dan semuanya adalah label yang diperdebatkan di §4 butir 4: `heater-error` dan `two-properties` (air panas mati → urgent) serta `roof-leak` (bocor saat hujan → urgent). Bila batas definisi di §5 butir 2 disetujui seperti usulan, ketiganya menjadi benar.
- Kategori DeepSeek **tidak stabil** (0,90 lalu 0,80). Kesalahannya berbeda antar putaran (`locked-out`, `safety-handrail`, `exposed-wire`). Penyebabnya: kategori belum punya definisi, dan provider tidak mengirim `temperature`, jadi jawabannya acak.
- **gpt-oss-120b** lebih lambat, beberapa kali gagal menemukan nama properti, dan pernah **menurunkan** `no-cooling` dari urgent ke routine.

## 5. Keputusan yang dibutuhkan

1. ~~**Model.**~~ **Diputuskan 13 November 2026:** `yosh/deepseek-ai/DeepSeek-V4.1-Flash` (ADR-0007, data di §4b). `.env` sudah diubah; satu putaran dengan konfigurasi `.env` apa adanya: kategori 0,80, urgensi 0,85, emergency 6/6, 0 timeout, rata-rata 1,1 s.
2. **Batas definisi.** Pertegas tiga batas yang membuat model ragu atau lambat:
   - air panas mati: `urgent` atau `routine`?
   - risiko bahaya ("someone could fall") vs bahaya yang sedang terjadi: `urgent` atau `emergency`?
   - air menggenang sedikit / bocor saat hujan vs banjir: `routine`, `urgent`, atau `emergency`?
3. **Label `heater-error`, `two-properties`, dan `roof-leak`.** Tetap, atau diubah dengan alasan tertulis setelah keputusan 2.
4. **Kategori** (`appliance` vs `plumbing` untuk water heater; `other` vs `safety` untuk terkunci di luar): perlu definisi kategori atau dibiarkan.
