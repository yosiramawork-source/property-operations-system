# PRD Sistem S1 — Maintenance Request-to-Resolution

> **Status:** Draf v0.1 — ruang lingkup diusulkan, belum disetujui final.
> **Tanggal:** 28 Oktober 2026
> **Sistem:** `s1-maintenance` (Sistem 1 dari roadmap platform)
> **Context induk:** `context/prd.md` §7

---

## 1. Ringkasan

Sistem ini mengubah permintaan perbaikan yang masuk lewat WhatsApp atau email menjadi catatan kerja yang lengkap, tidak ganda, dan bisa dilacak sampai selesai — tanpa ada staf yang menyalin ulang data secara manual.

Yang dijual bukan "AI yang membalas pesan". Yang dijual adalah **tidak ada permintaan yang hilang, dan tidak ada pekerjaan yang tercatat dua kali**.

## 2. Masalah

Pada operator properti multi-lokasi, permintaan perbaikan masuk lewat banyak kanal dan berakhir di tempat yang berbeda-beda:

| Kejadian nyata | Akibat |
|---|---|
| Penyewa mengirim WhatsApp, staf menyalin ke spreadsheet/PMS beberapa jam kemudian | Respons lambat; penyewa mengirim ulang lewat kanal lain |
| Permintaan yang sama dikirim lewat WhatsApp dan email | Dua work order untuk satu masalah; vendor datang dua kali |
| Pesan tidak menyebut unit atau properti | Staf harus bertanya balik; pekerjaan tertunda |
| Tiket ditutup tanpa catatan penyelesaian | Tidak ada dasar untuk menilai vendor atau menyiapkan invoice |
| Permintaan darurat (bocor air, listrik) tenggelam di antara permintaan rutin | Kerusakan membesar; biaya perbaikan naik |

**Label bukti:** pola di atas berasal dari laporan industri (JLL, Buildium) dan bersifat **asumsi yang belum diverifikasi pada klien nyata**. Baseline wajib diukur pada klien pertama sebelum ada klaim penghematan.

## 3. Pengguna

| Peran | Hubungan dengan sistem |
|---|---|
| **Maintenance coordinator** | Pengguna utama. Menerima antrean pengecualian, menugaskan vendor, menutup pekerjaan |
| **Property manager** | Melihat status dan beban kerja; tidak menyentuh data mentah |
| **Penyewa / pelapor** | Mengirim permintaan; menerima balasan otomatis dan pembaruan status |
| **Vendor / teknisi** | Menerima penugasan; **bukan pengguna sistem** pada fase 1 |
| **COO** | Melihat metrik: waktu respons, permintaan terbuka, duplikat yang dicegah |

## 4. Ruang Lingkup Fase 1a (email)

Fase 1 dipersempit menjadi **email saja** (ADR-0003). WhatsApp menjadi Fase 1b dan tidak dibangun.

| Termasuk | Tidak termasuk |
|---|---|
| Intake dari email inbound (polling IMAP mailbox khusus) | WhatsApp Cloud API (Fase 1b), portal penyewa, aplikasi mobile, live chat |
| Ekstraksi terstruktur: properti, unit, kategori masalah, urgensi, catatan akses, kontak | Penjadwalan otomatis dan kalender teknisi |
| Validasi terhadap master properti | Penugasan vendor otomatis |
| Deteksi duplikat | Persetujuan biaya perbaikan |
| Pembuatan work order lokal (belum ada penulisan ke PMS) | Penulisan ke PMS, penagihan, invoice, rekonsiliasi |
| Balasan otomatis ke pelapor + penanganan balasan thread | Negosiasi harga dengan vendor |
| Antrean pengecualian (HITL) untuk data ambigu, duplikat, atau tidak lengkap | Dashboard analitik, UI klien |
| Log, audit trail, metrik respons, alert | Prediksi kegagalan / pemeliharaan preventif |

Alasan pembatasan: fase 1 harus bisa diselesaikan dan dioperasikan oleh satu orang. Setiap baris di kolom kanan adalah sistem tersendiri, bukan "fitur tambahan".

## 5. Alur Bisnis

1. **Masuk** — pelapor mengirim email ke mailbox maintenance tenant. Platform membaca mailbox lewat IMAP, mengabaikan auto-reply/bulk/bounce, dan mengenali tenant dari alamat tujuan. (Fase 1a hanya email; WhatsApp menyusul di fase 1b — ADR-0003.)
2. **Ekstraksi** — model mengubah pesan bebas menjadi objek tervalidasi. Tidak ada penulisan ke sistem mana pun pada langkah ini.
3. **Validasi** — skema diperiksa; properti dicocokkan dengan master; aturan urgensi deterministik diterapkan; duplikat dicari.
4. **Gerbang** — jika data kurang, keyakinan rendah, atau ada kandidat duplikat: masuk antrean pengecualian untuk coordinator. Jika bersih: lanjut otomatis.
5. **Catat & beri tahu** — work order dibuat, pelapor menerima balasan berisi nomor referensi, coordinator menerima ringkasan.
6. **Lacak** — status diperbarui sampai `resolved` lalu `closed`, dengan catatan penyelesaian.

## 6. Kriteria Penerimaan Fase 1

Sistem dinyatakan memenuhi fase 1 hanya jika semua terbukti dengan pengujian atau data operasi:

| # | Kriteria | Cara membuktikan |
|---|---|---|
| AC-1 | Pesan email yang sama (Message-ID sama) dan balasan thread tidak menghasilkan dua work order | Uji kirim ganda + balasan thread + audit `s1_duplicate_links` |
| AC-2 | Permintaan tanpa properti/unit yang jelas tidak pernah dibuatkan work order otomatis | Uji kasus kosong → status `needs_info`, bukan `triage_ready` |
| AC-3 | Urgensi darurat ditentukan oleh aturan deterministik, bukan hanya model | Uji kasus "banjir/percikan listrik" dengan model yang salah → hasil tetap `emergency` |
| AC-4 | Setiap permintaan punya jejak: diterima, diekstrak, diputuskan, ditugaskan, ditutup | Audit trail lengkap untuk 100% data uji |
| AC-5 | Pelapor menerima balasan berisi referensi dalam ≤ 2 menit pada ≥ 95% kasus uji | Uji beban kecil + pengukuran dari log |
| AC-6 | Kegagalan provider tidak menghilangkan permintaan | Simulasi provider mati → run `RETRY_SCHEDULED`, data tetap ada |
| AC-7 | Tidak ada pesan keluar dua kali ke pelapor yang sama untuk satu permintaan | Uji idempotensi notifikasi |
| AC-8 | Coordinator bisa menjelaskan setiap keputusan sistem dari data yang tersimpan | Review manual 20 kasus acak |

Angka pada AC-5 adalah **target awal**, bukan janji ke klien.

## 7. Metrik yang Dilaporkan

| Metrik | Definisi |
|---|---|
| Waktu balas pertama | Dari `received_at` ke pengiriman balasan pertama |
| % auto-triage | Permintaan yang mencapai `triage_ready` tanpa sentuhan manusia |
| Duplikat dicegah | Jumlah kandidat duplikat yang digabung |
| Data kurang | Persentase permintaan yang berakhir `needs_info` |
| Sentuhan per permintaan | Rata-rata tindakan manusia per permintaan |
| Waktu penyelesaian | Dari diterima sampai `closed` |

## 8. Batasan

- Fase 1a hanya untuk satu klien dan satu bahasa kerja (Inggris), dengan template notifikasi Inggris dan Indonesia.
- Tanpa akses tulis ke PMS, work order disimpan lokal dan diekspor; ini harus dinyatakan ke klien, bukan disembunyikan.
- Tidak ada SLA hukum yang dijanjikan; hanya target internal sampai ada kontrak.
- Foto/dokumen lampiran disimpan dengan referensi, bukan di database.

## 9. Asumsi dan Pertanyaan Terbuka

**Asumsi:**

- A1. Mayoritas permintaan masuk lewat WhatsApp, bukan portal.
- A2. Coordinator bersedia menangani antrean pengecualian beberapa kali sehari.
- A3. Master properti tersedia dalam bentuk yang bisa diekspor minimal sebagai daftar alamat/unit.

**Pertanyaan terbuka:**

- ~~Q1. Apakah klien mengizinkan akses tulis ke PMS pada fase 1, atau hanya baca?~~ **Diputuskan (Fase 1a):** tidak ada akses tulis; work order lokal + ekspor. Lihat ADR-0001 dan `design.md` §8.
- ~~Q2. Ambang nilai/waktu apa yang membuat sebuah permintaan wajib lewat manusia?~~ **Diputuskan (awal):** ambang keyakinan dan aturan HITL di `design.md` §6, disimpan di `tenant_systems.config`, ditinjau setelah 100 permintaan nyata.
- ~~Q3. Siapa yang berwenang menutup permintaan?~~ **Diputuskan (Fase 1a):** coordinator, melalui `POST /internal/requests/:id/close` dengan catatan penyelesaian wajib.
- ~~Q4. Berapa lama data permintaan dan lampiran disimpan?~~ **Diputuskan (awal):** `events.raw_payload` 90 hari; angka ini usulan dan harus disepakati dengan klien pertama sebelum produksi.

Pertanyaan baru yang muncul saat implementasi:

- Q5. Apakah pelapor perlu menerima pesan "permintaan Anda sekarang lengkap" setelah menjawab `needs_info`? Saat ini tidak ada template untuk itu (`design.md` §7 hanya punya empat template) dan unique constraint notifikasi mencegah `request_ack` kedua.
- Q6. Berapa lama sebuah thread email dianggap milik permintaan yang sama sebelum dianggap laporan baru? Saat ini referensi header menentukan, tanpa batas waktu.

## 10. Rujukan

- Context platform: `context/prd.md`, `context/architecture.md`, `context/design.md`, `context/rules.md`, `context/schema.md`
- Rancangan sistem ini: `architecture.md`, `design.md`, `rules.md`, `schema.md` (satu folder)
