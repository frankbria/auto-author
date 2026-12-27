'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from '@/lib/zod';
import { useSession } from '@/lib/auth-client';
import { signOutOrNotify } from '@/lib/sign-out';
import { browser } from '@/lib/api/unauthorized';
import { clearLocalWriting } from '@/lib/storage/localWriting';
import useProfileApi, { downloadAccountData, type UserPreferences } from '@/hooks/useProfileApi';
import { invalidateUserPreferencesCache } from '@/hooks/useUserPreferences';
import { FormField } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { toast } from '@/lib/toast';
import ProfilePictureUpload from '@/components/profile/ProfilePictureUpload';
import { ProtectedRoute } from '@/components/auth/ProtectedRoute';
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '@/lib/constants/contact';

const BIO_MAX = 1000;

const profileSchema = z.object({
  firstName: z.string().trim().max(50, 'Max 50 characters'),
  lastName: z.string().trim().max(50, 'Max 50 characters'),
  displayName: z.string().trim().max(100, 'Max 100 characters'),
  bio: z.string().max(BIO_MAX, `Max ${BIO_MAX} characters`).optional(),
  emailNotifications: z.boolean(),
  marketingEmails: z.boolean(),
});

type ProfileFormValues = z.infer<typeof profileSchema>;

export default function UserProfile() {
  const { data: session } = useSession();
  const user = session?.user;
  const { getUserProfile, updateUserProfile, deleteUserAccount } = useProfileApi();

  const [avatarUrl, setAvatarUrl] = useState<string | null>(user?.image ?? null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  // Session email is the confirmation phrase; the hydrated profile email is
  // the fallback for sessions without one (e.g. route-mocked E2E).
  const [profileEmail, setProfileEmail] = useState<string | null>(null);
  // Full preferences object from the server, merged with the three editable
  // fields before every save — the backend $set-replaces the whole
  // subdocument, so a partial payload wipes the Settings-page fields (#204).
  const [preferences, setPreferences] = useState<Partial<UserPreferences>>({});
  // Saving is disabled until preferences load, so a failed load can't wipe them.
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');

  const form = useForm<ProfileFormValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      firstName: '',
      lastName: '',
      displayName: '',
      bio: '',
      emailNotifications: true,
      marketingEmails: false,
    },
  });

  // Seed from the session immediately, then hydrate full profile (bio, prefs,
  // display_name) from the backend when available. getUserProfile can be absent
  // in tests. The async hydration keeps any fields the user has already edited
  // (keepDirtyValues), so a slow fetch never clobbers in-progress input.
  useEffect(() => {
    // Re-arm the guard on a user switch: the previous account's retained
    // preferences must not be saveable into the new one while its load is
    // still in flight.
    setLoadState('loading');
    setPreferences({});
    const [firstName = '', ...rest] = (user?.name ?? '').trim().split(' ');
    const lastName = rest.join(' ');
    form.reset({
      firstName,
      lastName,
      displayName: user?.name ?? '',
      bio: '',
      emailNotifications: true,
      marketingEmails: false,
    });
    if (user?.image) setAvatarUrl(user.image);

    let cancelled = false;
    const loadProfile = async () => {
      if (!getUserProfile) {
        // Test-only path (the hook is always present in production): treat as
        // loaded so the form stays usable in suites that don't mock it.
        setLoadState('loaded');
        return;
      }
      try {
        const p = await getUserProfile();
        if (cancelled) return;
        setPreferences(p.preferences ?? {});
        setProfileEmail(p.email ?? null);
        setLoadState('loaded');
        // keepDirtyValues: hydrate only untouched fields — a slow fetch can
        // neither clobber in-progress edits nor leave unhydrated defaults
        // (e.g. bio: '') that a save would then write over stored data.
        form.reset(
          {
            firstName: p.first_name ?? firstName,
            lastName: p.last_name ?? lastName,
            // Fall back to the full name — exports prefer display_name, so
            // seeding only first_name would truncate the author name on save.
            displayName:
              p.display_name ??
              [p.first_name ?? firstName, p.last_name ?? lastName].filter(Boolean).join(' '),
            bio: p.bio ?? '',
            emailNotifications: p.preferences?.email_notifications ?? true,
            marketingEmails: p.preferences?.marketing_emails ?? false,
          },
          { keepDirtyValues: true }
        );
        if (p.avatar_url) setAvatarUrl(p.avatar_url);
      } catch {
        // Keep session-seeded defaults, but block saving — with no loaded
        // preferences a save would $set-replace the stored subdocument.
        if (!cancelled) setLoadState('error');
      }
    };
    loadProfile();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const onSubmit = async (values: ProfileFormValues) => {
    try {
      const updated = await updateUserProfile({
        first_name: values.firstName,
        last_name: values.lastName,
        display_name: values.displayName,
        bio: values.bio,
        preferences: {
          // Theme is owned by the Settings page (next-themes); the profile
          // form no longer exposes it (#215). The loaded value is preserved.
          ...preferences,
          email_notifications: values.emailNotifications,
          marketing_emails: values.marketingEmails,
        },
      });
      if (updated?.preferences) setPreferences(updated.preferences);
      invalidateUserPreferencesCache(updated?.preferences ?? null);
      toast.success({ title: 'Profile updated', description: 'Your changes have been saved.' });
    } catch (err) {
      toast.error({
        title: 'Update failed',
        description: err instanceof Error ? err.message : 'Could not save your profile.',
      });
    }
  };

  // Type-to-confirm safeguard (#216), mirroring DeleteBookModal: the most
  // destructive action must not be one click past a plain confirm.
  const accountEmail = user?.email ?? profileEmail ?? '';
  const deleteConfirmed = accountEmail !== '' && deleteConfirmText === accountEmail;

  const handleDeleteOpenChange = (open: boolean) => {
    if (!open && deleting) return; // no closing mid-delete
    setDeleteConfirmText('');
    setDeleteOpen(open);
  };

  const handleDeleteAccount = async () => {
    if (!deleteConfirmed || deleting) return;
    setDeleting(true);
    try {
      await deleteUserAccount();
      // No editor is open on this page, so nothing writes a backup after this (#855).
      clearLocalWriting();
      toast.success({ title: 'Account deactivated' });
      // The server already revoked every session (#763); this clears the
      // cookies and the client session cache. The account is gone either way,
      // so a sign-out failure must not surface as "Delete failed".
      if (!(await signOutOrNotify({ quiet: true, leavePage: true }))) {
        console.error('Sign out after delete failed');
      }
      // A full load, not router.push: a slow client navigation (a cold dev
      // compile of `/`) outlasts any guard timer, and ProtectedRoute then sends
      // the still-mounted /profile to sign-in (#1177).
      browser.go('/');
    } catch (err) {
      toast.error({
        title: 'Delete failed',
        description: err instanceof Error ? err.message : 'Could not delete your account.',
      });
    } finally {
      setDeleting(false);
      setDeleteConfirmText('');
      setDeleteOpen(false);
    }
  };

  // Read validation errors off the public react-hook-form state.
  const errors = form.formState.errors;
  // RHF's formState is a lazy Proxy: dirty tracking is only computed when read
  // during render. The hydration reset's keepDirtyValues needs it live, so
  // subscribe here or a slow fetch would clobber in-progress edits.
  void form.formState.isDirty;
  void form.formState.dirtyFields;
  const bioValue = (form.watch('bio') as string) ?? '';

  return (
    <ProtectedRoute>
      <div className="container mx-auto max-w-2xl py-8">
        <h1 className="mb-8 text-3xl font-bold">Profile</h1>

        <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="space-y-8">
          {/* Avatar */}
          <section className="space-y-2">
            <Label>Profile picture</Label>
            <ProfilePictureUpload currentAvatarUrl={avatarUrl} onUploaded={setAvatarUrl} />
          </section>

          {/* Basic info */}
          <section className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" value={user?.email ?? ''} disabled readOnly />
            </div>

            <FormField
              control={form.control}
              name="firstName"
              render={({ field }) => (
                <div className="space-y-2">
                  <Label htmlFor="firstName">First name</Label>
                  <Input id="firstName" {...field} />
                  {errors.firstName?.message && (
                    <p role="alert" className="text-destructive text-sm">
                      {String(errors.firstName.message)}
                    </p>
                  )}
                </div>
              )}
            />

            <FormField
              control={form.control}
              name="lastName"
              render={({ field }) => (
                <div className="space-y-2">
                  <Label htmlFor="lastName">Last name</Label>
                  <Input id="lastName" {...field} />
                  {errors.lastName?.message && (
                    <p role="alert" className="text-destructive text-sm">
                      {String(errors.lastName.message)}
                    </p>
                  )}
                </div>
              )}
            />

            <FormField
              control={form.control}
              name="displayName"
              render={({ field }) => (
                <div className="space-y-2">
                  <Label htmlFor="displayName">Display name</Label>
                  <Input id="displayName" placeholder="Name shown to readers" {...field} />
                  {errors.displayName?.message && (
                    <p role="alert" className="text-destructive text-sm">
                      {String(errors.displayName.message)}
                    </p>
                  )}
                </div>
              )}
            />

            <FormField
              control={form.control}
              name="bio"
              render={({ field }) => (
                <div className="space-y-2">
                  <Label htmlFor="bio">Bio</Label>
                  <textarea
                    id="bio"
                    className="min-h-24 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    placeholder="Tell readers about yourself. Markdown is supported."
                    {...field}
                  />
                  {errors.bio?.message && (
                    <p role="alert" className="text-destructive text-sm">
                      {String(errors.bio.message)}
                    </p>
                  )}
                  <p className="text-muted-foreground text-right text-xs">
                    {bioValue.length}/{BIO_MAX}
                  </p>
                </div>
              )}
            />
          </section>

          {/* Preferences */}
          <section className="space-y-4">
            <h2 className="text-lg font-semibold">Preferences</h2>

            <FormField
              control={form.control}
              name="emailNotifications"
              render={({ field }) => (
                <div className="flex items-center justify-between">
                  <Label htmlFor="emailNotifications">Email notifications</Label>
                  <Switch
                    id="emailNotifications"
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                </div>
              )}
            />

            <FormField
              control={form.control}
              name="marketingEmails"
              render={({ field }) => (
                <div className="flex items-center justify-between">
                  <Label htmlFor="marketingEmails">Marketing emails</Label>
                  <Switch
                    id="marketingEmails"
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                </div>
              )}
            />
          </section>

          {loadState === 'error' && (
            <p role="alert" className="text-destructive text-sm">
              Couldn&apos;t load your current preferences. Saving is disabled to avoid
              overwriting them.
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              variant="destructive"
              onClick={() => handleDeleteOpenChange(true)}
            >
              Delete Account
            </Button>
            <Button
              type="button"
              variant="outline"
              busy={exporting}
              onClick={async () => {
                setExporting(true);
                await downloadAccountData();
                setExporting(false);
              }}
            >
              Download my data
            </Button>
            <Button type="submit" disabled={loadState !== 'loaded'} busy={loadState === 'loading'}>
              {loadState === 'loading' ? 'Loading…' : 'Save Changes'}
            </Button>
          </div>
        </form>

        <Dialog open={deleteOpen} onOpenChange={handleDeleteOpenChange}>
          <DialogContent
            onPointerDownOutside={(e) => deleting && e.preventDefault()}
            onEscapeKeyDown={(e) => deleting && e.preventDefault()}
          >
            <DialogHeader>
              <DialogTitle>Delete account</DialogTitle>
              <DialogDescription>
                Your account is deactivated and all your books are deleted now. The books cannot
                be recovered. Any paid subscription is cancelled immediately, so you won&apos;t be
                billed again. We keep your account and billing record for 18 months to handle
                complaints and payment disputes, then erase it. Our{' '}
                <Link href="/privacy" className="text-primary underline-offset-4 hover:underline">
                  Privacy Policy
                </Link>{' '}
                says what the record holds. To have it erased sooner, email{' '}
                <a href={SUPPORT_MAILTO} className="text-primary underline-offset-4 hover:underline">
                  {SUPPORT_EMAIL}
                </a>
                .
              </DialogDescription>
            </DialogHeader>
            {/* Form wrapper so Enter submits once the confirmation matches
                (DeleteBookModal precedent). Sibling of the profile form, not
                nested — the dialog renders in a portal anyway. */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (deleteConfirmed && !deleting) {
                  handleDeleteAccount().catch((err) =>
                    console.error('Account delete failed:', err)
                  );
                }
              }}
            >
              <div className="space-y-2 py-2">
                <Label htmlFor="confirm-delete-account">
                  Type <span className="font-mono font-bold">{accountEmail}</span> to confirm
                </Label>
                <Input
                  id="confirm-delete-account"
                  type="text"
                  value={deleteConfirmText}
                  onChange={(e) => setDeleteConfirmText(e.target.value)}
                  placeholder="Enter your account email exactly"
                  disabled={deleting}
                  className="font-mono"
                  autoComplete="off"
                  autoFocus
                  aria-invalid={deleteConfirmText !== '' && !deleteConfirmed ? true : undefined}
                  aria-describedby={
                    deleteConfirmText !== '' && !deleteConfirmed
                      ? 'confirm-delete-account-error'
                      : undefined
                  }
                />
                {deleteConfirmText !== '' && !deleteConfirmed && (
                  <p
                    id="confirm-delete-account-error"
                    role="alert"
                    className="text-destructive text-xs"
                  >
                    Email must match exactly (case-sensitive)
                  </p>
                )}
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => handleDeleteOpenChange(false)}
                  disabled={deleting}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={!deleteConfirmed || deleting}
                  busy={deleting}
                >
                  {deleting ? 'Deactivating…' : 'Deactivate account and delete books'}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>
    </ProtectedRoute>
  );
}
