# ADR-0019 — Menutup celah platform sebelum VPS: coba-ulang, pantulan, kontrak rusak, dan empat kebijakan

- **Status:** Diterima (15 Desember 2026) lewat pendelegasian. Pemilik menulis di chat, sekitar 11.15 WIB: "tidak usah minta persetujuan, pilih sesuai rekomendasimu dan berikan laporan setelah selesai biar aku baca". Keputusan di bawah dipilih agent. Pemilik belum membacanya satu per satu saat ADR ini ditulis, dan boleh membatalkan yang mana pun dengan ADR baru.
- **Tanggal:** 15 Desember 2026
- **Memperluas:** ADR-0004 (worker dan DLQ), ADR-0011 (router email), ADR-0014 (email keluar), ADR-0017 (kontrak baca)
- **Mengubah:** ADR-0018 butir 4, bagian "Pantulan tertunda tetap batas yang diketahui"
- **Terkait:** ADR-0007 (prompt baru butuh eval), ADR-0016 (S4 fase 1)
- **Rencana:** [`../plans/platform-gaps-before-vps.md`](../plans/platform-gaps-before-vps.md)

## Konteks

Laporan ketahanan S1 sampai S4 mencatat celah yang harus ditutup sebelum fase VPS:

- **S1-C5:** internet putus sepuluh menit. Worker hanya mencoba ulang selama ±3,5 menit, lalu memindahkan kiriman ke DLQ. Orang harus memutarnya ulang dengan tangan.
- **S3-C3d:** balasan ke alamat salah ketik diterima Gmail, lalu dipantulkan. Filter L1 membuang pantulan itu. Di sistem, balasannya tetap `sent`, jadi tidak ada yang tahu bahwa calon penyewa tidak menerima apa-apa. Hal yang sama berlaku untuk penyewa (S1) dan vendor (S4).
- **S4 temuan 10:** view kontrak yang hilang dijawab `500 internal_error`, seolah-olah permintaannya atau kodenya yang salah.
- **S1 §5 dan S4 §9 no. 6:** kebijakan yang menunggu pemilik.

## Keputusan

1. **Jadwal coba-ulang: 30 detik, 1, 2, 5, 10 menit** (masing-masing ±20%), jadi sekitar 18 menit dan paling banyak enam percobaan. Ditulis di satu tempat, `RETRY_DELAYS_MS` di `src/platform/orchestration/run-state.ts`. `limits.maxRetries` tenant tetap bisa mengubah jumlahnya. `ENOTFOUND` (nama server tidak ditemukan, gejala internet putus) termasuk `transient`. Login yang ditolak tidak ikut jadwal ini.

2. **Pantulan dikaitkan dengan kiriman yang memantul.**
   - `normalize.ts` membaca laporan pengiriman baku (RFC 3464, `multipart/report`), termasuk Message-ID dari email yang dikembalikan.
   - Filter L1 tetap membuang pantulan sebagai email masuk: tidak ada permintaan, inquiry, atau pesan baru. Pemeriksaannya dipindah ke depan daftar pengirim yang diizinkan, karena pantulan datang dari server email, bukan dari orang di daftar itu.
   - `src/platform/notifications/bounces.ts` mencari baris notifikasi dengan Message-ID **dan** alamat penerima yang sama, lalu mengubahnya menjadi `undeliverable`. Modul sistem mencatatnya di linimasa dalam transaksi yang sama (hook `onEmailBounced`).
   - **Hanya kegagalan akhir (`Action: failed`) yang dihitung.** "Tertunda" (`delayed`) tidak mengubah apa pun, karena email itu masih bisa sampai.
   - Setiap pantulan tercatat di log poller, juga yang tidak dikenali.
   - Alert: `s1_office_unreachable` (critical), `s1_reporter_unreachable`, `s3_reply_undelivered`, dan `s4_vendor_unreachable` yang sekarang juga menyebut PO.

3. **Pantulan palsu dibatasi, bukan dicegah.** Siapa pun bisa mengirim email yang mirip pantulan. Pengirim palsu harus mengetahui Message-ID acak dari satu email kita dan alamat penerimanya, dan hanya penerima email itu yang punya keduanya. Akibat terburuknya satu kiriman ditandai gagal dan staf menelepon orangnya. Pantulan tidak pernah mengirim email, mengubah alamat, membatalkan PO, atau mengubah status permintaan.

4. **`first_response_at` tidak dihapus oleh pantulan.** Angka itu mengukur kapan sistem menjawab. Yang gagal dicatat terpisah di linimasa dan alert. Menghapusnya akan mengubah metrik SLA yang sudah dilaporkan.

5. **Dua kata kunci darurat S1 mendapat satu pengecualian sempit.** `rules.md` S1 §1.2 melarang mengurangi daftar kata kunci tanpa persetujuan tertulis; pendelegasian di atas dipakai sebagai persetujuan itu.
   - **"asap"** tidak dihitung hanya bila teksnya jelas bahasa Inggris, tidak memuat satu pun kata penanda bahasa Indonesia, dan setiap "asap" berdiri di tempat "as soon as possible" ("please fix it ASAP").
   - **"bocor"** menjadi minimal `urgent`, bukan `emergency`, hanya bila yang bocor cuma AC dan teksnya tidak memuat tanda bahaya (listrik, kabel, percikan, air menggenang, plafon, pipa, atap).
   - Model tetap boleh menaikkan keduanya ke `emergency`. Pengecualian hanya berlaku untuk daftar bawaan: klien yang menambahkan kata itu sendiri mendapatkannya tanpa pengecualian.

6. **Masalah kunci dan pintu memakai kategori `other`**, lewat satu kalimat di prompt `extract-v4`. Tidak ada kategori baru. Prompt itu baru boleh dipakai setelah eval lulus dua kali berturut-turut (ADR-0007). *(Terpenuhi 15 Desember 2026 malam; pipeline memakai `extract-v4`. Bukti: [`../reports/eval-extract-v4.md`](../reports/eval-extract-v4.md).)*

7. **S4 temuan 6 diterima untuk fase 1:** satu pesan vendor yang belum diputuskan menahan persetujuan semua PO ke vendor itu. Gagal ke arah aman, karena pesan itu bisa berisi koreksi harga. Ditinjau dengan data pilot.

8. **Kontrak baca yang rusak dijawab 503 `contract_broken`** di API dan halaman "Temporarily unavailable" di `/ui`. Kesalahannya kelas sendiri, `ContractBrokenError`, tetap `permanent` untuk worker: run masuk DLQ dan alert `*_contract_broken` menyala. Berlaku untuk S2, S3, dan S4 (S2 sejak 15 Desember 2026 malam).

Tidak ada migrasi. Semua status dan jenis peristiwa yang dipakai sudah ada di skema.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Coba-ulang tanpa batas | Kegagalan yang tidak akan pulih tidak pernah sampai ke orang |
| Jadwal panjang khusus jaringan, pendek untuk LLM | Dua jadwal untuk gejala yang sama. LLM mati juga pulih sendiri setelah beberapa menit |
| Menandai pantulan dari isi teksnya ("Delivery failed") | Setiap server menulis kalimat berbeda, dan teks bebas mudah dipalsukan |
| Alamat pengirim khusus per email (VERP) | Gmail mengganti `From` selain akun dan alias terdaftar (S3 Task 0) |
| Mengirim ulang otomatis setelah pantulan | Alamatnya memang salah. Orang harus memperbaikinya |
| Mengganti "asap" dan "bocor" dengan daftar frasa ("ada asap", "bocor gas") | Kalimat bahaya yang tidak terpikirkan akan lolos. Pengecualian sempit gagal ke arah darurat |
| Kategori baru `access` untuk kunci | Butuh migrasi, perubahan view kontrak S4, dan label ulang dataset, untuk masalah yang bisa dijawab kategori yang ada |
| Melonggarkan penjaga PO S4 sekarang | Penjaga uang dilonggarkan tanpa satu pun data vendor nyata |

## Konsekuensi

**Positif:** internet putus sampai sekitar seperempat jam pulih sendiri. Email yang tidak sampai terlihat oleh orang dalam satu putaran alert. Keluhan AC bocor dan "fix it ASAP" tidak lagi membangunkan orang.

**Negatif dan yang harus diperhatikan:**

- LLM atau SMTP yang benar-benar mati baru masuk DLQ, dan alert `dlq_unresolved` baru menyala, ±15 menit lebih lambat. `emergency_unanswered` tetap lima menit.
- Percobaan dihitung dari `run.attempt`. Keputusan manusia dan replay DLQ mengembalikannya ke nol, jadi run itu mendapat jadwal penuh lagi *(diubah 15 Desember 2026 malam; sebelumnya run seperti itu punya percobaan lebih sedikit, dan replay saat gangguan masih berlangsung langsung jatuh lagi ke DLQ)*.
- Server yang memantulkan tanpa laporan baku, atau tanpa menyertakan Message-ID, tetap tidak dikenali. Log poller menulis `bounce: unmatched`.
- Pantulan diuji dengan contoh gaya Gmail, Postfix, dan Exchange, dan **belum** dengan pantulan sungguhan. Itu ada di checklist go-live S3 dan S4.
- Kata Inggris "leak" dan "smoke" tidak berubah: "AC leak" tetap darurat.
