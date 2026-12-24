"use client";

import { useRouter } from "next/navigation";
import { describeError as describeErrorText } from "./lib/errors";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { PackInfo, RoomPack } from "@family-party/protocol";
import { DEFAULT_RULES, rankings, rowsFor, type Card, type Phase, type Pick, type PlayerId, type PublicState, type Rules } from "@family-party/game-core";

// ---------------------------------------------------------------- helpers

/** Same id → same hue, so each player keeps a color across screens. */
export function hueFor(id: string): number {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

/** Spanish plural for a count: plural(1, "carta") → "carta", plural(3, "jugador", "jugadores") → "jugadores". */
export const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);
/** count(1, "categoría") → "1 categoría", count(7, "categoría") → "7 categorías". */
export const count = (n: number, one: string, many?: string) => `${n} ${plural(n, one, many)}`;

/** 200 → "$200", -600 → "-$600". */
export const money = (n: number) => (n < 0 ? `-$${-n}` : `$${n}`);

export const nameOf = (view: PublicState, id: PlayerId | undefined) =>
  [...view.players, ...view.waiting].find((p) => p.id === id)?.name ?? "—";

/** Which background color the whole screen uses: one color per phase, as in the 2023 game. */
export function stageOf(phase: Phase | undefined): "lobby" | "board" | "question" | "podium" {
  switch (phase?.kind) {
    case "picking":
      return "board";
    case "answering":
      return "question";
    case "gameOver":
      return "podium";
    default:
      return "lobby";
  }
}

/** Server-clock "now", ticking only while `active`. */
export function useServerNow(clockOffset: number, active: boolean) {
  const [now, setNow] = useState(() => Date.now() + clockOffset);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now() + clockOffset);
    const id = setInterval(() => setNow(Date.now() + clockOffset), 250);
    return () => clearInterval(id);
  }, [active, clockOffset]);
  return now;
}

// ---------------------------------------------------------------- avatar

/**
 * Generic pixel avatar: the player's initial on their color, in a framed square
 * like the 2023 portraits. The private Familia theme will swap in real portraits.
 */
/** Letter size for an avatar: about ⅔ of the box, snapped to a multiple of 12 so the pixel font stays crisp. */
const avatarFont = (size: number) => Math.max(12, Math.round((size * 0.66) / 12) * 12);

export function Avatar({ id, name, size = 48 }: { id: string; name: string; size?: number }) {
  return (
    <span className="avatar" style={{ ["--hue" as string]: hueFor(id), width: size, height: size, fontSize: avatarFont(size) }} aria-hidden>
      <span className="letter-in">{[...name.trim()][0]?.toUpperCase() ?? "?"}</span>
    </span>
  );
}

// ---------------------------------------------------------------- score pops

/** Compares scores between snapshots and returns the latest change per player (the old Adder/Substracter animation). */
function useScorePops(scores: Record<PlayerId, number>) {
  const previous = useRef(scores);
  const [pops, setPops] = useState<Record<PlayerId, { delta: number; key: number }>>({});

  useEffect(() => {
    const changed: Record<PlayerId, { delta: number; key: number }> = {};
    for (const [id, score] of Object.entries(scores)) {
      const before = previous.current[id];
      if (before !== undefined && before !== score) changed[id] = { delta: score - before, key: Date.now() };
    }
    previous.current = scores;
    if (Object.keys(changed).length === 0) return;
    setPops((p) => ({ ...p, ...changed }));
    const t = setTimeout(() => setPops((p) => {
      const next = { ...p };
      for (const id of Object.keys(changed)) if (next[id]?.key === changed[id]!.key) delete next[id];
      return next;
    }), 1_800);
    return () => clearTimeout(t);
  }, [scores]);

  return pops;
}

// ---------------------------------------------------------------- players & scores

export function Scoreboard({ view, connected, me }: { view: PublicState; connected: PlayerId[]; me?: PlayerId }) {
  const owner = view.players[view.turnOwner]?.id;
  const pops = useScorePops(view.scores);
  return (
    <ol className="scores">
      {rankings(view).map(({ player, score, rank }) => (
        <li
          key={player.id}
          className={[
            player.id === me && "me",
            player.id === owner && view.phase.kind !== "lobby" && "turn",
            (view.left.includes(player.id) || !connected.includes(player.id)) && "away",
          ].filter(Boolean).join(" ")}
        >
          <span className="rank">{rank}</span>
          <Avatar id={player.id} name={player.name} size={36} />
          <span className="name">{player.name}{view.left.includes(player.id) && <span className="gone"> · salió</span>}</span>
          <span className="score">
            {money(score)}
            {pops[player.id] && (
              <span key={pops[player.id]!.key} className={`pop ${pops[player.id]!.delta > 0 ? "up" : "down"}`}>
                {pops[player.id]!.delta > 0 ? "+" : ""}{money(pops[player.id]!.delta)}
              </span>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Who joined mid-game. They watch this round and "Otra ronda" seats them. */
export function WaitingLine({ view, connected }: { view: PublicState; connected?: PlayerId[] }) {
  // On the podium only phones still connected get a seat, so only they are announced.
  const names = view.waiting.filter((p) => !connected || connected.includes(p.id)).map((p) => p.name);
  if (names.length === 0) return null;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} y ${names.at(-1)}`;
  return (
    <p className="waiting-line">
      <strong>{list}</strong> {names.length === 1 ? "entra" : "entran"} en la siguiente ronda.
    </p>
  );
}

// ---------------------------------------------------------------- board

/** Cards grouped into category columns, in the order they were dealt. */
/** Cards grouped by board column, in deal order. Header = the column's category, or none on a mixed board. */
function columns(board: Card[], mixed: boolean): [number, string | null, Card[]][] {
  const map = new Map<number, Card[]>();
  for (const card of board) map.set(card.column, [...(map.get(card.column) ?? []), card]);
  return [...map].sort(([a], [b]) => a - b).map(([column, cards]) => [column, mixed ? null : cards[0]!.category, cards]);
}

export function Board({ view, onPick }: { view: PublicState; onPick?: (cardId: string) => void }) {
  const openCard = view.phase.kind === "answering" ? view.phase.cardId : null;
  const cols = columns(view.board, view.rules.mixed);
  return (
    <div
      className={`board ${view.rules.mixed ? "mixed" : ""}`}
      style={{ ["--cols" as string]: cols.length, ["--rows" as string]: Math.max(1, ...cols.map(([, , cards]) => cards.length)) }}
    >
      {cols.map(([column, category, cards]) => (
        <div key={column} className="column">
          {category !== null && <div className="category">{category}</div>}
          {cards.map((card) => (
            <button
              key={card.id}
              className={`card ${card.played ? "played" : ""} ${card.id === openCard ? "open" : ""}`}
              disabled={!onPick || card.played || openCard !== null}
              onClick={() => onPick?.(card.id)}
              aria-label={`${category ?? "Carta"}: ${card.played ? "jugada" : money(card.value)}`}
            >
              {card.played ? "" : money(card.value)}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * Same rule as the pack validator (packages/question-bank isPictureUrl), repeated here because
 * the web app doesn't depend on that package: https://, http:// on localhost, or "/path".
 */
function isPictureUrl(url: string): boolean {
  const value = url.trim();
  if (!value || /[\s\\]/.test(value)) return false;
  if (value.startsWith("/")) return !value.startsWith("//");
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "https:") return true;
    return parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * The picture of a picture question, framed like the game's grey cards.
 * If the URL is unsafe or the picture fails to load, nothing is shown: the question reads as text only.
 */
function QuestionPicture({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  // Horizontal photos get their own TV layout (photo on top, answers 2×2 below); unknown until it loads.
  const [wide, setWide] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  const measure = (el: HTMLImageElement) => setWide(el.naturalWidth > el.naturalHeight * 1.15);
  useEffect(() => {
    // A picture that failed before React attached onError (e.g. from cache) is caught here, and one that loaded is measured.
    const el = img.current;
    if (el?.complete) el.naturalWidth === 0 ? setFailed(true) : measure(el);
  }, []);
  if (failed || !isPictureUrl(url)) return null;
  return (
    <figure className={wide ? "picture wide" : "picture"}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        className="media"
        src={url}
        alt=""
        decoding="async"
        referrerPolicy="no-referrer"
        onLoad={(e) => measure(e.currentTarget)}
        onError={() => setFailed(true)}
        ref={img}
      />
    </figure>
  );
}

// ---------------------------------------------------------------- question

export function QuestionPanel({
  view,
  secondsLeft,
  canAnswer,
  onAnswer,
}: {
  view: PublicState;
  secondsLeft: number | null;
  canAnswer: boolean;
  onAnswer?: (choice: number) => void;
}) {
  if (view.phase.kind !== "answering" || !view.current) return null;
  const { phase, current } = view;
  const stealing = phase.tried.length > 0;

  return (
    <section className="question">
      <header>
        <span className="tag">{current.category}</span>
        <span className="stake">{money(phase.stake)}</span>
        {secondsLeft !== null && <span className={`timer ${secondsLeft <= 5 ? "hurry" : ""}`}>{secondsLeft}</span>}
      </header>
      {current.prompt.media?.kind === "image" && <QuestionPicture key={current.id} url={current.prompt.media.url} />}
      <h2>{current.prompt.text}</h2>
      <p className={`who ${stealing ? "steal" : ""}`}>
        {stealing ? "Robo: " : "Responde: "}
        <strong>{nameOf(view, phase.answerer)}</strong>
      </p>
      <div className="options">
        {current.response.options.map((option, i) => (
          <button key={option} className="option" disabled={!canAnswer} onClick={() => onAnswer?.(i)}>
            <span className="letter">{"ABCDEF"[i]}</span>
            <span>{option}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- reveal

export const REVEAL_MS = 5_000;

/**
 * Is the last card's reveal still on? Up to REVEAL_MS after it closed, and only until the next card
 * opens: once someone picks, every screen drops it, so the TV never covers a question with an old answer.
 * Each screen can also be tapped to close it early (`dismissedAt`, local to that screen).
 */
export function revealShowing(view: PublicState, serverNow: number, dismissedAt: number | null = null): boolean {
  const reveal = view.reveal;
  return !!reveal && reveal.closedAt !== dismissedAt && serverNow - reveal.closedAt <= REVEAL_MS && view.phase.kind !== "answering";
}

/** After a card closes: the right answer, who picked what, and the points. Non-blocking: play continues underneath. */
export function Reveal({ view, serverNow, onClose, me }: {
  view: PublicState; serverNow: number; onClose?: () => void;
  /** On a phone: the player looking at it, so their own win reads "¡Acertaste!". */
  me?: PlayerId | null;
}) {
  const reveal = view.reveal;
  if (!reveal || !revealShowing(view, serverNow)) return null;

  const pickedBy = (i: number) => reveal.results.filter((r) => r.choice === i);
  const timedOut = reveal.results.filter((r) => r.choice === null);
  const winner = reveal.results.find((r) => r.delta > 0);
  // On a phone: did this player try and miss (wrong answer or ran out of time)?
  const iMissed = !!me && reveal.results.some((r) => r.playerId === me && r.delta <= 0);
  const iWon = !!me && winner?.playerId === me; // TV has no `me`: undefined === undefined must not count
  const headline = iWon
    ? { text: "¡Acertaste!", tone: "mine" }
    : iMissed
      ? { text: winner ? `¡Lástima! ${nameOf(view, winner.playerId)} acertó` : "¡Lástima!", tone: "missed" }
      : { text: winner ? `¡${nameOf(view, winner.playerId)} acertó!` : "Nadie acertó", tone: "" };

  return (
    <div className="overlay" onClick={onClose} role="status">
      <section className="reveal">
        <header>
          <span className="tag">{reveal.category}</span>
          <span className={`headline ${headline.tone}`}>{headline.text}</span>
        </header>
        <h2>{reveal.text}</h2>
        <ul className="reveal-options">
          {reveal.options.map((option, i) => {
            const right = reveal.correct.includes(i);
            const pickers = pickedBy(i);
            return (
              <li key={option} className={right ? "right" : pickers.length ? "wrong" : ""}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {(right || pickers.length > 0) && <img className="mark" src={right ? "/sprites/right.png" : "/sprites/wrong.png"} alt={right ? "Correcta" : "Incorrecta"} />}
                <span className="text">{option}</span>
                <span className="pickers">
                  {pickers.map((r) => <Avatar key={r.playerId} id={r.playerId} name={nameOf(view, r.playerId)} size={24} />)}
                </span>
              </li>
            );
          })}
        </ul>
        <ul className="deltas">
          {reveal.results.map((r) => (
            <li key={r.playerId} className={r.delta > 0 ? "up" : r.delta < 0 ? "down" : ""}>
              {nameOf(view, r.playerId)} {r.choice === null ? "(sin tiempo)" : ""} <strong>{r.delta > 0 ? "+" : ""}{money(r.delta)}</strong>
            </li>
          ))}
          {timedOut.length === 0 && reveal.results.length === 0 && <li>Sin respuestas</li>}
        </ul>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- announcements

/**
 * The big between-turn moments from the 2023 game ("TURNO DE ANDREA", "SALVA, PUEDES
 * ROBAR ESTA PREGUNTA"), minus the confirm button: they play for 2s and get out of the way.
 */
export function Announcement({ view, holdWhile, skipFirstTurn = false }: { view: PublicState; holdWhile: boolean; skipFirstTurn?: boolean }) {
  const phase = view.phase;
  const owner = view.players[view.turnOwner];
  let key: string | null = null;
  let content: { title: string; subtitle?: string; playerId: string; name: string } | null = null;

  const playedCount = view.board.filter((c) => c.played).length;
  if (phase.kind === "picking" && owner && !(skipFirstTurn && playedCount === 0)) {
    key = `turn-${playedCount}`;
    content = { title: `Turno de ${owner.name}`, subtitle: money(view.scores[owner.id] ?? 0), playerId: owner.id, name: owner.name };
  } else if (phase.kind === "answering" && phase.tried.length > 0) {
    key = `steal-${phase.cardId}-${phase.tried.length}`;
    const name = nameOf(view, phase.answerer);
    content = { title: `${name}, puedes robar esta pregunta`, subtitle: money(phase.stake), playerId: phase.answerer, name };
  }

  const [shownKey, setShownKey] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);

  // Show once per new key (after any reveal finishes)...
  useEffect(() => {
    if (!key || key === shownKey || holdWhile) return;
    setShownKey(key);
    setVisible(true);
  }, [key, shownKey, holdWhile]);

  // ...and hide 2.2 s later. Separate effect so setting shownKey doesn't cancel the timer.
  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(() => setVisible(false), 2_200);
    return () => clearTimeout(t);
  }, [visible, shownKey]);

  if (!visible || !content) return null;
  return (
    <div className="overlay announce" role="status">
      <div className="announce-card">
        <Avatar id={content.playerId} name={content.name} size={144} />
        <div>
          <p className="announce-title">{content.title}</p>
          {content.subtitle && <p className="announce-sub">{content.subtitle}</p>}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- who starts

/**
 * A new game with random turn order opens with a roulette: everyone's avatar, a highlight
 * hopping between them, landing on whoever the server drew first. Returns null otherwise.
 * The key changes every deal, so a rematch spins again; a page reload mid-first-turn replays it.
 */
export function useOpening(view: PublicState | undefined) {
  const key =
    view &&
    view.phase.kind === "picking" &&
    view.rules.order === "random" &&
    view.players.length > 1 &&
    view.board.length > 0 &&
    view.board.every((c) => !c.played)
      ? view.board.map((c) => c.questionId).join("|")
      : null;
  const [doneKey, setDoneKey] = useState<string | null>(null);
  return { active: key !== null && key !== doneKey, ran: key !== null, finish: () => setDoneKey(key) };
}

const ROULETTE_HOLD_MS = 1_600;

export function Roulette({ view, onDone, avatarSize = 72 }: { view: PublicState; onDone: () => void; avatarSize?: number }) {
  // Alphabetical, so the ring doesn't give away the order before it lands.
  const ring = useMemo(() => [...view.players].sort((a, b) => a.name.localeCompare(b.name)), [view.players]);
  const first = view.players[view.turnOwner];
  const target = Math.max(0, ring.findIndex((p) => p.id === first?.id));
  const [step, setStep] = useState(0);
  const [landed, setLanded] = useState(false);

  useEffect(() => {
    const n = ring.length;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const total = still ? 0 : (n <= 4 ? 3 : 2) * n + target; // a few laps, then the target
    let i = 0;
    let t: ReturnType<typeof setTimeout>;
    const land = () => {
      setStep(target);
      setLanded(true);
      t = setTimeout(onDone, ROULETTE_HOLD_MS);
    };
    const hop = () => {
      if (i >= total) return land();
      i++;
      setStep(i);
      const p = i / total;
      t = setTimeout(hop, 60 + 320 * p * p); // slows down like a wheel
    };
    t = setTimeout(total === 0 ? land : hop, 300);
    return () => clearTimeout(t);
    // Spins once per mount; the parent unmounts it when the opening is over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lit = ring.length ? step % ring.length : 0;
  const order = view.players.filter((p) => !view.left.includes(p.id));
  return (
    <div className="overlay announce roulette" role="status" aria-live="polite">
      <div className="roulette-card">
        <p className="announce-title">{landed && first ? `¡Empieza ${first.name}!` : "¿Quién empieza?"}</p>
        <ul className="roulette-ring">
          {ring.map((p, i) => (
            <li key={p.id} className={i === lit ? "lit" : ""}>
              <Avatar id={p.id} name={p.name} size={avatarSize} />
              <span>{p.name}</span>
            </li>
          ))}
        </ul>
        <p className={`roulette-order ${landed ? "" : "hidden"}`}>{order.map((p) => p.name).join(" → ")}</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- end of game

const PLACES = ["Primer lugar", "Segundo lugar", "Tercer lugar"];

export function Podium({ view, children }: { view: PublicState; children?: ReactNode }) {
  const ranked = rankings(view);
  const top = ranked.filter((r) => r.rank <= 3);
  const rest = ranked.filter((r) => r.rank > 3);
  return (
    <section className="podium">
      <h2 className="pixel-title">Fin del juego</h2>
      <div className="podium-body">
        <ol className="winners">
          {top.map(({ player, score, rank }, i) => (
            <li key={player.id} style={{ animationDelay: `${(top.length - 1 - i) * 400}ms` }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="trophy" src={`/sprites/trophy-${rank}.png`} alt={PLACES[rank - 1]} />
              <Avatar id={player.id} name={player.name} size={72} />
              <div>
                <p className="place">{PLACES[rank - 1]}</p>
                <p className="name">{player.name}</p>
                <p className="score">{money(score)}</p>
              </div>
            </li>
          ))}
        </ol>
        {rest.length > 0 && (
          <ol className="rest">
            {rest.map(({ player, score, rank }) => (
              <li key={player.id}>
                <span className="rank">{rank}</span>
                <Avatar id={player.id} name={player.name} size={32} />
                <span className="name">{player.name}</span>
                <span className="score">{money(score)}</span>
              </li>
            ))}
          </ol>
        )}
        {children}
      </div>
    </section>
  );
}

/**
 * Host podium, top to bottom: who's still here and who wants another round, then the two actions
 * side by side, then one line on what "Otra ronda" does. Warns when nobody is left to play.
 */
export function AfterGame({ view, connected, onRematch, onClose }: {
  view: PublicState; connected: PlayerId[]; onRematch: () => void; onClose: () => void;
}) {
  const inGame = view.players.filter((p) => !view.left.includes(p.id));
  const here = inGame.filter((p) => connected.includes(p.id));
  const wanting = here.filter((p) => view.encore.includes(p.id)); // someone who asked and then left doesn't count
  return (
    <div className="after-game">
      {here.length === 0 ? (
        <p className="presence warn">La sala está vacía</p>
      ) : (
        <p className="presence">
          {here.length === inGame.length ? (inGame.length === 1 ? "Sigue conectado" : "Siguen todos conectados") : `${here.length} de ${inGame.length} siguen conectados`}
        </p>
      )}
      {wanting.length > 0 && here.length > 0 && (
        <p className="encore">
          <span className="pixel-title small">Quieren otra</span>
          {wanting.map((p) => <Avatar key={p.id} id={p.id} name={p.name} size={36} />)}
          <span className="count">{wanting.length}/{here.length}</span>
        </p>
      )}
      <WaitingLine view={view} connected={connected} />
      <div className="after-actions">
        <button className="btn big" onClick={onRematch}>Otra ronda</button>
        <ConfirmButton label="Cerrar sala" question="¿Cerrar la sala?" onConfirm={onClose} />
      </div>
      <p className="hint">
        {here.length === 0
          ? "Otra ronda abre la sala vacía para que se unan de nuevo."
          : "Misma sala, preguntas nuevas. Quien salió no entra; pueden unirse más."}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- shared controls

/**
 * Two taps, no dialog: the button turns into "question Sí / No" for a few seconds.
 * Only for things that can't be undone (ending a game, closing the room).
 */
export function ConfirmButton({ label, question, onConfirm }: { label: string; question: string; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const t = setTimeout(() => setAsking(false), 4_000);
    return () => clearTimeout(t);
  }, [asking]);

  if (!asking) {
    return <button className="btn small quiet" onClick={() => setAsking(true)}>{label}</button>;
  }
  return (
    <span className="end-confirm" role="group" aria-label={question}>
      <span className="pixel-title small">{question}</span>
      <button className="btn small danger" onClick={onConfirm}>Sí</button>
      <button className="btn small" onClick={() => setAsking(false)}>No</button>
    </span>
  );
}

/** The host closed the room: say so, forget this room's seat, and go home. */
export function RoomClosed({ onLeave }: { onLeave: () => void }) {
  const router = useRouter();
  useEffect(() => {
    onLeave();
    const t = setTimeout(() => router.replace("/"), 2_500);
    return () => clearTimeout(t);
  }, [onLeave, router]);
  return (
    <section className="waiting">
      <p className="pixel-title">Sala cerrada</p>
      <p className="hint">Gracias por jugar. Volviendo al inicio…</p>
    </section>
  );
}

// ---------------------------------------------------------------- house rules

type Option<T> = { value: T; label: string };

const RULE_OPTIONS = {
  wrongAnswer: [
    { value: "lose", label: "Resta" },
    { value: "floor", label: "Resta, sin bajar de $0" },
    { value: "keep", label: "Sin castigo" },
  ],
  timer: [
    { value: "question", label: "Por pregunta" },
    { value: 15, label: "15 s" },
    { value: 20, label: "20 s" },
    { value: 30, label: "30 s" },
    { value: "off", label: "Sin límite" },
  ],
  steals: [
    { value: "half", label: "A mitad" },
    { value: "full", label: "Completos" },
    { value: "off", label: "No" },
  ],
  stealTime: [
    { value: "fresh", label: "Tiempo nuevo" },
    { value: "remaining", label: "Lo que quedaba" },
    { value: "half", label: "Mitad" },
  ],
  mixed: [
    { value: false, label: "Por categorías" },
    { value: true, label: "Mezclado" },
  ],
  columns: [3, 4, 5].map((n) => ({ value: n, label: String(n) })),
  rows: [
    { value: "players", label: "1 por jugador" },
    ...[2, 3, 4, 5, 6].map((n) => ({ value: n, label: String(n) })),
  ],
  order: [
    { value: "random", label: "Al azar" },
    { value: "join", label: "Por llegada" },
  ],
} satisfies { [K in keyof Rules]: Option<Rules[K]>[] };

const labelOf = <K extends keyof Rules>(key: K, value: Rules[K]) =>
  (RULE_OPTIONS[key] as Option<Rules[K]>[]).find((o) => o.value === value)?.label ?? String(value);

const RULE_KEYS = Object.keys(DEFAULT_RULES) as (keyof Rules)[];
const sameRules = (a: Rules, b: Rules) => RULE_KEYS.every((k) => a[k] === b[k]);

/** 12×12 pixel booklet, drawn on a grid like the fonts: crisp at 2× (24px) and 3×. */
function BookletIcon() {
  // "#" = ink, "-" = page, "." = empty
  const art = [
    "............",
    ".####.####..",
    "#----#----#.",
    "#-##-#-##-#.",
    "#----#----#.",
    "#-##-#-##-#.",
    "#----#----#.",
    "#-##-#-##-#.",
    "#----#----#.",
    ".####.####..",
    "......#.....",
    "............",
  ];
  const cells = art.flatMap((row, y) => [...row].map((c, x) => ({ c, x, y }))).filter((p) => p.c !== ".");
  return (
    <svg className="booklet" viewBox="0 0 12 12" width="24" height="24" shapeRendering="crispEdges" aria-hidden>
      {cells.map(({ c, x, y }) => (
        <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill={c === "#" ? "currentColor" : "var(--page, #f2f2f2)"} />
      ))}
    </svg>
  );
}

/** 12×12 pixel cog: "settings" in the same hand as the booklet and chain icons. */
function CogIcon() {
  const art = [
    ".....##.....",
    ".##..##..##.",
    ".##########.",
    "..###..###..",
    "..##....##..",
    "####....####",
    "####....####",
    "..##....##..",
    "..###..###..",
    ".##########.",
    ".##..##..##.",
    ".....##.....",
  ];
  return (
    <svg className="cog" viewBox="0 0 12 12" width="24" height="24" shapeRendering="crispEdges" aria-hidden>
      {art.flatMap((row, y) =>
        [...row].map((c, x) => (c === "#" ? <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill="currentColor" /> : null)),
      )}
    </svg>
  );
}

/**
 * "Reglas de esta partida" as a booklet: closed by default so the lobby stays simple,
 * but it says when the host changed something, and changed rules are gold inside.
 */
export function RulesSummary({ rules, picks = [], onEdit, packs }: {
  rules: Rules; picks?: Pick[];
  /** Host lobby: an "Editar" button next to the badge opens the options. */
  onEdit?: () => void;
  /** Private packs unlocked in the room (from the server's state message): lets the badge name one played on its own. */
  packs?: RoomPack[] | undefined;
}) {
  const [open, setOpen] = useState(false);
  const changed = RULE_KEYS.filter((k) => rules[k] !== DEFAULT_RULES[k]);
  const label = badgeLabel(picks, changed.length, packs);
  const isChanged = (...keys: (keyof Rules)[]) => keys.some((k) => changed.includes(k));

  const rows: [string, string, boolean][] = [
    ["Turnos", labelOf("order", rules.order), isChanged("order")],
    ["Respuesta incorrecta", labelOf("wrongAnswer", rules.wrongAnswer), isChanged("wrongAnswer")],
    ["Tiempo", labelOf("timer", rules.timer), isChanged("timer")],
    [
      "Robos",
      rules.steals === "off"
        ? "No"
        : `${labelOf("steals", rules.steals)}${rules.timer === "off" ? "" : ` · ${labelOf("stealTime", rules.stealTime).toLowerCase()}`}`,
      isChanged("steals", "stealTime"),
    ],
    [
      "Tablero",
      `${rules.mixed ? "Mezclado" : "Por categorías"}, ${rules.columns} × ${rules.rows === "players" ? "1 por jugador" : rules.rows}`,
      isChanged("mixed", "columns", "rows"),
    ],
  ];
  if (picks.length > 0) {
    const names = picks.map((p) => p.category);
    const shown = names.slice(0, 5).join(", ");
    rows.push(["Preguntas", names.length > 5 ? `${shown} y ${names.length - 5} más` : shown, false]);
  }

  return (
    <aside className="rules-corner">
      {open && (
        <dl className="rules-popover" id="rules-popover">
          {rows.map(([term, value, differs]) => (
            <div key={term} className={differs ? "changed" : ""}>
              <dt>{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="corner-actions">
        <button className="booklet-toggle" aria-expanded={open} aria-controls="rules-popover" onClick={() => setOpen((o) => !o)}>
          <BookletIcon />
          <span className="label">{label}</span>
          {changed.length > 0 && <span className="changes">{changed.length}</span>}
        </button>
        {onEdit && (
          <button className="cog-btn" onClick={onEdit} title="Editar preguntas y reglas" aria-label="Editar preguntas y reglas">
            <CogIcon />
          </button>
        )}
      </div>
    </aside>
  );
}

/**
 * The badge's name for this game:
 * - one private pack, all of its categories and nothing else → the pack's own name ("Milanés Party");
 * - categories from more than one pack, or changed rules → "Reglas personalizadas";
 * - otherwise "Reglas clásicas".
 */
function badgeLabel(picks: Pick[], changedRules: number, unlocked?: RoomPack[]): string {
  const packs = [...new Set(picks.map((p) => p.pack))];
  if (packs.length === 1) {
    const pack = unlocked?.find((p) => p.id === packs[0]);
    if (pack && new Set(picks.map((p) => p.category)).size >= pack.categories) return pack.name;
  }
  return packs.length > 1 || changedRules > 0 ? "Reglas personalizadas" : "Reglas clásicas";
}

/** Segmented choice: the selected option is the light button, the rest stay quiet. */
function Choice<K extends keyof Rules>({ label, field, rules, onChange }: {
  label: string; field: K; rules: Rules; onChange: (patch: Partial<Rules>) => void;
}) {
  return (
    <div className="choice" role="group" aria-label={label}>
      <span className="choice-label">{label}</span>
      <div className="choice-options">
        {(RULE_OPTIONS[field] as Option<Rules[K]>[]).map((o) => (
          <button
            key={String(o.value)}
            className={`btn small ${o.value === rules[field] ? "" : "quiet"}`}
            aria-pressed={o.value === rules[field]}
            onClick={() => onChange({ [field]: o.value } as Partial<Rules>)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

type Options = { rules: Rules; picks: Pick[] };

const pickKey = (p: Pick) => `${p.pack}\u0000${p.category}`;
const samePicks = (a: Pick[], b: Pick[]) => a.length === b.length && a.every((p) => b.some((q) => pickKey(q) === pickKey(p)));
const allPicksOf = (catalog: PackInfo[]): Pick[] => catalog.flatMap((p) => p.categories.map((c) => ({ pack: p.id, category: c.name })));

/** Cards each category column needs with these rules and this many players (at least 1, so an empty lobby isn't misleading). */
const neededPerCategory = (rules: Rules, players: number) => rowsFor(rules, Math.max(players, 1));

/**
 * Host lobby: house rules and categories as one draft, in two tabs. Nothing reaches the
 * server (or the phones) until Guardar; the panel closes only once the saved values come
 * back in a snapshot, so a rejected save never looks like it worked.
 */
export function OptionsPanel({ rules, picks, catalog, players, error, onSave, onClose, onUnlock, unlocked, seat }: {
  rules: Rules;
  picks: Pick[];
  catalog: PackInfo[] | null;
  players: number;
  error: string | null;
  /** Send a private pack's code; false if the message couldn't be sent. */
  onUnlock: (code: string) => boolean;
  unlocked: { id: string; name: string } | null;
  onSave: (next: Options, changed: { rules: boolean; picks: boolean }) => boolean;
  onClose: () => void;
  /** "¿Juegas desde aquí?": acts right away, outside the draft (it's about this screen, not the rules). */
  seat?: ReactNode;
}) {
  const [tab, setTab] = useState<"rules" | "questions">("questions"); // what to play first, then how
  const [draft, setDraft] = useState<Options>({ rules, picks });
  const [saving, setSaving] = useState<"idle" | "waiting" | "failed">("idle");
  const editRules = (patch: Partial<Rules>) => {
    setSaving("idle");
    setDraft((d) => ({ ...d, rules: { ...d.rules, ...patch } }));
  };
  const editPicks = (next: Pick[]) => {
    setSaving("idle");
    setDraft((d) => ({ ...d, picks: next }));
  };
  // A code just opened a pack: the server already picked its categories; add them to the draft too.
  const [knownPacks, setKnownPacks] = useState<string[]>(() => catalog?.map((p) => p.id) ?? []);
  useEffect(() => {
    if (!catalog) return;
    const fresh = catalog.filter((p) => !knownPacks.includes(p.id));
    if (fresh.length === 0) return;
    setKnownPacks(catalog.map((p) => p.id));
    if (knownPacks.length === 0) return; // first catalog load, nothing was "unlocked"
    // From the catalog itself: it arrives before the room state that carries the server's new picks.
    const added = allPicksOf(fresh);
    setDraft((d) => ({ ...d, picks: [...d.picks, ...added.filter((p) => !d.picks.some((q) => pickKey(q) === pickKey(p)))] }));
  }, [catalog, knownPacks]);

  const changed = { rules: !sameRules(draft.rules, rules), picks: !samePicks(draft.picks, picks) };
  const dirty = changed.rules || changed.picks;

  // Saved: the server's values now match the draft.
  useEffect(() => {
    if (saving === "waiting" && sameRules(rules, draft.rules) && samePicks(picks, draft.picks)) onClose();
  }, [saving, rules, picks, draft, onClose]);
  // Rejected, or no answer at all.
  useEffect(() => {
    if (saving !== "waiting") return;
    if (error) return setSaving("failed");
    const t = setTimeout(() => setSaving("failed"), 5_000);
    return () => clearTimeout(t);
  }, [saving, error]);

  const needed = neededPerCategory(draft.rules, players);
  const countOf = (p: Pick) => catalog?.find((pk) => pk.id === p.pack)?.categories.find((c) => c.name === p.category)?.count ?? 0;
  const playable = draft.picks.filter((p) => draft.rules.mixed || countOf(p) >= needed);
  const canSave = !catalog || playable.length > 0;

  const save = () => setSaving(onSave(draft, changed) ? "waiting" : "failed");
  const defaults = tab === "rules" ? sameRules(draft.rules, DEFAULT_RULES) : !catalog || samePicks(draft.picks, allPicksOf(catalog));
  const reset = () => (tab === "rules" ? editRules(DEFAULT_RULES) : catalog && editPicks(allPicksOf(catalog)));

  return (
    <div className="rules-panel">
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "questions"} className={`tab ${tab === "questions" ? "on" : ""}`} onClick={() => setTab("questions")}>
          Preguntas{changed.picks && <span className="tab-dot" aria-label="sin guardar" />}
        </button>
        <button role="tab" aria-selected={tab === "rules"} className={`tab ${tab === "rules" ? "on" : ""}`} onClick={() => setTab("rules")}>
          Reglas{changed.rules && <span className="tab-dot" aria-label="sin guardar" />}
        </button>
      </div>

      {tab === "rules" ? (
        <>
          {seat && <div className="seat-section">{seat}</div>}
          <RulesFields rules={draft.rules} players={players} onChange={editRules} />
        </>
      ) : (
        <>
          <PicksFields catalog={catalog} picks={draft.picks} rules={draft.rules} players={players} onChange={editPicks} />
          <UnlockField onUnlock={onUnlock} unlocked={unlocked} error={error} />
        </>
      )}

      {saving === "failed" && (
        <p className="hint warn" role="alert">No se guardó: {(describeErrorText(error) ?? "el servidor no respondió").replace(/\.$/, "")}. Intenta de nuevo.</p>
      )}
      <div className="panel-footer">
        <button className="link-btn" disabled={defaults} onClick={reset}>Restablecer</button>
        <div className="panel-footer-actions">
          {dirty ? (
            <>
              <button className="btn small quiet" onClick={() => { setSaving("idle"); setDraft({ rules, picks }); }}>Cancelar</button>
              <button className="btn small" disabled={saving === "waiting" || !canSave} onClick={save}>
                {saving === "waiting" ? "Guardando…" : "Guardar"}
              </button>
            </>
          ) : (
            <button className="btn small" onClick={onClose}>Volver</button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * "¿Tienes un código?": unlocks a private pack for this room. The answer comes back as an
 * `unlocked` message (its chips appear, already picked) or an error (wrong code, too many tries).
 */
function UnlockField({ onUnlock, unlocked, error }: {
  onUnlock: (code: string) => boolean; unlocked: { id: string; name: string } | null; error: string | null;
}) {
  const [code, setCode] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [lastUnlocked, setLastUnlocked] = useState(unlocked?.id ?? null);
  const justUnlocked = unlocked && unlocked.id !== lastUnlocked ? unlocked : null;

  useEffect(() => {
    if (!waiting) return;
    if (justUnlocked || error) setWaiting(false);
    if (justUnlocked) setCode("");
  }, [waiting, justUnlocked, error]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    setLastUnlocked(unlocked?.id ?? null);
    setWaiting(onUnlock(code));
  };

  const failed = !waiting && (error === "BAD_CODE" || error === "TOO_MANY_ATTEMPTS");
  return (
    <form className="unlock" onSubmit={submit}>
      <input
        value={code}
        onChange={(e) => setCode(e.target.value)}
        placeholder="CÓDIGO"
        aria-label="Código de un paquete privado"
        autoComplete="off"
        spellCheck={false}
        maxLength={100}
      />
      <button className="btn small" type="submit" disabled={!code.trim() || waiting}>{waiting ? "Probando…" : "Desbloquear"}</button>
      {justUnlocked && <p className="hint ok-text" role="status">¡{justUnlocked.name} desbloqueado para esta sala!</p>}
      {failed && <p className="hint warn" role="alert">{describeErrorText(error)}</p>}
    </form>
  );
}

function RulesFields({ rules, players, onChange }: { rules: Rules; players: number; onChange: (patch: Partial<Rules>) => void }) {
  const rows = rowsFor(rules, players);
  const cards = rules.columns * rows;
  const uneven = players > 1 && cards % players !== 0;
  return (
    <>
      <Choice label="Turnos" field="order" rules={rules} onChange={onChange} />
      <Choice label="Respuesta incorrecta" field="wrongAnswer" rules={rules} onChange={onChange} />
      <Choice label="Tiempo" field="timer" rules={rules} onChange={onChange} />
      <Choice label="Robos" field="steals" rules={rules} onChange={onChange} />
      {rules.steals !== "off" && rules.timer !== "off" && (
        <Choice label="Tiempo para robar" field="stealTime" rules={rules} onChange={onChange} />
      )}
      <Choice label="Tablero" field="mixed" rules={rules} onChange={onChange} />
      <Choice label={rules.mixed ? "Columnas" : "Categorías"} field="columns" rules={rules} onChange={onChange} />
      <Choice label={rules.mixed ? "Cartas por columna" : "Cartas por categoría"} field="rows" rules={rules} onChange={onChange} />
      <p className={`hint ${uneven ? "warn" : ""}`}>
        {players === 0
          ? `${rules.columns} columnas × ${rules.rows === "players" ? "1 carta por jugador" : `${rules.rows} cartas`}`
          : uneven
            ? `${count(cards, "carta")} para ${count(players, "jugador", "jugadores")}: no todos tendrán los mismos turnos.`
            : `${count(cards, "carta")}: ${count(cards / Math.max(players, 1), "turno")} por jugador.`}
      </p>
    </>
  );
}

/**
 * Packs and their categories as chips. A category that can't fill a column with the
 * current players and rules is dashed and explains why; it comes back on its own when
 * players leave or rows shrink. On a mixed board every category counts (one shared pool).
 */
function PicksFields({ catalog, picks, rules, players, onChange }: {
  catalog: PackInfo[] | null; picks: Pick[]; rules: Rules; players: number; onChange: (picks: Pick[]) => void;
}) {
  if (!catalog) return <p className="hint">Cargando categorías…</p>;
  const needed = neededPerCategory(rules, players);
  const picked = new Set(picks.map(pickKey));
  const fits = (count: number) => rules.mixed || count >= needed;

  const all = catalog.flatMap((p) => p.categories.map((c) => ({ pick: { pack: p.id, category: c.name }, count: c.count })));
  const chosen = all.filter((c) => picked.has(pickKey(c.pick)));
  const playable = chosen.filter((c) => fits(c.count));
  const short = chosen.length - playable.length;
  const pool = playable.reduce((n, c) => n + c.count, 0);

  const toggle = (p: Pick) => onChange(picked.has(pickKey(p)) ? picks.filter((x) => pickKey(x) !== pickKey(p)) : [...picks, p]);
  const setPack = (packId: string, on: boolean) => {
    const others = picks.filter((p) => p.pack !== packId);
    const pack = catalog.find((p) => p.id === packId)!;
    onChange(on ? [...others, ...pack.categories.map((c) => ({ pack: packId, category: c.name }))] : others);
  };

  let summary: ReactNode;
  if (playable.length === 0) summary = <span className="warn-text">Elige al menos una categoría con suficientes preguntas</span>;
  else if (rules.mixed) {
    summary = pool >= rules.columns * needed
      ? <>Tablero mezclado: <b>{rules.columns * needed}</b> {plural(rules.columns * needed, "carta")} de <b>{playable.length}</b> {plural(playable.length, "categoría")}</>
      : <span className="warn-text">Solo hay {count(pool, "pregunta")} para {count(rules.columns * needed, "carta")}: el tablero saldrá más chico</span>;
  } else if (playable.length > rules.columns) summary = <>Elegidas <b>{playable.length}</b> categorías · se juegan <b>{rules.columns}</b> al azar</>;
  else if (playable.length === 1) summary = <>Se juega <b>1</b> categoría (el tablero tendrá una columna)</>;
  else summary = <>Se juegan las <b>{playable.length}</b>{playable.length < rules.columns && " (el tablero tendrá menos columnas)"}</>;

  return (
    <>
      <p className="pick-summary">
        {summary}
        {short > 0 && playable.length > 0 && <span className="muted"> · {short} sin suficientes preguntas</span>}
      </p>
      <div className="packs">
        {catalog.map((pack) => {
          const usable = pack.categories.filter((c) => fits(c.count));
          const allOn = usable.length > 0 && usable.every((c) => picked.has(pickKey({ pack: pack.id, category: c.name })));
          return (
            <div key={pack.id} className="pack">
              <div className="pack-head">
                <span className="pack-name">
                  {pack.name}
                  {pack.private && <span className="private-tag">· privado</span>}
                </span>
                <button className="link-btn" onClick={() => setPack(pack.id, !allOn)}>{allOn ? "Quitar todas" : "Elegir todas"}</button>
              </div>
              <div className="chips">
                {pack.categories.map((c) => {
                  const p = { pack: pack.id, category: c.name };
                  const ok = fits(c.count);
                  const on = picked.has(pickKey(p));
                  return (
                    <button
                      key={c.name}
                      className={`chip ${on && ok ? "on" : ""} ${ok ? "" : "off-limit"}`}
                      aria-pressed={on && ok}
                      disabled={!ok}
                      title={ok ? undefined : `Con estas reglas cada categoría necesita ${count(needed, "pregunta")}`}
                      onClick={() => toggle(p)}
                    >
                      {c.name} <small>{ok ? c.count : `${c.count} · necesita ${needed}`}</small>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      {!rules.mixed && (
        <p className="hint">
          {rules.rows === "players"
            ? `${count(Math.max(players, 1), "jugador", "jugadores")} · 1 carta por jugador: cada categoría necesita al menos ${count(needed, "pregunta")}.`
            : `${count(needed, "carta")} por categoría: cada categoría necesita al menos ${count(needed, "pregunta")}.`}
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------- copy to clipboard

/** Clipboard API needs a secure context (https or localhost); a LAN/Tailscale IP over http doesn't have one. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the old way */
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

/** 12×12 pixel chain link (two links, diagonal): "this is a link you can share". */
function ChainIcon() {
  const art = [
    "............",
    ".......####.",
    "......#....#",
    "......#....#",
    "....#.#...#.",
    "...#.#.#.#..",
    "..#.#.#.#...",
    ".#...#.#....",
    "#....#......",
    "#....#......",
    ".####.......",
    "............",
  ];
  return (
    <svg className="chain" viewBox="0 0 12 12" width="12" height="12" shapeRendering="crispEdges" aria-hidden>
      {art.flatMap((row, y) =>
        [...row].map((c, x) => (c === "#" ? <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill="currentColor" /> : null)),
      )}
    </svg>
  );
}

/**
 * Text that copies itself when clicked (the room code, the join link), with a short
 * "¡Copiado!" so the tap visibly did something. Looks exactly like the text it replaces.
 * With `share`, phones that support it open their share menu (WhatsApp, Messages…) instead.
 */
export function CopyText({ text, copy = text, className = "", label, share, icon }: {
  text: string; copy?: string; className?: string; label: string;
  share?: { title: string; text: string; url: string };
  /** Show a chain-link icon so it's obvious this is tappable (phones). */
  icon?: boolean;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const isLink = /^https?:\/\//.test(copy);
  const onClick = async () => {
    if (share && typeof navigator.share === "function" && matchMedia("(pointer: coarse)").matches) {
      try {
        await navigator.share(share);
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return; // they closed the menu
        // anything else: fall back to copying
      }
    }
    setState((await copyText(copy)) ? "copied" : "failed");
  };
  useEffect(() => {
    if (state === "idle") return;
    const t = setTimeout(() => setState("idle"), 1_500);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <button
      type="button"
      className={`copy-text ${className}`}
      title={`Copiar ${label}`}
      aria-label={`${text}. Copiar ${label}`}
      onClick={onClick}
    >
      {icon && <ChainIcon />}
      {text}
      {state !== "idle" && (
        <span className="copied" role="status">{state === "failed" ? "No se pudo copiar" : isLink ? "¡Enlace copiado!" : "¡Copiado!"}</span>
      )}
    </button>
  );
}

// ---------------------------------------------------------------- connection

/** 6×6 pixel dot, pulsing: green good, yellow slow, red bad/reconnecting. */
export function ConnectionDot({ quality, status, latencyMs, label = true }: {
  quality: "good" | "slow" | "bad"; status: string; latencyMs: number | null; label?: boolean;
}) {
  const level = status !== "open" ? "bad" : quality;
  const text = level === "good" ? "En línea" : level === "slow" ? "Conexión lenta" : "Reconectando…";
  const art = ["..##..", ".####.", "######", "######", ".####.", "..##.."];
  return (
    <span className={`connection ${level}`} title={latencyMs !== null && status === "open" ? `${text} · ${latencyMs} ms` : text} role="status">
      <svg className="dot" viewBox="0 0 6 6" width="12" height="12" shapeRendering="crispEdges" aria-hidden>
        {art.flatMap((row, y) =>
          [...row].map((c, x) => (c === "#" ? <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill="currentColor" /> : null)),
        )}
      </svg>
      {label ? <span>{text}</span> : <span className="sr-only">{text}</span>}
    </span>
  );
}
