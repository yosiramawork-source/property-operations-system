# Laporan Hardening S1 — Identitas, Data, dan Heartbeat

> **Status:** selesai dan terverifikasi lokal; belum di-commit (commit disiapkan, eksekusi milik pemilik).
> **Tanggal:** 28 Oktober 2026
> **Task yang dikerjakan:** A2, C5, D1, D2, D3, D4 dari `docs/plans/s1-hardening-to-pilot.md`

---

## 1. Ringkasan

| Aspek | Sebelum | Sesudah |
|---|---|---|
| Identitas operator | satu token bersama, `x-operator` karangan | token per orang, hash di DB, `actor_id` dari token |
| Batas permintaan | tidak ada | 120/menit per token, `429` + `Retry-After` |
| Retensi | kalimat di dokumen | `scripts/retention.ts`, default dry-run, diuji |
| Hapus data tenant | tidak ada | `scripts/erase-tenant.ts` + `erasure_log` permanen |
| Worker mati | tidak terdeteksi | heartbeat + alert `worker_stale` |
| Uji | 97 | **117 lulus, 0 gagal** |
| Migrasi | 5 | 6 |

## 2. Yang dibangun, per task

### D1 — Identitas per operator
- Tabel `api_tokens`: `token_hash` (SHA-256), `prefix` 12 karakter untuk ditampilkan, `role`, `revoked_at`.
- `scripts/create-token.ts` mencetak token **sekali**; yang tersimpan hanya hash.
- `authenticate()` mengembalikan `{tokenId, actorId, role, tenantId}`. Route memakai `authOf(response).actorId`; `x-operator` dihapus.
- Token env tetap ada sebagai kredensial bootstrap dan mengidentifikasi diri sebagai `bootstrap` — bukan sebagai orang.
- Role: `property_manager` hanya baca (403 untuk assign/close/decision).

**Bukti:** `auth.test.ts` (7 tes) + `http.test.ts` — tes "actor comes from the token, not from a header" mengirim `x-operator: somebody-else@example.com` dan memastikan timeline mencatat `Andi (tok_...)`.

### D2 — Batas permintaan
- `createRateLimiter` fixed-window per `tokenId`, konfigurabel lewat `createServer(..., { rateLimit })`.
- 429 dengan header `Retry-After`.

**Bukti:** tes rate limit (3 permintaan, batas 2) dan tes HTTP bahwa token lain punya bucket sendiri.

### D3 — Retensi
- `applyRetention()`: `raw_payload` di-null-kan melewati batas; baris `events` tetap (audit tidak kehilangan bentuk).
- Lampiran: file dihapus hanya jika `storage_ref` berada di dalam `ATTACHMENT_DIR` — referensi yang menunjuk ke luar tidak pernah diikuti.
- Default **dry-run**; `--apply` untuk mengeksekusi.

**Bukti:** 4 tes — dry-run tidak mengubah apa pun; apply men-null-kan hanya yang tua; file + baris lampiran hilang; file di luar root selamat.

### D4 — Hapus data tenant
- `eraseTenant()`: hitung baris per tabel → hapus tenant (cascade) → hapus direktori lampiran → tulis `erasure_log` (tanpa FK, jadi bertahan).
- `--confirm` harus mengulang ID tenant; dry-run default.

**Bukti:** 3 tes — konfirmasi salah ditolak; dry-run tidak menghapus; setelah apply semua tabel `s1_*` kosong, direktori hilang, `erasure_log` menyimpan jumlah baris.

### C5 — Heartbeat worker
- `worker_heartbeats (worker_id, last_seen_at)`; worker menulis setiap tick.
- Alert `worker_stale` (critical) hanya jika **ada pekerjaan menunggu** > 2 menit **dan** heartbeat tidak ada atau lebih tua dari 5 menit. Pekerjaan yang menunggu adalah syaratnya, supaya worker yang sengaja dimatikan di lokal tidak memicu alarm palsu.

**Bukti:** dua tes — heartbeat tua + run menunggu → alert; heartbeat segar → tidak ada alert.

### A2 — Satu perintah verifikasi
`npm run verify` = `tsc --noEmit && npm test`. README memakainya.

## 3. Tiga hal yang ditemukan saat mengerjakan

1. **`resetDb` tidak membersihkan tabel tanpa FK tenant.** `erasure_log` dan `worker_heartbeats` tidak tersentuh `TRUNCATE tenants CASCADE`, sehingga tes kedua melihat sisa tes pertama. Diperbaiki di helper, bukan dengan melonggarkan assertion.
2. **Rate limiter bersifat per-proses.** Satu deployment fase 1a = satu proses API, jadi ini cukup — tetapi harus ditulis di runbook, bukan diasumsikan. Kalau nanti ada dua replika, limiter ini tidak lagi akurat.
3. **Ada pekerjaan dari sesi lain di working tree.** Tiga dokumen pintu masuk berbahasa Inggris (`docs/README.md`, `docs/architecture-overview.md`, `docs/decisions-summary.md`), `systems/s1-maintenance/README.md`, dan amandemen `context/design.md`, `context/prd.md`, serta `docs/working-agreements.md` muncul di repo tanpa dibuat oleh sesi ini. Isinya koheren, tetapi menyebut "97 tes, 5 migrasi, belum ada commit" — sudah usang karena batch ini. Angkanya kuperbaiki agar dokumen tidak saling bertentangan, isinya tidak kutulis ulang, dan semuanya dimasukkan ke commit terpisah supaya jelas mana milik sesi mana.

## 4. Yang belum

- **UI HITL** (E1) masih `curl`; ini akan terasa pada minggu pertama operasi.
- **Token creation tidak menulis `audit_log`.** Pembuatan dan pencabutan token saat ini hanya terlihat dari tabel `api_tokens`. Untuk audit yang lengkap, keduanya harus menulis `audit_log` — kecil, tapi belum dikerjakan.
- **Retensi belum dijadwalkan.** Script ada, cron belum; tanpa penjadwalan, retensi masih janji.
- **Belum ada pemisahan tenant di API.** Satu deployment melayani satu tenant (`config.tenantId`); token membawa `tenant_id` tetapi route memakai tenant dari config. Cukup untuk fase 1a, salah begitu satu proses melayani dua klien.
- **Evaluasi LLM (B1–B3) dan deployment (C1–C4) tetap menunggu** kredensial dan host.

## 5. Rencana commit untuk batch ini

| # | Pesan | Isi |
|---|---|---|
| 1 | `chore: verification shortcut and operator commands` | `package.json` |
| 2 | `feat(auth): per-operator tokens and per-token rate limiting` | migrasi 006, `http/auth.ts`, `http/server.ts`, rute S1, `create-token.ts`, tes auth + http, `test-db.ts` |
| 3 | `feat(data): enforceable retention and tenant erasure` | `state/retention.ts`, `state/erasure.ts`, dua script, `config.ts`, `.env.example`, tes |
| 4 | `feat(obs): worker heartbeat and stale-worker alert` | `orchestration/heartbeat.ts`, `worker.ts`, `metrics.ts`, tes |
| 5 | `docs: record tokens, retention, erasure, and heartbeat` | `context/schema.md`, runbook, README, laporan ini, status rencana |

Dijalankan dengan `bash scripts/commit-history-hardening.sh` (ada `--dry-run`).

Catatan jujur yang sama seperti batch sebelumnya: ini pengelompokan setelah pekerjaan selesai, bukan replay kronologis. Migrasi 006 memuat tiga tabel sekaligus (identitas, erasure, heartbeat) karena satu file migrasi tidak dipecah setelah dijalankan; tabel yang belum dipakai pada commit 2 dipakai pada commit 3 dan 4.

## 6. Rujukan

- Rencana: `docs/plans/s1-hardening-to-pilot.md`
- Laporan sebelumnya: `docs/reports/s1-email-fase-1a.md`
- Aturan data: `context/rules.md` §5
- Tabel platform: `context/schema.md` §3.14–§3.16
