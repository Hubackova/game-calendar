import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import "./App.css";
import type { Game } from "./types";
import { suggestDescription } from "./gemini";
import { EDITOR_TOOLS } from "./config";
import {
  loadMarks,
  pushMark,
  saveMarks,
  syncMarks,
  type Mark,
} from "./favorites";
import {
  authEnabled,
  authMayBeActive,
  authParamsInUrl,
  onAuthChange,
  signInWithEmail,
  signInWithGoogle,
  signOut,
  type Session,
} from "./supabase";
import { introSeen, markIntroSeen } from "./intro";
import { applyTheme, loadTheme, type Theme } from "./theme";
import { LANG_PREFIX } from "./meta";
import {
  formatDay,
  formatMonthYear,
  getLang,
  metricLabel,
  months,
  ogLocale,
  setLang,
  t,
  weekdays,
  type Lang,
} from "./i18n";
import { fetchGamesByIds } from "./igdb";
import {
  GAMEPAD_PATHS,
  GAMEPAD_STROKE,
  GAMEPAD_VIEWBOX,
  coverUrl,
  dayOfMonth,
} from "./game";
import { exportMonthPng } from "./export";
import {
  CURRENT_MONTH,
  CURRENT_YEAR,
  localizedUrl,
  parseUrl,
  viewYear,
  type View,
} from "./url";
import { countPageview } from "./analytics";
import {
  compareHrejCalendar,
  compareReleaseDates,
  createCompany,
  searchCompanies,
  createGame,
  guessGameType,
  hrejGameUrl,
  planGame,
  searchHrejGamesByTitle,
  searchGamesByTitle,
  renderCover,
  attachCoverToGame,
  day,
  updateReleaseDate,
  type DateCheck,
  type ExistingCheck,
  type GamePlan,
  type HrejGame,
  type Period,
  type GameType,
  type HrejRef,
} from "./hrej";

/**
 * Hra bez obalky na IGDB. Drzi stejny pomer stran 3 / 4 jako obrazek, aby
 * mrizka kalendare ani seznam karet nepreskakovaly.
 */
function CoverPlaceholder({
  name,
  width,
  className,
}: {
  name: string;
  width: number;
  /** Aby placeholder dedil stejne zaobleni a stin jako `img` vedle nej. */
  className?: string;
}) {
  return (
    <div
      className={
        className ? `cover-placeholder ${className}` : "cover-placeholder"
      }
      style={{ width }}
      title={name}
      aria-label={name}
      role="img"
    >
      <svg
        className="cover-placeholder-icon"
        viewBox={`0 0 ${GAMEPAD_VIEWBOX} ${GAMEPAD_VIEWBOX}`}
        fill="none"
        stroke="currentColor"
        strokeWidth={GAMEPAD_STROKE}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {GAMEPAD_PATHS.map((path) => (
          <path key={path} d={path} />
        ))}
      </svg>
    </div>
  );
}

/**
 * Datum vypisujeme jen tak presne, jak ho IGDB zna. U ctvrtletnich vydani je
 * timestamp posledni den kvartalu, takze bez `date_format` by z „Q1 2027“
 * vzniklo zavadejici „31. 3. 2027“.
 */
const releaseDate = (game: Game) => {
  const { first_release_date: timestamp, date_format: precision } = game;
  if (timestamp == null || precision === 7) return t("unknownDate");

  const date = new Date(timestamp * 1000);
  if (precision != null && precision >= 3 && precision <= 6) {
    return `Q${precision - 2} ${date.getFullYear()}`;
  }
  if (precision === 2) return String(date.getFullYear());
  if (precision === 1) return formatMonthYear(date);
  return formatDay(date);
};

/**
 * Datum z payloadu pro Hrej lidsky. Redakcni nastroje jsou cesky, proto
 * natvrdo `cs-CZ`, a casove pasmo Prahy, aby se den neposunul — payload nese
 * pulnoc v prazskem case.
 */
const hrejDateLabel = (plan: {
  releaseDate: string | null;
  displayJustReleaseYear: boolean;
}) => {
  if (!plan.releaseDate) return "IGDB datum neuvádí";

  const date = new Date(plan.releaseDate);
  /* U nepresneho data posilame 31. 12., vypsat ho jako den by ale redakci
     matlo — hra v ten den nevychazi, je to jen zastupna hodnota. */
  if (plan.displayJustReleaseYear) {
    const year = new Intl.DateTimeFormat("cs-CZ", {
      year: "numeric",
      timeZone: "Europe/Prague",
    }).format(date);
    return `jen rok ${year} (uloží se jako 31. 12.)`;
  }

  return new Intl.DateTimeFormat("cs-CZ", {
    dateStyle: "long",
    timeZone: "Europe/Prague",
  }).format(date);
};

/** Radek detailu; prazdne hodnoty se nevykresli, aby karta nebyla plna pomlcek. */
function Detail({
  label,
  value,
}: {
  label: string;
  value?: string | string[];
}) {
  const text = Array.isArray(value) ? value.join(", ") : value;
  if (!text) return null;

  return (
    <>
      <dt>{label}</dt>
      <dd>{text}</dd>
    </>
  );
}

/** Sdilene telo potvrzovaciho modalu — Escape a backdrop resi nativni dialog. */
function ConfirmDialog({
  open,
  heading,
  busy,
  confirmDisabled,
  confirmLabel,
  onCancel,
  onConfirm,
  children,
}: {
  open: boolean;
  heading: string;
  busy: boolean;
  confirmDisabled?: boolean;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
  children: React.ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);

  return (
    <dialog ref={dialog} className="confirm" onClose={onCancel}>
      <h3>{heading}</h3>
      <div className="confirm-body">{children}</div>
      <div className="confirm-actions">
        <button type="button" onClick={onCancel} disabled={busy}>
          Zrušit
        </button>
        <button
          type="button"
          className="primary"
          onClick={onConfirm}
          disabled={busy || confirmDisabled}
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

/**
 * Upozorneni nad rekapitulaci, jestli hra na hreji uz neni. Podobne nazvy
 * hlasime taky — duplikat vznika typicky prave tehdy, kdyz se presna shoda
 * mine o drobnost („Phantom Blade 0“ vs. „Phantom Blade Zero“).
 */
function ExistsBanner({ existing }: { existing: ExistingCheck }) {
  const link = (game: HrejGame) => {
    const url = hrejGameUrl(game.coolUrl);
    const label = `${game.title}${
      game.releaseDate ? ` (${game.releaseDate.slice(0, 10)})` : ""
    }`;
    return url ? (
      <a href={url} target="_blank" rel="noreferrer">
        {label}
      </a>
    ) : (
      <span>{label}</span>
    );
  };

  if (existing.exact) {
    return (
      <p className="exists exists-found">
        Hra na Hrej <strong>už je</strong>: {link(existing.exact)}
      </p>
    );
  }

  if (existing.similar.length > 0) {
    return (
      <p className="exists exists-similar">
        Přesná shoda nenalezena, ale Hrej má podobné záznamy:{" "}
        {existing.similar.map((game, index) => (
          <span key={game.id}>
            {index > 0 && ", "}
            {link(game)}
          </span>
        ))}
      </p>
    );
  }

  return <p className="exists exists-none">Na Hrej jsem hru nenašla.</p>;
}

/**
 * Radek `developerId` / `publisherId` v rekapitulaci. Firmu lze bud dohledat
 * v ciselniku, nebo zalozit novou — hledani je tu proto, ze IGDB nazvy se
 * casto lisi ("Bandai Namco Entertainment" vs. "BANDAI NAMCO") a slepe
 * zakladani by delalo duplikaty.
 */
function CompanyRow({
  label,
  role,
  found,
  chosen,
  onChosen,
  onError,
}: {
  label: string;
  role: "developer" | "publisher";
  found: { term: string; match: HrejRef | null } | null;
  chosen: HrejRef | null;
  onChosen: (ref: HrejRef) => void;
  onError: (message: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState(found?.term ?? "");
  const [results, setResults] = useState<HrejRef[] | null>(null);
  const [searching, setSearching] = useState(false);

  const search = () => {
    const term = query.trim();
    if (!term) return;
    setSearching(true);
    searchCompanies(role, term)
      .then(setResults)
      .catch((err: Error) => {
        console.error(err);
        setResults([]);
        onError(err.message);
      })
      .finally(() => setSearching(false));
  };

  return (
    <>
      <dt>{label}</dt>
      <dd>
        {chosen ? (
          <>
            {chosen.title} ({chosen.id}){" "}
            <button
              type="button"
              className="inline-add"
              onClick={() => setPicking(true)}
            >
              změnit
            </button>
          </>
        ) : (
          <>
            {found ? (
              <>prázdné — „{found.term}“ Hrej nezná </>
            ) : (
              <>prázdné (IGDB neuvádí) </>
            )}
            {found && (
              <button
                type="button"
                className="inline-add"
                disabled={adding}
                onClick={() => {
                  setAdding(true);
                  createCompany(role, found.term)
                    .then(onChosen)
                    .catch((err: Error) => {
                      console.error(err);
                      onError(err.message);
                    })
                    .finally(() => setAdding(false));
                }}
              >
                {adding ? "Zakládám…" : "Přidat na Hrej"}
              </button>
            )}{" "}
            <button
              type="button"
              className="inline-add"
              onClick={() => setPicking(true)}
            >
              najít existující
            </button>
          </>
        )}

        {picking && (
          <div className="company-picker">
            <div className="parent-input">
              <input
                type="search"
                value={query}
                aria-label={`Hledat ${label} v číselníku Hrej`}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  // Jinak by Enter poslal cely dialog.
                  event.preventDefault();
                  search();
                }}
              />
              <button
                type="button"
                onClick={search}
                disabled={searching || !query.trim()}
              >
                {searching ? "Hledám…" : "Hledat"}
              </button>
            </div>
            {results && (
              <ul className="parent-results">
                {results.map((company) => (
                  <li key={company.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onChosen(company);
                        setPicking(false);
                        setResults(null);
                      }}
                    >
                      {company.title}{" "}
                      <span className="meta">#{company.id}</span>
                    </button>
                  </li>
                ))}
                {!results.length && <li className="meta">Nic nenalezeno</li>}
              </ul>
            )}
          </div>
        )}
      </dd>
    </>
  );
}

/** Nahled obalky, ktera pujde na hrej — drzi si i vlastni object URL. */
function useCoverPreview() {
  const [preview, setPreview] = useState<{ blob: Blob; url: string } | null>(
    null,
  );

  useEffect(() => {
    if (!preview) return;
    return () => URL.revokeObjectURL(preview.url);
  }, [preview]);

  return {
    preview,
    show: (blob: Blob) => setPreview({ blob, url: URL.createObjectURL(blob) }),
    clear: () => setPreview(null),
  };
}

/**
 * Nahrani samotne obalky primo ze zakladaciho modalu. Ma smysl hlavne tehdy,
 * kdyz uz hra na Hrej je (viz `ExistsBanner`) — zalozit ji znovu nechceme,
 * ale obalka muze chybet. Pri zalozeni hry se obalka nahrava sama, tohle je
 * samostatny krok navic.
 */
function UploadOnlyButton({
  game,
  hrej,
  blob,
  onError,
}: {
  game: Game;
  /** Zaznam na Hrej, kteremu se obalka nastavi jako hlavni obrazek. */
  hrej: HrejGame;
  blob: Blob;
  onError: (message: string) => void;
}) {
  const [state, setState] = useState<"idle" | "confirm" | "uploading" | "done">(
    "idle",
  );

  /*
   * Natazeny stav se sam po chvili povoli. Upload zaklada zaznam v cizim CMS
   * a nejde vzit zpet — tlacitko cekajici na potvrzeni donekonecna by driv ci
   * pozdeji odchytlo kliknuti, ktere mu nepatri.
   */
  useEffect(() => {
    if (state !== "confirm") return;
    const timer = setTimeout(() => setState("idle"), 4000);
    return () => clearTimeout(timer);
  }, [state]);

  const upload = () => {
    setState("uploading");
    onError("");
    attachCoverToGame(game, hrej, blob)
      .then(() => setState("done"))
      .catch((err: Error) => {
        console.error(err);
        onError(err.message);
        setState("idle");
      });
  };

  return (
    <button
      type="button"
      className={
        state === "confirm"
          ? "inline-add cover-upload cover-upload-armed"
          : "inline-add cover-upload"
      }
      disabled={state === "uploading" || state === "done"}
      onClick={() => (state === "confirm" ? upload() : setState("confirm"))}
    >
      {state === "confirm"
        ? "Opravdu nastavit?"
        : state === "uploading"
          ? "Nahrávám…"
          : state === "done"
            ? "Obálka nastavena ✓"
            : "Nahrát obálku k této hře"}
    </button>
  );
}

/**
 * Radek s datem vydani. Kdyz hra na Hrej uz je a ma tam jine datum, nema smysl
 * ukazovat jen to spravne z IGDB — clovek by musel odejit do porovnavaciho
 * nastroje. Krizek proto rovnou rekne, ze se to rozchazi, a nabidne opravu.
 */
function ReleaseDateRow({ plan }: { plan: GamePlan }) {
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [fixed, setFixed] = useState(false);

  const hrej = plan.existing.exact;
  const igdbDate = plan.payload.releaseDate;
  const differs =
    hrej != null &&
    igdbDate != null &&
    day(hrej.releaseDate) !== day(igdbDate) &&
    !fixed;

  return (
    <>
      <dt>Datum vydání</dt>
      <dd>
        {hrejDateLabel(plan.payload)}
        {differs && (
          <span className="date-check date-bad">
            ✕ na Hrej je{" "}
            {hrejDateLabel({
              releaseDate: hrej.releaseDate ?? null,
              displayJustReleaseYear: false,
            })}
            <button
              type="button"
              className="inline-add"
              disabled={state === "saving"}
              onClick={() => {
                setState("saving");
                setMessage(null);
                updateReleaseDate(
                  hrej,
                  igdbDate,
                  plan.payload.displayJustReleaseYear,
                )
                  .then(() => {
                    setFixed(true);
                    setState("idle");
                  })
                  .catch((err: Error) => {
                    console.error(err);
                    setMessage(err.message);
                    setState("failed");
                  });
              }}
            >
              {state === "saving"
                ? "Ukládám…"
                : state === "failed"
                  ? "Zkusit znovu"
                  : "Opravit na Hrej"}
            </button>
          </span>
        )}
        {fixed && (
          <span className="date-check date-ok">✓ opraveno na Hrej</span>
        )}
        {message && <span className="error"> · {message}</span>}
      </dd>
    </>
  );
}

/** Popisek dohledaneho ciselniku: `Rebel Wolves (2951)` nebo varovani. */
const refLabel = (
  found: { term: string; match: { id: number; title: string } | null } | null,
) => {
  if (!found) return "prázdné (IGDB neuvádí)";
  if (!found.match) return `prázdné — „${found.term}“ Hrej nezná`;
  return `${found.match.title} (${found.match.id})`;
};

/**
 * Zalozeni hry na hreji. Ciselniky dohledame jeste pred potvrzenim, aby modal
 * ukazal skutecna id; potvrzeni pak nahraje obalku a hned zapise hru.
 */
function NewGameButton({ game }: { game: Game }) {
  const [state, setState] = useState<
    "idle" | "preparing" | "confirm" | "sending" | "done" | "failed"
  >("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [plan, setPlan] = useState<GamePlan | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  /** hrej odmita prazdny `text.cs`, popis proto pise clovek tady. */
  const [description, setDescription] = useState("");
  const [suggesting, setSuggesting] = useState(false);
  /** Zanry navrzene mapovanim, clovek je v modalu upravuje. */
  const [genres, setGenres] = useState<HrejRef[]>([]);
  const [gameType, setGameType] = useState<GameType>("GAME");
  /** Firmy dohledane v ciselniku, pripadne cerstve zalozene. */
  const [developer, setDeveloper] = useState<HrejRef | null>(null);
  const [publisher, setPublisher] = useState<HrejRef | null>(null);
  /** Rodicovska hra pro DLC — bez ni zapis nepustime. */
  const [parent, setParent] = useState<HrejRef | null>(null);
  const [parentQuery, setParentQuery] = useState("");
  const [parentResults, setParentResults] = useState<HrejRef[] | null>(null);
  const [searchingParent, setSearchingParent] = useState(false);

  const searchParent = () => {
    const query = parentQuery.trim();
    if (!query) return;
    setSearchingParent(true);
    searchGamesByTitle(query)
      .then(setParentResults)
      .catch((err: Error) => {
        console.error(err);
        setParentResults([]);
      })
      .finally(() => setSearchingParent(false));
  };
  const { preview, show, clear } = useCoverPreview();
  const open = state === "confirm" || state === "sending";
  if (!game.cover) return null;

  const close = () => {
    clear();
    setPlan(null);
    setState("idle");
  };

  return (
    <>
      <button
        type="button"
        className="cover-action"
        disabled={state === "preparing" || open}
        title={message ?? created ?? "Založit / upravit hru na Hrej"}
        aria-label={`Založit hru na Hrej: ${game.name}`}
        onClick={() => {
          setState("preparing");
          setMessage(null);
          Promise.all([renderCover(game), planGame(game)])
            .then(([blob, prepared]) => {
              show(blob);
              setPlan(prepared);
              setGenres(prepared.genres.suggested);
              setGameType(guessGameType(game));
              setDeveloper(prepared.developer?.match ?? null);
              setPublisher(prepared.publisher?.match ?? null);
              setState("confirm");
            })
            .catch((err: Error) => {
              console.error(err);
              setMessage(err.message);
              setState("failed");
            });
        }}
      >
        {state === "preparing" || state === "sending"
          ? "…"
          : state === "failed"
            ? "!"
            : state === "done"
              ? "✓"
              : "+"}
      </button>

      <ConfirmDialog
        open={open}
        heading="Založit hru na Hrej?"
        busy={state === "sending"}
        confirmDisabled={gameType === "DLC" && !parent}
        confirmLabel={state === "sending" ? "Zakládám…" : "Vytvořit hru"}
        onCancel={close}
        onConfirm={() => {
          if (!preview || !plan) return;
          setState("sending");
          createGame(game, preview.blob, plan, {
            description: description.trim(),
            genreIds: genres.map((genre) => genre.id),
            type: gameType,
            parentGameId: parent?.id ?? null,
            developerId: developer?.id ?? null,
            publisherId: publisher?.id ?? null,
          })
            .then((result) => {
              const label = `Vytvořeno: ${result.coolUrl ?? result.id ?? "bez id"}`;
              setCreated(
                result.imageWarning
                  ? `${label} — obrázek se nepodařilo připojit: ${result.imageWarning}`
                  : label,
              );
              close();
              // Hra vznikla i s varovanim, jen upozornime vykricnikem.
              setState(result.imageWarning ? "failed" : "done");
            })
            .catch((err: Error) => {
              console.error(err);
              setMessage(err.message);
              clear();
              setPlan(null);
              setState("failed");
            });
        }}
      >
        {plan && <ExistsBanner existing={plan.existing} />}
        {preview && (
          <div className="cover-preview">
            <img src={preview.url} alt="" width={130} />
            {/* Kdyz hra teprve vznika, nahraje se obalka sama pri zalozeni —
                tlacitko by svadelo k tomu nahrat ji na Hrej dvakrat. */}
            {plan?.existing.exact && (
              <UploadOnlyButton
                game={game}
                hrej={plan.existing.exact}
                blob={preview.blob}
                onError={(text) => setMessage(text || null)}
              />
            )}
          </div>
        )}
        {plan && (
          <dl className="details">
            <Detail label="Název" value={plan.payload.title} />
            <Detail
              label="Platformy"
              value={plan.platforms.map((found) => refLabel(found)).join(", ")}
            />
            <CompanyRow
              label="Vývojář"
              role="developer"
              found={plan.developer}
              chosen={developer}
              onChosen={setDeveloper}
              onError={setMessage}
            />
            <CompanyRow
              label="Vydavatel"
              role="publisher"
              found={plan.publisher}
              chosen={publisher}
              onChosen={setPublisher}
              onError={setMessage}
            />
            <Detail
              label="PEGI"
              value={
                plan.payload.pegiRating == null
                  ? "IGDB neuvádí"
                  : String(plan.payload.pegiRating)
              }
            />
            {/* Datum a „jen rok“ jsou jedna informace, ve dvou radcich se
                musely v hlave skladat dohromady. */}
            <ReleaseDateRow plan={plan} />
          </dl>
        )}

        <div className="game-type">
          <span className="field-label">
            Typ záznamu{" "}
            {game.game_type && (
              <span className="hint">— IGDB uvádí „{game.game_type}“</span>
            )}
          </span>
          <select
            value={gameType}
            aria-label="Typ záznamu"
            onChange={(event) => {
              setGameType(event.target.value as GameType);
              setParentResults(null);
            }}
          >
            <option value="GAME">GAME — samostatná hra</option>
            <option value="DLC">DLC — rozšíření</option>
          </select>

          {gameType === "DLC" && (
            <div className="parent-search">
              <span className="field-label">
                Rodičovská hra{" "}
                <span className="hint">— vyber ji z databáze Hrej</span>
              </span>
              {parent ? (
                <ul className="chips">
                  <li>
                    {parent.title} ({parent.id})
                    <button
                      type="button"
                      aria-label="Zrušit výběr rodičovské hry"
                      onClick={() => setParent(null)}
                    >
                      ×
                    </button>
                  </li>
                </ul>
              ) : (
                <>
                  <div className="parent-input">
                    <input
                      type="search"
                      value={parentQuery}
                      placeholder="Název hry na Hrej…"
                      aria-label="Hledat rodičovskou hru"
                      onChange={(event) => setParentQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter") return;
                        // Jinak by Enter poslal cely dialog.
                        event.preventDefault();
                        searchParent();
                      }}
                    />
                    <button
                      type="button"
                      onClick={searchParent}
                      disabled={searchingParent || !parentQuery.trim()}
                    >
                      {searchingParent ? "Hledám…" : "Hledat"}
                    </button>
                  </div>
                  {parentResults && (
                    <ul className="parent-results">
                      {parentResults.map((candidate) => (
                        <li key={candidate.id}>
                          <button
                            type="button"
                            onClick={() => setParent(candidate)}
                          >
                            {candidate.title}{" "}
                            <span className="meta">#{candidate.id}</span>
                          </button>
                        </li>
                      ))}
                      {!parentResults.length && (
                        <li className="meta">Nic nenalezeno</li>
                      )}
                    </ul>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {plan && (
          <div className="genres">
            <span className="field-label">
              Žánry na Hrej{" "}
              <span className="hint">
                — namapované z IGDB, uprav podle potřeby
              </span>
            </span>
            <ul className="chips">
              {genres.map((genre) => (
                <li key={genre.id}>
                  {genre.title}
                  <button
                    type="button"
                    aria-label={`Odebrat žánr ${genre.title}`}
                    onClick={() =>
                      setGenres((current) =>
                        current.filter((item) => item.id !== genre.id),
                      )
                    }
                  >
                    ×
                  </button>
                </li>
              ))}
              {!genres.length && <li className="empty">žádný žánr</li>}
            </ul>
            <select
              value=""
              aria-label="Přidat žánr"
              onChange={(event) => {
                const added = plan.genres.catalogue.find(
                  (genre) => String(genre.id) === event.target.value,
                );
                if (added) setGenres((current) => [...current, added]);
              }}
            >
              <option value="">Přidat žánr…</option>
              {plan.genres.catalogue
                .filter((genre) => !genres.some((it) => it.id === genre.id))
                .map((genre) => (
                  <option key={genre.id} value={genre.id}>
                    {genre.title}
                  </option>
                ))}
            </select>
          </div>
        )}

        <label className="description">
          <span className="field-label">
            Popis:{" "}
            <button
              type="button"
              className="inline-add"
              disabled={suggesting}
              onClick={() => {
                setSuggesting(true);
                setMessage(null);
                suggestDescription(game)
                  .then(setDescription)
                  .catch((err: Error) => {
                    console.error(err);
                    setMessage(err.message);
                  })
                  .finally(() => setSuggesting(false));
              }}
            >
              {suggesting ? "Píšu…" : "Navrhnout přes Gemini"}
            </button>
          </span>
          <textarea
            value={description}
            rows={4}
            placeholder="Český popis hry…"
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
      </ConfirmDialog>
    </>
  );
}

/** Den v mesici, na ktery hra pripada; jen u presneho data. */
/** Jedna hra v policku kalendare — jen obalka, nazev je v tooltipu. */
function CalendarEntry({
  game,
  onOpen,
}: {
  game: Game;
  onOpen: (game: Game) => void;
}) {
  return (
    <li className="cal-game">
      <button
        type="button"
        className="cal-open"
        title={game.name}
        onClick={() => onOpen(game)}
      >
        {game.cover ? (
          <img
            src={coverUrl(game.cover.image_id, "cell")}
            /* Bez CORS by export do PNG otravil platno; navic by si prohlizec
               drzel druhou cache, kdyby atribut pribyl az pri exportu. */
            crossOrigin="anonymous"
            alt={game.name}
            width={76}
            loading="lazy"
          />
        ) : (
          // Bez obalky by policko zustalo prazdne, tady nazev smysl ma.
          <CoverPlaceholder name={game.name} width={76} className="cal-cover" />
        )}
      </button>
    </li>
  );
}

/** Detail hry po kliknuti v kalendari. */
function GameDialog({
  game,
  mark,
  onMark,
  onClose,
}: {
  game: Game | null;
  mark: Mark | undefined;
  onMark: (id: number, mark: Mark) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (game) dialog.current?.showModal();
    else dialog.current?.close();
  }, [game]);

  return (
    <dialog ref={dialog} className="confirm game-detail" onClose={onClose}>
      <h3>
        {game?.name ?? ""}
        {game && (
          <MarkButtons
            name={game.name}
            mark={mark}
            onMark={(next) => onMark(game.id, next)}
          />
        )}
        {/* Zakladaci modal se otevre nad timhle — dialogy se v top layeru
            vrstvi, takze detail hry pod nim zustane otevreny. */}
        {EDITOR_TOOLS && game && <NewGameButton game={game} />}
      </h3>
      <div className="confirm-body">
        {game && (
          <div className="detail-body">
            {game.cover ? (
              <img
                src={coverUrl(game.cover.image_id, "detail")}
                crossOrigin="anonymous"
                alt=""
                width={200}
                height={283}
              />
            ) : (
              <CoverPlaceholder
                name={game.name}
                width={200}
                className="detail-cover"
              />
            )}
            <div className="detail-text">
              <dl className="details">
                <Detail label={t("released")} value={releaseDate(game)} />
                <Detail label={t("developer")} value={game.developers} />
                <Detail label={t("publisher")} value={game.publishers} />
                <Detail label={t("platforms")} value={game.platforms} />
                <Detail label={t("genres")} value={game.genres} />
                <Detail label="PEGI" value={game.pegi} />
              </dl>
              {game.summary && <p className="detail-summary">{game.summary}</p>}
              {game.url && (
                <p className="detail-link">
                  <a href={game.url} target="_blank" rel="noreferrer">
                    {t("igdbPage")}
                  </a>
                </p>
              )}
            </div>
          </div>
        )}
      </div>
      <div className="confirm-actions">
        <button type="button" onClick={onClose}>
          Zavřít
        </button>
      </div>
    </dialog>
  );
}

/**
 * Mesicni mrizka. Hry s presnym datem sedi ve svem dni, hry se znamym jen
 * mesicem by na prvniho lhaly, takze maji vlastni pasek pod kalendarem.
 */
function CalendarMonth({
  games,
  year,
  month,
  onOpen,
  todayRef,
}: {
  games: Game[];
  year: number;
  month: number;
  onOpen: (game: Game) => void;
  /** Dnesni policko, aby na nej slo po otevreni odscrollovat. */
  todayRef?: React.Ref<HTMLDivElement>;
}) {
  const byDay = new Map<number, Game[]>();
  const withoutDay: Game[] = [];
  for (const game of games) {
    const day = dayOfMonth(game);
    if (day == null) withoutDay.push(game);
    else byDay.set(day, [...(byDay.get(day) ?? []), game]);
  }

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  // getUTCDay(): nedele = 0, my chceme pondeli jako prvni sloupec.
  const firstWeekday =
    (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
  const today = new Date();
  const isThisMonth =
    today.getFullYear() === year && today.getMonth() + 1 === month;

  const cells: (number | null)[] = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: daysInMonth }, (_, index) => index + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  return (
    <>
      <div className="calendar">
        {weekdays().map((day: string) => (
          <div key={day} className="cal-head">
            {day}
          </div>
        ))}
        {cells.map((day, index) => {
          const isToday = isThisMonth && day === today.getDate();
          return (
            <div
              key={index}
              ref={isToday ? todayRef : undefined}
              className={
                "cal-day" +
                (day === null ? " cal-empty" : "") +
                (isToday ? " cal-today" : "")
              }
            >
              {day !== null && (
                <>
                  <span className="cal-number">{day}</span>
                  <ul className="cal-games">
                    {(byDay.get(day) ?? []).map((game) => (
                      <CalendarEntry
                        key={game.id}
                        game={game}
                        onOpen={onOpen}
                      />
                    ))}
                  </ul>
                </>
              )}
            </div>
          );
        })}
      </div>

      {withoutDay.length > 0 && (
        <div className="cal-loose">
          <span className="field-label">{t("looseGames")}</span>
          <ul className="cal-games">
            {withoutDay.map((game) => (
              <CalendarEntry key={game.id} game={game} onOpen={onOpen} />
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/**
 * Kalendar pro jeden mesic, nebo pro cely rok — pak jsou mesice pod sebou.
 * Detail hry drzi tahle uroven, aby na dvanact mrizek stacil jeden dialog.
 */
function CalendarView({
  games,
  year,
  month,
  marks,
  onMark,
}: {
  games: Game[];
  year: number;
  /** `null` = cely rok. */
  month: number | null;
  marks: Map<number, Mark>;
  onMark: (id: number, mark: Mark) => void;
}) {
  const [detail, setDetail] = useState<Game | null>(null);
  const todayCell = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (todayCell.current) {
      todayCell.current.scrollIntoView({ block: "center" });
    } else {
      // Obdobi bez dneska — jinak by clovek zustal uprostred predchoziho vypisu.
      window.scrollTo({ top: 0 });
    }
  }, [year, month]);

  const monthOf = (game: Game) =>
    game.first_release_date == null
      ? null
      : new Date(game.first_release_date * 1000).getUTCMonth() + 1;

  const shownMonths = month
    ? [month]
    : Array.from({ length: 12 }, (_, index) => index + 1);

  return (
    <>
      {shownMonths.map((current) => (
        <section key={current} className="cal-month">
          {month === null && (
            <h2 className="cal-month-title">
              {months()[current - 1]} {year}
            </h2>
          )}
          <CalendarMonth
            games={games.filter((game) => monthOf(game) === current)}
            year={year}
            month={current}
            onOpen={setDetail}
            todayRef={todayCell}
          />
        </section>
      ))}

      <GameDialog
        game={detail}
        mark={detail ? marks.get(detail.id) : undefined}
        onMark={onMark}
        onClose={() => setDetail(null)}
      />
    </>
  );
}

/** Ikona zarovky; jako SVG, at ji lze barvit pres `currentColor`. */
function BulbIcon() {
  return (
    <svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true">
      <path
        fill="currentColor"
        d="M9 21h6v-1H9v1zm3-19a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2zm-2 16h4v1h-4v-1z"
      />
    </svg>
  );
}

/**
 * Zvyrazneni uvnitr prekladu: text mezi `*` se vysadi tucne. Alternativa by
 * byla rozsekat kazdou vetu na vlastni klice, cimz by se preklad rozpadl na
 * kusy, ktere prekladatel neumi slozit dohromady.
 */
function emphasis(text: string): ReactNode[] {
  return text
    .split("*")
    .map((part, index) =>
      index % 2 ? <strong key={index}>{part}</strong> : part,
    );
}

/** Lupa; stejne jako zarovka jednobarevna, at jde barvit pres `currentColor`. */
function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true">
      <path
        fill="currentColor"
        d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z"
      />
    </svg>
  );
}

/**
 * Znacky u hry. Hra muze mit jen jednu, takze kliknuti na druhou tu prvni
 * prepne — proto jedna komponenta pro obe, ne dve nezavisla tlacitka.
 */
function MarkButtons({
  name,
  mark,
  onMark,
}: {
  name: string;
  mark: Mark | undefined;
  onMark: (mark: Mark) => void;
}) {
  return (
    <>
      <button
        type="button"
        className={mark === "fav" ? "mark mark-fav-on" : "mark"}
        aria-pressed={mark === "fav"}
        title={mark === "fav" ? t("removeFav") : t("addFav")}
        aria-label={`${t("favOf")}: ${name}`}
        onClick={() => onMark("fav")}
      >
        ♥
      </button>
      <button
        type="button"
        className={mark === "interest" ? "mark mark-int-on" : "mark"}
        aria-pressed={mark === "interest"}
        title={mark === "interest" ? t("removeInterest") : t("addInterest")}
        aria-label={`${t("interestOf")}: ${name}`}
        onClick={() => onMark("interest")}
      >
        <BulbIcon />
      </button>
    </>
  );
}

/**
 * Kratke vysvetleni nad vypisem. Ukaze se napoprve a pak uz jen na vyzadani
 * z nastaveni — znacky jinak nikdo neobjevi, protoze jsou to jen dve ikonky.
 */
function Intro({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);

  return (
    <dialog ref={dialog} className="confirm intro" onClose={onClose}>
      <h3>{t("introTitle")}</h3>
      <div className="confirm-body">
        <p>{t("introWhat")}</p>
        <p>{emphasis(t("introPeriod"))}</p>

        <p>{emphasis(t("introMarks"))}</p>
        <ul className="intro-marks">
          <li className="intro-mark-fav">
            <span className="mark mark-fav-on" aria-hidden="true">
              ♥
            </span>
            <span>{emphasis(t("introFav"))}</span>
          </li>
          <li className="intro-mark-int">
            <span className="mark mark-int-on" aria-hidden="true">
              <BulbIcon />
            </span>
            <span>{emphasis(t("introInterest"))}</span>
          </li>
        </ul>
        <p>{emphasis(t("introFilter"))}</p>
        <p>{emphasis(t("introMarkedDate"))}</p>
        <p className="intro-note">{t("introStorage")}</p>
      </div>

      <div className="confirm-actions">
        {/* Bez toho da Chrome fokus scrollovatelnemu telu a nakresli kolem nej
            ramecek — a Enter by nemel co zavrit. */}
        <button type="button" className="primary" autoFocus onClick={onClose}>
          {t("introClose")}
        </button>
      </div>
    </dialog>
  );
}

/** Prepinac s pevnou nabidkou — pouzivame ho na zobrazeni i na filtr znacek. */
function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  /** `label` je i ReactNode — filtr znacek ma misto textu ikony. */
  options: { value: T; label: ReactNode; title?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          title={option.title}
          /* U ikonek je popisek jen znak, cteni nahlas by z nej nic nedalo. */
          aria-label={option.title}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Prepinac dne a noci. V liste staci ikonka toho druheho rezimu — kliknuti
 * prepne na nej a volba se ulozi. Vychozi je noc.
 */
function ThemeToggle({
  theme,
  onTheme,
}: {
  theme: Theme;
  onTheme: (theme: Theme) => void;
}) {
  const next: Theme = theme === "dark" ? "light" : "dark";
  const label = next === "dark" ? t("modeDark") : t("modeLight");

  return (
    <button
      type="button"
      className="theme-button"
      aria-label={label}
      title={label}
      onClick={() => onTheme(next)}
    >
      {next === "dark" ? "🌙" : "☀"}
    </button>
  );
}

/**
 * Nastaveni, ktera clovek meni zridka — jazyk, rezim, razeni a redakcni
 * nastroje. V liste by jen zabiraly misto, tak jsou pod ozubenym kolem.
 */
/**
 * Prihlaseni a odhlaseni v panelu nastaveni. Cely blok zmizi, kdyz nejsou
 * nastavene klice k Supabase — web pak bezi cistě lokalne jako driv.
 */
function AccountPanel({
  session,
  status,
}: {
  session: Session | null;
  /** Prubeh synchronizace z nadrizene urovne, at ho vidi i po zavreni panelu. */
  status: "idle" | "syncing" | "failed";
}) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">(
    "idle",
  );

  if (!authEnabled) return null;

  if (session) {
    return (
      <div className="setting setting-account">
        <span className="field-label">{t("account")}</span>
        <p className="account-who">
          {t("signedInAs")} <strong>{session.user.email}</strong>
        </p>
        {status === "syncing" && <p className="account-note">{t("syncing")}</p>}
        {status === "failed" && (
          <p className="account-note error">{t("syncFailed")}</p>
        )}
        <button type="button" className="inline-add" onClick={() => void signOut()}>
          {t("signOut")}
        </button>
      </div>
    );
  }

  return (
    <div className="setting setting-account">
      <span className="field-label">{t("account")}</span>
      <p className="account-note">{t("signInHint")}</p>

      <form
        className="account-form"
        onSubmit={(event) => {
          event.preventDefault();
          setState("sending");
          signInWithEmail(email.trim())
            .then(() => setState("sent"))
            .catch((error: Error) => {
              console.error(error);
              setState("failed");
            });
        }}
      >
        <input
          type="email"
          required
          value={email}
          placeholder={t("emailPlaceholder")}
          aria-label={t("signIn")}
          onChange={(event) => setEmail(event.target.value)}
        />
        <button type="submit" disabled={state === "sending"}>
          {t("sendLink")}
        </button>
      </form>

      {state === "sent" && <p className="account-note">{t("linkSent")}</p>}
      {state === "failed" && (
        <p className="account-note error">{t("signInFailed")}</p>
      )}

      <button
        type="button"
        className="inline-add"
        onClick={() => void signInWithGoogle()}
      >
        {t("signInGoogle")}
      </button>
    </div>
  );
}

function SettingsMenu({
  lang,
  onLang,
  metrics,
  canSortByDate,
  sortBy,
  onSort,
  tools,
  account,
  pinned = false,
  onHelp,
}: {
  lang: Lang;
  onLang: (lang: Lang) => void;
  /** Prazdne = neni podle ceho radit, radek se nezobrazi. */
  metrics: string[];
  /** Razeni podle data ma smysl jen v seznamu — mrizka data drzi sama. */
  canSortByDate: boolean;
  sortBy: string;
  onSort: (value: string) => void;
  /** Redakcni nastroje na konci panelu (jen pro EDITOR_TOOLS). */
  tools?: ReactNode;
  /** Prihlaseni; chybi, kdyz neni nastavena Supabase. */
  account?: ReactNode;
  /** Nastroj neco rozdelal — panel nesmi zmizet, jinak by se prace ztratila. */
  pinned?: boolean;
  /** Znovu ukaze uvodni vysvetleni. */
  onHelp: () => void;
}) {
  const [open, setOpen] = useState(false);
  const holder = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || pinned) return;
    const close = (event: MouseEvent) => {
      if (!holder.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open, pinned]);

  return (
    <div className="settings" ref={holder}>
      <button
        type="button"
        className="settings-button"
        aria-expanded={open}
        aria-label={t("settings")}
        title={t("settings")}
        onClick={() => setOpen((value) => !value)}
      >
        ⚙
      </button>

      {open && (
        <div className="settings-panel">
          {account}

          <div className="setting">
            <span className="field-label">{t("language")}</span>
            <Segmented
              label={t("language")}
              value={lang}
              options={[
                { value: "cs", label: "Česky" },
                { value: "en", label: "English" },
              ]}
              onChange={onLang}
            />
          </div>

          {(metrics.length > 0 || canSortByDate) && (
            <div className="setting">
              <span className="field-label">{t("sortLabel")}</span>
              <select
                value={
                  (sortBy === "date" && canSortByDate) ||
                  metrics.includes(sortBy)
                    ? sortBy
                    : "hypes"
                }
                aria-label={t("sortLabel")}
                onChange={(event) => onSort(event.target.value)}
              >
                <option value="hypes">{t("followers")}</option>
                {canSortByDate && <option value="date">{t("sortDate")}</option>}
                {metrics.map((label) => (
                  <option key={label} value={label}>
                    {metricLabel(label)}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="setting setting-help">
            <button
              type="button"
              className="inline-add"
              onClick={() => {
                setOpen(false);
                onHelp();
              }}
            >
              {t("howItWorks")}
            </button>
          </div>

          {tools && <div className="setting setting-tools">{tools}</div>}
        </div>
      )}
    </div>
  );
}

/** Kompaktni pasek cisel v hlavicce vysledku. */
function Stats({
  items,
}: {
  items: { value: number; label: string; tone?: "bad" }[];
}) {
  return (
    <ul className="stats">
      {items.map((item) => (
        <li key={item.label} className={item.tone}>
          <strong>{item.value}</strong> {item.label}
        </li>
      ))}
    </ul>
  );
}

/** Radek nesedicího data: ukazuje, ktery hrej zaznam se prepise. */
function MismatchRow({ check }: { check: DateCheck }) {
  const [state, setState] = useState<"idle" | "saving" | "done" | "failed">(
    "idle",
  );
  const [message, setMessage] = useState<string | null>(null);
  /** Po uspesne oprave uz na hreji plati datum z IGDB. */
  const [savedDate, setSavedDate] = useState<string | null>(null);

  const hrejDate = check.hrej?.releaseDate?.slice(0, 10) ?? "—";
  const igdbDate = check.igdbDate.slice(0, 10);
  const url = hrejGameUrl(check.hrej?.coolUrl);

  return (
    <li>
      <div>
        <strong>{check.game.name}</strong>
        <div className="meta">
          {/* Bez nazvu zaznamu by clovek klikal na Opravit naslepo. */}
          Hrej:{" "}
          {url ? (
            <a href={url} target="_blank" rel="noreferrer">
              {check.hrej?.title}
            </a>
          ) : (
            (check.hrej?.title ?? "—")
          )}{" "}
          {savedDate ? (
            <>
              <span className="was">{hrejDate}</span> → {savedDate} ✓
            </>
          ) : (
            <>
              {hrejDate} → IGDB: {igdbDate}
            </>
          )}
          {message && <span className="error"> · {message}</span>}
        </div>
      </div>
      <button
        type="button"
        disabled={state === "saving" || state === "done"}
        onClick={() => {
          if (!check.hrej) return;
          setState("saving");
          setMessage(null);
          updateReleaseDate(
            check.hrej,
            check.igdbDate,
            check.displayJustReleaseYear,
          )
            .then(() => {
              setSavedDate(igdbDate);
              setState("done");
            })
            .catch((err: Error) => {
              console.error(err);
              setMessage(err.message);
              setState("failed");
            });
        }}
      >
        {state === "saving"
          ? "Ukládám…"
          : state === "done"
            ? "Opraveno ✓"
            : state === "failed"
              ? "Zkusit znovu"
              : "Opravit"}
      </button>
    </li>
  );
}

/**
 * Hra, kterou automaticke parovani na Hrej nenaslo. Da se dohledat rucne —
 * treba proto, ze ji Hrej vede pod jinym nazvem. Vysledek je jen informace,
 * parovani by nemelo smysl, protoze se nikam neuklada.
 */
function MissingRow({ game }: { game: Game }) {
  const [query, setQuery] = useState(game.name);
  const [results, setResults] = useState<HrejGame[] | null>(null);
  const [searching, setSearching] = useState(false);

  const search = () => {
    const term = query.trim();
    if (!term) return;
    setSearching(true);
    searchHrejGamesByTitle(term)
      .then(setResults)
      .catch(() => setResults([]))
      .finally(() => setSearching(false));
  };

  return (
    <li className="missing-row">
      <div className="missing-row-content">
        <div className="row-head">
          <strong>{game.name}</strong>
          <span className="meta">{releaseDate(game)}</span>
        </div>

        <div className="parent-input">
          <input
            type="search"
            value={query}
            aria-label={`Najít ${game.name} na Hrej`}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              // Jinak by Enter poslal cely dialog.
              event.preventDefault();
              search();
            }}
          />
          <button
            type="button"
            onClick={search}
            disabled={searching || !query.trim()}
          >
            {searching ? "Hledám…" : "Najít na Hrej"}
          </button>
        </div>

        {results && (
          <ul className="found-list">
            {results.map((found) => (
              <li key={found.id}>
                {found.title}{" "}
                <span className="meta">
                  {found.releaseDate?.slice(0, 10) ?? "bez data"}
                </span>
              </li>
            ))}
            {!results.length && (
              <li className="meta empty">Hrej nic podobného nemá</li>
            )}
          </ul>
        )}
      </div>

      {game.cover ? (
        <NewGameButton game={game} />
      ) : (
        // Bez obalky nemame co nahrat, a tim ani mainImageId.
        <span className="meta">bez obálky</span>
      )}
    </li>
  );
}

type CompareResult = Awaited<ReturnType<typeof compareReleaseDates>>;
type ReverseResult = Awaited<ReturnType<typeof compareHrejCalendar>>;

/** Porovnani dat vydani mezi vypsanymi IGDB hrami a hrejem. */
function CompareButton({
  games,
  period,
  periodLabel,
  onBusy,
}: {
  games: Game[];
  /** Druha faze projde kalendar Hrej jen za tohle obdobi. */
  period: Period;
  periodLabel: string;
  /** Bezi porovnani nebo je otevreny vysledek — nadrizeny to musi vedet. */
  onBusy?: (busy: boolean) => void;
}) {
  const [state, setState] = useState<"idle" | "running" | "open" | "failed">(
    "idle",
  );
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [result, setResult] = useState<CompareResult | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  /** Druha faze: hrej kalendar -> IGDB, na vyzadani (184 dotazu do IGDB). */
  const [reverse, setReverse] = useState<ReverseResult | null>(null);
  const [reverseState, setReverseState] = useState<
    "idle" | "running" | "failed"
  >("idle");
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (state === "open") dialog.current?.showModal();
    else dialog.current?.close();
  }, [state]);

  useEffect(() => {
    onBusy?.(state !== "idle");
  }, [state, onBusy]);

  return (
    <>
      <button
        type="button"
        className="compare"
        disabled={state === "running" || !games.length}
        title={message ?? "Porovnat data vydání s Hrej"}
        onClick={() => {
          setState("running");
          setMessage(null);
          setProgress({ done: 0, total: 0 });
          compareReleaseDates(games, (done, total) =>
            setProgress({ done, total }),
          )
            .then((compared) => {
              setResult(compared);
              setState("open");
            })
            .catch((err: Error) => {
              console.error(err);
              setMessage(err.message);
              setState("failed");
            });
        }}
      >
        {state === "running"
          ? `Porovnávám ${progress.done}/${progress.total}…`
          : "Porovnat s Hrej"}
      </button>

      <dialog
        ref={dialog}
        className="confirm compare-result"
        onClose={() => setState("idle")}
      >
        <h3>Porovnání dat vydání</h3>
        <div className="confirm-body">
          {result && (
            <>
              <Stats
                items={[
                  { value: result.checked, label: "zkontrolováno" },
                  {
                    value: result.mismatched.length,
                    label: "nesedí",
                    tone: result.mismatched.length ? "bad" : undefined,
                  },
                  { value: result.missing.length, label: "Hrej nezná" },
                  ...(result.failed
                    ? [
                        {
                          value: result.failed,
                          label: "dotazů selhalo",
                          tone: "bad" as const,
                        },
                      ]
                    : []),
                ]}
              />

              {result.mismatched.length > 0 && (
                <ul className="mismatches">
                  {result.mismatched.map((check) => (
                    <MismatchRow key={check.game.id} check={check} />
                  ))}
                </ul>
              )}
              {!result.mismatched.length && (
                <p className="all-good">Všechna data sedí 🎉</p>
              )}

              {result.missing.length > 0 && (
                <details>
                  <summary>
                    Nenalezeno na Hrej ({result.missing.length})
                  </summary>
                  <ul className="mismatches">
                    {result.missing.map((game) => (
                      <MissingRow key={game.id} game={game} />
                    ))}
                  </ul>
                </details>
              )}

              <div className="reverse">
                <p className="meta">
                  Zatím se kontrolovaly jen vypsané hry. Druhý průchod vezme hry
                  z kalendáře Hrej ({periodLabel}) a dohledá je v IGDB — najde i
                  ty, které v našem výpisu nejsou.
                </p>
                {reverse ? (
                  <>
                    <Stats
                      items={[
                        { value: reverse.checked, label: "her z Hrej" },
                        {
                          value: reverse.mismatched.length,
                          label: "nesedí",
                          tone: reverse.mismatched.length ? "bad" : undefined,
                        },
                        { value: reverse.unmatched, label: "bez shody v IGDB" },
                        ...(reverse.failed
                          ? [
                              {
                                value: reverse.failed,
                                label: "dotazů selhalo",
                                tone: "bad" as const,
                              },
                            ]
                          : []),
                      ]}
                    />
                    {reverse.mismatched.length > 0 && (
                      <ul className="mismatches">
                        {reverse.mismatched.map((check) => (
                          <MismatchRow
                            key={`r-${check.hrej?.id ?? check.game.id}`}
                            check={check}
                          />
                        ))}
                      </ul>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={reverseState === "running"}
                    onClick={() => {
                      setReverseState("running");
                      setProgress({ done: 0, total: 0 });
                      compareHrejCalendar(
                        (done, total) => setProgress({ done, total }),
                        period,
                      )
                        .then((compared) => {
                          setReverse(compared);
                          setReverseState("idle");
                        })
                        .catch((err: Error) => {
                          console.error(err);
                          setMessage(err.message);
                          setReverseState("failed");
                        });
                    }}
                  >
                    {reverseState === "running"
                      ? `Kontroluji ${progress.done}/${progress.total}…`
                      : `Zkontrolovat kalendář Hrej (${periodLabel})`}
                  </button>
                )}
                {reverseState === "failed" && message && (
                  <p className="error">{message}</p>
                )}
              </div>
            </>
          )}
        </div>

        <div className="confirm-actions">
          <button type="button" onClick={() => setState("idle")}>
            Zavřít
          </button>
        </div>
      </dialog>
    </>
  );
}

const pad2 = (value: number) => String(value).padStart(2, "0");

/** Obdobi pro druhou fazi porovnani — musi odpovidat tomu, co je vypsane. */
function comparePeriod(view: View): Period {
  if (view.kind === "month") {
    const nextMonth = view.month === 12 ? 1 : view.month + 1;
    const nextYear = view.month === 12 ? view.year + 1 : view.year;
    return {
      from: `${view.year}-${pad2(view.month)}-01`,
      to: `${nextYear}-${pad2(nextMonth)}-01`,
    };
  }
  const year = viewYear(view);
  if (year != null) {
    return { from: `${year}-01-01`, to: `${year + 1}-01-01` };
  }
  return null;
}

const periodLabel = (view: View) =>
  view.kind === "month"
    ? `${months()[view.month - 1]} ${view.year}`
    : (viewYear(view)?.toString() ?? "od dneška dál");

/**
 * Titulek stranky. Meni se s vypisem, takze zalozka, historie prohlizece
 * i statistiky navstevnosti rozlisi „rijen 2026“ od hlavni stranky.
 */
function pageTitle(view: View): string {
  const brand = t("brand");
  if (view.kind === "month") {
    return `${months()[view.month - 1]} ${view.year} — ${brand}`;
  }
  if (view.kind === "year") return `${view.year} — ${brand}`;
  if (view.kind === "undated") {
    const scope = view.year != null ? `${view.year}: ` : "";
    return `${scope}${t("undated")} — ${brand}`;
  }
  if (view.kind === "search") return `${view.term} — ${brand}`;
  return `${brand} — ${t("tagline")}`;
}

/**
 * Zaklad absolutnich adres. Bere se z canonicalu, ktery pri buildu vyplni
 * `seoPlugin` — z `location` by si deploy preview canonicalizoval sam sebe.
 *
 * Jen origin, ne cela adresa: na anglicke verzi je v canonicalu i `/en`
 * a jazykovy prefix si pak pripojujeme sami. (Web bezi v korenu domeny,
 * takze zadnou dalsi cestu nezahazujeme.)
 */
const SITE_URL = new URL(
  document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href ??
    window.location.href,
).origin;

/**
 * Popis stranky pro `<meta name="description">` a Open Graph. U vypisu za
 * obdobi ma smysl obdobi jmenovat, u hledani zustava obecny.
 */
function pageDescription(view: View): string {
  const period =
    view.kind === "month"
      ? `${months()[view.month - 1]} ${view.year}`
      : view.kind === "year"
        ? String(view.year)
        : null;

  return period
    ? t("metaDescriptionPeriod").replace("{period}", period)
    : t("metaDescription");
}

/**
 * Meta tagy v `index.html` jsou staticky ceske, tady je srovname s aktualnim
 * jazykem a vypisem. Scrapery socialnich siti JS nespousti, takze nahled
 * odkazu zustane podle HTML — tohle je pro prohlizec a vyhledavace.
 */
function syncMeta(view: View): void {
  const title = pageTitle(view);
  const description = pageDescription(view);

  const set = (selector: string, content: string) => {
    document.head
      .querySelector<HTMLMetaElement>(selector)
      ?.setAttribute("content", content);
  };

  /* Seznam je jen jina podoba te same stranky, takze canonical vzdy ukazuje
     na mrizku. Vysledky hledani do indexu nepatri — obsah je cizi a dotazu
     je neomezene mnozstvi. */
  const indexable = view.kind !== "search";

  /* Kazdy vypis ma dvojcete ve druhem jazyce — hreflang musi ukazovat na nej,
     ne na jazykovou homepage. Nazvy parametru se pritom lisi taky, takze
     adresu sklada `localizedUrl`, ne prilepeni prefixu. */
  const alt = (target: Lang) =>
    SITE_URL +
    (indexable ? localizedUrl(view, true, target) : LANG_PREFIX[target] + "/");

  const href = (selector: string, value: string) => {
    document.head
      .querySelector<HTMLLinkElement>(selector)
      ?.setAttribute("href", value);
  };

  href('link[rel="canonical"]', alt(getLang()));
  href('link[hreflang="cs"]', alt("cs"));
  href('link[hreflang="en"]', alt("en"));
  href('link[hreflang="x-default"]', alt("cs"));
  set('meta[property="og:url"]', alt(getLang()));
  set('meta[name="robots"]', indexable ? "index, follow" : "noindex, follow");

  set('meta[name="description"]', description);
  set('meta[property="og:title"]', title);
  set('meta[property="og:description"]', description);
  set('meta[property="og:site_name"]', t("brand"));
  set('meta[property="og:locale"]', ogLocale());
}

/**
 * Hodnota selectu pro aktualni vypis. Hledani zadne obdobi nema, takze v nem
 * select ukazuje „vse“ — stejne jako pred slucenim obou poli.
 */
function periodValue(view: View): string {
  if (view.kind === "month") return `${view.year}-${view.month}`;
  if (view.kind === "year") return String(view.year);
  if (view.kind === "undated") {
    return view.year != null ? `${view.year}-undated` : "undated";
  }
  return "all";
}

/** Co je vybrane — text na tlacitku, ktere panel otevira. */
function periodTitle(view: View): string {
  if (view.kind === "month") return `${months()[view.month - 1]} ${view.year}`;
  if (view.kind === "year") return `${t("wholeYear")} ${view.year}`;
  if (view.kind === "undated") {
    return view.year != null ? `${t("undated")} ${view.year}` : t("undatedAll");
  }
  return t("noPeriod");
}

/** Posledni rok, ktery nabizi vyber obdobi — dal uz odkazy nevedou. */
const LAST_YEAR = CURRENT_YEAR + 2;

/**
 * Sousedni obdobi, nebo `null`, kdyz uz je mimo nabizeny rozsah. Mesice se
 * pocitaji pres `Date`, aby prosinec spravne preskocil do dalsiho roku.
 */
function stepPeriod(view: View, delta: -1 | 1): View | null {
  if (view.kind === "month") {
    const shifted = new Date(view.year, view.month - 1 + delta);
    const year = shifted.getFullYear();
    const month = shifted.getMonth() + 1;
    if (year < CURRENT_YEAR || year > LAST_YEAR) return null;
    // V aktualnim roce se do minulosti nechodi, stejne jako ve vyberu obdobi.
    if (year === CURRENT_YEAR && month < CURRENT_MONTH) return null;
    return { kind: "month", year, month };
  }
  if (view.kind === "year") {
    const year = view.year + delta;
    if (year < CURRENT_YEAR || year > LAST_YEAR) return null;
    return { kind: "year", year };
  }
  /* Prurezy zadneho souseda nemaji — nejsou v case. */
  return null;
}

/** Popisek sousedniho obdobi: „srpen 2026“ nebo „2027“. */
const stepLabel = (view: View) =>
  view.kind === "month"
    ? `${months()[view.month - 1]} ${view.year}`
    : String(viewYear(view) ?? "");

/**
 * Odkazy na sousedni obdobi. Jsou to skutecne `<a href>`, ne tlacitka: krome
 * toho, ze se daji otevrit v nove zalozce, je to jedine misto, kde se dava
 * vyhledavaci cesta z jednoho vypisu do druheho.
 */
function PeriodArrow({
  target,
  direction,
  asCalendar,
  onGo,
}: {
  target: View;
  direction: "prev" | "next";
  asCalendar: boolean;
  onGo: (view: View) => void;
}) {
  const label = stepLabel(target);
  const title = `${direction === "prev" ? t("prevPeriod") : t("nextPeriod")}: ${label}`;

  return (
    <a
      className={`period-arrow period-${direction}`}
      href={localizedUrl(target, asCalendar, getLang())}
      title={title}
      aria-label={title}
      onClick={(event) => {
        /* Ctrl/Cmd a prostredni tlacitko maji porad otevrit novou zalozku. */
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        onGo(target);
      }}
    >
      {/* Sipka ukazuje smer, takze u „dalsi“ patri az za popisek. */}
      {direction === "prev" && <span aria-hidden="true">‹</span>}
      <span className="period-arrow-label">{label}</span>
      {direction === "next" && <span aria-hidden="true">›</span>}
    </a>
  );
}

/**
 * Nadpis stranky. Do `<h1>` patri to, co `<title>` — jen bez znacky, ktera je
 * vsude stejna. Obdobi drzi prvni pad („Říjen 2026“), protoze skloneni mesicu
 * by znamenalo dvanact dalsich retezcu v kazdem jazyce.
 */
function PageHeading({ view }: { view: View }) {
  if (view.kind === "search") {
    return (
      <h1 className="page-title">
        {t("headingSearch")}: <span>{view.term}</span>
      </h1>
    );
  }

  /* Prurezy uz maji „hry“ primo v nazvu, pripona by je jen zdvojila. */
  if (view.kind === "upcoming") {
    return <h1 className="page-title">{t("headingGames")}</h1>;
  }
  if (view.kind === "undated") {
    return (
      <h1 className="page-title">
        {t("headingUndated")}
        {view.year != null && ` ${view.year}`}
      </h1>
    );
  }

  return (
    <h1 className="page-title">
      {periodTitle(view)} <span>— {t("headingGames")}</span>
    </h1>
  );
}

/** Ikona stazeni; jako SVG, at ji lze barvit pres `currentColor`. */
function DownloadIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 4v11m0 0 4-4m-4 4-4-4" />
      <path d="M5 18h14" />
    </svg>
  );
}

/**
 * Stazeni mesice jako PNG. Jen u mesicu — obrazek dava dni do rohu obalky a
 * u roku ani prurezu by nebylo z ceho ho vzit. Kresleni bezi v hlavnim vlakne,
 * takze tlacitko po dobu prace hlasi stav a je zamcene.
 */
function ExportButton({ games, view }: { games: Game[]; view: View }) {
  const [state, setState] = useState<"idle" | "running" | "failed">("idle");

  if (view.kind !== "month" || games.length === 0) return null;

  /* Tlacitko je jen ikona, takze stav nese popisek — pro mys `title`,
     pro ctecky `aria-label`. Selhani navic obarvi tlacitko, aby nebylo
     videt teprve po najeti mysi. */
  const label =
    state === "failed"
      ? t("exportFailed")
      : state === "running"
        ? t("exportRunning")
        : t("exportImage");

  return (
    <button
      type="button"
      className={state === "failed" ? "export-button failed" : "export-button"}
      disabled={state === "running"}
      title={label}
      aria-label={label}
      onClick={() => {
        setState("running");
        exportMonthPng({
          games,
          title: periodTitle(view),
          subtitle: t("headingGames"),
          looseLabel: t("looseGames"),
          year: view.year,
          month: view.month,
        })
          .then(() => setState("idle"))
          .catch((error: Error) => {
            console.error(error);
            setState("failed");
          });
      }}
    >
      <DownloadIcon />
    </button>
  );
}

/**
 * Vyber obdobi. Nativni select s optgroupami narval tri roky po trinacti
 * polozkach do jednoho dlouheho svitku; tady jsou roky zalozky a mesice
 * mrizka, takze je videt cely rok naraz.
 *
 * Zalozky zamerne nejsou rozbalovaci harmonika — nevznika stav
 * „rozbaleno/sbaleno“, ktery si clovek musi drzet v hlave, a vybrany rok je
 * videt i zavreny na tlacitku.
 */
function PeriodPicker({
  view,
  onSelect,
}: {
  view: View;
  onSelect: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState(() => viewYear(view) ?? CURRENT_YEAR);
  const holder = useRef<HTMLDivElement>(null);

  /* Otevreni ukaze rok z vypisu, ne ten, na kterem clovek skoncil naposledy. */
  useEffect(() => {
    if (open) setTab(viewYear(view) ?? CURRENT_YEAR);
  }, [open, view]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!holder.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const value = periodValue(view);
  const option = (next: string, label: string) => (
    <button
      key={next}
      type="button"
      aria-pressed={value === next}
      onClick={() => {
        onSelect(next);
        setOpen(false);
      }}
    >
      {label}
    </button>
  );

  return (
    <div className="picker" ref={holder}>
      <button
        type="button"
        className="picker-button"
        aria-expanded={open}
        aria-label={`${t("periodLabel")}: ${periodTitle(view)}`}
        onClick={() => setOpen((current) => !current)}
      >
        {periodTitle(view)}
      </button>

      {open && (
        <div className="picker-panel">
          <div className="picker-group">
            <span className="field-label">{t("overviews")}</span>
            <div className="picker-rows">
              {option("all", t("noPeriod"))}
              {option("undated", t("undatedAll"))}
            </div>
          </div>

          <div className="picker-group">
            <span className="field-label">{t("yearsLabel")}</span>
            <div className="segmented picker-years">
              {YEARS.map((option_) => (
                <button
                  key={option_}
                  type="button"
                  aria-pressed={option_ === tab}
                  onClick={() => setTab(option_)}
                >
                  {option_}
                </button>
              ))}
            </div>
          </div>

          <div className="picker-group">
            {/* V aktualnim roce nenabizime mesice, ktere uz probehly. */}
            <div className="picker-months">
              {months()
                .map((_, index) => index + 1)
                .filter((month) => tab > CURRENT_YEAR || month >= CURRENT_MONTH)
                .map((month) => option(`${tab}-${month}`, months()[month - 1]))}
            </div>

            <div className="picker-rows">
              {option(String(tab), `${t("wholeYear")} ${tab}`)}
            </div>
            <div className="picker-rows">
              {option(`${tab}-undated`, t("undated"))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Kolik her ukazat na jedne strance seznamu. */
const PAGE_SIZE = 20;

/*
 * Filtrovat do minulosti nema smysl, kalendar se diva dopredu. Dal nez tri
 * roky uz data nejsou k nicemu — IGDB tam ma jen roztrousene tituly bez dat.
 * Rucne zkracena adresa (`?rok=2031`) funguje dal, jen neni v nabidce.
 */
const YEARS = Array.from({ length: 3 }, (_, index) => CURRENT_YEAR + index);

function App() {
  /* Vychozi stav bere z adresy, aby sdileny odkaz otevrel spravny vypis. */
  const initial = useMemo(
    () => parseUrl(window.location.search, getLang()),
    [],
  );

  const [games, setGames] = useState<Game[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>(initial.view);
  const [inputValue, setInputValue] = useState(
    initial.view.kind === "search" ? initial.view.term : "",
  );
  /** Rok drzime i mimo `view`, aby sel vybrat driv nez mesic. */
  const [year, setYear] = useState(viewYear(initial.view) ?? CURRENT_YEAR);
  /** "hypes" = poradi ze serveru, jinak nazev popularitni metriky. */
  const [sortBy, setSortBy] = useState("hypes");
  /** Kalendarni mrizka dava smysl jen nad jednim mesicem. */
  const [asCalendar, setAsCalendar] = useState(initial.asCalendar);
  /** `null` = podle systemu, dokud si clovek nevybere. */
  const [theme, setTheme] = useState<Theme>(loadTheme);
  /** Jazyk drzime ve stavu, aby prepnuti prekreslilo cely strom. */
  /* Jazyk je dany adresou a meni se navigaci, takze tady staci precist. */
  const lang = getLang();

  /**
   * Jazyk je v adrese, takze prepnuti je navigace — stav v Reactu by se od URL
   * rozesel a canonical by ukazoval na verzi, kterou clovek nevidi.
   */
  const changeLang = (next: Lang) => {
    setLang(next);
    window.location.assign(localizedUrl(view, asCalendar, next));
  };

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  /* Zmena vypisu je novy krok v historii, aby fungovalo tlacitko zpet. */
  const synced = useRef(false);
  useEffect(() => {
    /* S jazykovym prefixem: bez nej by prvni srovnani adresy shodilo `/en/`
       na `/` a po dalsim nacteni by se stranka prepnula do cestiny. */
    /* Pri navratu z prihlaseni nese adresa `code` nebo token v hashi. Srovnat
       ji driv, nez si ji Supabase precte, by prihlaseni tise zahodilo —
       knihovna se nacita dynamicky, takze na to ma o par tiku pozdeji. */
    if (authParamsInUrl()) return;

    const next = localizedUrl(view, asCalendar, lang);
    if (next !== window.location.pathname + window.location.search) {
      // Prvni beh jen srovna adresu do kanonicke podoby, to neni navigace.
      if (synced.current) window.history.pushState(null, "", next);
      else window.history.replaceState(null, "", next);
    }
    synced.current = true;
  }, [view, asCalendar, lang]);

  /* Prepnuti vypisu je novy pageview — uvodni nacteni si spocita count.js sam. */
  const counted = useRef(false);
  useEffect(() => {
    if (counted.current) countPageview(localizedUrl(view, asCalendar, lang));
    counted.current = true;
  }, [view, asCalendar, lang]);

  /* Zpet a vpred v prohlizeci: stav si vezmeme z adresy. */
  useEffect(() => {
    const restore = () => {
      const state = parseUrl(window.location.search, getLang());
      setView(state.view);
      setAsCalendar(state.asCalendar);
      setInputValue(state.view.kind === "search" ? state.view.term : "");
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  /* Titulek, popis a jazyk dokumentu — vidi je zalozky, historie i vyhledavace. */
  useEffect(() => {
    document.title = pageTitle(view);
    document.documentElement.lang = lang;
    syncMeta(view);
  }, [view, lang]);

  /** Znacky u her (srdicko / zarovka); drzi se v localStorage. */
  const [marks, setMarks] = useState<Map<number, Mark>>(loadMarks);
  /** Prihlaseny ucet, nebo `null`. Bez Supabase zustava `null` navzdy. */
  const [session, setSession] = useState<Session | null>(null);
  const [syncState, setSyncState] = useState<"idle" | "syncing" | "failed">(
    "idle",
  );
  /** "all" = vse, "fav" = jen srdicko, "both" = srdicko i zajima me. */
  const [markFilter, setMarkFilter] = useState<"all" | "fav" | "both">("all");
  const [page, setPage] = useState(1);
  /** Porovnani bezi nebo ma otevreny vysledek — panel nastaveni musi zustat. */
  const [comparing, setComparing] = useState(false);
  /** Uvod se ukaze prvnimu navstevnikovi a pak uz jen z nastaveni. */
  const [intro, setIntro] = useState(() => !introSeen());
  /** Oznacene hry stazene podle id — nemusi byt v aktualnim vypisu. */
  const [markedGames, setMarkedGames] = useState<Game[]>([]);

  /**
   * Prihlaseni sledujeme pres `onAuthStateChange` — pokryje to i navrat z
   * prihlasovaciho odkazu a z Google, kde se session objevi az po zpracovani
   * adresy. `INITIAL_SESSION` prijde hned po startu, takze zadne zvlastni
   * nacitani ulozene session neni potreba.
   */
  useEffect(() => {
    /* Odber si vyzada nacteni knihovny, takze ho zakladame jen kdyz je koho
       prihlasit — ulozena session nebo navrat od poskytovatele. Prihlaseni
       zahajene z panelu vzdy odchazi pryc ze stranky a vraci se sem znovu,
       takze o zadnou zmenu nemuzeme prijit. */
    if (!authMayBeActive()) return;
    return onAuthChange(setSession);
  }, []);

  /**
   * Po prihlaseni slouci lokalni znacky se serverovymi. Lokalni nemaji cas
   * zmeny, takze jedine bezztratove reseni je sjednoceni — viz `syncMarks`.
   */
  useEffect(() => {
    const userId = session?.user.id;
    if (!userId) return;

    let cancelled = false;
    setSyncState("syncing");
    syncMarks(userId, loadMarks())
      .then((merged) => {
        if (cancelled) return;
        setMarks(merged);
        setSyncState("idle");
      })
      .catch((error: Error) => {
        console.error(error);
        if (!cancelled) setSyncState("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [session?.user.id]);

  /** Hra ma vzdy jen jednu znacku, takze druha tu prvni prepise. */
  const setMark = (id: number, mark: Mark) => {
    /* Kliknuti na uz nastavenou znacku ji sundava — na server pak jde
       nahrobek (`null`), ne smazani radku. */
    const cleared = marks.get(id) === mark;

    setMarks((current) => {
      const next = new Map(current);
      if (next.get(id) === mark) next.delete(id);
      else next.set(id, mark);
      saveMarks(next);
      return next;
    });

    const userId = session?.user.id;
    if (userId) void pushMark(userId, id, cleared ? null : mark);
  };

  /**
   * Patri oblibena hra do prave zobrazeneho obdobi? Kalendar i mesicni vypis
   * berou jen presnost na den nebo mesic, „bez data“ naopak jen tu hrubsi.
   */
  const belongsToView = (game: Game) => {
    const timestamp = game.first_release_date;
    if (timestamp == null) return false;
    const date = new Date(timestamp * 1000);
    const precise = game.date_format === 0 || game.date_format === 1;

    if (view.kind === "month") {
      return (
        precise &&
        date.getUTCFullYear() === view.year &&
        date.getUTCMonth() + 1 === view.month
      );
    }
    if (view.kind === "year") {
      return precise && date.getUTCFullYear() === view.year;
    }
    if (view.kind === "undated") {
      return (
        !precise &&
        (view.year == null
          ? timestamp * 1000 > Date.now()
          : date.getUTCFullYear() === view.year)
      );
    }
    if (view.kind === "upcoming") return timestamp * 1000 > Date.now();
    return false;
  };

  /** Oblibene doplnujeme na konec, aby serverove poradi zustalo netknute. */
  const listGames = useMemo(
    () => {
      const known = new Set(games.map((game) => game.id));
      const extra = markedGames.filter(
        (game) => !known.has(game.id) && belongsToView(game),
      );
      return extra.length ? [...games, ...extra] : games;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [games, markedGames, view],
  );

  /** Metriky bereme z dat, at je backend muze pridat bez zasahu do UI. */
  const metrics = useMemo(() => {
    const labels: string[] = [];
    listGames.forEach((game) =>
      game.popularity?.forEach((place) => {
        if (!labels.includes(place.label)) labels.push(place.label);
      }),
    );
    return labels;
  }, [listGames]);

  const sortedGames = useMemo(() => {
    // Hry bez data (jen rok nebo nic) padaji nakonec, jinak by byly prvni.
    if (sortBy === "date") {
      const day = (game: Game) =>
        game.first_release_date ?? Number.MAX_SAFE_INTEGER;
      return [...listGames].sort((a, b) => day(a) - day(b));
    }
    if (!metrics.includes(sortBy)) return listGames;
    // Hry mimo top 20 dane metriky umisteni nemaji a padaji nakonec.
    const rank = (game: Game) =>
      game.popularity?.find((place) => place.label === sortBy)?.rank ??
      Number.MAX_SAFE_INTEGER;

    return [...listGames].sort((a, b) => rank(a) - rank(b));
  }, [listGames, metrics, sortBy]);

  const load = useCallback((current: View) => {
    setLoading(true);
    setError(null);
    const url =
      current.kind === "month"
        ? `/api/games?year=${current.year}&month=${current.month}`
        : current.kind === "year"
          ? `/api/games?year=${current.year}&whole=1`
          : current.kind === "undated"
            ? `/api/games?undated=1${current.year != null ? `&year=${current.year}` : ""}`
            : current.kind === "search"
              ? `/api/games?q=${encodeURIComponent(current.term)}`
              : "/api/games";

    fetch(url)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? res.statusText);
        return data as Game[];
      })
      .then(setGames)
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load(view);
  }, [load, view]);

  useEffect(() => {
    setPage(1);
  }, [view, sortBy, markFilter]);

  useEffect(() => {
    const ids = [...marks.keys()];
    if (!ids.length) return setMarkedGames([]);

    let cancelled = false;
    fetchGamesByIds(ids)
      .then((loaded) => !cancelled && setMarkedGames(loaded))
      .catch((err: Error) => console.error(err));
    return () => {
      cancelled = true;
    };
  }, [marks]);

  /* Bez zvoleneho obdobi se ridime naposledy vybranym rokem. */
  const selectedYear = viewYear(view) ?? year;

  /**
   * Jeden select pro rozsah i obdobi. Rok a mesic drzime v hodnote pohromade
   * (`2026-10`), takze vyber je jeden krok a neexistuje stav, kdy je vybrany
   * rok bez obdobi nebo obdobi bez roku.
   */
  const selectPeriod = (value: string) => {
    setInputValue("");

    // Prurezy napric roky: mrizka je neumi, ta potrebuje jeden mesic.
    if (value === "all") {
      setAsCalendar(false);
      return setView({ kind: "upcoming" });
    }
    if (value === "undated") {
      setAsCalendar(false);
      return setView({ kind: "undated", year: null });
    }

    const [picked, part] = value.split("-");
    const pickedYear = Number(picked);
    // Pamatujeme si rok, aby prepnuti na mrizku vedelo, ktery mesic vzit.
    setYear(pickedYear);

    if (part === "undated") {
      setAsCalendar(false);
      return setView({ kind: "undated", year: pickedYear });
    }
    if (part) {
      return setView({ kind: "month", year: pickedYear, month: Number(part) });
    }
    return setView({ kind: "year", year: pickedYear });
  };

  /** Kalendar potrebuje mesic — kdyz zadny neni, vezmeme nejblizsi povoleny. */
  const toggleCalendar = () => {
    const next = !asCalendar;
    setAsCalendar(next);
    /* Mrizka uz podle data razena je, volba by v ni jen visela bez ucinku. */
    if (next && sortBy === "date") setSortBy("hypes");
    if (next && view.kind !== "month" && view.kind !== "year") {
      const month = selectedYear > CURRENT_YEAR ? 1 : CURRENT_MONTH;
      setInputValue("");
      setView({ kind: "month", year: selectedYear, month });
    }
  };

  const shownGames =
    markFilter === "all"
      ? sortedGames
      : sortedGames.filter((game) => {
          const mark = marks.get(game.id);
          return markFilter === "fav" ? mark === "fav" : mark !== undefined;
        });

  const prevPeriod = stepPeriod(view, -1);
  const nextPeriod = stepPeriod(view, 1);

  const pageCount = Math.max(1, Math.ceil(shownGames.length / PAGE_SIZE));
  // Po zmene filtru muze byt ulozena stranka mimo rozsah.
  const currentPage = Math.min(page, pageCount);
  const pageGames = shownGames.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE,
  );

  const goToPage = (next: number) => {
    setPage(next);
    window.scrollTo({ top: 0 });
  };

  return (
    <>
      <header className="header">
        <div className="header-inner">
          <div className="period">
            <PeriodPicker view={view} onSelect={selectPeriod} />

            <Segmented
              label={t("calendar")}
              value={asCalendar ? "calendar" : "list"}
              options={[
                { value: "list", label: t("list") },
                { value: "calendar", label: t("calendar") },
              ]}
              onChange={(value) => {
                if ((value === "calendar") !== asCalendar) toggleCalendar();
              }}
            />

            <Segmented
              label={t("marksLabel")}
              value={markFilter}
              options={[
                { value: "all", label: t("marksAll") },
                { value: "fav", label: "♥", title: t("marksFav") },
                {
                  value: "both",
                  label: (
                    <>
                      ♥+
                      <BulbIcon />
                    </>
                  ),
                  title: t("marksBoth"),
                },
              ]}
              onChange={setMarkFilter}
            />
          </div>

          <form
            className="search"
            onSubmit={(event) => {
              event.preventDefault();
              const term = inputValue.trim();
              setView(term ? { kind: "search", term } : { kind: "upcoming" });
            }}
          >
            <input
              type="search"
              value={inputValue}
              placeholder={t("searchPlaceholder")}
              aria-label={t("search")}
              onChange={(event) => {
                setInputValue(event.target.value);
                // Vymazani inputu vrati vychozi seznam.
                if (event.target.value === "") setView({ kind: "upcoming" });
              }}
            />
            <button type="submit" aria-label={t("search")} title={t("search")}>
              <SearchIcon />
            </button>
          </form>

          <ThemeToggle theme={theme} onTheme={setTheme} />

          <SettingsMenu
            lang={lang}
            onLang={changeLang}
            account={<AccountPanel session={session} status={syncState} />}
            /* Prazdne u hledani, kde zebricky nejsou — radek se pak skryje. */
            metrics={metrics}
            canSortByDate={!asCalendar}
            sortBy={sortBy}
            onSort={setSortBy}
            onHelp={() => setIntro(true)}
            pinned={comparing}
            tools={
              /* Ve vysledcich hledani by porovnani slo proti necemu jinemu. */
              EDITOR_TOOLS && view.kind !== "search" ? (
                <CompareButton
                  games={games}
                  period={comparePeriod(view)}
                  periodLabel={periodLabel(view)}
                  onBusy={setComparing}
                />
              ) : undefined
            }
          />
        </div>
      </header>

      <Intro
        open={intro}
        onClose={() => {
          markIntroSeen();
          setIntro(false);
        }}
      />

      <section className={asCalendar ? "games games-wide" : "games"}>
        <div className="page-head">
          <PageHeading view={view} />

          <ExportButton games={shownGames} view={view} />

          {/* Hlaseni sedi v radku nadpisu, aby si nebrala vlastni pasek. Prvek
              je tu porad, i prazdny — `aria-live` ohlasuje jen zmeny uvnitr
              oblasti, ktera v DOM uz byla, takze podminene vykresleni by
              cteckam zmeny zamlcelo. */}
          <p className="status" role="status" aria-live="polite">
            {loading ? (
              t("loading")
            ) : error ? (
              <span className="error">{error}</span>
            ) : games.length === 0 ? (
              t("nothingFound")
            ) : shownGames.length === 0 && markFilter !== "all" ? (
              t("noMarked")
            ) : (
              ""
            )}
          </p>

          {(prevPeriod || nextPeriod) && (
            <nav className="period-nav" aria-label={t("periodLabel")}>
              {prevPeriod && (
                <PeriodArrow
                  target={prevPeriod}
                  direction="prev"
                  asCalendar={asCalendar}
                  onGo={setView}
                />
              )}
              {nextPeriod && (
                <PeriodArrow
                  target={nextPeriod}
                  direction="next"
                  asCalendar={asCalendar}
                  onGo={setView}
                />
              )}
            </nav>
          )}
        </div>

        {asCalendar && (view.kind === "month" || view.kind === "year") ? (
          <CalendarView
            games={shownGames}
            marks={marks}
            onMark={setMark}
            year={view.year}
            month={view.kind === "month" ? view.month : null}
          />
        ) : (
          <ul className="game-list">
            {pageGames.map((game) => (
              <li key={game.id} className="game">
                {game.cover ? (
                  <img
                    src={coverUrl(game.cover.image_id, "card")}
                    crossOrigin="anonymous"
                    alt={game.name}
                    width={180}
                    loading="lazy"
                  />
                ) : (
                  <CoverPlaceholder
                    name={game.name}
                    width={180}
                    className="card-cover"
                  />
                )}
                <div className="game-body">
                  <h2>
                    {game.url ? (
                      <a href={game.url} target="_blank" rel="noreferrer">
                        {game.name}
                      </a>
                    ) : (
                      game.name
                    )}
                    <MarkButtons
                      name={game.name}
                      mark={marks.get(game.id)}
                      onMark={(next) => setMark(game.id, next)}
                    />
                    {EDITOR_TOOLS && <NewGameButton game={game} />}
                  </h2>

                  <p className="meta">
                    {releaseDate(game)}
                    {game.hypes != null && (
                      <span title={t("followersTitle")}>
                        {" · "}
                        {game.hypes} {t("followers")}
                      </span>
                    )}
                    {game.popularity?.map((place) => (
                      <span key={place.label} className="popularity">
                        {place.label} #{place.rank}
                      </span>
                    ))}
                  </p>

                  {game.summary && <p className="summary">{game.summary}</p>}

                  <dl className="details">
                    <Detail label={t("genres")} value={game.genres} />
                    <Detail label={t("developer")} value={game.developers} />
                    <Detail label={t("platforms")} value={game.platforms} />
                  </dl>
                </div>
              </li>
            ))}
          </ul>
        )}

        {!asCalendar && pageCount > 1 && (
          <nav className="pager" aria-label={t("pagerLabel")}>
            <button
              type="button"
              disabled={currentPage === 1}
              onClick={() => goToPage(currentPage - 1)}
            >
              {t("prevPage")}
            </button>
            <span>
              {currentPage} / {pageCount}
            </span>
            <button
              type="button"
              disabled={currentPage === pageCount}
              onClick={() => goToPage(currentPage + 1)}
            >
              {t("nextPage")}
            </button>
          </nav>
        )}
      </section>
    </>
  );
}

export default App;
