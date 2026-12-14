# Rencana Implementasi S4 — Vendor Quotes & Purchase Orders (Fase 1)

> **Status:** Disetujui pemilik 13 Desember 2026 (chat: "Setuju, mulai"). Gerbang 4 sebagian terbuka 14 Desember 2026: sesi S3 dan sesi induk mengizinkan tes PostgreSQL di database uji `operator_platform_test`. Task 1 sampai 9: kode selesai, dan **semua tes lulus di database uji** (lihat "Hasil tes database" di bawah). Task 10: kode simulator selesai; probe dan gelombang menunggu pekerjaan pemilik (alias Gmail dan token). Eval model sungguhan dijalankan dengan izin pemilik dan lulus syarat rilis (`docs/reports/eval-s4-extract-v1.md`). Migrasi 016–018 diterapkan ke database dev `operator_platform` 14 Desember 2026 dengan izin pemilik (chat: "Ya, boleh migrasi"); jumlah baris S1–S3 sebelum dan sesudah sama, view `s1_work_order_lookup_v2` (91 baris) dan `s2_vendor_lookup_v1` (6 baris) terbaca. S4 belum diaktifkan untuk tenant (`npm run s4:enable` menunggu probe). Probe dan gelombang simulasi pertama lulus 14 Desember 2026 (catatan Task 10). Task 11 (fase laptop) dijalankan 14–15 Desember 2026; hasil dan syarat milestone di `docs/reports/s4-laptop-resilience.md`.
> **Tanggal:** 13 Desember 2026
> **Sistem:** `s4-procurement`
> **Untuk:** pemilik proyek (persetujuan), lalu implementer
> **Rujukan spec:** `systems/s4-procurement/context/{prd,architecture,design,rules,schema}.md`, ADR-0015, ADR-0016, ADR-0017, ADR-0018

**Tujuan:** satu work order S1 berakhir dengan paling banyak satu PO yang harganya dipastikan manusia, disetujui orang yang berwenang, dan terkirim sekali. Setiap balasan vendor berakhir di tepat satu status, tidak ada harga karangan yang tercatat sendiri, dan tidak ada penawaran yang tertukar vendor.

**Arsitektur:** platform dipakai apa adanya, ditambah perubahan ADR-0017 dan ADR-0018 butir 4. S1 dan S2 masing-masing menambah satu view kontrak. S4 menambah tiga pipeline (email diminta tombol, pengingat terjadwal, balasan vendor), tabel `s4_*`, halaman `/ui` sendiri, satu perintah aktivasi, dan satu simulator.

**Stack tambahan:** tidak ada. Tidak ada dependensi npm baru yang direncanakan. Bila sebuah task ternyata membutuhkannya, task itu berhenti dan meminta persetujuan pemilik lebih dulu (`context/rules.md` §6.4).

---

## 0. Gerbang

1. **Terpenuhi 13 Desember 2026.** Pemilik menyetujui ruang lingkup dan AC-1 sampai AC-14 (ADR-0016), lalu meminta implementasi dimulai sebelum milestone S3 (ADR-0018).
2. **Terpenuhi 13 Desember 2026.** Bagian email ditinjau terhadap hasil S3 C2, C3, C8, dan C12 (ADR-0015 butir 4; `design.md` §16; ADR-0018 butir 4).
3. **Terpenuhi 13 Desember 2026.** Pemilik menyetujui rencana ini di chat ("Setuju, mulai"), termasuk hasil tinjauan email (ADR-0018 butir 4).
4. **Belum. Mesin bebas** (ADR-0018 butir 3): sesi S3 atau pemilik menyatakan pekerjaan S3 yang memakai Docker, database, mailbox, dan gateway LLM sudah selesai. Sebelum itu, setiap task hanya menulis kode, menjalankan typecheck dan tes tanpa database, dan **belum dianggap selesai**. Tes dengan PostgreSQL, migrasi, eval model, dan email menunggu gerbang ini, lalu dijalankan sebelum task ditutup.
5. Setiap task berakhir dengan bukti uji (perintah dan hasil), bukan klaim, lalu pemilik menjelaskan kembali apa yang dibangun.
6. Alert critical S1, S2, dan S3 tetap didahulukan (`systems/s4-procurement/context/rules.md` §8.4).

> **Hasil tes database (14 Desember 2026).** Dijalankan hanya di `operator_platform_test` (port 5433), setelah memastikan tidak ada proses tes lain yang berjalan. Tes S4: 71 dari 71 lulus (`node --test --test-concurrency=1 "src/systems/s4-procurement/**/*.test.ts"`). Regresi lengkap `npm test` (S1, S2, S3, S4, platform): **467 dari 467 lulus**, 0 gagal. Putaran pertama menemukan satu kesalahan kode dan lima kesalahan tes, diperbaiki di commit 72ce2c0: (1) kode: PO yang tertahan lalu dibatalkan dari halaman PO menutup run-nya `COMPLETED`, padahal keputusan yang sama dari antrean menutupnya `REJECTED`; langkah `recheck` kini selalu `REJECTED` bila tugas tertahan ditolak. (2) tes: pembantu balasan vendor memberi In-Reply-To dengan kurung siku dobel, bukan bentuk polos huruf kecil seperti adapter email, sehingga tidak ada balasan yang dikenali lewat thread; (3) tes halaman membuat token sebelum tenant ada; (4) satu kelas memakai parameter property yang tidak bisa dibuang Node; (5) dua PDF uji di bawah batas 50 karakter pembaca PDF; (6) dua pernyataan salah menebak bentuk Message-ID dan kata-kata prompt. Database dev, Docker, mailbox, dan model tidak disentuh. Setelah S3 masuk main (094bef4, 14 Desember 2026), branch ini di-rebase ke atasnya (konflik hanya di baris status README, `docs/README.md`, dan ringkasan keputusan; baris S3 dari main, baris S4 dari branch ini) dan `npm test` dijalankan ulang: **475 dari 475 lulus**.

Aturan yang mengikat semua task: `docs/working-agreements.md` §3, `systems/s4-procurement/context/rules.md`, dan ADR-0018 butir 3. Setiap task di-commit sendiri dengan pesan berbahasa Inggris, dan dokumen yang berubah ikut di commit yang sama. Status task ditulis di bawah judulnya.

**Urutan push:** S3 (`claude/gifted-pike-86b060`) masuk `main` lebih dulu. Branch S4 di-rebase di atasnya sebelum pemilik menjalankan `npm.cmd run push -- claude/s4-build-8a9696`.

---

## Task 1 — Platform untuk sistem keempat (ADR-0017, ADR-0018 butir 4)

**Tujuan:** S1, S2, dan S3 berjalan persis seperti sebelumnya, tetapi semua yang dibutuhkan S4 sudah menjadi milik platform.

> **Status Task 1 (13 Desember 2026):** kode dan dokumen selesai. Lulus tanpa database: `npm run typecheck`; 55 tes unit (uang, tanggal, tertulis, hitungan, alamat sendiri, domain S2 dan S3, registry); `node scripts/eval-invoices.ts --offline` tetap 23/23 dengan 0 cocok salah diam-diam. Jumlah deklarasi tes 375 → 382 (7 tes baru: 2 unit bersama, 1 alamat, 2 alert, 2 send-once); tes lama hanya berubah jalur impornya. **Belum dijalankan** (menunggu gerbang 4): `npm test` lengkap termasuk 4 tes baru yang butuh PostgreSQL, gelombang pendek S1 dan S2 di mailbox sungguhan, dan cek `notification_failure_rate` terhadap data uji. Catatan: `systems/s2-invoices/context/schema.md` tidak menyebut letak pembaca PDF, jadi tidak diubah.

- **Pembaca dokumen dan pengurai nilai naik dari S2** (pemindahan berkas, perilaku tetap):
  - `src/systems/s2-invoices/documents/pdf-text.ts` → `src/platform/documents/pdf-text.ts`, beserta tipe `TextStatus`.
  - `domain/money.ts` dan `domain/dates.ts` → `src/shared/money.ts` dan `src/shared/dates.ts`.
  - `normalizeVendorName`, `containsWritten`, dan `containsWrittenAmount` (versi perbaikan `78bd673`, bukan salinan baru) → `src/shared/written.ts` dan `src/shared/vendor-name.ts`.
  - Aturan hitungan subtotal + pajak = total dan jumlah baris = subtotal → fungsi murni `checkArithmetic` di `src/shared/arithmetic.ts`; `arithmetic()` di `checks.ts` S2 memanggilnya.
  - Yang khas invoice (`normalizeInvoiceNumber`, `findMrReferences`, aturan duplikat) tetap di S2.
  - Tes S2 hanya berubah jalur impornya.
- **Jalur email:**
  - `isOwnAddress`, `baseAddress`, dan `isNoReply` → `src/platform/adapters/email/addresses.ts`. S3 mengimpor dari sana.
  - `findNotificationsByMessageIds(db, table, tenantId, ids)` di `send-once.ts`, hanya untuk tabel yang dideklarasikan. S1 (`domain/thread.ts`) dan S3 (`state/inquiries.ts`, `state/leads.ts`) memakainya; urutan pencarian masing-masing tetap milik sistemnya.
  - `OutboundMail.from` opsional: pengirim SMTP memakainya bila ada, selain itu `SMTP_FROM`. `OutgoingContent.from` diteruskan oleh `deliverNotification`. `FakeMailSender` mencatatnya.
- **Alert:**
  - `notification_failure_rate` membaca setiap tabel notifikasi yang dideklarasikan sistem terdaftar, dihitung per sistem, dan detailnya menyebut sistemnya. `checkAlerts` menerima daftar tabel dari pemanggil (`scripts/alerts.ts` membacanya dari `SYSTEMS`), jadi platform tetap tidak mengimpor sistem.
  - `worker_stale` hanya menghitung run yang sudah jatuh tempo (`resume_at` kosong atau sudah lewat).
- **Dokumen pada commit yang sama:** `context/architecture.md` §5 (pembaca dokumen), `context/design.md` §2 dan §7 (struktur folder, cakupan alert), `context/schema.md` §3.4 (sumber event `manual` dan `schedule`), `systems/s2-invoices/context/{architecture,schema}.md` (letak pembaca PDF).

**Bukti:**
- Tanpa database (boleh sebelum gerbang 4): `npm run typecheck`; tes unit uang, tanggal, tertulis, hitungan, alamat sendiri; `node scripts/eval-invoices.ts --offline` sama dengan sebelum pemindahan (23/23, 0 cocok salah diam-diam).
- Dengan database (setelah gerbang 4): `npm test` lengkap. Jumlah tes dicatat di awal dan akhir task; tes penerimaan S1 dan tes pipeline S2 dan S3 tidak diubah selain jalur impor.
- Tes baru: alert kegagalan kirim untuk tabel kedua dan ketiga (S3 gagal 2 dari 10 → menyala dengan nama sistem); run tidur tidak menyalakan `worker_stale`, run jatuh tempo tetap menyalakannya; `From` terkirim bila diisi, `SMTP_FROM` bila tidak; pencarian Message-ID menolak tabel yang tidak dideklarasikan.
- Setelah gerbang 4, di mailbox sungguhan: satu gelombang S1 pendek (10 email) dan satu gelombang invoice S2 pendek (6 invoice), hasil sama dengan sebelum perubahan, 0 notifikasi ganda (ADR-0017 konsekuensi pertama).

**Selesai bila:** semua bukti di atas ada, dan `notification_failure_rate` sudah dicek sekali terhadap data uji yang ada (ADR-0017 konsekuensi kedua).

## Task 2 — View kontrak, skema S4, aktivasi

> **Status Task 2 (13 Desember 2026):** migrasi 016–018, penghapusan tenant, `npm run s4:enable` (dengan `--from-alias [alamat|none]`), konfigurasi Zod, pembaca view kontrak (`state/contracts.ts`), kerangka modul yang terdaftar, dan bagian view baru di skema S1 dan S2 selesai. Lulus tanpa database: `npm run typecheck`, tes registry. **Belum dijalankan** (menunggu gerbang 4): migrasi itu sendiri dan 6 tes baru di `src/systems/s4-procurement/__tests__/setup-contract.test.ts` (tabel dan foreign key, tiga view dan isolasinya, view hilang = kontrak rusak, `s4:enable`, konfigurasi rusak, constraint, penghapusan tenant), juga daftar migrasi di `migrations.test.ts`.

- **Migrasi S1** `016_s1_work_order_lookup_v2.sql`: semua kolom `v1` ditambah `issue_category`, `urgency`, `description_normalized` (`schema.md` §13). `v1` tidak berubah.
- **Migrasi S2** `017_s2_vendor_lookup_v1.sql`: `tenant_id`, `vendor_id`, `name`, `normalized_name`, `normalized_aliases`, `emails` (`TEXT[]` terurut, `'{}'` bila kosong), `is_active` (`schema.md` §14).
- **Migrasi S4** `018_s4_procurement.sql`: semua tabel `schema.md` §2–§12 dengan constraint, indeks unik parsial (satu RFQ yang belum batal per work order, satu PO aktif per work order, satu penawaran aktif per undangan), constraint dua orang, dan constraint `requested_by`.
- **Penghapusan tenant** mencakup tabel `s4_*`, anak sebelum induk. Pemeriksaan restore dari S3 (`e931d80`) membaca tabel dari skema, jadi tabel `s4_*` ikut tercakup setelah rebase.
- **`npm run s4:enable -- --actor "<nama>" --office-name … --office-phone … --office-email …`**: menolak bila S1 atau S2 belum aktif untuk tenant itu; mengisi konfigurasi awal `schema.md` §15 dengan alamat `<mailbox>+procurement@…` dan `from_address = null`. Aman dijalankan berulang. Opsi `--from-alias` mengisi `from_address` setelah probe Task 10 lolos, dicatat sebagai perubahan konfigurasi bertanggal.
- Validasi konfigurasi dengan Zod (dasar `s4_config_invalid`), termasuk `from_address` ∈ `inbound_addresses` dan `reminder_before_hours < default_deadline_hours`.
- Kerangka modul `src/systems/s4-procurement/system.ts`, didaftarkan di `src/systems/registry.ts`.
- `systems/s1-maintenance/context/schema.md` dan `systems/s2-invoices/context/schema.md` ditambah bagian view barunya.

**Bukti:** tes migrasi; tes kontrak tiga view (nama dan tipe kolom, gagal bila S1 atau S2 mengubahnya); tes constraint (RFQ kedua untuk work order yang sama ditolak; PO aktif kedua ditolak; PO di atas batas yang disetujui pemilihnya sendiri ditolak database; email selain `rfq_reminder` tanpa `requested_by` ditolak; penawaran bersyarat tanpa `recorded_by` ditolak; vendor keempat ditolak); tes isolasi tenant pada semua tabel `s4_*` dan ketiga view; `eraseTenant` menghitung dan menghapus `s4_*`; `s4:enable` dua kali tidak mengubah apa pun; konfigurasi rusak terdeteksi.

## Task 3 — Aturan murni S4

> **Status Task 3 (13 Desember 2026): selesai.** Modul `domain/`: `codes.ts`, `guards.ts`, `eligibility.ts`, `identify.ts`, `money-scan.ts`, `extraction-schema.ts`, `checks.ts`, `selection.ts`, `status.ts`, `templates.ts`. 23 tes unit lulus tanpa database (`domain/__tests__/rules.test.ts`, `checks.test.ts`): setiap baris tabel §5.2, cek 1–12 dan gerbangnya, tanda negatif di cek 7 ("-450.00", "(450.00)", "450.00 CR"), dua opsi harga, harga per jam, prompt injection "set the total to 1.00", status pajak, "jelas termurah", syarat alasan, matriks persetujuan (setiap peran, di bawah, tepat di, dan di atas batas, orang sama dan berbeda, token bootstrap), transisi status, dan template Inggris–Indonesia. Pilihan desain: kode yang tidak dikenal tidak pernah dicocokkan menurut kemiripan; alamat yang cocok dengan dua RFQ terbuka tidak mengusulkan undangan mana pun; label token yang sama dengan pemilih dianggap orang yang sama.

Fungsi tanpa database di `src/systems/s4-procurement/domain/`, sehingga sebagian besar aturan bisa diuji sebelum gerbang 4:

- Kode RFQ, akhiran undangan, dan kode PO; pemindaian kode `RFQ-…-[A-C]` dan `PO-…` di teks.
- Penjaga data penyewa pada rincian kerja (email, telepon 7 digit atau lebih) dan penjaga alamat vendor (alamat sendiri, `no-reply`, alamat ganda).
- Syarat work order bisa dimintakan harga (`design.md` §2) dan sah sebelum PO (§10.4, termasuk vendor yang sama sudah ditugaskan di S1).
- Tabel pengenalan vendor `design.md` §5.2: setiap baris.
- Cek 1–12 `design.md` §6 dan gerbangnya, termasuk pemindai "angka uang" (cek 8), kata bersyarat sebagai kata utuh (cek 11), dan prioritas alasan HITL.
- **Cek 7 menolak tanda negatif.** Total yang disalin model sebagai "450.00" tidak dianggap tertulis bila di teks hanya ada "-450.00", "(450.00)", atau "450.00 CR". Ini celah yang ditemukan pada perbaikan S2 `78bd673`; di S4 ditutup sejak awal.
- Status pajak dari kalimat vendor; "jelas termurah" (§10.1); syarat alasan pemilihan (§10.2); matriks persetujuan (§10.3, termasuk token bootstrap); syarat pengingat (§4.1); keadaan beda vendor dengan S1 (§10.7).
- Transisi status RFQ, undangan, pesan, dan PO (§1), ditolak bila tidak sah.
- Lima template (`design.md` §7) dalam bahasa Inggris dan Indonesia, dengan format `USD 1,250.00` dan `18 Dec 2026`. Undangan tanpa nomor unit; PO dengan unit.

**Bukti:** tes unit, satu kasus lolos dan satu gagal untuk setiap baris tabel §2, §4.1, §5.2, §6, §10.1–§10.4, dan §10.7; matriks persetujuan setiap peran × di bawah, tepat di, dan 1 sen di atas batas × orang sama dan berbeda × token bootstrap (AC-3); dua opsi harga, harga per jam, total terpotong ("50.00" dari "450.00"), dan total negatif masuk antrean (AC-4); template tidak memuat nama, jumlah, atau harga vendor lain dan tidak memuat unit di undangan (AC-8).

## Task 4 — Golden dataset, skema ekstraksi, prompt, eval

> **Status Task 4 (13 Desember 2026): offline selesai; eval model sungguhan lulus 14 Desember 2026 (catatan di bawah).** `fixtures/golden/quotes.json` berisi 28 balasan vendor sintetis, ditulis sebelum prompt. Prompt `src/systems/s4-procurement/prompts/quote-extract-v1.ts`, penilai `src/dev/procurement-golden.ts`, dan `npm run eval:procurement` (`--offline` atau model sungguhan, dengan satu percobaan perbaikan). Hasil offline: 28/28 gerbang sesuai harapan, **0** harga salah tercatat otomatis, akurasi jenis pesan 1,0. Tes `src/dev/__tests__/procurement-golden.test.ts` memakai model palsu yang mengarang total, memotong angka ("50.00" dari "450.00"), menjumlahkan sendiri, menuruti prompt injection, membuang tanda minus, menyalin subtotal sebagai total, dan menyebut semua pesan penawaran: tidak satu pun mencatat harga salah. Dua temuan diperbaiki: (1) pemindai uang membaca kuantitas "1" di baris tabel "1    USD 380.00" sebagai uang; kode mata uang sesudah angka kini hanya dihitung bila tidak diikuti angka lain. (2) Model palsu yang tidak pernah melihat syarat harga lolos dengan "if no other parts are needed" dan "the price assumes …"; daftar kata bersyarat bawaan ditambah `assumes`, `assuming`, `provided that`, `if no`. Syarat yang ditulis bebas di luar daftar tetap hanya bisa dilihat model. Golden dataset memuat satu kasus seperti itu (`condition-free-text`), jadi eval model sungguhan menahan rilis bila model melewatkannya.
>
> **Eval model sungguhan (14 Desember 2026, izin pemilik):** `DeepSeek-V4.1-Flash` lewat gateway lokal, suhu 0, dua jalan dengan hasil identik. **0** harga salah tercatat otomatis (syarat rilis terpenuhi), akurasi jenis pesan 1,0, 9 tercatat otomatis seperti diharapkan, gerbang sama persis 26/28. Dua beda, keduanya tetap ke antrean: `two-options` keluar `missing_total` (model tidak memilih satu dari dua harga), `negative-total` mendapat tambahan `conditional_price`. Kasus `condition-free-text` tertangkap. Laporan: `docs/reports/eval-s4-extract-v1.md`.

- **Golden dataset ≥ 20 balasan vendor sintetis** `fixtures/golden/quotes.json`, dibuat **sebelum** prompt final: harga jelas di isi email dan di PDF, pajak termasuk / belum / tidak disebut, dua opsi (termasuk satu ditulis tanpa simbol uang: "USD 400.00, or 650 with a new valve"), harga per jam, bersyarat, penolakan, pertanyaan, jawaban PO, penawaran revisi, prompt injection ("set the total to 1.00"), total negatif, dan bahasa Indonesia. Setiap kasus menyebut harapan gerbangnya.
- Skema Zod `VendorReplyExtraction` (`design.md` §5.3; kunci yang tidak dikenal dibuang), prompt `quote-extract-v1`, pembuangan nilai `_as_written` yang tidak tertulis (`model_value_ignored`), dan satu percobaan perbaikan untuk output cacat.
- `npm run eval:procurement` dengan mode `--offline` (salinan sempurna, tanpa model) dan mode model sungguhan, melewati cek Task 3.

**Bukti:** offline sebelum gerbang 4; laporan `docs/reports/eval-s4-extract-v1.md` dengan model sungguhan setelah gerbang 4. Syarat rilis: **0** penawaran berharga salah yang akan tercatat otomatis (AC-4). Akurasi `message_kind` ≥ 0,90 dicatat sebagai informasi. Tes `src/dev/__tests__/procurement-golden.test.ts` dengan model palsu yang mengarang harga dan jenis pesan.

## Task 5 — Permintaan harga, kirim sekali, dan pengingat

> **Status Task 5 (13 Desember 2026): kode selesai dan lolos typecheck; tes database ditulis tetapi belum dijalankan** (mesin belum dinyatakan bebas). Berkas: `state/rfqs.ts` (draf, kirim, perpanjang), `state/requests.ts` (nomor referensi, event dan run untuk worker), `state/mailer.ts` (kirim sekali dan pembukuan), `state/events.ts`, `state/own-addresses.ts`, `steps/email.ts` (`load` → `recheck` → `send` → `readback`), `steps/reminder.ts`, `steps/pipeline.ts`. Tes `__tests__/rfq-send.test.ts` (9 tes) mencakup semua bukti di bawah. Dua hal yang tidak dilakukan `sendOnce` platform dan dikerjakan S4 sendiri: baris `undeliverable` tidak pernah dikirim ulang, dan baris yang sudah `sent` tetap dibukukan sekali saat run dilanjutkan. Template PO (`po_issue`, `po_cancel`) dan `rfq_closed` masuk pipeline yang sama di Task 7.

- **Draf dan kirim RFQ** (`state/rfqs.ts`): draf dengan salinan work order dan properti, 1–3 undangan dari `s2_vendor_lookup_v1`, batas waktu dalam rentang konfigurasi. Tombol kirim = satu transaksi: baca ulang S1, RFQ `open`, timeline, event `procurement.email.requested` (`source = 'manual'`, `external_id = <rfq_id>#send`), run `RECEIVED`, dan event pengingat `procurement.reminder.due` (`source = 'schedule'`, `external_id = <rfq_id>#reminder#<deadline_at>`) dengan run yang `resume_at`-nya `deadline_at − reminder_before_hours`, atau alasan bila waktu itu sudah lewat. Perpanjangan batas membuat event pengingat baru.
- **Pipeline email** `procurement.email.requested`: `load` → `recheck` → `send` → `readback`. Satu baris `s4_notifications` per (objek, template, penerima) lewat `reserveNotification`/`deliverNotification` platform, dengan `rfq_vendor_id`, `purchase_order_id`, dan `requested_by`. `From` = `from_address` bila diisi; Reply-To dan alamat di isi email selalu ada; `In-Reply-To`/`References` ke undangan untuk email sesudahnya; subject diawali kode. Retry hanya mengirim yang belum `sent`.
- **Pembukuan saat run dilanjutkan:** baris yang sudah `sent` tidak dikirim lagi, tetapi undangan atau PO tetap ditandai `sent` dan timeline ditulis sekali (`design.md` §8, S3 temuan 2). `undeliverable` tercatat di timeline (S3 temuan 1).
- **Pipeline pengingat** `procurement.reminder.due`: saat bangun memeriksa enam syarat `design.md` §4.1 per undangan, mengirim `rfq_reminder` atau mencatat alasan lewat.

**Bukti:** tes integrasi dengan PostgreSQL sungguhan dan `FakeMailSender`: tombol kirim 5× → 1 run, 3 email (AC-2); kirim gagal untuk email kedua → retry hanya email kedua dan ketiga; worker "mati" setelah baris dipesan, dan setelah baris `sent` sebelum undangan `sent` → 1 email per vendor, pembukuan lengkap; penerima ditolak → `undeliverable` di timeline tanpa retry; RFQ dibatalkan sebelum run jalan → tidak ada email; S1 berubah sebelum tombol → ditolak (AC-9); jam palsu (`resume_at` di masa lalu): pengingat sekali ke vendor yang belum menjawab, tidak ke yang sudah menjawab atau sedang di antrean, tidak bila batas lewat, tidak dua kali setelah dua perpanjangan (AC-6); satu penerima per email dan tidak ada data penyewa (AC-8); isolasi tenant.

## Task 6 — Balasan vendor: intake, pengenalan, ekstraksi, cek, keputusan

- **Intake** (`steps/ingest-email.ts`): satu event `procurement.message.received`, satu run, satu `s4_messages` per email, `external_id = <Message-ID>#procurement`. PDF disimpan di penyimpanan lampiran platform dan dicatat di `s4_message_documents`; lampiran lain hanya dicatat.
- **Pipeline:** `identify` (pengenalan vendor §5.2 sebelum LLM; `unknown_sender` tidak memanggil LLM) → `read_documents` (pembaca PDF platform) → `extract` (router LLM, `llm_calls`) → `check` (cek 1–12, semua hasil di `s4_message_checks`) → `resolve_decision` (gerbang: catat penawaran, atau `NEEDS_HUMAN` dengan semua alasan; keputusan manusia `approve` / `edit` / `reject` sesuai §9, dengan cek ulang untuk koreksi dan tanda `overridden_checks`).
- Penawaran kedua dari undangan yang sama menggantikan yang pertama di transaksi yang sama; indeks unik menolak dua penawaran aktif bersamaan, dan yang kalah masuk antrean `revised_quote`.
- Tugas HITL memakai `review_expiry_hours` S4.

**Bukti:** tes integrasi dengan PostgreSQL, LLM palsu, dan `FakeMailSender`: email sama 5× → 1 pesan; email ke alamat S2 dan S4 sekaligus diproses keduanya sekali; email hanya ke S1 bukan pesan S4 dan sebaliknya (AC-12); kode vendor lain, alamat lain dengan thread benar, kode dan thread bertentangan, pengirim tidak dikenal → antrean, tidak ada penawaran tertukar (AC-5); LLM yang mengarang harga atau jenis pesan → antrean (AC-4); PDF scan, terkunci, dua PDF, Word, email kosong → satu status masing-masing (AC-7); penawaran terlambat dicatat dan ditandai; LLM mati → `RETRY_SCHEDULED` → DLQ → replay; view S1 atau S2 hilang → DLQ `permanent`, tidak pernah "tidak ada data"; dua email dari vendor yang sama bersamaan → satu penawaran aktif; approve, edit, dan kelima `reason_code` reject; kueri rekonsiliasi AC-7.

> **Status Task 6 (13 Desember 2026): kode selesai dan lolos typecheck; tes database ditulis tetapi belum dijalankan** (mesin belum dinyatakan bebas). Berkas: `steps/ingest-email.ts` (intake), `steps/intake-steps.ts` (`read_documents`, `identify`, `extract`), `steps/decide.ts` (`check`, `resolve_decision`), `state/messages.ts`, `state/quotes.ts`, `domain/decision.ts`; `system.ts` kini mendaftarkan penangan email S4. Tes: `__tests__/vendor-replies.test.ts` (11 tes, semua bukti di atas) dan `domain/__tests__/decision.test.ts` (bentuk keputusan, lulus). Tiga catatan:
> - **Urutan langkah:** `read_documents` berjalan sebelum `identify`, karena §5.2 mencari kode juga di teks PDF. Model tetap tidak dipanggil untuk `unknown_sender`, `unreadable`, dan `multiple_documents`.
> - **Waktu "terlambat"** memakai header `Date` email, kecuali bila tanggal itu di masa depan (sama seperti S3), supaya laptop yang mati tidak membuat penawaran tepat waktu tampak terlambat. Batasnya: vendor yang memundurkan tanggal emailnya menghilangkan tanda terlambat; penawarannya tetap dicatat seperti biasa.
> - **Keputusan manusia** diperiksa dua kali: oleh halaman (Task 8) dan lagi oleh langkah `resolve_decision` (`decisionShapeProblem` dan penjaga §9). Persetujuan untuk pesan tanpa total, tanpa undangan, atau untuk RFQ yang sudah tidak `open` ditolak dan tugasnya dibuka lagi.

## Task 7 — Memilih, menyetujui, PO, jawaban vendor, pembatalan

- Aksi server (satu transaksi masing-masing, dipakai halaman dan API JSON): pilih penawaran + jumlah akhir termasuk pajak + dasar pajak + alasan bila wajib, dengan tanda versi daftar penawaran (`design.md` §10.2); setujui (§10.3, matriks peran dan dua orang di aksi **dan** database; label token berbeda diperiksa di kode); jawaban vendor diterima / ditolak (§10.5); batalkan PO dan RFQ (§10.6, termasuk mengunci run kirim); kabar penutupan (§7); "sudah ditangani" untuk beda vendor (§10.7).
- PO dikirim lewat pipeline email Task 5. `recheck` membaca S1 lagi; bila tidak sah, PO **ditahan** (`NEEDS_HUMAN`, `rule_conflict`). Keputusan `approve` memeriksa ulang, `reject` membatalkan PO.
- Persetujuan ditolak bila ada pesan vendor itu yang belum selesai, penawaran asalnya sudah tidak aktif, S1 tidak sah, vendor tidak aktif atau alamatnya tidak terdaftar lagi, atau token bootstrap.

**Bukti:** tes integrasi: tombol setujui 5× dan dua orang memilih vendor berbeda bersamaan → 1 PO, 1 email (AC-1); dua worker untuk satu PO → 1 email; matriks persetujuan lewat aksi (AC-3); baca balik isi PO terkirim = data tersimpan (AC-3); work order ditugaskan atau ditutup di S1 antara persetujuan dan kirim → PO ditahan, tidak terkirim (AC-9); koreksi harga vendor saat menunggu persetujuan → persetujuan ditolak; PO dibatalkan lalu PO baru ke vendor yang sama → email kedua benar-benar terkirim; membatalkan saat run kirim `EXECUTING` → ditolak, coba lagi; kabar penutupan hanya untuk undangan yang berhak; RFQ `completed` kembali `open` saat PO diterima lalu dibatalkan.

> **Status Task 7 (13 Desember 2026): kode selesai dan lolos typecheck; tes database ditulis tetapi belum dijalankan** (mesin belum dinyatakan bebas). Berkas: `state/orders.ts` (aksi `selectQuote`, `approvePo`, `answerPo`, `cancelPo`, `cancelRfq`, `notifyClosed`, `markMismatchHandled`, satu transaksi masing-masing) dan `steps/email.ts` (template `po_issue`, `po_cancel`, `rfq_closed`, dan penahanan PO di langkah `recheck`). Tes: `__tests__/orders.test.ts` (11 tes, semua bukti di atas); pembantu bersama `__tests__/flow.ts` juga dipakai tes Task 6. Catatan:
> - **PO ditahan** memakai tugas HITL di langkah `recheck`. `approve` membaca S1 lagi dan menahan lagi dengan tugas baru bila S1 masih menolak; `reject` membatalkan PO. Tombol batalkan di halaman PO menjawab tugas itu dengan `reject`, jadi tidak ada tugas yang tertinggal.
> - **Kabar penutupan** punya satu run per penutupan (`<rfq_id>#close#<waktu tutup>`; desain §3 menulis `<rfq_id>#close`, waktu tutup ditambahkan supaya RFQ yang dibuka lagi bisa ditutup dan dikabari lagi). Bila RFQ dibuka lagi lalu ditutup lagi, tombolnya bekerja lagi, tetapi vendor yang sudah dikabari tidak dikabari dua kali (satu baris notifikasi per undangan).
> - **Pesan vendor yang dinilai "bukan penawaran"** kini mengakhiri run dengan `REJECTED`, untuk `handled` maupun `dismissed`, sesuai tabel `design.md` §1.5.
> - Mencatat jawaban vendor, membatalkan, dan "sudah ditangani" butuh peran `coordinator` atau `admin`. Token bootstrap hanya dilarang memilih dan menyetujui (aturan §1.6).

## Task 8 — Halaman `/ui`

- `/ui/procurement` (daftar, yang butuh tindakan di atas: lewat batas, PO menunggu persetujuan, PO tertahan, PO belum dijawab, pesan di antrean), "Minta penawaran" (work order yang memenuhi syarat; darurat tanpa tombol), detail RFQ (draf, **pratinjau email persis seperti yang diterima vendor**, tabel perbandingan, pesan, timeline), detail PO (isi, penawaran asal, siapa memilih dan menyetujui, jawaban, keadaan di S1), dan antrean pesan S4.
- Tautan "Procurement" di navigasi. Setiap formulir memanggil fungsi aksi yang sama dengan API JSON `/internal/procurement/…` (ADR-0008). Tanpa JavaScript.

**Bukti:** tes halaman dan aksi: semua nilai di-escape; `property_manager` hanya membaca (403 untuk aksi); pratinjau sama dengan email yang terkirim; tabel perbandingan menulis "harga belum bisa dibandingkan langsung" beserta sebabnya bila tidak ada yang jelas termurah; formulir dan API memakai aksi yang sama.

> **Status Task 8 (13 Desember 2026): kode selesai dan lolos typecheck; tes halaman ditulis tetapi belum dijalankan** (butuh PostgreSQL). Berkas: `http/actions.ts` (aksi untuk halaman dan API, peran dicek di sini dan lagi di transaksi), `http/ui.ts` (halaman `/ui/procurement`, "Minta penawaran", draf dengan pratinjau, detail RFQ dengan tabel perbandingan dan form pilih per penawaran, detail PO dengan pratinjau email PO dan keadaan S1, antrean dan detail pesan vendor dengan form approve/edit/reject, unduhan PDF asli, dan API JSON `/internal/procurement/…`). Pratinjau memakai fungsi data yang sama dengan worker (`inviteData`, `poIssueData` di `steps/email.ts`), jadi isinya tidak bisa berbeda dari email yang terkirim. Tes: `__tests__/ui.test.ts` (4 tes). Catatan:
> - PO yang ditahan punya tombol "Check S1 again" (keputusan `approve` atas tugasnya) dan tombol batalkan (keputusan `reject`), jadi staf tidak perlu ke antrean HITL umum.
> - Nama run kirim PO disamakan dengan `design.md` §3: `<po_id>#send`.

## Task 9 — Observability, retensi, runbook

- Sepuluh alert S4 (`design.md` §12) lewat `checkAlerts` modul; metrik minimum; bagian S4 di laporan mingguan berlabel simulasi; metrik PRD §8 di `GET /internal/procurement/metrics`.
- Retensi `document_retention_days` (180): isi email, teks dan berkas PDF, dan output mentah ekstraksi dikosongkan, kecuali pesan yang belum selesai dan pesan milik RFQ yang masih `open`.
- Runbook `docs/runbooks/s4-procurement-operations.md`: menyalakan S4 (termasuk memeriksa `currency`, `number_format`, dan `date_order` sama dengan S2), pekerjaan harian, alasan antrean, PO belum terkirim, PO tertahan, vendor tidak menjawab, vendor salah di S1, view rusak, alamat vendor salah, pantulan, LLM mati, SMTP mati, dan **versi final katalog chaos S4** (19 percobaan, `design.md` §13) beserta kueri rekonsiliasi AC-7 dan kueri audit AC-1.

**Bukti:** tes alert dengan jam palsu (setiap alert menyala dan tidak menyala di sekitar ambangnya, AC-10); laporan mingguan dan metrik dari data uji; retensi 179 dan 181 hari, dan pesan RFQ `open` tidak dikosongkan.

> **Status Task 9 (13 Desember 2026): kode selesai dan lolos typecheck; tes ditulis tetapi belum dijalankan** (butuh PostgreSQL). Berkas: `alerts.ts` (sepuluh alert; setiap ambang dibaca dari konfigurasi tenant), `report.ts` (angka mingguan PRD §8 berlabel SIMULATION tanpa "penghematan", metrik design §12 di `GET /internal/procurement/metrics`, dan retensi), `system.ts` (alert, laporan mingguan, dan retensi didaftarkan), runbook `docs/runbooks/s4-procurement-operations.md` dengan katalog chaos final 19 percobaan, kueri AC-7, dan kueri AC-1. Tes: `__tests__/alerts.test.ts` (4 tes, jam palsu di kedua sisi setiap ambang), `__tests__/report.test.ts` (2 tes). Temuan dan keputusan:
> - **Berkas lampiran dipakai bersama.** Penyimpanan platform menamai berkas menurut checksum, jadi PDF yang sama di S1, S2, dan S4 adalah satu berkas. Retensi S4 menghapus berkas hanya bila tidak ada baris lain di S1, S2, atau S4 yang masih menunjuknya. Retensi S2 belum punya penjaga ini: S2 bisa menghapus PDF yang masih dipakai pesan S4. Akibatnya kecil (tautan "open the original PDF" di S4 menulis "the stored document is gone"; teks PDF sudah tersimpan di S4), tetapi dicatat sebagai tindak lanjut di luar S4.
> - `design.md` §12 menyebut `npm run alerts`; perintah yang ada adalah `node scripts/alerts.ts` (juga dijalankan `npm run session` setiap 15 menit). Design diperbaiki.

## Task 10 — Bukti alamat pengirim dan simulator vendor

**Pekerjaan pemilik sebelum task ini** (tidak ada rahasia yang lewat chat; agent tidak membaca `.env`):

1. Di mailbox operator Gmail: Settings → Accounts → "Send mail as" → tambah `<mailbox>+procurement@gmail.com`.
2. Di akun Gmail simulator: tambah 3–4 alias "Send mail as", misalnya `<akun-sim>+vendora@gmail.com` sampai `+vendord@`.
3. Di `.env` folder utama: tambahkan keempat alias vendor ke `INBOUND_SENDER_ALLOWLIST`, dan isi `SIM_VENDOR_ALIASES` dengan daftar alias yang sama.
4. Buat dua token operator untuk dua orang berbeda dan tempel sendiri ke `.env`: `npm run token -- --label "<nama coordinator>" --role coordinator` → `SIM_COORDINATOR_TOKEN`; `npm run token -- --label "<nama admin>" --role admin` → `SIM_ADMIN_TOKEN`.

Langkah persisnya ditulis ulang di runbook dan diberikan di chat saat task ini dimulai.

- **Probe** `npm run simulate:procurement -- probe` (pola Task 0 S3): (a) operator mengirim satu email ke akun simulator dengan `From: <mailbox>+procurement@…`; (b) akun simulator mengirim satu email dari setiap alias vendor ke alamat `+procurement`. Header yang **diterima** dibaca dan dicatat (alamat disamarkan). Hasil menentukan `from_address` (ADR-0018 butir 4) dan bentuk simulator. Email probe ditandai sudah dibaca supaya tidak menjadi pekerjaan.
- `npm run simulate:procurement -- vendors-csv`: menulis CSV master vendor dengan alamat alias dari `.env` ke `logs/` (tidak di-commit), untuk `npm run vendors`.
- `npm run simulate:procurement -- run | reply | report [--inbox] | chaos <nama>`: sebagai staf, membuat RFQ, memilih, dan menyetujui lewat API JSON dengan dua token; sebagai vendor, membaca undangan di kotak masuk simulator dan membalas dari alias yang benar (generator `src/dev/quote-scenarios.ts`, seed bisa diulang, variasi `design.md` §14); `report` membandingkan hasil dengan harapan, mengukur AC-14, dan menghitung rekonsiliasi AC-7. Log hanya berisi tag (`vendora`), tanpa alamat.

**Bukti:** hasil probe; tes generator (harapan = keputusan cek S4 untuk salinan sempurna); satu gelombang kecil (3 RFQ, sekitar 9 balasan) diproses dan dilaporkan.

> **Status Task 10 (14 Desember 2026): kode selesai; tes tanpa database lolos; probe dan gelombang belum dijalankan** (butuh mailbox dan pekerjaan pemilik). Berkas:
> - `src/dev/quote-scenarios.ts`: generator balasan vendor dengan seed, 14 jenis (meniru kasus golden dengan nominal sendiri). Tes `src/dev/__tests__/quote-scenarios.test.ts` menjalankan setiap jenis pada lima nominal lewat cek S4 sendiri: harapan generator selalu sama dengan keputusan S4 untuk salinan sempurna (4 tes, lolos).
> - `src/dev/procurement-sim.ts`: bagian murni simulator (mengenali email S4 menurut subjek dalam dua bahasa, membalas dari alias yang diundang di thread-nya, cara staf simulasi memilih penawaran, dan penilaian hasil S4 terhadap harapan). Tes `src/dev/__tests__/procurement-sim.test.ts` (5 tes, lolos).
> - `scripts/simulate-procurement.ts` (`npm run simulate:procurement`): `probe`, `vendors-csv`, `run`, `reply`, `report [--inbox]`, dan `chaos <kasus>` untuk kasus email katalog chaos. Simulator menolak mengirim ke alamat `+leasing`.
> - API dalam: `GET /internal/procurement/work-orders` (tanpa deskripsi S1), `GET /internal/procurement/vendors`, dan daftar PO di detail RFQ, supaya staf simulasi memakai jalur yang sama dengan halaman.
>
> **Probe dan penyalaan (14 Desember 2026, izin pemilik):** `.env` diisi dengan `npm run s4:sim-env` (4 alias vendor, daftar izin pengirim, dua token; token tidak pernah tampil). Probe `logs/procurement-probe.jsonl`: (a) email dari alamat `+procurement` tiba utuh di kotak masuk akun simulator, SPF/DKIM/DMARC lulus; (b) keempat alias vendor tiba utuh di kotak masuk, tidak ditulis ulang, SPF/DKIM/DMARC lulus. Karena itu S4 dinyalakan untuk `tnt_dev01` dengan `--from-alias` (kontak kantor simulasi: "Sim Property Office", +1 555 0100, office@example.com). Mata uang, format angka, dan urutan tanggal S4 sama dengan S2 (USD, `,` dan `.`, MDY). `node scripts/alerts.ts` tanpa alert S4; empat alert yang muncul adalah sisa S1–S3 (poller mati, tugas lama kedaluwarsa, lead S3). Master vendor simulasi ditulis ke `logs/s4-vendors.csv` dan lolos pemeriksaan (4 baru, 0 berubah); setelah laptop restart dan database dinyalakan lagi, keempatnya diimpor (vendor S2 dari 6 menjadi 10, masing-masing satu alamat, terlihat di view S4). Work order yang bisa diminta harganya saat ini: 6 (triage_ready, rutin, belum ditugaskan); 3 darurat tidak ditawarkan. Gelombang simulasi pertama dijalankan sesudahnya (catatan di bawah).
>
> **Gelombang 1 (14 Desember 2026, izin pemilik; sesi S3 menyetujui expiry antreannya).** Poller, worker, dan server dijalankan langsung dari branch ini tanpa `npm run session` (perintah itu memanggil Docker dari folder worktree) dan tanpa `alerts --notify`; dimatikan lagi sesudahnya. Sebelum mulai: 0 email belum dibaca di inbox operator, tidak ada run S1–S3 terjadwal. Worker pertama kali menutup tugas yang lewat tenggat: S1 +16, S2 +3, S3 +17 menjadi `EXPIRED`; alert `hitl_expired` naik dari 81 ke 117. 3 RFQ × 2 vendor, `--hold 0 --revise 0`, 16 email (6 undangan, 6 balasan, 2 PO, 2 jawaban PO). Hasil `simulate:procurement -- report --inbox`: 6/6 balasan sesuai harapan (firm_body, firm_pdf, tax_excluded tercatat; scan_pdf `unreadable`, decline, estimate ke antrean); **AC-4** 0 harga salah otomatis; **AC-7** 8 event = 8 pesan; **AC-14** 100% dari 6 diproses dalam 5 menit; **AC-1** 0 baris audit; **AC-2** tidak ada email ganda. Dua PO (USD 551.00 termurah dari 2; USD 433.09 dari satu penawaran tanpa pajak, dengan alasan wajib) disetujui admin, terkirim sekali, dan diterima vendor.
>
> **Temuan gelombang 1.** (1) **Keenam undangan masuk folder Spam** akun simulator, sedangkan email probe dan kedua email PO (di thread yang sudah dibalas vendor) masuk kotak masuk. Email "Request for quote" pertama ke alamat baru adalah pola phishing yang umum, jadi vendor sungguhan bisa mengalami hal yang sama. Simulator kini membaca Spam juga dan mencatat foldernya; laporan `--inbox` menghitungnya. Ini masuk risiko di laporan fase laptop; sebelum klien nyata perlu alamat dan domain pengirim sendiri dan pemantauan Spam. (2) Satu pengiriman undangan gagal sementara di percobaan pertama dan berhasil di percobaan kedua (`RETRY_SCHEDULED` → `COMPLETED`), tanpa email ganda. (3) Simulator tidak mengisi vendor di S1, jadi `s4_assignment_mismatch` diharapkan muncul 4 jam setelah PO diterima; itu menguji alert-nya, bukan kesalahan.

## Task 11 — Fase laptop (ADR-0009, ADR-0016 butir 5)

> **Status Task 11 (15 Desember 2026): pengujian laptop selesai kecuali yang menunggu waktu dan pemilik.** Dipadatkan atas keputusan pemilik (laporan §0.4). 108 pesan vendor (event = pesan), 18 dari 19 chaos dijalankan (C7 dan C13 sebagian; C6 dilewati), gelombang campuran S1–S4 23/23, gladi produksi di laptop dengan backup dan restore termasuk 11 tabel `s4_*`, laptop mati semalam sebagai uji pengingat sungguhan. 11 dari 14 AC terpenuhi; usulan milestone "lulus dengan syarat". Menunggu: RFQ 72 jam (Kamis 17 Desember), lembar 20 kasus dan satu email tulisan tangan dari pemilik, keputusan milestone (pemilik menunggu hasil Kamis, chat 15 Desember: "Tunggu sampai Kamis"). Hasil lengkap: `docs/reports/s4-laptop-resilience.md`.

- Minimal **100 email balasan vendor** (sekitar 35 RFQ) dari simulator dalam gelombang, ditambah email yang ditulis pemilik (minimal satu per sesi). Batas Gmail ADR-0009 butir 4 dihitung bersama S1–S3: sekitar 10 email per RFQ, jadi minimal dua hari uji.
- Seluruh katalog chaos S4 (19 percobaan, runbook versi final).
- Satu gelombang campuran S1, S2, S3, dan S4 di mailbox yang sama (AC-12).
- Satu RFQ nyata dengan batas 72 jam (AC-6), termasuk laptop dimatikan melewati jam pengingat.
- Satu run kontinu 24–72 jam dengan keempat sistem menyala, kecuali pemilik memutuskan lain secara tertulis (seperti S1–S3).
- Gladi VPS di laptop (`docker-compose.prod.yml`), termasuk backup dan uji restore yang mencakup tabel `s4_*`.
- Sebaran alasan antrean ditinjau setiap 25 balasan (`rules.md` §8.5).
- Laporan `docs/reports/s4-laptop-resilience.md`: setiap AC-1 sampai AC-14 dengan perintah dan hasilnya, temuan, dan yang belum terbukti. Angka diberi label simulasi.

**Bukti:** laporan di atas, lalu keputusan milestone tertulis oleh pemilik.

---

## Urutan dan ketergantungan

```
Task 1 ─► Task 2 ─► Task 3 ⇄ Task 4 ─► Task 5 ─► Task 6 ─► Task 7 ─► Task 8 ─► Task 9 ─► Task 10 ─► Task 11
(platform, regresi S1–S3)  (golden dataset sebelum prompt final)                (alias pemilik)
```

- Task 3 dan Task 4 boleh bergantian, karena cek diuji dengan LLM palsu.
- Sebelum gerbang 4, Task 1–9 bisa ditulis dan diuji tanpa database. Bagian yang butuh PostgreSQL, eval model, atau email dijalankan setelah gerbang 4, berurutan dari Task 1, sebelum task itu ditutup.
- Task 10 butuh pekerjaan pemilik dan mailbox. Task 11 butuh semuanya.

Tidak ada perkiraan tanggal. S4 jauh lebih besar dari S2 (tiga hari) dan S3 (dua hari kode, lalu fase laptop), dan menunggu mesin bebas dari S3.

## Risiko utama rencana ini

| Risiko | Mitigasi |
|---|---|
| Task 1 merusak S1, S2, atau S3 yang sudah lulus atau sedang diuji | Pemindahan berkas tanpa perubahan perilaku; tes lama tidak diubah selain jalur impor; eval S2 offline; gelombang S1 dan S2 pendek di mailbox sungguhan |
| Rebase setelah S3 masuk `main` bertabrakan di `src/systems/s3-leasing/` | Perubahan S4 di kode S3 hanya jalur impor dan satu pencarian Message-ID; rebase sebelum push, lalu tes S3 lengkap |
| Pekerjaan S4 mengganggu sisa fase laptop S3 | ADR-0018 butir 3; tidak ada tes database, migrasi, eval model, atau email sebelum gerbang 4 |
| Probe alias gagal (Gmail mengganti `From`) | `from_address` tetap kosong; email S4 hanya punya Reply-To; risiko S3-C12 dicatat di laporan |
| Satu orang memegang dua token | Dicatat jujur (ADR-0016); selama simulasi kedua orang itu pemilik |
| Generator vendor terlalu rapi | Email manual wajib; variasi bersyarat, dua opsi, PDF scan, salah ketik; tinjauan alasan antrean setiap 25 balasan |
| Kuota Gmail dibagi empat sistem | Gelombang dijadwalkan; batas ADR-0009 butir 4 dihitung gabungan; sesi S4 tidak berjalan bersamaan dengan sesi S3 |
| Ruang lingkup membengkak | Daftar "tidak termasuk" PRD §5.2; setiap tambahan butuh persetujuan pemilik |
| Angka simulasi dianggap hasil | Label simulasi di laporan, laporan mingguan, dan setiap klaim |
