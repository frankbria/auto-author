# From a first visit to paid Pro

Review for #1381 · 19 December 2026 UTC · source at `80fcb307`

**Hold the campaign.** Public signup forms load, but verification delivery and the full path to a saved draft remain unproven. Confirm the signup destination and complete a hosted test purchase before inviting participants.

**Activation occurs when an author first sees a generated chapter preview based on their own interview answers.** At that point they can judge the writing. Creating a book or starting a model request tells us little about perceived value. Applying the draft and finding it after reopening are stronger, later signs. Compare subsequent paid conversion for authors who reached preview versus those who did not, allowing for early purchases and selection bias.

No usage records were queried. There are no observed abandonment rates, time-to-draft estimates or conversion lifts here. Priorities reflect likely consequences and effort.

## Public evidence

- Staging returned HTTP 200 for the landing page, pricing and signup. This establishes page availability only.
- All three trial links on the public landing page and all three on pricing use `/auth/sign-up`. The form returned HTTP 200. Relative links keep visitors on the site where they started.
- Verify every entry path reaches the supported signup service. No form was submitted. Deployed revisions are unknown.
- Email verification is required. A provider failure can leave the signup response unchanged (`frontend/src/lib/auth.ts` lines 58 and 94–106, `lib/email.ts` lines 153–166). A successful page load or submission alone cannot prove signup works.

### Staging screenshots and timing

Design used Chromium at 1440 × 900 and emulated a Pixel 7 at 412 × 839 on an unthrottled connection. Each number below is the median of five fresh contexts with HTTP caching disabled, from navigation start through the load event. An interrupted run was discarded. These are lab loads, not time spent reading or completing the task.

| Page | Desktop | Emulated mobile |
|---|---|---|
| Landing | [323 ms](onboarding-1381/proof/staging-landing-desktop.png) | [390 ms](onboarding-1381/proof/staging-landing-mobile.png) |
| Pricing | [330 ms](onboarding-1381/proof/staging-pricing-desktop.png) | [288 ms](onboarding-1381/proof/staging-pricing-mobile.png) |
| Signup | [296 ms](onboarding-1381/proof/staging-signup-desktop.png) | [354 ms](onboarding-1381/proof/staging-signup-mobile.png) |
| Invalid fields | [Screenshot](onboarding-1381/proof/staging-signup-invalid-desktop.png) | [Screenshot](onboarding-1381/proof/staging-signup-invalid-mobile.png) |

One header trial click to a visible email field took 266 ms desktop and 188 ms mobile including automation overhead. The slowest mobile landing load took 1,744 ms. The [timing samples](onboarding-1381/proof/staging-timings.json) and [screenshot gallery](onboarding-1381/1381-gallery.md) accompany this report.

The hero button was visible on both screens. The nearby export promise leaves out the Pro requirement that pricing makes explicit. The cream and orange presentation then switches to a dark, unbranded “Create Account” form with no way back to pricing on the form. It drops the one-chapter offer, no-card reassurance and upcoming email step. The invalid email and password mismatch messages were clear. The effect on signup is unknown.

## Walkthrough and recovery

Only the public pages were reached in a browser. From submission onward each row describes source behavior on both layouts, with engineering probes called out separately. **Every subsequent desktop and mobile duration is unmeasured**, including email delivery, each AI wait, payment and webhook delay. Paths below are relative to `frontend/src` or `backend/app`.

| Step and action | Failure, friction and return | Evidence |
|---|---|---|
| 1. Landing | Choose “Try Auto Author on one chapter, free” or compare plans. A reload starts the public page again. A wrong host persists across every trial link. | `app/page.tsx` 90, 182 and GETs above |
| 2. Pricing | Both plans lead to signup. Observed free offer is one chapter, no card, 30 lifetime generations and no export. Pro displays $49/month, 50 generations/day and 500/month, all chapters and exports. On a plans lookup failure the page can use defaults. Recheck final terms in Billing. | `components/marketing/PricingPlans.tsx` 51–89 |
| 3. Signup | Enter name, email, password and confirmation. Review terms. Correct invalid email, mismatch or password rules in place. Connection errors can obscure whether creation succeeded. After leaving, try sign-in before starting again. | `app/auth/sign-up/page.tsx` 105–176 |
| 4. Verification | Open the link within an hour for automatic sign-in and dashboard return. Resend on the pending screen. Invalid or expired links lead to sign-in, where an unverified account can obtain a fresh link. Resending cannot repair missing delivery configuration. | `lib/auth.ts` 94–106, `app/auth/verify-email/page.tsx` 16–53 |
| 5. First book | Choose “Start Your First Book”. Only title is required (1–100 characters). Retry a failed save. The dashboard lists persisted books after return, so check for the title before resubmitting after a lost response. No durable unfinished form established. | `components/BookCreationWizard.tsx` 45–82, `lib/schemas/bookSchema.ts`, `app/dashboard/page.tsx` 174–196 |
| 6. Summary | Open “Start with Book Summary”, type or dictate an English summary and continue. Need at least 30 words and 150–2,000 characters. Wait for save. Failed writes have a browser recovery path if storage permits. On return the book page enables Generate TOC at just 30 characters and links to `./generate-toc`. Both the stepper and empty chapter panel use the shorter check. The panel also links to `./summary`. Verify both destinations retain the book ID before cosmetic work. Navigation failure remains unconfirmed. | `lib/constants/summary-readiness.ts` 14–16, 63–79, `app/dashboard/books/[bookId]/summary/page.tsx` 23–31, `components/books/BookWizardSteps.tsx` 13, 43–55, `app/dashboard/books/[bookId]/page.tsx` 480, `components/books/NoChaptersPlaceholder.tsx` 16–22 |
| 7. Outline | Wait for summary analysis, readiness and clarifying questions. Improve a weak summary or answer and generate. Review and accept to save, then edit. Retry generation failures. A failed acceptance leaves review open. Saved answers reload by matching question text, so changed prompts can lose continuity. No guarantee that an unaccepted outline returns. | `components/toc/TocGenerationWizard.tsx` 78–207, 264 and `ClarifyingQuestions.tsx` 32–110 |
| 8. Interview | Open a chapter, select Questions, generate interview questions and answer them. Loading failures retry retrieval before generation. Confirm answers saved before leaving. Reopen the same chapter to retrieve saved responses. Generating new material consumes allowance. | `components/chapters/questions/QuestionContainer.tsx` 141–219, 338–381 |
| 9. First draft | Choose Generate Draft from Answers, check the imported responses and generate. Preview, choose Use This Draft, wait for the editor save and reopen. An unapplied preview may be lost. Missing responses block drafting. Truncation returns 422 requiring input changes. The server reserves the chapter before calling AI, so a failed call may still tie the trial to that chapter. Retry there. | `components/chapters/DraftGenerator.tsx` 81–96, 188–205, 434, `api/endpoints/chapter_ai.py` 90–154 |
| 10. Trial limit | Redrafting the same chapter consumes allowance. With allowance remaining, a second chapter draft returns 402 with Upgrade. Export also returns 402. Draft quota runs before the chapter check, so an exhausted account can receive 429 first. The 30-generation lifetime cap returns 429 and never resets. Returning later does not restore it. In chapter tools the notice directs users to upgrade without a button. Open Settings → Billing manually. | `api/endpoints/chapter_ai.py` 39, 111, `api/dependencies.py` 146–165, 258–269, 322–360, `core/entitlements.py` 46–56 |
| 11. Upgrade | Billing explains the whole-book and export benefit. Review renewal terms and accept before Upgrade to Pro. Retry loading missing terms or a failed redirect. Consent can exist without a checkout. Returning to Billing may require agreeing again. | `components/settings/BillingSettingsForm.tsx` 87–124, 180–229 |
| 12. Checkout | Complete Stripe's hosted form or cancel back to Billing. Cancel displays a no-charge notice. A lost return, declined card or closed tab needs status verification before retry. The server guards against live subscriptions and replaces open sessions. Hosted failure screens unobserved. | `api/endpoints/billing.py` 296–377 |
| 13. Pro and cancellation | A signed subscription event maps price and status to the plan. Reopen Billing if Free persists. Confirm Pro by drafting another chapter and exporting. Use the portal to cancel at period end. Access continues until termination, then falls to Free. Billing lacks a scheduled end date. Past due retains the plan, unpaid restricts it. | `api/endpoints/webhooks.py` 90–110, 233, 334, `billing_stripe.py` 123, `core/entitlements.py` 90–91 |

### Two reproduced problems at the upgrade decision

Engineering reported the following isolated probes. The underlying traces are unavailable here. Source inspection supports both risks. Neither probe exercised hosted payment.

1. **Trial exhausted.** “Free trial used up” explains the limit but offers no action. The probe found an undefined action. The quota branch sets a permanent error with no suggested actions (`lib/api/aiErrorHandler.ts` 238–259). The entitlement branch supplies Upgrade (`components/errors/ErrorNotification.tsx` 99–109). A clear benefit loses its direct route to purchase.
2. **Late confirmation.** The success query triggers “Payment received” while the profile is fetched independently (`app/dashboard/settings/page.tsx` 56–78, 104–116). Engineering changed the plan after the initial read and advanced a simulated clock two minutes. One read occurred and Upgrade remained visible. A reload can recover after webhook processing. This was a simulated delay, not measured Stripe latency.

The [19 December staging sandbox run](https://github.com/frankbria/auto-author/actions/runs/50426607563) passed steps 57–63 and cleanup. Trial export and a second chapter draft returned 402. The script verified the $49 monthly Checkout session, expired it and subscribed via API (`scripts/staging_billing_box.py` 172–196). The webhook granted Pro and PDF export worked. Scheduled cancellation preserved Pro until the script ended the subscription, then trial access resumed. All three subscription events received 2xx responses. This test generated no revenue. Hosted payment and clicking Cancel in the portal remain unverified.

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

Keep joins internal and project only the needed IDs, dates and states. Publish aggregate counts only, suppress small groups, honor deletions and disclose incomplete history. Review purpose and retention against the privacy notice before adding first-occurrence fields. No manuscript text, prompts, names, email addresses, raw audit details, new cookies or third-party tracking. Never treat test activity as revenue.

## Ranked fixes

Impact is a hypothesis and effort a relative engineering estimate. Both upgrade repairs block pilot traffic. A stale Free label can mislead payers and a missing action can distort measured conversion.

| Rank and issue | Expected effect | Effort | Before campaign |
|---|---|---|---|
| 1. [#1382 · Verify a single signup host before sending traffic](https://github.com/frankbria/auto-author/issues/1382) | Critical if users cannot verify | Unknown until host confirmed | Yes |
| 2. [#1383 · Reconcile Billing after returning from Checkout](https://github.com/frankbria/auto-author/issues/1383) | High trust risk after payment | Medium | Yes |
| 3. [#1384 · Offer Billing at the lifetime AI limit](https://github.com/frankbria/auto-author/issues/1384) | Direct recovery at a hard limit | Small | Yes |
| 4. [#1385 · Measure first previews and trial refusals privately](https://github.com/frankbria/auto-author/issues/1385) | Enables a measurable pilot, indirect conversion impact | Medium | Yes |
| 5. [#1386 · Carry the free offer through signup](https://github.com/frankbria/auto-author/issues/1386) | Reduce uncertainty before entering personal details | Small | Yes |
| 6. [#1387 · Clarify Pro-only export beside the trial button](https://github.com/frankbria/auto-author/issues/1387) | Avoid a surprise when exporting | Small | Yes |
| 7. [#1388 · Keep the book ID and readiness rules on return to the outline](https://github.com/frankbria/auto-author/issues/1388) | Verify before #1386 and #1387. Promote above both if reproduced | Small | Verify before launch, fix if blocking |

## Remaining proof

Use a non-exempt isolated account with enforcement enabled and bypass off (`api/dependencies.py` 299–303, 341–345). The staging E2E exemption can skip the chapter cap (`api/dependencies.py` 322–334). Confirm test keys and webhook routing privately first. On desktop and mobile capture each action through visible completion, separate user input from AI and network waits, interrupt and resume after saves, exercise expired verification and quota errors, and verify reload persistence. Use a separate cohort for the total cap. Complete hosted test checkout, delayed confirmation, a Pro-only operation and portal cancellation through expiry. Redact all identifying details. No post-signup screenshots or human task durations exist from this review. #1381 remains incomplete pending that evidence.
