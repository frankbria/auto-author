# Mobile app: money and the app stores (still open)

**Still open: the owner decides.** v1 has no purchase flow. This lays out the options and the team's recommendation. Rates were checked on 2 Jan 2027 against
Google's Play Console help pages, Apple's EU announcement (18 Aug 2026) and a fee round-up checked on 11 Nov 2026
(payments-playbook.com). **Several rates are in court right now**: the US Supreme Court hears Apple's appeal on
11 Jan 2027. Check the live terms again before any store submission.

Today: Pro is **$49.00 a month** through Stripe on the web (live `/billing/plans`). Stripe's own fee is a few percent.

## The three ways to take money in a phone app

### A. Free companion app; people subscribe on the web (recommended)

- The app is free to download. You sign in with an account made on the web: the app's "Start your free trial" opens
  the web sign-up page. Nothing is sold inside the app.
- **Apple, outside the US:** allowed as a "free stand-alone companion to a paid web-based tool" (App Review Guideline
  3.1.3(f)), provided the app has **no purchase buttons and no calls to action to buy elsewhere**. That covers words as
  well as buttons. The server's trial refusals (`TRIAL_DENIAL_MESSAGES` in `backend/app/core/entitlements.py`) say
  "Upgrade to Pro to draft the rest of your book" and "upgrade to export…", so the app must show its own neutral text
  for every 402 and quota refusal, or the server must send a neutral variant to the app. A trial user at the limit sees
  a plain message, such as "Your free trial covered one chapter", with no Upgrade button and no upgrade wording.
- **What brings them back:** outside the US, the trial ends at a dead end in the app. That's allowed, but paying then
  depends on them returning to the web, where Upgrade is shown. No trial-end email exists today; one would be the
  obvious nudge (separate work).
- **Apple, US storefront:** since 1 May 2025, US apps may link to web checkout ("Upgrade at autoauthor.app"). Apple
  currently takes **nothing** on those purchases. That may change: Apple has proposed fees (5% for Small Business
  Program apps), and the Supreme Court case is pending (argument 11 Jan 2027). So drive the link from a **server
  switch** per storefront, to turn it off in minutes without an app release. Decide the storefront from the App Store
  account's country (StoreKit's storefront), not the phone's language or location. Before submission, check whether
  Apple wants particular wording or an entitlement for the link.
- **Google Play, US:** linking out to web checkout is allowed through Google's "external content links" program. Google
  charges **10% on subscriptions** bought within 24 hours of following the link, and you must report those purchases.
  Elsewhere, Play's normal rules apply: no link-outs without a regional programme.
- **Cost to us:** nothing beyond Stripe, except Google's 10% on US link-out subscriptions if we show the link there.
- **Trade-off:** the simplest by far. Plans stay in one place (Stripe), so no second billing system and no double
  subscriptions. But the app can't sell. A person who finds Auto Author in the App Store outside the US has to go to the
  web to pay, and the app can't even tell them to. The app helps people who have **already** chosen Auto Author keep
  going, which is the point of v1.

### B. Also sell Pro inside the app (Apple and Google in-app purchase)

- People can subscribe in the app with one tap. The web keeps selling through Stripe.
- **Fees on $49:** Apple 15% in the Small Business Program (under $1M a year; 30% otherwise, and 15% after a
  subscriber's first year anyway), so about **$41.65** to us. Google Play billing: 10% service fee plus a 5% billing
  fee on subscriptions in the US, UK and EEA, so also about **$41.65**. Stripe on the web keeps about $47.
  Outside the US it's worse: store prices include VAT or GST, while Stripe adds tax on top, so $49 in the app abroad
  nets less than $41.65.
- **Backend work:** the plan today is worked out from the Stripe subscription (`resolve_plan_for_price`,
  `backend/app/core/entitlements.py`). In-app purchases need a second source: Apple and Google server notifications,
  receipt checks, refunds, and a rule for someone who subscribes in both places. A service such as RevenueCat does much
  of this, at a cost per revenue. Either way it's roughly **2–4 weeks more**, plus ongoing support.
- **Pricing:** the same $49 earns about 15% less in the app. Charging more in the app is allowed, but it's a **price
  change**, so it's the owner's call.
- **Trade-off:** more sign-ups from people who find the app first, against a second billing system and 15% of that
  revenue.

### C. Sell only inside the app

Not recommended. It gives up Stripe's lower fee on every phone customer and splits the customer base without a reason.

## Other store costs and chores (either option)

- Apple Developer Program: **$99 a year**. Google Play developer account: **$25 once**. (Stable for years; check at sign-up.)
- Enrol as the business, not a person, so the store shows the company name. Apple asks for a D-U-N-S number for that,
  which is free but can take some days.
- Both stores need a privacy-label form, screenshots, a support address and the privacy-policy link. The privacy policy
  needs a line about voice recordings.
- Apple requires in-app account deletion, which exists (`DELETE /users/me`).
- Enrol in Apple's Small Business Program only if option B is chosen.

## The team's recommendation

**Option A for v1**, and show the US web-checkout link on iOS (0% today, behind the server switch) but not on Android at
first, where it costs 10% and adds reporting. With A the app earns nothing directly, so judge v1 by answers per user and
trial-to-paid among app users. Revisit B if a meaningful share of installs come from store search and don't convert on
the web.

*Reviewed by the team's product advisor on 2 Jan 2027, whose corrections are included.*
