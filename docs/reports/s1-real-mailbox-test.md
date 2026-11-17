# Laporan Uji Mailbox Sungguhan — S1 (15 November 2026)

> **Konteks:** langkah 2 menuju pilot. Sistem dijalankan di laptop (`poll-email.ts`, `worker.ts`, `serve.ts`) dengan `MAIL_MODE=imap` terhadap **akun Gmail uji khusus**. Pelapor adalah pemilik proyek, mengirim dari email pribadinya. Model: DeepSeek-V4.1-Flash lewat gateway lokal.
> **Hasil:** alur email nyata bekerja dari ujung ke ujung. Dua bug yang tidak tertangkap 194 tes ditemukan dan diperbaiki (migrasi 009, penjaga properti pada keputusan). 198 tes lulus setelahnya.

---

## 1. Setup

- Akun Gmail uji dengan Verifikasi 2 Langkah dan app password, diketik pemilik langsung di `.env`. Sandi tidak pernah masuk chat atau repo.
- `INTERNAL_API_TOKEN` contoh diganti nilai acak, karena `MAIL_MODE=imap` menolak berjalan dengan nilai contoh.
- Tenant pengembangan: alamat Gmail uji ditambahkan ke `inbound_addresses`; `coordinator_emails` dan `OPS_ALERT_EMAILS` diarahkan ke alamat yang sama, supaya tidak ada email ke orang lain.
- Uji login (script hanya-baca): IMAP ok, SMTP ok. 9 notifikasi bawaan Google yang belum dibaca ditandai sudah dibaca, karena poller hanya mengambil email **belum dibaca**.

## 2. Jalannya uji

| Waktu (UTC) | Kejadian | Hasil |
|---|---|---|
| 17:37 | Pelapor mengirim "ada tikus di bawah kasur" tanpa subjek | Diambil IMAP pada tick berikutnya |
| 17:38 | Ekstraksi (1,5 s) → kategori `pest`, urgensi `routine`, tanpa properti | `needs_info`; **balasan "A few details we still need" terkirim 5 detik** setelah email masuk |
| 17:55 | Pelapor membalas "harbor view apartement unit 48" | **Tersambung ke MR-2026-0006** (`email_followup`), tidak membuat permintaan baru |
| 17:55–17:59 | Gateway LLM di laptop mati | 3 retry (30/60/120 s) lalu **DLQ**; email tidak hilang |
| 17:59 | `alerts.ts --notify` | Email **CRITICAL dlq_unresolved** sampai di inbox Gmail uji |
| 18:10 | Gateway hidup lagi, run diproses ulang (runbook §4.6) | Ekstraksi ok; unit "48" tidak ada, nama gedung salah eja → skor 0,6 di tiga unit → **sistem tidak menebak**, masuk HITL |
| 18:10 | `alerts.ts --notify` | Email **resolved** sampai |
| 18:37 | Keputusan coordinator lewat `/ui` (token pribadi "Yosi") | `triage_ready`, work order dibuat, **email "We received your maintenance request" terkirim** |

## 3. Bug yang ditemukan dan diperbaiki

**1. Keputusan dari balasan tidak terhubung ke permintaannya.** Task HITL dibuat oleh run *balasan*, sedangkan semua query mencocokkan `hitl_tasks.run_id` dengan `s1_requests.run_id` (run *pertama*). Akibatnya antrean menampilkan "no request", halaman detail tidak menampilkan form keputusan, dan tombol keputusan menjawab 404. API JSON `/internal/hitl` punya bug yang sama sejak fase 1a.
Perbaikan: view `s1_run_requests` (migrasi 009) yang memetakan run pertama **dan** run balasan (dari output langkah `prepare`/`merge_followup`) ke permintaannya. Keempat query memakainya. Tes: alur balasan → task di run balasan → tertaut di antrean, API, dan halaman, lalu bisa diputuskan.

**2. Keputusan tanpa properti diloloskan.** Keputusan "Apply my changes" yang mengubah kategori dan urgensi tetapi **tidak memilih properti** membuat permintaan `triage_ready` dan **work order tanpa lokasi**. Dua tes lama justru mengunci perilaku ini (approve pada konflik properti → work order).
Perbaikan: dua lapis, dicatat di `design.md` §6. Di HTTP, `approve`/`edit` tanpa properti ditolak (400 `property_required`, task tetap terbuka). Di `resolve_decision`, keputusan dari jalur lain menjadi `rule_conflict` baru untuk manusia, tanpa work order. `reject` dan merge tetap boleh. Kedua tes lama diubah dengan alasan tertulis; 4 tes baru.

MR-2026-0006 sendiri diputuskan **sebelum** perbaikan 2, jadi ia tetap `triage_ready` dengan work order tanpa properti. Itu data uji di database pengembangan, bukan data klien.

## 4. Temuan yang belum diperbaiki

| Temuan | Dampak | Usulan |
|---|---|---|
| Kepala kutipan berbahasa Indonesia ("Pada Sen, 16 Nov 2026, 00.38, … menulis:") tidak dibuang dari balasan | Teks permintaan berisi satu baris sampah; isi kutipan sendiri sudah dibuang | Tambah pola bahasa lain di `stripQuotedReply` |
| `unit_exact` memberi skor 1,0 di **setiap** gedung yang punya unit itu, walaupun nama gedung disebut | Klien dengan banyak gedung ber-unit sama ("4B") mendapat lebih banyak HITL; aman, tapi menambah beban | Utamakan gedung yang labelnya cocok bila unit sama di beberapa gedung |
| Poller hanya mengambil email **belum dibaca** | Bila staf klien membuka mailbox lewat Gmail sebelum poller mengambilnya, permintaan terlewat | Syarat pilot: mailbox khusus sistem, tidak dibaca orang (checklist B1); pertimbangkan pelacakan UID per mailbox |
| Notifikasi otomatis dari Google/penyedia ke alamat masuk akan diperlakukan sebagai permintaan | Balasan otomatis ke alamat `no-reply` | 17 November: `INBOUND_SENDER_ALLOWLIST` (opsional) membatasi pengirim untuk pilot simulasi. Untuk klien sungguhan tetap pertimbangkan filter L1 untuk pengirim `no-reply` |
| Gateway LLM di laptop menjadi titik gagal tunggal | Terbukti mati di tengah uji | Sudah tercatat di ADR-0007: di server, gateway ikut dipasang atau API provider dipakai langsung |

**Ditemukan 16 November oleh alert sendiri:** `coordinator_emails` diarahkan ke alamat sistem (keputusan setup §1, supaya tidak ada email ke orang lain). Notifier menolak mengirim ke alamatnya sendiri (pencegah loop), sehingga langkah `notify` MR-2026-0006 gagal permanen dan masuk DLQ setelah email konfirmasi terkirim. Sesi berikutnya langsung melaporkan `dlq_unresolved` lewat email. Diperbaiki dengan alias `+coordinator` pada akun uji yang sama lalu run diproses ulang: COMPLETED, konfirmasi tidak terkirim dua kali. Ditambahkan pemeriksaan di awal: `npm run tenant` menolak coordinator yang sama dengan `SELF_ADDRESSES`, dan `npm run session` memperingatkannya.

## 5. Dampak pada checklist go-live

Diperbarui di `docs/runbooks/s1-go-live-checklist.md`: B1, B3, B4, dan F2 sekarang punya bukti dari mailbox Gmail sungguhan (akun uji, di laptop). Kolom "di server" tetap kosong sampai VPS ada.
