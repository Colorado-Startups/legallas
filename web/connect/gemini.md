# Connect Gemini Enterprise to the room

Gemini Enterprise reaches the room as a custom MCP server. Google's custom MCP servers are Pre-GA: offered as is,
under Google's Pre-GA Offerings Terms, and their screens may change.

| Who | Does | When |
|---|---|---|
| The room's owner | Creates a client ID and secret for your firm | Once per firm |
| Your Google admin | Adds the room as an MCP server, 3 steps | Once |
| You | Sign in with your room email, 3 steps | Once |

Gemini Enterprise only, with your firm's work account. The Gemini app (`gemini.google.com`), AI Studio and the
Gemini CLI stay off unless the owner turns them on.

**The setup page:** `https://mcp.room.example.com/connect` (its Gemini Enterprise card has the values below)

**The link:** `https://mcp.room.example.com/mcp`

## What you do

Once your admin has added it (next section):

1. In Gemini Enterprise, ask about the room. When Gemini asks you to sign in to **Legallas counsel room**, follow
   its link.
2. On the sign-in page that opens, under **Email**, type the exact address your room invitation went to, not an
   alias or forwarding address. Choose **Send login code**, then type the code from your inbox. Ignore the
   **Cloudflare** button; it is for the room's owner.
3. On the next page, choose **Connect**.

Google does not publish what a member sees when a connector needs a sign-in, so Gemini's own wording in step 1 may
differ. Steps 2 and 3 are the room's pages.

No code? See [If the sign-in code doesn't arrive](README.md#if-the-sign-in-code-doesnt-arrive) (also on the setup
page, under Signing in).

Each passage the room returns carries its control number and page, with a link that opens that page in the room.
Ask Gemini to cite them.

Don't see the Legallas counsel room in Gemini Enterprise? Your admin has not added it yet, or has not enabled it for
you. Send them this page, or the setup page above.

### Good questions to start with

- "Give me an overview of the room, with cites."
- "Search the record for the key documents on [topic], and cite each one by control number and page."
- "Read the pages of [document] and summarize what it says, citing each page."
- In a case room: "List what the operative complaint alleges about [topic] and which documents bear on each allegation."
- "List the room's visuals, then explain the one on [topic], with cites."
- "Summarize the comment threads on [document] and what is still open."

### Good to know

- Read-only: your AI tool can search and read the room, including the visuals, the comment threads and, for apps
  that accept them, small original files. It cannot change, upload or delete anything.
- The connection lasts 30 days. Then your tool asks you to sign in again with a new code.
- Sign-in works from the United States only.
- Each member has 3,000 AI look-ups a day. The count resets at midnight UTC.
- The owner sees which documents were opened and through which AI tool, never what you asked.
- What your AI tool reads goes to your organization's AI provider under its agreement with them, the same as a
  document you paste in.

### Disconnect

Open `https://mcp.room.example.com/connections`, sign in with your room email, choose **Disconnect**.
Removing the connector inside Gemini alone does not end it on our side.

### If something goes wrong

If your connection fails, the owner is alerted and fixes it the same day. Text in quotation marks is exactly what the
sign-in page, the room's page or a tool's answer shows. A company room's own messages say "company room" where these
say "counsel room".

| You see | Why | Do this |
|---|---|---|
| "A code has been emailed to you", but no code arrives, or "This One-Time PIN has already been used" | The address is not the one the owner invited, or a mail scanner used the code first | See [If the sign-in code doesn't arrive](README.md#if-the-sign-in-code-doesnt-arrive) |
| "That account does not have access." | The code was mistyped, older than 10 minutes, or replaced by a newer one | Choose **Request new code** and type the newest code |
| "Sign-in works only from the United States." | You are outside the United States, or a VPN or firm network makes it look that way | Turn the VPN off or use a United States network, then ask Gemini again |
| "This room is private." | You signed in another way, for example with the **Cloudflare** button | Choose **Sign out**, start again from Gemini and use **Email** |
| "Sign in first" | The sign-in page was opened directly, not from Gemini | Start again from Gemini |
| "No access": "... which is not a member of the counsel room." | You signed in with an address the owner has not added | Sign in with your room address, or ask the owner to add this one |
| "App not allowed" | Gemini sent a sign-in callback the room does not know yet | Tell the owner; once they allow it, ask Gemini again |
| "This link cannot be used" or "This page has expired" | The sign-in took too long, or was opened twice | Start again from Gemini |
| "App details unavailable", "Connection not made" or "Something went wrong" | A passing fault on the room's side | Wait a minute and start again. If it repeats, tell the owner the time |
| Gemini asks you to sign in again | Your 30 days are up, or you disconnected | Follow its link and sign in again |
| "rate_limited: Too many tool calls in one minute." | More than 60 look-ups in a minute | Wait a minute, then ask again |
| "daily_limit: The daily limit for AI tool calls is reached." | 3,000 look-ups today | Wait until midnight UTC, or ask the owner if you need more |
| "not_a_member: This connection no longer has access to the counsel room." | Your room access was removed | Ask the owner |
| Gemini answers without citing the room | Gemini did not call the room for this question | Name the room in your question, for example "Search the Legallas counsel room for ..." |

## What your Google admin does once

A Gemini Enterprise admin:

1. Ask the room's owner for a client ID and secret for your firm. The owner makes them with Gemini Enterprise's
   callback, `https://vertexaisearch.cloud.google.com/oauth-redirect`, and sends the secret by a second route.
2. Sign in to Gemini Enterprise as an admin (the Business edition is at `business.gemini.google`). Choose
   **Settings & help**, select your team, then **Manage team** > **Connected apps** > **Add MCP Server**:
   - Server URL: exactly `https://mcp.room.example.com/mcp`. Name: the one on the setup page's Gemini Enterprise
     card, `Legallas counsel room` for a case room or `Legallas company room` for a company room. Choose **Next**.
   - Authentication: **OAuth 2.0**. Authorization URL `https://mcp.room.example.com/authorize`, Token URL
     `https://mcp.room.example.com/token`, the owner's Client ID and Client Secret, Scopes `case.read`. Leave
     Authorization URL Parameters blank.
   - Choose **Verify Auth**, then **Continue**. Pick a location under **Multi-region**, type a name under
     **Your data connector name**, and choose **Add**.
3. The connection starts disabled. Enable it for the room's members, and allow every tool if Gemini Enterprise
   asks. All are read-only, so allowing them all is safe.

Then each member signs in once, as in "What you do" above.

**Verify Auth** opens the room's sign-in page. The room sends a code only to the people the owner invited, so if you
are not a room member, no code reaches you: close it and tell the owner. Never have a member type their code into
your session: the connection would then belong to your account. If Gemini Enterprise will not continue without that
sign-in, the simplest fix is for a room member who is also a Gemini Enterprise admin to add it.

### Checklist

- [ ] Your edition shows **Add MCP Server** under **Manage team** > **Connected apps**. If not, tell the owner.
- [ ] The Server URL is exactly `https://mcp.room.example.com/mcp`, ending in `/mcp`, with nothing after it.
- [ ] Authentication is **OAuth 2.0**, with the owner's client ID and secret and Scopes `case.read`.
- [ ] Nobody but the member themself typed a room code into their Gemini session.
- [ ] The connection is enabled for every room member.
- [ ] Every tool is allowed: `legallas_search`, `legallas_case_overview`, `legallas_list_documents`,
  `legallas_get_document`, `legallas_read_pages`, `legallas_view_visual`, `legallas_get_comments`,
  `legallas_get_file`, `legallas_template` and, when listed, `legallas_search_law`.
- [ ] The addresses below are let through by your web and email filters.
- [ ] One member has connected and asked a question that came back with a control number and page.

### Let these through

| What | Value | Used for |
|---|---|---|
| Web | `mcp.room.example.com` | The connector and token URL (Google's servers call them) and the sign-in pages (members' browsers open them) |
| Web | `room.cloudflareaccess.com` | The email-code sign-in page |
| Web | `room.example.com` | The room itself: every cite links here |

For the sign-in code's sender, its sending IPs and the scanner exemption, see
[If the sign-in code doesn't arrive](README.md#if-the-sign-in-code-doesnt-arrive).

### If something goes wrong

Google does not publish the error messages of a custom MCP server, so the first column says what to look for.

| Gemini Enterprise shows | Why | Do this |
|---|---|---|
| A callback or redirect error at **Verify Auth** | Google used a callback other than `https://vertexaisearch.cloud.google.com/oauth-redirect` | Send the owner the callback it shows and the time. The owner allows it and adds it to your firm's client; then choose **Verify Auth** again |
| An authentication error after the room's sign-in | The client ID or secret was mistyped, or the owner deleted the client | Paste both again from the owner's message. Still failing: ask the owner for a new client |
| The room's sign-in page, and no code arrives | You are adding the server, and only invited members get a code | Close it (see above). Each member signs in from their own account |
| The server is added but no tools appear | The Server URL is wrong | Check it ends in `/mcp`, with no slash after it. Still nothing: send the owner a screenshot and the time |
| Members do not see the room | The connection starts disabled | Enable it for the room's members |
| Any other error | Not one this page knows | Send the owner a screenshot and the time; the server logs a code for every refusal |

Turning the connector on does not give anyone access to the room. Each member still signs in with their own room
email, and only people the owner has invited get through.

Gemini Enterprise's labels may read slightly differently in your edition; if a step has moved, tell the owner and they
will update this page.

## Appendix: technical details

**What Gemini Enterprise checks** (Google's custom MCP server page, read 2026-12-07):

| Google's limit | The room |
|---|---|
| Streamable HTTP only, no SSE | Speaks Streamable HTTP |
| Server and sign-in reachable over public HTTPS | Both are |
| No authentication, or OAuth 2.0 with a client registered in advance | OAuth 2.0; the owner issues one client per firm. Google does not use dynamic registration |
| Authorization URL as a base URL; Google adds the standard parameters | `/authorize`, no query string |
| Scopes required, space separated | `case.read`, the one read scope, granted whatever is asked |

**The callback.** `https://vertexaisearch.cloud.google.com/oauth-redirect` is a default callback since 2026-12-07,
matched exactly: no other path, port or subdomain. Every other Google callback is refused unless the owner lists it
in `MCP_REDIRECT_ALLOW`: the Gemini app (`gemini.google.com`, `business.gemini.google`), AI Studio
(`aistudio.google.com`) and the Gemini CLI's loopback callback.

**Refresh.** Google's page suggests the scope `offline_access` for a refresh token. The room issues one with every
grant, so `case.read` alone is enough.

**What Gemini receives.** Each tool's standard size: up to 20 pages or 60,000 characters of page text per read, and
up to 100 rows per list, each with a cursor for the rest. The room sends the visuals as images, as it does to Claude.

**Retention.** In a room set to "zero retention only", Gemini is refused until the owner lists the firm's client ID
in `AI_ZDR_CLIENTS`, as for Harvey.

**Turning it off.** A member disconnects on the connections page above. An admin deletes the server: in the
**Connectors & MCP Server** list, select it, then the options icon, then **Delete**. The owner deletes the firm's
client on `/admin/clients`, which ends every grant made through it at once.

**What Google does not publish, and how this setup copes.**

| Not published | How it is covered |
|---|---|
| What a member sees when a connector needs a sign-in | The steps name the room's own pages; Gemini's wording may differ |
| Whether Gemini Enterprise sends PKCE | The room requires PKCE (S256) only of a client without a secret. The firm's client has one, so either works ([security brief](security-brief.md), OAuth) |
| Whether **Verify Auth** must finish a sign-in | Covered under "What your Google admin does once" |
| The **Multi-region** options | Any; the room does not depend on it |
| What Gemini keeps of tool results | Not stated here. A zero-retention room refuses Gemini until the owner confirms the client |
| Connector error messages | The tables above go by what to look for; the server logs a code for every refusal |

### For the owner: the Gemini Enterprise client

1. When a firm's Google admin asks, open `https://mcp.room.example.com/admin/clients` and sign in.
2. Under **Add a client**, name it `Gemini Enterprise, <firm>`. Under **Redirect URIs**, paste
   `https://vertexaisearch.cloud.google.com/oauth-redirect`. Choose **Create client**.
3. Copy the secret it shows once. Send the client ID and secret to that admin only, the secret by a different route
   than the ID (a call, say).
4. In a room set to "zero retention only", Gemini is refused until you list the client ID in `AI_ZDR_CLIENTS`.
5. To cut a firm off, choose **Delete** beside its client. Its grants end at once; other firms keep theirs.

If Google moves the callback, the room refuses the new one, keeps it on `/admin/clients` for 14 days and emails you.
Allow it there only if the firm's Google admin confirms it is Google's, then add it to that firm's client.

### Sources

- Google, Gemini Enterprise, add a custom MCP server (Pre-GA; prerequisites, steps, field guidance, limits), read
  2026-12-07: https://support.google.com/g/answer/17106276
- The owner's decision of 2026-12-07: `docs/design/ai-connectors.md`, decision 14
- Cloudflare, One-time PIN login (the messages above), accessed 2026-10-20:
  https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/
