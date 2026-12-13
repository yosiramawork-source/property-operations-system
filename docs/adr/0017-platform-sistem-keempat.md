# ADR-0017 — Platform untuk sistem keempat: tabel notifikasi tetap terpisah, kontrak master vendor, dan pembaca dokumen bersama

- **Status:** Diterima (13 Desember 2026), bersama ruang lingkup S4. Turunan teknis dari keputusan D2, D4, D9, D10, dan D11 di ADR-0016. Belum diimplementasi; dikerjakan sebagai Task 1 rencana S4 (ADR-0018). Diperluas oleh ADR-0018 butir 4 (`OutboundMail.from`).
- **Tanggal:** 13 Desember 2026
- **Mengubah (saat diimplementasi, pada pekerjaan yang sama):** `context/architecture.md` §5 (komponen bersama: pembaca dokumen), `context/design.md` §2 (struktur folder) dan §7 (cakupan alert notifikasi), `context/schema.md` §3.4 (sumber event `schedule`), `systems/s1-maintenance/context/schema.md` (view baru), `systems/s2-invoices/context/{architecture,schema}.md` (letak pembaca PDF, view baru)
- **Memperluas:** ADR-0011 dan ADR-0014. Menjawab dua pemicu peninjauan di ADR-0014 (tabel notifikasi bersama, master properti)

## Konteks

ADR-0014 menyebut S4 sebagai saat untuk menimbang ulang dua hal: satu tabel bersama untuk email keluar, dan menaikkan master properti ke platform. Pemeriksaan kode pada 13 Desember 2026 menemukan beberapa hal lain yang disentuh S4:

| Tempat | Keadaan sekarang |
|---|---|
| `src/platform/notifications/send-once.ts` | Kode kirim sekali saja sudah dipakai bersama. Setiap sistem mendeklarasikan tabelnya sendiri |
| `src/platform/observability/metrics.ts`, alert `notification_failure_rate` | Hanya membaca `s1_notifications`. Kegagalan kirim S3 tidak terhitung di alert ini |
| `s2_vendors`, `s2_vendor_emails` | Master vendor hanya bisa dibaca sebagai tabel S2. ADR-0011 butir 5 melarang sistem lain membacanya langsung |
| `src/systems/s2-invoices/documents/pdf-text.ts`, `domain/money.ts`, `domain/dates.ts`, sebagian `domain/normalize.ts` | Pembaca PDF, pengurai uang dan tanggal, normalisasi nama vendor, cek hitungan, dan cek "benar-benar tertulis" ada di kode S2. S4 membutuhkan semuanya |
| Pencarian "email ini membalas kiriman kita yang mana" lewat `provider_message_id` | Ditulis terpisah di S1 (`domain/thread.ts`) dan S3 (`state/`). S4 akan menjadi yang ketiga |
| `isOwnAddress` di `src/systems/s3-leasing/domain/reply-target.ts` | Cek "apakah ini alamat kita sendiri, termasuk varian plus-nya" ada di kode S3. S4 membutuhkannya sebelum mengirim ke alamat dari master vendor |
| `s1_work_order_lookup_v1` | Tidak punya kategori, urgensi, atau deskripsi masalah. S4 butuh ketiganya untuk menolak pekerjaan darurat dan menyiapkan rincian kerja |
| `claimRun` (`src/platform/orchestration/run-state.ts`) | Sudah melewati run yang `resume_at`-nya belum tiba. Belum ada sistem yang memakainya |
| `checkAlerts`, alert `worker_stale` | Menghitung semua run `RECEIVED` berumur lebih dari 2 menit sebagai "menunggu", termasuk yang memang sengaja tidur |

`context/rules.md` §9.6 melarang menyalin kode satu sistem ke sistem lain, dan §9.5 melarang abstraksi bersama sebelum ada dua pemakai.

## Keputusan

1. **Tabel notifikasi tetap terpisah per sistem.** S4 punya `s4_notifications` dan mendeklarasikannya lewat modulnya, seperti S1 dan S3.
   - Yang bernilai dibagi adalah kodenya, dan itu sudah dibagi. Yang terpisah hanya barisnya, dan setiap baris memang menunjuk objek sistem yang berbeda.
   - **Celah yang diperbaiki:** alert `notification_failure_rate` menghitung dari semua tabel yang dideklarasikan sistem terdaftar (`SystemModule.notificationTables`), bukan hanya `s1_notifications`. Ambangnya tetap (minimal 10 percobaan dan lebih dari 5% gagal dalam 1 jam), dihitung per sistem, dan detail alert menyebut sistemnya.
   - Pemicu menyatukan tabel: dibutuhkan satu laporan atau satu batas kirim lintas sistem yang tidak bisa dijawab dengan membaca beberapa tabel, atau ada sistem kelima yang mengirim email.
2. **Kontrak baca ketiga: view `s2_vendor_lookup_v1`**, milik S2, dibuat oleh migrasi S2, dibaca S4. Polanya sama dengan ADR-0011 butir 5. Kolomnya tercatat di `systems/s4-procurement/context/schema.md` §14.
   - Pemicu menaikkan master vendor ke platform: S1 perlu memilih vendor dari daftar saat menugaskan (S2 PRD Q4), atau klien ingin S4 tanpa S2.
3. **Kontrak work order versi 2: view `s1_work_order_lookup_v2`**, milik S1. Isinya semua kolom `v1`, ditambah `issue_category`, `urgency`, dan `description_normalized`. `v1` tidak berubah dan tetap dipakai S2.
4. **Master properti tetap milik S1.** S4 selalu dimulai dari work order S1, jadi S1 pasti aktif, dan view `s1_property_lookup_v1` sudah memuat alamat yang dibutuhkan. Pemicunya tidak berubah: klien memakai S3 atau S4 tanpa S1.
5. **Pembaca dokumen dan pengurai nilai naik dari S2.**
   - Pembaca teks PDF menjadi `src/platform/documents/pdf-text.ts`.
   - Pengurai uang, pengurai tanggal, `normalizeVendorName`, `containsWritten`, dan aturan hitungan subtotal–pajak–total–baris menjadi fungsi murni di `src/shared/`.
   - Yang khas invoice (normalisasi nomor invoice, aturan duplikat, pencocokan work order) tetap di kode S2.
   - Ini pemindahan berkas. Perilaku S2 tidak berubah, dan tes S2 yang ada tidak diubah selain jalur impornya.
   - **Pengecualian yang disengaja:** untuk nominal, S4 memakai fungsi baru yang hanya menerima angka utuh. `containsWritten` mencari potongan teks, sehingga `50.00` dianggap tertulis di "Total: 450.00" (dicoba 13 Desember 2026). Memindahkan S2 ke fungsi baru itu mengubah perilaku S2, jadi dikerjakan sebagai perbaikan S2 tersendiri.
6. **Dua fungsi kecil jalur email naik ke platform:** mencari baris notifikasi dari Message-ID (untuk tabel notifikasi mana pun yang dideklarasikan), dan `isOwnAddress` beserta `baseAddress`.
   - S4 memakainya sejak awal. S1 dan S3 pindah ke fungsi itu pada pekerjaan yang sama, tanpa perubahan perilaku; tes yang ada menjaganya.
   - Urutan pencarian tiap sistem (misalnya S1 yang juga mencari lewat email masuk sebelumnya) tetap milik sistem itu.
7. **Menunggu berhari-hari memakai run yang tidur**, bukan proses baru. S4 membuat event dengan `source = 'schedule'` dan run berstatus `RECEIVED` dengan `resume_at` di masa depan. Saat bangun, run **memeriksa ulang** keadaan sebelum bertindak.
   - Kode pembuat pengingat tetap di S4, karena baru satu sistem yang memakainya.
   - `worker_stale` hanya menghitung run yang sudah jatuh tempo (`resume_at` kosong atau sudah lewat), supaya angkanya benar.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Satu tabel `outbound_messages` untuk semua sistem (butir 1) | Memindahkan data S1 dan S3, dan mengubah pencocokan balasan keduanya, saat S3 masih di fase laptop. Manfaatnya (satu tempat melihat kegagalan) didapat dengan memperbaiki alert saja |
| Membiarkan alert hanya membaca S1 (butir 1) | Email PO yang gagal massal tidak akan terlihat |
| Master vendor pindah ke platform sekarang (butir 2) | Memindahkan tabel S2 yang sudah lulus fase laptop demi satu pembaca |
| S4 punya daftar vendor sendiri (butir 2) | Dua daftar yang lama-lama berbeda, sehingga PO dan invoice bisa menyebut vendor yang sama dengan nama berbeda |
| Menambah kolom ke `s1_work_order_lookup_v1` (butir 3) | ADR-0011 butir 5: perubahan bentuk berarti versi baru |
| S4 menyalin pembaca PDF dan pengurai uang dari S2 (butir 5) | Dilarang `context/rules.md` §9.6. Dua pengurai uang yang berbeda adalah sumber salah hitung |
| S4 menulis pencarian Message-ID sendiri (butir 6) | Salinan ketiga dari kueri yang sama |
| Proses penjadwal terpisah, atau `cron` untuk pengingat (butir 7) | Satu proses lagi yang bisa mati diam-diam. Run yang tidur sudah punya klaim, retry, DLQ, dan alert |
| `setTimeout` di worker (butir 7) | Hilang saat proses mati. `context/rules.md` §3.5 melarang status yang hanya hidup di memori |

## Konsekuensi

- **Kode S2 berubah setelah S2 lulus fase laptop.** Semua tes S2 dan eval S2 offline wajib lulus, dan satu gelombang invoice pendek dijalankan lagi di mailbox sungguhan (AC-12 S4). Tes S1 dan S3 juga dijalankan karena `checkAlerts` dan view S1 berubah.
- **`notification_failure_rate` bisa mulai menyala untuk S3.** Itu perilaku yang benar. Angkanya dicek sekali setelah perubahan.
- **Jumlah view kontrak menjadi empat** (`s1_work_order_lookup_v1`, `_v2`, `s1_property_lookup_v1`, `s2_vendor_lookup_v1`). Masing-masing punya tes kontrak dan alert "kontrak rusak" di sistem pembacanya.
- **Rantai ketergantungan bertambah panjang:** S4 membaca S1 dan S2, dan S2 membaca S1. Arahnya tetap satu arah dan tidak berputar. Bila kelak S2 membaca harga PO dari S4 (PRD S4 Q1), S2 dan S4 saling membaca lewat view. Itu keputusan tersendiri dan butuh ADR.
- **Dokumen platform diperbarui saat implementasi**, bukan sekarang, karena fitur yang direncanakan tidak boleh ditulis sebagai fakta (`context/rules.md` §1.7).
- **Pemicu peninjauan:** pemicu di butir 1, 2, dan 4; ada sistem kedua yang butuh pengingat berjadwal (saatnya menaikkan kode penjadwalan ke platform); atau hasil fase laptop S3 menemukan masalah di jalur kirim.
