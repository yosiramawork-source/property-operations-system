# Arsitektur Platform — Operator Platform

> **Status:** Draf v0.1 — dokumen rencana. Belum ada implementasi.
> **Tanggal:** 28 Oktober 2026
> **Ruang lingkup dokumen:** konteks induk (platform level), bukan detail satu sistem.
> **Dokumen saudara:** `prd.md` (mengapa & untuk siapa), `design.md` (pola & konvensi lintas sistem), `rules.md` (aturan wajib), `schema.md` (model data bersama).

---

## 1. Tujuan Dokumen

Dokumen ini menjelaskan struktur teknis platform secara keseluruhan: lapisan sistem, komponen bersama, batas tanggung jawab, teknologi yang dipilih beserta alasannya, dan keputusan yang sengaja belum diambil.

Dokumen ini **tidak** menjelaskan kebutuhan bisnis satu sistem tertentu. Detail tersebut ada di `context/` milik masing-masing sistem.

## 2. Apa Itu "Platform" di Sini

Platform adalah fondasi teknis yang dipakai berulang oleh beberapa sistem operasional untuk klien yang berbeda. Platform **bukan** produk SaaS dan **bukan** kumpulan workflow.

Definisi kerja:

- **Platform** = komponen yang nilainya tidak bergantung pada satu alur bisnis: ingress event, isolasi tenant, penyimpanan status, idempotency, adapter integrasi, HITL, observability, audit, evaluasi.
- **Sistem** = satu alur bisnis utuh yang berdiri di atas platform, misalnya "Maintenance Request-to-Resolution".
- **Klien/tenant** = satu perusahaan yang sistemnya kita operasikan.

Arah dependensi bersifat satu arah dan tidak boleh dibalik:

```
Sistem  →  Platform  →  Infrastruktur (Postgres, runtime, provider LLM)
```

Platform tidak boleh mengimpor kode milik sistem tertentu. Jika dua sistem butuh perilaku yang sama, perilaku itu naik ke platform; jika hanya satu sistem yang butuh, ia tetap di dalam sistem tersebut.

## 3. Prinsip Arsitektur

1. **Keandalan mengalahkan kecerdasan.** Nilai jual sistem adalah "tidak pernah salah diam-diam", bukan "memakai model terbaru".
2. **Deterministik dulu, LLM kemudian.** Angka, uang, tanggal, dan keputusan kelayakan dihitung dengan kode deterministik. LLM dipakai untuk membaca input tidak terstruktur dan mengusulkan, bukan untuk menghitung atau memutuskan sendiri.
3. **Status harus eksplisit.** Setiap pekerjaan punya baris status di database. Status tidak boleh hanya "hidup" di dalam memori eksekusi workflow.
4. **Efek samping wajib idempoten.** Setiap penulisan ke sistem eksternal membawa kunci idempotensi. Pengulangan eksekusi tidak boleh menciptakan pembayaran, tagihan, atau tiket ganda.
5. **Manusia adalah gerbang untuk tindakan berisiko.** Tindakan yang mengeluarkan uang, mengubah data master, atau berkomitmen ke pihak ketiga wajib melewati persetujuan manusia.
6. **Isolasi tenant sejak baris pertama.** Skema dan kode ditulis untuk banyak tenant sejak awal, meskipun deployment pertama hanya melayani satu klien.
7. **Observability dan audit adalah fitur, bukan tambahan.** Sistem yang tidak bisa dijelaskan kegagalannya tidak dianggap selesai.
8. **Modular monolith lebih dulu.** Satu repository, satu proses deploy, modul dengan batas jelas. Pemisahan layanan hanya jika ada alasan operasional nyata.
9. **Sederhana yang bisa dijelaskan.** Pemilik proyek harus mampu menjelaskan alur, tanggung jawab modul, dan penanganan kegagalan setiap komponen. Abstraksi yang tidak bisa dijelaskan berarti belum layak masuk.

## 4. Empat Lapisan Eksekusi

| Lapisan | Komponen inti | Tanggung jawab | Yang **bukan** tanggung jawabnya |
|---|---|---|---|
| **L1 — Ingress & Tenant Security Gateway** | HTTP receiver (Express/TypeScript), verifikator signature HMAC, rate limiter, resolver tenant, broker kredensial terenkripsi | Menerima event dari WhatsApp Cloud API, email inbound, webhook CRM/PMS; memverifikasi keaslian payload; menetapkan `tenant_id`; menyuntikkan kredensial ber-scope minimum | Logika bisnis, parsing dokumen, keputusan apa pun |
| **L2 — Durable Orchestration & State Plane** | Engine eksekusi tahan gagal, PostgreSQL sebagai state store dan idempotency store, tabel `workflow_runs` / `workflow_steps` | Menjamin pekerjaan berlanjut dari checkpoint terakhir; menahan eksekusi (`waitForEvent`) berjam-jam tanpa biaya komputasi aktif; mencegah langkah yang sudah berhasil diulang | Membaca dokumen, memanggil LLM, memutuskan validitas data |
| **L3 — Agentic Execution, Model Router & Evaluation** | Router multi-model, validator skema (Zod), pemeriksa aturan deterministik, pencatat evaluasi | Mengekstrak input tak terstruktur menjadi objek tervalidasi; memberi skor keyakinan; memeriksa konsistensi matematis; mencatat performa terhadap golden dataset | Menulis ke sistem klien, mengirim uang, menyetujui pengecualian |
| **L4 — Idempotent Side-Effects, HITL & Observability** | Adapter ERP/CRM yang dapat dipakai ulang, kartu persetujuan HITL, dead-letter queue + replay, logging terstruktur, alerting 4 lapis, dashboard KPI | Menulis transaksi bersih ke sistem klien dengan kunci idempotensi eksternal; mengarahkan kasus anomali ke staf klien; mengarantina kegagalan permanen agar bisa di-*replay*; memisahkan dashboard bisnis dari log teknis | Menentukan isi transaksi (itu tugas L2/L3) |

Aturan lintas lapisan:

- Setiap lapisan hanya boleh memanggil lapisan di bawahnya melalui kontrak yang didefinisikan di `design.md`.
- L3 tidak pernah menulis langsung ke sistem eksternal. Semua penulisan lewat L4.
- L1 tidak pernah memanggil LLM.

## 5. Komponen Bersama (Shared Core)

| Komponen | Fungsi | Dipakai oleh |
|---|---|---|
| **Tenant Registry & Config** | Daftar tenant, konfigurasi per tenant, pemetaan sistem yang aktif | Semua lapisan |
| **Credential Broker** | Menyimpan dan menyuntikkan kredensial per tenant dengan scope minimum; tidak pernah mengekspos secret ke log | L1, L4 |
| **Event Envelope** | Format standar pembungkus event (`event_id`, `tenant_id`, `source`, `type`, `occurred_at`, `payload`, `schema_version`) | L1 → L2 |
| **State & Idempotency Store** | `workflow_runs`, `workflow_steps`, `idempotency_keys`, `external_object_map` | L2, L4 |
| **Adapter Registry** | Kumpulan adapter per provider: QuickBooks, Xero, NetSuite, HubSpot, GoHighLevel, AppFolio, Buildium, WhatsApp Cloud API, Gmail/Graph | L4 |
| **HITL Service** | Membuat, mengirim, menunggu, dan mencatat keputusan manusia (approve/edit/reject) | L3, L4 |
| **DLQ & Replay** | Mengarantina kegagalan permanen, menyediakan pemutaran ulang satu klik dengan kunci idempotensi yang sama | L2, L4 |
| **Observability** | Log terstruktur, trace, metrik, alerting 4 lapis | Semua |
| **Evaluation Harness** | Golden dataset, evaluasi offline sebelum rilis, evaluasi online di produksi | L3 |
| **Cost Ledger** | Mencatat pemakaian token dan biaya per tenant, per sistem, per run | L3 |
| **Email keluar bertemplate, sekali saja** (ADR-0014) | `src/platform/notifications/send-once.ts`: pesan baris notifikasi, kirim, tandai hasil; Message-ID; menolak alamat sendiri; `undeliverable` tanpa retry; error lain dilempar agar di-retry. Setiap sistem tetap punya tabel notifikasinya sendiri (`s1_notifications`, `s3_notifications`) dan mendeklarasikannya lewat modul sistemnya (`notificationTables`); nama tabel tidak pernah datang dari input. Langkah sesudah kirim yang khas sistem (S1: `first_response_at`, timeline) tetap di kode sistem. Sejak ADR-0017 butir 6, platform juga mencari kiriman dari Message-ID yang dibawa balasan (`findNotificationsByMessageIds`); urutan petunjuk tetap milik sistem. Sejak ADR-0018 butir 4, email boleh punya `From` sendiri (S4 dari alias `+procurement`); tanpa itu `SMTP_FROM` | L4 (S1, S3, S4) |
| **Pantulan email** (ADR-0019) | `src/platform/adapters/email/normalize.ts` membaca laporan pengiriman (RFC 3464); `src/platform/notifications/bounces.ts` mencari baris notifikasi dengan Message-ID dan penerima yang sama, menandainya `undeliverable`, lalu memanggil hook sistem (`onEmailBounced`) dalam transaksi yang sama untuk menulis linimasa. Hanya kegagalan akhir yang dihitung; tidak ada email keluar | L1, L4 (S1, S3, S4) |
| **Alamat sendiri** (ADR-0017 butir 6) | `src/platform/adapters/email/addresses.ts`: `isOwnAddress` (alamat platform dan semua alamat masuk sistem, termasuk varian plus-nya), `baseAddress`, `isNoReply`. Dipakai sebelum menulis ke alamat yang tidak ditulis sistem sendiri | L4 (S3, S4) |
| **Pembaca dokumen dan pengurai nilai** (ADR-0017 butir 5) | `src/platform/documents/pdf-text.ts`: teks PDF lokal dengan `unpdf` (scan, terkunci, rusak, terlalu panjang dilaporkan sebagai status). `src/shared/`: uang sebagai bilangan bulat (`money.ts`), tanggal tertulis (`dates.ts`), normalisasi nama vendor (`vendor-name.ts`), "benar-benar tertulis" termasuk angka utuh (`written.ts`), dan aturan hitungan subtotal–pajak–total–baris (`arithmetic.ts`). Dipindah dari S2 tanpa mengubah perilaku | L3 (S2, S4) |

Komponen di atas dibangun **hanya ketika sistem pertama membutuhkannya**. Tabel ini adalah inventaris rencana, bukan izin membangun semuanya sekaligus; urutan pembangunan mengikuti kebutuhan sistem yang sedang dikerjakan.

## 6. Bagaimana Sebuah Sistem Berdiri di Atas Platform

Setiap sistem wajib:

1. Mendefinisikan **state machine**-nya sendiri (status, transisi, kondisi gagal) di `context/design.md` miliknya.
2. Memilih **subset adapter** yang dipakai; tidak semua adapter relevan.
3. Menyediakan **golden dataset** dan metrik akurasi untuk bagian yang memakai LLM.
4. Mendefinisikan **definisi KPI bisnis** yang dilaporkan ke klien.
5. Menambahkan tabelnya sendiri dengan prefiks sistem (`s1_`, `s2_`, …) dan tidak mengubah tabel inti platform tanpa persetujuan.
6. Mendeklarasikan **kontrak event** yang ia konsumsi dan hasilkan.
7. Menyediakan satu **modul sistem** (`src/systems/<key>/system.ts`: pipeline, handler email, rute) dan mendaftarkannya di `src/systems/registry.ts`. Worker, poller, dan server membaca daftar itu; platform sendiri tidak mengimpornya (ADR-0011).

Sistem tidak boleh: menambahkan kolom ke tabel inti, membuat koneksi database sendiri, menyimpan kredensial di file, atau memanggil provider LLM tanpa melalui router L3.

Hubungan antar sistem (ADR-0011): sistem tidak mengimpor kode sistem lain dan tidak menulis ke tabel sistem lain. Data sistem lain hanya dibaca lewat view berversi milik sistem penyedia (`<sistem>_<nama>_v<n>`), selalu dengan `tenant_id`, tanpa foreign key ke tabel sistem lain. Yang dibutuhkan dua sistem naik ke platform.

## 7. Stack dan Alasan Pemilihan

| Kebutuhan | Pilihan | Alasan | Alternatif yang ditolak | Kapan ditinjau ulang |
|---|---|---|---|---|
| Bahasa & runtime | Node.js 24 + TypeScript | Sudah dikuasai; dukungan tipe bawaan tanpa build step; `node --test` memadai untuk pengujian awal | Go/Rust (kurva belajar terlalu mahal untuk tahap ini), Python (ekosistem data lebih kaya tetapi fokus proyek adalah integrasi sistem) | Jika muncul kebutuhan komputasi berat atau tim bertambah |
| Database | PostgreSQL 16 | Transaksi, `UNIQUE` constraint sebagai penjaga idempotensi, `JSONB`, matang untuk audit | SQLite (tidak cocok untuk banyak klien dan konkurensi tulis), MongoDB (tidak menjamin integritas transaksi yang menjadi inti nilai) | Tidak dalam waktu dekat |
| Validasi data | Zod | Skema sebagai kode, tipe ikut terinferensi, pesan error jelas | Validator manual (mahal dipelihara), JSON Schema murni (tanpa tipe) | — |
| HTTP layer | Express | Sudah familiar; cukup untuk webhook receiver | Fastify (lebih cepat, ditunda sampai ada bukti kebutuhan) | Jika throughput jadi kendala nyata |
| Eksekusi tahan gagal | Engine dengan checkpoint-resume (Trigger.dev/Inngest) **atau** pola outbox + worker berbasis PostgreSQL | Pekerjaan multi-langkah harus bisa dilanjutkan tanpa mengulang langkah awal | Temporal/Restate (kompleksitas operasional terlalu tinggi untuk 1 orang di tahap ini) | Setelah sistem pertama stabil; keputusan final ditunda (lihat §9) |
| Otomasi konektor | n8n **hanya sebagai konektor**, dalam container terisolasi per tenant | Cepat untuk konektor non-kritis; tidak boleh menjadi inti orkestrasi | n8n sebagai otak sistem (melanggar prinsip status eksplisit dan membawa batasan lisensi) | Jika batasan lisensi menghambat (lihat `rules.md` §6) |
| LLM | Router multi-provider (Anthropic/OpenAI/Gemini) melalui satu antarmuka | Menghindari ketergantungan satu vendor; memungkinkan pemilihan model per tugas | Satu vendor tunggal (risiko harga dan kualitas) | Berkelanjutan |
| Observability | Log JSON terstruktur + OpenTelemetry; Langfuse untuk jejak LLM pada tahap berikutnya | Standar, tidak mengunci vendor | Solusi berbayar penuh sejak awal (biaya belum justified) | Tahap 2 |
| Deployment lokal | Docker Compose (Postgres + app) | Reproducible, dekat dengan produksi | Menjalankan Postgres langsung di host (rawan drift) | — |

Catatan: `node:sqlite` hanya dipakai untuk skrip sekali pakai di luar jalur produksi. Jalur aplikasi selalu PostgreSQL agar tidak terjadi perbedaan dialek SQL antara lokal dan produksi.

## 8. Alur Umum Satu Event

```
Sumber (WhatsApp / Email / Webhook CRM / PMS)
        │
        ▼
[L1] verifikasi signature → resolve tenant → rate limit → normalisasi ke Event Envelope
        │
        ▼
[L2] buat workflow_run (status=RECEIVED) → tulis idempotency_key → enqueue langkah pertama
        │
        ▼
[L3] ekstraksi terstruktur (LLM) → validasi Zod → cek aturan deterministik → skor keyakinan
        │
        ├── keyakinan rendah / anomali / melewati ambang → [L4] HITL (status=WAITING_HUMAN)
        │                                                        └── keputusan manusia → lanjut / tolak
        ▼
[L4] tulis ke sistem klien dengan idempotency_key eksternal → catat external_object_map
        │
        ▼
[L2] status=COMPLETED → [L4] audit log + metrik KPI → selesai
        │
        └── gagal permanen → DLQ (status=FAILED_TERMINAL) → alert → replay manual
```

Status dan transisi formal ada di `design.md` §3.4.

## 9. Keputusan yang Sengaja Belum Diambil

| # | Keputusan | Mengapa ditunda | Pemicu keputusan |
|---|---|---|---|
| A1 | Engine eksekusi tahan gagal: Trigger.dev, Inngest, atau outbox + worker sendiri | Bergantung pada kompleksitas nyata sistem pertama; memilih terlalu awal berisiko menambah dependensi yang tidak perlu | Spesifikasi sistem pertama disetujui |
| A2 | Strategi multi-tenant: satu database dengan `tenant_id`, atau satu schema/database per tenant | Deployment pertama hanya satu klien; keputusan ini memengaruhi biaya operasional, bukan kebenaran data | Klien kedua masuk pembicaraan |
| A3 | Hosting (VPS, Railway, Supabase, atau lain) | Belum ada beban nyata untuk diukur | Sistem pertama siap diuji dengan data klien |
| A4 | Apakah dashboard klien dibangun sendiri atau memakai alat BI | Dashboard bukan inti nilai engineering | Setelah KPI sistem pertama disepakati |
| A5 | Batas biaya LLM per tenant per bulan | Butuh data volume nyata | Setelah 30 hari pemakaian |

## 10. Risiko Arsitektural

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Over-engineering: platform dibangun sebelum ada satu sistem yang jalan | Waktu habis tanpa bukti | Bangun komponen hanya saat sistem pertama membutuhkannya (lihat §5) |
| Ekstraksi LLM tidak stabil antar format dokumen | Data salah masuk ke sistem klien | Validasi skema, pemeriksaan matematis deterministik, HITL pada kasus di bawah ambang keyakinan |
| Batasan lisensi n8n (Sustainable Use License) | Tidak boleh memberi klien akses editor; Embed berbayar | n8n hanya konektor internal, tanpa akses klien (lihat `rules.md` §6) |
| Kebocoran data antar tenant | Kehilangan kepercayaan, risiko hukum | `tenant_id` wajib di setiap query, kredensial terisolasi, uji isolasi |
| Ketergantungan satu orang | Operasional berhenti saat pemilik tidak tersedia | Runbook, alerting otomatis, dokumentasi yang cukup untuk dioperasikan ulang |
| Ketidaksesuaian dokumentasi dan kode | Keputusan hilang, sistem tidak bisa dipelajari | `rules.md` §1 dan §8 |

## 11. Rujukan

- Kebutuhan bisnis dan ruang lingkup platform: `prd.md`
- Pola, kontrak, dan konvensi teknis: `design.md`
- Aturan wajib dan larangan: `rules.md`
- Model data dan kontrak data: `schema.md`
- Aturan kerja jangka panjang proyek: master context proyek
- Profil karier dan kapasitas pemilik: `CAREER_PROFILE.md` di root `C:\main builder\project\`
