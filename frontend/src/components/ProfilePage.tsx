import { useEffect, useState, type ChangeEvent, type ReactNode } from "react";
import type { User } from "@supabase/supabase-js";
import { ACCENT_COLORS } from "../constants";
import { hashPasscode, verifyPasscode } from "../utils/passcode";
import type { Settings } from "../types";
import type { AccountProfile } from "../hooks/useProfile";

interface Props {
  settings: Settings;
  onUpdate: (partial: Partial<Settings>) => void;
  user: User;
  profile: AccountProfile;
  profileLoading: boolean;
  profileError: string | null;
  onSaveName: (name: string) => Promise<void>;
  onSaveUsername: (username: string) => Promise<void>;
  onUploadAvatar: (file: File) => Promise<void>;
  onRemoveAvatar: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onChangeEmail: (email: string) => Promise<void>;
  onChangePassword: (password: string) => Promise<void>;
  onSignOutOtherSessions: () => Promise<void>;
  onSignOutEverywhere: () => Promise<void>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="bg-surface rounded-2xl border border-white/5 p-4 sm:p-5 mb-4">
      <p className="text-xs font-medium text-base-50/50 mb-3 uppercase tracking-wide">{title}</p>
      {children}
    </div>
  );
}

export function ProfilePage({ settings, onUpdate, user, profile, profileLoading, profileError, onSaveName, onSaveUsername, onUploadAvatar, onRemoveAvatar, onSignOut, onChangeEmail, onChangePassword, onSignOutOtherSessions, onSignOutEverywhere }: Props) {
  const [nameDraft, setNameDraft] = useState(profile.displayName || settings.displayName);
  const [nameSaved, setNameSaved] = useState(false);
  const [nameBusy, setNameBusy] = useState(false);
  const [usernameDraft, setUsernameDraft] = useState(profile.username);
  const [usernameSaved, setUsernameSaved] = useState(false);
  const [usernameBusy, setUsernameBusy] = useState(false);
  const [profileActionBusy, setProfileActionBusy] = useState(false);
  const [profileActionError, setProfileActionError] = useState<string | null>(null);

  const [currentPass, setCurrentPass] = useState("");
  const [newPass, setNewPass] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [passError, setPassError] = useState<string | null>(null);
  const [passSuccess, setPassSuccess] = useState<string | null>(null);
  const [emailDraft, setEmailDraft] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailNotice, setEmailNotice] = useState<string | null>(null);
  const [accountPassword, setAccountPassword] = useState("");
  const [confirmAccountPassword, setConfirmAccountPassword] = useState("");
  const [accountPasswordBusy, setAccountPasswordBusy] = useState(false);
  const [accountPasswordError, setAccountPasswordError] = useState<string | null>(null);
  const [accountPasswordNotice, setAccountPasswordNotice] = useState<string | null>(null);
  const [sessionActionBusy, setSessionActionBusy] = useState(false);
  const [sessionActionError, setSessionActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!profileLoading) setNameDraft(profile.displayName || settings.displayName);
  }, [profile.displayName, profileLoading, settings.displayName]);
  useEffect(() => {
    if (!profileLoading) setUsernameDraft(profile.username);
  }, [profile.username, profileLoading]);

  const saveName = async () => {
    setNameBusy(true);
    setProfileActionError(null);
    try {
      await onSaveName(nameDraft.trim());
      setNameSaved(true);
      setTimeout(() => setNameSaved(false), 1500);
    } catch (error) {
      setProfileActionError(error instanceof Error ? error.message : "Could not save your profile name.");
    } finally {
      setNameBusy(false);
    }
  };

  const saveUsername = async () => {
    setUsernameBusy(true);
    setProfileActionError(null);
    try {
      await onSaveUsername(usernameDraft.trim());
      setUsernameSaved(true);
      setTimeout(() => setUsernameSaved(false), 1500);
    } catch (error) {
      setProfileActionError(error instanceof Error ? error.message : "Could not save your username.");
    } finally {
      setUsernameBusy(false);
    }
  };

  const handleAvatarFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setProfileActionBusy(true);
    setProfileActionError(null);
    try { await onUploadAvatar(file); }
    catch (error) { setProfileActionError(error instanceof Error ? error.message : "Could not update your profile photo."); }
    finally { setProfileActionBusy(false); }
  };

  const handleRemoveAvatar = async () => {
    setProfileActionBusy(true);
    setProfileActionError(null);
    try { await onRemoveAvatar(); }
    catch (error) { setProfileActionError(error instanceof Error ? error.message : "Could not remove your profile photo."); }
    finally { setProfileActionBusy(false); }
  };

  const logout = async (switching = false) => {
    const action = switching ? "Switch or add an account" : "Log out";
    const question = switching
      ? "Sign out so you can sign in to another account or create one? Your conversations stay saved to this account."
      : "Log out of Nexora? Your conversations stay saved to this account.";
    if (!confirm(question)) return;
    try { await onSignOut(); }
    catch (error) { setProfileActionError(error instanceof Error ? error.message : "Could not log out. Try again."); }
  };

  const changeEmail = async () => {
    const email = emailDraft.trim();
    setEmailError(null);
    setEmailNotice(null);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setEmailError("Enter a valid email address.");
      return;
    }
    if (email.toLowerCase() === (user.email || "").toLowerCase()) {
      setEmailError("That is already the email address on this account.");
      return;
    }
    setEmailBusy(true);
    try {
      await onChangeEmail(email);
      setEmailDraft("");
      setEmailNotice("Confirmation email sent. Follow the link to finish changing your email.");
    } catch (error) {
      setEmailError(error instanceof Error ? error.message : "Could not change your email address.");
    } finally {
      setEmailBusy(false);
    }
  };

  const changeAccountPassword = async () => {
    setAccountPasswordError(null);
    setAccountPasswordNotice(null);
    if (accountPassword.length < 8) {
      setAccountPasswordError("Use at least 8 characters for your password.");
      return;
    }
    if (accountPassword !== confirmAccountPassword) {
      setAccountPasswordError("The passwords do not match.");
      return;
    }
    setAccountPasswordBusy(true);
    try {
      await onChangePassword(accountPassword);
      setAccountPassword("");
      setConfirmAccountPassword("");
      setAccountPasswordNotice("Your account password was updated.");
    } catch (error) {
      setAccountPasswordError(error instanceof Error ? error.message : "Could not update your account password.");
    } finally {
      setAccountPasswordBusy(false);
    }
  };

  const signOutSessions = async (everywhere: boolean) => {
    setSessionActionError(null);
    const prompt = everywhere
      ? "Sign out this account on every device, including this one?"
      : "Sign out this account on all other devices? This device stays signed in.";
    if (!confirm(prompt)) return;
    setSessionActionBusy(true);
    try {
      await (everywhere ? onSignOutEverywhere() : onSignOutOtherSessions());
    } catch (error) {
      setSessionActionError(error instanceof Error ? error.message : "Could not update your active sessions.");
    } finally {
      setSessionActionBusy(false);
    }
  };

  const resetPassFields = () => {
    setCurrentPass("");
    setNewPass("");
    setConfirmPass("");
  };

  const handleSavePasscode = async () => {
    setPassError(null);
    setPassSuccess(null);

    if (settings.passcode.enabled && settings.passcode.hash) {
      if (!currentPass) {
        setPassError("Enter your current passcode first.");
        return;
      }
      const ok = await verifyPasscode(currentPass, settings.passcode.hash);
      if (!ok) {
        setPassError("That current passcode doesn't match.");
        return;
      }
    }

    if (newPass.length < 4) {
      setPassError("New passcode should be at least 4 characters.");
      return;
    }
    if (newPass !== confirmPass) {
      setPassError("Passcodes don't match.");
      return;
    }

    const hash = await hashPasscode(newPass);
    onUpdate({ passcode: { enabled: true, hash } });
    resetPassFields();
    setPassSuccess("Passcode saved.");
  };

  const handleDisablePasscode = async () => {
    setPassError(null);
    setPassSuccess(null);

    if (settings.passcode.hash) {
      if (!currentPass) {
        setPassError("Enter your current passcode to turn the lock off.");
        return;
      }
      const ok = await verifyPasscode(currentPass, settings.passcode.hash);
      if (!ok) {
        setPassError("That current passcode doesn't match.");
        return;
      }
    }

    onUpdate({ passcode: { enabled: false, hash: null } });
    resetPassFields();
    setPassSuccess("Passcode lock turned off.");
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8 sm:py-8 max-w-2xl mx-auto w-full">
      <h1 className="font-display text-xl font-bold text-base-50 mb-1">👤 Profile</h1>
      <p className="text-sm text-base-50/50 mb-6">
        Manage your Nexora account, profile photo, and personal workspace settings.
      </p>

      <Section title="Account">
        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
          <div className="w-16 h-16 rounded-full bg-surface-light border border-white/10 overflow-hidden flex items-center justify-center text-lg font-semibold text-base-50/75 shrink-0">
            {profile.avatarUrl ? <img src={profile.avatarUrl} alt="Profile" className="w-full h-full object-cover" /> : (profile.displayName || user.email || "U").slice(0, 2).toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-base-50 truncate">{profile.displayName || "Your Nexora account"}</p>
            <p className="text-xs text-base-50/50 truncate mt-1">{user.email || "No email on this account"}</p>
            <p className={`text-[11px] mt-1 ${user.email_confirmed_at || user.confirmed_at ? "text-emerald-400" : "text-amber-300"}`}>
              {user.email_confirmed_at || user.confirmed_at ? "Email verified" : "Email verification required"}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <label className="cursor-pointer px-3 py-2 rounded-lg bg-surface-light text-base-50/80 text-xs hover:bg-surface-lighter">
              {profileActionBusy ? "Saving…" : profile.avatarUrl ? "Change photo" : "Upload photo"}
              <input type="file" accept="image/jpeg,image/png,image/webp" onChange={handleAvatarFile} disabled={profileActionBusy} className="sr-only" />
            </label>
            {profile.avatarPath && <button type="button" disabled={profileActionBusy} onClick={handleRemoveAvatar} className="px-3 py-2 rounded-lg bg-surface-light text-base-50/65 text-xs hover:text-red-400 disabled:opacity-50">Remove</button>}
          </div>
        </div>
        <p className="text-[11px] text-base-50/35 mt-3">Private JPEG, PNG, or WebP photo · up to 5 MB</p>
        {(profileError || profileActionError) && <p role="alert" className="mt-3 text-xs text-red-300">{profileActionError || profileError}</p>}
        <div className="flex flex-wrap gap-2 mt-4 pt-4 border-t border-white/5">
          <button type="button" onClick={() => void logout(true)} className="px-3 py-2 rounded-lg bg-surface-light text-base-50/75 text-xs hover:text-base-50">Switch / add account</button>
          <button type="button" onClick={() => void logout(false)} className="px-3 py-2 rounded-lg bg-red-500/10 text-red-300 text-xs hover:bg-red-500/20">Log out</button>
        </div>
      </Section>

      <Section title="Account security">
        <div className="space-y-4">
          <div>
            <p className="text-sm text-base-50/80 mb-1">Change email</p>
            <p className="text-xs text-base-50/40 mb-2">Supabase will email a confirmation link before the new address takes effect.</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="email"
                value={emailDraft}
                onChange={(event) => setEmailDraft(event.target.value)}
                autoComplete="email"
                placeholder={user.email || "New email address"}
                className="min-w-0 flex-1 rounded-lg border border-transparent bg-surface-light px-3 py-2 text-sm text-base-50 outline-none focus:border-ember/40"
              />
              <button type="button" disabled={emailBusy} onClick={() => void changeEmail()} className="rounded-lg bg-ember px-4 py-2 text-sm font-medium text-onaccent disabled:opacity-50">
                {emailBusy ? "Sending…" : "Change email"}
              </button>
            </div>
            {emailError && <p role="alert" className="mt-2 text-xs text-red-300">{emailError}</p>}
            {emailNotice && <p role="status" className="mt-2 text-xs text-emerald-300">{emailNotice}</p>}
          </div>

          <div className="border-t border-white/5 pt-4">
            <p className="text-sm text-base-50/80 mb-1">Change password</p>
            <p className="text-xs text-base-50/40 mb-2">Use at least 8 characters. Passwords are managed by Supabase Auth.</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input type="password" value={accountPassword} onChange={(event) => setAccountPassword(event.target.value)} autoComplete="new-password" placeholder="New password" className="min-w-0 rounded-lg border border-transparent bg-surface-light px-3 py-2 text-sm text-base-50 outline-none focus:border-ember/40" />
              <input type="password" value={confirmAccountPassword} onChange={(event) => setConfirmAccountPassword(event.target.value)} autoComplete="new-password" placeholder="Confirm new password" className="min-w-0 rounded-lg border border-transparent bg-surface-light px-3 py-2 text-sm text-base-50 outline-none focus:border-ember/40" />
            </div>
            {accountPasswordError && <p role="alert" className="mt-2 text-xs text-red-300">{accountPasswordError}</p>}
            {accountPasswordNotice && <p role="status" className="mt-2 text-xs text-emerald-300">{accountPasswordNotice}</p>}
            <button type="button" disabled={accountPasswordBusy} onClick={() => void changeAccountPassword()} className="mt-2 rounded-lg bg-surface-light px-4 py-2 text-sm text-base-50/80 hover:text-base-50 disabled:opacity-50">
              {accountPasswordBusy ? "Updating…" : "Update password"}
            </button>
          </div>

          <div className="border-t border-white/5 pt-4">
            <p className="text-sm text-base-50/80 mb-1">Active sessions</p>
            <p className="text-xs text-base-50/40 mb-2">You can revoke sessions on other devices or sign out everywhere.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={sessionActionBusy} onClick={() => void signOutSessions(false)} className="rounded-lg bg-surface-light px-3 py-2 text-xs text-base-50/75 hover:text-base-50 disabled:opacity-50">Sign out other devices</button>
              <button type="button" disabled={sessionActionBusy} onClick={() => void signOutSessions(true)} className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-300 hover:bg-red-500/20 disabled:opacity-50">Sign out everywhere</button>
            </div>
            {sessionActionError && <p role="alert" className="mt-2 text-xs text-red-300">{sessionActionError}</p>}
          </div>
        </div>
      </Section>

      <Section title="Display name">
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            placeholder="What should your buddy call you?"
            className="flex-1 bg-surface-light rounded-lg px-3 py-2 text-sm text-base-50 outline-none border border-transparent focus:border-ember/40"
          />
          <button
            type="button"
            disabled={nameBusy}
            onClick={() => void saveName()}
            className="px-4 py-2 rounded-lg bg-ember text-onaccent text-sm font-medium hover:brightness-110 disabled:opacity-50 transition-all"
          >
            {nameBusy ? "Saving…" : nameSaved ? "Saved ✓" : "Save"}
          </button>
        </div>
      </Section>

      <Section title="Username">
        <p className="text-xs text-base-50/40 mb-3">Choose a username administrators can use to find your account.</p>
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="flex min-w-0 flex-1 items-center rounded-lg border border-transparent bg-surface-light px-3 focus-within:border-ember/40">
            <span className="text-sm text-base-50/35">@</span>
            <input
              value={usernameDraft}
              onChange={(event) => setUsernameDraft(event.target.value)}
              placeholder="your_username"
              maxLength={32}
              autoComplete="username"
              className="min-w-0 flex-1 bg-transparent px-2 py-2 text-sm text-base-50 outline-none"
            />
          </div>
          <button
            type="button"
            disabled={usernameBusy}
            onClick={() => void saveUsername()}
            className="rounded-lg bg-ember px-4 py-2 text-sm font-medium text-onaccent hover:brightness-110 disabled:opacity-50 transition-all"
          >
            {usernameBusy ? "Saving…" : usernameSaved ? "Saved ✓" : "Save username"}
          </button>
        </div>
      </Section>

      <Section title="App color">
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-3">
          {ACCENT_COLORS.map((c) => (
            <button
              key={c.id}
              onClick={() => onUpdate({ accentColor: c.id })}
              title={c.label}
              className={`flex flex-col items-center gap-1.5 rounded-xl p-2 border transition-colors ${
                settings.accentColor === c.id
                  ? "border-white/40 bg-surface-light"
                  : "border-transparent hover:bg-surface-light/50"
              }`}
            >
              <span
                className="w-8 h-8 rounded-full"
                style={{ background: `linear-gradient(135deg, ${c.from}, ${c.to})` }}
              />
              <span className="text-[11px] text-base-50/60">{c.label}</span>
            </button>
          ))}
        </div>
      </Section>

      <Section title="Personalize">
        <p className="text-xs text-base-50/40 mb-2">
          Tell your buddy how you want it to behave — tone, quirks, anything.
        </p>
        <textarea
          value={settings.personality}
          onChange={(e) => onUpdate({ personality: e.target.value })}
          rows={3}
          placeholder="e.g. extra playful, keep replies short, be a bit sarcastic, always double-check math..."
          className="w-full bg-surface-light rounded-lg px-3 py-2 text-sm text-base-50 outline-none resize-none border border-transparent focus:border-ember/40"
        />
      </Section>

      <Section title="Local passcode">
        <p className="text-xs text-base-50/40 mb-3">
          This optional convenience lock is stored with your private Nexora settings. Your account password remains managed securely by Supabase Auth.
        </p>

        <div className="flex items-center justify-between mb-3">
          <span className="text-sm text-base-50/80">Passcode lock</span>
          <span
            className={`text-xs px-2 py-1 rounded-full ${
              settings.passcode.enabled
                ? "bg-ember/15 text-ember"
                : "bg-surface-light text-base-50/40"
            }`}
          >
            {settings.passcode.enabled ? "Enabled" : "Disabled"}
          </span>
        </div>

        <div className="space-y-2">
          {settings.passcode.enabled && (
            <input
              type="password"
              value={currentPass}
              onChange={(e) => setCurrentPass(e.target.value)}
              placeholder="Current passcode"
              className="w-full bg-surface-light rounded-lg px-3 py-2 text-sm text-base-50 outline-none border border-transparent focus:border-ember/40"
            />
          )}
          <input
            type="password"
            value={newPass}
            onChange={(e) => setNewPass(e.target.value)}
            placeholder={settings.passcode.enabled ? "New passcode" : "Set a passcode"}
            className="w-full bg-surface-light rounded-lg px-3 py-2 text-sm text-base-50 outline-none border border-transparent focus:border-ember/40"
          />
          <input
            type="password"
            value={confirmPass}
            onChange={(e) => setConfirmPass(e.target.value)}
            placeholder="Confirm new passcode"
            className="w-full bg-surface-light rounded-lg px-3 py-2 text-sm text-base-50 outline-none border border-transparent focus:border-ember/40"
          />

          {passError && <p className="text-xs text-red-400">{passError}</p>}
          {passSuccess && <p className="text-xs text-ember">{passSuccess}</p>}

          <div className="flex gap-2 pt-1">
            <button
              onClick={handleSavePasscode}
              className="px-4 py-2 rounded-lg bg-ember text-onaccent text-sm font-medium hover:brightness-110 transition-all"
            >
              {settings.passcode.enabled ? "Update passcode" : "Enable lock"}
            </button>
            {settings.passcode.enabled && (
              <button
                onClick={handleDisablePasscode}
                className="px-4 py-2 rounded-lg bg-surface-light text-base-50/70 text-sm hover:text-red-400 transition-colors"
              >
                Turn off lock
              </button>
            )}
          </div>
        </div>
      </Section>
    </div>
  );
}
