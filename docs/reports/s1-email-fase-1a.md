# Laporan Implementasi S1 — Fase 1a (Email)

> **Status:** sebagian — berjalan dan terverifikasi lokal, belum ada deployment klien.
> **Tanggal:** 28 Oktober 2026
> **Rencana yang dieksekusi:** `docs/plans/s1-maintenance-email-mvp.md`
> **Lingkup:** Task 0–17 rencana tersebut, dipersempit ke email saja (ADR-0003).

---

## 1. Ringkasan

| Aspek | Keadaan |
|---|---|
| Kode | 65 berkas TypeScript, ±6.400 baris di `src/`, ±500 baris di `scripts/` |
| Migrasi | 5 berkas SQL forward-only (001–005) |
| Uji | **97 lulus, 0 gagal** terhadap PostgreSQL 16 sungguhan (`npm test`) |
| Typecheck | `tsc --noEmit` bersih |
| Demo end-to-end | 6 fixture email → 5 permintaan, 1 diabaikan (auto-reply), 3 `triage_ready`, 2 `needs_info` |
| API internal | 6 endpoint, terverifikasi lewat HTTP nyata (200/401 sesuai aturan) |
| Deployment | Tidak ada. Hosting belum diputuskan (A3) |
| Commit | **Tidak dijalankan oleh agent** — lihat §6 |

---

## 2. Yang benar-benar dibangun

### Platform (`src/platform/`)

| Modul | Isi | Bukti |
|---|---|---|
| `config.ts` | Validasi env dengan Zod, gagal cepat sambil menyebut nama variabel | 7 test |
| `state/` | Pool PostgreSQL, transaksi, statement timeout, runner migrasi + checksum | 2 test |
| `tenancy/` | Resolusi tenant dari alamat email, audit append-only | dipakai lintas test |
| `adapters/email/` | Normalisasi MIME, filter (self/auto-reply/bounce/bulk/oversize), sumber IMAP + fixture, pengirim SMTP | 14 test |
| `orchestration/` | Klaim `FOR UPDATE SKIP LOCKED`, memoization langkah, retry berjitter, DLQ | 8 test |
| `hitl/` | Buka/putuskan/kedaluwarsakan tugas manusia, idempoten per `(run_id, reason)` | 7 test |
| `llm/` | Router multi-provider, batas biaya bulanan ditegakkan di kode, cost ledger | dipakai di test ekstraksi |
| `http/` | Shell Express: auth bearer `timingSafeEqual`, health, bentuk error seragam | 8 test |
| `observability/` | Log JSON + redaksi email/telepon, KPI SQL, 4 alert wajib | 10 test |

### Sistem S1 (`src/systems/s1-maintenance/`)

| Modul | Isi |
|---|---|
| `domain/` | Skema ekstraksi + grounding referensi, aturan urgensi, pencocokan properti, deteksi duplikat, triase, transisi status, template notifikasi, resolusi thread, penomoran referensi |
| `steps/` | `prepare`, `extract`, `match_property`, `apply_urgency`, `detect_duplicate`, `gate`, `resolve_decision`, `create_work_order`, `notify`, `merge_followup` |
| `services/` | Pengiriman notifikasi idempoten dengan `Message-ID` yang kita kendalikan |
| `http/` | Rute koordinator (daftar, detail, assign, close, HITL, KPI) |
| `state/` | Pembacaan permintaan dan payload event |

---

## 3. Bukti eksekusi

### 3.1 Uji otomatis

```
ℹ tests 97
ℹ pass 97
ℹ fail 0
ℹ duration_ms ~30000
```

Cakupan: unit (urgensi, triase, pencocokan properti, skema, id, teks, log), kontrak (MIME/email), integrasi (pipeline penuh dengan Postgres nyata), idempotensi (event 5×, notifikasi 3×, WO 2×), kegagalan (provider mati, master kosong, task kedaluwarsa), isolasi tenant.

Satu catatan teknis: uji **wajib** dijalankan dengan `--test-concurrency=1` (sudah ada di `npm test`). Dua berkas uji yang berjalan paralel akan saling `TRUNCATE` database uji yang sama.

### 3.2 Demo end-to-end (`node scripts/demo.ts`)

```
01-plain.eml: created
02-html-only.eml: created
03-quoted-printable.eml: created
04-reply-quoted.eml: created
05-auto-reply.eml: skipped (auto_submitted)
06-attachment.eml: created

MR-2026-0001  triage_ready  routine  plumbing
MR-2026-0002  triage_ready  routine  hvac
MR-2026-0003  needs_info    routine  other
MR-2026-0004  needs_info    routine  other
MR-2026-0005  triage_ready  routine  appliance

kpi: {"received":5,"autoTriageRatio":0.6,"needsInfoRatio":0.4,"firstResponseP95Seconds":0.146,...}
```

Model pada demo ini **canned**, bukan model nyata. Yang dibuktikan adalah plumbing, bukan kualitas ekstraksi.

### 3.3 API internal (probe HTTP nyata)

```
GET /healthz -> 200 {"ok":true}
GET /internal/requests (tanpa token) -> 401
GET /internal/requests -> 200 MR-2026-0005:triage_ready, ...
GET /internal/requests/:id -> 200 timeline=6 notifications=2
GET /internal/kpi -> 200 {...}
GET /internal/hitl -> 200 tasks=0
```

---

## 4. Matriks kriteria penerimaan

| AC | Status | Bukti |
|---|---|---|
| AC-1 email sama / balasan thread tidak menggandakan | **Lulus (lokal)** | `acceptance.test.ts` (5× kirim → 1 request, 1 WO) dan `threading.test.ts` |
| AC-2 tanpa properti tidak pernah jadi WO otomatis | **Lulus (lokal)** | `acceptance.test.ts` (status `needs_info`, WO 0) |
| AC-3 urgensi darurat ditentukan aturan | **Lulus (lokal)** | model `routine` + kata "flood" → `emergency`, `urgency_source = rule` |
| AC-4 jejak lengkap tiap permintaan | **Lulus (lokal)** | assert `received/extracted/property_matched/status_changed/notified` |
| AC-5 balasan pertama ≤ 2 menit pada ≥ 95% | **Sebagian** | `first_response_at` tercatat dan p95 < 1 detik pada harness; latensi IMAP nyata **belum** terukur |
| AC-6 kegagalan provider tidak menghilangkan permintaan | **Lulus (lokal)** | `RETRY_SCHEDULED` + event tetap ada; setelah pulih → `COMPLETED` |
| AC-7 tidak ada pesan keluar ganda | **Lulus (lokal)** | unique constraint + hitungan pemanggilan SMTP |
| AC-8 setiap keputusan bisa dijelaskan dari data | **Lulus (lokal)** | timeline + `per_field_confidence` + `s1_duplicate_links` |

Yang **belum** bisa diklaim: semua angka di atas berasal dari data sintetis. Tidak ada satu pun bukti produksi.

---

## 5. Penyimpangan dari rencana (dan alasannya)

| # | Rencana | Yang dikerjakan | Alasan |
|---|---|---|---|
| 1 | Ambang baseline `urgency_source='none'` hanya saat status `new` | Constraint diubah menjadi "none hanya selama `description_normalized IS NULL`" lewat migrasi 005 | Constraint lama membuat ekstraksi mustahil: model harus menulis urgensi selagi baris masih `new` |
| 2 | `UNIQUE (run_id)` ditambahkan di Task 3 | Dikerjakan | Guard satu permintaan per run; follow-up memakai run baru |
| 3 | Parameter properties TypeScript di kelas | Ditulis sebagai field eksplisit | Node 24 mode *strip-only* menolak parameter properties (`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`) |
| 4 | Attachment: referensi saja | Berkas ditulis ke `data/attachments/<tenant>/<sha256>`, DB menyimpan referensi | `s1_attachments.storage_ref` harus menunjuk sesuatu yang nyata |
| 5 | `provider_message_id` disimpan apa adanya | Disimpan lowercase tanpa kurung sudut | Pencocokan thread case-sensitive di Postgres; ULID huruf besar membuat balasan tidak pernah cocok |
| 6 | Step follow-up bernama `merge_followup` | Dinamai `prepare` | Semua langkah hilir membaca `outputs.prepare`; nama berbeda berarti setiap langkah harus tahu pipeline mana yang menjalankannya |
| 7 | `platform/http` memuat rute | Rute dipindah ke `src/systems/s1-maintenance/http/routes.ts`, platform hanya shell + auth | Aturan arah dependensi: platform tidak boleh mengimpor sistem |
| 8 | Golden dataset 20 berkas | Satu berkas `fixtures/golden/cases.json` berisi 20 kasus | 20 berkas kecil tidak menambah nilai uji; versi dataset tetap eksplisit |
| 9 | Commit per task | Tidak ada commit dari agent | Aturan Hermes dan `working-agreements.md` §3 melarang agent commit atas nama pemilik. Rencana commit disiapkan di `scripts/commit-history.sh` |

---

## 6. Rencana commit

Riwayat ini **bukan replay kronologis** — pekerjaan selesai dulu, lalu dikelompokkan. Setiap commit adalah satu unit yang koheren; verifikasi penuh (typecheck + 97 uji) dijalankan pada keadaan akhir, bukan per commit.

| # | Pesan | Isi | Alasan |
|---|---|---|---|
| 1 | `docs: tetapkan konteks platform dan spesifikasi S1 (fase 1a email)` | `README.md`, `context/`, `systems/`, `docs/adr/`, `docs/plans/`, `docs/working-agreements.md` | Spesifikasi lebih dulu; kode tanpa kontrak yang disepakati melanggar siklus kerja |
| 2 | `chore: toolchain Node 24 dan PostgreSQL lokal` | `package.json`, `package-lock.json`, `tsconfig.json`, `.env.example`, `docker-compose.yml`, `scripts/init-test-db.sql`, `.gitignore` | Lingkungan harus bisa direproduksi sebelum ada logika |
| 3 | `feat(db): migrasi forward-only dan lapisan akses database` | `migrations/`, `src/platform/state/`, `scripts/migrate.ts` | Constraint adalah mekanisme idempotensi; harus ada dan teruji lebih dulu |
| 4 | `feat(platform): konfigurasi, tenant, audit, dan util deterministik` | `src/platform/config.ts`, `src/platform/tenancy/`, `src/shared/` | Config gagal-cepat dan scoping tenant adalah prasyarat semua langkah |
| 5 | `feat(email): adapter masuk (IMAP + fixture) dan pengirim SMTP` | `src/platform/adapters/email/`, `fixtures/email/` | Kontrak provider diuji dengan fixture nyata sebelum dipakai pipeline |
| 6 | `feat(orchestration): run bertahap, retry, dan antrean HITL` | `src/platform/orchestration/`, `src/platform/hitl/` | Mesin status harus terbukti tahan restart sebelum domain bergantung padanya |
| 7 | `feat(s1): aturan domain deterministik` | `src/systems/s1-maintenance/domain/`, `prompts/`, `services/` | Nilai jual sistem ada di aturan ini; diuji sebelum dirangkai |
| 8 | `feat(s1): ingest email dan pipeline request-to-resolution` | `src/systems/s1-maintenance/steps/`, `state/`, uji acceptance + threading | Perakitan; acceptance test membuktikan AC-1…AC-8 secara lokal |
| 9 | `feat(http): antrean koordinator internal` | `src/platform/http/`, `src/systems/s1-maintenance/http/` | Manusia adalah gerbang; tanpa endpoint, HITL tidak bisa diputuskan |
| 10 | `feat(obs): log terstruktur, KPI, dan alert` | `src/platform/observability/` | Sistem yang tidak bisa dijelaskan kegagalannya belum selesai |
| 11 | `chore(scripts): worker, poller, serve, seed, demo, eval` | `scripts/*.ts`, `fixtures/golden/` | Jalur operasi harus bisa dijalankan tanpa membaca kode uji |
| 12 | `docs: runbook operasional dan laporan implementasi` | `docs/runbooks/`, `docs/reports/` | Definition of Done menuntut runbook sebelum rilis |

Cara menjalankan: `bash scripts/commit-history.sh` (tambahkan `--dry-run` untuk melihat pengelompokannya tanpa menyentuh indeks).

---

## 7. Celah yang diketahui

Jujur, ini yang **belum** ada:

1. **Belum ada mailbox nyata.** AC-5 belum terukur terhadap latensi IMAP sungguhan; `ImapMailSource` belum diuji melawan server IMAP (hanya kontraknya).
2. **LLM nyata belum pernah dipanggil dari kode ini.** `scripts/eval.ts` menolak berjalan tanpa `LLM_MODE=openai`; prompt `extract-v1` belum dievaluasi terhadap 20 kasus golden.
3. **Alert lapis 3 (heartbeat worker) belum ada.** Kalau worker mati total, run menunggu tanpa alarm; `scripts/alerts.ts` baru mencakup empat alert sistem.
4. **Tidak ada UI.** HITL memakai `curl`; ini keputusan sadar (ADR-0005) tetapi akan terasa pada minggu pertama operasi.
5. **Retensi belum ditegakkan.** `raw_payload` 90 hari baru angka di dokumen; belum ada job pembersih, termasuk untuk lampiran di disk.
6. **Belum ada otentikasi per pengguna.** Satu token untuk semua operator; `audit_log.actor_id` masih diisi dari header `x-operator` yang bisa dikarang.
7. **Belum ada deployment.** Hosting, backup, dan migrasi produksi belum diputuskan (A3).
8. **Dua pertanyaan produk baru** (Q5 konfirmasi setelah `needs_info`, Q6 umur thread) tercatat di `prd.md` §9 dan sengaja tidak dijawab dengan kode.

---

## 8. Langkah berikutnya (urutan yang disarankan)

1. Jalankan `bash scripts/commit-history.sh`, lalu review `git log --stat` sebagai satu kesatuan.
2. Isi kredensial LLM nyata, jalankan `node scripts/eval.ts`, catat akurasi per field. Ini prasyarat sebelum prompt dianggap final.
3. Sambungkan satu mailbox uji (bukan klien), jalankan poller + worker + serve selama beberapa hari, dan ukur AC-5 dari data nyata.
4. Putuskan apakah UI minimal dibangun sebelum coordinator pertama menyentuh sistem (ADR-0005).
5. Baru setelah itu: hosting, backup, dan kesepakatan retensi dengan klien pertama.
