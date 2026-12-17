# Parsippany Slides

A browser-based announcement deck for the lobby screen. Staff edit slides, the desk remote
moves the show, and the screen follows along live. It is a React client plus a small Node
server that keeps room state in appdata and the deck archive on a mounted share, so it runs
as one Docker container on a home server.

| Page | Address | Who uses it |
|---|---|---|
| Editor | `/` | Staff. Add, duplicate, and reorder slides; move and style text boxes and shapes; upload PPTX files and images; set timing; tag sponsorship slides; run Tidy up; manage the deck library. |
| Templates | `/templates` | Staff. Import a PowerPoint as a slide template, fix its slide styles, and choose the default template. |
| Fonts | `/fonts` | Staff. Upload and remove fonts for templates and decks. |
| Lobby screen | `/play` | The ProPresenter browser (or a phone, which turns it into the desk remote). No chrome, just the slide. Auto and Hold live here too. |
| Desk remote | `/remote` | Front desk. Previous, Next, jump list, and Hold. Same layout as a phone on `/play`. |
| Second lobby screen | `/play2` | A second display. It shows the same deck as screen 1, but moves on its own. |
| Second desk remote | `/remote2` | Front desk for screen 2. Same controls as `/remote`. |
| Approvals | `/approvals` | AV. Review slide files sent to the Telegram bot, then accept or trash them. |

Edits are pushed to every open page over one WebSocket, so the lobby updates while someone
types. Each screen keeps its own slide, Hold, and Auto.

## Autoplay

Set **Deck default** seconds and an optional **Auto-advance** override for the selected slide in
the editor's Slide panel. Turn **Auto** on from a screen's remote (`/remote` or `/remote2`): the
server advances that screen through the visible slides and loops back to the first, so it keeps
moving even when no lobby tab is open. Hold pauses that screen, and any manual Next/Previous
restarts its timer for the slide you land on.

## Two screens

The deck is shared, but each show is not. `/play` and `/remote` control screen 1. `/play2` and
`/remote2` control screen 2. In the editor top bar, the caret next to **Remote** or **Play** opens
the second-screen link. Each screen keeps its own slide, Hold, and Auto, so two rooms can show
different slides from the same deck at the same time.

Every edit reaches both screens: new slides, text, images, Hide/Enable, and reorder. Opening a
different deck starts both screens at slide 1. Screen 2's position, Hold, and Auto are stored in
`state-alt.json` in `DATA_DIR`.

## Shapes and selection

**Shape** in the editor ribbon adds a rectangle, rounded rectangle, ellipse, triangle, diamond,
arrow, or line. Select a shape to change its fill color, roundness (rectangles), thickness (lines),
and opacity in the ribbon or the right panel. Shapes also work on `/templates` and in PNG
downloads.

Shift-click selects more than one text box or shape without selecting text. Drag any selected box
to move the whole selection together. Hold Shift while dragging to lock the move to one axis.
Click the black area around the slide to clear the selection.

Select two or more objects and right-click them to choose **Group**. A grouped object selects, moves,
resizes, duplicates, and deletes with the other objects in its group. A multi-object selection shows
one shared bounding box with resize handles. Right-click a group and choose **Ungroup** to split it
apart. In the Layers panel, click one layer and Shift-click another to select every layer between
them. Grouping and layer range selection also work in the template editor.

**Duplicate** places a copy directly on top of the original and selects it. Hold Option (Alt on
Windows) while dragging to leave the original in place and drag a copy. Hold Option and Shift to
duplicate and lock the move to one axis.

## Download slides

**File → Download slides…** saves the deck as PNG images in one ZIP file. Choose **Download shown
slides** to skip hidden slides, or **Download all slides** to include them. Images are 1920 × 1080
and use the same artwork, text, crop, and color as the lobby screen.

## Deck library

**File → Open deck library…** lists every saved deck. **Make current** opens that deck for the
lobby and the digest, **Archive** keeps the files but takes the deck out of rotation, **Restore**
puts it back, and **Delete** removes the deck file and its uploaded art. The live deck cannot be
archived or deleted, and an archived deck cannot be opened until it is restored.

## Slide templates

**File → Slide templates…** opens `/templates`. **Import PowerPoint…** turns each slide in
the file into a reusable slide style. Text takes its position, size, color, alignment, insets, and
font from the slide, its layout placeholders, and the slide master, so inherited designs match
PowerPoint. There you can fix imported styles: move or resize objects, edit text, change fonts,
colors, and backgrounds, add, duplicate, or remove styles, and press **Save template**.

**Make default** switches the template used by the editor's **New slide** menu. **New slide** opens
a menu with **Blank slide** and the styles from the default template. Choosing a style adds a new
slide with its own copy of the design and images.

Use **Design** in the editor's Slide panel to **Apply template style…** to the current slide, or
**Save slide as template style…** to capture the current slide in a template. Applying a style
keeps the slide's text in unlocked text boxes; locked template text boxes keep their own text. It
changes only the slide you apply it to. Other slides and archived decks keep their designs.
Template changes never alter saved decks.

## Fonts

`/fonts` (also **File → Fonts…**) lists built-in and uploaded fonts and lets you upload `.ttf`,
`.otf`, `.woff`, or `.woff2` files. Each family can have one normal and one italic file. Variable
fonts keep their full weight range from the file, and fonts with an italic axis also cover italic
text from one upload. When the selected font is variable, the format bar shows a **Font weight**
list. PowerPoint names that include a weight, such as “Grift Extra Bold”, map to the uploaded
variable family at that weight. Uploaded fonts load through `/api/fonts.css` on every page and in
PNG downloads. Use the same family name as in PowerPoint so an imported template keeps that font.
Fonts live in `SLIDES_ARCHIVE_DIR/fonts/`. Deleting a font does not change saved decks; slides that
use it fall back to Arial.

## Slide archive

Decks, uploaded images, templates, fonts, and the deck-library index live in `SLIDES_ARCHIVE_DIR`.
The app image ships only a blank starter slide plus the two short Telegram help recordings, and
contains no announcement deck files. On unRAID the template mounts
`/mnt/user/AVMandal Files/Sponsorship Slides Archive` at `/slides`. The app creates `decks/`,
`media/`, `fonts/`, `templates.json`, `fonts.json`, and `library.json` there. `DATA_DIR` keeps the
live room state, Telegram settings, and the approval queue. Images embedded in a PowerPoint, or
uploaded directly, can be up to 20 MB each; the importer checks extracted artwork before it creates
a deck.

## Tidy up

**Tidy up** compares slides that share the same background art (or the same layout when a deck has
no art). Each group gets a reference slide; the panel lists every text box whose font size or
padding differs from the matching box on the reference. You can review the changes, change the
reference, apply one group, or apply everything. Only font size and padding are changed — font
family, color, alignment, and box positions are untouched. Each apply is one undo step. Hidden
slides are excluded unless you tick **Include hidden slides**.

## Sponsorship digest

The **Digest** button connects the live deck to a text-only Telegram channel post. A slide is
included when it is visible, has text, and either mentions “sponsor” in a text box or is switched
on manually in the Slide panel. The inspector switch also lets you keep an automatically tagged
slide out, and **Use automatic tag** clears the override.

Message format, one text box per line and slides in deck order:

```text
Autumn 2026 Sponsorships

1. Presenting Sponsor
Example Name

2. Community Sponsor
Example Name

🕒 Updated Sun, Nov 8, 2026, 12:59 PM
```

Set it up with the token from @BotFather. Add the bot to the channel as an administrator with
**Post Messages**, post once in the channel, then use **Find from recent post** (or paste the
channel `@username`/ID). Turn on **Automatic updates**, **Save**, and **Sync now** once. The bot
only edits its own message; if that message is gone it posts a new one silently and removes the
old one when Telegram allows it.

Automatic updates are edit-driven. After a tagged slide changes, the post is edited in place once
the text has been quiet for five minutes. If editing continues, it still refreshes after 45 minutes
without an update. There is no fixed weekday or 30-minute polling schedule, and unchanged text is
not reposted.

## Telegram slide submissions

People can message the same bot a finished slide for announcements. Send `/start` for the bot's
instructions. A PNG or JPEG sent as a **file** (not a Telegram photo, which is compressed) goes
into the approval queue at `/approvals`; text sent in the caption travels with it, and the bot
replies that the image is awaiting AV review.

The welcome also has two buttons that play short screen recordings: exporting a slide from
PowerPoint as an image, and sending that image as a file instead of a photo. The clips live in
`public/telegram-help/` and are included in the build. They were recorded on a Mac, so their
captions note that Windows may look slightly different. After a file is queued, a **Send another
slide** button appears at the bottom of the chat and shows the welcome and help buttons again.

Only files sent to the bot enter this queue. Slides added or edited in the editor do not need
review. When AV accepts a submission, the server appends the image to the end of the live deck as
a full-slide background and messages the submitter; trashed submissions are never added and the
submitter is messaged too. If Telegram is unreachable during a decision, the review is still
saved and the Reviewed section offers a **Retry message** button. Queued submissions are visible
only in the approval panel; they are not shown on the lobby screen until accepted.

The bot uses long polling, so it does not need a public webhook. Keep the server running and the
bot token configured in **Digest**. Queue state is in `DATA_DIR/approvals.json`; accepted and
pending artwork is stored in `SLIDES_ARCHIVE_DIR/media/_shared/`.

> The app has no user login and is intended for a trusted LAN. Anyone who can reach `/approvals`
> can accept or trash submissions, so do not expose the port to the public internet.

The token is stored on the server in `DATA_DIR/telegram.json` with mode `600`, is never returned
to the browser, and is not part of the repository. Back that file up with the rest of `data`, or
re-enter the token after restoring a backup. To move an existing channel connection, copy
`telegram.json` too; re-entering only the token makes the new install send a new post because
the stored message ID is missing.

## Security

The app has no login and is built for a trusted LAN. These settings and habits keep that safe.

**Settings to turn on**

1. **`ALLOWED_HOSTS`**: set it to the names and IPs people use to reach the app. Without it, a
   malicious web page opened by someone on the LAN can use DNS rebinding to make their browser
   edit slides, because the same-origin check alone cannot tell that apart from normal use.
   If you use a reverse proxy, include the name the proxy sends in the `Host` header.
2. **`TELEGRAM_ALLOWED_USER_IDS`**: list the Telegram IDs of approved volunteers. Anyone else
   who messages the bot is told their own ID (at most once an hour) so they can send it to you,
   and nothing from them is stored. Add the IDs, then restart the container.
3. **BotFather**: turn off **Allow Groups** for the bot. The server also ignores group chats.

**What the app already does**

- Submissions are held for review. Only the web page at `/approvals` can approve them; Telegram
  buttons cannot.
- Each person can have at most `TELEGRAM_MAX_PENDING_PER_USER` slides waiting. The whole queue
  holds 100.
- Rejected images are deleted right away. Images from old submissions that are dropped from the
  queue are deleted too. Approved images stay because slides use them.
- Image uploads are checked by extension, declared type, and file signature. Active SVG is
  rejected, and media is served with a sandbox policy.
- The bot token is stored with mode `600`, never sent to the browser, and never committed.

**Still on you**

- Keep the app on a network that only trusted devices and volunteers can reach, not the admin
  VLAN, and firewall the port to that network. Anyone who can reach the app can edit slides,
  change the Telegram connection, and approve submissions.
- Add a login in front of the editor, `/approvals`, and `/api/telegram` (a reverse proxy with
  basic auth works) if the network is shared.
- Use TLS through a reverse proxy if the network is not fully trusted. Traffic is plain HTTP.
- Rotate the bot token in BotFather if it may have been exposed, and keep `data/` out of git.
- Run `npm test` after changing the server. It covers the host check, the Telegram allow-list,
  the per-person limit, and image cleanup.

To report a problem, contact the AV team directly rather than opening a public issue.

## Run it locally

Needs Node 20 or newer.

```sh
npm install
npm run build
npm start
```

Then open <http://localhost:8080>. Decks, images, and the deck index are written to
`SLIDES_ARCHIVE_DIR`; the room state and Telegram settings stay in `./data`. For local runs
`SLIDES_ARCHIVE_DIR` defaults to `DATA_DIR`, so the app opens with one blank starter slide until
you upload a PowerPoint or copy a deck into the archive.

For development, run the API server and the Vite dev server side by side:

```sh
npm run dev:server   # API + WebSocket on :8080 (restarts on change)
npm run dev          # client on :5173, proxies /api to :8080
```

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | HTTP and WebSocket port. |
| `HOST` | `0.0.0.0` | Interface to bind. |
| `DATA_DIR` | `./data` | Room state, Telegram settings, and the approval queue. |
| `SLIDES_ARCHIVE_DIR` | `DATA_DIR` | Decks, media, templates, fonts, and the deck-library index. Mount this on the share. |
| `DIST_DIR` | `./dist` | Built client. |
| `API_ORIGIN` | `http://127.0.0.1:8080` | Dev only: where Vite proxies `/api`. |
| `ALLOWED_HOSTS` | unset | Comma-separated names or IPs the app answers to, such as `slides.mandir.local,192.168.10.20`. Any other `Host` header gets HTTP 421. Loopback is only allowed for `/api/health`. Unset turns the check off and logs a warning. |
| `TELEGRAM_ALLOWED_USER_IDS` | unset | Comma-separated Telegram user IDs allowed to submit slides. Unset lets anyone who finds the bot submit and logs a warning. A value with no valid ID locks the bot for everyone. |
| `TELEGRAM_MAX_PENDING_PER_USER` | `5` | Most slides one person can have waiting for review (1 to 50). |

## Data

```
DATA_DIR/
  state.json             live room state; may cache the current deck
  telegram.json          bot token, channel, message IDs, update offset, and digest status (private)
  approvals.json         Telegram submission queue and review history (private)

SLIDES_ARCHIVE_DIR/
  decks/<fileId>.json    every saved deck
  media/<fileId>/<file>  uploaded slide art
  media/<tplId>/<file>   template art
  media/_shared/<file>   shared art, including Telegram submissions
  templates.json         slide templates and the default template ID
  fonts/<fontId>.<ext>   uploaded font files
  fonts.json             uploaded font names and styles
  library.json           archived deck IDs
```

`state.json` and the deck files are rewritten atomically (temp file + rename), so a power
cut leaves the previous copy intact. The archive is the canonical deck storage; back it up
by copying that folder. Deleting `DATA_DIR` resets the room to the blank starter deck; it
does not delete the archive.

## Docker

```sh
docker compose up -d --build
```

That builds `parsippany-slides:local`, keeps room state in `./appdata`, and mounts the deck
archive from `./Sponsorship Slides Archive`. Set `TZ`, `PUID`, and `PGID` in
`docker-compose.yml` if your host needs different values.

## unRAID

The app is a single container: one port, two mounted folders, no database. `unraid/parsippany-slides.xml`
is a Docker template, so it installs from the Docker tab and is managed there like any other
container (icon, WebUI button, start/stop, logs, autostart).

Every push to `main` builds a `linux/amd64` image with GitHub Actions and publishes it to
`ghcr.io/deep0d0/parsippany-slides:latest`.

The image contains only the app, a blank starter deck, and the two Telegram help recordings; the
archive is never copied into it. The repository and the `ghcr.io/deep0d0/parsippany-slides`
package are public, so unRAID pulls `latest` without a registry credential. They contain no
announcement deck files; the export recording shows a sample Diwali sponsorship deck, with
personal desktop details masked. The older image versions have been removed.

### 1. Install the template once

On a new install, copy the template from this project to the server:

```sh
cp unraid/parsippany-slides.xml /boot/config/plugins/dockerMan/templates-user/
```

Then in the web UI: **Docker** tab → **Add Container** → open the **Template** dropdown and
choose **ParsippanySlides** → check the Appdata path (`/mnt/user/appdata/parsippany-slides`),
the **Sponsorship Slides Archive** path (`/mnt/user/AVMandal Files/Sponsorship Slides Archive`),
and the port → **Apply**. Create the archive folder in the AVMandal Files share first, or let
the template create it, then copy the contents of the project's `Sponsorship Slides Archive`
handoff folder into it.

If ParsippanySlides is already installed with the old local image, open it in the Docker tab,
choose **Edit**, set **Repository** to `ghcr.io/deep0d0/parsippany-slides:latest`, add the
archive path mapping, and **Apply**. On first start the app copies any decks/images still in
appdata into the archive once. Telegram settings stay in appdata.

### 2. First start

Turn on **Autostart** in the Docker tab. Use the container's **WebUI** link to open the editor.
Logs, start/stop, and the resource readout all work from the same page.

### 3. Point the lobby at it

- Editor: `http://tower:8080/` (or the array's IP)
- Lobby screen for ProPresenter: `http://tower:8080/play`
- Desk remote: `http://tower:8080/remote`
- Second lobby screen: `http://tower:8080/play2`
- Second desk remote: `http://tower:8080/remote2`

If ProPresenter runs on another machine, use the server's LAN IP or hostname, not
`localhost`.

### Updating

In the Docker tab, open **ParsippanySlides** → **Check for Updates** → **Apply**. That pulls the
latest GHCR image and recreates the container; the archive and appdata are untouched. The
Community Applications **Auto Update** plugin can watch this container too.

### Building locally (optional)

If you want to build on the unRAID box instead of pulling the published image:

```sh
cd /mnt/user/appdata/parsippany-slides-src
docker build -t parsippany-slides:local .
docker rm -f parsippany-slides
```

Then start **ParsippanySlides** again from the Docker tab. If you use this path, change the
template's **Repository** back to `parsippany-slides:local`; otherwise Docker will keep pulling
the GHCR image.

### Showing up in the Apps tab

A template in `templates-user` shows up in **Add Container** and the Docker tab, which is
where day-to-day management happens. Getting it into the **Apps** tab's search is a separate
step: Community Applications only lists templates published in a public repository and
submitted to CA. The template file already has the fields CA needs; publishing it needs a
public GitHub repo with `<TemplateURL>` set to the raw XML URL, plus a CA submission.

### Permission error on /data or /slides

The container runs as `PUID`/`PGID` (99:100 by default) and fixes ownership of both mounted
trees on every start. If the log shows `EACCES: permission denied`, a mount is refusing that
change. Fix both on the host:

```sh
chown -R 99:100 /mnt/user/appdata/parsippany-slides '/mnt/user/AVMandal Files/Sponsorship Slides Archive'
```

Then restart the container. If the archive is on a filesystem that will not accept ownership
changes (some unassigned devices or network mounts), set **PUID** and **PGID** to `0` in the
template so the container runs as root.

### Networking notes

- Set **Allowed hosts** in the template to the names and IPs people use, and keep the app on
  its own VLAN or SSID. See [Security](#security).

- The app has no login. Keep it on the LAN, or put it behind a reverse proxy with its own
  authentication before exposing it to the internet.
- If you front it with a proxy (SWAG, Nginx Proxy Manager, Traefik), the proxy must pass
  WebSocket upgrades for `/api/room`, or live updates fall back to the 2-second poll. It must
  also send `X-Forwarded-Proto` (and `X-Forwarded-Host` if it changes the `Host` header) so
  same-origin checks accept edits from the public address.
- Container port `8080` is the only port the app needs.
