# Evenly: split expenses with friends

A mobile-first web app for sharing costs within groups. Everyone uses it on their own phone through a link, with no sign-up, and can install it to their home screen like a normal app.

## Features

- **Groups:** as many as you like (trips, flat, dinners), each with its own people, currency and balances.
- **Invites:** share a link. Friends open it, tap their name (or add themselves) and they're in.
- **Five ways to split:** equally (tick who's in, untick to exclude), exact amounts, percentages, shares (2 : 1 : 1), or by item from a receipt.
- **Flexible payers:** one person paid, or several people paid different amounts.
- **Add people from anywhere:** in the middle of adding an expense, or from settings.
- **AI receipt scanning:** take a photo and the items, prices, tax and tip fill in, ready to assign.
- **Multi-currency:** add expenses in any of about 30 currencies. Rates are fetched automatically for the expense date, can be overridden, and balances show in the group currency.
- **Debt simplification:** the fewest transfers needed to settle everyone up, with one-tap "record payment".
- **Days unpaid:** every debt shows how long it has been outstanding, turning amber after 7 days and red after 30. Payments clear the oldest debt first.
- **Payment links:** save someone's Monzo, PayPal or Revolut link and pay them from the settle-up screen.
- **Stats:** group total, your share, spending over time, by category and by person.
- **Activity feed:** who added, edited or deleted what, and when.
- **Statements:** a bank-style statement for each person, showing their balance before and after every expense and payment. Your balance after each item also shows in the expense list. Downloadable as CSV.
- **AI assistant:** type “I paid 60 for dinner, Sara pays double” or send a bill photo. It proposes the split, explains it in a few words, and saves only when you tap Add (or Edit first).
- **My spending:** a private page with your personal expenses plus your share of every group expense, monthly budgets per category, and CSV export.
- **Admins:** the group creator is admin and can make others admin. Admins rename the group, remove people (once they're settled up), add them back, and delete any expense. Everyone else can delete only what they added.
- **Install:** an Install button on the home page. The website link is the download.
- **Live sync:** changes appear on everyone's phone instantly.
- **Also included:** CSV export, search, dark mode, and installing to the home screen.

## Setup (about 20–30 minutes, all free tiers)

### 1. Create the database (Supabase)

1. Sign up at https://supabase.com and create a new project.
2. Open **SQL Editor → New query**, paste the whole of `supabase/schema.sql`, and click **Run**.
3. Go to **Authentication → Sign In / Providers** and turn on **Allow anonymous sign-ins**. This is what lets friends use the app without creating accounts.
4. Go to **Project Settings → API** and copy the **Project URL** and the **anon / publishable key**.

### 1b. Run the update (new features)

In **SQL Editor → New query**, paste the whole of `supabase/upgrade-2.sql` and click **Run**. It adds admins, removing people and personal spending. It keeps all existing data and is safe to run again. Until you run it, the app works as before and Settings shows a reminder.

### 2. Run it locally (optional)

```bash
npm install
cp .env.example .env      # paste in your Supabase URL and key
npm run dev
```

Open the address it prints. To test on your phone, use the "Network" address on the same Wi-Fi. Receipt scanning needs the server function, so it only works with `npx vercel dev` or once deployed.

### 3. Put it online (Vercel)

1. Push this folder to a GitHub repository.
2. At https://vercel.com, click **Add New → Project** and import the repo. Vercel detects Vite automatically.
3. Under **Environment Variables**, add:
   - `VITE_SUPABASE_URL`: your project URL
   - `VITE_SUPABASE_ANON_KEY`: your anon or publishable key
   - `ANTHROPIC_API_KEY`: from https://console.anthropic.com (needed for receipt scanning and the assistant)
4. Click **Deploy**. You'll get a link like `https://evenly-yourname.vercel.app`.

### 4. Use it

Create a group, tap the share icon, and send the link to your group chat. The website is also the app: tap **Install the app** on the home page (Android and computers install in one tap; iPhone shows the Add to Home Screen steps).

## Good to know

- **The link is the key.** Anyone with a group's link can join it, so share it only with the group. Devices that haven't opened the link can't see the group, and the database enforces this.
- **Lost phone or cleared browser?** Open the group link again and pick your name.
- **Receipt scanning and assistant costs:** each scan or assistant message is one Claude API call, usually a small fraction of a cent. Only people in your groups can trigger them. Both use `claude-haiku-5-5`, the cheapest Claude model, by default; to change the model, set `ANTHROPIC_MODEL` in Vercel.
- **Admin rights belong to a phone,** not a name, so nobody becomes admin by picking the admin's name. If the only admin clears their browser, the group has no admin until one is added back in Supabase (`group_admins` table).
- **My spending is private to one phone's sign-in,** so it doesn't follow you to another device. Use the CSV export as a backup.
- **Exchange rates** come from the European Central Bank via frankfurter.app. Weekend and holiday dates use the last published rate.
- **The group currency** is locked once expenses exist, so earlier conversions stay correct.

## Project structure

```
api/scan-receipt.js     server function: receipt photo → items (keeps your API key private)
api/assistant.js        server function: chat or bill photo → proposed split (Claude, structured output)
supabase/upgrade-2.sql  admins, removing people, personal spending
supabase/schema.sql     tables, access rules, live updates
src/lib/splits.js       the five split modes (exact to the penny, remainders distributed fairly)
src/lib/balances.js     balances, statements, debt simplification, days-unpaid tracking, stats
src/lib/proposal.js     checks the assistant's proposal with the app's own split maths
src/lib/currency.js     exchange rates
src/components/         screens: Home, NewGroup, GroupPage, ExpenseForm, SettleForm, Settings, tabs
```
