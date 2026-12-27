/**
 * THE BILL AND THE ORDER TRACKER
 */
import { useState } from "react";
import { api, type Cart, type Order, rupees, STATUS } from "./api";
import { FoodMark } from "./bits";

const STAGES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

/** The paper bill that prints beside the chat. */
export function Bill({ cart, ready, budget, busy, onCart, onSay }: { cart: Cart | null; ready: boolean; budget: number | null; busy: boolean; onCart: (c: Cart) => void; onSay: (text: string) => void }) {
  const [link, setLink] = useState(""), [note, setNote] = useState("");
  if (!cart?.items.length) {
    return <section className="slip blank" aria-label="Your bill"><h3>Your bill</h3><p>It prints here as you talk. Nothing is ordered until you say yes.</p></section>;
  }
  // The + and - buttons.
  const change = async (dish_id: string, quantity: number) => {
    setNote("");
    try { onCart(await api("POST", "/cart/items", { dish_id, quantity, mode: "set" })); } catch (e) { setNote((e as Error).message); }
  };
  // "Order with friends": get the link and copy it.
  const share = async () => {
    try {
      const { code } = await api("POST", "/group", {});
      const url = `${location.origin}/g/${code}`;
      setLink(url);
      await navigator.clipboard?.writeText(url).then(() => setNote("Link copied. Friends can add dishes for the next 3 hours."), () => setNote("Send this link to your friends."));
    } catch (e) { setNote((e as Error).message); }
  };
  return (
    <section className="slip" aria-label="Your bill" aria-live="polite">
      <h3>{cart.restaurant!.name}</h3>
      <ul className="lines">
        {cart.items.map((i) => (
          <li key={i.dish_id + i.added_by}>
            <FoodMark type={i.veg_type} />
            <span className="what">{i.name}{i.added_by && <small>for {i.added_by}</small>}</span>
            <span className="price">{rupees(i.line_total)}</span>
            {!i.added_by && <span className="step">
              <button type="button" aria-label={`One less ${i.name}`} disabled={busy} onClick={() => change(i.dish_id, i.quantity - 1)}>−</button>
              <b>{i.quantity}</b>
              <button type="button" aria-label={`One more ${i.name}`} disabled={busy} onClick={() => change(i.dish_id, i.quantity + 1)}>+</button>
            </span>}
            {i.added_by && <span className="step"><b>{i.quantity}</b></span>}
          </li>
        ))}
      </ul>
      <p className="total"><span>Total</span><span>{rupees(cart.total)}</span></p>
      <p className="fine">About {cart.eta_minutes} minutes to you</p>
      {budget !== null && cart.total > budget && <p className="fine warn">{rupees(cart.total - budget)} over your usual {rupees(budget)}</p>}
      {cart.problems.map((p) => <p key={p} className="fine warn">{p}</p>)}
      <button type="button" className="primary wide" disabled={busy || cart.problems.length > 0} onClick={() => onSay(ready ? "yes" : "show my cart")}>{ready ? "Yes, place the order" : "Show me the final bill"}</button>
      <button type="button" className="quiet wide" onClick={share}>Order with friends</button>
      {link && <input className="share" readOnly value={link} aria-label="Group order link" onFocus={(e) => e.target.select()} />}
      {note && <p className="fine" role="status">{note}</p>}
    </section>
  );
}

// The stages of a placed order, from Placed to Delivered.
export function Tracker({ order, onCancel }: { order: Order; onCancel: () => void }) {
  const at = STAGES.indexOf(order.status);
  const over = order.status === "CANCELLED";
  return (
    <section className="slip track" aria-label={`Order ${order.order_id}`}>
      <span className={`stamp ${over ? "void" : ""}`} key={order.order_id}>{over ? "Cancelled" : order.status === "DELIVERED" ? "Delivered" : "Ordered"}</span>
      <h3>{order.restaurant.name}</h3>
      <p className="fine">{order.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}</p>
      <p className="fine">{rupees(order.total)}, order {order.order_id}</p>
      {!over && <ol className="stages" aria-live="polite">{STAGES.map((s, i) => <li key={s} className={i < at ? "done" : i === at ? "now" : ""} aria-current={i === at ? "step" : undefined}>{STATUS[s]}</li>)}</ol>}
      {order.can_cancel && <button type="button" className="quiet wide" onClick={onCancel}>Cancel this order</button>}
    </section>
  );
}
