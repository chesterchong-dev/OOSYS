# Notes for the developer

Node 22.18+ runs the TypeScript directly (no build). PostgreSQL 16. Pages are made on the server; `public/app.js` only adds comfort.

| File | What |
|---|---|
| `src/billing.ts` | Due days, charging, trying again, receipts, reminders. Read the note at the top before changing it |
| `src/cases.ts` | Cases, link, card, and `caseFor()`, the one place that decides who may see a case |
| `src/gateway/` | Stripe, and the pretended payment company of practice mode. Another company = one more file |
| `src/http.ts` | Server, forms, safety headers. Every address needs an access level |
| `src/pages/` | The screens |
| `sql/` | Database changes. Add a new file, never edit an old one |

- Money is in sen (whole numbers). Business time only through `src/time.ts`.
- Charge only through `start()` in `billing.ts`: the attempt is saved first and its id is the key for the payment company.
- Text from people goes into pages only through `html`.

Checks (they need PostgreSQL, and a database whose name ends in `_test`; it is emptied):

```bash
npm run typecheck && npm test && npm run test:screens
```

`test/stripe.test.ts` uses a pretended Stripe. The real one has not been used yet.
