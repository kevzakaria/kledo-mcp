<p align="center">
  <img src="docs/assets/kledo-mcp-banner.png" alt="Pengguna menghubungkan klien AI ke Kledo melalui server MCP" width="100%">
</p>

<p align="center">
  <strong>Bahasa Indonesia</strong> | <a href="README.en.md">English</a>
</p>

# Kledo MCP

> [!IMPORTANT]
> **Ini bukan server MCP resmi dari Kledo.** Project open-source ini dibuat
> secara independen oleh pengguna Kledo, tanpa afiliasi, sponsor, dukungan,
> atau endorsement dari Kledo.
>
> Repo ini berawal dari kebutuhan sehari-hari: supaya data Kledo bisa ditanya
> lewat klien, harness, atau model AI apa pun yang mendukung MCP tanpa membuka
> akses tulis yang tidak perlu.
>
> Banyak bagian repo dikerjakan bareng AI coding agent. Maintainer manusia tetap
> pegang keputusan soal scope, keamanan, review, dan release.

Kledo MCP adalah jembatan
[Model Context Protocol](https://modelcontextprotocol.io/) yang minimal dan
read-only untuk membaca satu tenant Kledo yang dikonfigurasi oleh pengguna.
Ada tiga tool. Server mengelola endpoint dan credential. Untuk mengambil
halaman berikutnya, klien meneruskan `nextCursor` dari hasil sebelumnya.

Server ini MCP-client agnostic. Runtime tidak membutuhkan browser automation,
session aplikasi Kledo, atau model AI tertentu. Browser bisa dipakai saat
setup credential dan saat membandingkan hasil MCP dengan UI Kledo.

**Status preview** · README ini mengikuti source code di branch yang dibuka.
Cek [versi npm](https://www.npmjs.com/package/kledo-mcp?activeTab=versions)
untuk package yang sudah terbit. Fitur di source bisa lebih baru.

## Kledo MCP dalam satu gambar

```mermaid
flowchart LR
    U["Pengguna<br/>Pertanyaan bisnis sehari-hari"] --> A["Klien atau agent AI<br/>yang mendukung MCP"]

    subgraph LOCAL["Mesin lokal: satu tenant per proses"]
        M["kledo-mcp<br/>Layer semantic read-only<br/>kledo_query / kledo_get / kledo_report"]
        S[("SQLite lokal opsional<br/>identity tersanitasi saja")]
        M -.->|Cache identity opsional| S
    end

    A -->|Tool call yang terstruktur| M
    M -->|HTTPS GET yang ada di allowlist| K["Kledo API<br/>Tenant yang dikonfigurasi pengguna"]
    K -->|Data bisnis| M
    M -->|Hasil normalized<br/>provenance dan freshness| A
    A --> R["Jawaban yang bisa langsung dipahami"]
```

Kledo MCP adalah layer read-only lokal yang menerjemahkan kebutuhan bisnis ke
request Kledo yang dibatasi, lalu mengembalikan hasil terstruktur ke klien AI.
Pengguna bisa memakai nama dan nomor dokumen yang terlihat sehari-hari;
numeric ID Kledo diselesaikan di dalam MCP saat diperlukan.

## Quick setup

Yang dibutuhkan:

- Node.js 22.19 atau lebih baru
- npm
- akses ke halaman Open API di tenant Kledo

### Jalankan package npm

Kalau MCP client sudah menyediakan `KLEDO_API_BASE_URL` dan `KLEDO_API_TOKEN`
lewat environment privat, gunakan command stdio `npx` dengan argumen
`["--yes", "kledo-mcp@0.6.0"]` untuk memakai release 0.6.0.
Lihat [contoh konfigurasi](docs/client-setup.md#npm-package).

### Build dari source

```bash
git clone https://github.com/kevzakaria/kledo-mcp.git
cd kledo-mcp
npm ci
npm run setup
```

Wizard akan membangun server, membuka langsung **Pengaturan > Integrasi > Open
API**, menerima token lewat input terminal tersembunyi, lalu
menulis `.env` yang sudah diabaikan Git dan hanya bisa dibaca oleh pemilik file.
Validasi awal dilakukan secara lokal tanpa memanggil API Kledo.

Secara default, identity mapping hanya disimpan di memory proses dan tidak
ditulis ke disk. Kalau ingin mapping tetap tersedia setelah MCP restart, ubah
baris berikut di `.env`:

```env
KLEDO_IDENTITY_CACHE=sqlite
```

Lalu isi katalog reference ID tenant secara eksplisit:

```bash
npm run warmup
```

Command opt-in ini membaca master data read-only untuk salesperson, contact beserta
tipenya, contact group, product/category, warehouse, unit, dan finance account.
SQLite lokal hanya menyimpan ID, nama tampilan, status aktif, tenant scope, dan
timestamp yang sudah disanitasi. Output hanya menampilkan jumlah per jenis dan
waktu refresh.

Setelah wizard selesai, masukkan command yang dihasilkan ke klien MCP. Contoh
siap salin untuk Hermes, Codex, Claude Desktop, dan Cursor ada di
[panduan setup klien](docs/client-setup.md).

### Minta AI agent yang memasangnya

Kalau lebih nyaman dibantu coding agent, salin prompt ini ke agent atau AI
harness lokal pilihanmu:

```text
Pasang dan konfigurasikan kledo-mcp dari https://github.com/kevzakaria/kledo-mcp.

1. Clone repository dan pastikan Node.js 22.19 atau lebih baru serta npm tersedia.
2. Jalankan npm ci.
3. Jalankan npm run setup. Pause saat wizard meminta URL atau token Kledo supaya saya bisa mengisinya sendiri lewat input terminal tersembunyi.
4. Jangan pernah meminta token lewat chat, source code, command history, log, atau file yang akan di-commit.
5. Baca docs/client-setup.md lalu konfigurasikan klien MCP pilihan saya dengan environment variable atau secret manager yang saya pilih.
6. Jalankan npm run config:check dan npm test. Pastikan server hanya menyediakan kledo_query, kledo_get, dan kledo_report.
7. Jangan menambah tool, memanggil endpoint write Kledo, mengubah scope read-only, membuka secret, atau meng-commit .env.
8. Laporkan perubahan yang dibuat, hasil pengecekan, dan command persis yang akan dijalankan klien MCP saya.
```

Server memerlukan `KLEDO_API_BASE_URL` dan `KLEDO_API_TOKEN` di environment
proses. [Panduan konfigurasi](docs/configuration.md#environment-variables)
mencakup secret manager, identity cache, debug, dan opsi
`KLEDO_EXPENSE_BASE_CURRENCY` serta `KLEDO_INVOICE_BASE_CURRENCY`. Verifikasi base currency tenant sebelum
mengaktifkan opsi ini. Jika bukti currency kurang, MCP mengembalikan `null`.

## Tiga tool read-only

| Tool | Fungsinya |
| --- | --- |
| `kledo_query` | Mencari atau membaca halaman entity Kledo yang ada di allowlist |
| `kledo_get` | Mengambil satu record lewat nomor dokumen yang terlihat user atau ID dari hasil MCP sebelumnya |
| `kledo_report` | Menjalankan report native atau analisis semantic read-only yang ada di allowlist |

Tidak ada tool untuk membuat atau mengubah record, mengganti tenant saat tool
dipanggil, mengirim pesan, mengekspor file, atau menjalankan HTTP request bebas.
Daftar entity, report, contoh pertanyaan, dan status implementasi ada di
[referensi tool](docs/tool-reference.md).

### Pelunasan invoice penjualan

Untuk melihat invoice yang lunas selama periode tertentu, gunakan
[`kledo_report` dengan `invoice_settlement`](docs/tool-reference.md#sales-invoice-settlement),
`side: "sales"`, `dateBasis: "paid_date"`, dan `period`. Nilainya mencakup
seluruh tagihan yang lunas, termasuk cicilan yang diterima di periode sebelumnya.
Retur yang terhubung tetap ditandai dan nilai tagihan dihitung penuh.
Gunakan `kledo_get` dengan `payment_events` untuk melihat pembayaran langsung.
Credit memo bisa mengurangi saldo tanpa ada kas masuk.

### Penerimaan invoice

Untuk menghitung uang masuk dari pembayaran invoice, gunakan
[`kledo_report` dengan `invoice_cash_in`](docs/tool-reference.md#invoice-cash-in)
dan `period`. Report mencakup cicilan tagihan lama. `total` menunjukkan jumlah
neto yang tercatat di Kas & Bank sesudah pemotongan. DP pemesanan penjualan
dan transfer antar rekening dikecualikan. Cek mutasi untuk konfirmasi bank.

Untuk total pembayaran invoice **dan** DP sales order, gunakan
[`customer_cash_in`](docs/tool-reference.md#customer-cash-in). Hasilnya sudah
mencakup `invoice_cash_in`. Jangan jumlahkan kedua report. DP dihitung saat
diterima, satu kali saja.

### Pembayaran supplier

Satu supplier bisa punya beberapa kontak dan cabang. Cari semuanya dengan
`kledo_query` untuk `contact`, termasuk kontak yang diarsipkan. Awalan PT
atau CV otomatis dilepas saat mencari, jadi `PT. Vendor Demo` bisa juga menemukan
`Vendor Demo` dan `PT Vendor Demo`. Hasilnya bisa memuat perusahaan lain.
Coba juga singkatan, tanda baca, dan nama cabang yang berbeda. Baca semua
halaman, lalu cek `isVendor` dan `archived`.
AI menampilkan daftar kandidat dan Anda memilih ID yang benar. Ikuti
[langkah memilih kontak supplier](docs/tool-reference.md#supplier-contact-scope).
Gunakan `normalizeSupplierName: false` untuk mempertahankan awalan saat mencari.
Versi npm 0.6.0 belum mendukung `isVendor` atau normalisasi otomatis. Di versi
itu, ketik nama inti tanpa awalan secara manual.

Kirim `contactIds` yang sudah dikonfirmasi beserta `period` ke
[`supplier_cash_out`](docs/tool-reference.md#supplier-cash-out) melalui
`kledo_report`. Hasilnya memisahkan pembayaran individual dan gabungan
berdasarkan tanggal debit, termasuk cicilan invoice lama. DP pembelian,
biaya, dan transfer internal dikecualikan.

Untuk sisa utang per tagihan, pakai
[`payable_by_invoice`](docs/tool-reference.md#current-supplier-payables)
dengan `contactIds` yang sama, tanpa `period`. Laporan memakai saldo saat
dibaca dan tanggal hari ini di Jakarta. Tagihan bertanggal mendatang
muncul terpisah di `excludedFuture`. Fitur ini belum ada di npm 0.6.0.

Untuk melihat kapan tagihan itu jatuh tempo, pakai
[`payment_due_schedule`](docs/tool-reference.md#payment-due-schedule)
dengan `contactIds` yang sama. Laporan menampilkan sisa utang per tanggal
serta enam kelompok jatuh tempo yang mencakup tagihan terlambat, hari ini,
1 sampai 7 hari, 8 sampai 30 hari, lebih dari 30 hari, dan tanpa tanggal.
Tanggal jatuh tempo bisa berbeda dari tanggal pembayaran aktual atau
rencana pembayaran. Fitur ini juga belum ada di npm 0.6.0.

Untuk tanggal lampau, `aged_payable` menampilkan ringkasan Kledo. Cek
alokasi batch yang dibayar setelah tanggal laporan sebelum menyimpulkan
saldo akhir. Lihat [batas verifikasi aging](docs/tool-reference.md#historical-supplier-aging).

### Biaya dan cash out

| Pertanyaan | Tool dan filter |
| --- | --- |
| Berapa sisa tagihan biaya yang dicatat bulan ini? | `kledo_query` untuk `expense` dengan `transactionDate`, lalu cek `paymentState` dan `remaining` |
| Dokumen apa saja yang muncul di filter Tanggal Pembayaran? | `kledo_query` untuk `expense` dengan `paymentDate` saja. Kosongkan Tanggal Transaksi di UI |
| Berapa pembayaran biaya yang tercatat di Kas & Bank? | `kledo_report` dengan `expense_cash_out` dan `period`, termasuk cicilan dokumen bulan sebelumnya |

Total dokumen bisa berbeda dari cash out. Konfirmasi settlement bank tetap
memerlukan bukti mutasi. Lihat [contoh query](docs/tool-reference.md#expense-documents)
dan [cara verifikasi dari source](docs/architecture.md#expense-reconciliation).

### Penjualan dan pembelian

Untuk pertanyaan penjualan per salesperson, `kledo_report` memakai
`sales_by_person`. `income_by_customer` tetap khusus untuk pengelompokan
customer. `sales_order_kpi` menghitung deal intake SO untuk periode dan
salesperson opsional dari seluruh halaman API; booked value bukan omset,
invoice, atau kas. `dormant_customers` mencari kandidat follow-up berdasarkan aktivitas
historis yang tidak muncul lagi di window terbaru, `receivable_by_invoice`
menjawab piutang per customer/invoice dan mengekspos API `memo` sebagai
`projectReference`, `item_price_analysis`
memisahkan harga katalog, harga transaksi terakhir, dan profitabilitas periode
untuk satu produk, dan `sales_by_period` khusus untuk bucket waktu. Kalau nama
produk cocok ke lebih dari satu barang, caller wajib mengulang dengan SKU yang
exact. Kandidat dormant bukan bukti customer sudah churn dan tidak memicu
pengiriman pesan. Mapping nama master reference memakai memory secara default.
SQLite lokal yang terisolasi per tenant hanya dipakai setelah operator memilih
`KLEDO_IDENTITY_CACHE=sqlite`.
Mapping salesperson yang masih fresh sudah dipakai untuk merutekan report
dengan ID; jenis lain disiapkan untuk semantic routing berikutnya. Semua katalog
bisa diisi lebih dulu dengan `npm run warmup` setelah opt-in tanpa menambah tool
MCP baru.
Untuk QU, SO, DO, INV, PQ, PO, PD, dan PI, user cukup menyebut nomor dokumen.
`kledo_get` mencari exact match secara live dan mengembalikan ID di record.
Nomor dokumen transaksional tidak disimpan di SQLite. Untuk Sales Invoice dan
Purchase Invoice, `kledo_get` juga bisa mengembalikan
lineage bertipe `QU -> SO -> DO -> INV` / `PQ -> PO -> PD -> PI` serta event
`IP` / `PP` yang sudah dicocokkan dari sumber relasi dan transaksi Kledo,
tetap melalui tool yang sama. `purchase_quote` juga tersedia lewat
`kledo_query` dan `kledo_get` tanpa menambah tool publik baru.
Sales Invoice juga mendukung `include: ["print_document"]`: PDF dibatasi,
divalidasi, dan dikembalikan satu kali sebagai embedded resource, sementara
locator `print_url` tetap internal.

## Versi MCP yang dipakai

Repo ini menargetkan revisi protokol MCP
[`2026-07-28`](https://modelcontextprotocol.io/specification/2026-07-28), dan
arsitektur server MCP 2.x. Tutorial untuk `2025-11-25` atau versi lebih lama
masih memakai handshake, jadi alur inisialisasinya memang berbeda.
Kompatibilitas `2025-06-18` tetap dites untuk klien lama.

Detailnya bisa dibaca di
[panduan versioning resmi MCP](https://modelcontextprotocol.io/docs/2026-07-28/learn/versioning)
dan [dokumen arsitektur repo](docs/architecture.md).

## Riwayat versi di repo

Riwayat lengkap ada di [CHANGELOG.md](CHANGELOG.md).

- **0.6.0** (2026-12-23) Empat report baru memisahkan nilai invoice yang lunas, penerimaan invoice, penerimaan customer termasuk DP sales order, dan pembayaran supplier secara individual atau batch. [#47](https://github.com/kevzakaria/kledo-mcp/pull/47)
- **0.5.0** (2026-12-22) Report `expense_cash_out` menghitung pembayaran biaya sesuai tanggal transaksi Kas & Bank, termasuk cicilan lintas bulan. Base currency untuk biaya bisa dikonfigurasi per tenant. ([#45](https://github.com/kevzakaria/kledo-mcp/pull/45)).
- **0.4.1** (2026-11-17): `kledo_query` memakai nama salesperson terbaru seperti `kledo_get`, lineage Sales Invoice tidak lagi memuat delivery saudara yang ditagih di invoice lain, serta zod dan MCP SDK diperbarui dengan perbaikan keamanan ([#39](https://github.com/kevzakaria/kledo-mcp/pull/39) sampai [#43](https://github.com/kevzakaria/kledo-mcp/pull/43)).
- **0.4.0** (2026-11-17): record Sales Order dan Sales Invoice sama persis antara `kledo_query` dan `kledo_get`; `salesPerson` mengikuti `sales_id`, line item selalu punya `unit` dan `taxRate`, ada `unbilled` di detail Sales Order, tipe induk dokumen tidak lagi ditebak, `kledo_get` tidak lagi gagal di Sales Invoice lama, dan `unit` line item terisi nama satuan ([#24](https://github.com/kevzakaria/kledo-mcp/pull/24) sampai [#37](https://github.com/kevzakaria/kledo-mcp/pull/37)).
- **0.3.0** (2026-09-05): `sales_order` query dan detail membawa `salesPerson` dan `tags` yang sudah dinormalisasi, dengan dukungan proyeksi ([#16](https://github.com/kevzakaria/kledo-mcp/pull/16)).
- **0.2.0** (2026-09-03): `sales_invoice` membawa `salesPerson` dan `tags`, filter `salesPersonId` ([#12](https://github.com/kevzakaria/kledo-mcp/pull/12)); workflow rilis diperbaiki ([#14](https://github.com/kevzakaria/kledo-mcp/pull/14), [#15](https://github.com/kevzakaria/kledo-mcp/pull/15)).
- **0.1.0-rc.1** (2026-08-27): rilis pratinjau pertama dengan tiga tool read-only.

## Dokumentasi

| Panduan | Isi |
| --- | --- |
| [Changelog](CHANGELOG.md) | Perubahan user-facing, kompatibilitas, dan catatan migrasi per versi |
| [Konfigurasi](docs/configuration.md) | Wizard, setup manual, secret manager, dan beberapa tenant |
| [Setup klien](docs/client-setup.md) | Hermes, Codex, Claude Desktop, Cursor, dan MCP Inspector |
| [Referensi tool](docs/tool-reference.md) | Kontrak tool, katalog entity, report, dan contoh pertanyaan |
| [Peta siklus dokumen](docs/kledo-document-cycle-map.md) | Mapping QU/SO/DO/INV/IP dan PQ/PO/PD/PI/PP antara tipe transaksi, API, dan MCP |
| [Evaluasi lintas client](https://github.com/kevzakaria/kledo-mcp/blob/main/docs/evaluation.md) | Fixture sintetis, metode penilaian, dan hasil historis dari source repo |
| [Arsitektur](docs/architecture.md) | Alur data, versi protokol, batasan, transport, dan safe failure |
| [Kebijakan keamanan](SECURITY.md) | Cara melaporkan celah keamanan dan menjaga credential |

## Issue dan kontribusi

Menemukan bug atau punya ide? Mulai dari
[GitHub issue chooser](https://github.com/kevzakaria/kledo-mcp/issues/new/choose).
Blank issue sengaja dimatikan supaya setiap laporan punya konteks yang cukup
untuk ditindaklanjuti.

Issue yang dibuat AI agent juga boleh. Cantumkan agent atau harness yang
dipakai, reviewer manusia jika ada, pisahkan fakta yang sudah diverifikasi dari
usulan, sertakan bukti yang sudah dibersihkan, dan tulis acceptance criteria
yang bisa dites. Jangan masukkan token, URL tenant, data pelanggan, nomor
invoice asli, response production mentah, local path, atau identifier privat.

Untuk feature request, mulai dari pertanyaan bisnis yang belum bisa dijawab
dengan aman. Jangan mengusulkan tool baru hanya karena endpoint Kledo tersedia.
Baca [CONTRIBUTING.md](https://github.com/kevzakaria/kledo-mcp/blob/main/CONTRIBUTING.md)
sebelum mulai membuat perubahan. Celah
keamanan harus dilaporkan secara privat lewat [SECURITY.md](SECURITY.md).

## Lisensi dan merek dagang

Copyright 2026 Kledo MCP contributors. Dilisensikan dengan
[Apache License 2.0](LICENSE).

Kledo serta nama dan logo klien AI yang tampil di repo ini adalah merek dagang
pemilik masing-masing. Semuanya dipakai hanya untuk menunjukkan
interoperabilitas atau kemungkinan kompatibilitas, bukan afiliasi, sertifikasi,
sponsorship, atau endorsement.
