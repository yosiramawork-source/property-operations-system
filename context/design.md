# Design Platform — Operator Platform

> **Status:** Draf v0.1 — konvensi dan pola. Sebagian belum diimplementasikan.
> **Tanggal:** 28 Oktober 2026
> **Dokumen saudara:** `architecture.md` (struktur & stack), `prd.md` (kebutuhan), `rules.md` (aturan wajib), `schema.md` (tabel & kolom).

---

## 1. Tujuan Dokumen

`architecture.md` menjelaskan **apa** yang dibangun dan **mengapa** memakai teknologi tertentu. Dokumen ini menjelaskan **bagaimana** komponen berkomunikasi: kontrak, pola, konvensi penamaan, alur eksekusi, dan strategi pengujian yang wajib diikuti setiap sistem.

Jika terjadi konflik antara dokumen ini dan `rules.md`, `rules.md` menang.

## 2. Struktur Repository dan Penamaan

```
/
├─ context/                  # context induk (5 dokumen ini)
├─ systems/
│  └─ s1-maintenance/
│     └─ context/            # 5 dokumen context sistem pertama
├─ src/
│  ├─ platform/              # komponen bersama, tidak boleh berisi logika bisnis
│  │  ├─ ingress/            # webhook receiver, verifikasi signature, rate limit
│  │  ├─ tenancy/            # resolver tenant, config, credential broker
│  │  ├─ orchestration/      # runner langkah, checkpoint, retry policy
│  │  ├─ state/              # akses tabel inti platform
│  │  ├─ adapters/           # adapter provider (quickbooks, xero, ghl, ...)
│  │  ├─ hitl/               # pembuatan & keputusan tugas manusia
│  │  ├─ observability/      # logger, tracer, metrik, alert
│  │  ├─ storage/            # penyimpanan lampiran di luar database (ADR-0011)
│  │  ├─ documents/          # pembaca teks PDF bersama (ADR-0017 butir 5)
│  │  ├─ notifications/      # email keluar sekali saja, pencarian kiriman dari Message-ID (ADR-0014, ADR-0017)
│  │  ├─ llm/                # router model, validasi output, cost ledger
│  │  └─ system-module.ts    # bentuk modul sistem yang dibaca worker, poller, server
│  ├─ systems/
│  │  ├─ registry.ts         # daftar sistem yang dijalankan deployment ini (ADR-0011)
│  │  └─ s1-maintenance/     # kode sistem pertama
│  │     ├─ system.ts        # modul S1: pipeline, handler email, rute
│  │     ├─ domain/          # aturan bisnis & state machine
│  │     ├─ steps/           # langkah orkestrasi
│  │     └─ __tests__/
│  └─ shared/                # tipe & util lintas, tanpa dependensi ke systems/*: teks, ID, error, CSV,
│                            # uang, tanggal tertulis, nama vendor, "benar-benar tertulis", hitungan (ADR-0017)
├─ migrations/               # SQL migrasi berurutan (001–011)
├─ scripts/                  # utilitas dev & operasi (worker, poller, migrate, demo, eval)
├─ fixtures/                 # email contoh + golden dataset untuk evaluasi
├─ data/                     # artefak runtime lokal (di-ignore git)
├─ docs/
│  ├─ adr/                   # Architecture Decision Records
│  ├─ plans/                 # rencana implementasi per sistem
│  ├─ reports/               # laporan kemajuan per milestone
│  └─ runbooks/              # prosedur operasional & pemulihan
├─ package.json, tsconfig.json, docker-compose.yml, .env.example
└─ README.md                 # ringkasan repo (English) untuk GitHub
```

Aturan penempatan: **dokumen** sistem tinggal di `systems/<key>/context/`, **kode** sistem tinggal di `src/systems/<key>/`. Satu folder `systems/` adalah indeks sistem yang ada; satu folder `src/systems/` adalah kodenya.

Aturan penamaan:

- Folder & file: `kebab-case`. Tipe & kelas: `PascalCase`. Fungsi & variabel: `camelCase`.
- Tabel & kolom database: `snake_case`. Tabel inti platform tanpa prefiks; tabel sistem memakai prefiks sistem (`s1_`).
- Kunci konfigurasi: `SCREAMING_SNAKE_CASE`.
- Nama event: `<domain>.<objek>.<aksi>` contoh `maintenance.request.received`, `invoice.document.captured`.

## 3. Kontrak Antar Komponen

### 3.1 Event Envelope

Semua event yang masuk ke L2 wajib berbentuk envelope yang sama. Payload mentah provider disimpan apa adanya di `raw_payload` agar bisa direproduksi.

```json
{
  "event_id": "evt_01J...",
  "tenant_id": "tnt_...",
  "source": "whatsapp",
  "type": "maintenance.request.received",
  "occurred_at": "2026-10-28T09:15:00Z",
  "received_at": "2026-10-28T09:15:02Z",
  "schema_version": 1,
  "idempotency_key": "wa:<wamid>",
  "correlation_id": "cor_...",
  "payload": { "…": "data ternormalisasi" },
  "raw_payload": { "…": "body asli dari provider" }
}
```

Aturan:

- `event_id` dibuat oleh platform, bukan oleh provider.
- `idempotency_key` diturunkan dari identitas event di sisi provider (lihat §3.3).
- `schema_version` naik bila bentuk `payload` berubah; versi lama tetap didukung minimal 30 hari.

### 3.2 Tenant Context

Setiap eksekusi membawa konteks tenant yang eksplisit; tidak ada kode yang "menebak" tenant dari koneksi database.

```ts
type TenantContext = {
  tenantId: string;
  systemKey: string;              // dari tenant_systems.system_key, mis. "s1-maintenance"
  locale: string;
  timezone: string;
  limits: { monthlyLlmCostUsd: number; maxRetries: number };
};
```

Email masuk menemukan tenant **dan** sistemnya dari alamat tujuan (kolom To): `resolveInboundAddress` mencari satu pasangan (tenant, sistem) yang memuat alamat itu di `tenant_systems.config.inbound_addresses`. Router email platform (`src/platform/adapters/email/router.ts`) memfilter pesan sekali, lalu meneruskannya ke handler ingest setiap sistem pemilik alamat; pesan ditandai dibaca hanya bila semua sistem tujuan selesai (ADR-0011).

Aturan: setiap query ke tabel yang memiliki `tenant_id` **wajib** menyertakan `tenant_id` di klausa `WHERE`. Pelanggaran ini dianggap bug kritis, bukan gaya penulisan.

**Kontrak email masuk dan keluar (ADR-0014).** Email masuk dinormalisasi menjadi `InboundEmail` (`src/platform/adapters/email/normalize.ts`). Selain pengirim, penerima, subject, dan teks, `replyTo` berisi daftar alamat header Reply-To dalam huruf kecil. Setiap sistem memutuskan sendiri apakah memakainya: S3 memakainya untuk email portal, sedangkan S1 dan S2 tidak. Email keluar adalah `OutboundMail` (`smtp-sender.ts`). `replyTo` bersifat opsional: bila diisi, header Reply-To ditulis supaya balasan penerima kembali ke alamat sistem pengirim, bukan ke alamat dasar mailbox milik S1. S1 tidak mengisinya. Pengiriman bertemplate lewat `sendOnce` (atau `reserveNotification` + `deliverNotification` bila sistem perlu mengunci sesuatu saat memesan baris), sehingga satu (tenant, pemilik, template, penerima) paling banyak satu kiriman.

### 3.3 Derivasi Idempotency Key

| Konteks | Sumber kunci | Contoh |
|---|---|---|
| Event masuk | ID dari provider | `wa:<wamid>`, `gmail:<message-id>` |
| Langkah internal | `run_id` + nama langkah + indeks | `run_123:extract:1` |
| Penulisan ke sistem klien | hash dari (tenant, sistem, tipe objek, identitas bisnis) | `qb:invoice:tnt_1:INV-2026-0142` |
| Persetujuan manusia | `hitl_task_id` | `hitl_...` |

Aturan: kunci yang sama tidak boleh menghasilkan dua efek samping. Kunci yang berbeda untuk objek bisnis yang sama juga bug (menyebabkan duplikasi); identitas bisnis harus dipilih dari data yang stabil, bukan dari timestamp.

### 3.4 State Machine Standar

Status minimal yang wajib dimiliki setiap unit pekerjaan:

| Status | Arti | Transisi keluar |
|---|---|---|
| `RECEIVED` | Event diterima & tervalidasi | `VALIDATING`, `REJECTED` |
| `VALIDATING` | Ekstraksi & validasi skema berjalan | `READY`, `NEEDS_HUMAN`, `REJECTED` |
| `NEEDS_HUMAN` | Menunggu keputusan manusia | `READY`, `REJECTED`, `EXPIRED` |
| `READY` | Data lengkap dan lolos aturan | `EXECUTING` |
| `EXECUTING` | Efek samping sedang ditulis | `COMPLETED`, `RETRY_SCHEDULED`, `FAILED_TERMINAL` |
| `RETRY_SCHEDULED` | Menunggu percobaan ulang | `EXECUTING`, `FAILED_TERMINAL` |
| `COMPLETED` | Selesai & terverifikasi | — (final) |
| `REJECTED` | Ditolak oleh aturan atau manusia | — (final) |
| `EXPIRED` | Menunggu manusia terlalu lama | `REJECTED`, `NEEDS_HUMAN` (dibuka ulang operator: `npm run hitl -- reopen`, sejak 19 November 2026) |
| `FAILED_TERMINAL` | Gagal permanen, masuk DLQ | `READY` (setelah replay manual) |

Aturan:

- Transisi status hanya boleh terjadi melalui fungsi domain, tidak pernah lewat `UPDATE` bebas.
- Setiap transisi dicatat di `workflow_steps` dan `audit_log`.
- Status final tidak boleh kembali kecuali lewat jalur replay yang eksplisit dan tercatat.

### 3.5 Taksonomi Error

| Kelas | Contoh | Perlakuan | Retry |
|---|---|---|---|
| `TRANSIENT` | timeout, 429, 5xx, koneksi putus | Retry setelah 30 detik, 1, 2, 5, lalu 10 menit, masing-masing ±20% (`RETRY_DELAYS_MS`, ADR-0019) | Ya, maksimum sesuai `limits.maxRetries` (bawaan 5); keputusan manusia dan replay memulai hitungan dari nol |
| `AUTH` | token kedaluwarsa, scope kurang | Refresh token sekali; jika gagal → alert | Terbatas |
| `VALIDATION` | skema tidak cocok, field wajib kosong | Kembalikan ke `NEEDS_HUMAN` | Tidak otomatis |
| `BUSINESS_RULE` | melewati ambang nilai, duplikat terdeteksi | `NEEDS_HUMAN` atau `REJECTED` | Tidak |
| `PERMANENT` | 400/422 dari provider, data tidak dapat diperbaiki, kontrak baca sistem lain rusak (`ContractBrokenError`; di HTTP 503 `contract_broken`, ADR-0019) | DLQ, `FAILED_TERMINAL` | Manual |

Aturan: error tidak boleh ditelan. Setiap `catch` wajib mencatat kelas error, konteks, dan langkah tempat kegagalan terjadi.

## 4. Alur Eksekusi Standar

Setiap unit pekerjaan melewati urutan berikut. Sebuah langkah hanya boleh melakukan satu hal.

1. **Ingest** — terima, verifikasi, normalisasi, tetapkan tenant, tulis `workflow_run` status `RECEIVED`.
2. **Extract** — ubah input tak terstruktur menjadi objek kandidat via LLM; tidak ada penulisan.
3. **Validate** — validasi skema (Zod) + aturan deterministik (aritmetika, tanggal, ambang, duplikasi).
4. **Gate** — putuskan: lanjut otomatis, minta manusia, atau tolak. Keputusan gate bersifat deterministik dan tercatat alasannya.
5. **Execute** — tulis ke sistem eksternal lewat adapter dengan kunci idempotensi.
6. **Verify** — baca balik objek yang ditulis; cocokkan dengan data yang diharapkan.
7. **Report** — audit log, metrik, pembaruan KPI, notifikasi.

Verifikasi (langkah 6) bukan opsional: tanpa baca-balik, "berhasil" hanyalah asumsi dari respons HTTP.

## 5. Pola Integrasi

Kontrak adapter (semua adapter wajib mengikuti bentuk yang sama):

```ts
interface Adapter<TIn, TOut> {
  readonly provider: string;
  readonly capabilities: readonly Capability[];   // read | write | webhook | poll
  verifyWebhook(headers: Record<string, string>, raw: Buffer): boolean;
  normalize(raw: unknown): TIn;
  read(ref: ExternalRef, ctx: TenantContext): Promise<TOut>;
  write(input: TIn, ctx: TenantContext, idemKey: string): Promise<ExternalRef>;
}
```

Aturan adapter:

- Menghormati rate limit provider: antrean per provider per tenant, bukan global.
- Menangani pagination secara eksplisit; tidak ada asumsi "satu halaman cukup".
- Semua request diberi timeout; tidak ada pemanggilan tanpa batas waktu.
- Respons provider disimpan apa adanya bila dipakai untuk audit (dengan redaksi PII sesuai `rules.md`).
- Perubahan bentuk respons provider diperlakukan sebagai kegagalan `VALIDATION`, bukan penyesuaian diam-diam.

## 6. Human-in-the-Loop (HITL)

Kapan HITL **wajib** (tidak dapat dikonfigurasi menjadi otomatis tanpa persetujuan tertulis):

1. Nilai transaksi melewati ambang yang disepakati per tenant.
2. Data yang diekstrak memiliki keyakinan di bawah ambang, atau field wajib hilang.
3. Terdeteksi kemungkinan duplikat.
4. Tindakan mengubah data master (vendor baru, rekening baru, tarif baru).
5. Hasil aturan deterministik bertentangan dengan usulan model.

Bentuk: tugas HITL berisi ringkasan, bukti (potongan dokumen), usulan sistem, dan tiga aksi: `approve`, `edit` (dengan input koreksi), `reject` (dengan alasan wajib). Setiap keputusan tercatat beserta identitas, waktu, dan versi data yang dilihat.

Aturan waktu: tugas HITL kedaluwarsa setelah batas yang disepakati per tenant; setelah kedaluwarsa status menjadi `EXPIRED` dan kasus masuk eskalasi, bukan dibiarkan menggantung.

## 7. Observability

**Log terstruktur** minimal memuat: `timestamp`, `level`, `tenant_id`, `system_key`, `run_id`, `step`, `event`, `error_class`, `duration_ms`. Field sensitif diredaksi sebelum ditulis (lihat `rules.md` §5).

**Empat lapis alerting:**

| Lapis | Sinyal | Aksi |
|---|---|---|
| 1 | Provider LLM gagal / rate limited | Fallback model, alert informatif |
| 2 | Node/langkah gagal berulang | Alert, tandai run untuk diperiksa |
| 3 | Proses aplikasi mati / tidak menerima event | Alert segera (heartbeat) |
| 4 | Penulisan gagal padahal status "sukses" (silent failure) | Alert kritis + rekonsiliasi otomatis |

Lapis 4 adalah yang paling penting dan paling sering dilupakan; keberadaannya adalah alasan utama sistem ini punya nilai.

Alert platform `hitl_expired` (critical, sejak 19 November 2026): ada run `EXPIRED`, artinya tugas manusia habis waktunya dan tidak ada yang menangani. Sebelumnya run itu berhenti diam-diam. Jalan keluarnya tanpa SQL: `npm run hitl -- expired` untuk melihat, `npm run hitl -- reopen <run_id>|--all --actor <nama>` untuk membuat tugas baru dengan pertanyaan yang sama dan tenggat baru. Alert milik satu sistem disumbangkan lewat modul sistemnya (`SystemModule.checkAlerts`, ADR-0011).

Alert platform `notification_failure_rate` (critical) menghitung **setiap** tabel notifikasi yang dideklarasikan sistem terdaftar (`notificationTablesOf`), per sistem: minimal 10 kiriman dan lebih dari 5% gagal atau `undeliverable` dalam 1 jam. Detailnya menyebut sistem yang melewati ambang. Sebelum 13 Desember 2026 hanya `s1_notifications` yang dibaca (ADR-0017 butir 1). Alert `worker_stale` menghitung run `RECEIVED`/`READY` sejak jatuh temponya (`resume_at`, atau `created_at` bila kosong), sehingga run yang sengaja tidur sampai waktu tertentu tidak dianggap macet (ADR-0017 butir 7).

**Pemisahan:** log teknis (`execution`) dipisahkan dari angka bisnis (`kpi`). Dashboard klien hanya menampilkan KPI, bukan log.

## 8. Evaluasi Kualitas AI

- **Golden dataset**: kumpulan contoh input nyata (teranonimkan) beserta hasil yang benar, disimpan sebagai berkas uji.
- **Evaluasi offline**: dijalankan setiap kali prompt, model, atau skema berubah. Rilis diblokir jika akurasi turun di bawah ambang yang disepakati sistem.
- **Evaluasi online**: sampel hasil produksi diberi label berkala untuk mendeteksi drift.
- **Anggaran**: evaluasi dijalankan dengan biaya terkendali (subset data, bukan seluruh dataset setiap kali).

## 9. Menambahkan Sistem Baru — Checklist

1. Lima dokumen `context/` sistem dibuat dan konsisten dengan context induk.
2. State machine didefinisikan; bedanya dengan state machine standar dijelaskan.
3. Daftar adapter yang dipakai dan yang **tidak** dipakai ditulis.
4. Definisi KPI bisnis dan cara pengukurannya ditulis.
5. Golden dataset awal tersedia (minimal 20 kasus).
6. Uji isolasi tenant lulus.
7. Runbook operasional ditulis sebelum rilis.
8. ADR untuk setiap keputusan material dicatat di `docs/adr/`.

## 10. Strategi Pengujian

| Tingkat | Cakupan | Alat |
|---|---|---|
| Unit | Fungsi domain, aturan validasi, derivasi kunci idempotensi | `node --test` |
| Kontrak adapter | Bentuk respons provider diuji dengan fixture nyata yang direkam | `node --test` |
| Integrasi | Alur penuh dengan Postgres sungguhan (Docker), provider disimulasikan | `node --test` + container |
| Idempotensi | Kirim event yang sama N kali → pastikan 1 efek samping | `node --test` |
| Kegagalan | Matikan jaringan di tengah langkah → pastikan resume dari checkpoint | Simulasi kegagalan |
| Evaluasi | Golden dataset | Harness internal |
| Live (terbatas) | Satu provider nyata di lingkungan sandbox klien | Manual, tercatat |

Definisi "teruji": perintah uji dijalankan, hasilnya dilampirkan sebagai bukti, bukan diklaim.

## 11. Lingkungan dan Deployment

| Lingkungan | Database | Provider eksternal | Data |
|---|---|---|---|
| `local` | Postgres via Docker | Simulasi (fixture) | Sintetis |
| `staging` | Postgres terkelola | Sandbox provider | Anonim |
| `production` | Postgres terkelola | Nyata | Klien |

Aturan: tidak ada data klien di `local`. Migrasi berjalan otomatis di `staging`, dan manual-terkontrol di `production` dengan backup sebelum eksekusi.

## 12. Keputusan Terbuka (Desain)

| # | Pertanyaan | Ketergantungan |
|---|---|---|
| D1 | Sinkron atau asinkron untuk balasan pertama ke klien? | SLA respons yang dijanjikan di S1 |
| D2 | Bentuk antrean: tabel outbox, pg-boss, atau engine eksekusi tahan gagal | Keputusan A1 di `architecture.md` |
| D3 | Kanal HITL: Slack, WhatsApp, atau halaman web internal | Kebiasaan klien pertama |
| D4 | Batas ambang keyakinan awal per jenis dokumen | Data uji nyata |
| D5 | Retensi `raw_payload` (berapa lama disimpan) | Kewajiban klien & biaya penyimpanan |

## 13. Rujukan

- Struktur dan stack: `architecture.md`
- Kebutuhan dan ruang lingkup: `prd.md`
- Aturan wajib: `rules.md`
- Tabel dan kolom: `schema.md`
