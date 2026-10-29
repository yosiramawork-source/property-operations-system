# Arsitektur Sistem S1 — Maintenance Request-to-Resolution

> **Status:** Draf v0.1 — rencana. Belum ada implementasi.
> **Tanggal:** 28 Oktober 2026
> **Context induk:** `context/architecture.md` (lapisan, stack, komponen bersama)

---

## 1. Posisi Sistem Ini

S1 adalah pemakai pertama platform. Ia **tidak** mendefinisikan ulang lapisan; ia memakai empat lapisan platform dan hanya menambahkan bagian yang khas alur pemeliharaan.

```
S1 (alur pemeliharaan)
   └── memakai → Platform (ingress, tenancy, orkestrasi, state, adapter, HITL, observability)
          └── berjalan di → Infrastruktur (Node.js, PostgreSQL, provider LLM)
```

Konsekuensi penting: **S1 tidak boleh memuat kode yang bisa dipakai sistem lain.** Kesempatan pertama untuk menaikkan sesuatu ke platform terjadi saat S2 dibangun, bukan sekarang.

## 2. Komponen S1

| Komponen | Tanggung jawab | Lapisan platform |
|---|---|---|
| **Channel Intake** | Menerima webhook WhatsApp Cloud API dan email inbound; verifikasi signature; normalisasi menjadi `maintenance.request.received` | L1 |
| **Property Matcher** | Mencocokkan teks/tag properti ke master properti tenant; skor kecocokan | L3 (deterministik + fuzzy) |
| **Request Extractor** | Mengubah pesan bebas menjadi objek terstruktur (kategori, urgensi, akses, kontak) | L3 |
| **Urgency Rule Engine** | Menaikkan urgensi berdasarkan kata kunci dan kategori berisiko; tidak dapat diturunkan oleh model | L3 |
| **Duplicate Detector** | Mencari permintaan serupa (properti sama, kategori sama, jendela waktu, kemiripan teks) | L3 |
| **Triage Gate** | Memutuskan: otomatis, minta info, atau eskalasi ke manusia — beserta alasannya | L2/L3 |
| **Work Order Writer** | Membuat work order lokal dan/atau menulis ke PMS lewat adapter | L4 |
| **Notifier** | Mengirim balasan ke pelapor dan ringkasan ke coordinator; idempoten | L4 |
| **Status Tracker** | Mencatat transisi status domain dan membangun timeline | L2 |
| **Exception Queue** | Menyajikan tugas HITL: data kurang, duplikat, keyakinan rendah | L4 |
| **Reporter** | Menghitung metrik sistem dan mengeksposnya sebagai KPI | L4 |

## 3. Alur Data

```
WhatsApp / Email
      │  (webhook)
      ▼
Channel Intake ──► events (payload ternormalisasi, raw disimpan)
      │
      ▼
workflow_run (RECEIVED → VALIDATING)
      │
      ├─► Request Extractor ──► kandidat objek + skor keyakinan per field
      │
      ├─► Property Matcher ──► property_id atau null
      │
      ├─► Urgency Rule Engine ──► urgensi final (model hanya usul)
      │
      └─► Duplicate Detector ──► kandidat duplikat (atau kosong)
      │
      ▼
Triage Gate ─┬─ data kurang / ambigu / duplikat ──► NEEDS_HUMAN ──► Exception Queue
             │                                                        │
             │                                     keputusan manusia ┘
             ▼
        READY → EXECUTING
             │
             ├─► Work Order Writer (lokal/PMS, idempoten)
             ├─► Notifier (pelapor + coordinator, idempoten)
             └─► Status Tracker (timeline)
             ▼
        COMPLETED (run) — permintaan tetap hidup sampai `closed`
```

## 4. Batas Sistem

**Milik S1:** aturan kategori & urgensi, aturan duplikat, skema ekstraksi, template notifikasi, definisi status domain, tabel `s1_*`, metrik KPI.

**Milik platform:** verifikasi webhook, isolasi tenant, penyimpanan status run, idempotency, adapter provider, kanal HITL, logging & alerting, cost ledger.

**Tidak dimiliki siapa pun (di luar sistem):** penjadwalan teknisi, harga vendor, penagihan, akuntansi.

## 5. Dependensi

| Dependensi | Wajib untuk fase 1? | Bila tidak tersedia |
|---|---|---|
| WhatsApp Cloud API (akses & nomor) | Tidak (Fase 1b) | Fase 1a berjalan dari email saja; WhatsApp tidak diklaim sudah ada |
| Email inbound | Ya — polling IMAP mailbox khusus (ADR-0003) | Tanpa mailbox, tidak ada intake sama sekali |
| Master properti klien | Ya (minimal daftar alamat/unit) | Tanpa ini, `Property Matcher` tidak bisa berjalan; fase 1 tertahan |
| Akses tulis PMS (AppFolio/Buildium) | Tidak | Work order disimpan lokal + ekspor CSV; dinyatakan ke klien |
| Provider LLM | Ya | Tidak ada fallback yang berguna; kegagalan provider = antrean tertunda, bukan data hilang |

## 6. Keputusan Arsitektur yang Sudah Diambil

| # | Keputusan | Alasan |
|---|---|---|
| S1-A1 | Urgensi ditentukan aturan deterministik; model hanya memberi usulan | Keselamatan tidak boleh bergantung pada model |
| S1-A2 | Duplikat dideteksi sebelum penulisan work order, bukan sesudah | Lebih murah mencegah daripada membatalkan |
| S1-A3 | Work order lokal adalah sumber kebenaran fase 1; PMS adalah salinan | Menghindari ketergantungan pada akses yang belum tentu diberikan |
| S1-A4 | Notifikasi keluar memakai template tetap, bukan teks bebas dari model | Mencegah janji/komitmen yang tidak sah kepada penyewa |
| S1-A5 | Vendor tidak berinteraksi langsung dengan sistem pada fase 1 | Menghindari kanal masuk kedua yang belum dirancang |

## 7. Keputusan Terbuka

| # | Pertanyaan | Bergantung pada |
|---|---|---|
| S1-D1 | Satu nomor WhatsApp per tenant atau satu nomor bersama? | Biaya & kebijakan Meta, kebutuhan klien |
| S1-D2 | Ambang kemiripan teks untuk duplikat | Data uji nyata |
| S1-D3 | Apakah lampiran (foto) diunduh pada fase 1 atau hanya direferensikan | Kebijakan retensi klien |
| S1-D4 | Siapa penerima ringkasan coordinator: individu atau kanal tim | Struktur tim klien |

## 8. Rujukan

- Kebutuhan & ruang lingkup: `prd.md`
- State machine & aturan: `design.md`
- Aturan wajib: `rules.md`
- Tabel & kolom: `schema.md`
- Platform: `../../context/architecture.md`
