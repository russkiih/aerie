# Connect Claude to your analytics

Ask Claude things like "what changed on my sites this week?" and let it read
your own Google Analytics numbers.

**This works on a computer** (Claude Desktop or Claude Code). It does not work in
the Claude phone app or on claude.ai in a browser, because the connection runs on
your computer. On a phone, use the **Ask Claude** copy button in Aerie and paste
into Claude.

**Where your data goes:** from Google to your computer, then into your Claude
chat. Aerie's servers see neither your Google sign-in nor your numbers. Emails,
phone numbers and ids in page paths are masked on a best-effort basis. That is not
a guarantee, so keep personal data out of your URLs.

You need [Git](https://git-scm.com/downloads), [Node.js](https://nodejs.org) 18 or
newer, and the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install)
(`gcloud`).

## 1. Get the code

```bash
git clone https://github.com/russkiih/aerie.git
cd aerie/mcp
npm install
pwd
```

Keep the folder that `pwd` prints. It is `AERIE_MCP_FOLDER` below.

## 2. Make a Google sign-in client (once)

Google normally blocks the `gcloud` tool's built-in client from reading Analytics
("This app is blocked"), so you make your own.

1. Pick a Google Cloud project you own. Any of your Firebase projects works. Its
   id is `YOUR_PROJECT_ID` below.
2. Turn on the two APIs:

   ```bash
   gcloud auth login
   gcloud services enable firebase.googleapis.com analyticsdata.googleapis.com --project=YOUR_PROJECT_ID
   ```

3. Open <https://console.cloud.google.com/auth/overview>, choose that project and
   fill in the app name and email. For **Audience** choose **External**, then add
   your own Google address under **Test users**.
4. Open <https://console.cloud.google.com/auth/clients>, choose **Create client**,
   type **Desktop app**, and download the JSON file. Keep it outside the Aerie
   folder and do not share it.

## 3. Sign in

Put the path to the downloaded file in this command. Use the Google account that
can see your Firebase projects and their Analytics.

```bash
gcloud auth application-default login --client-id-file=YOUR_CLIENT_FILE.json --scopes="https://www.googleapis.com/auth/analytics.readonly,https://www.googleapis.com/auth/cloud-platform"
```

Google may warn that the app is not verified. It is the client you just made, so
continue, and tick every permission it lists.

Good to know:

- `gcloud` insists on the broad `cloud-platform` permission. Aerie's analytics
  tools only read, but the sign-in saved on your computer could do more. For a
  strictly read-only sign-in, use a service account (below).
- To switch account, run the command again. Claude uses the new one from the next
  question; no restart is needed.
- This replaces any earlier `gcloud auth application-default` sign-in.
- While your Google app is in **Testing**, the sign-in expires after 7 days. Run
  the command again, or publish the app under **Audience** to avoid it.

### Or: a service account

1. Create a service account and a JSON key in the Google Cloud console, with the
   two APIs from step 2 turned on in its project.
2. Give it the **Firebase Viewer** role on each Firebase project it should see.
   That role can read much more than analytics, including Firestore data and the
   list of users, so treat the key like a password. Aerie asks Google only for
   read-only Analytics and Firebase access.
3. In Google Analytics, add its email as a **Viewer** of each property (Admin >
   Property access management).
4. Use the key's path as `GOOGLE_APPLICATION_CREDENTIALS` in step 4. Keep the key
   outside the Aerie folder.

## 4a. Claude Desktop

1. Open **Settings > Developer > Edit Config**. It opens
   `claude_desktop_config.json`.
2. Add this, with your own folder. If the file already has `mcpServers`, add only
   the `aerie` part inside it.

   ```json
   {
     "mcpServers": {
       "aerie": {
         "command": "node",
         "args": ["AERIE_MCP_FOLDER/server.mjs"]
       }
     }
   }
   ```

   On Windows write the path with `/` or `\\`. For a service account, add
   `"env": { "GOOGLE_APPLICATION_CREDENTIALS": "/path/to/key.json" }` after `args`.
3. Quit Claude Desktop completely and open it again.
4. Ask: "Use Aerie to tell me what changed this week."

## 4b. Claude Code

1. In the `aerie/mcp` folder, run:

   ```bash
   claude mcp add aerie --scope user -- node "$(pwd)/server.mjs"
   ```

   For a service account:

   ```bash
   claude mcp add aerie --scope user -e GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json -- node "$(pwd)/server.mjs"
   ```

2. Start `claude` and type `/mcp`. `aerie` should show as connected.
3. Ask: "Use Aerie to tell me what changed this week."

## If something goes wrong

| What you see | What to do |
| --- | --- |
| Not signed in, or the sign-in has expired | Run the command in step 3 again |
| Missing a permission | Run step 3 again and tick every permission |
| An API is not turned on | Run the `gcloud services enable` command in step 2 |
| No access to the Analytics property | Sign in with the account that has access, or add it as a Viewer in Google Analytics |
| Claude Desktop cannot start the server | Replace `"node"` with the full path that `which node` (Windows: `where node`) prints |
| "This needs the Firebase CLI" | Only the four project-setup tools need it: `npm install -g firebase-tools`, then `firebase login` |

If you signed in some other way and Google asks for a quota project, set
`AERIE_QUOTA_PROJECT` to `YOUR_PROJECT_ID` in the same place as
`GOOGLE_APPLICATION_CREDENTIALS` above.

## Your own event names

The funnel looks for common names such as `sign_up` and `purchase` (see
[event-standard.md](event-standard.md)). If yours differ, tell Claude: "in my-app,
signup is `workspace_created` and paid is `payment_succeeded`". Use a real payment
event for paid, never a trial. "Not tracked" never means zero.

If a step was counted wrongly for a while, add: "signup is correct from
2026-01-31". Days before that are then left out of rates and advice for that project. Claude
needs the date each time, and it does not apply when you ask about all projects at
once: there, that project's old numbers still count.
