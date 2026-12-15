# Rencana: menutup celah platform sebelum fase VPS

> **Status:** disetujui lewat pendelegasian, 15 Desember 2026. Hasil per butir ada di §6.
> **Dasar:** laporan laptop S1 (§5, §7), S2 (§10), S3 (§7, §10), S4 (§9, §12); ADR-0019.
> **Persetujuan pemilik (chat, 15 Desember 2026, sekitar 11.15 WIB):** "tidak usah minta persetujuan, pilih sesuai rekomendasimu dan berikan laporan setelah selesai biar aku baca". Jadi ruang lingkup, kriteria, dan empat keputusan di §3 dipilih agen atas pendelegasian itu. Pemilik belum membaca isinya satu per satu dan boleh membatalkan yang mana pun.

## 1. Ruang lingkup

| # | Celah | Sumber |
|---|---|---|
| 1 | Jadwal coba-ulang hanya ±3,5 menit | S1 §5, percobaan C5 |
| 2 | Email pantulan tidak dikaitkan dengan kiriman | S3 §7 no. 3 dan §10 syarat 2; S4-C13 |
| 3 | Message-ID email alert memuat alamat penerima | S3 §7 no. 7 dan §10 syarat 3 |
| 4 | `nodemailer` 7 punya temuan `npm audit` tingkat tinggi | S2 §10 |
| 5 | Linimasa S3 menulis kategori platform, bukan alasan S3 | S3 §7 no. 9 dan §10 syarat 5 |
| 6 | Temuan kecil S4 no. 9, 10, 11; keputusan no. 6 | S4 §9 dan §12 |
| 7 | Dua kebijakan S1: kata kunci "bocor"/"asap", kategori kunci dan pintu | S1 §5 dan §7 |
| 8 | Checklist go-live S2, S3, S4 | baru S1 yang punya |

**Di luar ruang lingkup:** push, migrasi di database dev, uji dengan email sungguhan, run 24 jam, dan semua pekerjaan RFQ 72 jam milik sesi S4.

## 2. Kriteria penerimaan

| # | Kriteria |
|---|---|
| K1 | Kegagalan jaringan dicoba ulang setelah 30 detik, 1, 2, 5, dan 10 menit (±20%), lalu DLQ. Jadwal hanya ditulis di satu tempat. Login yang ditolak tetap hanya dicoba ulang sekali |
| K2 | Pantulan **gagal permanen** menandai kiriman yang tepat sebagai `undeliverable`, tampil di linimasa S1, S3, dan S4, dan memunculkan alert. Pantulan "tertunda" tidak mengubah apa pun. Pantulan palsu atau tidak dikenal tidak mengubah apa pun. Berlaku juga saat `INBOUND_SENDER_ALLOWLIST` aktif. Pantulan yang sama dua kali hanya dicatat sekali |
| K3 | Message-ID email alert tidak memuat alamat penerima, dan tetap berbeda untuk setiap penerima |
| K4 | `npm audit` 0 temuan tinggi. Email yang dikirim lewat SMTP sungguhan (server tiruan di laptop) membawa From, Reply-To, Message-ID, In-Reply-To, References, dan `Auto-Submitted` yang sama seperti sebelumnya; 535, 550, dan koneksi putus tetap diklasifikasikan sama |
| K5 | Linimasa S3 memuat alasan S3; baris lama juga terbaca benar |
| K6 | Jawaban PO tanpa harga tidak lagi membawa `missing_total` dan `revised_quote`; kontrak rusak menjawab 503 `contract_broken`; `s4_vendor_unreachable` juga menyebut PO yang ditolak atau terpantul |
| K7 | "please fix ASAP" dan "AC bocor" tidak lagi otomatis darurat; semua kalimat asap, kebakaran, dan bocor lain **tetap** darurat. Prompt kategori hanya aktif setelah eval lulus dua kali (ADR-0007) |
| K8 | Tiga checklist dengan kolom bukti, tanpa mengulang butir server yang sudah ada di checklist S1 |
| Semua | Tes regresi per perbaikan, `npm run verify` lulus, laporan dan runbook terkait diperbarui, commit di branch, **tanpa migrasi baru** |

## 3. Keputusan yang dipilih agen

| # | Pertanyaan | Pilihan | Alasan | Cara membatalkan |
|---|---|---|---|---|
| A | S4 temuan no. 6: satu pesan vendor yang belum diputuskan menahan semua PO ke vendor itu | **Diterima untuk fase 1**, ditinjau dengan data pilot | Gagal ke arah aman: pesan itu bisa berisi koreksi harga. Di simulasi terasa berat karena hanya 4 vendor untuk semua RFQ. Melonggarkan penjaga uang tanpa data nyata terlalu dini | Minta versi "jawaban PO yang jelas tidak menahan PO lain" |
| B | Kata kunci "asap" | Tetap darurat, **kecuali** kalimatnya jelas bahasa Inggris dan tidak memuat satu pun kata Indonesia penanda ("please fix it ASAP") | Pengecualian sempit lebih aman daripada daftar frasa: kalimat asap yang tidak terduga tetap darurat | Hapus pengecualian di `urgency.ts` |
| C | Kata kunci "bocor" | Tetap darurat, **kecuali** yang bocor hanya AC ("AC bocor"), yang menjadi minimal `urgent` | AC menetes bukan banjir. Pipa, atap, gas, dan kamar mandi tetap darurat. Model tetap boleh menaikkan ke darurat | Sama seperti B |
| D | Kategori kunci dan pintu | Memakai kategori **`other`** lewat satu kalimat di prompt `extract-v4`; tanpa kategori baru | Golden dataset sudah memberi label `other`. Kategori baru butuh migrasi dan mengubah view kontrak S4. Sampai eval lulus, kasus ini tetap ke antrean manusia | Minta kategori `access` sebagai pekerjaan sendiri |

Aturan `rules.md` S1 §1.2 meminta persetujuan tertulis untuk mengurangi kata kunci. Pendelegasian di atas dipakai sebagai persetujuan itu, dan dicatat di ADR-0019 supaya mudah ditinjau.

## 4. Urutan

1. Jadwal coba-ulang, Message-ID alert, linimasa S3 (kecil, terpisah).
2. Pantulan: pembacaan laporan pengiriman di `normalize.ts`, filter, pencocokan di `platform/notifications`, pencatatan per sistem, alert.
3. Temuan S4 no. 9–11, lalu aturan urgensi S1.
4. `nodemailer` dan `mailparser`, dengan tes SMTP sebelum dan sesudah.
5. Checklist, laporan, runbook, ADR. `npm run verify` penuh.

## 5. Risiko

| Risiko | Pengaman |
|---|---|
| Pantulan palsu menandai kiriman sebagai gagal | Hanya Message-ID milik kita (acak) **dan** alamat penerima yang sama yang dihitung; akibatnya hanya status dan alert, tidak ada email keluar |
| LLM mati: DLQ dan alert-nya datang ±15 menit lebih lambat | `emergency_unanswered` tetap 5 menit |
| Pengecualian kata kunci melewatkan darurat | Pengecualian sempit, tes kalimat berbahaya, dan model tetap bisa menaikkan |
| `nodemailer` baru mengubah perilaku di folder utama sebelum RFQ 72 jam selesai | Dipasang hanya di folder kerja sesi ini; folder utama tidak disentuh |

## 6. Hasil

Selesai 15 Desember 2026. `npm run verify`: typecheck bersih, **506 dari 506 tes lulus** di database uji (sebelumnya 475). `npm audit`: 0 temuan. Tidak ada migrasi baru, tidak ada push, dan database dev tidak disentuh.

| # | Hasil | Bukti |
|---|---|---|
| 1 | **Selesai.** 30 detik, 1, 2, 5, 10 menit, ditulis di satu tempat | `src/platform/orchestration/__tests__/retry-schedule.test.ts` |
| 2 | **Selesai, dengan satu sisa.** Pantulan menandai kiriman yang tepat di S1, S3, dan S4 | `delivery-report.test.ts`, `src/systems/__tests__/bounces.test.ts`. **Sisa:** belum diuji dengan pantulan sungguhan dari Gmail (checklist S1 B6, S3 A4, S4 B5) |
| 3 | **Selesai** | `alert-notify.test.ts` |
| 4 | **Selesai.** `nodemailer` 10, `mailparser` 3.15 | `smtp-sender.test.ts` mengirim ke server SMTP tiruan; belum ada email sungguhan lewat Gmail dengan versi ini |
| 5 | **Selesai**, baris lama ikut terbaca benar | `src/systems/s3-leasing/__tests__/ui.test.ts` |
| 6 | No. 9, 10, 11 **selesai**; no. 6 **diterima untuk fase 1** | `checks.test.ts`, `ui.test.ts`, `alerts.test.ts` di S4; ADR-0019 butir 7 |
| 7 | Kata kunci **selesai**. Kategori kunci **ditunda**: prompt `extract-v4`, tiga kasus golden baru, dan pilihan `--prompt` di alat eval sudah siap, tetapi gateway LLM mati saat pengerjaan, jadi eval belum dijalankan | `urgency.test.ts`, `extract-prompt.test.ts`; ADR-0019 butir 5 dan 6 |
| 8 | **Selesai** ditulis; pengisiannya di server | `docs/runbooks/s2-`, `s3-`, `s4-go-live-checklist.md` |

**Selesai 15 Desember 2026 malam** (persetujuan pemilik di chat: "Ya, kerjakan"): prompt `extract-v4` lulus eval dua kali dan dipakai ([`../reports/eval-extract-v4.md`](../reports/eval-extract-v4.md)), dan tindak lanjut di akhir bagian ini dikerjakan. `npm run verify`: **515 dari 515 tes lulus**. Petunjuk berikut disimpan sebagai riwayat.

**Mengaktifkan `extract-v4`** (setelah gateway menyala), dari folder utama proyek:

```bash
node --env-file=.env scripts/eval.ts --prompt extract-v4
```

Jalankan dua kali. Bila keduanya exit 0: ganti `extract-v3.ts` menjadi `extract-v4.ts` di `src/systems/s1-maintenance/steps/extract.ts`, sesuaikan `extract-prompt.test.ts`, dan tulis `docs/reports/eval-extract-v4.md`. Golden dataset sekarang versi 3 (23 kasus), jadi angka `extract-v3` perlu diukur ulang di dataset yang sama untuk pembanding.

**Setelah branch ini digabung:** folder utama butuh `npm install` sekali, karena versi `nodemailer` berubah. Sebaiknya sesudah pemeriksaan RFQ 72 jam pada Kamis 17 Desember.

**Tindak lanjut di luar ruang lingkup rencana ini:**

| Hal | Status |
|---|---|
| S4 (`steps/decide.ts`) dan S2 (`steps/resolve-decision.ts`) menulis kategori platform ke linimasa | **Selesai 15 Des malam.** Linimasa memuat alasan sistemnya sendiri; baris lama di halaman S2 ikut terbaca benar |
| Pembacaan view S1 oleh S2 belum memakai `ContractBrokenError` | **Selesai 15 Des malam.** 503 `contract_broken`; worker tetap memasukkannya ke DLQ |
| Retensi S2 bisa menghapus PDF yang masih dirujuk S4 | **Terbukti benar dan diperbaiki 15 Des malam, juga untuk S1.** Satu fungsi untuk semua sistem, `src/platform/storage/remove.ts`: berkas dihapus hanya bila tidak ada baris lain yang menunjuknya |
| Run yang pernah menunggu manusia punya percobaan ulang lebih sedikit | **Selesai 15 Des malam.** Keputusan manusia dan replay DLQ mengembalikan jatah percobaan penuh |
| **Baru ditemukan 15 Des malam:** tugas S2 kedaluwarsa setelah 24 jam, bukan 7 hari (`review_expiry_hours`). Setelan itu dibaca dan diuji, tetapi tidak pernah sampai ke tugasnya. 51 tugas uji S2 hangus karena ini, dan alert `s2_review_backlog` (48 jam) tidak pernah bisa menyala | **Selesai.** Pipeline tiap sistem menyatakan masa tunggunya sendiri (`reviewExpiryHours`), juga untuk tugas yang dibuka worker setelah galat |
| "AC leak" (bahasa Inggris) tetap darurat; hanya "bocor" yang diputuskan | Tidak diubah: kebijakan, arahnya aman |
