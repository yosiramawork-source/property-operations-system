# ADR-0006 — Pilot berbasis volume, sistem berikutnya boleh dibangun selama pilot, VPS di akhir sistem

- **Status:** Diterima — butir 2 dan 3 diubah oleh ADR-0009 (16 November 2026, direvisi 18 November 2026) selama belum ada pengguna nyata
- **Tanggal:** 13 November 2026
- **Mengubah:** `context/rules.md` §2.2, `docs/working-agreements.md` §2–§3, `context/prd.md` §7, `docs/plans/s1-hardening-to-pilot.md` T-F2

## Konteks

Aturan sebelumnya: satu sistem pada satu waktu, dan sistem berikutnya tidak dimulai sebelum milestone sistem saat ini disetujui. Untuk S1, milestone itu baru ada setelah pilot 30 hari kalender (T-F2).

Tiga fakta membuat aturan itu terlalu mahal:

1. Pilot 30 hari hanya memakan **±2 jam kerja per minggu** (memantau alert, antrean, laporan). Sisa waktunya menganggur karena aturan, bukan karena pekerjaan.
2. Tujuan pemilik adalah membangun **beberapa sistem** di atas platform yang sama. Platform sengaja dirancang agar ingress, orkestrasi, HITL, dan observability dipakai ulang.
3. Hampir semua sisa task S1 (B1–B3, E1–E3, C1, C4) tidak membutuhkan host. VPS adalah biaya bulanan yang tidak menghasilkan bukti sampai sistem siap dipilot.

Yang **tidak** boleh hilang: bukti bahwa sistem andal di operasi nyata. Kegagalan yang penting (tiket ganda, email hilang, worker mati diam-diam) jarang terjadi dan baru terlihat setelah cukup banyak event.

## Keputusan

1. **Sistem berikutnya boleh dibangun selama pilot sistem sebelumnya berjalan.** Sistem berikutnya **tidak boleh** dijual, dipilot, atau di-deploy ke klien sebelum learning review dan milestone sistem sebelumnya disetujui.
2. **Pilot selesai berdasarkan volume, bukan kalender.** Syaratnya: minimal **100 permintaan nyata** tertangani **dan** minimal **14 hari kalender** berjalan.
   - 100 diambil dari angka peninjauan ambang yang sudah ada (`systems/s1-maintenance/context/design.md` §6).
   - 14 hari menjamin dua siklus mingguan: akhir pekan, lonjakan hari Senin, dan dua laporan mingguan.
   - Batas atas 30 hari: bila volume masih di bawah 100 setelah 30 hari, milestone review tetap dilakukan dengan data yang ada, dan kekurangan volumenya dicatat sebagai batasan, bukan disembunyikan.
3. **VPS disewa di akhir sistem, bukan di awal dan bukan setelah semua sistem selesai.** Untuk S1, pemicunya adalah B1–B3, E1, E2, C1, dan C4 sudah hijau di laptop, **dan** ada calon pilot (atau uji mandiri dengan mailbox sendiri yang siap jalan).
4. **Satu VPS untuk semua sistem.** Sistem berikutnya menumpang di host yang sama (modular monolith, `context/architecture.md`), bukan menyewa host baru.
5. **Pilot yang sedang berjalan selalu didahulukan.** Alert critical pilot ditangani dalam 24 jam, walaupun sedang membangun sistem berikutnya.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Tetap 30 hari dan menunggu | Waktu kerja terbuang; pilot hanya butuh ±2 jam/minggu |
| Memotong pilot (misalnya uji 24 jam) | Hanya membuktikan sistem bisa menyala, bukan andal; tidak ada bukti untuk klien berikutnya |
| Membangun S1–S4 dulu, VPS paling akhir | Pilot S1 butuh host; masalah deployment ditemukan sekaligus pada banyak sistem; S2 dipilih dari tebakan, bukan dari data klien |
| Menyewa VPS sekarang | Biaya bulanan tanpa beban nyata; sebagian besar task tersisa tidak butuh host |

## Konsekuensi

- **Dua sistem bergerak bersamaan untuk satu orang.** Risikonya: pilot terabaikan. Mitigasinya adalah keputusan 5 dan batas "hanya dibangun, tidak di-deploy".
- **Pemilihan S2 tetap menunggu data.** Sistem berikutnya sebaiknya dipilih dari percakapan dengan klien pilot S1 (`context/prd.md` Q2), bukan dari roadmap saja.
- **Kriteria platform 60 hari** (`context/prd.md` §8) tidak berubah. Kriteria itu diukur selama S1 berjalan di produksi dan bukan syarat selesainya pilot.
- **Deployment pertama lebih singkat**, karena C1 (compose produksi) dan C4 (backup/restore) sudah diuji di laptop sebelum VPS disewa.
- **Pemicu peninjauan:** alert critical pilot pernah tidak ditangani > 24 jam karena pekerjaan sistem lain, atau volume pilot ternyata jauh di bawah 100 permintaan per 30 hari.
