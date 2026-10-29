# ADR-0002 — Isolasi tenant sejak awal, deployment single-tenant

- **Status:** Diterima
- **Tanggal:** 28 Oktober 2026

## Konteks

Deployment pertama hanya melayani satu klien, tetapi target jangka panjang adalah mengoperasikan sistem untuk beberapa perusahaan (hingga empat) di atas arsitektur yang sama. Ada dua kesalahan mahal yang mungkin:

1. Membangun single-tenant murni, lalu menulis ulang semuanya saat klien kedua datang.
2. Membangun runtime multi-tenant penuh sebelum ada klien kedua, dan menghabiskan waktu pada kompleksitas yang belum dibutuhkan.

## Keputusan

- **Skema dan kode** dirancang multi-tenant sejak awal: setiap tabel operasional memiliki `tenant_id`, setiap query wajib menyaring `tenant_id`, setiap kredensial terpisah per tenant, dan ada uji isolasi tenant.
- **Runtime** tetap sederhana: satu deployment, satu database, satu proses. Tidak ada database-per-tenant, tidak ada editor per tenant, tidak ada panel admin multi-klien pada fase ini.

## Alternatif yang ditolak

| Alternatif | Alasan ditolak |
|---|---|
| Single-tenant murni | Refactor skema dan audit keamanan ulang saat klien kedua; risiko kebocoran data antar klien di kemudian hari |
| Multi-tenant penuh (database/schema per tenant, panel klien) | Kompleksitas operasional dan biaya sebelum ada permintaan nyata |
| Menunda keputusan sampai klien kedua | Keputusan ini memengaruhi bentuk tabel dan kode sejak baris pertama; menunda berarti menulis ulang |

## Konsekuensi

- Sedikit overhead di setiap query dan setiap uji (menyertakan `tenant_id`).
- Uji isolasi tenant menjadi bagian Definition of Done, bukan opsional.
- Keputusan tentang strategi isolasi tingkat infrastruktur (schema/database per tenant, region data) ditunda sampai klien kedua masuk pembicaraan, dan dicatat sebagai ADR baru saat itu.
