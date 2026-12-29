# Backups of production

Production data lives in one Convex deployment, and Convex keeps no automatic backups on the team's plan (Q21). The owner makes one by hand: weekly, and before a merge that changes stored data. No script, build or agent runs it.

## Make one

```bash
pnpm backup                  # to ~/onova-backups/klientite, or to $BACKUP_DIR
pnpm backup /mnt/d/backups   # or to a folder you name
```

It exports the production deployment with its files (`npx convex export --prod --include-file-storage`) to `klientite-<date>-<time>.zip`, which only you can read, and then checks it. It only reads production. A folder inside a git repo is refused: the file holds clients' names, phones and photos. Keep a copy off this computer, encrypted, and delete old ones: a client who was anonymized is still in a backup from before that.

Needed once: the repo linked to the Convex project (`.env.local` from `npx convex dev`) and `npx convex login`.

## Check one

```bash
pnpm backup:check ~/onova-backups/klientite/klientite-2026-12-28-1405.zip
```

Reads the whole file and says how many documents each table holds. It fails when the zip is cut or damaged, a table of `convex/schema.ts` is missing, a line isn't a document, or a stored photo doesn't match its checksum. `pnpm backup` runs the same check at the end, and renames a file that fails it to `klientite-<date>-<time>-FAILED.zip`: it is kept, but don't restore from it, and make a new one. An old backup may miss a table added since; that alone doesn't stop a restore.

## Restore

A restore replaces everything on production with what the backup holds: whatever was entered after it is lost. So:

1. Make a new backup of production as it is now, whatever its state, and check both files.
2. Check out the version of the app that was live when the backup was made, if the schema has changed since. An import is refused when the documents don't fit the deployed schema.
3. Tell whoever uses the app to stop entering things.
4. Import. The command shows what it will delete and asks before it does:

   ```bash
   npx convex import --prod --replace-all ~/onova-backups/klientite/klientite-2026-12-28-1405.zip
   ```

5. Open the app: a client, a job, a photo and Пари for this month.
6. Anonymize again whoever was anonymized after the backup was made.

A backup holds the tables and the stored files. It doesn't hold the code, the environment variables (`npx convex env list --prod`) or work that was scheduled. A stage whose jobs were on the move goes on with "Продължи преместването" in Settings → Етапи (D156). Clerk accounts aren't in it either; they don't change with a restore.

To try a restore without touching production, import the file into an empty deployment of its own, never into the shared dev one: it holds real people's data.
