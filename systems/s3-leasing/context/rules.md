# Aturan Sistem S3 — Leasing Lead Intake & Response

> **Status:** Disetujui (11 Desember 2026). Normatif untuk sistem ini. Dibangun 12 Desember 2026 (rencana Task 0–10, `docs/plans/s3-leasing-fase-1.md`); fase laptop (Task 11) lulus dengan syarat, disetujui pemilik 14 Desember 2026 (`docs/reports/s3-laptop-resilience.md`).
> **Tanggal:** 11 Desember 2026
> **Context induk:** `context/rules.md`

---

## 0. Hubungan dengan Aturan Platform

Seluruh aturan di `context/rules.md` berlaku penuh untuk sistem ini dan **tidak diulang** di sini. Dokumen ini hanya menambahkan aturan yang khas lead calon penyewa. Bila terjadi konflik, aturan platform menang.

## 1. Aturan Fakta dan Data Unit

1. **WAJIB** — harga, tanggal tersedia, dan identitas unit di balasan diambil kode dari `s3_listings` dan view properti S1. Model tidak pernah menyumbang fakta yang dikirim.
2. **WAJIB** — unit tidak boleh ditebak. Fakta unit hanya ditulis bila pemindaian kode menemukan tepat satu unit `listed` (`design.md` §6), atau manusia memilihnya dari daftar.
3. **WAJIB** — fakta unit hanya ditulis bila impor unit kosong terakhir berumur ≤ `listing_stale_days`, dan selalu disertai tanggal impor ("per tanggal …").
4. **WAJIB** — fakta yang dikirim disimpan bersama inquiry (`listing_snapshot`), supaya isi balasan bisa dijelaskan walaupun data unit berubah.
5. **WAJIB** — unit kosong hanya diubah lewat impor CSV yang tercatat di audit, bukan lewat SQL manual atau `/ui`.
6. **DILARANG** — fuzzy match nama properti atau unit. Nama yang hanya mirip dianggap tidak disebut.

## 2. Aturan Perlakuan Setara

Aturan ini adalah default yang hati-hati untuk hukum anti-diskriminasi perumahan, **bukan nasihat hukum**. Aturan ini wajib ditinjau terhadap hukum negara klien sebelum data nyata masuk (PRD Q7).

1. **DILARANG** — memberi skor, peringkat, prioritas, atau label kualitas kepada calon penyewa, oleh model maupun oleh kode. Tidak ada kolom untuk itu di skema.
2. **DILARANG** — mengekstrak, menyimpan dalam field terstruktur, atau memakai untuk keputusan apa pun: keadaan keluarga atau anak, umur, jenis kelamin, agama, ras atau asal negara, disabilitas, hewan pendamping, dan sumber penghasilan.
3. **DILARANG** — model menulis ringkasan bebas tentang calon penyewa. Staf membaca email aslinya.
4. **WAJIB** — gerbang dan pilihan template hanya bergantung pada jenis email, unit yang disebut, kesegaran data, alamat balasan, dan jendela waktu. Calon penyewa yang menanyakan unit yang sama dalam keadaan data yang sama menerima isi yang sama.
5. **WAJIB** — golden dataset memuat minimal 4 pasangan email yang sama dengan dan tanpa informasi pribadi. Satu pasangan yang hasilnya berbeda memblokir rilis prompt atau model.
6. **WAJIB** — alasan `lost` memakai kode netral (`design.md` §11). Catatan staf tidak boleh berisi keadaan pribadi calon penyewa. Ini dilatih dan diperiksa saat review 20 kasus acak, karena teks bebas tidak bisa dijaga kode.

## 3. Aturan Komunikasi

1. **WAJIB** — semua pesan keluar memakai template tetap dan data terstruktur. Model tidak menulis apa pun yang dikirim.
2. **WAJIB** — balasan hanya dikirim ke pengirim asli, atau ke Reply-To dari pengirim portal yang terdaftar (`design.md` §3.2).
3. **DILARANG** — sistem mengirim ke alamat yang hanya tertulis di isi email, ke alamat sendiri, atau ke alamat `no-reply`. Satu-satunya pengecualian adalah alamat yang dipilih manusia di antrean, dan alamat itu harus tertulis di email yang sama.
4. **WAJIB** — paling banyak satu balasan per (inquiry, template, penerima), satu balasan lead per lead per `ack_min_interval_hours`, dan satu template arahan per alamat per `redirect_min_interval_hours`. Dijaga indeks unik dan kunci transaksi, bukan hanya kode.
5. **WAJIB** — balasan memakai Reply-To ke alamat masuk S3, supaya balasan calon penyewa tidak masuk ke S1.
6. **DILARANG** — menjanjikan ketersediaan, harga, persetujuan, waktu dihubungi, atau jadwal lihat. Jam lihat yang diminta tidak dikonfirmasi oleh sistem.
7. **DILARANG** — memberi instruksi teknis perbaikan dalam template arahan. Template hanya menunjuk alamat maintenance dan nomor darurat, sama dengan larangan S1 (`systems/s1-maintenance/context/rules.md` §1.5).

## 4. Aturan Hubungan dengan S1 dan S2

1. **WAJIB** — S3 membaca data S1 hanya lewat view berversi `s1_property_lookup_v1`, selalu dengan `tenant_id`. S3 tidak pernah membaca tabel `s1_*` langsung.
2. **DILARANG** — kode S3 menulis ke tabel `s1_*` atau `s2_*`, memanggil endpoint S1 atau S2 yang mengubah data, atau menyerahkan email ke sistem lain (ADR-0012 D5).
3. **DILARANG** — kode `src/systems/s3-leasing/` mengimpor kode `src/systems/s1-maintenance/` atau `src/systems/s2-invoices/`, dan sebaliknya (ADR-0011). Yang dipakai bersama naik ke `src/platform/` (ADR-0014).
4. **WAJIB** — perubahan bentuk view dibuat sebagai versi baru (`_v2`). Versi lama tetap ada sampai S3 pindah, dan tes kontrak menjaga keduanya.
5. **WAJIB** — perubahan platform untuk S3 diuji terhadap S1 dan S2 (`context/rules.md` §7.4), termasuk satu gelombang email S1 di mailbox sungguhan.

## 5. Aturan Data

1. **WAJIB** — email dan nomor telepon calon penyewa diredaksi di log. Keduanya hanya tersimpan utuh di tabel `s3_*`.
2. **WAJIB** — lampiran calon penyewa tidak disimpan dan tidak dibaca. Hanya jumlah, nama berkas, jenis, dan ukurannya yang dicatat.
3. **WAJIB** — teks email inquiry dikosongkan setelah `inquiry_retention_days`. Baris inquiry, hasil cek, lead, dan timeline tetap ada tanpa isi email.
4. **WAJIB** — masa simpan data calon penyewa yang tidak menjadi penyewa ditulis di konfigurasi per klien sebelum data nyata masuk (PRD Q2).
5. **DILARANG** — memakai email calon penyewa nyata di fixture, golden dataset, demo, atau portofolio.

## 6. Aturan Operasional

1. **WAJIB** — antrean periksa S3 dan lead `new` diperiksa minimal dua kali per hari kerja klien. Di fase laptop: setiap sesi uji.
2. **WAJIB** — daftar unit kosong diimpor ulang minimal sekali dalam `listing_stale_days`. Bila tidak, balasan kehilangan fakta unit dan alert menyala.
3. **WAJIB** — perubahan ambang, daftar kata kunci kerusakan, pola kode iklan, dan daftar pengirim portal dicatat sebagai perubahan konfigurasi bertanggal.
4. **WAJIB** — S1 dan S2 tetap didahulukan. Alert critical S1 dan S2 ditangani lebih dulu daripada pekerjaan S3 (ADR-0006 butir 5).
5. **SEBAIKNYA** — sebaran alasan balasan tanpa fakta dan alasan antrean ditinjau setiap 25 inquiry selama fase laptop, untuk melihat apakah generator atau aturannya yang salah.

## 7. Definisi Selesai untuk Sistem Ini

Tambahan dari `context/rules.md` §8:

- [x] Task 0 membuktikan cara memberi setiap calon penyewa simulasi alamat pengirim sendiri, dan hasilnya dicatat sebelum simulator ditulis. (12 Desember 2026, hasil B: portal lewat Reply-To, email langsung satu identitas.)
- [ ] Golden dataset ≥ 20 email sintetis tersedia, dibuat sebelum prompt final, dan memuat ≥ 4 pasangan perlakuan setara.
- [ ] Setiap baris aturan alamat balasan (`design.md` §3.2) dan pencocokan unit (`design.md` §6) diuji, termasuk LLM yang mengarang unit dan alamat.
- [ ] Uji idempotensi balasan, uji dua email bersamaan dari orang yang sama, dan uji jendela 24 jam.
- [ ] Uji isolasi tenant pada `s3_listings`, `s3_leads`, `s3_inquiries`, dan view kontrak.
- [ ] Semua tes S1 dan S2 lulus setelah perubahan platform; satu gelombang campuran S1+S2+S3.
- [ ] Runbook S3 berisi: data unit basi atau kosong, view S1 rusak, LLM mati, SMTP mati, antrean menumpuk, lead terabaikan, impor ditolak penjaga.
- [ ] Pemilik bisa menjelaskan alur, model data (inquiry ≠ lead), aturan alamat balasan, dan aturan perlakuan setara tanpa membaca kode.

## 8. Larangan Eksplisit Sistem Ini

1. Menebak unit, atau mengirim fakta unit dari pilihan model.
2. Menilai, mengurutkan, atau menyaring calon penyewa.
3. Menyimpan keadaan pribadi calon penyewa dalam field terstruktur.
4. Mengirim email ke alamat yang tidak menulis kepada kita.
5. Menjanjikan ketersediaan, harga, atau jadwal.
6. Menulis ke data S1 atau S2, atau meneruskan email ke sistem lain.
7. Menyimpan lampiran calon penyewa.

## 9. Rujukan

- Ruang lingkup & kriteria penerimaan: `prd.md`
- Komponen & keputusan desain: `architecture.md`, `design.md`
- Tabel & kolom: `schema.md`
- Aturan platform: `../../context/rules.md`
