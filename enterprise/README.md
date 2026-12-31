# GIS Pro Enterprise

The web side of GIS Pro: **web maps**, **stories**, **dashboards**, **portfolios** and **field apps**, with themes and branding you can change, plus a home page you lay out yourself and a gallery. Every page works on phones and tablets. It runs in two ways, and you can use both:

| | GitHub Pages site | Portal server |
|---|---|---|
| Where it runs | A GitHub repository, served free by GitHub Pages | Your computer or a server (Node.js) |
| Who can see content | Everyone: everything on the site is public | Per item: only me, the organization, or everyone |
| Who can edit | People with write access to the repository, signed in with a GitHub token | Portal accounts |
| Roles | Viewer (anyone), Creator (repository write access), Administrator (repository admin) | Viewer, Creator, Administrator, managed on the Members page |
| Teams | None | Teams of members who share content and GIS Pro projects |
| Setup | An empty repository and a token | `npm install` and `npm start` |

GIS Pro desktop publishes to either one: **Share → Publish → GitHub Pages** or **GIS Pro Enterprise portal**.

## Publish to GitHub Pages (like ArcGIS Online, on GitHub)

1. **Make an empty repository** on GitHub, for example `gis`. Public is simplest. A Pages site from a private repository needs a paid GitHub plan, and the site is still public.
2. **Make a fine-grained token:** GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token.
   - Repository access: **Only select repositories**, then pick the new repository.
   - Permissions: **Contents: Read and write**. Add **Pages: Read and write** so GIS Pro can turn Pages on for you.
3. In **GIS Pro desktop**, choose **Share → Publish → GitHub Pages**, enter `owner/name` and paste the token (or name an environment variable that holds it), then choose **Connect**.
4. The first time, choose **Set up the site**. This adds the GIS Pro web app to the repository and turns on Pages. The site will be at `https://owner.github.io/name/`.
5. **Publish** the map. Each layer becomes a hosted layer, and the web map keeps the symbology, labels, basemap, view and bookmarks. Rasters are published as images. Publishing again updates the same items rather than copying them.

Each publish is one commit. GitHub Pages rebuilds in about a minute. If Pages wasn't turned on (the token had no Pages permission), open the repository's **Settings → Pages**, choose **Deploy from a branch**, the `main` branch and the `/ (root)` folder.

**Editing on the site.** Anyone with write access opens the site, chooses **Sign in to edit** and pastes their own token. They can then make stories, dashboards, portfolios and web maps from the published layers. Saving commits to the repository. Creators edit their own items; repository admins also change the theme, the home page and anyone's items. To add people, add them as collaborators on GitHub.

**Adding published content to a desktop map.** Use **Add data → GIS Pro Enterprise / GitHub**.

**Tokens are never stored.** The desktop keeps the token in memory until GIS Pro closes, and saves only the repository name. The web site keeps it in the browser tab's session storage, so it's forgotten when the tab closes, and sends it only to GitHub. Neither ever writes it to the repository.

**Nothing published carries a secret.** GIS Pro never creates GitHub Actions secrets, environments or workflows; it only commits the site's files and turns Pages on. Before any publish (GitHub Pages from the desktop, the web site or the portal; Amazon S3; Azure Storage; or a folder), every file is checked for the token or keys in use, the portal's AI keys, and anything shaped like a secret: GitHub, AWS, Azure, Google, Slack, Anthropic and OpenAI-style keys, private keys, and tokens or passwords in web addresses (a layer whose tile address has `?access_token=…` in it, for example). If one is found, nothing is published, and the message names the file and the kind of secret, never the secret itself. Errors from GitHub or the cloud never repeat a key, and the hosting settings keep only names and addresses.

### What's in the repository

```
index.html, 404.html, assets/   the GIS Pro web app
.nojekyll                       serve files as they are
site/site.json                  the site index: organization, theme, people, items
site/items/<id>.json            each web map, story, dashboard, portfolio or layer
site/layers/<id>.geojson        hosted layer features (WGS 84)
site/files/<name>               images: covers, rasters, logos (PNG, JPEG, GIF, WebP)
```

These are plain files, so you can read the history, revert a change or copy the site with ordinary Git.

## Run the portal server

On a computer with GIS Pro, tick **Install GIS Pro Enterprise on this computer** in GIS Pro setup. Then open **GIS Pro Enterprise** from the Start menu or the desktop (or **Profile → GIS Pro Enterprise on this computer** in GIS Pro). The portal opens in its own window, runs at http://localhost:8790 while the window is open, and keeps its data in `%USERPROFILE%\.gispro\enterprise`. From Python: `gpropy.enterprise.serve()`.

To administer a portal from Python (members, roles, teams, content, layers, team projects, activity, GitHub Pages), use `gpropy.Enterprise`. See gpropy in the main README.

From the source folder:

```powershell
cd enterprise
npm install
npm start
```

Open http://localhost:8790. The first visit asks for an administrator account. To try it out with sample content (the Cedar Creek web map, dashboard, story and portfolio), run this after setup, then restart the server:

```powershell
node server/seed.mjs
```

Options: `node server/server.mjs --port 8790 --data ./data --dist ./dist`. All data is kept in `data/`: accounts, items, layers and uploads. Back up that folder.

- Passwords are stored as salted scrypt hashes, and sessions as hashes. An administrator can set a temporary password, which the member must change at their next sign-in.
- Use https (a reverse proxy such as Caddy or nginx) when the server is reachable from other computers.
- Desktop: **Profile → Sign in to GIS Pro Enterprise**, or **Share → Publish → GIS Pro Enterprise portal**, with the portal address and your username. GIS Pro remembers the address and username, never the password.

### Field apps

A field app collects data on a phone or a computer, like Survey123 and Field Maps: **Create → Field app**, then add questions in **Design**.

- Question types: short answer, paragraph, number, whole number, one choice, several choices, yes or no, rating, date, time, date and time, photos, documents, signature, notes and section headings. Each can be required, have a hint, a default (today and now for dates), limits for numbers, and *Show only when* another answer has a given value.
- Each app writes to its own hosted layer, *<title> (submissions)*, made for you: point, line or area, with a field per question, who sent it, when, the GPS accuracy and the attachments. Use the layer in web maps, dashboards and stories like any other.
- **Collect** places the location by GPS (with its accuracy, and follow mode), by tapping the map or by moving the map under the cross; lines and areas are drawn vertex by vertex. Photos come from the camera and are made smaller before upload; documents can be PDF, Office files, text, CSV, audio, video or zip, up to 25 MB each.
- Without a connection, submissions are kept on the device and sent when it's back online (Submissions shows what's waiting, with Send now and Discard).
- **Submissions** lists what was sent, with search, details, attachments, CSV download, a map, and change or delete for the people allowed to.
- Sharing: only me, the organization, teams or everyone. A public app can take submissions from people who aren't signed in, when the administrator allows that; they are rate limited. Settings choose whether collectors see everyone's submissions or only their own, whether they can change their own, whether the location is required, the thank-you message, and closing the app with a message.

### Members in bulk and usernames

**Organization → Members → Add in bulk** adds up to 1,000 members at once: type rows in the table, paste rows copied from Excel or Google Sheets, or upload a CSV (download the template). Columns: `name` (or `first_name` and `last_name`), `email`, `role` (viewer, creator or administrator), `teams` (separated by `;`) and `username` when you don't want the convention's. The results list each member's temporary password once, to copy or download; members change it at their first sign-in.

**Organization → Security and sharing → Username convention** sets how usernames are made: first initial and last name (`bgoodenough`), the same with the organization code (`bgoodenough_CA`), first.last, first name and last initial, or last name and first initial, with a preview. A second B. Goodenough becomes `bgoodenough2_CA`. Add member and bulk add suggest names from it, and *Require it* makes every new username follow it.

### Member tags

Administrators make the organization's member tags (**Organization → Members → Manage tags**), for example by department, office or certification, and give members any number of them from the Tags column. Renaming or deleting a tag changes it for every member. The member list filters by role, tag and team together, and the search box also matches tags and team names. **Add in bulk** takes a `tags` column (separate several with `;`).

### Content tags

The Gallery and My content show the tags on what's listed as buttons: click one or more to show only content with all of them. Searching also matches tags.

### Finding content

**Content** opens as a list showing each item's owner, type, views and last change. Search matches titles and owners. Next to the view switch (list, grid, table) are:

- **Owner**: a searchable list of everyone who owns content, with how many items each has.
- **Tags**: a search box listing every tag with how often it's used; tick tags to show only content that has all of them.
- **Sort**: recently updated, newest, oldest, most viewed, least viewed, title A–Z or Z–A, owner, or type.

### Exports

Every export (the activity CSV, member lists, layer downloads, survey results) asks where to save the file with the browser's Save As window where the browser has one (Chrome, Edge), and otherwise saves it to Downloads. In GIS Pro's desktop app, exported files go to your Downloads folder with a name that doesn't overwrite an earlier one.

### Logo

**Organization → Theme and branding → Show a logo in the header** can be turned off for organizations without a logo: the header then shows the name alone.

### Activity dashboard

**Organization → Activity dashboard** shows what administrators look after, for the last 7, 30, 90 or 365 days: active members, sign-ins (desktop or web) and failed sign-ins by account, new and deleted content, views by day and the most viewed content, field submissions by app, public content, storage, the most active creators, content by type and sharing, members by role, and a **Needs attention** list (failed sign-ins, temporary passwords not yet changed, members who never signed in or haven't in 90 days, a single administrator, content public for the first time, stale content). The full audit log is below it, with search, a filter by kind and CSV export. **Export all activity (CSV)** at the top downloads the whole activity log, every event since the portal was set up, with a column for each detail recorded.

### Views

Every item counts its views (once per visitor per item per day), shown on cards, item pages and in each app, and on the dashboard.

### Home page

**Organization → Home page** builds the home page from sections you add, hide, reorder and set up: a banner (height, alignment, overlay, buttons), the five apps with New and Browse, field apps to collect with, featured content (grid, row, list or a spotlight), recent content, content of one kind sorted by date or views, the organization's numbers, links and text. Any section can be tinted.

Until an administrator sets it up, the home page is the banner alone, full screen, with no buttons.

### Group layers in web maps

In a web map's **Layers** panel, layers can be grouped: open a layer in **Edit map** and choose its **Group** (or New group…). A group expands and collapses, has its own on and off switch and Zoom to group, and in edit mode a name, Up and Down and Ungroup. The legend shows each group's layers under its name, and dashboards and stories that show the map do too. Groups made in GIS Pro desktop come with a published web map.

### Phones and tablets

The header becomes a menu button, tables scroll sideways, dialogs fill the screen, the organization pages turn their side list into tabs, the web map opens with its layer panel closed, and the field app stacks the map above the form. On a phone, the browser's **Add to Home Screen** puts a field app's link one tap away.

### Teams

**Teams** in the header lists your teams. Creators make a team and pick its members; the owner and administrators change or delete it.

- Content shared with a team (**Share**, then tick the team) can be seen by its members, and its Creators can change it. Only the owner and administrators can delete an item or change who it is shared with.
- GIS Pro projects are shared from the desktop (**Profile → Share with team**). A project's page lists its versions, each one downloadable as a `.gisprox` package, and who is editing it. Administrators can stop someone's editing. Projects are never public, and the public GitHub Pages site leaves them out.

### Where to host the portal

The easiest start is GitHub (above, or `npm start` on one computer). Larger organizations run the portal server on their own servers or in the cloud, like a traditional GIS portal; `deploy/` has what each needs:

| Where | What to use |
|---|---|
| A Linux server or VM (AWS EC2, Azure VM, your data centre) | `deploy/gispro-enterprise.service` (systemd) behind `deploy/nginx-gispro.conf` or `deploy/Caddyfile` |
| Docker, Amazon ECS, Azure Container Apps, Kubernetes | `deploy/Dockerfile` and `deploy/docker-compose.yml` (the portal plus Caddy for HTTPS) |
| Windows Server | `deploy/install-windows-service.ps1` (a Windows service) and `deploy/web.config` for IIS as the front door |

Keep the `data` folder on a disk that is backed up (a mounted volume in containers). Behind a proxy or load balancer, start the portal with `--trust-proxy` (or `GISPRO_TRUST_PROXY=1`) so sign-in limits and the activity log see each visitor's address, not the proxy's.

### Public site

**Organization → Public site** publishes everything shared with **Everyone (public)** as a static site, wherever you host it:

- **GitHub Pages**: a repository, as below.
- **Amazon S3**, with an optional **CloudFront** refresh, or any S3-compatible store (an endpoint URL).
- **Azure Blob Storage**: the `$web` container of a storage account with static websites on, using a SAS URL.
- **Your own web server**: export to a folder and serve it with IIS, nginx, Apache or any static host.
- **Run the whole portal on a server**: not a read-only copy but the portal itself, with sign-in (see *Where to host the portal*).

Keys and SAS URLs are used for the one publish and never saved. From a terminal, keys come from the environment, as the AWS and Azure tools take them:

```powershell
$env:AWS_ACCESS_KEY_ID = "<key id>"; $env:AWS_SECRET_ACCESS_KEY = "<secret>"
node server/export.mjs --s3 my-bucket --region us-west-2 --cloudfront E123ABC
```

```powershell
$env:AZURE_STORAGE_SAS_URL = "https://account.blob.core.windows.net/`$web?<sas>"
node server/export.mjs --azure env
```

`--prefix` puts the site in a subfolder; `--endpoint` names an S3-compatible service.

### Put portal content on GitHub Pages

Publish everything shared with **Everyone (public)** to a repository in one commit, using the same token as above:

- In the portal: **Organization → Public site → GitHub Pages → Publish to GitHub**. The token is used for that request only.
- From a terminal:

  ```powershell
  $env:GITHUB_TOKEN = "<your token>"
  npm run github -- owner/name
  ```

Items made on the GitHub site itself are kept. Items the portal published before and no longer shares publicly are removed from the repository. To make a static copy for another host, use `npm run pages`, which writes `pages/`.

### Web maps in 3D

The **2D · 3D · Globe** switch at the top right of a web map tilts it into 3D or shows the world as a globe. 3D uses world elevation (Terrarium tiles from AWS Open Data) with hillshade; the gear sets the height exaggeration or turns world elevation off. Editors save the choice with the map.

**Any single-band raster can rise as a 3D surface**: a canopy height model, a DEM, temperature, depth. GIS Pro desktop publishes a raster's values with it; in **Edit map**, open the raster layer and tick **Show as a 3D surface**, with a height exaggeration. The surface rises by each cell's height above the raster's lowest value, so it stands up from the map with no wall at its edges.

**Basemaps** include **Imagery with labels** (roads, boundaries and place names over the imagery).

### Map widgets

In **Edit map → Widgets**, GIS Pro suggests widgets for each layer from its fields: a count with totals (*Parcels in view: 73, 146.5 acres*), a bar chart for a category such as zoning, a histogram for a measurement, a filter, a time slider for dates, and a list that zooms to features. *Make your own* picks the type, layer and field. Widgets count what's in view and update as you pan. Clicking a bar, a histogram range, a filter value or a time range filters the map, and the other widgets follow, for everyone looking at the map.

### AI assistance

The portal can use an AI model for light help, all of it suggestions that you accept or edit:

- **Summaries and tags** when you publish or create an item, so content is easy to find with the tag filter.
- **Writing help** in stories, portfolios and item descriptions: improve, shorten, or change the tone.
- **Ask about the map** in web maps and dashboards: questions about what the layers hold.
- **Field collection**: help writing notes, and drafting a survey from a sentence ("culvert inspections: condition, blocked, photo").

**Organization → AI** has the master switch (AI is **off** until an administrator turns it on), a switch for each feature, the model provider and model, the key and a test. Changes take effect when you press **Save**. Once AI is on, the buttons show for everyone, even before a provider is set up; until then they say what's missing.

Use any model provider:

| Kind | Providers | Set up |
|---|---|---|
| Cloud | Anthropic (Claude), OpenAI, Azure OpenAI, Google Gemini, Mistral, Groq, OpenRouter, xAI, DeepSeek, Together AI, GitHub Models | An API key; Azure also needs the resource's endpoint and the deployment name as the model |
| Cloud | Amazon Bedrock | A region and a model ID; the server's AWS credentials (`AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`) or a Bedrock API key (`AWS_BEARER_TOKEN_BEDROCK`) |
| Your own servers | Ollama, LM Studio, llama.cpp, vLLM, or any OpenAI-compatible server or gateway | The server address; a key only if your server asks for one. Nothing leaves your network |

**List models** asks an OpenAI-compatible provider which models it has. The key stays on the server and never reaches browsers: set the provider's environment variable for the portal (for example `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AZURE_OPENAI_API_KEY`, `GEMINI_API_KEY`, or `GISPRO_AI_KEY` for any provider), or paste it on the page for any provider and **Save**. With **Keep it on this server** (on by default) the key is kept encrypted: with Windows DPAPI for the server's account on Windows, in the login Keychain on macOS, and elsewhere in an AES-256-GCM file whose master key is kept outside the portal's data folder (in `~/.config/gispro-enterprise`, or `GISPRO_SECRET_DIR`, or from `GISPRO_SECRET_KEY`), so a copy or backup of the data folder alone holds no usable key. Turned off, the key is in memory until the portal restarts. A key entered on the page is used before the environment variable. Each provider keeps its own key, and a key can be added for a provider before switching to it. Cloud providers bill the key's account per request. Each request is logged in the activity log as "used AI", with the kind of help, never the text.

## Develop

```powershell
npm run dev        # the web app with hot reload (start the server too for /api)
npm run build      # type-check and build dist/
node --test server/test/
```

The tests run against a local stand-in for the GitHub API (`server/test/mock-github.mjs`), so they never touch GitHub.

## License

Apache-2.0, like the rest of GIS Pro. See [LICENSE](../LICENSE) and [NOTICE](../NOTICE).
