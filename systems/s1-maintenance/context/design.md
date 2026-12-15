# Design Sistem S1 — Maintenance Request-to-Resolution

> **Status:** Draf v0.1.
> **Tanggal:** 28 Oktober 2026
> **Context induk:** `context/design.md` (event envelope, state machine platform, taksonomi error, kontrak adapter)

---

## 1. Dua Jenis Status yang Berbeda

Ini kesalahan desain paling umum pada sistem seperti ini, jadi ditulis lebih dulu.

- **Status run** (`workflow_runs.status`, platform) menjawab: *"apakah pemrosesan otomatis untuk event ini sedang berjalan, tertunda, atau gagal?"*
- **Status domain** (`s1_requests.status`, milik S1) menjawab: *"sudah sampai mana permintaan perbaikan ini secara bisnis?"*

Run bisa `COMPLETED` sementara permintaan masih `assigned` selama berhari-hari. Jangan pernah memakai satu status untuk keduanya.

### 1.1 Status domain `s1_requests`

| Status | Arti | Pemilik transisi |
|---|---|---|
| `new` | Tercatat, belum diproses | Sistem |
| `needs_info` | Data wajib kurang; balasan klarifikasi sudah dikirim | Sistem |
| `triage_ready` | Lengkap & tervalidasi, siap ditugaskan | Sistem |
| `awaiting_assignment` | Menunggu coordinator memilih vendor | Manusia |
| `assigned` | Sudah ada penanggung jawab | Manusia |
| `in_progress` | Pekerjaan sedang dilakukan | Manusia |
| `resolved` | Pekerjaan selesai, menunggu penutupan/verifikasi | Manusia |
| `closed` | Ditutup dengan catatan penyelesaian | Manusia |
| `duplicate` | Digabung ke permintaan lain | Manusia (lewat HITL) |
| `rejected` | Bukan permintaan sah (spam/bukan wewenang) | Manusia (lewat HITL) |
| `cancelled` | Dibatalkan pelapor | Manusia |

Catatan Fase 1a:

- Belum ada endpoint untuk `in_progress`. `POST /internal/requests/:id/close` menerima `assigned`, `in_progress`, atau `resolved`; dari `assigned` timeline mencatat `assigned → resolved → closed`.
- Email balasan hanya dianalisis ulang (ekstraksi, pencocokan properti, urgensi) selama permintaan masih `new` atau `needs_info`. Setelah itu balasan digabung ke `description_raw` dan dicatat di timeline, tetapi tidak menimpa kategori, properti, atau urgensi yang mungkin sudah dikoreksi manusia. **Belum ada** pemberitahuan ke coordinator untuk balasan semacam itu.

Aturan: sistem **tidak pernah** memindahkan permintaan ke `awaiting_assignment` atau setelahnya tanpa tindakan manusia. Otomasi berhenti di `triage_ready`.

### 1.2 Pemetaan run → domain

| Kejadian | Status run | Efek pada domain |
|---|---|---|
| Event diterima | `RECEIVED` | `s1_requests` dibuat dengan status `new` |
| Ekstraksi & validasi | `VALIDATING` | — |
| Data kurang (properti/unit tidak jelas) | `COMPLETED` | `needs_info`; yang ditunggu jawaban pelapor, bukan keputusan staf |
| Keyakinan rendah / kandidat duplikat | `NEEDS_HUMAN` | tetap `new` sampai manusia memutuskan |
| Lolos gerbang | `READY` → `EXECUTING` | work order dibuat; status → `triage_ready` |
| Work order + notifikasi terverifikasi | `COMPLETED` | `triage_ready` (bukan `closed`) |

## 2. Skema Ekstraksi

Objek yang harus dihasilkan dari pesan bebas:

```ts
type MaintenanceExtraction = {
  property_reference: string | null;   // nama/alamat seperti ditulis pelapor
  unit_reference: string | null;       // nomor unit/lantai
  issue_category:
    | "plumbing" | "electrical" | "hvac" | "appliance"
    | "structural" | "pest" | "safety" | "cleaning" | "other";
  description_normalized: string;      // ≤ 500 karakter, tanpa opini model
  urgency: "emergency" | "urgent" | "routine";  // usulan model, bukan keputusan
  access_notes: string | null;         // "kunci di kantor", "hanya sore"
  reporter: { name: string | null; contact: string | null; relation: "tenant" | "owner" | "staff" | "unknown" };
  media_refs: string[];
  missing_fields: string[];            // diisi validator, bukan model
  confidence: Record<string, number>;  // 0..1 per field penting
};
```

Aturan ekstraksi:

1. Field yang tidak disebut pelapor diisi `null`. **Dilarang mengarang** nilai yang masuk akal.
2. `description_normalized` mempertahankan kata-kata pelapor; model tidak menambah diagnosis.
3. `missing_fields` dihitung validator dari skema, bukan dari model.
4. Output divalidasi Zod; output cacat = kegagalan `validation`, bukan "dibersihkan".

## 3. Aturan Urgensi (Deterministik)

Model mengusulkan; aturan yang memutuskan. Aturan hanya boleh **menaikkan**, tidak menurunkan.

| Pemicu (kata kunci / kategori) | Hasil minimum |
|---|---|
| `gas`, `smell of gas`, `kebakaran`, `fire`, `asap`, `smoke` | `emergency` |
| `flood`, `banjir`, `bocor`, `leak`, `water everywhere` | `emergency` |
| `no power`, `listrik mati`, `sparks`, `percikan`, `exposed wire` | `emergency` |
| `no heat` / `no cooling` pada suhu ekstrem (bila data tersedia) | `urgent` |
| `lock`, `kunci`, `tidak bisa masuk`, `no access` | `urgent` |
| Kategori `safety` | minimal `urgent` |
| Sisanya | mengikuti usulan model, minimal `routine` |

**Definisi tingkat urgensi** (disetujui pemilik, 13 November 2026; dasar prompt `extract-v2`). Model memakai definisi ini untuk baris "Sisanya" di atas:

| Tingkat | Definisi | Contoh |
|---|---|---|
| `emergency` | Bahaya bagi orang, atau kerusakan properti yang sedang terjadi sekarang | Bau gas, api/asap, banjir, listrik padam satu unit, percikan listrik |
| `urgent` | Unit tidak bisa dipakai dengan wajar atau layanan penting mati total; perlu ditangani dalam 24 jam | Terkunci di luar, AC/pemanas mati total, air mati total |
| `routine` | Sisanya; bisa dijadwalkan normal | Keran menetes, hama, retak kosmetik, kode error perangkat |

**Batas antar tingkat** (disetujui pemilik, 13 November 2026; dasar prompt `extract-v3`). Tiga situasi membuat model ragu atau lambat di eval v2 (`docs/reports/eval-extract-v2.md`):

| Situasi | Tingkat |
|---|---|
| Air panas mati (air dingin masih ada) | `urgent` |
| Air masuk lewat atap, plafon, atau dinding, misalnya saat hujan | `urgent` |
| Air yang mengalir atau menyebar ke lantai/ruangan (banjir) | `emergency` |
| Keran atau pipa menetes dan airnya tertampung di sekitar perlengkapan itu | `routine` |
| Risiko bahaya yang **belum** terjadi ("someone could fall", pegangan tangga longgar) | `urgent` |
| Bahaya yang **sedang** terjadi (orang terluka, api, bau gas) | `emergency` |

Aturan kata kunci tetap berlaku di atas batas ini dan hanya bisa menaikkan. Contoh: email yang memuat kata `leak` atau `bocor` (sebagai kata utuh) tetap menjadi `emergency` walaupun isinya hanya bocor kecil. Satu-satunya pengecualian ada di bawah, dan daftar kata kuncinya tidak diubah tanpa persetujuan tertulis.

Definisi dan batas ini adalah kebijakan awal, bukan hasil data klien. Ditinjau bersama klien pilot pertama. Tiga label golden dataset diubah mengikuti batas ini (dataset versi 2, alasan di `label_note` tiap kasus).

Kata kunci dicocokkan terhadap **subject dan isi email** (subject email pertama, subject email yang sedang diproses, dan seluruh isi yang terkumpul). Teks yang sama dipakai untuk memeriksa apakah properti/unit hasil ekstraksi benar-benar ditulis pelapor, jadi properti yang hanya disebut di subject tetap diterima.

**Dua pengecualian sempit** (ADR-0019 butir 5, 15 Desember 2026; pemilik mendelegasikan pilihannya secara tertulis):

| Kata | Tidak dihitung darurat bila | Hasil minimum |
|---|---|---|
| `asap` | Teksnya jelas bahasa Inggris, tanpa satu pun kata penanda bahasa Indonesia, dan setiap "asap" berarti *as soon as possible* ("please fix it ASAP") | mengikuti aturan lain dan usulan model |
| `bocor` | Yang bocor hanya AC ("AC saya bocor"), tanpa tanda bahaya: listrik, kabel, percikan, air menggenang atau mengalir, plafon, pipa, atap | `urgent` |

Bila ragu, kata itu tetap darurat. Model tetap boleh menaikkan ke `emergency`. Pengecualian hanya berlaku untuk daftar bawaan, bukan untuk kata yang ditambahkan klien sendiri. Kata `leak` dan `smoke` tidak punya pengecualian.

Kata kunci dicocokkan pada teks asli **dan** teks ternormalisasi, tanpa membedakan huruf besar/kecil. Daftar kata kunci disimpan di konfigurasi tenant agar bisa ditambah tanpa mengubah kode.

Setiap kenaikan urgensi oleh aturan dicatat di `s1_request_events` dengan alasan (`rule:keyword:flood`).

## 4. Pencocokan Properti

Urutan upaya:

1. **Referensi eksplisit** — nomor unit/properti yang cocok persis dengan master → kecocokan tinggi.
2. **Alamat ternormalisasi** — normalisasi (huruf kecil, hapus tanda baca, seragamkan `st/street`, `apt/unit`) lalu cocokkan.
3. **Nama properti** — fuzzy match (Jaro-Winkler atau Levenshtein ternormalisasi) dengan ambang.
4. **Kontak pelapor** — bila nomor/email pernah terdaftar pada unit tertentu.

Aturan:

- Kecocokan di bawah ambang → `property_id = null` → permintaan masuk `needs_info` dengan pertanyaan klarifikasi. **Tidak boleh** menebak properti.
- Bila dua properti mendapat skor hampir sama, ini kasus `rule_conflict` → HITL.
- **Satu email, lebih dari satu lokasi → HITL.** Model hanya mengembalikan satu properti dan satu unit. Bila teks sumber (subject + isi) menyebut lebih dari satu gedung dari master properti, atau lebih dari satu unit, hasil pencocokan diabaikan: `property_id = null`, `conflict = true`, alasan `rule_conflict`, timeline `property_matched` dengan alasan `multiple_locations` dan daftar lokasi yang disebut. Ringkasan untuk coordinator mencantumkan semua lokasi dan meminta setiap lokasi ditangani sebagai permintaan sendiri. Pemeriksaan ini deterministik (`domain/location-mentions.ts`), bukan instruksi di prompt. Ditambahkan 13 November 2026 setelah eval v3 menunjukkan model memilih salah satu lokasi dan lokasi lain hilang tanpa jejak (`docs/reports/eval-extract-v3.md` §4).
  - Gedung dihitung dari label, alias, dan alamat ternormalisasi di master; nama yang berada di dalam nama yang lebih panjang ("Harbour View" di dalam "Harbour View Apartments") dihitung satu.
  - Unit dihitung bila ditulis dengan penanda (`unit`, `apt`, `flat`, `apartment`, `apartemen`) dan mengandung angka, atau bila sama dengan kode unit di master yang memuat huruf dan angka (misalnya `4B`). Angka polos tanpa penanda ("5 days", "error code E4") tidak dihitung.
  - Teks sumber mencakup seluruh thread (subject email pertama, subject terbaru, dan semua isi yang terkumpul). Balasan yang menyebut unit berbeda dari email pertama ("unit 12A", lalu "unit 4B") juga masuk HITL, karena itu kontradiksi yang harus dipastikan manusia.
  - Arah salahnya disengaja: lebih baik satu email satu lokasi sesekali masuk antrean manusia daripada satu lokasi hilang.
- Setiap keputusan pencocokan disimpan (kandidat + skor), bukan hanya hasil akhir.

## 5. Deteksi Duplikat

Kandidat duplikat bila **semua** terpenuhi:

1. `property_id` sama.
2. `issue_category` sama.
3. Dibuat dalam 72 jam terakhir.
4. Kemiripan `description_normalized` di atas ambang (awal: 0,72; ditinjau setelah data nyata).
5. Status permintaan pembanding bukan `closed`/`rejected`.

Perlakuan: **bukan** digabung otomatis. Permintaan baru diberi tanda `possible_duplicate` dan masuk HITL dengan dua pilihan: gabungkan atau buat terpisah. Penggabungan dicatat di `s1_duplicate_links` beserta skor dan siapa yang memutuskan.

Alasan: penggabungan otomatis yang salah lebih merugikan daripada duplikat yang terlihat.

## 6. Gerbang Triage

| Kondisi | Keputusan | Alasan HITL (platform) |
|---|---|---|
| `property_id` null | `needs_info` (balas pelapor) | — |
| Field wajib kosong (`issue_category` = `other` tanpa deskripsi) | `needs_info` | — |
| Keyakinan kategori < 0,70 | HITL | `low_confidence` |
| Keyakinan properti < 0,85 | HITL | `low_confidence` |
| Kandidat duplikat ditemukan | HITL | `possible_duplicate` |
| Urgensi `emergency` | Lanjut otomatis **dan** notifikasi langsung ke coordinator | — |
| Semua bersih | Lanjut otomatis | — |

Ambang di atas adalah **nilai awal**; ditinjau setelah 100 permintaan nyata dan disimpan di konfigurasi, bukan di kode.

**Keputusan manusia tidak boleh meninggalkan permintaan tanpa properti** (ditambahkan 15 November 2026, dari uji mailbox sungguhan). Setelah HITL, langkah berikutnya adalah work order, dan work order tanpa lokasi tidak bisa dikerjakan. Karena itu `approve` dan `edit` ditolak bila permintaan tidak punya `property_id` dan keputusan tidak memilihnya; `reject` dan merge ke duplikat tetap boleh. Dijaga di dua lapis: di tepi HTTP (`http/actions.ts`, 400 `property_required`, task tetap terbuka) dan di `resolve_decision` (keputusan dari jalur lain menjadi `rule_conflict` baru untuk manusia, tanpa work order).

**15 Desember 2026, `extract-v4` (23 kasus):** masalah kunci dan pintu berkategori `other`, ditulis di prompt. Kategori 0,957 dan keempat kasus kunci benar dengan keyakinan 0,9; ambang 0,70 tetap. Rincian: `docs/reports/eval-extract-v4.md`.

**Tinjauan 14 November 2026 (T-B3, 20 kasus sintetis, `extract-v3`, DeepSeek-V4.1-Flash, `temperature 0`):** ambang kategori 0,70 dan properti 0,85 **tetap**. Data mendukung rentang kategori 0,61–0,85 tanpa menambah beban antrean; di bawah itu kesalahan `locked-out` (keyakinan 0,6) lolos, di atas itu jawaban benar ikut masuk antrean. Keyakinan model tidak terkalibrasi: jawaban salah `heater-error` berkeyakinan 0,9, jadi ambang hanya menangkap sebagian kesalahan. Ambang duplikat (0,72) dan selisih konflik (0,05) belum bisa diuji karena golden dataset tidak berisi duplikat. Rincian: `docs/reports/eval-extract-v3.md` §7.

## 7. Notifikasi

| Template | Penerima | Isi wajib | Aturan |
|---|---|---|---|
| `request_ack` | Pelapor | Nomor referensi, ringkasan masalah, kategori, ekspektasi waktu | Dikirim sekali; idempoten per `request_id` + `template_key` |
| `needs_info` | Pelapor | Pertanyaan spesifik untuk field yang kurang | Maksimal 2 kali per permintaan |
| `coordinator_alert` | Coordinator | Ringkasan + alasan eskalasi + tautan ke antrean | Satu per kejadian, bukan per pesan |
| `emergency_alert` | Coordinator + property manager | Properti, unit, masalah, waktu | Segera, tanpa menunggu triage selesai |

Aturan: isi pesan berasal dari template + data terstruktur. **Model tidak menulis pesan keluar.** Bahasa mengikuti `tenants.locale`.

`emergency_alert` dikirim oleh langkah `alert_emergency`, tepat setelah urgensi diputuskan dan **sebelum** pemeriksaan duplikat, gate, dan keputusan manusia. Permintaan darurat yang berakhir di `needs_info` atau menunggu HITL tetap memicu alert. Penerima: coordinator (`coordinator_emails`, atau `COORDINATOR_EMAILS` bila kosong) ditambah `property_manager_emails` di `tenant_systems.config`. Keterbatasan: alert baru bisa dikirim setelah ekstraksi pertama berhasil; bila ekstraksi gagal, jaring pengamannya adalah alert `emergency_unanswered`.

Catatan fase 1a: **tidak ada template `status_update`.** "Pembaruan status" berarti timeline internal dan akses coordinator, bukan email ke pelapor setiap kali status berubah. Menambah template kelima adalah perubahan design, bukan tambahan diam-diam. Konsekuensinya dicatat sebagai Q5 di `prd.md` §9: pelapor yang menjawab `needs_info` tidak menerima konfirmasi kedua.

## 8. Integrasi PMS

| Mode | Perilaku |
|---|---|
| **Tanpa akses tulis** (fase 1 default) | Work order disimpan di `s1_work_orders`; ekspor CSV tersedia; coordinator menyalin manual bila perlu |
| **Akses tulis tersedia** | Adapter menulis work order dengan `idempotency_key = s1:<request_id>`; hasil dicatat di `external_object_map`; dibaca balik untuk verifikasi |

Jika penulisan PMS gagal: work order lokal tetap sah (sumber kebenaran), kegagalan dicatat, coordinator diberi tahu. Jangan pernah membatalkan permintaan karena PMS menolak.

## 9. Penanganan Kegagalan per Langkah

| Langkah | Kegagalan umum | Perlakuan |
|---|---|---|
| Intake | Signature salah | Tolak dengan 401, catat, jangan buat run |
| Intake | Duplikat `external_id` | Kembalikan 200 tanpa membuat run baru |
| Ekstraksi | LLM timeout / 5xx | `RETRY_SCHEDULED`: 30 detik, 1, 2, 5, 10 menit, lalu DLQ (ADR-0019) |
| Ekstraksi | Output tidak valid skema | Satu percobaan perbaikan, lalu HITL `low_confidence` |
| Pencocokan properti | Master properti kosong | Hentikan alur, alert, jangan tebak |
| Notifikasi | Provider menolak (nomor tidak valid) | Catat `undeliverable`, jangan retry tanpa batas |
| Notifikasi | Email memantul setelah diterima server | Baris yang sama menjadi `undeliverable`, linimasa mencatat `email_bounced`, alert `s1_office_unreachable` atau `s1_reporter_unreachable` (ADR-0019) |
| Work order | PMS 4xx | Simpan lokal, catat, lanjut (bukan kegagalan total) |
| Work order | PMS 5xx | Retry `transient`, lalu DLQ |

## 10. Observability Sistem Ini

Metrik minimum: `s1_requests_total` (per status), `s1_triage_auto_ratio`, `s1_hitl_open`, `s1_duplicate_candidates`, `s1_first_response_seconds` (histogram), `s1_llm_cost_usd`.

Alert yang wajib: (a) master properti kosong, (b) antrean HITL > 10 dan tertua > 4 jam, (c) kegagalan notifikasi > 5% dalam 1 jam, (d) permintaan `emergency` tanpa balasan dalam 5 menit. Ditambah alert platform: `dlq_unresolved` (ada run gagal permanen yang belum di-replay atau diselesaikan), `worker_stale`, dan sejak 19 November 2026 `hitl_expired` (tugas antrean kedaluwarsa 24 jam tanpa keputusan; run-nya dibuka ulang dengan `npm run hitl -- reopen`). Sebelumnya cabang `hitl_task_expired` di `resolve_decision` tidak pernah terjangkau dan tidak ada yang memberi tahu.

## 11. Pengujian

| Jenis | Kasus wajib |
|---|---|
| Unit | Aturan urgensi (semua baris tabel §3), derivasi kunci idempoten, kalkulasi skor duplikat |
| Kontrak | Fixture payload WhatsApp nyata (tanpa PII), email multipart |
| Integrasi | Alur penuh dengan Postgres sungguhan dan LLM disimulasikan |
| Idempotensi | Event yang sama 5×; notifikasi yang sama 3× |
| Kegagalan | LLM mati di tengah alur; PMS menolak tulis; master properti kosong |
| Evaluasi | Golden dataset 20 pesan nyata (anonim) dengan kategori & urgensi yang benar |

Golden dataset dibuat **sebelum** prompt final, bukan sesudah.

## 12. Keputusan Terbuka

| # | Pertanyaan | Status fase 1a | Pemicu peninjauan |
|---|---|---|---|
| D1 | Nilai ambang keyakinan final | Nilai awal: kategori 0,70; properti 0,85; selisih konflik 0,05. Disimpan di config tenant | 100 permintaan nyata |
| D2 | Ambang kemiripan duplikat | 0,72 dalam jendela 72 jam | 50 kandidat duplikat |
| D3 | Apakah `needs_info` mengirim ulang pertanyaan otomatis setelah 24 jam | Tidak; balasan pelapor yang memicu pemrosesan ulang | Kebiasaan pelapor klien |
| D4 | Batas maksimum pesan keluar per permintaan | Empat template, satu kiriman per template per penerima (unique constraint) | Kebijakan anti-spam klien |

## 13. Rujukan

- Ruang lingkup: `prd.md`
- Komponen & dependensi: `architecture.md`
- Aturan wajib: `rules.md`
- Tabel & kolom: `schema.md`
- Platform: `../../context/design.md` §3–§6
