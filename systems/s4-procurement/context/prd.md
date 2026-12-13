# PRD Sistem S4 — Vendor Quotes & Purchase Orders

> **Status:** Disetujui pemilik pada 13 Desember 2026: ruang lingkup fase 1, keputusan D1–D11, dan kriteria penerimaan AC-1 sampai AC-14. **Implementasi dimulai sebelum milestone S3** atas keputusan pemilik (ADR-0018); rencana: `docs/plans/s4-procurement-fase-1.md`.
> **Tanggal:** 13 Desember 2026
> **Sistem:** `s4-procurement` (Sistem 4 dari roadmap platform)
> **Context induk:** `context/prd.md` §7
> **Keputusan:** ADR-0016 (ruang lingkup dan batas dengan S1 dan S2), ADR-0017 (perubahan platform), ADR-0015 (dokumen S4 selama fase laptop S3), ADR-0018 (kode S4 sebelum milestone S3; tinjauan email)

---

## 1. Ringkasan

Sistem ini mencari vendor dan harga untuk **satu pekerjaan perbaikan** yang sudah tercatat di S1. Staf meminta harga ke paling banyak tiga vendor. S4 menunggu balasannya sampai beberapa hari, menyalin harga dari email atau PDF, dan menyusunnya dalam satu tabel. Staf memilih, orang yang berwenang menyetujui, lalu surat pesanan dikirim ke vendor terpilih.

Dua istilah dipakai di seluruh dokumen:

- **RFQ** (*request for quotation*): email permintaan harga.
- **PO** (*purchase order*): surat pesanan resmi. Dengan PO, perusahaan berjanji membayar harga yang tertulis.

Yang dijual bukan "AI yang memilih vendor". Yang dijual adalah **tidak ada pesanan ganda, tidak ada pesanan dengan harga yang tidak dipastikan manusia, dan tidak ada balasan vendor yang tenggelam**.

Fase 1 berhenti saat staf mencatat bahwa vendor menerima atau menolak PO. Sistem tidak menawar, tidak mengatur jadwal kunjungan, dan tidak membayar.

## 2. Masalah

| Kejadian | Akibat |
|---|---|
| Permintaan harga dikirim satu per satu dari kotak masuk staf; tidak ada yang mencatat siapa belum menjawab | Pekerjaan tertunda karena satu email yang terlupa |
| Harga dibandingkan dari ingatan atau dari email yang berserakan | Vendor lebih mahal terpilih tanpa alasan tertulis |
| Dua staf memesan vendor berbeda untuk kerusakan yang sama | Dua vendor datang, dua tagihan |
| Satu orang memilih vendor sekaligus mengeluarkan pesanan besar | Tidak ada pengaman terhadap kesalahan atau kecurangan |
| Harga yang disetujui tidak tercatat di mana pun | Tagihan yang lebih mahal dari kesepakatan tidak terlihat (ADR-0010, konsekuensi pertama) |
| PO terkirim, tetapi vendor tidak pernah menjawab | Semua orang mengira sudah ada yang datang memperbaiki |

**Label bukti:** pola di atas adalah **asumsi** dari laporan industri (`context/prd.md` §2), belum diverifikasi pada klien nyata. Fase laptop memakai vendor, harga, dan balasan simulasi (ADR-0009), jadi setiap klaim hasil harus menyebutnya sebagai simulasi.

## 3. Batas dengan S1 dan S2

Batas ini adalah keputusan utama sistem (ADR-0016).

| | S1 Maintenance | S2 Invoice | S4 Procurement |
|---|---|---|---|
| Pertanyaan yang dijawab | Apa yang rusak dan di mana? | Bolehkah tagihan ini dibayar? | Siapa yang mengerjakan, dan berapa harganya? |
| Dimulai oleh | Email penghuni | Email vendor berisi invoice | Staf, dari satu work order S1 |
| Hasil | Work order | Invoice siap dibayar | PO yang diterima vendor |
| Alamat masuk | Alamat S1 | `<mailbox>+invoices@…` | `<mailbox>+procurement@…` |

- **S4 hanya membaca S1 dan S2**, lewat view berversi (ADR-0011, ADR-0017). Master vendor (nama dan email) tetap milik S2; work order dan master properti tetap milik S1.
- **S4 tidak mengisi vendor di S1.** Setelah vendor menerima PO, staf menugaskan vendor lewat halaman S1 seperti biasa. S4 membandingkan keduanya dan memberi peringatan bila kosong atau berbeda (D2).
- **S2 belum membaca harga PO.** Invoice yang lebih mahal dari PO belum tertangkap otomatis di fase 1 (Q1).
- Tidak semua pekerjaan butuh S4. Pekerjaan yang vendornya sudah jelas tetap ditugaskan langsung di S1.
- Pekerjaan `emergency` tidak boleh menunggu penawaran berhari-hari, jadi S4 menolaknya.

## 4. Pengguna

| Peran | Hubungan dengan sistem |
|---|---|
| **Maintenance coordinator** (`coordinator`) | Pengguna utama: membuat permintaan harga, membaca balasan di antrean, memilih vendor, menandai jawaban PO |
| **Admin** (`admin`) | Semua yang bisa dilakukan coordinator, ditambah menyetujui PO di atas batas nilai |
| **Property manager** (`property_manager`) | Melihat permintaan, penawaran, dan PO; hanya membaca |
| **Vendor** | Menerima email permintaan harga, satu pengingat, PO, dan kabar penutupan. Membalas lewat email. **Bukan pengguna** sistem |
| **COO** | Melihat metrik: lama mendapat harga, vendor yang tidak menjawab, pilihan yang bukan termurah beserta alasannya |

## 5. Ruang Lingkup Fase 1

### 5.1 Sebelas keputusan pemilik (13 Desember 2026)

| # | Keputusan | Pilihan | Alternatif yang tidak dipilih |
|---|---|---|---|
| D1 | Masalah | Untuk satu pekerjaan S1, minta harga ke paling banyak 3 vendor, manusia memilih satu, PO dikirim | PO saja; belanja barang dan stok |
| D2 | Awal dan batas S1 | Staf mulai dari work order S1 yang belum punya vendor. Darurat ditolak. Staf mengisi vendor di S1 sendiri; S4 memperingatkan bila berbeda | S4 menulis ke S1; S4 berdiri sendiri |
| D3 | Email tanpa manusia | Hanya satu pengingat. Email lain selalu menunggu tombol | Permintaan harga otomatis; semua manual |
| D4 | Bentuk balasan | Isi email atau PDF berteks. Scan dan foto masuk antrean | Isi email saja |
| D5 | Persetujuan PO | Sampai USD 1.000,00 satu orang. Di atas itu `admin` yang bukan pemilih vendor | Selalu dua orang; selalu satu orang |
| D6 | Batas waktu | 3 hari, bisa diubah per permintaan; pengingat 1 hari sebelumnya; setelah lewat, staf memutuskan | 7 hari; tanpa batas |
| D7 | Titik akhir | Staf menandai jawaban vendor atas PO; alert bila tidak dijawab 24 jam | PO terkirim; sampai cocok dengan invoice |
| D8 | Memilih vendor | Staf, dari tabel perbandingan. Alasan wajib bila bukan yang jelas termurah atau penawaran kurang dari 2 | AI menyarankan; otomatis termurah |
| D9 | Catatan email keluar | Tabel notifikasi S4 sendiri; alert kegagalan kirim mencakup semua sistem | Satu tabel bersama |
| D10 | Master vendor | Dibaca dari S2 lewat view | Pindah ke platform; daftar sendiri |
| D11 | Master properti | Tetap milik S1 | Pindah ke platform |

### 5.2 Termasuk dan tidak termasuk

| Termasuk | Tidak termasuk |
|---|---|
| Permintaan harga untuk **satu** work order S1 yang belum punya vendor | Satu permintaan untuk beberapa pekerjaan; permintaan tanpa work order |
| 1–3 vendor dari master vendor S2 yang punya alamat email | Mencari vendor baru; vendor yang disarankan sistem; menambah vendor dari S4 |
| Email terpisah untuk setiap vendor, dengan kode sendiri | Portal vendor; WhatsApp; telepon |
| Satu pengingat otomatis per vendor | Pengingat berulang; eskalasi otomatis ke vendor lain |
| Membaca penawaran dari isi email atau satu PDF berteks | OCR scan dan foto; Word dan Excel; beberapa PDF sekaligus |
| Tabel perbandingan: harga, status pajak, tanggal bisa mulai, masa berlaku | Saran, skor, atau peringkat dari AI; riwayat kinerja vendor |
| Memilih vendor, memastikan harga akhir, dan persetujuan menurut batas nilai | Tawar-menawar; persetujuan bertingkat lebih dari dua orang; anggaran per properti |
| PO sebagai email bertemplate | PO berbentuk PDF; tanda tangan elektronik; kontrak |
| Membatalkan PO dan menerbitkan yang baru | Mengubah PO yang sudah terkirim; PO sebagian |
| Staf menandai PO diterima atau ditolak | Mengatur jadwal kunjungan; memastikan pekerjaan selesai (itu S1) |
| Kabar penutupan ke vendor yang tidak terpilih, lewat tombol | Alasan rinci kenapa vendor tidak terpilih |
| Rincian kerja yang ditulis staf | Meneruskan email atau foto dari penghuni ke vendor |
| Peringatan bila vendor di S1 kosong atau berbeda dari PO | Menulis ke S1, S2, atau software akuntansi |
| Log, audit, metrik, alert, bagian S4 di laporan mingguan | Pemeriksaan lisensi, asuransi, atau kontrak vendor |
| | Mencatat penawaran lewat telepon (vendor diminta mengirim email) |
| | S2 membandingkan invoice dengan PO |

Alasan pembatasan sama dengan S1–S3: fase 1 harus bisa diselesaikan dan dioperasikan satu orang. Setiap baris di kolom kanan adalah pekerjaan tersendiri, bukan "sekalian".

## 6. Alur Bisnis

1. **Mulai.** Staf membuka daftar pekerjaan S1 yang bisa dimintakan harga, memilih satu, menulis rincian kerja, dan memilih 1–3 vendor. Sistem memperlihatkan isi email sebelum dikirim.
2. **Kirim.** Staf menekan kirim. Setiap vendor menerima email sendiri dengan kode sendiri (`RFQ-2026-0007-B`) dan batas waktu.
3. **Menunggu.** Balasan bisa datang dalam hitungan menit atau hari. Satu hari sebelum batas, vendor yang sama sekali belum menjawab menerima satu pengingat otomatis.
4. **Membaca balasan.** LLM menyalin harga dan tanggal seperti tertulis. Kode memastikan vendornya benar dan angkanya sungguh tertulis. Penawaran yang jelas langsung tercatat. Sisanya (pertanyaan, penolakan, harga bersyarat, scan, pengirim tidak dikenal) masuk antrean manusia.
5. **Memilih.** Staf membandingkan, memilih satu, memastikan harga akhir termasuk pajak, dan menulis alasan bila diwajibkan.
6. **Menyetujui dan mengirim PO.** Sampai USD 1.000,00 boleh orang yang sama. Di atas itu harus admin lain. Sistem memeriksa keadaan di S1 sekali lagi, lalu mengirim PO.
7. **Jawaban vendor.** Staf membaca jawaban dan menandai diterima atau ditolak. Bila ditolak, penawaran lain masih bisa dipilih. Bila diterima, staf menugaskan vendor di S1 dan boleh mengirim kabar penutupan ke vendor lain.

## 7. Kriteria Penerimaan Fase 1

Fase 1 dinyatakan memenuhi syarat hanya bila semua kriteria terbukti dengan pengujian atau data uji ketahanan. "Data uji" di sini berarti email simulasi.

| # | Kriteria | Cara membuktikan |
|---|---|---|
| AC-1 | **Satu pekerjaan, satu PO aktif.** Satu work order paling banyak punya satu PO aktif, walaupun tombol ditekan 5 kali atau oleh dua orang bersamaan. Permintaan harga yang belum dibatalkan juga paling banyak satu | Uji tombol 5×; dua staf memilih vendor berbeda bersamaan; indeks unik parsial di database; kueri audit mengembalikan 0 baris |
| AC-2 | **Hanya pengingat yang terkirim sendiri.** Setiap email lain punya catatan siapa yang menekan tombol. Tidak ada email bertemplate sama yang terkirim dua kali untuk hal yang sama | Constraint: `requested_by` wajib kecuali `rfq_reminder`; uji worker dimatikan di antara pesan baris dan kirim; hitung email di kotak masuk vendor simulasi |
| AC-3 | **Harga PO adalah harga yang dipastikan manusia,** termasuk pajak, dan aturan USD 1.000,00 tidak bisa dilewati: di atas batas, penyetuju harus `admin` dan bukan pemilih vendor | Uji matriks peran × nilai (tepat di batas dan 1 sen di atasnya); constraint database; baca balik isi PO terkirim terhadap data tersimpan |
| AC-4 | **Harga karangan tidak pernah tercatat otomatis.** Harga yang tidak tertulis, ganda, bersyarat, atau salah hitung masuk antrean | Uji dengan LLM palsu yang mengarang harga; golden dataset: **0** penawaran berharga salah tercatat otomatis |
| AC-5 | **Penawaran tidak pernah tertukar vendor.** Otomatis hanya bila thread atau kode cocok **dan** alamat pengirimnya sama dengan alamat yang diundang. Selain itu masuk antrean | Uji kode vendor lain, alamat lain dengan thread benar, kode dan thread bertentangan, pengirim tidak dikenal |
| AC-6 | **Waktu tunggu tahan mati.** Pengingat terkirim tepat satu kali ke vendor yang belum menjawab, selama batasnya belum lewat. Batas waktu tetap berlaku dan terlihat walaupun laptop sempat mati | Uji dengan jam palsu; laptop dimatikan melewati jam pengingat, lalu melewati batas; satu permintaan nyata berdurasi 3 hari di fase laptop |
| AC-7 | **Tidak ada balasan yang hilang.** Setiap email yang lolos filter L1 ke alamat S4 berakhir di tepat satu status (`recorded`, `handled`, `dismissed`, `needs_review`) atau terlihat di DLQ, termasuk yang terlambat, kosong, berupa pertanyaan, menolak, atau berlampiran scan | Set kasus tepi + katalog chaos S4; kueri rekonsiliasi: jumlah event email S4 = jumlah pesan |
| AC-8 | **Privasi.** Email dan telepon penyewa tidak ikut terkirim ke vendor, dan vendor tidak mengetahui vendor lain | Uji rincian kerja berisi email atau telepon → ditolak; periksa semua email keluar di kotak masuk simulasi; satu penerima per email |
| AC-9 | **Keadaan di S1 dihormati.** Pekerjaan `emergency` ditolak. PO ditahan bila pekerjaannya sudah ditutup, dibatalkan, atau ditugaskan ke pihak lain di S1 | Uji perubahan S1 sebelum tombol ditekan dan di antara persetujuan dan pengiriman |
| AC-10 | **Yang terabaikan terlihat.** Alert menyala bila PO tidak dijawab 24 jam, atau vendor di S1 kosong atau berbeda dari PO yang diterima | Uji dengan jam palsu; satu kejadian nyata di run kontinu |
| AC-11 | **Isolasi tenant.** Work order, vendor, penawaran, dan PO tenant lain tidak pernah dipakai atau terlihat | Uji isolasi pada semua tabel `s4_*` dan tiga view kontrak |
| AC-12 | **S1, S2, dan S3 tidak terganggu.** Semua tes ketiganya lulus setelah perubahan platform (ADR-0017). Email ke alamat lain tidak pernah menjadi penawaran, dan sebaliknya | Tes + eval S2 offline + satu gelombang campuran empat sistem di mailbox yang sama |
| AC-13 | **Setiap keputusan bisa dijelaskan dari data.** Untuk setiap PO terlihat: siapa yang diundang, siapa menjawab apa, hasil setiap cek, siapa memilih dan kenapa, siapa menyetujui, apa yang dikirim, dan jawaban vendor | Jejak lengkap untuk 100% data uji; pemilik menjelaskan 20 kasus acak tanpa membaca kode |
| AC-14 | **Cukup cepat.** 95% balasan selesai diproses (tercatat atau masuk antrean) dalam 5 menit sejak email tiba | Pengukuran dari `received_at` sampai status pertama setelah `received` |

Angka di AC-10 dan AC-14 adalah **target awal**, bukan janji ke klien. Selain AC di atas, fase laptop S4 mengikuti ADR-0009 dan ADR-0016 butir 5: minimal 100 email balasan vendor (sekitar 35 permintaan harga) dari simulator ditambah email manual, seluruh katalog chaos S4, satu run kontinu 24–72 jam kecuali pemilik memutuskan lain secara tertulis, gladi VPS, dan laporan uji ketahanan.

## 8. Metrik yang Dilaporkan

| Metrik | Definisi |
|---|---|
| Permintaan harga | Dikirim, selesai, dan dibatalkan per periode |
| Tingkat jawaban | Vendor yang menjawab dibanding yang diundang; dan berapa yang menjawab setelah pengingat |
| Waktu sampai penawaran pertama dan kedua | Dari email terkirim; median |
| Waktu siklus | Dari permintaan dikirim sampai PO diterima; median |
| % penawaran tercatat tanpa manusia | Dari semua balasan yang berupa penawaran; sisanya dirinci menurut alasan antrean |
| Waktu tunggu manusia | Dari masuk antrean sampai diputuskan; dari dipilih sampai disetujui |
| Pilihan bukan termurah | Jumlah dan alasannya |
| PO per hasil | Diterima, ditolak, dibatalkan, belum dijawab |
| Nilai PO | Total nominal PO yang diterima, per mata uang |
| Beda vendor dengan S1 | Jumlah kejadian `s4_assignment_mismatch` |
| Biaya LLM per balasan | Dari cost ledger |

**Tidak dilaporkan:** "penghematan" dari membandingkan harga. Di fase simulasi harganya buatan sendiri, dan pada klien nyata angka itu butuh pembanding yang disepakati (`context/rules.md` §1.7).

## 9. Batasan

- Satu tenant, satu mata uang (simulasi: `USD`), satu bahasa email masuk (Inggris). Template dalam bahasa Inggris dan Indonesia mengikuti `tenants.locale`, seperti S1.
- S4 membutuhkan **S1 dan S2 aktif** untuk tenant yang sama, dengan master vendor S2 yang berisi alamat email.
- Batas waktu dihitung 24 jam sehari, termasuk malam dan hari libur (Q4).
- Batas Gmail (ADR-0009 butir 4) berlaku bersama untuk empat sistem: sekitar 30 email masuk per gelombang dan sekitar 100 per hari. Satu permintaan harga menghabiskan sekitar 10 email (masuk dan keluar), jadi 35 permintaan butuh minimal dua hari uji.
- Pengirim yang diterima tetap dibatasi `INBOUND_SENDER_ALLOWLIST` selama mailbox uji juga menerima email lain. Alamat vendor simulasi harus terdaftar di sana.
- Alamat plus membuat satu mailbox melayani empat sistem, tetapi vendor yang mengetik alamat dasar tetap masuk S1 (S3-C12). **Sebelum klien nyata, setiap sistem mendapat alamat terpisah** (misalnya `procurement@…`), sesuai saran laporan fase laptop S3 (ADR-0018 butir 4).
- S4 bukan sistem akuntansi. PO tidak otomatis menjadi utang di buku klien.
- Bukti fase laptop adalah bukti simulasi: vendor, harga, dan balasan buatan (`context/rules.md` §1.7, ADR-0009).

## 10. Asumsi dan Pertanyaan Terbuka

**Asumsi:**

- A1. Vendor bersedia membalas email dengan harga, di isi email atau PDF berteks.
- A2. Rincian kerja tertulis tanpa foto cukup untuk memberi harga pada sebagian pekerjaan. Bila tidak, banyak balasan berupa pertanyaan atau harga bersyarat.
- A3. Vendor membalas email yang diterimanya, sehingga thread atau kodenya terbawa.
- A4. Staf mau menugaskan vendor di S1 setelah PO diterima.

**Pertanyaan terbuka (tidak menghalangi implementasi fase 1):**

- Q1. Kapan S2 membandingkan invoice dengan harga PO? Ini kandidat pertama fase 2, karena menutup celah terbesar S2. Butuh view milik S4 dan ADR sendiri, sebab S2 dan S4 akan saling membaca.
- Q2. Perlukah foto kerusakan dikirim ke vendor? Foto penghuni bisa memuat data pribadi. Pemicu: lebih dari sepertiga balasan berupa pertanyaan atau harga bersyarat.
- Q3. Perlukah S1 bisa mengganti vendor yang sudah ditugaskan? Tanpa itu, PO yang dibatalkan setelah penugasan menjadi jalan buntu. Pemicu: terjadi di fase laptop atau pada klien nyata.
- Q4. Perlukah jam kerja dan hari libur dalam batas waktu dan alert? Pertanyaan yang sama dengan S3 Q4.
- Q5. Bagaimana vendor baru masuk? Saat ini hanya lewat impor CSV master vendor S2.
- Q6. Perlukah mencatat penawaran lewat telepon? Pemicu: klien nyata yang vendornya jarang memakai email.
- Q7. Berapa lama penawaran dan PO disimpan? Dokumen yang mengikat uang biasanya disimpan bertahun-tahun. Angkanya disepakati per klien sebelum data nyata.
- Q8. Apakah PO lewat email cukup mengikat secara hukum di negara klien, dan teks apa yang wajib ada? Ditinjau sebelum klien nyata; template fase 1 bukan nasihat hukum.

## 11. Rujukan

- Context platform: `context/prd.md`, `context/architecture.md`, `context/design.md`, `context/rules.md`, `context/schema.md`
- Sistem yang dibaca: `systems/s1-maintenance/context/` (work order, master properti), `systems/s2-invoices/context/` (master vendor)
- Rancangan sistem ini: `architecture.md`, `design.md`, `rules.md`, `schema.md` (satu folder)
- Keputusan: `docs/adr/0015-dokumen-s4-selama-fase-laptop-s3.md`, `docs/adr/0016-s4-permintaan-harga-dan-po-fase-1.md`, `docs/adr/0017-platform-sistem-keempat.md`
- Rencana implementasi: `docs/plans/s4-procurement-fase-1.md` (ADR-0018)
