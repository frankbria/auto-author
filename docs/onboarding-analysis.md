# From a first visit to paid Pro

Review for #1381 · updated 19 December 2026 UTC · source at `80fcb307`, fixes checked on staging at `5e067079`

**Hold the campaign.** A new user on staging can now sign up, verify their email, create a book, write a chapter on desktop or an emulated phone, and reach the upgrade page. Seven pull requests fixed the defects this review found on that path. All are merged and were [checked on staging](#after-the-fixes) on 19 December 2026. None has been deployed to production.

The main blocker is now the AI. Staging's AI provider account is out of credit ([#1312](https://github.com/frankbria/auto-author/issues/1312)), so nobody has seen an outline, interview question or draft generated there during this review. Those steps are the product's main benefit. Three other things are unproven: signup email in production, a hosted Stripe payment, and cancelling in the Stripe portal. Prove all four before inviting participants.

**Activation occurs when an author first sees a generated chapter preview based on their own interview answers.** At that point they can judge the writing. Creating a book or starting a model request tells us little about perceived value. Applying the draft and finding it after reopening are stronger, later signs. Compare subsequent paid conversion for authors who reached preview versus those who did not, allowing for early purchases and selection bias. This review has not yet observed that moment in a browser, because AI requests were blocked to avoid spending.

No usage records were queried. There are no observed abandonment rates, time-to-draft estimates or conversion lifts here. Priorities reflect likely consequences and effort.

## Public evidence

- Staging returned HTTP 200 for the landing page, pricing and signup. This establishes page availability only.
- All three trial links on the public landing page and all three on pricing use `/auth/sign-up`. The form returned HTTP 200. Relative links keep visitors on the site where they started.
- Verify every entry path reaches the supported signup service. No form was submitted in production. Deployed revisions are unknown.
- Email verification is required. A provider failure can leave the signup response unchanged (`frontend/src/lib/auth.ts` lines 58 and 94–106, `lib/email.ts` lines 153–166). A successful page load or submission alone cannot prove signup works. Verification email arrived on staging, which does not prove delivery in production.

### Public page screenshots and timing

Design used Chromium at 1440 × 900 and emulated a Pixel 7 at 412 × 839 on an unthrottled connection. Each number below is the median of five fresh contexts with HTTP caching disabled, from navigation start through the load event. An interrupted run was discarded. These are lab loads, not time spent reading or completing the task.

| Page | Desktop | Emulated mobile |
|---|---|---|
| Landing | [323 ms](onboarding-1381/proof/staging-landing-desktop.png) | [390 ms](onboarding-1381/proof/staging-landing-mobile.png) |
| Pricing | [330 ms](onboarding-1381/proof/staging-pricing-desktop.png) | [288 ms](onboarding-1381/proof/staging-pricing-mobile.png) |
| Signup | [296 ms](onboarding-1381/proof/staging-signup-desktop.png) | [354 ms](onboarding-1381/proof/staging-signup-mobile.png) |
| Invalid fields | [Screenshot](onboarding-1381/proof/staging-signup-invalid-desktop.png) | [Screenshot](onboarding-1381/proof/staging-signup-invalid-mobile.png) |

One header trial click to a visible email field took 266 ms desktop and 188 ms mobile including automation overhead. The slowest mobile landing load took 1,744 ms. The [timing samples](onboarding-1381/proof/staging-timings.json) and [screenshot gallery](onboarding-1381/1381-gallery.md) accompany this report.

These screenshots and timings were taken before the fixes. The hero button was visible on both screens. The nearby export promise leaves out the Pro requirement that pricing makes explicit. The cream and orange presentation then switches to a dark, unbranded “Create Account” form with no way back to pricing on the form. It drops the one-chapter offer, no-card reassurance and upcoming email step. The invalid email and password mismatch messages were clear. The effect on signup is unknown. #1386 and #1387 have since fixed the missing offer, email step, branding and Pro wording.

## Signed-in staging walkthrough

This section records staging before the fixes. [After the fixes](#after-the-fixes) has the repeat check.

Design walked the path on staging on 19 December 2026, 01:41 to 01:58 UTC, with one disposable account per device and the same two browser setups. AI requests were blocked in the browser and no card details were entered. Both accounts were deleted afterwards.

| Step | Desktop | Emulated mobile | What happened |
|---|---|---|---|
| Submit signup to “Check your email” | [0.8 s](onboarding-1381/proof/walkthrough/01-check-email-desktop.png) | [0.9 s](onboarding-1381/proof/walkthrough/01-check-email-mobile.png) | |
| Verification email arrives | 20.4 s | 4.8 s | |
| Open the link to dashboard | [1.8 s](onboarding-1381/proof/walkthrough/04-empty-dashboard-desktop.png) | [1.6 s](onboarding-1381/proof/walkthrough/04-empty-dashboard-mobile.png) | Signed in automatically |
| Create book to book page | [3.2 s](onboarding-1381/proof/walkthrough/06-new-book-desktop.png) | [2.8 s](onboarding-1381/proof/walkthrough/06-new-book-mobile.png) | An empty title gets “Title is required” |
| Summary typed to saved | 1.2 s | [1.3 s](onboarding-1381/proof/walkthrough/11-summary-ready-mobile.png) | Still there after a reload |
| AI outline, interview questions and draft | Not tested | Not tested | AI requests were blocked |
| Hand-typed outline saved to chapter open | [4.9 s](onboarding-1381/proof/walkthrough/16-manual-outline-desktop.png) | [2.9 s](onboarding-1381/proof/walkthrough/16-manual-outline-mobile.png) | Reached by typing the page's address |
| Chapter typed to saved | [3.2 s](onboarding-1381/proof/walkthrough/19-chapter-saved-desktop.png) | [Blocked](onboarding-1381/proof/walkthrough/17-chapter-workspace-mobile.png) | Desktop text was still there after leaving and returning |
| Export refused on the trial | [0.6 s](onboarding-1381/proof/walkthrough/22-export-refused-desktop.png) | [0.6 s](onboarding-1381/proof/walkthrough/22-export-refused-mobile.png) | The button had to be focused by script, then Enter pressed |
| Billing page | [Reached](onboarding-1381/proof/walkthrough/23-upgrade-desktop.png) | [Reached](onboarding-1381/proof/walkthrough/23-upgrade-mobile.png) | Upgrade stays disabled until the renewal terms are accepted |
| Stripe sandbox page | [Reached](onboarding-1381/proof/walkthrough/24-stripe-sandbox-desktop.png) | Not tried | Showed $49.00 per month. No payment was completed |

Each timing is a single automated run on a fast connection, so treat it as an indication only. None includes the time a person needs to read, decide or write.

### Three defects confirmed in the browser

1. **Book page links lose the book ([#1388](https://github.com/frankbria/auto-author/issues/1388)), on both devices.** “Complete Book Summary”, “Generate TOC” and “Generate Table of Contents” all lead to [“Failed to load book details”](onboarding-1381/proof/walkthrough/07-link-complete-summary-desktop.png) ([mobile](onboarding-1381/proof/walkthrough/07-link-complete-summary-mobile.png)). Try Again cannot help, because the address has no book ID. Both outline links fail even when the summary is ready. The way round is “Start with Book Summary” or “Edit Book Summary”, then “Continue to TOC Generation”. The book page also offered the outline for a 9-word summary that the [summary page rejects](onboarding-1381/proof/walkthrough/08-summary-short-desktop.png).
2. **The chapter workspace does not work on phones ([#1390](https://github.com/frankbria/auto-author/issues/1390)).** At 360, 390 and 412 px the [editor has no width](onboarding-1381/proof/walkthrough/17-chapter-workspace-mobile.png) and other controls cover the Interview Questions tab. At 600 px the editor is 59 px wide. On phones the page also grows sideways to about 464 px. In portrait, a phone user can neither write nor reach the interview, so they cannot reach activation. Landscape was not tested. The chapter picker and writing area share one row (`components/chapters/ChapterTabs.tsx` 240).
3. **The final Export button is off the screen, on both devices.** The [dialog](onboarding-1381/proof/walkthrough/21-export-options-desktop.png) ([mobile](onboarding-1381/proof/walkthrough/21-export-options-mobile.png)) is taller than the window and does not scroll (`components/export/ExportOptionsModal.tsx` 201). On a 900 px high desktop window the button starts at 1,132 px. Trial users therefore miss the message that explains Pro and links to Billing. **Pro accounts are affected too.** A local account set to Pro, running the same code, could not scroll to the button either. Reported as [#1396](https://github.com/frankbria/auto-author/issues/1396).

### Recovery and smaller findings

- Signing in before verifying says that a new link has been sent (mobile). The expired-link page explains how to get a fresh one. That page was opened directly, not after a real expiry.
- Reloading “Check your email” returns to an empty signup form (mobile).
- When the outline request fails, the screen offers only Try Again. A hand-typed outline works, but Edit TOC appears only once chapters exist. The failure was caused by blocking AI requests and is not a staging fault.
- A new chapter opens on a blank editor, not on Interview Questions, the step that leads to activation.
- The sample summary describes a fantasy novel in a non-fiction product.
- After a book is created, the message says to click “Open Project”, which is not on that page.
- After writing is saved, the dashboard card still says “Ready to start writing!”.
- Separately, local tests showed that signing out on a slow connection can land on sign-in instead of the home page. The user is still signed out ([#1391](https://github.com/frankbria/auto-author/issues/1391), since fixed).

## After the fixes

Design repeated the affected steps on staging on 19 December 2026, 07:04 to 07:20 UTC, after `5e067079` was deployed. The setup was the same: two browser setups, a new disposable account for each, AI requests blocked and no card details. Both accounts were deleted afterwards.

| Check | Desktop | Emulated mobile |
|---|---|---|
| Signup shows the free offer and the email step (#1386, #1387) | [Pass](onboarding-1381/proof/after-fixes/02-signup-desktop.png) | [Pass](onboarding-1381/proof/after-fixes/02-signup-mobile.png) |
| Outline and summary links keep the book, and a 9-word summary no longer offers the outline (#1388) | [Pass](onboarding-1381/proof/after-fixes/10-ready-step2-generate-toc-desktop.png) | [Pass](onboarding-1381/proof/after-fixes/10-ready-step2-generate-toc-mobile.png) |
| Write, save, switch chapter and come back (#1390) | Pass | [Pass](onboarding-1381/proof/after-fixes/22-written-mobile.png) |
| Open Interview Questions (#1390) | Pass | [Pass](onboarding-1381/proof/after-fixes/21-interview-mobile.png) |
| Scroll to the Export button without a script (#1396) | [Pass](onboarding-1381/proof/after-fixes/31-export-scrolled-desktop.png) | [Pass](onboarding-1381/proof/after-fixes/31-export-scrolled-mobile.png) |
| Trial export refusal leads to Billing | [Pass](onboarding-1381/proof/after-fixes/32-export-refused-desktop.png) | [Pass](onboarding-1381/proof/after-fixes/32-export-refused-mobile.png) |
| Sign out to the home page, normally and with the session check slowed (#1391) | Pass | Pass |
| Back after signing out shows no private page or text | [Pass](onboarding-1381/proof/after-fixes/52-back-chapter-slow-desktop.png) | [Pass](onboarding-1381/proof/after-fixes/52-back-chapter-slow-mobile.png) |
| Return from checkout without a confirmed payment (#1383) | [Partly checked](onboarding-1381/proof/after-fixes/42-checkout-unconfirmed-desktop.png) | Partly checked |
| “Free trial used up” leads to Billing (#1384) | [Partly checked](onboarding-1381/proof/after-fixes/43-trial-used-up-faked-desktop.png) | Partly checked |

- The outline screenshots show an error because AI requests were blocked. They prove that the link opens the right page for the book, not that the outline works.
- For #1383, the return address was opened by hand on an account that had not paid. The page never claimed Pro and warned against paying twice. Nobody has seen it change to Pro after a real payment.
- For #1384, the “used up” reply was faked in the browser. That proves the deployed notice and its Upgrade button, not that staging sends that reply.
- Back was checked in Chromium only, with one tab open.
- Once, right after a desktop sign-in, the dashboard said “Failed to load your books”. The cause is unknown and it did not recur in 18 later sign-ins ([#1408](https://github.com/frankbria/auto-author/issues/1408)).

The [automated staging tests](https://github.com/frankbria/auto-author/actions/runs/50457565450) on the same version passed 10 of 12, including the verification email. The two failures are the tests that call the AI provider.

## Walkthrough and recovery by step

The tables above record what was seen. This one describes source behavior at `80fcb307`, before the fixes, on both layouts, including failures nobody triggered in the browser. Every AI wait, payment and webhook delay remains unmeasured in the browser. Paths below are relative to `frontend/src` or `backend/app`.

| Step and action | Failure, friction and return | Evidence |
|---|---|---|
| 1. Landing | Choose “Try Auto Author on one chapter, free” or compare plans. A reload starts the public page again. A wrong host persists across every trial link. | `app/page.tsx` 90, 182 and GETs above |
| 2. Pricing | Both plans lead to signup. Observed free offer is one chapter, no card, 30 lifetime generations and no export. Pro displays $49/month, 50 generations/day and 500/month, all chapters and exports. On a plans lookup failure the page can use defaults. Recheck final terms in Billing. | `components/marketing/PricingPlans.tsx` 51–89 |
| 3. Signup | Enter name, email, password and confirmation. Review terms. Correct invalid email, mismatch or password rules in place. Connection errors can obscure whether creation succeeded. After leaving, try sign-in before starting again. | `app/auth/sign-up/page.tsx` 105–176 |
| 4. Verification | Open the link within an hour for automatic sign-in and dashboard return. Resend on the pending screen. Invalid or expired links lead to sign-in, where an unverified account can obtain a fresh link. Resending cannot repair missing delivery configuration. | `lib/auth.ts` 94–106, `app/auth/verify-email/page.tsx` 16–53 |
| 5. First book | Choose “Start Your First Book”. Only title is required (1–100 characters). Retry a failed save. The dashboard lists persisted books after return, so check for the title before resubmitting after a lost response. No durable unfinished form established. | `components/BookCreationWizard.tsx` 45–82, `lib/schemas/bookSchema.ts`, `app/dashboard/page.tsx` 174–196 |
| 6. Summary | Open “Start with Book Summary”, type or dictate an English summary and continue. Need at least 30 words and 150–2,000 characters. Wait for save. Failed writes have a browser recovery path if storage permits. On return the book page enables Generate TOC at just 30 characters and links to `./generate-toc`. Both the stepper and empty chapter panel use the shorter check. The panel also links to `./summary`. Both destinations lose the book ID, confirmed on staging on both devices (#1388). “Edit Book Summary” keeps it. | `lib/constants/summary-readiness.ts` 14–16, 63–79, `app/dashboard/books/[bookId]/summary/page.tsx` 23–31, `components/books/BookWizardSteps.tsx` 13, 43–55, `app/dashboard/books/[bookId]/page.tsx` 480, `components/books/NoChaptersPlaceholder.tsx` 16–22 |
| 7. Outline | Wait for summary analysis, readiness and clarifying questions. Improve a weak summary or answer and generate. Review and accept to save, then edit. Retry generation failures. A failed acceptance leaves review open. Saved answers reload by matching question text, so changed prompts can lose continuity. No guarantee that an unaccepted outline returns. | `components/toc/TocGenerationWizard.tsx` 78–207, 264 and `ClarifyingQuestions.tsx` 32–110 |
| 8. Interview | Open a chapter, select Questions, generate interview questions and answer them. Loading failures retry retrieval before generation. Confirm answers saved before leaving. Reopen the same chapter to retrieve saved responses. On phones other controls cover the Questions tab (#1390). Generating new material consumes allowance. | `components/chapters/questions/QuestionContainer.tsx` 141–219, 338–381 |
| 9. First draft | Choose Generate Draft from Answers, check the imported responses and generate. Preview, choose Use This Draft, wait for the editor save and reopen. An unapplied preview may be lost. Missing responses block drafting. Truncation returns 422 requiring input changes. The server reserves the chapter before calling AI, so a failed call may still tie the trial to that chapter. Retry there. | `components/chapters/DraftGenerator.tsx` 81–96, 188–205, 434, `api/endpoints/chapter_ai.py` 90–154 |
| 10. Trial limit | Redrafting the same chapter consumes allowance. With allowance remaining, a second chapter draft returns 402 with Upgrade. Export also returns 402, observed on staging, but its button is off the screen. Draft quota runs before the chapter check, so an exhausted account can receive 429 first. The 30-generation lifetime cap returns 429 and never resets. Returning later does not restore it. In chapter tools the notice directs users to upgrade without a button. Open Settings → Billing manually. | `api/endpoints/chapter_ai.py` 39, 111, `api/dependencies.py` 146–165, 258–269, 322–360, `core/entitlements.py` 46–56 |
| 11. Upgrade | Billing explains the whole-book and export benefit. Review renewal terms and accept before Upgrade to Pro. Retry loading missing terms or a failed redirect. Consent can exist without a checkout. Returning to Billing may require agreeing again. | `components/settings/BillingSettingsForm.tsx` 87–124, 180–229 |
| 12. Checkout | Complete Stripe's hosted form or cancel back to Billing. Cancel displays a no-charge notice. A lost return, declined card or closed tab needs status verification before retry. The server guards against live subscriptions and replaces open sessions. The sandbox page opened on desktop. Payment and failure screens are unobserved. | `api/endpoints/billing.py` 296–377 |
| 13. Pro and cancellation | A signed subscription event maps price and status to the plan. Reopen Billing if Free persists. Confirm Pro by drafting another chapter and exporting. Use the portal to cancel at period end. Access continues until termination, then falls to Free. Billing lacks a scheduled end date. Past due retains the plan, unpaid restricts it. | `api/endpoints/webhooks.py` 90–110, 233, 334, `billing_stripe.py` 123, `core/entitlements.py` 90–91 |

### Two reproduced problems at the upgrade decision

Engineering reproduced both locally, and both fixes are now merged. Each has a browser test that failed on the old code and passes with the fix, using a real backend and database. The usage counter and the webhook event were set up by the tests, and neither test contacted Stripe.

1. **Trial exhausted ([#1384](https://github.com/frankbria/auto-author/issues/1384)).** “Free trial used up” explains the limit but offers no action. The quota branch sets a permanent error with no suggested actions (`lib/api/aiErrorHandler.ts` 238–259). The entitlement branch supplies Upgrade (`components/errors/ErrorNotification.tsx` 99–109). A clear benefit loses its direct route to purchase.
2. **Late confirmation ([#1383](https://github.com/frankbria/auto-author/issues/1383)).** The success query triggers “Payment received” while the profile is fetched independently (`app/dashboard/settings/page.tsx` 56–78, 104–116). If the webhook arrives after that read, the page keeps showing Free and Upgrade. A reload can recover after webhook processing. This was a simulated delay, not measured Stripe latency.

The [19 December staging sandbox run](https://github.com/frankbria/auto-author/actions/runs/50426607563) passed steps 57–63 and cleanup. Trial export and a second chapter draft returned 402. The script verified the $49 monthly Checkout session, expired it and subscribed via API (`scripts/staging_billing_box.py` 142–190). The webhook granted Pro and PDF export worked. Scheduled cancellation preserved Pro until the script ended the subscription, then trial access resumed. All three subscription events received 2xx responses. This test generated no revenue. Its PDF export did not use the export dialog's button. Hosted payment and clicking Cancel in the portal remain unverified.

## Smallest useful measurement

Group new production accounts by UTC signup week. Compare distinct accounts reaching each milestone within 30 days of signup, marking immature cohorts incomplete. This window is an analysis choice, not a trial expiry. Report each share of signups plus ordered pairs among eligible accounts. A customer can pay before hitting a limit. Never subtract unordered totals to infer abandonment.

| Milestone | Count and limitations |
|---|---|
| Visit and trial click | Optional existing public GoatCounter page views and CTA totals only if enabled. Served HTML gave no reliable visit denominator. Keep these separate from accounts. No attribution to an individual. |
| Signup and verification | Count `users._id` by `createdAt` and separately those with `emailVerified` (`db/user.py` 4–7). The flag is current. Without a dated transition, record the cohort snapshot at cutoff or mark historical verification time unknown. |
| First book | Earliest `audit_logs` action `book_create` per actor, cross-check distinct `books.owner_id` against string user IDs (`db/book.py` 23–59). Deleted books can lower current totals. |
| First generated draft | Earliest `generate_chapter_draft` audit by actor and timestamp (`chapter_ai.py` 142–169). A best-effort write can fail and ordinary audit rows expire after 90 days (`api/dependencies.py` 449 onward, `db/audit_log.py` 13–49). Neither chapter reservations nor usage counters prove success. |
| First preview and chapter completion | Missing. Record a first-party timestamp once when nonempty preview renders. Separately mark first successful editor persistence after Use This Draft. A manual edit alone cannot prove adoption. |
| First limit | Missing. Record first actual refusal per account and reason on the server, distinguishing second chapter, export and lifetime exhaustion. Deduplicate across reasons for total people. Exclude temporary rate limits. |
| Checkout attempt | Distinct actors with `billing.renewal_consent` are an upper bound on progression from that consent to checkout. Session creation can fail. Current session IDs can be cleared. |
| Paid and entitled | Reconcile the first positive live paid Pro subscription invoice per customer to `users.stripe_customer_id` internally. Exclude test, zero-value and void invoices. Report refunds separately. Compare current `users.plan` and subscription status for access. Neither consent, a customer ID, a success URL nor current Pro establishes historical payment. Flag unmatched customers. |

**Built for #1385, with one change:** first book and checkout are recorded as their own dates too, not read from the audit log or the renewal consent. The privacy policy gives those records narrower purposes. The report and its limits are in [`STAGING-DEPLOYMENT.md`](STAGING-DEPLOYMENT.md) → Sign-up to payment report.

Keep joins internal and project only the needed IDs, dates and states. Publish aggregate counts only, suppress small groups, honor deletions and disclose incomplete history. Review purpose and retention against the privacy notice before adding first-occurrence fields. No manuscript text, prompts, names, email addresses, raw audit details, new cookies or third-party tracking. Never treat test activity as revenue.

## Ranked fixes

This order replaces the numbers in the issue titles. Defects that stop a new user before activation come first, then those that affect paying, then measurement and wording. Impact is a hypothesis and effort a relative engineering estimate.

“Fixed” means merged to `main` and checked on staging on 19 December 2026. “Partly proven” means the fix is merged and on staging, but the issue still needs a check that this review could not do. Nothing here is in production.

| Rank and issue | Why it ranks here | Effort | Status | Before campaign |
|---|---|---|---|---|
| 1. [#1382 · Verify a single signup host before sending traffic](https://github.com/frankbria/auto-author/issues/1382) | Nobody can start if production verification email fails. Delivery is proven on staging only | Unknown until host confirmed | Open | Yes |
| 2. [#1388 · Keep the book ID and readiness rules on return to the outline](https://github.com/frankbria/auto-author/issues/1388) | Confirmed on both devices. Dead ends on the main path, with a way round that users must find | Small | Fixed | Yes |
| 3. [#1390 · Make the chapter workspace usable on phones](https://github.com/frankbria/auto-author/issues/1390) | Confirmed. Phone users cannot write or reach the interview in portrait. Landscape was not tested | Small | Fixed | Yes |
| 4. [#1396 · Keep the Export button reachable](https://github.com/frankbria/auto-author/issues/1396) | Confirmed. Blocks a benefit Pro customers pay for and hides the trial's upgrade prompt | Small | Fixed | Yes |
| 5. [#1383 · Reconcile Billing after returning from Checkout](https://github.com/frankbria/auto-author/issues/1383) | A stale Free label can mislead someone who has just paid | Medium | Partly proven | Yes |
| 6. [#1384 · Offer Billing at the lifetime AI limit](https://github.com/frankbria/auto-author/issues/1384) | Direct recovery at a hard limit | Small | Partly proven | Yes |
| 7. [#1385 · Measure first previews and trial refusals privately](https://github.com/frankbria/auto-author/issues/1385) | Enables a measurable pilot, indirect conversion impact | Medium | Open | Yes |
| 8. [#1386 · Carry the free offer through signup](https://github.com/frankbria/auto-author/issues/1386) | Reduce uncertainty before entering personal details | Small | Fixed | Yes |
| 9. [#1387 · Clarify Pro-only export beside the trial button](https://github.com/frankbria/auto-author/issues/1387) | Avoid a surprise when exporting | Small | Fixed | Yes |
| 10. [#1391 · Signing out can land on sign-in on a slow connection](https://github.com/frankbria/auto-author/issues/1391) | Confusing but harmless, and after the visit. The user is signed out | Small | Fixed | No |

#1383 still needs a real purchase in Stripe test mode, and #1384 needs the remaining trial-limit paths. The smaller walkthrough findings above are unranked and are listed in [#1409](https://github.com/frankbria/auto-author/issues/1409). A fix is in progress so that the app says AI is unavailable when the provider account has no credit, not that the user hit a rate limit ([#1407](https://github.com/frankbria/auto-author/issues/1407)).

## Remaining proof

#1381 remains incomplete until these are done:

- **Production signup:** verification, resend and expired-link recovery on the supported host, with separate approval for production work.
- **AI steps on staging:** outline, interview questions, first draft and preview, with waits timed on both devices. Staging's AI provider account is out of credit ([#1312](https://github.com/frankbria/auto-author/issues/1312)), so this waits for a decision to add some. Use a non-exempt isolated account with enforcement enabled and bypass off (`api/dependencies.py` 299–303, 341–345). The staging E2E exemption can skip the chapter cap (`api/dependencies.py` 322–334). Use a separate cohort for the total cap.
- **Hosted test purchase:** pay on Stripe's sandbox page, return to the app, check a delayed confirmation and a Pro-only operation, then cancel in the portal through expiry. Confirm test keys and webhook routing privately first.
- **Real devices and other browsers:** a physical phone, Safari and Firefox, including Back after signing out. All browser evidence here is Chromium, and mobile is emulated.
- **Interruptions:** resume after saves, quota errors and reload persistence for AI steps.

Redact all identifying details. No human task durations exist from this review.
