'use client';

import Link from 'next/link';
import { useTheme } from 'next-themes';
import { useCallback, useEffect, useRef, useState } from 'react';

import BillingSettingsForm, { type CheckoutConfirmation } from '@/components/settings/BillingSettingsForm';
import ExportSettingsForm from '@/components/settings/ExportSettingsForm';
import NotificationSettingsForm from '@/components/settings/NotificationSettingsForm';
import SecuritySettingsForm from '@/components/settings/SecuritySettingsForm';
import WritingPreferencesForm, {
  isValidAutoSaveInterval,
} from '@/components/settings/WritingPreferencesForm';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useProfileApi, type UserPreferences, type UserProfile } from '@/hooks/useProfileApi';
import { invalidateUserPreferencesCache } from '@/hooks/useUserPreferences';
import { toast } from '@/lib/toast';

// Keep in sync with the TabsTrigger values rendered below.
const SETTINGS_TABS = ['writing', 'export', 'notifications', 'billing', 'security'];
// A phone's tab: 44px tall, kept at its width so the bar scrolls rather than squeezing it.
const PHONE_TAB = 'max-sm:min-h-11 max-sm:shrink-0 max-sm:px-2.5';

// After checkout, how often and for how long the plan is read again. GET /users/me
// allows 20 reads a minute, and this stays well inside that.
const CONFIRM_EVERY_MS = 5_000;
const CONFIRM_FOR_MS = 60_000;

export default function SettingsPage() {
  const { getUserProfile, updateUserProfile } = useProfileApi();
  const { setTheme } = useTheme();
  // next-themes may hand back a new setTheme identity after a theme change; a
  // ref keeps it out of the loader's deps so changing the theme can't re-fire
  // the loader and clobber in-progress edits.
  const setThemeRef = useRef(setTheme);
  useEffect(() => {
    setThemeRef.current = setTheme;
  });
  // Sync the stored theme once per page visit — not on retries after edits.
  const themeSyncedRef = useRef(false);
  const [activeTab, setActiveTab] = useState('writing');
  // On a phone the tab bar scrolls sideways: bring the chosen tab into it, as when a link opens Billing,
  // and again when the bar changes size, as when the phone is turned. Scrolled by hand rather than with
  // scrollIntoView, which would move the page too.
  const tabListRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = tabListRef.current;
    if (!list) return;
    const showActiveTab = () => {
      const tab = list.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
      if (!tab || list.scrollWidth <= list.clientWidth) return;
      if (tab.offsetLeft < list.scrollLeft) list.scrollLeft = tab.offsetLeft;
      else if (tab.offsetLeft + tab.offsetWidth > list.scrollLeft + list.clientWidth) {
        list.scrollLeft = tab.offsetLeft + tab.offsetWidth - list.clientWidth;
      }
    };
    showActiveTab();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(showActiveTab);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeTab]);
  const [isSaving, setIsSaving] = useState(false);
  // 'loading' | 'loaded' | 'error'. Saving is only allowed after a successful load
  // so a failed/partial load can't overwrite persisted preferences with UI defaults.
  // Each load is an attempt (Retry starts the next), and an attempt without a
  // recorded outcome is loading. Derived, not set to 'loading' before the request,
  // which was a synchronous setState in an effect (#584).
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadOutcome, setLoadOutcome] = useState<{ attempt: number; state: 'loaded' | 'error' } | null>(null);
  const loadState = loadOutcome?.attempt === loadAttempt ? loadOutcome.state : 'loading';
  // Full preferences object from the server, merged with edits before every save so
  // fields this page doesn't expose are never reset (PATCH replaces the whole object).
  const [preferences, setPreferences] = useState<Partial<UserPreferences>>({});
  // Entitlement plan (issue #174/#221) — read-only here, the Billing tab drives it via Stripe checkout.
  const [plan, setPlan] = useState<string | undefined>(undefined);
  // Stripe customer linkage (#222) — gates the billing-portal button exactly like the backend.
  const [hasBillingAccount, setHasBillingAccount] = useState(false);
  // Set while a Pro plan is cancelled but still running (#1449).
  const [proEndsAt, setProEndsAt] = useState<string | null>(null);
  const [paymentOverdue, setPaymentOverdue] = useState(false);
  // Set on the way back from Stripe checkout, until the plan is Pro.
  const [checkoutConfirmation, setCheckoutConfirmation] = useState<CheckoutConfirmation | null>(null);

  const showBilling = useCallback((profile: UserProfile | null) => {
    setPlan(profile?.plan);
    setHasBillingAccount(Boolean(profile?.stripe_customer_id));
    setProEndsAt(profile?.pro_ends_at ?? null);
    setPaymentOverdue(profile?.pro_payment_overdue ?? false);
  }, []);

  useEffect(() => {
    let active = true;
    getUserProfile()
      .then((profile) => {
        if (!active) return;
        const loaded = profile?.preferences ?? {};
        setPreferences(loaded);
        showBilling(profile);
        setLoadOutcome({ attempt: loadAttempt, state: 'loaded' });
        // The stored preference is the source of truth — sync next-themes
        // (which persists per-browser) so all devices converge on it.
        if (loaded.theme && !themeSyncedRef.current) {
          themeSyncedRef.current = true;
          setThemeRef.current(loaded.theme);
        }
      })
      .catch(() => {
        // Do NOT enable saving: saving now would overwrite persisted fields with defaults.
        if (active) setLoadOutcome({ attempt: loadAttempt, state: 'error' });
      });
    return () => {
      active = false;
    };
  }, [getUserProfile, loadAttempt, showBilling]);

  // The redirect back from Stripe proves nothing (anyone can open that URL): only the
  // webhook changes the plan. So read the plan again until it is Pro or the time is up.
  // Only the billing fields are taken, so edits on the other tabs are left alone.
  useEffect(() => {
    if (checkoutConfirmation !== 'checking' || loadState === 'loading') return;
    let active = true;
    let next: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      active = false;
      clearTimeout(next);
      clearTimeout(deadline);
    };
    // Its own timer, not a count of reads: a read that never answers must not
    // leave the page confirming forever.
    const deadline = setTimeout(() => {
      stop();
      setCheckoutConfirmation('unconfirmed');
    }, CONFIRM_FOR_MS);
    const check = async () => {
      const profile = await getUserProfile().catch(() => null);
      if (!active) return;
      if (profile?.plan !== 'pro') {
        next = setTimeout(check, CONFIRM_EVERY_MS);
        return;
      }
      stop();
      showBilling(profile);
      setCheckoutConfirmation(null);
      toast({
        title: "You're on Pro",
        description: 'Your subscription is confirmed.',
        variant: 'success',
      });
    };
    void check();
    return stop;
  }, [checkoutConfirmation, getUserProfile, loadState, showBilling]);

  // Land back from Stripe checkout (issue #221) on the Billing tab with its status,
  // then strip the query param so a refresh can't repeat it. Also honor ?tab= deep links
  // (issue #222) — window.location.search instead of useSearchParams keeps the page out
  // of a Suspense boundary; the param is benign so it stays in the URL.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    const checkout = params.get('checkout');
    // A checkout result lands on Billing whatever ?tab= says.
    const landingTab =
      checkout === 'success' || checkout === 'cancel'
        ? 'billing'
        : tab && SETTINGS_TABS.includes(tab)
          ? tab
          : null;
    if (landingTab) {
      // Read from an external system once, on arrival (#584): the tab comes from
      // the URL, which this same effect then rewrites to strip ?checkout=, so a
      // value derived from the URL during render would change underneath itself.
      // Rewriting ?checkout=success to ?tab=billing instead would break #221's
      // clean-URL behaviour, which the billing tests pin.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setActiveTab(landingTab);
    }
    if (checkout === 'success') {
      setCheckoutConfirmation('checking');
    } else if (checkout === 'cancel') {
      toast({
        title: 'Checkout canceled',
        description: 'You have not been charged.',
      });
    }
    if (checkout) {
      params.delete('checkout');
      const query = params.toString();
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
      );
    }
  }, []);

  const isLoaded = loadState === 'loaded';
  const intervalValid = isValidAutoSaveInterval(preferences.auto_save_interval ?? 3);

  const handlePreferencesChange = (partial: Partial<UserPreferences>) => {
    setPreferences((prev) => ({ ...prev, ...partial }));
    // Editor theme applies immediately across the app (next-themes); it is
    // persisted server-side when the user saves.
    if (partial.theme) {
      setTheme(partial.theme);
    }
  };

  const handleSaveSettings = async () => {
    setIsSaving(true);
    try {
      const updated = await updateUserProfile({
        preferences: preferences as UserPreferences,
      });
      if (updated?.preferences) {
        setPreferences(updated.preferences);
      }
      // Draft/export/editor consumers read a cached copy — refresh it.
      invalidateUserPreferencesCache(updated?.preferences ?? null);
      toast({
        title: 'Settings saved',
        description: 'Your preferences have been updated successfully.',
      });
    } catch (err) {
      toast({
        title: 'Save failed',
        description: err instanceof Error ? err.message : 'Could not update your preferences.',
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="container mx-auto py-8 max-w-2xl">
      <div className="mb-8 flex items-end justify-between">
        <h1 className="text-3xl font-bold">Settings</h1>
        <Link href="/profile" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
          Edit profile
        </Link>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        {/* Phones: one row that scrolls sideways when the five tabs don't fit, each tab 44px tall.
            `relative` makes the list the tabs' offsetParent, for the scroll above. */}
        <TabsList
          ref={tabListRef}
          className="relative mb-6 w-full max-sm:h-auto max-sm:justify-start max-sm:overflow-x-auto max-sm:[scrollbar-width:thin]"
        >
          <TabsTrigger value="writing" className={PHONE_TAB}>Writing</TabsTrigger>
          <TabsTrigger value="export" className={PHONE_TAB}>Export</TabsTrigger>
          <TabsTrigger value="notifications" className={PHONE_TAB}>Notifications</TabsTrigger>
          <TabsTrigger value="billing" className={PHONE_TAB}>Billing</TabsTrigger>
          <TabsTrigger value="security" className={PHONE_TAB}>Security</TabsTrigger>
        </TabsList>

        {loadState === 'loading' && activeTab !== 'security' ? (
          <div role="status" aria-busy="true" className="space-y-4">
            <span className="sr-only">Loading your preferences…</span>
            <Skeleton className="h-48 w-full" />
            <Skeleton className="h-10 w-32 ml-auto" />
          </div>
        ) : (
          <>
            <TabsContent value="writing">
              <WritingPreferencesForm
                preferences={preferences}
                onChange={handlePreferencesChange}
                disabled={!isLoaded}
              />
            </TabsContent>
            <TabsContent value="export">
              <ExportSettingsForm
                preferences={preferences}
                onChange={handlePreferencesChange}
                disabled={!isLoaded}
              />
            </TabsContent>
            <TabsContent value="notifications">
              <NotificationSettingsForm
                preferences={preferences}
                onChange={handlePreferencesChange}
              />
            </TabsContent>
            <TabsContent value="billing">
              <BillingSettingsForm
                plan={plan}
                hasBillingAccount={hasBillingAccount}
                proEndsAt={proEndsAt}
                paymentOverdue={paymentOverdue}
                checkoutConfirmation={checkoutConfirmation}
                onCheckAgain={() => setCheckoutConfirmation('checking')}
              />
            </TabsContent>
          </>
        )}

        <TabsContent value="security">
          <SecuritySettingsForm />
        </TabsContent>
      </Tabs>

      {/* Load error — saving stays disabled so we can't overwrite stored preferences with defaults */}
      {loadState === 'error' && activeTab !== 'security' && (
        <div
          role="alert"
          className="mt-6 flex items-center justify-between rounded-md bg-destructive/10 p-3 text-sm text-destructive"
        >
          <span>Couldn&apos;t load your current preferences. Saving is disabled to avoid overwriting them.</span>
          <Button variant="outline" size="sm" onClick={() => setLoadAttempt((n) => n + 1)}>
            Retry
          </Button>
        </div>
      )}

      {/* Security and Billing actions save/self-serve themselves; the shared button covers preference tabs */}
      {activeTab !== 'security' && activeTab !== 'billing' && (
        <div className="mt-6 flex flex-col items-end gap-2">
          {/* The auto-save interval lives on the Writing tab, so an invalid value
              there would otherwise disable Save with no hint on the current tab (#215). */}
          {isLoaded && !intervalValid && activeTab !== 'writing' && (
            <p role="alert" className="text-sm text-destructive">
              Fix the auto-save interval on the Writing tab before saving.
            </p>
          )}
          <Button
            onClick={handleSaveSettings}
            size="lg"
            disabled={isSaving || !isLoaded || !intervalValid}
            busy={isSaving}
          >
            {isSaving ? 'Saving...' : loadState === 'loading' ? 'Loading...' : 'Save Settings'}
          </Button>
        </div>
      )}
    </div>
  );
}
