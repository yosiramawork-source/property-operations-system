# Aturan Platform — Operator Platform

> **Status:** Draf v0.1 — aturan yang berlaku sejak sekarang.
> **Tanggal:** 28 Oktober 2026
> **Sifat dokumen:** normatif. Dokumen ini mengikat semua sistem di atas platform.
> **Dokumen saudara:** `architecture.md`, `prd.md`, `design.md`, `schema.md`.

---

## 0. Cara Membaca

- **WAJIB** — tidak boleh dilanggar. Pelanggaran harus dilaporkan, bukan didiamkan.
- **SEBAIKNYA** — default; penyimpangan harus punya alasan teknis tertulis.
- **BOLEH** — pilihan bebas.

Jika dokumen ini bertentangan dengan `design.md` atau dokumen context sistem, dokumen ini menang. Jika bertentangan dengan instruksi pemilik proyek, instruksi pemilik menang dan dokumen ini harus diperbarui.

## 1. Aturan Dokumentasi

1. **WAJIB** — platform memiliki lima dokumen context induk di `context/`: `architecture.md`, `prd.md`, `design.md`, `rules.md`, `schema.md`.
2. **WAJIB** — setiap sistem memiliki lima dokumen bernama sama di `systems/<sistem>/context/`.
3. **WAJIB** — dokumen sistem merujuk ke dokumen induk untuk hal yang bersifat platform. Duplikasi isi dilarang; yang berbeda cukup dinyatakan bedanya.
4. **WAJIB** — tidak ada file context yang kosong atau sekadar formalitas.
5. **WAJIB** — setiap keputusan arsitektur material dicatat sebagai ADR di `docs/adr/` dengan format: konteks, keputusan, alternatif yang ditolak, konsekuensi.
6. **WAJIB** — dokumentasi diperbarui pada commit/pekerjaan yang sama dengan perubahan kode, bukan "nanti".
7. **WAJIB** — klaim kemampuan harus sesuai implementasi. Fitur yang direncanakan ditulis sebagai rencana, bukan sebagai fakta.

## 2. Aturan Pengembangan

1. **WAJIB** — periksa kondisi repository sebelum mengubah apa pun. Jangan mengasumsikan isi kode.
2. **WAJIB** — satu sistem pada satu waktu. Tidak ada pekerjaan paralel pada dua sistem tanpa persetujuan tertulis. Pengecualian tertulis: ADR-0006 mengizinkan **membangun** sistem berikutnya selama pilot sistem sebelumnya berjalan; men-deploy atau menjualnya ke klien tetap menunggu milestone sistem sebelumnya.
3. **WAJIB** — tidak ada fitur di luar ruang lingkup yang disepakati, sekecil apa pun "karena sekalian".
4. **WAJIB** — masalah, ruang lingkup, dan kriteria penerimaan disepakati sebelum implementasi dimulai.
5. **WAJIB** — perubahan material pada keputusan yang sudah disepakati dibahas lebih dulu, bukan diberitahukan setelah selesai.
6. **SEBAIKNYA** — perubahan kecil yang jelas benar (perbaikan typo, penamaan) dilakukan tanpa diskusi panjang.
7. **WAJIB** — tidak mengklaim "selesai" tanpa bukti eksekusi yang sesuai tingkat verifikasinya (mock, lokal, live). Ketiganya harus dibedakan secara eksplisit.

## 3. Aturan Reliabilitas

1. **WAJIB** — setiap efek samping eksternal membawa kunci idempotensi (`design.md` §3.3).
2. **WAJIB** — setiap pemanggilan jaringan memiliki timeout eksplisit.
3. **WAJIB** — retry hanya untuk error `TRANSIENT`, dengan exponential backoff + jitter, dan batas percobaan.
4. **WAJIB** — kegagalan permanen masuk DLQ dengan status `FAILED_TERMINAL`; tidak boleh hilang tanpa jejak.
5. **WAJIB** — status pekerjaan tersimpan di database, bukan hanya di memori proses.
6. **WAJIB** — langkah yang sudah berhasil tidak dieksekusi ulang saat resume.
7. **WAJIB** — setiap penulisan ke sistem klien diverifikasi dengan baca-balik.
8. **DILARANG** — menelan error dalam `catch` kosong atau mengubah kegagalan menjadi "sukses" agar alur berlanjut.

## 4. Aturan Penggunaan AI

1. **WAJIB** — output LLM divalidasi skema sebelum dipakai. Output yang tidak valid diperlakukan sebagai kegagalan, bukan dipaksa masuk.
2. **WAJIB** — perhitungan uang, pajak, tanggal jatuh tempo, dan keputusan kelayakan dilakukan kode deterministik, bukan LLM.
3. **WAJIB** — HITL untuk tindakan berisiko (`design.md` §6). Daftar tindakan berisiko tidak boleh dikurangi tanpa persetujuan tertulis pemilik proyek.
4. **WAJIB** — setiap pemanggilan LLM dicatat di cost ledger: model, token masuk/keluar, biaya, tenant, sistem, run.
5. **WAJIB** — batas biaya per tenant per bulan ditegakkan di kode, bukan hanya dipantau.
6. **WAJIB** — perubahan prompt atau model diuji terhadap golden dataset sebelum rilis; penurunan akurasi memblokir rilis.
7. **DILARANG** — memberikan agen akses tulis tanpa batas ke sistem klien (misalnya hak `DELETE` pada data produksi).

## 5. Aturan Keamanan dan Data

1. **WAJIB** — kredensial disimpan di secret store / environment terenkripsi, tidak pernah di kode, dokumen, atau log.
2. **WAJIB** — kredensial per tenant terpisah; satu token tidak boleh dipakai lintas tenant.
3. **WAJIB** — prinsip hak minimum pada setiap scope OAuth/API.
4. **WAJIB** — `tenant_id` hadir di setiap query tabel ber-`tenant_id`; uji isolasi tenant wajib ada.
5. **WAJIB** — PII diredaksi sebelum log dan sebelum dikirim ke provider LLM bila tidak diperlukan.
6. **WAJIB** — data klien tidak pernah masuk lingkungan `local` atau repository (termasuk fixture dan screenshot).
7. **WAJIB** — periode retensi data mentah dan hasil ditulis per klien di konfigurasi, dan dihormati oleh proses pembersihan.
8. **SEBAIKNYA** — semua data klien dapat dihapus atas permintaan dalam batas waktu yang disepakati.

## 6. Aturan Lisensi dan Pihak Ketiga

1. **WAJIB** — n8n hanya dipakai sebagai konektor internal dalam container terisolasi per tenant.
2. **DILARANG** — memberikan akses ke editor n8n kepada klien.
3. **DILARANG** — membungkus n8n menjadi produk berlangganan tanpa lisensi komersial (`n8n Embed`). Batasan ini berasal dari Sustainable Use License n8n; biaya lisensi komersial adalah biaya nyata yang harus dihitung sebelum menjual model seperti itu.
4. **WAJIB** — sebelum memakai layanan pihak ketiga baru, catat: fungsi, biaya, data yang dikirim, dan cara keluar dari layanan tersebut.
5. **SEBAIKNYA** — hindari ketergantungan pada satu provider LLM; gunakan antarmuka router.

## 7. Aturan Perubahan dan Versi

1. **WAJIB** — kontrak event dan skema data berversi. Perubahan yang memutus kompatibilitas menaikkan versi.
2. **WAJIB** — migrasi database bersifat maju saja (forward-only), dapat dijalankan berulang tanpa efek samping, dan diuji di `staging` sebelum `production`.
3. **WAJIB** — backup sebelum migrasi di `production`.
4. **WAJIB** — perubahan pada `platform/*` yang memengaruhi sistem yang sudah berjalan diuji terhadap sistem tersebut, bukan hanya terhadap sistem yang sedang dikerjakan.

## 8. Definisi Selesai (Definition of Done)

Sebuah pekerjaan dianggap selesai hanya jika **semua** terpenuhi:

- [ ] Ruang lingkup yang disepakati terpenuhi; tidak ada pekerjaan sampingan yang diselipkan.
- [ ] Lima dokumen context sistem (atau induk) diperbarui dan konsisten.
- [ ] Uji dijalankan dan hasilnya dilampirkan sebagai bukti.
- [ ] Jalur kegagalan utama diuji (timeout, duplikat, data tidak lengkap).
- [ ] Observability tersedia: log terstruktur, alert yang relevan, dan metrik yang bisa dibaca.
- [ ] Idempotensi diverifikasi dengan pengiriman ganda.
- [ ] Runbook ditulis bila sistem menyentuh data klien.
- [ ] Keterbatasan dan pekerjaan yang belum selesai dinyatakan eksplisit.
- [ ] Sesi pembelajaran dilakukan; pemilik mampu menjelaskan alur dan penanganan kegagalan.
- [ ] Persetujuan milestone dari pemilik proyek diperoleh.

## 9. Larangan Eksplisit

1. Menyatakan sistem selesai karena kode sudah ditulis.
2. Menyembunyikan kegagalan uji atau menonaktifkan uji agar lulus.
3. Menambah dependensi tanpa alasan yang bisa dijelaskan dan tanpa mencatatnya.
4. Mengubah data klien secara manual tanpa jejak audit.
5. Membuat abstraksi bersama sebelum ada dua pemakai nyata.
6. Menyalin kode sistem satu ke sistem lain alih-alih menaikkannya ke platform.
7. Memakai data klien untuk demo publik tanpa izin tertulis.
8. Menjanjikan hasil (waktu hemat, akurasi) tanpa pengukuran baseline klien.

## 10. Konsekuensi Pelanggaran

Aturan yang dilanggar tidak "diperbaiki diam-diam". Setiap pelanggaran dicatat singkat: apa yang terjadi, dampak, aturan mana, dan tindakan pencegahannya. Bila pelanggaran terjadi berulang, aturan atau desainnya yang harus ditinjau — bukan hanya individunya yang disalahkan.

## 11. Rujukan

- Struktur & stack: `architecture.md`
- Kebutuhan & ruang lingkup: `prd.md`
- Pola & kontrak: `design.md`
- Tabel & kolom: `schema.md`
- Aturan kerja jangka panjang: master context proyek
