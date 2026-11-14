# ADR-0008 — Halaman operator untuk HITL (menggantikan sebagian ADR-0005)

- **Status:** Diterima
- **Tanggal:** 14 November 2026
- **Menggantikan:** bagian "tanpa UI" dari ADR-0005. API JSON internal tetap ada.
- **Task:** T-E1 di `docs/plans/s1-hardening-to-pilot.md`

## Konteks

ADR-0005 memilih HTTP JSON + `curl` untuk coordinator, dan menyebut pemicunya sendiri: "coordinator yang tidak nyaman dengan `curl` akan meminta UI pada minggu pertama". Rencana pilot (T-E1) dan checklist go-live menuntut coordinator klien bisa menyelesaikan satu permintaan dari antrean sampai `closed` tanpa bantuan pemilik. Dengan `curl`, itu tidak realistis.

Sejak ADR-0005 ditulis, identitas per operator sudah ada (token per orang, ADR di D1), jadi alasan "token tunggal, tidak ada pemisahan peran" tidak berlaku lagi.

## Keputusan

- **Halaman server-rendered di `/ui`**, tanpa framework dan **tanpa JavaScript**: antrean (task yang menunggu keputusan + daftar permintaan dengan filter status), detail permintaan (pesan, hasil ekstraksi, work order, timeline, notifikasi), dan form untuk approve / edit / reject, assign, dan close.
- **Satu sumber aturan.** Form memanggil `http/actions.ts`, fungsi yang sama dengan API JSON. Halaman tidak bisa melakukan sesuatu yang ditolak API.
- **Login dengan token operator pribadi** (`npm run token`). Token disimpan di cookie `op_session` yang `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/ui`, berlaku 8 jam. Token bootstrap bersama ditolak di halaman, karena halaman mencatat siapa yang memutuskan. Mencabut token mengakhiri sesi.
- **Cookie hanya berlaku untuk `/ui`.** API JSON tetap hanya menerima bearer token, jadi cookie browser tidak pernah bisa menjalankan API.
- **Pertahanan lapis kedua terhadap form lintas situs:** setiap POST lewat cookie harus membawa `Origin` atau `Referer` dari host yang sama; tanpa keduanya ditolak.
- **Semua nilai di-escape** (`platform/http/html.ts`), karena isi email adalah input dari luar. CSP `default-src 'none'`, `nosniff`, `no-store`.
- **Kesalahan aksi dirender di halaman**, bukan dikirim lewat URL. URL hanya membawa kode notifikasi yang sudah ditentukan, jadi tidak ada yang bisa membuat link berisi pesan palsu.
- **"Approve" tidak membawa perubahan.** Hanya tombol "Apply my changes" yang mengirim field yang diubah, supaya field yang tersentuh tidak sengaja tidak ikut diterapkan.
- **Peran `property_manager` hanya membaca.** Form tidak ditampilkan, dan POST tetap ditolak di server.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Tetap `curl` (ADR-0005) | Coordinator klien tidak bisa bekerja tanpa pemilik; kriteria pilot gagal |
| SPA (React/Vue) + API | Build step, JavaScript di browser, permukaan serangan lebih besar, untuk beberapa halaman form |
| Slack / WhatsApp untuk keputusan | Alasan di ADR-0005 masih berlaku: dependensi dan otorisasi pihak ketiga sebelum ada klien |
| Session table di database | Token pribadi sudah memberi identitas, peran, dan pencabutan; tabel sesi menambah state tanpa manfaat baru |
| Cookie juga berlaku untuk API JSON | Membuka API terhadap permintaan lintas situs; tidak ada kebutuhan |

## Konsekuensi

- Coordinator membutuhkan HTTPS untuk memakai halaman ini dari luar laptop, karena cookie `Secure` (browser juga menerimanya di `localhost`). HTTPS ditangani T-C3.
- Token pribadi disimpan di cookie browser selama 8 jam. Komputer bersama harus logout; runbook menjelaskannya.
- Waktu ditampilkan dalam UTC. Zona waktu tenant belum dipakai.
- Belum ada pencarian, paginasi di atas 100 permintaan, atau unggah lampiran. Ditambahkan bila pilot membutuhkannya.
- **Pemicu peninjauan:** coordinator pertama memakai halaman ini, atau ada lebih dari satu tenant di satu proses.
