# Rencana Implementasi S2 — Invoice Capture & Work-Order Matching (Fase 1)

> **Status:** Task 1–10 dikerjakan 19–20 November 2026. Fase laptop **lulus dengan catatan**, disetujui pemilik 20 November 2026 (`docs/reports/s2-laptop-resilience.md` §10).
> **Tanggal:** 18 November 2026
> **Sistem:** `s2-invoices`
> **Untuk:** pemilik proyek (persetujuan), lalu implementer
> **Rujukan spec:** `systems/s2-invoices/context/{prd,architecture,design,rules,schema}.md`, ADR-0010, ADR-0011

**Tujuan:** invoice vendor yang masuk lewat email berakhir di tepat satu tempat, yaitu "cocok dengan satu work order S1" atau "menunggu manusia dengan alasan yang jelas", tanpa ada yang dibayar dua kali dan tanpa ada yang hilang.

**Arsitektur:** platform dipakai apa adanya, ditambah empat perubahan agar bisa melayani dua sistem (ADR-0011). S2 menambah satu pipeline, tabel `s2_*`, halaman `/ui` sendiri, dan membaca S1 lewat satu view.

**Stack tambahan:** satu pustaka teks PDF berbasis pdf.js (`dependencies`, dipilih di Task 3) dan satu pustaka penulis PDF (`devDependencies`, untuk simulator vendor). Keduanya dicatat sesuai `context/rules.md` §6.4.

---

## 0. Gerbang

1. **Terpenuhi 18 November 2026.** Pemilik menyetujui ruang lingkup dan kriteria penerimaan (`prd.md` §4–§6) serta ADR-0010 dan ADR-0011.
2. **Terpenuhi 18 November 2026 pukul 20:41.** Run kontinu S1 harus selesai dulu, karena Task 1 mengubah poller dan worker yang dipakai run itu. Pemilik menutup fase laptop S1 malam itu dengan run yang dipersingkat (sekitar 5 jam; ADR-0009, riwayat 18 November malam), jadi Task 1 tidak lagi menunggu 19 November.
3. Setiap task berakhir dengan bukti uji (perintah + hasil), bukan klaim, lalu sesi pembelajaran singkat: pemilik menjelaskan kembali apa yang dibangun.

Aturan yang mengikat semua task: `docs/working-agreements.md` §3 (tidak ada implementasi di luar ruang lingkup, tidak ada commit atas nama pemilik, tidak ada klaim tanpa bukti), `systems/s2-invoices/context/rules.md`.

---

## Task 1 — Platform untuk dua sistem (ADR-0011)

> **Status (19 November 2026): selesai.** Gelombang S1 10 email di mailbox sungguhan setelah migrasi 011: 10/10 tuntas, 0 gagal. Migrasi `011_inbound_addresses_per_system.sql`; `src/platform/adapters/email/router.ts`, `src/platform/storage/attachments.ts`, `src/platform/system-module.ts`; `src/systems/registry.ts`, `src/systems/s1-maintenance/system.ts`, `system-key.ts`; poller, worker, dan server membaca registry. `npm run verify`: typecheck bersih, 248 tes lulus, 0 gagal (237 sebelumnya + 11 baru: router 7, registry 2, migrasi 011 1, onboarding 1). Database dev dimigrasi pada fase laptop. Navigasi `/ui` antar sistem dipindah ke Task 7, saat halaman S2 ada.

**Tujuan:** S1 berjalan persis seperti sebelumnya, tetapi platform tidak lagi mengenal S1 secara khusus.

- Migrasi platform: `inbound_addresses` pindah ke `tenant_systems.config`; alamat S1 dipindah; satu alamat tepat milik satu (tenant, sistem).
- Registry sistem: daftar pipeline, handler ingest email, rute HTTP, dan halaman `/ui` per sistem. `scripts/worker.ts`, `scripts/poll-email.ts`, dan `scripts/serve.ts` membaca registry, bukan mengimpor S1.
- Router email di platform (satu poll, diteruskan per alamat tujuan; `\Seen` setelah semua sistem tujuan selesai).
- `SYSTEM_KEY` pindah dari `src/platform/config.ts` ke kode S1; `context/design.md` §3.2 (`TenantContext.systemKey`) dan `context/schema.md` §3.2 (`tenant_systems.config` kini memuat `inbound_addresses`) diperbarui pada pekerjaan yang sama.
- Penyimpanan lampiran naik ke `src/platform/`; ingest S1 memakainya.
- Tugas HITL kedaluwarsa: dicek dengan membaca kode pada 19 November. `expireOverdue` mengubah run menjadi `EXPIRED`, tetapi worker tidak mengambil run `EXPIRED`, `checkAlerts` tidak punya alert untuknya, dan cabang `hitl_task_expired` di `resolve-decision.ts` S1 tidak pernah terjangkau. Tes `HITL: an expired task escalates the run instead of hanging` hanya membuktikan status `EXPIRED` dan penolakan keputusan, bukan eskalasi. Celah ini berlaku untuk S1 juga. Putuskan bersama pemilik sebelum Task 6 (usulan: alert platform untuk run `EXPIRED` yang belum ditangani), karena S2 memakai kedaluwarsa 7 hari.

**Bukti:** `npm run verify` lulus (semua tes S1 lama + tes baru: alamat S1 ke S1, alamat tak dikenal tetap belum dibaca, satu alamat di dua sistem menjadi error konfigurasi, email dengan dua alamat sistem). Satu gelombang S1 pendek (10 email) di mailbox sungguhan: hasil sama dengan sebelum perubahan.

## Task 2 — Skema, view kontrak, master vendor

> **Status:** Selesai 19 November 2026. Migrasi 012 (view S1) dan 013 (tabel S2); `npm run vendors`; `npm run s2:enable`; `fixtures/vendors-example.csv`; tabel S2 ikut dihitung dan dihapus `eraseTenant`. Tes: `setup-contract.test.ts` (6).

- Migrasi S1: view `s1_work_order_lookup_v1`; `systems/s1-maintenance/context/schema.md` ditambah bagian view ini.
- Migrasi S2: semua tabel di `systems/s2-invoices/context/schema.md` §2–§11, dengan constraint dan indeks unik parsial.
- Penghapusan tenant (`eraseTenant`) mencakup tabel `s2_*`.
- `npm run vendors`: impor CSV vendor (nama, alias, email), menolak alias yang bentrok; contoh `fixtures/vendors-example.csv` (sintetis).
- Pengaturan tenant untuk S2: baris `tenant_systems` dan konfigurasi awal (`schema.md` §12).

**Bukti:** tes migrasi; tes kontrak view (nama dan tipe kolom); tes constraint (invoice `matched` tanpa vendor ditolak database, dua invoice aktif untuk satu work order ditolak, dua invoice siap bayar dengan vendor dan nomor sama ditolak); tes isolasi tenant; tes impor vendor.

## Task 3 — Intake dan pembaca teks

> **Status:** Selesai 19 November 2026. Pustaka: `unpdf` 2.1.0 (disetujui pemilik; `pdfjs-dist` ditolak karena ±37 MB). Fixture PDF dibuat oleh `src/dev/pdf-writer.ts`, tanpa dependensi. Tes: scan, PDF bersandi, PDF rusak, badan email, kirim ulang 5×.

- Handler ingest S2 di router: satu event per PDF (`<Message-ID>#<sha256>`), satu event untuk badan email bila tidak ada PDF (`<Message-ID>#body`, tidak pernah Message-ID polos yang dipakai S1), lampiran lain dicatat tidak dibaca.
- Pilih pustaka teks PDF: bandingkan minimal dua kandidat berbasis pdf.js terhadap fixture; catat alasan, ukuran, dan lisensinya di laporan Task 3. Tidak ada data yang keluar dari mesin.
- `text_status` lengkap (`design.md` §3), batas 20 halaman / 20.000 karakter.
- Fixture sintetis: PDF berteks, PDF gambar saja (scan), PDF bersandi, PDF rusak, PDF 25 halaman, PDF tabel dua kolom, invoice di badan email.

**Bukti:** tes ingest (idempoten untuk email yang sama 5×), tes pembaca untuk setiap fixture, tidak ada fixture yang berakhir tanpa status.

## Task 4 — Golden dataset dan ekstraksi

> **Status:** Sebagian (19 November 2026). Skema Zod, prompt `invoice-extract-v1`, dan langkah `extract` selesai dan dites dengan LLM palsu. Golden dataset `fixtures/golden/invoices.json` (23 kasus sintetis, versi 1) dan `npm run eval:invoices` selesai. Mode `--offline` (salinan sempurna, tanpa model) membuktikan dataset dan cek sepakat: gerbang 23/23, 0 salah cocok diam-diam. Eval dengan model sungguhan 19 November: akurasi per field 1,0, gerbang 22/23, 0 salah cocok diam-diam (`docs/reports/eval-s2-extract-v1.md`).

- Golden dataset ≥ 20 invoice sintetis **sebelum** prompt final: variasi tata letak, pajak/tanpa pajak, nomor MR di PDF / di badan email / tidak ada / dua nomor, nama vendor dengan akhiran badan usaha, angka dengan pemisah ribuan, beberapa dokumen yang bukan invoice (quote, statement).
- Skema Zod `InvoiceExtraction`, prompt `invoice-extract-v1`, panggilan lewat router LLM.
- `npm run eval` bisa menjalankan dataset S2.

**Bukti:** laporan `docs/reports/eval-s2-extract-v1.md`: akurasi per field (informasi, target ≥ 0,90) dan jumlah kasus yang akan menghasilkan salah cocok (harus 0 setelah Task 5).

## Task 5 — Cek deterministik dan gerbang

> **Status:** Selesai 19 November 2026. `domain/checks.ts` (16 cek + gerbang), `money.ts`, `dates.ts`, `normalize.ts`. Tes: `checks.test.ts` (8), `money-dates.test.ts` (7), termasuk model yang mengarang total dan nomor MR.

- Pengurai angka, mata uang, dan tanggal; hitungan; angka harus tertulis di teks; normalisasi vendor dan nomor invoice; identifikasi vendor; duplikat persis dan mirip; pola MR; pembacaan view; kandidat; ambang; prioritas alasan.
- Semua cek sebagai fungsi murni di `src/systems/s2-invoices/domain/`, satu tes lolos dan satu tes gagal untuk setiap baris tabel `design.md` §6.

**Bukti:** tes unit; tes dengan LLM palsu yang sengaja mengarang total dan nomor MR (harus `needs_review`); eval Task 4 dijalankan ulang melewati cek: 0 salah cocok.

## Task 6 — Pipeline, HITL, keputusan

> **Status:** Selesai 19 November 2026. Langkah `prepare`, `read_text`, `extract`, `check`, `resolve_decision` (pencocokan dan baca-balik ada di langkah terakhir, bukan langkah terpisah). Alert platform `hitl_expired` dan `npm run hitl -- reopen` ditambahkan atas keputusan pemilik. S1 tidak lagi menampilkan atau menerima keputusan untuk tugas S2. Tes: `pipeline.test.ts` (18), `expired.test.ts` (2).

- Langkah pipeline: `prepare`, `read_text`, `extract`, `check`, `gate`, `resolve_decision`, `record_match`.
- Keputusan `approve` / `edit` / `reject` dengan penjaga di tepi HTTP dan di `resolve_decision` (`design.md` §11); tolak dari `matched` sebelum ekspor.
- Tugas HITL S2 kedaluwarsa 168 jam.

**Bukti:** tes integrasi dengan PostgreSQL sungguhan untuk setiap jalur; dua worker memproses dua invoice untuk satu work order bersamaan (tepat satu cocok); LLM mati → `RETRY_SCHEDULED` → DLQ → replay; view S1 hilang → DLQ dan alert, bukan "MR tidak ditemukan".

## Task 7 — Halaman `/ui` dan ekspor

> **Status:** Selesai 19 November 2026. `/ui/invoices`, detail, tiga formulir keputusan, tarik kembali sebelum ekspor, batch ekspor dengan checksum. Navigasi header kini per sistem (Maintenance, Invoices). Tes: `ui-export.test.ts` (5).

- `/ui/invoices`: antrean periksa (alasan, umur), daftar siap dibayar, detail (teks dokumen, ekstraksi, semua cek, kandidat, timeline), formulir keputusan.
- Tombol buat batch ekspor; unduh CSV dengan checksum dan perlindungan injeksi formula.

**Bukti:** tes halaman dan aksi (peran `property_manager` ditolak); tes batch idempoten (unduh dua kali, berkas identik); tes sel CSV berbahaya.

## Task 8 — Observability dan runbook

> **Status:** Selesai 19 November 2026. Alert S2 lewat `SystemModule.checkAlerts`, bagian S2 di laporan mingguan, retensi dokumen S2 di `npm run retention -- --attachments`, runbook `docs/runbooks/s2-invoice-operations.md` dengan katalog chaos S2.

- Metrik dan alert S2 (`design.md` §14), bagian S2 di laporan mingguan.
- Runbook `docs/runbooks/s2-invoice-operations.md`: menambah vendor, membaca alasan periksa, PDF tidak terbaca menumpuk, master vendor kosong, view S1 rusak, LLM mati, ekspor gagal, antrean menumpuk, katalog chaos S2.

**Bukti:** tes alert; laporan mingguan dari data uji.

## Task 9 — Simulator vendor

> **Status:** Kode selesai 19 November 2026: `npm run simulate:vendors -- prepare | send | report`, generator `src/dev/vendor-scenarios.ts` (13 jenis skenario, seed bisa diulang), invoice dari `src/dev/invoice-render.ts`. Tes generator: 2. Dijalankan pada fase laptop: `prepare` (66 ditutup, 7 terbuka), tiga gelombang, `chaos` (4 percobaan berupa email).

- `npm run simulate-vendors` (nama akhir ditentukan saat dibuat): menugaskan dan menutup work order uji lewat API S1 sebagai coordinator uji, lalu membuat PDF invoice dan mengirimnya dalam gelombang ke alamat plus S2.
- Campuran kasus: bersih, tanpa nomor MR, dua nomor MR, nomor MR salah, work order belum selesai, vendor beda, duplikat persis, invoice koreksi, hitungan salah, di atas ambang, scan, bukan invoice.
- Mengikuti batas Gmail ADR-0009 butir 4, dihitung bersama S1. `--report` membandingkan hasil dengan harapan, seperti `npm run simulate -- report` di S1.

**Bukti:** satu gelombang kecil (10 invoice) diproses dan dilaporkan.

## Task 10 — Fase laptop (ADR-0009)

> **Status:** Selesai 20 November 2026; milestone disetujui pemilik: lulus dengan catatan. 109 invoice, katalog chaos S2 10/10, run kontinu dipersingkat 2,5 jam (keputusan pemilik), gladi produksi dengan backup dan restore, ekspor 48 invoice. Dua kesalahan aturan duplikat ditemukan dan diperbaiki (`75fcdfb`). Invoice manual pemilik diproses 20 November (setelah dikeluarkan dari folder Spam Gmail).

- Minimal 100 invoice dari simulator dalam gelombang, ditambah invoice yang dibuat manual (minimal satu per sesi).
- Katalog chaos S2 (perluasan katalog S1 di `docs/runbooks/s1-email-operations.md` §8.2): LLM mati, worker dibunuh saat `record_match`, database restart, view S1 hilang, master vendor kosong, PDF raksasa, PDF bersandi, email ke alamat S1 dan S2 sekaligus, email yang sama dikirim ulang, dua invoice untuk satu work order bersamaan.
- Satu run kontinu 24–72 jam dengan S1 dan S2 menyala bersama.
- Gladi VPS di laptop (`docker-compose.prod.yml`) termasuk backup dan uji restore.
- Laporan `docs/reports/s2-laptop-resilience.md` dan keputusan milestone tertulis.

**Bukti:** AC-1 sampai AC-12 di `prd.md` §6, masing-masing dengan perintah dan hasilnya.

---

## Urutan dan ketergantungan

```
Task 1 ─► Task 2 ─► Task 3 ─► Task 4 ─► Task 5 ─► Task 6 ─► Task 7 ─► Task 8 ─► Task 9 ─► Task 10
                              (golden dataset sebelum prompt final)
```

Task 4 (dataset dan prompt) dan Task 5 (cek deterministik) boleh dikerjakan bergantian, karena cek bisa diuji dengan LLM palsu. Task lainnya berurutan. Tidak ada perkiraan tanggal: ADR-0009 memperkirakan sekitar satu minggu untuk fase laptop saja, dan pekerjaan S1 yang tersisa tetap didahulukan.

## Risiko utama rencana ini

| Risiko | Mitigasi |
|---|---|
| Task 1 merusak S1 yang sudah teruji | Dikerjakan setelah run 24 jam; tes S1 lengkap + gelombang S1 di mailbox sungguhan |
| Tata letak PDF mengacak urutan teks tabel | Cek hitungan dan "angka tertulis" menangkap salah baca; fixture tabel dua kolom di Task 3 |
| Simulator terlalu rapi, hasil terlalu bagus | Invoice manual wajib; campuran kasus gagal di Task 9; tinjau rasio alasan setiap 25 invoice |
| Nama vendor di S1 tidak pernah sama dengan master | Alias di master vendor; ukur `vendor_mismatch`; pemicu PRD Q4 |
| Batas Gmail habis karena S1 dan S2 berbagi akun | Gelombang S2 dijadwalkan di hari yang berbeda dari gelombang S1 bila perlu |
