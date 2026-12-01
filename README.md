# Ruang Layanan

Ruang Layanan adalah demo aplikasi internal untuk mengelola permintaan dari awal sampai keputusan. Pemohon mengirim kebutuhan, petugas meninjau, lalu setiap perubahan status tercatat di riwayat.

## Kegunaan

Aplikasi ini berguna untuk memusatkan permintaan bantuan internal, misalnya permintaan dukungan IT atau layanan administrasi. Pemohon dapat memantau status tanpa menanyakan ulang, sementara petugas bisa mengatur antrean, mencatat alasan keputusan, dan meninjau riwayat. Dengan begitu, permintaan lebih mudah dilacak dan tidak tercecer di banyak pesan atau catatan.

Proyek ini dibuat sebagai latihan full-stack yang kecil dan bisa dijalankan di komputer sendiri tanpa layanan berbayar.

> **Status: masih dalam tahap pengembangan.** Fitur dan tampilan dapat berubah. Gunakan data demo; jangan masukkan informasi pribadi atau data sungguhan.

## Pratinjau aplikasi

Berikut tampilan dashboard petugas dengan data demo:

![Pratinjau dashboard Ruang Layanan](docs/tampilan-dashboard.svg)

## Jalankan

**Kebutuhan:** Node.js 24 atau lebih baru. Database SQLite tersedia melalui Node.js; tidak perlu memasang layanan database terpisah.

```sh
npm start
```

Buka `http://127.0.0.1:4177`.

Perintah berguna:

| Perintah | Kegunaan |
| --- | --- |
| `npm start` | Menjalankan aplikasi lokal |
| `npm run dev` | Menjalankan ulang server saat file server berubah |
| `npm run check` | Memeriksa sintaks JavaScript |
| `npm test` | Menjalankan tes migrasi, API dalam memori, dan sesi yang bertahan setelah mulai ulang |

## Coba alurnya

Pilih kartu akun demo untuk mengisi formulir, lalu tekan **Masuk**.

| Peran | Akun | Kata sandi |
| --- | --- | --- |
| Nadia · Pemohon | `nadia.pemohon` (nama lama `demo-user` tetap diterima) | `User123!` |
| Budi · Pemohon | `budi.pemohon` | `Budi123!` |
| Petugas | `petugas` | `petugas123` |

Alur yang bisa dicoba:

1. Masuk sebagai **Pemohon**, buat permintaan, lalu lihat statusnya di daftar.
2. Keluar dan masuk sebagai **Petugas** untuk melihat semua permintaan.
3. Buka permintaan yang menunggu, lalu setujui atau tolak dengan catatan.
4. Kembali sebagai pemohon untuk melihat keputusan dan riwayatnya. Pemohon dapat membatalkan tiket yang masih menunggu atau membuka ulang pengajuan yang ditolak melalui formulir baru yang sudah terisi.
5. Masuk sebagai Nadia (`nadia.pemohon`, atau nama akun lama `demo-user`) dan Budi untuk melihat bahwa daftar serta detail tiket setiap pemohon terpisah.

Permintaan contoh ditambahkan secara idempoten: contoh baru hanya dibuat jika belum ada dan tidak mengubah tiket lama. Data tersimpan di `data/ruang-layanan.sqlite` dan file tersebut tidak perlu diubah manual.

## Yang dipelajari dari proyek ini

- **Antarmuka:** HTML, CSS responsif, dan JavaScript tanpa framework.
- **Server:** REST API bawaan Node.js.
- **Database:** SQLite dengan migrasi, relasi, foreign key, constraint, dan indeks.
- **Alur bisnis:** hak akses per peran; kategori dan urgensi; filter gabungan; keputusan hanya sekali; alasan penolakan; pembatalan dan pengajuan ulang.
- **Laporan:** petugas dapat mengunduh CSV sesuai filter yang aktif.
- **Keamanan dasar:** password di-hash dengan scrypt, token sesi acak disimpan sebagai hash di SQLite, cookie `HttpOnly`, token CSRF, validasi server, batas ukuran permintaan, pembatasan percobaan masuk, dan header keamanan.
- **Pencatatan:** pengajuan dan keputusan disimpan sebagai peristiwa riwayat dalam transaksi database.
- **CI:** GitHub Actions memeriksa sintaks dan menjalankan tes saat ada push atau pull request.

## Struktur penting

| Lokasi | Isi |
| --- | --- |
| `server.mjs` | Server HTTP, login, sesi, dan pemeriksaan CSRF |
| `src/database.mjs` | Pembukaan database, migrasi, dan data demo awal |
| `src/security.mjs` | Hash dan verifikasi kata sandi |
| `src/routes/requests.mjs` | API daftar, detail, keputusan, pembatalan, dan ekspor tiket |
| `public/index.html` | Struktur halaman dan dialog |
| `public/styles.css` | Tema gelap, komponen, dan aturan tampilan ponsel |
| `public/app.js` | Interaksi antarmuka dan pemanggilan API |
| `migrations/` | Perubahan skema database |
| `.github/workflows/ci.yml` | Pemeriksaan otomatis di GitHub Actions |

## Gambaran arsitektur

```mermaid
flowchart LR
  Browser[Browser: HTML, CSS, JavaScript] -->|HTTP + REST| Server[Node.js HTTP server]
  Server --> Security[Validasi sesi dan hak akses]
  Server --> Database[SQLite: permintaan dan riwayat]
  Database --> Migrations[Migrasi skema bertahap]
  Server --> Export[Ekspor CSV untuk petugas]
```

## Tampilan

Antarmuka menyesuaikan layar komputer dan ponsel. Jalankan aplikasi lokal untuk melihat layar masuk, ringkasan, filter, dan dialog detail.

## Batas demo

Aplikasi ini ditujukan untuk latihan dan penggunaan lokal, bukan untuk menyimpan informasi nyata atau dibuka ke internet. Akun demo dan kata sandi bawaan hanya untuk mencoba alur. Sesi bertahan saat server dimulai ulang dan berakhir setelah 24 jam tanpa aktivitas. Cookie sesi dapat tersimpan di browser sampai 30 hari. Jangan gunakan data pribadi atau kata sandi penting di demo ini.

Server hanya mendengarkan `127.0.0.1` secara default. Belum ada reset kata sandi, pengelolaan akun, notifikasi eksternal, atau deployment publik.
