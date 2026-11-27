/**
 * Pripojeni k Supabase. Klic je publishable (`sb_publishable_…`), takze smi do
 * bundlu — izolaci dat nedrzi on, ale RLS politika v migraci. Legacy `anon`
 * klic zamerne nepouzivame: Supabase ho ke konci roku 2026 rusi a nejde
 * rotovat.
 *
 * Knihovna se nacita az ve chvili, kdy je opravdu potreba. Staticky import
 * stal 56 kB gzip, ktere by stahoval i navstevnik, co se nikdy neprihlasi —
 * a takovych je drtiva vetsina. Typy jsou `import type`, ten se pri buildu
 * vyparí a nic netahne.
 *
 * Bez promennych klient neexistuje vubec. Web pak bezi presne jako dosud, jen
 * se neukaze prihlaseni — deploy bez nastavenych klicu tim nespadne.
 */
import type { Session, SupabaseClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

/** Je prihlasovani vubec k dispozici? Rozhoduje o tom, jestli se ukaze v UI. */
export const authEnabled = Boolean(url && key);

export type { Session };

/** Jednou nacteny modul uz se znovu netahne; dalsi volani dostanou tentyz slib. */
let pending: Promise<SupabaseClient | null> | null = null;

export function getClient(): Promise<SupabaseClient | null> {
  if (!authEnabled) return Promise.resolve(null);
  pending ??= import("@supabase/supabase-js").then(({ createClient }) =>
    createClient(url, key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        /* Navrat z prihlaseni nese token v adrese, ten je potreba vyzobnout
           driv, nez si ji aplikace srovna do kanonicke podoby. */
        detectSessionInUrl: true,
      },
    }),
  );
  return pending;
}

/**
 * Nese adresa navrat z prihlaseni? PKCE vraci `?code=`, implicitni tok
 * `#access_token=`, chyba `#error_description=`. Dokud je tam neco z toho,
 * nesmi si aplikace adresu prepsat — tim by prihlaseni tise zahodila.
 */
export function authParamsInUrl(): boolean {
  const hash = window.location.hash;
  if (hash.includes("access_token=") || hash.includes("error_description=")) {
    return true;
  }
  return new URLSearchParams(window.location.search).has("code");
}

/** Lezi v prohlizeci ulozena session? Klic ma tvar `sb-<ref>-auth-token`. */
function hasStoredSession(): boolean {
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const name = localStorage.key(index);
      if (name?.startsWith("sb-") && name.endsWith("-auth-token")) return true;
    }
  } catch {
    /* privatni okno nebo zakazana data — pak proste nikdo prihlaseny neni */
  }
  return false;
}

/**
 * Ma se knihovna nacitat uz pri startu? Jen kdyz je koho prihlasit — tedy
 * lezi tu ulozena session, nebo se clovek prave vraci od poskytovatele.
 */
export const authMayBeActive = () =>
  authEnabled && (authParamsInUrl() || hasStoredSession());

/* Import rozjedeme hned pri vyhodnoceni modulu, at na nej navrat z Googlu
   ceka co nejkratsi dobu. */
if (authMayBeActive()) void getClient();

/**
 * Prihlasi odber zmen session. Vraci funkci na odhlaseni odberu, ktera
 * funguje i kdyz se modul jeste nestihl nacist.
 */
export function onAuthChange(callback: (session: Session | null) => void) {
  let unsubscribe: (() => void) | undefined;
  let cancelled = false;

  void getClient().then((client) => {
    if (!client || cancelled) return;
    const { data } = client.auth.onAuthStateChange((_event, session) => {
      callback(session);
    });
    unsubscribe = () => data.subscription.unsubscribe();
  });

  return () => {
    cancelled = true;
    unsubscribe?.();
  };
}

/** Kam se ma vratit prihlasovaci odkaz — vcetne jazykove verze. */
const redirectTo = () => `${window.location.origin}${window.location.pathname}`;

async function client(): Promise<SupabaseClient> {
  const instance = await getClient();
  if (!instance) throw new Error("Přihlašování není nastavené");
  return instance;
}

export async function signInWithEmail(email: string): Promise<void> {
  const { error } = await (
    await client()
  ).auth.signInWithOtp({
    email,
    options: { emailRedirectTo: redirectTo() },
  });
  if (error) throw error;
}

export async function signInWithGoogle(): Promise<void> {
  const { error } = await (
    await client()
  ).auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: redirectTo() },
  });
  if (error) throw error;
}

export async function signOut(): Promise<void> {
  const instance = await getClient();
  await instance?.auth.signOut();
}
