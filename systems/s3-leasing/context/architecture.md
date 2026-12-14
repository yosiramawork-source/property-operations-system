# Arsitektur Sistem S3 — Leasing Lead Intake & Response

> **Status:** Disetujui (11 Desember 2026). Dibangun 12 Desember 2026 (rencana Task 0–10, `docs/plans/s3-leasing-fase-1.md`); fase laptop (Task 11) lulus dengan syarat, disetujui pemilik 14 Desember 2026 (`docs/reports/s3-laptop-resilience.md`).
> **Tanggal:** 11 Desember 2026
> **Context induk:** `context/architecture.md` (lapisan, stack, komponen bersama)

---

## 1. Posisi Sistem Ini

S3 adalah pemakai ketiga platform. Ia pemakai kedua email keluar (setelah S1) dan pembaca kedua data S1 (setelah S2).

```
S3 (lead calon penyewa)  ──baca saja, lewat view──►  S1 (master properti)
   └── memakai → Platform (ingress email, tenancy, orkestrasi, state, HITL, email keluar*, observability)
          └── berjalan di → Infrastruktur (Node.js, PostgreSQL, gateway LLM, SMTP Gmail)

* email keluar bertemplate naik dari S1 ke platform (ADR-0014)
```

S3 tidak membaca dan tidak menulis data S2.

## 2. Komponen S3

| Komponen | Tanggung jawab | Lapisan platform |
|---|---|---|
| **Inquiry Intake** | Menerima email dari router email platform, membuat satu event dan satu inquiry per email (`external_id` berakhiran `#leasing`), mencatat lampiran tanpa menyimpannya | L1 |
| **Inquiry Extractor** | Mengubah email menjadi objek tervalidasi Zod lewat router LLM; membuang nilai yang tidak tertulis di email | L3 |
| **Kind Guard** | Memutuskan apakah email ini pertanyaan sewa: jenis dan keyakinan dari model, ditambah kata kunci kerusakan dari konfigurasi | L3 (deterministik) |
| **Listing Matcher** | Memindai teks email untuk kode iklan, atau nama/alias properti ditambah unit, terhadap unit kosong tenant | L3 (deterministik) |
| **Reply Target Resolver** | Menentukan ke alamat mana balasan boleh dikirim: pengirim asli, atau Reply-To portal terdaftar | L3 (deterministik) |
| **Lead Resolver** | Menentukan lead tujuan: thread balasan, lalu alamat email yang sama, lalu lead baru; mencatat petunjuk "mungkin orang yang sama" | L3 (deterministik) |
| **Inquiry Gate** | Menggabungkan hasil cek: proses lead, kirim arahan lalu antrean, atau antrean saja, beserta alasannya | L2/L3 |
| **Redirect Sender** | Mengirim template arahan untuk laporan kerusakan yang salah alamat | L4 (email keluar platform) |
| **Lead Recorder** | Membuat lead atau menggabungkan inquiry ke lead, dengan penjaga unik di database | L4 (lokal) |
| **Acknowledger** | Memilih template balasan dan mengirimnya sekali saja, dengan Reply-To ke alamat S3 | L4 (email keluar platform) |
| **Review Queue** | Menyajikan tugas HITL S3 di `/ui` untuk email yang bukan atau belum pasti lead | L4 |
| **Lead Board** | Antrean lead di `/ui`: detail, status manual, catatan | L4 |
| **Listing Importer** | `npm run listings`: memvalidasi CSV terhadap view properti S1 lalu memuatnya | Operasional |
| **Reporter** | Metrik S3, bagian S3 di laporan mingguan, alert S3 | L4 |

## 3. Alur Data

```
Email ke <mailbox>+leasing@…  (langsung, atau notifikasi portal)
      │  (poller platform, satu koneksi IMAP bersama S1 dan S2)
      ▼
Router email platform ──► alamat tujuan milik s3-leasing?
      │
      ▼
Inquiry Intake ──► events (external_id = <Message-ID>#leasing) + s3_inquiries (received)
      │
      ▼
workflow_run (RECEIVED → VALIDATING)
      │
      ├─► Inquiry Extractor ──► jenis, petunjuk unit, kontak (hanya yang tertulis)
      ├─► Kind Guard ──► pertanyaan sewa? kata kunci kerusakan?
      ├─► Listing Matcher ──► s3_listings + view s1_property_lookup_v1
      ├─► Reply Target Resolver ──► alamat balasan atau tidak ada
      └─► Lead Resolver ──► lead terbuka / lead baru + petunjuk
      │
      ▼
Inquiry Gate ─┬─ laporan kerusakan ──► Redirect Sender ──► NEEDS_HUMAN ──► Review Queue
              ├─ bukan / belum pasti lead ─────────────────► NEEDS_HUMAN ──► Review Queue
              │                                                     │ keputusan manusia
              ▼                                                     ▼
         READY → EXECUTING ──► Lead Recorder ──► Acknowledger ──► baca balik ──► COMPLETED
                                     │
                                     ▼
                              Lead Board (/ui): staf mengubah status
                              new → contacted → viewing_scheduled → applied → won | lost
```

## 4. Batas Sistem

**Milik S3:** skema ekstraksi inquiry, aturan cek dan gerbang, daftar unit kosong (`s3_listings`), lead dan status domainnya, template balasan dan arahan, tabel `s3_*`, metrik S3.

**Milik platform:** router email dan poller, filter L1 (auto-reply, bounce, allowlist), isolasi tenant, status run, idempotency, HITL, pengiriman email bertemplate sekali saja (ADR-0014), logging dan alert, cost ledger, halaman login `/ui`.

**Milik S1, dibaca S3 lewat kontrak:** master properti (label, alias, unit, alamat). S3 **tidak pernah** menulis ke tabel `s1_*`, tidak mengimpor kode `src/systems/s1-maintenance/`, dan tidak menyerahkan email ke S1 (ADR-0011, ADR-0012 D5).

**Di luar sistem:** jadwal kunjungan, formulir pendaftaran, cek latar belakang atau kredit, kontrak sewa, deposit dan pembayaran, CRM dan PMS klien, API portal iklan.

## 5. Perubahan Platform dan S1 yang Dibutuhkan

Rinciannya di ADR-0014. Ringkasnya:

| Perubahan | Kenapa | Dampak ke S1/S2 |
|---|---|---|
| Inti "kirim email bertemplate sekali saja" naik ke platform; setiap sistem tetap punya tabel notifikasinya sendiri | S3 pemakai kedua; menyalin dilarang (`context/rules.md` §9.6) | S1 memanggil fungsi platform; data dan perilaku S1 tidak berubah |
| `OutboundMail.replyTo` | Balasan calon penyewa harus kembali ke alamat S3, bukan ke alamat dasar milik S1 | Tidak ada; S1 tidak mengisinya |
| `InboundEmail.replyTo` | Email portal menaruh alamat calon penyewa di Reply-To | Tidak ada; S1 dan S2 mengabaikannya |
| View kontrak `s1_property_lookup_v1` | S3 butuh master properti tanpa bergantung pada bentuk tabel S1 | View baru milik S1; tabel S1 tidak berubah |
| ~~Allowlist menerima `nama+tag@` bila `nama@` diizinkan~~ (bersyarat, ADR-0014 butir 5). **Tidak dikerjakan:** Task 0 hasil B | Gmail tidak mempertahankan alamat plus sebagai pengirim | Tidak ada |
| Registry sistem, navigasi `/ui`, alert, laporan mingguan, retensi | Mekanisme ADR-0011 yang sudah ada | Satu baris baru di `src/systems/registry.ts` |

## 6. Dependensi

| Dependensi | Wajib untuk fase 1? | Bila tidak tersedia |
|---|---|---|
| Mailbox Gmail uji yang sama dengan S1 dan S2 | Ya | Tidak ada intake |
| SMTP Gmail (akun yang sama dengan S1) | Ya | Balasan `RETRY_SCHEDULED`, lalu DLQ; inquiry dan lead tetap tercatat |
| Gateway LLM laptop, DeepSeek-V4.1-Flash (ADR-0007) | Ya | Run tertunda (`RETRY_SCHEDULED`), lalu DLQ; email tidak hilang. Tidak ada balasan sebelum ekstraksi berhasil |
| S1 aktif untuk tenant yang sama, dengan master properti terisi | Ya | Impor unit kosong menolak semua baris. Tanpa unit kosong, semua balasan tanpa fakta dan alert `s3_listings_stale` menyala |
| View `s1_property_lookup_v1` | Ya | Error `permanent`: DLQ dan alert `s3_contract_broken`. Tidak pernah dianggap "unit tidak ditemukan" |
| CSV unit kosong dari pemilik (simulasi) | Ya | Seperti baris di atas |
| Alamat pengirim berbeda untuk setiap calon penyewa simulasi | Ya, untuk fase laptop | Task 0 (12 Desember 2026, hasil B): Gmail mengganti `From` alamat plus akun uji menjadi akun biasa, tetapi Reply-To dibiarkan utuh. Karena itu calon penyewa portal dibedakan lewat Reply-To (`<akun>+pNNN@…`) dari akun uji kedua sebagai pengirim portal, sedangkan email langsung hanya punya satu identitas (`SIM_TENANT_EMAIL`) |
| Dependensi npm baru | Tidak | Tidak ada yang direncanakan; pengurai CSV, pencocokan teks, dan template ditulis tanpa pustaka baru |
| CRM, PMS, API portal | Tidak | Di luar ruang lingkup |

## 7. Keputusan Arsitektur yang Sudah Diambil

| # | Keputusan | Alasan |
|---|---|---|
| S3-A1 | Fakta di balasan (harga, tanggal, unit) diambil kode dari `s3_listings` dan view properti; unit dipilih dengan memindai teks, bukan dari pilihan model | Unit yang salah berarti fakta salah terkirim ke orang luar; model bisa salah membaca atau mengarang |
| S3-A2 | Satu email = satu inquiry = satu run; satu lead = satu orang, dan bisa memuat banyak inquiry | Run, retry, dan keputusan manusia tetap per email, seperti S1 dan S2. Staf bekerja per orang |
| S3-A3 | Identitas orang = alamat email persis (huruf kecil); penjaganya indeks unik parsial "satu lead terbuka per alamat" | Dua worker bersamaan tidak bisa sama-sama membuat lead baru; kemiripan nama tidak cukup untuk menggabungkan |
| S3-A4 | Tidak ada skor, peringkat, atau field karakteristik pribadi; model tidak menulis ringkasan | Perlakuan setara (`rules.md` §2); keputusan sistem tidak boleh bisa dipengaruhi hal yang dilarang hukum |
| S3-A5 | Balasan hanya ke pengirim asli atau Reply-To portal terdaftar; header Reply-To balasan menunjuk alamat S3 | Mencegah sistem dipakai untuk mengirim email ke orang lain; balasan calon penyewa tidak nyasar ke S1 |
| S3-A6 | S3 membaca master properti S1 hanya lewat view berversi; unit kosong disimpan di tabel S3 sendiri, tanpa foreign key ke S1 | Pola ADR-0011; data khas leasing (harga, tanggal tersedia) bukan milik S1 |
| S3-A7 | Email salah alamat dibalas dengan template arahan dan masuk antrean; tidak diteruskan ke S1 | Sistem tidak menulis ke sistem lain (ADR-0011); penyewa tetap tahu ke mana harus menulis |
| S3-A8 | Lampiran calon penyewa tidak disimpan; hanya jumlah, nama berkas, dan ukurannya yang dicatat | Calon penyewa sering melampirkan slip gaji atau KTP/paspor; S3 tidak membutuhkannya |
| S3-A9 | Sistem tidak pernah memindahkan lead melewati `new` | Status sesudahnya menggambarkan tindakan staf di luar sistem |

## 8. Keputusan Terbuka

| # | Pertanyaan | Bergantung pada |
|---|---|---|
| S3-D1 | Peran `leasing_agent` dan pemisahan dari `coordinator` | Pengguna nyata; PRD Q1 |
| S3-D2 | Menaikkan normalisasi alamat S1 ke platform untuk pencocokan alamat lengkap | Rasio `none` di uji ketahanan; PRD Q5 |
| S3-D3 | Jam kerja dan hari libur untuk alert | Fase VPS; PRD Q4 |
| S3-D4 | Mailbox terpisah untuk klien nyata | Kebiasaan klien; router alamat sudah mendukungnya tanpa mengubah S3 |
| S3-D5 | Menaikkan master properti ke platform | S4 atau klien tanpa S1 membutuhkannya (ADR-0014) |

## 9. Risiko

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Perubahan email keluar merusak S1 yang sudah lulus fase laptop | Notifikasi S1 ganda atau threading S1 putus | Semua tes S1; gelombang S1 pendek di mailbox sungguhan; S1 AC-7 diulang (AC-11) |
| Data unit basi | Calon penyewa menerima harga atau tanggal lama | Batas 7 hari, tulisan "per tanggal X", alert `s3_listings_stale` |
| Generator calon penyewa terlalu rapi | Rasio balasan berfakta terlihat bagus padahal tidak realistis | Email manual wajib (ADR-0009); variasi alamat saja, salah ketik, kode iklan hilang |
| Satu akun Gmail uji untuk semua calon penyewa | Semua lead simulasi tergabung menjadi satu | Task 0 (hasil B): calon penyewa portal dibedakan lewat Reply-To; email langsung tetap satu identitas, dicatat sebagai batas di laporan fase laptop |
| Program email mengabaikan Reply-To | Balasan calon penyewa masuk S1 sebagai permintaan perbaikan | Katalog chaos S3; diukur, diputuskan bila sering |
| Prompt injection di isi email | Model mengisi field dengan teks perintah | Field berbentuk sempit dan harus tertulis di email; balasan hanya template; model tidak menulis apa pun yang dikirim |
| Hukum anti-diskriminasi berbeda per negara | Aturan fase 1 tidak cukup untuk klien tertentu | PRD Q7: ditinjau sebelum data nyata |
| Kuota Gmail dibagi tiga sistem | Akun dikunci sementara saat gelombang campuran | Batas ADR-0009 butir 4 untuk gabungan S1+S2+S3 |

## 10. Rujukan

- Kebutuhan & ruang lingkup: `prd.md`
- Status, cek, dan gerbang: `design.md`
- Aturan wajib: `rules.md`
- Tabel & kolom: `schema.md`
- Platform: `../../context/architecture.md`
- Perubahan platform: `../../docs/adr/0014-platform-sistem-ketiga.md`
