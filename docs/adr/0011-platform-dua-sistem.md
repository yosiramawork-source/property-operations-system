# ADR-0011 — Platform untuk dua sistem: alamat masuk per sistem, satu router email, kontrak baca antar sistem

- **Status:** Diterima (18 November 2026), bersama ruang lingkup S2. Turunan teknis dari keputusan D1 dan D3 di ADR-0010. Butir 1–4 diimplementasi 19 November 2026 (Task 1 rencana S2, migrasi 011); butir 5 (view `s1_work_order_lookup_v1`, migrasi 012) dan 6 (navigasi `/ui` per sistem) menyusul hari yang sama. Diperluas oleh ADR-0014 (11 Desember 2026) untuk sistem ketiga dan ADR-0017 (13 Desember 2026) untuk sistem keempat.
- **Tanggal:** 18 November 2026
- **Mengubah:** `context/architecture.md` §5–§6 (cara sistem berdiri di atas platform), `context/design.md` §3.2 (`TenantContext.systemKey` tidak lagi satu nilai), ADR-0003 (satu mailbox kini bisa melayani lebih dari satu sistem)

## Konteks

Platform dirancang untuk banyak sistem (`context/architecture.md` §2), tetapi baru dipakai satu sistem. Kode saat ini masih mengikat S1 di beberapa tempat:

| Tempat | Keadaan sekarang |
|---|---|
| `src/platform/config.ts` | `SYSTEM_KEY = 's1-maintenance'`: platform mengenal satu sistem tertentu, padahal platform dilarang mengimpor sistem |
| `scripts/poll-email.ts` | Memanggil `ingestBatch` milik S1 langsung |
| `scripts/worker.ts` | Hanya memuat `PIPELINES` S1 |
| `scripts/serve.ts` | Hanya memasang rute dan halaman S1 |
| `tenants.settings.inbound_addresses` | Alamat masuk disimpan di level tenant. `resolveTenantByInboundAddress` mencocokkan alamat dengan tenant yang punya sistem aktif. Begitu S1 dan S2 sama-sama aktif, alamat S1 juga dianggap milik S2 |
| `src/systems/s1-maintenance/steps/ingest-email.ts` | Menulis lampiran ke disk; S2 butuh hal yang sama |

ADR-0010 D1 memilih satu mailbox dengan alamat plus untuk S2, dan D3 mengharuskan S2 membaca work order S1. `context/rules.md` §9.5 melarang abstraksi bersama sebelum ada dua pemakai nyata, dan §9.6 melarang menyalin kode satu sistem ke sistem lain. S2 adalah pemakai kedua itu.

## Keputusan

1. **Alamat masuk milik (tenant, sistem), bukan milik tenant.** Alamat disimpan di `tenant_systems.config.inbound_addresses`. Satu alamat tepat milik satu pasangan (tenant, sistem); alamat yang muncul di dua tempat adalah error konfigurasi yang menghentikan pemrosesan email, bukan tebakan (sama dengan perilaku sekarang untuk dua tenant). Migrasi platform memindahkan alamat S1 yang sudah ada dari `tenants.settings`.
2. **Satu poller, satu router email.** Poller tetap satu koneksi IMAP. Setiap email diteruskan ke fungsi ingest sistem pemilik alamat tujuannya, lewat daftar handler per sistem di platform. Bila alamat beberapa sistem muncul di satu email, email diteruskan ke setiap sistem itu, masing-masing dideduplikasi sendiri, dan kejadiannya dicatat di log. Email ditandai `\Seen` hanya setelah semua sistem tujuan selesai meng-ingest-nya (aturan ADR-0003 tetap). Email tanpa alamat yang dikenal tetap belum dibaca, seperti sekarang.
3. **Worker dan server memuat semua sistem yang terdaftar.** Daftar pipeline dan rute disusun dari satu registry sistem. `SYSTEM_KEY` pindah ke kode S1, dan platform tidak menyebut nama sistem mana pun.
4. **Penyimpanan lampiran naik ke platform.** Satu fungsi menyimpan berkas berdasarkan checksum dengan batas `MAX_ATTACHMENT_BYTES`, dan dipakai ingest S1 dan S2.
5. **Kontrak baca antar sistem lewat view berversi.** Sistem yang menyediakan data membuat view `<sistem>_<nama>_v<n>` di migrasinya sendiri. Sistem pembaca hanya membaca view itu, selalu dengan `tenant_id`, tanpa foreign key ke tabel sistem lain, tanpa menulis, dan tanpa mengimpor kode sistem lain. Perubahan bentuk = versi baru; versi lama tetap ada sampai pembacanya pindah. Kontrak pertama: `s1_work_order_lookup_v1` (`systems/s2-invoices/context/schema.md` §10).
6. **Halaman `/ui` berbagi login dan layout.** Setiap sistem memasang halamannya sendiri; layout platform menampilkan navigasi ke sistem yang aktif.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Mailbox dan poller kedua khusus S2 | Keputusan D1; menggandakan proses dan kredensial untuk satu laptop. Router alamat tetap bisa melayani mailbox terpisah kelak |
| Biarkan alamat di level tenant, tambahkan pengecualian untuk S2 | Dua tempat menyimpan aturan yang sama; ambiguitas alamat S1 tetap ada |
| S2 membaca tabel `s1_*` langsung | Setiap perubahan tabel S1 bisa merusak S2 diam-diam; tidak ada satu titik kontrak untuk diuji |
| S2 mengimpor fungsi dari `src/systems/s1-maintenance/` | Dua sistem saling terikat di kode; melanggar arah dependensi `Sistem → Platform` |
| Foreign key dari `s2_*` ke `s1_work_orders` | Mengikat S2 ke bentuk tabel S1; integritas cukup dijaga saat pencocokan dan lewat `wo_snapshot` |
| Menyalin kode penyimpanan lampiran ke S2 | Dilarang `context/rules.md` §9.6 |
| Satu proses worker per sistem | Dua proses untuk volume puluhan email per hari; klaim run sudah aman untuk banyak worker (ADR-0004) |
| Event bus antar sistem (S1 mengirim event "work order selesai") | Lebih banyak bagian bergerak daripada satu view baca untuk kebutuhan fase 1 |

## Konsekuensi

- **Kode S1 berubah setelah S1 lulus sebagian besar uji ketahanannya.** Semua tes S1 wajib lulus setelah perubahan (`context/rules.md` §7.4), dan satu gelombang S1 pendek dijalankan lagi di mailbox sungguhan untuk membuktikan perilakunya tidak berubah (AC-11 S2). Perubahan ini dikerjakan **setelah** run kontinu 24 jam S1 selesai.
- **Migrasi data konfigurasi:** alamat S1 pindah tempat. Migrasi harus bisa dijalankan berulang dan diuji terhadap database dev yang berisi data run 24 jam.
- **`TenantContext.systemKey` menjadi string bebas** yang diisi dari registry, bukan satu nilai tetap di tipe (`context/design.md` §3.2 diperbarui pada pekerjaan yang sama).
- **Aturan baru yang tertulis:** sistem tidak mengimpor kode sistem lain; data sistem lain hanya dibaca lewat view berversi.
- **Email dengan alamat dua sistem diproses dua kali,** masing-masing oleh sistemnya. Contoh: invoice yang dikirim ke alamat invoice **dan** alamat maintenance sekaligus juga menjadi permintaan S1, yang lalu bisa membalas vendor dengan pertanyaan klarifikasi. Kasus ini masuk katalog chaos S2 dan diputuskan ulang bila mengganggu. Yang dipakai untuk memilah hanya alamat di kolom To, sama seperti S1 sebelumnya; alamat di Cc tidak membuat email masuk ke sistem mana pun (dicatat saat implementasi, 19 November 2026).
- **Pemicu peninjauan:** sistem ketiga ditambahkan; klien nyata membutuhkan mailbox terpisah; atau view kontrak butuh versi kedua.
