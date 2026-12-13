# Aturan Sistem S4 — Vendor Quotes & Purchase Orders

> **Status:** Disetujui bersama ruang lingkup S4 (13 Desember 2026). Normatif untuk sistem ini. Implementasi dimulai sebelum milestone S3 (ADR-0018). §4.4 diubah setelah tinjauan email terhadap S3 (13 Desember 2026).
> **Tanggal:** 13 Desember 2026
> **Context induk:** `context/rules.md`

---

## 0. Hubungan dengan Aturan Platform

Seluruh aturan di `context/rules.md` berlaku penuh untuk sistem ini dan **tidak diulang** di sini. Dokumen ini hanya menambahkan aturan yang khas permintaan harga dan PO. Bila terjadi konflik, aturan platform menang.

## 1. Aturan Komitmen Uang

1. **WAJIB** — PO hanya terkirim setelah manusia memilih vendor, memastikan harga akhir, dan menyetujuinya. Tidak ada jalur otomatis, berapa pun nilainya.
2. **WAJIB** — satu work order paling banyak punya satu PO aktif dan satu permintaan harga yang belum dibatalkan. Dijaga indeks unik di database.
3. **WAJIB** — nominal PO adalah jumlah akhir termasuk pajak, dalam satuan terkecil. Bila berbeda dari total penawaran, alasannya ditulis.
4. **WAJIB** — PO di atas `approval_limit_minor` disetujui oleh `admin` yang bukan pemilih vendor. Dijaga aksi server dan constraint database.
5. **WAJIB** — batas nilai yang berlaku disalin ke PO saat dibuat. Mengubah konfigurasi tidak mengubah PO yang sudah ada.
6. **DILARANG** — token bootstrap (`actorId = bootstrap`) memilih vendor atau menyetujui PO. Keputusan uang harus punya nama orang.
7. **DILARANG** — mengubah isi PO setelah dibuat. Yang salah dibatalkan, lalu dibuat PO baru dengan nomor baru.
8. **DILARANG** — memecah satu pekerjaan menjadi beberapa PO supaya lolos dari batas nilai.

## 2. Aturan Harga dan Penawaran

1. **WAJIB** — model menyalin harga dan tanggal seperti tertulis. Kode yang mengurai dan memutuskan apakah boleh dicatat tanpa manusia.
2. **WAJIB** — harga yang tercatat otomatis harus tertulis sebagai angka utuh di email atau PDF vendor, dan semua angka uang lain di sana harus terjelaskan sebagai subtotal, pajak, atau baris harga (`design.md` §6).
3. **WAJIB** — hanya penawaran yang lolos semua cek yang dicatat otomatis. Penolakan, pertanyaan, jawaban PO, harga bersyarat, dan penawaran revisi selalu dibaca manusia.
4. **WAJIB** — penawaran yang terlambat tetap dicatat dan ditandai, selama belum ada PO aktif.
5. **WAJIB** — status pajak yang tidak disebut vendor ditulis "tidak disebut", bukan dianggap sudah termasuk.
6. **DILARANG** — model memberi saran, skor, peringkat, atau ringkasan tentang vendor atau penawaran.
7. **DILARANG** — sistem menandai satu penawaran sebagai "termurah" bila status pajaknya tidak sebanding atau ada penawaran bersyarat.

## 3. Aturan Identitas Vendor

1. **WAJIB** — penawaran hanya tercatat otomatis bila thread atau kode menunjuk tepat satu undangan **dan** alamat pengirimnya sama dengan alamat yang diundang.
2. **WAJIB** — alamat tujuan email vendor diambil dari master vendor S2 lewat view. Alamat yang tertulis di isi email tidak pernah dipakai untuk mengirim.
3. **DILARANG** — mencocokkan vendor dari nama yang mirip, isi email, atau tebakan model.
4. **DILARANG** — menambah atau mengubah data vendor dari S4.

## 4. Aturan Komunikasi

1. **WAJIB** — satu-satunya email tanpa tombol manusia adalah `rfq_reminder`, paling banyak satu per vendor per permintaan. Email lain mencatat siapa yang memintanya (`requested_by`).
2. **WAJIB** — setiap email punya satu penerima. Tidak ada CC atau BCC.
3. **WAJIB** — semua email memakai template tetap dan data terstruktur. Satu-satunya teks bebas adalah rincian kerja dan catatan yang ditulis staf.
4. **WAJIB** — semua email memakai Reply-To ke alamat masuk S4, dan alamat itu juga ditulis di isi email. Setelah probe alias lolos, email juga dikirim **dari** alamat itu (`from_address`, ADR-0018 butir 4).
5. **DILARANG** — menyebut nama, jumlah, atau harga vendor lain kepada vendor.
6. **DILARANG** — mengirim email atau telepon penyewa, pesan asli penyewa, atau foto dari penyewa. Nomor unit hanya ditulis di PO, tidak di permintaan harga.
7. **WAJIB** — staf melihat isi email permintaan harga dan PO sebelum mengirimnya. Nama penyewa tidak bisa dikenali kode, jadi pemeriksaan ini tugas manusia.
8. **DILARANG** — menulis dalam template bahwa vendor "pasti dipilih", atau alasan rinci kenapa vendor tidak terpilih.

## 5. Aturan Hubungan dengan S1 dan S2

1. **WAJIB** — S4 membaca S1 hanya lewat `s1_work_order_lookup_v2` dan `s1_property_lookup_v1`, dan S2 hanya lewat `s2_vendor_lookup_v1`, selalu dengan `tenant_id`.
2. **WAJIB** — keadaan work order dibaca ulang saat permintaan dikirim, sebelum pengingat dikirim, saat PO disetujui, dan tepat sebelum PO dikirim.
3. **WAJIB** — view yang hilang atau berubah adalah error, tidak pernah dianggap "tidak ada data".
4. **DILARANG** — kode S4 menulis ke tabel `s1_*`, `s2_*`, atau `s3_*`, memanggil endpoint mereka yang mengubah data, atau mengimpor kodenya (ADR-0011). Yang dipakai bersama naik ke platform (ADR-0017).
5. **WAJIB** — pekerjaan `emergency` ditolak, dan halaman mengarahkan staf untuk menugaskan vendor langsung di S1.

## 6. Aturan Waktu Tunggu

1. **WAJIB** — waktu tunggu disimpan di database (`deadline_at`, `resume_at`), tidak pernah di memori proses.
2. **WAJIB** — run yang bangun memeriksa ulang keadaan sebelum bertindak. Keadaan saat run dibuat tidak boleh dipercaya.
3. **DILARANG** — sistem memilih vendor, memperpanjang batas, atau membatalkan permintaan karena waktunya habis.

## 7. Aturan Data

1. **WAJIB** — alamat email dan nomor telepon vendor diredaksi di log, sama dengan data kontak lain (`context/rules.md` §5).
2. **WAJIB** — PDF dan isi email vendor dihapus setelah `document_retention_days`. PO, penawaran, hasil cek, dan timeline tetap ada.
3. **WAJIB** — masa simpan untuk klien nyata disepakati sebelum data nyata masuk (PRD Q7).
4. **DILARANG** — menyimpan nomor rekening vendor. Bila tertulis di email, nilainya tidak diekstrak.
5. **DILARANG** — memakai penawaran vendor nyata di fixture, golden dataset, demo, atau portofolio.

## 8. Aturan Operasional

1. **WAJIB** — antrean S4, PO yang menunggu persetujuan, dan permintaan yang lewat batas diperiksa minimal dua kali per hari kerja klien. Di fase laptop: setiap sesi uji.
2. **WAJIB** — setelah PO diterima vendor, staf menugaskan vendor yang sama di S1.
3. **WAJIB** — perubahan batas nilai, daftar kata bersyarat, dan batas waktu dicatat sebagai perubahan konfigurasi bertanggal.
4. **WAJIB** — alert critical S1, S2, dan S3 ditangani lebih dulu daripada pekerjaan S4 (ADR-0006 butir 5).
5. **SEBAIKNYA** — sebaran alasan antrean ditinjau setiap 25 balasan selama fase laptop, untuk melihat apakah generator atau aturannya yang salah.

## 9. Definisi Selesai untuk Sistem Ini

Tambahan dari `context/rules.md` §8:

- [x] Bagian email ditinjau ulang terhadap hasil S3 (C2, C3, C8, C12) sebelum rencana implementasi disetujui (ADR-0015 butir 4). Selesai 13 Desember 2026: `design.md` §16, ADR-0018 butir 4.
- [ ] Cara memberi setiap vendor simulasi alamat pengirim sendiri dibuktikan dan dicatat sebelum simulator ditulis.
- [ ] Golden dataset ≥ 20 balasan vendor sintetis tersedia, dibuat sebelum prompt final.
- [ ] Uji konkurensi: dua orang memilih vendor berbeda, tombol 5×, dan dua worker untuk satu PO.
- [ ] Uji matriks persetujuan: setiap peran, di bawah, tepat di, dan di atas batas; orang yang sama dan berbeda; token bootstrap.
- [ ] Uji jam palsu untuk pengingat, perpanjangan, dan batas waktu, termasuk laptop mati melewati keduanya.
- [ ] Uji isolasi tenant pada semua tabel `s4_*` dan tiga view kontrak.
- [ ] Semua tes S1, S2, dan S3 serta eval S2 offline lulus setelah perubahan platform; satu gelombang campuran S1–S4.
- [ ] Runbook S4 berisi: PO belum terkirim, PO tertahan, vendor tidak menjawab, vendor salah di S1, view rusak, alamat vendor salah, LLM mati, SMTP mati.
- [ ] Pemilik bisa menjelaskan alur, beda penawaran dan PO, aturan dua orang, dan cara sistem menunggu tanpa membaca kode.

## 10. Larangan Eksplisit Sistem Ini

1. Mengirim permintaan harga atau PO tanpa tombol manusia.
2. Memilih atau menyarankan vendor.
3. Mencatat harga yang tidak tertulis.
4. Membuat dua PO aktif untuk satu pekerjaan.
5. Melewati aturan dua orang untuk nilai di atas batas.
6. Membocorkan data penyewa atau vendor lain kepada vendor.
7. Menulis ke data S1, S2, atau S3.

## 11. Rujukan

- Ruang lingkup & kriteria penerimaan: `prd.md`
- Komponen & keputusan desain: `architecture.md`, `design.md`
- Tabel & kolom: `schema.md`
- Aturan platform: `../../../context/rules.md`
