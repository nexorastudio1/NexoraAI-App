import { useCallback, useEffect, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { supabase } from "../lib/supabase";
import { trackActivity } from "../utils/activity";

const AVATAR_BUCKET = "profile-photos";
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const AVATAR_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export interface AccountProfile {
  displayName: string;
  username: string;
  avatarPath: string | null;
  avatarUrl: string | null;
}

function nameFromUser(user: User) {
  const metadataName = user.user_metadata?.full_name || user.user_metadata?.name;
  return typeof metadataName === "string" ? metadataName.slice(0, 80) : "";
}

export function useProfile(user: User) {
  const [profile, setProfile] = useState<AccountProfile>({ displayName: nameFromUser(user), username: "", avatarPath: null, avatarUrl: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supabase) return;
    setLoading(true);
    setError(null);
    const { data, error: queryError } = await supabase
      .from("profiles")
      .select("display_name, username, avatar_path")
      .eq("id", user.id)
      .maybeSingle();
    if (queryError) {
      setError(`Profile storage could not be loaded. Apply supabase/schema.sql and check Storage policies. ${queryError.message}`);
      setLoading(false);
      return;
    }
    const path = data?.avatar_path || null;
    let avatarUrl: string | null = null;
    if (path) {
      const { data: signed, error: signedError } = await supabase.storage.from(AVATAR_BUCKET).createSignedUrl(path, 12 * 60 * 60);
      if (signedError) setError(`The private profile photo could not be opened. ${signedError.message}`);
      else avatarUrl = signed.signedUrl;
    }
    setProfile({ displayName: data?.display_name || nameFromUser(user), username: data?.username || "", avatarPath: path, avatarUrl });
    setLoading(false);
  }, [user]);

  useEffect(() => { void load(); }, [load]);

  const updateDisplayName = useCallback(async (displayName: string) => {
    if (!supabase) throw new Error("Profile storage is not configured.");
    const cleaned = displayName.trim();
    if (cleaned.length > 80) throw new Error("Display names can be up to 80 characters.");
    const { error: saveError } = await supabase.from("profiles").update({ display_name: cleaned }).eq("id", user.id);
    if (saveError) throw saveError;
    setProfile((previous) => ({ ...previous, displayName: cleaned }));
    void trackActivity("profile_updated");
  }, [user.id]);

  const updateUsername = useCallback(async (username: string) => {
    if (!supabase) throw new Error("Profile storage is not configured.");
    const cleaned = username.trim().toLowerCase();
    if (cleaned && !/^[a-z0-9_]{3,32}$/.test(cleaned)) throw new Error("Usernames must be 3–32 characters and use only letters, numbers, and underscores.");
    const { error: saveError } = await supabase.from("profiles").update({ username: cleaned || null }).eq("id", user.id);
    if (saveError) throw saveError;
    setProfile((previous) => ({ ...previous, username: cleaned }));
    void trackActivity("profile_updated");
  }, [user.id]);

  const uploadAvatar = useCallback(async (file: File) => {
    if (!supabase) throw new Error("Profile storage is not configured.");
    if (!AVATAR_TYPES.has(file.type)) throw new Error("Choose a JPEG, PNG, or WebP image.");
    if (file.size === 0 || file.size > MAX_AVATAR_BYTES) throw new Error("Profile photos must be smaller than 5 MB.");
    const extension = file.type === "image/jpeg" ? "jpg" : file.type === "image/png" ? "png" : "webp";
    const path = `${user.id}/${crypto.randomUUID()}.${extension}`;
    const { error: uploadError } = await supabase.storage.from(AVATAR_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
    if (uploadError) throw uploadError;

    const { error: saveError } = await supabase.from("profiles").update({ avatar_path: path }).eq("id", user.id);
    if (saveError) {
      await supabase.storage.from(AVATAR_BUCKET).remove([path]);
      throw saveError;
    }
    const { data: signed, error: signedError } = await supabase.storage.from(AVATAR_BUCKET).createSignedUrl(path, 12 * 60 * 60);
    if (signedError) throw signedError;
    const previousPath = profile.avatarPath;
    setProfile((previous) => ({ ...previous, avatarPath: path, avatarUrl: signed.signedUrl }));
    if (previousPath) void supabase.storage.from(AVATAR_BUCKET).remove([previousPath]);
    void trackActivity("avatar_uploaded");
  }, [profile.avatarPath, user.id]);

  const removeAvatar = useCallback(async () => {
    if (!supabase) throw new Error("Profile storage is not configured.");
    const oldPath = profile.avatarPath;
    const { error: saveError } = await supabase.from("profiles").update({ avatar_path: null }).eq("id", user.id);
    if (saveError) throw saveError;
    setProfile((previous) => ({ ...previous, avatarPath: null, avatarUrl: null }));
    if (oldPath) {
      const { error: removeError } = await supabase.storage.from(AVATAR_BUCKET).remove([oldPath]);
      if (removeError) throw removeError;
    }
    void trackActivity("avatar_removed");
  }, [profile.avatarPath, user.id]);

  return { profile, loading, error, reload: load, updateDisplayName, updateUsername, uploadAvatar, removeAvatar };
}
