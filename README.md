# TubeScope

A remote MCP server that gives Claude, ChatGPT and other MCP clients YouTube research tools, using the official YouTube Data API v3. It calls no AI API: your connected AI does all the writing.

You need: a Google account, a GitHub account, a Railway account (check Railway's current pricing) and Claude or ChatGPT.

## Easiest way: Claude desktop app (no hosting)
1. Get an API key (step 1 below).
2. Double-click `tubescope.mcpb`, paste the key, click Install.

The steps after step 1 are only needed to host it online.

## 1. Get a YouTube API key
1. Open https://console.cloud.google.com and create a new project.
2. Go to **APIs & Services > Library**, search **YouTube Data API v3**, click **Enable**.
3. Go to **APIs & Services > Credentials > Create credentials > API key**.
4. Edit the key: under **API restrictions** choose **YouTube Data API v3** only. Save and copy it.

## 2. Make a secret token
This is the password for your server: at least 32 letters and numbers. Use a password manager's generator (no symbols), or if you have Node.js:

    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

## 3. Upload to GitHub
1. Unzip the download.
2. On https://github.com click **+ > New repository**, name it `tubescope`, choose **Private**, create it.
3. Click **uploading an existing file**, open the unzipped `tubescope` folder, select everything **inside** it and drag it in (`package.json` must end up at the top level of the repository).
4. Click **Commit changes**.

Never put your API key or token in any file in the repository.

## 4. Deploy on Railway
1. On https://railway.com choose **New Project > Deploy from GitHub repo** and pick `tubescope`.
2. Open the service's **Variables** tab and add:
   - `YOUTUBE_API_KEY` = your key from step 1
   - `MCP_AUTH_TOKEN` = your token from step 2
3. In **Settings > Deploy**, set **Healthcheck Path** to `/health`.
4. In **Settings > Networking**, click **Generate Domain**. If it asks for a port, use the number in the deploy log line `TubeScope listening on port ...`.
5. Redeploy, then open `https://YOUR-DOMAIN/health`. You should see `{"ok":true}`.

Railway detects Node.js and runs the install, build and start steps itself. No `railway.json` is included because Railway has deprecated that file.

### Optional: web search and Gemini
Add either or both in **Variables**. A tool appears only when its key is set.
- `TAVILY_API_KEY` adds `web_search` (default 30 searches a day, change with `WEB_SEARCH_DAILY_LIMIT`)
- `GEMINI_API_KEY` adds `ask_gemini` (default 50 requests a day, change with `GEMINI_DAILY_LIMIT`; model with `GEMINI_MODEL`)

Deploy, then remove and re-add the connector if the new tools do not show.

## 5. Connect
Your private server URL is:

    https://YOUR-DOMAIN/mcp/YOUR-TOKEN

**That whole URL is a password.** Do not screenshot or share it.

### Claude
1. Go to **Customize > Connectors > Add custom connector**.
2. Paste the private URL. For **Authentication** choose **No sign-in** (if you only see one screen with "Advanced settings", leave the OAuth fields empty).
3. Click **Add**, then turn TubeScope on in a chat with **+ > Connectors**.

On Team or Enterprise plans an Owner has to add it. If your dialog shows **Request headers** (a beta), the safer option is URL `https://YOUR-DOMAIN/mcp` plus a header named `authorization` with value `Bearer YOUR-TOKEN`.

### ChatGPT (on the web)
1. Go to https://chatgpt.com/plugins, click **+ > Add custom MCP server**.
2. Name it TubeScope and paste the private URL as the **Server URL**.
3. **Authentication: No authentication**. Accept the risk notice and click **Create as a plugin**.
4. Install the plugin, then type `@TubeScope` in a chat.

If you do not see these options, your plan or workspace may not allow custom servers.

### Other MCP clients
Use `https://YOUR-DOMAIN/mcp` with the header `Authorization: Bearer YOUR-TOKEN`. For Claude Code:

    claude mcp add --transport http tubescope https://YOUR-DOMAIN/mcp --header "Authorization: Bearer YOUR-TOKEN"

## Try it
- "Compare @channelone and @channeltwo."
- "Find outlier videos about home coffee."
- "Give me titles and a description for a Short about sourdough mistakes. Goal: views."
- "How much quota is left?"

## Tools and quota
Each day you get **100 search calls** and **10,000 units** for everything else, resetting at midnight Pacific time. Costs below are approximate and without caching.

| Tool | Search calls | Units |
|---|---|---|
| find_channels | 1 (0 for an @handle or URL) | 1 |
| get_channel, get_video, get_comments | 0 | 1 |
| get_channel_videos | 0 | 3 to 20 |
| compare_channels | 0 | 2 per channel, plus a few |
| search_videos | 1 per page | 1 |
| trending_videos | 0 | 1 or 2 |
| find_outliers (channels) | 0 | 3 per channel |
| find_outliers (query) | 1 | about 20 |
| keyword_research | 1 | 2 |
| score_title | 1 (0 after keyword_research on the same keyword) | 1 |
| get_title_brief | 1 | about 15 |
| quota_status | 0 | 0 |

Results are cached in memory (searches 12 hours, most other data 15 to 60 minutes). The cache and quota counter reset when the server restarts; Google Cloud Console shows the true usage.

## Limits to know
- **Scores are estimates** made by this server. The API gives no search volume, click-through rate or retention, and nothing here invents them.
- **Trending** covers only the Music, Movies and Gaming charts. YouTube removed the all-topics list from this API in July 2025.
- **Shorts** are guessed from length (3 minutes or less; 60 seconds for uploads before 15 October 2024). A short horizontal video is counted as a Short.
- **Long-form title briefs** use videos 4 to 20 minutes long.
- **"Top" channel videos** ranks only the newest uploads it scans (200 by default, 500 at most).
- YouTube changed view counting in 2025 and 2026, so old and new videos are not exactly comparable.
- Subscriber counts are rounded by YouTube.

## Security
- The secret in the URL is used because ChatGPT cannot send a fixed API key, and Claude's header option is not available to everyone. URLs can end up in logs, including your host's request logs. This server does not log them.
- To change the secret, edit `MCP_AUTH_TOKEN` in Railway, then remove and re-add the connector.
- Anyone with the URL can use up your quota, so keep it private.
- Text from YouTube (comments, descriptions) is written by strangers. Tool results tell the AI to treat it as data.

## YouTube's rules
YouTube's developer policies limit apps that calculate their own scores from API data unless you accept their **Derived Metrics** amendment (see https://developers.google.com/youtube/terms/derived-metrics-policy). Read it before using the scores, and especially before letting other people use your server.

## Problems
| Symptom | Fix |
|---|---|
| Deploy log says `Startup failed` | A variable is missing or the token is shorter than 32 characters |
| Client says unauthorized | The token in the URL does not match Railway |
| `API key not valid` | Re-copy the key; check the API is enabled |
| Quota used up | Wait for midnight Pacific |
| Tools look outdated | Refresh or re-add the connector |

## Run and test on your computer
Needs Node.js 22 or newer.

    npm ci
    npm test
    npm run build
    YOUTUBE_API_KEY=... MCP_AUTH_TOKEN=... npm start

(On Windows PowerShell set the two values first with `$env:YOUTUBE_API_KEY="..."` and `$env:MCP_AUTH_TOKEN="..."`.) `npm test` uses a fake YouTube API, so it needs no key and spends no quota.
