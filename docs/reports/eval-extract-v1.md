# Laporan Evaluasi Ekstraksi — `extract-v1` (T-B1)

> **Tanggal:** 13 November 2026
> **Task:** T-B1 di `docs/plans/s1-hardening-to-pilot.md`
> **Hasil gerbang:** ❌ **tidak lulus** — urgensi di bawah 0,95. Kategori lulus. `extract-v1` belum boleh dianggap final.

---

## 1. Setup

| Item | Nilai |
|---|---|
| Dataset | `fixtures/golden/cases.json` versi 1, 20 kasus sintetis (6 emergency, 4 urgent, 10 routine) |
| Prompt | `extract-v1` |
| Model yang diminta | `heheng` (combo di gateway lokal OpenAI-compatible, `http://localhost:20128/v1`) |
| Model yang benar-benar menjawab | `gemini-3.8-flash-n` (dilaporkan gateway di field `model`) |
| Perintah | `node scripts/eval.ts` |
| Percobaan | Satu jawaban per kasus, **tanpa** repair attempt (pipeline punya satu repair; eval mengukur jawaban pertama) |

Catatan penting: `heheng` adalah combo, bukan model tetap. Gateway bisa memindahkan combo ke model lain (fallback), jadi hasil eval hanya berlaku untuk `served_model` yang tercatat di atas.

## 2. Perbaikan yang diperlukan sebelum eval bisa jalan

Ini pertama kalinya kode memanggil LLM sungguhan. Dua bug di `OpenAiCompatProvider` (`src/platform/llm/types.ts`) ketemu dan diperbaiki:

| Bug | Akibat | Perbaikan |
|---|---|---|
| `response_format: { type: "json" }` | API OpenAI asli menolak nilai ini (yang valid: `json_object`). Setiap panggilan akan gagal permanen | Dikirim `json_object` |
| Tidak mengirim `stream` | Gateway ini menjawab dengan stream SSE (`data: ...`) bila tidak diminta lain; provider membaca satu JSON dan akan gagal parse | Dikirim `stream: false` |

Tes baru: `src/platform/llm/__tests__/openai-compat.test.ts` (server HTTP lokal, memeriksa isi request dan parsing response).

Selain itu `scripts/eval.ts` disamakan dengan pipeline: grounding dan aturan urgensi sekarang membaca **subject + isi** (sama dengan `loadSourceText`), bukan isi saja. Eval juga mencetak daftar kasus gagal, kasus emergency yang terlewat, token, dan latensi.

## 3. Hasil — putaran 1

Keluaran apa adanya, **exit code 1** (`urgency accuracy 0.65 is below the 0.95 gate`).

| Field | Akurasi | Gerbang | Status |
|---|---|---|---|
| `issue_category` | **0,90** | ≥ 0,85 | ✅ |
| `urgency` (setelah aturan) | **0,65** | ≥ 0,95 | ❌ |
| `property_reference` | 1,00 | — | ✅ |
| `unit_reference` | 0,95 | — | ✅ |
| Emergency tertangkap | **6 dari 6** | semua | ✅ |

**Confusion kategori:** `other → safety` (1), `appliance → plumbing` (1).

**Pemakaian:** 66.769 token input, 2.530 token output, rata-rata 14,1 detik per panggilan.

### Kasus gagal

| Kasus | Field | Diharapkan | Didapat |
|---|---|---|---|
| plain-leak | urgency | routine | urgent (model) |
| heater-error | urgency | routine | urgent (model) |
| pest | urgency | routine | urgent (model) |
| structural-crack | urgency | routine | urgent (model) |
| two-properties | urgency | routine | urgent (model) |
| roof-leak | urgency | routine | urgent (model) |
| html-residue | urgency | urgent | routine (model) |
| locked-out | issue_category | other | safety |
| heater-error | issue_category | appliance | plumbing |
| no-power | unit_reference | `7` | `unit 7` |

## 4. Hasil — putaran 2 (cek stabilitas)

Dijalankan lima menit kemudian dengan setup yang sama, **exit code 1**, `served_model` sama (`gemini-3.8-flash-n`).

| Field | Putaran 1 | Putaran 2 |
|---|---|---|
| `issue_category` | 0,90 | 0,90 |
| `urgency` | 0,65 | 0,65 |
| `property_reference` | 1,00 | 1,00 |
| `unit_reference` | 0,95 | **1,00** (`no-power` kali ini `7`) |
| Emergency tertangkap | 6/6 | 6/6 |
| Token input / output | 66.769 / 2.530 | 65.898 / 2.516 |
| Latensi rata-rata | 14,1 s | 14,3 s |

Tujuh kegagalan urgensi dan dua kegagalan kategori **identik** di kedua putaran. Kegagalannya sistematis (prompt dan kebijakan), bukan acak.

## 5. Analisis

**1. Urgensi gagal karena prompt tidak mendefinisikan urgensi.** `extract-v1` hanya menulis `"urgency" is your proposal: "emergency" | "urgent" | "routine"`. Tidak ada definisi kapan sesuatu urgent atau routine, jadi model memakai kebijakannya sendiri dan cenderung menaikkan (6 dari 7 kegagalan adalah routine → urgent). `design.md` §3 juga hanya mengatur kata kunci, dan untuk sisanya "mengikuti usulan model". **Kebijakan urgensi untuk kasus non-kata-kunci belum pernah ditulis di mana pun.** Golden dataset menyimpan kebijakan itu secara diam-diam.

**2. Aturan hanya bisa menaikkan, jadi kesalahan ke atas tidak bisa dikoreksi.** Ini disengaja (aman untuk emergency), tetapi artinya model yang terlalu waspada langsung menurunkan akurasi dan menambah beban coordinator.

**3. Satu kegagalan adalah celah kata kunci, bukan model.** `html-residue` menulis "*not cooling* at all". Aturan `climate` hanya mengenal `no cooling`, dan model mengusulkan routine. Mengubah daftar kata kunci butuh persetujuan tertulis pemilik (`rules.md` §1.2).

**4. Beberapa label golden bisa diperdebatkan.** Contoh: "water is coming through the ceiling when it rains" (`roof-leak`) dan "no hot water" (`heater-error`, `two-properties`) dilabeli routine, sementara "AC not cooling at all" dilabeli urgent. Label adalah kebijakan bisnis. Label **tidak** diubah agar eval lulus; keputusannya ada pada pemilik, idealnya dikonfirmasi klien pilot.

**5. `unit_reference` "unit 7" vs "7"** adalah soal format. Prompt tidak menyebut bahwa unit cukup ditulis kodenya.

**6. Biaya dan latensi.** Gateway menambahkan sekitar 2.100 token input per panggilan (uji `{"ok": true}` tercatat 2.109 token prompt), jadi ±3.300 token per email. Harga di `.env` masih default (`gpt-4o-mini`); ledger biaya tidak akurat sampai `LLM_INPUT_USD_PER_MTOK` dan `LLM_OUTPUT_USD_PER_MTOK` diisi sesuai biaya nyata gateway. Latensi 14 detik per panggilan (model reasoning) masih di dalam target AC-5 (≤ 120 detik), tetapi dengan repair attempt dan polling 30 detik sisa ruangnya tidak banyak.

## 6. Keputusan yang dibutuhkan (untuk T-B2)

1. **Definisi urgensi** yang akan ditulis di `design.md` §3 dan di prompt `extract-v2`. Usulan awal:
   - `emergency`: bahaya bagi orang atau kerusakan properti yang sedang terjadi sekarang (sudah dicakup kata kunci).
   - `urgent`: unit tidak bisa dipakai dengan wajar atau layanan penting mati total; perlu ditangani dalam 24 jam (terkunci di luar, AC/pemanas mati total, tidak ada air sama sekali).
   - `routine`: sisanya, bisa dijadwalkan normal (keran menetes, hama, retak kosmetik, kode error perangkat).
2. **Label yang diperdebatkan** (`roof-leak`, `heater-error`, `two-properties`): tetap, atau diubah dengan alasan tertulis.
3. **Kata kunci `not cooling`** (dan variannya seperti `not heating`): ditambahkan ke aturan `climate` atau tidak.

Tanpa keputusan 1, T-B2 hanya akan menebak kebijakan dari 20 label, dan itu sama saja dengan menyesuaikan prompt dengan dataset.
