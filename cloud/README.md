# Cloudflare deployment

Follow the local setup first, then configure a reminder channel, role, and time in Discord. The cloud version supports channel reminders and stores birthday records and settings in Cloudflare D1. The bot may appear offline in Discord while slash commands remain available through its HTTP endpoint.

1. Create a Cloudflare account, verify its email, and select the Workers Free plan.
2. From `cloud/`, run `npm ci`, then `npm run login`. Open the verification URL Wrangler prints and authorize it. Keep `.wrangler/` private.
3. Run `npm run check` to verify the bundle. Run `npm run deploy` to provision the D1 database and schema. This first call may stop at the cutover check.
4. Stop the local bot. In PowerShell, set `$env:JANAMDIN_LOCAL_STOPPED='yes'`, then run `npm run deploy` again. The script imports the configured server's local records and reminder settings, stores the Discord token as a Worker secret, and switches Discord to the cloud interaction endpoint.
5. Check `/birthday setup view` and `/birthday me` in Discord. For code-only updates after activation, run `node cli.mjs deploy` from this folder. Do not re-import an old local snapshot.

Keep the local database, Discord token, Cloudflare session and migration files private. Cloudflare's [Workers Free limits](https://developers.cloudflare.com/workers/platform/pricing/) and [D1 limits](https://developers.cloudflare.com/d1/platform/pricing/) apply.
