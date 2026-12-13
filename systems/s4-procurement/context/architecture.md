# Arsitektur Sistem S4 — Vendor Quotes & Purchase Orders

> **Status:** Disetujui bersama ruang lingkup S4 (13 Desember 2026). Bagian email ditinjau ulang terhadap hasil S3 pada 13 Desember 2026 (ADR-0018 butir 4; `design.md` §16). Implementasi dimulai sebelum milestone S3 atas keputusan pemilik (ADR-0018).
> **Tanggal:** 13 Desember 2026
> **Context induk:** `context/architecture.md` (lapisan, stack, komponen bersama)

---

## 1. Posisi Sistem Ini

S4 adalah pemakai keempat platform. Ia sistem pertama yang dimulai oleh **staf**, bukan oleh email masuk, dan yang pertama membaca dua sistem lain sekaligus.

```
S4 (permintaan harga & PO) ──baca saja──► S1 (work order, master properti)
   │                       ──baca saja──► S2 (master vendor)
   └── memakai → Platform (ingress email, tenancy, orkestrasi, state, HITL,
          │                 email keluar, pembaca dokumen*, observability)
          └── berjalan di → Infrastruktur (Node.js, PostgreSQL, gateway LLM, SMTP Gmail)

* pembaca PDF dan pengurai uang naik dari S2 ke platform (ADR-0017)
```

S4 tidak membaca dan tidak menulis data S3.

## 2. Komponen S4

| Komponen | Tanggung jawab | Lapisan platform |
|---|---|---|
| **Work Picker** | Menampilkan work order S1 yang boleh dimintakan harga, dan menolak yang darurat atau sudah punya vendor | L4 (halaman), L3 (aturan) |
| **RFQ Desk** | Membuat draf permintaan: rincian kerja, 1–3 vendor, batas waktu; menampilkan isi email sebelum dikirim | L4 |
| **Scope Guard** | Menolak rincian kerja yang memuat alamat email atau nomor telepon | L3 (deterministik) |
| **Email Dispatcher** | Menjalankan satu permintaan kirim yang dibuat tombol manusia: memeriksa ulang keadaan, mengirim sekali saja, membaca balik | L2/L4 |
| **Reminder Scheduler** | Membuat run yang tidur sampai waktu pengingat; saat bangun memeriksa ulang lalu mengirim atau tidak | L2 |
| **Reply Intake** | Menerima email dari router platform, membuat satu event dan satu pesan per email (`external_id` berakhiran `#procurement`), menyimpan PDF | L1 |
| **Vendor Identifier** | Menentukan pesan ini dari vendor mana untuk permintaan mana: thread, kode, alamat pengirim | L3 (deterministik) |
| **Quote Extractor** | Mengubah isi email dan PDF menjadi objek tervalidasi Zod lewat router LLM | L3 |
| **Quote Checker** | Memastikan harga tertulis, tunggal, tidak bersyarat, dan hitungannya cocok | L3 (deterministik) |
| **Reply Gate** | Mencatat penawaran, atau membuka tugas manusia beserta semua alasannya | L2/L3 |
| **Comparison Board** | Tabel perbandingan, pemilihan vendor, harga akhir, alasan | L4 |
| **Approval Guard** | Menegakkan batas nilai dan aturan dua orang | L3 (deterministik) + database |
| **PO Issuer** | Membuat PO, memeriksa ulang S1, mengirim lewat Email Dispatcher, mencatat jawaban vendor, membatalkan | L4 |
| **Assignment Watcher** | Membandingkan vendor PO dengan vendor yang diketik di S1 | L3 (dihitung saat dibaca) |
| **Reporter** | Metrik S4, bagian S4 di laporan mingguan, alert S4 | L4 |

## 3. Alur Data

Tiga jenis pekerjaan masuk ke worker. Masing-masing punya satu pipeline dan satu tipe event.

```
A. Tombol manusia  ──► events (source = manual)  ──► run ──► Email Dispatcher
   kirim RFQ, kirim PO, batalkan PO, kabar penutupan          periksa ulang → kirim sekali → baca balik

B. Waktu           ──► events (source = schedule) ──► run tidur sampai resume_at
   pengingat                                        ──► periksa ulang → kirim pengingat | lewati + alasan

C. Email vendor    ──► router email platform ──► Reply Intake
                                                    │
                                                    ▼
                        events (<Message-ID>#procurement) + s4_messages (received)
                                                    │
                                                    ▼
                        Vendor Identifier ─► baca PDF ─► Quote Extractor ─► Quote Checker
                                                    │
                                        Reply Gate ─┼─ jelas ──────► s4_quotes (active) ──► COMPLETED
                                                    └─ tidak jelas ► NEEDS_HUMAN ──► antrean /ui
```

Keputusan staf atas data (bukan atas email) tidak melewati worker. Semuanya satu transaksi di server HTTP:

```
draf RFQ ──[kirim]──► open ──[pilih vendor + harga akhir]──► PO pending_approval
                       ▲                                          │ [setujui]
                       │                                          ▼
                       │                       approved ──(pipeline A)──► sent
                       │                                          │ [jawaban vendor]
                       └──── refused / cancelled ◄────────────────┼────► accepted ──► RFQ completed
```

**Kenapa tombol "kirim" tidak langsung mengirim email.** Server HTTP hanya mencatat permintaan dan membuat run, dalam satu transaksi. Worker yang mengirim. Dengan begitu SMTP yang mati, laptop yang mati, atau tombol yang ditekan lima kali memakai retry, DLQ, dan penjaga duplikat yang sama dengan pekerjaan lain (ADR-0004).

## 4. Batas Sistem

**Milik S4:** permintaan harga, undangan vendor, pesan vendor, penawaran, PO, aturan cek dan persetujuan, template email vendor, tabel `s4_*`, metrik S4.

**Milik platform:** router email dan poller, filter L1, isolasi tenant, status run dan run yang tidur, idempotency, HITL, kirim sekali saja, pembaca PDF, pengurai uang dan tanggal (setelah ADR-0017), logging dan alert, cost ledger, halaman login `/ui`, token operator.

**Milik S1, dibaca S4 lewat kontrak:** work order (status, urgensi, kategori, deskripsi, vendor yang ditugaskan) lewat `s1_work_order_lookup_v2`; alamat properti lewat `s1_property_lookup_v1`.

**Milik S2, dibaca S4 lewat kontrak:** nama, alias, alamat email, dan status aktif vendor lewat `s2_vendor_lookup_v1`.

S4 **tidak pernah** menulis ke tabel sistem lain dan tidak mengimpor kodenya (ADR-0011).

**Di luar sistem:** negosiasi, kontrak, tanda tangan, jadwal kunjungan, pembayaran, dan software akuntansi.

## 5. Perubahan Platform, S1, dan S2 yang Dibutuhkan

Rinciannya di ADR-0017. Ringkasnya:

| Perubahan | Kenapa | Dampak ke S1–S3 |
|---|---|---|
| Alert `notification_failure_rate` membaca semua tabel notifikasi terdaftar | PO yang gagal massal harus terlihat | Kegagalan kirim S3 juga mulai terhitung |
| Alert `worker_stale` mengabaikan run yang sengaja tidur | Pengingat menunggu berhari-hari dengan status `RECEIVED` | Tidak ada; S1–S3 tidak memakai run tidur |
| Pembaca PDF, pengurai uang dan tanggal, normalisasi nama vendor, cek "tertulis" naik dari S2 | S4 pemakai kedua; menyalin dilarang | Jalur impor S2 berubah; perilaku tetap |
| Pencarian notifikasi dari Message-ID dan `isOwnAddress` naik ke platform | S4 pemakai berikutnya | S1 dan S3 memanggil fungsi platform; perilaku tetap |
| `OutboundMail.from` opsional (ADR-0018 butir 4) | Email S4 dikirim dari alias `+procurement` | Tidak ada: tanpa nilai, pengirim tetap `SMTP_FROM` |
| View `s1_work_order_lookup_v2` | S4 butuh urgensi, kategori, dan deskripsi | View baru milik S1; `v1` tetap untuk S2 |
| View `s2_vendor_lookup_v1` | S4 butuh nama dan email vendor | View baru milik S2; tabel S2 tetap |
| Registry sistem, navigasi `/ui`, alert, laporan mingguan, retensi, penghapusan tenant | Mekanisme yang sudah ada | Satu baris di `src/systems/registry.ts`; tabel `s4_*` ditambahkan ke daftar penghapusan tenant |

## 6. Dependensi

| Dependensi | Wajib untuk fase 1? | Bila tidak tersedia |
|---|---|---|
| S1 aktif, dengan work order | Ya | Tidak ada yang bisa dimintakan harga |
| S2 aktif, dengan master vendor beralamat email | Ya | Vendor tanpa alamat email tampil, tetapi tidak bisa dipilih |
| Tiga view kontrak | Ya | Error `permanent`: tombol ditolak dengan pesan jelas, run masuk DLQ, alert `s4_contract_broken`. Tidak pernah dianggap "work order tidak ada" |
| Mailbox Gmail uji yang sama, alamat `+procurement` | Ya | Balasan vendor tidak terbaca; alert platform `mailbox_unreachable` |
| SMTP Gmail | Ya | Run kirim `RETRY_SCHEDULED`, lalu DLQ; PO tetap `approved` dan alert `s4_po_not_sent` menyala |
| Gateway LLM laptop, DeepSeek-V4.1-Flash (ADR-0007) | Ya | Balasan tertunda, lalu DLQ; tidak hilang. Mengirim RFQ dan PO **tidak** membutuhkan LLM |
| Pustaka `unpdf` (ADR-0010, sudah ada) | Ya | — |
| Alamat pengirim berbeda untuk setiap vendor simulasi | Ya, untuk fase laptop | Temuan S3 (12 Desember 2026): Gmail mempertahankan alamat plus sebagai `From` hanya bila alamat itu didaftarkan sebagai alias "Send mail as". Pemilik perlu menambah 3–4 alias di akun simulasi. Setiap alias juga ditulis di `INBOUND_SENDER_ALLOWLIST` dan di master vendor S2. Dibuktikan sebelum simulator ditulis |
| Alias "Send mail as" `+procurement` di mailbox operator | Tidak wajib; tanpa alias, email S4 hanya punya Reply-To | `from_address` dikosongkan, dan risiko vendor membalas ke alamat dasar (S3-C12) tetap ada dan dicatat di laporan. Dibuktikan dengan probe sebelum `from_address` diisi |
| Dua token operator dengan orang berbeda | Ya, untuk menguji PO di atas batas | Aturan dua orang tidak bisa diuji |
| Dependensi npm baru | Tidak | Tidak ada yang direncanakan |

## 7. Keputusan Arsitektur yang Sudah Diambil

| # | Keputusan | Alasan |
|---|---|---|
| S4-A1 | Satu permintaan (RFQ) untuk satu work order; satu undangan per vendor; satu PO aktif per work order. Dijaga indeks unik parsial | Pesanan ganda adalah kegagalan terburuk sistem ini; penjaganya harus di database, bukan di tombol |
| S4-A2 | Server HTTP mencatat dan membuat run; hanya worker yang mengirim email | Retry, DLQ, dan idempotensi sama untuk semua email (ADR-0004) |
| S4-A3 | Pengingat adalah run yang tidur; **batas waktu bukan run**, melainkan dihitung dari `deadline_at` setiap kali dibaca | Pengingat punya efek samping, jadi butuh retry dan jejak. Batas waktu hanya mengubah tampilan dan alert, jadi tidak ada yang bisa terlewat saat laptop mati |
| S4-A4 | Identitas vendor ditentukan sebelum LLM dipanggil, dari thread atau kode, **dan** alamat pengirim | Penawaran yang tertukar berarti memesan ke vendor yang salah dengan harga orang lain |
| S4-A5 | Penawaran dan PO adalah dua objek berbeda. PO menyimpan salinan semua isinya | Penawaran adalah perkataan vendor; PO adalah janji kita. PO harus tetap bisa dijelaskan walaupun penawaran, vendor, atau properti berubah |
| S4-A6 | PO tidak pernah diubah setelah dibuat. Salah berarti batal dan buat baru, dengan nomor baru | Vendor dan penyetuju harus melihat angka yang sama |
| S4-A7 | Nominal PO adalah jumlah akhir **termasuk pajak**, diketik atau dipastikan manusia | Tanpa ini, USD 950 belum termasuk pajak bisa lolos dari batas USD 1.000 |
| S4-A8 | Aturan dua orang ditegakkan di tiga tempat: halaman, aksi server, dan constraint database | Aturan uang tidak boleh hanya hidup di tampilan |
| S4-A9 | S1 dibaca ulang tepat sebelum PO dikirim, bukan hanya saat tombol ditekan | Jeda antara dipilih, disetujui, dan dikirim bisa berhari-hari |
| S4-A10 | Beda vendor dengan S1 dihitung saat dibaca; S4 tidak menulis ke S1 | ADR-0011, D2 |
| S4-A11 | Status domain tidak memakai tugas HITL untuk pemilihan dan persetujuan. HITL platform hanya untuk pesan yang tidak jelas dan PO yang tertahan | Memilih vendor bukan menjawab pertanyaan sistem; itu pekerjaan utama staf. Pola yang sama dengan antrean lead S3 |
| S4-A12 | Email S4 dikirim **dari** alias `+procurement` bila `from_address` diisi, dengan Reply-To dan alamat di isi email tetap ada (ADR-0018 butir 4) | S3-C12: balasan ke alamat dasar menjadi permintaan S1 dan S1 membalas pengirimnya. Untuk vendor, penawarannya hilang dari S4 |

## 8. Keputusan Terbuka

| # | Pertanyaan | Bergantung pada |
|---|---|---|
| S4-D1 | ~~Apakah email S4 dikirim dari alamat `+procurement`?~~ **Diputuskan 13 Desember 2026: ya** (S4-A12, ADR-0018 butir 4) | — |
| S4-D2 | View milik S4 untuk harga PO, dibaca S2 | PRD Q1; ADR sendiri |
| S4-D3 | Master vendor naik ke platform | Pemicu di ADR-0017 butir 2 |
| S4-D4 | Peran khusus pembelian (`purchaser`, `approver`) | Pengguna nyata |
| S4-D5 | Foto kerusakan untuk vendor | PRD Q2 |
| S4-D6 | Jam kerja dan hari libur | PRD Q4 |

## 9. Risiko

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Balasan vendor masuk S1 (terjadi pada calon penyewa di S3-C12) | Penawaran menjadi permintaan perbaikan, bisa dinilai mendesak; S1 membalas vendor; staf mengira vendor tidak menjawab | Email dikirim dari alias `+procurement` (S4-A12), sehingga tombol "Reply" menuju S4; Reply-To dan alamat di isi email tetap ada. Sisanya (vendor mengetik alamat dasar) diukur di chaos 12. Untuk klien nyata: alamat terpisah per sistem |
| Email penolakan kiriman (bounce) yang datang belakangan dibuang filter L1 (terbukti di S3-C3d, temuan 3) | Vendor dengan alamat salah terlihat seperti "belum menjawab"; PO yang terpantul terlihat "belum dijawab" | Pengingat, batas waktu, dan `s4_po_unanswered` tetap memunculkannya; halaman menampilkan alamat tujuan; diukur di chaos 13. Mengaitkan pantulan adalah pekerjaan platform sebelum pengguna nyata |
| Worker mati tepat setelah SMTP menerima PO | Vendor menerima PO yang sama dua kali | Nomor PO dan Message-ID-nya sama, dan template menyatakan satu nomor berarti satu pesanan. Batas yang sudah diketahui sejak S1 |
| Harga dibaca benar tetapi syaratnya terlewat ("belum termasuk suku cadang") | PO lebih murah dari tagihan sebenarnya | Daftar kata bersyarat; penyetuju melihat email asli; S2 tetap memeriksa invoice menurut aturannya |
| Vendor mengirim koreksi harga saat PO sedang disetujui | PO terkirim dengan harga lama | PO tidak bisa disetujui selama ada pesan vendor itu yang belum dibaca |
| Alamat email vendor di master diganti orang yang salah | PO terkirim ke penipu | Alamat hanya dari master S2 yang berubah lewat impor tercatat; alamat di isi email tidak pernah dipakai |
| Satu orang memegang dua token | Aturan dua orang hanya formalitas | Dicatat jujur di ADR-0016. Selama simulasi, kedua orang itu memang pemilik |
| Ruang lingkup membengkak | Fase 1 tidak selesai | Daftar "tidak termasuk" di PRD §5.2; pemicu ADR-0013 |
| Mengisi alamat email vendor di master S2 mengubah cara S2 mengenali vendor (alamat pengirim ikut dipakai, bukan hanya nama) | Invoice simulasi dari alamat vendor lain bisa menjadi `vendor_conflict` | Alamat vendor S4 adalah alias yang tidak dipakai simulator invoice S2; diperiksa di gelombang campuran (AC-12) |
| Perubahan platform merusak S1–S3 yang sudah lulus | Uji ulang besar | Pemindahan berkas tanpa perubahan perilaku; AC-12 |
| Generator vendor terlalu rapi | % penawaran otomatis terlihat bagus padahal tidak realistis | Email manual wajib (ADR-0009); variasi harga bersyarat, opsi ganda, PDF scan, dan salah ketik |
| Kuota Gmail dibagi empat sistem | Akun dikunci saat gelombang campuran | Batas ADR-0009 butir 4 untuk gabungan S1–S4 |

## 10. Rujukan

- Kebutuhan & ruang lingkup: `prd.md`
- Status, cek, dan persetujuan: `design.md`
- Aturan wajib: `rules.md`
- Tabel & kolom: `schema.md`
- Platform: `../../../context/architecture.md`
- Perubahan platform: `../../../docs/adr/0017-platform-sistem-keempat.md`
