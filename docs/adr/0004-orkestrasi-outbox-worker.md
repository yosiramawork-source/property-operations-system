# ADR-0004 — Orkestrasi: outbox + worker di PostgreSQL

- **Status:** Diterima
- **Tanggal:** 28 Oktober 2026
- **Menyelesaikan:** A1 di `context/architecture.md` §9

## Konteks

Setiap event harus diproses bertahap (ekstraksi, pencocokan, gerbang, tulis, notifikasi) dan harus tetap bisa dilanjutkan setelah proses mati. `context/architecture.md` §9 menunda pilihan engine: Trigger.dev, Inngest, atau outbox + worker sendiri.

Batasan nyata: satu orang mengoperasikan, satu deployment, satu database, volume puluhan sampai ratusan email per hari.

## Keputusan

- Status pekerjaan hidup di `workflow_runs`; langkah yang sudah berhasil disimpan di `workflow_steps` beserta outputnya.
- Worker mengambil satu run dengan **satu statement** `UPDATE ... WHERE id = (SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`. Klaim dan perubahan status terjadi bersamaan, sehingga dua worker tidak bisa memproses run yang sama.
- Run yang tertahan di `EXECUTING` lebih dari 2 menit dianggap worker mati dan boleh diklaim ulang.
- Langkah yang sudah `succeeded` tidak dijalankan ulang; outputnya dibaca dari database sebagai memoization.
- Retry hanya untuk kelas `transient`, exponential backoff + jitter, maksimum dari `tenant.limits.maxRetries`. Kegagalan permanen masuk `dlq_items` dengan status `FAILED_TERMINAL`.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Trigger.dev | Vendor eksternal untuk masalah yang bisa diselesaikan 150 baris SQL + satu loop; menambah dependensi operasional dan biaya |
| Inngest | Sama, plus model eksekusi yang tidak terlihat di database kita |
| Temporal | Kompleksitas operasional (cluster) tidak sebanding dengan satu orang dan satu klien |
| Worker di memori proses | Melanggar `rules.md` §3.5: status tidak boleh hanya hidup di memori |

## Konsekuensi

- Tidak ada UI orkestrasi: inspeksi lewat SQL dan endpoint internal.
- Retry bergantung pada proses worker hidup; jika worker mati total, run menunggu sampai worker dinyalakan lagi. Alert heartbeat (lapis 3) belum dibangun pada fase 1a — dicatat sebagai celah.
- Kunci baris ditahan hanya selama klaim, bukan selama panggilan jaringan, karena langkah dieksekusi di luar transaksi klaim.
- Pemicu peninjauan: kebutuhan retry berhari-hari, fan-out lintas sistem, atau lebih dari satu worker group.
