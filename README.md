# DoorCam for Home Assistant

**See who is at the door while you work or play.** When your doorbell rings, a small card with the live door camera opens in the corner of your Windows screen. It does not take the keyboard, so your game goes on.

[Türkçe anlatım aşağıda](#türkçe)

![Doorbell card](docs/shots/2-doorbell-card.png)
![Cameras](docs/shots/3-cameras.png)

*The pictures show the built-in fake home, not a real one.*

## Set up in a minute

1. Download `DoorCam-Setup-x.y.z.exe` from [Releases](../../releases) and open it. Windows may say "Windows protected your PC", because the file is not signed: **More info → Run anyway**.
2. DoorCam looks for Home Assistant in your network. Click the one it found, or type the address that you use in your browser.
3. Your browser opens the login page of **your own** Home Assistant. Sign in and you are done.

DoorCam then finds your cameras and your doorbell by itself. Open **Settings** to change the choice. You need no YAML, no token and no open port.

**For your family:** give each person their own Home Assistant user, install DoorCam on their computer and let them sign in. You can remove one login at any time in Home Assistant.

## What it does

| | |
|---|---|
| Doorbell card | Opens in the corner and on the screen you choose, with up to 3 cameras. You set how many seconds it stays; pin it to keep it open. |
| Door buttons | Open a lock, switch, cover, button or script. You add and name each door yourself, and every opening needs a second click. |
| Cameras | All cameras live in one window. Click to enlarge, arrow keys for the next one. Drag a picture to change the order (or Shift + arrow key). |
| Movement | The camera says "Person", "Car" or "Motion". If you want, a card opens when a person is seen. |
| History | What Frigate recorded, as small moving pictures. Click to play the video, go back as far as your recordings go. |
| Screen sharing | Card and cameras are hidden from streams, recordings and screenshots. You can turn this off. |
| Updates | Loads new versions in the background and installs them when you close the app. It never restarts by itself, and you can turn it off. |
| Smooth HD | Uses the HD stream and hides short pauses of the recorder. Soft pictures are sharpened; you can turn this off for each camera. |

## What you need

- Windows 10 (2004 or newer) or Windows 11
- Home Assistant that this computer can reach
- A doorbell in Home Assistant: a `binary_sensor` that turns on, or an `event` / `button` entity
- For movement, history and the fastest video: [Frigate](https://frigate.video) with its [Home Assistant integration](https://github.com/blakeblackshear/frigate-hass-integration). Other cameras use the normal Home Assistant stream.

**HD with Frigate:** DoorCam tries the go2rtc streams `<camera>_hd`, `<camera>_main`, `<camera>_high` and then `<camera>`. If yours has another name, type it next to the camera in Settings.

## Privacy and safety

- DoorCam talks to your Home Assistant, and to GitHub for new versions. No cloud, no account, no statistics. You can turn automatic updates off; then it asks GitHub only when you click.
- It never sees your password. The sign-in is stored on your computer, encrypted by Windows.
- It opens nothing by itself and offers no network service that could open a door. Anybody who uses your unlocked computer can press the door buttons, so add only doors where this is fine.
- The doorbell **sound** can still be heard in a stream. Use silent mode when you share computer sound.

## Good to know

- Games in *exclusive* full screen show no other window. Choose "borderless window" in the game.
- A ring while DoorCam or Home Assistant is off is not shown later.
- Sharpening cannot bring back details that the camera did not record.
- If a recorder sends no pictures for many seconds, DoorCam says so. It cannot invent them.

## Development

```
npm install
npm run demo     # a fake home on this computer, the doorbell rings after 6 seconds
npm test         # rules + the real app against the fake home (opens windows)
node tests/e2e.js --quiet   # the same without windows on your screen
npm run dist     # builds the installer in dist/
```

`DOORCAM_LANG=en|tr` sets the language. The app has English and Turkish; texts are in `src/strings.js`.

## Türkçe

Zil çalınca ekranının köşesinde kapı kameran canlı açılır, oyunun bölünmez.

1. [Releases](../../releases) sayfasından `DoorCam-Setup-x.y.z.exe` dosyasını indir ve aç. Windows uyarırsa **Ek bilgi → Yine de çalıştır** seç (dosya imzalı değildir).
2. DoorCam ağındaki Home Assistant'ı arar. Bulunana tıkla ya da tarayıcıda kullandığın adresi yaz.
3. Tarayıcında kendi Home Assistant giriş sayfan açılır. Giriş yap, bitti.

Kameralar ve zil kendiliğinden bulunur. Kapı düğmelerini **Ayarlar → Kapı düğmeleri** bölümünden sen eklersin, her açma ikinci bir tıklama ister. Ailendeki herkese ayrı bir Home Assistant kullanıcısı aç, böylece birinin erişimini tek başına kapatabilirsin.

## License

[MIT](LICENSE). Uses [Electron](https://www.electronjs.org) (MIT) and [hls.js](https://github.com/video-dev/hls.js) (Apache-2.0), and [electron-updater](https://github.com/electron-userland/electron-builder) (MIT). Icons are drawn after [Lucide](https://lucide.dev) (ISC). Not affiliated with Home Assistant or Frigate.
