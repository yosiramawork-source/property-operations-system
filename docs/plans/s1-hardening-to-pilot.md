# Rencana Hardening S1 — dari prototipe lokal ke pilot satu klien

> **Status:** usulan — belum disetujui. Tidak ada kode ditulis untuk task di bawah sebelum §2 disetujui.
> **Tanggal:** 28 Oktober 2026
> **Sistem:** `s1-maintenance`, kanal email (Fase 1a)
> **Titik awal terukur:** 12 commit, 97 tes lulus, 5 migrasi, `tsc` bersih, **belum ada deployment**.

---

## 1. Tujuan rencana ini

Memindahkan S1 dari "berjalan di laptop" ke "dipakai satu klien pilot tanpa memalukan". Bukan menambah fitur bisnis: tidak ada WhatsApp, tidak ada dashboard, tidak ada sinkronisasi PMS. Semua task di sini adalah konsekuensi dari celah yang sudah tercatat di `docs/reports/s1-email-fase-1a.md` §7.

## 2. Aturan eksekusi

1. Satu task = satu commit, dibuat saat tes hijau. Commit dijalankan pemilik, bukan agent (`working-agreements.md` §3).
2. Setiap task menyebut **bukti** yang harus dilampirkan. Tanpa bukti, task belum selesai.
3. Tidak ada task yang mengubah `context/` tanpa memperbarui dokumen yang bersangkutan pada commit yang sama.
4. Urutan boleh diubah hanya untuk task yang tidak saling bergantung (§5).
5. Gerbang kualitas (§4.2) tidak boleh dilewati dengan alasan "biar cepat sampai pilot".

---

## 3. Dependensi eksternal (yang tidak bisa dikerjakan sendiri)

Ini penyebab utama keterlambatan, bukan kode. Minta lebih dulu.

| # | Yang dibutuhkan | Untuk task | Perkiraan waktu didapat | Pemilik |
|---|---|---|---|---|
| E1 | Mailbox uji + kredensial IMAP/SMTP (app password) | C1, F1, F2 | 1–3 hari | klien / kamu sendiri (mailbox uji) |
| E2 | Kendali DNS domain pengirim (SPF, DKIM, DMARC) | C3, F1 | 1–7 hari | pemilik domain |
| E3 | Satu host (VPS) + akses SSH | C1–C4 | 1 hari | kamu |
| E4 | Kredensial LLM (base URL, key, model) | B1, B2 | hari ini | kamu |

Tanpa E1–E4, hanya workstream A, D, dan E yang bisa dikerjakan.

---

## 4. Workstream dan task

### 4.1 A — Baseline repo (0,5 hari)

**T-A1 — Tutup riwayat yang tertinggal**
- Hasil: `src/platform/__tests__/` dan `scripts/commit-history.sh` masuk git; `git status` bersih.
- Berkas: `src/platform/__tests__/config.test.ts`, `scripts/commit-history.sh`.
- Bukti: `git status --porcelain` kosong; `git log --oneline | wc -l` = 14.
- Estimasi: 5 menit. Bergantung: —

**T-A2 — Satu perintah verifikasi**
- Hasil: `npm run verify` menjalankan `tsc --noEmit` lalu `npm test`; README menyebutnya.
- Berkas: `package.json`, `README.md`.
- Bukti: keluaran `npm run verify` (typecheck bersih + 97 lulus) ditempel.
- Estimasi: 30 menit. Bergantung: A1.

### 4.2 B — Gerbang kualitas ekstraksi (2 hari) — **tidak boleh dilewati**

**T-B1 — Evaluasi prompt dengan model nyata**
- Hasil: `docs/reports/eval-extract-v1.md` berisi akurasi per field, confusion matrix kategori, daftar kasus gagal, model & tanggal.
- Berkas: `docs/reports/eval-extract-v1.md` (baru), `fixtures/golden/cases.json` (tambah bila perlu).
- Bukti: keluaran `node scripts/eval.ts` apa adanya, termasuk exit code.
- Estimasi: 0,5 hari + waktu tunggu E4. Bergantung: E4.

**T-B2 — Perbaiki prompt/skema berdasarkan kasus gagal**
- Hasil: `extract-v2`; skema tidak dilonggarkan hanya agar lulus; setiap perubahan punya alasan yang dikutip dari kasus gagal.
- Berkas: `src/systems/s1-maintenance/prompts/extract-v2.ts`, `steps/extract.ts`, laporan eval v2.
- Bukti: eval v2 dengan kategori ≥ 0,85 dan urgensi ≥ 0,95; kasus darurat tetap `emergency`.
- Estimasi: 1 hari. Bergantung: B1.

**T-B3 — Tetapkan ambang awal dari data, bukan default buta**
- Hasil: `tenant_systems.config.thresholds` diisi berdasarkan distribusi keyakinan nyata; perubahan dicatat bertanggal (`rules.md` §6.3).
- Berkas: `docs/reports/eval-extract-v1.md` (bagian keputusan), config tenant.
- Bukti: satu tabel "ambang → jumlah HITL yang diharapkan" pada 20 kasus.
- Estimasi: 0,5 hari. Bergantung: B2.

### 4.3 C — Runtime dan deployment (3–4 hari)

**T-C1 — Compose produksi**
- Hasil: `docker-compose.prod.yml` berisi `db`, `poller`, `worker`, `api`; `restart: unless-stopped`; healthcheck DB dan API; `.env.production.example`.
- Berkas: `docker-compose.prod.yml`, `.env.production.example`, `docs/runbooks/s1-email-operations.md`.
- Bukti: `docker compose -f docker-compose.prod.yml up -d` di host, `curl /healthz` 200, lalu `docker compose ps` semua `healthy`.
- Estimasi: 1 hari. Bergantung: E1, E3.

**T-C2 — Log dan rotasi**
- Hasil: log JSON ketiga proses ke stdout → file dengan rotasi (Docker `logging` driver atau logrotate); tidak ada PII di log.
- Berkas: `docker-compose.prod.yml`, `docs/runbooks/`.
- Bukti: 20 baris log contoh + `grep` yang menunjukkan email/telepon teredaksi.
- Estimasi: 0,5 hari. Bergantung: C1.

**T-C3 — TLS dan pembatasan akses**
- Hasil: API internal di belakang reverse proxy (Caddy) dengan HTTPS; hanya IP/VPN tertentu; port aplikasi tidak terbuka ke publik.
- Berkas: `Caddyfile`, `docker-compose.prod.yml`, runbook.
- Bukti: `curl https://.../healthz` 200; `curl http://<ip>:8787` gagal dari luar.
- Estimasi: 0,5 hari. Bergantung: E3.

**T-C4 — Backup dan uji restore**
- Hasil: dump harian `pg_dump` + arsip lampiran; retensi 14 hari; prosedur restore tertulis.
- Berkas: `scripts/backup.sh`, `scripts/restore-check.sh`, runbook §backup.
- Bukti: restore ke database kedua, lalu `SELECT count(*)` tabel inti cocok dengan sumber.
- Estimasi: 1 hari. Bergantung: C1.

**T-C5 — Heartbeat worker (alert lapis 3)**
- Hasil: `worker_heartbeats` (atau `tenant_systems.config`), ditulis tiap tick; `checkAlerts` menambah `worker_stale` bila > 5 menit.
- Berkas: migrasi baru `006_worker_heartbeat.sql`, `src/platform/orchestration/worker.ts`, `src/platform/observability/metrics.ts`, tes.
- Bukti: tes yang mematikan worker 6 menit (waktu di-inject) → alert muncul.
- Estimasi: 0,5 hari. Bergantung: —

**T-C6 — Jadwalkan alert**
- Hasil: `scripts/alerts.ts` dijalankan cron/Task Scheduler tiap 15 menit; keluaran ke file + notifikasi email ke kamu.
- Berkas: `scripts/alerts.ts` (mode `--notify`), runbook.
- Bukti: satu alert buatan yang benar-benar sampai ke inbox.
- Estimasi: 0,5 hari. Bergantung: C1, E2.

### 4.4 D — Keamanan dan data (2–3 hari)

**T-D1 — Identitas per operator**
- Hasil: tabel `api_tokens (id, tenant_id, label, token_hash, role, created_at, revoked_at)`; `audit_log.actor_id` diambil dari token, `x-operator` dihapus; `scripts/create-token.ts`.
- Berkas: migrasi `007_api_tokens.sql`, `src/platform/http/server.ts`, `src/systems/s1-maintenance/http/routes.ts`, tes.
- Bukti: dua token dengan label berbeda menghasilkan `actor_id` berbeda di `audit_log`; token dicabut → 401.
- Estimasi: 1 hari. Bergantung: —

**T-D2 — Rate limit dan batas ukuran**
- Hasil: 60 permintaan/menit per token; 429 dengan `Retry-After`; body limit tetap 64 KB.
- Berkas: `src/platform/http/server.ts`, tes.
- Bukti: tes 61 permintaan → 429; tidak ada 500.
- Estimasi: 0,5 hari. Bergantung: D1.

**T-D3 — Retensi ditegakkan**
- Hasil: `scripts/retention.ts` menghapus `events.raw_payload` > 90 hari (kolom jadi `NULL`, baris tetap), menghapus lampiran yatim di disk; `--dry-run` mencetak jumlah.
- Berkas: `scripts/retention.ts`, runbook §retensi, tes dengan tanggal di-inject.
- Bukti: data 100 hari → `raw_payload` NULL, baris `events` masih ada; file lampiran hilang.
- Estimasi: 1 hari. Bergantung: —

**T-D4 — Hapus data per permintaan klien**
- Hasil: `scripts/erase-tenant.ts` (hapus semua data satu tenant + lampirannya, dengan konfirmasi nama tenant); jejak audit tanpa isi pesan tetap ada.
- Berkas: `scripts/erase-tenant.ts`, runbook §penghapusan.
- Bukti: jalankan pada tenant dummy, `SELECT count(*)` semua tabel `s1_*` = 0, `audit_log` tetap punya baris `tenant.erased`.
- Estimasi: 0,5 hari. Bergantung: D3.

### 4.5 E — Antarmuka manusia (3–4 hari)

**T-E1 — UI HITL minimal**
- Hasil: halaman server-rendered (tanpa framework): daftar antrean, detail dengan timeline + ekstraksi + notifikasi, tombol approve/edit/reject, assign, close. Login dengan token (cookie httpOnly).
- Berkas: `src/systems/s1-maintenance/http/ui.ts`, `views/*.html` (template string), tes HTTP.
- Bukti: alur penuh lewat browser (screenshot tidak wajib; transkrip 3 permintaan + HTML yang dihasilkan cukup).
- Estimasi: 2 hari. Bergantung: D1.

**T-E2 — Impor properti CSV**
- Hasil: `scripts/import-properties.ts` menerima CSV (label, unit, alamat, aliases), menormalkan alamat, melaporkan baris gagal tanpa menghentikan sisanya, idempoten per `(tenant_id, label, unit)`.
- Berkas: `scripts/import-properties.ts`, `fixtures/properties-example.csv`, tes.
- Bukti: impor 50 baris dengan 5 baris rusak → 45 masuk, 5 dilaporkan; impor ulang tidak menggandakan.
- Estimasi: 1 hari. Bergantung: —

**T-E3 — Laporan KPI mingguan**
- Hasil: `scripts/weekly-report.ts` mengirim email berisi enam metrik `prd.md` §7 untuk 7 hari terakhir; tanpa narasi.
- Berkas: `scripts/weekly-report.ts`, runbook.
- Bukti: satu email laporan yang benar-benar diterima.
- Estimasi: 0,5 hari. Bergantung: C6.

### 4.6 F — Pilot (berbasis volume, ADR-0006)

**T-F1 — Checklist go-live**
- Hasil: satu halaman checklist dengan bukti per item: mailbox, DNS/DKIM, backup restore, alert terjadwal, token, retensi, runbook terbaca orang lain.
- Berkas: `docs/runbooks/s1-go-live-checklist.md`.
- Bukti: checklist terisi dan ditandatangani (nama + tanggal) oleh kamu.
- Estimasi: 0,5 hari. Bergantung: C1–C6, D1–D4.

**T-F2 — Operasikan sampai volume cukup dan ukur**
- Selama belum ada pengguna nyata, T-F2 dijalankan dalam dua fase (ADR-0009, direvisi 18 November): **uji ketahanan di laptop** (100 permintaan dari `npm run simulate` dan email manual dalam gelombang, seluruh katalog chaos di runbook §8.2, satu run kontinu 24–72 jam, laporan tertulis), lalu **pilot simulasi teratur** minimal 14 hari di VPS. Hasilnya diberi label simulasi.
- Selesai bila: minimal 100 permintaan nyata **dan** minimal 14 hari kalender. Bila setelah 30 hari volume masih < 100, review tetap dilakukan dan kekurangan volume dicatat sebagai batasan (ADR-0006).
- Hasil: data nyata dari satu mailbox: jumlah email, AC-5 (p95 dan rasio ≤ 120 s), rasio auto-triage, `needs_info`, HITL, duplikat dicegah, biaya LLM.
- Berkas: `docs/reports/pilot-30d.md` (diisi dari SQL, bukan kesan).
- Bukti: query yang dijalankan + hasilnya; perbandingan jumlah pesan di mailbox vs `events` (bukti tidak ada yang hilang).
- Estimasi: 14–30 hari kalender, ±2 jam kerja per minggu. Selama itu sistem berikutnya boleh dibangun, tetapi tidak di-deploy ke klien (ADR-0006). Bergantung: F1.

**T-F3 — Milestone review**
- Hasil: keputusan tertulis: lanjut S1b (WhatsApp), kerjakan UI penuh, atau mulai S2. Dengan kriteria yang sudah disepakati di depan.
- Berkas: `docs/reports/pilot-30d.md` §keputusan.
- Bukti: keputusan + alasan, ditandatangani tanggal.
- Estimasi: 0,5 hari. Bergantung: F2.

---

## 5. Urutan dan paralelisme
| Minggu | Bisa dikerjakan | Menunggu |
|---|---|---|
| 0 | A1, A2, C5, D1, E2 | E1, E3, E4 diminta hari pertama |
| 1 | B1, B2, B3 (butuh E4), D2, D3 | E1 (mailbox), E2 (DNS) |
| 2 | C1, C2, C6, D4, E1 | E3 (host) |
| 3 | C3, C4, E3, F1 | E2 (DNS propagasi) |
| 4–8 | F2 (operasi), perbaikan dari data | — |
| 8 | F3 (milestone) | — |

Total: **±20 task, 12–15 hari kerja tersebar di 3 minggu**, lalu 14–30 hari operasi (sampai 100 permintaan nyata, ADR-0006). Yang menentukan tanggal bukan kode, tapi E1–E3.

Catatan ADR-0006: VPS (E3) baru disewa setelah B1–B3, E1, E2, C1, dan C4 hijau di laptop, jadi C1 dan C4 dikerjakan dan diuji lokal lebih dulu, lalu dipindahkan ke host.

---

## 6. Definisi selesai untuk pilot

Pilot dianggap berhasil hanya jika **semua** terpenuhi:

- [ ] Tidak ada email yang hilang: jumlah pesan di mailbox = jumlah `events` (selisih hanya yang sengaja diabaikan, dengan alasannya).
- [ ] AC-5 terukur dari data nyata: ≥ 95% balasan pertama ≤ 120 detik.
- [ ] Nol work order ganda untuk satu masalah (audit `s1_duplicate_links`).
- [ ] Rasio auto-triage dan `needs_info` tercatat dan bisa dijelaskan penyebabnya.
- [ ] Restore backup diuji minimal sekali.
- [ ] Tidak ada alert critical yang tidak ditindaklanjuti > 24 jam.
- [ ] Coordinator klien bisa menyelesaikan satu permintaan dari antrean sampai `closed` tanpa bantuan kamu.
- [ ] Retensi dan penghapusan data punya bukti eksekusi, bukan janji.

---

## 7. Yang sengaja **tidak** dikerjakan di rencana ini

WhatsApp (Fase 1b), dashboard klien, sinkronisasi PMS, OCR lampiran, penjadwalan teknisi, penagihan, dan **Sistem 2**. Alasan: `working-agreements.md` §2 dan roadmap `prd.md` — sistem berikutnya menunggu milestone S1 disetujui.

---

## 8. Rujukan

- Celah yang mendasari: `docs/reports/s1-email-fase-1a.md` §7
- Aturan kerja: `docs/working-agreements.md` §2–§4
- Aturan wajib: `context/rules.md` §3, §5, §6, §8
- Kanal HITL: `docs/adr/0005-kanal-hitl-fase-1a.md`
- Orkestrasi: `docs/adr/0004-orkestrasi-outbox-worker.md`

---

## 9. Status eksekusi

Diperbarui 13 November 2026. "Selesai" berarti kode + tes + dokumen ada dan `npm run verify` hijau; **belum** berarti sudah di-commit atau sudah dipakai klien.

| Task | Status | Bukti |
|---|---|---|
| A1 | Selesai | `git status` bersih (dijalankan pemilik) |
| A2 | Selesai | `npm run verify` |
| B1 | Selesai — gerbang **tidak lulus** (kategori 0,90 ✅, urgensi 0,65 ❌, emergency 6/6 ✅) | `docs/reports/eval-extract-v1.md` |
| B2 | Selesai — `extract-v3` + DeepSeek-V4.1-Flash (ADR-0007) + golden v2: gerbang **lulus** 2/2 putaran (urgensi 1,00, kategori 0,85 tepat di batas, emergency 6/6, 0 timeout). Temuan celah email dua properti (laporan v3 §4.3) sudah diperbaiki dengan aturan deterministik + 11 tes | `docs/reports/eval-extract-v2.md`, `docs/reports/eval-extract-v3.md` |
| B3 | Selesai — ambang kategori 0,70 dan properti 0,85 tetap, dikonfirmasi data 20 kasus (`temperature 0`, kategori 0,90 stabil). Ambang duplikat belum teruji; tinjauan wajib tetap setelah 100 permintaan nyata | `docs/reports/eval-extract-v3.md` §6–§7, `design.md` §6 |
| C1–C4, C6 | Selesai lokal — compose produksi (db, migrate, api, worker, poller, caddy), rotasi log, HTTPS + `ALLOWED_IPS`, backup + uji restore, alert email dengan status di `ops_alert_state`; semua dibuktikan dengan gladi bersih di Docker Desktop. Bukti di server menunggu VPS/DNS/SMTP (checklist go-live) | `docs/reports/s1-stage2-pilot-readiness.md` §3–§7 |
| C5 | Selesai | tes `worker_stale` |
| D1–D4 | Selesai | tes auth, retensi, hapus tenant |
| E1 | Selesai — halaman `/ui` tanpa JavaScript: antrean, detail, approve/edit/reject, assign, close; login token pribadi via cookie `HttpOnly`/`Secure`/`SameSite=Strict`; aksi berbagi `actions.ts` dengan API JSON (ADR-0008) | `src/systems/s1-maintenance/__tests__/ui.test.ts` (10 tes, termasuk alur penuh antrean → closed, escape, CSRF, peran read-only) |
| E2 | Selesai — `npm run properties` (dry run bawaan, `--apply --actor`), upsert per (tenant, label, unit), baris rusak dilaporkan per nomor baris, audit per impor. 50 baris dengan 5 rusak → 45 masuk, 5 dilaporkan; impor ulang → 0 baru, 0 berubah | `src/systems/s1-maintenance/__tests__/property-import.test.ts` (7 tes), `src/shared/__tests__/csv.test.ts` (4 tes), runbook §5.3 |
| E3 | Selesai lokal — `scripts/weekly-report.ts`, angka PRD §8 tanpa narasi; diterima di Mailpit. Bukti di inbox sungguhan menunggu SMTP | `docs/reports/s1-stage2-pilot-readiness.md` §7, `weekly-report.test.ts` (3 tes) |
| F1 | Disusun — `docs/runbooks/s1-go-live-checklist.md`; kolom "di server" dan tanda tangan masih kosong | — |
| F2 | Fase laptop (ADR-0009) selesai 18 November 2026: 102+ permintaan, 13 percobaan chaos, 14 perbaikan, run kontinu dipersingkat atas keputusan pemilik. Pilot simulasi teratur di VPS belum | `docs/reports/s1-laptop-resilience.md` |
| F3 | Keputusan milestone fase laptop: lulus dengan catatan, disetujui pemilik 19 November 2026 (laporan §7). Milestone penuh setelah pilot di VPS | `docs/reports/s1-laptop-resilience.md` §7 |

Uji mailbox sungguhan 15 November 2026 (laptop, akun Gmail uji): alur email nyata bekerja; dua bug ditemukan dan diperbaiki (migrasi 009; keputusan tanpa properti ditolak). Bukti: `docs/reports/s1-real-mailbox-test.md`.

Laporan batch ini: `docs/reports/s1-hardening-identitas-data-heartbeat.md`.

Di luar task di atas: dua putaran perbaikan dari review repo (13 November 2026, commit `4818c24` dan `3ec80bb`) beserta migrasi `007_hitl_step_scope_erasure.sql`. Setelah itu `npm run verify` hijau dengan 148 tes lulus. Rinciannya ada di pesan kedua commit tersebut.
