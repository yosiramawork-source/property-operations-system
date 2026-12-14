# S4 — Uji ketahanan di laptop (beban + chaos)

> **Status:** berjalan, mulai 14 Desember 2026. Milestone: **belum diputuskan.** Laporan ini diisi setiap ada kemajuan dan di-commit, supaya bisa dilanjutkan sesi lain.
> **Dasar:** ADR-0009, ADR-0016 butir 5, ADR-0018, runbook `docs/runbooks/s4-procurement-operations.md` §5, rencana `docs/plans/s4-procurement-fase-1.md` Task 11.
> **Label:** semua angka berasal dari **simulasi**: vendor, harga, dan work order buatan, akun Gmail uji. Bukan pemakaian klien. Angka "penghematan" tidak boleh diklaim (ADR-0016).

## 0. Rencana harian dan kemajuan

Bagian ini dipakai selama fase berjalan, lalu diringkas saat laporan selesai.

### 0.1 Kendala yang membentuk rencana

- **Work order.** Satu work order hanya boleh punya satu RFQ yang belum dibatalkan. Saat ini hanya **3** work order S1 yang bisa dimintakan harga (`triage_ready`, bukan darurat, belum ditugaskan, belum punya RFQ). 100 balasan vendor butuh sekitar 30 RFQ lagi. Work order baru dibuat lewat simulator S1 (`npm run simulate -- send`), sama seperti penyewa sungguhan. Kira-kira 6 dari 10 email S1 menjadi work order yang bisa dimintakan harga (sisanya darurat atau masuk antrean S1). Jadi butuh sekitar 40 email S1, dan email itu sekaligus menjadi lalu lintas gelombang campuran (AC-12).
- **Kuota Gmail** (ADR-0009 butir 4) dibagi S1–S4: paling banyak sekitar 30 email per gelombang, berjarak minimal 10 detik. Satu RFQ dengan 3 vendor menghasilkan sekitar 10 email (3 undangan, 3 balasan, kadang pengingat, PO, jawaban PO, kabar penutupan). Satu email S1 menghasilkan 3 email (masuk, konfirmasi ke penyewa, notifikasi coordinator). Target: paling banyak sekitar 150 email per hari dari kedua akun.
- **Waktu sungguhan.** Pengingat dikirim `reminder_before_hours` (24 jam) sebelum batas. RFQ biasa di gelombang memakai batas **26 jam**, sehingga vendor yang menunda jawaban mendapat pengingat sekitar 2 jam setelah undangan, masih di sesi yang sama. RFQ AC-6 memakai **72 jam** sungguhan.
- **Satu run per waktu.** Poller, worker, dan server dijalankan dari folder utama (supaya `.env` dan `data/attachments` yang sama dipakai), dengan skrip dari folder worktree ini. `npm run session` tidak dipakai, karena memanggil Docker Compose dari folder worktree.

### 0.2 Rencana per hari

| Hari | Isi | Email (perkiraan) | Status |
|---|---|---|---|
| **1 — Senin 14 Des, sore/malam** | Persiapan tanpa email (angka awal, alert, log gelombang 1). Gelombang 2 = **gelombang campuran AC-12**: 3 RFQ × 3 vendor dari 3 work order tersisa, lalu bersamaan 8 email S1, 6 invoice S2, 6 email S3, dan 9 balasan vendor S4. **RFQ AC-6** (72 jam, 2 vendor, satu vendor ditahan sampai pengingat Rabu). **S4-C5**: RFQ 30 jam dikirim di akhir sesi; laptop mati semalam melewati jam pengingat. Email tulisan tangan pemilik #1 | ±80 | belum |
| **2 — Selasa 15 Des** | Pagi: periksa S4-C5 (satu pengingat, terlambat). Gelombang S1 (±15 email) untuk work order baru. Gelombang S4 3 dan 4 (±30 balasan, batas 26 jam). Chaos berupa email: C1, C8, C10, C11, C12, C13, C14, C15, C19. Tinjauan alasan antrean di balasan ke-25 dan ke-50. Email tulisan tangan #2: balasan ke **alamat dasar** (bagian manual C12). Malam: **S4-C6** (lihat 0.3) | ±150 | belum |
| **3 — Rabu 16 Des** | Pagi: periksa S4-C6, kembalikan konfigurasi. Gelombang S1 dan S4 5–6 sampai **≥ 100 balasan**. Chaos proses: C2, C3, C4 (SMTP mati; login ditolak dan penerima ditolak lewat server SMTP palsu di laptop, supaya akun Gmail tidak terkunci), C7, C9, C16 (LLM diarahkan ke port mati, gateway tidak dimatikan), C17, C18. **AC-6:** laptop mati melewati jam pengingat RFQ 72 jam, lalu menyala: satu pengingat terlambat, vendor yang ditahan membalas. Gladi VPS (stack produksi terpisah, Mailpit, backup dan uji restore termasuk `s4_*`). Tinjauan antrean ke-75 dan ke-100. Email tulisan tangan #3 | ±150 | belum |
| **4 — Kamis 17 Des** | Batas RFQ AC-6 lewat. Run kontinu sesuai keputusan pemilik (0.4). AC-13: pemilik menjelaskan 20 kasus acak dari `/ui/procurement`. Laporan selesai, keputusan milestone | sedikit | belum |

Bila satu hari terlewat, urutannya tetap; hanya tanggalnya bergeser. Jam pengingat RFQ AC-6 ditulis di §6 setelah RFQ dikirim.

### 0.3 Catatan pelaksanaan

- **S4-C6 butuh perubahan konfigurasi bertanggal** (rules §8.3; schema §15 mengizinkan batas diturunkan di fase laptop). Dengan `reminder_before_hours` 24 dan batas minimal 24 jam, jam pengingat RFQ 24 jam sudah lewat saat dikirim, jadi "laptop mati melewati pengingat dan batas" tidak bisa terjadi dalam satu malam. Usul: Selasa malam `reminder_before_hours` 4 dan `deadline_min_hours` 8, kirim satu RFQ 8 jam, laptop mati semalam, Rabu pagi periksa (tanpa pengingat, lewat batas, alert), lalu kembalikan 24 dan 24. Jam pengingat dihitung saat RFQ dikirim, jadi RFQ lain tidak terpengaruh.
- **Simulator perlu satu opsi kecil:** menahan semua undangan RFQ tertentu sampai pengingatnya tiba (untuk RFQ AC-6 dan C5). Opsi `--hold` yang ada memilih undangan secara acak tetap.
- Setiap gelombang: `npm run simulate:procurement -- report --inbox` dan kueri penjaga §3, dicatat di tabel §3.

### 0.4 Keputusan pemilik yang dibutuhkan

| # | Keputusan | Status |
|---|---|---|
| 1 | Izin mengirim email sungguhan (gelombang S1–S4 di atas, dengan batas ADR-0009) dan memproses balasan vendor dengan model sungguhan (DeepSeek lewat gateway laptop) | menunggu |
| 2 | Izin chaos yang merusak di database dev: rename view (C17), `docker restart operator-platform-db` (C18), worker dimatikan paksa (C2, C3), server SMTP palsu (C4) | menunggu |
| 3 | Izin perubahan konfigurasi bertanggal untuk S4-C6 (0.3) | menunggu |
| 4 | Run kontinu: 24 jam dengan keempat sistem menyala (laptop dicolok, sleep mati), atau dipersingkat seperti S1–S3 (keputusan tertulis, ADR-0009 riwayat) | menunggu |
| 5 | Izin gladi VPS di laptop (proyek Docker terpisah, beberapa panggilan model sungguhan dari dalam container) | menunggu |

### 0.5 Log kemajuan

| Waktu (WIB) | Kemajuan | Commit |
|---|---|---|
| 14 Des 15.40 | Rencana harian ditulis; belum ada email atau chaos di Task 11 | (commit ini) |

## 1. Lingkungan

- Laptop Windows 11, Docker Desktop (PostgreSQL 16 dev, `operator-platform-db`), Node 24. Poller, worker, dan server berjalan sebagai proses terpisah, dengan S1, S2, S3, dan S4 menyala bersama.
- Mailbox operator: akun Gmail uji yang sama dengan S1–S3. Alamat S4 adalah alamat plus `…+procurement@…`, dan email S4 dikirim **dari** alamat itu (alias "Send mail as", probe Task 10 lulus). `INBOUND_SENDER_ALLOWLIST` aktif.
- Vendor: akun Gmail uji simulator dengan empat alias `+vendora` sampai `+vendord`, diimpor sebagai 4 vendor S2. Staf: dua token (`coordinator` dan `admin`) yang keduanya dipegang pemilik (ADR-0016, konsekuensi "aturan dua orang").
- Work order: dari S1 di tenant uji `tnt_dev01`.
- LLM: gateway lokal, `DeepSeek-V4.1-Flash` (ADR-0007), prompt `quote-extract-v1`.
- Kode di awal fase: `e672214` (S4 Task 1–10 di `main`, 475/475 tes lulus).

## 2. Eval

`docs/reports/eval-s4-extract-v1.md`: 28 balasan sintetis, model sungguhan, suhu 0, dua jalan identik. **0** harga salah tercatat otomatis (syarat rilis), akurasi jenis pesan 1,0, gerbang sesuai 26/28; dua beda tetap ke antrean.

## 3. Beban

| Gelombang | Isi | Hasil |
|---|---|---|
| 1 (Task 10, 14 Des) | 3 RFQ × 2 vendor: 6 balasan, 2 jawaban PO | 6/6 sesuai harapan; 2 PO disetujui, terkirim sekali, diterima |

Total balasan vendor sejauh ini: **6** dari target 100 (ditambah 2 jawaban PO). Email tulisan tangan pemilik: 0.

**Penjaga (SQL dan kotak masuk simulator):** diisi setelah setiap gelombang.

| Pemeriksaan | Hasil terakhir |
|---|---|
| Event S4 = pesan (AC-7) | 8 = 8 (gelombang 1) |
| Pesan tertinggal di `received` tanpa run hidup atau DLQ | 0 |
| Kueri audit AC-1 | 0 baris |
| Email S4 yang sama tiba dua kali (AC-2) | 0 |
| Harga salah tercatat otomatis (AC-4) | 0 |
| Diproses ≤ 5 menit (AC-14) | 6/6 |

## 4. Katalog chaos S4

| # | Yang dirusak | Hasil |
|---|---|---|
| S4-C1 | "Approve and send" 5×; dua orang memilih vendor berbeda bersamaan | belum |
| S4-C2 | Worker mati setelah baris PO dipesan | belum |
| S4-C3 | Worker mati tepat setelah SMTP menerima PO | belum |
| S4-C4 | SMTP mati; login ditolak; penerima ditolak | belum |
| S4-C5 | Laptop mati melewati jam pengingat, hidup sebelum batas | belum |
| S4-C6 | Laptop mati melewati pengingat dan batas | belum |
| S4-C7 | Batas diperpanjang dua kali | belum |
| S4-C8 | Koreksi harga saat PO menunggu persetujuan | belum |
| S4-C9 | Work order berubah di S1 antara persetujuan dan kirim | belum |
| S4-C10 | PO dibatalkan, lalu PO baru ke vendor yang sama | belum |
| S4-C11 | Vendor B memakai kode atau thread milik A | belum |
| S4-C12 | Balasan tanpa Reply-To; balasan ke alamat dasar | belum |
| S4-C13 | Alamat pribadi vendor, auto-reply, pantulan tertunda | belum |
| S4-C14 | PDF scan, terkunci, 25 halaman, dua PDF, Word, email kosong | belum |
| S4-C15 | Dua harga, bersyarat, per jam, prompt injection | belum |
| S4-C16 | Gateway LLM mati | belum |
| S4-C17 | View S1 atau S2 dihapus | belum |
| S4-C18 | PostgreSQL di-restart di tengah gelombang | belum |
| S4-C19 | Satu email ke alamat S2 dan S4 sekaligus | belum |

## 5. Gelombang campuran (AC-12)

Belum dijalankan.

## 6. Waktu tunggu sungguhan (AC-6)

Belum dijalankan. RFQ 72 jam, jam pengingat, dan jam laptop dimatikan dicatat di sini.

## 7. Run kontinu

Menunggu keputusan pemilik (0.4 no. 4).

## 8. Tinjauan alasan antrean (rules §8.5)

Setiap 25 balasan: sebaran `review_reasons` pesan S4 dan apakah generator atau aturannya yang salah.

| Setelah balasan ke- | Sebaran | Catatan |
|---|---|---|

## 9. Temuan dan perbaikan

| # | Temuan | Ditemukan oleh | Tindakan |
|---|---|---|---|
| 1 | **Keenam undangan RFQ masuk folder Spam** akun simulator. Email probe dan email PO (di thread yang sudah dibalas vendor) masuk kotak masuk | Gelombang 1 | Simulator membaca Spam dan mencatat foldernya. Risiko untuk klien nyata: perlu alamat dan domain pengirim sendiri, dan pemantauan Spam (§10) |
| 2 | Satu undangan gagal terkirim sementara, berhasil di percobaan kedua tanpa email ganda | Gelombang 1 | Sesuai desain (`RETRY_SCHEDULED` → `COMPLETED`) |
| 3 | Simulator tidak mengisi vendor di S1, jadi `s4_assignment_mismatch` diharapkan menyala 4 jam setelah PO diterima | Gelombang 1 | Bukan kesalahan; dipakai sebagai kejadian nyata AC-10 |

## 10. Yang belum terbukti di laptop

Diisi di akhir fase. Sudah diketahui:

- **Vendor sungguhan.** Generator dan golden dataset ditulis pembuat yang sama.
- **Filter Spam vendor sungguhan** (§9 no. 1).

## 11. Gladi VPS dan kriteria penerimaan

Gladi VPS: belum.

| AC | Status | Bukti sejauh ini |
|---|---|---|
| AC-1 | Sebagian | Tes (`orders.test.ts`); kueri audit 0 baris di gelombang 1. Belum: S4-C1 |
| AC-2 | Sebagian | Tes; gelombang 1 tanpa email ganda. Belum: S4-C2, S4-C3, hitungan kotak masuk seluruh fase |
| AC-3 | Sebagian | Tes matriks peran × nilai. Belum: PO di atas USD 1.000,00 dengan dua orang di mailbox sungguhan; baca balik PO yang tiba |
| AC-4 | Sebagian | Eval 0 salah; gelombang 1: 0. Belum: seluruh fase, S4-C15 |
| AC-5 | Sebagian | Tes. Belum: S4-C11, S4-C13 |
| AC-6 | Sebagian | Tes jam palsu. Belum: S4-C5, C6, C7, RFQ 72 jam sungguhan |
| AC-7 | Sebagian | 8 = 8 di gelombang 1. Belum: seluruh fase, S4-C14 |
| AC-8 | Sebagian | Tes. Belum: semua email keluar diperiksa di kotak masuk simulator |
| AC-9 | Sebagian | Tes. Belum: S4-C9 |
| AC-10 | Sebagian | Tes jam palsu. Belum: satu kejadian nyata |
| AC-11 | Terpenuhi (tes) | Tes isolasi semua tabel `s4_*` dan tiga view, 475/475 |
| AC-12 | Sebagian | 475/475 tes S1–S4; eval S2 offline. Belum: gelombang campuran empat sistem |
| AC-13 | Belum | Jejak lengkap dan pemilik menjelaskan 20 kasus acak |
| AC-14 | Sebagian | 6/6 di gelombang 1. Belum: seluruh fase |

## 12. Milestone

Belum diputuskan.
