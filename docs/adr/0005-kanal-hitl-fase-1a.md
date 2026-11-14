# ADR-0005 — Kanal HITL fase 1a: HTTP internal + curl

- **Status:** Diterima — bagian "tanpa UI" digantikan oleh ADR-0008 (14 November 2026)
- **Tanggal:** 28 Oktober 2026
- **Menyelesaikan:** D3 di `context/design.md` §12

## Konteks

Coordinator harus bisa melihat antrean pengecualian, menyetujui, mengoreksi, menolak, menugaskan, dan menutup permintaan. Kanal yang tersedia: Slack, WhatsApp, atau halaman web. Tidak ada klien, tidak ada kanal tim yang disepakati, dan aturan proyek melarang UI berat pada tahap ini.

## Keputusan

- Fase 1a: **HTTP JSON internal** dengan satu bearer token (`INTERNAL_API_TOKEN`), dijalankan di jaringan privat/VPN, tanpa UI.
- Endpoint: daftar permintaan, detail dengan timeline + ekstraksi + notifikasi, assign, close, daftar HITL, keputusan HITL, KPI.
- Setiap keputusan menulis `hitl_tasks.decision`, `audit_log`, dan mengembalikan run ke `READY`.
- Task kedaluwarsa 24 jam; setelah itu run menjadi `EXPIRED` dan masuk eskalasi, bukan menggantung.
- Pemberitahuan ke coordinator tetap lewat email bertemplate (`coordinator_alert`, `emergency_alert`).

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Slack bot | Menambah dependensi dan otorisasi workspace sebelum ada klien |
| WhatsApp untuk coordinator | Kanal yang sama dengan pelapor; mencampur peran dan menyulitkan audit |
| Web UI penuh | Bukan inti nilai; menghabiskan waktu pada tampilan sebelum alur terbukti |
| Email balasan "APPROVE" | Rapuh: parsing balasan bebas, tidak ada autentikasi, rawan spoof |

## Konsekuensi

- **Ini titik paling rapuh secara operasional.** Coordinator yang tidak nyaman dengan `curl` akan meminta UI pada minggu pertama. Runbook menyediakan perintah siap tempel, tetapi keputusan untuk membangun UI minimal adalah keputusan terpisah.
- Token tunggal berarti tidak ada pemisahan peran (coordinator vs property manager). Skema `audit_log.actor_id` sudah siap menerima identitas bila autentikasi nyata ditambahkan.
- Pemicu peninjauan: coordinator pertama mulai bekerja, atau ada lebih dari satu operator.
