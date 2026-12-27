/**
 * THE MAIN SCREEN
 * App decides what to show: loading, login, or Home. Home is the chat with the bill beside it.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type Cart, chat, type Meta, type Option, type Order, rupees, STATUS, type Step, type Summary, type User } from "./api";
import { Auth } from "./Auth";
import { Bill, Tracker } from "./Bill";
import { ConnectDialog, ProfileDialog } from "./Settings";
import { canListen, canSpeak, speak, useListening } from "./voice";

// One line in the chat: from the user, from Genie, or an order update.
interface Line { id: number; from: "you" | "genie" | "status"; text: string; steps: Step[]; running?: string; reason?: string; live?: boolean; options?: Option[] }
let nextId = 1;
const line = (from: Line["from"], text: string, extra: Partial<Line> = {}): Line => ({ id: nextId++, from, text, steps: [], ...extra });

// What the user sees while a tool is running.
const DOING: Record<string, string> = {
  search_restaurants: "Searching restaurants", get_menu: "Reading the menu", add_to_cart: "Changing the cart", view_cart: "Checking the cart",
  preview_order: "Making the bill", place_order: "Placing the order", track_order: "Checking the order", cancel_order: "Cancelling the order",
};

// Loads the basics and finds out if someone is logged in.
export function App() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    api<Meta>("GET", "/meta").then(setMeta, () => setFailed(true));
    api("GET", "/me").then((r) => setUser(r.user), () => setUser(null));
  }, []);
  if (failed) return <p className="loading">Twiggy is not answering. Reload the page in a moment.</p>;
  if (!meta || user === undefined) return <p className="loading">Opening the kitchen…</p>;
  return user ? <Home key={user.email ?? "guest"} user={user} meta={meta} setUser={(u) => { setNotice(""); setUser(u); }} expired={() => { setNotice("You were logged out. Log in again and your cart will still be here."); setUser(null); }} />
    : <Auth meta={meta} notice={notice} onIn={setUser} />;
}

// The chat screen. Each useState below is one thing the screen remembers.
function Home({ user, meta, setUser, expired }: { user: User; meta: Meta; setUser: (u: User | null) => void; expired: () => void }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [cart, setCart] = useState<Cart | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [ready, setReady] = useState(false); // a preview is on screen and still matches the cart
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [aloud, setAloud] = useState(false);
  const [dialog, setDialog] = useState<"profile" | "connect" | null>(null);
  const [ideas, setIdeas] = useState<{ line: string; ideas: Array<{ label: string; prompt: string }> } | null>(null);
  const [slipOpen, setSlipOpen] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const seen = useRef(new Map<string, string>());

  // Load the cart and the suggestions again.
  const refresh = useCallback(() => { api<Cart>("GET", "/cart").then(setCart).catch(() => {}); api("GET", "/me/suggestions").then(setIdeas).catch(() => {}); }, []);
  useEffect(() => {
    refresh();
    api("GET", "/chat").then(({ messages }) => setLines((now) => now.length ? now : messages.map((m: any) => line(m.role === "user" ? "you" : "genie", m.content, { steps: m.meta.trace ?? [], reason: m.meta.decision === "ask" ? m.meta.reason : undefined })))).catch(() => {});
    // Live order updates, pushed by the server into the chat.
    const events = new EventSource("/api/orders/stream");
    const show = (o: Order, announce: boolean) => {
      const before = seen.current.get(o.order_id);
      seen.current.set(o.order_id, o.status);
      setOrder((cur) => (!cur || cur.order_id === o.order_id || o.placed_at > cur.placed_at ? o : cur));
      if (announce && before !== o.status && o.status !== "PLACED") setLines((l) => [...l, line("status", `${STATUS[o.status]}: ${o.restaurant.name}, order ${o.order_id}`)]);
    };
    events.addEventListener("snapshot", (e) => { const [latest] = JSON.parse((e as MessageEvent).data).orders as Order[]; if (latest && (Date.now() - +new Date(latest.placed_at) < 3 * 3600_000)) show(latest, false); });
    events.addEventListener("order", (e) => show(JSON.parse((e as MessageEvent).data), true));
    events.addEventListener("cart", (e) => { setCart(JSON.parse((e as MessageEvent).data)); setReady(false); }); // a friend changed the group order
    return () => events.close();
  }, [refresh]);
  // Keep the newest message in view.
  useEffect(() => { end.current?.scrollIntoView({ block: "end", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }, [lines]);

  // Sends one message and shows the reply while it arrives.
  const say = useCallback(async (message: string) => {
    const said = message.trim();
    if (!said || busy) return;
    setBusy(true); setText(""); setSlipOpen(false);
    const reply = line("genie", "", { live: true });
    setLines((l) => [...l, line("you", said), reply]);
    const patch = (f: (r: Line) => Partial<Line>) => setLines((l) => l.map((x) => (x.id === reply.id ? { ...x, ...f(x) } : x)));
    let full = "";
    try {
      // The server sends small events: text, a tool starting or ending, the cart, the order.
      await chat(said, (event, d) => {
        if (event === "token") { full += d.text; patch(() => ({ text: full })); }
        if (event === "decision" && d.action === "ask") patch(() => ({ reason: d.reason }));
        if (event === "tool_start") patch(() => ({ running: d.tool }));
        if (event === "tool_end") patch((r) => ({ running: undefined, steps: [...r.steps, d] }));
        if (event === "cart") setCart(d);
        if (event === "order") { seen.current.set(d.order_id, d.status); setOrder(d); }
        if (event === "error") patch(() => ({ text: d.message }));
        if (event === "done") { const s = d as Summary; setReady(s.awaiting === "preview"); patch(() => ({ options: s.options })); }
      });
      if (aloud) speak(full);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return expired();
      patch(() => ({ text: (err as Error).message }));
    }
    patch(() => ({ live: false, running: undefined }));
    setBusy(false);
    refresh();
  }, [busy, aloud, refresh, expired]);

  // Speaking: when the user stops talking, the message is sent.
  const mic = useListening((heard, final) => { setText(heard); if (final) void say(heard); });
  const last = lines.at(-1);
  // Show the order tracker only while it is useful.
  const active = order && (!cart?.items.length || order.status !== "DELIVERED") ? order : null;

  return (
    <div className="app">
      <header className="bar">
        <p className="wordmark">Twiggy Genie</p>
        <p className="where">{user.address}</p>
        <nav>
          <button type="button" className="quiet" onClick={() => setDialog("connect")}>Use in Claude</button>
          <button type="button" className="quiet" onClick={() => setDialog("profile")}>Profile</button>
          <button type="button" className="quiet" onClick={async () => { await api("POST", "/auth/logout", {}); setUser(null); }}>Log out</button>
        </nav>
      </header>

      {/* The chat */}
      <main className="talk">
        <div className="feed" role="log" aria-label="Chat with Genie">
          {!lines.length && ideas && (
            <div className="opening">
              <h1>{ideas.line}</h1>
              <p>Tell me what you feel like. A dish, a mood, a price, or how soon you need it.</p>
              <ul>{ideas.ideas.map((i) => <li key={i.prompt}><button type="button" onClick={() => say(i.prompt)}>{i.label}</button></li>)}</ul>
            </div>
          )}
          {lines.map((l) => (
            <article key={l.id} className={l.from}>
              {l.from === "genie" && (l.steps.length > 0 || l.running || l.reason) && (
                <details className="trace" open={l.live}>
                  <summary>{l.running ? `${DOING[l.running] ?? l.running}…` : `${l.steps.length} ${l.steps.length === 1 ? "step" : "steps"}${l.steps.some((s) => !s.ok) ? ", one stopped by a rule" : ""}`}</summary>
                  <ol>
                    {l.reason && <li>Asked first: {l.reason}</li>}
                    {l.steps.map((s, i) => <li key={i} className={s.ok ? "" : "stopped"}><code>{s.tool}</code> {s.summary} <span>{s.ms} ms</span></li>)}
                  </ol>
                </details>
              )}
              {l.text && <p>{l.text}</p>}
              {l.live && !l.text && <p className="thinking">Thinking…</p>}
              {!busy && l === last && l.options && l.options.length > 0 && (
                <ul className="offers">{l.options.map((o) => <li key={o.name + o.restaurant}><button type="button" onClick={() => say(`${o.name} from ${o.restaurant}`)}><b>{o.name}</b> {o.restaurant}<span>{rupees(o.price)}, {o.eta_minutes} min</span></button></li>)}</ul>
              )}
              {!busy && l === last && ready && l.from === "genie" && (
                <p className="answer"><button type="button" className="primary" onClick={() => say("yes")}>Yes, place the order</button><button type="button" className="quiet" onClick={() => say("something else")}>Something else</button></p>
              )}
            </article>
          ))}
          <div ref={end} />
        </div>

        <form className="ask" onSubmit={(e) => { e.preventDefault(); void say(text); }}>
          <label className="sr" htmlFor="say">Message Genie</label>
          <input id="say" value={text} onChange={(e) => setText(e.target.value)} placeholder={mic.listening ? "Listening…" : "What would you like?"} autoComplete="off" maxLength={1000} />
          {canListen && <button type="button" className={`round ${mic.listening ? "hot" : ""}`} onClick={mic.listening ? mic.stop : mic.start} aria-pressed={mic.listening} aria-label={mic.listening ? "Stop listening" : "Speak your order"}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" /></svg></button>}
          <button className="primary" disabled={busy || !text.trim()}>Send</button>
        </form>
        <p className="under">
          {canSpeak && <label><input type="checkbox" checked={aloud} onChange={(e) => { setAloud(e.target.checked); if (!e.target.checked) speechSynthesis.cancel(); }} /> Read replies aloud</label>}
          {mic.error && <span role="alert">{mic.error}</span>}
          {lines.length > 0 && <button type="button" className="quiet" onClick={async () => { await api("DELETE", "/chat"); setLines([]); setReady(false); }}>Clear chat</button>}
        </p>
      </main>

      {/* The bill and the order tracker */}
      <aside className={slipOpen ? "open" : ""}>
        <button type="button" className="peek" aria-expanded={slipOpen} onClick={() => setSlipOpen(!slipOpen)}>
          {cart?.items.length ? `${cart.item_count} in your bill, ${rupees(cart.total)}` : active ? `${STATUS[active.status]}: ${active.restaurant.name}` : "Your bill"}
        </button>
        <div className="slips">
          {active && <Tracker order={active} onCancel={() => say(`cancel order ${active.order_id}`)} />}
          {(!active || Boolean(cart?.items.length)) && <Bill cart={cart} ready={ready} budget={user.budget} busy={busy} onCart={(c) => { setCart(c); setReady(false); }} onSay={say} />}
        </div>
      </aside>

      {dialog === "profile" && <ProfileDialog user={user} meta={meta} onClose={() => setDialog(null)} onSaved={(u) => { setUser(u); setDialog(null); setReady(false); refresh(); }} />}
      {dialog === "connect" && <ConnectDialog onClose={() => setDialog(null)} />}
    </div>
  );
}
