# ADR-0016 — S4 = Vendor Quotes & Purchase Orders, batasnya dengan S1 dan S2, dan ruang lingkup fase 1

- **Status:** Diterima (13 Desember 2026). Pemilik memilih D1–D11, lalu menyetujui ruang lingkup dan kriteria penerimaan secara keseluruhan. Butir 6 diubah oleh ADR-0018: implementasi dimulai sebelum milestone S3.
- **Tanggal:** 13 Desember 2026
- **Mengubah:** `context/prd.md` §7 (nama dan status S4)
- **Terkait:** ADR-0010 dan ADR-0012 (S4 ditolak sebagai sistem kedua dan ketiga karena rumit), ADR-0011 (kontrak baca antar sistem), ADR-0013 (S4 sebelum VPS), ADR-0015 (dokumen S4 selama fase laptop S3), ADR-0017 (perubahan platform untuk S4)

## Konteks

Roadmap (`context/prd.md` §7) mencatat S4 sebagai "Vendor & Procurement (RFQ/PO)" dengan catatan "kompleksitas negosiasi dan dokumen tinggi". ADR-0013 memperingatkan bahwa S4 bisa jauh lebih besar dari S2, dan bahwa spesifikasi yang tidak bisa diselesaikan satu orang adalah pemicu untuk meninjau ulang. Jadi Discovery S4 harus menemukan fase 1 yang kecil.

Fakta dari repository yang membentuk keputusan ini:

1. **S1 berhenti di `triage_ready`.** Manusia menugaskan vendor lewat halaman S1, dan nama vendor diketik bebas (`s1_work_orders.assignee_ref`). S1 tidak menyimpan harga.
2. **S2 tidak bisa menangkap tagihan kelebihan harga**, karena tidak ada nominal yang disetujui untuk dibandingkan (ADR-0010, konsekuensi pertama).
3. **Master vendor milik S2** (`s2_vendors`, `s2_vendor_emails`).
4. **Pembaca teks PDF dan pengurai uang** ada di kode S2 dan sudah lulus fase laptop.
5. **S1 tidak bisa mengganti vendor yang sudah ditugaskan.** `assignRequest` menolak permintaan yang sudah `assigned`.
6. **Run platform bisa tidur sampai waktu tertentu** (`workflow_runs.resume_at` dihormati `claimRun`), jadi menunggu berhari-hari tidak butuh mekanisme baru.

## Keputusan

1. **S4 adalah Vendor Quotes & Purchase Orders** (`s4-procurement`): meminta harga ke beberapa vendor untuk satu pekerjaan S1, menunggu balasannya, membandingkan, lalu menerbitkan satu surat pesanan (PO) yang disetujui manusia.

   Alasan memilih bentuk ini (nilai belajar, ADR-0009 butir 6):
   - **Menunggu beberapa pihak berhari-hari.** S1–S3 selesai dalam hitungan menit atau menunggu satu manusia di dalam perusahaan. S4 menunggu sampai tiga pihak luar, dengan pengingat dan batas waktu.
   - **Komitmen uang keluar.** PO adalah janji membayar. Ini kali pertama sistem menerbitkan sesuatu yang mengikat, jadi persetujuan dua orang dan penjaga "satu PO aktif" harus benar.
   - **Nominal yang disetujui akhirnya tercatat**, sehingga celah S2 (fakta 2) bisa ditutup di fase berikutnya.
2. **Batas dengan S1 dan S2:**

   | | S1 | S2 | S4 |
   |---|---|---|---|
   | Pertanyaan yang dijawab | Apa yang rusak dan di mana? | Bolehkah tagihan ini dibayar? | Siapa yang mengerjakan, dan berapa harganya? |
   | Dimulai oleh | Email penghuni | Email vendor berisi invoice | Staf, dari satu work order S1 |
   | Hasil | Work order | Invoice siap dibayar | PO yang diterima vendor |
   | Alamat masuk | Alamat S1 | `+invoices` | `+procurement` |

3. **Sebelas keputusan ruang lingkup** (dipilih pemilik, 13 Desember 2026):
   - **D1 Masalah:** untuk satu pekerjaan perbaikan S1, minta harga ke paling banyak 3 vendor, manusia memilih satu, PO dikirim. Tanpa tawar-menawar, tanpa belanja barang atau stok.
   - **D2 Awal:** staf memulai dari work order S1 yang belum punya vendor. Pekerjaan `emergency` ditolak. Setelah PO, staf mengisi vendor di S1 sendiri, dan S4 memberi peringatan bila berbeda.
   - **D3 Email otomatis:** hanya satu pengingat ke vendor yang belum menjawab. Permintaan harga, PO, pembatalan, dan kabar penutupan selalu menunggu tombol dari manusia.
   - **D4 Bentuk balasan:** isi email atau PDF berteks. Scan dan foto masuk antrean manusia.
   - **D5 Persetujuan PO:** sampai USD 1.000,00 satu orang (`coordinator` atau `admin`) boleh memilih dan menyetujui. Di atas itu harus `admin` yang berbeda orang dari pemilih vendor.
   - **D6 Batas waktu:** 3 hari, bisa diubah per permintaan. Satu pengingat 1 hari sebelum batas. Setelah batas lewat, sistem tidak memutuskan apa pun.
   - **D7 Titik akhir:** vendor menjawab PO, lalu staf menandai diterima atau ditolak. Alert menyala bila tidak ada jawaban dalam 24 jam.
   - **D8 Memilih vendor:** staf memilih dari tabel perbandingan dan memastikan harga akhir. Alasan wajib ditulis bila pilihannya bukan yang jelas termurah atau penawaran yang masuk kurang dari 2.
   - **D9 Email keluar:** S4 punya tabel notifikasinya sendiri (ADR-0017).
   - **D10 Master vendor:** dibaca dari S2 lewat view (ADR-0017).
   - **D11 Master properti:** tetap milik S1 (ADR-0017).
4. **Aturan pendukung** (rinciannya di `systems/s4-procurement/context/design.md`):
   - Satu work order paling banyak punya satu permintaan harga yang belum dibatalkan dan satu PO aktif. Dijaga indeks unik di database.
   - Setiap vendor menerima email sendiri dengan kode sendiri (`RFQ-2026-0007-B`) dan tidak tahu siapa vendor lainnya.
   - Model menyalin harga dan tanggal seperti tertulis. Kode yang mengurai, memastikan angkanya tertulis, dan memutuskan apakah boleh dicatat tanpa manusia.
   - Hanya penawaran yang jelas yang dicatat otomatis. Penolakan, pertanyaan, jawaban PO, dan harga bersyarat selalu dibaca manusia.
   - PO yang sudah terkirim tidak pernah diubah. Perubahan berarti pembatalan dan PO baru.
   - Vendor yang tidak terpilih baru dikabari setelah PO diterima, supaya penawaran mereka masih bisa dipakai bila vendor pertama menolak.
5. **Kriteria penerimaan** adalah AC-1 sampai AC-14 di `systems/s4-procurement/context/prd.md` §7. Fase laptop S4 mengikuti ADR-0009. Ukuran volumenya **minimal 100 email balasan vendor** (sekitar 35 permintaan harga), karena email balasanlah yang diproses sistem, sama seperti 100 email di S3.
6. **Waktu mulai implementasi:** setelah milestone fase laptop S3 disetujui, bagian email S4 ditinjau ulang terhadap hasil S3 (ADR-0015 butir 4), dan rencana implementasi ditulis atas permintaan pemilik.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| PO saja, dari harga satu vendor (D1) | Paling kecil, tetapi tidak ada perbandingan harga dan hampir tidak ada kompetensi baru |
| Belanja barang, katalog, dan stok (D1) | Masalah lain, tidak tersambung ke S1 dan S2, dan paling besar |
| S4 mengisi vendor di S1 otomatis (D2) | Melanggar ADR-0011 (sistem tidak menulis ke sistem lain) dan mengubah S1 yang sudah lulus fase laptop |
| S4 berdiri sendiri tanpa S1 (D2) | Data pekerjaan dan lokasi menjadi ganda |
| Permintaan harga terkirim otomatis ke vendor yang cocok (D3) | Vendor bisa menerima permintaan yang salah atau terlalu sering, dan email ke pihak ketiga sulit ditarik |
| Pengingat juga manual (D3) | Staf harus mengingat sendiri siapa yang belum menjawab, padahal itu bagian yang paling aman untuk dibantu sistem |
| Isi email saja (D4) | Sebagian besar penawaran vendor diperkirakan berupa PDF, sehingga hampir semua harus diketik staf |
| Selalu dua orang, atau selalu satu orang (D5) | Yang pertama memperlambat pekerjaan kecil; yang kedua tidak punya pengaman untuk nilai besar |
| Batas 7 hari, atau tanpa batas (D6) | Perbaikan tertunda seminggu; atau menggantung selamanya bila satu vendor tidak pernah menjawab |
| Berhenti saat PO terkirim (D7) | Tidak ada yang tahu bila vendor menolak |
| S2 ikut membandingkan invoice dengan PO (D7) | Paling berguna untuk bisnis, tetapi mengubah S2 yang sudah lulus dan membuat fase 1 jauh lebih besar. Menjadi kandidat pertama fase 2 (PRD Q1) |
| AI menyarankan pemenang (D8) | Orang cenderung menyetujui tanpa memeriksa, dan alasan model sulit dipertanggungjawabkan |
| Otomatis memilih yang termurah (D8) | Harga terendah bisa berarti belum termasuk pajak, bersyarat, atau baru bisa datang minggu depan |

## Konsekuensi

- **S4 butuh S1 dan S2 aktif** untuk klien yang sama: work order dari S1, master vendor dari S2.
- **Kelebihan harga belum tertangkap otomatis.** S4 menyimpan harga yang disetujui, tetapi S2 belum membacanya. Klaim apa pun harus menyebut ini.
- **Staf mengetik nama vendor dua kali** (di S4 lewat pilihan, di S1 lewat ketikan). Salah ketik tertangkap alert `s4_assignment_mismatch`, dan bila dibiarkan akan muncul lagi sebagai `vendor_mismatch` di S2.
- **PO yang dibatalkan setelah vendor ditugaskan di S1 menjadi jalan buntu** untuk work order itu, karena S1 belum bisa mengganti vendor (fakta 5). Fase 1 hanya memperlihatkannya. Pemicu mengubah S1: kasus ini muncul di fase laptop atau pada klien nyata (PRD Q3).
- **Balasan vendor yang mengabaikan Reply-To masuk ke S1** dan diproses sebagai permintaan perbaikan, termasuk kemungkinan S1 membalas vendor. Risiko yang sama dengan S3-C12, yang belum diuji saat ADR ini ditulis.
- **Vendor menilai tanpa foto.** S4 tidak mengirim foto kerusakan, jadi pertanyaan balik dan harga bersyarat mungkin sering muncul. Rasionya diukur.
- **Aturan dua orang hanya sekuat pembagian token.** Satu orang yang memegang dua token dengan nama berbeda tetap bisa melewatinya. Selama simulasi, kedua orang itu adalah pemilik sendiri.
- **Kuota Gmail dibagi empat sistem.** Satu permintaan harga menghasilkan sekitar 10 email keluar dan masuk, jadi 35 permintaan butuh dua hari uji atau lebih (ADR-0009 butir 4).
- **Bukti yang dihasilkan adalah bukti simulasi.** Harga, vendor, dan kecepatan jawab dibuat sendiri, jadi angka "penghematan" tidak boleh diklaim.
- **Pemicu peninjauan:** ada pengguna nyata; rasio penawaran bersyarat atau pertanyaan vendor tinggi; vendor sering menolak PO; hasil fase laptop S3 mengubah cara pencocokan balasan; atau implementasi ternyata tidak bisa dijelaskan satu orang (ADR-0013).
