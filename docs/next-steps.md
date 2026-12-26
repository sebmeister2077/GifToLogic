# Next steps: deploy, test and release

Do these in order. Each step says **where** to do it and **what to save where**.
Values you will collect along the way:

| Value | Example | Comes from |
| --- | --- | --- |
| `API_URL` | `https://giftologic-server.onrender.com` | Step 1 (Render) |
| `SITE_URL` | `https://gif-to-logic.vercel.app` (current) | Step 3 (Vercel) |

> The code is already committed and pushed to `origin/master`. Render and Vercel both deploy from that branch.
> Push again whenever a step below changes a file in the repo.
>
> **Already deployed?** The server must be redeployed after pushing (Render does it automatically from `master`). The mod's **Cancel** button and the in-game on/off switch need the new server; an older server still converts, but ignores cancels and leaves the switch out.

---

## 1. Deploy the server on Render

**Where:** <https://dashboard.render.com>

1. Sign in with GitHub and allow Render to access the `sebmeister2077/GifToLogic` repository.
2. Click **New → Blueprint** and choose the repository on branch `master`. Render reads [`render.yaml`](../render.yaml) and shows one service: **giftologic-server** (Docker, free plan).
3. Render asks for `ALLOWED_ORIGINS`, because it is marked `sync: false`. Enter `http://localhost:5173` for now; you will change it in step 4.
4. Click **Apply**. The first build takes about 5–10 minutes.
   - This is also the first real Docker build: Docker wasn't running when this was developed.
   - If it fails, copy the build log from the **Events/Logs** tab and send it to me.
5. When the service shows **Live**, copy its URL from the top of the service page. This is your **`API_URL`**.
   - It is usually `https://giftologic-server.onrender.com`.
   - If that name was taken, Render adds a suffix, e.g. `https://giftologic-server-x1y2.onrender.com`.
6. Check it in PowerShell:
   ```powershell
   curl.exe https://YOUR-API-URL/api/health
   # expected: {"ok":true,"version":"1.0.0","queue":0}
   ```
   The free tier sleeps after about 15 minutes idle; the first request after that can take ~1 minute.

**Optional smoke test.** Convert a GIF through the API from the repo root:
```powershell
$api = 'https://YOUR-API-URL'
$up = curl.exe -s -X POST -H "Content-Type: application/octet-stream" -H "X-Filename: test.gif" --data-binary "@path\to\some.gif" "$api/api/uploads" | ConvertFrom-Json
$job = Invoke-RestMethod -Method Post "$api/api/jobs" -ContentType 'application/json' -Body (@{ uploadId = $up.uploadId; options = @{ displayType = 'logic-display'; pixelScale = 4 } } | ConvertTo-Json)
do { Start-Sleep 1; $s = Invoke-RestMethod "$api/api/jobs/$($job.id)"; "$($s.status) $($s.progress)" } while ($s.status -notin 'done','error')
$s.stats
```

## 2. Save `API_URL` in the repo

**Where:** in the repo, then commit and push.

| File | Line | Change |
| --- | --- | --- |
| [`mod/scripts/api.js`](../mod/scripts/api.js) | 3 | `const DEFAULT_SERVER = "API_URL";` (only if it differs from `https://giftologic-server.onrender.com`) |
| [`README.md`](../README.md) | 68 | the default server URL mentioned in the *Mod* section |
| `apps/web/.env.local` (new, git-ignored, optional) | – | `VITE_API_URL=API_URL`. Only needed to run the local site against the deployed server; leave it out to use the local server. |

Then run:
```powershell
git add -A; git commit -m "Point mod at deployed server"; git push
```

## 3. Deploy the website on Vercel

**Where:** <https://vercel.com/new>

1. Import `sebmeister2077/GifToLogic` from GitHub.
2. In **Configure Project**:
   - **Root Directory:** set it to `./` (the repo root). [`vercel.json`](../vercel.json) sets the install command, the build command (`npm run build:web`) and the output folder (`apps/web/dist`).
     - Vercel may detect the monorepo and pick `apps/web` on its own. Change it back to `./`. Otherwise the install fails with `npm error No workspaces found`, because the npm workspaces are declared in the root `package.json`. To fix an existing project, go to **Settings → Build and Deployment → Root Directory**, then redeploy.
   - **Framework Preset:** leave it as detected or *Other*; `vercel.json` overrides it.
   - **Environment Variables:** add `VITE_API_URL` = **`API_URL`** (no trailing slash) for *Production* and *Preview*.
3. Click **Deploy**.
4. Check **Project → Settings → Build and Deployment → Node.js Version** is **22.x**. Vite 8 needs Node ≥ 20.19.
5. Copy the production domain from the project page, e.g. `https://giftologic.vercel.app`. This is your **`SITE_URL`**.

> `VITE_API_URL` is compiled into the site at build time. If you change it later, redeploy (**Deployments → ⋯ → Redeploy**).

## 4. Allow the website to call the server

**Where:** Render dashboard → **giftologic-server → Environment**

1. Set `ALLOWED_ORIGINS` = **`SITE_URL`**.
   - Use the exact origin: no trailing slash and no path.
   - Separate several origins with commas, e.g. `https://giftologic.vercel.app,http://localhost:5173`. Keep `http://localhost:5173` if you also want to develop the site locally against the deployed server.
   - Vercel *preview* deployments have different URLs and are blocked unless you add them too.
2. **Save Changes.** Render redeploys automatically (about 1–2 minutes).

The mod is not affected by this setting: it sends no `Origin` header and is always allowed.

## 5. Test the website

**Where:** `SITE_URL` in your browser

1. The badge under the title should go from *Waking up the server…* to **Server online**.
   - If it says *Server unreachable*, open the browser dev tools → Console. A CORS error means step 4 is wrong; otherwise check `VITE_API_URL` (step 3).
2. Drop a GIF, keep the defaults and click **Convert**. You should get the preview, stats and **Simulated accuracy ≈ 100%**.
3. Click **Copy schematic**. You will paste it in step 7.

## 6. Build and install the mod

**Where:** a terminal in the repo root

```powershell
node mod/package.mjs --install
```
- This creates `mod/build/GifToLogic.zip` and copies it into every Mindustry mods folder it finds: Steam's `steamapps\common\Mindustry\saves\mods` and `%APPDATA%\Mindustry\mods`. Set `MINDUSTRY_MODS_DIR` to use one specific folder.
- In PowerShell, `npm run package:mod -- --install` drops the `--install` flag, so call `node` directly.
- If unsure which folder the game uses, check *Mods → Open folder* in-game.
- Remove any older GifToLogic zip (e.g. `sebmeister2077GifToLogic.zip`, version 1.0-alpha). It has the same mod name and asks for UI Lib.

## 7. Test in Mindustry

Do this on **v7 (build 146)** and, if possible, **v8 / bleeding edge** (separate install).

1. Start the game, open **Mods**, and confirm **GifToLogic** is enabled. A **Gif To Logic** button should appear in the main menu and in the Schematics dialog.
2. **Mod flow:**
   - open the dialog;
   - check the server field shows `API_URL`;
   - select a GIF and click **Convert**;
   - the progress bar should go *Contacting server → Uploading → stages with % → Downloading schematic*, then an info box shows the stats and the schematic is saved;
   - convert again and press **Cancel** halfway: the bar disappears, the status says *Conversion cancelled.*, and **Convert** works again.
3. **Placement and playback.** Open a sandbox map (the custom game *Sandbox* rule gives free resources) and place the schematic. Check that:
   - all blocks are placed and every processor is linked to the display (tap a processor and look for the link line);
   - the animation plays at the expected speed and loops cleanly, with no flash at the loop point;
   - there is no tearing between strips (workers in sync);
   - on v7 with many processors, there is no flicker (display queue overflow);
   - flipping the switch below the display freezes the picture within about a second, and flipping it back restarts the animation in sync.
4. **Website flow:** Schematics → **Import schematic → Import from clipboard** with the string from step 5. Place it the same way.
5. **Edge cases:**
   - save and reload the world with a keyframe interval set (e.g. 10): the display should recover;
   - try a **tile logic display** and the **String ROM** encoding on v8;
   - try **world processors** in the map editor.
6. Note anything wrong, including the game version and settings used, and send it to me with a screenshot if you can.

## 8. Publish a release

**Where:** GitHub → repository → **Releases → Draft a new release**

1. Tag `v1.0.0` on `master`, and give it a title such as *GifToLogic 1.0.0*.
2. Attach `mod/build/GifToLogic.zip`.
3. For the notes, paste [`release-notes-v1.0.0.md`](./release-notes-v1.0.0.md).
   - If attaching the zip fails with *"Something went really wrong, and we can't process that file"*: rebuild it with `node mod/package.mjs`, wait until the draft has saved, and attach `mod\build\GifToLogic.zip` again (or try another browser or a private window without extensions).
   - Or skip the browser: install the GitHub CLI (`winget install GitHub.cli`), run `gh auth login`, then `gh release create v1.0.0 mod/build/GifToLogic.zip --title "GifToLogic 1.0.0" --notes-file docs/release-notes-v1.0.0.md`.

### Publish to the in-game mod browser

The in-game browser (*Mods → Browse*) reads [Anuken/MindustryMods](https://github.com/Anuken/MindustryMods), which is rebuilt every 2 hours from public repositories with the topic `mindustry-mod`. It only accepts repositories with `mod.json` at the root (or in `assets/`). The game also installs script mods by downloading the repository as a zip and expects `mod.json` at the top. Because the mod lives in `mod/` here, the [Publish mod](../.github/workflows/publish-mod.yml) workflow mirrors `mod/mod.json`, `mod/scripts/`, `mod/README.md`, `mod/icon.png` and `LICENSE` into a separate repository. One-time setup:

1. **Create the mod repository.** GitHub → **New repository**:
   - owner `sebmeister2077`, name `GifToLogic-Mod` (if you choose another name, change `MOD_REPO` in the workflow);
   - **Public**;
   - leave it **empty** (no README, `.gitignore` or licence; the workflow adds them).
2. **Add the topic.** On the new repository, **About → ⚙ → Topics** → add `mindustry-mod`.
   - Remove `mindustry-mod` from `sebmeister2077/GifToLogic`; the browser can't use it there.
   - Optionally turn off **Issues** in the new repository's settings, because its README sends people to this repository.
3. **Create a token.** GitHub → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**:
   - Repository access: **Only select repositories** → `sebmeister2077/GifToLogic-Mod`;
   - Permissions: **Contents → Read and write**;
   - choose an expiration date you'll remember; the workflow fails with an authentication error once the token expires.
4. **Save the token.** In `sebmeister2077/GifToLogic` → **Settings → Secrets and variables → Actions → New repository secret**: name `MOD_REPO_TOKEN`, value the token.
5. **Run the workflow.** **Actions → Publish mod → Run workflow**. Later it runs by itself whenever a push to `master` changes the mod. Check that the new repository now has `mod.json` at its root.
6. Within about 2 hours, **GifToLogic** should appear in *Mods → Browse* (search for it). You can check whether it is listed by searching [`mods.json`](https://github.com/Anuken/MindustryMods/blob/master/mods.json) for `giftologic`.
   - The mod icon (`mod/icon.png`, generated by `npm run brand`) appears in the browser only once the mod repository has at least 2 stars.
   - Players get updates when `version` in `mod/mod.json` is bumped.

## 9. Update the docs

**Where:** the repo, then commit and push.

| File | Change |
| --- | --- |
| [`README.md`](../README.md) *Web* section | Already links `https://gif-to-logic.vercel.app`. If the domain changes, update it there, in `apps/web/index.html`, `apps/web/public/robots.txt` and `sitemap.xml`, `SITE_URL` in `apps/web/src/components/About.tsx`, and `WEBSITE` in `mod/scripts/dialog.js`. |
| Google Search Console (optional) | Add the site at <https://search.google.com/search-console> (URL-prefix property; Vercel lets you verify with an HTML file in `apps/web/public`), then submit `https://gif-to-logic.vercel.app/sitemap.xml`. |
| [`docs/implementation-plan.md`](./implementation-plan.md) → *Open items* | Tick off what you finished, and add any issues found in step 7. |
| `mod/mod.json` | Bump `version` for each new mod release. |

## 10. Turn on usage analytics (optional)

**Where:** <https://posthog.com> and the Render dashboard. What gets sent is described in [`analytics.md`](./analytics.md).

1. Sign up for PostHog Cloud (the free tier includes 1M events a month). Pick **EU** or **US** hosting; EU keeps the data in the EU.
2. Create a project. When it asks to install a snippet or SDK, skip it: the server calls the capture API directly.
3. Copy the **Project API key** (`phc_…`) from *Settings → Project → General*.
4. In Render → **giftologic-server → Environment**, add:
   - `POSTHOG_KEY` = the `phc_…` key;
   - `POSTHOG_HOST` = `https://eu.i.posthog.com` for an EU project. Leave it unset for US (`https://us.i.posthog.com`).
5. **Save Changes**, wait for the redeploy, then convert something on the site. Within a minute, the event shows up in PostHog → **Activity** as `file_uploaded` and `conversion_finished`.
   - If nothing arrives, check the Render logs. At startup the server logs `Usage analytics on: sending to <host> with key phc_…` or `Usage analytics off`. After a failed send, it logs `PostHog capture failed`. PostHog silently drops events whose key belongs to the other region, so check that `POSTHOG_HOST` matches the region in your PostHog URL (`eu.posthog.com` → `https://eu.i.posthog.com`).
   - Opening the site sends nothing; only uploads and conversions do.
6. Build the insights listed in [`analytics.md`](./analytics.md#useful-insights) (for example, conversions per day broken down by `client`) and pin them to a dashboard.

The mod only reports its version (`client_version`) from the release that added the `X-Client` header. Older mods show up as `client = unknown`.

---

## Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| Render build fails at `npm ci` | The lockfile is out of date: run `npm install` locally, commit `package-lock.json`, and push. |
| Render build fails while downloading `ffmpeg-static` | The download failed during the build; redeploy (**Manual Deploy → Clear build cache & deploy**). |
| Site shows *Server unreachable* and the console shows a CORS error | `ALLOWED_ORIGINS` doesn't exactly match `SITE_URL` (step 4). |
| Site still calls `localhost:8787` | `VITE_API_URL` was missing at build time: set it (step 3) and redeploy. |
| Mod: "Could not reach the server" | The server is asleep (wait a minute and retry), or the server URL in the dialog is wrong. |
| Mod crashes the game | Read the newest file in `%APPDATA%\Mindustry\crashes` (or `last_log.txt` in the game's `saves` folder). On v8, check that the mod doesn't call a Java method that shares its name with a public field (Rhino picks the field, e.g. `HttpRequest.timeout`), and that the API still exists. |
| Conversion "took longer than 180s" | Lower the resolution, frames or colours, or raise `JOB_TIMEOUT_SECONDS` on Render. |
| Render instance restarts during big jobs | It ran out of memory (512 MB on the free tier): lower `MAX_TOTAL_PIXELS` or `WORKER_MEMORY_MB`, or use a paid instance. Users whose job was lost are told the server restarted. To tell everyone what happened, set `STATUS_NOTICE` on Render; the site and the mod show it under the server status. |
| "The conversion ran out of memory" | The job went over `WORKER_MEMORY_MB` and was stopped before it could crash the server. Lighter settings fix it; raise the limit only if the instance has spare RAM. |
