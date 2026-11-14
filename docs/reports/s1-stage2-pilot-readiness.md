# Laporan Tahap 2 — Kesiapan Pilot S1 (E1, C1–C4, C6, E3, F1)

> **Tanggal:** 14 November 2026
> **Rencana:** `docs/plans/s1-hardening-to-pilot.md`
> **Ringkasan:** semua task tahap 2 dibangun dan diuji. Bukti infrastruktur diperoleh dari **gladi bersih di laptop** dengan file compose produksi yang sama persis. Bagian yang hanya bisa dibuktikan di server sungguhan, dengan email asli, atau oleh klien dicatat sebagai sisa di `docs/runbooks/s1-go-live-checklist.md`.

---

## 1. Status per task

| Task | Hasil | Bukti |
|---|---|---|
| **E1** halaman operator | Selesai | 10 tes `ui.test.ts`; ADR-0008 |
| **C1** compose produksi | Selesai (lokal) | §3: semua service up, api/db healthy, migrasi 8/8 |
| **C2** log + rotasi | Selesai (lokal) | §4: json-file 5 × 10 MB di 5 container, 0 alamat email utuh di log |
| **C3** HTTPS + batas akses | Selesai (lokal, CA lokal) | §5: HTTPS 200, HTTP→308, IP di luar daftar → 403 |
| **C4** backup + uji restore | Selesai (lokal) | §6: 12/12 tabel cocok; backup rusak → exit 1 |
| **C6** alert terjadwal + email | Selesai (lokal, Mailpit) | §7: email CRITICAL lalu "resolved" diterima; 4 tes |
| **E3** laporan mingguan | Selesai (lokal, Mailpit) | §7: laporan diterima dengan angka nyata; 3 tes |
| **F1** checklist go-live | Disusun, belum ditandatangani | `docs/runbooks/s1-go-live-checklist.md` |

## 2. Yang ditambahkan

| Bagian | Berkas |
|---|---|
| Halaman operator | `src/platform/http/{html,session,server}.ts`, `src/systems/s1-maintenance/http/{actions,ui,routes}.ts` |
| Image dan runtime | `Dockerfile`, `.dockerignore`, `docker-compose.prod.yml`, `docker-compose.local.yml`, `.env.production.example` |
| HTTPS | `Caddyfile` |
| Onboarding klien | `scripts/create-tenant.ts` (`npm run tenant`), `src/platform/tenancy/onboarding.ts`, `src/systems/s1-maintenance/state/tenant-setup.ts` |
| Backup | `scripts/backup.sh`, `scripts/restore-check.sh` |
| Alert dan laporan | `migrations/008_ops_alert_state.sql`, `src/platform/observability/{alert-notify,weekly-report}.ts`, `scripts/alerts.ts --notify`, `scripts/weekly-report.ts` |
| Jadwal | `deploy/crontab.example`, `deploy/logrotate.conf` |
| Konfigurasi | `SMTP_HOST` kini berlaku di mode `fixture` juga; variabel baru `OPS_ALERT_EMAILS` |
| Dokumen | runbook §3.0 (halaman), §5.4 (backup), §7 (deployment); checklist go-live; ADR-0008 |

Dua celah ditemukan dan ditutup selama pekerjaan ini:

1. **Tidak ada cara membuat tenant produksi.** Satu-satunya jalan adalah `seed-dev.ts`, yang juga memasukkan 6 properti contoh. Sekarang ada `npm run tenant`: tenant dibuat tanpa data contoh, idempoten, tercatat di audit, dan pengaturan S1 divalidasi oleh parser yang sama dengan pipeline (4 tes).
2. **SMTP hanya terbaca di mode `imap`.** Dalam mode lain, worker mengirim ke `localhost:2525` yang tidak ada. Sekarang `SMTP_HOST` dipakai di mode apa pun, sehingga gladi bersih, alert, dan laporan bisa mengirim email sungguhan (1 tes).

## 3. Gladi bersih C1 — stack produksi di Docker Desktop

Perintah: `docker compose -f docker-compose.prod.yml -f docker-compose.local.yml --env-file <file lokal> up -d --build`. File env lokal disimpan di luar repo dan dibuat dengan secret acak.

- Image `node:24.19.0-alpine`, berjalan sebagai user `node`, tanpa build step.
- `migrate` menerapkan 7 migrasi di database kosong, lalu exit 0. Setelah update kode, `migrate` menerapkan hanya 008: "1 applied, 7 skipped".
- `api` dan `db` **healthy**; `worker`, `poller`, `caddy`, `mailpit` running.
- Onboarding: `create-tenant.ts` → tenant dan S1 created; `import-properties.ts` → 6 masuk, 0 gagal.
- Hasil pipeline dengan 6 email fixture dan **DeepSeek-V4.1-Flash sungguhan** lewat `host.docker.internal:20128`:

| Hasil | Jumlah |
|---|---|
| Permintaan dibuat | 4 (1 auto-reply dilewati, 1 duplikat Message-ID dikenali) |
| `triage_ready` | 2 |
| `needs_info` | 2 |
| Item DLQ | 0 |
| Panggilan LLM | 4 ok, rata-rata 2,6 detik |
| Email terkirim lewat SMTP ke Mailpit | 6 (2 konfirmasi, 2 alert coordinator, 2 permintaan detail) |

Satu catatan dari gladi: sumber email fixture memutar setiap file sekali per proses. Email yang datang sebelum tenant dibuat ditandai `unknown_recipient`, dan baru diproses setelah poller di-restart. Di produksi (IMAP) pesan yang tidak dikenal tetap belum dibaca dan ditawarkan lagi. Urutan yang benar tetap: onboarding dulu, baru poller jalan (runbook §7.1).

## 4. C2 — log

- Kelima container (`api`, `worker`, `poller`, `db`, `caddy`) memakai `json-file` dengan `max-size 10m`, `max-file 5`, dibuktikan lewat `docker inspect`.
- 20 baris contoh dari `worker` dan `poller` berupa JSON satu baris per event; alamat tampil sebagai `c***@mail.example.com` dan `m***@example.com`.
- Pencarian alamat email utuh di seluruh log `worker`, `poller`, dan `api`: **0**.
- Log cron di `logs/` dirotasi `deploy/logrotate.conf` (mingguan, 8 arsip).

## 5. C3 — HTTPS dan pembatasan akses

| Uji | Hasil |
|---|---|
| `https://localhost:8443/healthz` (sertifikat dari CA lokal Caddy) | 200, HSTS terpasang, header `Server` dihapus, CSP halaman tetap ada |
| `http://localhost:8080/healthz` | 308 ke HTTPS |
| `ALLOWED_IPS=203.0.113.7/32` (laptop di luar daftar) | `/healthz` dan `/ui/login` → **403** |
| Daftar dikembalikan ke `private_ranges` | 200 |
| Port terbuka di `docker-compose.prod.yml` | hanya `caddy` (80, 443); `api` dan `db` tidak ada port |

Belum terbukti: sertifikat publik untuk domain sungguhan (butuh VPS dan DNS).

## 6. C4 — backup dan restore

- `backup.sh`: dump 80 KB, arsip lampiran, file `.sha256`, retensi 14 hari. Kalau satu langkah gagal, script berhenti dan file setengah jadi tetap bernama `.partial`, tidak dianggap backup. Ini terlihat di percobaan pertama (lihat bawah).
- `restore-check.sh`: checksum ok, restore ke database `restore_check`, **12 dari 12 tabel inti cocok** (tenants, tenant_systems, s1_properties, events, workflow_runs, s1_requests, s1_work_orders, s1_notifications, hitl_tasks, dlq_items, audit_log, api_tokens), arsip lampiran terbaca (1 file), database sementara dihapus. Exit 0.
- **Backup rusak:** isi arsip diganti sampah → checksum `FAILED` → exit 1.

Dua masalah ditemukan dan diperbaiki saat uji:
1. Git Bash di Windows mengubah path kontainer `/data` menjadi `C:/Program Files/Git/data`. Diperbaiki dengan `MSYS_NO_PATHCONV=1` di kedua script (tidak berpengaruh di Linux).
2. `restore-check.sh` versi pertama **melaporkan lulus walaupun arsip lampiran tidak terbaca**, karena error tertelan `|| true`. Sekarang arsip yang tidak terbaca membuat pengecekan gagal, dan arsip dibaca dari stdin.

## 7. C6 dan E3 — email ke operator

`alerts.ts --notify` dan `weekly-report.ts` dijalankan di container terhadap stack gladi bersih. Email dikirim lewat SMTP ke Mailpit:

| Langkah | Hasil | Email di Mailpit |
|---|---|---|
| Semua properti dinonaktifkan | `master_property_empty` critical, exit 1 | `[tnt_rehearsal] CRITICAL: master_property_empty` |
| Dijalankan lagi | tidak ada yang baru, tidak ada email | — |
| Properti diaktifkan lagi | `resolved` | `[tnt_rehearsal] resolved: master_property_empty` |
| `weekly-report.ts` | 4 permintaan, 50% tanpa manusia, balasan pertama 4/4 ≤ 120 s (p95 6 s), biaya LLM $0,0018 | `[tnt_rehearsal] weekly report ...` |
| Container `api` dimatikan, job gaya cron (`run --rm --no-deps`) | tetap berjalan, exit 0 | — |

Status alert disimpan di `ops_alert_state` (migrasi 008) dan diperbarui **hanya setelah SMTP menerima email**. Tes: SMTP gagal → tidak ada status tersimpan → putaran berikutnya mengirim. Pengingat setiap 6 jam selama alert masih aktif.

Batasan yang dicatat: job alert tidak bisa melaporkan host atau database yang mati. Untuk itu dibutuhkan pemantau uptime dari luar (checklist A6).

## 8. Tes

- Tes baru di tahap ini: halaman operator 10, onboarding 4, notifikasi alert 4, laporan mingguan 3, config 1, ditambah migrasi 008 di tes migrasi.
- `npm run verify` setelah semua perubahan: **194 tes lulus, 0 gagal**, typecheck bersih.

## 9. Sisa yang tidak bisa diselesaikan di laptop

Semua ada di checklist go-live dengan tanda ❌. Yang terpenting:

- **Server:** VPS, DNS, sertifikat publik, port scan dari luar, pemantau uptime, crontab terpasang.
- **Email asli:** mailbox IMAP, SPF/DKIM/DMARC, alert dan laporan sampai di inbox sungguhan.
- **LLM (ADR-0007):** syarat layanan provider, harga token yang benar, batas rate limit, cara VPS menjangkau endpoint LLM, rotasi API key.
- **Klien:** periode retensi tertulis, penanggung jawab alert di luar jam kerja, coordinator klien mencoba halaman, kriteria pilot ditandatangani.
- **Backup off-site:** salinan `backups/` ke luar server.
