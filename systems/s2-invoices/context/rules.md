# Aturan Sistem S2 — Invoice Capture & Work-Order Matching

> **Status:** Disetujui (18 November 2026). Normatif untuk sistem ini. Dibangun dan diuji 19 November 2026; fase laptop selesai 20 November 2026 dengan usulan "lulus dengan catatan" (`docs/reports/s2-laptop-resilience.md`), menunggu keputusan pemilik.
> **Tanggal:** 18 November 2026
> **Context induk:** `context/rules.md`

---

## 0. Hubungan dengan Aturan Platform

Seluruh aturan di `context/rules.md` berlaku penuh untuk sistem ini dan **tidak diulang** di sini. Dokumen ini hanya menambahkan aturan yang khas invoice dan pencocokan. Bila terjadi konflik, aturan platform menang.

## 1. Aturan Uang

1. **WAJIB** — setiap nominal disimpan sebagai bilangan bulat satuan terkecil (`BIGINT`) ditambah kode mata uang. Kode S2 tidak memakai `number` pecahan (float) untuk uang; penguraian dan penjumlahan memakai bilangan bulat.
2. **WAJIB** — model hanya menyalin angka seperti tertulis. Penguraian, penjumlahan, dan perbandingan dilakukan kode (`design.md` §5–§6).
3. **WAJIB** — angka yang dipakai untuk keputusan harus tertulis persis di dokumen sumber, kecuali diketik manusia, dan sumbernya dicatat (`amounts_source`).
4. **DILARANG** — membulatkan atau menyesuaikan angka agar hitungan cocok. Satu-satunya toleransi adalah 1 sen per baris untuk `quantity × unit_price`.
5. **WAJIB** — invoice di atas `auto_match_limit_minor` tidak pernah `matched` otomatis. Menaikkan ambang adalah perubahan konfigurasi bertanggal dan tercatat, bukan edit diam-diam.

## 2. Aturan Pencocokan

1. **WAJIB** — work order tidak boleh ditebak. Tanpa tepat satu nomor MR yang valid, invoice masuk antrean manusia, walaupun hanya ada satu kandidat (keputusan D3).
2. **WAJIB** — nomor MR yang dipakai berasal dari pola kode atas teks sumber, bukan dari keluaran model.
3. **WAJIB** — satu work order paling banyak punya satu invoice aktif, dan satu vendor + nomor invoice paling banyak satu invoice `matched`/`exported`. Keduanya dijaga indeks unik di database, bukan hanya kode.
4. **WAJIB** — setiap cek disimpan dengan hasil dan detailnya. Keputusan manusia yang mengesampingkan cek gagal mencatat cek mana dan siapa yang memutuskan.
5. **DILARANG** — fuzzy match nama vendor. Nama yang hanya mirip dianggap tidak dikenal.
6. **DILARANG** — menandai duplikat otomatis selain duplikat persis (`design.md` §8). Kemiripan diputuskan manusia.

## 3. Aturan Komunikasi

1. **DILARANG** — mengirim email ke vendor pada fase 1, termasuk tanda terima dan pemberitahuan penolakan.
2. **WAJIB** — bila kelak ada pesan keluar, isinya dari template tetap dan data terstruktur. Model tidak menulis pesan keluar.

## 4. Aturan Hubungan dengan S1

1. **WAJIB** — S2 membaca data S1 hanya lewat view berversi `s1_work_order_lookup_v1`, selalu dengan `tenant_id`. Tidak pernah membaca tabel `s1_*` langsung.
2. **DILARANG** — kode S2 menulis ke tabel `s1_*` atau memanggil endpoint S1 yang mengubah data. Simulator vendor (alat uji, bukan bagian runtime S2) boleh menutup work order lewat API S1 dengan token coordinator uji, sama seperti coordinator manusia.
3. **DILARANG** — kode `src/systems/s2-invoices/` mengimpor kode `src/systems/s1-maintenance/`, dan sebaliknya (ADR-0011). Yang dipakai bersama naik ke `src/platform/`.
4. **WAJIB** — perubahan bentuk view dibuat sebagai versi baru (`_v2`). Versi lama tetap ada sampai S2 pindah, dan tes kontrak menjaga keduanya.

## 5. Aturan Data

1. **WAJIB** — nomor rekening dan detail pembayaran vendor tidak diekstrak ke field terstruktur, tidak ditampilkan di metrik, dan tidak dipakai untuk keputusan. Informasi itu hanya ada di dokumen asli.
2. **WAJIB** — sebelum invoice nyata diproses, nomor rekening (IBAN, nomor rekening, routing) diredaksi dari teks sebelum dikirim ke LLM (`context/rules.md` §5.5). Fase laptop memakai data sintetis.
3. **WAJIB** — PDF disimpan di luar database lewat penyimpanan lampiran platform, dengan checksum.
4. **WAJIB** — ekspor CSV dilindungi dari injeksi formula (`design.md` §12).
5. **WAJIB** — masa simpan dokumen invoice ditulis di konfigurasi per klien sebelum data nyata masuk (PRD Q3).
6. **DILARANG** — memakai invoice nyata di fixture, golden dataset, demo, atau portofolio.

## 6. Aturan Operasional

1. **WAJIB** — antrean S2 diperiksa minimal sekali per hari kerja; di fase laptop, setiap sesi uji.
2. **WAJIB** — master vendor diubah lewat impor CSV yang tercatat di audit, bukan lewat SQL manual.
3. **WAJIB** — perubahan ambang dan jendela waktu dicatat sebagai perubahan konfigurasi bertanggal.
4. **WAJIB** — S1 tetap didahulukan. Alert critical S1 ditangani lebih dulu daripada pekerjaan S2 (ADR-0006 butir 5).
5. **SEBAIKNYA** — rasio alasan periksa (`review_reason`) ditinjau setiap 25 invoice selama fase laptop, untuk melihat apakah generator atau aturannya yang salah.

## 7. Definisi Selesai untuk Sistem Ini

Tambahan dari `context/rules.md` §8:

- [ ] Golden dataset ≥ 20 invoice sintetis tersedia, dibuat sebelum prompt final, dan dipakai.
- [ ] Setiap cek di `design.md` §6 diuji untuk lolos dan gagal, termasuk model yang mengarang angka dan nomor MR.
- [ ] Uji idempotensi dan uji dua invoice bersamaan untuk work order yang sama.
- [ ] Uji isolasi tenant pada `s2_invoices`, `s2_invoice_matches`, dan view kontrak.
- [ ] Semua tes S1 lulus setelah perubahan platform (`context/rules.md` §7.4).
- [ ] Runbook S2 berisi: PDF tidak terbaca menumpuk, master vendor kosong, view S1 rusak, LLM mati, ekspor gagal, antrean menumpuk.
- [ ] Pemilik bisa menjelaskan alur, model data, dan setiap alasan periksa tanpa membaca kode.

## 8. Larangan Eksplisit Sistem Ini

1. Menebak work order.
2. Menghitung uang dengan model atau dengan angka pecahan.
3. Mengirim pesan ke vendor.
4. Menulis ke data S1.
5. Mengubah invoice yang sudah diekspor.
6. Menyatakan invoice "dibayar" atau menulis ke software akuntansi.

## 9. Rujukan

- Ruang lingkup & kriteria penerimaan: `prd.md`
- Komponen & keputusan desain: `architecture.md`, `design.md`
- Tabel & kolom: `schema.md`
- Aturan platform: `../../context/rules.md`
