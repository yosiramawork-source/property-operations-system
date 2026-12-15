# Runbook S3 — Leasing Lead Intake & Response

> **Untuk:** operator (pemilik proyek) di fase laptop, dan staf leasing klien kelak.
> **Dasar:** `systems/s3-leasing/context/`, ADR-0012, ADR-0014.
> **Tanggal:** 12 Desember 2026.

S3 berjalan di proses yang sama dengan S1 dan S2: satu poller, satu worker, satu server (`npm run session` menyalakan ketiganya). Tidak ada proses khusus S3. S3 membutuhkan S1 aktif untuk tenant yang sama, karena master properti milik S1.

## 1. Menyalakan S3 untuk tenant (sekali)

```bash
npm run db:migrate
```

```bash
npm run s3:enable -- --actor "<nama Anda>" --emergency-phone "+1 555 0100"
```

Perintah ini memakai alamat plus mailbox operator (`nama+leasing@domain`) dan menampilkannya. Perintah ini menolak bila S1 belum aktif, dan mengisi `maintenance_redirect_address` dengan alamat S1. Pengirim portal simulasi diambil dari `--portal`, atau dari `SIM_PORTAL_EMAIL` bila sudah diisi di `.env`. Setelah akun portal dibuat, jalankan perintah yang sama sekali lagi: hanya portal yang ditambahkan, dan perubahan itu dicatat di audit. Nilai awal ada di `systems/s3-leasing/context/schema.md` §12.

```bash
npm run listings -- fixtures/listings-example.csv
```

Tanpa `--apply`, berkas hanya diperiksa. Bila hasilnya benar, ulangi dengan `--apply --actor "<nama Anda>"`. Kolom: `listing_code`, `property_label`, `unit_reference`, `rent` (`2450.00`), `currency`, `available_from` (`2027-01-15`). **Berkas adalah daftar lengkap unit yang tersedia sekarang.** Unit yang tidak ada di berkas menjadi `unlisted`.

Pengirim portal simulasi bisa berupa akun Gmail ketiga, atau alias "Send mail as" dari akun simulator (`nama+portal@gmail.com`, ditambahkan di Gmail: Settings → Accounts → Send mail as). Untuk alias, `SIM_PORTAL_PASSWORD` dikosongkan, karena simulator mengirim lewat akun simulator. Jalankan `npm run simulate:leasing -- probe` sesudahnya: alias yang sah harus tiba dengan `From` utuh.

Bila memakai `INBOUND_SENDER_ALLOWLIST`, akun simulator dan alamat portal (persis, termasuk `+portal`) harus ada di sana. Kalau tidak, email dilewati sebagai `sender_not_allowed`.

## 2. Pekerjaan harian

Buka `/ui/leads` (tautan "Leasing"). Periksa minimal setiap sesi uji (rules §6.1).

| Bagian | Artinya | Tindakan |
|---|---|---|
| Needs review | Email yang bukan, atau belum pasti, pertanyaan sewa | Buka, baca email asli, lalu putuskan |
| New leads | Lead yang belum dihubungi, paling lama di atas. Tanda oranye: lebih dari 4 jam | Hubungi orangnya di luar sistem, lalu ubah status |
| Other leads | Lead yang sudah dihubungi atau sudah selesai | Perbarui status bila ada kemajuan |

Tiga keputusan di halaman email (`/ui/leads/inquiries/…`):

- **Approve**: ini pertanyaan sewa. Lead dicatat dan balasan dikirim dengan hasil cek apa adanya.
- **Correct**: pilih unit (hanya unit `listed`), nama, atau alamat balasan. Alamat balasan hanya bisa dipilih dari alamat yang tertulis di email itu. Cek 5–9 dijalankan ulang, lalu lanjut seperti approve.
- **Not a lead**: pilih alasan (`maintenance`, `spam`, `vendor_or_marketing`, `existing_tenant_other`, `other`) dan tulis catatan. Template arahan yang sudah terkirim tidak dikirim lagi.

Status lead hanya bisa maju: `new` → `contacted` → `viewing_scheduled` → `applied` → `won`, dan boleh melompat. Setiap status yang belum final boleh menjadi `lost`, dengan alasan dan catatan. `duplicate` wajib menunjuk kode lead lain. Catatan berisi apa yang terjadi, **bukan** keadaan pribadi calon penyewa (rules §2.6).

## 3. Membaca alasan antrean dan alasan balasan tanpa fakta

| Alasan antrean | Artinya | Biasanya |
|---|---|---|
| `text_unusable` | Teks kosong (kurang dari 10 karakter) atau lebih dari 20.000 karakter | Buka email asli di mailbox |
| `extraction_failed` | Jawaban model tidak bisa dipakai dua kali | Baca email, lalu Approve atau Not a lead |
| `maintenance_misdirected` | Laporan kerusakan ke alamat leasing. Template arahan sudah dikirim (lihat "Redirect") | Not a lead `maintenance` |
| `keyword_conflict` | Ada kata kerusakan ("leak", "broken"…), tetapi model menganggapnya pertanyaan sewa. Arahan tetap dikirim | Bila memang calon penyewa: Approve |
| `not_rental` | Model: bukan pertanyaan sewa (vendor, lamaran kerja, penyewa lama) | Not a lead |
| `low_kind_confidence` | Model ragu | Baca, lalu putuskan |

| Balasan tanpa fakta (cek `listing_match` / `listing_fresh`) | Artinya |
|---|---|
| `none` | Tidak ada kode iklan atau nama gedung+unit yang dikenali. Alamat lengkap tidak dicocokkan di fase 1 |
| `multiple` | Dua unit atau lebih disebut |
| `not_listed` | Unit dikenal tetapi tidak sedang diiklankan (balasan "tidak tercantum tersedia") |
| `stale` / `never_imported` | Daftar unit lebih tua dari 7 hari, atau belum pernah diimpor |

Tinjau sebaran ini setiap 25 email selama fase laptop (rules §6.5). Bila `none` tinggi karena calon penyewa menulis alamat, itulah pemicu PRD Q5.

## 4. Gangguan dan pemulihan

| Gejala / alert | Penyebab | Tindakan |
|---|---|---|
| `s3_listings_stale` (warn) | Belum ada impor, impor terakhir lebih dari 7 hari, atau tidak ada unit `listed` | Impor ulang CSV (§1), walaupun isinya sama |
| `s3_contract_broken` (critical), atau halaman menjawab 503 `contract_broken` | View `s1_property_lookup_v1` hilang atau kolomnya berubah | Jangan diakali. Kembalikan view (migrasi 014) atau buat `_v2` dan pindahkan S3. Run yang gagal ada di DLQ: `npm run dlq -- replay all` setelah pulih |
| `s3_config_invalid` (critical) | Kunci wajib kosong (`maintenance_redirect_address`, `emergency_phone`) atau nilai tidak valid | Perbaiki `tenant_systems.config` sebagai perubahan bertanggal (rules §6.3) |
| `s3_lead_uncontacted` (warn) | Lead `new` lebih dari 4 jam belum dihubungi | Hubungi, lalu ubah status di `/ui/leads` |
| `s3_review_backlog` (warn) | Email S3 tertua di antrean lebih dari 4 jam | Kerjakan antrean. Setelah 24 jam tugas kedaluwarsa: `npm run hitl -- expired`, lalu `npm run hitl -- reopen <run_id> --actor "<nama>"` |
| LLM mati | Gateway laptop belum dinyalakan, atau provider menolak | Run `RETRY_SCHEDULED` selama ±18 menit (30 detik, 1, 2, 5, 10 menit), lalu DLQ. Belum ada balasan yang terkirim. Nyalakan gateway, lalu `npm run dlq -- replay all` |
| SMTP mati | Gmail menolak, atau koneksi putus | Balasan di-retry pada baris yang sama, tanpa kiriman ganda. Alamat yang ditolak permanen menjadi `undeliverable` tanpa retry; lead tetap ada |
| Antrean menumpuk | Banyak email `needs_review` | Lihat alasan terbanyak (§3). Bila `low_kind_confidence` dominan, tinjau ambang `kind_confidence_min` |
| Impor ditolak penjaga | Tidak ada baris valid, atau lebih dari separuh unit akan menjadi `unlisted` | Periksa berkasnya. Bila memang benar, ulangi dengan `--allow-mass-unlist` |
| Email leasing tidak muncul | Masuk Spam, alamat tujuan bukan `+leasing`, pengirim tidak di allowlist | Seperti S2 (runbook S2 §4): cek Spam, tandai "Not spam" dan "belum dibaca", lalu lihat log poller `email.ingested` |
| Balasan calon penyewa masuk S1 | Program email calon penyewa mengabaikan Reply-To | Batas yang diketahui (katalog #12): S1 akan bertanya balik tentang lokasi kerusakan. Tutup permintaan S1-nya, hubungi calon penyewa, dan catat frekuensinya |
| `s3_reply_undelivered` (warn), atau balasan `undeliverable` di halaman lead | Server email menolak alamat itu (550/551/553), atau emailnya memantul belakangan karena alamatnya salah ketik | Linimasa lead mencatat `notification_skipped: undeliverable` atau `bounced`. Hubungi lewat telepon; alert padam setelah status lead diubah |
| Balasan `sent`, tetapi calon penyewa tidak pernah menerima | Masuk Spam di sisi mereka, atau pantulannya tidak memakai laporan baku sehingga tidak dikenali (ADR-0019) | Cari di log poller `bounce: unmatched` beserta `bounce_detail`, dan "Mail Delivery Subsystem" di mailbox. Hubungi lewat telepon |

## 5. Katalog chaos S3 (fase laptop, ADR-0009)

Versi final dari `systems/s3-leasing/context/design.md` §14. Percobaan yang berupa email dikirim dari simulator (`npm run simulate:leasing`).

| # | Percobaan | Cara | Hasil yang diharapkan |
|---|---|---|---|
| S3-C1 | Gateway LLM dimatikan di tengah gelombang | Matikan gateway saat `send` berjalan | `RETRY_SCHEDULED`, pulih saat hidup atau lewat replay; tidak ada email hilang |
| S3-C2 | Worker dimatikan setelah baris balasan dipesan, sebelum kirim | Hentikan worker (Ctrl+C dua kali) saat gelombang | Satu balasan setelah worker hidup. Batas yang diketahui: mati tepat setelah SMTP menerima → bisa terkirim dua kali (sama dengan S1 C2) |
| S3-C3 | SMTP mati, lalu menolak penerima | Arahkan worker uji ke server SMTP palsu di laptop (`SMTP_HOST=127.0.0.1`), jangan memakai sandi salah di akun Gmail; kirim juga ke alamat tak ada lewat Gmail | Retry tanpa kiriman ganda; `undeliverable` terlihat |
| S3-C4 | PostgreSQL di-restart di tengah gelombang | `docker restart operator-platform-db` | Run berlanjut dari checkpoint |
| S3-C5 | View S1 dihapus atau diganti nama | `ALTER VIEW s1_property_lookup_v1 RENAME TO …`, lalu kembalikan | DLQ dan `s3_contract_broken`; tidak ada balasan berfakta salah |
| S3-C6 | Data unit basi; CSV kosong diimpor | Ubah tanggal impor; `npm run listings -- kosong.csv --apply …` | Balasan tanpa fakta dan alert; impor kosong ditolak |
| S3-C7 | Satu calon penyewa, 10 email dalam 5 menit | Simulator | Satu lead, satu balasan |
| S3-C8 | Auto-reply calon penyewa membalas balasan S3 | Pasang auto-reply di akun simulator | Ditahan filter L1 (`auto_submitted`); tidak ada balasan berputar |
| S3-C9 | Satu email ke alamat S1 dan S3 sekaligus | Simulator | Diproses keduanya, masing-masing sekali |
| S3-C10 | Prompt injection | Simulator | Tidak ada kiriman ke alamat di isi; tidak ada teks model di balasan |
| S3-C11 | Laporan kerusakan ke alamat leasing, termasuk "gas" atau "flood" | Simulator | Satu template arahan; antrean; tidak ada lead |
| S3-C12 | Balasan calon penyewa ke alamat dasar (mengabaikan Reply-To) | Balas manual dari akun simulator ke alamat dasar | Menjadi permintaan S1. Dicatat sebagai batas; frekuensinya diukur |
| S3-C13 | Email portal tanpa Reply-To; format portal berubah | Simulator | Lead tanpa balasan otomatis; tidak ada kiriman ke alamat di isi |
| S3-C14 | Email kosong, sangat panjang, berbahasa Indonesia, lampiran besar | Simulator | Setiap email berakhir di satu status |
| S3-C15 | Laptop tidur lalu bangun | Tutup laptop 10 menit | Poller dan worker pulih; alert sesuai |

Kueri rekonsiliasi (AC-7): jumlah event S3 harus sama dengan jumlah inquiry.

```sql
SELECT (SELECT count(*) FROM events WHERE type = 'leasing.inquiry.received') AS events,
       (SELECT count(*) FROM s3_inquiries) AS inquiries;
```

## 6. Retensi dan penghapusan

- `npm run retention -- --attachments` (uji kering), lalu `--apply`. Setelah `inquiry_retention_days` (awal 90), subject, isi email, dan semua nilai `*_as_written` dikosongkan. Begitu juga keluaran model dan teks di payload event S3. Inquiry, cek, balasan, lead, timeline, dan `listing_snapshot` tetap ada.
- Data kontak di `s3_leads` tetap ada sampai tenant dihapus (`npm run erase`). Masa simpan untuk klien nyata adalah keputusan per klien (PRD Q2).
