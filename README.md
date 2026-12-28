# Discord Birthday Bot

A Discord bot that posts a role-tagged reminder in a selected channel one day before each saved birthday. Members register privately using just the day and month. Administrators choose the channel, reminder role, and local time. The project includes a Node.js/SQLite runtime and an optional Cloudflare Workers/D1 runtime that works while your PC is off.

## Local setup

1. Install Node.js 22.13 or newer and run `npm ci`.
2. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications). Enable **Server Members Intent** under **Bot** for the local runtime. Install the app in your server with the `bot` and `applications.commands` scopes.
3. Copy `.env.example` to `.env`. Fill in the bot token, application ID, and server ID. Keep `.env` private.
4. Run `npm run register`, then `npm start`.
5. Give the bot **View Channel** and **Send Messages** in the reminder channel. For role notifications, the chosen role must be mentionable or the bot must have **Mention @everyone, @here, and All Roles** in that channel. The bot limits each reminder to the configured role mention.

An administrator can configure the server with:

```text
/birthday setup moderator-role role:@Moderators
/birthday setup channel channel:#birthday-reminders
/birthday setup schedule timezone:Asia/Kolkata time:20:00
/birthday setup view
```

Members use `/birthday add day:15 month:8` and `/birthday me`. Staff can edit or delete records. Administrators can change the schedule with `/birthday setup time time:21:30`. Channel announcements are visible to all members who can view the configured channel.

## Cloud hosting

The [cloud setup guide](cloud/README.md) covers deployment to Cloudflare Workers and D1. The cloud version checks reminders every minute and does not need a persistent Discord Gateway session.

Run `npm test` to verify both runtimes. The tests use local SQLite and mock Discord requests.
