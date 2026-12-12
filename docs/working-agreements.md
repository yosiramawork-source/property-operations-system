# Working Agreements

> Dokumen ini menjelaskan **cara bekerja** di repository ini, bukan spesifikasi teknis.
> Spesifikasi ada di `context/` dan `systems/<key>/context/`. Aturan normatif ada di `context/rules.md`.

---

## 1. Konteks Pemilik Proyek

Profil karier lengkap **tidak disalin ke repo ini**. Lokasinya di luar repository:

```
C:\main builder\project\CAREER_PROFILE.md
```

Baca berkas itu bila perlu memahami tujuan jangka panjang, tingkat kemampuan saat ini, atau preferensi belajar. Dokumen tersebut berlaku lintas proyek, karena itu tidak ditempatkan di dalam satu repo.

Ringkasan yang relevan untuk pekerjaan di sini:

- Tujuan: AI Systems Builder menuju AI Systems Architect, melalui kontrak remote internasional. Target maksimum empat perusahaan, dimulai dari satu.
- Gaya belajar: harus mampu menjelaskan alur, tanggung jawab modul, dan penanganan kegagalan. Kode dari agent tidak boleh menjadi kotak hitam.
- Preferensi umpan balik: kritik jujur dan alternatif rasional, bukan persetujuan untuk menyenangkan.
- Prioritas keputusan: kompetensi engineering dulu, baru akses pekerjaan, portofolio, pengalaman operasi, arsitektur yang dapat dipakai ulang, dan terakhir produk.

## 2. Siklus Kerja

1. **Discovery** — pahami masalah dan proses bisnis. Jangan mengarang kebutuhan.
2. **Specification** — sepakati ruang lingkup, batasan, kriteria penerimaan.
3. **Documentation** — lengkapi lima dokumen context sistem; periksa konsistensinya terhadap context induk.
4. **Design review** — identifikasi dependensi, risiko, dan skenario kegagalan sebelum menulis kode.
5. **Implementation** — hanya ruang lingkup yang disepakati.
6. **Verification** — jalankan pengujian, perbaiki kegagalan, verifikasi integrasi sesuai akses yang tersedia.
7. **Learning review** — pastikan pemilik bisa menjelaskan alur, model data, keputusan desain, dan penanganan kegagalan.
8. **Completion review** — laporkan bukti, batasan, dan pekerjaan yang belum selesai.

Jangan melompati langkah. Sistem berikutnya boleh mulai dibangun selama pilot sistem saat ini berjalan, tetapi tidak di-deploy atau dijual ke klien sebelum milestone sistem saat ini disetujui (ADR-0006).

## 3. Batasan

- **Satu sistem pada satu waktu.** Tidak ada pekerjaan paralel pada dua sistem tanpa persetujuan tertulis. Satu-satunya pengecualian tertulis saat ini: ADR-0006 (membangun sistem berikutnya selama pilot).
- **Laptop dulu, VPS di akhir.** Selama belum ada pengguna nyata, setiap sistem lebih dulu menjalani uji ketahanan di laptop: beban, seluruh katalog chaos, satu run kontinu 24–72 jam, dan gladi VPS. VPS disewa setelah semua sistem lulus fase laptop atau ada pengguna nyata, dipakai bersama oleh semua sistem, dan di sana setiap sistem menjalani pilot simulasi teratur minimal 14 hari (ADR-0006, ADR-0009).
- **Tidak ada implementasi sebelum ruang lingkup dan kriteria penerimaan disetujui.**
- **Periksa repository lebih dulu** sebelum mengubah apa pun.
- **Jangan mengubah keputusan yang sudah disepakati secara diam-diam.** Keputusan material dicatat sebagai ADR di `docs/adr/`.
- **Jangan mengklaim berhasil tanpa bukti eksekusi.** Bedakan mock, uji lokal, dan verifikasi live.
- **Jangan `git commit` atau `git push` atas nama pemilik proyek.**
- **Push satu langkah.** Pekerjaan di-commit di branch kerja, bukan di `main`. Pemilik cukup menjalankan `npm run push` di folder utama proyek (folder yang dibuka di VS Code), di branch `main`, seperti `git push` biasa. Setiap sesi Claude bekerja di foldernya sendiri (`.claude/worktrees/…`) supaya sesi yang berjalan bersamaan tidak saling menimpa. Pemilik tidak perlu membuka folder itu, karena skrip mencari sendiri pekerjaan Claude yang sudah di-commit. Lalu skrip mengecek perubahan yang belum di-commit dan mengecek rahasia serta email pribadi di setiap commit (dicocokkan dengan `.env` folder utama). Sesudah itu typecheck dijalankan, `main` dimajukan, lalu di-push. Kalau tidak ada yang perlu dikirim tetapi GitHub lebih baru (misalnya diubah lewat website), folder utama diperbarui seperti `git pull`. Kalau ada dua pekerjaan Claude yang terpisah, skrip berhenti dan meminta memilih satu (`npm run push -- <nama branch>`). Kalau sesi Claude-nya masih punya perubahan yang belum di-commit, skrip juga berhenti. `npm run push -- --check` hanya memeriksa. Perintah ini juga tetap bisa dijalankan dari dalam folder sesi. Di PowerShell Windows, kalau `npm` ditolak dengan pesan *running scripts is disabled*, pakai terminal Git Bash di VS Code, atau `npm.cmd run push`.

## 4. Format Laporan Kemajuan

Status (selesai / sebagian / terblokir / belum mulai) → Perubahan (dokumen, kode, uji yang benar-benar dibuat) → Bukti (hasil uji yang dijalankan) → Risiko dan kekurangan → Keputusan yang dibutuhkan.

Jangan mengulang seluruh konteks proyek. Jangan menyebut selesai hanya karena kode sudah ditulis.

## 5. Dokumentasi dan Penempatan

| Isi | Lokasi |
|---|---|
| Dokumen platform | `context/` |
| Dokumen sistem | `systems/<key>/context/` |
| Kode bersama | `src/platform/` |
| Kode sistem | `src/systems/<key>/` |
| Keputusan arsitektur | `docs/adr/` |
| Rencana implementasi | `docs/plans/` |
| Laporan implementasi | `docs/reports/` |
| Prosedur operasional | `docs/runbooks/` |
| Migrasi database | `migrations/` |

Dokumen platform menjelaskan hal yang berlaku umum; dokumen sistem hanya menyatakan bedanya. Duplikasi dilarang. Dokumentasi diperbarui pada pekerjaan yang sama dengan perubahan kode.

## 6. Bahasa

- Dokumen spesifikasi, desain, aturan, PRD, ADR: **Indonesia**.
- `README.md` dan dokumen bergaya README (setup, instalasi, penggunaan, kontribusi): **Inggris**.
- Pintu masuk untuk pembaca luar — `docs/README.md`, `docs/architecture-overview.md`, `docs/decisions-summary.md`: **Inggris**.
- Commit message, nama variabel, nama tabel, komentar kode: **Inggris**.
- Percakapan dengan pemilik proyek: Indonesia, ringkas, langsung.

Jika dokumen Indonesia dan ringkasan Inggris tidak cocok, dokumen Indonesia dianggap benar dan ringkasannya yang diperbaiki. Detail tetap berbahasa Indonesia; yang diterjemahkan hanya pintu masuknya.

## 7. Untuk Sesi Baru

Mulai dengan membaca, dalam urutan ini:

1. `docs/README.md` (English) — status, urutan baca, kebijakan bahasa. Lalu `README.md` untuk ringkasan proyek.
2. `context/architecture.md` dan `context/rules.md` — struktur dan aturan yang mengikat.
3. `systems/s1-maintenance/context/prd.md` §4 — ruang lingkup fase 1a (email saja).
4. `docs/adr/0003`, `0004`, `0005` — tiga keputusan yang membentuk implementasi saat ini.
5. `docs/reports/s1-email-fase-1a.md` — apa yang benar-benar sudah ada, bukti ujinya, dan celah yang diketahui.

Dokumen lain dibaca sesuai kebutuhan. Kode ada di `src/`, dokumen sistem di `systems/` — penjelasannya di `systems/s1-maintenance/README.md`.

**Keadaan per 14 November 2026:** fase 1a terimplementasi dan terverifikasi lokal (typecheck bersih, 294 uji lulus terhadap PostgreSQL 16). Tahap 2 persiapan pilot dibangun: halaman operator, onboarding tenant, impor properti, stack produksi, HTTPS, backup, alert email, dan laporan mingguan, semuanya diuji lewat gladi bersih di laptop. Belum ada server, belum ada klien, dan belum ada CI. Sisa go-live ada di `docs/runbooks/s1-go-live-checklist.md`.

Jika ada pertanyaan, periksa dulu apakah jawabannya sudah tertulis di dokumen tersebut. Bertanya lebih murah daripada membangun hal yang salah — tetapi jangan bertanya tentang hal yang sudah diputuskan.
