# Laporan Evaluasi Ekstraksi — `extract-v3` (T-B2 selesai)

> **Tanggal:** 13 November 2026
> **Task:** T-B2 di `docs/plans/s1-hardening-to-pilot.md`
> **Hasil gerbang:** ✅ **lulus di dua putaran berturut-turut** (exit code 0). Kategori lulus **tepat di batas** (0,85).
> **Laporan sebelumnya:** `eval-extract-v1.md`, `eval-extract-v2.md`

---

## 1. Yang berubah

| Perubahan | Berkas | Alasan |
|---|---|---|
| Model `yosh/deepseek-ai/DeepSeek-V4.1-Flash` | `.env` (lokal), ADR-0007 | Model reasoning sebelumnya timeout di 2–3 dari 20 kasus |
| Batas antar tingkat urgensi (air panas mati, air masuk lewat atap/plafon, risiko vs bahaya yang sedang terjadi, menetes vs banjir) | `systems/s1-maintenance/context/design.md` §3, `prompts/extract-v3.ts` | Disetujui pemilik 13 November 2026; tiga situasi ini membuat model ragu atau lambat di v2 |
| Golden dataset versi 2: label urgensi `heater-error`, `two-properties`, `roof-leak` dari routine → urgent | `fixtures/golden/cases.json` (`label_note` di tiap kasus) | Mengikuti batas yang disetujui; label diubah karena kebijakannya sekarang tertulis, bukan agar eval lulus |
| Eval mengulang panggilan yang ditolak provider (429/5xx) setelah jeda 15/30/60 detik dan mencatatnya di `provider_retries`; timeout tetap tidak diulang | `scripts/eval.ts` | Dua putaran pertama v3 rusak karena rate limit akun provider (lihat §3) |

Pipeline (`steps/extract.ts`) memakai `extract-v3`. Skema, aturan kata kunci, prompt user, dan prompt repair tidak berubah.

## 2. Hasil resmi — dua putaran

Model yang menjawab: `deepseek-ai/DeepSeek-V4.1-Flash`. Dataset versi 2, prompt `extract-v3`, timeout 30 detik.

| Field | Putaran 1 | Putaran 2 | Gerbang |
|---|---|---|---|
| `issue_category` | **0,85** | **0,85** | ≥ 0,85 ✅ |
| `urgency` | **1,00** | **1,00** | ≥ 0,95 ✅ |
| `property_reference` | 1,00 | 0,95 | — |
| `unit_reference` | 0,95 | 0,95 | — |
| Emergency tertangkap | 6/6 | 6/6 | semua ✅ |
| Timeout / error LLM | 0 | 0 | — |
| Retry karena provider | 2 | 0 | — |
| Latensi rata-rata (maks) | 1,3 s (1,9 s) | 1,2 s (1,7 s) | — |
| Token input / output | 51.884 / 2.454 | 51.884 / 2.515 | — |

### Kasus gagal (identik di kedua putaran kecuali yang ditandai)

| Kasus | Field | Diharapkan | Didapat |
|---|---|---|---|
| locked-out | issue_category | other | structural |
| heater-error | issue_category | appliance | plumbing |
| exposed-wire | issue_category | electrical | safety |
| two-properties | unit_reference | null | 4B |
| two-properties | property_reference | null | Harbour View Apartments (**putaran 2 saja**) |

## 3. Putaran yang dibuang

Dua putaran v3 pertama (06:39 UTC) **tidak sah**: 18 dari 20 dan 20 dari 20 panggilan ditolak dengan `Account request rate limit exceeded for this model` (upstream 429, diteruskan gateway sebagai 503). Satu menit kemudian satu panggilan uji kembali 200. Angka dari putaran itu tidak dipakai di laporan ini.

Ini temuan operasional, bukan soal kualitas model: **akun provider punya batas permintaan yang belum diketahui angkanya.** Di pipeline, 503 diklasifikasikan `transient` dan di-retry dengan jeda 30/60/120 detik, jadi lonjakan singkat bisa tertangani. Lonjakan panjang tetap berakhir di DLQ. Batas akun ini harus diketahui sebelum pilot (ADR-0007).

## 4. Analisis

**1. Urgensi sekarang tepat 20/20 di kedua putaran.** Definisi + batas yang tertulis menghilangkan semua keraguan di v1–v2, dan model non-reasoning tidak lagi timeout.

**2. Kategori lulus tipis dan masih bisa turun.** 0,85 adalah batas gerbang. Di eval v2 dengan model yang sama, kategori pernah 0,80. Ketiga kesalahan konsisten: water heater dianggap plumbing, terkunci di luar dianggap structural, kabel terbuka dianggap safety. Sama seperti urgensi sebelumnya, **kategori belum punya definisi tertulis**. Provider juga belum mengirim `temperature`, jadi jawaban bisa bergeser antar panggilan.

**3. Risiko nyata: email yang menyebut dua properti.** `two-properties` ("hot water is out in unit 4B Harbour View Apartments and also in unit 5 Riverside Flats") seharusnya menghasilkan properti/unit `null` agar masuk antrean manusia. Model memilih salah satu. Di pipeline, `matchProperty` (`domain/property-match.ts`) hanya menerima satu referensi dari model. Unit `4B` akan cocok `unit_exact` dengan skor 1,0 tanpa konflik, dan dibuat **satu** work order. **Unit 5 Riverside Flats hilang tanpa jejak.** Ini kegagalan diam-diam yang justru dijanjikan tidak terjadi (`context/prd.md` §2). Tidak ada pemeriksaan deterministik untuk kasus ini.

**Diperbaiki 13 November 2026.** Aturan deterministik di `domain/location-mentions.ts`, dipanggil dari langkah `match_property`: bila teks sumber menyebut lebih dari satu gedung atau unit, pilihan model diabaikan dan permintaan masuk HITL (`rule_conflict`, timeline `multiple_locations`, ringkasan mencantumkan semua lokasi). Aturan di `systems/s1-maintenance/context/design.md` §4. Bukti:
- 9 tes unit (`domain/__tests__/location-mentions.test.ts`), termasuk teks `two-properties` dari golden dataset, angka polos, kode error, dan label bersarang;
- 2 tes pipeline (`__tests__/multiple-locations.test.ts`) dengan model palsu yang memilih satu lokasi seperti DeepSeek: tidak ada work order, `property_id` null, satu task HITL yang menyebut kedua gedung dan unit; email satu lokasi tetap jalan otomatis;
- tes pipeline pertama **gagal** ketika aturannya dimatikan sementara (`no single property is silently chosen`), jadi tes ini benar-benar menangkap bug-nya.

Eval ekstraksi sendiri tidak berubah: `two-properties` tetap tercatat salah di `property_reference`/`unit_reference`, karena eval mengukur jawaban model, bukan hasil pipeline.

## 5. Langkah berikutnya

1. ~~**Celah dua properti**~~ — selesai (§4 butir 3).
2. **T-B3:** tetapkan ambang keyakinan dari data. `scripts/eval.ts` belum mencatat nilai `confidence` per kasus, jadi perlu ditambahkan dulu.
3. **Stabilkan kategori:** definisi kategori tertulis dan `temperature: 0` di provider, lalu eval ulang.
4. **Sebelum pilot** (ADR-0007): batas rate limit akun, harga per token di `.env`, syarat layanan provider, dan cara VPS menjangkau gateway.
