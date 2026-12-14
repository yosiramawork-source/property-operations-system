# ADR-0014 — Platform untuk sistem ketiga: email keluar bertemplate, Reply-To, dan kontrak data properti

- **Status:** Diterima (11 Desember 2026), bersama ruang lingkup S3. Turunan teknis dari keputusan D1–D3 di ADR-0012. Butir 1–3 diimplementasi 12 Desember 2026 (S3 Task 1), butir 4 di S3 Task 2. Butir 5 tidak dikerjakan (Task 0 hasil B). Dua pemicu peninjauan untuk S4 (tabel bersama, master properti) dijawab ADR-0017 (13 Desember 2026): keduanya tetap seperti di sini.
- **Tanggal:** 11 Desember 2026
- **Mengubah (saat diimplementasi, pada pekerjaan yang sama):** `context/architecture.md` §5 (komponen bersama: pengiriman email bertemplate), `context/design.md` §3 (kontrak email masuk dan keluar), `systems/s1-maintenance/context/schema.md` (view baru `s1_property_lookup_v1`)
- **Memperluas:** ADR-0011 (platform untuk dua sistem)

## Konteks

S3 akan membalas calon penyewa dengan email template dan membaca master properti S1. Kode yang ada sekarang belum mendukung itu tanpa menyalin kode S1:

| Tempat | Keadaan sekarang |
|---|---|
| `src/systems/s1-maintenance/services/notification-service.ts` | Logika "kirim sekali saja" ada di kode S1: pesan baris di `s1_notifications` dengan indeks unik (tenant, permintaan, template, penerima), menolak mengirim ke alamat sendiri, membuat Message-ID, menandai `undeliverable` tanpa retry, melempar error `transient` agar di-retry. Setelah kirim, fungsi itu juga mengisi `s1_requests.first_response_at` dan timeline S1 |
| `src/platform/adapters/email/smtp-sender.ts` | `OutboundMail` tidak punya `replyTo`. Email keluar memakai alamat `from` platform, yaitu alamat dasar mailbox, dan alamat itu milik S1. Balasan calon penyewa atas email S3 akan masuk ke S1 dan menjadi permintaan perbaikan |
| `src/platform/adapters/email/normalize.ts` | `InboundEmail` tidak menyimpan header Reply-To, padahal email portal iklan menaruh alamat calon penyewa di sana |
| `src/platform/adapters/email/filter.ts` | `INBOUND_SENDER_ALLOWLIST` dicocokkan persis. Varian `nama+tag@…` dari alamat yang diizinkan ditolak |
| `s1_properties` | Master properti hanya bisa dibaca sebagai tabel S1. ADR-0011 butir 5 melarang sistem lain membacanya langsung |

`context/rules.md` §9.5 melarang abstraksi bersama sebelum ada dua pemakai, dan §9.6 melarang menyalin kode satu sistem ke sistem lain. S3 adalah pemakai kedua email keluar dan pemakai kedua master properti.

## Keputusan

1. **Inti "kirim email bertemplate sekali saja" naik ke platform.** Satu fungsi platform melakukan: pesan baris notifikasi, kirim, lalu tandai hasilnya. Fungsi itu juga membuat Message-ID, menolak alamat sendiri, menandai `undeliverable` tanpa retry, dan melempar error `transient` agar di-retry.
   - Setiap sistem **tetap punya tabel notifikasinya sendiri** (`s1_notifications`, `s3_notifications`), dengan kolom inti yang sama dan indeks unik antispam milik sistem itu.
   - Fungsi platform hanya menerima tabel yang didaftarkan sistem lewat modulnya, bukan nama tabel bebas.
   - Langkah lanjutan yang khas satu sistem tetap di kode sistem itu, dijalankan setelah fungsi platform selesai. Untuk S1: `first_response_at` dan timeline.
   - Data dan perilaku S1 tidak berubah.
2. **`OutboundMail.replyTo` (opsional).** S3 mengisinya dengan alamat masuk S3 (`+leasing`), supaya balasan calon penyewa kembali ke S3. S1 tidak mengisinya, jadi perilakunya tetap sama.
3. **`InboundEmail.replyTo`** diisi oleh normalisasi email platform (daftar alamat, huruf kecil). Setiap sistem memutuskan sendiri apakah memakainya. S1 dan S2 tidak memakainya.
4. **Kontrak baca kedua: view `s1_property_lookup_v1`**, milik S1, dibuat oleh migrasi S1, dibaca S3. Polanya sama dengan ADR-0011 butir 5: selalu dengan `tenant_id`, tanpa foreign key, tanpa tulis, tanpa impor kode. Kolomnya tercatat di `systems/s3-leasing/context/schema.md` §11.
5. **Allowlist pengirim menerima `nama+tag@domain` bila `nama@domain` ada di daftar.** Ini hanya dikerjakan bila Task 0 membuktikan Gmail mempertahankan alamat plus sebagai pengirim, dan simulator memakainya untuk memberi setiap calon penyewa simulasi alamat sendiri. Berlaku untuk semua sistem dan diuji di platform.
   - **Pembaruan 12 Desember 2026: tidak dikerjakan.** Task 0 hasil B: Gmail mengganti `From` alamat plus menjadi akun biasa (`docs/plans/s3-leasing-fase-1.md` Task 0). Allowlist tetap dicocokkan persis.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Menyalin `notification-service.ts` ke S3 | Dilarang `context/rules.md` §9.6 |
| Satu tabel platform `outbound_messages` untuk semua sistem, dan memindahkan isi `s1_notifications` ke sana | Memindahkan data S1 dan pencarian thread S1 (balasan pelapor dicocokkan lewat `s1_notifications.provider_message_id`) setelah S1 lulus fase laptop, tanpa manfaat sekarang. Ditinjau saat ada pemakai ketiga |
| S3 tanpa balasan otomatis, supaya platform tidak berubah | Ditolak pemilik (ADR-0012 D3) |
| S3 mengirim dengan `From` alamat plus, bukan Reply-To | Gmail mengganti `From` yang bukan alamat terverifikasi (terbukti di Task 0, 12 Desember 2026, termasuk alamat plus akun sendiri). Reply-To adalah cara standar |
| S3 membaca `s1_properties` langsung | Dilarang ADR-0011 butir 5. Setiap perubahan tabel S1 bisa merusak S3 diam-diam |
| Menaikkan master properti ke platform sekarang | Perubahan besar pada S1 setelah fase laptopnya, demi satu pemakai tambahan. Pemicunya ada di bawah |
| Satu akun Gmail uji untuk setiap calon penyewa simulasi | Banyak akun dan sandi aplikasi yang harus dibuat pemilik. Alamat plus jauh lebih murah bila Gmail mengizinkan |

## Konsekuensi

- **Kode S1 berubah setelah S1 lulus fase laptop.** Semua tes S1 wajib lulus (`context/rules.md` §7.4). Satu gelombang email S1 pendek dijalankan lagi di mailbox sungguhan untuk membuktikan tidak ada notifikasi ganda dan threading S1 tetap sama (AC-11 S3). Tes S2 juga dijalankan, walaupun S2 tidak mengirim email.
- **Dokumen platform diperbarui saat implementasi**, bukan sekarang, karena fitur yang direncanakan tidak boleh ditulis sebagai fakta (`context/rules.md` §1.7).
- **Program email yang mengabaikan Reply-To** akan mengirim balasan calon penyewa ke alamat dasar, yang milik S1. Kasus ini masuk katalog chaos S3 dan diukur.
- **Allowlist yang diperluas** berlaku untuk S1 dan S2 juga. Risikonya kecil, karena varian plus dikendalikan pemilik alamat dasarnya.
- **Pemicu peninjauan:** S4 mengirim email ke vendor (pemakai ketiga, jadi saatnya menimbang satu tabel bersama); S4 atau klien tanpa S1 membutuhkan master properti (saatnya menaikkannya ke platform); atau view properti butuh versi kedua.
