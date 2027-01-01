# RentLink (working name)

Rent and other regular payments, collected by themselves.

| Who | What they do |
|---|---|
| **Owner** | Makes an account, sets up where the rent goes, makes a case (tenant, amount, how often, first day), adds the agreement, sends the link |
| **Tenant** | Opens the link, makes an account, agrees, adds a card. After that everything is automatic |
| **Staff** | See all cases, payments, people and emails, and what needs attention |

## Try it on your computer

You need Docker. In this folder run:

```bash
./start.sh
```

It asks for your name and email, and shows a link for your staff password. Then open http://localhost:4200.

It starts in **practice mode**: no real money moves, and you choose a practice card. Under **Practice** (staff), you can move the clock forward to see reminders, automatic payments and new tries without waiting.

## How payments work

- Payments start at 9:00 in the morning (Malaysia). Payments that are already due when the tenant agrees are shown first, then charged at once.
- The tenant gets a reminder some days before (the owner chooses how many).
- **Paid:** both get a message, and a PDF receipt is added to the case.
- **Failed:** both get a message, and it is tried again the next day, 3 times at most (`MAX_RETRIES`). The tenant can also press "Pay now" or change the card.
- **No clear answer from the payment company:** the same request is repeated with the same key, so nobody pays twice. After 23 hours staff must check it.
- After the tenant agreed, amount and days cannot be changed. End the case and make a new one.
- Card numbers never reach this system. Stripe keeps them.

## Real cards

The rent goes **straight to the owner**. Every owner gets an own Stripe account, and the tenant pays into it. The money never passes through the company. Stripe takes its fee from the owner, and refunds and disputes belong to the owner too. They are handled in the owner's Stripe dashboard and do not appear here yet.

1. Make a Stripe account for the company, and turn on **Connect** in it (this makes the company a platform).
2. Ask Stripe if private owners without a registered business may join in Malaysia.
3. Put the key in `STRIPE_SECRET_KEY` in the file `.env` and run `./start.sh` again. Begin with a test key (`sk_test_...`).

An owner must finish the details at Stripe before making a case. If Stripe stops an account later, all payments of that owner wait, the tenant is not blamed, and the payments that were missed are charged when the account works again.

Use a fresh, empty database for real use, not the one you practised with.

## Backup

```bash
./backup.sh
```

## For the developer

See [CLAUDE.md](CLAUDE.md).
