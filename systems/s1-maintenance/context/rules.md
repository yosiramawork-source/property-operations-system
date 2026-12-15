# Aturan Sistem S1 — Maintenance Request-to-Resolution

> **Status:** Draf v0.1 — normatif untuk sistem ini.
> **Tanggal:** 28 Oktober 2026
> **Context induk:** `context/rules.md`

---

## 0. Hubungan dengan Aturan Platform

Seluruh aturan di `context/rules.md` berlaku penuh untuk sistem ini dan **tidak diulang** di sini. Dokumen ini hanya menambahkan aturan yang khas alur pemeliharaan. Bila terjadi konflik, aturan platform menang.

## 1. Aturan Keselamatan dan Urgensi

1. **WAJIB** — urgensi `emergency` tidak boleh diturunkan oleh model, konfigurasi tenant, atau preferensi klien.
2. **WAJIB** — daftar kata kunci darurat (§3 `design.md`) hanya dapat **ditambah** oleh klien, tidak dikurangi tanpa persetujuan tertulis. Perubahan 15 Desember 2026: satu pengecualian sempit untuk `asap` dan satu untuk `bocor` (`design.md` §3, ADR-0019 butir 5).
3. **WAJIB** — permintaan `emergency` memicu notifikasi ke coordinator dan property manager, bukan hanya ke coordinator.
4. **DILARANG** — menunda notifikasi darurat demi menunggu triage, ekstraksi ulang, atau persetujuan.
5. **DILARANG** — memberi saran perbaikan teknis kepada pelapor (misalnya "matikan sekring"). Sistem mencatat dan mengeskalasi, bukan memberi instruksi berbahaya.

## 2. Aturan Ketepatan Data

1. **WAJIB** — properti tidak boleh ditebak. Tanpa kecocokan yang melewati ambang, status menjadi `needs_info`.
2. **WAJIB** — nilai yang tidak disebut pelapor disimpan `null`, bukan diisi model.
3. **WAJIB** — setiap kenaikan urgensi dan setiap keputusan pencocokan dicatat beserta alasannya.
4. **WAJIB** — work order tidak boleh dibuat dari hasil ekstraksi yang belum lolos validasi skema.
5. **DILARANG** — menggabungkan permintaan secara otomatis tanpa keputusan manusia (`design.md` §5).

## 3. Aturan Komunikasi ke Pelapor

1. **WAJIB** — semua pesan keluar memakai template tetap; model tidak menulis pesan yang dikirim ke pelapor.
2. **WAJIB** — setiap pesan keluar membawa nomor referensi permintaan.
3. **WAJIB** — pengiriman bersifat idempoten per (`request_id`, `template_key`); satu permintaan tidak boleh menerima balasan pembuka dua kali.
4. **WAJIB** — pesan tidak boleh menjanjikan waktu kedatangan teknisi atau biaya perbaikan, kecuali itu berasal dari data yang dikonfirmasi manusia.
5. **SEBAIKNYA** — bahasa mengikuti `tenants.locale`; bila pelapor menulis dalam bahasa lain, gunakan bahasa pelapor bila template tersedia, jika tidak gunakan bahasa tenant.

## 4. Aturan Penulisan ke Sistem Klien

1. **WAJIB** — work order lokal (`s1_work_orders`) adalah sumber kebenaran fase 1; PMS adalah salinan.
2. **WAJIB** — penulisan ke PMS memakai kunci `s1:<request_id>` dan diverifikasi dengan baca-balik.
3. **WAJIB** — kegagalan menulis ke PMS tidak membatalkan permintaan; kegagalan dicatat dan dilaporkan ke coordinator.
4. **DILARANG** — menghapus atau menutup work order di PMS secara otomatis pada fase 1.

## 5. Aturan Data

1. **WAJIB** — nomor telepon dan email pelapor diredaksi di log; hanya tersimpan utuh pada tabel `s1_requests` dan `s1_contacts`.
2. **WAJIB** — isi pesan mentah disimpan dengan masa retensi yang disepakati; setelah itu dihapus, tetapi jejak audit (tanpa isi) tetap ada.
3. **WAJIB** — lampiran disimpan di luar database dengan referensi + checksum; tidak ada duplikasi berkas.
4. **DILARANG** — memakai data permintaan nyata sebagai contoh di dokumentasi, demo, atau portofolio tanpa anonimisasi menyeluruh.

## 6. Aturan Operasional

1. **WAJIB** — antrean HITL diperiksa minimal dua kali per hari kerja klien.
2. **WAJIB** — permintaan `needs_info` yang tidak dijawab lebih dari 7 hari dieskalasi ke coordinator, bukan dibiarkan.
3. **WAJIB** — setiap perubahan daftar kata kunci darurat atau ambang keyakinan dicatat sebagai perubahan konfigurasi bertanggal, bukan diedit diam-diam.
4. **SEBAIKNYA** — laporan mingguan ke klien berisi metrik `prd.md` §7, bukan narasi.

## 7. Definisi Selesai untuk Sistem Ini

Tambahan dari `context/rules.md` §8:

- [ ] Golden dataset ≥ 20 kasus nyata (anonim) tersedia dan dipakai.
- [ ] Aturan urgensi diuji untuk setiap baris tabel, termasuk kasus model salah.
- [ ] Uji duplikat: event yang sama dan permintaan serupa tidak menghasilkan work order ganda.
- [ ] Uji isolasi tenant lulus pada `s1_requests` dan `s1_work_orders`.
- [ ] Runbook berisi: master properti kosong, provider WhatsApp mati, PMS menolak tulis, antrean HITL menumpuk.
- [ ] Coordinator klien sudah dilatih dan bisa menjelaskan alur tanpa membaca kode.

## 8. Larangan Eksplisit Sistem Ini

1. Menebak properti atau unit.
2. Menggabungkan duplikat tanpa manusia.
3. Mengirim pesan yang menjanjikan jadwal atau biaya.
4. Membuat work order dari ekstraksi yang belum valid.
5. Memberi instruksi teknis berbahaya ke pelapor.
6. Menampilkan data mentah pelapor di dashboard klien.

## 9. Rujukan

- Ruang lingkup & kriteria penerimaan: `prd.md`
- Komponen & keputusan desain: `architecture.md`, `design.md`
- Tabel & kolom: `schema.md`
- Aturan platform: `../../context/rules.md`
