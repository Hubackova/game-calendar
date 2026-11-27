/**
 * Pripojeni k Supabase. Klic je publishable (`sb_publishable_…`), takze smi do
 * bundlu — izolaci dat nedrzi on, ale RLS politika v migraci. Legacy `anon`
 * klic zamerne nepouzivame: Supabase ho ke konci roku 2026 rusi a nejde
 * rotovat.
 *
 * Bez promennych klient neexistuje. Web pak bezi presne jako dosud, jen se
 * neukaze prihlaseni — deploy bez nastavenych klicu tim nespadne.
 */
import { createClient, type Session } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

export const supabase =
  url && key
    ? createClient(url, key, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          /* Prihlasovaci odkaz se vraci s tokenem v adrese, ten je potreba
             vyzobnout driv, nez `url.ts` adresu prepise. */
          detectSessionInUrl: true,
        },
      })
    : null;

/** Je prihlasovani vubec k dispozici? Rozhoduje o tom, jestli se ukaze v UI. */
export const authEnabled = supabase !== null;

export type { Session };

/** Kam se ma vratit prihlasovaci odkaz — vcetne jazykove verze. */
const redirectTo = () => `${window.location.origin}${window.location.pathname}`;

export async function signInWithEmail(email: string): Promise<void> {
  if (!supabase) throw new Error("Přihlašování není nastavené");
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: redirectTo() },
  });
  if (error) throw error;
}

export async function signInWithGoogle(): Promise<void> {
  if (!supabase) throw new Error("Přihlašování není nastavené");
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: redirectTo() },
  });
  if (error) throw error;
}

export async function signOut(): Promise<void> {
  await supabase?.auth.signOut();
}
