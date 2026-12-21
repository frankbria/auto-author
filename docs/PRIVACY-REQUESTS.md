# Answering privacy requests

For whoever answers support@autoauthor.app. Privacy policy section 9 lists the
rights; this page covers the one that needs a command. People can download their
data and delete their account themselves, from their profile page.

## Someone objects to progress milestones (#1438)

Progress milestones are the dates an account first created a book, saw and used
an AI draft, met a trial limit and started a checkout. They rest on our legitimate
interests, so people can object. Nobody has to give a reason. Don't record one.

1. Make sure the request comes from the account's own email address. If it
   doesn't, reply to that address and ask.
2. On the server, run this with that address:

   ```bash
   docker compose exec backend python -m app.scripts.milestones_off ada@example.com   # staging
   /opt/auto-author-app/bin/compose exec backend python -m app.scripts.milestones_off ada@example.com   # production
   ```

3. Check it says "Progress milestones are off for this account, and the dates it
   had are deleted." "No account has that address" means nothing was changed: ask
   which address they signed up with.
4. Tell them it's done, and that copies of the dates can stay in our database
   backups for up to 35 days.

What it does:

- Deletes the dates at once and records none from then on, whatever they do.
- Leaves them out of the sign-up report completely, so a report run again for
  that week can count one fewer.
- Keeps one yes on the account (`milestones_off`), deleted with the account. If
  they delete it and sign up again, that is a new account: they need to ask again.
- "Download my data" then shows `"milestones_off": true` and no dates.

There is no command to switch it back on.

**After restoring a backup** ([`BACKUP-RESTORE.md`](BACKUP-RESTORE.md)), run the
command again for everyone who objected after that backup was made, before the
app is started again. While it's stopped, write `run --rm --no-deps backend` in
place of `exec backend`. The restored copy can still have their dates, and has
lost their objection. The requests are in the support mailbox.
