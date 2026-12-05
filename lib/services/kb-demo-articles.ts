// Demo knowledge base articles for a fictional company, Acme Robotics.
//
// Seeded by the setup wizard ("Seed demo data") so a trial install has
// something for search and the AI pipeline to work with. All names, links and
// addresses are made up (".example" domains never resolve).

export const DEMO_KB_ARTICLES: { title: string; bodyMd: string }[] = [
  {
    title: "Reset your password",
    bodyMd: `Forgot your password or got locked out? You can reset it yourself in about two minutes.

## Steps

1. Go to [the Acme sign-in page](https://login.acme-robotics.example) and click **Forgot password**.
2. Enter your work email address.
3. Approve the request in your authenticator app.
4. Choose a new password: at least 14 characters, not one you've used before.
5. Sign in again on your laptop and phone with the new password.

## Still locked out?

After 5 wrong attempts your account locks for 15 minutes. Wait, then try again. If you no longer have your authenticator app, reply to IT and we'll verify your identity by phone.`,
  },
  {
    title: "Connect to the VPN from home",
    bodyMd: `You need the VPN to reach shared drives and internal tools when you work away from the office.

## Steps

1. Open the **Acme Connect** app (it's preinstalled on every company laptop).
2. Click **Connect** and sign in with your work email.
3. Approve the sign-in in your authenticator app.
4. Wait for the shield icon to turn green.

## If the VPN keeps disconnecting

- Restart your home router and the laptop.
- Switch from Wi-Fi to a cable if you can.
- Make sure the laptop isn't going to sleep: plug it in during calls.
- Update Acme Connect from **Software Center**.

If it still drops more than once an hour, reply with the time it happened and we'll check the logs.`,
  },
  {
    title: "Set up multi-factor authentication (MFA)",
    bodyMd: `Every Acme account needs multi-factor authentication. It protects you if your password leaks.

## Steps

1. Install an authenticator app on your phone (any standard TOTP app works).
2. Go to [your security settings](https://account.acme-robotics.example/security).
3. Click **Add method**, then **Authenticator app**.
4. Scan the QR code with the app.
5. Type the 6-digit code to confirm.

## New phone?

Add the new phone **before** you wipe the old one: repeat the steps above on the new phone, then remove the old one from the list.`,
  },
  {
    title: "Broken or damaged laptop: what to do",
    bodyMd: `If your laptop is damaged (cracked screen, spilled drink, won't turn on), IT will repair or replace it. You can't fix hardware problems yourself.

## What to do now

1. Stop using it if there was liquid: unplug it and turn it off.
2. Email IT with what happened and your laptop's asset tag (the sticker on the bottom).
3. Back up anything that isn't in your cloud drive, if the laptop still works.

## What happens next

An IT agent will book a swap. Loaner laptops are available the same day at the Austin and Leeds offices; remote staff get a courier within two working days.`,
  },
  {
    title: "Add a shared printer",
    bodyMd: `Office printers are named after their floor, e.g. **AUS-2F-Color**.

## Windows

1. Open **Settings**, then **Bluetooth & devices**, then **Printers & scanners**.
2. Click **Add device** and wait for the list to load.
3. Pick the printer for your floor and click **Add**.

## Mac

1. Open **System Settings**, then **Printers & Scanners**.
2. Click **Add Printer** and choose your floor's printer.

## Print jobs stuck?

Cancel all jobs, turn the printer off and on, then print again. If the screen shows a paper jam you can't clear, reply with the printer's name.`,
  },
];
