# Arsitektur Sistem S2 — Invoice Capture & Work-Order Matching

> **Status:** Disetujui (18 November 2026). Dibangun dan diuji 19 November 2026; fase laptop **lulus dengan catatan**, disetujui pemilik 20 November 2026 (`docs/reports/s2-laptop-resilience.md` §10).
> **Tanggal:** 18 November 2026
> **Context induk:** `context/architecture.md` (lapisan, stack, komponen bersama)

---

## 1. Posisi Sistem Ini

S2 adalah pemakai kedua platform, dan sistem pertama yang membaca data sistem lain.

```
S2 (invoice vendor)  ──baca saja, lewat view──►  S1 (work order)
   └── memakai → Platform (ingress email, tenancy, orkestrasi, state, HITL, observability)
          └── berjalan di → Infrastruktur (Node.js, PostgreSQL, gateway LLM)
```

`systems/s1-maintenance/context/architecture.md` §1 sudah memperkirakan ini: kesempatan pertama menaikkan sesuatu ke platform terjadi saat S2 dibangun. Sekarang ada dua pemakai nyata, jadi `context/rules.md` §9.5 (dilarang membuat abstraksi bersama sebelum ada dua pemakai) tidak lagi menghalangi. Bagian yang naik ke platform tercatat di §5 dan ADR-0011.

## 2. Komponen S2

| Komponen | Tanggung jawab | Lapisan platform |
|---|---|---|
| **Invoice Intake** | Menerima email dari router email platform, memecahnya menjadi satu event per PDF (atau satu untuk badan email), menyimpan dokumen | L1 |
| **Document Reader** | Mengambil teks dari PDF dengan pustaka lokal; menandai PDF tanpa teks, terkunci, rusak, atau terlalu besar | L3 (deterministik) |
| **Invoice Extractor** | Mengubah teks menjadi objek invoice tervalidasi Zod lewat router LLM | L3 |
| **Money Checker** | Mengubah angka tertulis menjadi satuan terkecil, memeriksa hitungan, memastikan angka benar-benar tertulis di dokumen | L3 (deterministik) |
| **Vendor Resolver** | Mencocokkan pengirim dan nama vendor dengan master vendor | L3 (deterministik) |
| **Duplicate Guard** | Mencari invoice yang sama (persis atau mirip) | L3 (deterministik) |
| **Work Order Matcher** | Mencari nomor MR di teks dengan kode, membaca work order lewat view kontrak S1, memeriksa status dan vendornya | L3 (deterministik) |
| **Match Gate** | Menggabungkan semua hasil cek: `matched`, `duplicate`, atau antrean periksa, beserta alasannya | L2/L3 |
| **Match Recorder** | Mencatat pasangan invoice–work order dengan penjaga unik di database | L4 (lokal) |
| **Review Queue** | Menyajikan tugas HITL S2 di `/ui` dan menerima keputusan | L4 |
| **Exporter** | Membuat batch CSV dari invoice `matched`; unduhan ulang menghasilkan berkas yang sama | L4 |
| **Reporter** | Menghitung metrik S2 dan menambah bagian S2 di laporan mingguan | L4 |

## 3. Alur Data

```
Email ke <mailbox>+invoices@…
      │  (poller platform, satu koneksi IMAP bersama S1)
      ▼
Router email platform ──► alamat tujuan milik s2-invoices?
      │
      ▼
Invoice Intake ──► events (satu per PDF, atau satu per email tanpa PDF)
      │             dokumen disimpan di penyimpanan lampiran platform
      ▼
workflow_run (RECEIVED → VALIDATING)
      │
      ├─► Document Reader ──► teks, atau "tidak terbaca" ──────────────┐
      ├─► Invoice Extractor ──► objek invoice + keyakinan per field     │
      ├─► Money Checker ──► nominal dalam sen + hasil cek hitungan       │
      ├─► Vendor Resolver ──► vendor_id atau tidak dikenal               │
      ├─► Duplicate Guard ──► duplikat persis / mirip / bersih           │
      └─► Work Order Matcher ──► work order lewat view s1_work_order_lookup_v1
      │                                                                 │
      ▼                                                                 │
Match Gate ─┬─ duplikat persis ──► duplicate (selesai, tanpa manusia)   │
            ├─ ada cek gagal ──► NEEDS_HUMAN ──► Review Queue ◄─────────┘
            │                                        │ keputusan manusia
            ▼                                        ▼
       READY → EXECUTING ──► Match Recorder ──► matched
                                                     │
                                       Exporter (manusia memicu) ──► exported
```

## 4. Batas Sistem

**Milik S2:** skema ekstraksi invoice, aturan cek dan gerbang, master vendor, status domain invoice, tabel `s2_*`, format ekspor CSV, metrik S2.

**Milik platform:** router email dan poller, penyimpanan lampiran, isolasi tenant, status run, idempotency, HITL, logging dan alert, cost ledger, halaman login `/ui`.

**Milik S1, dibaca S2 lewat kontrak:** nomor MR, status work order, vendor yang ditugaskan, properti. S2 **tidak pernah** menulis ke tabel `s1_*` dan tidak mengimpor kode `src/systems/s1-maintenance/` (ADR-0011).

**Di luar sistem:** pembayaran, software akuntansi, harga yang disetujui, kontrak vendor, rekening bank vendor.

## 5. Perubahan Platform yang Dibutuhkan

Rinciannya di ADR-0011. Ringkasnya:

| Perubahan | Kenapa | Dampak ke S1 |
|---|---|---|
| Alamat masuk per sistem (`tenant_systems.config.inbound_addresses`), satu alamat tepat milik satu (tenant, sistem) | Saat ini alamat tersimpan di level tenant; begitu S1 dan S2 aktif, alamat S1 juga cocok untuk S2 | Alamat S1 dipindah oleh migrasi; perilaku S1 tidak berubah |
| Router email di poller: satu poll, setiap email diteruskan ke fungsi ingest sistem pemilik alamatnya | `scripts/poll-email.ts` sekarang memanggil ingest S1 langsung | Poller S1 menjadi pemakai pertama router |
| Worker memuat pipeline semua sistem | `scripts/worker.ts` hanya mengimpor pipeline S1 | Tidak ada |
| Konstanta `SYSTEM_KEY = 's1-maintenance'` keluar dari `src/platform/config.ts` | Platform tidak boleh mengenal sistem tertentu (`context/architecture.md` §2) | Konstanta pindah ke kode S1 |
| Penyimpanan lampiran naik ke platform | Kode tulis lampiran ada di ingest S1; menyalinnya ke S2 dilarang (`context/rules.md` §9.6) | Ingest S1 memanggil fungsi platform |
| View kontrak `s1_work_order_lookup_v1` | S2 butuh data work order tanpa bergantung pada bentuk tabel S1 | View baru milik S1; tabel S1 tidak berubah |
| Navigasi `/ui` untuk dua sistem | Halaman S2 memakai login dan layout yang sama | Satu tautan baru di layout |

## 6. Dependensi

| Dependensi | Wajib untuk fase 1? | Bila tidak tersedia |
|---|---|---|
| Mailbox Gmail uji yang sama dengan S1 | Ya | Tidak ada intake |
| Pustaka teks PDF lokal: `unpdf` 2.1.0 (dikunci persis; pembungkus pdf.js, MIT, ±3,2 MB, tanpa dependensi lain; disetujui pemilik 19 November 2026) | Ya. Biaya: nol. Data yang dikirim: tidak ada, berjalan di mesin sendiri. Cara keluar: satu berkas, `src/platform/documents/pdf-text.ts` (dipindah dari kode S2 untuk S4, ADR-0017 butir 5); ganti dengan `pdfjs-dist` tanpa mengubah bagian lain | PDF tidak bisa dibaca; semua invoice PDF masuk antrean manusia |
| Gateway LLM laptop, DeepSeek-V4.1-Flash (ADR-0007) | Ya | Run tertunda (`RETRY_SCHEDULED`), lalu DLQ; invoice tidak hilang |
| Data work order S1 lewat view | Ya | Semua invoice masuk antrean dengan alasan `reference_not_found` |
| Master vendor (CSV) | Ya | Semua invoice masuk antrean dengan alasan `unknown_vendor` |
| Penulis PDF untuk uji dan simulator | Ya, untuk fase laptop | Ditulis sendiri tanpa dependensi (`src/dev/pdf-writer.ts`), cukup untuk invoice sintetis, scan tiruan, dan PDF bersandi |
| Software akuntansi klien | Tidak | Ekspor CSV, dicatat manual |

## 7. Keputusan Arsitektur yang Sudah Diambil

| # | Keputusan | Alasan |
|---|---|---|
| S2-A1 | Angka uang dihitung dan diperiksa kode; model hanya menyalin angka seperti tertulis | `context/rules.md` §4.2; model bisa salah membaca atau mengarang angka |
| S2-A2 | Nomor MR dicari dengan pola di kode, bukan diambil dari keluaran model saja | Nomor yang dikarang model tidak boleh bisa membuat invoice cocok |
| S2-A3 | S2 membaca S1 hanya lewat view berversi, tanpa foreign key ke tabel S1 | S1 boleh mengubah tabelnya selama view tetap sama; satu titik kontrak yang bisa diuji |
| S2-A4 | Penjaga duplikat utama adalah indeks unik di database, bukan pemeriksaan di kode saja | Dua worker bersamaan tidak bisa sama-sama lolos pemeriksaan kode |
| S2-A5 | Satu PDF = satu invoice = satu run | Run, retry, dan keputusan manusia tetap per invoice, seperti satu email = satu permintaan di S1 |
| S2-A6 | Tidak ada pesan keluar ke vendor | Pesan ke pihak ketiga adalah komitmen; fase 1 tidak membutuhkannya |
| S2-A7 | Invoice yang sudah diekspor tidak bisa diubah lagi oleh sistem | Setelah ekspor, data sudah ada di akuntansi; koreksi dilakukan di sana |

## 8. Keputusan Terbuka

| # | Pertanyaan | Bergantung pada |
|---|---|---|
| ~~S2-D1~~ | ~~Pustaka teks PDF yang dipakai~~ | Diputuskan 19 November 2026: `unpdf` 2.1.0 (§6). `pdfjs-dist` resmi ditolak karena ±37 MB dan lebih repot di Node |
| S2-D2 | Apakah S1 menyimpan biaya disetujui atau memilih vendor dari daftar | Rasio `vendor_mismatch` di uji ketahanan; PRD Q4 |
| S2-D3 | Peran `finance` dan pemisahan tugas | Pengguna nyata; PRD Q2 |
| S2-D4 | Mailbox terpisah untuk klien nyata | Kebiasaan klien; router alamat sudah mendukungnya tanpa mengubah S2 |

## 9. Rujukan

- Kebutuhan & ruang lingkup: `prd.md`
- Status, cek, dan gerbang: `design.md`
- Aturan wajib: `rules.md`
- Tabel & kolom: `schema.md`
- Platform: `../../context/architecture.md`
- Perubahan platform: `../../docs/adr/0011-platform-dua-sistem.md`
