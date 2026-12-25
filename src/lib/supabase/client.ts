import { createClient } from "@supabase/supabase-js";

export function createMessengerClient() {
  const projectUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
  const publicKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!projectUrl || !publicKey) return null;
  const url = new URL(projectUrl);
  const local =
    (import.meta.env.DEV &&
      ["localhost", "127.0.0.1"].includes(url.hostname)) ||
    (import.meta.env.MODE === "e2e" && url.origin === "http://127.0.0.1:55321");
  if (
    (url.protocol !== "https:" && !local) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("Invalid Supabase project URL");
  }
  if (publicKey.startsWith("sb_secret_"))
    throw new Error("A public Supabase key is required");
  if (!publicKey.startsWith("sb_publishable_")) {
    // Legacy anon JWT is supported only if its public role claim is anon.
    const body = publicKey.split(".")[1];
    try {
      if (
        JSON.parse(atob(body.replaceAll("-", "+").replaceAll("_", "/")))
          .role !== "anon"
      )
        throw new Error();
    } catch {
      throw new Error("A public Supabase key is required");
    }
  }
  return createClient(url.origin, publicKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  });
}
export type MessengerClient = NonNullable<
  ReturnType<typeof createMessengerClient>
>;
