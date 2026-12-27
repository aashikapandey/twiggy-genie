/**
 * THE PAGE FOR FRIENDS
 */
import { useCallback, useEffect, useState } from "react";
import { api, type Diet, rupees } from "./api";
import { AllergyPicker, DietPicker, FoodMark } from "./bits";

interface View {
  host_name: string; restaurant: { name: string; cuisine: string }; hidden: number;
  dishes: Array<{ dish_id: string; name: string; price: number; veg_type: string; spice_level: number }>;
  cart: { items: Array<{ dish_id: string; name: string; quantity: number; line_total: number; added_by: string }>; total: number };
}

/** The page a friend opens from the shared link. No account needed. */
export function GroupPage({ code }: { code: string }) {
  const [view, setView] = useState<View | null>(null);
  const [allergyList, setAllergyList] = useState<string[]>([]);
  const [error, setError] = useState(""), [note, setNote] = useState("");
  const [name, setName] = useState(""), [diet, setDiet] = useState<Diet>("nonveg"), [allergens, setAllergens] = useState<string[]>([]);

  // Load the menu and the shared bill, now and every 5 seconds.
  const load = useCallback(() => api<View>("GET", `/group/${code}?diet=${diet}&allergens=${allergens.join(",")}`).then(setView, (e) => setError(e.message)), [code, diet, allergens]);
  useEffect(() => { void load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [load]);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(""), 4000); return () => clearTimeout(t); }, [note]);
  useEffect(() => { api("GET", "/meta").then((m) => setAllergyList(m.allergens)); }, []);
  // Add a dish, or remove it with quantity 0.
  const add = async (dish_id: string, quantity: number, mode: "add" | "set") => {
    if (!name.trim()) { setNote("Enter your name first, so your friend knows whose dish it is."); document.getElementById("friend")?.focus(); return; }
    try { setView(await api("POST", `/group/${code}/items`, { friend: name, dish_id, quantity, mode, diet, allergens })); setNote(mode === "add" ? `Added ${view!.dishes.find((d) => d.dish_id === dish_id)?.name ?? "it"} to the bill.` : "Removed."); } catch (e) { setNote((e as Error).message); }
  };

  if (error) return <main className="group"><p className="wordmark">Twiggy Genie</p><h1>{/placed this order/.test(error) ? "The order is placed" : "This link has ended"}</h1><p>{error}</p></main>;
  if (!view) return <p className="loading">Opening the menu…</p>;
  return (
    <main className="group">
      <p className="wordmark">Twiggy Genie</p>
      <h1>{view.host_name} is ordering from {view.restaurant.name}. Add yours.</h1>
      <p className={`toast ${note ? "on" : ""}`} role="status">{note}</p>
      <div className="group-grid">
        <section>
          <label className="field short">Your name<input id="friend" value={name} onChange={(e) => setName(e.target.value)} maxLength={30} /></label>
          <DietPicker value={diet} onChange={setDiet} />
          <AllergyPicker all={allergyList} value={allergens} onChange={setAllergens} />
          <ul className="menu">
            {view.dishes.map((d) => <li key={d.dish_id}><FoodMark type={d.veg_type} /><span>{d.name}</span><span className="price">{rupees(d.price)}</span><button type="button" onClick={() => add(d.dish_id, 1, "add")} aria-label={`Add ${d.name}`}>Add</button></li>)}
          </ul>
          {view.hidden > 0 && <p className="fine">{view.hidden} dishes are left out because they don't suit you or {view.host_name}.</p>}
        </section>
        <section className="slip" aria-label="Shared bill" aria-live="polite">
          <h3>{view.restaurant.name}</h3>
          <ul className="lines shared">{view.cart.items.map((i) => <li key={i.dish_id + i.added_by}><span className="what">{i.quantity} × {i.name}<small>for {i.added_by}</small></span><span className="price">{rupees(i.line_total)}</span>
            {i.added_by === name.trim() && <button type="button" className="quiet" onClick={() => add(i.dish_id, 0, "set")}>Remove</button>}</li>)}</ul>
          <p className="total"><span>Total</span><span>{rupees(view.cart.total)}</span></p>
          <p className="fine">{view.host_name} places the order when everyone is done.</p>
        </section>
      </div>
    </main>
  );
}
