import { supabase } from "../lib/supabase";

export interface GeneratedImageData {
  data: string;
  mimeType: string;
  model: string;
}

export async function saveGeneratedImage(image: GeneratedImageData, prompt: string, userId: string): Promise<string> {
  if (!supabase) throw new Error("Image storage is not configured.");
  const binary = atob(image.data);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  const ext = image.mimeType === "image/jpeg" ? "jpg" : image.mimeType === "image/webp" ? "webp" : "png";
  const path = userId + "/" + crypto.randomUUID() + "." + ext;
  const { error: uploadError } = await supabase.storage.from("generated-images").upload(path, new Blob([bytes], { type: image.mimeType }), { contentType: image.mimeType, upsert: false });
  if (uploadError) throw new Error("The generated image could not be saved.");
  const { data, error } = await supabase.from("generated_images").insert({
    user_id: userId, prompt, model: image.model, mime_type: image.mimeType, storage_path: path,
  }).select("id").single();
  if (error || !data?.id) {
    await supabase.storage.from("generated-images").remove([path]);
    throw new Error("The generated image could not be saved.");
  }
  return data.id;
}
