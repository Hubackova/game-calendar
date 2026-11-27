/**
 * Znacky u her: srdicko („oblíbené“) nebo zarovka („zajímá mě“). Hra muze mit
 * vzdy jen jednu, proto je to mapa id -> znacka, ne dve mnoziny.
 *
 * localStorage zustava zdrojem pravdy pro neprihlaseneho cloveka i cache pro
 * prihlaseneho — znackovat musi jit bez uctu a beze site. Supabase je nad tim
 * jen synchronizacni vrstva.
 *
 * Ulozeni muze byt nedostupne (privatni okno, zakazana data), proto vzdy v try.
 */
import { getClient } from "./supabase";

export type Mark = "fav" | "interest";

const STORAGE_KEY = "game-marks";
/** Puvodni klic s polem id, kdyz existovaly jen oblibene. */
const LEGACY_KEY = "favorite-games";

export function loadMarks(): Map<number, Mark> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, string>;
      return new Map(
        Object.entries(parsed)
          .filter(([, mark]) => mark === "fav" || mark === "interest")
          .map(([id, mark]) => [Number(id), mark as Mark]),
      );
    }

    // Migrace ze stareho formatu — vsechno byly oblibene.
    const legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) ?? "[]");
    if (!Array.isArray(legacy)) return new Map();
    return new Map(
      legacy.filter(Number.isFinite).map((id: number) => [id, "fav"]),
    );
  } catch {
    return new Map();
  }
}

export function saveMarks(marks: Map<number, Mark>): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(Object.fromEntries(marks)),
    );
  } catch {
    /* bez ukladani aplikace porad funguje, jen se to nezapamatuje */
  }
}

/**
 * Zapis jedne znacky na server. Odznaceni posila `mark: null` — nahrobek,
 * ktery pri pristi synchronizaci prebije starsi znacku z jineho zarizeni.
 * `updated_at` nastavuje trigger v databazi, klientske hodiny se neposilaji.
 *
 * Chybu spolkneme: lokalni stav uz je zapsany a synchronizace ho dozene.
 */
export async function pushMark(
  userId: string,
  gameId: number,
  mark: Mark | null,
): Promise<void> {
  const supabase = await getClient();
  if (!supabase) return;
  const { error } = await supabase
    .from("marks")
    .upsert({ user_id: userId, game_id: gameId, mark });
  if (error) console.error("Značku se nepodařilo uložit:", error.message);
}

/**
 * Prvni prihlaseni na zarizeni: lokalni znacky nemaji cas zmeny, takze o
 * jejich stari nevime nic. Jedina bezztratova volba je sjednoceni — co je
 * lokalne a na serveru chybi, nahrajeme; zbytek prebira server.
 *
 * Vraci slouceny stav, ktery se rovnou ulozi do localStorage jako cache.
 */
export async function syncMarks(
  userId: string,
  local: Map<number, Mark>,
): Promise<Map<number, Mark>> {
  const supabase = await getClient();
  if (!supabase) return local;

  const { data, error } = await supabase
    .from("marks")
    .select("game_id, mark")
    .eq("user_id", userId);
  if (error) throw new Error(error.message);

  const merged = new Map<number, Mark>();
  const remote = new Set<number>();
  for (const row of data ?? []) {
    remote.add(row.game_id);
    // `null` je nahrobek po odznaceni — na tuhle hru znacka patrit nema.
    if (row.mark === "fav" || row.mark === "interest") {
      merged.set(row.game_id, row.mark);
    }
  }

  const missing = [...local.entries()].filter(([id]) => !remote.has(id));
  for (const [id, mark] of missing) merged.set(id, mark);

  if (missing.length) {
    const { error: upsertError } = await supabase.from("marks").upsert(
      missing.map(([id, mark]) => ({ user_id: userId, game_id: id, mark })),
    );
    if (upsertError) throw new Error(upsertError.message);
  }

  saveMarks(merged);
  return merged;
}
