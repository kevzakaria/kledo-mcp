# Kledo MCP

**Bahasa Indonesia** · [English](README.en.md)

Tanya soal invoice, pembayaran, dan penjualan di Kledo lewat Claude Desktop, Codex, Cursor, atau aplikasi AI lain yang mendukung MCP. Server berjalan di komputer kamu dan **hanya bisa membaca data** dari satu perusahaan di Kledo.

Proyek independen ini tidak berafiliasi dengan Kledo.

## Contoh pertanyaan

- Berapa uang yang masuk bulan ini dari pembayaran invoice dan DP sales order? Pisahkan keduanya.
- Invoice pelanggan mana yang sudah lewat jatuh tempo?
- Minggu lalu, berapa total pembayaran ke supplier ini? Sertakan pembayaran gabungan.

## Cara mulai

Siapkan Node.js 22.19 atau lebih baru, npm, dan akses ke [Pengaturan > Integrasi > Open API](docs/configuration.md#finding-the-kledo-values) di Kledo.

1. Atur `KLEDO_API_BASE_URL` dan `KLEDO_API_TOKEN` sebagai [environment variables](docs/configuration.md#environment-variables) privat di aplikasi AI. Jangan kirim token lewat chat atau simpan di Git.
2. Tambahkan server **stdio** bernama `kledo` di [pengaturan MCP](docs/client-setup.md#npm-package) aplikasi AI.

   | Command | Arguments |
   | --- | --- |
   | `npx` | `--yes` `kledo-mcp@0.6.0` |

3. Restart aplikasi, lalu coba salah satu pertanyaan di atas.

Untuk mencoba fitur baru sebelum rilis di [npm](https://www.npmjs.com/package/kledo-mcp), gunakan [setup wizard dari source](docs/configuration.md#setup-wizard).

Di versi source, gunakan [laporan supplier](docs/tool-reference.md#report-catalog) untuk melihat sisa utang hari ini, tanggal jatuh tempo, dan pembayaran selama periode yang kamu pilih.

## Panduan

[Setup per aplikasi](docs/client-setup.md) · [Daftar tool dan laporan](docs/tool-reference.md) · [Keamanan](SECURITY.md) · [Changelog](CHANGELOG.md) · [Lisensi MIT](LICENSE)
